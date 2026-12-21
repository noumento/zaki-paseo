// BT-6c/T-0300 (MTG-2; SRC-6, SRC-7, SRC-8, SRC-10): which requests of a prep session are approved. Real temporary
// folders with synthetic content. Each reason is typed out here, never taken from the module.
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConnectorsView } from "../connectors/store";
import { nodeWriteCheckFs, type PermissionRequest, type WriteCheckFs } from "../permission-checks";
import { fakePermissionRequest } from "../testing/fake-paseo";
import { judgePrepPermission, prepDenyResponse, prepJudge, type PrepScope } from "./permission";

const posixIt = it.skipIf(process.platform === "win32");
const RUN = "20261221T080000Z-00000001";
const OTHER_RUN = "20261221T080000Z-00000002";
const AT = "2026-12-20T12:00:00.000Z";
const MAIL = "claude_ai_Mail";
const CHAT = "claude_ai_Chat";
const OFF = "claude_ai_Off";
const tool = (server: string, name: string) => `mcp__${server}__${name}`;
/** Rulings that disagree across connectors: search is allowed on Mail, never on Chat, and allowed on one switched off. */
const VIEW: ConnectorsView = {
  status: "valid",
  switchedOn: [MAIL, CHAT],
  rulings: [
    { tool: tool(MAIL, "search"), answer: "allow", at: AT },
    { tool: tool(CHAT, "search"), answer: "never", at: AT },
    { tool: tool(CHAT, "read-thread"), answer: "allow", at: AT },
    { tool: tool(MAIL, "send-mail"), answer: "allow", at: AT },
    { tool: tool(OFF, "search"), answer: "allow", at: AT },
  ],
};
const STOPPED = "; the run was stopped";
const ALLOW = { allow: true };
const READ_SOFT = {
  allow: false,
  reason: "the session asked to read or search something a prep may not read, and only that request was refused",
  retry: "Zaki does not allow reading that in a prep. Read only inside wiki/ and sources/web/, and index.md, by full path. Carry on without it.",
};
const TOOL_SOFT = {
  allow: false,
  reason: "the session asked for a tool Zaki does not allow for this job, and only that request was refused",
  retry: "Zaki does not allow this tool for this job. Carry on with the tools you have.",
};
const unruled = (name: string) => ({
  allow: false,
  reason: "the session asked for a tool nobody has ruled on, and only that request was refused",
  retry: "The user has not allowed that tool yet. Carry on without it and do not call it again.",
  ask: { tool: name, description: null },
});
const refused = (what: string) => ({ allow: false, reason: `the session asked to use ${what}, which a prep is never allowed${STOPPED}` });
const writeRefused = (name: string) => refused(`${name} on a file that is not this run's result file`);

let root: string;
let zaki: string;
let scope: PrepScope;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0300-judge-"));
  zaki = path.join(root, "Zaki");
  for (const folder of ["wiki/person", "sources/web/r1", "sources/mail/r1", "tasks", "state/briefs", "projects/general/pages", "know-how", "prep-runs/" + RUN, "prep-runs/" + OTHER_RUN]) {
    await mkdir(path.join(zaki, ...folder.split("/")), { recursive: true });
  }
  for (const file of ["index.md", "CLAUDE.md", "wiki/person/ana-cole.md", "sources/web/r1/item-0001.md", "sources/mail/r1/item-0001.md", "tasks/t.md", "state/connectors.json", "projects/general/pages/Q4.md", "know-how/style.md"]) {
    await writeFile(path.join(zaki, ...file.split("/")), "x\n");
  }
  await writeFile(path.join(root, "outside.md"), "x\n");
  scope = { zakiFolder: zaki, runId: RUN, access: { own: null, load: async () => VIEW } };
});
afterEach(() => rm(root, { recursive: true, force: true }));

const inZaki = (rel: string) => path.join(zaki, ...rel.split("/"));
const ask = (name: string, input?: PermissionRequest["input"]) => judgePrepPermission(fakePermissionRequest(name, { input }), scope);
const read = (file: string) => ask("Read", { file_path: file });
const RESULT = () => inZaki(`prep-runs/${RUN}/result.json`);

