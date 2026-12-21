// BT-2/T-0058: the scheduler (SCH-1, SCH-2, SCH-6, SCH-7, SCH-9, SET-2, SCH-10 / contract C3),
// driven by vitest's fake clock against fake gather and compile runners. No real timer waits, no
// Paseo, no files (apart from the store read's own tests at the end, in a temporary folder). BT-5b/T-0122:
// the switched-on connectors and those waiting for his answer come from the store (SCH-11). The fake gather runner refuses to start more than RUNAWAY_LIMIT gathers, so a
// loop that stops advancing fails its test with a bounded count instead of hanging.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECTORS_UNREADABLE } from "../../shared/connectors";
import { newRunId, type RunRecord, type RunStatus } from "../../shared/gather";
import { CANNOT_LIST_REASON } from "../../shared/gather-status";
import type { LatestRunOutput, StartGatherOutput } from "../../shared/gather-rpc";
import type { LatestCompileOutput, StartCompileOutput } from "../../shared/compile-rpc";
import { scheduleStateOutputSchema } from "../../shared/schedule-rpc";
import { zakiSettingsSchema, type ZakiSettings } from "../../shared/settings";
import { nodeConnectorsDeps } from "../connectors/store";
import { gatherWindow, type CursorRead } from "../gather/cursor";
import { nodeStoreFs } from "../runs-store";
import { ALREADY_LEARNING, LEARNING_OFF, NOTHING_TO_LEARN } from "../../shared/learning-rpc";
import type { WorkingRead } from "../learning/nightly";
import type { PrepareStepResult } from "../prepare/schedule";
import type { PrepareInput, PrepareOutcome } from "../prepare/run";
import {
  createScheduler,
  CATCH_UP_PAUSE_MS,
  createSchedulerDeps,
  MAX_GATHERS_PER_ROUND,
  readScheduledConnectors,
  TICK_MS,
  type ScheduledConnectors,
  type Scheduler,
  type SchedulerDeps,
} from "./scheduler";

type SourceId = string;

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T0 = new Date("2026-12-02T12:00:00.000Z");
const RUNAWAY_LIMIT = 20;
const PASEO = { agents: { create: async () => { throw new Error("the scheduler never creates a session itself"); } } };
/** BT-6c/T-0295: a calendar runner for wiring tests that start no pull. */
const NO_CALENDAR = { runner: { startPull: async () => ({ outcome: "refused" as const, message: "synthetic" }), isReading: () => true, lastStarted: () => null } };
/** T-0269: a prepare runner for wiring tests whose folders hold no task, so it is never asked. */
const NO_PREPARE = { runner: { run: async (): Promise<PrepareOutcome> => { throw new Error("no prepare run in this test"); } } };

interface Ending {
  status: Exclude<RunStatus, "running">;
  notes: number;
  /** The failure reason the runner records; the default is "synthetic" for a failed or timed-out run. */
  reason?: string;
  /** A run that took the most items one run takes moves the cursor this far past its window's start (GTH-15 cap). */
  resumeAfterMs?: number;
}

interface FakeWorld {
  /** The most gathers the fake starts in one test (RUNAWAY_LIMIT unless a test reads a whole first month). */
  runawayLimit: number;
  settings: ZakiSettings;
  /** The store's answer: the switched-on source ids and those with an open ask, or a refusal. */
  connectors: ScheduledConnectors;
  cursors: Map<SourceId, Date | null>;
  records: Map<SourceId, RunRecord[]>;
  /** Endings handed to the next gathers of a source, in order; the default is succeeded with one note. */
  endings: Map<SourceId, Ending[]>;
  /** A source shown as running (a Gather now the scheduler did not start). */
  busy: Set<SourceId>;
  /** While set, a gather the scheduler starts does not end until it is released. */
  hang: { release: () => void } | null;
  startRefusal: string | null;
  /** While set, a gather that ends succeeded or capped leaves the cursor where it was (a failed cursor write). */
  cursorStuck: boolean;
  compileRunning: boolean;
  starts: { source: SourceId; at: Date; window: { start: string; end: string } }[];
  compiles: Date[];
  logs: string[];
  /** BT-5i/T-0269: each prepare step the scheduler asked for: the settings and Paseo object it was handed, and when. */
  prepareCalls: { settings: ZakiSettings; paseo: unknown; at: Date; live: () => boolean }[];
  /** The prepare step's answer; the default (a run started) logs nothing, so the gather tests' log pins hold. */
  prepareAnswer: PrepareStepResult;
  /** While set, a prepare step does not end until it is released. */
  prepareHang: { release: () => void } | null;
  /** BT-6c/T-0295: each calendar step the scheduler asked for, and what the next ones do. */
  calendarCalls: { settings: ZakiSettings; paseo: unknown; live: () => boolean }[];
  calendarStep: (note: (key: string, line: string | null) => void) => Promise<void>;
}

let world: FakeWorld;
let scheduler: Scheduler;
let counter = 0;

function record(source: SourceId, runId: string, startedAt: Date, window: { start: string; end: string }): RunRecord {
  return {
    runId,
    source,
    status: "running",
    failureReason: null,
    startedAt: startedAt.toISOString(),
    endedAt: null,
    notesValid: 0,
    notesInvalid: 0,
    model: "haiku",
    usage: null,
    window,
  };
}

function makeDeps(): SchedulerDeps {
  const latest = (source: SourceId) => world.records.get(source)?.at(-1) ?? null;
  const pending = new Map<SourceId, Promise<void>>();
  const gather: SchedulerDeps["gather"] = {
    async startGather(input: unknown): Promise<StartGatherOutput> {
      const { source } = input as { source: SourceId };
      if (world.starts.length >= world.runawayLimit) throw new Error("runaway: more than " + world.runawayLimit + " gathers started");
      if (world.busy.has(source)) return { ok: true, runId: latest(source)!.runId, alreadyRunning: true };
      if (world.startRefusal !== null) return { ok: false, message: world.startRefusal };
      const now = new Date();
      const window = gatherWindow(world.cursors.get(source) ?? null, now);
      const runId = newRunId(now, new Uint8Array([0, 0, 0, ++counter]));
      const windowIso = { start: window.start.toISOString(), end: window.end.toISOString() };
      const entry = record(source, runId, now, windowIso);
      world.records.set(source, [...(world.records.get(source) ?? []), entry]);
      world.starts.push({ source, at: now, window: windowIso });
      const finish = () => {
        const ending = world.endings.get(source)?.shift() ?? { status: "succeeded", notes: 1 };
        entry.status = ending.status;
        entry.notesValid = ending.notes;
        entry.endedAt = new Date().toISOString();
        entry.failureReason = ending.reason ?? (ending.status === "failed" || ending.status === "timed_out" ? "synthetic" : null);
        const moved = ending.resumeAfterMs === undefined ? window.end : new Date(window.start.getTime() + ending.resumeAfterMs);
        if ((ending.status === "succeeded" || ending.status === "capped") && !world.cursorStuck) world.cursors.set(source, moved);
      };
      const hang = world.hang;
      pending.set(source, hang ? new Promise<void>((resolve) => (hang.release = () => { finish(); resolve(); })) : Promise.resolve(finish()));
      return { ok: true, runId, alreadyRunning: false };
    },
    async latestRun(input: unknown): Promise<LatestRunOutput> {
      const { source } = input as { source: SourceId };
      const mine = latest(source);
      return { ok: true, record: mine ? { ...mine } : null, running: world.busy.has(source) || mine?.status === "running" };
    },
    async settled(source: string) {
      await pending.get(source as SourceId);
    },
  };
  const compile: SchedulerDeps["compile"] = {
    async startCompile(): Promise<StartCompileOutput> {
      if (world.compileRunning) return { ok: true, runId: "20261202T120000Z-000000ff", alreadyRunning: true };
      world.compiles.push(new Date());
      return { ok: true, runId: newRunId(new Date(), new Uint8Array([1, 0, 0, ++counter])), alreadyRunning: false };
    },
    async latestCompile(): Promise<LatestCompileOutput> {
      return { ok: true, record: null, running: world.compileRunning };
    },
  };
  return {
    readSettings: async () => ({ ok: true, settings: world.settings }),
    readConnectors: async () => world.connectors,
    readCursor: async (_settings, source): Promise<CursorRead> => ({ ok: true, cursor: world.cursors.get(source) ?? null }),
    gather,
    compile,
    now: () => new Date(),
    log: (line) => world.logs.push(line),
    // The gather tests: every night already decided, so the learning step does nothing (T-0208's own tests below).
    learning: {
      runner: { startLearning: async () => ({ ok: false, message: "not in these tests" }), precheck: async () => ({ ok: false, message: "not in these tests" }) },
      catchUp: { run: async () => ({ status: "already-running" }) },
      readNight: async () => ({ ok: true, night: new Date().toISOString().slice(0, 10) }),
      recordNight: async () => null,
      readEpisodes: async () => [],
      listWorking: async () => ({ working: false, cut: false }),
      timeZone: "UTC",
    },
    prepare: {
      step: async (settings, paseo, live) => {
        world.prepareCalls.push({ settings, paseo, at: new Date(), live });
        const hang = world.prepareHang;
        if (hang !== null) await new Promise<void>((resolve) => (hang.release = resolve));
        return world.prepareAnswer;
      },
    },
    calendar: { step: async (settings, paseo, live, note) => (world.calendarCalls.push({ settings, paseo, live }), world.calendarStep(note)) },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  counter = 0;
  world = {
    runawayLimit: RUNAWAY_LIMIT,
    settings: zakiSettingsSchema.parse({ folder: "/synthetic/Zaki", gatherIntervalHours: 3, sources: ["notion"] }),
    connectors: { ok: true, sources: ["notion"], waiting: [] },
    // A cursor at now: the source is up to date, so each round is one gather.
    cursors: new Map<SourceId, Date | null>([["notion", T0]]),
    records: new Map(),
    endings: new Map(),
    busy: new Set(),
    hang: null,
    startRefusal: null,
    cursorStuck: false,
    compileRunning: false,
    starts: [],
    compiles: [],
    logs: [],
    prepareCalls: [],
    prepareAnswer: { started: true, taskId: "t-000000000001", ended: "succeeded" },
    prepareHang: null,
    calendarCalls: [],
    calendarStep: async () => {},
  };
  scheduler = createScheduler(makeDeps());
});

