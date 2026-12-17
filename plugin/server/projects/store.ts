// The project store (BT-4/T-0097: PRJ-1, PRJ-2). A project is the folder projects/{slug}/ in the Zaki
// folder, holding project.json (written only by the plugin) and pages/ (the user's own). The plugin writes
// a project file whole (a temporary file, then a rename), only directly in a project folder found by real
// path, over nothing or over a plain file with no other name. projects/ must be a real folder whose real
// path is exactly <real Zaki folder>/projects, and a project folder's real path must be exactly
// <real projects/>/<slug>, letter case included, so a link anywhere on the way is refused. A slug of the
// wrong shape is refused before any file-system call. A folder in projects/ with no valid project file is
// counted by the list, never named, repaired or changed. Every change runs under the projects write lock.
import { constants, promises as fsp } from "node:fs";
import path from "node:path";
import {
  cleanProjectTitle,
  GENERAL_SLUG,
  makeSlug,
  MAX_PROJECT_FILE_BYTES,
  OVERVIEW_PAGE,
  overviewPageText,
  PAGES_FOLDER,
  PROJECT_FILE,
  type ProjectFile,
  ProjectSlugSchema,
  PROJECTS_FOLDER,
  type ProjectStatus,
  parseProjectFile,
  projectFileSchema,
  serializeProjectFile,
} from "../../shared/projects";
import {
  PROJECT_ACTION_REFUSALS,
  type ProjectActionRefusalReason,
  type ProjectRefusalReason,
  type ProjectsArchiveOutput,
  type ProjectsCreateOutput,
  type ProjectsListOutput,
  type ProjectsRenameOutput,
  type ProjectsUnarchiveOutput,
  projectsArchiveRpc,
  projectsCreateRpc,
  projectsListRpc,
  projectsRenameRpc,
  projectsUnarchiveRpc,
  WORKSPACE_NOT_UPDATED,
} from "../../shared/projects-rpc";
import { errorCode } from "../gather/notes";
import { isDirectChild, type ReadNoteHandlerDeps, readCapped, realpathOrNull } from "../notes-read";
import { isFullPath, isLoneFileOrMissing, isNamedInside, nodeWriteCheckFs, type WriteCheckFs } from "../permission-checks";
import { nodeStoreFs, type StoreFs, writeWhole } from "../runs-store";
import { readZakiSettings } from "../settings";

/** The file operations the store uses; tests replace them to record or fault a call. */
export interface ProjectStoreDeps {
  fs: StoreFs;
  check: WriteCheckFs;
  /** Opens a project file to read it. */
  open: (file: string, flags: number) => Promise<fsp.FileHandle>;
  /** Makes one folder, failing when anything already has its name (never recursive). */
  mkdir: (dir: string) => Promise<void>;
  now: () => Date;
}

export const nodeProjectStoreDeps: ProjectStoreDeps = {
  fs: nodeStoreFs,
  check: nodeWriteCheckFs,
  open: (file, flags) => fsp.open(file, flags),
  mkdir: async (dir) => {
    await fsp.mkdir(dir);
  },
  now: () => new Date(),
};

// Read-only, never following a link in the last part, and never waiting on a pipe (the task store's flags).
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** A project as other tickets use it: `folder` is the checked real path of <Zaki folder>/projects/<slug>. */
export type ProjectRef = { slug: string; title: string; status: "active" | "archived"; folder: string };
export type ProjectRefusal =
  | { ok: false; reason: ProjectRefusalReason }
  | { ok: false; reason: "unreadable"; code: string }
  | { ok: false; reason: "unwritable"; code: string };

const refuse = (reason: ProjectRefusalReason): ProjectRefusal => ({ ok: false, reason });
const unreadable = (error: unknown): ProjectRefusal => ({ ok: false, reason: "unreadable", code: errorCode(error) });
const unwritable = (error: unknown): ProjectRefusal => ({ ok: false, reason: "unwritable", code: errorCode(error) });
const refuseAction = <R extends ProjectActionRefusalReason>(reason: R) => ({ ok: false as const, reason, message: PROJECT_ACTION_REFUSALS[reason] });

/** The end of the chain of project changes: settles when the last queued change has finished. */
let tail: Promise<unknown> = Promise.resolve();

/**
 * Runs `fn` after every project change queued before it has finished (the task write lock's pattern), so
 * two creates cannot take one slug and a rename never writes over an archive it read before.
 */
export function withProjectWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(() => fn());
  tail = run.catch(() => undefined);
  return run;
}