describe("reads of the brain (MTG-2)", () => {
  it.each(["index.md", "wiki/person/ana-cole.md", "sources/web/r1/item-0001.md"])("a Read of %s is approved", async (rel) => {
    expect(await read(inZaki(rel))).toEqual(ALLOW);
  });
  it.each([
    ["Glob", { path: "wiki", pattern: "**/*.md" }],
    ["Grep", { path: "wiki", pattern: "Ana Cole", glob: "*.md" }],
    ["Grep", { path: "sources/web", pattern: "Ana(" }],
  ])("a %s of %o is approved", async (name, input) => {
    expect(await ask(name, { ...input, path: inZaki(input.path) })).toEqual(ALLOW);
  });
  it("a Read of a brain page that is not there is approved, so a wrong guess never ends a prep", async () => {
    expect(await read(inZaki("wiki/person/nobody.md"))).toEqual(ALLOW);
  });
  it.each(["CLAUDE.md", "tasks/t.md", "state/connectors.json", "sources/mail/r1/item-0001.md", "projects/general/pages/Q4.md", "know-how/style.md", "tasks/nobody.md", "wiki/nowhere/x.md", `prep-runs/${OTHER_RUN}/result.json`])(
    "a Read of %s is refused alone",
    async (rel) => {
      expect(await read(inZaki(rel))).toEqual(READ_SOFT);
    },
  );
  it("a Read outside the Zaki folder, by .. or by no full path is refused alone", async () => {
    const climbing = [zaki, "wiki", "..", "tasks", "t.md"].join(path.sep);
    const roundabout = [zaki, "tasks", "..", "wiki", "person", "ana-cole.md"].join(path.sep);
    expect([await read(path.join(root, "outside.md")), await read(climbing), await read(roundabout), await read("wiki/person/ana-cole.md"), await ask("Read", {})]).toEqual([READ_SOFT, READ_SOFT, READ_SOFT, READ_SOFT, READ_SOFT]);
  });
  it("a Read, Glob or Grep whose check cannot run is refused alone, on the result file too", async () => {
    const fail = async () => { throw Object.assign(new Error("x"), { code: "EIO" }); };
    const broken = [{ ...nodeWriteCheckFs, realpath: fail }, { ...nodeWriteCheckFs, lstat: fail }];
    const judge = (name: string, input: PermissionRequest["input"], fs: WriteCheckFs) => judgePrepPermission(fakePermissionRequest(name, { input }), scope, fs);
    const verdicts = [];
    for (const fs of broken) verdicts.push(await judge("Read", { file_path: RESULT() }, fs), await judge("Read", { file_path: inZaki("wiki/person/nobody.md") }, fs));
    verdicts.push(await judge("Glob", { path: inZaki("wiki"), pattern: "*" }, broken[0]), await judge("Grep", { path: inZaki("wiki"), pattern: "x" }, broken[0]));
    expect(verdicts).toEqual(Array.from({ length: 6 }, () => READ_SOFT));
  });
  it("a Glob or Grep of index.md, or of a brain folder that is not there, is refused alone", async () => {
    const paths = [inZaki("index.md"), inZaki("wiki/nowhere")];
    const verdicts = [];
    for (const at of paths) verdicts.push(await ask("Glob", { path: at, pattern: "*" }), await ask("Grep", { path: at, pattern: "x" }));
    expect(verdicts).toEqual([READ_SOFT, READ_SOFT, READ_SOFT, READ_SOFT]);
  });
  it.each([
    ["Glob", { path: "", pattern: "**/*.md" }],
    ["Glob", { path: "tasks", pattern: "*.md" }],
    ["Glob", { path: "wiki", pattern: "../tasks/*.md" }],
    ["Glob", { path: "wiki", pattern: "/etc/*" }],
    ["Glob", { path: "wiki", pattern: "{a,../b}" }],
    ["Glob", { path: "wiki" }],
    ["Grep", { path: "wiki", pattern: "x", glob: "../**" }],
    ["Grep", { path: "wiki" }],
    ["Grep", { path: "sources", pattern: "x" }],
  ])("a %s of %o is refused alone", async (name, input) => {
    expect(await ask(name, { ...input, path: inZaki(input.path) })).toEqual(READ_SOFT);
  });
  it("a Glob or Grep that names no folder is refused alone, even beside this run's result file", async () => {
    const file_path = RESULT();
    expect([await ask("Glob", { pattern: "*.md" }), await ask("Grep", { pattern: "x" }), await ask("Glob", { pattern: "*.md", file_path }), await ask("Grep", { pattern: "x", file_path })]).toEqual([READ_SOFT, READ_SOFT, READ_SOFT, READ_SOFT]);
  });
  it("no path outside the Zaki folder is ever looked up", async () => {
    const looked: string[] = [];
    const watching: WriteCheckFs = { realpath: (file) => (looked.push(file), nodeWriteCheckFs.realpath(file)), lstat: (file) => (looked.push(file), nodeWriteCheckFs.lstat(file)) };
    await judgePrepPermission(fakePermissionRequest("Read", { input: { file_path: path.join(root, "outside.md") } }), scope, watching);
    await judgePrepPermission(fakePermissionRequest("Write", { input: { file_path: path.join(root, "result.json") } }), scope, watching);
    expect([looked.length > 0, looked.filter((file) => !file.startsWith(zaki))]).toEqual([true, []]);
  });
  posixIt("a link inside wiki/ that points out is refused alone, one that points nowhere too", async () => {
    await symlink(path.join(root, "outside.md"), inZaki("wiki/person/out.md"));
    await symlink(path.join(root, "nothing.md"), inZaki("wiki/person/dangling.md"));
    expect([await read(inZaki("wiki/person/out.md")), await read(inZaki("wiki/person/dangling.md"))]).toEqual([READ_SOFT, READ_SOFT]);
  });
});

