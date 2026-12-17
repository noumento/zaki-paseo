// BT-2/T-0057: the compile ledger, the compile records and their log.md lines (CMP-1, CMP-2, CMP-9),
// against temporary folders with synthetic records only.
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunRecord } from "../../shared/gather";
import { listRuns, LOG_REFUSED_REASON, markInterruptedRuns, nodeStoreFs, startRun, type RunsStoreDeps } from "../runs-store";
import {
  finishCompileRecord,
  listCompileRecords,
  MAX_RUNS_PER_COMPILE,
  pendingGatherRuns,
  readLedger,
  recordCompileTasks,
  startCompileRecord,
  writeLedger,
} from "./ledger";

const posixIt = it.skipIf(process.platform === "win32");

const RUN = "20261202T100000Z-0c0c0c0c";
const RUN2 = "20261202T130000Z-0c0c0c0d";
const G1 = "20261201T080000Z-00000001";
const G2 = "20261201T090000Z-00000002";
const G3 = "20261201T100000Z-00000003";
const START = "2026-12-02T10:00:00.000Z";
const END = "2026-12-02T10:12:00.000Z";
const MARKER = "ZAKI-LEDGER-MARKER-7f1d";

let root: string;
let zaki: string;
let clock: Date;
let store: RunsStoreDeps;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0057-ledger-"));
  zaki = path.join(root, "Zaki");
  await mkdir(zaki);
  clock = new Date(START);
  store = { zakiFolder: zaki, now: () => clock, fs: nodeStoreFs };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const ledgerPath = () => path.join(zaki, "state", "compile.json");
const recordPath = (runId: string) => path.join(zaki, "state", "runs", runId + ".json");
const logText = () => readFile(path.join(zaki, "log.md"), "utf8");
const refusedLedger = (why: string) => ({
  ok: false,
  message: `Compile is off: state/compile.json in the Zaki folder ${why}. Fix it; Zaki compiles nothing until it can read it.`,
});

function gather(runId: string, status: RunRecord["status"], notesValid = 1): RunRecord {
  const running = status === "running";
  const failing = status === "failed" || status === "timed_out";
  return {
    runId,
    source: "notion",
    status,
    failureReason: failing ? "synthetic reason" : null,
    startedAt: START,
    endedAt: running ? null : END,
    notesValid,
    notesInvalid: 0,
    model: "claude/claude-haiku-5-5",
    usage: null,
  };
}

describe("the compile ledger (CMP-2)", () => {
  it("readLedger reads an empty ledger when state/compile.json does not exist", async () => {
    expect(await readLedger(store)).toEqual({ ok: true, compiled: [] });
  });

  it("writeLedger writes the schema version and the run ids, and readLedger reads them back", async () => {
    expect(await writeLedger(store, [G1, G2])).toEqual({ ok: true });
    expect(await readFile(ledgerPath(), "utf8")).toBe(`{\n  "schema": 1,\n  "compiled": [\n    "${G1}",\n    "${G2}"\n  ]\n}\n`);
    expect(await readLedger(store)).toEqual({ ok: true, compiled: [G1, G2] });
  });

  it("writeLedger replaces the whole ledger and leaves no temporary file", async () => {
    await writeLedger(store, [G1]);
    await writeLedger(store, [G1, G3]);
    expect([await readLedger(store), await readdir(path.join(zaki, "state"))]).toEqual([{ ok: true, compiled: [G1, G3] }, ["compile.json"]]);
  });

  it("readLedger refuses naming the file and never its text when the ledger is not JSON", async () => {
    await mkdir(path.join(zaki, "state"));
    await writeFile(ledgerPath(), "{" + MARKER);
    expect(await readLedger(store)).toEqual(refusedLedger("is not valid JSON"));
  });

  it.each([
    ["a newer schema", { schema: 2, compiled: [] }],
    ["a run id that is not one", { schema: 1, compiled: [MARKER] }],
    ["an extra key", { schema: 1, compiled: [], extra: MARKER }],
    ["no compiled list", { schema: 1 }],
  ])("readLedger refuses when the ledger has %s", async (_name, value) => {
    await mkdir(path.join(zaki, "state"));
    await writeFile(ledgerPath(), JSON.stringify(value));
    expect(await readLedger(store)).toEqual(refusedLedger("does not match the ledger format"));
  });

  it("readLedger refuses when state/compile.json is a folder", async () => {
    await mkdir(ledgerPath(), { recursive: true });
    expect(await readLedger(store)).toEqual(refusedLedger("is not a plain file"));
  });

  posixIt("readLedger refuses when state/compile.json is a link, even to a valid ledger", async () => {
    await mkdir(path.join(zaki, "state"));
    const elsewhere = path.join(root, "ledger.json");
    await writeFile(elsewhere, JSON.stringify({ schema: 1, compiled: [G1] }));
    await symlink(elsewhere, ledgerPath());
    expect(await readLedger(store)).toEqual(refusedLedger("is not a plain file"));
  });

  posixIt("readLedger refuses and writeLedger writes nothing when state/ leads outside the Zaki folder", async () => {
    const outside = path.join(root, "outside-state");
    await mkdir(outside);
    await writeFile(path.join(outside, "compile.json"), JSON.stringify({ schema: 1, compiled: [G1] }));
    await symlink(outside, path.join(zaki, "state"));
    expect(await readLedger(store)).toEqual(refusedLedger("is in a state folder that leads outside the Zaki folder"));
    expect(await writeLedger(store, [G2])).toEqual({ ok: false, reason: "state folder outside the Zaki folder" });
    expect(JSON.parse(await readFile(path.join(outside, "compile.json"), "utf8"))).toEqual({ schema: 1, compiled: [G1] });
  });
});

