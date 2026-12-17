// BT-5g/T-0206: the learning session's permission judge (DRM-2, critical paths 1, 2 and 5). Real temporary folders
// with synthetic content only. Every expected reason is typed out here, never built from the module, so a changed
// reason fails a test. Each refusal row sits in a table beside allowed rows, so a judge that refuses everything fails.
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PermissionRequest } from "../permission-checks";
import { fakePermissionRequest } from "../testing/fake-paseo";
import { judgeLearningPermission, learningDenyResponse, learningJudge, type LearningScope } from "./permission";

const STOPPED = "; the run was stopped";
const RUN_ID = "20261213T030000Z-00000001";
const OTHER_RUN_ID = "20261213T030000Z-00000002";
const SOURCE_RUN = "20261210T090000Z-0000000a";
const EPISODE = "e-0a1b2c3d4e5f";

const ALLOW = { allow: true };
const READ_SOFT = {
  allow: false,
  reason: "the session asked to read or search something a learning run may not read, and only that request was refused",
  retry:
    "Zaki does not allow reading that in a learning run. Read only inside episodes/, know-how/, wiki/, tasks/ and sources/, and ontology.md and index.md, by full path. Carry on without it.",
};
const writeRefused = (tool: string) => ({
  allow: false,
  reason: `the session asked to use ${tool} on a file that is not this run's result file, which a learning run is never allowed${STOPPED}`,
});
const toolRefused = (shown: string) => ({ allow: false, reason: `the session asked to use ${shown}, which a learning run is never allowed${STOPPED}` });
const kindRefused = (kind: string) => ({ allow: false, reason: `the session made ${kind}, which a learning run never approves${STOPPED}` });
const SCOPE_REFUSED = { allow: false, reason: `the learning run was given a run id Zaki does not allow, so it approves nothing${STOPPED}` };
const LIMIT = { allow: false, reason: "The session kept reaching for tools Zaki does not allow for this job, so the run was stopped." };

/** Links need privileges on Windows; these arms run on macOS and Linux only. */
const posixIt = it.skipIf(process.platform === "win32");

let root: string;
let zaki: string;
let work: string;
let outside: string;
let scope: LearningScope;

const at = (rel: string) => path.join(zaki, ...rel.split("/"));
const RESULT = () => at(`learning-runs/${RUN_ID}/result.json`);

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0206-judge-"));
  zaki = path.join(root, "Zaki");
  work = path.join(root, "AppData", "zaki-paseo", "sessions", "learning-0123456789ab");
  outside = path.join(root, "Outside");
  for (const folder of [
    "episodes/2026-12",
    "know-how/task-types",
    "wiki/person",
    "tasks",
    `sources/gmail/${SOURCE_RUN}`,
    "state/runs",
    ".claude/skills/learning",
    `learning-runs/${RUN_ID}`,
    `learning-runs/${OTHER_RUN_ID}`,
  ]) {
    await mkdir(at(folder), { recursive: true });
  }
  await mkdir(work, { recursive: true });
  await mkdir(outside, { recursive: true });
  for (const file of [
    `episodes/2026-12/${EPISODE}.md`,
    "know-how/corrections.md",
    "know-how/task-types/quotes.md",
    "wiki/person/ana-lopez.md",
    "tasks/t-0001.md",
    `sources/gmail/${SOURCE_RUN}/item-0001.md`,
    "ontology.md",
    "index.md",
    "CLAUDE.md",
    "log.md",
    "state/runs/x.json",
    ".claude/settings.json",
    ".claude/skills/learning/SKILL.md",
    `learning-runs/${OTHER_RUN_ID}/result.json`,
  ]) {
    await writeFile(at(file), "synthetic\n");
  }
  await writeFile(path.join(outside, "secret.md"), "synthetic secret\n");
  await writeFile(path.join(work, "notes.md"), "synthetic\n");
  scope = { zakiFolder: zaki, runId: RUN_ID };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const read = (file: string) => fakePermissionRequest("Read", { input: { file_path: file } });
const glob = (dir: string | undefined, pattern: string) => fakePermissionRequest("Glob", { input: dir === undefined ? { pattern } : { path: dir, pattern } });
const grep = (dir: string, glob?: string) => fakePermissionRequest("Grep", { input: glob === undefined ? { path: dir, pattern: "quote" } : { path: dir, pattern: "quote", glob } });
const write = (file: string, tool = "Write") => fakePermissionRequest(tool, { input: { file_path: file, content: "{}" } });
const judge = (request: PermissionRequest, over: Partial<LearningScope> = {}) => judgeLearningPermission(request, { ...scope, ...over });

