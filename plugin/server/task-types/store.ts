// The task type store (BT-5g/T-0203: TTY-1, TTY-4, FLD-2). The plugin is the only writer of know-how/task-types/
// (sessions are denied edits there by the shared settings file, version 5). A page lives at
// know-how/task-types/{slug}.md and is written whole (a temporary file, then a rename), read and listed only at a
// path of that shape, by a slug that passes isTaskTypeSlug before any path is built (anything else is refused,
// never normalised). know-how/ and task-types/ must each be a real folder whose real path is exactly where the
// store named it (no link at any level), and a page must be a plain file with no other name, its name in exactly
// that letter case, at most the cap, whose text parses whole and names its own slug. Writes run one at a time.
import { constants, promises as fsp } from "node:fs";
import path from "node:path";
import {
  emptySections,
  isTaskTypeSlug,
  makeTaskTypeSlug,
  MAX_TASK_TYPE_FILE_BYTES,
  parseTaskTypeFile,
  serializeTaskTypePage,
  TASK_TYPE_STATUSES,
  TASK_TYPE_TRUST_LEVELS,
  taskTypePageSchema,
  type TaskTypePage,
  type TaskTypeSections,
} from "../../shared/task-types";
import { errorCode } from "../gather/notes";
import { isDirectChild, readCapped, realpathOrNull } from "../notes-read";
import { isFullPath, isLoneFileOrMissing, isNamedInside, nodeWriteCheckFs, type WriteCheckFs } from "../permission-checks";
import { nodeStoreFs, type StoreFs, writeWhole } from "../runs-store";

const KNOW_HOW = "know-how";
const TASK_TYPES = "task-types";
const PAGE_SUFFIX = ".md";

export const TASK_TYPE_REFUSALS = [
  "bad-shape",
  "name-unusable",
  "bad-parent",
  "invalid",
  "outside-zaki-folder",
  "not-found",
  "not-a-plain-file",
  "too-large",
  "not-a-task-type",
  "not-a-child",
  "unreadable",
  "unwritable",
] as const;

export interface TaskTypeRefusal {
  ok: false;
  reason: (typeof TASK_TYPE_REFUSALS)[number];
  code?: string;
}

/** The file operations the store uses; tests replace them to fault or record one call. */
export interface TaskTypeStoreDeps {
  fs: StoreFs;
  check: WriteCheckFs;
  /** Opens a page to read it. */
  open: (file: string, flags: number) => Promise<fsp.FileHandle>;
}

export const nodeTaskTypeStoreDeps: TaskTypeStoreDeps = { fs: nodeStoreFs, check: nodeWriteCheckFs, open: (file, flags) => fsp.open(file, flags) };

export interface TaskTypeSummary {
  readonly slug: string;
  readonly name: string;
  readonly partOf: string | null;
  readonly status: TaskTypePage["status"];
  readonly trust: TaskTypePage["trust"];
  readonly updated: string;
}

/** An accepted proposal (TTY-2): the name he accepted, a parent or none, the episodes behind it. */
export interface NewTaskType {
  name: string;
  partOf: string | null;
  episodes: readonly string[];
  sections?: Partial<TaskTypeSections>;
}

/** A run's full new text for a page (TTY-1): every section, and the episodes it cites. */
export interface TaskTypeText {
  sections: TaskTypeSections;
  episodes: readonly string[];
}

type PageResult = { ok: true; page: TaskTypePage } | TaskTypeRefusal;
/** BT-5i/T-0257: setTrust's answer when the level it was told to expect is no longer the page's. */
export type LevelMoved = { ok: false; reason: "level-moved" };

// Read-only, never following a link in the last part, never waiting on a pipe (as the episode store reads).
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

const refuse = (reason: TaskTypeRefusal["reason"]): TaskTypeRefusal => ({ ok: false, reason });
const failed = (reason: "unreadable" | "unwritable", error: unknown): TaskTypeRefusal => ({ ok: false, reason, code: errorCode(error) });

let queue: Promise<unknown> = Promise.resolve();

/** Runs every write of a page one at a time in this process. */
function withTaskTypeLock<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

/** A folder found (null when it does not exist), or why it is refused. */
type Folder = { ok: true; folder: string | null } | TaskTypeRefusal;

/**
 * The real path of `name` directly in the real folder `parent`, made first when `create`: refused unless its real
 * path is exactly <parent>/<name> (no link) and it is a folder. Throws on an unexpected error.
 */