describe("pendingGatherRuns (CMP-1, CMP-2)", () => {
  it("pendingGatherRuns hands only succeeded runs: never a failed, timed-out or running one (T-0053 note)", () => {
    const records = [gather(G1, "failed"), gather(G2, "succeeded"), gather(G3, "timed_out"), gather(RUN, "running")];
    expect(pendingGatherRuns(records, []).map((r) => r.runId)).toEqual([G2]);
  });

  it("pendingGatherRuns leaves out runs already in the ledger and keeps the others", () => {
    const records = [gather(G1, "succeeded"), gather(G2, "succeeded"), gather(G3, "succeeded")];
    expect(pendingGatherRuns(records, [G2]).map((r) => r.runId)).toEqual([G1, G3]);
  });

  it("pendingGatherRuns puts the oldest first whatever order it is given", () => {
    const records = [gather(G3, "succeeded"), gather(G1, "succeeded"), gather(G2, "succeeded")];
    expect(pendingGatherRuns(records, []).map((r) => r.runId)).toEqual([G1, G2, G3]);
  });

  it("pendingGatherRuns hands at most MAX_RUNS_PER_COMPILE runs, the oldest, when more are waiting", () => {
    const ids = Array.from({ length: MAX_RUNS_PER_COMPILE + 2 }, (_, i) => `20261201T0${String(i).padStart(2, "0")}000Z-00000001`);
    const records = [...ids].reverse().map((id) => gather(id, "succeeded"));
    expect([MAX_RUNS_PER_COMPILE, pendingGatherRuns(records, []).map((r) => r.runId)]).toEqual([10, ids.slice(0, 10)]);
  });
});

