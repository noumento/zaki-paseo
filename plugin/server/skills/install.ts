// Installing, turning off and switching a learned skill (BT-5h/T-0230: LRN-5, LRN-6). Critical paths 2 and 5: this
// is the one writer of the skills home, the Zaki folder's .claude/skills/ (the Human's Decision of 2026-12-13), a
// folder Claude Code loads as instructions in every task chat inside the Zaki folder, compile included (accepted
// for now by the orchestrator: every skill's full text is his approved text ending in the fixed Limits
// section, and compile's own judge still answers every tool that writes or reaches out). Sessions are denied edits
// under .claude/ by the shared settings file.
//
// A learned skill lives in exactly one folder, .claude/skills/zaki-{slug}/; no registry skill's folder carries the
// zaki- prefix, so install never names one. The slug and the version number are checked before any path is built.
// .claude/, skills/ and zaki-{slug}/ must each be a real folder exactly where named, with no link. Only an approved
// version (recorded in state/skills.json) installs, and only the files the skill store reads back from
// know-how/skills/{slug}/v{n}/ (which never returns the operating system's own files); a version whose names
// collide when letter case is ignored is refused before anything is written. Before anything is removed, every entry
// of zaki-{slug}/ must be a file the plugin wrote (a name some version of the slug holds, in exactly that letter
// case, a plain file with no other name); anything else refuses the call and names it. The operating system's own
// files there (plain files only) are skipped, never deleted. Turn off works without a state entry (rt1 S2).
// Files go by exact name: SKILL.md is removed first, so a half-removed skill never loads; reference files are
// written before SKILL.md, each created new (never through an existing name), so a half-written skill never loads.
// There is no staging folder in the skills home (one holding SKILL.md could itself load); a call that stops midway
// leaves only files the plugin wrote, which the next call removes. Calls run one at a time.
import { promises as fsp } from "node:fs";
import path from "node:path";
import { LEARNED_SKILL_NAME_PREFIX } from "../../shared/learned-skill";
import { isIgnoredSystemFileName, isSkillFileName, isSkillSlug, isSkillVersionNumber, SKILL_MAIN_FILE, type SkillFile, type SkillsState } from "../../shared/skills";
import { type SkillChangeOutput, type SkillInstallRefusalReason, skillsTurnOffRpc, skillsUseVersionRpc } from "../../shared/skills-rpc";
import { errorCode } from "../gather/notes";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { realpathOrNull } from "../notes-read";
import { SHOWN_NAME } from "../permission-checks";
import { childFolder } from "../task-types/store";
import { taskRoot } from "../tasks/store";
import { changeSkillsState, listSkillVersions, nodeSkillStoreDeps, readSkillsState, readSkillVersion, type SkillRefusal, SKILL_REFUSALS, type SkillStoreDeps, writeSkillVersion } from "./store";

/** The skills home, relative to the Zaki folder, one level at a time. */
export const SKILLS_HOME = [".claude", "skills"] as const;

// Every refusal the store can give is one this module's callers can receive.
SKILL_REFUSALS satisfies readonly SkillInstallRefusalReason[];

export interface SkillInstallDeps {
  store: SkillStoreDeps;
  /** Removes an empty folder. */
  rmdir: (dir: string) => Promise<void>;
  /** The store's whole-version reader; tests replace it to hand install a shape the store cannot produce. */
  readVersion: typeof readSkillVersion;
}
export const nodeSkillInstallDeps: SkillInstallDeps = { store: nodeSkillStoreDeps, rmdir: (dir) => fsp.rmdir(dir), readVersion: readSkillVersion };

export interface InstallRefusal {
  ok: false;
  reason: SkillInstallRefusalReason;
  code?: string;
  /** The entry an "unexpected-entry" refusal names, or null when its name cannot be shown. */
  entry?: string | null;
}
export type InstallResult = { ok: true; slug: string; installed: number | null } | InstallRefusal;

/** What Approve records and installs: the rendered files (T-0221), the episodes they rest on and the sections' digest. */
export interface SkillApproval {
  slug: string;
  version: number;
  files: readonly SkillFile[];
  episodes: readonly string[];
  digest: string;
}

const refuse = (reason: SkillInstallRefusalReason): InstallRefusal => ({ ok: false, reason });
/** A name from the disk reaches a refusal only in a shape that cannot carry a line break or a long text. */
const unexpected = (name: string): InstallRefusal => ({ ok: false, reason: "unexpected-entry", entry: SHOWN_NAME.test(name) ? name : null });
const failed = (error: unknown): InstallRefusal => ({ ok: false, reason: "unwritable", code: errorCode(error) });

/** Code-unit order, never locale order. */
const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

/** The installed folder's name: zaki- and the slug (LRN-2). */
export function skillFolderName(slug: string): string {
  return LEARNED_SKILL_NAME_PREFIX + slug;
}

let queue: Promise<unknown> = Promise.resolve();
/** Runs every install and Turn off one at a time in this process. */
function withInstallLock<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

type Folder = { ok: true; folder: string | null } | InstallRefusal;

