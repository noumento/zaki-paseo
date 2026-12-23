/**
 * BT-5c/T-0131 (UI-2, UI-3, UI-4, UI-12, UI-13, UI-18): every word and sentence Today and the sidebar pill show,
 * made from one today.read answer. The server decides every set and count; this module only words what it is
 * given, shows at most TODAY_ROW_CAP rows of a section, and never recounts a list. Pure: no React Native.
 */
import type { LatestCompileOutput } from "../shared/compile-rpc";
import type { ScheduleStateOutput } from "../shared/schedule-rpc";
import type { TodayAskRow, TodayRead, TodayReadOutput, TodaySessionRow, TodayTodoRow } from "../shared/today-rpc";
import { backLine } from "./come-back-labels";
import { compileStatusLine } from "./compile-view";
import { unreadableFileLine } from "./failure-lines";
import { cardSummary } from "./sort-session";
import { BEHIND_GRACE_MS, nextReadLine, soonest, withoutPaths } from "./status-labels";
import type { DotTone } from "./ui/look";
import { plural } from "./ui/plural";
import { ago, deviceOffset, type Offset, taskAge } from "./ui/time";

/** Today's state and action words (UI-2). */
export const TODAY_WORDS = {
  needsYou: "Needs you",
  zakiOnIt: "Zaki is on it",
  readyToReview: "Ready to review",
  handToZaki: "Hand to Zaki",
  openChat: "Open chat",
  answer: "Answer",
  sortNow: "Sort now",
  end: "That's everything for now",
  needsYourOk: "Needs your OK",
  review: "Review",
} as const;

/** UI-4: a section shows at most this many rows, then a line saying how many more. */
export const TODAY_ROW_CAP = 7;

/** A row's state mark (UI-19): an open circle for a to-do, a waiting mark for a question or an ask, a working dot, a check. */
export type TodayMark = "open" | "waiting" | "working" | "done";
/** A due date as a small chip: "Overdue", "Today", "Tomorrow", "Thu", "21 Dec". */
export interface DueChip {
  words: string;
  tone: DotTone;
}

export type TodayAction = { kind: "start"; label: string; taskId: string } | { kind: "open-chat"; label: string; agentId: string } | { kind: "answer"; label: string };
export interface TodayRowView {
  key: string;
  title: string;
  /** The task's one-line why; null when it has none (and for an ask, whose description is never shown). */
  why: string | null;
  /** Its source and age. */
  meta: string;
  mark: TodayMark;
  due: DueChip | null;
  action: TodayAction | null;
  /** UI-33: why the task is back (backLine); absent when it is not back. */
  back?: string;
}
export type TodaySectionId = "needs-you" | "zaki-on-it" | "ready-to-review";
export interface TodaySectionView {
  id: TodaySectionId;
  title: string;
  /** The server's count, shown beside the title. */
  count: number;
  rows: TodayRowView[];
  /** "and N more" when the server sent more rows than the cap. */
  more: string | null;
  /** The section's empty state when it has no rows. */
  empty: string | null;
}
export interface TodayView {
  greeting: string;
  date: string;
  /** One sentence of counts; null when every section is empty, where `allEmpty` is the one sentence instead. */
  counts: string | null;
  /** The suggestions banner; null at zero suggestions. */
  banner: { count: number; title: string; subtitle: string; action: string } | null;
  /** Empty when every section is empty: `allEmpty` says so in one sentence instead. */
  sections: TodaySectionView[];
  allEmpty: string | null;
  end: string;
  done: string;
  /** UI-33: the quiet line naming how many tasks are coming back; absent when none are. */
  comingBack?: string;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** His local date (YYYY-MM-DD, from the server) as "Sunday 6 December". */
function dateLine(today: string): string {
  const [year, month, day] = today.split("-").map(Number);
  return DAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] + " " + day + " " + MONTHS[month - 1];
}

