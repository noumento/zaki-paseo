// Copy-back of a prepare run's output into drafts/{task id}/ in the Zaki folder (BT-5i/T-0262: TRU-4, FLD-2; critical
// path 2). The runner (run.ts) calls it once, when the run's session has ended idle. It is the only writer of drafts/.
//
// Under the task write lock, so no move, Undo or compile merge lands between the checks and the writes (T-0268 rt1 N4):
// 1. The task and its kind of work are read afresh: the task must still be in To do, tagged with the kind of work the
//    run was started for, with no drafts yet, never started by him (no started time, no session; T-0269) and kept on
//    or after the level was set; the page must still be on, at finished work. Otherwise nothing is copied.
// 2. The run's output/ must be a real folder exactly where the run folder names it. Each entry is checked on its own,
//    and one that fails is refused, counted and logged, and nothing of it is copied: a name that is not the output shape
//    (isPrepareOutputName, checked before any path is built from it), anything but a plain file with no other name, a
//    file over 256 KiB, text that is not UTF-8. what-i-did.md is taken first, then the others by name, at most 10 in
//    all; the rest are refused as past the cap. Each file taken goes through the secret pass (GTH-13), and the redacted
//    text is what lands. With no usable what-i-did.md nothing is copied.
// 3. drafts/ must be a real folder in the Zaki folder (made when an older folder has none) and drafts/{task id} must not
//    exist. The files are written into a staging folder in drafts/, which is then renamed to drafts/{task id}; a failure
//    before the rename leaves the staging folder and no drafts/{task id}. Then the task records the names (drafts).
import path from "node:path";
import { isTaskId, type Task } from "../../shared/tasks";
import { RUN_ID_PATTERN } from "../../shared/gather";
import type { TaskTypePage } from "../../shared/task-types";
import { redactText } from "../gather/redact";
import { realpathOrNull } from "../notes-read";
import { nodeWriteCheckFs, type WriteCheckFs } from "../permission-checks";
import { nodeStoreFs, RENAME_RETRY_CODES, RENAME_RETRY_WAITS_MS, type StoreFs, type Wait } from "../runs-store";
import { childFolder, nodeTaskTypeStoreDeps, readTaskType, type TaskTypeStoreDeps } from "../task-types/store";
import { withTaskWriteLock } from "../tasks/lock";
import { nodeTaskStoreDeps, readTask, type TaskStoreDeps, writeTask } from "../tasks/store";
import { isPrepareOutputName, PREPARE_OUTPUT_FOLDER, PREPARE_WHAT_I_DID_FILE } from "./request";

/** FLD-2: the folder copy-back writes, relative to the Zaki folder. */
export const DRAFTS_FOLDER = "drafts";
/** TRU-4 (Part N planning notes): at most 10 files of at most 256 KiB each. */
export const MAX_DRAFT_FILES = 10;
export const MAX_DRAFT_FILE_BYTES = 256 * 1024;

export interface CopyBackInput {
  /** The resolved Zaki folder, already checked by the folder rules (SET-3). */
  zakiFolder: string;
  taskId: string;
  /** The kind of work the run was started for. */
  slug: string;
  runId: string;
  /** The run folder's real path, as preparePrepareFolder answered it. */
  realRunFolder: string;
}

/** ok: the names that landed (in name order), the files refused and the secrets removed. */
export type CopyBackResult = { ok: true; files: string[]; refused: number; redacted: number } | { ok: false; reason: string; refused: number };

export interface CopyBackDeps {
  now(): Date;
  log(line: string): void;
  fs: StoreFs;
  check: WriteCheckFs;
  tasks: TaskStoreDeps;
  /** The pause between rename attempts (rt1 S2). */
  wait: Wait;
}

