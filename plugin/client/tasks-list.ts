// BT-5c/T-0132 (UI-5, TSK-6): the Tasks tab's list, as plain functions so tests reach them. No words here:
// every word the tab shows is in task-labels.ts. The day the list is grouped on is today.read's own local
// date; a chip's rows are the listed tasks whose id today.read placed in that state, and a chip's count is
// the number of rows it shows. Nothing here works out a state from a due date or a session.
import { localDate } from "./page-save";
import { canChangeProject } from "./project-filter";
import { SPACE } from "./ui/look";
import type { Task, TaskStatus } from "../shared/tasks";
import type { TodayReadOutput, TodayState } from "../shared/today-rpc";

export type DueGroup = "overdue" | "today" | "this-week" | "later" | "no-date";
export const DUE_GROUPS: readonly DueGroup[] = ["overdue", "today", "this-week", "later", "no-date"];
export type ChipId = "all" | "needs-you" | "zaki-on-it" | "ready-to-review" | "not-for-me" | "done" | "new";
/** The chips above the list (UI-5). */
export const STATE_CHIPS: readonly ChipId[] = ["all", "needs-you", "zaki-on-it", "ready-to-review"];
/** "Not for me" and "Done", behind their own chips (UI-5). "new" is reached only from the suggestions banner. */
export const SET_ASIDE_CHIPS: readonly ChipId[] = ["not-for-me", "done"];
/** What a row's state word names (UI-2). */
export type RowState = TodayState | "new" | "todo" | "done" | "not-for-me";
export type TaskStates = ReadonlyMap<string, TodayState | null>;
export type PreviewAction =
  | { kind: "keep"; target: "todo" }
  | { kind: "start" }
  | { kind: "reject" }
  | { kind: "edit" }
  | { kind: "done"; target: "done" }
  | { kind: "back-to-todo"; target: "todo" }
  | { kind: "back-to-suggestions"; target: "triage" }
  | { kind: "open-chat"; agentId: string };

/** The "This week" span (Part I): the 7 days after today. */
const WEEK_DAYS = 7;

/** A YYYY-MM-DD date `days` later, by calendar arithmetic on the date alone (no time zone enters). */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** The day the list is grouped on: today.read's local date, or the app's local calendar date while it has none. */
export function groupDay(today: TodayReadOutput | null, now: Date): string {
  return today !== null && today.ok ? today.today : localDate(now);
}

/** Dates are fixed-width ISO text, so code-unit order is date order. */
export function dueGroup(due: string | null, day: string): DueGroup {
  if (due === null) return "no-date";
  if (due < day) return "overdue";
  if (due === day) return "today";
  return due <= addDays(day, WEEK_DAYS) ? "this-week" : "later";
}

/** The tasks in their groups, in DUE_GROUPS order, earliest due first and otherwise in the order given; empty groups are left out. */
export function groupTasks(tasks: readonly Task[], day: string): { group: DueGroup; tasks: Task[] }[] {
  return DUE_GROUPS.map((group) => ({
    group,
    // Array.prototype.sort is stable, so tasks due the same day keep the order given.
    tasks: tasks.filter((task) => dueGroup(task.due === null ? null : task.due.date, day) === group).sort((a, b) => dueOf(a).localeCompare(dueOf(b))),
  })).filter((entry) => entry.tasks.length > 0);
}

const dueOf = (task: Task) => (task.due === null ? "" : task.due.date);

/** today.read's state for each to-do and in-progress task, or null while it has not answered or refused. */
export function taskStates(today: TodayReadOutput | null): TaskStates | null {
  if (today === null || !today.ok) return null;
  return new Map(today.taskStates.map((entry) => [entry.id, entry.state]));
}

const isOpen = (task: Task) => task.status === "todo" || task.status === "in_progress";

/** The states each state chip shows: Ready to review also holds the tasks the server says are Ready for you (TRU-4). */
const CHIP_STATES: Readonly<Record<"needs-you" | "zaki-on-it" | "ready-to-review", readonly TodayState[]>> = {
  "needs-you": ["needs-you"],
  "zaki-on-it": ["zaki-on-it"],
  "ready-to-review": ["ready-to-review", "ready-for-you"],
};

/** The rows a chip shows. A state chip shows nothing while the states are unknown. */
export function chipRows(tasks: readonly Task[], states: TaskStates | null, chip: ChipId): Task[] {
  switch (chip) {
    case "all":
      return tasks.filter(isOpen);
    case "needs-you":
    case "zaki-on-it":
    case "ready-to-review":
      return states === null ? [] : tasks.filter((task) => isOpen(task) && CHIP_STATES[chip].includes(states.get(task.id) as TodayState));
    case "not-for-me":
      return tasks.filter((task) => task.status === "rejected");
    case "done":
      return tasks.filter((task) => task.status === "done");
    case "new":
      return tasks.filter((task) => task.status === "triage");
  }
}

