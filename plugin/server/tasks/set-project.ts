// Giving a task a project (BT-4/T-0097: PRJ-4, US-PRJ-2). The change reads the task file first and decides
// from it: a rejected task is refused; a project must be an active project found by the project store's
// checked read (a slug of the wrong shape never reaches a path); null clears the project. Either way the
// proposed project is cleared, and nothing else in the task changes but its updated time. A refused change
// writes nothing. It runs under the process-wide task write lock, like every task change.
import type { Task, TaskId } from "../../shared/tasks";
import { TASK_SET_PROJECT_REFUSALS, type TaskSetProjectRefusalReason, type TasksSetProjectOutput, tasksSetProjectRpc } from "../../shared/tasks-rpc";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { findProject, nodeProjectStoreDeps, type ProjectStoreDeps } from "../projects/store";
import { withTaskWriteLock } from "./lock";
import { nodeTaskStoreDeps, readTask, type TaskStoreDeps, taskRoot, writeTask } from "./store";

export interface SetProjectDeps {
  now: () => Date;
  store: TaskStoreDeps;
  projects: ProjectStoreDeps;
}
export const nodeSetProjectDeps: SetProjectDeps = { now: () => new Date(), store: nodeTaskStoreDeps, projects: nodeProjectStoreDeps };

const refuse = <R extends TaskSetProjectRefusalReason>(reason: R) => ({ ok: false as const, reason, message: TASK_SET_PROJECT_REFUSALS[reason] });

/** PRJ-4: sets the task's project to an active project's slug, or to none with null. */
export async function setTaskProject(root: string, id: TaskId, project: string | null, deps: SetProjectDeps = nodeSetProjectDeps): Promise<TasksSetProjectOutput> {
  const read = await readTask(root, id, deps.store);
  if (!read.ok) return read;
  if (read.task.status === "rejected") return refuse("set-project-rejected");
  if (project !== null) {
    const found = await findProject(root, project, deps.projects);
    // A disk error is reported as such; every other refusal means the project cannot be used.
    if (!found.ok) return found.reason === "unreadable" ? { ok: false, reason: "unreadable", code: found.code } : refuse("project-not-active");
    if (found.project.status !== "active") return refuse("project-not-active");
  }
  const changed: Task = { ...read.task, project, proposed_project: null, updated: deps.now().toISOString() };
  const written = await writeTask(root, changed, deps.store);
  return written.ok ? { ok: true, task: changed } : written;
}

export function createSetProjectHandler(deps: ReadNoteHandlerDeps & { setProject?: SetProjectDeps }) {
  return async (input: unknown): Promise<TasksSetProjectOutput> => {
    // Parsed here whatever the caller's type says: the schema refuses a slug of the wrong shape.
    const { id, project } = tasksSetProjectRpc.input.parse(input);
    return withTaskWriteLock(async () => {
      const root = await taskRoot(deps);
      if (!root.ok) return root;
      return setTaskProject(root.root, id, project, deps.setProject);
    });
  };
}
