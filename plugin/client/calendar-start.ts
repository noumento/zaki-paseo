// BT-6c/T-0303 (UI-30): starting a chat from a meeting's card, as plain functions: what she has typed for each meeting,
// whether it can be sent, the button a task's row has, and what each answer opens or says. Pure: no React Native.
import { type CalendarStartTaskOutput, taskLineOf, taskLineSchema } from "../shared/meeting-tasks-rpc";
import { TASK_CAPS } from "../shared/tasks";
import { taskSessionTitle, type TasksStartOutput } from "../shared/tasks-rpc";
import type { DayRow } from "./calendar-grid";
import { chatLine, startRefusalLine, taskRefusalLine } from "./task-labels";

/** What she has typed, by meeting key, so it stays while the calendar is read again or another meeting is open. */
export type Typed = ReadonlyMap<string, string>;
export const typedFor = (typed: Typed, key: string): string => typed.get(key) ?? "";
export const withTyped = (typed: Typed, key: string, text: string): Typed => new Map(typed).set(key, text);

/** The line to send, or null when there is none to send yet; `problem` is what to say about it. */
export function checkLine(text: string): { line: string | null; problem: string | null } {
  const line = taskLineOf(text);
  if (line.length > TASK_CAPS.title) return { line: null, problem: "Keep it to " + TASK_CAPS.title + " characters. This is " + line.length + "." };
  return { line: taskLineSchema.safeParse(line).data ?? null, problem: null };
}

export type TaskAction = { kind: "open"; agentId: string } | { kind: "start" };
/** A row's one button: its chat when it has one, or Hand to Zaki for a task in To do without one. */
export function taskAction(task: Pick<DayRow["tasks"][number], "status" | "agentId">): TaskAction | null {
  if (task.agentId !== null) return { kind: "open", agentId: task.agentId };
  return task.status === "todo" ? { kind: "start" } : null;
}

/** The chat to open, and the line to show. */
export interface Says {
  open: string | null;
  line: string | null;
}
/** Opens a task's chat, or says which tab to open where the host cannot navigate. */
export const openSays = (agentId: string, title: string, canOpen: boolean): Says => (canOpen ? { open: agentId, line: null } : { open: null, line: chatLine(taskSessionTitle(title)) });

/** What tasks.start answered. */
export const startSays = (answer: TasksStartOutput, canOpen: boolean): Says => (answer.ok ? openSays(answer.agentId, answer.task.title, canOpen) : { open: null, line: startRefusalLine(answer) });

/** What calendar.start-task answered. `made`: the task is kept, so the box can be emptied. */
export function newTaskSays(answer: CalendarStartTaskOutput, canOpen: boolean): Says & { made: boolean } {
  if (!answer.ok) return { made: false, open: null, line: "message" in answer ? answer.message : taskRefusalLine(answer) };
  const says = startSays(answer.start, canOpen);
  return { ...says, made: true, line: answer.start.ok ? says.line : "Your task is saved in To do. " + says.line };
}
