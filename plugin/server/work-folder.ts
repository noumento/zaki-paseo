// The working folder each moved background job starts in (BT-5b/T-0126: SRC-12). Claude Code reads, globs and
// greps inside a session's working folder without asking (T-0114 red-team round 2, B1; T-0120 (d)), so the
// gather, onboarding and find-connectors sessions start in a folder the plugin makes OUTSIDE the Zaki folder,
// where every read and write of the Zaki folder is asked and reaches the job's judge (T-0120 (d), measured in a
// throwaway folder; to be confirmed in the walk). Reads inside this folder are still not asked, so it holds only
// what the job needs: the shared deny rules (no allow list, so no rule the plugin writes allows a connector tool
// or a read) and the job's skill, byte for byte the registry's templates. A job that needs no connector (the learning
// run, and the dry run and prepare run below) also denies every MCP tool with one rule, mcp__*: T-0252 measured that a deny in the
// work folder's settings beats an allow in his own Claude Code settings and leaves the tool absent from the session,
// and that this one rule removes his claude.ai connectors and Paseo's own mcp__paseo__ tools (BT-5i/T-0266).
// mcp__* does not name the three tools that list and read a connected server's resources, so these jobs deny
// each of them by name too (BT-5i/T-0272). Every job denies the tools that reach past the folder through the shared
// deny rules (BT-5i/T-0273).
//
// The folder is <app data>/zaki-paseo/sessions/<job>-<12 hex of the sha256 of its files>: one per job type and
// template content, so a plugin upgrade starts in a fresh folder and an older one is left as it is. The app-data
// folder is the platform's per-user one: it is not cleaned under a running session as a temporary folder is.
//
// Before each run the plugin checks the folder lies outside the Zaki folder by real path, in both directions,
// before it makes anything; makes each of its own levels and refuses one that is a link; replaces a plain file
// whose bytes differ from the template (a temporary file, then a rename) and reads it back; and refuses a file
// that is a link or has a second name, a real path that changed, or a file that still differs after the replace.
// Several gathers may start at once and share the folder, so prepares of one folder run one at a time.
import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { runIdSchema } from "../shared/gather";
import { isInside, resolveExisting } from "./folder";
import { checkPrepareInputs, PREPARE_OUTPUT_FOLDER, prepareSkillFolder, type PrepareInputFile, type PrepareSkill } from "./prepare/request";
import { checkDraftFiles, DRY_RUN_SKILL_FOLDER, type DraftFile } from "./skills/dry-run/request";
import { SHARED_DENY_RULES } from "./templates/claude-settings";
import { GATHER_SKILL_PATH } from "./templates/gather-skill";
import { LEARNING_SKILL_PATH } from "./templates/learning-skill";
import { ONBOARDING_SKILL_PATH } from "./templates/onboarding-skill";
import { TEMPLATES, type TemplateRegistry } from "./templates/registry";

export type WorkJob = "gather" | "onboarding" | "find-connectors" | "learning" | "prepare";

export interface WorkFile {
  /** Relative to the working folder, forward slashes only. */
  readonly path: string;
  readonly content: string;
}

const SETTINGS_PATH = ".claude/settings.json";

/** The working folder's Claude Code settings: the shared deny rules only. */
export const WORK_SETTINGS_BODY = JSON.stringify({ permissions: { deny: SHARED_DENY_RULES } }, null, 2) + "\n";

/** The one deny rule that removes every MCP tool from a session (BT-5i/T-0266, measured by T-0252). */
const NO_MCP_TOOLS_RULE = "mcp__*";

/** The tools that list and read a connected server's resources, which mcp__* does not name (BT-5i/T-0272). */
const MCP_RESOURCE_TOOLS = ["ListMcpResourcesTool", "ReadMcpResourceTool", "ReadMcpResourceDirTool"];

/** The settings of a job that needs no connector: the shared deny rules, the MCP deny and the resource tools, no allow list. */
export const NO_MCP_WORK_SETTINGS_BODY =
  JSON.stringify({ permissions: { deny: [...SHARED_DENY_RULES, NO_MCP_TOOLS_RULE, ...MCP_RESOURCE_TOOLS] } }, null, 2) + "\n";

