/**
 * BT-5c/T-0134 (UI-6, UI-7, UI-2): Sort mode's pass and its words. Pure, so the queue, Later, the tally, the
 * undo window and every sentence are tested without rendering.
 *
 * A pass is the suggestions (tasks in triage) in the server's order when Sort mode opens. Hand to Zaki, Keep
 * and Not for me take the current one out of the pass once the server has answered; Later moves it to the
 * end, on this client only (the task stays a suggestion). The pass ends when nothing is left, or when
 * everything left was put off with Later. Only the last action can be undone, inside the undo window.
 */
import type { BrainPageReadOutput } from "../shared/brain-rpc";
import { comeBackOf, REJECT_REASONS, type RejectReason, type RelatedPage, type Task } from "../shared/tasks";
import { addDays, dayWords } from "./come-back-days";
import { brainPageModel, shortLine } from "./brain-labels";
import type { UndoAction } from "../shared/tasks-rpc";
import { type Look, READING_WIDTH, UNDO_WINDOW_MS } from "./ui/look";
import { deviceOffset, type Offset } from "./ui/time";

export type SortAction = "hand" | "keep" | "later" | "not_for_me";
export type Tally = Readonly<Record<SortAction, number>>;

export interface LastAction {
  readonly action: SortAction;
  readonly id: string;
  readonly title: string;
  /** When the action landed (ms since the epoch); the undo window runs from here. */
  readonly at: number;
  /** UI-34: the day a Later with a day set the suggestion aside to; absent for In a bit and every other action. */
  readonly on?: string;
}

export interface Pass {
  /** How many suggestions the pass started with. */
  readonly total: number;
  /** The ids still in the pass, the current one first. */
  readonly queue: readonly string[];
  /** The ids put off with Later in this pass; each is also in the queue, behind every other. */
  readonly later: readonly string[];
  readonly tally: Tally;
  readonly last: LastAction | null;
  /** Counts the actions taken, so each one gets its own toast. */
  readonly seq: number;
}

const ZERO: Tally = { hand: 0, keep: 0, later: 0, not_for_me: 0 };

/**
 * A pass over the suggestions in the list, in the server's order. UI-34: a suggestion coming back (TSK-19, by the one
 * shared function) is left out until its day; one that is back is in. `today` is her local date (YYYY-MM-DD).
 */
export function startPass(tasks: readonly Task[], today: string): Pass {
  const queue = tasks.filter((task) => task.status === "triage" && comeBackOf(task, today)?.state !== "coming_back").map((task) => task.id);
  return { total: queue.length, queue, later: [], tally: ZERO, last: null, seq: 0 };
}

/** Ends when nothing is left, or when everything left was put off with Later. */
export function isDone(pass: Pass): boolean {
  return pass.queue.every((id) => pass.later.includes(id));
}

export function currentId(pass: Pass): string | null {
  return isDone(pass) ? null : pass.queue[0];
}

/** "3 of 6": the place of the current suggestion in the pass; at the end, the last place. */
export function progressLine(pass: Pass): string {
  const waiting = pass.queue.filter((id) => !pass.later.includes(id)).length;
  const place = Math.min(pass.total - waiting + 1, pass.total);
  return place + " of " + pass.total;
}

/** The pass after `action` on task `id` has landed. Later moves it to the end; the others take it out. */
export function applyAction(pass: Pass, id: string, title: string, action: SortAction, now: number, on?: string): Pass {
  const rest = pass.queue.filter((queued) => queued !== id);
  const later = pass.later.filter((queued) => queued !== id);
  // UI-34: In a bit moves it to the end; a Later with a day (on) takes it out of the pass, as the other actions do.
  const toEnd = action === "later" && on === undefined;
  return {
    total: pass.total,
    queue: toEnd ? [...rest, id] : rest,
    later: toEnd ? [...later, id] : later,
    tally: { ...pass.tally, [action]: pass.tally[action] + 1 },
    last: on === undefined ? { action, id, title, at: now } : { action, id, title, at: now, on },
    seq: pass.seq + 1,
  };
}

