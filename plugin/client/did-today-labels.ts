// BT-5c/T-0147 (UI-21, UI-20, UI-19): the words of "What Zaki did today" in the status page's side column. Plain
// functions, so tests reach them. The answer is parsed against its schema here before any time is shown: an answer
// that does not parse shows one sentence and no time, never a wrong one. Times are his clock ("19:43"); a failure
// says only that it failed (the tool's own row above says why), so no server text and no path reaches the list.
import { WEB_SOURCE } from "../shared/connectors";
import { type RunsTodayEntry, runsTodayOutputSchema } from "../shared/runs-rpc";
import { PAGE_NOTES_SOURCE } from "../shared/tasks";
import { withoutPaths } from "./status-labels";
import { plural } from "./ui/plural";
import { atClock, type Offset } from "./ui/time";

/** The page's last answer from runs.today: the answer as it arrived (parsed here), or why the call failed. */
export interface DidTodayState {
  answer: unknown;
  error: string | null;
}

export interface DidTodayRow {
  time: string;
  text: string;
}

export interface DidTodayModel {
  rows: DidTodayRow[];
  /** Sentences under the rows, or in their place. */
  lines: string[];
}

/** The time column's style: as wide as its time needs, never squeezed, so "23:59" stays on one line (the walk's "04:4 / 0"). */
export const DID_TODAY_TIME_STYLE = { minWidth: 44, flexShrink: 0 };

/** The most rows the column shows; the rest are counted in one sentence. */
export const DID_TODAY_MAX_ROWS = 12;

export const DID_TODAY_CHECKING = "Checking what Zaki did today...";
export const DID_TODAY_NOTHING = "Nothing yet today.";
export const DID_TODAY_UNREADABLE = "Zaki could not read what it did today.";
export const DID_TODAY_NO_FOLDER = "Zaki could not find its folder, so it cannot say what it did today.";
export const DID_TODAY_MISSING = "Some of Zaki's records could not be read, so this list may miss something.";

const MINUTE = 60_000;

/**
 * The offset in force at his local midnight today, the input runs.today takes: on the day the clocks change, the
 * offset now is not the one at midnight. Worked out from instants only; no date text is parsed.
 */
export function todayOffset(now: Date, offset: Offset): number {
  const current = offset(now);
  const wall = new Date(now.getTime() + current * MINUTE);
  const midnight = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate()) - current * MINUTE;
  return offset(new Date(midnight));
}

/** A tool as the page names it; his project pages; the web; any other source is "a tool" (a source id is never shown). */
function toolName(source: string, names: ReadonlyMap<string, string>): string {
  if (source === PAGE_NOTES_SOURCE) return "your project pages";
  if (source === WEB_SOURCE) return "the web";
  return names.get(source) ?? "a tool";
}

type ReadEntry = Extract<RunsTodayEntry, { kind: "read" }>;
type UpdateEntry = Extract<RunsTodayEntry, { kind: "update" }>;

// Keyed by status as identifiers, so no status word stands in the text as a string.
const READ_WORDS: Record<ReadEntry["status"], (name: string, items: number) => string> = {
  running: (name) => "Reading " + name + "...",
  succeeded: (name, items) => (items === 0 ? "Read " + name + ": nothing new." : "Read " + plural(items, "item") + " from " + name + "."),
  capped: (name, items) => "Read " + plural(items, "item") + " from " + name + ", up to its limit.",
  failed: (name) => "Couldn't read " + name + ".",
  timed_out: (name) => "Couldn't finish reading " + name + " in time.",
};

const UPDATE_WORDS: Record<UpdateEntry["status"], (pages: number) => string> = {
  running: () => "Updating your brain...",
  succeeded: (pages) => (pages === 0 ? "Updated your brain: no page changed." : "Updated " + plural(pages, "brain page") + "."),
  failed: () => "Couldn't update your brain.",
  timed_out: () => "Couldn't finish updating your brain in time.",
};

function sentence(entry: RunsTodayEntry, names: ReadonlyMap<string, string>): string {
  return entry.kind === "read" ? READ_WORDS[entry.status](toolName(entry.source, names), entry.items) : UPDATE_WORDS[entry.status](entry.pages);
}

/** UI-21: one row per thing Zaki did today, newest first as the server answered, or one sentence in their place. */
export function didTodayModel(state: DidTodayState, names: ReadonlyMap<string, string>, offset: Offset): DidTodayModel {
  if (state.error !== null) return { rows: [], lines: [withoutPaths(state.error)] };
  if (state.answer === null) return { rows: [], lines: [DID_TODAY_CHECKING] };
  const parsed = runsTodayOutputSchema.safeParse(state.answer);
  if (!parsed.success) return { rows: [], lines: [DID_TODAY_UNREADABLE] };
  const answer = parsed.data;
  if (!answer.ok) return { rows: [], lines: [answer.reason === "settings-invalid" ? DID_TODAY_NO_FOLDER : DID_TODAY_UNREADABLE] };
  const rows = answer.entries.slice(0, DID_TODAY_MAX_ROWS).map((entry) => ({ time: atClock(entry.startedAt, offset).replace(/^at /, ""), text: sentence(entry, names) }));
  const lines: string[] = [];
  if (answer.entries.length === 0) lines.push(DID_TODAY_NOTHING);
  const more = answer.entries.length - rows.length;
  if (more > 0) lines.push("And " + more + " more today.");
  if (answer.unreadable > 0) lines.push(DID_TODAY_MISSING);
  return { rows, lines };
}
