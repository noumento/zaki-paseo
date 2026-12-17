// BT-5c/T-0139 (UI-14, UI-2, UI-18, US-UI-6 (PRD)): what first run says, and which view the screen shows.
// Plain functions, so tests reach them. The server answers the step (first-run.step); the client only adds
// step 5 ("Your Today is ready"), shown when this visit saw an earlier step and the server now says done.
// A refusal never shows a step or step 5: the screen shows the tabs with the refusal's sentence above them,
// because first run is not a guard and an established user must keep his screen (orchestrator's ruling, Q3).
// The counts are the brain's own lists' lengths and Today's reconciled suggestions count, never a count of
// their own. Never "two weeks": a first read looks back a month (SCH-9; dated UI-14 note).
// BT-5c/T-0148 (UI-26, UI-19): each step is one model (firstRunModel): a five-part progress bar, a heading, one
// sentence and one primary button, with steps 2 and 3 drawn from the status page's own model (statusTopModel).
// The screen holds a step the server has moved past until he presses that step's button (orchestrator's ruling
// Q1): the server's answer is unchanged, the button stays disabled until the server has moved on, Set up is never
// held, and a new visit shows the server's step.
import type { BrainPagesListOutput } from "../shared/brain-rpc";
import type { LatestCompileOutput } from "../shared/compile-rpc";
import type { FirstRunStep, FirstRunStepOutput } from "../shared/first-run-rpc";
import type { TodayReadOutput } from "../shared/today-rpc";
import type { FindStatus } from "./connectors-labels";
import { UNREACHABLE_LINE } from "./failure-lines";
import { type LatestRun, type StartGather, startResultLine } from "./run-labels";
import { type AttentionCard, readAllSources, type StatusInput, statusTopModel, type ToolRow, withoutPaths } from "./status-labels";
import type { DotTone } from "./ui/look";
import { plural } from "./ui/plural";
import type { Offset } from "./ui/time";

export const FIRST_RUN_TOTAL = 5;
/** Step 1: what Zaki does, in three lines (a bold lead and the rest), and that it reads only and keeps everything on his computer. */
export const INTRO_ITEMS: readonly { lead: string; rest: string }[] = [
  { lead: "Reads", rest: " your work tools through your Claude account." },
  { lead: "Remembers", rest: " the people, companies and work in them, in pages you can read and correct." },
  { lead: "Tells you what needs you", rest: " each day, and keeps your Today short." },
];
export const INTRO_NOTE = "Everything Zaki keeps stays in the Zaki folder on this computer. It only reads your tools: it never sends, changes or deletes anything in them.";
/** UI-26: each step's heading, one plain sentence (null where the step's own lines say it) and primary button. */
export const STEP_WORDS = {
  "set-up": { heading: "Zaki keeps track of your work, so you don't have to.", sentence: null, primary: "Get started" },
  tools: {
    heading: "Which tools should Zaki read?",
    sentence: "These are the tools connected to your Claude account. Switch on the ones Zaki may read; you can change this any time.",
    primary: "Start reading",
  },
  reading: {
    heading: "Zaki is reading your last month",
    sentence: "Zaki reads each tool you switched on, starting with the last month, and keeps reading while Paseo is on.",
    primary: "Continue",
  },
  kinds: {
    heading: "Which kinds of page should Zaki keep?",
    sentence: "Besides people and companies, Zaki can keep a page for each kind of thing your work is about. Keep the ones that fit.",
    primary: "Done",
  },
  ready: { heading: "Your Today is ready", sentence: "Zaki has read your tools and found what may need you. Sort its suggestions one at a time.", primary: "Sort suggestions" },
} as const;
/**
 * BT-5d/T-0178 (UI-14): step 5 until the latest brain update has succeeded. "Your Today is ready" is itself the
 * claim, so the heading changes too, and the button opens Today, because there is nothing to sort yet.
 */
export const STILL_READING_WORDS = {
  heading: "Zaki is still reading",
  sentence: "Zaki is still reading your tools. Its suggestions will appear on Today after its first brain update.",
  primary: "Go to Today",
} as const;
export const SETTING_UP_LABEL = "Setting up...";
export const COUNTING_LINE = "Counting what Zaki has found so far...";
/**
 * Step 4's words for the suggestions panel (ONB-8 cards with Keep and Skip). The step draws its own heading, so
 * the panel's heading is empty and its intro is the step's sentence (orchestrator's ruling Q2 on T-0148).
 */
