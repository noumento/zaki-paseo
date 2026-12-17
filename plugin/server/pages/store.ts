// PG-1, PG-2 (BT-4/T-0098): a project's pages, listed, read and changed only through these checks.
// Every path from a call is checked name by name against PG-1 before any path is built; the joined text
// must be inside the project's pages/ folder before any lookup (the Human's 2026-12-02 ruling: on
// Windows a lookup of a network path sends his login to that server); the pages folder's real path must
// be exactly <project folder>/pages; and the target's real path must be exactly that real folder joined
// with the names asked for, which refuses a link anywhere on the way and a name in another letter case.
// A page must be a plain file with no second name (a hard link). Writes never replace an existing entry
// and nothing here removes a file: delete renames the page into <project folder>/deleted-pages/.
// The brain page reader's real-path pattern (BRV-2, server/brain/pages-read.ts), widened to 3 folders.
import { constants, promises as fsp } from "node:fs";
import path from "node:path";
import { foldName, isPageEntryPath, isPageFolderName, isPageFolderPath, isPageName, isPagePath, PAGE_EXTENSION, PAGE_MAX_FOLDER_DEPTH } from "../../shared/page-names";
import {
  PAGE_READ_CAP_BYTES,
  PAGE_TREE_CAP,
  type PageRefusalReason,
  pagesCheckRpc,
  pagesCreateRpc,
  pagesDeleteRpc,
  pagesLinkedFromRpc,
  pagesMkdirRpc,
  pagesMoveRpc,
  pagesReadRpc,
  pagesRenameRpc,
  pagesTreeRpc,
} from "../../shared/pages-rpc";
import { errorCode } from "../gather/notes";
import { type ReadNoteHandlerDeps, readCapped, realpathOrNull } from "../notes-read";
import { isFullPath, isNamedInside } from "../permission-checks";
import { readZakiSettings } from "../settings";
import type { findProject, listProjects, ProjectRef } from "../projects/store";
import { findLinkedFrom } from "./linked-from";

/** The projects store's lookups (T-0097), injected so tests can stand in for them. */
type ListProjects = (root: string) => ReturnType<typeof listProjects>;
type FindProject = (root: string, slug: string) => ReturnType<typeof findProject>;

/** A refusal: a fixed reason word; "unreadable" adds only the system error code. Never a path. */
export type PageRefusal = { ok: false; reason: string; code?: string };
/** The refusals this store gives: a reason from the contract's list, or "unreadable" with its code. */
export type PageStoreRefusal = { ok: false; reason: PageRefusalReason } | { ok: false; reason: "unreadable"; code: string };

type Stats = {
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
  dev: bigint;
  ino: bigint;
  nlink: bigint;
  size: bigint;
  mtimeNs: bigint;
};

/** The file operations the store uses; tests replace them to stand in for a change between steps. */
export interface PageFsDeps {
  realpath: (p: string) => Promise<string>;
  lstat: (p: string) => Promise<Stats>;
  open: (p: string, flags: number) => Promise<fsp.FileHandle>;
  readdir: (p: string) => Promise<string[]>;
  mkdir: (p: string) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
}

const nodeDeps: PageFsDeps = {
  realpath: (p) => fsp.realpath(p),
  lstat: (p) => fsp.lstat(p, { bigint: true }),
  open: (p, flags) => fsp.open(p, flags),
  readdir: (p) => fsp.readdir(p),
  mkdir: async (p) => {
    await fsp.mkdir(p);
  },
  rename: (from, to) => fsp.rename(from, to),
};

type Deps = Partial<PageFsDeps>;

// O_NOFOLLOW and O_NONBLOCK do not exist on Windows; there the real-path and identity checks carry the guard.
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
// Create only: O_EXCL never opens an existing file or link, so a create never writes over anything.
const CREATE_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);

const PAGES_FOLDER = "pages";
const DELETED_FOLDER = "deleted-pages";