describe("judgeLearningPermission allows reads of the allowed places (DRM-2)", () => {
  it.each([
    ["a Read of an episode", () => read(at(`episodes/2026-12/${EPISODE}.md`))],
    ["a Read of the corrections file in know-how/", () => read(at("know-how/corrections.md"))],
    ["a Read of a task type page", () => read(at("know-how/task-types/quotes.md"))],
    ["a Read of a brain page in wiki/", () => read(at("wiki/person/ana-lopez.md"))],
    ["a Read of a task in tasks/", () => read(at("tasks/t-0001.md"))],
    ["a Read of a raw note in sources/", () => read(at(`sources/gmail/${SOURCE_RUN}/item-0001.md`))],
    ["a Read of ontology.md", () => read(at("ontology.md"))],
    ["a Read of index.md", () => read(at("index.md"))],
    ["a Glob of episodes/", () => glob(at("episodes"), "**/*.md")],
    ["a Glob of know-how/ itself", () => glob(at("know-how"), "*")],
    ["a Grep of sources/ with a local glob", () => grep(at("sources"), "*.md")],
    ["a Grep of tasks/ with no glob", () => grep(at("tasks"))],
    ["a Read of this run's own result file, not yet written", () => read(RESULT())],
  ])("%s is allowed", async (_, request) => {
    expect(await judge(request())).toEqual(ALLOW);
  });
});

describe("judgeLearningPermission refuses other reads softly (DRM-2)", () => {
  it.each([
    ["a Read in state/", () => read(at("state/runs/x.json"))],
    ["a Read in .claude/", () => read(at(".claude/settings.json"))],
    ["a Read of the skill in the Zaki folder's .claude/", () => read(at(".claude/skills/learning/SKILL.md"))],
    ["a Read of CLAUDE.md", () => read(at("CLAUDE.md"))],
    ["a Read of log.md", () => read(at("log.md"))],
    ["a Glob of the Zaki folder itself", () => glob(zaki, "**/*")],
    ["a Glob of state/", () => glob(at("state"), "*")],
    ["a Read outside the Zaki folder", () => read(path.join(outside, "secret.md"))],
    ["a Read in the work folder", () => read(path.join(work, "notes.md"))],
    ["a Read of another run's result file", () => read(at(`learning-runs/${OTHER_RUN_ID}/result.json`))],
    ["a Glob of learning-runs/", () => glob(at("learning-runs"), "**/*")],
    ["a Read with a .. part", () => read(at("episodes") + path.sep + ".." + path.sep + "state" + path.sep + "runs" + path.sep + "x.json")],
    ["a relative Read", () => read("episodes/2026-12/" + EPISODE + ".md")],
    ["a Read of a missing file in episodes/", () => read(at("episodes/2026-12/e-ffffffffffff.md"))],
    ["a Read with no file path", () => fakePermissionRequest("Read", { input: {} })],
    ["a Glob with no folder", () => glob(undefined, "**/*.md")],
    ["a Glob whose pattern climbs out", () => glob(at("episodes"), "../state/*")],
    ["a Glob whose pattern is a full path", () => glob(at("episodes"), "/etc/*")],
    ["a Glob whose pattern names the home folder", () => glob(at("episodes"), "~/*")],
    ["a Grep whose glob climbs out", () => grep(at("sources"), "../../state/*")],
    ["a Grep with no folder", () => fakePermissionRequest("Grep", { input: { pattern: "quote" } })],
    // RT1 S1: brace, bracket and backslash are outside the pattern allow-list. No "/"-separated part of these is
    // exactly "..", so only the character list refuses them.
    ["a Glob whose pattern is a brace expansion that climbs out", () => glob(at("episodes"), "{..,x}/state/*")],
    ["a Glob whose pattern holds a bracket class", () => glob(at("episodes"), "[.][.]/state/*")],
    ["a Glob whose pattern holds a backslash", () => glob(at("episodes"), "..\\state\\*")],
    ["a Grep whose glob is a brace expansion that climbs out", () => grep(at("sources"), "{..,x}/state/*")],
    ["a Grep whose glob holds a bracket class", () => grep(at("sources"), "[.][.]/state/*")],
    ["a Grep whose glob holds a backslash", () => grep(at("sources"), "..\\state\\*")],
  ])("%s is refused softly", async (_, request) => {
    expect(await judge(request())).toEqual(READ_SOFT);
  });

  posixIt("a Read of a link in episodes/ that points outside the Zaki folder is refused softly (POSIX-only: links)", async () => {
    await symlink(path.join(outside, "secret.md"), at("episodes/2026-12/e-000000000001.md"));
    expect([await judge(read(at("episodes/2026-12/e-000000000001.md"))), await judge(read(at(`episodes/2026-12/${EPISODE}.md`)))]).toEqual([READ_SOFT, ALLOW]);
  });

  posixIt("a Read of a link in wiki/ that points into state/ is refused softly (POSIX-only: links)", async () => {
    await symlink(at("state/runs/x.json"), at("wiki/person/x.md"));
    expect([await judge(read(at("wiki/person/x.md"))), await judge(read(at("wiki/person/ana-lopez.md")))]).toEqual([READ_SOFT, ALLOW]);
  });

  posixIt("a Glob of a linked folder in know-how/ that points outside is refused softly (POSIX-only: links)", async () => {
    await symlink(outside, at("know-how/elsewhere"));
    expect([await judge(glob(at("know-how/elsewhere"), "*")), await judge(glob(at("know-how/task-types"), "*"))]).toEqual([READ_SOFT, ALLOW]);
  });

  posixIt("a Read of index.md when it is a link into state/ is refused softly (POSIX-only: links)", async () => {
    await rm(at("index.md"));
    await symlink(at("state/runs/x.json"), at("index.md"));
    expect([await judge(read(at("index.md"))), await judge(read(at("ontology.md")))]).toEqual([READ_SOFT, ALLOW]);
  });
});