const ALL_CHIPS: readonly ChipId[] = ["all", "needs-you", "zaki-on-it", "ready-to-review", "not-for-me", "done", "new"];
const isStateChip = (chip: ChipId) => chip === "needs-you" || chip === "zaki-on-it" || chip === "ready-to-review";

/** Each chip's count: the number of rows it shows; null for a state chip while the states are unknown. */
export function chipCounts(tasks: readonly Task[], states: TaskStates | null): Record<ChipId, number | null> {
  const counts = {} as Record<ChipId, number | null>;
  for (const chip of ALL_CHIPS) counts[chip] = states === null && isStateChip(chip) ? null : chipRows(tasks, states, chip).length;
  return counts;
}

/** The chip the list shows: a state chip with no count (states unknown) falls back to All, so no empty sentence claims a set the screen cannot know. */
export function shownChip(chip: ChipId, counts: Record<ChipId, number | null>): ChipId {
  return counts[chip] === null ? "all" : chip;
}

/**
 * A row's state: today.read's state for a to-do or in-progress task; a to-do task in no section is To do; an
 * in-progress task in no section, or while the states are unknown, has none (no word is shown for it).
 */
export function rowState(task: Pick<Task, "id" | "status">, states: TaskStates | null): RowState | null {
  switch (task.status) {
    case "triage":
      return "new";
    case "done":
      return "done";
    case "rejected":
      return "not-for-me";
    case "todo":
    case "in_progress": {
      const state = states === null ? null : (states.get(task.id) ?? null);
      if (state !== null) return state;
      return task.status === "todo" ? "todo" : null;
    }
  }
}

/** The chat to open for a task: the agentId of today.read's own row for it, or null (no row, or a chat not tied both ways). */
export function chatTarget(taskId: string, today: TodayReadOutput | null): string | null {
  if (today === null || !today.ok) return null;
  for (const entry of [...today.needsYou.rows, ...today.zakiOnIt.rows, ...today.readyToReview.rows]) {
    if (entry.kind === "session" && entry.taskId === taskId) return entry.agentId;
  }
  return null;
}

/**
 * TSK-6: the preview's actions, one per move the server allows from the task's status, plus Hand to Zaki
 * (TSK-8) on a suggestion and a to-do task. Nothing moves a task into in progress here. An in-progress task
 * offers Open chat only for the chat today.read names. Back to To do clears the task's chat, so it is offered only
 * once today.read has answered and named no chat (ended, not tied both ways, or never made; the T-0091 note);
 * while today.read has not answered or was refused, a chat may still be running and only Done is offered.
 */
export function previewActions(task: Task, today: TodayReadOutput | null): PreviewAction[] {
  const chat = chatTarget(task.id, today);
  switch (task.status) {
    case "triage":
      return [{ kind: "keep", target: "todo" }, { kind: "start" }, { kind: "reject" }, { kind: "edit" }];
    case "todo":
      return [{ kind: "start" }, { kind: "done", target: "done" }, { kind: "edit" }];
    case "in_progress":
      return chat !== null
        ? [{ kind: "open-chat", agentId: chat }, { kind: "done", target: "done" }]
        : today !== null && today.ok
          ? [{ kind: "done", target: "done" }, { kind: "back-to-todo", target: "todo" }]
          : [{ kind: "done", target: "done" }];
    case "done":
      return [{ kind: "back-to-todo", target: "todo" }];
    case "rejected":
      return [{ kind: "back-to-suggestions", target: "triage" }];
  }
}

// BT-5c/T-0163 (UI-5, UI-19, screenshot 04): compact chips that wrap, and the preview's actions with a "⋯" menu.

/** The state chips' row and each chip's padding: compact, and wrapping onto a second row rather than scrolling sideways. */
export const TASK_CHIPS = Object.freeze({
  row: Object.freeze({ flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.xs }),
  chip: Object.freeze({ paddingHorizontal: SPACE.s }),
});

/** What the "⋯" menu holds. */
export type MenuItem = "edit" | "project";

/** The preview's actions as buttons, and what sits behind "⋯": Edit next step and Project, where each is allowed today. */
export function actionLayout(actions: readonly PreviewAction[], status: TaskStatus): { buttons: PreviewAction[]; menu: MenuItem[] } {
  const menu: MenuItem[] = [];
  if (actions.some((action) => action.kind === "edit")) menu.push("edit");
  if (canChangeProject(status)) menu.push("project");
  return { buttons: actions.filter((action) => action.kind !== "edit"), menu };
}