/** Whether anything at all (a folder, a file, a link that points nowhere) has the name in the folder. */
async function anythingNamed(folder: string, name: string, deps: SkillInstallDeps): Promise<boolean> {
  try {
    await deps.store.check.lstat(path.join(folder, name));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** One real folder exactly at parent/name, made when `create`; anything else there (a link included) is named. */
async function folderIn(parent: string, name: string, create: boolean, deps: SkillInstallDeps): Promise<Folder> {
  const found = await childFolder(parent, name, false, deps.store);
  if (!found.ok) return unexpected(name);
  if (found.folder !== null || !create) return found;
  // A link that points nowhere reads as missing; making the folder would go through it.
  if (await anythingNamed(parent, name, deps)) return unexpected(name);
  const made = await childFolder(parent, name, true, deps.store);
  return made.ok ? made : unexpected(name);
}

/** The real .claude/skills/zaki-{slug}/ folder, or null when any level is missing and not `create`. */
async function skillFolder(root: string, slug: string, create: boolean, deps: SkillInstallDeps): Promise<Folder> {
  const realRoot = await realpathOrNull(deps.store.fs.realpath, root);
  if (realRoot === null) return refuse("not-found");
  let parent = realRoot;
  for (const name of [...SKILLS_HOME, skillFolderName(slug)]) {
    const found = await folderIn(parent, name, create, deps);
    if (!found.ok || found.folder === null) return found;
    parent = found.folder;
  }
  return { ok: true, folder: parent };
}

/**
 * Red-team rt1 B1: every name a version of the slug kept in know-how/skills/{slug}/ holds, read through the store.
 * These are the only names the plugin ever writes in zaki-{slug}/, so the only names it may remove; a version the
 * store refuses to read adds no name, which only narrows what may be removed.
 */
async function writtenNames(root: string, slug: string, deps: SkillInstallDeps): Promise<ReadonlySet<string>> {
  const names = new Set<string>();
  const listed = await listSkillVersions(root, slug, deps.store);
  if (!listed.ok) return names;
  for (const n of listed.versions) {
    const read = await deps.readVersion(root, slug, n, deps.store);
    if (read.ok) for (const file of read.files) names.add(file.name);
  }
  return names;
}

/**
 * The names of the files the plugin wrote in the skill's folder, SKILL.md first, or the first entry it did not
 * write, named: a name no version holds, in exactly that letter case, or anything but a plain file with one name.
 * The operating system's own files are skipped and never returned, so they are never deleted; a link or a folder
 * under such a name is refused like any other entry (rt1 S1).
 */
async function installedFiles(folder: string, written: ReadonlySet<string>, deps: SkillInstallDeps): Promise<{ ok: true; names: string[] } | InstallRefusal> {
  const names: string[] = [];
  for (const name of (await deps.store.fs.readdir(folder)).sort(cmp)) {
    const checked = await deps.store.check.lstat(path.join(folder, name));
    const plain = checked.isFile() && checked.nlink === 1;
    if (plain && isIgnoredSystemFileName(name)) continue;
    if (!plain || !written.has(name)) return unexpected(name);
    names.push(name);
  }
  return { ok: true, names: [...names.filter((name) => name === SKILL_MAIN_FILE), ...names.filter((name) => name !== SKILL_MAIN_FILE)] };
}

/** Removes the plugin's files by exact name, in the order given (SKILL.md first). */
async function removeFiles(folder: string, names: readonly string[], deps: SkillInstallDeps): Promise<void> {
  for (const name of names) await deps.store.fs.unlink(path.join(folder, name));
}

/** The files a version may install, or why not: checked whole before anything is written. */
function checkVersionFiles(files: readonly SkillFile[]): InstallRefusal | null {
  // Acceptance (T-0225 red-team): skill.md is SKILL.md on Mac and Windows disks.
  if (new Set(files.map((file) => file.name.toLowerCase())).size !== files.length) return refuse("name-collision");
  if (!files.every((file) => isSkillFileName(file.name)) || !files.some((file) => file.name === SKILL_MAIN_FILE)) return refuse("not-a-skill-version");
  return null;
}

async function installLocked(root: string, slug: string, n: number, deps: SkillInstallDeps): Promise<InstallResult> {
  const state = await readSkillsState(root, deps.store);
  if (!state.ok) return state;
  if (!(Object.hasOwn(state.state.skills, slug) ? state.state.skills[slug] : undefined)?.versions.some((version) => version.number === n)) return refuse("not-approved");
  const read = await deps.readVersion(root, slug, n, deps.store);
  if (!read.ok) return read;
  const bad = checkVersionFiles(read.files);
  if (bad !== null) return bad;
  try {
    const found = await skillFolder(root, slug, true, deps);
    if (!found.ok) return found;
    if (found.folder === null) return refuse("not-found");
    const folder = found.folder;
    const present = await installedFiles(folder, await writtenNames(root, slug, deps), deps);
    if (!present.ok) return present;
    await removeFiles(folder, present.names, deps);
    const ordered = [...read.files.filter((file) => file.name !== SKILL_MAIN_FILE), ...read.files.filter((file) => file.name === SKILL_MAIN_FILE)];
    for (const file of ordered) await deps.store.fs.writeFile(path.join(folder, file.name), file.text);
  } catch (error) {
    return failed(error);
  }
  const changed = await changeSkillsState(root, (current) => setInstalled(current, slug, n), deps.store);
  return changed.ok ? { ok: true, slug, installed: n } : changed;
}

/** The state with the slug's installed version set (an entry gone meanwhile fails the state's schema: nothing is written). */
function setInstalled(current: SkillsState, slug: string, installed: number | null): SkillsState {
  return { ...current, skills: { ...current.skills, [slug]: { ...((Object.hasOwn(current.skills, slug) ? current.skills[slug] : undefined) as (typeof current.skills)[string]), installed } } };
}

/** LRN-6, Use version n (and Approve's last step): installs approved version n of the slug in the skills home. */
export async function installVersion(root: string, slug: string, n: number, deps: SkillInstallDeps = nodeSkillInstallDeps): Promise<InstallResult> {
  if (!isSkillSlug(slug) || !isSkillVersionNumber(n)) return refuse("bad-shape");
  // The Zaki folder's own path is checked by the state read, the first thing done (mutation: a check here was shadowed).
  return withInstallLock(() => installLocked(root, slug, n, deps));
}

/**
 * LRN-6, Turn off: removes the skill's installed files and keeps every version; the folder goes only when empty.
 * With no state entry (state/skills.json gone, which reads as empty) the files the versions on disk name are still
 * removed and no state is written (rt1 S2); a state file that cannot be read refuses, as every change does.
 */
export async function turnOffSkill(root: string, slug: string, deps: SkillInstallDeps = nodeSkillInstallDeps): Promise<InstallResult> {
  if (!isSkillSlug(slug)) return refuse("bad-shape");
  return withInstallLock(async () => {
    const state = await readSkillsState(root, deps.store);
    if (!state.ok) return state;
    try {
      const found = await skillFolder(root, slug, false, deps);
      if (!found.ok) return found;
      if (found.folder !== null) {
        const present = await installedFiles(found.folder, await writtenNames(root, slug, deps), deps);
        if (!present.ok) return present;
        await removeFiles(found.folder, present.names, deps);
        if ((await deps.store.fs.readdir(found.folder)).length === 0) await deps.rmdir(found.folder);
      }
    } catch (error) {
      return failed(error);
    }
    if (!Object.hasOwn(state.state.skills, slug)) return { ok: true, slug, installed: null };
    const changed = await changeSkillsState(root, (current) => setInstalled(current, slug, null), deps.store);
    return changed.ok ? { ok: true, slug, installed: null } : changed;
  });
}

/**
 * LRN-5, Approve: writes the version (the store refuses anything but the next one), records it in state/skills.json,
 * then installs it. The skills.approve call that finds the card and calls this is T-0247's (server/skills/card-calls.ts).
 */
export async function approveSkill(root: string, approval: SkillApproval, deps: SkillInstallDeps = nodeSkillInstallDeps): Promise<InstallResult> {
  const { slug, version, files, episodes, digest } = approval;
  // The store checks the slug, the version and every file name before it builds any path or touches the disk.
  const written: { ok: true } | SkillRefusal = await writeSkillVersion(root, slug, version, files, deps.store);
  if (!written.ok) return written;
  const recorded = await changeSkillsState(
    root,
    (current) => {
      const entry = (Object.hasOwn(current.skills, slug) ? current.skills[slug] : undefined) ?? { installed: null, versions: [], never: false, lastUsed: null };
      const added = { number: version, approvedAt: deps.store.now().toISOString(), episodes: [...episodes], digest };
      return { ...current, skills: { ...current.skills, [slug]: { ...entry, versions: [...entry.versions, added] } } };
    },
    deps.store,
  );
  if (!recorded.ok) return recorded;
  return installVersion(root, slug, version, deps);
}

/** The two calls the task type page uses (T-0232): Turn off and Use version. Each parses its input here. */
export function createSkillHandlers(handlerDeps: ReadNoteHandlerDeps, deps: SkillInstallDeps = nodeSkillInstallDeps) {
  const answer = (result: InstallResult): SkillChangeOutput => {
    if (result.ok) return result;
    return result.reason === "unexpected-entry"
      ? { ok: false, reason: "skill-refused", refusal: result.reason, entry: result.entry ?? null }
      : { ok: false, reason: "skill-refused", refusal: result.reason };
  };
  return {
    turnOff: async (input: unknown): Promise<SkillChangeOutput> => {
      const { slug } = skillsTurnOffRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return { ok: false, reason: "settings-invalid" };
      return answer(await turnOffSkill(root.root, slug, deps));
    },
    useVersion: async (input: unknown): Promise<SkillChangeOutput> => {
      const { slug, version } = skillsUseVersionRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return { ok: false, reason: "settings-invalid" };
      return answer(await installVersion(root.root, slug, version, deps));
    },
  };
}
