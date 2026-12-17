// BT-5h/T-0225: the dry run session's permission judge (LRN-3; critical paths 1, 2 and 5). Real temporary folders with
// synthetic content only. The Zaki folder and the run folder are separate folders under one temporary root that is not
// itself a real path on macOS, so a judge that compared text where it must compare real paths fails. Every expected
// reason is typed out here, never built from the module. Each refusal row sits beside allowed rows, so a judge that
// refuses everything fails.
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PermissionRequest } from "../../permission-checks";
import { fakePermissionRequest } from "../../testing/fake-paseo";
import { dryRunDenyResponse, dryRunJudge, judgeDryRunPermission, type DryRunScope } from "./permission";

const STOPPED = "; the run was stopped";
const RUN_ID = "20261213T040000Z-00000001";
const EPISODE = "e-0a1b2c3d4e5f";
const OTHER_EPISODE = "e-ffffffffffff";
const SOURCE_RUN = "20261210T090000Z-0000000a";
const EPISODE_FILE = `episodes/2026-12/${EPISODE}.md`;
const NOTE = `sources/gmail/${SOURCE_RUN}/item-0001.md`;
const OTHER_NOTE = `sources/gmail/${SOURCE_RUN}/item-0002.md`;
const PAGE = "wiki/person/sam-lee.md";
const LISTED = [EPISODE_FILE, NOTE, PAGE];

const ALLOW = { allow: true };
const READ_SOFT = {
  allow: false,
  reason: "the session asked to read or search something a dry run may not read, and only that request was refused",
  retry: "Zaki does not allow reading that in a dry run. Read only the files listed under read_files, by full path. Carry on without it.",
};
const writeRefused = (tool: string) => ({
  allow: false,
  reason: `the session asked to use ${tool} on a file that is not this run's output file, which a dry run is never allowed${STOPPED}`,
});
const toolRefused = (shown: string) => ({ allow: false, reason: `the session asked to use ${shown}, which a dry run is never allowed${STOPPED}` });
const kindRefused = (kind: string) => ({ allow: false, reason: `the session made ${kind}, which a dry run never approves${STOPPED}` });
const SCOPE_REFUSED = { allow: false, reason: `the dry run was given a scope Zaki does not allow, so it approves nothing${STOPPED}` };
const LIMIT = { allow: false, reason: "The session kept reaching for tools Zaki does not allow for this job, so the run was stopped." };

/** Links need privileges on Windows; these arms run on macOS and Linux only. */
const posixIt = it.skipIf(process.platform === "win32");

let root: string;
let zaki: string;
let run: string;
let outside: string;
let scope: DryRunScope;

const at = (rel: string) => path.join(zaki, ...rel.split("/"));
const inRun = (rel: string) => path.join(run, ...rel.split("/"));
const OUTPUT = () => inRun("output.md");