/** Each job's settings. Gather and onboarding read through his connectors; the find lists them with ToolSearch. */
const SETTINGS_OF: Record<WorkJob, string> = {
  gather: WORK_SETTINGS_BODY,
  onboarding: WORK_SETTINGS_BODY,
  "find-connectors": WORK_SETTINGS_BODY,
  learning: NO_MCP_WORK_SETTINGS_BODY,
  // BT-5i/T-0261 (TRU-4, TRU-5): the prepare run reads only the copies the plugin places in its own folder.
  prepare: NO_MCP_WORK_SETTINGS_BODY,
};

/** Every job the settings table declares: the shared-folder jobs, and the prepare run, whose own folder takes these settings. */
export const WORK_JOBS = Object.keys(SETTINGS_OF) as readonly WorkJob[];

const SKILL_OF: Record<WorkJob, string | null> = {
  gather: GATHER_SKILL_PATH,
  onboarding: ONBOARDING_SKILL_PATH,
  // The find's whole instruction is its system prompt (T-0124 ruling Q1).
  "find-connectors": null,
  // DRM-2 (BT-5g/T-0206): the learning run, started outside the Zaki folder like gather.
  learning: LEARNING_SKILL_PATH,
  // Each prepare run gets its own fresh folder (preparePrepareFolder), with these settings and the plugin's copies.
  prepare: null,
};

/** The per-user app-data folder: Application Support on macOS, AppData\Local on Windows, .local/share elsewhere. */
export function appDataFor(platform: NodeJS.Platform, home: string): string {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  if (platform === "darwin") return pathApi.join(home, "Library", "Application Support");
  if (platform === "win32") return pathApi.join(home, "AppData", "Local");
  return pathApi.join(home, ".local", "share");
}

/** The files a job's working folder holds, in the order they are written. Throws when the registry lacks the skill. */
export function workFilesFor(job: WorkJob, registry: TemplateRegistry = TEMPLATES): WorkFile[] {
  const files: WorkFile[] = [{ path: SETTINGS_PATH, content: SETTINGS_OF[job] }];
  const skill = SKILL_OF[job];
  if (skill !== null) {
    const entry = registry.files.find((file) => file.path === skill);
    if (!entry) throw new Error(`Zaki has no template for ${skill}`);
    files.push({ path: skill, content: entry.content });
  }
  return files;
}

/** The folders the plugin makes under the app-data folder, down to the working folder. */
function workLevels(job: WorkJob, registry: TemplateRegistry): string[] {
  const digest = createHash("sha256").update(JSON.stringify(workFilesFor(job, registry)), "utf8").digest("hex").slice(0, 12);
  return ["zaki-paseo", "sessions", `${job}-${digest}`];
}

export function workFolderFor(appData: string, job: WorkJob, registry: TemplateRegistry = TEMPLATES): string {
  return path.join(appData, ...workLevels(job, registry));
}

