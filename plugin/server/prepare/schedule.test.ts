// BT-5i/T-0269 (TRU-4, SET): which task a prepare run starts for, in what order, within the daily cap, and the run record
// state/prepare-runs.json written before each run starts. A temporary Zaki folder whose tasks and kinds of work are written
// by their production writers (writeTask, createPage, setTrust, setStatus); the runner is a recording fake, so no folder
// or session is made. Every expected line is typed out here, never built from the module under test.
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { zakiSettingsSchema, type ZakiSettings } from "../../shared/settings";
import type { TaskTypePage } from "../../shared/task-types";
import type { Task } from "../../shared/tasks";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { createPage, setStatus, setTrust } from "../task-types/store";
import { writeTask } from "../tasks/store";
import type { PrepareInput, PrepareOutcome, PreparePaseo } from "./run";
import { createPrepareStep, type PrepareRunRow, type PrepareStepDeps } from "./schedule";

const LIMIT = 20 * 60 * 1000;
const SET_AT = new Date("2026-12-14T09:00:00.000Z");
const DAY1 = new Date("2026-12-15T10:00:00.000Z");
const DAY2 = new Date("2026-12-16T10:00:00.000Z");
const SETTINGS: ZakiSettings = zakiSettingsSchema.parse({});
const PASEO: PreparePaseo = { agents: { create: async () => { throw new Error("the fake runner never creates a session"); } } };

const FINISHED = "kitchen-quote";
const SUGGEST = "board-pack";
const CHECK_INS = "invoice-run";
const OFF = "site-visit";

const NO_RUN = "no prepare run: ";
const LINE_OFF = "prepare runs are off (Prepare runs a day is 0)";
const LINE_UNREADABLE = NO_RUN + "Zaki cannot read its prepare runs (state/prepare-runs.json in the Zaki folder)";
const LINE_BUSY = NO_RUN + "one is still going";
const LINE_CAPPED = NO_RUN + "today's prepare runs are used; the next one waits for tomorrow";
const LINE_NONE = NO_RUN + "no task is waiting for one";
const LINE_UNWRITTEN = NO_RUN + "its record could not be written";
const LINE_STOPPING = NO_RUN + "Zaki is stopping";

let root: string;
let zaki: string;
let clock: Date;

const id = (n: number) => `t-0000000000${n.toString(16).padStart(2, "0")}`;
const recordFile = () => path.join(zaki, "state", "prepare-runs.json");
const readRows = (): PrepareRunRow[] => JSON.parse(readFileSync(recordFile(), "utf8")).runs;

/** A task kept at the given time (after SET_AT), in To do, on the finished-work kind of work. */
function task(n: number, kept: string, over: Partial<Task> = {}): Task {
  return {
    id: id(n),
    title: `Task ${n}`,
    status: "todo",
    created: "2026-12-10T09:00:00.000Z",
    updated: "2026-12-10T09:00:00.000Z",
    due: null,
    sources: [{ note: "sources/gmail/20261210T090000Z-0000000a/item-0001.md", link: "https://mail.example.test/t/1", quote: "Quote please.", author: "Sam Lee" }],
    related: [],
    session: null,
    rejectReason: null,
    rejectNote: null,
    project: null,
    proposed_project: null,
    task_type: FINISHED,
    kept,
    brief: "A brief.",
    nextStep: "A next step.",
    ...over,
  };
}

async function put(...tasks: Task[]): Promise<void> {
  for (const value of tasks) {
    const written = await writeTask(zaki, value);
    if (!written.ok) throw new Error("fixture task not written: " + JSON.stringify(written));
  }
}

async function page(name: string, level: TaskTypePage["trust"] | null): Promise<string> {
  const made = await createPage(zaki, { name, partOf: null, episodes: [] }, undefined, () => SET_AT);
  if (!made.ok) throw new Error("fixture page not made");
  if (level !== null && !(await setTrust(zaki, made.slug, level, undefined, () => SET_AT)).ok) throw new Error("fixture trust not set");
  return made.slug;
}

async function putRows(rows: PrepareRunRow[]): Promise<void> {
  await mkdir(path.join(zaki, "state"), { recursive: true });
  await writeFile(recordFile(), JSON.stringify({ schema: 1, runs: rows }, null, 2) + "\n");
}

