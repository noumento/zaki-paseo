// BT-5c/T-0139 (UI-14, UI-2, UI-18) and BT-5c/T-0148 (UI-26, UI-19, SRC-9, ONB-8): what first run shows and says.
// Pure functions; the screen is walked in the app. Step 3's fixture puts the ask, the read and the switch on
// DIFFERENT tools, so a line or a card built from a neighbour's value fails. Times are read under a fixed offset.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { brainPagesListRpc, type BrainPagesListOutput } from "../shared/brain-rpc";
import type { CompileRecord, LatestCompileOutput } from "../shared/compile-rpc";
import type { ConnectorAsk } from "../shared/connectors";
import { FIRST_RUN_REFUSALS, type FirstRunStepOutput } from "../shared/first-run-rpc";
import type { RunRecord } from "../shared/gather";
import { COUNTED_TYPES, DEFAULT_TYPE_HEADINGS } from "../shared/ontology";
import { todayReadRpc, type TodayReadOutput, TODAY_REFUSALS } from "../shared/today-rpc";
import type { ConnectorsList, FindStatus } from "./connectors-labels";
import { UNREACHABLE_LINE } from "./failure-lines";
import {
  type AutoLookInput,
  autoLookDue,
  brainUpdated,
  COUNTING_LINE,
  countsLine,
  endFirstRun,
  FIRST_LATCH,
  FIRST_RUN_TOTAL,
  type FirstRunLatch,
  firstRunModel,
  type FirstRunModel,
  type FirstRunScreenStep,
  firstRunShows,
  freshAfter,
  INTRO_ITEMS,
  INTRO_NOTE,
  KINDS_WORDS,
  nextLatch,
  NOT_NOW_LABEL,
  primaryAction,
  progressFilled,
  readingSources,
  releaseStep,
  SETTING_UP_LABEL,
  sourceName,
  startEach,
  STEP_WORDS,
  stepLine,
  STILL_READING_WORDS,
  takeAutoLook,
} from "./first-run-labels";
import { type LatestRun, type StartGather, startResultLine } from "./run-labels";
import { pipelineWords, type StatusInput } from "./status-labels";

const HERE = dirname(fileURLToPath(import.meta.url));
const UNREACHABLE = "Could not reach the Zaki plugin: timed out";
const FOLDER_REFUSED: FirstRunStepOutput = { ok: false, reason: "folder", message: "The Zaki folder setting is not an absolute path." };
const READS_REFUSED: FirstRunStepOutput = { ok: false, reason: "reads-unreadable", message: FIRST_RUN_REFUSALS["reads-unreadable"] };
const at = (step: "set-up" | "tools" | "reading" | "kinds" | "done"): FirstRunStepOutput => ({ ok: true, step });
const SAW: FirstRunLatch = { sawUnfinished: true, ended: false, shown: "kinds" };
const ENDED: FirstRunLatch = { sawUnfinished: false, ended: true, shown: null };
const SAW_ENDED: FirstRunLatch = { sawUnfinished: true, ended: true, shown: "kinds" };
const showing = (shown: "set-up" | "tools" | "reading" | "kinds" | null): FirstRunLatch => ({ sawUnfinished: shown !== null, ended: false, shown });

/** A visit that saw an earlier step and released it at done: step 5 shows. */
const RELEASED: FirstRunLatch = { sawUnfinished: true, ended: false, shown: null };

