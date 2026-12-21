// BT-5c/T-0138 (UI-12, UI-2, SRC-8, SRC-9, SCH-4, SCH-6, SCH-10, SET-4, GTH-10, BRV-3) and BT-5c/T-0145 (UI-20,
// UI-19, GTH-12, GTH-14, SRC-3): what the status page "How Zaki keeps up" says. Plain functions, so tests reach
// them. The top half is one model (statusTopModel): the state line with its dot, what Zaki does, the cards that
// need him, and his tools as rows that open in place. Every sentence is made only from the server's answers the
// page holds (the connectors list, the last find, schedule.state, each tool's latest run and setup.status); while
// any of them is missing or refused, the page says it is checking or cannot tell, never "up to date". Every
// request a button sends is built here from the value it answers (a card from its own ask or tool, a row from its
// own server, an answer from its own ruling), never from a position in a list. Times are in his time zone (UI-19).
import { ASKS_UNREADABLE, connectorLabel, CONNECTORS_UNREADABLE, holdsGathers, parseFullToolName } from "../shared/connectors";
import type { BrainHealthOutput, BrainPageReadOutput, BrainPagesListOutput, BrainTypesListOutput } from "../shared/brain-rpc";
import type { LatestCompileOutput } from "../shared/compile-rpc";
import { ALREADY_LEARNING, LEARNING_OFF, NOTHING_TO_LEARN, type LatestLearningOutput, type StartLearningOutput } from "../shared/learning-rpc";
import { OTHER_KIND, skippedPagesOf, type RunRecord } from "../shared/gather";
import { lookFailureLine, readFailureLine, UNREACHABLE_LINE } from "./failure-lines";
import type { ScheduleSourceState, ScheduleStateOutput } from "../shared/schedule-rpc";
import { MODEL_CHOICES } from "../shared/settings";
import { type BrainCheck, type CheckPage, brainHeadLine, brainPagesSummary, brainRefusalLine, duplicateChecks, healthChecks, invalidChecks, skippedPagesLines, THATS_WRONG_POINTER } from "./brain-labels";
import {
  type AskCard,
  askCards,
  type ConnectorsList,
  connectorRows,
  type FindStatus,
  type GatherPanel,
  gatherPanels,
  names,
  type RuleRequest,
  type RulingRow,
  rulingGroups,
  SETTINGS_INVALID_LINE,
  type SwitchRequest,
} from "./connectors-labels";
import { cappedSentence, type LatestRun, momentAfterVerb, momentWords, type SetupState } from "./run-labels";
import type { PageNeeds } from "./today-labels";
import type { DotTone } from "./ui/look";
import { plural } from "./ui/plural";
import { ago, dayMonth, atClock, type Offset } from "./ui/time";

export const CHECKING_STATE = "Checking whether Zaki is up to date...";
export const NOTHING_ON_STATE = "Zaki is not reading anything yet: switch on a tool below.";
const CANNOT_TELL = "Zaki cannot tell whether it is up to date: ";
/** T-0171 (UI-12): a next read past its time by more than this means Zaki is behind on reading, never up to date. */
export const BEHIND_GRACE_MS = 15 * 60_000;

/** An error line after the page's own words; the unreachable line is a whole sentence, so it is shown alone (T-0171). */
function afterPrefix(prefix: string, error: string): string {
  return error === UNREACHABLE_LINE ? UNREACHABLE_LINE : prefix + withoutPaths(error);
}

/** SCH-4 and SCH-6, as a fixed sentence: no answer the screen can read says the schedule is waiting. */
export const KEEP_RUNNING_LINE =
  "Zaki reads on its schedule only while Paseo is running. Turn on Paseo's option to keep running after you quit. After your computer restarts, the schedule starts again the first time you open Paseo.";

/** UI-2: the words Today, Tasks, Brain and Projects never show, in every form the copy uses. */
export const PIPELINE_WORDS = /\b(gather(?:s|ed|ing)?|compil(?:e|es|ed|ing)|runs?|running|ran|cursors?|triag(?:e|ed|ing)|ontolog(?:y|ies)|sessions?|agents?)\b/gi;

/**
 * UI-2: the labels modules of Today, Tasks, Brain and Projects swept for pipeline words, by file name in
 * plugin/client. A ticket that makes a tab's labels plain adds its module here (T-0131 Today, T-0132 Tasks;
 * brain-labels.ts also holds status-page lines, so T-0135 sweeps its Brain-tab functions itself).
 */
export const PLAIN_WORD_MODULES: readonly string[] = ["project-labels.ts", "first-run-labels.ts", "today-labels.ts", "task-labels.ts", "correction-labels.ts", "did-today-labels.ts", "task-type-labels.ts", "how-you-work-labels.ts", "me-labels.ts", "skill-card-labels.ts", "interview-card-labels.ts", "trust-card-labels.ts"];

/** Every pipeline word in a text, as written. */
export function pipelineWords(text: string): string[] {
  return Array.from(text.matchAll(new RegExp(PIPELINE_WORDS.source, "gi")), (match) => match[0]);
}

/** The answers the status page holds. `latest` is keyed by source id. */
export interface StatusInput {
  list: ConnectorsList | null;
  listError: string | null;
  schedule: ScheduleStateOutput | null;
  scheduleError: string | null;
  latest: ReadonlyMap<string, LatestRun>;
  /** setup.status's newest answer, or its failure to reach the plugin. */
  setup: SetupState;
  /** Set up is running now (pressed on this screen). */
  setupRunning: boolean;
  /** What the last Set up pressed on this screen did, or null. */
  setupRunLine: string | null;
  /** The last find of new tools (connectors.find.status), or null before it answers. */
  find: FindStatus | null;
  /** Other server text the page prints under Your tools (the connectors lines, the last call's and the last read's result); null for none. */
  notices?: readonly (string | null)[];
  /** The last find call's own failure to start, or null. */
  findError?: string | null;
}

/** UI-20: what Zaki does, and that it only reads (the Human's approved sentence, orchestrator's ruling on T-0145). */
export const ABOUT_ZAKI =
  "Zaki reads your switched-on tools on its schedule while Paseo is running, updates your brain and finds new tasks. It only reads: it never sends, changes or deletes anything in your tools.";