export const KINDS_WORDS = {
  heading: "",
  intro: STEP_WORDS.kinds.sentence,
  start: "Suggest kinds of page",
};
/** Step 4's way out for this visit only (no stored flag): the next visit lands on step 4 again. */
export const NOT_NOW_LABEL = "Not now";

export type FirstRunScreenStep = Exclude<FirstRunStep, "done"> | "ready";
const ORDER: readonly FirstRunScreenStep[] = ["set-up", "tools", "reading", "kinds", "ready"];
const place = (step: FirstRunScreenStep | "done") => ORDER.indexOf(step === "done" ? "ready" : step);

export function stepLine(step: FirstRunScreenStep): string {
  return "Step " + (ORDER.indexOf(step) + 1) + " of " + FIRST_RUN_TOTAL;
}

/** UI-26: how many of the progress bar's five parts are filled: the step's own number. */
export function progressFilled(step: FirstRunScreenStep): number {
  return ORDER.indexOf(step) + 1;
}

/**
 * A count with the right noun (UI-18). For people and companies the one form is written whole ("1 person"):
 * ONB-5's scan refuses a client file holding a default type's id as a quoted word, and these are nouns, not ids.
 */
function countOf(count: number, one: string, many: string): string {
  return count === 1 ? one : count + " " + many;
}

/** Step 3's running counts: people and companies are the brain's own lists' lengths; things that may need him are Today's suggestions count. */
export function countsLine(people: BrainPagesListOutput | null, companies: BrainPagesListOutput | null, today: TodayReadOutput | null): string {
  if (people === null || companies === null || today === null || !people.ok || !companies.ok || !today.ok) return COUNTING_LINE;
  return (
    "So far Zaki has found " +
    countOf(people.pages.length, "1 person", "people") +
    ", " +
    countOf(companies.pages.length, "1 company", "companies") +
    " and " +
    plural(today.suggestions.count, "thing that may need you", "things that may need you") +
    "."
  );
}

type ServerStep = Exclude<FirstRunStep, "done">;

export interface FirstRunLatch {
  /** This visit saw a step before done. */
  readonly sawUnfinished: boolean;
  /** First run has ended for this visit (done with nothing earlier seen, Sort suggestions, or Not now). */
  readonly ended: boolean;
  /** The step on screen, held while the server has moved past it and he has not pressed its button; null before the first answer or after a press that reached done. */
  readonly shown: ServerStep | null;
}
export const FIRST_LATCH: FirstRunLatch = { sawUnfinished: false, ended: false, shown: null };

export type FirstRunShows =
  | { kind: "loading" }
  | { kind: "step"; step: ServerStep; ahead: boolean }
  | { kind: "ready" }
  | { kind: "tabs"; line: string | null };

/** The held step, when the screen holds one: never Set up, whose button is itself the action. */
function held(latch: FirstRunLatch): ServerStep | null {
  return latch.shown !== null && latch.shown !== "set-up" ? latch.shown : null;
}

/**
 * What an answer teaches the visit: an unfinished step is remembered, and the step on screen is held while the
 * server has moved past it; done with nothing earlier seen ends first run; a refusal teaches nothing.
 */
export function nextLatch(latch: FirstRunLatch, answer: FirstRunStepOutput): FirstRunLatch {
  if (!answer.ok || latch.ended) return latch;
  if (answer.step === "done") return latch.sawUnfinished ? latch : { sawUnfinished: false, ended: true, shown: null };
  const keep = held(latch);
  return { sawUnfinished: true, ended: false, shown: keep !== null && place(answer.step) > place(keep) ? keep : answer.step };
}

/** He pressed the held step's button: the screen shows the server's step now (step 5 once the server says done). */
export function releaseStep(latch: FirstRunLatch, answer: FirstRunStepOutput | null): FirstRunLatch {
  if (answer === null || !answer.ok) return latch;
  return { ...latch, shown: answer.step === "done" ? null : answer.step };
}

/** Sort suggestions or Not now: first run ends for this visit; the next visit asks the server again. */
export function endFirstRun(latch: FirstRunLatch): FirstRunLatch {
  return { ...latch, ended: true };
}

