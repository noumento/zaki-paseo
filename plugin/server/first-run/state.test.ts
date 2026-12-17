// BT-5c/T-0139 (UI-14): first-run.step answers the step from the Zaki folder's state, in real temporary
// folders with synthetic content only. Every fact it needs that cannot be read is a refusal, never "done";
// a fact it does not need is never read (the pricing arm).
import fs from "node:fs";
import { link, lstat, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIRST_RUN_REFUSALS, type FirstRunStepOutput } from "../../shared/first-run-rpc";
import { setSwitch } from "../connectors/store";
import { writeCursor } from "../gather/cursor";
import { MAX_ONBOARDING_RESULT_BYTES } from "../onboarding/run";
import { skipSuggestion } from "../onboarding/suggestions";
import { nodeStoreFs } from "../runs-store";
import { nodeIo, runSetup, setupStatus, type StatusResult } from "../setup";
import { TEMPLATES } from "../templates/registry";
import { createFirstRunHandler } from "./state";

const NOW = new Date("2026-12-06T12:00:00.000Z");
const RUN_ID = "20261206T110000Z-0000000a";
const NOTION = "claude_ai_Notion";

let tmp: string;
let zaki: string;
let running: boolean;

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), "zaki-t0139-first-run-")));
  zaki = path.join(tmp, "Zaki");
  running = false;
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const at = (...parts: string[]) => path.join(zaki, ...parts);

function step(status: () => Promise<StatusResult> = () => setupStatus(zaki, TEMPLATES)): Promise<FirstRunStepOutput> {
  const handler = createFirstRunHandler({ setupStatus: status, fs: nodeStoreFs, onboardingRunning: async () => running, now: () => NOW });
  return handler({});
}

const setUp = async () => {
  const result = await runSetup(zaki, TEMPLATES, nodeIo, () => NOW);
  if (result.state !== "ok") throw new Error("setup failed in the fixture: " + JSON.stringify(result));
};
const switchOn = async (on = true) => {
  const result = await setSwitch(zaki, [], NOTION, on);
  if (!result.ok) throw new Error("switch failed in the fixture: " + result.reason);
};
const read = () => writeCursor({ zakiFolder: zaki, now: () => NOW, fs: nodeStoreFs }, "notion", new Date("2026-11-07T00:00:00.000Z"), RUN_ID);
// BT-5d/T-0170: a finished run is its folder plus the result file the runner keeps; a bare folder is a run that never finished.
const finishedResult = (runId: string, suggestions: unknown[] = []) => JSON.stringify({ status: "finished", run_id: runId, suggestions });
const runFolder = (runId: string) => mkdir(at("onboarding-runs", runId), { recursive: true });
const result = async (runId: string, text: string) => {
  await runFolder(runId);
  await writeFile(at("onboarding-runs", runId, "result.json"), text);
};
const onboardingRan = () => result(RUN_ID, finishedResult(RUN_ID));
const OPEN = {
  id: "deal",
  heading: "Deals",
  description: "A sale he is working on",
  reason: "Several pages track sales",
  sources: [{ title: "Pipeline", url: "https://example.com/pipeline" }],
  status: "open",
  run_id: RUN_ID,
  created: NOW.toISOString(),
};
const suggestions = (entries: unknown[]) => writeFile(at("state", "ontology-suggestions.json"), JSON.stringify({ schema: 1, suggestions: entries }));
const refused = (reason: keyof typeof FIRST_RUN_REFUSALS) => ({ ok: false, reason, message: FIRST_RUN_REFUSALS[reason] });