function greeting(now: Date): string {
  const hour = now.getHours();
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

/** How long ago a time was: "just now", "5 minutes ago", "3 hours ago", "2 days ago". */
export function ageText(iso: string, now: Date): string {
  const minutes = Math.floor((now.getTime() - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return "just now";
  if (minutes < 60) return plural(minutes, "minute") + " ago";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return plural(hours, "hour") + " ago";
  return plural(Math.floor(hours / 24), "day") + " ago";
}

/**
 * UI-4, UI-18: one natural sentence of counts; null when all three are zero (the all-empty sentence says it).
 * T-0159: `elsewhere` is true while the status says something that is not a task needs him (Zaki's folder, a failed
 * read), so Today says "No task needs you" and never contradicts it.
 */
export function countsSentence(needs: number, onIt: number, ready: number, elsewhere = false): string | null {
  if (needs === 0 && onIt === 0 && ready === 0) return null;
  const first = needs === 0 ? nothingNeedsYou(elsewhere) : needs === 1 ? "1 thing needs you" : needs + " things need you";
  const working = onIt > 0 ? "is working on " + onIt : null;
  const checking = ready > 0 ? "has " + ready + " ready for you to check" : null;
  const zaki = working !== null && checking !== null ? working + " and " + checking : (working ?? checking);
  return first + (zaki !== null ? ", and Zaki " + zaki : "") + ".";
}

/** "Nothing needs you", or "No task needs you" while something else needs him (T-0159). */
function nothingNeedsYou(elsewhere: boolean): string {
  return elsewhere ? "No task needs you" : "Nothing needs you";
}

/** UI-4: the banner's title, naming where the suggestions came from when the server names their sources. */
export function bannerTitle(count: number, sources: readonly string[] = []): string {
  const lead = plural(count, "new suggestion");
  if (sources.length === 0) return lead;
  const named = sources.length > 3 ? [...sources.slice(0, 3), sources.length - 3 + " more"] : [...sources];
  const last = named.pop() as string;
  return lead + " from " + (named.length > 0 ? named.join(", ") + " and " + last : last);
}

/** UI-19: a due date (YYYY-MM-DD) as a chip, read against his local today from the same answer. */
export function dueChip(due: string | null, today: string): DueChip | null {
  if (due === null) return null;
  const day = (date: string) => {
    const [year, month, dayOfMonth] = date.split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, dayOfMonth));
  };
  const at = day(due);
  const days = Math.round((at.getTime() - day(today).getTime()) / 86_400_000);
  if (days < 0) return { words: "Overdue", tone: "warning" };
  if (days === 0) return { words: "Today", tone: "warning" };
  if (days === 1) return { words: "Tomorrow", tone: "muted" };
  if (days <= 6) return { words: DAYS[at.getUTCDay()].slice(0, 3), tone: "muted" };
  const words = at.getUTCDate() + " " + MONTHS[at.getUTCMonth()].slice(0, 3);
  return { words: at.getUTCFullYear() === day(today).getUTCFullYear() ? words : words + " " + at.getUTCFullYear(), tone: "muted" };
}

/** UI-4: how many tasks were done today. */
export function doneLine(count: number): string {
  return count === 0 ? "Nothing done today yet." : count === 1 ? "1 thing done today." : count + " things done today.";
}

/**
 * UI-4 (T-0155 rt1 S1): a row's second line in two parts. `clipped` (its why) may be cut to fit; `whole` (its source
 * and age) is never cut, so a long why can never hide where the row came from or how old it is.
 */
export function rowLines(row: TodayRowView): { clipped: string | null; whole: string } {
  // T-0171 (UI-4): the why is cut to one line at a word, as Sort cuts a card's summary (UI-6).
  return { clipped: row.why === null ? null : cardSummary(row.why), whole: row.meta };
}

/** One row's words and its inline action (UI-4). A chat is offered only when the server names one. */
export function rowView(row: TodayTodoRow | TodaySessionRow | TodayAskRow, sectionId: TodaySectionId, now: Date, today: string): TodayRowView {
  const mark: TodayMark = sectionId === "zaki-on-it" ? "working" : sectionId === "ready-to-review" ? "done" : row.kind === "todo" ? "open" : "waiting";
  if (row.kind === "ask") {
    return {
      key: "ask|" + row.ask.tool,
      title: "Zaki needs your OK to use " + row.tool + " in " + row.connector,
      why: null,
      meta: row.connector + " · " + ago(row.ask.at, now),
      mark,
      due: null,
      action: { kind: "answer", label: TODAY_WORDS.answer },
    };
  }
  const action: TodayAction | null =
    row.kind === "todo"
      ? { kind: "start", label: TODAY_WORDS.handToZaki, taskId: row.taskId }
      : row.agentId !== null
        ? { kind: "open-chat", label: sectionId === "ready-to-review" ? TODAY_WORDS.review : TODAY_WORDS.openChat, agentId: row.agentId }
        : null;
  // UI-33: a back to-do row says why it is back; any other row has no back line.
  const back = row.kind === "todo" && row.back !== undefined ? { back: backLine(row.back) } : {};
  return { key: row.taskId, title: row.title, why: row.why, meta: row.source + " · " + taskAge(row, now, today), mark, due: dueChip(row.due, today), action, ...back };
}

function section(
  id: TodaySectionId,
  title: string,
  data: { count: number; rows: readonly (TodayTodoRow | TodaySessionRow | TodayAskRow)[] },
  morePlace: string,
  empty: string,
  now: Date,
  today: string,
): TodaySectionView {
  const extra = data.count - TODAY_ROW_CAP;
  return {
    id,
    title,
    count: data.count,
    rows: data.rows.slice(0, TODAY_ROW_CAP).map((row) => rowView(row, id, now, today)),
    more: extra > 0 ? "and " + extra + " more" + morePlace : null,
    empty: data.count === 0 ? empty : null,
  };
}

/** The banner's second line: how sorting goes, with no estimate of time. */
const BANNER_SUBTITLE = "Sort them one at a time: Keep, Hand to Zaki, Later or Not for me.";

/** UI-33: the quiet line at Today's end, its number the length of the server's coming-back list; absent at none. */
export function comingBackLine(ids: readonly string[]): string | undefined {
  const n = ids.length;
  if (n === 0) return undefined;
  return n === 1 ? "1 task is coming back later. See it under Coming back on Tasks." : n + " tasks are coming back later. See them under Coming back on Tasks.";
}

/** Today from one today.read answer (UI-4). Every count is the server's. `elsewhere`: see countsSentence. */
export function todayView(read: TodayRead, now: Date, elsewhere = false): TodayView {
  const needs = read.needsYou.count;
  const ready = read.readyToReview.count;
  const allEmpty = needs === 0 && read.zakiOnIt.count === 0 && ready === 0;
  const comingBack = comingBackLine(read.comingBack.ids);
  return {
    greeting: greeting(now),
    date: dateLine(read.today),
    counts: countsSentence(needs, read.zakiOnIt.count, ready, elsewhere),
    banner:
      read.suggestions.count > 0
        ? { count: read.suggestions.count, title: bannerTitle(read.suggestions.count, read.suggestions.sources), subtitle: BANNER_SUBTITLE, action: TODAY_WORDS.sortNow }
        : null,
    // Needs you can hold tool asks, which are not in Tasks, so its overflow line names no place.
    sections: allEmpty
      ? []
      : [
          section("needs-you", TODAY_WORDS.needsYou, read.needsYou, "", nothingNeedsYou(elsewhere) + " right now.", now, read.today),
          section("zaki-on-it", TODAY_WORDS.zakiOnIt, read.zakiOnIt, " in Tasks", "Zaki is not working on anything right now.", now, read.today),
          section("ready-to-review", TODAY_WORDS.readyToReview, read.readyToReview, " in Tasks", "Nothing is waiting for your review.", now, read.today),
        ],
    allEmpty: allEmpty ? nothingNeedsYou(elsewhere) + ", Zaki is not working on anything, and nothing is waiting for your review." : null,
    end: TODAY_WORDS.end,
    done: doneLine(read.doneToday.count),
    ...(comingBack === undefined ? {} : { comingBack }),
  };
}

/**
 * The quiet status line at Today's foot (UI-4, UI-12): "Needs your OK" while an ask is open, the asks file's
 * sentence when it cannot be read, else when Zaki last read a switched-on tool, from schedule.state.
 */
export function statusLine(read: TodayRead | null, schedule: ScheduleStateOutput | null, now: Date, page: PageNeeds | null = null): string {
  const facts = statusFacts(read, schedule, now, page);
  switch (facts.kind) {
    case "ask":
      return TODAY_WORDS.needsYourOk + ": one of your tools is waiting for your answer.";
    case "asks-unreadable":
      // T-0168 (UI-18): only the two fixed sentences, never other text the answer carries.
      return unreadableFileLine(facts.message);
    case "schedule-refused":
      // rt1 N4 (UI-19): a schedule that could not be read is server text, so its paths are replaced.
      return withoutPaths(facts.message);
    case "folder": {
      // T-0159 (UI-12): the cause in the status page's own words; with none handed up, a pointer to that page.
      const why = [page?.folderWhy ?? null, page?.failedRead === true ? (page.failedWhy ?? null) : null].filter((part): part is string => part !== null);
      return TODAY_WORDS.needsYou + ": " + (why.length > 0 ? why.join(" and ") : "see How Zaki keeps up") + ".";
    }
    case "failed-read":
      return TODAY_WORDS.needsYou + ": " + (page?.failedWhy ?? "Zaki could not read one of your tools") + ".";
    case "checking":
      return "Checking when Zaki last read your tools...";
    case "never-read":
      return "Zaki has not read your tools yet.";
    case "reading":
      return "Zaki is reading your tools now.";
    case "catching-up":
      return "Zaki is catching up on your tools.";
    case "read":
      // T-0145 (UI-19): the same age words as the rows and the status beside the tabs ("2 h ago").
      return "Zaki last read your tools " + ago(facts.at, now) + ".";
    case "behind":
      return "Zaki last read your tools " + ago(facts.at, now) + " and is behind.";
  }
}

/**
 * BT-5c/T-0145 (UI-20, UI-25): what the status page's cards say needs him beyond an ask: Zaki's folder (an
 * update ready, not set up, or a check that failed) and a switched-on tool whose last read failed. The status
 * page builds it from the same facts as its cards (pageNeeds in status-labels.ts) and hands it up.
 */
export interface PageNeeds {
  folder: boolean;
  failedRead: boolean;
  /** T-0159: the status page's own words for why the folder needs him ("an update to Zaki's files is waiting"). */
  folderWhy?: string | null;
  /** T-0159: the status page's own words for the tools it cannot read ("Gmail can't be read"). */
  failedWhy?: string | null;
  /** BT-5d/T-0178: a switched-on tool's latest read answer says it is going, as the status page read it back. */
  reading?: boolean;
}

/**
 * BT-5c/T-0144: the one place that decides what Today's status line and the status beside the tabs (UI-25) say,
 * in this order: an open ask, an unreadable asks file, then (T-0145) Zaki's folder and a failed read as the status
 * page reports them, the schedule not answered or refused, then the newest read of a switched-on tool.
 */
export type StatusFacts =
  | { kind: "ask" }
  | { kind: "asks-unreadable"; message: string }
  | { kind: "folder" }
  | { kind: "failed-read" }
  | { kind: "checking" }
  | { kind: "schedule-refused"; message: string }
  | { kind: "never-read" }
  | { kind: "reading" }
  | { kind: "catching-up" }
  | { kind: "read"; at: string }
  | { kind: "behind"; at: string };

export function statusFacts(read: TodayRead | null, schedule: ScheduleStateOutput | null, now: Date, page: PageNeeds | null = null): StatusFacts {
  if (read !== null && read.needsYou.rows.some((row) => row.kind === "ask")) return { kind: "ask" };
  if (read !== null && read.asks.status === "unreadable" && read.asks.message !== null) return { kind: "asks-unreadable", message: read.asks.message };
  if (page?.folder === true) return { kind: "folder" };
  if (page?.failedRead === true) return { kind: "failed-read" };
  if (schedule === null) return { kind: "checking" };
  if (!schedule.ok) return { kind: "schedule-refused", message: schedule.message };
  // BT-5d/T-0178 (UI-25): in the status page's own order (stateLine): a read going, a tool never read, catching
  // up, then Behind and up to date. The schedule's last read is a read's START, so a read going is never "read".
  if (page?.reading === true) return { kind: "reading" };
  const times = schedule.sources.filter((source) => source.enabled && source.lastRunAt !== null).map((source) => Date.parse(source.lastRunAt as string));
  if (times.length === 0) return { kind: "never-read" };
  if (schedule.sources.some((source) => source.enabled && source.catchingUp)) return { kind: "catching-up" };
  const at = new Date(Math.max(...times)).toISOString();
  // T-0171 (UI-25): the soonest next read of a switched-on tool, past by more than the grace, means Zaki is behind.
  const next = soonest(schedule.sources.filter((source) => source.enabled));
  if (next !== null && Date.parse(next) < now.getTime() - BEHIND_GRACE_MS) return { kind: "behind", at };
  return { kind: "read", at };
}

/** The status beside the tabs (UI-25): a dot and a few words, from the same facts as statusLine, once today.read has answered. */
export interface TabStatus {
  tone: DotTone;
  words: string;
}

export const TAB_STATUS_WORDS = {
  needsYou: TODAY_WORDS.needsYou,
  couldNotCheck: "Could not check",
  checking: "Checking...",
  neverRead: "Not read yet",
  reading: "Reading now",
  catchingUp: "Catching up",
  upToDate: "Up to date",
  behind: "Behind",
} as const;

export function tabStatus(
  today: { answer: TodayReadOutput | null; error: string | null },
  schedule: ScheduleStateOutput | null,
  now: Date,
  page: PageNeeds | null = null,
): TabStatus {
  // Until today.read has answered, Zaki cannot know whether a tool ask is open, so the frame never shows the
  // all-clear (T-0144 rt1 S1): not answered yet is Checking; refused or unreachable is Could not check.
  if (today.error !== null || (today.answer !== null && !today.answer.ok)) return { tone: "danger", words: TAB_STATUS_WORDS.couldNotCheck };
  if (today.answer === null) return { tone: "muted", words: TAB_STATUS_WORDS.checking };
  const facts = statusFacts(today.answer, schedule, now, page);
  switch (facts.kind) {
    case "ask":
    case "folder":
    case "failed-read":
      return { tone: "warning", words: TAB_STATUS_WORDS.needsYou };
    case "asks-unreadable":
    case "schedule-refused":
      return { tone: "danger", words: TAB_STATUS_WORDS.couldNotCheck };
    case "checking":
      return { tone: "muted", words: TAB_STATUS_WORDS.checking };
    case "never-read":
      return { tone: "muted", words: TAB_STATUS_WORDS.neverRead };
    case "reading":
      return { tone: "accent", words: TAB_STATUS_WORDS.reading };
    case "catching-up":
      return { tone: "accent", words: TAB_STATUS_WORDS.catchingUp };
    case "read":
      return { tone: "success", words: TAB_STATUS_WORDS.upToDate + " · " + ago(facts.at, now) };
    case "behind":
      return { tone: "warning", words: TAB_STATUS_WORDS.behind + " · " + ago(facts.at, now) };
  }
}

/** A refused read shows the server's own sentence (UI-18). */
export function refusalLine(answer: Extract<TodayReadOutput, { ok: false }>): string {
  return answer.message;
}

/** The sidebar pill (UI-13): the Needs you count above zero; nothing at zero, on a refusal, or with no answer. */
export function pillText(answer: TodayReadOutput | null): string | null {
  return answer !== null && answer.ok && answer.needsYou.count > 0 ? String(answer.needsYou.count) : null;
}

/**
 * T-0159 (UI-4): true when something that is not a task row needs him, or Zaki cannot tell: an open ask, an
 * unreadable asks file, Zaki's folder, a failed read. Today then says "No task needs you", never "Nothing needs you".
 */
export function needsBeyondTasks(read: TodayRead | null, page: PageNeeds | null): boolean {
  // rt1 S2: each need on its own, never statusFacts' first match, so an unreadable asks file cannot hide the folder;
  // with that file unreadable Zaki cannot know whether an ask is open, so it says no all-clear either.
  const asks = read !== null && (read.asks.status === "unreadable" || read.needsYou.rows.some((row) => row.kind === "ask"));
  return asks || page?.folder === true || page?.failedRead === true;
}

/** BT-5i/T-0260 (UI-4, INT-2, TRU-1): everything beside the task rows that can need him, one field per kind. */
export interface TodayCardNeeds {
  beyondTasks: boolean;
  typeCards: boolean;
  skillCards: boolean;
  me: boolean;
  interview: boolean;
  trustCards: boolean;
}

/** True while any of them needs him: Today then says "No task needs you", never "Nothing needs you". */
export function todayNeedsBeyondTasks(needs: TodayCardNeeds): boolean {
  return needs.beyondTasks || needs.typeCards || needs.skillCards || needs.me || needs.interview || needs.trustCards;
}

/** T-0159 rt1 S1 (UI-4, UI-12): the foot's dot and words, from one set of facts. */
export function footStatus(
  today: { answer: TodayReadOutput | null; error: string | null },
  schedule: ScheduleStateOutput | null,
  now: Date,
  page: PageNeeds | null = null,
): TabStatus {
  const column = tabStatus(today, schedule, now, page);
  // Before today.read answers, or when it is refused, Zaki cannot tell whether an ask is open: the column's words.
  if (today.error !== null || today.answer === null || !today.answer.ok) return column;
  // Answered: tabStatus's dot comes from the same statusFacts as statusLine's sentence.
  return { tone: column.tone, words: statusLine(today.answer, schedule, now, page) };
}

/** The last brain update's answer as Today holds it. */
export interface CompileState {
  answer: LatestCompileOutput | null;
  error: string | null;
}

/** T-0159 (UI-4, UI-12, UI-19): the YOUR BRAIN column: the dot and short state words, the last update, the next read. */
export interface BrainColumn {
  tone: DotTone;
  state: string;
  update: string;
  next: string | null;
}

export function brainColumn(
  today: { answer: TodayReadOutput | null; error: string | null },
  schedule: ScheduleStateOutput | null,
  compile: CompileState,
  now: Date,
  page: PageNeeds | null = null,
  offset: Offset = deviceOffset,
): BrainColumn {
  const status = tabStatus(today, schedule, now, page);
  // UI-19: a failure to reach the plugin is server text too, so its paths are replaced, as on the status page.
  const update = compile.error !== null ? withoutPaths(compile.error) : compileStatusLine(compile.answer, now, offset);
  return { tone: status.tone, state: status.words, update, next: nextReadLine({ answer: schedule, error: null }, now, offset) };
}
