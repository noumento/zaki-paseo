// BT-6c/T-0298 (PPL-2; critical paths 2, 4 and 5): the people-research session's judge. Real temporary folders. The
// run folder is reached through a link on macOS, so text and real paths differ. Refusals sit beside an allowed search
// and an allowed write, so a judge that refuses everything fails.
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { judgeFindPermission } from "../connectors/find-permission";
import { judgePermission } from "../gather/permission";
import { fakePermissionRequest } from "../testing/fake-paseo";
import { createResearchJudge, researchDenyResponse } from "./permission";

const posixIt = it.skipIf(process.platform === "win32");
const ALLOW = { allow: true };
const REFUSED = { allow: false, reason: "the session asked for something other than a web search or writing its one result file, which people research never allows; the run was stopped" };
const QUERY_REFUSED = {
  allow: false,
  reason: "a web search was not one plain line of at most 200 characters",
  retry: "Zaki allows a search of one line, at most 200 characters, with no @ and no slash in it. Search again with only the person's name, the email domain and public words.",
};
const MODE_REFUSED = { allow: false, reason: "a web search asked for a mode other than standard", retry: "Zaki allows only the standard search mode. Search again with mode standard." };
const READ_REFUSED = {
  allow: false,
  reason: "the session asked to read back its result file",
  retry: "Zaki allows no reading. If the result file is written, finish now; if it is not, finish your searches first, then write it.",
};
const SPENT = { allow: false, reason: "the session had used all its web searches", retry: "You have used every web search this run allows. Write the result file now with what you have." };

let root: string;
let run: string;
let outside: string;
let judge: ReturnType<typeof createResearchJudge>;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0298-judge-"));
  run = path.join(root, "research-runs", "run");
  outside = path.join(root, "Zaki");
  await mkdir(path.join(run, "sub"), { recursive: true });
  await mkdir(path.join(run, ".claude"));
  await mkdir(outside);
  await writeFile(path.join(outside, "page.md"), "synthetic");
  judge = createResearchJudge({ runFolder: run, realRunFolder: await realpath(run), people: 1 });
});
afterEach(() => rm(root, { recursive: true, force: true }));

const search = (input: Record<string, unknown>) => fakePermissionRequest("WebSearch", { input });
const write = (file: string) => fakePermissionRequest("Write", { input: { file_path: file, content: "{}" } });