/**
 * SRC-8: the fixed reason a read ends with when it stopped to wait for his answer. The server's constant
 * (WAITING_FOR_ANSWER_REASON in server/connectors/judge.ts) cannot be imported by the client; a test pins the two equal.
 */
export const WAITING_REASON = "Waiting for your answer on the Zaki screen";

/** When the next read is: "due now", "at 15:00", "tomorrow at 09:00" or "on 9 Dec at 09:00", on his clock. */
export function whenPhrase(iso: string, now: Date, offset: Offset): string {
  if (Date.parse(iso) <= now.getTime()) return "due now";
  const day = dayMonth(iso, now, offset);
  const clock = atClock(iso, offset);
  if (day === dayMonth(now.toISOString(), now, offset)) return clock;
  if (day === dayMonth(new Date(now.getTime() + 24 * 60 * 60_000).toISOString(), now, offset)) return "tomorrow " + clock;
  return "on " + day + " " + clock;
}

// The start-failure prefix and its plain sentence live in failure-lines.ts (T-0168); kept here for their importers.
export { START_FAILED_LINE, START_FAILED_PREFIX } from "./failure-lines";

/** SCH-4, UI-20: the next read the schedule will make, or why none is planned; null while the schedule has not answered. */
export function nextReadLine(schedule: { answer: ScheduleStateOutput | null; error: string | null }, now: Date, offset: Offset): string | null {
  if (schedule.error !== null) return withoutPaths(schedule.error);
  if (schedule.answer === null) return null;
  if (!schedule.answer.ok) return withoutPaths(schedule.answer.message);
  const on = schedule.answer.sources.filter((row) => row.enabled);
  if (on.length === 0) return "No tool is switched on, so nothing is scheduled.";
  // A source the scheduler holds back has an old next time it will not keep (schedule.state's own answer, SCH-4).
  if (on.some((row) => row.held === undefined)) {
    const at = soonest(on);
    return at === null ? "No read is due." : "Next read " + whenPhrase(at, now, offset) + ".";
  }
  const why = [
    ...(on.some((row) => row.held === "waiting") ? ["you answer Zaki's question"] : []),
    ...(on.some((row) => row.held === "cannot-list") ? ["Zaki can read your tools"] : []),
  ];
  return "No read is planned until " + names(why) + ".";
}

/** The soonest of the given next-read times of sources the schedule will read (none it holds back), or null when none is due. */
export function soonest(rows: readonly ScheduleSourceState[]): string | null {
  const times = rows.flatMap((row) => (row.held === undefined && row.nextRunAt !== null ? [row.nextRunAt] : []));
  return times.length === 0 ? null : times.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b));
}

type Ended = Extract<LatestRun, { ok: true }>;

/** A read that stopped only to wait for his answer (SRC-8): its card is the ask, never a failure. */
const waited = (latest: Ended) => !latest.running && latest.record !== null && latest.record.status === "failed" && latest.record.failureReason === WAITING_REASON;

/** A read that failed, took too long, or never ended, other than one that waited for his answer. */
const failing = (latest: LatestRun) =>
  latest.ok &&
  !latest.running &&
  latest.record !== null &&
  !waited(latest) &&
  (latest.record.status === "failed" || latest.record.status === "timed_out" || latest.record.status === "running");

/** The connectors file's part of a list answer, only when it was readable. */
function readable(list: ConnectorsList | null) {
  return list !== null && list.ok && list.connectors.status === "valid" ? list.connectors : null;
}
/** The open asks, only when the asks file was readable. */
function openAsks(list: ConnectorsList | null) {
  return list !== null && list.ok && list.asks.status === "valid" ? list.asks.open : [];
}

/** The open asks that hold their connector's gathers (SRC-8, T-0307). */
const pausingAsks = (list: ConnectorsList | null) => openAsks(list).filter(holdsGathers);

type Panel = Extract<GatherPanel, { kind: "panel" }>;
const panelsOf = (list: ConnectorsList | null): Panel[] => gatherPanels(list).flatMap((panel) => (panel.kind === "panel" ? [panel] : []));

// ---- The cards that need him (UI-20) ----

export interface FolderAction {
  /** "setup" runs Set up (then checks the folder again); "check" only checks the folder again. */
  kind: "setup" | "check";
  label: string;
  a11y: string;
}
export const SET_UP: FolderAction = { kind: "setup", label: "Set up", a11y: "Set up the Zaki folder" };
const APPLY_UPDATE: FolderAction = { kind: "setup", label: "Apply update", a11y: "Apply the update to Zaki's own files" };
const CHECK_AGAIN: FolderAction = { kind: "check", label: "Check again", a11y: "Check the Zaki folder again" };
const NOT_TOUCHED = "Your pages, tasks and notes are not touched.";

/** Why the folder card shows: the state line branches on this, never on the title's words. */
export type FolderReason = "unchecked" | "refused" | "failed" | "not-set-up" | "update";

export type AttentionCard =
  | { kind: "folder"; key: "folder"; reason: FolderReason; title: string; lines: string[]; action: FolderAction & { disabled: boolean } }
  | { kind: "ask"; key: string; title: string; lines: string[]; allow: RuleRequest; never: RuleRequest }
  | { kind: "failing"; key: string; title: string; lines: string[]; switchOff: SwitchRequest; tryAgain: Panel["source"] };

/** "You had changed N of Zaki's files…" for the `.zaki-new` files setup.status lists; null when there are none. */
function editedSentence(setup: SetupState): string | null {
  const status = setup.status;
  if (status === null || status.state !== "ok" || status.pendingNew.length === 0) return null;
  const n = status.pendingNew.length;
  return "You had changed " + n + " of Zaki's files, so Zaki kept yours and saved its new version beside " + (n === 1 ? "it." : "each.");
}

/**
 * UI-20 (replacing the Set up button, GTH-10's "whether setup is done (with a button to run it)"): one card while
 * the folder needs him, by its state; none while the first check is going or the folder is set up and up to date.
 */
