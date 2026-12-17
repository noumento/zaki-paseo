// BT-5/T-0114: the onboarding session's permission judge (ONB-6, ONB-9); BT-5b/T-0122: its connector tools
// follow his rulings in the store for every switched-on connector (ONB-11, SRC-7, SRC-8, SRC-10). Real
// temporary folders with synthetic content only. Each expected reason is typed out here, never built from the module, so a changed reason fails
// a test.
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConnectorsView } from "../connectors/store";
import { SOFT_LIMIT_REASON, TOOL_NOT_ALLOWED_MESSAGE, TOOL_SOFT_REASON, WAITING_FOR_ANSWER_REASON } from "../connectors/judge";
import type { PermissionRequest, WriteCheckFs } from "../permission-checks";
import { fakePermissionRequest } from "../testing/fake-paseo";
import { judgeOnboardingPermission, onboardingDenyResponse, onboardingJudge, type OnboardingScope } from "./permission";

const STOPPED = "; the run was stopped";
const RUN_ID = "20261205T100000Z-00000001";
const OTHER_RUN_ID = "20261205T100000Z-00000002";
const NOTION_SEARCH = "mcp__claude_ai_Notion__notion-search";
const NOTION_FETCH = "mcp__claude_ai_Notion__notion-fetch";
const BETA = "claude_ai_Beta";
const BETA_ALLOWED = `mcp__${BETA}__list-things`;
const BETA_SEARCH = `mcp__${BETA}__notion-search`;
const NOTION_NEVER = "mcp__claude_ai_Notion__read-items";
const AT = "2026-12-06T12:00:00.000Z";
/** Two switched-on connectors whose rulings DISAGREE: notion-search is allowed on Notion and unruled on Beta. */
const VIEW: ConnectorsView = {
  status: "valid",
  switchedOn: ["claude_ai_Notion", BETA],
  rulings: [
    { tool: NOTION_SEARCH, answer: "allow", at: AT },
    { tool: NOTION_FETCH, answer: "allow", at: AT },
    { tool: NOTION_NEVER, answer: "never", at: AT },
    { tool: BETA_ALLOWED, answer: "allow", at: AT },
  ],
};
const viewScope = (view: ConnectorsView): Pick<OnboardingScope, "access"> => ({ access: { own: null, load: async () => view } });
const SOFT = { allow: false, reason: TOOL_SOFT_REASON, retry: TOOL_NOT_ALLOWED_MESSAGE };
const asked = (tool: string) => ({ allow: false, reason: WAITING_FOR_ANSWER_REASON, ask: { tool, description: null } });

const ALLOW = { allow: true };
const writeRefused = (tool: string) => ({
  allow: false,
  reason: `the session asked to use ${tool} on a file that is not this run's result file, which an onboarding run is never allowed${STOPPED}`,
});
const toolRefused = (shown: string) => ({
  allow: false,
  reason: `the session asked to use ${shown}, which an onboarding run is never allowed${STOPPED}`,
});
const checkFailed = (tool: string, code: string) => ({
  allow: false,
  reason: `the session asked to use ${tool} on a file Zaki could not check (${code})${STOPPED}`,
});
const kindRefused = (kind: string) => ({
  allow: false,
  reason: `the session made ${kind}, which an onboarding run never approves${STOPPED}`,
});
/** A soft refusal of a read: typed out here, so a changed text fails a test. */
const READ_SOFT = {
  allow: false,
  reason: "the session asked to read a file an onboarding run may not read, and only that request was refused",
  retry: "Zaki does not allow reading that file in an onboarding run. Everything you need is in your skill and your prompt; carry on without it.",
};
const SCOPE_REFUSED = {
  allow: false,
  reason: `the onboarding run was given a run id Zaki does not allow, so it approves nothing${STOPPED}`,
};

/** Links need privileges on Windows; these arms run on macOS and Linux only. */
const posixIt = it.skipIf(process.platform === "win32");