export async function childFolder(parent: string, name: string, create: boolean, deps: TaskTypeStoreDeps): Promise<Folder> {
  const expected = path.join(parent, name);
  if (create) await deps.fs.mkdir(expected, { recursive: true });
  const real = await realpathOrNull(deps.fs.realpath, expected);
  if (real === null) return { ok: true, folder: null };
  if (path.relative(expected, real) !== "") return refuse("outside-zaki-folder");
  if (!(await deps.check.lstat(real)).isDirectory()) return refuse("not-found");
  return { ok: true, folder: real };
}

/** The real know-how/task-types/ folder, each level made one at a time when `create`. */
async function taskTypesFolder(root: string, create: boolean, deps: TaskTypeStoreDeps): Promise<Folder> {
  // path.join turns a leading "//" into "/" on macOS and Linux, so the folder's own text is checked first.
  if (!isFullPath(root) || !isNamedInside(root, [root])) return refuse("outside-zaki-folder");
  const realRoot = await realpathOrNull(deps.fs.realpath, root);
  if (realRoot === null) return { ok: true, folder: null };
  const knowHow = await childFolder(realRoot, KNOW_HOW, create, deps);
  if (!knowHow.ok || knowHow.folder === null) return knowHow;
  return childFolder(knowHow.folder, TASK_TYPES, create, deps);
}

/**
 * Whether the name `fileName` in the real folder is free or names that very entry: its real path, when it has one,
 * sits directly in the folder under exactly that name, letter case included.
 */
export async function isOwnName(folder: string, fileName: string, deps: TaskTypeStoreDeps): Promise<boolean> {
  const real = await realpathOrNull(deps.fs.realpath, path.join(folder, fileName));
  return real === null || (isDirectChild(folder, real) && path.basename(real) === fileName);
}

/** Reads one page in the resolved folder: a plain file with no other name, at most the cap, parsing whole. */
async function readIn(folder: string, slug: string, deps: TaskTypeStoreDeps): Promise<PageResult> {
  const fileName = slug + PAGE_SUFFIX;
  const file = path.join(folder, fileName);
  try {
    if (!(await isOwnName(folder, fileName, deps))) return refuse("not-a-plain-file");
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
    let text: string;
    try {
      // The file opened must still be a plain file with no other name.
      const opened = await handle.stat();
      if (!opened.isFile() || opened.nlink !== 1) return refuse("not-a-plain-file");
      const read = await readCapped(handle, MAX_TASK_TYPE_FILE_BYTES);
      if (read.truncated) return refuse("too-large");
      text = read.text;
    } finally {
      await handle.close();
    }
    const parsed = parseTaskTypeFile(text);
    if (!parsed.ok || parsed.page.slug !== slug) return refuse("not-a-task-type");
    return { ok: true, page: parsed.page };
  } catch (error) {
    return failed("unreadable", error);
  }
}

/** Writes a checked page whole at its slug in the resolved folder, over nothing or a plain file with no other name. */
async function writeIn(root: string, folder: string, page: TaskTypePage, now: () => Date, deps: TaskTypeStoreDeps): Promise<PageResult> {
  let text: string;
  try {
    text = serializeTaskTypePage(page);
  } catch {
    return refuse("invalid");
  }
  const fileName = page.slug + PAGE_SUFFIX;
  const target = path.join(folder, fileName);
  try {
    if (!(await isOwnName(folder, fileName, deps))) return refuse("not-a-plain-file");
    if (!(await isLoneFileOrMissing(target, deps.check))) return refuse("not-a-plain-file");
  } catch (error) {
    return failed("unwritable", error);
  }
  try {
    await writeWhole({ zakiFolder: root, now, fs: deps.fs }, target, text);
    return { ok: true, page };
  } catch (error) {
    return failed("unwritable", error);
  }
}

/**
 * Reads a page under the lock, then writes the page `change` makes of it. A change may instead refuse, judged on the
 * page just read under the lock (T-0246: not-a-child), or answer the page as it is (T-0253: the level it already
 * has); then nothing is written.
 */
async function changePageOr<X extends { ok: false }>(
  root: string,
  slug: string,
  change: (page: TaskTypePage) => TaskTypePage | PageResult | X,
  now: () => Date,
  deps: TaskTypeStoreDeps,
): Promise<PageResult | X> {
  return withTaskTypeLock(async () => {
    let folder: string;
    try {
      const found = await taskTypesFolder(root, false, deps);
      if (!found.ok) return found;
      if (found.folder === null) return refuse("not-found");
      folder = found.folder;
    } catch (error) {
      return failed("unreadable", error);
    }
    const current = await readIn(folder, slug, deps);
    if (!current.ok) return current;
    const changed = change(current.page);
    if ("ok" in changed) return changed;
    const next = taskTypePageSchema.safeParse(changed);
    if (!next.success) return refuse("invalid");
    return writeIn(root, folder, next.data, now, deps);
  });
}