const refuse = (reason: PageRefusalReason): PageStoreRefusal => ({ ok: false, reason });
const unreadable = (error: unknown): PageStoreRefusal => ({ ok: false, reason: "unreadable", code: errorCode(error) });
// The contract's form (orchestrator, 2026-12-04; T-0102 sorts by it): new Date(mtimeMs).toISOString(),
// with mtimeMs computed from the nanoseconds as Node's plain stat computes it, so sub-millisecond time is dropped.
const isoOf = (stats: Stats): string => {
  const mtimeMs = Number(stats.mtimeNs / 1_000_000_000n) * 1000 + Number(stats.mtimeNs % 1_000_000_000n) / 1_000_000;
  return new Date(mtimeMs).toISOString();
};
const split = (p: string): string[] => (p === "" ? [] : p.split("/"));
/** Two names that one disk ignoring letter case would take as the same entry. */
const sameName = (a: string, b: string): boolean => foldName(a) === foldName(b);

// One lock for every page change, as for task changes (tasks/lock.ts): a change checks that a name is
// free and then takes it, so two changes running together must not both see it free.
let tail: Promise<unknown> = Promise.resolve();
function withPagesWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(() => fn());
  tail = run.catch(() => undefined);
  return run;
}

/**
 * A fixed folder of the project (pages/ or deleted-pages/): its real path must be exactly
 * <project folder>/<name> and it must be a folder. The project folder is the projects store's checked
 * real path; its text is checked before any lookup all the same.
 */
async function resolveProjectFolder(project: ProjectRef, name: string, deps: PageFsDeps): Promise<{ ok: true; real: string } | PageStoreRefusal> {
  const expected = path.join(project.folder, name);
  if (!isFullPath(project.folder) || !isNamedInside(project.folder, [project.folder]) || !isNamedInside(expected, [project.folder])) {
    return refuse("outside-pages");
  }
  const real = await realpathOrNull(deps.realpath, expected);
  if (real === null) return refuse("not-found");
  if (real !== expected) return refuse("outside-pages");
  if (!(await deps.lstat(real)).isDirectory()) return refuse("not-a-folder");
  return { ok: true, real };
}

/**
 * An entry under the real pages folder, named by checked names: its real path must be exactly the
 * pages folder joined with those names. A link on the way resolves elsewhere and is refused; a name
 * in another letter case on a disk that ignores case resolves to the name on disk and is not found.
 */
async function resolveEntry(pagesReal: string, names: readonly string[], deps: PageFsDeps): Promise<{ ok: true; real: string; stats: Stats } | PageStoreRefusal> {
  const expected = path.join(pagesReal, ...names);
  if (!isNamedInside(expected, [pagesReal])) return refuse("invalid-path");
  const real = await realpathOrNull(deps.realpath, expected);
  if (real === null) return refuse("not-found");
  if (real !== expected) return refuse(sameName(real, expected) ? "not-found" : "outside-pages");
  return { ok: true, real, stats: await deps.lstat(real) };
}

/** A page: a plain file with no second name. */
function pageRefusal(stats: Stats): PageStoreRefusal | null {
  if (stats.isSymbolicLink()) return refuse("outside-pages");
  if (!stats.isFile()) return refuse("not-a-page");
  // A hard link has its own path inside the folder while its file may live outside it.
  if (stats.nlink !== 1n) return refuse("outside-pages");
  return null;
}

async function resolveFolderEntry(pagesReal: string, names: readonly string[], deps: PageFsDeps): Promise<{ ok: true; real: string } | PageStoreRefusal> {
  const entry = await resolveEntry(pagesReal, names, deps);
  if (!entry.ok) return entry;
  if (!entry.stats.isDirectory()) return refuse("not-a-folder");
  return { ok: true, real: entry.real };
}

/** Whether a folder already holds an entry with this name in any letter case (other than `except`). */
/**
 * Whether a rename may land on `destination`: nothing is there, or the disk answers with the source
 * itself (a change of letter case only). The disk's own answer, because the text fold above cannot
 * know every pair of names the disk takes as one (T-0098 red-team B1); fs.rename would replace it.
 */