describe("first-run.step answers the step from the folder's state (UI-14)", () => {
  it("first-run.step answers each folder state's own step when one fact at a time is added", async () => {
    const answers: [string, FirstRunStepOutput][] = [];
    answers.push(["empty folder", await step()]);
    await setUp();
    answers.push(["set up", await step()]);
    await switchOn();
    answers.push(["a tool switched on", await step()]);
    await read();
    answers.push(["a tool read", await step()]);
    await onboardingRan();
    running = true;
    answers.push(["kinds of page running", await step()]);
    running = false;
    await suggestions([OPEN]);
    answers.push(["an open suggestion", await step()]);
    const skipped = await skipSuggestion(zaki, "deal");
    answers.push(["every suggestion decided", await step()]);
    expect([skipped.ok, answers]).toEqual([
      true,
      [
        ["empty folder", { ok: true, step: "set-up" }],
        ["set up", { ok: true, step: "tools" }],
        ["a tool switched on", { ok: true, step: "reading" }],
        ["a tool read", { ok: true, step: "kinds" }],
        ["kinds of page running", { ok: true, step: "kinds" }],
        ["an open suggestion", { ok: true, step: "kinds" }],
        ["every suggestion decided", { ok: true, step: "done" }],
      ],
    ]);
  });

  it("first-run.step answers done when kinds of page ran and kept no suggestion", async () => {
    await setUp();
    await read();
    await onboardingRan();
    expect(await step()).toEqual({ ok: true, step: "done" });
  });

  it("first-run.step keeps a read folder past the tools step when every tool is switched off again", async () => {
    await setUp();
    await switchOn();
    await read();
    await switchOn(false);
    const kinds = await step();
    await onboardingRan();
    expect([kinds, await step()]).toEqual([
      { ok: true, step: "kinds" },
      { ok: true, step: "done" },
    ]);
  });

  it("first-run.step never sends a read folder back to the set-up step when setup has a file to add again (red-team rt1 B1)", async () => {
    await setUp();
    await read();
    await onboardingRan();
    const before = await step();
    fs.rmSync(at(".claude", "skills", "onboarding", "SKILL.md"));
    const status = await setupStatus(zaki, TEMPLATES);
    expect([before, status.state === "ok" && status.setUp, await step()]).toEqual([{ ok: true, step: "done" }, false, { ok: true, step: "done" }]);
  });

  it("first-run.step answers the set-up step for a switched-on folder never read when setup has a file to add again (red-team rt2 S-c)", async () => {
    await setUp();
    await switchOn();
    const before = await step();
    fs.rmSync(at(".claude", "skills", "onboarding", "SKILL.md"));
    const status = await setupStatus(zaki, TEMPLATES);
    expect([before, status.state === "ok" && status.setUp, await step()]).toEqual([{ ok: true, step: "reading" }, false, { ok: true, step: "set-up" }]);
  });

  it("first-run.step counts only a cursor file it can read as a read, beside a stray file and a leftover temporary file", async () => {
    await setUp();
    await switchOn();
    await mkdir(at("state", "cursors"), { recursive: true });
    await writeFile(at("state", "cursors", "notes.txt"), "not a cursor");
    await writeFile(at("state", "cursors", "notion.json.tmp"), "{}");
    const before = await step();
    await read();
    expect([before, await step()]).toEqual([
      { ok: true, step: "reading" },
      { ok: true, step: "kinds" },
    ]);
  });

  it("first-run.step counts only a run folder in the run id shape as kinds of page run", async () => {
    await setUp();
    await read();
    await mkdir(at("onboarding-runs", "not-a-run"), { recursive: true });
    const before = await step();
    await onboardingRan();
    expect([before, await step()]).toEqual([
      { ok: true, step: "kinds" },
      { ok: true, step: "done" },
    ]);
  });
});

