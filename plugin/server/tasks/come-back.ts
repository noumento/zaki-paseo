// Setting a task aside until a day, and bringing it back (BT-6d/T-0310: TSK-17, TSK-18). Every change reads the task
// file first and decides from it, never from a status the client sends: the status in the file; for a task in
// progress, whether its chat has finished, by the same reading of Paseo's session list Today makes (a chat Paseo no
// longer lists, or lists under another task, has finished; one working or holding a request has not); and her local
// today, made the way today.read makes it. A refused change writes nothing. The come_back key never changes a status by
// itself: a task set aside from In progress or Done becomes To do in the same write, as the equivalent move does, and
// only then is the change told to `changed` (the episode verdict of EPI-3, R6). Every change runs under the
// process-wide task write lock.
import { comeBackSchema, latestComeBackDay, type Task, type TaskId, watchSchema } from "../../shared/tasks";
import {
  TASK_COME_BACK_REFUSALS,
  type TaskComeBackRefusalReason,
  type TasksBringBackOutput,
  type TasksSetAsideOutput,
  tasksBringBackRpc,
  tasksSetAsideRpc,
} from "../../shared/tasks-rpc";
import type { VerdictWriter } from "../episodes/verdict";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { boundAgent, holdsRequest, isWorking, type ListedAgent, listAllSessions, localDate, type TodayAgents } from "../today/read";
import { withTaskWriteLock } from "./lock";
import { type TaskChanged, tell, verdictFor, withoutComeBack } from "./moves";
import { nodeTaskStoreDeps, readTask, type TaskStoreDeps, taskRoot, writeTask } from "./store";

export interface ComeBackDeps {
  now: () => Date;
  /** Her time zone; unset is the daemon's own, as for today.read. */
  timeZone?: string;
  store: TaskStoreDeps;
}
export const nodeComeBackDeps: ComeBackDeps = { now: () => new Date(), store: nodeTaskStoreDeps };

const refuse = <R extends TaskComeBackRefusalReason>(reason: R) => ({ ok: false as const, reason, message: TASK_COME_BACK_REFUSALS[reason] });

/** A task in progress whose chat is still going: its bound session is working or holds a request (Today's predicate). */
function chatGoing(task: Task, agents: readonly ListedAgent[]): boolean {
  const sessions = new Map(agents.map((agent) => [agent.id, agent]));
  const agent = boundAgent(task, sessions);
  return agent !== undefined && (isWorking(agent) || holdsRequest(agent));
}

/**
 * TSK-18: sets the task `id` aside until `on`, waiting to hear from `watch` (trimmed; empty is none). Allowed from a
 * suggestion and from To do (the status stays), from In progress once its chat has finished (To do, its chat cleared
 * as Back to To do clears it) and from Done (To do, its chat kept as the Done to To do move keeps it). Refused for a
 * rejected task, a chat still going, a day that is not after her today or is past a year from it, and a watch that is
 * not one line of at most 80 characters. A task already set aside gets a whole new come_back.
 */
export async function setAside(
  root: string,
  id: TaskId,
  on: string,
  watch: string | null,
  paseo: TodayAgents,
  deps: ComeBackDeps = nodeComeBackDeps,
  changed?: TaskChanged,
): Promise<TasksSetAsideOutput> {
  const read = await readTask(root, id, deps.store);
  if (!read.ok) return read;
  const task = read.task;
  if (task.status === "rejected") return refuse("set-aside-rejected");
  const now = deps.now();
  const today = localDate(now, deps.timeZone);
  if (on <= today) return refuse("come-back-too-soon");
  if (on > latestComeBackDay(today)) return refuse("come-back-too-far");
  const trimmed = watch?.trim() ?? "";
  const cleanWatch = trimmed === "" ? null : trimmed;
  if (cleanWatch !== null && !watchSchema.safeParse(cleanWatch).success) return refuse("watch-invalid");
  if (task.status === "in_progress") {
    const agents = await listAllSessions(paseo);
    if (agents === null) return refuse("sessions-unavailable");
    if (chatGoing(task, agents)) return refuse("set-aside-chat-running");
  }
  const at = now.toISOString();
  const comeBack = comeBackSchema.parse({ on, watch: cleanWatch, set: at });
  const aside: Task = { ...task, come_back: comeBack, updated: at };
  if (task.status === "in_progress") Object.assign(aside, { status: "todo", session: null });
  if (task.status === "done") aside.status = "todo";
  const written = await writeTask(root, aside, deps.store);
  if (!written.ok) return written;
  if (aside.status !== task.status) tell(changed, task, aside);
  return { ok: true, task: aside };
}

/** TSK-18: Bring back now removes come_back; the status stays. Refused for a task that is not set aside. */
export async function bringBack(root: string, id: TaskId, deps: ComeBackDeps = nodeComeBackDeps): Promise<TasksBringBackOutput> {
  const read = await readTask(root, id, deps.store);
  if (!read.ok) return read;
  if (read.task.come_back === undefined) return refuse("bring-back-not-allowed");
  const back: Task = { ...withoutComeBack(read.task), updated: deps.now().toISOString() };
  const written = await writeTask(root, back, deps.store);
  return written.ok ? { ok: true, task: back } : written;
}

/** EPI-3: `verdict`, when given, is told of a set-aside that moved a task whose file names a chat. */
type HandlerDeps = ReadNoteHandlerDeps & { comeBack?: ComeBackDeps; verdict?: VerdictWriter };

// Each handler parses its input here whatever the caller's type says (the schema is the clearance boundary), then
// reads the settings and the task under the lock, so the file it decides from is the file it writes.
export function createSetAsideHandler(deps: HandlerDeps) {
  return async (input: unknown, context: { paseo: TodayAgents }): Promise<TasksSetAsideOutput> => {
    const { id, on, watch } = tasksSetAsideRpc.input.parse(input);
    return withTaskWriteLock(async () => {
      const root = await taskRoot(deps);
      if (!root.ok) return root;
      return setAside(root.root, id, on, watch, context.paseo, deps.comeBack, verdictFor(deps.verdict, root.root));
    });
  };
}

export function createBringBackHandler(deps: HandlerDeps) {
  return async (input: unknown): Promise<TasksBringBackOutput> => {
    const { id } = tasksBringBackRpc.input.parse(input);
    return withTaskWriteLock(async () => {
      const root = await taskRoot(deps);
      if (!root.ok) return root;
      return bringBack(root.root, id, deps.comeBack);
    });
  };
}