export type ProjectsFolderResolution = { ok: true; projectsFolder: string } | ProjectRefusal;

/** The containment guard for projects/: its real path is exactly <real Zaki folder>/projects, a folder. Never throws. */
export async function resolveProjectsFolder(root: string, deps: ProjectStoreDeps = nodeProjectStoreDeps): Promise<ProjectsFolderResolution> {
  const expected = path.join(root, PROJECTS_FOLDER);
  // path.join turns a leading "//" into "/" on macOS and Linux, so the folder's own text is checked too.
  if (!isFullPath(root) || !isNamedInside(root, [root]) || !isNamedInside(expected, [root])) return refuse("outside-zaki-folder");
  try {
    const realRoot = await realpathOrNull(deps.fs.realpath, root);
    const realProjects = await realpathOrNull(deps.fs.realpath, expected);
    if (realRoot === null || realProjects === null) return refuse("not-found");
    if (path.relative(path.join(realRoot, PROJECTS_FOLDER), realProjects) !== "") return refuse("outside-zaki-folder");
    if (!(await deps.check.lstat(realProjects)).isDirectory()) return refuse("not-found");
    return { ok: true, projectsFolder: realProjects };
  } catch (error) {
    return unreadable(error);
  }
}

/** A project folder in the real projects/ folder: its real path is exactly projects/<slug>, letter case included. */
async function projectFolderIn(projectsFolder: string, slug: string, deps: ProjectStoreDeps): Promise<{ ok: true; folder: string } | ProjectRefusal> {
  const folder = path.join(projectsFolder, slug);
  try {
    const real = await realpathOrNull(deps.fs.realpath, folder);
    if (real === null) return refuse("not-found");
    // A link (to anywhere), or a folder whose name differs in letter case on a disk that ignores case.
    if (!isDirectChild(projectsFolder, real) || path.basename(real) !== slug) return refuse("outside-zaki-folder");
    if (!(await deps.check.lstat(real)).isDirectory()) return refuse("not-found");
    return { ok: true, folder: real };
  } catch (error) {
    return unreadable(error);
  }
}

/** Whether the name project.json in a project folder is free or names exactly that entry (the task store's isOwnName). */
async function isOwnName(folder: string, deps: ProjectStoreDeps): Promise<boolean> {
  const real = await realpathOrNull(deps.fs.realpath, path.join(folder, PROJECT_FILE));
  return real === null || (isDirectChild(folder, real) && path.basename(real) === PROJECT_FILE);
}

/** Reads a project file: a plain file with no other name, that parses and names this folder's slug. */
async function readProjectFileIn(folder: string, slug: string, deps: ProjectStoreDeps): Promise<{ ok: true; project: ProjectFile } | ProjectRefusal> {
  const file = path.join(folder, PROJECT_FILE);
  try {
    if (!(await isOwnName(folder, deps))) return refuse("not-a-plain-file");
    let checked: Awaited<ReturnType<WriteCheckFs["lstat"]>>;
    try {
      checked = await deps.check.lstat(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return refuse("not-a-project");
      throw error;
    }
    if (!checked.isFile() || checked.nlink !== 1) return refuse("not-a-plain-file");
    let handle: fsp.FileHandle;
    try {
      handle = await deps.open(file, READ_FLAGS);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return refuse("not-a-project");
      if (code === "ELOOP") return refuse("not-a-plain-file");
      throw error;
    }
    let read: { text: string; truncated: boolean };
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.nlink !== 1) return refuse("not-a-plain-file");
      read = await readCapped(handle, MAX_PROJECT_FILE_BYTES);
    } finally {
      await handle.close();
    }
    if (read.truncated) return refuse("not-a-project");
    const parsed = parseProjectFile(read.text);
    if (!parsed.ok || parsed.project.slug !== slug) return refuse("not-a-project");
    return { ok: true, project: parsed.project };
  } catch (error) {
    return unreadable(error);
  }
}

/** Writes a project file whole, directly in a checked project folder, over nothing or a lone plain file. */
async function writeProjectFileIn(root: string, folder: string, project: ProjectFile, deps: ProjectStoreDeps): Promise<{ ok: true } | ProjectRefusal> {
  const text = serializeProjectFile(project);
  const target = path.join(folder, PROJECT_FILE);
  try {
    if (!(await isOwnName(folder, deps))) return refuse("not-a-plain-file");
    if (!(await isLoneFileOrMissing(target, deps.check))) return refuse("not-a-plain-file");
  } catch (error) {
    return unreadable(error);
  }
  try {
    await writeWhole({ zakiFolder: root, now: deps.now, fs: deps.fs }, target, text);
    return { ok: true };
  } catch (error) {
    return unwritable(error);
  }
}

