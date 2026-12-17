// BT-2/T-0057: the Compile now button and the compile status line (CMP-9, US-BRN-3 (PRD)); BT-5c/T-0146 (UI-20,
// UI-19): they read as the last update with Update now, its times as people say them in his time zone, no path.
import { describe, expect, it } from "vitest";
import type { CompileRecord } from "../shared/compile-rpc";
import { compileButton, compileStartLine, compileStatusLine } from "./compile-view";
import type { SetupStatus } from "./setup-view";

const READY: SetupStatus = { state: "ok", folder: "/z", setUp: true, upToDate: true, pendingNew: [] };
const NOT_SET_UP: SetupStatus = { state: "ok", folder: "/z", setUp: false, upToDate: false, pendingNew: [] };
const RUN = "20261202T100000Z-00000001";

function record(over: Partial<CompileRecord>): CompileRecord {
  return {
    job: "compile",
    runId: RUN,
    status: "succeeded",
    failureReason: null,
    startedAt: "2026-12-02T10:00:00.000Z",
    endedAt: "2026-12-02T10:07:30.000Z",
    model: "claude/claude-sonnet-5-5",
    usage: null,
    gatherRuns: ["20261201T080000Z-0000000a"],
    pagesWritten: ["wiki/person/ada.md", "wiki/topic/engines.md"],
    pagesInvalid: [],
    ...over,
  };
}

// 2026-12-02 12:07:30 UTC: the ended compile above is 4 h 0 min old; the running one started 2 h 7 min ago.
const NOW = new Date("2026-12-02T14:07:30.000Z");
const OFFSET = () => 120;

describe("compileButton", () => {
  it.each([
    ["a compile is going", true, false, READY, { label: "Updating...", disabled: true, note: null }],
    ["a press is pending", false, true, READY, { label: "Updating...", disabled: true, note: null }],
    ["the folder is not checked yet", false, false, null, { label: "Update now", disabled: true, note: null }],
    ["the folder is refused", false, false, { state: "refused", message: "no" } as SetupStatus, { label: "Update now", disabled: true, note: null }],
    ["the folder is not set up", false, false, NOT_SET_UP, { label: "Update now", disabled: true, note: "Set up the Zaki folder first." }],
    ["the folder is set up and nothing runs", false, false, READY, { label: "Update now", disabled: false, note: null }],
  ])("compileButton reads as expected when %s", (_name, running, pending, setup, expected) => {
    expect(compileButton(running, pending, setup)).toEqual(expected);
  });
});

describe("compileStatusLine (UI-20, UI-19)", () => {
  it.each([
    ["no answer has come", null, "Checking when your brain was last updated..."],
    ["the server refused", { ok: false, message: "Compile is off: X." }, "Compile is off: X."],
    ["the server refused naming a path", { ok: false, message: "Could not read /Users/jo/Zaki/state/runs/x.json." }, "Could not read a file on this computer."],
    ["nothing is recorded", { ok: true, record: null, running: false }, "Your brain has not been updated yet."],
    ["a compile is starting before its record", { ok: true, record: null, running: true }, "Your brain update is starting."],
    ["a running compile is going", { ok: true, record: record({ status: "running", endedAt: null, startedAt: "2026-12-02T12:00:00.000Z" }), running: true }, "Updating your brain now, started 2 h ago."],
    [
      "a running record has no compile going",
      { ok: true, record: record({ status: "running", endedAt: null }), running: false },
      "The last update's record says it is still going, started 4 h ago, but nothing is updating your brain.",
    ],
    ["the last compile succeeded", { ok: true, record: record({}), running: false }, "Your brain was last updated 4 h ago: 2 pages changed."],
    [
      "the last compile wrote one page",
      { ok: true, record: record({ pagesWritten: ["wiki/person/ada.md"] }), running: false },
      "Your brain was last updated 4 h ago: 1 page changed.",
    ],
    [
      "the last compile ended on another day",
      { ok: true, record: record({ endedAt: "2026-11-21T09:00:00.000Z" }), running: false },
      "Your brain was last updated 21 Nov: 2 pages changed.",
    ],
    [
      "the last compile failed",
      { ok: true, record: record({ status: "failed", failureReason: "invalid pages: 1 (wiki/person/ada.md: bad)", pagesInvalid: [{ page: "wiki/person/ada.md", reason: "bad" }] }), running: false },
      "The last update failed 4 h ago: Zaki found a problem with the pages Claude wrote. Try again.",
    ],
    // BT-5c/T-0160 rt1 B2: the walk's start failure is said in plain words, never as the server wrote it.
    [
      "the last compile's session could not be started",
      { ok: true, record: record({ status: "failed", failureReason: "the session could not be started: Provider 'claude' is not available. Available providers: none. Use one of those providers, or install/configure 'claude'." }), running: false },
      "Zaki could not start Claude just now. Try again.",
    ],
    [
      "the last compile timed out",
      { ok: true, record: record({ status: "timed_out", failureReason: "too long" }), running: false },
      "The last update took too long, so Zaki stopped it 4 h ago. Try again.",
    ],
    [
      "an ended compile is shown while a new one starts",
      { ok: true, record: record({}), running: true },
      "Your brain update is starting.",
    ],
  ] as const)("compileStatusLine says the expected sentence when %s", (_name, latest, expected) => {
    expect(compileStatusLine(latest as Parameters<typeof compileStatusLine>[0], NOW, OFFSET)).toBe(expected);
  });
});

describe("compileStartLine", () => {
  it.each([
    ["the start was refused", { ok: false, message: "Nothing new to compile: no gathered notes are waiting." }, "Nothing new to compile: no gathered notes are waiting."],
    ["the start failed with host text (T-0168)", { ok: false, message: "The compile did not start: EACCES /Users/jo/Zaki/state" }, "Zaki could not start that just now. Try again."],
    ["a compile was already running", { ok: true, runId: RUN, alreadyRunning: true }, "Zaki was already updating your brain, so no new update was started."],
    ["a new compile started", { ok: true, runId: RUN, alreadyRunning: false }, null],
  ] as const)("compileStartLine says the expected line when %s", (_name, result, expected) => {
    expect(compileStartLine(result)).toBe(expected);
  });
});