/** The file operations a prepare uses; a test replaces one to fault it. */
export interface WorkFolderFs {
  mkdir(folder: string): Promise<void>;
  lstat(file: string): Promise<{ isFile(): boolean; isDirectory(): boolean; nlink: number }>;
  realpath(file: string): Promise<string>;
  readFile(file: string): Promise<Buffer>;
  /** Creates a new file; fails when one is there. */
  writeNew(file: string, content: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(file: string): Promise<void>;
}

const nodeFs: WorkFolderFs = {
  mkdir: async (folder) => void (await mkdir(folder)),
  lstat: (file) => lstat(file),
  realpath: (file) => realpath(file),
  readFile: (file) => readFile(file),
  writeNew: (file, content) => writeFile(file, content, { flag: "wx" }),
  rename: (from, to) => rename(from, to),
  remove: (file) => rm(file, { force: true }),
};

export type WorkFolderResult = { ok: true; folder: string } | { ok: false; message: string };

export interface PrepareWorkFolderInput {
  /** The resolved Zaki folder (SET-3). */
  zakiFolder: string;
  /** appDataFor's answer for this machine. */
  appData: string;
  job: WorkJob;
  /** How refusals name the job: "Gather", "Onboarding", "Finding connectors". */
  title: string;
  log(line: string): void;
  registry?: TemplateRegistry;
  fs?: Partial<WorkFolderFs>;
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code ?? "unknown error";
const sameFolder = (a: string, b: string) => path.relative(a, b) === "";
/** Whether either folder is the other or inside it. */
const overlaps = (a: string, b: string) => isInside(a, b) || isInside(b, a);

class Refusal extends Error {}

/** The refusal when the folder's real path changed while it was being made. */
export function workFolderChangedMessage(title: string): string {
  return `${title} did not start: Zaki's work folder changed while Zaki was making it. Try again.`;
}

/** The last work queued on each working folder, settled either way: one entry for each folder a job has used. */
const queues = new Map<string, Promise<void>>();

/**
 * Runs work on a working folder only after every work queued on that same folder before it has settled, in the
 * order it was queued; work on another folder does not wait. A throw is passed to its caller and does not stop
 * the queue.
 */
export function inWorkFolderQueue<T>(folder: string, work: () => Promise<T>): Promise<T> {
  const before = queues.get(folder) ?? Promise.resolve();
  const run = before.then(work);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(folder, settled);
  return run;
}

/**
 * Prepares one at a time for each working folder. Every gather, onboarding and find runs in the one daemon, and
 * on Windows prepares of one folder that overlapped refused to start (CI run 47681257729), so they never overlap.
 */
export async function prepareWorkFolder(input: PrepareWorkFolderInput): Promise<WorkFolderResult> {
  return inWorkFolderQueue(workFolderFor(input.appData, input.job, input.registry), () => prepareNow(input));
}

async function prepareNow(input: PrepareWorkFolderInput): Promise<WorkFolderResult> {
  const registry = input.registry ?? TEMPLATES;
  const made = await makeFolder(input, workLevels(input.job, registry), workFilesFor(input.job, registry), false);
  return made.ok ? { ok: true, folder: made.folder } : made;
}

/** What makeFolder needs: the Zaki and app-data folders, the job's title in refusals, the log and an fs to fault. */
type MakeFolderInput = Pick<PrepareWorkFolderInput, "zakiFolder" | "appData" | "title" | "log" | "fs">;

/**
 * Makes the folder the levels name under the app-data folder, with the files, and checks it (the comment at the top).
 * With `fresh`, the last level must be new: an existing one, a link included, refuses before anything is written in it.
 * `folders` names empty folders to make inside it, relative to it with forward slashes, under the same checks.
 */
async function makeFolder(
  input: MakeFolderInput,
  levels: readonly string[],
  files: readonly WorkFile[],
  fresh: boolean,
  folders: readonly string[] = [],
): Promise<DryRunFolderResult> {
  const fs: WorkFolderFs = { ...nodeFs, ...input.fs };
  const folder = path.join(input.appData, ...levels);
  const refuse = (message: string): never => {
    throw new Refusal(`${input.title} did not start: ${message}`);
  };
  const overlapping = () =>
    refuse(`Zaki starts it in its own folder, ${folder}, which must not be inside the Zaki folder or contain it. Choose a Zaki folder somewhere else in Settings.`);
  const linked = (at: string) => refuse(`${at} is a link to another place, so Zaki will not work there. Delete ${at} and try again.`);
  try {
    const realZaki = await fs.realpath(input.zakiFolder);
    // Before anything is made: by the text as named, and by where the folder would really be.
    if (overlaps(path.resolve(input.zakiFolder), path.resolve(folder))) overlapping();
    const expected = resolveExisting(path.resolve(folder));
    if (overlaps(realZaki, expected)) overlapping();
    await mkdir(input.appData, { recursive: true });
    const realAppData = await fs.realpath(input.appData);
    // Each of the plugin's own levels: made one at a time, never a link, exactly where it was named.
    const made = async (relLevels: string[], mustBeNew = false) => {
      const at = path.join(input.appData, ...relLevels);
      try {
        await fs.mkdir(at);
      } catch (error) {
        if (codeOf(error) !== "EEXIST") throw error;
        if (mustBeNew) refuse(`its work folder ${at} already exists. Try again.`);
      }
      if (!(await fs.lstat(at)).isDirectory()) linked(at);
      if (!sameFolder(path.join(realAppData, ...relLevels), await fs.realpath(at))) linked(at);
    };
    for (let index = 1; index <= levels.length; index++) await made(levels.slice(0, index), fresh && index === levels.length);
    const realFolder = await fs.realpath(folder);
    if (!sameFolder(expected, realFolder)) throw new Refusal(workFolderChangedMessage(input.title));
    if (overlaps(realZaki, realFolder)) overlapping();
    for (const file of files) {
      const parts = file.path.split("/");
      for (let index = 1; index < parts.length; index++) await made([...levels, ...parts.slice(0, index)]);
      await ensureFile(fs, path.join(folder, ...parts), file.content, input.log, linked, refuse);
    }
    for (const empty of folders) {
      const parts = empty.split("/");
      for (let index = 1; index <= parts.length; index++) await made([...levels, ...parts.slice(0, index)]);
    }
    return { ok: true, folder, realFolder };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, message: error.message };
    return { ok: false, message: `${input.title} did not start: Zaki could not make its work folder ${folder} (${codeOf(error)}).` };
  }
}

/** How many times a look is repeated when another process's rename replaced the file while it was looked at. */
const LOOKS = 5;

/**
 * What stands at a path: nothing, a plain file with one name, or something else. Never follows a link. A plain
 * file with no name left (a link count of 0) was replaced by a rename while it was looked at: prepares in this
 * process run one at a time, so only another process's rename does that now. The look is repeated, at most
 * LOOKS times.
 */
async function standing(fs: WorkFolderFs, file: string): Promise<"missing" | "file" | "other"> {
  for (let look = 1; ; look++) {
    try {
      const stats = await fs.lstat(file);
      if (stats.isFile() && stats.nlink === 0 && look < LOOKS) continue;
      return stats.isFile() && stats.nlink === 1 ? "file" : "other";
    } catch (error) {
      if (codeOf(error) === "ENOENT") return "missing";
      throw error;
    }
  }
}

async function ensureFile(
  fs: WorkFolderFs,
  file: string,
  content: string,
  log: (line: string) => void,
  linked: (at: string) => never,
  refuse: (message: string) => never,
): Promise<void> {
  const bytes = Buffer.from(content, "utf8");
  const before = await standing(fs, file);
  if (before === "other") linked(file);
  if (before === "file" && (await fs.readFile(file)).equals(bytes)) return;
  // A whole new file under a name nobody else uses, then a rename: a reader never sees half a file, and several
  // prepares at once each rename the same bytes into place.
  const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await fs.writeNew(temporary, content);
    await fs.rename(temporary, file);
  } catch {
    // Windows refuses a rename over a file another process holds open; the check below decides.
  } finally {
    await fs.remove(temporary);
  }
  if (before === "file") log(`zaki-paseo: replaced ${file}, because it was not the file Zaki wrote`);
  if ((await standing(fs, file)) !== "file" || !(await fs.readFile(file)).equals(bytes)) refuse(`Zaki could not write ${file}. Try again.`);
}