describe("compile records and log lines (CMP-9)", () => {
  it("startCompileRecord records a running compile with the runs it is handed", async () => {
    const started = await startCompileRecord(store, { runId: RUN, model: "claude/claude-sonnet-5-5", gatherRuns: [G1, G2] });
    const expected = {
      job: "compile",
      runId: RUN,
      status: "running",
      failureReason: null,
      startedAt: START,
      endedAt: null,
      model: "claude/claude-sonnet-5-5",
      usage: null,
      gatherRuns: [G1, G2],
      pagesWritten: [],
      pagesInvalid: [],
    };
    expect(started).toEqual({ ok: true, record: expected });
    expect(JSON.parse(await readFile(recordPath(RUN), "utf8"))).toEqual(expected);
  });

  it("startCompileRecord throws when a record with that run id exists", async () => {
    await startCompileRecord(store, { runId: RUN, model: "m", gatherRuns: [G1] });
    await expect(startCompileRecord(store, { runId: RUN, model: "m", gatherRuns: [G1] })).rejects.toThrow(`run ${RUN} already has a record`);
  });

  it("finishCompileRecord records a succeeded compile and appends one log.md line, by equality", async () => {
    await startCompileRecord(store, { runId: RUN, model: "claude/claude-sonnet-5-5", gatherRuns: [G1] });
    clock = new Date(END);
    const usage = { inputTokens: 1200, outputTokens: 300, totalCostUsd: 0.05 };
    const result = await finishCompileRecord(store, {
      runId: RUN,
      status: "succeeded",
      failureReason: null,
      usage,
      pagesWritten: ["wiki/person/ada-lovelace.md", "wiki/topic/engines.md"],
      pagesInvalid: [],
    });
    const expected = {
      job: "compile",
      runId: RUN,
      status: "succeeded",
      failureReason: null,
      startedAt: START,
      endedAt: END,
      model: "claude/claude-sonnet-5-5",
      usage,
      gatherRuns: [G1],
      pagesWritten: ["wiki/person/ada-lovelace.md", "wiki/topic/engines.md"],
      pagesInvalid: [],
    };
    expect(result).toEqual({ ok: true, record: expected });
    expect(JSON.parse(await readFile(recordPath(RUN), "utf8"))).toEqual(expected);
    expect(await logText()).toBe(`- ${RUN} compile succeeded ${END} pages 2 written, 0 invalid\n`);
  });

  it("finishCompileRecord records a failed compile with its invalid pages and reason on one log line", async () => {
    await writeFile(path.join(zaki, "log.md"), "# Log\n");
    await startCompileRecord(store, { runId: RUN, model: "m", gatherRuns: [G1] });
    clock = new Date(END);
    const result = await finishCompileRecord(store, {
      runId: RUN,
      status: "failed",
      failureReason: "invalid pages: 1\nwiki/person/ada-lovelace.md",
      usage: null,
      pagesWritten: ["wiki/person/ada-lovelace.md"],
      pagesInvalid: [{ page: "wiki/person/ada-lovelace.md", reason: "timeline row 12 has no source link" }],
    });
    expect(result.ok && [result.record.status, result.record.failureReason, result.record.pagesInvalid]).toEqual([
      "failed",
      "invalid pages: 1\nwiki/person/ada-lovelace.md",
      [{ page: "wiki/person/ada-lovelace.md", reason: "timeline row 12 has no source link" }],
    ]);
    expect(await logText()).toBe(`# Log\n- ${RUN} compile failed ${END} pages 1 written, 1 invalid: invalid pages: 1 wiki/person/ada-lovelace.md\n`);
  });

  it("finishCompileRecord records a timed-out compile with its reason", async () => {
    await startCompileRecord(store, { runId: RUN, model: "m", gatherRuns: [G1] });
    clock = new Date(END);
    const result = await finishCompileRecord(store, {
      runId: RUN, status: "timed_out", failureReason: "too long", usage: null, pagesWritten: [], pagesInvalid: [],
    });
    expect(result.ok && [result.record.status, result.record.failureReason]).toEqual(["timed_out", "too long"]);
    expect(await logText()).toBe(`- ${RUN} compile timed_out ${END} pages 0 written, 0 invalid: too long\n`);
  });

  it("finishCompileRecord on an ended record returns it unchanged and adds no second log line", async () => {
    await startCompileRecord(store, { runId: RUN, model: "m", gatherRuns: [G1] });
    clock = new Date(END);
    const first = await finishCompileRecord(store, { runId: RUN, status: "succeeded", failureReason: null, usage: null, pagesWritten: [], pagesInvalid: [] });
    clock = new Date("2026-12-02T11:00:00.000Z");
    const second = await finishCompileRecord(store, { runId: RUN, status: "failed", failureReason: "late", usage: null, pagesWritten: [], pagesInvalid: [] });
    expect([second, (await logText()).split("\n").filter(Boolean).length]).toEqual([first, 1]);
  });

  it("finishCompileRecord cuts a page reason over 300 characters and names an empty one, so the record still ends (red-team A2, S-A)", async () => {
    await startCompileRecord(store, { runId: RUN, model: "m", gatherRuns: [G1] });
    clock = new Date(END);
    const result = await finishCompileRecord(store, {
      runId: RUN,
      status: "failed",
      failureReason: "invalid pages: 2",
      usage: null,
      pagesWritten: ["wiki/person/ada-lovelace.md", "wiki/topic/engines.md"],
      pagesInvalid: [
        { page: "wiki/person/ada-lovelace.md", reason: "r".repeat(301) },
        { page: "wiki/topic/engines.md", reason: " \n " },
      ],
    });
    const expected = [
      { page: "wiki/person/ada-lovelace.md", reason: "r".repeat(300) },
      { page: "wiki/topic/engines.md", reason: "no reason given" },
    ];
    expect(result.ok && [result.record.status, result.record.pagesInvalid]).toEqual(["failed", expected]);
    expect(JSON.parse(await readFile(recordPath(RUN), "utf8")).pagesInvalid).toEqual(expected);
  });

  it("finishCompileRecord throws when the compile has no record", async () => {
    await mkdir(path.join(zaki, "state", "runs"), { recursive: true });
    await expect(
      finishCompileRecord(store, { runId: RUN, status: "succeeded", failureReason: null, usage: null, pagesWritten: [], pagesInvalid: [] }),
    ).rejects.toThrow(`no compile record for ${RUN}`);
  });

  posixIt("finishCompileRecord fails a succeeded compile and writes no line when log.md is a link", async () => {
    const elsewhere = path.join(root, "elsewhere.md");
    await writeFile(elsewhere, "");
    await symlink(elsewhere, path.join(zaki, "log.md"));
    await startCompileRecord(store, { runId: RUN, model: "m", gatherRuns: [G1] });
    const result = await finishCompileRecord(store, { runId: RUN, status: "succeeded", failureReason: null, usage: null, pagesWritten: [], pagesInvalid: [] });
    expect([result.ok && result.record.status, result.ok && result.record.failureReason, await readFile(elsewhere, "utf8")]).toEqual([
      "failed",
      LOG_REFUSED_REASON,
      "",
    ]);
  });

  it("listCompileRecords lists compile records oldest first and leaves out gather records", async () => {
    await startRun(store, { runId: G1, source: "notion", model: "m" });
    await startCompileRecord(store, { runId: RUN2, model: "m", gatherRuns: [G1] });
    await startCompileRecord(store, { runId: RUN, model: "m", gatherRuns: [G1] });
    expect((await listCompileRecords(store)).map((r) => r.runId)).toEqual([RUN, RUN2]);
  });

  it("listCompileRecords is empty when there is no state folder", async () => {
    expect(await listCompileRecords(store)).toEqual([]);
  });
});