const ok = (): PrepareOutcome => ({
  started: true,
  runId: "20261215T100000Z-00000001",
  runFolder: "/x",
  realRunFolder: "/x",
  ending: { status: "succeeded", reason: null },
  usage: null,
  copied: null,
});
const failed = (status: "failed" | "timed_out" = "failed"): PrepareOutcome => ({ ...ok(), ending: { status, reason: "synthetic" } } as PrepareOutcome);
const refused = (): PrepareOutcome => ({ started: false, message: "The prepare run did not start: the task already has drafts." });

interface Harness {
  step(settings?: ZakiSettings, live?: () => boolean): ReturnType<ReturnType<typeof createPrepareStep>["step"]>;
  /** Each run the step asked for, with the record rows on disk when it asked. */
  calls: { input: PrepareInput; paseo: PreparePaseo; rowsAtCall: PrepareRunRow[] | string }[];
  logs: string[];
  /** The next outcomes, in order; the default is a run that succeeded. */
  outcomes: (PrepareOutcome | (() => Promise<PrepareOutcome>))[];
}

function harness(over: Partial<PrepareStepDeps> = {}): Harness {
  const calls: Harness["calls"] = [];
  const logs: string[] = [];
  const outcomes: Harness["outcomes"] = [];
  const deps: PrepareStepDeps = {
    resolveFolder: () => ({ ok: true, folder: zaki }),
    runner: {
      run: async (input, paseo) => {
        let rowsAtCall: PrepareRunRow[] | string;
        try {
          rowsAtCall = readRows();
        } catch {
          rowsAtCall = "no record";
        }
        calls.push({ input, paseo, rowsAtCall });
        const next = outcomes.shift() ?? ok();
        return typeof next === "function" ? next() : next;
      },
    },
    fs: nodeStoreFs,
    now: () => clock,
    timeZone: "UTC",
    limitMs: LIMIT,
    log: (line) => void logs.push(line),
    ...over,
  };
  const step = createPrepareStep(deps);
  return { calls, logs, outcomes, step: (settings = SETTINGS, live = () => true) => step.step(settings, PASEO, live) };
}