/** Which view the screen shows. A failed call or a refusal shows the tabs with its sentence, never a step or step 5. */
export function firstRunShows(answer: FirstRunStepOutput | null, error: string | null, latch: FirstRunLatch): FirstRunShows {
  if (error !== null) return { kind: "tabs", line: error };
  if (answer === null) return latch.ended ? { kind: "tabs", line: null } : { kind: "loading" };
  if (!answer.ok) return { kind: "tabs", line: answer.message };
  if (latch.ended) return { kind: "tabs", line: null };
  const keep = held(latch);
  if (answer.step === "done") {
    if (!latch.sawUnfinished) return { kind: "tabs", line: null };
    return keep !== null ? { kind: "step", step: keep, ahead: true } : { kind: "ready" };
  }
  if (keep !== null && place(answer.step) > place(keep)) return { kind: "step", step: keep, ahead: true };
  return { kind: "step", step: answer.step, ahead: false };
}

/**
 * What a step's primary button does: Get started runs Set up (it writes his folder), Sort suggestions opens Sort
 * mode, and every held step's button lets the server's step show (orchestrator's ruling on T-0148 rt1 S1).
 */
export type PrimaryAction = "set-up" | "start-reading" | "release" | "sort" | "today";
export function primaryAction(step: FirstRunScreenStep, updated: boolean): PrimaryAction {
  if (step === "set-up") return "set-up";
  // BT-5d/T-0178: Start reading starts the reads, then lets the server's step show.
  if (step === "tools") return "start-reading";
  // BT-5d/T-0178: before a brain update has succeeded there is nothing to sort, so step 5 opens Today.
  if (step === "ready") return updated ? "sort" : "today";
  return "release";
}

/**
 * BT-5d/T-0178 (UI-14): whether the latest brain update has succeeded and none is going, read back from
 * compile.latest-run. Anything else (no answer, a refusal, no update yet, one going, failed or timed out) is no.
 */
export function brainUpdated(compile: LatestCompileOutput | null): boolean {
  return compile !== null && compile.ok && !compile.running && compile.record !== null && compile.record.status === "succeeded";
}

/** What the automatic look on step 2 is decided from. */
export interface AutoLookInput {
  step: FirstRunScreenStep;
  /** The find status the screen holds. */
  find: FindStatus | null;
  /** That answer arrived after step 2 came on screen. */
  fresh: boolean;
  /** A start of a look from this screen has not answered yet. */
  pending: boolean;
  /** The automatic look has already been started once in this app. */
  fired: boolean;
}

/**
 * BT-5d/T-0178 (UI-14, SRC-3): step 2 looks for his tools by itself, at most once: only on step 2, on a fresh
 * answer that says no look is going, none was kept for this folder and none has been made in this plugin
 * process (the server keeps `last` from the moment a look's session is created, failed ones included).
 */
export function autoLookDue(input: AutoLookInput): boolean {
  const find = input.find;
  if (input.step !== "tools" || !input.fresh || input.pending || input.fired) return false;
  return find !== null && find.ok && !find.running && find.last === null && find.found.status === "none";
}

/**
 * BT-5d/T-0178 rt1 S1: the automatic look's one start. When it is due, `latch` is marked fired BEFORE the caller
 * starts the look, and never cleared, so no later answer (a start refused before any session existed leaves the
 * server's `last` empty) can start another.
 */
export function takeAutoLook(latch: { fired: boolean }, input: Omit<AutoLookInput, "fired">): boolean {
  if (!autoLookDue({ ...input, fired: latch.fired })) return false;
  latch.fired = true;
  return true;
}

/**
 * BT-5d/T-0178 rt1 S1, N2: a find-status answer is fresh when the request it answered was sent at or after the one
 * step 2 sent when it came on screen. Request numbers only grow, and only the newest request's answer lands.
 */
export function freshAfter(asked: number | null, answered: number | null): boolean {
  return asked !== null && answered !== null && answered >= asked;
}

/** BT-5d/T-0178 (UI-14): Start reading's tools: each switched-on tool once, none that is off, none whose read is already going. */
export function readingSources(list: StatusInput["list"], latest: ReadonlyMap<string, LatestRun>): ReturnType<typeof readAllSources> {
  return readAllSources(list).filter((source) => {
    const answer = latest.get(source);
    return !(answer !== undefined && answer.ok && answer.running);
  });
}

/**
 * BT-5d/T-0178 (UI-14): starts each tool's read with `start` (the Read now call), one after another, and answers
 * one line for what was said: each refusal's own line, the unreachable line for a call that failed, or null.
 */