/** UI-7: Keep, Later and Not for me can be undone until the window closes; Hand to Zaki never. */
export function canUndo(pass: Pass, now: number): boolean {
  return pass.last !== null && pass.last.action !== "hand" && now - pass.last.at < UNDO_WINDOW_MS;
}

/**
 * What tasks.undo is sent for the action: Keep, Not for me and a Later with a day (UI-34, TSK-18); null for In a bit,
 * undone on this client only, and Hand to Zaki.
 */
export function undoCall(last: LastAction): { id: string; action: UndoAction } | null {
  if (last.action === "keep" || last.action === "not_for_me") return { id: last.id, action: last.action };
  if (last.action === "later" && last.on !== undefined) return { id: last.id, action: "later" };
  return null;
}

/** UI-34: what tasks.set-aside is sent for a Later with a day: that day and no watch (no reply-watching in sort). */
export function setAsideCall(id: string, on: string): { id: string; on: string; watch: string | null } {
  return { id, on, watch: null };
}

/**
 * UI-34 (red-team r1 S1): the pass once a set-aside to `on` has landed: the suggestion leaves the pass and its undo goes
 * to the server (undoCall), never the In a bit undo on this client.
 */
export function setAsideLanded(pass: Pass, target: { id: string; title: string }, on: string, now: number): Pass {
  return applyAction(pass, target.id, target.title, "later", now, on);
}

/** UI-34: the day choices of Later, from her local today. */
export function laterDays(today: string): { tomorrow: string; nextWeek: string } {
  return { tomorrow: addDays(today, 1), nextWeek: addDays(today, 7) };
}

/** The Later panel: which task it was opened for, and the month its day grid shows (null while the grid is closed). */
export interface LaterPanel {
  readonly id: string;
  readonly month: string | null;
}

/** The Later panel shows only while its own task is current, as the Not for me chooser does. */
export function laterFor(panel: LaterPanel | null, current: string | null): LaterPanel | null {
  return panel !== null && panel.id === current ? panel : null;
}

/** Later pressed (its button or l): opens the panel, or, with the panel open, takes In a bit (so Later twice is Later). */
export function laterPress(panel: LaterPanel | null, current: string | null): "open" | "in_a_bit" {
  return laterFor(panel, current) === null ? "open" : "in_a_bit";
}

/** UI-34: the toast after a Later with a day. */
export function laterDayToast(title: string, on: string, today: string): string {
  const quoted = '"' + title + '"';
  const when = on === addDays(today, 1) ? "tomorrow" : "on " + dayWords(on, today);
  return quoted + " comes back " + when + ".";
}

/** The toast after an undo lands: a Later's own line (the suggestion never left suggestions), else the server's sentence. */
export function undoneToast(last: LastAction, sentence: string): string {
  return last.action === "later" ? laterUndoneLine(last.title) : sentence;
}

/** The pass after an undo has landed: the task is current again and off the tally. */
export function applyUndo(pass: Pass): Pass {
  const last = pass.last;
  if (last === null) return pass;
  return {
    total: pass.total,
    queue: [last.id, ...pass.queue.filter((queued) => queued !== last.id)],
    later: pass.later.filter((queued) => queued !== last.id),
    tally: { ...pass.tally, [last.action]: Math.max(0, pass.tally[last.action] - 1) },
    last: null,
    seq: pass.seq,
  };
}

/** The Not for me chooser: which task it was opened for, and the note typed so far. */
export interface Chooser {
  readonly id: string;
  readonly note: string;
}

/**
 * Red-team S1 (ruled a Blocker): the chooser shows only while its own task is current. Once another task is
 * current (after an action, a Later or an undo) it is closed and its note dropped, so a chip never rejects a
 * task with a note meant for another.
 */
export function chooserFor(chooser: Chooser | null, current: string | null): Chooser | null {
  return chooser !== null && chooser.id === current ? chooser : null;
}

// UI-2: every word Sort mode shows. A title and an author are his text, put into these sentences as plain text.