describe("connector tools (MTG-2, SRC-6, SRC-7, SRC-8, SRC-10)", () => {
  it("a tool she allowed is approved on every switched-on connector", async () => {
    expect([await ask(tool(MAIL, "search")), await ask(tool(CHAT, "read-thread"))]).toEqual([ALLOW, ALLOW]);
  });
  it("a tool she ruled never, and a changing tool even when ruled allow, are refused alone", async () => {
    expect([await ask(tool(CHAT, "search")), await ask(tool(MAIL, "send-mail"))]).toEqual([TOOL_SOFT, TOOL_SOFT]);
  });
  it("a tool nobody has ruled on is refused alone and carries the question to record", async () => {
    expect(await ask(tool(MAIL, "read-item"))).toEqual(unruled(tool(MAIL, "read-item")));
  });
  it("a tool of a connector that is switched off, or any tool when the connectors file cannot be read, ends the prep", async () => {
    const off = await ask(tool(OFF, "search"));
    scope = { ...scope, access: { own: null, load: async () => ({ status: "unreadable", switchedOn: [], rulings: [] }) } };
    expect([off, await ask(tool(MAIL, "search"))]).toEqual([refused(tool(OFF, "search")), refused(tool(MAIL, "search"))]);
  });
});

describe("the one file a prep writes (MTG-2)", () => {
  it("a Write of this run's result file is approved, and a Read of it once it is there", async () => {
    const write = await ask("Write", { file_path: RESULT(), content: "{}" });
    await writeFile(RESULT(), "{}");
    expect([write, await ask("Write", { file_path: RESULT(), content: "{}" }), await read(RESULT())]).toEqual([ALLOW, ALLOW, ALLOW]);
  });
  it.each(["prep-runs/result.json", `prep-runs/${OTHER_RUN}/result.json`, `prep-runs/${RUN}/other.json`, `prep-runs/${RUN}/sub/result.json`, "state/briefs/result.json", "wiki/person/ana-cole.md", "CLAUDE.md", ".claude/settings.json"])(
    "a Write of %s ends the prep",
    async (rel) => {
      expect(await ask("Write", { file_path: inZaki(rel) })).toEqual(writeRefused("Write"));
    },
  );
  it("named by the Zaki folder's real path, this run's result file is approved and another run's ends the prep", async () => {
    const real = await realpath(zaki);
    const write = (run: string) => ask("Write", { file_path: path.join(real, "prep-runs", run, "result.json") });
    expect([await write(RUN), await write(OTHER_RUN)]).toEqual([ALLOW, writeRefused("Write")]);
  });
  it.each(["Edit", "MultiEdit", "NotebookEdit"])("%s ends the prep, on the result file too", async (name) => {
    await writeFile(RESULT(), "{}");
    expect(await ask(name, { file_path: RESULT() })).toEqual(writeRefused(name));
  });
  it("a Write over a result file with a second name ends the prep", async () => {
    await writeFile(path.join(root, "x.json"), "{}");
    await link(path.join(root, "x.json"), RESULT());
    expect(await ask("Write", { file_path: RESULT() })).toEqual(writeRefused("Write"));
  });
  posixIt("a Write through a run folder that is a link ends the prep", async () => {
    await rm(inZaki("prep-runs/" + RUN), { recursive: true });
    await symlink(inZaki("prep-runs/" + OTHER_RUN), inZaki("prep-runs/" + RUN));
    expect(await ask("Write", { file_path: RESULT() })).toEqual(writeRefused("Write"));
  });
  it("a check that cannot run refuses with its code and never the path", async () => {
    const broken: WriteCheckFs = { ...nodeWriteCheckFs, lstat: async () => { throw Object.assign(new Error("secret path"), { code: "EIO" }); } };
    expect(await judgePrepPermission(fakePermissionRequest("Write", { input: { file_path: RESULT() } }), scope, broken)).toEqual({
      allow: false,
      reason: `the session asked to use Write on a file Zaki could not check (EIO)${STOPPED}`,
    });
  });
});

