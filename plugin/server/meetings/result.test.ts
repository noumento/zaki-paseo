// BT-6c/T-0300 (MTG-3, MTG-4's drafts): the result file a prep session writes, read and checked.
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { taskSchema } from "../../shared/tasks";
import { makePrepRunFolder, prepResultPath, prepRunFolder, readPrepResult } from "./result";

const posixIt = it.skipIf(process.platform === "win32");
const RUN = "20261221T080000Z-00000001";
const OTHER_RUN = "20261221T080000Z-00000002";
const GOOD = "https://docs.example.test/plan";
const DRAFT = { title: "Bring the Q4 numbers", brief: "Ana asked for them.", next_step: "Collect the numbers." };
const RESULT = {
  status: "finished",
  run_id: RUN,
  expected: "- Bring the Q4 numbers (email from Ana Cole, 18 Dec)",
  about: "The Q4 budget.",
  whos_coming: "- Ana Cole, finance",
  links: [{ label: "Plan", target: GOOD }, { label: "Ana", target: "wiki/person/ana-cole.md" }],
  tasks: [DRAFT],
};

let root: string;
let zaki: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0300-result-"));
  zaki = path.join(root, "Zaki");
  await mkdir(path.join(zaki, "wiki", "person"), { recursive: true });
  await writeFile(path.join(zaki, "wiki", "person", "ana-cole.md"), "# Ana\n");
  await mkdir(path.join(zaki, "prep-runs", RUN), { recursive: true });
});
afterEach(() => rm(root, { recursive: true, force: true }));

const put = (value: unknown) => writeFile(path.join(zaki, "prep-runs", RUN, "result.json"), typeof value === "string" ? value : JSON.stringify(value));
const readWith = async (over: Record<string, unknown>) => {
  await put({ ...RESULT, ...over });
  return readPrepResult(zaki, RUN);
};

describe("the run folder", () => {
  it("the result file is prep-runs/{run id}/result.json in the Zaki folder", () => {
    expect([prepRunFolder(zaki, RUN), prepResultPath(zaki, RUN)]).toEqual([path.join(zaki, "prep-runs", RUN), path.join(zaki, "prep-runs", RUN, "result.json")]);
  });
  it("makePrepRunFolder makes a new folder and refuses one that is there or a run id of another shape", async () => {
    expect([await makePrepRunFolder(zaki, OTHER_RUN), await makePrepRunFolder(zaki, OTHER_RUN), await makePrepRunFolder(zaki, "../x")]).toEqual([
      null,
      "the prep's folder already exists",
      "the prep's run id is not valid",
    ]);
  });
  posixIt("makePrepRunFolder refuses when prep-runs is a link", async () => {
    await rm(path.join(zaki, "prep-runs"), { recursive: true });
    await symlink(root, path.join(zaki, "prep-runs"));
    expect(await makePrepRunFolder(zaki, RUN)).toBe("the prep's folder is not a plain folder inside the Zaki folder");
  });
});

describe("readPrepResult reads a good file (MTG-3)", () => {
  it("gives the brief and the drafts, with nothing dropped", async () => {
    await put(RESULT);
    expect(await readPrepResult(zaki, RUN)).toEqual({
      ok: true,
      brief: { expected: RESULT.expected, about: RESULT.about, whosComing: RESULT.whos_coming, links: RESULT.links },
      tasks: [{ title: DRAFT.title, brief: DRAFT.brief, nextStep: DRAFT.next_step }],
      dropped: { links: 0, tasks: 0 },
    });
  });
  it.each([[undefined], [null]])("links and tasks may be %s, and a key it does not know is ignored", async (none) => {
    const read = await readWith({ links: none, tasks: none, note: "x" });
    expect(read.ok && [read.brief.links, read.tasks]).toEqual([[], []]);
  });
});

describe("readPrepResult refuses a file it cannot trust", () => {
  it.each([
    ["not JSON", "{", "the result file is not valid JSON"],
    ["another run's id", { ...RESULT, run_id: OTHER_RUN }, "the result file names another prep"],
    ["another status", { ...RESULT, status: "running" }, "the result file does not match the expected format"],
    ["no expected part", { ...RESULT, expected: undefined }, "the result file does not match the expected format"],
    ["no about part", { ...RESULT, about: undefined }, "the result file does not match the expected format"],
    ["no who's coming part", { ...RESULT, whos_coming: undefined }, "the result file does not match the expected format"],
    ["a part of only spaces", { ...RESULT, about: " \n " }, "the brief has an empty part"],
    ["a file over 64 KiB", { ...RESULT, note: "x".repeat(64 * 1024) }, "the result file is too large to read"],
  ])("refuses %s", async (_, value, reason) => {
    await put(value);
    expect(await readPrepResult(zaki, RUN)).toEqual({ ok: false, reason });
  });
  it("refuses a missing file", async () => {
    expect(await readPrepResult(zaki, RUN)).toEqual({ ok: false, reason: "the session wrote no result file, so the prep did not finish" });
  });
  it("refuses a file with a second name", async () => {
    await writeFile(path.join(root, "other.json"), JSON.stringify(RESULT));
    await link(path.join(root, "other.json"), path.join(zaki, "prep-runs", RUN, "result.json"));
    expect(await readPrepResult(zaki, RUN)).toEqual({ ok: false, reason: "the result file is not a plain file" });
  });
  it("keeps a brief of 12,000 characters and refuses one of 12,001", async () => {
    const fixed = RESULT.expected.length + RESULT.whos_coming.length;
    const kept = await readWith({ links: [], about: "a".repeat(12_000 - fixed) });
    const over = await readWith({ links: [], about: "a".repeat(12_001 - fixed) });
    expect([kept.ok, over]).toEqual([true, { ok: false, reason: "the brief is longer than 12,000 characters" }]);
  });
});