export const SORT_LABELS = Object.freeze({
  heading: "Sorting suggestions",
  hand: "Hand to Zaki",
  keep: "Keep, I'll do it",
  later: "Later",
  notForMe: "Not for me",
  whyNot: "Why not?",
  note: "A note for Zaki (optional)",
  cancel: "Cancel",
  zakiWould: "Zaki would",
  fromYourBrain: "From your brain",
  brainHint: "Pages in your brain about this. Open one to read it.",
  openOriginal: "Open original",
  allSorted: "All sorted",
  backToToday: "Back to Today",
  undo: "Undo",
  openChat: "Open chat",
  empty: "No new suggestions to sort.",
  loading: "Reading your suggestions...",
  // BT-6d/T-0314 (UI-34): the Later panel.
  inABit: "In a bit",
  tomorrow: "Tomorrow",
  nextWeek: "Next week",
  pickDay: "Pick a day...",
  laterHint: "In a bit moves it to the end of this round. A day takes it out of sorting until then.",
  enterKey: "Enter",
  prevMonth: "Previous month",
  nextMonth: "Next month",
});

const REASON_WORDS: Record<RejectReason, string> = {
  not_mine: "Not mine",
  already_done: "Already done",
  not_actionable: "Not actionable",
  duplicate: "Duplicate",
  wrong_details: "Wrong details",
  other: "Something else",
};

/** TSK-7's six reasons, in the shared order, in plain words. */
export function reasonChips(): { reason: RejectReason; label: string }[] {
  return REJECT_REASONS.map((reason) => ({ reason, label: REASON_WORDS[reason] }));
}

/** The end state's tally. No noun follows the counts, so no plural is needed. */
export function tallyLine(tally: Tally): string {
  return tally.hand + " handed to Zaki, " + tally.keep + " kept, " + tally.later + " for later, " + tally.not_for_me + " not for me.";
}

/** UI-7: the toast that names what happened. */
export function actionToast(action: SortAction, title: string): string {
  const quoted = '"' + title + '"';
  switch (action) {
    case "hand":
      return "Handed " + quoted + " to Zaki.";
    case "keep":
      return "Kept " + quoted + ". It is in To do.";
    case "later":
      return "Moved " + quoted + " to the end.";
    case "not_for_me":
      return "Marked " + quoted + " Not for me.";
  }
}

/** Hand to Zaki where the host cannot open the chat: name its tab instead. */
export function handedNoChatLine(title: string, tab: string): string {
  return actionToast("hand", title) + " Its chat is in Paseo's sidebar: open the tab named \"" + tab + '".';
}

/** The toast after a Later is undone (on this client only). */
export function laterUndoneLine(title: string): string {
  return '"' + title + '" is back.';
}

// BT-5c/T-0153 (UI-6, UI-19): the card's tag, attribution, due words, progress bar and brain cards.

/**
 * A source's author, or null where it left none. The gather skill writes "unknown" when it cannot tell, and
 * the task keeps that word; UI-19 never shows it (same rule as previewView in task-labels.ts).
 */
export function knownAuthor(author: string | null): string | null {
  return author === null || author.trim().toLowerCase() === "unknown" ? null : author;
}

/** Where the suggestion came from: its first source's tool (by name where his tools give one) and author, or its meeting's calendar when it has no source (TSK-16). */
export function sourceParts(task: Task, names: Readonly<Record<string, string>>): { tool: string; author: string | null } {
  const first = task.sources.at(0);
  const sourceId = first?.note.split("/")[1] ?? task.meeting?.connector ?? "";
  const tool = Object.hasOwn(names, sourceId) ? names[sourceId] : sourceId;
  return { tool, author: knownAuthor(first?.author ?? null) };
}

/** The line under the quote: "Dot, Gmail", or the tool alone when the author is not known. */
export function quoteAttribution(parts: { tool: string; author: string | null }): string {
  return parts.author === null ? parts.tool : parts.author + ", " + parts.tool;
}