function folderCard(input: StatusInput): Extract<AttentionCard, { kind: "folder" }> | null {
  const { status, error } = input.setup;
  const card = (reason: FolderReason, title: string, lines: string[], action: FolderAction): Extract<AttentionCard, { kind: "folder" }> => ({
    kind: "folder",
    key: "folder",
    reason,
    title,
    lines: lines.map(withoutPaths),
    action: input.setupRunning ? { ...action, label: "Setting up...", disabled: true } : { ...action, disabled: false },
  });
  if (status === null) return error !== null ? card("unchecked", "Zaki could not check its folder", [error], CHECK_AGAIN) : null;
  if (status.state === "refused") return card("refused", "Zaki can't use its folder", [status.message], CHECK_AGAIN);
  if (status.state === "failed") return card("failed", "Zaki's folder needs setting up again", [status.message], SET_UP);
  if (!status.setUp) return card("not-set-up", "Zaki's folder is not set up", ["Set up adds Zaki's own files to your Zaki folder. " + NOT_TOUCHED], SET_UP);
  if (status.upToDate) return null;
  const edited = editedSentence(input.setup);
  return card(
    "update",
    "Zaki has an update for its own files",
    ["Zaki keeps a few instruction files in your Zaki folder. A newer version is ready. " + NOT_TOUCHED, ...(edited === null ? [] : [edited])],
    APPLY_UPDATE,
  );
}

/** The switched-on tools whose last read failed, took too long or never ended, and that no open ask pauses. */
function failingTools(input: StatusInput): { panel: Panel; latest: Ended }[] {
  const asked = new Set(pausingAsks(input.list).map((ask) => ask.server));
  return panelsOf(input.list).flatMap((panel) => {
    const latest = input.latest.get(panel.source);
    return latest !== undefined && latest.ok && failing(latest) && !asked.has(panel.key) ? [{ panel, latest }] : [];
  });
}

/** A failed read, the one place on the page it is said, in fixed plain words and never the server's reason (T-0168). */
function failureLine(latest: Ended, name: string): string {
  const record = latest.record;
  if (record?.status === "failed" || record?.status === "timed_out") return readFailureLine(name, record.status, record.failureReason);
  return "The last read did not end properly.";
}

/**
 * UI-20: the cards, in this order: Zaki's folder, each open ask (SRC-9), each switched-on tool whose last read
 * failed (Switch it off, Try again). A tool an open ask pauses gets no failing card: its read stopped for the ask.
 */
export function attentionCards(input: StatusInput): AttentionCard[] {
  const cards: AttentionCard[] = [];
  const folder = folderCard(input);
  if (folder !== null) cards.push(folder);
  const pausing = new Set(pausingAsks(input.list).map((ask) => ask.tool));
  for (const card of askCards(input.list)) {
    const connector = connectorLabel(parseFullToolName(card.key)?.server ?? card.key);
    cards.push({
      kind: "ask",
      key: card.key,
      title: "Zaki needs your OK to read " + connector,
      lines: [card.sentence + ".", ...(pausing.has(card.key) ? ["Reading " + connector + " on its schedule is paused until you answer."] : [])],
      allow: card.allow,
      never: card.never,
    });
  }
  for (const { panel, latest } of failingTools(input)) {
    cards.push({
      kind: "failing",
      key: panel.key,
      title: "Zaki can't read " + panel.name,
      lines: [failureLine(latest, panel.name), "Switching it off stops Zaki trying to read it."],
      switchOff: { server: panel.key, on: false },
      tryAgain: panel.source,
    });
  }
  return cards;
}

/**
 * BT-5c/T-0145 (UI-25): what the page's cards say needs him, for the status beside the tabs and Today's line.
 * T-0159 (UI-12): with the cause in the state line's own words, so Today's foot line names it.
 */
export function pageNeeds(input: StatusInput): PageNeeds {
  const folder = folderCard(input);
  const failed = failingTools(input).map((tool) => tool.panel.name);
  return {
    folder: folder !== null,
    failedRead: failed.length > 0,
    folderWhy: folder === null ? null : folderPart(folder),
    failedWhy: failed.length === 0 ? null : failedPart(failed),
    // BT-5d/T-0178: read back from each switched-on tool's latest read answer, for the status beside the tabs.
    reading: panelsOf(input.list).some((panel) => {
      const answer = input.latest.get(panel.source);
      return answer !== undefined && answer.ok && answer.running;
    }),
  };
}

// ---- The state line (UI-20, UI-12) ----

export interface StateLine {
  tone: DotTone;
  text: string;
}

/** The folder card's part of the "Needs you" sentence. */
function folderPart(card: Extract<AttentionCard, { kind: "folder" }>): string {
  if (card.reason === "update") return "an update to Zaki's files is waiting";
  if (card.reason === "not-set-up") return "Zaki's folder is not set up";
  // T-0171 (UI-12): each other state names its cause, as its card's title does.
  if (card.reason === "unchecked") return "Zaki could not check its folder";
  if (card.reason === "refused") return "Zaki can't use its folder";
  return "Zaki's folder needs setting up again";
}

/** The failing tools' part of the "Needs you" sentence. */
function failedPart(failed: readonly string[]): string {
  return names(failed) + " can't be read";
}

/**
 * UI-20, UI-12: one state line with its dot. In this order: an answer missing (checking) or refused (cannot
 * tell); what needs him, naming each card's subject but never a failure's reason (that is on its card); nothing
 * switched on; the schedule or a read missing or refused; a read going; a read that waited for his answer; a
 * tool never read; catching up; up to date.
 */