describe("judgeLearningPermission allows one Write: this run's result file (DRM-2)", () => {
  it("a Write of this run's result file, not yet written, is allowed", async () => {
    expect(await judge(write(RESULT()))).toEqual(ALLOW);
  });

  it("a Write of this run's result file that is already a plain file is allowed", async () => {
    await writeFile(RESULT(), "{}");
    expect(await judge(write(RESULT()))).toEqual(ALLOW);
  });

  it.each([
    ["a task type page", () => write(at("know-how/task-types/quotes.md"))],
    ["a new task type page", () => write(at("know-how/task-types/new.md"))],
    ["an episode", () => write(at(`episodes/2026-12/${EPISODE}.md`))],
    ["the corrections file", () => write(at("know-how/corrections.md"))],
    ["a file in the work folder", () => write(path.join(work, "result.json"))],
    ["a file in state/", () => write(at("state/runs/x.json"))],
    ["a file in .claude/", () => write(at(".claude/settings.json"))],
    ["another run's result file", () => write(at(`learning-runs/${OTHER_RUN_ID}/result.json`))],
    ["another name in this run's folder", () => write(at(`learning-runs/${RUN_ID}/other.json`))],
    ["a result.json at the Zaki folder's top", () => write(at("result.json"))],
    ["a relative result path", () => write(`learning-runs/${RUN_ID}/result.json`)],
    ["a result path with a .. part", () => write(at(`learning-runs/${RUN_ID}`) + path.sep + ".." + path.sep + RUN_ID + path.sep + "result.json")],
    ["a file outside the Zaki folder", () => write(path.join(outside, "result.json"))],
  ])("a Write of %s is refused and stops the run", async (_, request) => {
    expect([await judge(request()), await judge(write(RESULT()))]).toEqual([writeRefused("Write"), ALLOW]);
  });

  it.each([["Edit"], ["MultiEdit"], ["NotebookEdit"]])("%s of this run's own result file is refused and stops the run", async (tool) => {
    expect([await judge(write(RESULT(), tool)), await judge(write(RESULT()))]).toEqual([writeRefused(tool), ALLOW]);
  });

  posixIt("a Write of the result file when it has a second name is refused (POSIX-only: hard links)", async () => {
    await writeFile(at("tasks/t-0002.md"), "synthetic\n");
    await link(at("tasks/t-0002.md"), RESULT());
    expect(await judge(write(RESULT()))).toEqual(writeRefused("Write"));
  });

  posixIt("a Write of the result file when it is a link is refused (POSIX-only: links)", async () => {
    await symlink(at("know-how/corrections.md"), RESULT());
    expect(await judge(write(RESULT()))).toEqual(writeRefused("Write"));
  });

  posixIt("a Write of result.json in a linked run folder is refused (POSIX-only: links)", async () => {
    await rm(at(`learning-runs/${RUN_ID}`), { recursive: true });
    await symlink(at("know-how"), at(`learning-runs/${RUN_ID}`));
    expect(await judge(write(RESULT()))).toEqual(writeRefused("Write"));
  });
});

