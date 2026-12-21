// BT-6c/T-0295 (CAL-1; critical paths 2 and 5): which requests a calendar pull may have approved. The fixtures DISAGREE:
// each short name is ruled differently on the pull's own connector and on the other one. Expected values are typed out.
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConnectorsView } from "../connectors/store";
import type { PermissionRequest } from "../permission-checks";
import { fakePermissionRequest } from "../testing/fake-paseo";
import { calendarDenyResponse, calendarJudge, type CalendarScope } from "./permission";

const posixIt = it.skipIf(process.platform === "win32");
const OWN = "claude_ai_Alpha";
const OTHER = "claude_ai_Beta";
const AT = "2026-12-21T09:00:00.000Z";
const tool = (server: string, name: string) => `mcp__${server}__${name}`;
const VIEW: ConnectorsView = {
  status: "valid",
  switchedOn: [OWN, OTHER],
  rulings: [
    { tool: tool(OWN, "list_events"), answer: "allow", at: AT },
    { tool: tool(OWN, "read_rooms"), answer: "never", at: AT },
    { tool: tool(OTHER, "list_events"), answer: "allow", at: AT },
    { tool: tool(OTHER, "find_events"), answer: "allow", at: AT },
    // The store refuses such a file; the judge must refuse the tool even so.
    { tool: tool(OWN, "create_event"), answer: "allow", at: AT },
  ],
};
const SOFT = { allow: false, reason: "the session asked for a tool Zaki does not allow for this job, and only that request was refused", retry: "Zaki does not allow this tool for this job. Carry on with the tools you have." };
const READ_SOFT = { allow: false, reason: "the session asked to read or search outside its own events file, and only that request was refused", retry: "Zaki refused that request: this job may read only its own events file. Carry on with your instructions and the connector's tools." };
const FILE = { allow: false, reason: "the session asked to change a file that is not its own events file, which a calendar pull is never allowed; the run was stopped" };
const shown = (name: string) => ({ allow: false, reason: `the session asked to use ${name}, which a calendar pull is never allowed; the run was stopped` });

let root: string;
let scope: CalendarScope;
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), "zaki-t0295-judge-")));
  const folder = path.join(root, "work");
  await mkdir(path.join(folder, "sub"), { recursive: true });
  scope = { folder, realFolder: folder, eventsFile: "events-alpha.json" };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const judge = (request: PermissionRequest, view: ConnectorsView = VIEW) => calendarJudge({ own: OWN, load: async () => view }, scope).judge(request);
const file = (name: string, target: unknown) => fakePermissionRequest(name, { input: { file_path: target } as PermissionRequest["input"] });
const events = () => path.join(scope.folder, "events-alpha.json");

describe("a calendar pull's connector tools (CAL-1, SRC-6, SRC-7, SRC-8)", () => {
  it("calendarJudge approves a tool she ruled Allow on the pull's own connector, and counts it", async () => {
    const own = calendarJudge({ own: OWN, load: async () => VIEW }, scope);
    const before = own.approvedTools();
    expect([await own.judge(fakePermissionRequest(tool(OWN, "list_events"))), before, own.approvedTools()]).toEqual([{ allow: true }, 0, 1]);
  });

  it.each([
    ["the same tool on another switched-on connector", tool(OTHER, "list_events")],
    ["a changing tool, even under an allow ruling", tool(OWN, "create_event")],
    ["a tool she ruled never", tool(OWN, "read_rooms")],
  ])("calendarJudge refuses %s and lets the session carry on", async (_label, name) => {
    expect(await judge(fakePermissionRequest(name))).toEqual(SOFT);
  });

  it("calendarJudge makes a read-looking tool with no ruling an ask, never an approval, though another connector's is allowed", async () => {
    expect(await judge(fakePermissionRequest(tool(OWN, "find_events")))).toEqual({
      allow: false,
      reason: "Waiting for your answer on the Zaki screen",
      ask: { tool: "mcp__claude_ai_Alpha__find_events", description: null },
    });
  });

  it("calendarJudge reads the rulings afresh at each request", async () => {
    let view = VIEW;
    const own = calendarJudge({ own: OWN, load: async () => view }, scope);
    const first = await own.judge(fakePermissionRequest(tool(OWN, "list_events")));
    view = { ...VIEW, switchedOn: [OTHER] };
    expect([first, await own.judge(fakePermissionRequest(tool(OWN, "list_events")))]).toEqual([{ allow: true }, shown(tool(OWN, "list_events"))]);
  });

  it.each(["Bash", "PowerShell", "WebSearch", "WebFetch", "MultiEdit", "NotebookEdit", "Task", "mcp__paseo__create_agent", "mcp__zaki-brain__search_brain", "ListMcpResourcesTool"])(
    "calendarJudge refuses %s and stops the run",
    async (name) => {
      expect(await judge(file(name, events()))).toEqual(shown(name));
    },
  );

  it("calendarJudge refuses a request that is not a tool, one from another provider, and shows no unsafe name", async () => {
    const question = fakePermissionRequest(tool(OWN, "list_events"), { kind: "question" });
    const foreign = { ...file("Write", events()), provider: "codex" } as PermissionRequest;
    expect([await judge(question), await judge(foreign), await judge(fakePermissionRequest("a\nb"))]).toEqual([
      { allow: false, reason: "the session made a request that is not for a tool, which a calendar pull never approves; the run was stopped" },
      shown("Write"),
      shown("a tool whose name Zaki does not show"),
    ]);
  });

  it("calendarJudge refuses, and never rejects, when the rulings cannot be loaded", async () => {
    const broken = calendarJudge({ own: OWN, load: async () => Promise.reject(new Error("SENTINEL")) }, scope);
    expect(await broken.judge(fakePermissionRequest(tool(OWN, "list_events")))).toEqual({ allow: false, reason: "a request could not be checked (error); the run was stopped" });
  });
});