/** Reads one project by slug: the whole project file and its folder's real path. Never throws. */
export async function readProject(
  root: string,
  slug: string,
  deps: ProjectStoreDeps = nodeProjectStoreDeps,
): Promise<{ ok: true; project: ProjectFile; folder: string } | ProjectRefusal> {
  // Before any file-system call: a slug of any other shape never reaches a path.
  if (!ProjectSlugSchema.safeParse(slug).success) return refuse("bad-slug");
  const projects = await resolveProjectsFolder(root, deps);
  if (!projects.ok) return projects;
  const folder = await projectFolderIn(projects.projectsFolder, slug, deps);
  if (!folder.ok) return folder;
  const read = await readProjectFileIn(folder.folder, slug, deps);
  return read.ok ? { ok: true, project: read.project, folder: folder.folder } : read;
}

const toRef = (project: ProjectFile, folder: string): ProjectRef => ({ slug: project.slug, title: project.title, status: project.status, folder });

/** Finds one project by slug (PRJ-4, PRJ-5 and the page calls use it). Never throws. */
export async function findProject(root: string, slug: string, deps: ProjectStoreDeps = nodeProjectStoreDeps): Promise<{ ok: true; project: ProjectRef } | ProjectRefusal> {
  const read = await readProject(root, slug, deps);
  return read.ok ? { ok: true, project: toRef(read.project, read.folder) } : read;
}

type ListedProject = { project: ProjectFile; folder: string };

/** Every project whose file is valid, and a count of every other entry that is not a plain file. */
async function listProjectFiles(root: string, deps: ProjectStoreDeps): Promise<{ ok: true; projects: ListedProject[]; unreadable: number } | ProjectRefusal> {
  const projects = await resolveProjectsFolder(root, deps);
  if (!projects.ok) return projects;
  let entries: string[];
  try {
    entries = await deps.fs.readdir(projects.projectsFolder);
  } catch (error) {
    return unreadable(error);
  }
  const listed: ListedProject[] = [];
  let unreadableCount = 0;
  for (const name of entries) {
    try {
      // A stray plain file (a .DS_Store, say) is no project folder: ignored, not counted.
      if ((await deps.check.lstat(path.join(projects.projectsFolder, name))).isFile()) continue;
    } catch {
      unreadableCount++;
      continue;
    }
    if (!ProjectSlugSchema.safeParse(name).success) {
      unreadableCount++;
      continue;
    }
    const folder = await projectFolderIn(projects.projectsFolder, name, deps);
    const read = folder.ok ? await readProjectFileIn(folder.folder, name, deps) : folder;
    if (folder.ok && read.ok) listed.push({ project: read.project, folder: folder.folder });
    else unreadableCount++;
  }
  // Code-unit order of the lower-cased title, then the slug: never locale order.
  const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  listed.sort((a, b) => cmp(a.project.title.toLowerCase(), b.project.title.toLowerCase()) || cmp(a.project.slug, b.project.slug));
  return { ok: true, projects: listed, unreadable: unreadableCount };
}

/** Lists projects/: active and archived projects, and a count of folders with no valid project file. Never throws. */
export async function listProjects(
  root: string,
  deps: ProjectStoreDeps = nodeProjectStoreDeps,
): Promise<{ ok: true; projects: ProjectRef[]; unreadable: number } | ProjectRefusal> {
  const listed = await listProjectFiles(root, deps);
  if (!listed.ok) return listed;
  return { ok: true, projects: listed.projects.map((p) => toRef(p.project, p.folder)), unreadable: listed.unreadable };
}

/**
 * PRJ-1: creates a project from a title. The slug is made from the title, unique among the entries in
 * projects/ whatever their letter case; the folder is made exclusively, then pages/, pages/Overview.md,
 * and last the project file, so a project exists only once it is whole. Call it under the write lock.
 */