/** The share of the pass already sorted, for the progress bar: 0 at the start, 1 once all are sorted. */
export function progressFill(pass: Pass): number {
  if (pass.total === 0) return 0;
  const waiting = pass.queue.filter((id) => !pass.later.includes(id)).length;
  return (pass.total - waiting) / pass.total;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "Due 10 Dec", or "Due 10 Dec 2027" when its year is not now's. The due date is a calendar date, so its parts
 * are read as written, never through a time zone (which would show 9 Dec west of UTC). Nothing when none.
 */
export function dueWords(due: Task["due"], now: Date, offset: Offset = deviceOffset): string {
  if (due === null) return "";
  const [year, month, day] = due.date.split("-").map(Number);
  const thisYear = new Date(now.getTime() + offset(now) * 60_000).getUTCFullYear();
  return "Due " + day + " " + MONTHS[month - 1] + (year === thisYear ? "" : " " + year);
}

/** A kind of page as a word: its type id with the first letter capital and hyphens as spaces ("site-visit" is "Site visit"). */
export function kindWord(type: string): string {
  const words = type.replace(/[-_]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A From your brain card: the page's kind, its title and its first summary line, from brain.page.read. */
export interface BrainCard {
  readonly key: string;
  readonly type: string;
  readonly page: string;
  readonly kind: string;
  readonly title: string;
  readonly summary: string;
}

/** The read's state for one card: not answered yet, answered, or the plugin could not be reached. */
export type CardRead = { kind: "waiting" } | { kind: "answer"; answer: BrainPageReadOutput } | { kind: "unreachable"; line: string };

export const BRAIN_CARD_WAITING = "Reading...";

/** The card for a related page, from its read. A page that does not read as a page shows its name, never a file name. */
export function brainCard(related: RelatedPage, index: number, read: CardRead, now: Date = new Date()): BrainCard {
  const base = { key: cardKey(related, index), type: related.type, page: related.page, kind: kindWord(related.type) };
  const name = related.page.replace(/\.md$/i, "");
  if (read.kind === "waiting") return { ...base, title: name, summary: BRAIN_CARD_WAITING };
  if (read.kind === "unreachable") return { ...base, title: name, summary: read.line };
  const model = brainPageModel(read.answer, related.type, now);
  if (model.kind === "message") return { ...base, title: name, summary: model.text };
  if (model.kind === "text") return { ...base, title: name, summary: "" };
  // The Brain list's own short line (T-0149, UI-22): no date, provenance suffix or link syntax.
  const first = model.summary.length > 0 ? shortLine(model.summary[0].raw) : "";
  return { ...base, title: model.title, summary: cardSummary(first) };
}

/** BT-5c/T-0161 (UI-6, UI-19): the most characters a card's page summary shows. */
export const CARD_SUMMARY_MAX = 80;

/** A page summary cut to CARD_SUMMARY_MAX characters, "..." included, at the last word boundary that fits. */
export function cardSummary(summary: string): string {
  if (summary.length <= CARD_SUMMARY_MAX) return summary;
  const room = CARD_SUMMARY_MAX - CUT_MARK.length;
  const head = summary.slice(0, room);
  // Cut where a word ends: at the cap when a space follows it, else at the last space inside; one long word is cut hard.
  const space = summary.charAt(room) === " " ? room : head.lastIndexOf(" ");
  const kept = space > 0 ? head.slice(0, space) : head;
  return kept.replace(/[\s,;:]+$/, "") + CUT_MARK;
}

const CUT_MARK = "...";


// ---- BT-5c/T-0153 red-team S1 (ruled a Blocker): the screen's wiring for brain cards and keys, as pure functions. ----

/** A card's key: its place in the task's related pages, its type and its page name (unique even for a repeated page). */
export function cardKey(related: RelatedPage, index: number): string {
  return index + "|" + related.type + "/" + related.page;
}

/** The related pages' reads, for the suggestion they were read for. */
export interface Reads {
  readonly taskId: string;
  readonly byKey: ReadonlyMap<string, CardRead>;
}

/** A brain page opened from a card, for the suggestion it was opened on. */
export interface Opened {
  readonly taskId: string;
  readonly card: BrainCard;
}

/** The reads when a suggestion becomes current: every related page waiting. */
export function startReads(task: Task): Reads {
  return { taskId: task.id, byKey: new Map(task.related.map((page, index) => [cardKey(page, index), { kind: "waiting" } as CardRead])) };
}

/** The reads after one answer lands; an answer for a suggestion that is no longer the one read for is dropped. */
export function settleRead(reads: Reads | null, taskId: string, key: string, read: CardRead): Reads | null {
  if (reads === null || reads.taskId !== taskId || !reads.byKey.has(key)) return reads;
  const byKey = new Map(reads.byKey);
  byKey.set(key, read);
  return { taskId, byKey };
}

/** The read for one card of the current suggestion; reads kept for another suggestion count as waiting. */
function readFor(reads: Reads | null, taskId: string, key: string): CardRead {
  return (reads !== null && reads.taskId === taskId ? reads.byKey.get(key) : undefined) ?? { kind: "waiting" };
}

/** The current suggestion's cards, each with whether it can open (its read has answered). Reads for another suggestion count as waiting. */
export function cardsFor(task: Task, reads: Reads | null): { card: BrainCard; canOpen: boolean }[] {
  return task.related.map((page, index) => {
    const read = readFor(reads, task.id, cardKey(page, index));
    return { card: brainCard(page, index, read), canOpen: read.kind === "answer" };
  });
}

/**
 * BT-5c/T-0161 red-team S1: how many lines the card's summary is clamped to on screen. Only a page's own summary
 * is clamped; a refusal, waiting or unreachable sentence shows whole (undefined: no clamp).
 */
export function cardSummaryLines(task: Task, reads: Reads | null, index: number): number | undefined {
  const read = readFor(reads, task.id, cardKey(task.related[index], index));
  return read.kind === "answer" && read.answer.ok ? 2 : undefined;
}

/** The opened page, only while the suggestion it was opened on is current; otherwise it is closed. */
export function openFor(opened: Opened | null, current: string | null): Opened | null {
  return opened !== null && opened.taskId === current ? opened : null;
}

/** The answer an opened card shows: that card's own read, for the current suggestion; null when there is none. */
export function openedAnswer(opened: Opened | null, current: string | null, reads: Reads | null): BrainPageReadOutput | null {
  const open = openFor(opened, current);
  if (open === null) return null;
  const read = readFor(reads, open.taskId, open.card.key);
  return read.kind === "answer" ? read.answer : null;
}

/**
 * The key filter's input exactly as Sort mode builds it from its state: the chooser and the opened page count only
 * for the current suggestion (chooserFor, openFor), and either one holds every key.
 */
export function viewKeyState(state: {
  choosing: Chooser | null;
  opened: Opened | null;
  current: string | null;
  busy: boolean;
  /** UI-34: the Later panel; it counts only for the current suggestion (laterFor). */
  later?: LaterPanel | null;
}): { choosing: boolean; busy: boolean; laterOpen: boolean } {
  const held = keysHeld({
    chooserOpen: chooserFor(state.choosing, state.current) !== null,
    pageOpen: openFor(state.opened, state.current) !== null,
    busy: state.busy,
  });
  return { ...held, laterOpen: laterFor(state.later ?? null, state.current) !== null };
}

/** UI-19, T-0161: the brain column's narrowest (railWidth) and widest (railMax) on a wide window. */
export const SORT_COLUMNS = Object.freeze({
  railWidth: 240,
  railMax: READING_WIDTH,
});

/**
 * BT-5c/T-0161 (UI-6, UI-19): on a wide window the reading column holds a readable width and is the only one that
 * shrinks; the brain column takes the rest of the row, from railWidth up to railMax. Longhands only: no flex
 * shorthand (T-0157). On a narrow window both are plain columns and stack.
 */
export function sortColumnStyles(look: Look) {
  if (look.narrow) return { reading: { ...look.styles.column, flexShrink: 1, maxWidth: READING_WIDTH }, rail: look.styles.column };
  return {
    reading: { ...look.styles.columnBox, flexGrow: 0, flexShrink: 1, flexBasis: READING_WIDTH, maxWidth: READING_WIDTH },
    rail: { ...look.styles.columnBox, flexGrow: 1, flexShrink: 0, flexBasis: SORT_COLUMNS.railWidth, minWidth: SORT_COLUMNS.railWidth, maxWidth: SORT_COLUMNS.railMax },
  };
}

/** What the key filter is told: keys do nothing while the reason chooser or an opened brain page is showing. */
export function keysHeld(state: { chooserOpen: boolean; pageOpen: boolean; busy: boolean }): { choosing: boolean; busy: boolean } {
  return { choosing: state.chooserOpen || state.pageOpen, busy: state.busy };
}