describe("firstRunShows (UI-14, UI-26)", () => {
  it("firstRunShows answers each server answer and latch with its own view, and a refusal with the tabs and its sentence", () => {
    const rows: [string, FirstRunStepOutput | null, string | null, FirstRunLatch][] = [
      ["no answer yet", null, null, FIRST_LATCH],
      ["no answer yet after first run ended", null, null, ENDED],
      ["the call failed", at("kinds"), UNREACHABLE, SAW],
      ["the folder check refused", FOLDER_REFUSED, null, SAW],
      ["a fact could not be read", READS_REFUSED, null, FIRST_LATCH],
      ["set up", at("set-up"), null, showing("set-up")],
      ["tools", at("tools"), null, showing("tools")],
      ["reading", at("reading"), null, showing("reading")],
      ["kinds", at("kinds"), null, showing("kinds")],
      ["done after an earlier step was released", at("done"), null, RELEASED],
      ["done with no earlier step", at("done"), null, FIRST_LATCH],
      ["kinds after Not now", at("kinds"), null, ENDED],
      ["done after Sort suggestions", at("done"), null, SAW_ENDED],
    ];
    expect(rows.map(([name, answer, error, latch]) => [name, firstRunShows(answer, error, latch)])).toEqual([
      ["no answer yet", { kind: "loading" }],
      ["no answer yet after first run ended", { kind: "tabs", line: null }],
      ["the call failed", { kind: "tabs", line: UNREACHABLE }],
      ["the folder check refused", { kind: "tabs", line: "The Zaki folder setting is not an absolute path." }],
      ["a fact could not be read", { kind: "tabs", line: FIRST_RUN_REFUSALS["reads-unreadable"] }],
      ["set up", { kind: "step", step: "set-up", ahead: false }],
      ["tools", { kind: "step", step: "tools", ahead: false }],
      ["reading", { kind: "step", step: "reading", ahead: false }],
      ["kinds", { kind: "step", step: "kinds", ahead: false }],
      ["done after an earlier step was released", { kind: "ready" }],
      ["done with no earlier step", { kind: "tabs", line: null }],
      ["kinds after Not now", { kind: "tabs", line: null }],
      ["done after Sort suggestions", { kind: "tabs", line: null }],
    ]);
  });

  it("nextLatch remembers the step on screen, ends first run on done with nothing earlier seen, and ignores refusals", () => {
    expect([
      nextLatch(FIRST_LATCH, at("set-up")),
      nextLatch(FIRST_LATCH, at("kinds")),
      nextLatch(FIRST_LATCH, at("done")),
      nextLatch(RELEASED, at("done")),
      nextLatch(ENDED, at("kinds")),
      nextLatch(FIRST_LATCH, READS_REFUSED),
      nextLatch(SAW, FOLDER_REFUSED),
    ]).toEqual([showing("set-up"), showing("kinds"), ENDED, RELEASED, ENDED, FIRST_LATCH, SAW]);
  });

  it("endFirstRun ends first run for this visit on Sort suggestions or Not now, and keeps what the visit saw", () => {
    expect([endFirstRun(FIRST_LATCH), endFirstRun(SAW), firstRunShows(at("kinds"), null, endFirstRun(SAW))]).toEqual([ENDED, SAW_ENDED, { kind: "tabs", line: null }]);
  });
});

/** The view after one more answer, as the screen computes it: the latch learns the answer, then the view is read from both. */
function after(latch: FirstRunLatch, answer: FirstRunStepOutput): [FirstRunLatch, ReturnType<typeof firstRunShows>] {
  const next = nextLatch(latch, answer);
  return [next, firstRunShows(answer, null, next)];
}

describe("the hold (UI-26, orchestrator's ruling Q1 on T-0148)", () => {
  it("a step the server has moved past stays on screen with its button pressable until he presses it", () => {
    expect([
      after(showing("tools"), at("reading"))[1],
      after(showing("tools"), at("kinds"))[1],
      after(showing("reading"), at("kinds"))[1],
      after(showing("kinds"), at("done"))[1],
    ]).toEqual([
      { kind: "step", step: "tools", ahead: true },
      { kind: "step", step: "tools", ahead: true },
      { kind: "step", step: "reading", ahead: true },
      { kind: "step", step: "kinds", ahead: true },
    ]);
  });

  it("his press shows the server's step, step 5 once the server says done", () => {
    const [held] = after(showing("tools"), at("kinds"));
    const [doneHeld] = after(showing("kinds"), at("done"));
    expect([
      firstRunShows(at("kinds"), null, releaseStep(held, at("kinds"))),
      firstRunShows(at("done"), null, releaseStep(doneHeld, at("done"))),
      after(releaseStep(doneHeld, at("done")), at("done"))[1],
    ]).toEqual([{ kind: "step", step: "kinds", ahead: false }, { kind: "ready" }, { kind: "ready" }]);
  });

  it("an earlier step from the server shows at once, Set up is never held, and a new visit shows the server's step", () => {
    expect([
      after(showing("reading"), at("tools"))[1],
      after(showing("set-up"), at("tools"))[1],
      after(showing("set-up"), at("done"))[1],
      after(FIRST_LATCH, at("reading"))[1],
      after(showing("tools"), at("tools"))[1],
    ]).toEqual([
      { kind: "step", step: "tools", ahead: false },
      { kind: "step", step: "tools", ahead: false },
      { kind: "ready" },
      { kind: "step", step: "reading", ahead: false },
      { kind: "step", step: "tools", ahead: false },
    ]);
  });
});

const pages = (type: string, count: number, others = 0): BrainPagesListOutput =>
  brainPagesListRpc.output.parse({
    ok: true,
    type,
    pages: Array.from({ length: count }, (_, i) => ({ name: type + "-" + i + ".md", title: type + " " + i, firstSummaryLine: "A line." })),
    others,
  });
