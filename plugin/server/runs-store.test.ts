// BT-1/T-0011: the runs store and log.md (GTH-3, GTH-7, WIN-4), against temporary folders.
import type { PaseoAgentRunResult } from "@getpaseo/client";
import { chmod, link, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from "vitest";
import type { AgentUsage, RunRecord } from "../shared/gather";
import { listCompileRecords } from "./compile/ledger";
import { listLearningRecords } from "./learning/run";
import {
  dryRunRecordSchema,
  finishDryRunRecord,
  listDryRunRecords,
  startDryRunRecord,
  sweepStaleDryRuns,
  finishRun,
  INTERRUPTED_REASON,
  listRuns,
  markInterruptedRuns,
  MAX_LOG_REASON_CHARS,
  MAX_REASON_CHARS,
  nodeStoreFs,
  oneLine,
  readRun,
  RENAME_RETRY_CODES,
  RENAME_RETRY_WAITS_MS,
  runFolderFor,
  startRun,
  STATE_OUTSIDE_REASON,
  LOG_REFUSED_REASON,
  type RunsStoreDeps,
  type StoreFs,
  type StoreResult,
  writeWhole,
} from "./runs-store";

/** Unwraps a store result the test expects to succeed; a refusal fails the test with its reason. */
async function recorded(result: Promise<StoreResult>): Promise<RunRecord> {
  const outcome = await result;
  if (!outcome.ok) throw new Error(outcome.reason);
  return outcome.record;
}
const start = (store: RunsStoreDeps, input: Parameters<typeof startRun>[1]) => recorded(startRun(store, input));
const finish = (store: RunsStoreDeps, input: Parameters<typeof finishRun>[1]) => recorded(finishRun(store, input));

const RUN = "20261201T224700Z-1a2b3c4d";
const RUN2 = "20261201T230000Z-0000beef";
const START = "2026-12-01T22:47:00.000Z";
const END = "2026-12-01T22:52:30.000Z";

const NOTE = "---\nsource: gmail\nsource_id: msg-1\n---\n\n> excerpt\n";
const BAD_NOTE = "---\nsource: gmail\n---\n";

let root: string;
let zaki: string;
let clock: Date;
let deps: RunsStoreDeps;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0011-store-"));
  zaki = path.join(root, "zaki");
  await mkdir(zaki);
  clock = new Date(START);
  deps = { zakiFolder: zaki, now: () => clock, fs: nodeStoreFs };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const recordPath = (runId: string) => path.join(zaki, "state", "runs", runId + ".json");
const logPath = () => path.join(zaki, "log.md");
const readJson = async (file: string) => JSON.parse(await readFile(file, "utf8"));

async function writeNotes(runId: string, notes: Record<string, string>) {
  const folder = runFolderFor(zaki, "gmail", runId);
  await mkdir(folder, { recursive: true });
  for (const [name, text] of Object.entries(notes)) await writeFile(path.join(folder, name), text);
}

async function startAndEnd(runId = RUN) {
  await start(deps, { runId, source: "gmail", model: "haiku" });
  clock = new Date(END);
}

async function recordText(): Promise<string> {
  return readFile(recordPath(RUN), "utf8");
}

async function listTree(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true });
  return entries.map(String).sort();
}

describe("runFolderFor", () => {
  it("names sources/{source}/{run id} under the Zaki folder when both ids are valid", () => {
    expect(runFolderFor(zaki, "gmail", RUN)).toBe(path.join(zaki, "sources", "gmail", RUN));
  });

  it.each([
    ["a parent reference in the source", "../x", RUN],
    ["a separator in the source", "a/b", RUN],
    ["a backslash in the source", "a\\b", RUN],
    ["an upper-case source", "Gmail", RUN],
    ["a traversal run id", "gmail", "../../etc"],
    ["an empty run id", "gmail", ""],
  ])("refuses %s", (_label, source, runId) => {
    expect(() => runFolderFor(zaki, source, runId)).toThrow();
  });

  it("refuses a Zaki folder when it is relative", () => {
    // Relative to the temporary folder, made the working folder, so the path cannot cross drives on Windows.
    const cwd = process.cwd();
    process.chdir(root);
    try {
      expect(() => runFolderFor(path.relative(root, zaki), "gmail", RUN)).toThrow("absolute");
    } finally {
      process.chdir(cwd);
    }
  });
});

describe("startRun", () => {
  it("writes a running record with every field when the run starts", async () => {
    const record = await start(deps, { runId: RUN, source: "gmail", model: "haiku" });
    const expected: RunRecord = {
      runId: RUN,
      source: "gmail",
      status: "running",
      failureReason: null,
      startedAt: START,
      endedAt: null,
      notesValid: 0,
      notesInvalid: 0,
      model: "haiku",
      usage: null,
    };
    expect([record, await readJson(recordPath(RUN))]).toEqual([expected, expected]);
  });

  it("writes the window it is given and keeps it when the run finishes (T-0051, SCH-9)", async () => {
    const window = { start: "2026-12-01T21:47:00.000Z", end: "2026-12-01T22:47:00.000Z" };
    await start(deps, { runId: RUN, source: "gmail", model: "haiku", window });
    expect((await readJson(recordPath(RUN))).window).toEqual(window);
    await finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null });
    expect((await readJson(recordPath(RUN))).window).toEqual(window);
  });

  it("writes no window key when it is given none (T-0051)", async () => {
    await start(deps, { runId: RUN, source: "gmail", model: "haiku" });
    expect(Object.keys(await readJson(recordPath(RUN)))).not.toContain("window");
  });

  it("returns the same record and writes nothing new when started twice with the same input", async () => {
    const first = await start(deps, { runId: RUN, source: "gmail", model: "haiku" });
    const bytes = await readFile(recordPath(RUN), "utf8");
    clock = new Date(END);
    const second = await start(deps, { runId: RUN, source: "gmail", model: "haiku" });
    expect([second, await readFile(recordPath(RUN), "utf8")]).toEqual([first, bytes]);
  });

  it("refuses when a record for the run id already holds another model", async () => {
    await start(deps, { runId: RUN, source: "gmail", model: "haiku" });
    await expect(start(deps, { runId: RUN, source: "gmail", model: "sonnet" })).rejects.toThrow(
      "already",
    );
  });

  it("refuses when the run id already finished", async () => {
    await startAndEnd();
    await finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null });
    await expect(start(deps, { runId: RUN, source: "gmail", model: "haiku" })).rejects.toThrow(
      "already",
    );
  });

  it("writes nothing anywhere when the source carries a traversal", async () => {
    await expect(start(deps, { runId: RUN, source: "../x", model: "haiku" })).rejects.toThrow();
    expect([await listTree(root)]).toEqual([["zaki"]]);
  });

  it("writes nothing anywhere when the run id carries a traversal", async () => {
    await expect(
      start(deps, { runId: "../../" + RUN, source: "gmail", model: "haiku" }),
    ).rejects.toThrow();
    expect([await listTree(root)]).toEqual([["zaki"]]);
  });

  it("refuses an empty model", async () => {
    await expect(start(deps, { runId: RUN, source: "gmail", model: "" })).rejects.toThrow();
  });

  it("refuses when the Zaki folder is relative", async () => {
    // Relative to the temporary folder, made the working folder, so a broken guard writes nowhere
    // outside it and the path cannot cross drives on Windows.
    const cwd = process.cwd();
    process.chdir(root);
    try {
      const relative = { ...deps, zakiFolder: path.relative(root, zaki) };
      await expect(startRun(relative, { runId: RUN, source: "gmail", model: "haiku" })).rejects.toThrow(
        "absolute",
      );
    } finally {
      process.chdir(cwd);
    }
  });
});