export async function createProject(root: string, title: string, deps: ProjectStoreDeps = nodeProjectStoreDeps): Promise<ProjectsCreateOutput> {
  const clean = cleanProjectTitle(title);
  if (clean === null) return refuseAction("title-invalid");
  const projects = await resolveProjectsFolder(root, deps);
  if (!projects.ok) return projects;
  let names: string[];
  try {
    names = await deps.fs.readdir(projects.projectsFolder);
  } catch (error) {
    return unreadable(error);
  }
  const slug = makeSlug(clean, names);
  try {
    // Exclusive: fails when anything took the name since the list above.
    await deps.mkdir(path.join(projects.projectsFolder, slug));
  } catch (error) {
    return unwritable(error);
  }
  const folder = await projectFolderIn(projects.projectsFolder, slug, deps);
  if (!folder.ok) return folder;
  const now = deps.now().toISOString();
  const project: ProjectFile = { title: clean, slug, status: "active", created: now, updated: now, workspace: null };
  try {
    await deps.mkdir(path.join(folder.folder, PAGES_FOLDER));
    // StoreFs.writeFile creates the file and fails when anything already has its name.
    await deps.fs.writeFile(path.join(folder.folder, PAGES_FOLDER, OVERVIEW_PAGE), overviewPageText(clean));
  } catch (error) {
    return unwritable(error);
  }
  const written = await writeProjectFileIn(root, folder.folder, project, deps);
  return written.ok ? { ok: true, project } : written;
}

/** Reads a project, applies `change` and writes it back with a new updated time; refusals write nothing. */
async function changeProject(
  root: string,
  slug: string,
  change: (project: ProjectFile) => ProjectFile | null,
  deps: ProjectStoreDeps,
): Promise<{ ok: true; project: ProjectFile } | ProjectRefusal> {
  const read = await readProject(root, slug, deps);
  if (!read.ok) return read;
  const changed = change(read.project);
  // Nothing to change: nothing is written.
  if (changed === null) return { ok: true, project: read.project };
  const project = { ...changed, updated: deps.now().toISOString() };
  const written = await writeProjectFileIn(root, read.folder, project, deps);
  return written.ok ? { ok: true, project } : written;
}

/** PRJ-2: renames a project. The title changes; the slug, and so the folder, never do. */
export async function renameProject(root: string, slug: string, title: string, deps: ProjectStoreDeps = nodeProjectStoreDeps): Promise<ProjectsRenameOutput> {
  if (!ProjectSlugSchema.safeParse(slug).success) return refuse("bad-slug");
  const clean = cleanProjectTitle(title);
  if (clean === null) return refuseAction("title-invalid");
  return changeProject(root, slug, (project) => (project.title === clean ? null : { ...project, title: clean }), deps);
}

/** PRJ-2: archives or unarchives a project, changing only its status. General cannot be archived. */
export async function setProjectStatus(
  root: string,
  slug: string,
  status: ProjectStatus,
  deps: ProjectStoreDeps = nodeProjectStoreDeps,
): Promise<ProjectsArchiveOutput> {
  if (!ProjectSlugSchema.safeParse(slug).success) return refuse("bad-slug");
  if (slug === GENERAL_SLUG && status === "archived") return refuseAction("general-cannot-archive");
  return changeStatus(root, slug, status, deps);
}

/** Sets a project's status with no General check; only unarchive calls it directly. */
async function changeStatus(root: string, slug: string, status: ProjectStatus, deps: ProjectStoreDeps): Promise<ProjectsUnarchiveOutput> {
  if (!ProjectSlugSchema.safeParse(slug).success) return refuse("bad-slug");
  return changeProject(root, slug, (project) => (project.status === status ? null : { ...project, status }), deps);
}

/**
 * PRJ-3 (BT-4/T-0099): records the project workspace's id in the project file, changing nothing else but
 * the updated time. Call it under the write lock. The id must have the project file's id shape.
 */
export async function recordProjectWorkspace(
  root: string,
  slug: string,
  workspace: string,
  deps: ProjectStoreDeps = nodeProjectStoreDeps,
): Promise<{ ok: true; project: ProjectFile } | ProjectRefusal> {
  if (!ProjectSlugSchema.safeParse(slug).success) return refuse("bad-slug");
  if (!projectFileSchema.shape.workspace.safeParse(workspace).success || workspace === null) return refuse("not-a-project");
  return changeProject(root, slug, (project) => (project.workspace === workspace ? null : { ...project, workspace }), deps);
}

/** The Zaki folder for a project call: settings read fresh, the folder by setup's check; never a message or a path. */
export async function projectRoot(deps: ReadNoteHandlerDeps): Promise<{ ok: true; root: string } | { ok: false; reason: "settings-invalid" }> {
  const invalid = { ok: false as const, reason: "settings-invalid" as const };
  const read = await readZakiSettings(deps.settings);
  if (!read.ok) return invalid;
  const resolved = await deps.resolveFolder(read.settings.folder);
  // Setup's folder messages name folders, and a project error never sends a path to the screen.
  if (!resolved.ok) return invalid;
  return { ok: true, root: resolved.folder };
}