describe("the gather run list beside compile records (runs-store, T-0057)", () => {
  it("listRuns leaves a compile record out of both the records and the problems", async () => {
    await startRun(store, { runId: G1, source: "notion", model: "m" });
    await startCompileRecord(store, { runId: RUN, model: "m", gatherRuns: [G1] });
    const listed = await listRuns(store);
    expect([listed.records.map((r) => r.runId), listed.problems]).toEqual([[G1], []]);
  });

  it("listRuns still reports a malformed gather record as a problem beside a compile record (control)", async () => {
    await startCompileRecord(store, { runId: RUN, model: "m", gatherRuns: [G1] });
    await writeFile(recordPath(G2), JSON.stringify({ runId: G2, source: "notion", status: "running" }));
    expect((await listRuns(store)).problems).toEqual([G2 + ".json"]);
  });

  it("listRuns reports a file that says job compile but is not a compile record", async () => {
    await mkdir(path.join(zaki, "state", "runs"), { recursive: true });
    await writeFile(recordPath(RUN), JSON.stringify({ job: "compile", runId: RUN, status: "running" }));
    expect((await listRuns(store)).problems).toEqual([RUN + ".json"]);
  });

  it("listRuns reports a compile record stored under another run's file name", async () => {
    await startCompileRecord(store, { runId: RUN, model: "m", gatherRuns: [G1] });
    await writeFile(recordPath(RUN2), await readFile(recordPath(RUN), "utf8"));
    expect((await listRuns(store)).problems).toEqual([RUN2 + ".json"]);
  });

  it("markInterruptedRuns leaves a running compile record alone and reports no problem for it", async () => {
    await startCompileRecord(store, { runId: RUN, model: "m", gatherRuns: [G1] });
    const swept = await markInterruptedRuns(store);
    expect([swept, JSON.parse(await readFile(recordPath(RUN), "utf8")).status]).toEqual([
      { ok: true, interrupted: [], problems: [] },
      "running",
    ]);
  });
});

