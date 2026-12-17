// The skill store (BT-5h/T-0222: LRN-5, LRN-6, FLD-2). The plugin is the only writer of know-how/skills/ and
// state/skills.json (sessions are denied edits there by the shared settings file, version 6). Every approved version
// of a skill is kept at know-how/skills/{slug}/v{n}/ and never rewritten: a version is written only as the highest on
// disk plus one, into a fresh staging folder that is renamed to v{n} once every file is in it, so a write that fails or
// a process that stops mid-write never leaves a version that reads as whole (its staging folder stays, and listing
// counts it as unparsed; nothing is synced to disk before the rename, so a power loss is not covered). A slug, a
// version number and every file name are checked before any path is built; know-how/, skills/, the slug folder and
// the version folder must each be a real folder exactly where the store names it (no link), and a file must be a
// plain file with no other name, its name in exactly that letter case, at most the cap. state/skills.json is read and
// written through the proposals store's state-file helpers (1 MiB cap, a plain file by real path); a copy that cannot
// be read refuses every change, a version write included, and is never rewritten. Writes run one at a time.
import { createHash, randomBytes } from "node:crypto";
import { constants, promises as fsp } from "node:fs";
import path from "node:path";
import {
  EMPTY_SKILLS_STATE,
  isIgnoredSystemFileName,
  isSkillFileName,
  isSkillSlug,
  isSkillVersionNumber,
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_FILES,
  SKILL_MAIN_FILE,
  SKILLS_STATE_FILE,
  skillsStateSchema,
  versionFolderName,
  versionOfFolderName,
  type SkillFile,
  type SkillsState,
} from "../../shared/skills";
import { errorCode } from "../gather/notes";
import { readCapped, realpathOrNull } from "../notes-read";
import { isFullPath, isNamedInside, nodeWriteCheckFs, type WriteCheckFs } from "../permission-checks";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { childFolder } from "../task-types/store";
import { FileFull, readStateFile, writeStateFile } from "../task-types/proposals";

const KNOW_HOW = "know-how";
const SKILLS = "skills";

export const SKILL_REFUSALS = [
  "bad-shape",
  "too-large",
  "outside-zaki-folder",
  "not-found",
  "not-a-plain-file",
  "not-a-skill-version",
  "version-exists",
  "not-next",
  "invalid",
  "unreadable",
  "unwritable",
] as const;

export interface SkillRefusal {
  ok: false;
  reason: (typeof SKILL_REFUSALS)[number];
  code?: string;
}

/** The file operations the store uses; tests replace them to fault or record one call. */
export interface SkillStoreDeps {
  fs: StoreFs;
  check: WriteCheckFs;
  /** Opens a version's file to read it. */
  open: (file: string, flags: number) => Promise<fsp.FileHandle>;
  now: () => Date;
  /** The random part of a staging folder's name. */
  random: () => string;
}

export const nodeSkillStoreDeps: SkillStoreDeps = {
  fs: nodeStoreFs,
  check: nodeWriteCheckFs,
  open: (file, flags) => fsp.open(file, flags),
  now: () => new Date(),
  random: () => randomBytes(6).toString("hex"),
};

// Read-only, never following a link in the last part, never waiting on a pipe (as the task type store reads).
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

const refuse = (reason: SkillRefusal["reason"]): SkillRefusal => ({ ok: false, reason });
const failed = (reason: "unreadable" | "unwritable", error: unknown): SkillRefusal => ({ ok: false, reason, code: errorCode(error) });

/** Code-unit order, never locale order. */
const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

let queue: Promise<unknown> = Promise.resolve();