// Each handler parses its input here whatever the caller's type says (the schema is the clearance
// boundary, and it refuses a slug of the wrong shape), then reads the settings, under the lock for a change.

export function createListProjectsHandler(handlerDeps: ReadNoteHandlerDeps, deps: ProjectStoreDeps = nodeProjectStoreDeps) {
  return async (input: unknown): Promise<ProjectsListOutput> => {
    projectsListRpc.input.parse(input);
    const root = await projectRoot(handlerDeps);
    if (!root.ok) return root;
    const listed = await listProjectFiles(root.root, deps);
    // A list only reads, so its refusal is never "unwritable".
    if (!listed.ok) return listed.reason === "unwritable" ? { ok: false, reason: "unreadable", code: listed.code } : listed;
    // The screen gets each project file, never a path.
    return { ok: true, projects: listed.projects.map((p) => p.project), unreadable: listed.unreadable };
  };
}

export function createCreateProjectHandler(handlerDeps: ReadNoteHandlerDeps, deps: ProjectStoreDeps = nodeProjectStoreDeps) {
  return async (input: unknown): Promise<ProjectsCreateOutput> => {
    const { title } = projectsCreateRpc.input.parse(input);
    return withProjectWriteLock(async () => {
      const root = await projectRoot(handlerDeps);
      if (!root.ok) return root;
      return createProject(root.root, title, deps);
    });
  };
}

/**
 * PRJ-3 (BT-4/T-0099): what a rename or an archive does to the project's Paseo workspace once the project
 * file is written, under the same lock. `updated: false` means Paseo could not follow; the project file
 * keeps the change. Supplied by the workspace module (server/projects/workspace.ts), so this store holds no
 * Paseo call of its own.
 */
export interface WorkspaceFollowUps<P> {
  rename(project: ProjectFile, folder: string, paseo: P): Promise<{ updated: boolean }>;
  archive(project: ProjectFile, folder: string, paseo: P): Promise<{ updated: boolean }>;
}

export function createRenameProjectHandler<P>(handlerDeps: ReadNoteHandlerDeps, followUps: WorkspaceFollowUps<P>, deps: ProjectStoreDeps = nodeProjectStoreDeps) {
  return async (input: unknown, context: { paseo: P }): Promise<ProjectsRenameOutput> => {
    const { slug, title } = projectsRenameRpc.input.parse(input);
    return withProjectWriteLock(async () => {
      const root = await projectRoot(handlerDeps);
      if (!root.ok) return root;
      const renamed = await renameProject(root.root, slug, title, deps);
      if (!renamed.ok) return renamed;
      const read = await readProject(root.root, slug, deps);
      if (!read.ok) return { ...renamed, workspace: "not-updated" as const, message: WORKSPACE_NOT_UPDATED.rename };
      const followed = await followUps.rename(read.project, read.folder, context.paseo);
      return followed.updated ? renamed : { ...renamed, workspace: "not-updated" as const, message: WORKSPACE_NOT_UPDATED.rename };
    });
  };
}

export function createArchiveProjectHandler<P>(handlerDeps: ReadNoteHandlerDeps, followUps: WorkspaceFollowUps<P>, deps: ProjectStoreDeps = nodeProjectStoreDeps) {
  return async (input: unknown, context: { paseo: P }): Promise<ProjectsArchiveOutput> => {
    const { slug } = projectsArchiveRpc.input.parse(input);
    return withProjectWriteLock(async () => {
      const root = await projectRoot(handlerDeps);
      if (!root.ok) return root;
      const archived = await setProjectStatus(root.root, slug, "archived", deps);
      if (!archived.ok) return archived;
      const read = await readProject(root.root, slug, deps);
      if (!read.ok) return { ...archived, workspace: "not-updated" as const, message: WORKSPACE_NOT_UPDATED.archive };
      const followed = await followUps.archive(read.project, read.folder, context.paseo);
      return followed.updated ? archived : { ...archived, workspace: "not-updated" as const, message: WORKSPACE_NOT_UPDATED.archive };
    });
  };
}

export function createUnarchiveProjectHandler(handlerDeps: ReadNoteHandlerDeps, deps: ProjectStoreDeps = nodeProjectStoreDeps) {
  return async (input: unknown): Promise<ProjectsUnarchiveOutput> => {
    const { slug } = projectsUnarchiveRpc.input.parse(input);
    return withProjectWriteLock(async () => {
      const root = await projectRoot(handlerDeps);
      if (!root.ok) return root;
      return changeStatus(root.root, slug, "active", deps);
    });
  };
}
