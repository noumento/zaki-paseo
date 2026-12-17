// One Paseo workspace per project (BT-4/T-0099: PRJ-3, PRJ-5, PRJ-9). The project file records the
// workspace's id. A recorded workspace is used only when Paseo still has it, active, and its folder is
// exactly the project's real folder (R3: a session can edit project.json, so the id alone proves nothing);
// otherwise a new workspace is made through Paseo's workspace API with that folder and the project's title,
// and its id recorded. Never workspaces.open(path): with several workspaces in one folder its choice is
// unmeasured, and it can unarchive an old one (T-0096 Q1.5). Archived and unknown ids look alike to Paseo
// (refresh answers null for both), and both get a new workspace.
//
// The folder Paseo gives a session is the folder of the handle's last refresh (@getpaseo/client 0.18.2,
// createWorkspaceHandleFactory: agents.create uses `current ?? refresh()`), so the handle returned here,
// whose snapshot was just checked, is the one the caller must create the session on.
import path from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { type ProjectFile, projectFileSchema } from "../../shared/projects";
import {
  PROJECT_OPEN_REFUSALS,
  type ProjectOpenRefusalReason,
  type ProjectRefusalReason,
  type ProjectsOpenOutput,
  projectsOpenRpc,
} from "../../shared/projects-rpc";
import type { ReadNoteHandlerDeps } from "../notes-read";
import type { PathApi } from "../folder";
import { isFullPath } from "../permission-checks";
import {
  nodeProjectStoreDeps,
  type ProjectRefusal,
  type ProjectStoreDeps,
  projectRoot,   readProject,
  recordProjectWorkspace,
  type WorkspaceFollowUps,
  withProjectWriteLock,
} from "./store";

type Paseo = PluginHandlerContext["paseo"];
/** The slice of the handler context's `paseo` the workspace code uses. */
export type WorkspacePaseo = { workspaces: Pick<Paseo["workspaces"], "create" | "ref"> };
export type WorkspaceHandle = ReturnType<Paseo["workspaces"]["ref"]>;
export type WorkspaceSnapshot = NonNullable<Awaited<ReturnType<WorkspaceHandle["refresh"]>>>;

export interface WorkspaceDeps {
  projects: ProjectStoreDeps;
  /** One plugin log line; never a path. */
  log: (line: string) => void;
  platform: NodeJS.Platform;
}
export const nodeWorkspaceDeps: WorkspaceDeps = { projects: nodeProjectStoreDeps, log: (line) => console.error(line), platform: process.platform };

export type EnsureRefusal =
  | { ok: false; reason: "project-archived" }
  /** The store's own refusal word for a project it cannot find or read as a project. */
  | { ok: false; reason: "project-missing"; store: ProjectRefusalReason }
  | { ok: false; reason: "workspace-failed" }
  | { ok: false; reason: "workspace-elsewhere" }
  | { ok: false; reason: "unreadable"; code: string }
  | { ok: false; reason: "unwritable"; code: string };
export type EnsureResult = { ok: true; handle: WorkspaceHandle; workspaceId: string; folder: string; created: boolean } | EnsureRefusal;

/**
 * R3: whether a refreshed workspace is this project's: Paseo still has it, no archive is under way, and its
 * folder is a full path naming exactly the project's real folder. path.relative compares letter case
 * exactly on macOS and Linux and ignores it on Windows, as the store's own folder checks do.
 */
export function isProjectWorkspace(snapshot: WorkspaceSnapshot | null, folder: string, pathApi: PathApi = path): boolean {
  if (snapshot === null || snapshot.archivingAt !== null) return false;
  const directory = snapshot.workspaceDirectory;
  if (typeof directory !== "string" || !isFullPath(directory, pathApi)) return false;
  return pathApi.relative(directory, folder) === "";
}

/** Refreshes the recorded workspace and returns its handle when it is the project's; null when it is not. Throws what Paseo throws. */
async function ownWorkspace(paseo: WorkspacePaseo, id: string | null, folder: string): Promise<WorkspaceHandle | null> {
  if (id === null) return null;
  const handle = paseo.workspaces.ref(id);
  return isProjectWorkspace(await handle.refresh(), folder) ? handle : null;
}

const workspaceIdSchema = projectFileSchema.shape.workspace.unwrap();

/** S1: the one plugin line for a workspace Zaki made, refused, and could not archive. No Paseo text, no path. */
export const WORKSPACE_LEFT_LINE = "zaki-paseo: Zaki could not archive a project workspace it had just made and refused; it stays in Paseo's sidebar.";

/**
 * S1 (orchestrator ruling 2026-12-04): archives a workspace this call created and is about to refuse, so a
 * refused Start or Open leaves nothing behind. Best effort: a failure is logged by one fixed line and never
 * changes the refusal. Called only with the handle workspaces.create just returned.
 */
async function discardCreated(created: WorkspaceHandle, deps: WorkspaceDeps): Promise<void> {
  try {
    const result = await created.archive();
    if (result.error !== null) deps.log(WORKSPACE_LEFT_LINE);
  } catch {
    deps.log(WORKSPACE_LEFT_LINE);
  }
}

/**
 * PRJ-3: the project's workspace, made and recorded when needed. Runs under the projects write lock, so two
 * uses make one workspace and the recorded id is never written over a rename or an archive. R4: the
 * project's status is read here, under the lock, so an archived project gets no workspace.
 */