describe("first-run.step refuses, never done, when a fact it needs cannot be read (UI-14)", () => {
  it("first-run.step sends the folder check's own sentence when the check refuses or fails", async () => {
    const answers = [
      await step(async () => ({ state: "refused", message: "The Zaki folder setting is not an absolute path." })),
      await step(async () => ({ state: "failed", folder: zaki, message: "The Zaki folder could not be read (EACCES)." })),
    ];
    expect(answers).toEqual([
      { ok: false, reason: "folder", message: "The Zaki folder setting is not an absolute path." },
      { ok: false, reason: "folder", message: "The Zaki folder could not be read (EACCES)." },
    ]);
  });

  it("first-run.step refuses when a cursor file cannot be read and no other says a tool was read", async () => {
    await setUp();
    await switchOn();
    await mkdir(at("state", "cursors"), { recursive: true });
    await writeFile(at("state", "cursors", "notion.json"), "{ not json");
    const broken = await step();
    await writeCursor({ zakiFolder: zaki, now: () => NOW, fs: nodeStoreFs }, "gmail", new Date("2026-11-07T00:00:00.000Z"), RUN_ID);
    expect([broken, await step()]).toEqual([refused("reads-unreadable"), { ok: true, step: "kinds" }]);
  });

  it("first-run.step refuses when the cursors folder leads outside the Zaki folder (POSIX-only)", async () => {
    await setUp();
    await switchOn();
    const outside = path.join(tmp, "elsewhere");
    await mkdir(outside);
    await writeFile(path.join(outside, "notion.json"), "{}");
    await symlink(outside, at("state", "cursors"));
    expect(await step()).toEqual(refused("reads-unreadable"));
  });

  it("first-run.step refuses when the connectors file cannot be read and nothing was read, and never reads it once a tool was read", async () => {
    await setUp();
    await writeFile(at("state", "connectors.json"), "{ not json");
    const unread = await step();
    await read();
    expect([unread, await step()]).toEqual([refused("tools-unreadable"), { ok: true, step: "kinds" }]);
  });

  it("first-run.step refuses when the kinds-of-page folder leads outside the Zaki folder or is a file (POSIX-only)", async () => {
    await setUp();
    await read();
    const outside = path.join(tmp, "elsewhere");
    await mkdir(path.join(outside, RUN_ID), { recursive: true });
    await symlink(outside, at("onboarding-runs"));
    const linked = await step();
    fs.unlinkSync(at("onboarding-runs"));
    await writeFile(at("onboarding-runs"), "a file");
    expect([linked, await step()]).toEqual([refused("kinds-unreadable"), refused("kinds-unreadable")]);
  });

  it("first-run.step refuses when the suggestions file cannot be read after kinds of page ran", async () => {
    await setUp();
    await read();
    await onboardingRan();
    await writeFile(at("state", "ontology-suggestions.json"), "{ not json");
    expect(await step()).toEqual(refused("suggestions-unreadable"));
  });

  it("first-run.step refuses an input that fails its schema", async () => {
    await expect(createFirstRunHandler({ setupStatus: () => setupStatus(zaki, TEMPLATES), fs: nodeStoreFs, onboardingRunning: async () => false, now: () => NOW })({ step: "done" })).rejects.toMatchObject({ name: "ZodError" });
  });
});

