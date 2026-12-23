// BT-6d/T-0312 (UI-31, UI-32): Not now on a task, the Coming back filter, and what a set-aside task offers, as plain
// functions so tests reach them. No words here: every word is in task-labels.ts. Whether a task is coming back or back
// is comeBackOf's answer (TSK-19) on the day the due groups use (groupDay), never worked out here. The key is honoured
// only on a suggestion and a to-do task (R2): no move the plugin makes leaves it on a task in progress, done or not for
// me, and Today (T-0313) honours it on the same two. The existing chips' functions in tasks-list.ts run unchanged on
// the tasks that are not coming back.
import { type ComeBack, comeBackOf, type Task, watchSchema } from "../shared/tasks";
import type { TodayReadOutput } from "../shared/today-rpc";
import { knownAuthor } from "./sort-session";
import { type SourceTarget, sourceTarget } from "./source-target";
import { addDays } from "./come-back-days";
import { type ChipId, chipRows, shownChip, type TaskStates, taskStates } from "./tasks-list";

/** The list's filter: one of the existing chips, or Coming back (UI-32). */
export type ListChip = ChipId | "coming-back";
/** What sits beside a preview's usual actions: Not now (UI-31), or Bring back now on a task coming back (UI-32). */
export type ComeBackAction = { kind: "not-now" } | { kind: "bring-back" };
/** UI-31's choices of when a task comes back. */
export type WhenChoice = "tomorrow" | "next-week" | "in-a-month" | "a-day";
export const WHEN_CHOICES: readonly WhenChoice[] = ["tomorrow", "next-week", "in-a-month", "a-day"];
export const DEFAULT_WHEN: WhenChoice = "next-week";

/** Next week: seven days on. */
const WEEK = 7;
/** The most characters of the prefilled guess: the watch's own cap (TSK-17). */
const GUESS_MAX = 80;

/** comeBackOf's answer on `day` for a suggestion or a to-do task; none for any other status (R2). */
export function shownComeBack(task: Task, day: string): ComeBack {
  return task.status === "triage" || task.status === "todo" ? comeBackOf(task, day) : null;
}

/** A suggestion or a to-do task that comeBackOf says is coming back on `day`. */
export function isComingBack(task: Task, day: string): boolean {
  return shownComeBack(task, day)?.state === "coming_back";
}

/** The tasks coming back, earliest day first (in the order given within a day), and every other task in the order given. */
export function splitComingBack(tasks: readonly Task[], day: string): { listed: Task[]; comingBack: Task[] } {
  const listed: Task[] = [];
  const comingBack: Task[] = [];
  for (const task of tasks) (isComingBack(task, day) ? comingBack : listed).push(task);
  // Array.prototype.sort is stable; a task here always has come_back.
  comingBack.sort((a, b) => (a.come_back?.on ?? "").localeCompare(b.come_back?.on ?? ""));
  return { listed, comingBack };
}

/** The filter the list shows: Coming back is always known; an existing chip falls back as shownChip says. */
export function shownListChip(chip: ListChip, counts: Record<ChipId, number | null>): ListChip {
  return chip === "coming-back" ? chip : shownChip(chip, counts);
}

/** The rows a filter shows: Coming back's own tasks, or an existing chip's rows among the tasks not coming back. */
export function listRows(split: { listed: Task[]; comingBack: Task[] }, states: TaskStates | null, chip: ListChip): Task[] {
  return chip === "coming-back" ? split.comingBack : chipRows(split.listed, states, chip);
}

/**
 * UI-31, UI-32: Bring back now on a task coming back; Not now on a suggestion and a to-do task (one that is back
 * included), and on a task in progress once today.read has answered and places it in Ready to review or in no section,
 * where its chat has finished (TSK-18: the server refuses a chat still going). Nothing on a done or rejected task, nor
 * on a task in progress while today.read has not answered.
 */
export function comeBackActions(task: Task, today: TodayReadOutput | null, day: string): ComeBackAction[] {
  if (isComingBack(task, day)) return [{ kind: "bring-back" }];
  if (task.status === "triage" || task.status === "todo") return [{ kind: "not-now" }];
  if (task.status !== "in_progress") return [];
  const states = taskStates(today);
  if (states === null) return [];
  const state = states.get(task.id) ?? null;
  return state === null || state === "ready-to-review" ? [{ kind: "not-now" }] : [];
}

/** UI-31's In a month: the same date next month, or that month's last day when it is shorter. */
export function addMonth(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

/** The day each of UI-31's fixed choices sends, from her today: one day on, seven days on, and In a month. */
export function whenDays(day: string): Record<Exclude<WhenChoice, "a-day">, string> {
  return { tomorrow: addDays(day, 1), "next-week": addDays(day, WEEK), "in-a-month": addMonth(day) };
}

/** The month the day calendar opens on: the month of tomorrow, the first day she can choose. */
export function gridStart(day: string): string {
  return addDays(day, 1).slice(0, 7);
}

/** The day the panel would send: its fixed choice's day, or the day she picked; none while Another day has no day. */
export function chosenDay(state: PanelState, day: string): string | null {
  return state.when === "a-day" ? state.picked : whenDays(day)[state.when];
}

/**
 * UI-31: Zaki's guess of who she is waiting to hear from: the task's first source's author by Sort's rule (unknown is
 * none), trimmed and cut to the watch's 80 characters; none when what is left is not a watch TSK-17 allows. Other
 * people's text, shown only as plain text in a box she can change.
 */
export function watchGuess(task: Task): string | null {
  const author = knownAuthor(task.sources[0]?.author ?? null);
  if (author === null) return null;
  const guess = author.trim().slice(0, GUESS_MAX).trim();
  return watchSchema.safeParse(guess).success ? guess : null;
}

/** The panel as it opens: Next week, no day picked, and the guess in the box, ticked only when there is one. */
export interface PanelState {
  when: WhenChoice;
  picked: string | null;
  ticked: boolean;
  watch: string;
}
export function panelStart(task: Task): PanelState {
  const guess = watchGuess(task);
  return { when: DEFAULT_WHEN, picked: null, ticked: guess !== null, watch: guess ?? "" };
}

/** tasks.set-aside's input: the id, the day and the watch (trimmed; none when unticked or blank). Never a status. */
export function setAsideInput(id: string, on: string, ticked: boolean, watch: string): { id: string; on: string; watch: string | null } {
  const trimmed = watch.trim();
  return { id, on, watch: ticked && trimmed !== "" ? trimmed : null };
}

/** UI-32's Open the reply: where the source that answered leads (by its note path), or nothing when it cannot be opened. */
export function replyTarget(task: Task): SourceTarget | null {
  const reply = task.come_back?.reply;
  if (reply === undefined) return null;
  const source = task.sources.find((entry) => entry.note === reply.note);
  if (source === undefined) return null;
  const target = sourceTarget(source.link);
  return target.kind === "none" ? null : target;
}