export function ensureProjectWorkspace(root: string, slug: string, paseo: WorkspacePaseo, deps: WorkspaceDeps = nodeWorkspaceDeps): Promise<EnsureResult> {
  return withProjectWriteLock(() => ensureUnlocked(root, slug, paseo, deps));
}

/** A store refusal as ensure answers it: a disk error keeps its code; anything else is a missing project. */
function missing(refusal: ProjectRefusal): EnsureRefusal {
  return refusal.reason === "unreadable" || refusal.reason === "unwritable" ? refusal : { ok: false, reason: "project-missing", store: refusal.reason };
}

async function ensureUnlocked(root: string, slug: string, paseo: WorkspacePaseo, deps: WorkspaceDeps): Promise<EnsureResult> {
  const read = await readProject(root, slug, deps.projects);
  if (!read.ok) return missing(read);
  const { project, folder } = read;
  if (project.status !== "active") return { ok: false, reason: "project-archived" };
  let handle: WorkspaceHandle | null;
  try {
    handle = await ownWorkspace(paseo, project.workspace, folder);
  } catch {
    // A daemon error is not an unknown workspace: making a new one here would leave two.
    return { ok: false, reason: "workspace-failed" };
  }
  if (handle !== null) {
    if (handle.current()?.title !== project.title) {
      try {
        // A rename Paseo could not follow, put right now; a failure here never stops the use.
        await handle.setTitle(project.title);
      } catch {
        // The workspace keeps its old name until the next use.
      }
    }
    return { ok: true, handle, workspaceId: handle.id, folder, created: false };
  }
  let created: WorkspaceHandle;
  try {
    created = await paseo.workspaces.create({ source: { kind: "directory", path: folder }, title: project.title });
  } catch {
    // Paseo's error text names folders: never passed on.
    return { ok: false, reason: "workspace-failed" };
  }
  if (!isProjectWorkspace(created.current(), folder)) {
    // Q-B (orchestrator, 2026-12-04): loud, never silent. Lengths and platform only, never a path.
    const reported = created.current()?.workspaceDirectory ?? "";
    deps.log(`zaki-paseo: Paseo placed a new project workspace in another folder (expected ${folder.length} characters, got ${reported.length}; platform ${deps.platform})`);
    await discardCreated(created, deps);
    return { ok: false, reason: "workspace-elsewhere" };
  }
  if (!workspaceIdSchema.safeParse(created.id).success) {
    await discardCreated(created, deps);
    return { ok: false, reason: "workspace-failed" };
  }
  const recorded = await recordProjectWorkspace(root, slug, created.id, deps.projects);
  if (!recorded.ok) {
    await discardCreated(created, deps);
    return missing(recorded);
  }
  return { ok: true, handle: created, workspaceId: created.id, folder, created: true };
}

/** R2: Paseo's answer to an archive of a workspace it does not have (measured, T-0096 Q1.4). */
const NOT_FOUND_PREFIX = "Workspace not found";

/**
 * PRJ-3: rename and archive reach the project's own workspace only (R3). A workspace Paseo no longer has,
 * or one in another folder, is left alone and the project counts as updated: the next use makes a new one.
 */
export const workspaceFollowUps: WorkspaceFollowUps<WorkspacePaseo> = {
  async rename(project: ProjectFile, folder: string, paseo: WorkspacePaseo) {
    try {
      const handle = await ownWorkspace(paseo, project.workspace, folder);
      if (handle !== null) await handle.setTitle(project.title);
      return { updated: true };
    } catch {
      return { updated: false };
    }
  },
  async archive(project: ProjectFile, folder: string, paseo: WorkspacePaseo) {
    try {
      const handle = await ownWorkspace(paseo, project.workspace, folder);
      if (handle === null) return { updated: true };
      const result = await handle.archive();
      return { updated: result.error === null || result.error.startsWith(NOT_FOUND_PREFIX) };
    } catch {
      return { updated: false };
    }
  },
};

const openRefusal = <R extends ProjectOpenRefusalReason>(reason: R) => ({ ok: false as const, reason, message: PROJECT_OPEN_REFUSALS[reason] });

/** The projects.open handler (PRJ-9, R7): ensures the workspace and answers its id, never a path. */
export function createOpenProjectHandler(handlerDeps: ReadNoteHandlerDeps, deps: WorkspaceDeps = nodeWorkspaceDeps) {
  return async (input: unknown, context: { paseo: WorkspacePaseo }): Promise<ProjectsOpenOutput> => {
    const { slug } = projectsOpenRpc.input.parse(input);
    const root = await projectRoot(handlerDeps);
    if (!root.ok) return root;
    const ensured = await ensureProjectWorkspace(root.root, slug, context.paseo, deps);
    if (ensured.ok) return { ok: true, workspaceId: ensured.workspaceId };
    switch (ensured.reason) {
      case "project-archived":
        return openRefusal("project-archived");
      case "workspace-failed":
        return openRefusal("workspace-failed");
      case "workspace-elsewhere":
        return openRefusal("workspace-elsewhere");
      case "unreadable":
      case "unwritable":
        return { ok: false, reason: ensured.reason, code: ensured.code };
      case "project-missing":
        return { ok: false, reason: ensured.store };
    }
  };
}