const startedIds = (h: Harness) => h.calls.map((call) => call.input.taskId);

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0269-schedule-"));
  zaki = path.join(root, "Zaki");
  await mkdir(path.join(zaki, "tasks"), { recursive: true });
  expect(await page("Kitchen quote", "finished-work")).toBe(FINISHED);
  // Set to check-ins and back, so the suggest page carries a trust_set line and only its level can refuse it (setting the
  // level a page already has writes nothing; mutation run 1, row E7).
  expect(await page("Board pack", "check-ins")).toBe(SUGGEST);
  if (!(await setTrust(zaki, SUGGEST, "suggest", undefined, () => SET_AT)).ok) throw new Error("fixture trust not set");
  expect(await page("Invoice run", "check-ins")).toBe(CHECK_INS);
  expect(await page("Site visit", "finished-work")).toBe(OFF);
  if (!(await setStatus(zaki, OFF, "off")).ok) throw new Error("fixture page not turned off");
  clock = new Date(DAY1);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("TRU-4: which task is prepared", () => {
  it("a task kept after the level was set, in To do on a finished-work kind of work, is started with the settings and Paseo it was handed", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    const h = harness();
    const settings = zakiSettingsSchema.parse({ models: { learning: "claude/claude-opus-5-5" } });
    const result = await h.step(settings);
    expect([result, h.calls.length, h.calls[0]?.input, h.calls[0]?.input.settings === settings, h.calls[0]?.paseo === PASEO]).toEqual([
      { started: true, taskId: id(1), ended: "succeeded" },
      1,
      { zakiFolder: zaki, settings, taskId: id(1) },
      true,
      true,
    ]);
  });

  // Each subject is kept earlier than the control, so it would go first if its guard were gone.
  it.each<[string, Partial<Task>, (() => Promise<void>)?]>([
    ["no kept time", { kept: undefined }],
    ["kept before the level was set", { kept: "2026-12-14T08:00:00.000Z" }],
    ["a suggest kind of work", { task_type: SUGGEST }],
    ["a check-ins kind of work", { task_type: CHECK_INS }],
    ["a kind of work turned off", { task_type: OFF }],
    ["a kind of work with no page", { task_type: "no-such-kind" }],
    ["no kind of work", { task_type: undefined }],
    ["status triage", { status: "triage" }],
    ["status in progress", { status: "in_progress", session: "agent-1" }],
    ["status done", { status: "done" }],
    ["a drafts key", { drafts: ["what-i-did.md"] }],
    ["a session (started, then Done, then back to To do)", { session: "agent-1" }],
    // The Human's ruling of 2026-12-15, "Skip started tasks": started then moved back to To do drops the session.
    ["a started time (started, then moved back to To do)", { started: "2026-12-14T12:00:00.000Z" }],
    ["a drafts/{id} folder and no drafts key", {}, async () => mkdir(path.join(zaki, "drafts", id(1)), { recursive: true }).then(() => undefined)],
    ["a file named drafts/{id}", {}, async () => mkdir(path.join(zaki, "drafts"), { recursive: true }).then(() => writeFile(path.join(zaki, "drafts", id(1)), "x"))],
  ])("a task with %s is skipped and the newer eligible task is started", async (_, over, arrange) => {
    await put(task(1, "2026-12-14T10:00:00.000Z", over), task(2, "2026-12-14T11:00:00.000Z"));
    await arrange?.();
    const h = harness();
    await h.step();
    expect(startedIds(h)).toEqual([id(2)]);
  });

  it("a plain file named drafts (the drafts check cannot run: ENOTDIR) leaves every task out", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    await writeFile(path.join(zaki, "drafts"), "x");
    const h = harness();
    expect([await h.step(), h.calls.length]).toEqual([{ started: false, line: LINE_NONE }, 0]);
  });

  it("a page at finished work with no trust_set line (a level he never set) is skipped", async () => {
    const pageFile = path.join(zaki, "know-how", "task-types", `${FINISHED}.md`);
    await writeFile(pageFile, readFileSync(pageFile, "utf8").replace(/^trust_set: .*\n/m, ""));
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    const h = harness();
    expect([await h.step(), h.calls.length]).toEqual([{ started: false, line: LINE_NONE }, 0]);
  });

  it("with no eligible task nothing starts, nothing is recorded, and the step says so", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z", { status: "done" }));
    const h = harness();
    expect([await h.step(), h.calls.length, existsSync(recordFile())]).toEqual([{ started: false, line: LINE_NONE }, 0, false]);
  });
});

describe("TRU-4: the order", () => {
  it("a task never tried goes before an older task whose run failed", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"), task(2, "2026-12-14T11:00:00.000Z"));
    await putRows([{ task: id(1), day: "2026-12-14", at: "2026-12-14T15:00:00.000Z", ended: "failed" }]);
    const h = harness();
    await h.step();
    expect(startedIds(h)).toEqual([id(2)]);
  });

  it("among tasks never tried the earliest kept goes first, whatever the ids", async () => {
    await put(task(1, "2026-12-14T12:00:00.000Z"), task(2, "2026-12-14T10:00:00.000Z"), task(3, "2026-12-14T11:00:00.000Z"));
    const h = harness();
    await h.step();
    expect(startedIds(h)).toEqual([id(2)]);
  });

  it("two tasks kept at the same moment go by task id", async () => {
    await put(task(3, "2026-12-14T10:00:00.000Z"), task(2, "2026-12-14T10:00:00.000Z"));
    const h = harness();
    await h.step();
    expect(startedIds(h)).toEqual([id(2)]);
  });

  it("among tasks whose runs failed the earliest kept goes first", async () => {
    await put(task(1, "2026-12-14T12:00:00.000Z"), task(2, "2026-12-14T10:00:00.000Z"));
    await putRows([
      { task: id(2), day: "2026-12-14", at: "2026-12-14T15:00:00.000Z", ended: "failed" },
      { task: id(1), day: "2026-12-14", at: "2026-12-14T16:00:00.000Z", ended: "failed" },
    ]);
    const h = harness();
    await h.step();
    expect(startedIds(h)).toEqual([id(2)]);
  });

  it("a task whose run failed today is not tried again today, and is tried tomorrow", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    const h = harness();
    h.outcomes.push(failed());
    const first = await h.step();
    clock = new Date(DAY1.getTime() + 2 * 60 * 60 * 1000);
    const later = await h.step();
    clock = new Date(DAY2);
    const tomorrow = await h.step();
    expect([first, later, tomorrow, startedIds(h)]).toEqual([
      { started: true, taskId: id(1), ended: "failed" },
      { started: false, line: LINE_NONE },
      { started: true, taskId: id(1), ended: "succeeded" },
      [id(1), id(1)],
    ]);
  });

  it("a timed-out run is recorded as failed", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    const h = harness();
    h.outcomes.push(failed("timed_out"));
    await h.step();
    expect(readRows()).toEqual([{ task: id(1), day: "2026-12-15", at: DAY1.toISOString(), ended: "failed" }]);
  });

  // T-0262 rt2 Nit 4: a task the runner refuses every time must not hold the front of the queue.
  it("a task the runner refuses is recorded as refused, the next step starts the newer task, and the day after it waits behind a task never tried", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"), task(2, "2026-12-14T11:00:00.000Z"));
    const h = harness();
    h.outcomes.push(refused());
    const first = await h.step();
    const second = await h.step();
    clock = new Date(DAY2);
    await put(task(3, "2026-12-15T12:00:00.000Z"));
    h.outcomes.push(refused());
    await h.step();
    expect([first, second, startedIds(h), readRows()[0]]).toEqual([
      { started: true, taskId: id(1), ended: "refused" },
      { started: true, taskId: id(2), ended: "succeeded" },
      [id(1), id(2), id(3)],
      { task: id(1), day: "2026-12-15", at: DAY1.toISOString(), ended: "refused" },
    ]);
  });
});

