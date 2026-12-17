// The task store (BT-3/T-0087: TSK-3, TSK-5). The plugin is the only writer of tasks/: a task file is
// written whole (a temporary file, then a rename) only by a task id of the task id shape, directly in
// tasks/ by real path, over nothing or over a plain file with no other name. tasks/ must be a real
// folder: its real path is exactly <real Zaki folder>/tasks (the brain page reader's pattern, BRV-2).
// A file in tasks/ that is not a task is counted by the list, never named, read further or changed.
import { constants, promises as fsp } from "node:fs";
import path from "node:path";
import { type Task, TASKS_FOLDER, type TaskId, taskFileName, taskIdFromFileName, taskIdSchema, MAX_TASK_FILE_BYTES, parseTaskFile, serializeTask } from "../../shared/tasks";
import { TASK_REFUSALS, type TaskRefusal, type TasksListOutput, type TaskWriteRefusal, tasksListRpc } from "../../shared/tasks-rpc";
import { errorCode } from "../gather/notes";
import { isDirectChild, type ReadNoteHandlerDeps, readCapped, realpathOrNull } from "../notes-read";
import { isFullPath, isLoneFileOrMissing, isNamedInside, nodeWriteCheckFs, type WriteCheckFs } from "../permission-checks";
import { nodeStoreFs, type StoreFs, writeWhole } from "../runs-store";
import { readZakiSettings } from "../settings";

/** The file operations the store uses; tests replace them to fault one call. */
export interface TaskStoreDeps {
  fs: StoreFs;
  check: WriteCheckFs;
  /** Opens a task file to read it; tests replace it to stand in for a change between check and open. */
  open: (file: string, flags: number) => Promise<fsp.FileHandle>;
}

export const nodeTaskStoreDeps: TaskStoreDeps = { fs: nodeStoreFs, check: nodeWriteCheckFs, open: (file, flags) => fsp.open(file, flags) };

// Read-only, never following a link in the last part, and never waiting on a pipe (T-0087 red-team B1:
// opening a pipe with no writer waits forever and holds one of Node's few file threads). O_NOFOLLOW and
// O_NONBLOCK do not exist on Windows; there the lstat before the open and the opened file's type carry it.
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

const refuse = (reason: (typeof TASK_REFUSALS)[number]): TaskRefusal => ({ ok: false, reason });
const unreadable = (error: unknown): TaskRefusal => ({ ok: false, reason: "unreadable", code: errorCode(error) });

export type TasksFolderResolution = { ok: true; tasksFolder: string } | TaskRefusal;

/**
 * The one containment guard for every reader and writer of tasks/. Refuses a Zaki folder whose text is
 * not a full path or starts with two separators (no lookup at all then), and a tasks/ whose real path is
 * not exactly <real Zaki folder>/tasks or that is not a folder. Never throws: an error sends its code.
 */
export async function resolveTasksFolder(root: string, deps: TaskStoreDeps = nodeTaskStoreDeps): Promise<TasksFolderResolution> {
  const expected = path.join(root, TASKS_FOLDER);
  // path.join turns a leading "//" into "/" on macOS and Linux, so the folder's own text is checked too.
  if (!isFullPath(root) || !isNamedInside(root, [root]) || !isNamedInside(expected, [root])) return refuse("outside-zaki-folder");
  try {
    const realRoot = await realpathOrNull(deps.fs.realpath, root);
    const realTasks = await realpathOrNull(deps.fs.realpath, expected);
    if (realRoot === null || realTasks === null) return refuse("not-found");
    // No link anywhere between the Zaki folder and tasks/.
    if (path.relative(path.join(realRoot, TASKS_FOLDER), realTasks) !== "") return refuse("outside-zaki-folder");
    if (!(await deps.check.lstat(realTasks)).isDirectory()) return refuse("not-found");
    return { ok: true, tasksFolder: realTasks };
  } catch (error) {
    return unreadable(error);
  }
}

/**
 * Whether the name `fileName` in the real tasks/ folder is free or names that very entry: its real path,
 * when it has one, sits directly in tasks/ under exactly that name, letter case included (on a disk that
 * ignores case, "T-...md" would otherwise answer for "t-...md").
 */
async function isOwnName(tasksFolder: string, fileName: string, deps: TaskStoreDeps): Promise<boolean> {
  const real = await realpathOrNull(deps.fs.realpath, path.join(tasksFolder, fileName));
  return real === null || (isDirectChild(tasksFolder, real) && path.basename(real) === fileName);
}

export type TaskRead = { ok: true; task: Task } | TaskRefusal;