describe("createResearchJudge allows a plain web search (PPL-2)", () => {
  it.each([
    ["a query", { query: '"Lumi Testerling" site:example.com' }],
    ["a query of 200 characters", { query: "a".repeat(200) }],
    ["a query kept to some sites", { query: "Lumi Testerling", allowed_domains: ["example.com"] }],
    ["a query without some sites", { query: "Lumi Testerling", blocked_domains: ["social.example"] }],
    ["the standard mode, as Claude Code 2.1.354 sends it", { query: "Lumi Testerling example.com", mode: "standard" }],
    ["an unknown switch with a name of 30 letters", { query: "Lumi Testerling", ["a".repeat(30)]: true }],
    ["an unknown number", { query: "Lumi Testerling", maxResults: 999_999 }],
    ["an unknown word of 20 letters", { query: "Lumi Testerling", freshness: "a".repeat(20) }],
    ["two unknown keys", { query: "Lumi Testerling", safe_search: false, count: -5 }],
  ])("the judge allows %s", async (_what, input) => {
    expect(await judge(search(input))).toEqual(ALLOW);
  });

  it.each([
    ["an address", { query: "lumi.t@example.com" }],
    ["a folder path", { query: "Lumi /Users/ola/Library" }],
    ["a Windows path", { query: "Lumi C:\\Users\\ola" }],
    ["201 characters", { query: "a".repeat(201) }],
    ["two lines", { query: "Lumi\nTesterling" }],
    ["a hidden character", { query: "Lumi\u202eTesterling" }],
    ["nothing", { query: "  " }],
  ])("the judge refuses a query with %s and lets the session carry on", async (_what, input) => {
    expect(await judge(search(input))).toEqual(QUERY_REFUSED);
  });

  it.each([
    ["no input", {}],
    ["a query that is not text", { query: ["Lumi"] }],
    ["an unknown key holding two words", { query: "Lumi Testerling", note: "private words" }],
    ["an unknown key holding 21 letters", { query: "Lumi Testerling", note: "a".repeat(21) }],
    ["an unknown key holding a capital letter", { query: "Lumi Testerling", note: "Private" }],
    ["an unknown key holding a word with a digit", { query: "Lumi Testerling", note: "a1" }],
    ["an unknown key holding no text", { query: "Lumi Testerling", note: "" }],
    ["an unknown key holding a word and a line end", { query: "Lumi Testerling", note: "private\n" }],
    ["an unknown key holding a list", { query: "Lumi Testerling", note: ["private"] }],
    ["an unknown key holding an object", { query: "Lumi Testerling", note: { private: true } }],
    ["an unknown key holding null", { query: "Lumi Testerling", note: null }],
    ["an unknown number of seven digits", { query: "Lumi Testerling", count: 1_000_000 }],
    ["an unknown negative number of seven digits", { query: "Lumi Testerling", count: -1_000_000 }],
    ["an unknown number with a fraction", { query: "Lumi Testerling", count: 0.123456789 }],
    ["an unknown key whose name holds words", { query: "Lumi Testerling", "private words": true }],
    ["an unknown key whose name is 31 letters", { query: "Lumi Testerling", ["a".repeat(31)]: true }],
    ["three unknown keys", { query: "Lumi Testerling", a: true, b: true, c: true }],
    ["the extended mode beside an unknown key holding two words", { query: "Lumi Testerling", mode: "extended", note: "private words" }],
    ["a site that is not a host name", { query: "Lumi Testerling", allowed_domains: ["private words"] }],
    ["sites that are not a list", { query: "Lumi Testerling", blocked_domains: "example.com" }],
    ["eleven sites", { query: "Lumi Testerling", allowed_domains: Array.from({ length: 11 }, (_, i) => `s${i}.example`) }],
  ])("the judge ends the run on a search with %s", async (_what, input) => {
    expect(await judge(search(input))).toEqual(REFUSED);
  });

  it.each([
    ["extended", "extended"],
    ["a mode Zaki does not know", "private words"],
    ["a mode that is not text", { private: true }],
  ])("the judge refuses a search in %s and lets the session carry on", async (_what, mode) => {
    expect(await judge(search({ query: "Lumi Testerling", mode }))).toEqual(MODE_REFUSED);
  });

  it("the judge allows three searches for each person asked about, and refused ones are not counted", async () => {
    const two = createResearchJudge({ runFolder: run, realRunFolder: await realpath(run), people: 2 });
    await two(search({ query: "a@b" }));
    await two(search({ query: "Lumi Testerling", mode: "extended" }));
    const verdicts = [];
    for (let i = 0; i < 7; i++) verdicts.push(await two(search({ query: "Lumi Testerling " + i })));
    expect(verdicts).toEqual([ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, SPENT]);
  });
});