// BT-3/T-0088 (TSK-2): the task counts are written onto a compile already recorded succeeded, and
// nowhere else: never onto a failed or running record, never twice, never into log.md.
describe("recordCompileTasks (TSK-2, T-0088)", () => {
  const COUNTS = { created: 2, merged: 1, dropped: 3 };
  async function ended(status: "succeeded" | "failed") {
    await startCompileRecord(store, { runId: RUN, model: "m", gatherRuns: [G1] });
    clock = new Date(END);
    await finishCompileRecord(store, { runId: RUN, status, failureReason: status === "failed" ? "x" : null, usage: null, pagesWritten: [], pagesInvalid: [] });
  }

  it("recordCompileTasks writes the counts onto a succeeded record and leaves log.md as it was", async () => {
    await ended("succeeded");
    const logBefore = await logText();
    const result = await recordCompileTasks(store, RUN, COUNTS);
    const onDisk = JSON.parse(await readFile(recordPath(RUN), "utf8"));
    expect([result.ok, onDisk.tasks, onDisk.status, await logText()]).toEqual([true, COUNTS, "succeeded", logBefore]);
  });

  it("recordCompileTasks writes the proposal counts beside the task counts (PRJ-6)", async () => {
    await ended("succeeded");
    await recordCompileTasks(store, RUN, { ...COUNTS, proposals: { kept: 1, dropped: 2 } });
    const onDisk = JSON.parse(await readFile(recordPath(RUN), "utf8"));
    expect([onDisk.tasks, onDisk.proposals]).toEqual([COUNTS, { kept: 1, dropped: 2 }]);
  });

  it("recordCompileTasks writes no proposal counts when the result file had no projects value (PRJ-6)", async () => {
    await ended("succeeded");
    await recordCompileTasks(store, RUN, COUNTS);
    const onDisk = JSON.parse(await readFile(recordPath(RUN), "utf8"));
    expect("proposals" in onDisk).toBe(false);
  });

  it("recordCompileTasks refuses a failed record and leaves it unchanged", async () => {
    await ended("failed");
    const before = await readFile(recordPath(RUN), "utf8");
    const result = await recordCompileTasks(store, RUN, COUNTS);
    expect([result.ok, await readFile(recordPath(RUN), "utf8")]).toEqual([false, before]);
  });

  it("recordCompileTasks refuses a running record and leaves it unchanged", async () => {
    await startCompileRecord(store, { runId: RUN, model: "m", gatherRuns: [G1] });
    const before = await readFile(recordPath(RUN), "utf8");
    const result = await recordCompileTasks(store, RUN, COUNTS);
    expect([result.ok, await readFile(recordPath(RUN), "utf8")]).toEqual([false, before]);
  });

  it("recordCompileTasks refuses a record that already has counts and keeps the first", async () => {
    await ended("succeeded");
    await recordCompileTasks(store, RUN, COUNTS);
    const result = await recordCompileTasks(store, RUN, { created: 9, merged: 9, dropped: 9 });
    const onDisk = JSON.parse(await readFile(recordPath(RUN), "utf8"));
    expect([result.ok, onDisk.tasks]).toEqual([false, COUNTS]);
  });

  it("recordCompileTasks refuses when there is no record for the run", async () => {
    await ended("succeeded");
    const result = await recordCompileTasks(store, RUN2, COUNTS);
    expect(result.ok).toBe(false);
  });
});