/** Reads one task file in a resolved tasks/ folder: a plain file with no other name, whose id is its name's. */
async function readTaskIn(tasksFolder: string, id: TaskId, deps: TaskStoreDeps): Promise<TaskRead> {
  const fileName = taskFileName(id);
  const file = path.join(tasksFolder, fileName);
  try {
    if (!(await isOwnName(tasksFolder, fileName, deps))) return refuse("not-a-plain-file");
    // A plain file with no other name before it is opened: a pipe, a device, a folder or a link is never opened.
    let checked: Awaited<ReturnType<WriteCheckFs["lstat"]>>;
    try {
      checked = await deps.check.lstat(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return refuse("not-found");
      throw error;
    }
    if (!checked.isFile() || checked.nlink !== 1) return refuse("not-a-plain-file");
    let handle: fsp.FileHandle;
    try {
      handle = await deps.open(file, READ_FLAGS);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return refuse("not-found");
      // A link swapped in after the check: O_NOFOLLOW refuses to open it.
      if (code === "ELOOP") return refuse("not-a-plain-file");
      throw error;
    }
    let read: { text: string; truncated: boolean };
    try {
      // The file opened must still be a plain file with no other name.
      const opened = await handle.stat();
      if (!opened.isFile() || opened.nlink !== 1) return refuse("not-a-plain-file");
      read = await readCapped(handle, MAX_TASK_FILE_BYTES);
    } finally {
      await handle.close();
    }
    if (read.truncated) return refuse("not-a-task");
    const parsed = parseTaskFile(read.text);
    if (!parsed.ok || parsed.task.id !== id) return refuse("not-a-task");
    return { ok: true, task: parsed.task };
  } catch (error) {
    return unreadable(error);
  }
}

/** Reads one task by id. Throws on an id of the wrong shape (the caller's schema admits none). */
export async function readTask(root: string, id: TaskId, deps: TaskStoreDeps = nodeTaskStoreDeps): Promise<TaskRead> {
  taskIdSchema.parse(id);
  const folder = await resolveTasksFolder(root, deps);
  if (!folder.ok) return folder;
  return readTaskIn(folder.tasksFolder, id, deps);
}

export type TaskWrite = { ok: true } | TaskWriteRefusal;

/** The only writer of task files. Throws on an invalid task, before any path is built. */
export async function writeTask(root: string, task: Task, deps: TaskStoreDeps = nodeTaskStoreDeps): Promise<TaskWrite> {
  const text = serializeTask(task);
  const fileName = taskFileName(task.id);
  const folder = await resolveTasksFolder(root, deps);
  if (!folder.ok) return folder;
  const target = path.join(folder.tasksFolder, fileName);
  try {
    if (!(await isOwnName(folder.tasksFolder, fileName, deps))) return refuse("not-a-plain-file");
    if (!(await isLoneFileOrMissing(target, deps.check))) return refuse("not-a-plain-file");
  } catch (error) {
    return unreadable(error);
  }
  try {
    await writeWhole({ zakiFolder: root, now: () => new Date(), fs: deps.fs }, target, text);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: "unwritable", code: errorCode(error) };
  }
}

/** Due date first (a task with none after every task with one), then created, then id. */
function byDueThenCreated(a: Task, b: Task): number {
  // Code-unit order, never locale order: the dates and times are fixed-width ISO text.
  const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  if ((a.due === null) !== (b.due === null)) return a.due === null ? 1 : -1;
  return cmp(a.due?.date ?? "", b.due?.date ?? "") || cmp(a.created, b.created) || cmp(a.id, b.id);
}

/** Lists tasks/: every task file that parses, and a count of every other entry. Never throws. */
export async function listTasks(root: string, deps: TaskStoreDeps = nodeTaskStoreDeps): Promise<TasksListOutput> {
  const folder = await resolveTasksFolder(root, deps);
  if (!folder.ok) return folder;
  let entries: string[];
  try {
    entries = await deps.fs.readdir(folder.tasksFolder);
  } catch (error) {
    return unreadable(error);
  }
  const tasks: Task[] = [];
  for (const name of entries) {
    const id = taskIdFromFileName(name);
    if (id === null) continue;
    const read = await readTaskIn(folder.tasksFolder, id, deps);
    if (read.ok) tasks.push(read.task);
  }
  return { ok: true, tasks: tasks.sort(byDueThenCreated), unparsed: entries.length - tasks.length };
}

/** The Zaki folder for a task call: settings read fresh, the folder by setup's check; never a message. */
export async function taskRoot(deps: ReadNoteHandlerDeps): Promise<{ ok: true; root: string } | TaskRefusal> {
  const read = await readZakiSettings(deps.settings);
  if (!read.ok) return refuse("settings-invalid");
  const resolved = await deps.resolveFolder(read.settings.folder);
  // Setup's folder messages name folders, and a task error never sends a path to the screen.
  if (!resolved.ok) return refuse("settings-invalid");
  return { ok: true, root: resolved.folder };
}

export function createListTasksHandler(deps: ReadNoteHandlerDeps) {
  return async (input: unknown): Promise<TasksListOutput> => {
    // Parsed here whatever the caller's type says: the schema is the clearance boundary.
    tasksListRpc.input.parse(input);
    const root = await taskRoot(deps);
    if (!root.ok) return root;
    return listTasks(root.root);
  };
}