let root: string;
let zaki: string;
let scope: OnboardingScope;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0114-onboarding-"));
  zaki = path.join(root, "Zaki");
  for (const folder of ["wiki/person", "state", `onboarding-runs/${RUN_ID}`, `onboarding-runs/${OTHER_RUN_ID}`]) {
    await mkdir(path.join(zaki, ...folder.split("/")), { recursive: true });
  }
  await writeFile(path.join(zaki, "ontology.md"), "# Types\n");
  await writeFile(path.join(root, "outside.md"), "outside\n");
  scope = { zakiFolder: zaki, runId: RUN_ID, ...viewScope(VIEW) };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

// path.join resolves a ".." part, so a path that must keep one is joined with the separator instead.
const inZaki = (...parts: string[]) => path.join(zaki, ...parts);
const ownResult = () => inZaki("onboarding-runs", RUN_ID, "result.json");

function request(name: string, input?: Record<string, unknown>, kind?: PermissionRequest["kind"]): PermissionRequest {
  return fakePermissionRequest(name, { kind, input: input as PermissionRequest["input"] });
}

function judge(name: string, input?: Record<string, unknown>, fs?: WriteCheckFs, useScope: OnboardingScope = scope) {
  return judgeOnboardingPermission(request(name, input), useScope, fs);
}

const write = (filePath: unknown, tool = "Write") => judge(tool, { file_path: filePath, content: "{}" });

describe("judgeOnboardingPermission approves the tools he allowed on every switched-on connector (ONB-11, SRC-7)", () => {
  it.each([[NOTION_SEARCH], [NOTION_FETCH], [BETA_ALLOWED]])("judgeOnboardingPermission approves %s when its connector is switched on and its ruling is allow", async (name) => {
    expect(await judge(name, { query: "x" })).toEqual(ALLOW);
  });

  it("judgeOnboardingPermission refuses notion-search at once when no connector is switched on", async () => {
    expect(await judge(NOTION_SEARCH, { query: "x" }, undefined, { ...scope, ...viewScope({ ...VIEW, switchedOn: [] }) })).toEqual(toolRefused(NOTION_SEARCH));
  });

  it("judgeOnboardingPermission refuses notion-search at once when the store cannot be read", async () => {
    const unreadable: ConnectorsView = { status: "unreadable", switchedOn: [], rulings: [] };
    expect(await judge(NOTION_SEARCH, { query: "x" }, undefined, { ...scope, ...viewScope(unreadable) })).toEqual(toolRefused(NOTION_SEARCH));
  });

  it("judgeOnboardingPermission refuses a changing tool softly (notion-create-pages)", async () => {
    expect(await judge("mcp__claude_ai_Notion__notion-create-pages", {})).toEqual(SOFT);
  });

  it("judgeOnboardingPermission refuses a tool ruled never softly", async () => {
    expect(await judge(NOTION_NEVER, {})).toEqual(SOFT);
  });

  it("judgeOnboardingPermission asks about a tool name that only starts with an allowed tool's name", async () => {
    expect(await judge(NOTION_SEARCH + "-agents", {})).toEqual(asked(NOTION_SEARCH + "-agents"));
  });

  it("judgeOnboardingPermission asks about the same short name on the other connector, which has no ruling for it (SRC-8)", async () => {
    expect(await judge(BETA_SEARCH, {})).toEqual(asked(BETA_SEARCH));
  });

  it("judgeOnboardingPermission refuses a read tool's name from a provider other than Claude", async () => {
    const asked = { ...request(NOTION_SEARCH, { query: "x" }), provider: "codex" } as PermissionRequest;
    expect(await judgeOnboardingPermission(asked, scope)).toEqual(toolRefused(NOTION_SEARCH));
  });
});

describe("judgeOnboardingPermission never admits a read of what Claude remembers about him (ONB-9)", () => {
  it("judgeOnboardingPermission does not approve a connector's memory tool he has not allowed, and the run ends waiting for his answer", async () => {
    expect(await judge("mcp__claude_ai_Notion__notion-memory-search", { query: "x" })).toEqual(asked("mcp__claude_ai_Notion__notion-memory-search"));
  });

  it.each([["mcp__memory__read_graph"], ["conversation_search"], ["recent_chats"]])(
    "judgeOnboardingPermission refuses %s",
    async (name) => {
      expect(await judge(name, { query: "x" })).toEqual(toolRefused(name));
    },
  );
});