/** As changePageOr, for a change that refuses only as the store does. */
const changePage = (root: string, slug: string, change: (page: TaskTypePage) => TaskTypePage | PageResult, now: () => Date, deps: TaskTypeStoreDeps): Promise<PageResult> =>
  changePageOr<never>(root, slug, change, now, deps);

/** The slugs of every entry in the folder that could be a page, lower-cased, for the clash check. */
async function takenSlugs(folder: string, deps: TaskTypeStoreDeps): Promise<string[]> {
  return (await deps.fs.readdir(folder))
    .map((name) => name.toLowerCase())
    .filter((name) => name.endsWith(PAGE_SUFFIX))
    .map((name) => name.slice(0, -PAGE_SUFFIX.length));
}

/**
 * TTY-2's Accept (T-0204 calls it): writes a new page from an accepted proposal. The slug is made here from the
 * name, inside the write lock, so two accepts at the same moment never take one slug. A new page is active, at
 * trust suggest, updated now.
 */
export async function createPage(
  root: string,
  input: NewTaskType,
  deps: TaskTypeStoreDeps = nodeTaskTypeStoreDeps,
  now: () => Date = () => new Date(),
): Promise<{ ok: true; slug: string; page: TaskTypePage } | TaskTypeRefusal> {
  if (input.partOf !== null && !isTaskTypeSlug(input.partOf)) return refuse("bad-shape");
  if (makeTaskTypeSlug(input.name, []) === null) return refuse("name-unusable");
  const draft = (slug: string): TaskTypePage => ({
    name: input.name,
    slug,
    partOf: input.partOf,
    status: "active",
    trust: "suggest",
    episodes: [...input.episodes],
    updated: now().toISOString(),
    sections: { ...emptySections(), ...input.sections },
  });
  // The page's fields are checked before anything is made; its size is checked when it is written. The slug and
  // the parent are checked apart: the parent's shape above, the slug when it is made (a parent page exists, so the
  // new slug, which avoids every existing page, never equals it).
  if (!taskTypePageSchema.safeParse({ ...draft("a"), partOf: null }).success) return refuse("invalid");
  return withTaskTypeLock(async () => {
    let folder: string;
    let slug: string;
    try {
      const found = await taskTypesFolder(root, true, deps);
      if (!found.ok) return found;
      if (found.folder === null) return refuse("not-found");
      folder = found.folder;
      if (input.partOf !== null) {
        const parent = await readIn(folder, input.partOf, deps);
        if (!parent.ok) return parent.reason === "unreadable" ? parent : refuse("bad-parent");
      }
      slug = makeTaskTypeSlug(input.name, await takenSlugs(folder, deps)) ?? "";
    } catch (error) {
      return failed("unwritable", error);
    }
    const written = await writeIn(root, folder, draft(slug), now, deps);
    return written.ok ? { ok: true, slug, page: written.page } : written;
  });
}

/**
 * TTY-1 (T-0207 calls it): writes a learning run's full new text for a page. Name, slug, parent, status and trust
 * are kept from the page on disk (TTY-4: a page he turned off stays off); updated is now.
 */
export async function replaceText(
  root: string,
  slug: string,
  text: TaskTypeText,
  deps: TaskTypeStoreDeps = nodeTaskTypeStoreDeps,
  now: () => Date = () => new Date(),
): Promise<PageResult> {
  if (!isTaskTypeSlug(slug)) return refuse("bad-shape");
  return changePage(root, slug, (page) => ({ ...page, sections: text.sections, episodes: [...text.episodes], updated: now().toISOString() }), now, deps);
}

/** TTY-4: turns a page off (no tagging, no use in Start) or on again; only status and updated change. */
export async function setStatus(
  root: string,
  slug: string,
  status: TaskTypePage["status"],
  deps: TaskTypeStoreDeps = nodeTaskTypeStoreDeps,
  now: () => Date = () => new Date(),
): Promise<PageResult> {
  if (!isTaskTypeSlug(slug)) return refuse("bad-shape");
  if (!(TASK_TYPE_STATUSES as readonly string[]).includes(status)) return refuse("invalid");
  return changePage(root, slug, (page) => ({ ...page, status, updated: now().toISOString() }), now, deps);
}