const USAGE: AgentUsage = {
  inputTokens: 101,
  cachedInputTokens: 202,
  outputTokens: 303,
  totalCostUsd: 0.07,
  contextWindowMaxTokens: 404,
  contextWindowUsedTokens: 505,
};

describe("finishRun", () => {
  it("records every field and copies the usage numbers when the run succeeds", async () => {
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE, "b.md": NOTE, "status.json": "{}" });
    const record = await finish(deps, {
      runId: RUN,
      status: "succeeded",
      failureReason: null,
      usage: USAGE,
    });
    const expected: RunRecord = {
      runId: RUN,
      source: "gmail",
      status: "succeeded",
      failureReason: null,
      startedAt: START,
      endedAt: END,
      notesValid: 2,
      notesInvalid: 0,
      model: "haiku",
      usage: USAGE,
      secretsRemoved: 0,
      kindCounts: { kinds: [], other: 2 },
    };
    expect([record, await readJson(recordPath(RUN))]).toEqual([expected, expected]);
  });

  it("counts the folder's two notes when the caller's input claims fifty", async () => {
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE, "b.md": NOTE });
    const claim = { runId: RUN, status: "succeeded", failureReason: null, usage: null, notesValid: 50 };
    const record = await finish(deps, claim as Parameters<typeof finishRun>[1]);
    expect(record.notesValid).toBe(2);
  });

  it("records the notes' kind counts on the run record when the notes carry kinds (GTH-20)", async () => {
    await startAndEnd();
    const kinded = (kind: string) => NOTE.replace("source_id: msg-1\n", `source_id: msg-1\nkind: ${kind}\n`);
    await writeNotes(RUN, { "a.md": kinded("email"), "b.md": kinded("Teams message"), "c.md": kinded("email"), "d.md": NOTE });
    const record = await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    const counts = { kinds: [{ kind: "email", count: 2 }, { kind: "Teams message", count: 1 }], other: 1 };
    expect([record.kindCounts, (await readJson(recordPath(RUN))).kindCounts, record.notesValid]).toEqual([counts, counts, 4]);
  });

  it("records no kind counts when the run folder is missing (GTH-20)", async () => {
    await startAndEnd();
    const record = await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    expect([record.status, record.failureReason, "kindCounts" in record]).toEqual(["failed", "run folder missing", false]);
  });

  it("drops a usage key Paseo may add later when the usage carries one", async () => {
    await startAndEnd();
    await writeNotes(RUN, {});
    const usage = { ...USAGE, futureField: 9 } as AgentUsage;
    const record = await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage });
    expect(record.usage).toEqual(USAGE);
  });

  it("records a failure when the caller says succeeded but a note is invalid", async () => {
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE, "bad.md": BAD_NOTE });
    const record = await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    expect([record.status, record.failureReason, record.notesValid, record.notesInvalid]).toEqual([
      "failed",
      "invalid notes: 1",
      1,
      1,
    ]);
  });

  it("records a failure when the caller says succeeded but the run folder is missing", async () => {
    await startAndEnd();
    const record = await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    expect([record.status, record.failureReason, record.notesValid, record.notesInvalid]).toEqual([
      "failed",
      "run folder missing",
      0,
      0,
    ]);
  });

  it("records a failure when the caller says succeeded but the run folder path is a file", async () => {
    await startAndEnd();
    await mkdir(path.dirname(runFolderFor(zaki, "gmail", RUN)), { recursive: true });
    await writeFile(runFolderFor(zaki, "gmail", RUN), "not a folder");
    const record = await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    expect([record.status, record.failureReason, record.notesValid, record.notesInvalid]).toEqual([
      "failed",
      "run folder unreadable: ENOTDIR",
      0,
      0,
    ]);
  });

  it("keeps the caller's reason when a failed run's folder path is a file", async () => {
    await startAndEnd();
    await mkdir(path.dirname(runFolderFor(zaki, "gmail", RUN)), { recursive: true });
    await writeFile(runFolderFor(zaki, "gmail", RUN), "not a folder");
    const record = await finish(deps, { runId: RUN, status: "failed", failureReason: "boom", usage: null });
    expect([record.status, record.failureReason]).toEqual(["failed", "boom"]);
  });

  it("records a failure and the invalid note when a note cannot be read on POSIX", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE, "locked.md": NOTE });
    await chmod(path.join(runFolderFor(zaki, "gmail", RUN), "locked.md"), 0o000);
    const record = await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    // T-0053: a note the plugin cannot read is also a note it could not check for secrets.
    expect([record.status, record.failureReason, record.notesValid, record.notesInvalid]).toEqual([
      "failed",
      "invalid notes: 1; notes not checked for secrets: 1",
      1,
      1,
    ]);
  });

  it("keeps the caller's reason when a failed run has no run folder", async () => {
    await startAndEnd();
    const record = await finish(deps, { runId: RUN, status: "failed", failureReason: "boom", usage: null });
    expect([record.status, record.failureReason]).toEqual(["failed", "boom"]);
  });

  it("counts the invalid notes of a failed run when the folder holds some", async () => {
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE, "bad.md": BAD_NOTE });
    const record = await finish(deps, { runId: RUN, status: "failed", failureReason: "boom", usage: null });
    expect([record.failureReason, record.notesValid, record.notesInvalid]).toEqual(["boom", 1, 1]);
  });

  it("records a timed-out run with its reason when the time limit passed", async () => {
    await startAndEnd();
    const record = await finish(deps, {
      runId: RUN,
      status: "timed_out",
      failureReason: "time limit",
      usage: null,
    });
    expect([record.status, record.failureReason]).toEqual(["timed_out", "time limit"]);
  });

  it("gives a plain reason when a failed run is reported without one", async () => {
    await startAndEnd();
    const record = await finish(deps, { runId: RUN, status: "failed", failureReason: null, usage: null });
    expect(record.failureReason).toBe("no reason given");
  });

  it("gives a plain reason when a failed run's reason is blank", async () => {
    await startAndEnd();
    const record = await finish(deps, { runId: RUN, status: "failed", failureReason: " \n ", usage: null });
    expect(record.failureReason).toBe("no reason given");
  });

  it("drops a reason when the run succeeded", async () => {
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE });
    const record = await finish(deps, { runId: RUN, status: "succeeded", failureReason: "x", usage: null });
    expect([record.status, record.failureReason]).toEqual(["succeeded", null]);
  });

  it("cuts a reason in the record when it is longer than the cap", async () => {
    await startAndEnd();
    const reason = "y".repeat(MAX_REASON_CHARS + 5);
    const record = await finish(deps, { runId: RUN, status: "failed", failureReason: reason, usage: null });
    expect(record.failureReason).toBe("y".repeat(MAX_REASON_CHARS));
  });

  it("refuses a run id that has no record", async () => {
    await expect(
      finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null }),
    ).rejects.toThrow("no run record");
  });

  it("refuses a status of running", async () => {
    await startAndEnd();
    const input = { runId: RUN, status: "running", failureReason: null, usage: null };
    await expect(finish(deps, input as unknown as Parameters<typeof finishRun>[1])).rejects.toThrow();
  });

  it("refuses a negative usage number", async () => {
    await startAndEnd();
    const usage = { inputTokens: -1 };
    await expect(
      finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage }),
    ).rejects.toThrow();
  });

  it("keeps the first ending when the run is finished a second time", async () => {
    await startAndEnd();
    const first = await finish(deps, { runId: RUN, status: "failed", failureReason: "one", usage: null });
    const bytes = await readFile(recordPath(RUN), "utf8");
    clock = new Date("2026-12-02T00:00:00Z");
    const second = await finish(deps, { runId: RUN, status: "timed_out", failureReason: "two", usage: USAGE });
    expect([second, await readFile(recordPath(RUN), "utf8")]).toEqual([first, bytes]);
  });
});

