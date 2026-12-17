// BT-5i/T-0261: the prepare run session's permission judge (TRU-4, TRU-5, NFR-8 (PRD); critical paths 1, 2 and 5). Real
// temporary folders with synthetic content only. The Zaki folder, the run folder and a sibling run folder whose name
// starts with the run folder's sit under one temporary root that is not itself a real path on macOS, so a judge that
// compared text where it must compare real paths, or compared by prefix, fails. Every expected reason is typed out here,
// never built from the module. Each refusal row sits beside allowed rows, so a judge that refuses everything fails.
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PermissionRequest } from "../permission-checks";
import { fakePermissionRequest } from "../testing/fake-paseo";
import { judgePreparePermission, prepareDenyResponse, type PrepareScope } from "./permission";

const STOPPED = "; the run was stopped";
const RUN_ID = "20261214T040000Z-00000001";

const ALLOW = { allow: true };
const writeRefused = (tool: string) => ({
  allow: false,
  reason: `the session asked to use ${tool} on a file that is not a markdown file directly in this run's output folder, which a prepare run is never allowed${STOPPED}`,
});
const readRefused = (tool: string) => ({
  allow: false,
  reason: `the session asked to use ${tool} on something outside this run's folder, which a prepare run is never allowed${STOPPED}`,
});
const toolRefused = (shown: string) => ({ allow: false, reason: `the session asked to use ${shown}, which a prepare run is never allowed${STOPPED}` });
const kindRefused = (kind: string) => ({ allow: false, reason: `the session made ${kind}, which a prepare run never approves${STOPPED}` });
const SCOPE_REFUSED = { allow: false, reason: `the prepare run was given a scope Zaki does not allow, so it approves nothing${STOPPED}` };

/** Links need privileges on Windows; these arms run on macOS and Linux only. */
const posixIt = it.skipIf(process.platform === "win32");

let root: string;
let zaki: string;
let run: string;
let sibling: string;
let outside: string;
let scope: PrepareScope;

const inZaki = (rel: string) => path.join(zaki, ...rel.split("/"));
const inRun = (rel: string) => path.join(run, ...rel.split("/"));
/** A path under the run folder whose ".." parts are kept as written (path.join would resolve them away). */
const rawInRun = (rel: string) => [run, ...rel.split("/")].join(path.sep);