export function stateLine(input: StatusInput, now: Date, offset: Offset): StateLine {
  const { list, schedule } = input;
  const cannotTell = (why: string): StateLine => ({ tone: "danger", text: afterPrefix(CANNOT_TELL, why) });
  const checking: StateLine = { tone: "muted", text: CHECKING_STATE };
  if (input.listError !== null) return cannotTell(input.listError);
  if (list === null) return checking;
  if (!list.ok) return cannotTell(SETTINGS_INVALID_LINE);
  if (list.connectors.status !== "valid") return cannotTell(list.connectors.message ?? CONNECTORS_UNREADABLE);
  if (list.asks.status !== "valid") return cannotTell(list.asks.message ?? ASKS_UNREADABLE);

  const parts: string[] = [];
  const folder = folderCard(input);
  if (folder !== null) parts.push(folderPart(folder));
  const asked = [...new Set(list.asks.open.map((ask) => connectorLabel(ask.server)))];
  if (asked.length > 0) parts.push(names(asked) + (asked.length > 1 ? " need your OK" : " needs your OK"));
  const failed = failingTools(input).map((tool) => tool.panel.name);
  if (failed.length > 0) parts.push(failedPart(failed));
  if (parts.length > 0) return { tone: "warning", text: "Needs you: " + names(parts) + "." };

  const tools = panelsOf(list);
  if (tools.length === 0) return { tone: "muted", text: NOTHING_ON_STATE };

  if (input.scheduleError !== null) return cannotTell(input.scheduleError);
  if (schedule === null) return checking;
  if (!schedule.ok) return cannotTell(schedule.message);
  const rows: ScheduleSourceState[] = [];
  for (const tool of tools) {
    const row = schedule.sources.find((candidate) => candidate.source === tool.source);
    if (row === undefined) return cannotTell("the schedule does not list " + tool.name + ".");
    rows.push(row);
  }
  const reads: { source: string; name: string; row: ScheduleSourceState; latest: Ended }[] = [];
  for (const [i, tool] of tools.entries()) {
    const latest = input.latest.get(tool.source);
    if (latest === undefined) return checking;
    if (!latest.ok) return cannotTell(latest.message);
    reads.push({ source: tool.source, name: tool.name, row: rows[i], latest });
  }
  const next = soonest(rows);
  const nextPart = next === null ? "" : "; next read " + whenPhrase(next, now, offset);

  const reading = reads.filter((read) => read.latest.running);
  if (reading.length > 0) return { tone: "accent", text: "Reading " + names(reading.map((read) => read.name)) + " now." };
  const answered = reads.find((read) => waited(read.latest));
  if (answered !== undefined) {
    const at = answered.row.nextRunAt;
    const when = at === null ? "at its next read" : whenPhrase(at, now, offset) === "due now" ? "now" : whenPhrase(at, now, offset);
    return { tone: "muted", text: "Zaki reads " + answered.name + " again " + when + "." };
  }
  const never = reads.filter((read) => read.latest.record === null);
  if (never.length > 0) {
    const first = soonest(never.map((read) => read.row));
    return { tone: "muted", text: "Zaki has not read " + names(never.map((read) => read.name)) + " yet" + (first === null ? "" : "; first read " + whenPhrase(first, now, offset)) + "." };
  }
  const behind = reads.filter((read) => read.row.catchingUp);
  if (behind.length > 0) return { tone: "accent", text: "Catching up on " + names(behind.map((read) => read.name)) + nextPart + "." };
  // Every record here has ended and none failed: a running, failed or timed-out one returned above.
  const read = reads.map((r) => r.name + (r.latest.record?.endedAt ? " " + ago(r.latest.record.endedAt, now, offset) : ""));
  // T-0171 (UI-12): a next read past by more than the grace is a stalled schedule, never "Up to date".
  if (next !== null && Date.parse(next) < now.getTime() - BEHIND_GRACE_MS) {
    return { tone: "warning", text: "Behind: read " + names(read) + "; the next read was due " + ago(next, now, offset) + "." };
  }
  return { tone: "success", text: "Up to date: read " + names(read) + nextPart + "." };
}

// ---- His tools as rows (UI-20, SRC-3, SRC-9, GTH-10, GTH-12, GTH-14, SCH-4) ----

/**
 * UI-28: " (Teams message 22, email 16, other 2)" after an item count: the kinds the record kept, largest first,
 * then other. Empty when the record has no counts or kept no kind, so the line reads as it did before counts.
 */
export function kindsPart(record: Pick<RunRecord, "kindCounts">): string {
  const counts = record.kindCounts;
  if (counts === undefined || counts.kinds.length === 0) return "";
  const parts = counts.kinds.map((entry) => entry.kind + " " + entry.count);
  if (counts.other > 0) parts.push(OTHER_KIND + " " + counts.other);
  return " (" + parts.join(", ") + ")";
}

/** UI-12, GTH-10: a tool's last read and how many items it brought (first run's tool line). */
export function lastReadLine(latest: LatestRun | undefined, now: Date): string {
  if (latest === undefined) return "Checking when it was last read...";
  if (!latest.ok) return latest.message;
  if (latest.running) return "Reading now.";
  const record = latest.record;
  if (record === null) return "Not read yet.";
  if (record.endedAt === null) return "The last read did not end properly.";
  const when = ago(record.endedAt, now);
  if (record.status === "failed") return "The last read failed " + when + ".";
  if (record.status === "timed_out") return "The last read took too long and stopped " + when + ".";
  return "Last read " + when + ": " + (record.notesValid === 0 ? "no new items" : plural(record.notesValid, "item") + kindsPart(record)) + ".";
}

/** SCH-10, SCH-4: a tool's place in the schedule, on his clock. */
export function scheduleLine(row: ScheduleSourceState | undefined, now: Date, offset: Offset): string {
  if (row === undefined) return "Not on the schedule yet.";
  const read = row.cursor === null ? "Nothing read yet." : "Read up to " + momentWords(row.cursor, now, offset) + ".";
  const next =
    row.held === "cannot-list"
      ? " No read is planned until Zaki can read it."
      : row.held === "waiting"
        ? " No read is planned until you answer Zaki's question."
        : row.nextRunAt === null
          ? " No next read is due."
          : " Next read " + whenPhrase(row.nextRunAt, now, offset) + ".";
  return read + next + (row.catchingUp ? " Catching up on older items." : "");
}

/** The dot beside a tool. */
export function toolTone(on: boolean, waiting: boolean, latest: LatestRun | undefined): DotTone {
  if (!on) return "muted";
  if (waiting) return "warning";
  if (latest === undefined || !latest.ok) return "muted";
  if (latest.running) return "accent";
  if (latest.record === null || waited(latest)) return "muted";
  return failing(latest) ? "danger" : "success";
}

export interface ToolRow {
  /** The connector's own server name. */
  key: string;
  letter: string;
  name: string;
  on: boolean;
  /** The one status line under the name. */
  line: string;
  tone: DotTone;
  /** The switch's request for this row's own server, or null when the row offers no switch. */
  switchRequest: SwitchRequest | null;
  switchLabel: string | null;
  /** The source Read now starts for this row, or null when it is not a switched-on tool Zaki can read. */
  source: Panel["source"] | null;
  /** What the row shows when it is opened, one sentence per line. */
  detail: string[];
  /** SRC-9: his answers for this server's tools only, each with the request that turns it the other way. */
  rulings: RulingRow[];
}