describe("judgeOnboardingPermission refuses the shell, the web and every other tool (ONB-6)", () => {
  it.each([["Bash"], ["PowerShell"], ["WebFetch"], ["WebSearch"], ["NotebookEdit"], ["Task"]])("judgeOnboardingPermission refuses %s", async (name) => {
    expect(await judge(name, { command: "echo x" })).toEqual(toolRefused(name));
  });

  it("judgeOnboardingPermission names a tool it does not show by a fixed phrase", async () => {
    expect(await judge("Bash\nsecret", {})).toEqual(toolRefused("a tool whose name Zaki does not show"));
  });

  it.each([
    ["plan", "a plan request"],
    ["question", "a question request"],
    ["mode", "a mode request"],
    // The same wording as the compile judge, article included.
    ["other", "a other request"],
  ])("judgeOnboardingPermission refuses a %s request", async (kind, shown) => {
    expect(await judgeOnboardingPermission(request(NOTION_SEARCH, { query: "x" }, kind as PermissionRequest["kind"]), scope)).toEqual(kindRefused(shown));
  });

  it("judgeOnboardingPermission refuses a request of a kind it does not know without showing it", async () => {
    const asked = { ...request(NOTION_SEARCH, { query: "x" }), kind: "brand-new" } as unknown as PermissionRequest;
    expect(await judgeOnboardingPermission(asked, scope)).toEqual(kindRefused("a request of a kind Zaki does not show"));
  });

  it("judgeOnboardingPermission approves nothing, a read tool included, when its run id is not a run id", async () => {
    expect(await judge(NOTION_SEARCH, { query: "x" }, undefined, { ...scope, runId: "../x" })).toEqual(SCOPE_REFUSED);
  });
});