export async function startEach<S extends string>(sources: readonly S[], start: (source: S) => Promise<StartGather>, name: (source: S) => string): Promise<string | null> {
  const lines: string[] = [];
  for (const source of sources) {
    const line = await start(source).then(
      (answer) => startResultLine(name(source), answer),
      () => UNREACHABLE_LINE,
    );
    if (line !== null) lines.push(line);
  }
  return lines.length > 0 ? lines.join(" ") : null;
}

/** Step 3's line for one switched-on tool: its dot, its name and the status page's own row line. */
export interface ToolLine {
  key: string;
  name: string;
  tone: DotTone;
  line: string;
}

export interface FirstRunModel {
  step: FirstRunScreenStep;
  /** The progress bar: filled parts of FIRST_RUN_TOTAL, and its words for a screen reader ("Step 2 of 5"). */
  filled: number;
  progressLabel: string;
  heading: string;
  sentence: string | null;
  primary: { label: string; enabled: boolean };
  /** What the primary button does (primaryAction). */
  action: PrimaryAction;
  /** Step 1 only: the three lines and the note. */
  intro: readonly { lead: string; rest: string }[];
  note: string | null;
  /** Step 1 only: what the last Set up did, without paths. */
  afterSetup: string | null;
  /** Step 2: his tools as the status page's rows. */
  rows: ToolRow[];
  /** Step 2: what the page says beside Look for new tools. */
  look: string[];
  /** Step 3: one line per switched-on tool. */
  tools: ToolLine[];
  /** Step 3: each open ask and each failing tool as the status page's card; never the folder card. */
  cards: AttentionCard[];
  /** Steps 2 and 3: other server text (the connectors lines, the last call's result), without paths. */
  notices: string[];
  /** Each readable tool's name by its source id, for the line Try again shows. */
  names: Record<string, string>;
}

export interface FirstRunModelInput {
  shows: Extract<FirstRunShows, { kind: "step" } | { kind: "ready" }>;
  /** The status page's input, built from what first run holds (no schedule). */
  status: StatusInput;
  /** BT-5d/T-0178: compile.latest-run's newest answer, null before one or when the call failed. */
  compile: LatestCompileOutput | null;
}

/** UI-26, UI-19: every word of one first-run step. */
export function firstRunModel(input: FirstRunModelInput, now: Date, offset: Offset): FirstRunModel {
  const step: FirstRunScreenStep = input.shows.kind === "ready" ? "ready" : input.shows.step;
  const ahead = input.shows.kind === "step" && input.shows.ahead;
  const updated = brainUpdated(input.compile);
  // BT-5d/T-0178 (UI-14): step 5 claims a find only once the latest brain update has succeeded.
  const words = step === "ready" && !updated ? STILL_READING_WORDS : STEP_WORDS[step];
  const action = primaryAction(step, updated);
  const top = statusTopModel(input.status, now, offset);
  const primary =
    step === "set-up"
      ? input.status.setupRunning
        ? { label: SETTING_UP_LABEL, enabled: false }
        : { label: words.primary, enabled: true }
      : { label: words.primary, enabled: step === "ready" || ahead };
  const setUpLine = input.status.setupRunLine;
  return {
    step,
    filled: progressFilled(step),
    progressLabel: stepLine(step),
    heading: words.heading,
    sentence: words.sentence,
    primary,
    action,
    intro: step === "set-up" ? INTRO_ITEMS : [],
    note: step === "set-up" ? INTRO_NOTE : null,
    afterSetup: step === "set-up" && setUpLine !== null ? withoutPaths(setUpLine) : null,
    rows: step === "tools" ? top.rows : [],
    look: step === "tools" ? top.look : [],
    tools: step === "reading" ? top.rows.filter((row) => row.on).map((row) => ({ key: row.key, name: row.name, tone: row.tone, line: row.line })) : [],
    // The folder is first run's own step 1 (and the status page's card); here only what a read needs from him.
    cards: step === "reading" ? top.cards.filter((card) => card.kind !== "folder") : [],
    notices: step === "tools" || step === "reading" ? top.notices : [],
    names: Object.fromEntries(top.rows.flatMap((row) => (row.source === null ? [] : [[row.source, row.name]]))),
  };
}

/** A tool's name by its source id, never by its server name; the source id itself when no row names it. */
export function sourceName(model: FirstRunModel, source: string): string {
  return model.names[source] ?? source;
}