describe("a calendar pull's one file (CAL-1)", () => {
  it("calendarJudge approves a Write, an Edit and a Read of the events file, by its folder's name", async () => {
    expect([await judge(file("Write", events())), await judge(file("Edit", events())), await judge(file("Read", events()))]).toEqual([{ allow: true }, { allow: true }, { allow: true }]);
  });

  it.each([
    ["another file beside it", () => path.join(scope.folder, "events-beta.json")],
    ["the settings file", () => path.join(scope.folder, ".claude", "settings.json")],
    ["the events file's name in a folder inside", () => path.join(scope.folder, "sub", "events-alpha.json")],
    ["the events file's name outside", () => path.join(root, "events-alpha.json")],
    ["a path that climbs with ..", () => scope.folder + path.sep + "sub" + path.sep + ".." + path.sep + "events-alpha.json"],
    ["a relative path", () => "events-alpha.json"],
    ["no path", () => undefined],
  ])("calendarJudge refuses a Write and an Edit of %s and stops the run; a Read of it only alone", async (_label, target) => {
    expect([await judge(file("Write", target())), await judge(file("Edit", target())), await judge(file("Read", target()))]).toEqual([FILE, FILE, READ_SOFT]);
  });

  it("calendarJudge refuses a Write of an events file that has a second name", async () => {
    await writeFile(path.join(root, "victim.md"), "hers");
    await link(path.join(root, "victim.md"), events());
    expect(await judge(file("Write", events()))).toEqual(FILE);
  });

  posixIt("calendarJudge refuses a Write of an events file that is a link, and one through a linked folder (POSIX only)", async () => {
    await symlink(path.join(root, "victim.md"), events());
    const own = await judge(file("Write", events()));
    await rm(scope.folder, { recursive: true });
    await mkdir(path.join(root, "elsewhere"));
    await symlink(path.join(root, "elsewhere"), scope.folder);
    expect([own, await judge(file("Write", events()))]).toEqual([FILE, FILE]);
  });

  it("calendarJudge refuses Glob and Grep, each alone", async () => {
    expect([await judge(fakePermissionRequest("Glob")), await judge(fakePermissionRequest("Grep"))]).toEqual([READ_SOFT, READ_SOFT]);
  });

  it("calendarJudge stops the run, naming only the system code, when the file cannot be checked", async () => {
    const fault = async () => Promise.reject(Object.assign(new Error("SECRET-PATH"), { code: "EIO" }));
    const faulty = calendarJudge({ own: OWN, load: async () => VIEW }, scope, { realpath: fault, lstat: fault });
    expect(await faulty.judge(file("Write", events()))).toEqual({ allow: false, reason: "a request could not be checked (EIO); the run was stopped" });
  });
});

describe("a calendar pull's soft refusals (SRC-10)", () => {
  it("calendarJudge lets three refusals of either kind pass and stops the run at the fourth, by that request's kind", async () => {
    const run = () => calendarJudge({ own: OWN, load: async () => VIEW }, scope);
    const never = fakePermissionRequest(tool(OWN, "read_rooms"));
    const glob = fakePermissionRequest("Glob");
    const [one, two] = [run(), run()];
    const first = [await one.judge(never), await one.judge(glob), await one.judge(never), await one.judge(never)];
    const second = [await two.judge(glob), await two.judge(never), await two.judge(glob), await two.judge(glob)];
    expect([first, second]).toEqual([
      [SOFT, READ_SOFT, SOFT, { allow: false, reason: "The session kept reaching for tools Zaki does not allow for this job, so the run was stopped." }],
      [READ_SOFT, SOFT, READ_SOFT, { allow: false, reason: "the session asked again to read or search outside its own events file after Zaki had refused 3 of its requests; the run was stopped" }],
    ]);
  });

  it("calendarDenyResponse refuses and stops the session's turn", () => {
    expect(calendarDenyResponse()).toEqual({ behavior: "deny", message: "Zaki's calendar pull may use only the connector tools you allowed and write its one events file.", interrupt: true });
  });
});