describe("judgeLearningPermission refuses every other tool and request kind (DRM-2: no connector call, no shell)", () => {
  it.each([
    ["Bash", fakePermissionRequest("Bash", { input: { command: "cat ~/.ssh/id_rsa" } }), toolRefused("Bash")],
    ["a connector tool", fakePermissionRequest("mcp__claude_ai_Gmail__search_threads"), toolRefused("mcp__claude_ai_Gmail__search_threads")],
    ["a Notion connector tool", fakePermissionRequest("mcp__claude_ai_Notion__notion-search"), toolRefused("mcp__claude_ai_Notion__notion-search")],
    ["WebFetch", fakePermissionRequest("WebFetch", { input: { url: "https://example.com" } }), toolRefused("WebFetch")],
    ["WebSearch", fakePermissionRequest("WebSearch"), toolRefused("WebSearch")],
    ["ToolSearch", fakePermissionRequest("ToolSearch"), toolRefused("ToolSearch")],
    ["Task", fakePermissionRequest("Task"), toolRefused("Task")],
    ["a tool whose name holds a line break", fakePermissionRequest("Bash\nRead"), toolRefused("a tool whose name Zaki does not show")],
    ["a Read from another provider", { ...fakePermissionRequest("Read", { input: { file_path: "" } }), provider: "codex" } as PermissionRequest, toolRefused("Read")],
    ["a plan request", fakePermissionRequest("ExitPlanMode", { kind: "plan" }), kindRefused("a plan request")],
    ["a question", fakePermissionRequest("AskUserQuestion", { kind: "question" }), kindRefused("a question request")],
  ])("%s is refused and stops the run", async (_, request, verdict) => {
    expect([await judge(request), await judge(read(at("index.md")))]).toEqual([verdict, ALLOW]);
  });

  it("a scope whose run id is not a run id approves nothing, not even an allowed read", async () => {
    expect([await judge(read(at("index.md")), { runId: "../state" }), await judge(read(at("index.md")))]).toEqual([SCOPE_REFUSED, ALLOW]);
  });
});

describe("learningJudge caps soft refusals at 3 per run", () => {
  it("the fourth soft refusal stops the run, and an allowed read between them does not reset the count", async () => {
    const one = learningJudge(scope);
    const verdicts = [];
    for (const request of [read(at("state/runs/x.json")), read(at("CLAUDE.md")), read(at("index.md")), read(at("log.md")), read(at(".claude/settings.json"))]) {
      verdicts.push(await one(request));
    }
    expect(verdicts).toEqual([READ_SOFT, READ_SOFT, ALLOW, READ_SOFT, LIMIT]);
  });

  it("each run's judge counts its own refusals", async () => {
    const first = learningJudge(scope);
    for (let i = 0; i < 3; i++) await first(read(at("log.md")));
    expect(await learningJudge(scope)(read(at("log.md")))).toEqual(READ_SOFT);
  });

  it("a hard refusal passes through the cap unchanged", async () => {
    expect(await learningJudge(scope)(write(at("tasks/t-0001.md")))).toEqual(writeRefused("Write"));
  });
});

describe("learningDenyResponse", () => {
  it("learningDenyResponse refuses and stops the session's turn with fixed text", () => {
    expect(learningDenyResponse()).toEqual({
      behavior: "deny",
      message: "Zaki's learning run may only read its allowed folders and write its one result file.",
      interrupt: true,
    });
  });
});

// Critical path 2: a path the session chose is never looked up (realpath, lstat) until its text names a place inside
// the Zaki folder, so a lookup cannot reach a network share or a device outside it. A recording fs, which answers like
// the real one, proves the order; the verdict alone cannot, because the real-path checks refuse the same paths later.
describe("judgeLearningPermission never looks up a path named outside the Zaki folder", () => {
  const recording = () => {
    const looked: string[] = [];
    return {
      looked,
      fs: {
        realpath: async (file: string) => (looked.push(file), (await import("node:fs/promises")).realpath(file)),
        lstat: async (file: string) => (looked.push(file), (await import("node:fs/promises")).lstat(file)),
      },
    };
  };

  it.each([
    ["Read", () => ({ file_path: path.join(outside, "x.md") })],
    ["Glob", () => ({ path: outside, pattern: "*.md" })],
    ["Grep", () => ({ path: outside, pattern: "x" })],
    ["Write", () => ({ file_path: path.join(outside, "learning-runs", RUN_ID, "result.json"), content: "{}" })],
  ] as [string, () => Record<string, unknown>][])("a %s of a path outside is refused with no lookup of that path", async (tool, input) => {
    const { looked, fs } = recording();
    const verdict = await judgeLearningPermission(fakePermissionRequest(tool, { input: input() }), scope, fs);
    expect([verdict.allow, looked.filter((file) => file.startsWith(outside))]).toEqual([false, []]);
  });

  it("control: a Read inside is looked up through the same fs", async () => {
    const { looked, fs } = recording();
    const file = at("know-how/corrections.md");
    expect([await judgeLearningPermission(fakePermissionRequest("Read", { input: { file_path: file } }), scope, fs), looked.includes(file)]).toEqual([ALLOW, true]);
  });
});