describe("log.md", () => {
  const line = (runId: string, rest: string) => `- ${runId} gmail ${rest}`;

  it("gains exactly one line and keeps its earlier bytes when a run finishes", async () => {
    const before = "# Log\n\nsetup done\n";
    await writeFile(logPath(), before);
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE, "bad.md": BAD_NOTE });
    await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    expect(await readFile(logPath(), "utf8")).toBe(
      before + line(RUN, `failed ${END} notes 1 valid, 1 invalid: invalid notes: 1`) + "\n",
    );
  });

  it("writes a succeeded line without a reason when the run succeeds", async () => {
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE });
    await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    expect(await readFile(logPath(), "utf8")).toBe(line(RUN, `succeeded ${END} notes 1 valid, 0 invalid`) + "\n");
  });

  it("starts a new line when the log's last line has no line break", async () => {
    await writeFile(logPath(), "old");
    await startAndEnd();
    await finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null });
    expect(await readFile(logPath(), "utf8")).toBe(
      "old\n" + line(RUN, `failed ${END} notes 0 valid, 0 invalid: x`) + "\n",
    );
  });

  it("appends after CRLF lines and keeps them when the log uses CRLF", async () => {
    await writeFile(logPath(), "a\r\nb\r\n");
    await startAndEnd();
    await finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null });
    expect(await readFile(logPath(), "utf8")).toBe(
      "a\r\nb\r\n" + line(RUN, `failed ${END} notes 0 valid, 0 invalid: x`) + "\n",
    );
  });

  it("appends nothing when a CRLF log already holds the run's line", async () => {
    const before = line(RUN, "failed earlier") + "\r\nlast\r\n";
    await writeFile(logPath(), before);
    await startAndEnd();
    await finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null });
    expect(await readFile(logPath(), "utf8")).toBe(before);
  });

  it("appends one line only when the same run is finished twice", async () => {
    await startAndEnd();
    await finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null });
    await finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null });
    expect((await readFile(logPath(), "utf8")).split("\n")).toEqual([
      line(RUN, `failed ${END} notes 0 valid, 0 invalid: x`),
      "",
    ]);
  });

  it("keeps a reason on one line when the reason carries line breaks and a forged entry", async () => {
    await startAndEnd();
    const reason = `bad\r\n- ${RUN2} gmail succeeded tail\u0007`;
    await finish(deps, { runId: RUN, status: "failed", failureReason: reason, usage: null });
    expect(await readFile(logPath(), "utf8")).toBe(
      line(RUN, `failed ${END} notes 0 valid, 0 invalid: bad - ${RUN2} gmail succeeded tail`) + "\n",
    );
  });

  it("logs a run whose id another line mentions when that mention is not at a line start", async () => {
    await writeFile(logPath(), `note about - ${RUN} here\n`);
    await startAndEnd();
    await finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null });
    expect((await readFile(logPath(), "utf8")).split("\n")).toEqual([
      `note about - ${RUN} here`,
      line(RUN, `failed ${END} notes 0 valid, 0 invalid: x`),
      "",
    ]);
  });

  it("logs a run when the log holds a line for an id that only starts the same way", async () => {
    await writeFile(logPath(), `- ${RUN}0 gmail failed earlier\n`);
    await startAndEnd();
    await finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null });
    expect((await readFile(logPath(), "utf8")).split("\n")).toHaveLength(3);
  });

  it("cuts a reason in the log when it is longer than the log cap", async () => {
    await startAndEnd();
    await finish(deps, { runId: RUN, status: "failed", failureReason: "z".repeat(1000), usage: null });
    expect(await readFile(logPath(), "utf8")).toBe(
      line(RUN, `failed ${END} notes 0 valid, 0 invalid: ${"z".repeat(MAX_LOG_REASON_CHARS)}`) + "\n",
    );
  });
});

describe("oneLine", () => {
  it("replaces every line break and control character with one space when the text has them", () => {
    expect(oneLine("a\r\nb\nc\rd\u0085e f g\u0000h\u001fi\u007fj\tk", 100)).toBe(
      "a b c d e f g h i j k",
    );
  });

  it("trims and cuts the text when it is longer than the cap", () => {
    expect(oneLine("  abcdef  ", 3)).toBe("abc");
  });
});

describe("readRun and listRuns", () => {
  it("returns null when the run has no record", async () => {
    expect(await readRun(deps, RUN)).toBeNull();
  });

  it("refuses a run id that carries a traversal", async () => {
    await expect(readRun(deps, "../" + RUN)).rejects.toThrow();
  });

  it("returns no records and no problems when the Zaki folder does not exist", async () => {
    expect(await listRuns({ ...deps, zakiFolder: path.join(root, "absent") })).toEqual({ records: [], problems: [] });
  });

  it("returns no records and no problems when state/runs does not exist", async () => {
    expect(await listRuns(deps)).toEqual({ records: [], problems: [] });
  });

  it("raises when a record does not parse", async () => {
    await mkdir(path.dirname(recordPath(RUN)), { recursive: true });
    await writeFile(recordPath(RUN), "{not json");
    await expect(readRun(deps, RUN)).rejects.toThrow();
  });

  it("lists records oldest first when two runs exist", async () => {
    await start(deps, { runId: RUN2, source: "gmail", model: "haiku" });
    await start(deps, { runId: RUN, source: "gmail", model: "haiku" });
    const list = await listRuns(deps);
    expect(list.records.map((record) => record.runId)).toEqual([RUN, RUN2]);
  });
});

// BT-5g/T-0206 (DRM-2): a learning record is a kind of its own in state/runs/, which the list knows: it is neither a
// gather record nor a problem. A file that is neither kind, and a learning record naming another run, stay problems.
describe("listRuns and learning records", () => {
  const learningRecord = (runId: string) =>
    JSON.stringify({
      job: "learning",
      runId,
      status: "running",
      failureReason: null,
      startedAt: "2026-12-13T03:00:00.000Z",
      endedAt: null,
      model: "claude/claude-sonnet-5-5",
      usage: null,
      episodes: 3,
    });

  it("listRuns leaves a learning record out and does not count it as a problem, beside a gather record and a broken file", async () => {
    await start(deps, { runId: RUN, source: "gmail", model: "haiku" });
    const runs = path.dirname(recordPath(RUN));
    await writeFile(path.join(runs, RUN2 + ".json"), learningRecord(RUN2));
    await writeFile(path.join(runs, "00000000T000000Z-00000000.json"), "{broken");
    const list = await listRuns(deps);
    expect([list.records.map((r) => r.runId), list.problems]).toEqual([[RUN], ["00000000T000000Z-00000000.json"]]);
  });

  it("listRuns counts a learning record that names another run as a problem", async () => {
    const runs = path.dirname(recordPath(RUN));
    await mkdir(runs, { recursive: true });
    await writeFile(path.join(runs, RUN2 + ".json"), learningRecord(RUN));
    expect((await listRuns(deps)).problems).toEqual([RUN2 + ".json"]);
  });

  it("markInterruptedRuns leaves a running learning record as it is (the learning runner sweeps its own)", async () => {
    const runs = path.dirname(recordPath(RUN));
    await mkdir(runs, { recursive: true });
    await writeFile(path.join(runs, RUN2 + ".json"), learningRecord(RUN2));
    const result = await markInterruptedRuns(deps);
    expect([result, await readFile(path.join(runs, RUN2 + ".json"), "utf8")]).toEqual([{ ok: true, interrupted: [], problems: [] }, learningRecord(RUN2)]);
  });
});