async function destinationFree(destination: string, source: Stats, deps: PageFsDeps): Promise<boolean> {
  try {
    const there = await deps.lstat(destination);
    return there.dev === source.dev && there.ino === source.ino;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

async function nameTaken(folderReal: string, name: string, deps: PageFsDeps, except?: string): Promise<boolean> {
  return (await deps.readdir(folderReal)).some((existing) => existing !== except && sameName(existing, name));
}

export type PageTreeEntry = { kind: "folder"; path: string; modified: string } | { kind: "page"; path: string; size: number; modified: string };
type TreeResult = { ok: true; entries: PageTreeEntry[]; skipped: number } | PageStoreRefusal;

/**
 * The project's pages and folders, breadth first, names sorted, never following a link. Listed: folders
 * up to 3 deep with names PG-1 accepts, and pages (plain files, one name, PG-1 page names) in them.
 * Counted in skipped, never named: everything else, and every entry past the tree cap.
 */
export async function listPageTree(project: ProjectRef, deps?: Deps): Promise<TreeResult> {
  const fs = { ...nodeDeps, ...deps };
  try {
    const pagesFolder = await resolveProjectFolder(project, PAGES_FOLDER, fs);
    if (!pagesFolder.ok) return pagesFolder.reason === "not-a-folder" ? refuse("outside-pages") : pagesFolder;
    const entries: PageTreeEntry[] = [];
    let skipped = 0;
    const queue: string[][] = [[]];
    while (queue.length > 0) {
      const names = queue.shift() as string[];
      // Each folder is resolved again before it is read: one swapped for a link since it was listed is skipped.
      const folder = names.length === 0 ? { ok: true as const, real: pagesFolder.real } : await resolveFolderEntry(pagesFolder.real, names, fs);
      if (!folder.ok) {
        skipped++;
        continue;
      }
      for (const name of (await fs.readdir(folder.real)).sort()) {
        const childNames = [...names, name];
        const rel = childNames.join("/");
        if (entries.length >= PAGE_TREE_CAP) {
          skipped++;
          continue;
        }
        const stats = await fs.lstat(path.join(folder.real, name));
        if (stats.isDirectory() && !stats.isSymbolicLink() && childNames.length <= PAGE_MAX_FOLDER_DEPTH && isPageFolderPath(rel)) {
          entries.push({ kind: "folder", path: rel, modified: isoOf(stats) });
          queue.push(childNames);
        } else if (pageRefusal(stats) === null && isPagePath(rel)) {
          entries.push({ kind: "page", path: rel, size: Number(stats.size), modified: isoOf(stats) });
        } else {
          skipped++;
        }
      }
    }
    return { ok: true, entries, skipped };
  } catch (error) {
    return unreadable(error);
  }
}

/** Every page of the project (the tree's pages, same checks and cap): for page snapshots (T-0102). */
export async function listPageFiles(
  project: ProjectRef,
  deps?: Deps,
): Promise<{ ok: true; pages: Array<{ path: string; size: number; modified: string }>; skipped: number } | PageStoreRefusal> {
  const tree = await listPageTree(project, deps);
  if (!tree.ok) return tree;
  const pages = tree.entries.flatMap((entry) => (entry.kind === "page" ? [{ path: entry.path, size: entry.size, modified: entry.modified }] : []));
  return { ok: true, pages, skipped: tree.skipped };
}

/** A page path resolved to a checked page under the real pages folder. */
async function resolvePage(project: ProjectRef, pagePath: string, fs: PageFsDeps): Promise<{ ok: true; real: string; stats: Stats; pagesReal: string } | PageStoreRefusal> {
  if (!isPagePath(pagePath)) return refuse("invalid-path");
  const pagesFolder = await resolveProjectFolder(project, PAGES_FOLDER, fs);
  if (!pagesFolder.ok) return pagesFolder.reason === "not-a-folder" ? refuse("outside-pages") : pagesFolder;
  const entry = await resolveEntry(pagesFolder.real, split(pagePath), fs);
  if (!entry.ok) return entry;
  const notPage = pageRefusal(entry.stats);
  if (notPage) return notPage;
  return { ...entry, pagesReal: pagesFolder.real };
}

/**
 * One page's text, at most 1 MiB (a longer page is refused, never cut). The file opened must be the
 * plain file checked, with one name, and the path is resolved again after the open.
 */
export async function readPageText(project: ProjectRef, pagePath: string, deps?: Deps): Promise<{ ok: true; text: string; modified: string } | PageStoreRefusal> {
  const fs = { ...nodeDeps, ...deps };
  try {
    const page = await resolvePage(project, pagePath, fs);
    if (!page.ok) return page;
    let handle: fsp.FileHandle;
    try {
      handle = await fs.open(page.real, READ_FLAGS);
    } catch (error) {
      // A link swapped in after the checks: O_NOFOLLOW refuses to open it.
      if ((error as NodeJS.ErrnoException).code === "ELOOP") return refuse("outside-pages");
      throw error;
    }
    try {
      const opened = (await handle.stat({ bigint: true })) as Stats;
      if (!opened.isFile()) return refuse("not-a-page");
      if (opened.dev !== page.stats.dev || opened.ino !== page.stats.ino || opened.nlink !== 1n) return refuse("outside-pages");
      // Node cannot open relative to a checked folder, so the path is checked again after the open.
      if (!(await resolvePage(project, pagePath, fs)).ok) return refuse("outside-pages");
      const { text, truncated } = await readCapped(handle, PAGE_READ_CAP_BYTES);
      if (truncated) return refuse("too-large");
      return { ok: true, text, modified: isoOf(opened) };
    } finally {
      await handle.close();
    }
  } catch (error) {
    return unreadable(error);
  }
}

export type Changed = { ok: true; path: string } | PageStoreRefusal;

/** The checks every change shares: an active project and its real pages folder. */
async function changeTarget(project: ProjectRef, fs: PageFsDeps): Promise<{ ok: true; pagesReal: string } | PageStoreRefusal> {
  if (project.status !== "active") return refuse("project-archived");
  const pagesFolder = await resolveProjectFolder(project, PAGES_FOLDER, fs);
  if (!pagesFolder.ok) return pagesFolder.reason === "not-a-folder" ? refuse("outside-pages") : pagesFolder;
  return { ok: true, pagesReal: pagesFolder.real };
}

/** Creates a page, empty or with the given text, never over an existing name in any letter case. */
export function createPage(project: ProjectRef, folder: string, name: string, text: string, deps?: Deps): Promise<Changed> {
  const fs = { ...nodeDeps, ...deps };
  return withPagesWriteLock(async () => {
    try {
      if (!isPageName(name)) return refuse("invalid-name");
      if (!isPageFolderPath(folder)) return refuse("invalid-path");
      if (Buffer.byteLength(text, "utf8") > PAGE_READ_CAP_BYTES) return refuse("too-large");
      const target = await changeTarget(project, fs);
      if (!target.ok) return target;
      const parent = await resolveFolderEntry(target.pagesReal, split(folder), fs);
      if (!parent.ok) return parent;
      if (await nameTaken(parent.real, name, fs)) return refuse("exists");
      const handle = await fs.open(path.join(parent.real, name), CREATE_FLAGS);
      try {
        await handle.writeFile(text, "utf8");
      } finally {
        await handle.close();
      }
      return { ok: true, path: [...split(folder), name].join("/") };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return refuse("exists");
      return unreadable(error);
    }
  });
}

/** The entry a rename or move acts on: a page (plain, one name) or a folder, never pages/ itself. */
async function resolveMovable(pagesReal: string, entryPath: string, fs: PageFsDeps): Promise<{ ok: true; real: string; stats: Stats; isFolder: boolean } | PageStoreRefusal> {
  if (!isPageEntryPath(entryPath)) return refuse("invalid-path");
  const entry = await resolveEntry(pagesReal, split(entryPath), fs);
  if (!entry.ok) return entry;
  if (entry.stats.isDirectory() && !entry.stats.isSymbolicLink()) {
    return isPageFolderPath(entryPath) ? { ok: true, real: entry.real, stats: entry.stats, isFolder: true } : refuse("invalid-path");
  }
  const notPage = pageRefusal(entry.stats);
  if (notPage) return notPage;
  return isPagePath(entryPath) ? { ok: true, real: entry.real, stats: entry.stats, isFolder: false } : refuse("invalid-path");
}

/** Renames a page or folder in its own folder. A change of letter case only of its own name is allowed. */
export function renamePageEntry(project: ProjectRef, entryPath: string, name: string, deps?: Deps): Promise<Changed> {
  const fs = { ...nodeDeps, ...deps };
  return withPagesWriteLock(async () => {
    try {
      if (!isPageEntryPath(entryPath)) return refuse("invalid-path");
      if (!isPageFolderName(name)) return refuse("invalid-name");
      const target = await changeTarget(project, fs);
      if (!target.ok) return target;
      const entry = await resolveMovable(target.pagesReal, entryPath, fs);
      if (!entry.ok) return entry;
      if (!entry.isFolder && !isPageName(name)) return refuse("invalid-name");
      const names = split(entryPath);
      const oldName = names.pop() as string;
      const parentReal = path.dirname(entry.real);
      if (await nameTaken(parentReal, name, fs, oldName)) return refuse("exists");
      if (name !== oldName) {
        if (!(await destinationFree(path.join(parentReal, name), entry.stats, fs))) return refuse("exists");
        await fs.rename(entry.real, path.join(parentReal, name));
      }
      return { ok: true, path: [...names, name].join("/") };
    } catch (error) {
      return unreadable(error);
    }
  });
}

/** How many folder levels sit below a folder, never following a link. */
async function depthBelow(folderReal: string, fs: PageFsDeps): Promise<number> {
  let deepest = 0;
  for (const name of await fs.readdir(folderReal)) {
    const child = path.join(folderReal, name);
    const stats = await fs.lstat(child);
    if (stats.isDirectory() && !stats.isSymbolicLink()) deepest = Math.max(deepest, 1 + (await depthBelow(child, fs)));
  }
  return deepest;
}

/** Moves a page or folder into another folder of the same project's pages/ folder. */
export function movePageEntry(project: ProjectRef, entryPath: string, folder: string, deps?: Deps): Promise<Changed> {
  const fs = { ...nodeDeps, ...deps };
  return withPagesWriteLock(async () => {
    try {
      if (!isPageEntryPath(entryPath) || !isPageFolderPath(folder)) return refuse("invalid-path");
      const target = await changeTarget(project, fs);
      if (!target.ok) return target;
      const entry = await resolveMovable(target.pagesReal, entryPath, fs);
      if (!entry.ok) return entry;
      const destination = await resolveFolderEntry(target.pagesReal, split(folder), fs);
      if (!destination.ok) return destination;
      const name = split(entryPath).pop() as string;
      if (entry.isFolder) {
        // Never into itself or a folder inside it.
        const rel = path.relative(entry.real, destination.real);
        if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) return refuse("invalid-path");
        if (split(folder).length + 1 + (await depthBelow(entry.real, fs)) > PAGE_MAX_FOLDER_DEPTH) return refuse("too-deep");
      }
      const newPath = [...split(folder), name].join("/");
      if (newPath === entryPath) return { ok: true, path: newPath };
      if (await nameTaken(destination.real, name, fs)) return refuse("exists");
      if (!(await destinationFree(path.join(destination.real, name), entry.stats, fs))) return refuse("exists");
      await fs.rename(entry.real, path.join(destination.real, name));
      return { ok: true, path: newPath };
    } catch (error) {
      return unreadable(error);
    }
  });
}

/** Makes a folder, at most 3 deep, never over an existing name in any letter case. */
export function makePageFolder(project: ProjectRef, folder: string, name: string, deps?: Deps): Promise<Changed> {
  const fs = { ...nodeDeps, ...deps };
  return withPagesWriteLock(async () => {
    try {
      if (!isPageFolderName(name)) return refuse("invalid-name");
      if (!isPageFolderPath(folder)) return refuse("invalid-path");
      if (split(folder).length + 1 > PAGE_MAX_FOLDER_DEPTH) return refuse("too-deep");
      const target = await changeTarget(project, fs);
      if (!target.ok) return target;
      const parent = await resolveFolderEntry(target.pagesReal, split(folder), fs);
      if (!parent.ok) return parent;
      if (await nameTaken(parent.real, name, fs)) return refuse("exists");
      await fs.mkdir(path.join(parent.real, name));
      return { ok: true, path: [...split(folder), name].join("/") };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return refuse("exists");
      return unreadable(error);
    }
  });
}

/** The most numbered names a delete tries on one date before refusing. */
const MAX_DELETED_SUFFIX = 99;

/**
 * Deletes a page by renaming it into <project folder>/deleted-pages/ as "<name> (deleted YYYY-MM-DD).md",
 * adding " 2", " 3"… when that name is held. The deleted-pages folder is made when missing, and its real
 * path must be exactly <project folder>/deleted-pages. Nothing is unlinked.
 */
export function deletePage(project: ProjectRef, pagePath: string, now: Date, deps?: Deps): Promise<{ ok: true; deletedAs: string } | PageStoreRefusal> {
  const fs = { ...nodeDeps, ...deps };
  return withPagesWriteLock(async () => {
    try {
      if (!isPagePath(pagePath)) return refuse("invalid-path");
      if (project.status !== "active") return refuse("project-archived");
      const page = await resolvePage(project, pagePath, fs);
      if (!page.ok) return page;
      let deleted = await resolveProjectFolder(project, DELETED_FOLDER, fs);
      if (!deleted.ok && deleted.reason === "not-found") {
        // Only when nothing at all holds the name: a dangling link there is refused, never followed.
        try {
          await fs.lstat(path.join(project.folder, DELETED_FOLDER));
          return refuse("outside-pages");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        await fs.mkdir(path.join(project.folder, DELETED_FOLDER));
        deleted = await resolveProjectFolder(project, DELETED_FOLDER, fs);
      }
      if (!deleted.ok) return deleted.reason === "not-a-folder" ? refuse("outside-pages") : deleted;
      const stem = (split(pagePath).pop() as string).slice(0, -PAGE_EXTENSION.length);
      const base = `${stem} (deleted ${now.toISOString().slice(0, 10)})`;
      for (let n = 1; n <= MAX_DELETED_SUFFIX; n++) {
        const candidate = `${base}${n === 1 ? "" : ` ${n}`}${PAGE_EXTENSION}`;
        if (await nameTaken(deleted.real, candidate, fs)) continue;
        if (!(await destinationFree(path.join(deleted.real, candidate), page.stats, fs))) continue;
        await fs.rename(page.real, path.join(deleted.real, candidate));
        return { ok: true, deletedAs: candidate };
      }
      return refuse("exists");
    } catch (error) {
      return unreadable(error);
    }
  });
}

/**
 * Whether an absolute path is a page of an active project, by real path. No lookup is made unless the
 * path's text is a full path, not a network path, and inside an active project's pages folder; then
 * the page checks of a read apply, so a link into a page, a wrong letter case or a second hard link
 * answer no.
 */
export async function checkPagePath(
  projects: readonly ProjectRef[],
  target: string,
  deps?: Deps,
): Promise<{ ok: true; page: { slug: string; path: string } | null } | PageStoreRefusal> {
  const fs = { ...nodeDeps, ...deps };
  const no = { ok: true as const, page: null };
  if (!isFullPath(target)) return no;
  for (const project of projects) {
    if (project.status !== "active") continue;
    const pagesText = path.join(project.folder, PAGES_FOLDER);
    if (!isNamedInside(target, [pagesText])) continue;
    const pagePath = path.relative(pagesText, target).split(path.sep).join("/");
    if (!isPagePath(pagePath)) return no;
    try {
      const page = await resolvePage(project, pagePath, fs);
      return page.ok ? { ok: true, page: { slug: project.slug, path: pagePath } } : no;
    } catch (error) {
      return unreadable(error);
    }
  }
  return no;
}

export interface PagesHandlerDeps extends ReadNoteHandlerDeps {
  listProjects: ListProjects;
  findProject: FindProject;
  now?: () => Date;
  fs?: Deps;
}

/** The Zaki folder: settings read fresh, the folder by setup's check; never a message (they name folders). */
async function pagesRoot(deps: PagesHandlerDeps): Promise<{ ok: true; root: string } | PageStoreRefusal> {
  const read = await readZakiSettings(deps.settings);
  if (!read.ok) return refuse("settings-invalid");
  const resolved = await deps.resolveFolder(read.settings.folder);
  if (!resolved.ok) return refuse("settings-invalid");
  return { ok: true, root: resolved.folder };
}

async function projectFor(deps: PagesHandlerDeps, slug: string): Promise<{ ok: true; project: ProjectRef } | PageStoreRefusal> {
  const root = await pagesRoot(deps);
  if (!root.ok) return root;
  const found = await deps.findProject(root.root, slug);
  // The store's reason may be any text; the screen gets one fixed word.
  return found.ok ? found : refuse("project-not-found");
}

/** The page handlers; each parses its input with its contract's schema before anything else. */
export function createPagesHandlers(deps: PagesHandlerDeps) {
  const now = deps.now ?? (() => new Date());
  const fs = deps.fs;
  return {
    tree: async (input: unknown) => {
      const { slug } = pagesTreeRpc.input.parse(input);
      const found = await projectFor(deps, slug);
      return found.ok ? listPageTree(found.project, fs) : found;
    },
    read: async (input: unknown) => {
      const { slug, path: pagePath } = pagesReadRpc.input.parse(input);
      const found = await projectFor(deps, slug);
      return found.ok ? readPageText(found.project, pagePath, fs) : found;
    },
    create: async (input: unknown) => {
      const { slug, folder, name, text } = pagesCreateRpc.input.parse(input);
      const found = await projectFor(deps, slug);
      return found.ok ? createPage(found.project, folder, name, text ?? "", fs) : found;
    },
    rename: async (input: unknown) => {
      const { slug, path: entryPath, name } = pagesRenameRpc.input.parse(input);
      const found = await projectFor(deps, slug);
      return found.ok ? renamePageEntry(found.project, entryPath, name, fs) : found;
    },
    move: async (input: unknown) => {
      const { slug, path: entryPath, folder } = pagesMoveRpc.input.parse(input);
      const found = await projectFor(deps, slug);
      return found.ok ? movePageEntry(found.project, entryPath, folder, fs) : found;
    },
    mkdir: async (input: unknown) => {
      const { slug, folder, name } = pagesMkdirRpc.input.parse(input);
      const found = await projectFor(deps, slug);
      return found.ok ? makePageFolder(found.project, folder, name, fs) : found;
    },
    delete: async (input: unknown) => {
      const { slug, path: pagePath } = pagesDeleteRpc.input.parse(input);
      const found = await projectFor(deps, slug);
      return found.ok ? deletePage(found.project, pagePath, now(), fs) : found;
    },
    check: async (input: unknown) => {
      const { path: target } = pagesCheckRpc.input.parse(input);
      const root = await pagesRoot(deps);
      if (!root.ok) return root;
      const listed = await deps.listProjects(root.root);
      if (!listed.ok) return refuse("project-not-found");
      return checkPagePath(listed.projects, target, fs);
    },
    // PG-13 (BT-5e/T-0185): read-only; the project's own tree and reads, the target only compared with tree paths.
    linkedFrom: async (input: unknown) => {
      const { slug, path: target } = pagesLinkedFromRpc.input.parse(input);
      const found = await projectFor(deps, slug);
      if (!found.ok) return found;
      const project = found.project;
      return findLinkedFrom({ target, tree: () => listPageTree(project, fs), read: (pagePath) => readPageText(project, pagePath, fs) });
    },
  };
}