describe("createResearchJudge allows only the one result file (PPL-2)", () => {
  it("the judge allows a Write of result.json in the run folder, by its named and its real path", async () => {
    expect([await judge(write(path.join(run, "result.json"))), await judge(write(path.join(await realpath(run), "result.json")))]).toEqual([ALLOW, ALLOW]);
  });

  it.each([
    ["another name", () => path.join(run, "notes.md")],
    ["a folder below", () => path.join(run, "sub", "result.json")],
    ["the settings", () => path.join(run, ".claude", "settings.json")],
    ["the Zaki folder", () => path.join(outside, "result.json")],
    ["a path that climbs", () => [run, "..", "..", "Zaki", "result.json"].join(path.sep)],
    ["a relative path", () => "result.json"],
  ])("the judge refuses a Write to %s", async (_what, file) => {
    expect(await judge(write(file()))).toEqual(REFUSED);
  });

  it("the judge refuses a Write when a file check fails, and never rejects", async () => {
    const broken = createResearchJudge({ runFolder: run, realRunFolder: await realpath(run), people: 1 }, { realpath: async () => Promise.reject(Object.assign(new Error("x"), { code: "EACCES" })), lstat: async () => Promise.reject(new Error("x")) });
    expect(await broken(write(path.join(run, "result.json")))).toEqual(REFUSED);
  });

  it("the judge refuses a Write over a result file that has a second name", async () => {
    await link(path.join(outside, "page.md"), path.join(run, "result.json"));
    expect(await judge(write(path.join(run, "result.json")))).toEqual(REFUSED);
  });

  posixIt("the judge refuses a Write over a link, on POSIX", async () => {
    await symlink(path.join(outside, "page.md"), path.join(run, "result.json"));
    expect(await judge(write(path.join(run, "result.json")))).toEqual(REFUSED);
  });
});

describe("createResearchJudge refuses everything else (PPL-2)", () => {
  it.each(["WebFetch", "Bash", "PowerShell", "Glob", "Grep", "Skill", "Agent", "Task", "NotebookEdit", "CronCreate", "ToolSearch", "websearch", "mcp__claude_ai_Gmail__search_threads", "mcp__zaki_brain__read_page", "mcp__x__WebSearch"])(
    "the judge refuses %s",
    async (name) => {
      expect(await judge(fakePermissionRequest(name, { input: { query: "Lumi Testerling" } }))).toEqual(REFUSED);
    },
  );

  it("the judge refuses a Read of its own result file, written or not, and lets the session carry on", async () => {
    const read = fakePermissionRequest("Read", { input: { file_path: path.join(run, "result.json") } });
    const before = await judge(read);
    await writeFile(path.join(run, "result.json"), "{}");
    expect([before, await judge(read)]).toEqual([READ_REFUSED, READ_REFUSED]);
  });

  it.each([
    ["the Zaki folder", () => ({ file_path: path.join(outside, "page.md") })],
    ["its own settings", () => ({ file_path: path.join(run, ".claude", "settings.json") })],
    ["a path that climbs", () => ({ file_path: [run, "..", "..", "Zaki", "result.json"].join(path.sep) })],
    ["no file", () => ({})],
  ])("the judge ends the run on a Read of %s", async (_what, input) => {
    expect(await judge(fakePermissionRequest("Read", { input: input() }))).toEqual(REFUSED);
  });

  it("the judge ends the run on an Edit of its own result file", async () => {
    const own = path.join(run, "result.json");
    await writeFile(own, "{}");
    expect(await judge(fakePermissionRequest("Edit", { input: { file_path: own, old_string: "a", new_string: "b" } }))).toEqual(REFUSED);
  });

  it("the judge refuses a search of another kind or another provider", async () => {
    const request = search({ query: "Lumi Testerling" });
    expect([await judge({ ...request, kind: "question" }), await judge({ ...request, provider: "codex" })]).toEqual([REFUSED, REFUSED]);
  });

  it("researchDenyResponse stops the session's turn", () => {
    expect(researchDenyResponse()).toEqual({ behavior: "deny", message: "Zaki's people research may only search the web and write its one result file.", interrupt: true });
  });
});

// PPL-2: no other job's judge lets a web search through. The onboarding, learning, dry run, prepare and compile judges
// refuse WebSearch in their own test files; the gather's and the find's did not test it.
describe("the gather and find judges refuse a web search", () => {
  it("neither judge allows WebSearch, while the research judge allows the same request", async () => {
    const request = search({ query: "Lumi Testerling" });
    const own = "claude_ai_Notion";
    const gather = await judgePermission({ own, load: async () => ({ status: "valid", switchedOn: [own], rulings: [] }) }, request);
    const find = await judgeFindPermission(request, { runFolder: run, realRunFolder: await realpath(run) });
    expect([gather.allow, find.allow, (await judge(request)).allow]).toEqual([false, false, true]);
  });
});