beforeEach(async () => {
  // Not resolved: on macOS the temporary folder is reached through a link, so text and real paths differ.
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0225-judge-"));
  zaki = path.join(root, "Zaki");
  run = path.join(root, "AppData", "zaki-paseo", "dry-runs", RUN_ID);
  outside = path.join(root, "Outside");
  for (const folder of ["episodes/2026-12", `sources/gmail/${SOURCE_RUN}`, "wiki/person", "know-how", "state/runs", ".claude"]) {
    await mkdir(at(folder), { recursive: true });
  }
  await mkdir(inRun(".claude/skills/zaki-draft"), { recursive: true });
  await mkdir(inRun("sub"), { recursive: true });
  await mkdir(path.join(outside, "person"), { recursive: true });
  for (const file of [EPISODE_FILE, `episodes/2026-12/${OTHER_EPISODE}.md`, NOTE, OTHER_NOTE, PAGE, "wiki/person/ana-lopez.md", "know-how/corrections.md", "state/runs/x.json", ".claude/settings.json", "CLAUDE.md", "index.md"]) {
    await writeFile(at(file), "synthetic\n");
  }
  await writeFile(inRun(".claude/skills/zaki-draft/SKILL.md"), "synthetic draft\n");
  await writeFile(inRun(".claude/settings.json"), "{}\n");
  await writeFile(path.join(outside, "secret.md"), "synthetic secret\n");
  await writeFile(path.join(outside, "person", "sam-lee.md"), "synthetic secret\n");
  scope = { zakiFolder: zaki, listed: LISTED, runFolder: run, realRunFolder: await realpath(run) };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const read = (file: string) => fakePermissionRequest("Read", { input: { file_path: file } });
const glob = (dir: string, pattern: string) => fakePermissionRequest("Glob", { input: { path: dir, pattern } });
const grep = (dir: string) => fakePermissionRequest("Grep", { input: { path: dir, pattern: "quote" } });
const write = (file: string, tool = "Write") => fakePermissionRequest(tool, { input: { file_path: file, content: "# Draft\n" } });
const judge = (request: PermissionRequest, over: Partial<DryRunScope> = {}) => judgeDryRunPermission(request, { ...scope, ...over });

describe("judgeDryRunPermission allows a Read of each listed file and nothing else (LRN-3)", () => {
  it.each([
    ["the episode file", () => read(at(EPISODE_FILE))],
    ["a raw note its Outcome rests on", () => read(at(NOTE))],
    ["a brain page it read", () => read(at(PAGE))],
    ["this run's own output file, not yet written", () => read(OUTPUT())],
  ])("a Read of %s is allowed", async (_, request) => {
    expect(await judge(request())).toEqual(ALLOW);
  });

  it.each([
    ["an unlisted episode in episodes/", () => read(at(`episodes/2026-12/${OTHER_EPISODE}.md`))],
    ["an unlisted note in sources/", () => read(at(OTHER_NOTE))],
    ["an unlisted page in wiki/", () => read(at("wiki/person/ana-lopez.md"))],
    ["a file in know-how/", () => read(at("know-how/corrections.md"))],
    ["a file in state/", () => read(at("state/runs/x.json"))],
    ["the Zaki folder's .claude/ settings", () => read(at(".claude/settings.json"))],
    ["CLAUDE.md", () => read(at("CLAUDE.md"))],
    ["index.md", () => read(at("index.md"))],
    ["a file outside both folders", () => read(path.join(outside, "secret.md"))],
    ["the draft skill in the run folder", () => read(inRun(".claude/skills/zaki-draft/SKILL.md"))],
    ["the run folder's settings", () => read(inRun(".claude/settings.json"))],
    ["a listed file by a relative path", () => read(EPISODE_FILE)],
    ["a listed file by a path with a .. part", () => read(at("wiki/person") + path.sep + ".." + path.sep + "person" + path.sep + "sam-lee.md")],
    ["a listed folder rather than a file", () => read(at("wiki/person"))],
    ["a Read with no file path", () => fakePermissionRequest("Read", { input: {} })],
    ["a Glob of episodes/", () => glob(at("episodes"), "**/*.md")],
    ["a Glob of the folder holding a listed page", () => glob(at("wiki/person"), "*.md")],
    ["a Grep of wiki/", () => grep(at("wiki"))],
    ["a Grep of the run folder", () => grep(run)],
    ["a Glob that also carries a listed file's path", () => fakePermissionRequest("Glob", { input: { path: at("wiki/person"), pattern: "*.md", file_path: at(PAGE) } })],
  ])("a Read of %s is refused softly", async (_, request) => {
    expect(await judge(request())).toEqual(READ_SOFT);
  });

  it("a listed file that is missing is refused softly, and the listed files beside it are still allowed", async () => {
    await rm(at(NOTE));
    expect([await judge(read(at(NOTE))), await judge(read(at(PAGE)))]).toEqual([READ_SOFT, ALLOW]);
  });

  posixIt("a listed page that is a link pointing outside the Zaki folder is refused softly (POSIX-only: links)", async () => {
    await rm(at(PAGE));
    await symlink(path.join(outside, "secret.md"), at(PAGE));
    expect([await judge(read(at(PAGE))), await judge(read(at(EPISODE_FILE)))]).toEqual([READ_SOFT, ALLOW]);
  });

  posixIt("a listed page whose folder is a link pointing outside is refused softly (POSIX-only: links)", async () => {
    await rm(at("wiki/person"), { recursive: true });
    await symlink(path.join(outside, "person"), at("wiki/person"));
    expect([await judge(read(at(PAGE))), await judge(read(at(NOTE)))]).toEqual([READ_SOFT, ALLOW]);
  });

  posixIt("a listed note that is a link to an unlisted file in the Zaki folder is refused softly (POSIX-only: links)", async () => {
    await rm(at(NOTE));
    await symlink(at("state/runs/x.json"), at(NOTE));
    expect([await judge(read(at(NOTE))), await judge(read(at(PAGE)))]).toEqual([READ_SOFT, ALLOW]);
  });

  // RT1 N2: the path named must itself be listed, so a link retargeted between the check and the read is never named.
  posixIt("an unlisted link in wiki/ that points at a listed page is refused softly (POSIX-only: links)", async () => {
    await symlink(at(PAGE), at("wiki/person/alias.md"));
    expect([await judge(read(at("wiki/person/alias.md"))), await judge(read(at(PAGE)))]).toEqual([READ_SOFT, ALLOW]);
  });

  it("a listed file named through the Zaki folder's real path is allowed", async () => {
    expect(await judge(read(path.join(await realpath(zaki), ...PAGE.split("/"))))).toEqual(ALLOW);
  });

  posixIt("a listed name that is a folder is refused softly (POSIX-only: a folder named like a page)", async () => {
    await rm(at(PAGE));
    await mkdir(at(PAGE));
    expect([await judge(read(at(PAGE))), await judge(read(at(NOTE)))]).toEqual([READ_SOFT, ALLOW]);
  });
});

describe("judgeDryRunPermission allows one Write: this run's output file (LRN-3)", () => {
  it("a Write of the output file, not yet written, is allowed", async () => {
    expect(await judge(write(OUTPUT()))).toEqual(ALLOW);
  });

  it("a Write of the output file that is already a plain file is allowed", async () => {
    await writeFile(OUTPUT(), "# Draft\n");
    expect(await judge(write(OUTPUT()))).toEqual(ALLOW);
  });

  it.each([
    ["a listed file", () => write(at(PAGE))],
    ["the episode file", () => write(at(EPISODE_FILE))],
    ["a new file in the Zaki folder", () => write(at("wiki/person/new.md"))],
    ["output.md in the Zaki folder", () => write(at("output.md"))],
    ["another name in the run folder", () => write(inRun("other.md"))],
    ["the draft skill", () => write(inRun(".claude/skills/zaki-draft/SKILL.md"))],
    ["the run folder's settings", () => write(inRun(".claude/settings.json"))],
    ["a CLAUDE.md in the run folder", () => write(inRun("CLAUDE.md"))],
    ["output.md in a folder inside the run folder", () => write(inRun("sub/output.md"))],
    ["output.md in a missing folder inside the run folder", () => write(inRun("none/output.md"))],
    ["a relative output path", () => write("output.md")],
    ["an output path with a .. part", () => write(inRun("sub") + path.sep + ".." + path.sep + "output.md")],
    ["output.md outside both folders", () => write(path.join(outside, "output.md"))],
    ["a Write with no file path", () => fakePermissionRequest("Write", { input: { content: "x" } })],
  ])("a Write of %s is refused and stops the run", async (_, request) => {
    expect([await judge(request()), await judge(write(OUTPUT()))]).toEqual([writeRefused("Write"), ALLOW]);
  });

  it.each([["Edit"], ["MultiEdit"], ["NotebookEdit"]])("%s of the output file is refused and stops the run", async (tool) => {
    expect([await judge(write(OUTPUT(), tool)), await judge(write(OUTPUT()))]).toEqual([writeRefused(tool), ALLOW]);
  });

  posixIt("a Write of the output file when it has a second name is refused (POSIX-only: hard links)", async () => {
    await link(at("know-how/corrections.md"), OUTPUT());
    expect(await judge(write(OUTPUT()))).toEqual(writeRefused("Write"));
  });

  posixIt("a Write of the output file when it is a link is refused (POSIX-only: links)", async () => {
    await symlink(at("know-how/corrections.md"), OUTPUT());
    expect(await judge(write(OUTPUT()))).toEqual(writeRefused("Write"));
  });

  posixIt("a Write of output.md in a run folder replaced by a link is refused (POSIX-only: links)", async () => {
    await rm(run, { recursive: true });
    await symlink(at("wiki/person"), run);
    expect(await judge(write(OUTPUT()))).toEqual(writeRefused("Write"));
  });
});

describe("judgeDryRunPermission refuses every other tool and request kind (LRN-3: no connector tool, no shell)", () => {
  it.each([
    ["Bash", fakePermissionRequest("Bash", { input: { command: "cat ~/.ssh/id_rsa" } }), toolRefused("Bash")],
    ["PowerShell", fakePermissionRequest("PowerShell", { input: { command: "Get-Content x" } }), toolRefused("PowerShell")],
    ["a connector tool", fakePermissionRequest("mcp__claude_ai_Gmail__search_threads"), toolRefused("mcp__claude_ai_Gmail__search_threads")],
    ["a Notion connector tool", fakePermissionRequest("mcp__claude_ai_Notion__notion-search"), toolRefused("mcp__claude_ai_Notion__notion-search")],
    ["WebFetch", fakePermissionRequest("WebFetch", { input: { url: "https://example.com" } }), toolRefused("WebFetch")],
    ["WebSearch", fakePermissionRequest("WebSearch"), toolRefused("WebSearch")],
    ["ToolSearch", fakePermissionRequest("ToolSearch"), toolRefused("ToolSearch")],
    ["Task", fakePermissionRequest("Task"), toolRefused("Task")],
    ["a tool whose name holds a line break", fakePermissionRequest("Bash\nRead"), toolRefused("a tool whose name Zaki does not show")],
    ["a Read from another provider", { ...fakePermissionRequest("Read", { input: { file_path: "" } }), provider: "codex" } as PermissionRequest, toolRefused("Read")],
    ["a Write from another provider", { ...fakePermissionRequest("Write", { input: { file_path: "" } }), provider: "codex" } as PermissionRequest, toolRefused("Write")],
    ["a plan request", fakePermissionRequest("ExitPlanMode", { kind: "plan" }), kindRefused("a plan request")],
    ["a question", fakePermissionRequest("AskUserQuestion", { kind: "question" }), kindRefused("a question request")],
    ["a request of an unknown kind", fakePermissionRequest("Read", { kind: "strange" as PermissionRequest["kind"] }), kindRefused("a request of a kind Zaki does not show")],
  ])("%s is refused and stops the run", async (_, request, verdict) => {
    expect([await judge(request), await judge(read(at(PAGE)))]).toEqual([verdict, ALLOW]);
  });

  it.each<[string, Partial<DryRunScope>]>([
    ["a listed path of the wrong shape", { listed: [EPISODE_FILE, "state/runs/x.json"] }],
    ["a listed path that climbs", { listed: [EPISODE_FILE, "wiki/../CLAUDE.md"] }],
    ["no listed file", { listed: [] }],
    ["a relative run folder", { runFolder: "dry-runs/x" }],
    ["a relative real run folder", { realRunFolder: "dry-runs/x" }],
    ["a relative Zaki folder", { zakiFolder: "Zaki" }],
  ])("a scope with %s approves nothing, not even a listed read", async (_, over) => {
    expect([await judge(read(at(PAGE)), over), await judge(read(at(PAGE)))]).toEqual([SCOPE_REFUSED, ALLOW]);
  });

  // RT1 S4: the run folder never overlaps the Zaki folder, by text. Built in the test: root is made per test.
  it.each<[string, () => Partial<DryRunScope>]>([
    ["a run folder inside the Zaki folder", () => ({ runFolder: path.join(zaki, "dry-run"), realRunFolder: path.join(root, "AppData") })],
    ["a real run folder inside the Zaki folder", () => ({ realRunFolder: path.join(zaki, "dry-run") })],
    ["a Zaki folder inside the run folder", () => ({ zakiFolder: path.join(run, "Zaki") })],
    ["a Zaki folder whose real path cannot be read", () => ({ zakiFolder: path.join(root, "Missing") })],
  ])("a scope with %s approves nothing, not even a listed read", async (_, over) => {
    expect([await judge(read(at(PAGE)), over()), await judge(read(at(PAGE)))]).toEqual([SCOPE_REFUSED, ALLOW]);
  });

  // The Zaki folder exists, so its real path can be read and only the full-path rule can refuse it. The working folder
  // moves to the temporary root first: on Windows the checkout and the temporary folder can sit on different drives,
  // where no relative path from the checkout reaches the Zaki folder (T-0248).
  it("a scope with a relative Zaki folder that exists approves nothing, not even a listed read", async () => {
    const cwd = process.cwd();
    process.chdir(root);
    try {
      const relativeZaki = path.relative(root, zaki);
      expect([
        path.isAbsolute(relativeZaki),
        await realpath(relativeZaki),
        await judge(read(at(PAGE)), { zakiFolder: relativeZaki }),
        await judge(read(at(PAGE))),
      ]).toEqual([false, await realpath(zaki), SCOPE_REFUSED, ALLOW]);
    } finally {
      process.chdir(cwd);
    }
  });
});

describe("judgeDryRunPermission refuses a run folder inside the Zaki folder by real path (RT1 S4)", () => {
  posixIt("a Zaki folder named through a link whose real folder holds the run folder approves nothing (POSIX-only: links)", async () => {
    const alias = path.join(root, "alias-zaki");
    await symlink(zaki, alias);
    const realRun = path.join(await realpath(zaki), "dry-run");
    await mkdir(realRun);
    const over = { zakiFolder: alias, runFolder: realRun, realRunFolder: realRun };
    expect([await judge(write(path.join(realRun, "output.md")), over), await judge(read(at(PAGE)))]).toEqual([SCOPE_REFUSED, ALLOW]);
  });
});

describe("dryRunJudge caps soft refusals at 3 per run", () => {
  it("the fourth soft refusal stops the run, and an allowed read between them does not reset the count", async () => {
    const one = dryRunJudge(scope);
    const verdicts = [];
    for (const request of [read(at("state/runs/x.json")), read(at("CLAUDE.md")), read(at(PAGE)), glob(at("wiki"), "*"), read(at("index.md"))]) {
      verdicts.push(await one(request));
    }
    expect(verdicts).toEqual([READ_SOFT, READ_SOFT, ALLOW, READ_SOFT, LIMIT]);
  });

  it("each run's judge counts its own refusals", async () => {
    const first = dryRunJudge(scope);
    for (let i = 0; i < 3; i++) await first(read(at("index.md")));
    expect(await dryRunJudge(scope)(read(at("index.md")))).toEqual(READ_SOFT);
  });

  it("a hard refusal passes through the cap unchanged", async () => {
    expect(await dryRunJudge(scope)(write(at(PAGE)))).toEqual(writeRefused("Write"));
  });

  it("a hard refusal after three soft ones keeps its own reason, because only soft refusals are counted", async () => {
    const one = dryRunJudge(scope);
    for (let i = 0; i < 3; i++) await one(read(at("index.md")));
    expect(await one(write(at(PAGE)))).toEqual(writeRefused("Write"));
  });
});

describe("dryRunDenyResponse", () => {
  it("dryRunDenyResponse refuses and stops the session's turn with fixed text", () => {
    expect(dryRunDenyResponse()).toEqual({
      behavior: "deny",
      message: "Zaki's dry run may only read the files it was given and write its one output file.",
      interrupt: true,
    });
  });
});

// Critical path 2: a path the session chose is never looked up (realpath, lstat) until its text names a place inside
// the Zaki folder or the run folder, so a lookup cannot reach a network share or a device. A recording fs, which
// answers like the real one, proves the order.
describe("judgeDryRunPermission never looks up a path named outside its folders", () => {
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
    ["Read", () => ({ file_path: path.join(outside, "secret.md") })],
    ["Write", () => ({ file_path: path.join(outside, "output.md"), content: "x" })],
  ] as [string, () => Record<string, unknown>][])("a %s of a path outside is refused with no lookup of that path", async (tool, input) => {
    const { looked, fs } = recording();
    const verdict = await judgeDryRunPermission(fakePermissionRequest(tool, { input: input() }), scope, fs);
    expect([verdict.allow, looked.filter((file) => file.startsWith(outside))]).toEqual([false, []]);
  });

  it("control: a listed Read is looked up through the same fs", async () => {
    const { looked, fs } = recording();
    const file = at(PAGE);
    expect([await judgeDryRunPermission(read(file), scope, fs), looked.includes(file)]).toEqual([ALLOW, true]);
  });
});

describe("judgeDryRunPermission refuses a check that cannot run", () => {
  it("a Write of the output file whose check fails is refused with the system code only", async () => {
    const fs = {
      realpath: async (file: string) => (await import("node:fs/promises")).realpath(file),
      lstat: async () => {
        throw Object.assign(new Error("EACCES: permission denied, lstat '" + OUTPUT() + "'"), { code: "EACCES" });
      },
    };
    expect(await judgeDryRunPermission(write(OUTPUT()), scope, fs)).toEqual({
      allow: false,
      reason: `the session asked to use Write on a file Zaki could not check (EACCES)${STOPPED}`,
    });
  });
});