export const nodeCopyBackDeps: CopyBackDeps = {
  now: () => new Date(),
  log: (line) => console.error(line),
  fs: nodeStoreFs,
  check: nodeWriteCheckFs,
  tasks: nodeTaskStoreDeps,
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

const NOT_KEPT = "The prepare run's drafts were not kept: ";
const TASK_UNREAD = NOT_KEPT + "the task could not be read.";
const NOT_TODO = NOT_KEPT + "the task left To do while the run worked.";
const RETAGGED = NOT_KEPT + "the task's kind of work changed while the run worked.";
const PAGE_UNREAD = NOT_KEPT + "the kind of work's page could not be read.";
const OFF = NOT_KEPT + "the kind of work was turned off while the run worked.";
const NOT_FINISHED = NOT_KEPT + "the kind of work is no longer at finished work.";
const KEPT_BEFORE = NOT_KEPT + "the task was kept before the kind of work's level was set.";
const HAS_DRAFTS = NOT_KEPT + "the task already has drafts.";
const STARTED = NOT_KEPT + "the task was started while the run worked.";
const OUTPUT_UNREAD = NOT_KEPT + "the run's output folder could not be read.";
const NO_WHAT_I_DID = NOT_KEPT + "the run wrote no usable what-i-did.md.";
const DRAFTS_FOLDER_BAD = NOT_KEPT + "the drafts folder in the Zaki folder could not be used.";
const EXISTS = NOT_KEPT + "drafts for this task already exist.";
const UNWRITABLE = NOT_KEPT + "the drafts could not be written.";
const TASK_UNWRITTEN = NOT_KEPT + "the drafts were written, but the task could not be marked.";

/**
 * TRU-4 (Part N planning notes): a task kept on or after the moment its kind of work's level was set, so raising a level
 * never spends his allowance on an older backlog. A task never kept, or a level he never set, answers false.
 */
export function keptAfterLevel(task: Pick<Task, "kept">, page: Pick<TaskTypePage, "trustSet">): boolean {
  if (task.kept === undefined || page.trustSet === undefined) return false;
  return Date.parse(task.kept) >= Date.parse(page.trustSet);
}

type Taken = { name: string; text: string };

/** childFolder's file operations: this copy's own, so a test that faults one faults every folder step. */
const folderDeps = (deps: CopyBackDeps): TaskTypeStoreDeps => ({ fs: deps.fs, check: deps.check, open: nodeTaskTypeStoreDeps.open });

const UTF8 = new TextDecoder("utf-8", { fatal: true });

/** Whether anything at all (a folder, a file, a link) has the name in the folder. */
async function anythingNamed(folder: string, name: string, check: WriteCheckFs): Promise<boolean> {
  try {
    await check.lstat(path.join(folder, name));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * rt1 S2: renames the staging folder to drafts/{task id}. A refusal with a code Windows gives while another handle
 * (a virus scanner) holds a just-written file is tried again after each of T-0200's waits; any other refusal, or the
 * last one, raises.
 */
async function renameRetrying(from: string, to: string, deps: CopyBackDeps): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await deps.fs.rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code ?? "";
      if (attempt >= RENAME_RETRY_WAITS_MS.length || !RENAME_RETRY_CODES.has(code)) throw error;
      await deps.wait(RENAME_RETRY_WAITS_MS[attempt]);
    }
  }
}

/**
 * rt1 S1: whether anything at all is named drafts/{task id} in the real Zaki folder, a folder left by a copy-back whose
 * task write failed included. The runner refuses such a task before any folder or session. Raises on any error but
 * "not found" (the runner refuses then too). T-0271: Windows answers "not found" for a name under a plain file, so
 * "not found" counts only when drafts/ itself is absent or a real folder; anything else raises.
 */