describe("everything else ends the prep (MTG-2)", () => {
  it.each(["Bash", "PowerShell", "WebSearch", "WebFetch", "Agent", "Task", "mcp__paseo__create_agent", "ReadMcpResourceTool"])("%s", async (name) => {
    expect(await ask(name, { command: "ls" })).toEqual(refused(name));
  });
  it("a tool whose name is not safe to show is not named", async () => {
    expect(await ask("Bash\nx")).toEqual(refused("a tool whose name Zaki does not show"));
  });
  it.each([["plan", "a plan request"], ["question", "a question request"], ["mode", "a mode request"], ["other", "a other request"]] as const)("a request of kind %s, whatever it names", async (kind, shown) => {
    expect(await judgePrepPermission(fakePermissionRequest(tool(MAIL, "search"), { kind }), scope)).toEqual({ allow: false, reason: `the session made ${shown}, which a prep never approves${STOPPED}` });
  });
  it("a request from another provider, even for a tool that is allowed", async () => {
    const other = (name: string, input?: PermissionRequest["input"]) => judgePrepPermission({ ...fakePermissionRequest(name, { input }), provider: "codex" }, scope);
    expect([await other(tool(MAIL, "search")), await other("Read", { file_path: inZaki("index.md") }), await other("Write", { file_path: RESULT() })]).toEqual([
      refused(tool(MAIL, "search")),
      refused("Read"),
      refused("Write"),
    ]);
  });
  it("a run id of another shape approves nothing", async () => {
    scope = { ...scope, runId: "../" + RUN };
    expect(await read(inZaki("index.md"))).toEqual({ allow: false, reason: `the prep was given a run id Zaki does not allow, so it approves nothing${STOPPED}` });
  });
});

describe("prepJudge counts soft refusals for one run (SRC-10)", () => {
  it("three requests are refused alone, reads and tools together, and the fourth ends the prep", async () => {
    const judge = prepJudge(scope);
    const badRead = fakePermissionRequest("Read", { input: { file_path: inZaki("tasks/t.md") } });
    const never = fakePermissionRequest(tool(CHAT, "search"));
    const fine = fakePermissionRequest(tool(MAIL, "search"));
    const verdicts = [];
    for (const request of [badRead, never, fine, badRead, fine, never]) verdicts.push(await judge(request));
    expect(verdicts).toEqual([READ_SOFT, TOOL_SOFT, ALLOW, READ_SOFT, ALLOW, { allow: false, reason: "The session kept reaching for tools Zaki does not allow for this job, so the run was stopped." }]);
  });
  it("different tools nobody has ruled on never use up the limit, and the same one asked again does", async () => {
    const judge = prepJudge(scope);
    const verdicts = [];
    for (const name of ["read-a", "read-b", "read-c", "read-d", "read-a", "read-a", "read-a", "read-a"]) verdicts.push(await judge(fakePermissionRequest(tool(MAIL, name))));
    expect(verdicts).toEqual([
      ...["read-a", "read-b", "read-c", "read-d", "read-a", "read-a", "read-a"].map((name) => unruled(tool(MAIL, name))),
      { allow: false, reason: "The session kept reaching for tools Zaki does not allow for this job, so the run was stopped." },
    ]);
  });
  it("a new tool nobody has ruled on carries its question and is not counted after other refusals too", async () => {
    const judge = prepJudge(scope);
    const badRead = fakePermissionRequest("Read", { input: { file_path: inZaki("tasks/t.md") } });
    const verdicts = [];
    for (const request of [badRead, badRead, badRead, fakePermissionRequest(tool(MAIL, "read-a"))]) verdicts.push(await judge(request));
    expect(verdicts).toEqual([READ_SOFT, READ_SOFT, READ_SOFT, unruled(tool(MAIL, "read-a"))]);
  });
  it("five different tools nobody has ruled on carry a question; a later one carries none and uses up the limit", async () => {
    const judge = prepJudge(scope);
    const verdicts = [];
    for (let i = 1; i <= 9; i += 1) verdicts.push(await judge(fakePermissionRequest(tool(MAIL, "read-" + i))));
    const { ask: _, ...noQuestion } = unruled("");
    expect(verdicts).toEqual([
      ...[1, 2, 3, 4, 5].map((i) => unruled(tool(MAIL, "read-" + i))),
      noQuestion,
      noQuestion,
      noQuestion,
      { allow: false, reason: "The session kept reaching for tools Zaki does not allow for this job, so the run was stopped." },
    ]);
    expect(verdicts.slice(5).some((verdict) => "ask" in verdict)).toBe(false);
  });
  it("another run's judge starts its own count", async () => {
    const badRead = fakePermissionRequest("Read", { input: { file_path: inZaki("tasks/t.md") } });
    const first = prepJudge(scope);
    for (let i = 0; i < 4; i += 1) await first(badRead);
    expect(await prepJudge(scope)(badRead)).toEqual(READ_SOFT);
  });
  it("the refusal that ends a prep stops the session's turn", () => {
    expect(prepDenyResponse()).toEqual({
      behavior: "deny",
      message: "Zaki's prep may only read the brain, use the connector tools you allowed and write its one result file.",
      interrupt: true,
    });
  });
});