const today = (suggestions: number, needsYou = 0): TodayReadOutput => {
  const ids = (n: number, from: number) => Array.from({ length: n }, (_, i) => "t-" + (from + i).toString(16).padStart(12, "0"));
  return todayReadRpc.output.parse({
    ok: true,
    today: "2026-12-06",
    needsYou: {
      count: needsYou,
      rows: ids(needsYou, 100).map((taskId) => ({ kind: "todo", taskId, title: "A task", why: null, source: "Notion", created: "2026-12-06T10:00:00.000Z", due: "2026-12-06" })),
    },
    zakiOnIt: { count: 0, rows: [] },
    readyToReview: { count: 0, rows: [] },
    suggestions: { count: suggestions, ids: ids(suggestions, 1), sources: [] },
    doneToday: { count: 0, ids: [] },
    comingBack: { count: 0, ids: [] },
    asks: { status: "valid", message: null },
    taskStates: [],
  });
};

describe("countsLine (UI-14 step 3, UI-18)", () => {
  it("countsLine counts the brain's own lists and Today's suggestions, never the entries a list only counts", () => {
    expect([
      countsLine(pages("person", 3), pages("company", 2), today(4, 7)),
      countsLine(pages("person", 1, 5), pages("company", 1, 9), today(1)),
      countsLine(pages("person", 0), pages("company", 0), today(0, 2)),
    ]).toEqual([
      "So far Zaki has found 3 people, 2 companies and 4 things that may need you.",
      "So far Zaki has found 1 person, 1 company and 1 thing that may need you.",
      "So far Zaki has found 0 people, 0 companies and 0 things that may need you.",
    ]);
  });

  it("first run counts the default types whose headings are People and Companies", () => {
    expect([DEFAULT_TYPE_HEADINGS[COUNTED_TYPES.people], DEFAULT_TYPE_HEADINGS[COUNTED_TYPES.companies]]).toEqual(["People", "Companies"]);
  });

  it("countsLine says it is still counting, never a number, while any list is missing or refused", () => {
    const refusedPages: BrainPagesListOutput = { ok: false, reason: "unknown-type" };
    const refusedToday: TodayReadOutput = { ok: false, reason: "inconsistent", message: TODAY_REFUSALS.inconsistent };
    expect([
      countsLine(null, pages("company", 1), today(1)),
      countsLine(pages("person", 1), null, today(1)),
      countsLine(pages("person", 1), pages("company", 1), null),
      countsLine(refusedPages, pages("company", 1), today(1)),
      countsLine(pages("person", 1), refusedPages, today(1)),
      countsLine(pages("person", 1), pages("company", 1), refusedToday),
    ]).toEqual(Array(6).fill(COUNTING_LINE));
  });
});

describe("first run's words (UI-14, UI-2, UI-26)", () => {
  it("first run's words are pinned by equality", () => {
    expect({ INTRO_ITEMS, INTRO_NOTE, SETTING_UP_LABEL, COUNTING_LINE, KINDS_WORDS, NOT_NOW_LABEL }).toEqual({
      INTRO_ITEMS: [
        { lead: "Reads", rest: " your work tools through your Claude account." },
        { lead: "Remembers", rest: " the people, companies and work in them, in pages you can read and correct." },
        { lead: "Tells you what needs you", rest: " each day, and keeps your Today short." },
      ],
      INTRO_NOTE: "Everything Zaki keeps stays in the Zaki folder on this computer. It only reads your tools: it never sends, changes or deletes anything in them.",
      SETTING_UP_LABEL: "Setting up...",
      COUNTING_LINE: "Counting what Zaki has found so far...",
      KINDS_WORDS: {
        heading: "",
        intro: "Besides people and companies, Zaki can keep a page for each kind of thing your work is about. Keep the ones that fit.",
        start: "Suggest kinds of page",
      },
      NOT_NOW_LABEL: "Not now",
    });
  });

  it("first run's refusal sentences show no pipeline word", () => {
    expect(Object.values(FIRST_RUN_REFUSALS).flatMap(pipelineWords)).toEqual([]);
  });
});

// ---- One step's model (UI-26, UI-19) ----

const NOW = new Date("2026-12-06T13:00:00.000Z");
/** His time zone in these tests: one hour east of UTC. */
const OFFSET = () => 60;
const NOTION = "claude_ai_Notion";
const DOCS = "claude_ai_Claude_Docs";
const MAIL = "claude_ai_Mail_Box";
const DOCS_READ = "mcp__claude_ai_Claude_Docs__read";