describe("markInterruptedRuns", () => {
  it("marks a running record failed with the reason interrupted and logs it", async () => {
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE });
    const result = await markInterruptedRuns(deps);
    const record = await readRun(deps, RUN);
    expect([result, record?.status, record?.failureReason, record?.endedAt, record?.notesValid]).toEqual([
      { ok: true, interrupted: [RUN], problems: [] },
      "failed",
      INTERRUPTED_REASON,
      END,
      1,
    ]);
  });

  it("marks a running record failed when its run folder path is a file", async () => {
    await startAndEnd();
    await mkdir(path.dirname(runFolderFor(zaki, "gmail", RUN)), { recursive: true });
    await writeFile(runFolderFor(zaki, "gmail", RUN), "not a folder");
    const result = await markInterruptedRuns(deps);
    const record = await readRun(deps, RUN);
    expect([result, record?.status, record?.failureReason]).toEqual([
      { ok: true, interrupted: [RUN], problems: [] },
      "failed",
      INTERRUPTED_REASON,
    ]);
  });

  it("leaves a finished record and the log untouched when nothing is running", async () => {
    await startAndEnd();
    await finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null });
    const bytes = [await readFile(recordPath(RUN), "utf8"), await readFile(logPath(), "utf8")];
    clock = new Date("2026-12-03T00:00:00Z");
    const result = await markInterruptedRuns(deps);
    expect([result, await readFile(recordPath(RUN), "utf8"), await readFile(logPath(), "utf8")]).toEqual([
      { ok: true, interrupted: [], problems: [] },
      ...bytes,
    ]);
  });

  it("reports unreadable files and still fixes a later running record when the folder mixes them", async () => {
    const runs = path.dirname(recordPath(RUN));
    await mkdir(runs, { recursive: true });
    await writeFile(path.join(runs, "00000000T000000Z-00000000.json"), "{broken");
    await writeFile(path.join(runs, "notes.txt"), "x");
    // A leftover of another run's interrupted write (this run's own write would consume its own).
    await writeFile(path.join(runs, RUN + ".json.tmp"), "partial");
    await startAndEnd(RUN2);
    const result = await markInterruptedRuns(deps);
    expect([result, (await readRun(deps, RUN2))?.status]).toEqual([
      { ok: true, interrupted: [RUN2], problems: ["00000000T000000Z-00000000.json", "notes.txt"] },
      "failed",
    ]);
  });

  it("reports a record whose run id differs from its file name", async () => {
    await start(deps, { runId: RUN, source: "gmail", model: "haiku" });
    const runs = path.dirname(recordPath(RUN));
    await writeFile(path.join(runs, RUN2 + ".json"), await readFile(recordPath(RUN), "utf8"));
    const list = await listRuns(deps);
    expect([list.records.map((r) => r.runId), list.problems]).toEqual([[RUN], [RUN2 + ".json"]]);
  });

  it("reports a running run it could not finish and still finishes the next one", async () => {
    await start(deps, { runId: RUN, source: "gmail", model: "haiku" });
    await start(deps, { runId: RUN2, source: "gmail", model: "haiku" });
    const faulty: StoreFs = {
      ...nodeStoreFs,
      writeFile: (file, data) =>
        file.includes(RUN + ".json") ? Promise.reject(new Error("disk full")) : nodeStoreFs.writeFile(file, data),
    };
    const result = await markInterruptedRuns({ ...deps, fs: faulty });
    expect([result, (await readRun(deps, RUN2))?.status]).toEqual([
      { ok: true, interrupted: [RUN2], problems: [RUN + ": disk full"] },
      "failed",
    ]);
  });
});