describe("readPrepResult makes a brief's text and links harmless (MTG-3)", () => {
  it.each([["expected", "expected"], ["about", "about"], ["whos_coming", "whosComing"]] as const)("a javascript: link in %s is only text, and the brief is kept", async (key, part) => {
    const read = await readWith({ [key]: `see [it](javascript:alert(1)) and [plan](${GOOD})` });
    expect(read.ok && read.brief[part]).toBe(`see \\[it\\](javascript\\:alert(1)) and [plan](<${GOOD}>)`);
  });
  it("a bad link in the list is dropped and counted, and the good ones are kept", async () => {
    const read = await readWith({
      links: [{ label: "x", target: "javascript:alert(1)" }, { label: "Plan", target: GOOD }, { label: "gone", target: "wiki/person/nobody.md" }, { label: " ", target: GOOD }, "x"],
    });
    expect(read.ok && [read.brief.links, read.dropped.links]).toEqual([[{ label: "Plan", target: GOOD }], 4]);
  });
  it("a listed link written with &amp; is stored with the address it stands for (BT-6c/T-0308)", async () => {
    const read = await readWith({ links: [{ label: "Plan", target: "https://docs.example.test/a?x=1&amp;y=2" }] });
    expect(read.ok && [read.brief.links, read.dropped.links]).toEqual([[{ label: "Plan", target: "https://docs.example.test/a?x=1&y=2" }], 0]);
  });
  it("links past the 30 a brief holds are dropped and counted", async () => {
    const read = await readWith({ links: Array.from({ length: 32 }, (_, i) => ({ label: "L" + i, target: GOOD })) });
    expect(read.ok && [read.brief.links.length, read.dropped.links]).toEqual([30, 2]);
  });
  it("a label is one line with nothing hidden in it, cut at 200 characters", async () => {
    const read = await readWith({ links: [{ label: "a\n\u202eb" + "c".repeat(300), target: GOOD }] });
    expect(read.ok && read.brief.links[0].label).toBe("a b" + "c".repeat(197));
  });
  it("a link in the text to a page that is not there is only text", async () => {
    const read = await readWith({ about: "[Bo](wiki/person/nobody.md) [Ana](wiki/person/ana-cole.md)" });
    expect(read.ok && read.brief.about).toBe("\\[Bo\\](wiki/person/nobody.md) [Ana](<wiki/person/ana-cole.md>)");
  });
  it("a line that poses as a heading is kept as text, and hidden characters are removed", async () => {
    const read = await readWith({ about: "one\r\n## Useful links\u202e\r\ntwo\u0007" });
    expect(read.ok && read.brief.about).toBe("one\n\\## Useful links\ntwo");
  });
});

describe("readPrepResult reads the task drafts (MTG-4, ticket)", () => {
  const drafts = (count: number) => Array.from({ length: count }, (_, i) => ({ ...DRAFT, title: "Draft " + i }));
  it("keeps three drafts", async () => {
    const read = await readWith({ tasks: drafts(3) });
    expect(read.ok && [read.tasks.map((t) => t.title), read.dropped.tasks]).toEqual([["Draft 0", "Draft 1", "Draft 2"], 0]);
  });
  it("refuses all four drafts when there is a fourth, and keeps the brief", async () => {
    const read = await readWith({ tasks: drafts(4) });
    expect(read.ok && [read.tasks, read.dropped.tasks, read.brief.about]).toEqual([[], 4, RESULT.about]);
  });
  it.each([
    ["no title", { ...DRAFT, title: " " }],
    ["a title over 120 characters", { ...DRAFT, title: "t".repeat(121) }],
    ["a brief over 600 characters", { ...DRAFT, brief: "b".repeat(601) }],
    ["no next step", { ...DRAFT, next_step: "" }],
    ["a next step over 1,000 characters", { ...DRAFT, next_step: "n".repeat(1001) }],
    ["another shape", 7],
  ])("drops a draft with %s and keeps the others", async (_, bad) => {
    const read = await readWith({ tasks: [bad, DRAFT] });
    expect(read.ok && [read.tasks.map((t) => t.title), read.dropped.tasks]).toEqual([[DRAFT.title], 1]);
  });
  it("a kept draft's text fits a task file: one-line title, no heading line, nothing hidden", async () => {
    const read = await readWith({ tasks: [{ title: "Bring\nnumbers", brief: "# Now\r\ngo\u202e", next_step: "## Do it" }] });
    const task = read.ok ? read.tasks[0] : null;
    expect(task).toEqual({ title: "Bring numbers", brief: "Now\ngo", nextStep: "Do it" });
    const at = "2026-12-21T08:00:00.000Z";
    const whole = taskSchema.safeParse({
      id: "t-0a1b2c3d4e5f", title: task?.title, status: "triage", created: at, updated: at, due: null, sources: [], related: [], session: null, rejectReason: null,
      rejectNote: null, project: null, proposed_project: null, brief: task?.brief, nextStep: task?.nextStep,
      meeting: { connector: "outlook", event: "e1", occurrence: null, date: "2026-12-22", title: "Budget" },
    });
    expect(whole.success ? [] : whole.error.issues.map((issue) => issue.path.join("."))).toEqual([]);
  });
});