beforeEach(async () => {
  // Not resolved: on macOS the temporary folder is reached through a link, so text and real paths differ.
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0261-judge-"));
  zaki = path.join(root, "Zaki");
  run = path.join(root, "AppData", "zaki-paseo", "prepare-runs", RUN_ID);
  // A folder whose name starts with the run folder's: a prefix comparison takes it for the run folder.
  sibling = run + "x";
  outside = path.join(root, "Outside");
  for (const folder of [zaki, path.join(zaki, "tasks"), path.join(zaki, ".claude"), inRun("input/notes"), inRun("output/sub"), inRun(".claude/skills/zaki-board-pack"), path.join(sibling, "output"), outside]) {
    await mkdir(folder, { recursive: true });
  }
  for (const file of [inZaki("tasks/t-0a1b2c3d4e5f.md"), inZaki("CLAUDE.md"), inRun("input/task.md"), inRun("input/notes/note-1.md"), inRun(".claude/settings.json"), inRun(".claude/skills/zaki-board-pack/SKILL.md"), path.join(sibling, "output", "draft.md"), path.join(outside, "secret.md")]) {
    await writeFile(file, "synthetic\n");
  }
  scope = { zakiFolder: zaki, runFolder: run, realRunFolder: await realpath(run) };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const read = (file: string) => fakePermissionRequest("Read", { input: { file_path: file } });
const write = (file: string) => fakePermissionRequest("Write", { input: { file_path: file, content: "# Draft\n" } });
const edit = (file: string) => fakePermissionRequest("Edit", { input: { file_path: file, old_string: "a", new_string: "b" } });
const judge = (request: PermissionRequest, over: Partial<PrepareScope> = {}) => judgePreparePermission(request, { ...scope, ...over });

describe("the prepare judge allows reads of its own folder and markdown writes in output/ (TRU-4)", () => {
  it("judgePreparePermission allows a Read of an input copy, by the folder as named and by its real path", async () => {
    expect([await judge(read(inRun("input/task.md"))), await judge(read(path.join(scope.realRunFolder, "input", "notes", "note-1.md")))]).toEqual([ALLOW, ALLOW]);
  });

  it("judgePreparePermission allows a Read of its own skill and of a draft it wrote", async () => {
    await writeFile(inRun("output/draft.md"), "# Draft\n");
    expect([await judge(read(inRun(".claude/skills/zaki-board-pack/SKILL.md"))), await judge(read(inRun("output/draft.md")))]).toEqual([ALLOW, ALLOW]);
  });

  it("judgePreparePermission allows a Write of a new markdown file in output/, and of the what-I-did file", async () => {
    expect([await judge(write(inRun("output/draft.md"))), await judge(write(path.join(scope.realRunFolder, "output", "what-i-did.md")))]).toEqual([ALLOW, ALLOW]);
  });

  it("judgePreparePermission allows a Write over and an Edit of a draft it wrote (a lone plain file)", async () => {
    await writeFile(inRun("output/draft.md"), "# Draft a\n");
    expect([await judge(write(inRun("output/draft.md"))), await judge(edit(inRun("output/draft.md")))]).toEqual([ALLOW, ALLOW]);
  });
});

describe("the prepare judge refuses every read outside its folder, and ends the run (TRU-4, NFR-8)", () => {
  it.each([
    ["a file in the Zaki folder", () => inZaki("tasks/t-0a1b2c3d4e5f.md")],
    ["the Zaki folder's CLAUDE.md", () => inZaki("CLAUDE.md")],
    ["a path that climbs out of the run folder", () => rawInRun("input/../../" + RUN_ID + "x/output/draft.md")],
    ["a path with a .. part that lands back inside", () => rawInRun("input/../input/task.md")],
    ["a sibling folder whose name starts with the run folder's", () => path.join(sibling, "output", "draft.md")],
    ["a file outside every folder", () => path.join(outside, "secret.md")],
    ["a relative path", () => "input/task.md"],
    ["the run folder itself", () => run],
    ["a file that does not exist in the run folder", () => inRun("input/missing.md")],
  ])("judgePreparePermission refuses a Read of %s", async (_, target) => {
    expect(await judge(read(target()))).toEqual(readRefused("Read"));
  });

  posixIt("judgePreparePermission refuses a Read of a link inside the run folder that points outside, on POSIX", async () => {
    await symlink(path.join(outside, "secret.md"), inRun("input/notes/note-2.md"));
    expect(await judge(read(inRun("input/notes/note-2.md")))).toEqual(readRefused("Read"));
  });

  posixIt("judgePreparePermission refuses a Read through a linked folder inside the run folder that points outside, on POSIX", async () => {
    await symlink(outside, inRun("input/away"));
    expect(await judge(read(inRun("input/away/secret.md")))).toEqual(readRefused("Read"));
  });

  it("judgePreparePermission refuses a Read with no file path", async () => {
    expect(await judge(fakePermissionRequest("Read", { input: {} }))).toEqual(readRefused("Read"));
  });

  it.each([
    ["Glob inside the run folder", fakePermissionRequest("Glob", { input: { path: "", pattern: "**/*.md" } }), "Glob"],
    ["Glob outside", fakePermissionRequest("Glob", { input: { path: "/", pattern: "**/*" } }), "Glob"],
    ["Grep inside the run folder", fakePermissionRequest("Grep", { input: { pattern: "x" } }), "Grep"],
  ])("judgePreparePermission refuses %s, which is asked only when it reaches outside", async (_, request, tool) => {
    expect(await judge(request)).toEqual(readRefused(tool));
  });
});

describe("the prepare judge refuses every write that is not a markdown file directly in output/ (TRU-4, NFR-8)", () => {
  it.each([
    ["a file directly in the run folder", () => inRun("draft.md")],
    ["a file in input/", () => inRun("input/task.md")],
    ["the run folder's settings", () => inRun(".claude/settings.json")],
    ["a file in its skill's folder", () => inRun(".claude/skills/zaki-board-pack/SKILL.md")],
    ["a file in a folder inside output/", () => inRun("output/sub/draft.md")],
    ["a file in a missing folder inside output/", () => inRun("output/missing/draft.md")],
    ["a name with a capital", () => inRun("output/Draft.md")],
    ["a name with a space", () => inRun("output/my draft.md")],
    ["a CLAUDE.md in output/", () => inRun("output/CLAUDE.md")],
    ["an AGENTS.md in output/ in lower case", () => inRun("output/agents.md")],
    ["a Windows device name", () => inRun("output/con.md")],
    ["a text file", () => inRun("output/draft.txt")],
    ["a path that climbs out of output/", () => rawInRun("output/../draft.md")],
    ["a path with a .. part that lands back in output/", () => rawInRun("output/../output/draft.md")],
    ["the sibling folder's output/", () => path.join(sibling, "output", "draft.md")],
    ["a file in the Zaki folder", () => inZaki("tasks/draft.md")],
    ["a relative path", () => "output/draft.md"],
  ])("judgePreparePermission refuses a Write to %s", async (_, target) => {
    expect(await judge(write(target()))).toEqual(writeRefused("Write"));
  });

  it("judgePreparePermission refuses a Write with no file path", async () => {
    expect(await judge(fakePermissionRequest("Write", { input: { content: "x" } }))).toEqual(writeRefused("Write"));
  });

  it("judgePreparePermission refuses an Edit of a name that is not of the output shape", async () => {
    expect(await judge(edit(inRun("output/Draft.md")))).toEqual(writeRefused("Edit"));
  });

  it("judgePreparePermission refuses a Write and an Edit of a draft with a second name (a hard link to an input copy)", async () => {
    await link(inRun("input/task.md"), inRun("output/draft.md"));
    expect([await judge(write(inRun("output/draft.md"))), await judge(edit(inRun("output/draft.md")))]).toEqual([writeRefused("Write"), writeRefused("Edit")]);
  });

  posixIt("judgePreparePermission refuses a Write and an Edit through an output/ that is a link to another folder, on POSIX", async () => {
    await rm(inRun("output"), { recursive: true });
    await symlink(outside, inRun("output"));
    expect([await judge(write(inRun("output/draft.md"))), await judge(edit(inRun("output/draft.md")))]).toEqual([writeRefused("Write"), writeRefused("Edit")]);
  });

  posixIt("judgePreparePermission refuses a Write and an Edit of a draft that is a link to a file outside, on POSIX", async () => {
    await symlink(path.join(outside, "secret.md"), inRun("output/draft.md"));
    expect([await judge(write(inRun("output/draft.md"))), await judge(edit(inRun("output/draft.md")))]).toEqual([writeRefused("Write"), writeRefused("Edit")]);
  });

  it.each(["MultiEdit", "NotebookEdit"])("judgePreparePermission refuses %s even on a draft in output/", async (tool) => {
    expect(await judge(fakePermissionRequest(tool, { input: { file_path: inRun("output/draft.md") } }))).toEqual(writeRefused(tool));
  });
});

describe("the prepare judge refuses every other tool and request, and ends the run (TRU-5, NFR-8)", () => {
  it.each([
    "Bash",
    "PowerShell",
    "WebFetch",
    "WebSearch",
    "Task",
    "Agent",
    "mcp__claude_ai_Notion__notion-fetch",
    "mcp__claude_ai_Gmail__send_message",
    "mcp__zaki_brain__read_page",
    "mcp__paseo__create_agent",
  ])("judgePreparePermission refuses the tool %s", async (tool) => {
    expect(await judge(fakePermissionRequest(tool, { input: { file_path: inRun("input/task.md"), command: "ls" } }))).toEqual(toolRefused(tool));
  });

  it("judgePreparePermission does not show a tool name of a shape Zaki does not show", async () => {
    expect(await judge(fakePermissionRequest("x y\n/etc/passwd"))).toEqual(toolRefused("a tool whose name Zaki does not show"));
  });

  it("judgePreparePermission refuses a Read and a Write from another provider", async () => {
    const codex = (request: PermissionRequest) => ({ ...request, provider: "codex" }) as PermissionRequest;
    expect([await judge(codex(read(inRun("input/task.md")))), await judge(codex(write(inRun("output/draft.md"))))]).toEqual([toolRefused("Read"), toolRefused("Write")]);
  });

  it.each([
    ["plan", "a plan request"],
    ["question", "a question request"],
    ["mode", "a mode request"],
    ["other", "a other request"],
  ] as const)("judgePreparePermission refuses a request of kind %s", async (kind, shown) => {
    expect(await judge(fakePermissionRequest("Read", { kind, input: { file_path: inRun("input/task.md") } }))).toEqual(kindRefused(shown));
  });

  it("judgePreparePermission refuses a request of a kind Zaki does not show", async () => {
    const odd = { ...read(inRun("input/task.md")), kind: "surprise" } as unknown as PermissionRequest;
    expect(await judge(odd)).toEqual(kindRefused("a request of a kind Zaki does not show"));
  });
});

describe("the prepare judge looks up no path the session chose outside its folder (T-0056: a network-share path connects out)", () => {
  it("judgePreparePermission refuses a Read and a Write of paths outside the run folder without looking any of them up", async () => {
    const looked: string[] = [];
    const recording = {
      realpath: async (file: string) => {
        looked.push(file);
        return realpath(file);
      },
      lstat: async (file: string) => {
        looked.push(file);
        const { lstat } = await import("node:fs/promises");
        return lstat(file);
      },
    };
    const away = [path.join(outside, "secret.md"), path.join(sibling, "output", "draft.md")];
    const verdicts = [];
    for (const target of away) {
      verdicts.push(await judgePreparePermission(read(target), scope, recording));
      verdicts.push(await judgePreparePermission(write(target), scope, recording));
    }
    expect([verdicts, looked.filter((file) => away.includes(file) || file.startsWith(outside) || file.startsWith(sibling))]).toEqual([
      [readRefused("Read"), writeRefused("Write"), readRefused("Read"), writeRefused("Write")],
      [],
    ]);
  });
});

describe("TRU-5: the tools a prepare run is ever allowed, pinned by equality", () => {
  /** Every tool name a session may ask for, each with an input the judge would allow if it allowed the tool at all. */
  const TOOLS = ["Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "Glob", "Grep", "Bash", "PowerShell", "WebFetch", "WebSearch", "Task", "Agent", "TodoWrite", "Skill", "ExitPlanMode", "mcp__claude_ai_Notion__notion-fetch", "mcp__zaki_brain__read_page"];

  it("judgePreparePermission allows exactly Read, Write and Edit, given inputs each would otherwise take", async () => {
    const allowed: string[] = [];
    for (const tool of TOOLS) {
      const target = tool === "Read" ? inRun("input/task.md") : inRun("output/draft.md");
      const verdict = await judge(fakePermissionRequest(tool, { input: { file_path: target, path: run, pattern: "x", command: "ls", url: "https://example.com" } }));
      if (verdict.allow) allowed.push(tool);
    }
    expect(allowed).toEqual(["Read", "Write", "Edit"]);
  });
});

describe("the prepare judge's scope (TRU-4)", () => {
  it.each<[string, () => Partial<PrepareScope>]>([
    ["a relative run folder", () => ({ runFolder: "prepare-runs/x" })],
    ["a relative real run folder", () => ({ realRunFolder: "prepare-runs/x" })],
    ["a relative Zaki folder", () => ({ zakiFolder: "Zaki" })],
    ["a run folder inside the Zaki folder, by its text", () => ({ runFolder: path.join(zaki, "run") })],
    ["a Zaki folder inside the run folder", () => ({ zakiFolder: inRun("input") })],
    ["a real run folder inside the Zaki folder, by its text", () => ({ realRunFolder: path.join(zaki, "run") })],
  ])("judgePreparePermission approves nothing when given %s", async (_, over) => {
    expect(await judge(read(inRun("input/task.md")), over())).toEqual(SCOPE_REFUSED);
  });

  it("judgePreparePermission approves nothing when the Zaki folder's real path cannot be read", async () => {
    expect(await judge(read(inRun("input/task.md")), { zakiFolder: path.join(root, "MissingZaki") })).toEqual(SCOPE_REFUSED);
  });

  posixIt("judgePreparePermission approves nothing when the Zaki folder is a link into the run folder, on POSIX", async () => {
    const linked = path.join(root, "LinkedZaki");
    await symlink(run, linked);
    expect(await judge(read(inRun("input/task.md")), { zakiFolder: linked })).toEqual(SCOPE_REFUSED);
  });
});

describe("prepareDenyResponse", () => {
  it("prepareDenyResponse denies and stops the session's turn", () => {
    expect(prepareDenyResponse()).toEqual({ behavior: "deny", message: "Zaki's prepare run may only read its own folder and write markdown files in its output folder.", interrupt: true });
  });
});