describe("writes stay inside the Zaki folder", () => {
  const POSIX = process.platform !== "win32";
  let outside: string;
  beforeEach(async () => {
    outside = path.join(root, "outside");
    await mkdir(outside);
  });

  it("refuses to start a run and writes nothing outside when state/ is a symlink out on POSIX", async () => {
    if (!POSIX) return;
    await symlink(outside, path.join(zaki, "state"));
    expect(await startRun(deps, { runId: RUN, source: "gmail", model: "haiku" })).toEqual({ ok: false, reason: STATE_OUTSIDE_REASON });
    expect(await listTree(outside)).toEqual([]);
  });

  it("refuses to start a run when state/ is a symlink to the Zaki folder's parent on POSIX", async () => {
    if (!POSIX) return;
    await symlink(root, path.join(zaki, "state"));
    expect(await startRun(deps, { runId: RUN, source: "gmail", model: "haiku" })).toEqual({
      ok: false,
      reason: STATE_OUTSIDE_REASON,
    });
  });

  it("refuses to start a run when state/runs/ is a symlink to the Zaki folder's parent on POSIX", async () => {
    if (!POSIX) return;
    await mkdir(path.join(zaki, "state"));
    await symlink(root, path.join(zaki, "state", "runs"));
    expect(await startRun(deps, { runId: RUN, source: "gmail", model: "haiku" })).toEqual({
      ok: false,
      reason: STATE_OUTSIDE_REASON,
    });
  });

  it("refuses to start a run and writes nothing outside when state/runs/ is a symlink out on POSIX", async () => {
    if (!POSIX) return;
    await mkdir(path.join(zaki, "state"));
    await symlink(outside, path.join(zaki, "state", "runs"));
    expect(await startRun(deps, { runId: RUN, source: "gmail", model: "haiku" })).toEqual({ ok: false, reason: STATE_OUTSIDE_REASON });
    expect(await listTree(outside)).toEqual([]);
  });

  it("refuses to finish a run and writes nothing outside when state/runs/ is moved out after the start on POSIX", async () => {
    if (!POSIX) return;
    await startAndEnd();
    const text = await recordText();
    const runs = path.join(zaki, "state", "runs");
    await rm(runs, { recursive: true });
    await mkdir(path.join(outside, "runs"));
    await writeFile(path.join(outside, "runs", RUN + ".json"), text);
    await symlink(path.join(outside, "runs"), runs);
    const before = await listTree(outside);
    expect(await finishRun(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null })).toEqual(
      { ok: false, reason: STATE_OUTSIDE_REASON },
    );
    expect([await listTree(outside), await readFile(path.join(outside, "runs", RUN + ".json"), "utf8")]).toEqual([
      before,
      text,
    ]);
  });

  it("refuses to sweep and touches nothing when state/ resolves outside after a start on POSIX", async () => {
    if (!POSIX) return;
    await startAndEnd();
    const before = await recordText();
    await rm(path.join(zaki, "state"), { recursive: true });
    await mkdir(path.join(outside, "runs"));
    await writeFile(path.join(outside, "runs", RUN + ".json"), before);
    await symlink(outside, path.join(zaki, "state"));
    expect([
      await markInterruptedRuns(deps),
      await readFile(path.join(outside, "runs", RUN + ".json"), "utf8"),
    ]).toEqual([{ ok: false, reason: STATE_OUTSIDE_REASON }, before]);
  });

  it("raises on a read when state/ resolves outside on POSIX", async () => {
    if (!POSIX) return;
    await symlink(outside, path.join(zaki, "state"));
    await expect(listRuns(deps)).rejects.toThrow(STATE_OUTSIDE_REASON);
  });

  it("works when the Zaki folder itself is reached through a symlink on POSIX", async () => {
    if (!POSIX) return;
    const alias = path.join(root, "alias");
    await symlink(zaki, alias);
    const aliased = { ...deps, zakiFolder: alias };
    await start(aliased, { runId: RUN, source: "gmail", model: "haiku" });
    clock = new Date(END);
    const record = await finish(aliased, { runId: RUN, status: "failed", failureReason: "x", usage: null });
    expect([record.status, (await readRun(deps, RUN))?.status]).toEqual(["failed", "failed"]);
  });

  it("records the run failed and leaves the target untouched when log.md is a symlink out on POSIX", async () => {
    if (!POSIX) return;
    const target = path.join(outside, "target.txt");
    await writeFile(target, "keep\n");
    await symlink(target, logPath());
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE });
    const record = await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    expect([record.status, record.failureReason, (await readRun(deps, RUN))?.status, await readFile(target, "utf8")]).toEqual([
      "failed",
      LOG_REFUSED_REASON,
      "failed",
      "keep\n",
    ]);
  });

  it("records the run failed and leaves the other name untouched when log.md is a hard link", async () => {
    const target = path.join(outside, "target.txt");
    await writeFile(target, "keep\n");
    await link(target, logPath());
    await startAndEnd();
    const record = await finish(deps, { runId: RUN, status: "failed", failureReason: "boom", usage: null });
    expect([record.failureReason, await readFile(target, "utf8")]).toEqual([
      "boom; " + LOG_REFUSED_REASON,
      "keep\n",
    ]);
  });

  it("records the run failed when log.md is a folder", async () => {
    await mkdir(logPath());
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE });
    const record = await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    expect([record.status, record.failureReason]).toEqual(["failed", LOG_REFUSED_REASON]);
  });

  it("keeps a timed-out ending and adds the log refusal when log.md is a folder", async () => {
    await mkdir(logPath());
    await startAndEnd();
    const record = await finish(deps, { runId: RUN, status: "timed_out", failureReason: "limit", usage: null });
    expect([record.status, record.failureReason]).toEqual(["timed_out", "limit; " + LOG_REFUSED_REASON]);
  });

  it("appends nothing when a finished run is re-entered and log.md has become a symlink on POSIX", async () => {
    if (!POSIX) return;
    await startAndEnd();
    await finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null });
    await rm(logPath());
    const target = path.join(outside, "target.txt");
    await writeFile(target, "keep\n");
    await symlink(target, logPath());
    await finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null });
    expect(await readFile(target, "utf8")).toBe("keep\n");
  });

  it("removes a planted temporary symlink and leaves its target untouched when the record is written on POSIX", async () => {
    if (!POSIX) return;
    await startAndEnd();
    const target = path.join(outside, "victim.txt");
    await writeFile(target, "keep\n");
    await symlink(target, recordPath(RUN) + ".tmp");
    const record = await finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null });
    expect([
      await readFile(target, "utf8"),
      await readJson(recordPath(RUN)),
      (await readdir(path.dirname(recordPath(RUN)))).sort(),
    ]).toEqual(["keep\n", record, [RUN + ".json"]]);
  });

  it("replaces a planted record symlink rather than writing through it on POSIX", async () => {
    if (!POSIX) return;
    await startAndEnd();
    const text = await recordText();
    const target = path.join(outside, "victim.json");
    await writeFile(target, text);
    await rm(recordPath(RUN));
    await symlink(target, recordPath(RUN));
    await finish(deps, { runId: RUN, status: "failed", failureReason: "x", usage: null });
    expect(await readFile(target, "utf8")).toBe(text);
  });
});