/** Runs every write of a version and every change of the state file one at a time in this process. */
function withSkillsLock<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * LRN-5 (the orchestrator's ruling Q3): the digest of a task type's Judgement calls and His usual corrections at
 * approval, kept on each version in state/skills.json. The one place it is computed: the SHA-256 of the two
 * sections' texts as a JSON pair, so text moved from one section to the other changes it.
 */
export function skillSectionsDigest(judgementCalls: string, usualCorrections: string): string {
  return createHash("sha256").update(JSON.stringify([judgementCalls, usualCorrections]), "utf8").digest("hex");
}

/** A Zaki folder named as a full path, whose own text names no other root (path.join turns "//" into "/"). */
const isZakiFolderPath = (root: string) => isFullPath(root) && isNamedInside(root, [root]);

type Folder = { ok: true; folder: string | null } | SkillRefusal;

/** The task type store's childFolder, its two refusals (a link, or not a folder) carried over as this store's. */
async function folderIn(parent: string, name: string, create: boolean, deps: SkillStoreDeps): Promise<Folder> {
  const found = await childFolder(parent, name, create, deps);
  if (found.ok) return found;
  return refuse(found.reason === "outside-zaki-folder" ? "outside-zaki-folder" : "not-found");
}

/** The real know-how/skills/{slug}/ folder, each level made one at a time when `create`. Throws on an unexpected error. */
async function slugFolder(root: string, slug: string, create: boolean, deps: SkillStoreDeps): Promise<Folder> {
  const realRoot = await realpathOrNull(deps.fs.realpath, root);
  if (realRoot === null) return { ok: true, folder: null };
  let parent = realRoot;
  for (const name of [KNOW_HOW, SKILLS, slug]) {
    const found = await folderIn(parent, name, create, deps);
    if (!found.ok || found.folder === null) return found;
    parent = found.folder;
  }
  return { ok: true, folder: parent };
}

/** Whether anything at all (a folder, a file, a link) has the name in the folder. */
async function anythingNamed(folder: string, name: string, deps: SkillStoreDeps): Promise<boolean> {
  try {
    await deps.check.lstat(path.join(folder, name));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** The highest version any entry's name spells, whatever the entry is; 0 when none does. */
async function highestVersion(folder: string, deps: SkillStoreDeps): Promise<number> {
  return Math.max(0, ...(await deps.fs.readdir(folder)).map((name) => versionOfFolderName(name) ?? 0));
}

/** The files, checked whole before any path is built: "bad-shape" or "too-large", or null when they may be written. */
function checkFiles(files: readonly SkillFile[]): SkillRefusal | null {
  // No file at all is refused below, as a version with no SKILL.md.
  if (!Array.isArray(files) || files.length > MAX_SKILL_FILES) return refuse("bad-shape");
  const seen = new Set<string>();
  for (const file of files) {
    if (typeof file?.text !== "string" || !isSkillFileName(file.name)) return refuse("bad-shape");
    // The name rule admits only SKILL.md and lower-case names, so no two allowed names differ by letter case alone.
    if (seen.has(file.name)) return refuse("bad-shape");
    seen.add(file.name);
    // Text that does not survive UTF-8 (a lone surrogate) would not read back as written.
    if (Buffer.from(file.text, "utf8").toString("utf8") !== file.text) return refuse("bad-shape");
  }
  if (!files.some((file) => file.name === SKILL_MAIN_FILE)) return refuse("bad-shape");
  if (files.some((file) => Buffer.byteLength(file.text, "utf8") > MAX_SKILL_FILE_BYTES)) return refuse("too-large");
  return null;
}

/** The state file parsed, or null when it cannot be read or does not parse. Never throws. */
function readState(root: string, deps: SkillStoreDeps): Promise<SkillsState | null> {
  return readStateFile(root, deps.fs, SKILLS_STATE_FILE, (value) => {
    const parsed = skillsStateSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  }, EMPTY_SKILLS_STATE);
}

/**
 * LRN-5: writes an approved skill's files as version n of the slug. n must be the highest version on disk plus one;
 * an existing v{n} is never rewritten. Refused while state/skills.json cannot be read (no version is written whose
 * approval cannot be recorded).
 */
export async function writeSkillVersion(
  root: string,
  slug: string,
  n: number,
  files: readonly SkillFile[],
  deps: SkillStoreDeps = nodeSkillStoreDeps,
): Promise<{ ok: true; version: number } | SkillRefusal> {
  if (!isSkillSlug(slug) || !isSkillVersionNumber(n)) return refuse("bad-shape");
  const bad = checkFiles(files);
  if (bad !== null) return bad;
  if (!isZakiFolderPath(root)) return refuse("outside-zaki-folder");
  const target = versionFolderName(n);
  return withSkillsLock(async () => {
    if ((await readState(root, deps)) === null) return refuse("unreadable");
    let folder: string;
    try {
      const existing = await slugFolder(root, slug, false, deps);
      if (!existing.ok) return existing;
      if (existing.folder !== null && (await anythingNamed(existing.folder, target, deps))) return refuse("version-exists");
      const highest = existing.folder === null ? 0 : await highestVersion(existing.folder, deps);
      if (n !== highest + 1) return refuse("not-next");
      const made = await slugFolder(root, slug, true, deps);
      if (!made.ok) return made;
      if (made.folder === null) return refuse("not-found");
      folder = made.folder;
    } catch (error) {
      return failed("unwritable", error);
    }
    try {
      const stagingName = `.${target}-${deps.random()}.partial`;
      await deps.fs.mkdir(path.join(folder, stagingName), { recursive: true });
      const staging = await folderIn(folder, stagingName, false, deps);
      if (!staging.ok) return staging;
      if (staging.folder === null || (await deps.fs.readdir(staging.folder)).length !== 0) return refuse("unwritable");
      // Each file is created, never opened over something already there.
      for (const file of files) await deps.fs.writeFile(path.join(staging.folder, file.name), file.text);
      if (await anythingNamed(folder, target, deps)) return refuse("version-exists");
      await deps.fs.rename(staging.folder, path.join(folder, target));
      return { ok: true, version: n };
    } catch (error) {
      return failed("unwritable", error);
    }
  });
}

/** LRN-6: every version of a slug, in number order, and a count of every other entry (a staging folder included). */
export async function listSkillVersions(
  root: string,
  slug: string,
  deps: SkillStoreDeps = nodeSkillStoreDeps,
): Promise<{ ok: true; versions: number[]; unparsed: number } | SkillRefusal> {
  if (!isSkillSlug(slug)) return refuse("bad-shape");
  if (!isZakiFolderPath(root)) return refuse("outside-zaki-folder");
  try {
    const found = await slugFolder(root, slug, false, deps);
    if (!found.ok) return found;
    if (found.folder === null) return { ok: true, versions: [], unparsed: 0 };
    const versions: number[] = [];
    let unparsed = 0;
    for (const name of await deps.fs.readdir(found.folder)) {
      if (isIgnoredSystemFileName(name)) continue;
      const n = versionOfFolderName(name);
      if (n !== null && (await deps.check.lstat(path.join(found.folder, name))).isDirectory()) versions.push(n);
      else unparsed += 1;
    }
    versions.sort((a, b) => a - b);
    return { ok: true, versions, unparsed };
  } catch (error) {
    return failed("unreadable", error);
  }
}

/**
 * Reads one file of a version: a plain file with no other name, at most the cap. Its name comes from the folder's own
 * listing, so it is already in the letter case on disk.
 */
async function readFileIn(folder: string, name: string, deps: SkillStoreDeps): Promise<{ ok: true; text: string } | SkillRefusal> {
  const file = path.join(folder, name);
  const checked = await deps.check.lstat(file);
  if (!checked.isFile() || checked.nlink !== 1) return refuse("not-a-plain-file");
  let handle: fsp.FileHandle;
  try {
    handle = await deps.open(file, READ_FLAGS);
  } catch (error) {
    // A link swapped in after the check: O_NOFOLLOW refuses to open it.
    if ((error as NodeJS.ErrnoException).code === "ELOOP") return refuse("not-a-plain-file");
    throw error;
  }
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1) return refuse("not-a-plain-file");
    const read = await readCapped(handle, MAX_SKILL_FILE_BYTES);
    if (read.truncated) return refuse("too-large");
    return { ok: true, text: read.text };
  } finally {
    await handle.close();
  }
}

/**
 * LRN-6: reads version n whole, SKILL.md first and then the reference files in name order. A version holding any
 * entry the plugin does not write, or no SKILL.md, is refused rather than read in part.
 */
export async function readSkillVersion(
  root: string,
  slug: string,
  n: number,
  deps: SkillStoreDeps = nodeSkillStoreDeps,
): Promise<{ ok: true; files: SkillFile[] } | SkillRefusal> {
  if (!isSkillSlug(slug) || !isSkillVersionNumber(n)) return refuse("bad-shape");
  if (!isZakiFolderPath(root)) return refuse("outside-zaki-folder");
  try {
    const found = await slugFolder(root, slug, false, deps);
    if (!found.ok) return found;
    if (found.folder === null) return refuse("not-found");
    const version = await folderIn(found.folder, versionFolderName(n), false, deps);
    if (!version.ok) return version;
    if (version.folder === null) return refuse("not-found");
    const names = (await deps.fs.readdir(version.folder)).filter((name) => !isIgnoredSystemFileName(name));
    if (names.length > MAX_SKILL_FILES || !names.every(isSkillFileName) || !names.includes(SKILL_MAIN_FILE)) return refuse("not-a-skill-version");
    const ordered = [SKILL_MAIN_FILE, ...names.filter((name) => name !== SKILL_MAIN_FILE).sort(cmp)];
    const files: SkillFile[] = [];
    for (const name of ordered) {
      const read = await readFileIn(version.folder, name, deps);
      if (!read.ok) return read;
      files.push({ name, text: read.text });
    }
    return { ok: true, files };
  } catch (error) {
    return failed("unreadable", error);
  }
}

/** LRN-6: the per-skill state; a missing file is the empty state, and one that cannot be read or parsed is refused. */
export async function readSkillsState(root: string, deps: SkillStoreDeps = nodeSkillStoreDeps): Promise<{ ok: true; state: SkillsState } | SkillRefusal> {
  if (!isZakiFolderPath(root)) return refuse("outside-zaki-folder");
  const state = await readState(root, deps);
  return state === null ? refuse("unreadable") : { ok: true, state };
}

/**
 * LRN-6: reads the state under the lock, then writes the state `change` makes of it, parsed first. A file that cannot
 * be read is refused and never rewritten.
 */
export async function changeSkillsState(
  root: string,
  change: (state: SkillsState) => SkillsState,
  deps: SkillStoreDeps = nodeSkillStoreDeps,
): Promise<{ ok: true; state: SkillsState } | SkillRefusal> {
  if (!isZakiFolderPath(root)) return refuse("outside-zaki-folder");
  return withSkillsLock(async () => {
    const current = await readState(root, deps);
    if (current === null) return refuse("unreadable");
    let changed: SkillsState;
    try {
      changed = change(current);
    } catch {
      // A change that throws writes nothing (red-team rt1 N3).
      return refuse("invalid");
    }
    const next = skillsStateSchema.safeParse(changed);
    if (!next.success) return refuse("invalid");
    try {
      await writeStateFile(root, deps.fs, deps.now, SKILLS_STATE_FILE, JSON.stringify(next.data, null, 2) + "\n");
      return { ok: true, state: next.data };
    } catch (error) {
      return error instanceof FileFull ? refuse("too-large") : failed("unwritable", error);
    }
  });
}