// BT-5h/T-0225 (LRN-3): the dry run's own work folder, one per run, <app data>/zaki-paseo/dry-runs/<run id>, because the
// shared folder above holds only registry skills. It holds the deny-only settings with the MCP deny (BT-5i/T-0266)
// and the draft's files under .claude/skills/zaki-draft/, written and read back byte for byte. The run folder must be
// new, so nothing planted in it before the run (a link, an output file) is ever used; every other check is the shared
// folder's.

/** The folder the draft is copied into, as levels below the run folder. */
const DRY_RUN_SKILL_LEVELS = DRY_RUN_SKILL_FOLDER.split("/");

export interface PrepareDryRunFolderInput {
  /** The resolved Zaki folder (SET-3). */
  zakiFolder: string;
  /** appDataFor's answer for this machine. */
  appData: string;
  /** The dry run's run id, which names its folder. */
  runId: string;
  /** The rendered draft (T-0221): SKILL.md and its reference files, checked by checkDraftFiles. */
  files: readonly DraftFile[];
  log(line: string): void;
  fs?: Partial<WorkFolderFs>;
}

/** The folder made, as named and by the real path read after it was made (the judge's scope, permission.ts). */
export type DryRunFolderResult = { ok: true; folder: string; realFolder: string } | { ok: false; message: string };