// BT-5f/T-0200 (WIN, TSK-6, EPI-3): Windows refuses a rename over a file another handle holds open (a reader, a
// virus scanner); writeWhole tries again for those codes only, a bounded number of times, and never leaves its
// temporary file behind.
describe("writeWhole retries a rename refused while the file is open (T-0200)", () => {
  const OLD = "old text\n";
  const NEW = "new text\n";
  const target = () => path.join(zaki, "f.json");
  const failure = (code: string | undefined) => Object.assign(new Error(`${code ?? "no code"}: rename refused`), code === undefined ? {} : { code });
  const ALL_WAITS = ["rename", "wait 25", "rename", "wait 50", "rename", "wait 100", "rename", "wait 200", "rename", "wait 400", "rename"];

  /** A store whose rename fails with each given error in turn, then renames for real; renames and waits are logged in order. */
  function scripted(failures: Error[], extra: Partial<StoreFs> = {}) {
    const events: string[] = [];
    const fs: StoreFs = {
      ...nodeStoreFs,
      rename: async (from, to) => {
        events.push("rename");
        const next = failures.shift();
        if (next !== undefined) throw next;
        return nodeStoreFs.rename(from, to);
      },
      ...extra,
    };
    const wait = async (ms: number) => {
      events.push(`wait ${ms}`);
    };
    return { store: { ...deps, fs }, wait, events };
  }

  /** The write's outcome as a value: "ok", or the error's code (its message when it has none). */
  const outcome = (write: Promise<void>): Promise<string> =>
    write.then(
      () => "ok",
      (error: NodeJS.ErrnoException) => error.code ?? error.message,
    );

  beforeEach(async () => {
    await writeFile(target(), OLD);
  });

  it("writeWhole retries exactly EPERM, EACCES and EBUSY, waiting 25, 50, 100, 200 and 400 ms (775 ms in all)", () => {
    expect([[...RENAME_RETRY_CODES].sort(), RENAME_RETRY_WAITS_MS, RENAME_RETRY_WAITS_MS.reduce((a, b) => a + b, 0)]).toEqual([["EACCES", "EBUSY", "EPERM"], [25, 50, 100, 200, 400], 775]);
  });

  it("writeWhole renames once and never waits when the first rename succeeds", async () => {
    const { store, wait, events } = scripted([]);
    expect([await outcome(writeWhole(store, target(), NEW, wait)), events, await readFile(target(), "utf8"), await readdir(zaki)]).toEqual(["ok", ["rename"], NEW, ["f.json"]]);
  });

  it("writeWhole writes the file when the rename fails once with EPERM, after one wait of 25 ms, and leaves no temporary file", async () => {
    const { store, wait, events } = scripted([failure("EPERM")]);
    expect([await outcome(writeWhole(store, target(), NEW, wait)), events, await readFile(target(), "utf8"), await readdir(zaki)]).toEqual([
      "ok",
      ["rename", "wait 25", "rename"],
      NEW,
      ["f.json"],
    ]);
  });

  it("writeWhole writes the file when the rename fails twice with EBUSY, waiting 25 then 50 ms", async () => {
    const { store, wait, events } = scripted([failure("EBUSY"), failure("EBUSY")]);
    expect([await outcome(writeWhole(store, target(), NEW, wait)), events, await readFile(target(), "utf8"), await readdir(zaki)]).toEqual([
      "ok",
      ["rename", "wait 25", "rename", "wait 50", "rename"],
      NEW,
      ["f.json"],
    ]);
  });

  it.each([["EPERM"], ["EACCES"], ["EBUSY"]])(
    "writeWhole fails with %s after six renames, waiting only between them, and leaves the file unchanged and no temporary file",
    async (code) => {
      const { store, wait, events } = scripted(Array.from({ length: 10 }, () => failure(code)));
      expect([await outcome(writeWhole(store, target(), NEW, wait)), events, await readFile(target(), "utf8"), await readdir(zaki)]).toEqual([code, ALL_WAITS, OLD, ["f.json"]]);
    },
  );

  it.each([["EIO"], ["ENOSPC"], ["EXDEV"], ["EISDIR"], ["ENOENT"], ["eperm"], [undefined]])(
    "writeWhole fails at once with %s, never waiting, and leaves the file unchanged and no temporary file",
    async (code) => {
      const { store, wait, events } = scripted(Array.from({ length: 10 }, () => failure(code)));
      expect([await outcome(writeWhole(store, target(), NEW, wait)), events, await readFile(target(), "utf8"), await readdir(zaki)]).toEqual([
        code ?? "no code: rename refused",
        ["rename"],
        OLD,
        ["f.json"],
      ]);
    },
  );

  it("writeWhole reports the rename's own error when removing its temporary file also fails", async () => {
    let unlinks = 0;
    const { store, wait, events } = scripted([failure("EIO")], {
      unlink: async (file) => {
        unlinks += 1;
        if (unlinks === 2) throw failure("EPERM");
        return nodeStoreFs.unlink(file);
      },
    });
    // On a refused removal the temporary file stays; the next write's own leading removal clears it.
    expect([await outcome(writeWhole(store, target(), NEW, wait)), events, unlinks, await readFile(target(), "utf8"), (await readdir(zaki)).sort()]).toEqual([
      "EIO",
      ["rename"],
      2,
      OLD,
      ["f.json", "f.json.tmp"],
    ]);
  });

  it("writeWhole removes the temporary file it made when writing it fails, and never renames", async () => {
    const { store, wait, events } = scripted([], {
      writeFile: async (file) => {
        await nodeStoreFs.writeFile(file, "half");
        throw failure("ENOSPC");
      },
    });
    expect([await outcome(writeWhole(store, target(), NEW, wait)), events, await readFile(target(), "utf8"), await readdir(zaki)]).toEqual(["ENOSPC", [], OLD, ["f.json"]]);
  });

  it("writeWhole leaves a temporary file it did not make when its own create finds the name taken", async () => {
    const { store, wait, events } = scripted([], {
      writeFile: async (file, data) => {
        await nodeStoreFs.writeFile(file, "another writer\n");
        return nodeStoreFs.writeFile(file, data);
      },
    });
    expect([await outcome(writeWhole(store, target(), NEW, wait)), events, await readFile(target(), "utf8"), await readFile(target() + ".tmp", "utf8")]).toEqual([
      "EEXIST",
      [],
      OLD,
      "another writer\n",
    ]);
  });
});

describe("store faults", () => {
  type Op = "mkdir" | "unlink" | "writeFile" | "rename" | "appendFile";

  function faultingFs(target: number, calls: Op[]): StoreFs {
    let count = 0;
    const guard = <A extends unknown[], R>(op: Op, fn: (...args: A) => Promise<R>) =>
      (...args: A): Promise<R> => {
        calls.push(op);
        count += 1;
        if (count === target) return Promise.reject(new Error("one-shot fault"));
        return fn(...args);
      };
    return {
      ...nodeStoreFs,
      mkdir: guard("mkdir", nodeStoreFs.mkdir),
      unlink: guard("unlink", nodeStoreFs.unlink),
      writeFile: guard("writeFile", nodeStoreFs.writeFile),
      rename: guard("rename", nodeStoreFs.rename),
      appendFile: guard("appendFile", nodeStoreFs.appendFile),
    };
  }

  // The lifecycle's two steps; a step that raises is re-entered, the step before it is not.
  const steps: Array<(store: RunsStoreDeps) => Promise<unknown>> = [
    (store) => {
      clock = new Date(START);
      return startRun(store, { runId: RUN, source: "gmail", model: "haiku" });
    },
    (store) => {
      clock = new Date(END);
      return finishRun(store, { runId: RUN, status: "succeeded", failureReason: null, usage: USAGE });
    },
  ];

  async function snapshot() {
    return {
      record: await readFile(recordPath(RUN), "utf8"),
      log: await readFile(logPath(), "utf8"),
      runs: await readdir(path.dirname(recordPath(RUN))),
    };
  }

  async function runWithOneFault(target: number): Promise<{ calls: Op[]; raised: boolean }> {
    const calls: Op[] = [];
    const store = { ...deps, fs: faultingFs(target, calls) };
    let raised = false;
    for (const step of steps) {
      try {
        await step(store);
      } catch (error) {
        expect((error as Error).message).toBe("one-shot fault");
        raised = true;
        await step(store);
      }
    }
    return { calls, raised };
  }

  it("converges to the fault-free bytes when any one write raises once and its step is re-entered", async () => {
    await writeNotes(RUN, { "a.md": NOTE });
    await writeFile(logPath(), "# Log\n");
    const control = await runWithOneFault(0);
    const expected = await snapshot();
    const writes = control.calls.length;
    expect(control.calls).toEqual([
      ...["mkdir", "mkdir", "mkdir", "unlink", "writeFile", "rename"],
      ...["unlink", "writeFile", "rename", "appendFile"],
    ]);
    const results: string[] = [];
    for (let target = 1; target <= writes; target++) {
      await rm(path.join(zaki, "state"), { recursive: true, force: true });
      await writeFile(logPath(), "# Log\n");
      const outcome = await runWithOneFault(target);
      const actual = await snapshot();
      results.push(`${target}:${outcome.raised}:${JSON.stringify(actual) === JSON.stringify(expected)}`);
    }
    expect(results).toEqual(Array.from({ length: writes }, (_, i) => `${i + 1}:true:true`));
  });
});

describe("usage shape", () => {
  it("accepts what Paseo's waitForFinish reports as final.lastUsage", () => {
    type PaseoUsage = NonNullable<NonNullable<PaseoAgentRunResult["final"]>["lastUsage"]>;
    expectTypeOf<PaseoUsage>().toEqualTypeOf<AgentUsage>();
  });
});