const items = (n: number) => (n === 0 ? "nothing new" : plural(n, "item"));

/** The collapsed row's line and the opened row's lines, for a switched-on tool Zaki can read. */
function readLines(panel: Panel, input: StatusInput, waiting: boolean, now: Date, offset: Offset): { line: string; detail: string[] } {
  const latest = input.latest.get(panel.source);
  const row = input.schedule !== null && input.schedule.ok ? input.schedule.sources.find((candidate) => candidate.source === panel.source) : undefined;
  const schedulePart = input.schedule !== null && input.schedule.ok ? [scheduleLine(row, now, offset)] : [];
  const pause = waiting ? ["Until you answer, Zaki won't read " + panel.name + " on its schedule. Read now still works."] : [];
  const out = (line: string, first: string[], extra: string[] = []) => ({ line: waiting ? "Paused: waiting for your OK above" : line, detail: [...pause, ...first, ...schedulePart, ...extra] });
  if (latest === undefined) return out("Checking...", ["Checking when it was last read..."]);
  if (!latest.ok) return out(withoutPaths(latest.message), [withoutPaths(latest.message)]);
  if (latest.running) return out("Reading now", ["Reading now."]);
  const record = latest.record;
  if (record === null) return out("Not read yet", ["Not read yet."]);
  const tried = "Last tried " + momentAfterVerb(record.endedAt ?? record.startedAt, now, offset) + ".";
  if (waited(latest)) return out("Waiting to read again after your answer", [tried]);
  if (failing(latest)) return out("Couldn't read · see above", [tried]);
  // Ended and succeeded or capped: a record of these always has its end time (the run record's own rule).
  const ended = record.endedAt ?? record.startedAt;
  const unusable = record.notesInvalid > 0 ? "; " + record.notesInvalid + " could not be used" : "";
  const extra = [
    ...(record.status === "capped" ? [cappedSentence(panel.name, record.cappedDates ?? [], now, offset) + "."] : []),
    ...skippedPagesLines(panel.name, skippedPagesOf(record)),
  ];
  const counted = items(record.notesValid) + kindsPart(record);
  return out("Read " + ago(ended, now, offset) + " · " + counted, ["Read " + momentAfterVerb(ended, now, offset) + ": " + counted + unusable + "."], extra);
}

/**
 * UI-20: his tools as rows, in connectorRows' order (the found ones, then any switched-on one the find did not
 * list), then a row for any server he has answered for that neither list holds, so every answer stays shown
 * (SRC-9). Each row's switch, Read now and answers are built from that row's own server.
 */
export function toolRows(input: StatusInput, now: Date, offset: Offset): ToolRow[] {
  const connectors = readable(input.list);
  if (connectors === null) return [];
  const panels = new Map(gatherPanels(input.list).map((panel) => [panel.key, panel]));
  const groups = new Map(rulingGroups(input.list).map((group) => [group.key, group.rows]));
  const asked = new Set(pausingAsks(input.list).map((ask) => ask.server));
  const refusedFound = new Map(
    (input.find !== null && input.find.ok && input.find.found.status === "valid" ? input.find.found.servers : []).flatMap((entry) =>
      entry.refused !== null ? [[entry.server, entry.refused.message] as const] : [],
    ),
  );
  const make = (key: string, on: boolean, switchRequest: SwitchRequest | null, switchLabel: string | null): ToolRow => {
    const name = connectorLabel(key);
    const base = { key, letter: name.charAt(0).toUpperCase(), name, on, switchRequest, switchLabel, rulings: groups.get(key) ?? [] };
    const refused = refusedFound.get(key);
    if (refused !== undefined) return { ...base, line: refused, tone: "muted", source: null, detail: [refused] };
    if (!on) return { ...base, line: "Off", tone: "muted", source: null, detail: ["Off. Switch it on to let Zaki read it."] };
    const panel = panels.get(key);
    if (panel === undefined || panel.kind === "refused") {
      const line = panel?.kind === "refused" ? panel.line : "Off";
      return { ...base, line, tone: "muted", source: null, detail: [line] };
    }
    const waiting = asked.has(key);
    const { line, detail } = readLines(panel, input, waiting, now, offset);
    return { ...base, line, tone: toolTone(true, waiting, input.latest.get(panel.source)), source: panel.source, detail };
  };
  const rows = connectorRows(input.list, input.find).map((row) => make(row.key, connectors.switchedOn.includes(row.key), row.request, row.label));
  const shown = new Set(rows.map((row) => row.key));
  for (const key of groups.keys()) if (!shown.has(key)) rows.push(make(key, false, null, null));
  return rows;
}

/** UI-20, Q5 ruling: Read all now starts each switched-on tool's own source once, in the file's order; none that is off. */
export function readAllSources(list: ConnectorsList | null): Panel["source"][] {
  return panelsOf(list).map((panel) => panel.source);
}

/** UI-20: what the page says beside Look for new tools: when Zaki last looked, and what went wrong with the last look. */
export function lookLines(find: FindStatus | null, now: Date, offset: Offset): string[] {
  if (find === null) return [];
  if (!find.ok) return [SETTINGS_INVALID_LINE];
  const lines: string[] = [];
  const kept = find.found;
  if (kept.status === "unreadable" && kept.message !== null) lines.push(withoutPaths(kept.message));
  else if (kept.status === "valid" && kept.foundAt !== null) lines.push("Zaki last looked for new tools " + ago(kept.foundAt, now, offset) + ".");
  const last = find.last;
  if (last !== null && (last.status === "failed" || last.status === "timed_out")) lines.push(lookFailureLine(last.status, last.reason));
  return lines;
}

export interface StatusTopModel {
  state: StateLine;
  about: string;
  cards: AttentionCard[];
  /** What the last Set up on this screen did, and that his edited files were kept; null before one. */
  afterSetup: string | null;
  rows: ToolRow[];
  readAll: Panel["source"][];
  look: string[];
  /** The input's notices, in order, without the nulls. */
  notices: string[];
}