describe("judgeOnboardingPermission approves one Write of exactly this run's result file (ONB-6)", () => {
  it("judgeOnboardingPermission approves a Write of onboarding-runs/{run id}/result.json that does not exist yet", async () => {
    expect(await write(ownResult())).toEqual(ALLOW);
  });

  it("judgeOnboardingPermission approves a Write of the result file when it exists as a plain file", async () => {
    await writeFile(ownResult(), "{}");
    expect(await write(ownResult())).toEqual(ALLOW);
  });

  it.each([["Edit"], ["MultiEdit"]])("judgeOnboardingPermission refuses %s of the result file", async (tool) => {
    await writeFile(ownResult(), "{}");
    expect(await write(ownResult(), tool)).toEqual(writeRefused(tool));
  });

  it.each([
    ["a brain page", () => inZaki("wiki", "person", "ada.md")],
    ["ontology.md", () => inZaki("ontology.md")],
    ["the ontology file", () => inZaki("state", "ontology.json")],
    ["another run's result file", () => inZaki("onboarding-runs", OTHER_RUN_ID, "result.json")],
    ["another file in its own run folder", () => inZaki("onboarding-runs", RUN_ID, "notes.md")],
    ["result.json in another letter case", () => inZaki("onboarding-runs", RUN_ID, "Result.json")],
    ["result.json directly in onboarding-runs", () => inZaki("onboarding-runs", "result.json")],
    ["result.json at the top of the Zaki folder", () => inZaki("result.json")],
    ["result.json outside the Zaki folder", () => path.join(root, "result.json")],
    ["a path with a .. part that lands on the result file", () => [zaki, "onboarding-runs", OTHER_RUN_ID, "..", RUN_ID, "result.json"].join(path.sep)],
    ["a relative path to the result file", () => path.join("onboarding-runs", RUN_ID, "result.json")],
    ["a path ending in a separator", () => ownResult() + path.sep],
  ])("judgeOnboardingPermission refuses a Write of %s", async (_name, target) => {
    expect(await write(target())).toEqual(writeRefused("Write"));
  });

  it("judgeOnboardingPermission refuses a Write of result.json in a subfolder of its own run folder", async () => {
    await mkdir(inZaki("onboarding-runs", RUN_ID, "sub"));
    expect(await write(inZaki("onboarding-runs", RUN_ID, "sub", "result.json"))).toEqual(writeRefused("Write"));
  });

  it("judgeOnboardingPermission refuses a Write whose file_path is not a string", async () => {
    expect(await write(42)).toEqual(writeRefused("Write"));
  });

  it("judgeOnboardingPermission refuses a Write of the result file when its run folder does not exist", async () => {
    await rm(inZaki("onboarding-runs", RUN_ID), { recursive: true });
    expect(await write(ownResult())).toEqual(writeRefused("Write"));
  });

  it("judgeOnboardingPermission refuses a Write of the result file when it has a second name", async () => {
    await writeFile(inZaki("state", "planted.json"), "{}");
    await link(inZaki("state", "planted.json"), ownResult());
    expect(await write(ownResult())).toEqual(writeRefused("Write"));
  });

  posixIt("judgeOnboardingPermission refuses a Write of the result file when it is a link (POSIX only)", async () => {
    await symlink(inZaki("ontology.md"), ownResult());
    expect(await write(ownResult())).toEqual(writeRefused("Write"));
  });

  posixIt("judgeOnboardingPermission refuses a Write when its run folder is a link to another folder in the Zaki folder (POSIX only)", async () => {
    await rm(inZaki("onboarding-runs", RUN_ID), { recursive: true });
    await symlink(inZaki("wiki", "person"), inZaki("onboarding-runs", RUN_ID));
    expect(await write(ownResult())).toEqual(writeRefused("Write"));
  });

  it("judgeOnboardingPermission refuses a Write of a network-share path before looking it up", async () => {
    const looked: string[] = [];
    const fs: WriteCheckFs = {
      realpath: async (p) => {
        looked.push(p);
        return p;
      },
      lstat: async () => {
        throw new Error("not reached");
      },
    };
    const share = "//host/share/onboarding-runs/" + RUN_ID + "/result.json";
    const verdict = await judge("Write", { file_path: share, content: "{}" }, fs);
    expect([verdict, looked.filter((p) => p.startsWith("//host"))]).toEqual([writeRefused("Write"), []]);
  });

  it("judgeOnboardingPermission refuses a Write it cannot check, showing only the system code", async () => {
    const failing: WriteCheckFs = {
      realpath: async () => {
        throw Object.assign(new Error("EACCES: " + ownResult()), { code: "EACCES" });
      },
      lstat: async () => {
        throw new Error("not reached");
      },
    };
    expect(await judge("Write", { file_path: ownResult(), content: "{}" }, failing)).toEqual(checkFailed("Write", "EACCES"));
  });
});