const ask = (tool: string, server: string): ConnectorAsk => ({ tool, server, job: "gather", at: "2026-12-06T10:00:00.000Z", description: null });
function list(switchedOn: string[], open: ConnectorAsk[] = []): ConnectorsList {
  return { ok: true, connectors: { status: "valid", message: null, switchedOn, rulings: [] }, asks: { status: "valid", message: null, open } };
}
function record(source: string, fields: Partial<RunRecord>): RunRecord {
  return {
    runId: "20261206T110000Z-0a1b2c3d",
    source,
    status: "succeeded",
    failureReason: null,
    startedAt: "2026-12-06T10:55:00.000Z",
    endedAt: "2026-12-06T11:00:00.000Z",
    notesValid: 26,
    notesInvalid: 0,
    model: "claude/haiku",
    usage: null,
    ...fields,
  };
}
const latest = (r: RunRecord | null, running = false): LatestRun => ({ ok: true, record: r, running });
/** Notion, Claude Docs and Mail Box were found; Mail Box is off. */
const FOUND_SERVERS = {
  status: "valid" as const,
  message: null,
  foundAt: "2026-12-06T11:30:00.000Z",
  servers: [NOTION, DOCS, MAIL].map((server) => ({ server, sourceId: null, refused: null })),
};
const FOUND: FindStatus = { ok: true, running: false, last: null, found: FOUND_SERVERS };
/** Step 3's fixture: two tools on, Notion read, Claude Docs waiting for his OK, Mail Box off, and an update for Zaki's own files (a folder card the status page would show). */
function status(over: Partial<StatusInput> = {}): StatusInput {
  return {
    list: list([NOTION, DOCS], [ask(DOCS_READ, DOCS)]),
    listError: null,
    schedule: null,
    scheduleError: null,
    latest: new Map([
      ["notion", latest(record("notion", {}))],
      ["claude-docs", latest(null)],
    ]),
    setup: { status: { state: "ok", folder: "/Users/someone/Zaki", setUp: true, upToDate: false, pendingNew: [] }, error: null },
    setupRunning: false,
    setupRunLine: null,
    find: FOUND,
    ...over,
  };
}
const STEPS: FirstRunScreenStep[] = ["set-up", "tools", "reading", "kinds", "ready"];
const shows = (step: FirstRunScreenStep, ahead = false) => (step === "ready" ? ({ kind: "ready" } as const) : ({ kind: "step", step, ahead } as const));
/** A brain update record; succeeded unless told otherwise. */
const compileRecord = (over: Partial<CompileRecord> = {}): CompileRecord => ({
  job: "compile",
  runId: "20261206T120000Z-00000001",
  status: "succeeded",
  failureReason: null,
  startedAt: "2026-12-06T12:00:00.000Z",
  endedAt: "2026-12-06T12:05:00.000Z",
  model: "claude/claude-sonnet-5-5",
  usage: null,
  gatherRuns: [],
  pagesWritten: [],
  pagesInvalid: [],
  ...over,
});
const UPDATED: LatestCompileOutput = { ok: true, record: compileRecord(), running: false };
const model = (step: FirstRunScreenStep, ahead = false, over: Partial<StatusInput> = {}, compile: LatestCompileOutput | null = UPDATED) =>
  firstRunModel({ shows: shows(step, ahead), status: status(over), compile }, NOW, OFFSET);

