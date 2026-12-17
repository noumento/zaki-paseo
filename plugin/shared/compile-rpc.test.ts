// BT-2/T-0057: the compile record schema and the Compile now contracts (CMP-1, CMP-9).
import { describe, expect, it } from "vitest";
import {
  compileInputSchema,
  compileRecordSchema,
  isBrainPagePath,
  latestCompileRpc,
  startCompileRpc,
  type CompileRecord,
} from "./compile-rpc";

const RECORD: CompileRecord = {
  job: "compile",
  runId: "20261202T100000Z-0c0c0c0c",
  status: "failed",
  failureReason: "invalid pages: 1",
  startedAt: "2026-12-02T10:00:00.000Z",
  endedAt: "2026-12-02T10:12:00.000Z",
  model: "claude/claude-sonnet-5-5",
  usage: null,
  gatherRuns: ["20261201T080000Z-00000001"],
  pagesWritten: ["wiki/person/ada-lovelace.md"],
  pagesInvalid: [{ page: "wiki/person/ada-lovelace.md", reason: "the page has no ## State section" }],
};

describe("isBrainPagePath", () => {
  it.each([
    ["wiki/person/ada-lovelace.md", true],
    ["wiki/topic/a1.md", true],
    ["wiki/more.md", false],
    ["wiki/person/claude.md", false],
    ["wiki/person/Ada.md", false],
    ["wiki/person/con.md", false],
    ["wiki/../CLAUDE.md", false],
    ["wiki/Person/ada.md", false],
    ["wiki/person/sub/ada.md", false],
    ["wiki/person/ada.md/extra.md", false],
    ["/wiki/person/ada.md", false],
    ["wiki\\person\\ada.md", false],
    ["sources/notion/ada.md", false],
    ["ada.md", false],
    ["wiki/person/ada.md\n", false],
  ])("isBrainPagePath(%j) is %s", (value, expected) => {
    expect(isBrainPagePath(value)).toBe(expected);
  });
});

describe("compileRecordSchema", () => {
  it("compileRecordSchema accepts a failed record with its invalid pages", () => {
    expect(compileRecordSchema.parse(RECORD)).toEqual(RECORD);
  });

  it.each([
    ["a succeeded record with an invalid page", { status: "succeeded", failureReason: null }],
    ["a running record with an end time", { status: "running", failureReason: null }],
    ["a failed record with no reason", { failureReason: null }],
    ["another job", { job: "gather" }],
    ["an extra key", { source: "notion" }],
    ["a written page that is not a brain page", { pagesWritten: ["CLAUDE.md"] }],
    ["a handed run id that is not one", { gatherRuns: ["../x"] }],
  ])("compileRecordSchema refuses %s", (_name, change) => {
    expect(compileRecordSchema.safeParse({ ...RECORD, ...change }).success).toBe(false);
  });
});

// BT-3/T-0088 (TSK-2): a succeeded compile carries how many task drafts it created, merged and dropped.
const SUCCEEDED: CompileRecord = { ...RECORD, status: "succeeded", failureReason: null, pagesInvalid: [] };
const COUNTS = { created: 2, merged: 1, dropped: 3 };

describe("compileRecordSchema task counts (TSK-2, T-0088)", () => {
  it("compileRecordSchema accepts a succeeded record with its task counts", () => {
    expect(compileRecordSchema.safeParse({ ...SUCCEEDED, tasks: COUNTS })).toEqual({ success: true, data: { ...SUCCEEDED, tasks: COUNTS } });
  });

  it("compileRecordSchema still accepts a succeeded record with no task counts (records before T-0088)", () => {
    expect(compileRecordSchema.safeParse(SUCCEEDED).success).toBe(true);
  });

  it.each([
    ["counts on a failed record", { ...RECORD, tasks: COUNTS }],
    ["a negative count", { ...SUCCEEDED, tasks: { ...COUNTS, dropped: -1 } }],
    ["a count that is not a whole number", { ...SUCCEEDED, tasks: { ...COUNTS, created: 1.5 } }],
    ["a missing count", { ...SUCCEEDED, tasks: { created: 1, merged: 0 } }],
    ["text beside the counts", { ...SUCCEEDED, tasks: { ...COUNTS, title: "Send Sam the invoice" } }],
  ])("compileRecordSchema refuses %s", (_name, record) => {
    expect(compileRecordSchema.safeParse(record).success).toBe(false);
  });
});

// BT-4/T-0103 (PRJ-6): proposal counts sit beside the task counts, counts only.
describe("compileRecordSchema proposal counts (PRJ-6, T-0103)", () => {
  const PROPOSALS = { kept: 1, dropped: 2 };

  it("compileRecordSchema accepts a succeeded record with its proposal counts", () => {
    expect(compileRecordSchema.safeParse({ ...SUCCEEDED, tasks: COUNTS, proposals: PROPOSALS })).toEqual({
      success: true,
      data: { ...SUCCEEDED, tasks: COUNTS, proposals: PROPOSALS },
    });
  });

  it.each([
    ["proposal counts on a failed record", { ...RECORD, proposals: PROPOSALS }],
    ["a negative count", { ...SUCCEEDED, proposals: { kept: -1, dropped: 0 } }],
    ["a missing count", { ...SUCCEEDED, proposals: { kept: 1 } }],
    ["a title beside the counts", { ...SUCCEEDED, proposals: { ...PROPOSALS, title: "Flat move" } }],
  ])("compileRecordSchema refuses %s", (_name, record) => {
    expect(compileRecordSchema.safeParse(record).success).toBe(false);
  });
});

describe("the Compile now contracts", () => {
  it("the contracts are named compile.start and compile.latest-run", () => {
    expect([startCompileRpc.name, latestCompileRpc.name]).toEqual(["compile.start", "compile.latest-run"]);
  });

  it("the compile input refuses any key", () => {
    expect([compileInputSchema.safeParse({}).success, compileInputSchema.safeParse({ runFolders: ["sources"] }).success]).toEqual([true, false]);
  });
});