// BT-2/T-0053: secrets leave the notes before they are counted (GTH-13, GTH-3, AGT-4). Fixture
// secrets are synthetic and built from fragments at run time.
describe("finishRun removes secrets before counting (GTH-13)", () => {
  const SECRET = ["sk", "-ant-", "api03-", "SENTINEL", "Zq8Xw2Lm5Rt7Vb3Nk9Hd4Zq8Xw2Lm5Rt7Vb3Nk9"].join("");
  const SECRET_NOTE = NOTE + "use " + SECRET + " now\n";
  const REDACTED_NOTE = NOTE + "use [secret removed] now\n";
  const notePath = (runId: string, name: string) => path.join(runFolderFor(zaki, "gmail", runId), name);

  it("records how many it replaced and counts the rewritten note when the run succeeds", async () => {
    await writeNotes(RUN, { "a.md": SECRET_NOTE, "b.md": NOTE });
    await startAndEnd();
    const record = await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    expect([record.status, record.secretsRemoved, record.notesValid, await readFile(notePath(RUN, "a.md"), "utf8")]).toEqual([
      "succeeded",
      1,
      2,
      REDACTED_NOTE,
    ]);
  });

  it("records zero replacements when no note holds a secret", async () => {
    await writeNotes(RUN, { "a.md": NOTE });
    await startAndEnd();
    const record = await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    expect([record.status, record.secretsRemoved]).toEqual(["succeeded", 0]);
  });

  it("finishRun adds the secrets its caller removed before writing to the pass's own count when given (BT-4/T-0102)", async () => {
    await writeNotes(RUN, { "a.md": SECRET_NOTE, "b.md": NOTE });
    await startAndEnd();
    const record = await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null, secretsRemovedBefore: 3 });
    expect([record.status, record.secretsRemoved]).toEqual(["succeeded", 4]);
  });

  it("fails a succeeded ending naming the count when a note cannot be checked", async () => {
    const other = path.join(root, "elsewhere.md");
    await writeFile(other, SECRET_NOTE);
    await writeNotes(RUN, { "a.md": SECRET_NOTE });
    await link(other, notePath(RUN, "b.md"));
    await startAndEnd();
    const record = await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    expect([record.status, record.failureReason, record.secretsRemoved, await readFile(other, "utf8")]).toEqual([
      "failed",
      "notes not checked for secrets: 1",
      1,
      SECRET_NOTE,
    ]);
  });

  it("adds the unchecked count to the reason of a run that already failed", async () => {
    const other = path.join(root, "elsewhere.md");
    await writeFile(other, NOTE);
    await writeNotes(RUN, {});
    await link(other, notePath(RUN, "b.md"));
    await startAndEnd();
    const record = await finish(deps, { runId: RUN, status: "failed", failureReason: "boom", usage: null });
    expect([record.status, record.failureReason]).toEqual(["failed", "boom; notes not checked for secrets: 1"]);
  });

  it("does not edit a note again once its run has ended", async () => {
    await writeNotes(RUN, { "a.md": NOTE });
    await startAndEnd();
    await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    await writeFile(notePath(RUN, "late.md"), SECRET_NOTE);
    const again = await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    expect([again.secretsRemoved, await readFile(notePath(RUN, "late.md"), "utf8")]).toEqual([0, SECRET_NOTE]);
  });

  it("removes the secrets of a run it marks interrupted", async () => {
    await writeNotes(RUN, { "a.md": SECRET_NOTE });
    await startAndEnd();
    await markInterruptedRuns(deps);
    const record = await readRun(deps, RUN);
    expect([record?.status, record?.secretsRemoved, await readFile(notePath(RUN, "a.md"), "utf8")]).toEqual([
      "failed",
      1,
      REDACTED_NOTE,
    ]);
  });

  it("puts the secret in neither the record nor log.md when a note held it", async () => {
    await writeFile(logPath(), "# Log\n");
    await writeNotes(RUN, { "a.md": SECRET_NOTE });
    await startAndEnd();
    await finish(deps, { runId: RUN, status: "succeeded", failureReason: null, usage: null });
    expect([(await recordText()).includes("SENTINEL"), (await readFile(logPath(), "utf8")).includes("SENTINEL")]).toEqual([false, false]);
  });

  it("removes a secret from the failure reason before the record and log.md hold it (Q2 ruling)", async () => {
    await writeFile(logPath(), "# Log\n");
    await writeNotes(RUN, {});
    await startAndEnd();
    const record = await finish(deps, { runId: RUN, status: "failed", failureReason: "the gather reported an error: key " + SECRET, usage: null });
    const log = await readFile(logPath(), "utf8");
    expect([record.failureReason, log.includes("SENTINEL"), log.includes("[secret removed]")]).toEqual([
      "the gather reported an error: key [secret removed]",
      false,
      true,
    ]);
  });
});

// BT-2/T-0052 (GTH-12, GTH-8): a capped ending keeps its notes and names its dates, unless a check
// that fails a succeeded run fails it too. The store's runs here are of "gmail", a source id the
// registry does not hold, so the sentence names the id.
describe("finishRun for a capped run (GTH-12, GTH-8)", () => {
  const DATES = ["2026-11-30", "2026-12-01"];
  const SENTENCE = "Some items from gmail changed on 2026-11-30, 2026-12-01 may be missing";
  const cappedEnding = { runId: RUN, status: "capped" as const, failureReason: null, usage: null, cappedDates: DATES };

  it("records the run capped with its dates and counts and keeps its notes", async () => {
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE, "b.md": NOTE });
    const record = await finish(deps, cappedEnding);
    const expected: RunRecord = {
      runId: RUN,
      source: "gmail",
      status: "capped",
      failureReason: null,
      startedAt: START,
      endedAt: END,
      notesValid: 2,
      notesInvalid: 0,
      model: "haiku",
      usage: null,
      secretsRemoved: 0,
      kindCounts: { kinds: [], other: 2 },
      cappedDates: DATES,
    };
    expect([record, await readJson(recordPath(RUN)), (await readdir(runFolderFor(zaki, "gmail", RUN))).sort()]).toEqual([
      expected,
      expected,
      ["a.md", "b.md"],
    ]);
  });

  it("writes a capped log line naming each date and saying items may be missing", async () => {
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE });
    await finish(deps, cappedEnding);
    expect(await readFile(logPath(), "utf8")).toBe(`- ${RUN} gmail capped ${END} notes 1 valid, 0 invalid: ${SENTENCE}\n`);
  });

  it("records no reason when a capped ending is given one", async () => {
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE });
    const record = await finish(deps, { ...cappedEnding, failureReason: "SESSION-TEXT" });
    expect([record.status, record.failureReason]).toEqual(["capped", null]);
  });

  it("records a failure with no capped dates when a capped run's folder holds an invalid note (GTH-8)", async () => {
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE, "bad.md": BAD_NOTE });
    const record = await finish(deps, cappedEnding);
    expect([record.status, record.failureReason, record.notesInvalid, "cappedDates" in record]).toEqual(["failed", "invalid notes: 1", 1, false]);
    expect(await readFile(logPath(), "utf8")).toBe(`- ${RUN} gmail failed ${END} notes 1 valid, 1 invalid: invalid notes: 1\n`);
  });

  it("records a failure with no capped dates when a capped run's folder is missing", async () => {
    await startAndEnd();
    const record = await finish(deps, cappedEnding);
    expect([record.status, record.failureReason, "cappedDates" in record]).toEqual(["failed", "run folder missing", false]);
  });

  it("records a failure with no capped dates when a capped run's note cannot be checked for secrets", async () => {
    const other = path.join(root, "elsewhere.md");
    await writeFile(other, NOTE);
    await writeNotes(RUN, { "a.md": NOTE });
    await link(other, path.join(runFolderFor(zaki, "gmail", RUN), "b.md"));
    await startAndEnd();
    const record = await finish(deps, cappedEnding);
    expect([record.status, record.failureReason, "cappedDates" in record]).toEqual(["failed", "notes not checked for secrets: 1", false]);
  });

  it("records a failure with no capped dates when log.md is a folder", async () => {
    await mkdir(logPath());
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE });
    const record = await finish(deps, cappedEnding);
    expect([record.status, record.failureReason, "cappedDates" in record]).toEqual(["failed", LOG_REFUSED_REASON, false]);
  });

  it.each([
    ["a capped ending names no dates", { ...cappedEnding, cappedDates: undefined }],
    ["a capped ending names an empty list", { ...cappedEnding, cappedDates: [] }],
    ["a capped ending names a date that does not exist", { ...cappedEnding, cappedDates: ["2026-11-31"] }],
    ["a succeeded ending names dates", { ...cappedEnding, status: "succeeded" as const }],
    ["a failed ending names dates", { ...cappedEnding, status: "failed" as const, failureReason: "boom" }],
  ])("refuses the ending and leaves the record running when %s", async (_label, ending) => {
    await startAndEnd();
    await writeNotes(RUN, { "a.md": NOTE });
    await expect(finishRun(deps, ending)).rejects.toThrow();
    expect((await readRun(deps, RUN))?.status).toBe("running");
  });
});