/**
 * TRU-1 (BT-5i/T-0253): his trust level for a kind of work, the one writer of it (his control and, later, his accept of
 * a proposal card call this). Only the trust and trust_set lines change; updated stays. The level the page already
 * has writes nothing, so trust_set keeps the time he last changed it.
 */
export function setTrust(root: string, slug: string, trust: TaskTypePage["trust"], deps?: TaskTypeStoreDeps, now?: () => Date): Promise<PageResult>;
/**
 * BT-5i/T-0257 (TRU-1): with `expect`, a proposal card's Accept. The level on the page, read under the page lock, must
 * still be `expect`, else nothing is written and the answer is level-moved, so his own newer choice is never overwritten.
 */
export function setTrust(root: string, slug: string, trust: TaskTypePage["trust"], deps: TaskTypeStoreDeps, now: () => Date, expect: TaskTypePage["trust"]): Promise<PageResult | LevelMoved>;
export async function setTrust(
  root: string,
  slug: string,
  trust: TaskTypePage["trust"],
  deps: TaskTypeStoreDeps = nodeTaskTypeStoreDeps,
  now: () => Date = () => new Date(),
  expect?: TaskTypePage["trust"],
): Promise<PageResult | LevelMoved> {
  if (!isTaskTypeSlug(slug)) return refuse("bad-shape");
  if (!(TASK_TYPE_TRUST_LEVELS as readonly string[]).includes(trust)) return refuse("invalid");
  return changePageOr<LevelMoved>(
    root,
    slug,
    (page) => (expect !== undefined && page.trust !== expect ? { ok: false, reason: "level-moved" } : page.trust === trust ? { ok: true, page } : { ...page, trust, trustSet: now().toISOString() }),
    now,
    deps,
  );
}

/** LRN-10 (BT-5h/T-0246): makes a child task type a top-level one; only part_of and updated change. */
export async function makeTopLevel(
  root: string,
  slug: string,
  deps: TaskTypeStoreDeps = nodeTaskTypeStoreDeps,
  now: () => Date = () => new Date(),
): Promise<PageResult> {
  if (!isTaskTypeSlug(slug)) return refuse("bad-shape");
  return changePage(root, slug, (page) => (page.partOf === null ? refuse("not-a-child") : { ...page, partOf: null, updated: now().toISOString() }), now, deps);
}

/** Reads one page whole, or says why not. */
export async function readTaskType(root: string, slug: string, deps: TaskTypeStoreDeps = nodeTaskTypeStoreDeps): Promise<PageResult> {
  if (!isTaskTypeSlug(slug)) return refuse("bad-shape");
  try {
    const found = await taskTypesFolder(root, false, deps);
    if (!found.ok) return found;
    if (found.folder === null) return refuse("not-found");
    return readIn(found.folder, slug, deps);
  } catch (error) {
    return failed("unreadable", error);
  }
}

/** Code-unit order, never locale order. */
const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

/** Every page that reads whole, in slug order, and a count of every other entry, never named. */
export async function listTaskTypes(
  root: string,
  deps: TaskTypeStoreDeps = nodeTaskTypeStoreDeps,
): Promise<{ ok: true; taskTypes: TaskTypeSummary[]; unparsed: number } | TaskTypeRefusal> {
  let folder: string;
  let names: string[];
  try {
    const found = await taskTypesFolder(root, false, deps);
    if (!found.ok) return found;
    if (found.folder === null) return { ok: true, taskTypes: [], unparsed: 0 };
    folder = found.folder;
    names = await deps.fs.readdir(folder);
  } catch (error) {
    return failed("unreadable", error);
  }
  const taskTypes: TaskTypeSummary[] = [];
  let unparsed = 0;
  for (const name of names) {
    const slug = name.endsWith(PAGE_SUFFIX) ? name.slice(0, -PAGE_SUFFIX.length) : "";
    const read = isTaskTypeSlug(slug) ? await readIn(folder, slug, deps) : null;
    if (read === null || !read.ok) {
      unparsed += 1;
      continue;
    }
    const { name: title, partOf, status, trust, updated } = read.page;
    taskTypes.push({ slug, name: title, partOf, status, trust, updated });
  }
  taskTypes.sort((a, b) => cmp(a.slug, b.slug));
  return { ok: true, taskTypes, unparsed };
}