export async function draftsNamed(zakiFolder: string, taskId: string, check: WriteCheckFs = nodeWriteCheckFs): Promise<boolean> {
  let drafts: string;
  try {
    drafts = path.join(await check.realpath(zakiFolder), DRAFTS_FOLDER);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  try {
    await check.lstat(path.join(drafts, taskId));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  try {
    if ((await check.lstat(drafts)).isDirectory()) return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  throw new Error("drafts is not a folder");
}

/** The fresh checks of step 1: the task as read when the copy may go on, else the sentence. */
async function freshCheck(input: CopyBackInput, deps: CopyBackDeps): Promise<{ ok: true; task: Task } | { ok: false; reason: string }> {
  const no = (reason: string) => ({ ok: false as const, reason });
  const task = await readTask(input.zakiFolder, input.taskId, deps.tasks);
  if (!task.ok) return no(TASK_UNREAD);
  if (task.task.status !== "todo") return no(NOT_TODO);
  if (task.task.task_type !== input.slug) return no(RETAGGED);
  if (task.task.drafts !== undefined) return no(HAS_DRAFTS);
  // T-0269 rt1 S2 (the Human's ruling "Skip started tasks"): a task he started, even one moved back to To do, gets no drafts.
  if (task.task.started !== undefined || task.task.session !== null) return no(STARTED);
  const page = await readTaskType(input.zakiFolder, input.slug);
  if (!page.ok) return no(PAGE_UNREAD);
  if (page.page.status !== "active") return no(OFF);
  if (page.page.trust !== "finished-work") return no(NOT_FINISHED);
  if (!keptAfterLevel(task.task, page.page)) return no(KEPT_BEFORE);
  return { ok: true, task: task.task };
}

/** Step 2: the files to copy and the count refused, or null when output/ cannot be read. */
async function takeOutput(input: CopyBackInput, deps: CopyBackDeps): Promise<{ taken: Taken[]; refused: number; redacted: number } | null> {
  const found = await childFolder(input.realRunFolder, PREPARE_OUTPUT_FOLDER, false, folderDeps(deps));
  if (!found.ok || found.folder === null) return null;
  const output = found.folder;
  const refuse = (why: string) => deps.log(`zaki-paseo: prepare run for ${input.taskId} refused an output file: ${why}`);
  let refused = 0;
  let redacted = 0;
  const names: string[] = [];
  for (const name of await deps.fs.readdir(output)) {
    // The name is checked before any path is built from it; a refused name is never logged.
    if (isPrepareOutputName(name)) names.push(name);
    else {
      refused += 1;
      refuse("its name is not allowed");
    }
  }
  // what-i-did.md first, then the others in code-unit order (never locale order).
  names.sort((a, b) => (a === PREPARE_WHAT_I_DID_FILE ? -1 : b === PREPARE_WHAT_I_DID_FILE ? 1 : a < b ? -1 : a > b ? 1 : 0));
  const taken: Taken[] = [];
  for (const name of names) {
    const file = path.join(output, name);
    const checked = await deps.check.lstat(file);
    // A link is not a file to lstat, on every system.
    if (!checked.isFile() || checked.nlink !== 1) {
      refused += 1;
      refuse(`${name} is not a plain file`);
      continue;
    }
    const read = await deps.fs.readFileNoFollow(file, MAX_DRAFT_FILE_BYTES);
    if (!read.isFile || read.nlink !== 1) {
      refused += 1;
      refuse(`${name} is not a plain file`);
      continue;
    }
    if (read.bytes.length > MAX_DRAFT_FILE_BYTES) {
      refused += 1;
      refuse(`${name} is over 256 KiB`);
      continue;
    }
    let text: string;
    try {
      text = UTF8.decode(read.bytes);
    } catch {
      refused += 1;
      refuse(`${name} is not UTF-8 text`);
      continue;
    }
    if (taken.length >= MAX_DRAFT_FILES) {
      refused += 1;
      refuse(`${name} is past the 10-file cap`);
      continue;
    }
    const clean = redactText(text);
    redacted += clean.count;
    taken.push({ name, text: clean.text });
  }
  return { taken, refused, redacted };
}

/** Step 3: the drafts written whole as drafts/{task id}/; null when written, else the sentence. */
async function writeDrafts(input: CopyBackInput, taken: readonly Taken[], deps: CopyBackDeps): Promise<string | null> {
  // The Zaki folder's text passed the task store's folder check already (freshCheck read the task through it).
  let drafts: string;
  try {
    const realRoot = await realpathOrNull(deps.fs.realpath, input.zakiFolder);
    if (realRoot === null) return DRAFTS_FOLDER_BAD;
    const found = await childFolder(realRoot, DRAFTS_FOLDER, true, folderDeps(deps));
    if (!found.ok || found.folder === null) return DRAFTS_FOLDER_BAD;
    drafts = found.folder;
  } catch {
    return DRAFTS_FOLDER_BAD;
  }
  try {
    if (await anythingNamed(drafts, input.taskId, deps.check)) return EXISTS;
    const stagingName = `.${input.taskId}-${input.runId}.partial`;
    const staging = await childFolder(drafts, stagingName, true, folderDeps(deps));
    if (!staging.ok || staging.folder === null || (await deps.fs.readdir(staging.folder)).length !== 0) return UNWRITABLE;
    // Each file is created, never opened over something already there.
    for (const file of taken) await deps.fs.writeFile(path.join(staging.folder, file.name), file.text);
    if (await anythingNamed(drafts, input.taskId, deps.check)) return EXISTS;
    await renameRetrying(staging.folder, path.join(drafts, input.taskId), deps);
    return null;
  } catch {
    return UNWRITABLE;
  }
}

/** TRU-4, FLD-2: copies a finished run's output into drafts/{task id}/ and marks the task. Never throws. */
export async function copyBack(input: CopyBackInput, deps: CopyBackDeps = nodeCopyBackDeps): Promise<CopyBackResult> {
  // Both ids name paths below, so both are checked before anything else.
  if (!isTaskId(input.taskId)) return { ok: false, reason: TASK_UNREAD, refused: 0 };
  if (!RUN_ID_PATTERN.test(input.runId)) return { ok: false, reason: UNWRITABLE, refused: 0 };
  try {
    return await withTaskWriteLock(async (): Promise<CopyBackResult> => {
      const fresh = await freshCheck(input, deps);
      if (!fresh.ok) return { ok: false, reason: fresh.reason, refused: 0 };
      let output: Awaited<ReturnType<typeof takeOutput>>;
      try {
        output = await takeOutput(input, deps);
      } catch {
        output = null;
      }
      if (output === null) return { ok: false, reason: OUTPUT_UNREAD, refused: 0 };
      const { taken, refused, redacted } = output;
      if (taken[0]?.name !== PREPARE_WHAT_I_DID_FILE) return { ok: false, reason: NO_WHAT_I_DID, refused };
      const unwritten = await writeDrafts(input, taken, deps);
      if (unwritten !== null) return { ok: false, reason: unwritten, refused };
      const files = taken.map((file) => file.name).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      // Every writer of a task file runs under the task write lock, so the task the checks read is the task on disk.
      const written = await writeTask(input.zakiFolder, { ...fresh.task, drafts: files, updated: deps.now().toISOString() }, deps.tasks);
      if (!written.ok) return { ok: false, reason: TASK_UNWRITTEN, refused };
      if (redacted > 0) deps.log(`zaki-paseo: prepare run for ${input.taskId} removed ${redacted} secret(s) from its drafts`);
      return { ok: true, files, refused, redacted };
    });
  } catch {
    return { ok: false, reason: UNWRITABLE, refused: 0 };
  }
}