const DRY_RUN_TITLE = "The dry run";

export function dryRunFolderFor(appData: string, runId: string): string {
  return path.join(appData, "zaki-paseo", "dry-runs", runId);
}

/** Makes and checks one dry run's fresh folder outside the Zaki folder, with the draft copied in byte for byte. */
export async function prepareDryRunFolder(input: PrepareDryRunFolderInput): Promise<DryRunFolderResult> {
  // The run id names a folder and each draft name a file, so each is checked before anything is made.
  if (!runIdSchema.safeParse(input.runId).success) return { ok: false, message: `${DRY_RUN_TITLE} did not start: its run id is not valid.` };
  const draft = checkDraftFiles(input.files);
  if (!draft.ok) return { ok: false, message: `${DRY_RUN_TITLE} did not start: ${draft.message}` };
  const files: WorkFile[] = [
    { path: SETTINGS_PATH, content: NO_MCP_WORK_SETTINGS_BODY },
    ...input.files.map((file) => ({ path: [...DRY_RUN_SKILL_LEVELS, file.path].join("/"), content: file.content })),
  ];
  return makeFolder({ ...input, title: DRY_RUN_TITLE }, ["zaki-paseo", "dry-runs", input.runId], files, true);
}

// BT-5i/T-0261 (TRU-4, TRU-5): the prepare run's own work folder, one per run, <app data>/zaki-paseo/prepare-runs/<run id>.
// It holds the prepare job's settings (SETTINGS_OF above), the input copies the
// plugin made under input/ and the approved skill under .claude/skills/zaki-{slug}/, each written and read back byte for
// byte, and an empty output/, the only folder the session may write in (prepare/permission.ts). Every name is one the
// plugin makes, checked by checkPrepareInputs before anything is made. The run folder must be new, so nothing planted
// in it before the run (a link, an output file) is ever used; every other check is the shared folder's.

const PREPARE_TITLE = "The prepare run";

export interface PreparePrepareFolderInput {
  /** The resolved Zaki folder (SET-3). */
  zakiFolder: string;
  /** appDataFor's answer for this machine. */
  appData: string;
  /** The prepare run's run id, which names its folder. */
  runId: string;
  /** The input copies, under the names the plugin makes (isPrepareInputPath). */
  inputs: readonly PrepareInputFile[];
  /** The approved skill, or null when the task type has none. */
  skill: PrepareSkill | null;
  log(line: string): void;
  fs?: Partial<WorkFolderFs>;
}

export function prepareRunFolderFor(appData: string, runId: string): string {
  return path.join(appData, "zaki-paseo", "prepare-runs", runId);
}

/** Makes and checks one prepare run's fresh folder outside the Zaki folder, with the copies in and an empty output/. */
export async function preparePrepareFolder(input: PreparePrepareFolderInput): Promise<DryRunFolderResult> {
  // The run id names a folder and each input a file, so each is checked before anything is made.
  if (!runIdSchema.safeParse(input.runId).success) return { ok: false, message: `${PREPARE_TITLE} did not start: its run id is not valid.` };
  const checked = checkPrepareInputs(input.inputs, input.skill);
  if (!checked.ok) return { ok: false, message: `${PREPARE_TITLE} did not start: ${checked.message}` };
  const skill = input.skill;
  const skillFiles = skill === null ? [] : skill.files.map((file) => ({ path: `${prepareSkillFolder(skill.slug)}/${file.path}`, content: file.content }));
  const files: WorkFile[] = [...workFilesFor("prepare"), ...input.inputs.map((file) => ({ path: file.path, content: file.content })), ...skillFiles];
  return makeFolder({ ...input, title: PREPARE_TITLE }, ["zaki-paseo", "prepare-runs", input.runId], files, true, [PREPARE_OUTPUT_FOLDER]);
}