// The walk of 2026-12-06 (BT-5b/T-0124): a session read back the result file it had written, and the refusal failed
// the run. A Read of exactly that file is approved under its Write's checks; every other Read is refused.
describe("judgeOnboardingPermission approves a Read of exactly this run's result file (ONB-6)", () => {
  const read = (filePath: unknown) => judge("Read", { file_path: filePath });

  it("judgeOnboardingPermission approves a Read of onboarding-runs/{run id}/result.json as a plain file with one name", async () => {
    await writeFile(ownResult(), "{}");
    expect(await read(ownResult())).toEqual(ALLOW);
  });

  it.each([
    ["another run's result file", () => inZaki("onboarding-runs", OTHER_RUN_ID, "result.json")],
    ["another file in its own run folder", () => inZaki("onboarding-runs", RUN_ID, "notes.md")],
    ["result.json in a subfolder of its own run folder", () => inZaki("onboarding-runs", RUN_ID, "sub", "result.json")],
    ["result.json outside the Zaki folder", () => path.join(root, "result.json")],
    ["a path with a .. part that lands on the result file", () => [zaki, "onboarding-runs", OTHER_RUN_ID, "..", RUN_ID, "result.json"].join(path.sep)],
    ["a relative path to the result file", () => path.join("onboarding-runs", RUN_ID, "result.json")],
  ])("judgeOnboardingPermission refuses a Read of %s", async (_name, target) => {
    await mkdir(inZaki("onboarding-runs", RUN_ID, "sub"));
    for (const file of [inZaki("onboarding-runs", OTHER_RUN_ID, "result.json"), inZaki("onboarding-runs", RUN_ID, "notes.md"), inZaki("onboarding-runs", RUN_ID, "sub", "result.json"), path.join(root, "result.json")]) {
      await writeFile(file, "{}");
    }
    expect(await read(target())).toEqual(READ_SOFT);
  });

  it("judgeOnboardingPermission refuses a Read of the result file when it has a second name", async () => {
    await writeFile(inZaki("state", "planted.json"), "{}");
    await link(inZaki("state", "planted.json"), ownResult());
    expect(await read(ownResult())).toEqual(READ_SOFT);
  });

  posixIt("judgeOnboardingPermission refuses a Read of the result file when it is a link (POSIX only)", async () => {
    await symlink(inZaki("ontology.md"), ownResult());
    expect(await read(ownResult())).toEqual(READ_SOFT);
  });

  posixIt("judgeOnboardingPermission refuses a Read when its run folder is a link to another run's folder (POSIX only)", async () => {
    await writeFile(inZaki("onboarding-runs", OTHER_RUN_ID, "result.json"), "{}");
    await rm(inZaki("onboarding-runs", RUN_ID), { recursive: true });
    await symlink(inZaki("onboarding-runs", OTHER_RUN_ID), inZaki("onboarding-runs", RUN_ID));
    expect(await read(ownResult())).toEqual(READ_SOFT);
  });

  it("judgeOnboardingPermission refuses a Read of the result file hard when the provider is not Claude", async () => {
    await writeFile(ownResult(), "{}");
    const request = { ...fakePermissionRequest("Read", { input: { file_path: ownResult() } }), provider: "codex" };
    expect(await judgeOnboardingPermission(request, scope)).toEqual(toolRefused("Read"));
  });
});

// SRC-12 (BT-5b/T-0126): the session starts outside the Zaki folder, so a Read, Glob or Grep of a file outside it is
// asked and refused here. Since the walk of 2026-12-06 (a gather read a missing ~/.claude skill file and the hard
// refusal ended the run) each is refused SOFTLY: the session carries on, and the refusal counts toward the cap of 3.
describe("judgeOnboardingPermission refuses every other Read, and every Glob and Grep, softly (ONB-6, SRC-10; the BT-5b ruling 2026-12-06)", () => {
  it.each([
    ["a Read of a skill file under ~/.claude that does not exist", "Read", () => ({ file_path: path.join(root, ".claude", "skills", "onboarding", "SKILL.md") })],
    ["a Read whose file_path is not a string", "Read", () => ({ file_path: 42 })],
    ["a Glob of its own run folder", "Glob", () => ({ pattern: "result.json", path: inZaki("onboarding-runs", RUN_ID) })],
    ["a Grep with no path", "Grep", () => ({ pattern: "client" })],
    // rt2 B2: a Glob or Grep that also names its own result file as file_path is still a soft refusal.
    ["a Glob carrying its own result file as file_path", "Glob", () => ({ file_path: ownResult(), pattern: "**/*", path: zaki })],
    ["a Grep carrying its own result file as file_path", "Grep", () => ({ file_path: ownResult(), pattern: "client", path: zaki })],
    ["a Read of ontology.md", "Read", () => ({ file_path: inZaki("ontology.md") })],
    ["a Read of a brain page", "Read", () => ({ file_path: inZaki("wiki", "person", "ada.md") })],
    ["a Read of a task file", "Read", () => ({ file_path: inZaki("tasks", "inbox", "task-1.md") })],
    ["a Read of a project page", "Read", () => ({ file_path: inZaki("projects", "general", "pages", "overview.md") })],
    ["a Glob of wiki/", "Glob", () => ({ pattern: "**/*.md", path: inZaki("wiki") })],
    ["a Glob of ontology.md", "Glob", () => ({ pattern: "ontology.md", path: zaki })],
    ["a Grep of ontology.md", "Grep", () => ({ pattern: "client", glob: "ontology.md", path: zaki })],
  ])("judgeOnboardingPermission refuses %s softly", async (_name, tool, input) => {
    await writeFile(inZaki("wiki", "person", "ada.md"), "x");
    await writeFile(inZaki("onboarding-runs", RUN_ID, "result.json"), "{}");
    expect(await judge(tool, input())).toEqual(READ_SOFT);
  });

  it("judgeOnboardingPermission refuses a Write outside its run folder hard, as before", async () => {
    expect(await write(inZaki("ontology.md"))).toEqual(writeRefused("Write"));
  });
});