describe("TRU-4, SET: the daily cap", () => {
  it("with the default cap of 2 the third task of a day waits for tomorrow", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"), task(2, "2026-12-14T11:00:00.000Z"), task(3, "2026-12-14T12:00:00.000Z"));
    const h = harness();
    await h.step();
    await h.step();
    const third = await h.step();
    clock = new Date(DAY2);
    await h.step();
    expect([third, startedIds(h)]).toEqual([{ started: false, line: LINE_CAPPED }, [id(1), id(2), id(3)]]);
  });

  it("a cap of 1 stops after one run, so the cap comes from the settings handed in", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"), task(2, "2026-12-14T11:00:00.000Z"));
    const h = harness();
    const one = zakiSettingsSchema.parse({ prepareRunsPerDay: 1 });
    await h.step(one);
    expect([await h.step(one), startedIds(h)]).toEqual([{ started: false, line: LINE_CAPPED }, [id(1)]]);
  });

  it("a cap of 0 starts none, reads no task and writes no record", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    const h = harness({ resolveFolder: () => { throw new Error("prepare runs are off: the folder is never resolved"); } });
    expect([await h.step(zakiSettingsSchema.parse({ prepareRunsPerDay: 0 })), h.calls.length, existsSync(recordFile())]).toEqual([{ started: false, line: LINE_OFF }, 0, false]);
  });

  it("a refusal uses no slot: with a cap of 1, a refused task is followed by a started one", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"), task(2, "2026-12-14T11:00:00.000Z"));
    const h = harness();
    const one = zakiSettingsSchema.parse({ prepareRunsPerDay: 1 });
    h.outcomes.push(refused());
    await h.step(one);
    const second = await h.step(one);
    expect([second, startedIds(h)]).toEqual([{ started: true, taskId: id(2), ended: "succeeded" }, [id(1), id(2)]]);
  });

  it("runs of yesterday use no slot of today", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    await putRows([
      { task: id(7), day: "2026-12-14", at: "2026-12-14T10:00:00.000Z", ended: "succeeded" },
      { task: id(8), day: "2026-12-14", at: "2026-12-14T11:00:00.000Z", ended: "failed" },
    ]);
    const h = harness();
    expect(await h.step()).toEqual({ started: true, taskId: id(1), ended: "succeeded" });
  });

  it("the day is the local date in the zone given: 23:30 UTC on the 15th is the 16th in Athens", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    await putRows([
      { task: id(7), day: "2026-12-15", at: "2026-12-15T08:00:00.000Z", ended: "succeeded" },
      { task: id(8), day: "2026-12-15", at: "2026-12-15T09:00:00.000Z", ended: "succeeded" },
    ]);
    clock = new Date("2026-12-15T23:30:00.000Z");
    const utc = await harness().step();
    const athens = await harness({ timeZone: "Europe/Athens" }).step();
    expect([utc, athens]).toEqual([{ started: false, line: LINE_CAPPED }, { started: true, taskId: id(1), ended: "succeeded" }]);
  });
});