describe("firstRunModel (UI-26)", () => {
  it("each step has its own heading, one sentence and one primary button, pinned by equality", () => {
    expect(STEPS.map((step) => [step, model(step, true).heading, model(step, true).sentence, model(step, true).primary.label])).toEqual([
      ["set-up", "Zaki keeps track of your work, so you don't have to.", null, "Get started"],
      [
        "tools",
        "Which tools should Zaki read?",
        "These are the tools connected to your Claude account. Switch on the ones Zaki may read; you can change this any time.",
        "Start reading",
      ],
      [
        "reading",
        "Zaki is reading your last month",
        "Zaki reads each tool you switched on, starting with the last month, and keeps reading while Paseo is on.",
        "Continue",
      ],
      [
        "kinds",
        "Which kinds of page should Zaki keep?",
        "Besides people and companies, Zaki can keep a page for each kind of thing your work is about. Keep the ones that fit.",
        "Done",
      ],
      ["ready", "Your Today is ready", "Zaki has read your tools and found what may need you. Sort its suggestions one at a time.", "Sort suggestions"],
    ]);
  });

  it("a held step's button is pressable only once the server has moved past it; Get started only while Set up is not going", () => {
    expect([
      model("tools", false).primary,
      model("tools", true).primary,
      model("reading", false).primary,
      model("reading", true).primary,
      model("kinds", false).primary,
      model("kinds", true).primary,
      model("set-up").primary,
      model("set-up", false, { setupRunning: true }).primary,
      model("ready").primary,
    ]).toEqual([
      { label: "Start reading", enabled: false },
      { label: "Start reading", enabled: true },
      { label: "Continue", enabled: false },
      { label: "Continue", enabled: true },
      { label: "Done", enabled: false },
      { label: "Done", enabled: true },
      { label: "Get started", enabled: true },
      { label: "Setting up...", enabled: false },
      { label: "Sort suggestions", enabled: true },
    ]);
  });

  it("each step's primary button does its own step's action: Set up only on step 1, the reads only on step 2, Sort only on step 5 after a brain update", () => {
    expect(STEPS.map((step) => [step, primaryAction(step, true), primaryAction(step, false)])).toEqual([
      ["set-up", "set-up", "set-up"],
      ["tools", "start-reading", "start-reading"],
      ["reading", "release", "release"],
      ["kinds", "release", "release"],
      ["ready", "sort", "today"],
    ]);
  });

  it("the screen calls the primary button's action through primaryAction alone, one handler per action, and names Try again's tool by sourceName", () => {
    const view = readFileSync(join(HERE, "first-run-view.tsx"), "utf8");
    const lines = view.split("\n").map((line) => line.trim());
    expect([
      lines.filter(
        (line) =>
          line ===
          'const presses: Record<PrimaryAction, () => void> = { "set-up": props.onSetUp, "start-reading": startReading, release: props.onRelease, sort: props.onSort, today: props.onToday };',
      ).length,
      lines.filter((line) => line === "const primaryPress = presses[model.action];").length,
      lines.filter((line) => /onPress=\{primaryPress\}/.test(line)).length,
      lines.filter((line) => line === "(answer) => startResultLine(sourceName(model, source), answer),").length,
    ]).toEqual([1, 1, 1, 1]);
  });

  it("Try again's line names the tool by its source id, not its server name", () => {
    const reading = model("reading");
    expect([sourceName(reading, "notion"), sourceName(reading, "claude-docs"), sourceName(reading, "mail-box")]).toEqual(["Notion", "Claude Docs", "mail-box"]);
  });

  it("the progress bar fills as many of its five parts as the step's number", () => {
    expect([FIRST_RUN_TOTAL, STEPS.map(progressFilled), STEPS.map((step) => [model(step).filled, model(step).progressLabel]), STEPS.map(stepLine)]).toEqual([
      5,
      [1, 2, 3, 4, 5],
      [
        [1, "Step 1 of 5"],
        [2, "Step 2 of 5"],
        [3, "Step 3 of 5"],
        [4, "Step 4 of 5"],
        [5, "Step 5 of 5"],
      ],
      ["Step 1 of 5", "Step 2 of 5", "Step 3 of 5", "Step 4 of 5", "Step 5 of 5"],
    ]);
  });

  it("step 1 says what Zaki does in three lines and its note; no other step does", () => {
    expect(STEPS.map((step) => [model(step).intro.length, model(step).note])).toEqual([
      [3, INTRO_NOTE],
      [0, null],
      [0, null],
      [0, null],
      [0, null],
    ]);
  });

  it("step 3 shows one line per switched-on tool and the ask card for an open ask, never the folder card", () => {
    const reading = model("reading");
    expect({
      tools: reading.tools,
      cards: reading.cards.map((card) => [card.kind, card.key, card.title]),
      step2: [model("tools").rows.map((row) => [row.key, row.on]), model("tools").tools, model("tools").cards],
    }).toEqual({
      tools: [
        { key: NOTION, name: "Notion", tone: "success", line: "Read 2 h ago · 26 items" },
        { key: DOCS, name: "Claude Docs", tone: "warning", line: "Paused: waiting for your OK above" },
      ],
      cards: [["ask", DOCS_READ, "Zaki needs your OK to read Claude Docs"]],
      step2: [
        [
          [NOTION, true],
          [DOCS, true],
          [MAIL, false],
        ],
        [],
        [],
      ],
    });
  });
});

// ---- UI-19: no step shows a path, a .md name, a run folder or a time in UTC ----