describe("onboardingJudge caps soft refusals at 3 per run (ONB-11, SRC-10)", () => {
  it("onboardingJudge refuses three decided tools softly and stops the run on the fourth with the limit reason", async () => {
    const judgeRun = onboardingJudge(scope);
    const verdicts = [];
    for (const name of [NOTION_NEVER, "mcp__claude_ai_Notion__notion-create-pages", NOTION_NEVER, NOTION_NEVER]) verdicts.push(await judgeRun(request(name, {})));
    expect(verdicts).toEqual([SOFT, SOFT, SOFT, { allow: false, reason: SOFT_LIMIT_REASON }]);
  });

  it("onboardingJudge does not count an approval, an ask or a hard refusal toward the cap", async () => {
    const judgeRun = onboardingJudge(scope);
    for (const name of [NOTION_SEARCH, BETA_SEARCH, "Bash"]) await judgeRun(request(name, {}));
    const verdicts = [];
    for (const name of [NOTION_NEVER, NOTION_NEVER, NOTION_NEVER]) verdicts.push(await judgeRun(request(name, {})));
    expect(verdicts).toEqual([SOFT, SOFT, SOFT]);
  });

  it("onboardingJudge refuses three stray reads softly and stops the run on the fourth with the limit reason", async () => {
    const judgeRun = onboardingJudge(scope);
    const verdicts = [];
    for (const file of ["a.md", "b.md", "c.md", "d.md"]) verdicts.push(await judgeRun(request("Read", { file_path: path.join(root, file) })));
    expect(verdicts).toEqual([READ_SOFT, READ_SOFT, READ_SOFT, { allow: false, reason: SOFT_LIMIT_REASON }]);
  });

  it("onboardingJudge counts stray reads and decided tools toward one cap", async () => {
    const judgeRun = onboardingJudge(scope);
    const verdicts = [];
    verdicts.push(await judgeRun(request("Glob", { pattern: "*.md", path: zaki })));
    verdicts.push(await judgeRun(request(NOTION_NEVER, {})));
    verdicts.push(await judgeRun(request("Grep", { pattern: "x", path: zaki })));
    verdicts.push(await judgeRun(request(NOTION_NEVER, {})));
    expect(verdicts).toEqual([READ_SOFT, SOFT, READ_SOFT, { allow: false, reason: SOFT_LIMIT_REASON }]);
  });

  it("onboardingJudge does not count an approved Read of its own result file toward the cap", async () => {
    await writeFile(ownResult(), "{}");
    const judgeRun = onboardingJudge(scope);
    for (let i = 0; i < 4; i += 1) await judgeRun(request("Read", { file_path: ownResult() }));
    expect(await judgeRun(request(NOTION_NEVER, {}))).toEqual(SOFT);
  });

  it("onboardingJudge starts each run's count at zero", async () => {
    const first = onboardingJudge(scope);
    for (const name of [NOTION_NEVER, NOTION_NEVER, NOTION_NEVER, NOTION_NEVER]) await first(request(name, {}));
    expect(await onboardingJudge(scope)(request(NOTION_NEVER, {}))).toEqual(SOFT);
  });
});

describe("onboardingDenyResponse (ONB-6)", () => {
  it("onboardingDenyResponse refuses and stops the session's turn", () => {
    expect(onboardingDenyResponse()).toEqual({
      behavior: "deny",
      message: "Zaki's onboarding may only use the connector tools you allowed, write its one result file and read it back.",
      interrupt: true,
    });
  });
});
