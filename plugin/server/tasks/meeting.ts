// calendar.start-task (BT-6c/T-0303: UI-30, TSK-16): her line on a meeting's card becomes a task of that meeting in To do,
// and is handed to Zaki by Start's own code. All of it runs in one hold of the task write lock, which startTask expects
// its caller to have. Once the task is written it stays, so a chat that could not be made costs her nothing she typed.
// The meeting's date and title come from the stored event,
// never from the client.
import { randomBytes } from "node:crypto";
import { CALENDAR_REFUSALS, meetingKey, meetingLinkOf, type MeetingRef, meetingRefOf } from "../../shared/calendar";
import { type CalendarStartTaskOutput, calendarStartTaskRpc, MEETING_GONE } from "../../shared/meeting-tasks-rpc";
import type { Task } from "../../shared/tasks";
import { readStoredCalendar } from "../calendar/store";
import { checkClaudeCredentials } from "../env-guard";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { localDate } from "../today/read";
import { withTaskWriteLock } from "./lock";
import { nodeStartDeps, type StartDeps, startTask, type TaskSessionPaseo } from "./start";
import { listTasks, readTask, taskRoot, writeTask } from "./store";

export interface MeetingTaskDeps {
  start: StartDeps;
  randomBytes: (count: number) => Uint8Array;
}

/** How long the same line for the same meeting is the same press: a second one, or one again after a lost answer. */
const SAME_PRESS_MS = 2 * 60_000;

/** The task an earlier press of this line made, when it is still in To do or in progress. */
function madeJustNow(tasks: readonly Task[], line: string, meeting: MeetingRef, now: Date): Task | undefined {
  return tasks.find(
    (task) =>
      (task.status === "todo" || task.status === "in_progress") &&
      task.title === line &&
      task.meeting !== undefined &&
      meetingKey(task.meeting) === meetingKey(meeting) &&
      Math.abs(now.getTime() - Date.parse(task.created)) < SAME_PRESS_MS,
  );
}

/** Call it under the task write lock. */
async function startMeetingTask(root: string, input: { meeting: MeetingRef; line: string }, paseo: TaskSessionPaseo, deps: MeetingTaskDeps): Promise<CalendarStartTaskOutput> {
  const { meeting, line } = input;
  const { store, timeZone } = deps.start;
  const credentials = checkClaudeCredentials(deps.start.env);
  if (!credentials.ok) return { ok: false, reason: "credentials-set", message: credentials.message };
  const stored = await readStoredCalendar(root, meeting.connector);
  if (stored.status === "unreadable") return { ok: false, reason: "calendar-unreadable", message: CALENDAR_REFUSALS["calendar-unreadable"] };
  const event = stored.status === "valid" ? stored.value.events.find((one) => meetingKey(meetingRefOf(one)) === meetingKey(meeting)) : undefined;
  if (event === undefined) return { ok: false, reason: "meeting-gone", message: MEETING_GONE };

  const listed = await listTasks(root, store);
  if (!listed.ok) return listed;
  const now = deps.start.now();
  let task = madeJustNow(listed.tasks, line, meeting, now);
  if (task === undefined) {
    task = {
      id: "t-" + Buffer.from(deps.randomBytes(6)).toString("hex"),
      title: line,
      status: "todo",
      created: now.toISOString(),
      updated: now.toISOString(),
      due: null,
      sources: [],
      related: [],
      session: null,
      rejectReason: null,
      rejectNote: null,
      project: null,
      proposed_project: null,
      meeting: meetingLinkOf(event, (at) => localDate(at, timeZone)),
      brief: "",
      // A line that starts with "#" would open a heading in the task's file.
      nextStep: line.replace(/^[#\s]+/, ""),
    };
    // A new task never takes the name of anything already in tasks/.
    const free = await readTask(root, task.id, store);
    if (free.ok) return { ok: false, reason: "not-a-task" };
    if (free.reason !== "not-found") return free;
    const written = await writeTask(root, task, store);
    if (!written.ok) return written;
  }
  const start = await startTask(root, task.id, paseo, deps.start);
  return { ok: true, task: start.ok ? start.task : task, start };
}

/** The calendar.start-task handler. Its input is parsed here whatever the caller's type says. */
export function createStartMeetingTaskHandler(deps: ReadNoteHandlerDeps & { task?: MeetingTaskDeps }) {
  return async (input: unknown, context: { paseo: TaskSessionPaseo }): Promise<CalendarStartTaskOutput> => {
    const parsed = calendarStartTaskRpc.input.parse(input);
    return withTaskWriteLock(async () => {
      const root = await taskRoot(deps);
      if (!root.ok) return root;
      return startMeetingTask(root.root, parsed, context.paseo, deps.task ?? { start: nodeStartDeps, randomBytes });
    });
  };
}