afterEach(() => {
  scheduler.stop();
  vi.useRealTimers();
});

async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await scheduler.idle();
}

describe("the scheduler's timer (SCH-1, SCH-6)", () => {
  it("the scheduler starts one gather per interval for a source over a simulated day", async () => {
    scheduler.hold(PASEO);
    await advance(DAY);
    expect(world.starts.map((start) => start.at.toISOString())).toEqual(
      [0, 3, 6, 9, 12, 15, 18, 21].map((hours) => new Date(T0.getTime() + hours * HOUR + TICK_MS).toISOString()),
    );
  });

  it("the scheduler starts nothing over a simulated day when no Paseo object was handed to it", async () => {
    await advance(DAY);
    expect([world.starts.length, vi.getTimerCount()]).toEqual([0, 0]);
  });

  it("the scheduler ignores a context with no Paseo object and keeps waiting", async () => {
    scheduler.hold(undefined);
    scheduler.hold({});
    await advance(DAY);
    expect([world.starts.length, vi.getTimerCount()]).toEqual([0, 0]);
  });

  it("the scheduler holds one timer however many times a Paseo object is handed to it", async () => {
    scheduler.hold(PASEO);
    scheduler.hold(PASEO);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("the scheduler's stop clears its timer and nothing starts afterwards", async () => {
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    scheduler.stop();
    const timers = vi.getTimerCount();
    await advance(DAY);
    expect([timers, world.starts.length]).toEqual([0, 1]);
  });

  it("the scheduler does not start its timer when a Paseo object arrives after stop", async () => {
    scheduler.stop();
    scheduler.hold(PASEO);
    await advance(DAY);
    expect([vi.getTimerCount(), world.starts.length]).toEqual([0, 0]);
  });
});

describe("the scheduler's due check (SCH-7, SET-2)", () => {
  it("the scheduler treats a run started less than an interval ago as not due, whoever started it", async () => {
    // A Gather now two hours ago, read from the run records, not from timer state.
    world.records.set("notion", [{ ...record("notion", "20261202T100000Z-00000001", new Date(T0.getTime() - 2 * HOUR), { start: T0.toISOString(), end: T0.toISOString() }), status: "succeeded", endedAt: T0.toISOString() }]);
    scheduler.hold(PASEO);
    await advance(HOUR - TICK_MS);
    const before = world.starts.length;
    await advance(TICK_MS);
    expect([before, world.starts.map((start) => start.at.toISOString())]).toEqual([0, [new Date(T0.getTime() + HOUR).toISOString()]]);
  });

  it("the scheduler applies a shorter interval at the next tick without a restart", async () => {
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    await advance(HOUR);
    const before = world.starts.length;
    world.settings = { ...world.settings, gatherIntervalHours: 1 };
    await advance(TICK_MS);
    expect([before, world.starts.length]).toEqual([1, 2]);
  });

  it("the scheduler does not gather a source that was switched off, and gathers one switched on at the next tick", async () => {
    world.connectors = { ok: true, sources: [], waiting: [] };
    scheduler.hold(PASEO);
    await advance(HOUR);
    const off = world.starts.length;
    world.connectors = { ok: true, sources: ["notion"], waiting: [] };
    await advance(TICK_MS);
    expect([off, world.starts.length]).toEqual([0, 1]);
  });
});

describe("the scheduler's one-run-per-source guard (SCH-2)", () => {
  it("a tick while a source's gather is going starts nothing and logs the skip once", async () => {
    world.records.set("notion", [record("notion", "20261202T080000Z-00000001", new Date(T0.getTime() - 4 * HOUR), { start: T0.toISOString(), end: T0.toISOString() })]);
    world.busy.add("notion");
    scheduler.hold(PASEO);
    await advance(10 * TICK_MS);
    expect([world.starts.length, world.logs]).toEqual([0, ["zaki-paseo: schedule: notion skipped: its previous gather is still going"]]);
  });

  it("a tick while a round is still going starts nothing more and logs the skip once", async () => {
    world.hang = { release: () => {} };
    scheduler.hold(PASEO);
    await vi.advanceTimersByTimeAsync(10 * TICK_MS);
    const during = [world.starts.length, [...world.logs]];
    // Disarmed before release, so a further gather would end at once and be counted, never hang.
    const gate = world.hang;
    world.hang = null;
    gate.release();
    await scheduler.idle();
    expect(during).toEqual([1, ["zaki-paseo: schedule: round skipped: the previous round is still going"]]);
  });
});

describe("the scheduler's one-run-per-source guard, raced (SCH-2)", () => {
  it("a gather the runner reports already running when started (a Gather now in between) is not waited on and logs the skip", async () => {
    const deps = makeDeps();
    const settled = vi.fn(deps.gather.settled);
    const running = record("notion", "20261202T120000Z-000000aa", T0, { start: T0.toISOString(), end: T0.toISOString() });
    scheduler = createScheduler({
      ...deps,
      gather: { ...deps.gather, settled, startGather: async () => ({ ok: true, runId: running.runId, alreadyRunning: true }) },
    });
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect([settled.mock.calls.length, world.compiles.length, world.logs]).toEqual([0, 0, ["zaki-paseo: schedule: notion skipped: its previous gather is still going"]]);
  });

  it("a compile the runner reports already running when started is logged as a skip", async () => {
    const deps = makeDeps();
    scheduler = createScheduler({ ...deps, compile: { ...deps.compile, startCompile: async () => ({ ok: true, runId: "20261202T120000Z-000000ff", alreadyRunning: true }) } });
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect([world.starts.length, world.logs]).toEqual([1, ["zaki-paseo: schedule: compile skipped: a compile is still going"]]);
  });
});

describe("the scheduler's refusal log (SCH-2, the orchestrator's ruling on T-0058)", () => {
  it("sixty identical refused ticks log one line and a changed reason logs again", async () => {
    world.startRefusal = "Gather is off: synthetic reason one.";
    scheduler.hold(PASEO);
    await advance(60 * TICK_MS);
    const first = [...world.logs];
    world.startRefusal = "Gather is off: synthetic reason two.";
    await advance(TICK_MS);
    expect([first, world.logs]).toEqual([
      ["zaki-paseo: schedule: notion gather not started: Gather is off: synthetic reason one."],
      ["zaki-paseo: schedule: notion gather not started: Gather is off: synthetic reason one.", "zaki-paseo: schedule: notion gather not started: Gather is off: synthetic reason two."],
    ]);
  });

  it("the same refusal logs again after a gather of that source started in between", async () => {
    world.startRefusal = "Gather is off: synthetic reason one.";
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    world.startRefusal = null;
    await advance(TICK_MS);
    world.startRefusal = "Gather is off: synthetic reason one.";
    await advance(3 * HOUR);
    expect(world.logs.filter((line) => line.endsWith("synthetic reason one."))).toHaveLength(2);
  });
});

describe("the scheduler's catch-up (SCH-9)", () => {
  it("a 30-day-old cursor gives four back-to-back gathers, oldest window first, each from the previous end minus the overlap", async () => {
    world.cursors.set("notion", new Date(T0.getTime() - 30 * DAY));
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    const start = T0.getTime() - 30 * DAY - HOUR;
    const expected = [0, 1, 2, 3].map((step) => {
      const from = start + step * (DAY - HOUR);
      return { start: new Date(from).toISOString(), end: new Date(from + DAY).toISOString() };
    });
    expect([MAX_GATHERS_PER_ROUND, world.starts.map((entry) => entry.window)]).toEqual([4, expected]);
  });

  it("a source never gathered starts from the first-gather look-back and catches up four windows in a round", async () => {
    world.cursors.set("notion", null);
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect([world.starts.length, world.starts[0]?.window.start]).toEqual([4, new Date(T0.getTime() + TICK_MS - 30 * DAY).toISOString()]);
  });

  // BT-6b/T-0286 (SCH-12): was "only once the interval has passed" (4 gathers at 3 hours, 8 a tick later).
  it("the next round continues the catch-up one catch-up pause after the last gather ended", async () => {
    world.cursors.set("notion", new Date(T0.getTime() - 30 * DAY));
    scheduler.hold(PASEO);
    await advance(10 * TICK_MS);
    const firstRound = world.starts.length;
    await advance(TICK_MS);
    expect([firstRound, world.starts.length]).toEqual([4, 8]);
  });

  it("a catch-up stops when a window reaches now", async () => {
    world.cursors.set("notion", new Date(T0.getTime() - 30 * HOUR));
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect(world.starts.length).toBe(2);
  });

  it.each([["failed"], ["timed_out"]] as const)("a %s gather stops the catch-up until the next round", async (status) => {
    world.cursors.set("notion", new Date(T0.getTime() - 30 * DAY));
    world.endings.set("notion", [{ status, notes: 0 }]);
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect([world.starts.length, world.logs.filter((line) => line.includes("catch-up stopped")).length]).toEqual([1, 1]);
  });

  // Red-team round 1, S1 (Blocker by the orchestrator's ruling): a run recorded succeeded whose
  // cursor write failed would otherwise re-read the same day four times every round.
  it("a catch-up stops after one gather per round when the cursor did not move to the window just gathered", async () => {
    world.cursors.set("notion", new Date(T0.getTime() - 30 * DAY));
    world.cursorStuck = true;
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    const firstRound = world.starts.length;
    await advance(3 * HOUR);
    // One line per round: a gather that started resets the source's log dedupe, so each round that
    // gathered once and stopped says so once (every interval, never every minute).
    const line = "zaki-paseo: schedule: notion catch-up stopped: its saved position (state/cursors/notion.json) did not move after the gather, so the next one would read the same days again";
    expect([firstRound, world.starts.length, world.logs]).toEqual([1, 2, [line, line]]);
  });

  it("a catch-up stops with the cursor's message when the cursor cannot be read after a gather", async () => {
    world.cursors.set("notion", new Date(T0.getTime() - 30 * DAY));
    scheduler = createScheduler({ ...makeDeps(), readCursor: async () => ({ ok: false, message: "Gather is off: state/cursors/notion.json in the Zaki folder is not valid JSON." }) });
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect([world.starts.length, world.logs]).toEqual([1, ["zaki-paseo: schedule: notion catch-up stopped: Gather is off: state/cursors/notion.json in the Zaki folder is not valid JSON."]]);
  });

  it("a capped gather continues the catch-up", async () => {
    world.cursors.set("notion", new Date(T0.getTime() - 30 * DAY));
    world.endings.set("notion", [{ status: "capped", notes: 50 }]);
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect(world.starts.length).toBe(4);
  });

  // BT-5b/T-0123 (GTH-15 cap, ruling Q3): a run that took the most items resumes from its latest note, so the
  // source is still behind even when its window reached now.
  it("a gather that resumed from its latest note continues the catch-up when its window reached now", async () => {
    world.cursors.set("notion", new Date(T0.getTime() - 2 * HOUR));
    world.endings.set("notion", [{ status: "succeeded", notes: 60, resumeAfterMs: 90 * 60 * 1000 }]);
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    // The second window starts an hour before the resumed cursor (the first window's start plus 90 minutes).
    const firstStart = Date.parse(world.starts[0].window.start);
    expect([world.starts.length, world.starts[1]?.window.start]).toEqual([2, new Date(firstStart + 30 * 60 * 1000).toISOString()]);
  });

  it("a resumed gather in a full-day window also continues the catch-up, up to four gathers a round", async () => {
    world.cursors.set("notion", new Date(T0.getTime() - 30 * DAY));
    world.endings.set("notion", [1, 2, 3, 4].map(() => ({ status: "succeeded" as const, notes: 60, resumeAfterMs: 2 * HOUR })));
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect(world.starts.length).toBe(4);
  });

  it("a gather whose cursor did not move stops the catch-up even when it took the most items", async () => {
    world.cursors.set("notion", new Date(T0.getTime() - 2 * HOUR));
    world.endings.set("notion", [{ status: "succeeded", notes: 60, resumeAfterMs: 90 * 60 * 1000 }]);
    world.cursorStuck = true;
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect(world.starts.length).toBe(1);
  });

  it("stop during a catch-up starts no further gather and no compile", async () => {
    world.cursors.set("notion", new Date(T0.getTime() - 30 * DAY));
    world.hang = { release: () => {} };
    scheduler.hold(PASEO);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    scheduler.stop();
    // Disarmed before release, so a further gather would end at once and be counted, never hang.
    const gate = world.hang;
    world.hang = null;
    gate.release();
    await scheduler.idle();
    expect([world.starts.length, world.compiles.length]).toEqual([1, 0]);
  });
});

// BT-6b/T-0286 (SCH-12, US-ONB-3): while a source is catching up and its last gather ended succeeded or capped, its next
// round is due one catch-up pause after that gather ended; otherwise the gather interval from its start applies.
describe("the catch-up pause (SCH-12, US-ONB-3)", () => {
  const BEHIND = new Date(T0.getTime() - 30 * DAY);
  /**
   * A run the scheduler did not start (a Gather now, or Start reading), ended with the given status. Its window is the
   * day that ends at windowEnd, so a succeeded or capped run left the cursor there, as SCH-8 writes it.
   */
  function ended(source: SourceId, status: Exclude<RunStatus, "running">, startedAt: Date, endedAt: Date, reason: string | null = null, windowEnd: Date = BEHIND): RunRecord {
    return { ...record(source, "20261202T114000Z-000000a1", startedAt, { start: new Date(windowEnd.getTime() - DAY).toISOString(), end: windowEnd.toISOString() }), status, endedAt: endedAt.toISOString(), failureReason: reason };
  }
  const startsAt = () => world.starts.map((start) => (start.at.getTime() - T0.getTime()) / MINUTE);

  it("a catching-up source whose last gather ended succeeded is due one pause after it ended, and not before", async () => {
    world.cursors.set("notion", BEHIND);
    world.records.set("notion", [ended("notion", "succeeded", new Date(T0.getTime() - 20 * MINUTE), T0)]);
    scheduler.hold(PASEO);
    await advance(9 * TICK_MS);
    const before = world.starts.length;
    await advance(TICK_MS);
    expect([before, startsAt()]).toEqual([0, [10, 10, 10, 10]]);
  });

  it("the pause counts from when the last gather ended, not from when it started", async () => {
    world.cursors.set("notion", BEHIND);
    world.records.set("notion", [ended("notion", "succeeded", new Date(T0.getTime() - 50 * MINUTE), T0)]);
    scheduler.hold(PASEO);
    await advance(9 * TICK_MS);
    const before = world.starts.length;
    await advance(TICK_MS);
    expect([before, world.starts.length]).toEqual([0, 4]);
  });

  it("a capped last gather counts as succeeded for the pause", async () => {
    world.cursors.set("notion", BEHIND);
    world.records.set("notion", [ended("notion", "capped", new Date(T0.getTime() - 20 * MINUTE), T0)]);
    scheduler.hold(PASEO);
    await advance(9 * TICK_MS);
    const before = world.starts.length;
    await advance(TICK_MS);
    expect([before, world.starts.length]).toEqual([0, 4]);
  });

  it.each([
    ["failed", "synthetic"],
    ["timed_out", "synthetic"],
    ["failed", "The gather stopped: you have reached your usage limit."],
  ] as const)("a %s last gather (%s) waits the full gather interval from its start, even while catching up", async (status, reason) => {
    world.cursors.set("notion", BEHIND);
    world.records.set("notion", [ended("notion", status, new Date(T0.getTime() - 20 * MINUTE), T0, reason)]);
    scheduler.hold(PASEO);
    await advance(159 * TICK_MS);
    const before = world.starts.length;
    await advance(TICK_MS);
    expect([before, startsAt()[0]]).toEqual([0, 160]);
  });

  it("a caught-up source whose last gather ended succeeded waits the full gather interval from its start", async () => {
    world.records.set("notion", [ended("notion", "succeeded", new Date(T0.getTime() - 20 * MINUTE), T0, null, T0)]);
    scheduler.hold(PASEO);
    await advance(159 * TICK_MS);
    const before = world.starts.length;
    await advance(TICK_MS);
    expect([before, startsAt()]).toEqual([0, [160]]);
  });

  it("in one tick only the catching-up source is due early; the caught-up one waits its interval", async () => {
    world.connectors = { ok: true, sources: ["notion", "claude-docs"], waiting: [] };
    world.cursors.set("notion", BEHIND);
    world.cursors.set("claude-docs", T0);
    world.records.set("notion", [ended("notion", "succeeded", new Date(T0.getTime() - 20 * MINUTE), T0)]);
    world.records.set("claude-docs", [ended("claude-docs", "succeeded", new Date(T0.getTime() - 20 * MINUTE), T0, null, T0)]);
    scheduler.hold(PASEO);
    await advance(10 * TICK_MS);
    expect(world.starts.map((start) => start.source)).toEqual(["notion", "notion", "notion", "notion"]);
  });

  // SCH-9 T-0058 note: a run recorded succeeded whose cursor write failed costs one gather per interval, never one per pause.
  it("a catching-up source whose cursor did not move past where its last window began waits the full gather interval", async () => {
    world.cursors.set("notion", new Date(BEHIND.getTime() - DAY + HOUR));
    world.records.set("notion", [ended("notion", "succeeded", new Date(T0.getTime() - 20 * MINUTE), T0)]);
    scheduler.hold(PASEO);
    await advance(159 * TICK_MS);
    const before = world.starts.length;
    await advance(TICK_MS);
    expect([before, startsAt()[0]]).toEqual([0, 160]);
  });

  it("a source with no cursor after a succeeded first gather (its cursor write failed) waits the full gather interval", async () => {
    world.cursors.set("notion", null);
    world.records.set("notion", [ended("notion", "succeeded", new Date(T0.getTime() - 20 * MINUTE), T0)]);
    scheduler.hold(PASEO);
    await advance(159 * TICK_MS);
    const before = world.starts.length;
    await advance(TICK_MS);
    expect([before, startsAt()[0]]).toEqual([0, 160]);
  });

  it("a source whose cursor cannot be read is not treated as catching up: it waits the full gather interval", async () => {
    world.records.set("notion", [ended("notion", "succeeded", new Date(T0.getTime() - 20 * MINUTE), T0)]);
    scheduler = createScheduler({ ...makeDeps(), readCursor: async () => ({ ok: false, message: "Gather is off: state/cursors/notion.json in the Zaki folder is not valid JSON." }) });
    scheduler.hold(PASEO);
    await advance(159 * TICK_MS);
    const before = world.starts.length;
    await advance(TICK_MS);
    expect([before, startsAt()[0]]).toEqual([0, 160]);
  });

  it("a catching-up source whose last run record has no window (written before windows) waits the full gather interval", async () => {
    world.cursors.set("notion", BEHIND);
    const { window: _none, ...old } = ended("notion", "succeeded", new Date(T0.getTime() - 20 * MINUTE), T0);
    world.records.set("notion", [old]);
    scheduler.hold(PASEO);
    await advance(159 * TICK_MS);
    const before = world.starts.length;
    await advance(TICK_MS);
    expect([before, startsAt()[0]]).toEqual([0, 160]);
  });

  it("the pause never makes a round later than the gather interval would (an end time after its start plus the interval)", async () => {
    world.cursors.set("notion", BEHIND);
    world.records.set("notion", [ended("notion", "succeeded", new Date(T0.getTime() - 3 * HOUR), new Date(T0.getTime() + HOUR))]);
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect(startsAt()).toEqual([1, 1, 1, 1]);
  });

  it("schedule.state's next run is the round's own answer: one pause after a succeeded gather ended, the interval after a failed one started", async () => {
    world.connectors = { ok: true, sources: ["notion", "claude-docs"], waiting: [] };
    world.cursors.set("notion", BEHIND);
    world.cursors.set("claude-docs", BEHIND);
    world.records.set("notion", [ended("notion", "capped", new Date(T0.getTime() - 20 * MINUTE), T0)]);
    world.records.set("claude-docs", [ended("claude-docs", "failed", new Date(T0.getTime() - 20 * MINUTE), T0, "synthetic")]);
    const state = await scheduler.state({});
    expect(state.ok && state.sources.map((entry) => [entry.source, entry.catchingUp, entry.nextRunAt])).toEqual([
      ["notion", true, new Date(T0.getTime() + 10 * MINUTE).toISOString()],
      ["claude-docs", true, new Date(T0.getTime() + 160 * MINUTE).toISOString()],
    ]);
  });

  it("a source never read reads its first month in rounds one pause apart, then returns to the gather interval (US-ONB-3)", async () => {
    world.cursors.set("notion", null);
    world.runawayLimit = 60;
    scheduler.hold(PASEO);
    await advance(DAY);
    // 30 days in day-sized windows stepping 23 hours: 32 gathers, 8 rounds of 4; then every 3 hours.
    const rounds = [1, 11, 21, 31, 41, 51, 61, 71].flatMap((minute) => [minute, minute, minute, minute]);
    expect(startsAt()).toEqual([...rounds, 251, 431, 611, 791, 971, 1151, 1331]);
  });

  it("the pinned values: 4 gathers a round, a 10-minute pause, and a 3-hour default interval", () => {
    expect([MAX_GATHERS_PER_ROUND, CATCH_UP_PAUSE_MS, zakiSettingsSchema.parse({ folder: "/synthetic/Zaki" }).gatherIntervalHours]).toEqual([4, 10 * MINUTE, 3]);
  });
});

describe("the scheduler's compile (SCH-7)", () => {
  it("a round whose gather brought notes is followed by one compile", async () => {
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect(world.compiles.map((at) => at.toISOString())).toEqual([new Date(T0.getTime() + TICK_MS).toISOString()]);
  });

  it("a catch-up round of four gathers is followed by exactly one compile", async () => {
    world.cursors.set("notion", new Date(T0.getTime() - 30 * DAY));
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect([world.starts.length, world.compiles.length]).toEqual([4, 1]);
  });

  it("a round whose gather succeeded with no notes starts no compile", async () => {
    world.endings.set("notion", [{ status: "succeeded", notes: 0 }]);
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect([world.starts.length, world.compiles.length]).toEqual([1, 0]);
  });

  it("a round whose only gather failed starts no compile", async () => {
    world.endings.set("notion", [{ status: "failed", notes: 3 }]);
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect([world.starts.length, world.compiles.length]).toEqual([1, 0]);
  });

  it("a round with no due gather starts no compile", async () => {
    world.connectors = { ok: true, sources: [], waiting: [] };
    scheduler.hold(PASEO);
    await advance(HOUR);
    expect(world.compiles.length).toBe(0);
  });

  it("a compile that would overlap a running compile is skipped and the skip is logged", async () => {
    world.compileRunning = true;
    const startCompile = vi.fn();
    scheduler = createScheduler({ ...makeDeps(), compile: { ...makeDeps().compile, startCompile: async (...args) => (startCompile(...args), { ok: false, message: "must not be called" }) } });
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect([world.starts.length, startCompile.mock.calls.length, world.logs]).toEqual([1, 0, ["zaki-paseo: schedule: compile skipped: a compile is still going"]]);
  });
});

describe("schedule.state (SCH-10, contract C3)", () => {
  it("schedule.state reports every switched-on connector from the store with its cursor, last run, next run and catch-up (SCH-11)", async () => {
    world.connectors = { ok: true, sources: ["notion", "claude-docs"], waiting: [] };
    world.cursors.set("notion", new Date(T0.getTime() - 30 * DAY));
    world.records.set("notion", [{ ...record("notion", "20261202T100000Z-00000001", new Date(T0.getTime() - 2 * HOUR), { start: T0.toISOString(), end: T0.toISOString() }), status: "succeeded", endedAt: T0.toISOString() }]);
    const state = await scheduler.state({});
    expect([scheduleStateOutputSchema.safeParse(state).success, state]).toEqual([
      true,
      {
        ok: true,
        sources: [
          { source: "notion", enabled: true, cursor: new Date(T0.getTime() - 30 * DAY).toISOString(), lastRunAt: new Date(T0.getTime() - 2 * HOUR).toISOString(), nextRunAt: new Date(T0.getTime() + HOUR).toISOString(), catchingUp: true },
          { source: "claude-docs", enabled: true, cursor: null, lastRunAt: null, nextRunAt: T0.toISOString(), catchingUp: true },
        ],
      },
    ]);
  });

  it("schedule.state refuses with the store's sentence when the connectors file cannot be read (SRC-4)", async () => {
    world.connectors = { ok: false, message: CONNECTORS_UNREADABLE };
    expect(await scheduler.state({})).toEqual({ ok: false, message: CONNECTORS_UNREADABLE });
  });

  it("schedule.state reports a source never gathered as due now and catching up", async () => {
    world.cursors.set("notion", null);
    const state = await scheduler.state({});
    expect(state.ok && state.sources.find((entry) => entry.source === "notion")).toEqual({ source: "notion", enabled: true, cursor: null, lastRunAt: null, nextRunAt: T0.toISOString(), catchingUp: true });
  });

  it("schedule.state reports an up-to-date source as not catching up", async () => {
    const state = await scheduler.state({});
    expect(state.ok && state.sources.find((entry) => entry.source === "notion")?.catchingUp).toBe(false);
  });

  it("schedule.state refuses with the cursor's message when a cursor file cannot be read", async () => {
    scheduler = createScheduler({ ...makeDeps(), readCursor: async () => ({ ok: false, message: "Gather is off: state/cursors/notion.json in the Zaki folder is not valid JSON." }) });
    expect(await scheduler.state({})).toEqual({ ok: false, message: "Gather is off: state/cursors/notion.json in the Zaki folder is not valid JSON." });
  });

  it("schedule.state refuses with the settings' message when the settings are invalid", async () => {
    scheduler = createScheduler({ ...makeDeps(), readSettings: async () => ({ ok: false, message: "The Zaki settings are invalid (x)." }) });
    expect(await scheduler.state({})).toEqual({ ok: false, message: "The Zaki settings are invalid (x)." });
  });

  it("schedule.state refuses an input that fails its schema", async () => {
    await expect(scheduler.state({ extra: 1 })).rejects.toMatchObject({ name: "ZodError" });
  });
});

const SKIP_LINE = (source: string) => `zaki-paseo: schedule: ${source} skipped: a question about one of its tools is waiting for your answer on the Zaki screen`;

describe("the scheduler gathers the switched-on connectors from the store (SCH-11, SRC-8)", () => {
  it("the scheduler gathers exactly the store's switched-on connectors when the settings' source list disagrees", async () => {
    world.settings = { ...world.settings, sources: ["notion"] };
    world.connectors = { ok: true, sources: ["beta", "claude-docs"], waiting: [] };
    world.cursors.set("beta", T0);
    world.cursors.set("claude-docs", T0);
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    expect(world.starts.map((start) => start.source).sort()).toEqual(["beta", "claude-docs"]);
  });

  it("the scheduler gathers nothing and logs the store's sentence once over many rounds when the connectors file cannot be read", async () => {
    world.connectors = { ok: false, message: CONNECTORS_UNREADABLE };
    scheduler.hold(PASEO);
    await advance(10 * TICK_MS);
    expect([world.starts.length, world.compiles.length, world.logs]).toEqual([0, 0, ["zaki-paseo: schedule: no round: " + CONNECTORS_UNREADABLE]]);
  });

  it("the scheduler skips a connector with an open ask, gathers the other, and logs the skip once over many rounds", async () => {
    world.connectors = { ok: true, sources: ["notion", "beta"], waiting: ["notion"] };
    world.cursors.set("beta", T0);
    scheduler.hold(PASEO);
    await advance(10 * TICK_MS);
    expect([world.starts.map((start) => start.source), world.logs]).toEqual([["beta"], [SKIP_LINE("notion")]]);
  });

  it("the scheduler gathers a connector at the next tick once its ask is answered, and logs the skip again when a new ask opens", async () => {
    world.connectors = { ok: true, sources: ["notion"], waiting: ["notion"] };
    scheduler.hold(PASEO);
    await advance(2 * TICK_MS);
    world.connectors = { ok: true, sources: ["notion"], waiting: [] };
    await advance(TICK_MS);
    const gathered = world.starts.length;
    world.connectors = { ok: true, sources: ["notion"], waiting: ["notion"] };
    await advance(4 * HOUR);
    expect([gathered, world.starts.length, world.logs]).toEqual([1, 1, [SKIP_LINE("notion"), SKIP_LINE("notion")]]);
  });
});

// BT-5b/T-0123 (GTH-15, SCH-11, ruling Q4): a connector whose latest run ended with the fixed cannot-list sentence
// is not gathered by the schedule until a later run (a Gather now) ends any other way; the skip is logged once.
describe("the scheduler skips a connector that cannot list what changed (SCH-11, GTH-15)", () => {
  const CANNOT_LIST_SKIP = "zaki-paseo: schedule: claude-docs skipped: its latest gather found no way to list what changed; Gather now still runs it";

  beforeEach(() => {
    world.connectors = { ok: true, sources: ["notion", "claude-docs"], waiting: [] };
    world.cursors.set("claude-docs", T0);
  });

  it("the scheduler gathers a cannot-list connector once, then skips it over many rounds and logs the skip once", async () => {
    world.endings.set("claude-docs", [{ status: "failed", notes: 0, reason: CANNOT_LIST_REASON }]);
    scheduler.hold(PASEO);
    await advance(10 * HOUR);
    const docs = world.starts.filter((start) => start.source === "claude-docs").length;
    expect([docs, world.logs.filter((line) => line.includes("claude-docs skipped"))]).toEqual([1, [CANNOT_LIST_SKIP]]);
  });

  it("the scheduler keeps gathering the other connector while it skips a cannot-list one", async () => {
    world.endings.set("claude-docs", [{ status: "failed", notes: 0, reason: CANNOT_LIST_REASON }]);
    scheduler.hold(PASEO);
    await advance(10 * HOUR);
    expect(world.starts.filter((start) => start.source === "notion").length).toBe(4);
  });

  it("the scheduler gathers the connector again on schedule once a later run (a Gather now) ended another way", async () => {
    world.endings.set("claude-docs", [{ status: "failed", notes: 0, reason: CANNOT_LIST_REASON }]);
    scheduler.hold(PASEO);
    await advance(4 * HOUR);
    const before = world.starts.filter((start) => start.source === "claude-docs").length;
    // A Gather now that the scheduler did not start, which succeeded.
    const gatherNow = { ...world.records.get("claude-docs")!.at(-1)!, runId: "20261202T150000Z-000000aa", status: "succeeded" as const, failureReason: null, startedAt: new Date(Date.now() - 4 * HOUR).toISOString() };
    world.records.set("claude-docs", [...world.records.get("claude-docs")!, gatherNow]);
    await advance(TICK_MS);
    expect([before, world.starts.filter((start) => start.source === "claude-docs").length]).toEqual([1, 2]);
  });

  it("the scheduler does not skip a connector whose latest run failed with another reason", async () => {
    world.endings.set("claude-docs", [{ status: "failed", notes: 0, reason: "the gather reported an error: " + CANNOT_LIST_REASON }]);
    scheduler.hold(PASEO);
    await advance(7 * HOUR);
    expect(world.starts.filter((start) => start.source === "claude-docs").length).toBe(3);
  });
});

// BT-5c/T-0160 (SCH-4, the orchestrator's Q1 ruling): schedule.state says which switched-on connectors the scheduler
// skips, from the one decision the round uses, so the status page never names a skipped connector's old time as the next read.
describe("schedule.state says which connectors the scheduler holds back (SCH-4)", () => {
  it("schedule.state answers held cannot-list for exactly the connector the round skips as cannot-list, and nothing for one that failed another way", async () => {
    world.connectors = { ok: true, sources: ["notion", "claude-docs", "beta"], waiting: [] };
    world.cursors.set("claude-docs", T0);
    world.cursors.set("beta", T0);
    world.endings.set("claude-docs", [{ status: "failed", notes: 0, reason: CANNOT_LIST_REASON }]);
    world.endings.set("beta", [{ status: "failed", notes: 0, reason: "the gather reported an error: " + CANNOT_LIST_REASON }]);
    scheduler.hold(PASEO);
    await advance(7 * HOUR);
    const state = await scheduler.state({});
    const count = (source: string) => world.starts.filter((start) => start.source === source).length;
    expect([
      scheduleStateOutputSchema.safeParse(state).success,
      state.ok && state.sources.map((entry) => [entry.source, entry.held ?? null]),
      [count("notion"), count("claude-docs"), count("beta")],
    ]).toEqual([
      true,
      [
        ["notion", null],
        ["claude-docs", "cannot-list"],
        ["beta", null],
      ],
      [3, 1, 3],
    ]);
  });

  it("schedule.state answers held waiting for exactly the connector the round skips for an open ask", async () => {
    world.connectors = { ok: true, sources: ["notion", "beta"], waiting: ["notion"] };
    world.cursors.set("beta", T0);
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    const state = await scheduler.state({});
    expect([
      scheduleStateOutputSchema.safeParse(state).success,
      state.ok && state.sources.map((entry) => [entry.source, entry.held ?? null]),
      world.starts.map((start) => start.source),
    ]).toEqual([
      true,
      [
        ["notion", "waiting"],
        ["beta", null],
      ],
      ["beta"],
    ]);
  });
});

describe("the scheduler's skip log restarts when the ask closes (SCH-11, the orchestrator's Q1 ruling)", () => {
  it("the scheduler logs the skip again when an ask closes and a new one opens before the connector was due", async () => {
    world.records.set("notion", [{ ...record("notion", "20261202T110000Z-00000001", new Date(T0.getTime() - HOUR), { start: T0.toISOString(), end: T0.toISOString() }), status: "succeeded", endedAt: T0.toISOString() }]);
    world.connectors = { ok: true, sources: ["notion"], waiting: ["notion"] };
    scheduler.hold(PASEO);
    await advance(2 * TICK_MS);
    world.connectors = { ok: true, sources: ["notion"], waiting: [] };
    await advance(TICK_MS);
    world.connectors = { ok: true, sources: ["notion"], waiting: ["notion"] };
    await advance(2 * TICK_MS);
    expect([world.starts.length, world.logs]).toEqual([0, [SKIP_LINE("notion"), SKIP_LINE("notion")]]);
  });
});

describe("readScheduledConnectors reads the switches and open asks from the store (SCH-11, SRC-8)", () => {
  const AT = "2026-12-06T12:00:00.000Z";
  const NOTION_TOOL = "mcp__claude_ai_Notion__list-items";
  const DOCS_TOOL = "mcp__claude_ai_Claude_Docs__list-docs";
  let root: string;
  let zaki: string;
  const state = (name: string) => path.join(zaki, "state", name);
  const ask = (tool: string, server: string) => ({ tool, server, job: "gather", at: AT, description: null });
  const read = () => readScheduledConnectors(zaki, ["notion"], nodeConnectorsDeps);

  beforeEach(async () => {
    vi.useRealTimers();
    root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0122-schedule-"));
    zaki = path.join(root, "Zaki");
    await mkdir(path.join(zaki, "state"), { recursive: true });
    const rulings = [{ tool: "mcp__claude_ai_Notion__notion-search", answer: "allow", at: AT }];
    await writeFile(state("connectors.json"), JSON.stringify({ schema: 1, switchedOn: ["claude_ai_Notion", "claude_ai_Claude_Docs"], rulings }));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("readScheduledConnectors gives the switched-on connectors' source ids and none waiting when there is no asks file", async () => {
    expect(await read()).toEqual({ ok: true, sources: ["notion", "claude-docs"], waiting: [] });
  });

  it("readScheduledConnectors marks only the connector whose ask is open as waiting", async () => {
    await writeFile(state("connector-asks.json"), JSON.stringify({ schema: 1, asks: [ask(DOCS_TOOL, "claude_ai_Claude_Docs")] }));
    expect(await read()).toEqual({ ok: true, sources: ["notion", "claude-docs"], waiting: ["claude-docs"] });
  });

  it("readScheduledConnectors holds no gather for a question the calendar or a meeting prep raised, and still holds one an onboarding raised (BT-6c/T-0295, ruling Q1)", async () => {
    const asks = [{ ...ask(NOTION_TOOL, "claude_ai_Notion"), job: "calendar" }, { ...ask(DOCS_TOOL, "claude_ai_Claude_Docs"), job: "prep" }];
    await writeFile(state("connector-asks.json"), JSON.stringify({ schema: 1, asks }));
    const none = await read();
    await writeFile(state("connector-asks.json"), JSON.stringify({ schema: 1, asks: [asks[0], { ...asks[1], job: "onboarding" }] }));
    expect([none, await read()]).toEqual([{ ok: true, sources: ["notion", "claude-docs"], waiting: [] }, { ok: true, sources: ["notion", "claude-docs"], waiting: ["claude-docs"] }]);
  });

  it("readScheduledConnectors does not count an ask whose tool already has a ruling (openAsks)", async () => {
    const tool = "mcp__claude_ai_Notion__notion-search";
    await writeFile(state("connector-asks.json"), JSON.stringify({ schema: 1, asks: [ask(tool, "claude_ai_Notion")] }));
    expect(await read()).toEqual({ ok: true, sources: ["notion", "claude-docs"], waiting: [] });
  });

  it("readScheduledConnectors marks every switched-on connector as waiting when the asks file cannot be read", async () => {
    await writeFile(state("connector-asks.json"), "{");
    expect(await read()).toEqual({ ok: true, sources: ["notion", "claude-docs"], waiting: ["notion", "claude-docs"] });
  });

  it("the running plugin's scheduler wiring skips the connector whose ask is open in the store and gathers the other (SCH-11, SRC-8)", async () => {
    await writeFile(state("connector-asks.json"), JSON.stringify({ schema: 1, asks: [ask(DOCS_TOOL, "claude_ai_Claude_Docs")] }));
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(T0);
    const fake = makeDeps();
    const base = { readSettings: fake.readSettings, resolveFolder: () => ({ ok: true as const, folder: zaki }), storeFs: nodeStoreFs, now: () => new Date(), log: fake.log };
    const wired = createScheduler(createSchedulerDeps(base, fake.gather, fake.compile, { ...fake.learning, timeZone: "UTC" }, NO_PREPARE, NO_CALENDAR));
    try {
      wired.hold(PASEO);
      await vi.advanceTimersByTimeAsync(TICK_MS);
      await wired.idle();
    } finally {
      wired.stop();
    }
    expect([[...new Set(world.starts.map((start) => start.source))], world.logs.filter((line) => line.includes("skipped"))]).toEqual([["notion"], [SKIP_LINE("claude-docs")]]);
  });

  it("readScheduledConnectors refuses with the store's sentence when the connectors file cannot be read", async () => {
    await writeFile(state("connectors.json"), "{");
    await writeFile(state("connector-asks.json"), JSON.stringify({ schema: 1, asks: [ask(NOTION_TOOL, "claude_ai_Notion")] }));
    expect(await read()).toEqual({ ok: false, message: CONNECTORS_UNREADABLE });
  });
});

// BT-5g/T-0208 (DRM-1, SCH-2, EPI-2): the nightly learning step, driven by the fake clock in a named time zone (so no
// test depends on the machine's zone, and every test here runs on Windows, macOS and Linux; none is POSIX-only),
// against a fake runner whose starts are counted as a delta, a fake catch-up and a fake session list.
describe("the nightly learning step (DRM-1)", () => {
  interface LearningWorld {
    night: string | null;
    recordRefusal: string | null;
    precheck: { ok: true } | { ok: false; message: string };
    startAnswer: { ok: true; runId: string } | { ok: false; message: string };
    /** Answers the session list by the current time. */
    working: (now: Date) => WorkingRead | null;
    episodes: { last_turn: string }[];
    starts: Date[];
    order: string[];
    catchUps: number;
  }
  let lw: LearningWorld;
  const LIST_PASEO = { agents: { create: PASEO.agents.create, list: async () => ({}), ref: () => ({}) } };
  const RUN = { ok: true as const, runId: "20261213T030000Z-00000001" };

  function learningScheduler(timeZone: string): Scheduler {
    const base = makeDeps();
    return createScheduler({
      ...base,
      learning: {
        runner: {
          startLearning: async () => {
            lw.order.push("start");
            lw.starts.push(new Date());
            return lw.startAnswer;
          },
          precheck: async () => (lw.order.push("precheck"), lw.precheck),
        },
        catchUp: { run: async () => (lw.order.push("catch-up"), lw.catchUps++, { status: "done", listed: 0, read: 0, unchanged: 0, recorded: 0 }) },
        readNight: async () => ({ ok: true, night: lw.night }),
        recordNight: async (_settings, night) => {
          lw.order.push("record-night");
          if (lw.recordRefusal !== null) return lw.recordRefusal;
          lw.night = night;
          return null;
        },
        readEpisodes: async () => (lw.order.push("episodes"), lw.episodes),
        listWorking: async () => (lw.order.push("list"), lw.working(new Date())),
        timeZone,
      },
    });
  }
  const learningLogs = () => world.logs.filter((line) => line.includes("learning"));
  async function runFrom(at: string, timeZone: string, until: string): Promise<Scheduler> {
    vi.setSystemTime(new Date(at));
    const nightly = learningScheduler(timeZone);
    nightly.hold(LIST_PASEO);
    await vi.advanceTimersByTimeAsync(Date.parse(until) - Date.parse(at));
    await nightly.idle();
    return nightly;
  }
  const startsAt = () => lw.starts.map((d) => d.toISOString());
  let nightly: Scheduler | null = null;

  beforeEach(() => {
    lw = { night: "2026-12-12", recordRefusal: null, precheck: { ok: true }, startAnswer: RUN, working: () => ({ working: false, cut: false }), episodes: [], starts: [], order: [], catchUps: 0 };
    // The gather side has nothing to do: no switched-on connector.
    world.connectors = { ok: true, sources: [], waiting: [] };
  });
  afterEach(() => {
    nightly?.stop();
    nightly = null;
  });

  it("02:59 starts nothing and 03:00 starts once (UTC)", async () => {
    nightly = await runFrom("2026-12-13T02:58:00.000Z", "UTC", "2026-12-13T02:59:00.000Z");
    const before = lw.starts.length;
    await vi.advanceTimersByTimeAsync(TICK_MS);
    await nightly.idle();
    expect([before, startsAt()]).toEqual([0, ["2026-12-13T03:00:00.000Z"]]);
  });

  it("03:01 and 04:00 do not start a second run the same night (UTC)", async () => {
    nightly = await runFrom("2026-12-13T02:58:00.000Z", "UTC", "2026-12-13T04:30:00.000Z");
    expect([startsAt(), lw.night]).toEqual([["2026-12-13T03:00:00.000Z"], "2026-12-13"]);
  });

  it("the night is recorded before the run starts, after catch-up, the precheck and the quiet check (EPI-2)", async () => {
    nightly = await runFrom("2026-12-13T02:59:00.000Z", "UTC", "2026-12-13T03:01:00.000Z");
    expect(lw.order).toEqual(["catch-up", "precheck", "episodes", "list", "record-night", "start"]);
  });

  it("a night whose record cannot be written starts nothing and says why", async () => {
    lw.recordRefusal = "the state folder is not the Zaki folder's own";
    nightly = await runFrom("2026-12-13T02:59:00.000Z", "UTC", "2026-12-13T04:00:00.000Z");
    expect([lw.starts.length, learningLogs(), lw.order.filter((step) => step === "record-night").length]).toEqual([0, ["zaki-paseo: schedule: learning not started: the state folder is not the Zaki folder's own"], 1]);
  });

  it("working at 03:00 waits, then starts at the first quiet tick, after one catch-up", async () => {
    lw.working = (now) => ({ working: now.getTime() < Date.parse("2026-12-13T03:20:00.000Z"), cut: false });
    nightly = await runFrom("2026-12-13T02:59:00.000Z", "UTC", "2026-12-13T04:00:00.000Z");
    expect([startsAt(), lw.catchUps, learningLogs()]).toEqual([["2026-12-13T03:20:00.000Z"], 1, ["zaki-paseo: schedule: learning waits: he is working", "zaki-paseo: schedule: learning started"]]);
  });

  it("an episode turn under 30 minutes old counts as working: the run waits until it is 30 minutes old", async () => {
    lw.episodes = [{ last_turn: "2026-12-13T02:45:00.000Z" }];
    nightly = await runFrom("2026-12-13T02:59:00.000Z", "UTC", "2026-12-13T04:00:00.000Z");
    expect(startsAt()).toEqual(["2026-12-13T03:15:00.000Z"]);
  });

  it("still working at 05:00 skips the night with its reason on the 05:00 tick, once, and starts nothing", async () => {
    lw.working = () => ({ working: true, cut: false });
    nightly = await runFrom("2026-12-13T02:59:00.000Z", "UTC", "2026-12-13T05:00:00.000Z");
    const at0500 = [lw.starts.length, learningLogs(), lw.night];
    await vi.advanceTimersByTimeAsync(TICK_MS);
    await nightly.idle();
    expect([at0500, learningLogs().length]).toEqual([[
      0,
      ["zaki-paseo: schedule: learning waits: he is working", "zaki-paseo: schedule: learning skipped: he kept working"],
      "2026-12-13",
    ], 2]);
  });

  it("a first tick at 05:00 starts nothing: the night's window has closed", async () => {
    nightly = await runFrom("2026-12-13T04:59:00.000Z", "UTC", "2026-12-13T06:00:00.000Z");
    expect([lw.starts.length, lw.order]).toEqual([0, []]);
  });

  it("a first tick at 04:59 still starts: the window is open until 05:00", async () => {
    nightly = await runFrom("2026-12-13T04:58:00.000Z", "UTC", "2026-12-13T04:59:00.000Z");
    expect(startsAt()).toEqual(["2026-12-13T04:59:00.000Z"]);
  });

  it("a session list that cannot be read counts as working, with its own line, until 05:00", async () => {
    lw.working = () => null;
    nightly = await runFrom("2026-12-13T02:59:00.000Z", "UTC", "2026-12-13T05:01:00.000Z");
    expect([lw.starts.length, learningLogs()]).toEqual([
      0,
      ["zaki-paseo: schedule: learning waits: the session list could not be read", "zaki-paseo: schedule: learning skipped: he kept working"],
    ]);
  });

  it("a session list cut short at the page cap is judged on the rows listed and logged once", async () => {
    lw.working = () => ({ working: false, cut: true });
    nightly = await runFrom("2026-12-13T02:59:00.000Z", "UTC", "2026-12-13T04:00:00.000Z");
    expect([startsAt(), learningLogs()]).toEqual([["2026-12-13T03:00:00.000Z"], ["zaki-paseo: schedule: learning: session list cut short", "zaki-paseo: schedule: learning started"]]);
  });

  it.each([
    ["learning is off", LEARNING_OFF, "learning off"],
    ["a run is going (SCH-2)", ALREADY_LEARNING, "already running"],
    ["nothing is new", NOTHING_TO_LEARN, "nothing new"],
  ])("when %s the night is skipped with its fixed reason, once, and no session starts", async (_label, message, words) => {
    lw.precheck = { ok: false, message };
    nightly = await runFrom("2026-12-13T02:59:00.000Z", "UTC", "2026-12-13T04:30:00.000Z");
    expect([lw.starts.length, learningLogs(), lw.night, lw.order.filter((step) => step === "precheck").length]).toEqual([0, ["zaki-paseo: schedule: learning skipped: " + words], "2026-12-13", 1]);
  });

  it.each([
    [NOTHING_TO_LEARN, "zaki-paseo: schedule: learning skipped: nothing new"],
    ["Learning did not start: the work folder is a link.", "zaki-paseo: schedule: learning not started: Learning did not start: the work folder is a link."],
  ])("a start the runner refuses (%s) is logged by its words and not tried again that night", async (message, line) => {
    lw.startAnswer = { ok: false, message };
    nightly = await runFrom("2026-12-13T02:59:00.000Z", "UTC", "2026-12-13T04:30:00.000Z");
    expect([lw.starts.length, learningLogs()]).toEqual([1, [line]]);
  });

  it("each night's skip is logged again on the next night, not only the first time (rt1 B1)", async () => {
    lw.precheck = { ok: false, message: NOTHING_TO_LEARN };
    nightly = await runFrom("2026-12-13T02:59:00.000Z", "UTC", "2026-12-14T04:00:00.000Z");
    expect([lw.order.filter((step) => step === "precheck").length, learningLogs()]).toEqual([
      2,
      ["zaki-paseo: schedule: learning skipped: nothing new", "zaki-paseo: schedule: learning skipped: nothing new"],
    ]);
  });

  it("a wait logged one night is logged again the next night (rt1 B1)", async () => {
    lw.working = () => ({ working: true, cut: false });
    nightly = await runFrom("2026-12-13T02:59:00.000Z", "UTC", "2026-12-14T03:00:00.000Z");
    expect(learningLogs()).toEqual([
      "zaki-paseo: schedule: learning waits: he is working",
      "zaki-paseo: schedule: learning skipped: he kept working",
      "zaki-paseo: schedule: learning waits: he is working",
    ]);
  });

  it("a scheduler stopped while the night is being saved starts no session (rt1 S1)", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const base = makeDeps();
    vi.setSystemTime(new Date("2026-12-13T02:59:00.000Z"));
    const subject = createScheduler({
      ...base,
      learning: {
        ...base.learning,
        runner: { startLearning: async () => (lw.starts.push(new Date()), RUN), precheck: async () => ({ ok: true as const }) },
        readNight: async () => ({ ok: true, night: null }),
        recordNight: async () => (await held, null),
      },
    });
    subject.hold(LIST_PASEO);
    const before = lw.starts.length;
    await vi.advanceTimersByTimeAsync(TICK_MS);
    subject.stop();
    release();
    await subject.idle();
    expect(lw.starts.length - before).toBe(0);
  });

  it("a daemon started at 09:00 after a missed night starts nothing until the next 03:00", async () => {
    lw.night = "2026-12-11";
    nightly = await runFrom("2026-12-13T09:00:00.000Z", "UTC", "2026-12-14T02:59:30.000Z");
    const before = lw.starts.length;
    await vi.advanceTimersByTimeAsync(TICK_MS);
    await nightly.idle();
    expect([before, startsAt()]).toEqual([0, ["2026-12-14T03:00:00.000Z"]]);
  });

  it("a scheduler made again after tonight's run started (a plugin reload) starts nothing more that night", async () => {
    nightly = await runFrom("2026-12-13T02:59:00.000Z", "UTC", "2026-12-13T03:05:00.000Z");
    nightly.stop();
    const after = learningScheduler("UTC");
    after.hold(LIST_PASEO);
    await vi.advanceTimersByTimeAsync(HOUR);
    await after.idle();
    after.stop();
    expect(startsAt()).toEqual(["2026-12-13T03:00:00.000Z"]);
  });

  it("through the running plugin's own adapters, a reload inside the window starts nothing more: the night is in state/learning.json (rt1 B2)", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "zaki-t0208-night-"));
    const folder = path.join(dir, "Zaki");
    await mkdir(path.join(folder, "episodes"), { recursive: true });
    const quietPaseo = { agents: { create: PASEO.agents.create, list: async () => ({ entries: [], pageInfo: { hasMore: false } }), ref: () => ({}) } };
    const make = () => {
      const fake = makeDeps();
      const base = { readSettings: fake.readSettings, resolveFolder: () => ({ ok: true as const, folder }), storeFs: nodeStoreFs, now: () => new Date(), log: fake.log };
      const runner = {
        startLearning: async () => (lw.starts.push(new Date()), RUN),
        precheck: async () => ({ ok: true as const }),
      };
      return createScheduler(createSchedulerDeps(base, fake.gather, fake.compile, { runner, catchUp: { run: async () => ({ status: "already-running" as const }) }, timeZone: "UTC" }, NO_PREPARE, NO_CALENDAR));
    };
    const tick = async (subject: Scheduler) => {
      await vi.advanceTimersByTimeAsync(TICK_MS);
      await subject.idle();
    };
    try {
      vi.setSystemTime(new Date("2026-12-13T02:59:00.000Z"));
      const first = make();
      first.hold(quietPaseo);
      await tick(first);
      first.stop();
      const second = make();
      second.hold(quietPaseo);
      for (let i = 0; i < 5; i++) await tick(second);
      second.stop();
      const saved = JSON.parse(await readFile(path.join(folder, "state", "learning.json"), "utf8"));
      expect([startsAt(), saved]).toEqual([["2026-12-13T03:00:00.000Z"], { schema: 1, lastSuccess: null, night: "2026-12-13" }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("on the spring-forward day with no 03:00 (Europe/Kyiv, 2026-03-29) the first tick, at 04:00 local, starts once", async () => {
    lw.night = "2026-03-28";
    nightly = await runFrom("2026-03-28T23:58:00.000Z", "Europe/Kyiv", "2026-03-29T03:30:00.000Z");
    expect(startsAt()).toEqual(["2026-03-29T01:00:00.000Z"]);
  });

  it("on the US spring-forward day (America/New_York, 2026-03-08) 03:00 local starts once", async () => {
    lw.night = "2026-03-07";
    nightly = await runFrom("2026-03-08T06:58:00.000Z", "America/New_York", "2026-03-08T10:30:00.000Z");
    expect(startsAt()).toEqual(["2026-03-08T07:00:00.000Z"]);
  });

  it("on the fall-back day the hour 03:00 happens twice and the night still starts once (Europe/Kyiv, 2026-10-25)", async () => {
    lw.night = "2026-10-24";
    nightly = await runFrom("2026-10-24T23:58:00.000Z", "Europe/Kyiv", "2026-10-25T03:30:00.000Z");
    expect(startsAt()).toEqual(["2026-10-25T00:00:00.000Z"]);
  });

  it("a gather round still going at 03:00 does not hold the learning step", async () => {
    world.connectors = { ok: true, sources: ["notion"], waiting: [] };
    world.hang = { release: () => {} };
    vi.setSystemTime(new Date("2026-12-13T02:58:00.000Z"));
    nightly = learningScheduler("UTC");
    nightly.hold(LIST_PASEO);
    await vi.advanceTimersByTimeAsync(3 * TICK_MS);
    const started = startsAt();
    world.hang.release();
    expect([world.starts.length, started]).toEqual([1, ["2026-12-13T03:00:00.000Z"]]);
  });
});

// BT-5i/T-0269 (TRU-4, SET-2): the prepare step on the scheduler's tick. Its selection, order and cap are prepare/schedule.ts's
// (schedule.test.ts); here, that the tick hands it the settings read at that tick and the held Paseo object, never runs two
// at once, is not held by a gather round, logs its skip line once per change, and that the running plugin's wiring reaches
// a real record in a temporary folder.
describe("the prepare step on the tick (TRU-4)", () => {
  const SKIP = (line: string) => "zaki-paseo: schedule: " + line;

  it("each tick hands the step the settings read at that tick and the held Paseo object (SET-2)", async () => {
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    const first = world.settings;
    world.settings = { ...world.settings, prepareRunsPerDay: 1 };
    await advance(TICK_MS);
    expect([world.prepareCalls.length, world.prepareCalls[0]?.settings === first, world.prepareCalls[1]?.settings === world.settings, world.prepareCalls.every((call) => call.paseo === PASEO)]).toEqual([2, true, true, true]);
  });

  it("a step still going is never joined by a second; the tick after it ends starts the next", async () => {
    world.prepareHang = { release: () => {} };
    scheduler.hold(PASEO);
    await vi.advanceTimersByTimeAsync(5 * TICK_MS);
    const during = world.prepareCalls.length;
    world.prepareHang.release();
    world.prepareHang = null;
    await advance(TICK_MS);
    expect([during, world.prepareCalls.length]).toEqual([1, 2]);
  });

  it("a gather round still going does not hold the prepare step", async () => {
    world.hang = { release: () => {} };
    scheduler.hold(PASEO);
    await vi.advanceTimersByTimeAsync(3 * TICK_MS);
    const calls = world.prepareCalls.length;
    world.hang.release();
    expect([world.starts.length, calls]).toEqual([1, 3]);
  });

  it("a skip line is logged once while it stays the same, again after a run started, and when it changes", async () => {
    const none: PrepareStepResult = { started: false, line: "no prepare run: no task is waiting for one" };
    scheduler.hold(PASEO);
    for (const answer of [none, none, world.prepareAnswer, none, { started: false, line: "no prepare run: one is still going" } as PrepareStepResult]) {
      world.prepareAnswer = answer;
      await advance(TICK_MS);
    }
    expect(world.logs.filter((line) => line.includes("prepare"))).toEqual([SKIP(none.line), SKIP(none.line), SKIP("no prepare run: one is still going")]);
  });

  it("a scheduler stopped while the settings are read starts no step", async () => {
    const deps = makeDeps();
    let subject: Scheduler | null = null;
    subject = createScheduler({ ...deps, readSettings: async () => (subject?.stop(), { ok: true, settings: world.settings }) });
    subject.hold(PASEO);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    await subject.idle();
    expect(world.prepareCalls.length).toBe(0);
  });

  it("settings that cannot be read start no step and log why once", async () => {
    const deps = makeDeps();
    const broken = createScheduler({ ...deps, readSettings: async () => ({ ok: false, message: "The Zaki settings are invalid (x)." }) });
    try {
      broken.hold(PASEO);
      await vi.advanceTimersByTimeAsync(2 * TICK_MS);
      await broken.idle();
    } finally {
      broken.stop();
    }
    expect([world.prepareCalls.length, world.logs.filter((line) => line.includes("prepare"))]).toEqual([0, [SKIP("no prepare run: The Zaki settings are invalid (x).")]]);
  });

  // T-0269 rt1 S1: the step asks this just before it writes its row, so a stop during its reads starts no run.
  it("the step is told the scheduler runs until stop, and not after", async () => {
    world.prepareHang = { release: () => {} };
    scheduler.hold(PASEO);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    const live = world.prepareCalls[0]?.live;
    const before = live?.();
    scheduler.stop();
    const after = live?.();
    world.prepareHang.release();
    world.prepareHang = null;
    expect([before, after]).toEqual([true, false]);
  });

  it("no step starts after stop", async () => {
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    scheduler.stop();
    await advance(5 * TICK_MS);
    expect(world.prepareCalls.length).toBe(1);
  });

  it("the running plugin's wiring writes the row in the folder the settings name before the run and logs with the schedule prefix", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "zaki-t0269-wiring-"));
    const zaki = path.join(dir, "Zaki");
    await mkdir(path.join(zaki, "tasks"), { recursive: true });
    const { createPage, setTrust } = await import("../task-types/store");
    const { writeTask } = await import("../tasks/store");
    const made = await createPage(zaki, { name: "Kitchen quote", partOf: null, episodes: [] }, undefined, () => new Date("2026-12-01T09:00:00.000Z"));
    if (!made.ok || !(await setTrust(zaki, made.slug, "finished-work", undefined, () => new Date("2026-12-01T09:00:00.000Z"))).ok) throw new Error("fixture page");
    const id = "t-00000000000a";
    const written = await writeTask(zaki, {
      id,
      title: "Quote",
      status: "todo",
      created: "2026-12-01T09:00:00.000Z",
      updated: "2026-12-01T09:00:00.000Z",
      due: null,
      sources: [{ note: "sources/gmail/20261201T090000Z-0000000a/item-0001.md", link: "https://mail.example.test/t/1", quote: "q", author: "Sam" }],
      related: [],
      session: null,
      rejectReason: null,
      rejectNote: null,
      project: null,
      proposed_project: null,
      task_type: made.slug,
      kept: "2026-12-01T10:00:00.000Z",
      brief: "b",
      nextStep: "n",
    });
    if (!written.ok) throw new Error("fixture task");
    world.connectors = { ok: true, sources: [], waiting: [] };
    const asked: { input: PrepareInput; rows: unknown; paseo: unknown }[] = [];
    const runner = {
      run: async (input: PrepareInput, paseo: unknown): Promise<PrepareOutcome> => {
        asked.push({ input, paseo, rows: JSON.parse(await readFile(path.join(zaki, "state", "prepare-runs.json"), "utf8")).runs });
        return { started: false, message: "synthetic" };
      },
    };
    const fake = makeDeps();
    const base = { readSettings: fake.readSettings, resolveFolder: () => ({ ok: true as const, folder: zaki }), storeFs: nodeStoreFs, now: () => new Date(), log: fake.log };
    const wired = createScheduler(createSchedulerDeps(base, fake.gather, fake.compile, { ...fake.learning, timeZone: "UTC" }, { runner }, NO_CALENDAR));
    try {
      wired.hold(PASEO);
      await vi.advanceTimersByTimeAsync(TICK_MS);
      await wired.idle();
    } finally {
      wired.stop();
      await rm(dir, { recursive: true, force: true });
    }
    const at = new Date(T0.getTime() + TICK_MS).toISOString();
    expect([asked.map((call) => [call.input.zakiFolder, call.input.taskId, call.input.settings === world.settings, call.paseo === PASEO, call.rows]), world.logs.filter((line) => line.includes("prepare"))]).toEqual([
      [[zaki, id, true, true, [{ task: id, day: "2026-12-02", at, ended: null }]]],
      [SKIP(`prepare run started for ${id}`), SKIP(`prepare run for ${id} ended refused`)],
    ]);
  });
});

// BT-6c/T-0295 (CAL-3, SET-2): the calendar step on the scheduler's tick. When a pull is due is calendar/schedule.ts's
// (its own test file); here, that the tick hands it the settings read at that tick and the held Paseo object, never runs two
// steps at once, is not held by a gather round, logs a line once per change, and that the running plugin's wiring reaches it.
describe("the calendar step on the tick (CAL-3)", () => {
  const LINE = (line: string) => "zaki-paseo: schedule: " + line;

  it("each tick hands the step the settings read at that tick and the held Paseo object (SET-2)", async () => {
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    const first = world.settings;
    world.settings = { ...world.settings, calendarIntervalHours: 1 };
    await advance(TICK_MS);
    expect(world.calendarCalls.map((call) => [call.settings === first, call.settings === world.settings, call.paseo === PASEO])).toEqual([[true, false, true], [false, true, true]]);
  });

  it("a step still going is never joined by a second, and idle waits for it", async () => {
    let release = () => {};
    world.calendarStep = () => new Promise<void>((resolve) => (release = resolve));
    scheduler.hold(PASEO);
    await vi.advanceTimersByTimeAsync(5 * TICK_MS);
    const during = world.calendarCalls.length;
    let idle = false;
    const waited = scheduler.idle().then(() => (idle = true));
    await vi.advanceTimersByTimeAsync(0);
    const before = idle;
    world.calendarStep = async () => {};
    release();
    await waited;
    await advance(TICK_MS);
    expect([during, before, idle, world.calendarCalls.length]).toEqual([1, false, true, 2]);
  });

  it("a gather round still going does not hold the calendar step", async () => {
    world.hang = { release: () => {} };
    scheduler.hold(PASEO);
    await vi.advanceTimersByTimeAsync(3 * TICK_MS);
    const calls = world.calendarCalls.length;
    world.hang.release();
    expect([world.starts.length, calls]).toEqual([1, 3]);
  });

  it("a line is logged once while it stays the same, and again after the step cleared it", async () => {
    scheduler.hold(PASEO);
    for (const line of ["calendar alpha x", "calendar alpha x", null, "calendar alpha x"]) {
      world.calendarStep = async (note) => note("calendar alpha", line);
      await advance(TICK_MS);
    }
    expect(world.logs.filter((line) => line.includes("calendar"))).toEqual([LINE("calendar alpha x"), LINE("calendar alpha x")]);
  });

  it("a step that throws is logged and does not stop the next one", async () => {
    world.calendarStep = async () => Promise.reject(new Error("boom"));
    scheduler.hold(PASEO);
    await advance(2 * TICK_MS);
    expect([world.calendarCalls.length, world.logs.filter((line) => line.includes("calendar"))]).toEqual([2, [LINE("calendar step failed: boom")]]);
  });

  it("no step starts after stop, or when the settings cannot be read or the scheduler stops while they are, and a step's live answer turns false at stop", async () => {
    scheduler.hold(PASEO);
    await advance(TICK_MS);
    const live = world.calendarCalls[0]?.live;
    const before = live?.();
    scheduler.stop();
    await advance(5 * TICK_MS);
    const broken = createScheduler({ ...makeDeps(), readSettings: async () => ({ ok: false, message: "WHY" }) });
    let stopping: Scheduler | null = null;
    stopping = createScheduler({ ...makeDeps(), readSettings: async () => (stopping?.stop(), { ok: true, settings: world.settings }) });
    broken.hold(PASEO);
    stopping.hold(PASEO);
    await vi.advanceTimersByTimeAsync(TICK_MS);
    await Promise.all([broken.idle(), stopping.idle()]);
    broken.stop();
    expect([before, live?.(), world.calendarCalls.length, world.logs.filter((line) => line.includes("calendar"))]).toEqual([true, false, 1, [LINE("no calendar pull: WHY")]]);
  });

  it("the running plugin's wiring starts a scheduled pull of a switched-on connector with the held Paseo object", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "zaki-t0295-wiring-"));
    const zaki = path.join(dir, "Zaki");
    await mkdir(path.join(zaki, "state"), { recursive: true });
    await writeFile(path.join(zaki, "state", "connectors.json"), JSON.stringify({ schema: 1, switchedOn: ["claude_ai_Alpha"], rulings: [] }));
    const asked: unknown[] = [];
    const runner = { startPull: async (connector: string, startedBy: string, paseo: unknown) => (asked.push([connector, startedBy, paseo === PASEO]), { outcome: "started" as const }), isReading: () => false, lastStarted: () => null };
    const fake = makeDeps();
    const base = { readSettings: fake.readSettings, resolveFolder: () => ({ ok: true as const, folder: zaki }), storeFs: nodeStoreFs, now: () => new Date(), log: fake.log };
    const wired = createScheduler(createSchedulerDeps(base, fake.gather, fake.compile, { ...fake.learning, timeZone: "UTC" }, NO_PREPARE, { runner }));
    try {
      wired.hold(PASEO);
      await vi.advanceTimersByTimeAsync(TICK_MS);
      await wired.idle();
    } finally {
      wired.stop();
      await rm(dir, { recursive: true, force: true });
    }
    expect(asked).toEqual([["alpha", "schedule", true]]);
  });
});