/** An absolute path (POSIX, home or Windows), a .md name, a run folder, an ISO timestamp or the word UTC. */
const FORBIDDEN = /[A-Za-z]:\\|(?<![\w.])\/(?:Users|home)\b|~\/|\.md\b|\d{8}T\d{6}Z|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}|\bUTC\b/;
const OFFENDERS = {
  setupRunLine: "Set up failed: EACCES: permission denied, open '/Users/jo smith/Zaki/CLAUDE.md'",
  listError: "Could not reach the Zaki plugin: C:\\Users\\Jo\\Zaki\\wiki\\people\\dot.md",
  latest: "The record in ~/Zaki/state/runs/20261206T110000Z-0a1b2c3d could not be read.",
  failure: "The connector wrote wiki/people/dot.md into 20261206T110000Z-0a1b2c3d",
  find: "Wrote /home/jo/Zaki/state/finds/20261206T113000Z-abcdef12/result.json",
};
/** Every string a model holds, at any depth. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value !== null && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}
function sweptModels(): FirstRunModel[] {
  const offending: Partial<StatusInput> = {
    list: list([NOTION, DOCS]),
    setupRunLine: OFFENDERS.setupRunLine,
    notices: [OFFENDERS.listError],
    latest: new Map([
      ["notion", { ok: false, message: OFFENDERS.latest }],
      ["claude-docs", latest(record("claude-docs", { status: "failed", failureReason: OFFENDERS.failure }))],
    ]),
    find: { ok: true, running: false, last: { runId: "20261206T113000Z-abcdef12", status: "failed", reason: OFFENDERS.find }, found: FOUND_SERVERS },
    findError: OFFENDERS.listError,
  };
  return STEPS.flatMap((step) => [model(step, false, offending), model(step, true, offending)]);
}

describe("no step's model holds a path, file name or UTC time (UI-19)", () => {
  it("the matcher flags each offender as written and clears the legitimate words", () => {
    expect([
      ...Object.values(OFFENDERS).map((text) => FORBIDDEN.test(text)),
      FORBIDDEN.test("2026-12-06T10:00:00.000Z"),
      FORBIDDEN.test("at 10:00 UTC"),
      FORBIDDEN.test("state/connectors.json and read/write, 2 h ago, at 22:40, 21 Oct"),
    ]).toEqual([true, true, true, true, true, true, true, false]);
  });

  it("no step's model holds a path, a .md name, a run folder or a time in UTC, whatever the server text it was handed", () => {
    const models = sweptModels();
    const all = models.flatMap((m) => strings(m));
    expect([models.length, all.filter((text) => FORBIDDEN.test(text))]).toEqual([10, []]);
  });

  it("the swept models reach every channel that carries server text", () => {
    const [, , , , reading] = sweptModels();
    const tools = sweptModels()[2];
    expect([
      sweptModels()[0].afterSetup !== null,
      reading.notices.length > 0,
      reading.tools.length,
      reading.cards.map((card) => card.kind),
      tools.look.length > 0,
    ]).toEqual([true, true, 2, ["failing"], true]);
  });

  it("first run renders neither of the old panels that print a run folder and note file names", () => {
    const PANELS = /\b(SourcePanel|ConnectorsPanel)\b/g;
    const named = (file: string) => [...new Set(Array.from(readFileSync(join(HERE, file), "utf8").matchAll(PANELS), (match) => match[0]))].sort();
    expect([named("first-run-view.tsx"), named("run-view.tsx"), named("connectors-view.tsx")]).toEqual([[], ["SourcePanel"], ["ConnectorsPanel"]]);
  });
});

// ---- BT-5d/T-0178 (UI-14, SRC-3): the automatic look, Start reading and step 5's claim ----

describe("step 5 claims a find only after a brain update has succeeded (UI-14, BT-5d/T-0178)", () => {
  it("the still-reading words are pinned by equality", () => {
    expect(STILL_READING_WORDS).toEqual({
      heading: "Zaki is still reading",
      sentence: "Zaki is still reading your tools. Its suggestions will appear on Today after its first brain update.",
      primary: "Go to Today",
    });
  });

  it("brainUpdated is yes only for a latest update that succeeded with none going", () => {
    const rows: [string, LatestCompileOutput | null][] = [
      ["succeeded", UPDATED],
      ["no answer yet", null],
      ["refused", { ok: false, message: "The Zaki folder setting is not an absolute path." }],
      ["no update yet", { ok: true, record: null, running: false }],
      ["no update yet, one starting", { ok: true, record: null, running: true }],
      ["one going", { ok: true, record: compileRecord({ status: "running", endedAt: null }), running: true }],
      ["failed", { ok: true, record: compileRecord({ status: "failed", failureReason: "It broke." }), running: false }],
      ["timed out", { ok: true, record: compileRecord({ status: "timed_out", failureReason: "Too slow." }), running: false }],
      ["a second one starting after a success", { ok: true, record: compileRecord(), running: true }],
    ];
    expect(rows.map(([name, compile]) => [name, brainUpdated(compile)])).toEqual([
      ["succeeded", true],
      ["no answer yet", false],
      ["refused", false],
      ["no update yet", false],
      ["no update yet, one starting", false],
      ["one going", false],
      ["failed", false],
      ["timed out", false],
      ["a second one starting after a success", false],
    ]);
  });

  it("step 5 says Zaki is still reading, with Go to Today, until the latest brain update has succeeded; then it claims the find, with Sort suggestions", () => {
    const words = (compile: LatestCompileOutput | null) => {
      const m = model("ready", false, {}, compile);
      return [m.heading, m.sentence, m.primary, m.action];
    };
    const still = ["Zaki is still reading", "Zaki is still reading your tools. Its suggestions will appear on Today after its first brain update.", { label: "Go to Today", enabled: true }, "today"];
    expect([words(null), words({ ok: true, record: null, running: false }), words({ ok: true, record: compileRecord({ status: "failed", failureReason: "x" }), running: false }), words(UPDATED)]).toEqual([
      still,
      still,
      still,
      ["Your Today is ready", "Zaki has read your tools and found what may need you. Sort its suggestions one at a time.", { label: "Sort suggestions", enabled: true }, "sort"],
    ]);
  });

  it("no other step's words depend on the brain update", () => {
    const NOT_UPDATED: LatestCompileOutput = { ok: true, record: null, running: false };
    const pick = (m: FirstRunModel) => [m.heading, m.sentence, m.primary, m.action];
    expect(["set-up", "tools", "reading", "kinds"].map((step) => pick(model(step as FirstRunScreenStep, true, {}, NOT_UPDATED)))).toEqual(
      ["set-up", "tools", "reading", "kinds"].map((step) => pick(model(step as FirstRunScreenStep, true, {}, UPDATED))),
    );
  });
});

describe("step 2 looks for his tools by itself, at most once (UI-14, SRC-3, BT-5d/T-0178)", () => {
  const NONE_KEPT: FindStatus = { ok: true, running: false, last: null, found: { status: "none", message: null, foundAt: null, servers: [] } };
  const due: AutoLookInput = { step: "tools", find: NONE_KEPT, fresh: true, pending: false, fired: false };
  const run = (status: "running" | "succeeded" | "failed" | "timed_out") => ({
    runId: "20261206T113000Z-abcdef12",
    status,
    reason: status === "failed" || status === "timed_out" ? "the session could not be started" : null,
  });
  it("starts one look on step 2 when the fresh find status says none going, none kept and none made in this plugin process", () => {
    expect(autoLookDue(due)).toBe(true);
  });

  it("starts none when any one condition differs", () => {
    const rows: [string, AutoLookInput][] = [
      ["step 1", { ...due, step: "set-up" }],
      ["step 3", { ...due, step: "reading" }],
      ["step 4", { ...due, step: "kinds" }],
      ["step 5", { ...due, step: "ready" }],
      ["no find status yet", { ...due, find: null }],
      ["the settings could not be read", { ...due, find: { ok: false, reason: "settings-invalid" } }],
      ["a look is going", { ...due, find: { ...NONE_KEPT, running: true, last: run("running") } }],
      ["a look is going with no last yet", { ...due, find: { ...NONE_KEPT, running: true } }],
      ["a look succeeded in this process", { ...due, find: { ...NONE_KEPT, last: run("succeeded") } }],
      ["a look failed in this process", { ...due, find: { ...NONE_KEPT, last: run("failed") } }],
      ["a look timed out in this process", { ...due, find: { ...NONE_KEPT, last: run("timed_out") } }],
      ["a look was kept for this folder", { ...due, find: { ...NONE_KEPT, found: FOUND_SERVERS } }],
      ["the kept look cannot be read", { ...due, find: { ...NONE_KEPT, found: { status: "unreadable", message: "The kept list could not be read.", foundAt: null, servers: [] } } }],
      ["the answer is from before step 2", { ...due, fresh: false }],
      ["a start is pending", { ...due, pending: true }],
      ["the automatic look already fired in this app", { ...due, fired: true }],
    ];
    expect(rows.map(([name, input]) => [name, autoLookDue(input)])).toEqual(rows.map(([name]) => [name, false]));
  });
});

describe("Start reading starts each switched-on tool's read (UI-14, BT-5d/T-0178)", () => {
  it("readingSources lists each switched-on tool once, none that is off, none whose read is already going", () => {
    // Notion and Claude Docs on, Mail Box off; then Claude Docs' read is going.
    const on = list([NOTION, DOCS]);
    expect([
      readingSources(on, new Map()),
      readingSources(on, new Map([["claude-docs", latest(null, true)]])),
      readingSources(on, new Map([["claude-docs", { ok: false, message: "The run record could not be read." }]])),
      readingSources(list([]), new Map()),
    ]).toEqual([["notion", "claude-docs"], ["notion"], ["notion", "claude-docs"], []]);
  });

  const refused: StartGather = { ok: false, message: "The Zaki folder is not set up yet." };
  const started: StartGather = { ok: true, runId: "20261206T110000Z-0a1b2c3d", alreadyRunning: false };
  const name = (source: string) => ({ notion: "Notion", "claude-docs": "Claude Docs" })[source] ?? source;

  it("startEach sends one start per tool, in order, one after another", async () => {
    const sent: string[] = [];
    let open = 0;
    let most = 0;
    const start = async (source: string) => {
      open += 1;
      most = Math.max(most, open);
      sent.push(source);
      await Promise.resolve();
      open -= 1;
      return started;
    };
    const line = await startEach(["notion", "claude-docs"], start, name);
    expect([sent, most, line]).toEqual([["notion", "claude-docs"], 1, null]);
  });

  it("a refused start shows that call's own line; a call that cannot reach the plugin shows the unreachable line", async () => {
    const answers: Record<string, () => Promise<StartGather>> = {
      notion: async () => refused,
      "claude-docs": () => Promise.reject(new Error("Could not reach /Users/jo/Zaki")),
    };
    const line = await startEach(["notion", "claude-docs"], (source) => answers[source](), name);
    expect(line).toBe([startResultLine("Notion", refused), UNREACHABLE_LINE].join(" "));
  });

  it("a refused start's line is a sentence, not the empty line", async () => {
    expect([startResultLine("Notion", refused) !== null, await startEach(["notion"], async () => refused, name)]).toEqual([true, startResultLine("Notion", refused)]);
  });
});

describe("the automatic look's one start, and what the screen wires (UI-14, SRC-3, BT-5d/T-0178 rt1 S1)", () => {
  const NONE_KEPT: FindStatus = { ok: true, running: false, last: null, found: { status: "none", message: null, foundAt: null, servers: [] } };
  const due = { step: "tools" as const, find: NONE_KEPT, fresh: true, pending: false };

  it("takeAutoLook marks the latch fired and says start once; every later due answer says no", () => {
    const latch = { fired: false };
    expect([takeAutoLook(latch, due), latch.fired, takeAutoLook(latch, due), takeAutoLook(latch, due), latch.fired]).toEqual([true, true, false, false, true]);
  });

  it("after a start the server refused before any session existed (its last still empty), a fresh answer starts nothing", () => {
    // The server's `last` stays null for a start refused before the session was created (find.ts begin), so only the latch stops a repeat.
    const latch = { fired: true };
    expect([takeAutoLook(latch, { ...due, find: NONE_KEPT, fresh: true }), latch.fired]).toEqual([false, true]);
  });

  it("an answer on which no look is due leaves the latch unfired, so a later due answer still starts the one look", () => {
    const latch = { fired: false };
    expect([takeAutoLook(latch, { ...due, fresh: false }), latch.fired, takeAutoLook(latch, due), latch.fired]).toEqual([false, false, true, true]);
  });

  it("freshAfter counts only an answer to a request sent at or after step 2's own", () => {
    expect([freshAfter(null, 5), freshAfter(3, null), freshAfter(3, 2), freshAfter(3, 3), freshAfter(3, 4)]).toEqual([false, false, false, true, true]);
  });

  // SOURCE PINS (the views are React Native screens no unit test renders): each line that feeds a tested function
  // its input, or acts on its answer, is present exactly once; the latch is set nowhere else.
  const trimmed = (file: string) =>
    readFileSync(join(HERE, file), "utf8")
      .split("\n")
      .map((line) => line.trim());
  const once = (lines: string[], line: string) => lines.filter((candidate) => candidate === line).length;

  it("first run's screen decides the look, its freshness, step 5's words and Start reading's tools through the tested functions", () => {
    const view = trimmed("first-run-view.tsx");
    expect([
      once(view, "const autoLook = { fired: false };"),
      once(view, "askedAt.current = refreshFind();"),
      once(view, "const fresh = freshAfter(askedAt.current, calls.findAnswered);"),
      once(view, "if (takeAutoLook(autoLook, { step, find: lookStatus, fresh, pending: lookPending })) pressFind.current();"),
      once(view, "const lookStatus = calls.find;"),
      once(view, "const lookPending = calls.findPending;"),
      view.filter((line) => /autoLook\.fired\s*=/.test(line)).length,
      once(view, 'const compile = useLatestCompile(step === "ready");'),
      once(view, "const model = firstRunModel({ shows, status: input, compile }, new Date(), deviceOffset);"),
      once(view, "readAll(readingSources(list, reads.latest));"),
    ]).toEqual([1, 1, 1, 1, 1, 1, 0, 1, 1, 1]);
  });

  it("the matcher control: a pinned line is found whole and not inside a longer one", () => {
    expect([once(["  x;  ".trim()], "x;"), once(["x; y"], "x;")]).toEqual([1, 0]);
  });

  it("the find calls hand back the request number of the answer that landed, and step 2's own request's number", () => {
    const calls = trimmed("connectors-view.tsx");
    expect([once(calls, "setFindAnswered(token);"), once(calls, "return token;")]).toEqual([1, 1]);
  });

  it("Go to Today ends first run and selects the Today tab, and Sort suggestions still opens Sort mode", () => {
    const screen = trimmed("zaki-screen.tsx").join("\n");
    const count = (block: string) => screen.split(block).length - 1;
    expect([
      count('onToday={() => {\nfirstRun.end();\nsetNav((before) => selectTab(before, "today"));\n}}'),
      count("onSort={() => {\nfirstRun.end();\nsetNav(openSort);\n}}"),
    ]).toEqual([1, 1]);
  });
});