// BT-5h/T-0242 (LRN-3, LRN-8): a dry-run record is a kind of its own in state/runs/. The runs list neither shows it nor
// counts it as a problem, the learning and compile lists leave it out, and it is finished once.
describe("dry-run records", () => {
  const EPISODE = "e-00000000000a";
  const USAGE: AgentUsage = { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5, totalCostUsd: 0, contextWindowMaxTokens: 200000, contextWindowUsedTokens: 15 };
  const startDry = async (runId: string) => {
    const started = await startDryRunRecord(deps, { runId, model: "claude/claude-opus-5-5", episodeId: EPISODE });
    if (!started.ok) throw new Error(started.reason);
    return started.record;
  };

  it("startDryRunRecord writes a running record with the episode and no usage or output size", async () => {
    await startDry(RUN);
    expect(JSON.parse(await readFile(recordPath(RUN), "utf8"))).toEqual({
      job: "skill-dry-run",
      runId: RUN,
      status: "running",
      failureReason: null,
      startedAt: START,
      endedAt: null,
      model: "claude/claude-opus-5-5",
      usage: null,
      episodeId: EPISODE,
      outputBytes: null,
    });
  });

  it("startDryRunRecord refuses a run that already has a record and leaves it as it is", async () => {
    await startDry(RUN);
    const before = await readFile(recordPath(RUN), "utf8");
    clock = new Date(END);
    const again = await startDryRunRecord(deps, { runId: RUN, model: "other", episodeId: EPISODE });
    expect([again, await readFile(recordPath(RUN), "utf8")]).toEqual([{ ok: false, reason: "the run already has a record" }, before]);
  });

  it("finishDryRunRecord records the ending with usage and output size once; a second finish changes nothing", async () => {
    await startDry(RUN);
    clock = new Date(END);
    const first = await finishDryRunRecord(deps, RUN, { status: "succeeded", reason: null, usage: USAGE, outputBytes: 42 });
    clock = new Date("2026-12-01T23:59:00.000Z");
    const second = await finishDryRunRecord(deps, RUN, { status: "failed", reason: "late", usage: null, outputBytes: null });
    expect([first.status, first.endedAt, first.usage, first.outputBytes, second, JSON.parse(await readFile(recordPath(RUN), "utf8"))]).toEqual(["succeeded", END, USAGE, 42, first, first]);
  });

  it("finishDryRunRecord keeps no output size on a failed ending", async () => {
    await startDry(RUN);
    const ended = await finishDryRunRecord(deps, RUN, { status: "failed", reason: "the output file is empty", usage: USAGE, outputBytes: 7 });
    expect([ended.status, ended.failureReason, ended.outputBytes]).toEqual(["failed", "the output file is empty", null]);
  });

  it.each<[string, Record<string, unknown>]>([
    ["a running record with an end time", { status: "running", endedAt: END }],
    ["a failed record with no reason", { status: "failed", endedAt: END }],
    ["a failed record with an output size", { status: "failed", endedAt: END, failureReason: "x", outputBytes: 3 }],
    ["a succeeded record with no output size (RT1 N7)", { status: "succeeded", endedAt: END }],
    ["a record naming an episode id of another shape", { episodeId: "../e-00000000000a" }],
    ["a record with a key the format does not have", { output: "text" }],
  ])("dryRunRecordSchema refuses %s", (_name, over) => {
    const base = { job: "skill-dry-run", runId: RUN, status: "running", failureReason: null, startedAt: START, endedAt: null, model: "m", usage: null, episodeId: EPISODE, outputBytes: null };
    expect([dryRunRecordSchema.safeParse(base).success, dryRunRecordSchema.safeParse({ ...base, ...over }).success]).toEqual([true, false]);
  });

  it("listRuns leaves a dry-run record out and does not count it as a problem, beside a gather record and a broken file", async () => {
    await start(deps, { runId: RUN, source: "gmail", model: "haiku" });
    await startDry(RUN2);
    await writeFile(path.join(path.dirname(recordPath(RUN)), "00000000T000000Z-00000000.json"), "{broken");
    const list = await listRuns(deps);
    expect([list.records.map((r) => r.runId), list.problems]).toEqual([[RUN], ["00000000T000000Z-00000000.json"]]);
  });

  it("listRuns counts a dry-run record that names another run as a problem", async () => {
    await startDry(RUN);
    await writeFile(recordPath(RUN2), await readFile(recordPath(RUN), "utf8"));
    await rm(recordPath(RUN));
    expect((await listRuns(deps)).problems).toEqual([RUN2 + ".json"]);
  });

  it("listDryRunRecords leaves out a dry-run record that names another run", async () => {
    await startDry(RUN);
    await writeFile(recordPath(RUN2), await readFile(recordPath(RUN), "utf8"));
    expect((await listDryRunRecords(deps)).map((r) => r.runId)).toEqual([RUN]);
  });

  it("the learning and compile lists leave a dry-run record out, and listDryRunRecords lists only it", async () => {
    await start(deps, { runId: RUN, source: "gmail", model: "haiku" });
    await startDry(RUN2);
    expect([await listLearningRecords(deps), await listCompileRecords(deps), (await listDryRunRecords(deps)).map((r) => r.runId)]).toEqual([[], [], [RUN2]]);
  });

  it("markInterruptedRuns leaves a running dry-run record as it is (the dry-run runner sweeps its own)", async () => {
    await startDry(RUN2);
    const before = await readFile(recordPath(RUN2), "utf8");
    expect([await markInterruptedRuns(deps), await readFile(recordPath(RUN2), "utf8")]).toEqual([{ ok: true, interrupted: [], problems: [] }, before]);
  });

  it("sweepStaleDryRuns marks every running dry-run record but the one it skips, and leaves an ended one", async () => {
    const THIRD = "20261201T231500Z-0000cafe";
    await startDry(RUN);
    await startDry(RUN2);
    await startDry(THIRD);
    await finishDryRunRecord(deps, THIRD, { status: "succeeded", reason: null, usage: null, outputBytes: 1 });
    clock = new Date(END);
    const swept = await sweepStaleDryRuns(deps, RUN2);
    const read = async (runId: string) => JSON.parse(await readFile(recordPath(runId), "utf8"));
    expect([swept, (await read(RUN)).failureReason, (await read(RUN)).endedAt, (await read(RUN2)).status, (await read(THIRD)).status]).toEqual([[RUN], INTERRUPTED_REASON, END, "running", "succeeded"]);
  });
});