/** UI-20: the status page's top half, every word of it. */
export function statusTopModel(input: StatusInput, now: Date, offset: Offset): StatusTopModel {
  const edited = editedSentence(input.setup);
  return {
    state: stateLine(input, now, offset),
    about: ABOUT_ZAKI,
    cards: attentionCards(input),
    afterSetup: input.setupRunLine === null ? null : withoutPaths(input.setupRunLine) + (edited === null ? "" : " " + edited),
    rows: toolRows(input, now, offset),
    readAll: readAllSources(input.list),
    // UI-19: the find's own failure and the other server text go through the same path scrub as every card line.
    look: [...(input.findError === undefined || input.findError === null ? [] : [withoutPaths(input.findError)]), ...lookLines(input.find, now, offset)],
    notices: (input.notices ?? []).flatMap((line) => (line === null ? [] : [withoutPaths(line)])),
  };
}

// ---- What each button sends (UI-20, SRC-9; agent control) ----

/** The page's sends: the view hands these in and only ever calls the presses built from them. */
export interface StatusSends {
  rule: (request: RuleRequest) => void;
  switchTool: (request: SwitchRequest) => void;
  read: (source: Panel["source"]) => void;
  readAll: (sources: Panel["source"][]) => void;
  setUp: () => void;
  checkAgain: () => void;
}
type FolderCard = Extract<AttentionCard, { kind: "folder" }>;
type AskAttention = Extract<AttentionCard, { kind: "ask" }>;
type FailingCard = Extract<AttentionCard, { kind: "failing" }>;
export type PressableCard =
  | (FolderCard & { press: () => void })
  | (AskAttention & { pressAllow: () => void; pressNever: () => void })
  | (FailingCard & { pressSwitchOff: () => void; pressTryAgain: () => void });
export type PressableRuling = RulingRow & { press: (() => void) | null };
export type PressableRow = Omit<ToolRow, "rulings"> & { rulings: PressableRuling[]; pressSwitch: (() => void) | null; pressRead: (() => void) | null };

/** Each card's buttons, built from that card's own value: its own folder action, ask or tool. */
export function cardPresses(cards: readonly AttentionCard[], sends: StatusSends): PressableCard[] {
  return cards.map((card): PressableCard => {
    if (card.kind === "folder") return { ...card, press: card.action.kind === "setup" ? () => sends.setUp() : () => sends.checkAgain() };
    if (card.kind === "ask") return { ...card, pressAllow: () => sends.rule(card.allow), pressNever: () => sends.rule(card.never) };
    return { ...card, pressSwitchOff: () => sends.switchTool(card.switchOff), pressTryAgain: () => sends.read(card.tryAgain) };
  });
}

/** Each row's switch, Read now and Change buttons, built from that row's own server, source and answers. */
export function rowPresses(rows: readonly ToolRow[], sends: StatusSends): PressableRow[] {
  return rows.map((row): PressableRow => {
    const { switchRequest, source } = row;
    return {
      ...row,
      rulings: row.rulings.map((ruling): PressableRuling => {
        const change = ruling.request;
        return { ...ruling, press: change === null ? null : () => sends.rule(change) };
      }),
      pressSwitch: switchRequest === null ? null : () => sends.switchTool(switchRequest),
      pressRead: source === null ? null : () => sends.read(source),
    };
  });
}

/** Read all now: every switched-on tool's own source, once each, in the model's order. */
export function readAllPress(sources: readonly Panel["source"][], sends: StatusSends): () => void {
  const all = [...sources];
  return () => sends.readAll(all);
}

// ---- UI-19: no path a person should not read ----