// T-0269 rt1 S1: the scheduler stops (the plugin unloading) while a step reads the record and the tasks; the step asks
// whether the scheduler still runs just before it writes the row, so a stopped one writes no row and starts no run.
describe("TRU-4: a step of a stopped scheduler", () => {
  it("a step whose scheduler stopped during its reads writes no row and starts no run", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    const h = harness();
    expect([await h.step(SETTINGS, () => false), h.calls.length, existsSync(recordFile())]).toEqual([{ started: false, line: LINE_STOPPING }, 0, false]);
  });

  it("a step asks whether its scheduler still runs only once a task is chosen (no task: the plain skip line)", async () => {
    const h = harness();
    expect(await h.step(SETTINGS, () => false)).toEqual({ started: false, line: LINE_NONE });
  });

  it("a step asks whether its scheduler still runs only after the cap is read (cap used: the plain skip line)", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    await putRows([{ task: id(7), day: "2026-12-15", at: "2026-12-15T01:00:00.000Z", ended: "succeeded" }]);
    const h = harness();
    expect(await h.step(zakiSettingsSchema.parse({ prepareRunsPerDay: 1 }), () => false)).toEqual({ started: false, line: LINE_CAPPED });
  });
});

describe("TRU-4: never two at once", () => {
  it("a step while a run is going starts nothing, because the first run's row is already on disk", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"), task(2, "2026-12-14T11:00:00.000Z"));
    const h = harness();
    let release = () => {};
    h.outcomes.push(() => new Promise<PrepareOutcome>((resolve) => (release = () => resolve(ok()))));
    const first = h.step();
    await vi.waitFor(() => expect(h.calls.length).toBe(1));
    const second = await h.step();
    release();
    await first;
    expect([second, startedIds(h)]).toEqual([{ started: false, line: LINE_BUSY }, [id(1)]]);
  });

  it("an unended row younger than the time limit starts nothing (a run from before a reload may still be going)", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    await putRows([{ task: id(7), day: "2026-12-15", at: new Date(DAY1.getTime() - LIMIT + 1000).toISOString(), ended: null }]);
    const h = harness();
    expect([await h.step(), h.calls.length]).toEqual([{ started: false, line: LINE_BUSY }, 0]);
  });

  it("an unended row as old as the time limit no longer blocks, and counts as a run of its day", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    await putRows([{ task: id(7), day: "2026-12-15", at: new Date(DAY1.getTime() - LIMIT).toISOString(), ended: null }]);
    const h = harness();
    const one = zakiSettingsSchema.parse({ prepareRunsPerDay: 1 });
    const two = zakiSettingsSchema.parse({ prepareRunsPerDay: 2 });
    expect([await h.step(one), await h.step(two)]).toEqual([{ started: false, line: LINE_CAPPED }, { started: true, taskId: id(1), ended: "succeeded" }]);
  });

  it("an old unended row of a task counts as its failed try of that day: not retried today, and behind a task never tried", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    await putRows([{ task: id(1), day: "2026-12-15", at: "2026-12-15T07:00:00.000Z", ended: null }]);
    const h = harness();
    const today = await h.step();
    clock = new Date(DAY2);
    await put(task(2, "2026-12-15T12:00:00.000Z"));
    await h.step();
    expect([today, startedIds(h)]).toEqual([{ started: false, line: LINE_NONE }, [id(2)]]);
  });

  it("an unended row dated far in the future does not block for ever", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    await putRows([{ task: id(7), day: "2027-01-15", at: "2027-01-15T10:00:00.000Z", ended: null }]);
    expect(await harness().step()).toEqual({ started: true, taskId: id(1), ended: "succeeded" });
  });
});