describe("first-run.step answers done only once a kinds-of-page run has finished (UI-14, BT-5d/T-0170)", () => {
  const RUN_ID_2 = "20261206T113000Z-0000000b";
  const RUN_ID_3 = "20261206T114500Z-0000000c";
  const readFolder = async () => {
    await setUp();
    await read();
  };
  /** Every path under the Zaki folder with its kind, size and modified time: what a write would change. */
  const tree = async (dir: string = zaki): Promise<string[]> => {
    const lines: string[] = [];
    for (const name of (await readdir(dir)).sort()) {
      const full = path.join(dir, name);
      const stats = await lstat(full);
      lines.push([path.relative(zaki, full), stats.isDirectory() ? "dir" : stats.isSymbolicLink() ? "link" : "file", stats.size, stats.mtimeMs].join(" "));
      if (stats.isDirectory()) lines.push(...(await tree(full)));
    }
    return lines;
  };

  it("first-run.step answers kinds when a run folder holds no result file and no run is going (a failed start, a failed or timed-out run)", async () => {
    await readFolder();
    await runFolder(RUN_ID);
    expect(await step()).toEqual({ ok: true, step: "kinds" });
  });

  it("first-run.step answers kinds while a run is going even when its result file is already written", async () => {
    await readFolder();
    await onboardingRan();
    running = true;
    const going = await step();
    running = false;
    expect([going, await step()]).toEqual([
      { ok: true, step: "kinds" },
      { ok: true, step: "done" },
    ]);
  });

  it("first-run.step answers kinds after a restart cut a run off, and done once a later run finishes", async () => {
    await readFolder();
    await runFolder(RUN_ID);
    running = true;
    const going = await step();
    running = false;
    const restarted = await step();
    await result(RUN_ID_2, finishedResult(RUN_ID_2));
    expect([going, restarted, await step()]).toEqual([
      { ok: true, step: "kinds" },
      { ok: true, step: "kinds" },
      { ok: true, step: "done" },
    ]);
  });

  it("first-run.step answers kinds when no kinds-of-page run was ever started", async () => {
    await readFolder();
    expect([fs.existsSync(at("onboarding-runs")), await step()]).toEqual([false, { ok: true, step: "kinds" }]);
  });

  const UNUSABLE: [string, () => Promise<unknown>][] = [
    ["not JSON", () => result(RUN_ID, "{ not json")],
    ["another run's id", () => result(RUN_ID, finishedResult(RUN_ID_3))],
    ["a status other than finished", () => result(RUN_ID, JSON.stringify({ status: "failed", run_id: RUN_ID, suggestions: [] }))],
    ["over the size cap", () => result(RUN_ID, finishedResult(RUN_ID) + " ".repeat(MAX_ONBOARDING_RESULT_BYTES))],
    ["a folder named result.json", () => mkdir(at("onboarding-runs", RUN_ID, "result.json"), { recursive: true })],
    [
      "a file with a second name",
      async () => {
        await result(RUN_ID, finishedResult(RUN_ID));
        await link(at("onboarding-runs", RUN_ID, "result.json"), path.join(tmp, "second-name.json"));
      },
    ],
  ];
  it.each(UNUSABLE)("first-run.step answers kinds, never done, when the only result file is %s", async (_name, make) => {
    await readFolder();
    await make();
    const unusable = await step();
    await result(RUN_ID_2, finishedResult(RUN_ID_2));
    expect([unusable, await step()]).toEqual([
      { ok: true, step: "kinds" },
      { ok: true, step: "done" },
    ]);
  });

  it("first-run.step answers kinds when the only result file is a link to a finished run's result (POSIX-only)", async () => {
    await readFolder();
    const outside = path.join(tmp, "elsewhere.json");
    await writeFile(outside, finishedResult(RUN_ID));
    await runFolder(RUN_ID);
    await symlink(outside, at("onboarding-runs", RUN_ID, "result.json"));
    const linked = await step();
    await result(RUN_ID_2, finishedResult(RUN_ID_2));
    expect([linked, await step()]).toEqual([
      { ok: true, step: "kinds" },
      { ok: true, step: "done" },
    ]);
  });

  it("first-run.step answers kinds when a run's folder is a link to a folder holding a finished result (POSIX-only)", async () => {
    await readFolder();
    const outside = path.join(tmp, "elsewhere");
    await mkdir(outside);
    await writeFile(path.join(outside, "result.json"), finishedResult(RUN_ID));
    await mkdir(at("onboarding-runs"), { recursive: true });
    await symlink(outside, at("onboarding-runs", RUN_ID));
    const linked = await step();
    await result(RUN_ID_2, finishedResult(RUN_ID_2));
    expect([linked, await step()]).toEqual([
      { ok: true, step: "kinds" },
      { ok: true, step: "done" },
    ]);
  });

  it("first-run.step answers done when one finished run sits between unfinished ones, and never for a result outside a run-id folder", async () => {
    await readFolder();
    await mkdir(at("onboarding-runs", "not-a-run"), { recursive: true });
    await writeFile(at("onboarding-runs", "not-a-run", "result.json"), finishedResult(RUN_ID_2));
    await runFolder(RUN_ID);
    await runFolder(RUN_ID_3);
    const before = await step();
    await result(RUN_ID_2, finishedResult(RUN_ID_2));
    expect([before, await step()]).toEqual([
      { ok: true, step: "kinds" },
      { ok: true, step: "done" },
    ]);
  });

  it("first-run.step writes nothing in the Zaki folder whether the run finished or not", async () => {
    await readFolder();
    await runFolder(RUN_ID);
    const before = await tree();
    const unfinished = await step();
    const afterUnfinished = await tree();
    await result(RUN_ID_2, finishedResult(RUN_ID_2));
    const finishedBefore = await tree();
    const finished = await step();
    expect([unfinished, afterUnfinished, finished, await tree()]).toEqual([{ ok: true, step: "kinds" }, before, { ok: true, step: "done" }, finishedBefore]);
  });
});