const COMPUTER_FILE = "a file on this computer";
const COMPUTER_FOLDER = "a folder on this computer";
const ZAKI_FILE = "a file in your Zaki folder";
const ZAKI_FOLDER = "a folder in your Zaki folder";
/** A quoted absolute path, spaces and all (a Node error quotes the path it failed on). */
const QUOTED_PATH = /(['"])(?:[A-Za-z]:[\\/]|\\\\|\/\/|~?\/|file:)[^'"]*\1/g;
/** A file address (file:///C:/..., file:///Users/..., file://server/share); its spaces are written %20. */
const FILE_URL = /\bfile:\/\/[^\s'"<>]*/gi;
/**
 * A Windows path: a drive (C:\ or C:/), a network share (\\server\share, //server/share) or a long path (\\?\C:\),
 * then the same slash throughout. A folder name before a slash may hold spaces, never at either end (Windows strips
 * them), and no comma or semicolon, so "C:\Users\Jo Smith\Zaki" is one path, "C:\a to \\b" is two and
 * "C:\a, then b\c" keeps its words; the last name stops at a space.
 */
const WINDOWS_PATH =
  /(?<![\w:\\/])(?:\\\\[?.]\\)?(?:[A-Za-z]:|\\\\[^\s\\/:*?"<>|]+|\/\/[^\s\\/:*?"<>|]+)([\\/])(?:[^\s\\/:*?"<>|,;]+(?: +[^\s\\/:*?"<>|,;]+)*\1)*[^\s'"()<>,;]*/g;
/** An absolute or home path; a slash after a letter, a digit or a colon (read/write, 1/2, https://) is not one. */
const POSIX_PATH = /(?<![\w./:~-])~?\/[A-Za-z0-9._~-]+(?:\/[^\s'"()<>,;]*)?/g;
/** A markdown file's name (UI-19 forbids them); a named state file such as state/connectors.json stays, as its message tells him which file to fix. */
const RELATIVE_FILE = /(?<![\w./\\-])[\w.-]+(?:\/[\w.-]+)*\.md(?:\.zaki-new)?\b/gi;
const RELATIVE_FOLDER = /(?<![\w./\\-])[\w.-]+(?:\/[\w.-]+){2,}\/?/g;
const RUN_FOLDER = /\d{8}T\d{6}Z-[0-9a-f]{8}/g;

/** The neutral phrase for an absolute path: a file when its last part has an extension, else a folder. */
function computerPlace(path: string): string {
  const last = path.split(/[\\/]/).filter((part) => part !== "").pop() ?? "";
  return /^[^.].*\.[A-Za-z0-9-]+$/.test(last) ? COMPUTER_FILE : COMPUTER_FOLDER;
}
/** Replaces a path match, keeping the sentence's own full stop or colon after it. */
const keepingStop = (phrase: (path: string) => string) => (match: string) => {
  const stop = /[.:]+$/.exec(match)?.[0] ?? "";
  return phrase(match.slice(0, match.length - stop.length)) + stop;
};

/**
 * UI-19, UI-18: a server message with every path-shaped part replaced by a neutral phrase ("a file on this
 * computer", "a file in your Zaki folder"), and the rest of it kept, so it still says what went wrong.
 */
export function withoutPaths(text: string): string {
  return text
    .replace(QUOTED_PATH, (match) => computerPlace(match.slice(1, -1)))
    .replace(FILE_URL, keepingStop(computerPlace))
    .replace(WINDOWS_PATH, keepingStop(computerPlace))
    .replace(POSIX_PATH, keepingStop(computerPlace))
    .replace(RELATIVE_FILE, ZAKI_FILE)
    .replace(RELATIVE_FOLDER, keepingStop(() => ZAKI_FOLDER))
    .replace(RUN_FOLDER, "one of Zaki's records");
}

export interface AskCardPress extends AskCard {
  pressAllow: () => void;
  pressNever: () => void;
}

/**
 * SRC-9: each card's two buttons. Each sends the request askCards built from that card's own ask (its full
 * tool name and the answer), and nothing else; the view passes these to onPress unchanged.
 */
export function askCardPresses(list: ConnectorsList | null, send: (request: RuleRequest) => void): AskCardPress[] {
  return askCards(list).map((card) => ({ ...card, pressAllow: () => send(card.allow), pressNever: () => send(card.never) }));
}

export interface BrainChecksAnswers {
  latestCompile: LatestCompileOutput | null;
  latestCompileError: string | null;
  health: BrainHealthOutput | null;
  healthError: string | null;
  duplicates: BrainPageReadOutput | null;
  duplicatesError: string | null;
  types: BrainTypesListOutput | null;
  lists: ReadonlyMap<string, BrainPagesListOutput>;
}
/** The brain half of the page: the head line, each check, the plain lines, and the pointer to That's wrong. */
export interface BrainChecks {
  head: string | null;
  checks: BrainCheck[];
  lines: string[];
  pointer: string;
}

/**
 * BRV-3: a possible-duplicates pair as one sentence. Two pages with the same title are told apart by what differs:
 * their kinds (by the kind's heading from the brain's kinds), or, within one kind, their page names in words.
 */
export function duplicateSentence(pair: readonly [CheckPage, CheckPage], kinds: ReadonlyMap<string, string>): string {
  const [a, b] = pair;
  const tail = " might be the same person or company.";
  const same = a.title.trim().toLowerCase() === b.title.trim().toLowerCase();
  const kind = (type: string) => kinds.get(type) ?? type.replace(/-/g, " ");
  if (same && a.type !== b.type) return "“" + a.title + "” in " + kind(a.type) + " and “" + b.title + "” in " + kind(b.type) + tail;
  if (same && a.name !== b.name) {
    const saved = (page: CheckPage) => "“" + page.name.replace(/\.md$/i, "").replace(/-/g, " ") + "”";
    return "Two pages in " + kind(a.type) + " are both called “" + a.title.trim() + "” (saved as " + saved(a) + " and " + saved(b) + ") and" + tail;
  }
  return "“" + a.title + "” and “" + b.title + "”" + tail;
}

/**
 * BT-5c/T-0146 (BRV-3, UI-20, UI-19): the brain checks, each a sentence whose button opens its pages by kind and
 * page name, from the server's answers; every line of server text goes through withoutPaths.
 */
export function brainChecksSections(answers: BrainChecksAnswers, now: Date, offset: Offset): BrainChecks {
  const { titles, count } = brainPagesSummary(answers.types, answers.lists);
  const health = answers.healthError === null && answers.health !== null && answers.health.ok ? answers.health.health : null;
  const kinds = new Map(answers.types !== null && answers.types.ok ? answers.types.types.map((type) => [type.id, type.heading] as const) : []);
  const found = answers.duplicatesError === null ? duplicateChecks(answers.duplicates, titles) : { checks: [], lines: [answers.duplicatesError] };
  // BRV-3: each pair says how its two pages differ (T-0160); the pair's pages are the check's own two.
  const duplicates = { ...found, checks: found.checks.map((check) => (check.pages.length === 2 ? { ...check, sentence: duplicateSentence([check.pages[0], check.pages[1]], kinds) } : check)) };
  const checks = [...invalidChecks(answers.latestCompile, titles), ...(health === null ? [] : healthChecks(health, titles)), ...duplicates.checks].map((check) => ({
    ...check,
    sentence: withoutPaths(check.sentence),
    pages: check.pages.map((target) => ({ ...target, title: withoutPaths(target.title) })),
  }));
  const waiting =
    (answers.latestCompile === null && answers.latestCompileError === null) ||
    (answers.health === null && answers.healthError === null) ||
    (answers.duplicates === null && answers.duplicatesError === null);
  const lines: string[] = [];
  if (waiting) lines.push("Checking your brain...");
  if (answers.healthError !== null) lines.push(answers.healthError);
  else if (answers.health !== null && !answers.health.ok) lines.push(brainRefusalLine(answers.health));
  else if (answers.health !== null && health === null) lines.push("Zaki has not checked your brain yet. It checks after each update.");
  if (health !== null && health.skipped > 0) lines.push(plural(health.skipped, "file", "files") + " in your brain could not be checked.");
  lines.push(...duplicates.lines);
  // While an answer is missing, the checking line is already there, so nothing is called clear. A last update that
  // could not be read leaves the invalid-pages check unrun: neither "clear" nor a check is said (rt1 S1).
  const compileRead = answers.latestCompile !== null && answers.latestCompile.ok;
  if (compileRead && health !== null && checks.length === 0 && lines.length === 0) lines.push("Nothing in your brain needs a look right now.");
  return { head: brainHeadLine(count, answers.health, now, offset), checks, lines: lines.map(withoutPaths), pointer: THATS_WRONG_POINTER };
}

/** The settings answer the screen holds (Paseo's useSettings), narrowed to what the summary reads. */
export type SettingsRead =
  | { status: "ready"; values: { gatherIntervalHours: number; models: { gather: string } } }
  | { status: "loading" }
  | { status: "error" | "invalid"; error: string };

/** The side column (UI-20): the schedule with the keep-running tip, and the settings summary. */
export interface SideModel {
  schedule: string;
  /** BT-5g/T-0208 (DRM-6): the last and next learning, from learning.latest-run. */
  learning: string;
  keepRunning: string;
  settings: { label: string; value: string }[];
  settingsLine: string | null;
}

/** SET-4: the Folder row when the folder check refused the folder or could not run; the folder card above says why. */
export const FOLDER_REFUSED_LINE = "Zaki could not check its folder. See the card at the top of this page, or Zaki settings.";

/**
 * SET-4, UI-19: the folder in use as people name it, never a path: "Zaki, in your home folder", "Brain, in Work",
 * "Zaki, on drive C".
 */
export function folderWords(folder: string): string {
  const parts = folder.split(/[\\/]/).filter((part) => part !== "");
  if (parts.length === 0) return "Checking your Zaki folder...";
  const name = parts[parts.length - 1];
  if (HOME_CHILD.test(folder)) return name + ", in your home folder";
  if (parts.length === 1) return name;
  const parent = parts[parts.length - 2];
  return /^[A-Za-z]:$/.test(parent) ? name + ", on drive " + parent[0].toUpperCase() : name + ", in " + parent;
}
/** A folder directly in a home folder: /Users/x/Name (macOS), /home/x/Name (Linux), C:\\Users\\x\\Name (Windows). */
const HOME_CHILD = /^(?:\/(?:Users|home)\/[^\\/]+|[A-Za-z]:[\\/]Users[\\/][^\\/]+)[\\/][^\\/]+[\\/]?$/i;

/** UI-20, SCH-4, SCH-6, SET-4: the side column, from the schedule, the settings and the folder in use. */
export function sideModel(
  schedule: { answer: ScheduleStateOutput | null; error: string | null },
  settings: SettingsRead,
  setup: SetupState,
  now: Date,
  offset: Offset,
  learningAnswer: LearningRead = { answer: null, error: null },
): SideModel {
  const learning = learningLine(learningAnswer, now, offset);
  const every = settings.status === "ready" ? "Reads every " + (settings.values.gatherIntervalHours === 1 ? "hour." : settings.values.gatherIntervalHours + " hours.") : null;
  // SCH-4: the one next-read sentence Today shows too (nextReadLine), so the two screens cannot disagree.
  const next = nextReadLine(schedule, now, offset);
  const scheduleLine = every === null && next === null ? "Checking the schedule..." : [every, next].filter((part) => part !== null).join(" ");
  // SET-4: the folder IN USE (setup's check), never the setting; a refused or failed check is not "checking" (rt1 S2).
  const folder =
    setup.status !== null ? (setup.status.state === "ok" ? folderWords(setup.status.folder) : FOLDER_REFUSED_LINE) : setup.error !== null ? FOLDER_REFUSED_LINE : folderWords("");
  const rows = [{ label: "Folder", value: folder }];
  if (settings.status !== "ready") {
    return { schedule: scheduleLine, learning, keepRunning: KEEP_RUNNING_LINE, settings: rows, settingsLine: settings.status === "loading" ? "Loading settings..." : afterPrefix("The settings could not be read: ", settings.error) };
  }
  const model = MODEL_CHOICES.find((choice) => choice.id === settings.values.models.gather);
  rows.push({ label: "Reading", value: model ? model.label : "a model Zaki does not list" });
  return { schedule: scheduleLine, learning, keepRunning: KEEP_RUNNING_LINE, settings: rows, settingsLine: null };
}

// ---- BT-5g/T-0208 (DRM-6, DRM-1): the learning line and Learn now's answer, in plain words. ----

/** The status page's read of learning.latest-run: its answer, or why it could not be read. */
export interface LearningRead {
  answer: LatestLearningOutput | null;
  error: string | null;
}

const LEARNING_UNREAD = "Zaki could not check when it last learned.";
const LEARN_NOW_GENERIC = "Zaki could not start learning just now.";

/**
 * DRM-6: the last and the next learning, "like a gather": the last from the newest learning record, the next from the
 * server's own next time (null: Learn from my work is off; already past: tonight's time came).
 * No text the server sent is printed.
 */
export function learningLine(read: LearningRead, now: Date, offset: Offset): string {
  if (read.error !== null) return LEARNING_UNREAD;
  if (read.answer === null) return "Checking when Zaki last learned...";
  if (!read.answer.ok) return LEARNING_UNREAD;
  const { record, running, nextAt } = read.answer;
  let last: string;
  if (running) last = "Zaki is learning from your work now.";
  else if (record === null) last = "Zaki has not learned from your work yet.";
  else if (record.status === "succeeded" && record.endedAt !== null) last = "Zaki last learned from your work " + momentAfterVerb(record.endedAt, now, offset) + ".";
  else if (record.endedAt !== null) last = "Zaki's last try to learn from your work did not finish (" + momentWords(record.endedAt, now, offset) + ").";
  else last = "Zaki's last try to learn from your work did not finish.";
  let next: string;
  if (nextAt === null) next = "Learning is off: switch on Learn from my work in Zaki settings.";
  // rt1 S3: a time already past means tonight's time has come, or that a night was skipped without being saved; one
  // sentence is true of both.
  else if (Date.parse(nextAt) <= now.getTime()) next = "Zaki learns each night " + atClock(nextAt, offset) + " or later, once you are not working.";
  else next = "Zaki learns next " + whenPhrase(nextAt, now, offset) + ", once you are not working.";
  return last + " " + next;
}

/** R3 (T-0208 plan): Learn now's answer as a fixed sentence, chosen by equality on the runner's own refusals. */
export function learnNowLine(answer: StartLearningOutput | null): string {
  if (answer === null) return LEARN_NOW_GENERIC;
  if (answer.ok) return "Zaki started learning from your work.";
  if (answer.message === LEARNING_OFF) return "Learning is off: switch on Learn from my work in Zaki settings first.";
  if (answer.message === ALREADY_LEARNING) return "Zaki is already learning from your work.";
  if (answer.message === NOTHING_TO_LEARN) return "Nothing new to learn from since Zaki last learned.";
  return LEARN_NOW_GENERIC;
}