describe("TRU-4: the run record", () => {
  it("the row is on disk, unended, when the run is asked for, and records the ending after", async () => {
    await putRows([{ task: id(7), day: "2026-12-14", at: "2026-12-14T10:00:00.000Z", ended: "succeeded" }]);
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    const h = harness();
    await h.step();
    const row = { task: id(1), day: "2026-12-15", at: DAY1.toISOString() };
    expect([h.calls[0].rowsAtCall, readRows()]).toEqual([
      [{ task: id(7), day: "2026-12-14", at: "2026-12-14T10:00:00.000Z", ended: "succeeded" }, { ...row, ended: null }],
      [{ task: id(7), day: "2026-12-14", at: "2026-12-14T10:00:00.000Z", ended: "succeeded" }, { ...row, ended: "succeeded" }],
    ]);
  });

  it("the started and ended lines are logged with the task id only", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    const h = harness();
    h.outcomes.push(failed());
    await h.step();
    expect(h.logs).toEqual([`prepare run started for ${id(1)}`, `prepare run for ${id(1)} ended failed`]);
  });

  it.each([
    ["not JSON", "{ not json"],
    ["an unknown key", JSON.stringify({ schema: 1, runs: [], extra: 1 })],
    ["a row with a bad task id", JSON.stringify({ schema: 1, runs: [{ task: "../x", day: "2026-12-15", at: "2026-12-15T10:00:00.000Z", ended: null }] })],
    ["a row with an unknown ending", JSON.stringify({ schema: 1, runs: [{ task: "t-000000000001", day: "2026-12-15", at: "2026-12-15T10:00:00.000Z", ended: "maybe" }] })],
  ])("a record that is %s starts nothing and is never rewritten", async (_, text) => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    await mkdir(path.join(zaki, "state"), { recursive: true });
    await writeFile(recordFile(), text);
    const h = harness();
    expect([await h.step(), h.calls.length, readFileSync(recordFile(), "utf8")]).toEqual([{ started: false, line: LINE_UNREADABLE }, 0, text]);
  });

  it("a record that cannot be written starts nothing", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    const failing: StoreFs = { ...nodeStoreFs, writeFile: async () => { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); } };
    const h = harness({ fs: failing });
    expect([await h.step(), h.calls.length]).toEqual([{ started: false, line: LINE_UNWRITTEN }, 0]);
  });

  it("an ending that cannot be written leaves the row unended, so it still counts toward today's cap", async () => {
    await put(task(1, "2026-12-14T10:00:00.000Z"), task(2, "2026-12-14T11:00:00.000Z"));
    let writes = 0;
    const secondFails: StoreFs = {
      ...nodeStoreFs,
      writeFile: async (file, data) => {
        writes += 1;
        if (writes === 2) throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
        return nodeStoreFs.writeFile(file, data);
      },
    };
    const h = harness({ fs: secondFails });
    const result = await h.step();
    clock = new Date(DAY1.getTime() + LIMIT);
    const next = await h.step(zakiSettingsSchema.parse({ prepareRunsPerDay: 1 }));
    expect([result, readRows(), next, h.logs[1]]).toEqual([
      { started: true, taskId: id(1), ended: "succeeded" },
      [{ task: id(1), day: "2026-12-15", at: DAY1.toISOString(), ended: null }],
      { started: false, line: LINE_CAPPED },
      `prepare run for ${id(1)} ended succeeded, but its record could not be written`,
    ]);
  });

  it("the record keeps the newest 400 rows; the oldest leaves first", async () => {
    const old: PrepareRunRow[] = Array.from({ length: 400 }, (_, k) => ({ task: id(100 + (k % 50)), day: "2026-11-01", at: new Date(Date.UTC(2026, 10, 1, 0, 0, k)).toISOString(), ended: "failed" }));
    await putRows(old);
    await put(task(1, "2026-12-14T10:00:00.000Z"));
    await harness().step();
    const rows = readRows();
    expect([rows.length, rows[0], rows[399]]).toEqual([400, old[1], { task: id(1), day: "2026-12-15", at: DAY1.toISOString(), ended: "succeeded" }]);
  });

  it("a folder the settings check refuses starts nothing and names the refusal", async () => {
    const h = harness({ resolveFolder: () => ({ ok: false, message: "The Zaki folder setting is not a full path." }) });
    expect([await h.step(), h.calls.length]).toEqual([{ started: false, line: NO_RUN + "The Zaki folder setting is not a full path." }, 0]);
  });
});
