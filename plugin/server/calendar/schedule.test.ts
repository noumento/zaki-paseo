// BT-6c/T-0295 (CAL-3, SET-6): when the schedule starts a pull. A fake runner records the starts; the stored calendars,
// the switches and the asks are real files in a temporary Zaki folder. The clock is passed in.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StoredCalendar } from "../../shared/calendar";
import { zakiSettingsSchema } from "../../shared/settings";
import { readAsks, recordAsk, setRuling } from "../connectors/store";
import { nodeStoreFs } from "../runs-store";
import { readScheduledConnectors } from "../schedule/scheduler";
import type { PullStart } from "./run";
import { type CalendarStep, createCalendarStep } from "./schedule";
import { writeStoredCalendar } from "./store";

const T0 = Date.parse("2026-12-21T09:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const PASEO = { agents: { create: async () => Promise.reject(new Error("the step never creates a session itself")) } };

let zaki: string;
let now: number;
let starts: string[];
let answer: PullStart;
let reading: Set<string>;
let memory: Map<string, number>;
let notes: [string, string | null][];
let step: CalendarStep;
let folderRefusal: string | null;
beforeEach(async () => {
  zaki = await mkdtemp(path.join(os.tmpdir(), "zaki-t0295-schedule-"));
  await mkdir(path.join(zaki, "state"));
  await switchOn("claude_ai_Alpha");
  [now, starts, answer, reading, memory, notes] = [T0, [], { outcome: "started" }, new Set(), new Map(), []];
  folderRefusal = null;
  step = createCalendarStep({
    resolveFolder: () => (folderRefusal === null ? { ok: true, folder: zaki } : { ok: false, message: folderRefusal }),
    store: { fs: nodeStoreFs, now: () => new Date(now) },
    runner: {
      startPull: async (connector, startedBy, paseo) => (starts.push(`${connector} ${startedBy} ${paseo === PASEO}`), answer),
      isReading: (connector) => reading.has(connector),
      lastStarted: (connector) => memory.get(connector) ?? null,
    },
  });
});
afterEach(async () => {
  await rm(zaki, { recursive: true, force: true });
});
const switchOn = (...servers: string[]) => writeFile(path.join(zaki, "state", "connectors.json"), JSON.stringify({ schema: 1, switchedOn: servers, rulings: [] }));
const saved = (startedAt: number, over: { connector?: string; status?: "succeeded" | "failed" | "no_calendar" } = {}) => {
  const at = new Date(startedAt).toISOString();
  const value: StoredCalendar = { schema: 1, connector: over.connector ?? "alpha", readAt: null, events: [], lastPull: { runId: "20261221T090000Z-00000001", startedBy: "schedule", startedAt: at, endedAt: at, status: over.status ?? "failed", dropped: 0 } };
  return writeStoredCalendar(zaki, value, { fs: nodeStoreFs, now: () => new Date(startedAt) });
};
const ask = (tool: string, server: string, job: string) => ({ tool: `mcp__${server}__${tool}`, server, job, at: new Date(T0).toISOString(), description: null });
const writeAsks = (...asks: unknown[]) => writeFile(path.join(zaki, "state", "connector-asks.json"), JSON.stringify({ schema: 1, asks }));
/** One tick at `at`, with the interval in hours; answers how many pulls it started. */
async function tick(at: number, hours = 3, live = () => true): Promise<number> {
  now = at;
  const before = starts.length;
  await step.step(zakiSettingsSchema.parse({ calendarIntervalHours: hours }), PASEO, live, (key, line) => void notes.push([key, line]));
  return starts.length - before;
}

describe("when a pull is due (CAL-3)", () => {
  it("a connector with no stored calendar is due at once, as a scheduled pull with the held paseo", async () => {
    expect([await tick(T0), starts]).toEqual([1, ["alpha schedule true"]]);
  });

  it("a connector is due one interval after its last pull started, and not a minute before", async () => {
    await saved(T0);
    expect([await tick(T0 + 3 * HOUR - 60_000), await tick(T0 + 3 * HOUR)]).toEqual([0, 1]);
  });

  it("a start the runner remembers counts even when nothing could be stored, so the pull does not run every minute", async () => {
    memory.set("alpha", T0);
    expect([await tick(T0 + 60_000), await tick(T0 + 3 * HOUR)]).toEqual([0, 1]);
  });

  it("a connector being read is not started again", async () => {
    reading.add("alpha");
    expect(await tick(T0)).toBe(0);
  });

  it("a connector marked no calendar is never due, while one beside it that failed is", async () => {
    await switchOn("claude_ai_Alpha", "claude_ai_Beta");
    await saved(T0, { status: "no_calendar" });
    await saved(T0, { connector: "beta" });
    await tick(T0 + 100 * HOUR);
    expect(starts).toEqual(["beta schedule true"]);
  });

  it("no pull starts for a connector that is switched off, or once the scheduler has stopped", async () => {
    const stopped = await tick(T0, 3, () => false);
    await switchOn();
    expect([stopped, await tick(T0)]).toEqual([0, 0]);
  });

  it("a last pull dated later than now, from a clock set back, does not hold the next one", async () => {
    await saved(T0 + 48 * HOUR);
    memory.set("alpha", T0 + 47 * HOUR);
    expect(await tick(T0)).toBe(1);
  });

  it("a stored calendar it cannot read is due, so a good pull can replace it", async () => {
    await writeFile(path.join(zaki, "state", "calendar-alpha.json"), "{");
    expect(await tick(T0)).toBe(1);
  });
});

describe("changing the interval starts nothing by itself (SET-6, ruling Q2)", () => {
  it("a pull that only the change made due waits one new interval from the change", async () => {
    await saved(T0);
    const ticks = [await tick(T0 + 5 * HOUR, 24), await tick(T0 + 5 * HOUR + 60_000, 1), await tick(T0 + 6 * HOUR, 1), await tick(T0 + 6 * HOUR + 60_000, 1)];
    expect(ticks).toEqual([0, 0, 0, 1]);
  });

  it("a change that leaves the pull not yet due does not move it", async () => {
    await saved(T0);
    const ticks = [await tick(T0 + HOUR, 24), await tick(T0 + HOUR + 60_000, 4), await tick(T0 + 4 * HOUR - 60_000, 4), await tick(T0 + 4 * HOUR, 4)];
    expect(ticks).toEqual([0, 0, 0, 1]);
  });

  it("the first settings it sees are not a change", async () => {
    await saved(T0);
    expect(await tick(T0 + 5 * HOUR, 1)).toBe(1);
  });
});

describe("a question waiting for her answer (SRC-8, ruling Q1)", () => {
  it("a calendar question holds only its own connector's pull, and other jobs' questions hold none", async () => {
    await switchOn("claude_ai_Alpha", "claude_ai_Beta", "claude_ai_Gamma");
    await writeAsks(ask("find", "claude_ai_Alpha", "calendar"), ask("find", "claude_ai_Beta", "gather"), ask("find", "claude_ai_Gamma", "prep"));
    await tick(T0);
    expect([starts, notes.filter(([, line]) => line !== null)]).toEqual([["beta schedule true", "gamma schedule true"], [["calendar alpha", "calendar alpha skipped: a question about one of its tools is waiting for your answer on the Zaki screen"]]]);
  });

  const FIND = "mcp__claude_ai_Alpha__find";
  const store = () => ({ fs: nodeStoreFs, now: () => new Date(T0) });
  /** What waits, read by both schedules from the files on disk: the gather, and the calendar pull. */
  const held = async () => {
    const gathers = await readScheduledConnectors(zaki, [], store());
    return { gather: gathers.ok && gathers.waiting.includes("alpha"), calendar: (await tick(T0)) === 0 };
  };
  it.each([
    [["gather"], { gather: true, calendar: false }],
    [["onboarding"], { gather: true, calendar: false }],
    [["calendar"], { gather: false, calendar: true }],
    [["prep"], { gather: false, calendar: false }],
    [["calendar", "gather"], { gather: true, calendar: true }],
    [["gather", "calendar"], { gather: true, calendar: true }],
    [["prep", "gather"], { gather: true, calendar: false }],
    [["gather", "prep"], { gather: true, calendar: false }],
    [["prep", "calendar"], { gather: false, calendar: true }],
    [["calendar", "prep"], { gather: false, calendar: true }],
    [["prep", "calendar", "gather"], { gather: true, calendar: true }],
  ] as const)("one tool asked by %j is one question, and holds each job that raised it (SRC-8, CAL-3, T-0307)", async (jobs, waits) => {
    for (const job of jobs) await recordAsk(zaki, { tool: FIND, job }, store());
    expect([(await readAsks(zaki)).asks.length, await held()]).toEqual([1, waits]);
  });

  it.each([
    ["gather", "prep", { gather: true, calendar: false }],
    ["prep", "gather", { gather: true, calendar: false }],
    ["calendar", "prep", { gather: false, calendar: true }],
    ["prep", "calendar", { gather: false, calendar: true }],
  ] as const)("two questions on one connector, from %s and then %s, hold what either one holds (T-0307)", async (first, second, waits) => {
    await recordAsk(zaki, { tool: FIND, job: first }, store());
    await recordAsk(zaki, { tool: "mcp__claude_ai_Alpha__read", job: second }, store());
    expect([(await readAsks(zaki)).asks.length, await held()]).toEqual([2, waits]);
  });

  it.each(["allow", "never"] as const)("her answer %s to a question from several jobs releases them all (T-0307)", async (reply) => {
    for (const job of ["calendar", "gather", "prep"] as const) await recordAsk(zaki, { tool: FIND, job }, store());
    const before = await held();
    const ruled = await setRuling(zaki, [], FIND, reply, store());
    expect([before, ruled.ok, (await readAsks(zaki)).asks, await held()]).toEqual([{ gather: true, calendar: true }, true, [], { gather: false, calendar: false }]);
  });

  it("a question she has answered holds nothing", async () => {
    await writeFile(path.join(zaki, "state", "connectors.json"), JSON.stringify({ schema: 1, switchedOn: ["claude_ai_Alpha"], rulings: [{ tool: "mcp__claude_ai_Alpha__find", answer: "allow", at: new Date(T0).toISOString() }] }));
    await writeAsks(ask("find", "claude_ai_Alpha", "calendar"));
    expect(await tick(T0)).toBe(1);
  });

  it("questions that cannot be read hold every pull", async () => {
    await writeFile(path.join(zaki, "state", "connector-asks.json"), "{");
    expect(await tick(T0)).toBe(0);
  });
});

describe("what the step says (SCH-11)", () => {
  it("a Zaki folder it cannot use starts nothing and says why", async () => {
    folderRefusal = "WHY";
    expect([await tick(T0), notes]).toEqual([0, [["calendar", "no calendar pull: WHY"]]]);
  });

  it("a refused start, and unreadable switches, are each noted; a start clears the connector's note", async () => {
    answer = { outcome: "refused", message: "WHY" };
    await tick(T0);
    answer = { outcome: "started" };
    await tick(T0);
    await writeFile(path.join(zaki, "state", "connectors.json"), "{");
    await tick(T0);
    expect(notes).toEqual([
      ["calendar", null],
      ["calendar alpha", "calendar alpha not started: WHY"],
      ["calendar", null],
      ["calendar alpha", null],
      ["calendar", "no calendar pull: Zaki cannot read the file where it keeps your tool switches and your answers. Until it is fixed, Zaki reads none of your tools."],
    ]);
  });
});
