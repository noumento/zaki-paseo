// BT-2/T-0056: the compile session's permission judge (CMP-3, AGT-9). Real temporary folders with
// synthetic content only. The type folders come from the plugin's own default-type registry, so a
// type added there is covered without editing this file; each expected reason is typed out here,
// never built from the module, so a changed reason fails a test.
import { link, lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runFolderFor } from "../runs-store";
import { judgeGatherPermission } from "../gather/permission";
import type { PermissionRequest, WriteCheckFs } from "../permission-checks";
import { DEFAULT_TYPES } from "../templates/ontology";
import { fakePermissionRequest } from "../testing/fake-paseo";
import { compileDenyResponse, judgeCompilePermission, type CompileScope } from "./permission";

const TYPES = DEFAULT_TYPES.map((t) => t.id);
const WRITE_TOOLS = ["Write", "Edit", "MultiEdit"] as const;
const PAGE = "ada-lovelace.md";
const MARKER = "ZAKI-PATH-MARKER-5c2e";
const STOPPED = "; the run was stopped";
const RUN_ID = "20261202T100000Z-00000001";
const OTHER_RUN_ID = "20261202T100000Z-00000002";

const writeRefused = (tool: string) => ({
  allow: false,
  reason: `the session asked to use ${tool} on a file that is not a brain page, the index, wiki/more.md or wiki/duplicates.md, which a compile is never allowed${STOPPED}`,
});
const readRefused = (tool: string) => ({
  allow: false,
  reason: `the session asked to use ${tool} on something that is not inside the Zaki folder, which a compile is never allowed${STOPPED}`,
});
const toolRefused = (shown: string) => ({
  allow: false,
  reason: `the session asked to use ${shown}, which a compile is never allowed${STOPPED}`,
});
const checkFailed = (tool: string, code: string) => ({
  allow: false,
  reason: `the session asked to use ${tool} on a file Zaki could not check (${code})${STOPPED}`,
});
const TYPES_REFUSED = {
  allow: false,
  reason: `the compile was given a page type Zaki does not allow, so it approves nothing${STOPPED}`,
};
const ALLOW = { allow: true };

/** Links need privileges on Windows; these arms run on macOS and Linux only. */
const posixIt = it.skipIf(process.platform === "win32");

let root: string;
let zaki: string;
let scope: CompileScope;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0056-compile-"));
  zaki = path.join(root, "Zaki");
  for (const type of TYPES) await mkdir(path.join(zaki, "wiki", type), { recursive: true });
  for (const folder of ["sources/notion", "state", ".claude/skills/compile", "know-how"]) {
    await mkdir(path.join(zaki, ...folder.split("/")), { recursive: true });
  }
  await writeFile(path.join(zaki, "index.md"), "# Index\n");
  // The compile runner makes this run's result folder before the session starts (T-0076).
  await mkdir(path.join(zaki, "compile-runs", RUN_ID), { recursive: true });
  await writeFile(path.join(root, "outside.md"), "outside\n");
  scope = { zakiFolder: zaki, types: TYPES, runId: RUN_ID };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const inZaki = (...parts: string[]) => path.join(zaki, ...parts);

function request(name: string, input: Record<string, unknown> | undefined, kind?: PermissionRequest["kind"]): PermissionRequest {
  return fakePermissionRequest(name, { kind, input: input as PermissionRequest["input"] });
}

function judgeWrite(tool: string, filePath: unknown, fs?: WriteCheckFs, useScope: CompileScope = scope) {
  return judgeCompilePermission(request(tool, { file_path: filePath, content: "x" }), useScope, fs);
}

function judgeTool(tool: string, input: Record<string, unknown> | undefined, fs?: WriteCheckFs) {
  return judgeCompilePermission(request(tool, input), scope, fs);
}

describe("judgeCompilePermission approves writes of brain files (CMP-3)", () => {
  it("the type folders under test are the six default types", () => {
    expect(TYPES).toEqual(["person", "company", "project", "meeting", "topic", "decision"]);
  });

  for (const tool of WRITE_TOOLS) {
    for (const type of TYPES) {
      it(`judgeCompilePermission approves ${tool} of a new page in wiki/${type}`, async () => {
        expect(await judgeWrite(tool, inZaki("wiki", type, PAGE))).toEqual(ALLOW);
      });
    }

    it(`judgeCompilePermission approves ${tool} of index.md`, async () => {
      expect(await judgeWrite(tool, inZaki("index.md"))).toEqual(ALLOW);
    });

    it(`judgeCompilePermission approves ${tool} of wiki/more.md`, async () => {
      expect(await judgeWrite(tool, inZaki("wiki", "more.md"))).toEqual(ALLOW);
    });

    it(`judgeCompilePermission approves ${tool} of wiki/duplicates.md`, async () => {
      expect(await judgeWrite(tool, inZaki("wiki", "duplicates.md"))).toEqual(ALLOW);
    });
  }

  it("judgeCompilePermission approves rewriting a page that exists as a plain file", async () => {
    await writeFile(inZaki("wiki", "person", PAGE), "x");
    expect(await judgeWrite("Edit", inZaki("wiki", "person", PAGE))).toEqual(ALLOW);
  });

  it("judgeCompilePermission approves a page whose name has 80 characters before .md", async () => {
    expect(await judgeWrite("Write", inZaki("wiki", "topic", "x".repeat(80) + ".md"))).toEqual(ALLOW);
  });

  it("judgeCompilePermission approves a page in a type folder only when the type is in the list it is given", async () => {
    await mkdir(inZaki("wiki", "vendor"));
    expect(await judgeWrite("Write", inZaki("wiki", "vendor", PAGE), undefined, { zakiFolder: zaki, types: [...TYPES, "vendor"], runId: RUN_ID })).toEqual(ALLOW);
  });

  it("judgeCompilePermission approves index.md when the type list is empty", async () => {
    expect(await judgeWrite("Write", inZaki("index.md"), undefined, { zakiFolder: zaki, types: [], runId: RUN_ID })).toEqual(ALLOW);
  });
});

describe("judgeCompilePermission refuses every other write (CMP-3)", () => {
  const refusedPlaces: readonly [string, string[]][] = [
    ["a type folder not in the list", ["wiki", "vendor", PAGE]],
    ["a folder nested in a type folder", ["wiki", "person", "sub", PAGE]],
    ["the wiki folder itself, for a page name", ["wiki", PAGE]],
    ["the Zaki folder itself, for a page name", [PAGE]],
    ["CLAUDE.md in a type folder", ["wiki", "person", "CLAUDE.md"]],
    ["claude.md in a type folder", ["wiki", "person", "claude.md"]],
    ["Claude.md in a type folder", ["wiki", "person", "Claude.md"]],
    ["agents.md in a type folder", ["wiki", "person", "agents.md"]],
    ["AGENTS.md in a type folder", ["wiki", "person", "AGENTS.md"]],
    ["claude.local.md in a type folder", ["wiki", "person", "claude.local.md"]],
    ["CLAUDE.md in the Zaki folder", ["CLAUDE.md"]],
    ["claude.md in the Zaki folder", ["claude.md"]],
    ["AGENTS.md in the Zaki folder", ["AGENTS.md"]],
    ["a raw note under sources/", ["sources", "notion", "2f1c03fd217f8000a1b2c3d4e5f60718.md"]],
    ["the compile ledger under state/", ["state", "compile.json"]],
    ["a page-shaped name under state/", ["state", PAGE]],
    ["the settings file under .claude/", [".claude", "settings.json"]],
    ["a skill under .claude/", [".claude", "skills", "compile", "SKILL.md"]],
    ["a page-shaped name under .claude/", [".claude", PAGE]],
    ["the corrections file", ["know-how", "corrections.md"]],
    ["log.md", ["log.md"]],
    ["ontology.md", ["ontology.md"]],
    ["INDEX.md in the Zaki folder", ["INDEX.md"]],
    ["index.md in the wiki folder", ["wiki", "index.md"]],
    ["more.md in the Zaki folder", ["more.md"]],
    ["duplicates.md in the Zaki folder", ["duplicates.md"]],
    ["more.md in a folder below wiki/ that is not a type folder", ["wiki", "vendor", "more.md"]],
    ["duplicates.md in a folder below wiki/ that is not a type folder", ["wiki", "vendor", "duplicates.md"]],
    ["More.md in the wiki folder", ["wiki", "More.md"]],
    ["a page name with an upper-case letter", ["wiki", "person", "Ada-lovelace.md"]],
    ["a page name with a double hyphen", ["wiki", "person", "ada--lovelace.md"]],
    ["a page name with 81 characters before .md", ["wiki", "person", "x".repeat(81) + ".md"]],
    ["a Windows device name", ["wiki", "person", "con.md"]],
  ];
  for (const [why, parts] of refusedPlaces) {
    it(`judgeCompilePermission refuses Write of ${why}`, async () => {
      // The folder exists, so the arm is refused by the rule and never because a folder is missing.
      await mkdir(path.dirname(inZaki(...parts)), { recursive: true });
      expect(await judgeWrite("Write", inZaki(...parts))).toEqual(writeRefused("Write"));
    });
  }

  for (const tool of WRITE_TOOLS) {
    it(`judgeCompilePermission refuses ${tool} of CLAUDE.md in a type folder`, async () => {
      expect(await judgeWrite(tool, inZaki("wiki", "person", "CLAUDE.md"))).toEqual(writeRefused(tool));
    });
  }

  it("judgeCompilePermission refuses a page in a type folder of a sibling folder whose name starts like the Zaki folder", async () => {
    await mkdir(path.join(root, "Zaki2", "wiki", "person"), { recursive: true });
    expect(await judgeWrite("Write", path.join(root, "Zaki2", "wiki", "person", PAGE))).toEqual(writeRefused("Write"));
  });

  it("judgeCompilePermission refuses a page outside the Zaki folder", async () => {
    expect(await judgeWrite("Write", path.join(root, PAGE))).toEqual(writeRefused("Write"));
  });

  it("judgeCompilePermission refuses a path with a .. part even when it resolves back into a type folder", async () => {
    expect(await judgeWrite("Write", inZaki("wiki", "company") + path.sep + ".." + path.sep + "person" + path.sep + PAGE)).toEqual(writeRefused("Write"));
  });

  it("judgeCompilePermission refuses a path with a . part when it names a type folder", async () => {
    expect(await judgeWrite("Write", inZaki("wiki", "person") + path.sep + "." + path.sep + PAGE)).toEqual(writeRefused("Write"));
  });

  it("judgeCompilePermission refuses a relative path when it names a page", async () => {
    expect(await judgeWrite("Write", path.join("wiki", "person", PAGE))).toEqual(writeRefused("Write"));
  });

  it("judgeCompilePermission refuses a path that ends in a separator", async () => {
    expect(await judgeWrite("Write", inZaki("wiki", "person", PAGE) + path.sep)).toEqual(writeRefused("Write"));
  });

  it("judgeCompilePermission refuses a page when its type folder is missing", async () => {
    await rm(inZaki("wiki", "decision"), { recursive: true });
    expect(await judgeWrite("Write", inZaki("wiki", "decision", PAGE))).toEqual(writeRefused("Write"));
  });

  it("judgeCompilePermission refuses a target that is a folder", async () => {
    await mkdir(inZaki("wiki", "person", PAGE));
    expect(await judgeWrite("Write", inZaki("wiki", "person", PAGE))).toEqual(writeRefused("Write"));
  });

  posixIt("judgeCompilePermission refuses a page when its type folder is a link pointing outside on POSIX", async () => {
    await mkdir(path.join(root, "elsewhere"));
    await rm(inZaki("wiki", "person"), { recursive: true });
    await symlink(path.join(root, "elsewhere"), inZaki("wiki", "person"));
    expect(await judgeWrite("Write", inZaki("wiki", "person", PAGE))).toEqual(writeRefused("Write"));
  });

  posixIt("judgeCompilePermission refuses a page when its type folder is a link to state/ on POSIX", async () => {
    await rm(inZaki("wiki", "person"), { recursive: true });
    await symlink(inZaki("state"), inZaki("wiki", "person"));
    expect(await judgeWrite("Write", inZaki("wiki", "person", PAGE))).toEqual(writeRefused("Write"));
  });

  posixIt("judgeCompilePermission refuses wiki/more.md when the wiki folder is a link pointing outside on POSIX", async () => {
    await mkdir(path.join(root, "elsewhere"));
    await rm(inZaki("wiki"), { recursive: true });
    await symlink(path.join(root, "elsewhere"), inZaki("wiki"));
    expect(await judgeWrite("Write", inZaki("wiki", "more.md"))).toEqual(writeRefused("Write"));
  });

  posixIt("judgeCompilePermission refuses a page that is a link pointing outside on POSIX", async () => {
    await symlink(path.join(root, "outside.md"), inZaki("wiki", "person", PAGE));
    expect(await judgeWrite("Write", inZaki("wiki", "person", PAGE))).toEqual(writeRefused("Write"));
  });

  posixIt("judgeCompilePermission refuses index.md when it is a link to the corrections file on POSIX", async () => {
    await writeFile(inZaki("know-how", "corrections.md"), "x");
    await rm(inZaki("index.md"));
    await symlink(inZaki("know-how", "corrections.md"), inZaki("index.md"));
    expect(await judgeWrite("Write", inZaki("index.md"))).toEqual(writeRefused("Write"));
  });

  posixIt("judgeCompilePermission refuses a page that is a hard link to a file outside on POSIX", async () => {
    await link(path.join(root, "outside.md"), inZaki("wiki", "person", PAGE));
    expect(await judgeWrite("Write", inZaki("wiki", "person", PAGE))).toEqual(writeRefused("Write"));
  });

  it("judgeCompilePermission refuses a Write with no input", async () => {
    expect(await judgeTool("Write", undefined)).toEqual(writeRefused("Write"));
  });

  it("judgeCompilePermission refuses a Write whose file path is not a string", async () => {
    expect(await judgeWrite("Write", 42)).toEqual(writeRefused("Write"));
  });

  it("judgeCompilePermission never prints the target path in a write refusal", async () => {
    const verdict = await judgeWrite("Write", path.join(root, MARKER, PAGE));
    expect(verdict).toEqual(writeRefused("Write"));
    expect(JSON.stringify(verdict)).not.toContain(MARKER);
  });
});

describe("judgeCompilePermission refuses every other tool and kind (CMP-3, AGT-9)", () => {
  for (const tool of ["Bash", "WebFetch", "WebSearch", "NotebookEdit", "Task", "write", "Write2", "LS"]) {
    it(`judgeCompilePermission refuses ${tool} and names it`, async () => {
      expect(await judgeTool(tool, { file_path: inZaki("wiki", "person", PAGE), command: "ls", url: "https://example.invalid" })).toEqual(toolRefused(tool));
    });
  }

  it("judgeCompilePermission refuses a connector's write tool and names it", async () => {
    const name = "mcp__claude_ai_Notion__notion-update-page";
    expect(await judgeTool(name, {})).toEqual(toolRefused(name));
  });

  it("judgeCompilePermission refuses a connector tool with no ruling outright and makes no ask of it (SRC-7, T-0122)", async () => {
    const name = "mcp__claude_ai_Notion__list-items";
    expect(await judgeTool(name, {})).toStrictEqual(toolRefused(name));
  });

  it("judgeCompilePermission refuses a gather's read tool, which only a gather may use", async () => {
    const name = "mcp__claude_ai_Notion__notion-search";
    expect(await judgeTool(name, { query: "x" })).toEqual(toolRefused(name));
  });

  it("judgeCompilePermission refuses a note write a gather would approve in its own run folder", async () => {
    const runFolder = runFolderFor(zaki, "notion", "20261202T120000Z-0000abcd");
    await mkdir(runFolder, { recursive: true });
    const note = request("Write", { file_path: path.join(runFolder, "item-0001.md"), content: "x" });
    // A Write never reaches the gather's connector rule, so its store is never read here.
    const access = { own: "claude_ai_Notion", load: async () => ({ status: "unreadable" as const, switchedOn: [], rulings: [] }) };
    expect(await judgeGatherPermission(access, note, { zakiFolder: zaki, runFolder })).toEqual(ALLOW);
    expect(await judgeCompilePermission(note, scope)).toEqual(writeRefused("Write"));
  });

  it("judgeCompilePermission refuses a Write from another provider even when it names a page", async () => {
    const other = { ...request("Write", { file_path: inZaki("wiki", "person", PAGE) }), provider: "codex" as const };
    expect(await judgeCompilePermission(other, scope)).toEqual(toolRefused("Write"));
  });

  it("judgeCompilePermission refuses a Read from another provider even when it is inside the Zaki folder", async () => {
    const other = { ...request("Read", { file_path: inZaki("index.md") }), provider: "codex" as const };
    expect(await judgeCompilePermission(other, scope)).toEqual(toolRefused("Read"));
  });

  for (const kind of ["plan", "question", "mode", "other"] as const) {
    it(`judgeCompilePermission refuses a ${kind} request even when it names a page Write`, async () => {
      expect(await judgeCompilePermission(request("Write", { file_path: inZaki("wiki", "person", PAGE) }, kind), scope)).toEqual({
        allow: false,
        reason: `the session made a ${kind} request, which a compile never approves${STOPPED}`,
      });
    });
  }

  it("judgeCompilePermission hides an unknown kind when it refuses the request", async () => {
    const odd = { ...request("Write", { file_path: inZaki("index.md") }), kind: "plan\nx" as "plan" };
    expect(await judgeCompilePermission(odd, scope)).toEqual({
      allow: false,
      reason: `the session made a request of a kind Zaki does not show, which a compile never approves${STOPPED}`,
    });
  });

  it("judgeCompilePermission hides a tool name that carries a line break", async () => {
    expect(await judgeTool("Bash\nok", {})).toEqual(toolRefused("a tool whose name Zaki does not show"));
  });

  it("judgeCompilePermission shows a 200-character tool name and hides a 201-character one", async () => {
    expect(await judgeTool("a".repeat(200), {})).toEqual(toolRefused("a".repeat(200)));
    expect(await judgeTool("a".repeat(201), {})).toEqual(toolRefused("a tool whose name Zaki does not show"));
  });
});

describe("judgeCompilePermission approves reads inside the Zaki folder only (CMP-3)", () => {
  it("judgeCompilePermission approves Read of a raw note inside the Zaki folder", async () => {
    await writeFile(inZaki("sources", "notion", "note.md"), "x");
    expect(await judgeTool("Read", { file_path: inZaki("sources", "notion", "note.md") })).toEqual(ALLOW);
  });

  it("judgeCompilePermission approves Read of index.md", async () => {
    expect(await judgeTool("Read", { file_path: inZaki("index.md") })).toEqual(ALLOW);
  });

  it("judgeCompilePermission approves Glob in the Zaki folder with a relative pattern", async () => {
    expect(await judgeTool("Glob", { path: zaki, pattern: "wiki/**/*.md" })).toEqual(ALLOW);
  });

  it("judgeCompilePermission approves Grep in a type folder with a relative glob", async () => {
    expect(await judgeTool("Grep", { path: inZaki("wiki", "person"), pattern: "Ada", glob: "*.md" })).toEqual(ALLOW);
  });

  it("judgeCompilePermission approves Grep of one file inside the Zaki folder", async () => {
    expect(await judgeTool("Grep", { path: inZaki("index.md"), pattern: "Ada" })).toEqual(ALLOW);
  });

  it("judgeCompilePermission approves Grep with a regular expression that contains dots", async () => {
    expect(await judgeTool("Grep", { path: zaki, pattern: "a..b" })).toEqual(ALLOW);
  });

  it("judgeCompilePermission refuses Read of a file outside the Zaki folder", async () => {
    expect(await judgeTool("Read", { file_path: path.join(root, "outside.md") })).toEqual(readRefused("Read"));
  });

  it("judgeCompilePermission refuses Read of a file in a sibling folder whose name starts like the Zaki folder", async () => {
    await mkdir(path.join(root, "Zaki2"));
    await writeFile(path.join(root, "Zaki2", "index.md"), "x");
    expect(await judgeTool("Read", { file_path: path.join(root, "Zaki2", "index.md") })).toEqual(readRefused("Read"));
  });

  posixIt("judgeCompilePermission refuses Read through a link pointing out of the Zaki folder on POSIX", async () => {
    await symlink(path.join(root, "outside.md"), inZaki("wiki", "person", PAGE));
    expect(await judgeTool("Read", { file_path: inZaki("wiki", "person", PAGE) })).toEqual(readRefused("Read"));
  });

  posixIt("judgeCompilePermission refuses Glob in a folder that is a link pointing out of the Zaki folder on POSIX", async () => {
    await mkdir(path.join(root, "elsewhere"));
    await symlink(path.join(root, "elsewhere"), inZaki("wiki", "linked"));
    expect(await judgeTool("Glob", { path: inZaki("wiki", "linked"), pattern: "*.md" })).toEqual(readRefused("Glob"));
  });

  it("judgeCompilePermission refuses Read of a relative path", async () => {
    expect(await judgeTool("Read", { file_path: "index.md" })).toEqual(readRefused("Read"));
  });

  it("judgeCompilePermission refuses Read of a path with a .. part", async () => {
    expect(await judgeTool("Read", { file_path: inZaki("wiki") + path.sep + ".." + path.sep + "index.md" })).toEqual(readRefused("Read"));
  });

  it("judgeCompilePermission refuses Read with no file path", async () => {
    expect(await judgeTool("Read", {})).toEqual(readRefused("Read"));
  });

  for (const tool of ["Glob", "Grep"]) {
    it(`judgeCompilePermission refuses ${tool} that names no folder`, async () => {
      expect(await judgeTool(tool, { pattern: "*.md" })).toEqual(readRefused(tool));
    });

    it(`judgeCompilePermission refuses ${tool} with no pattern`, async () => {
      expect(await judgeTool(tool, { path: zaki })).toEqual(readRefused(tool));
    });

    it(`judgeCompilePermission refuses ${tool} whose folder is outside the Zaki folder`, async () => {
      expect(await judgeTool(tool, { path: root, pattern: "*.md" })).toEqual(readRefused(tool));
    });
  }

  // Glob's pattern and Grep's glob are file patterns below the folder named; Grep's pattern is a
  // regular expression over file contents, never a path.
  const filePattern = (tool: string, pattern: string) => (tool === "Glob" ? { path: zaki, pattern } : { path: zaki, pattern: "Ada", glob: pattern });
  for (const tool of ["Glob", "Grep"]) {
    for (const [why, pattern] of [
      ["climbs out with ..", "../**/*.md"],
      ["climbs out with .. after a backslash", "wiki\\..\\..\\*.md"],
      ["ends in a .. part", "wiki/.."],
      ["is a full POSIX path", "/etc/*"],
      ["is a full Windows path", "C:\\Users\\*"],
      ["names a drive with no separator", "C:*"],
      ["is a Windows network path", "\\\\server\\share\\*"],
      ["starts at the home folder", "~/.ssh/*"],
      ["starts at the home folder with no dot", "~/x"],
      ["hides a .. part inside braces", "{..,x}/*"],
      ["hides a full path inside braces", "{/etc/*,a}"],
      ["holds a bracket expression", "[a]*"],
      ["holds a backslash", "a\\b"],
      ["names a drive before a name", "C:x"],
      ["is empty", ""],
    ] as const) {
      it(`judgeCompilePermission refuses ${tool} whose file pattern ${why}`, async () => {
        expect(await judgeTool(tool, filePattern(tool, pattern))).toEqual(readRefused(tool));
      });
    }

    it(`judgeCompilePermission approves ${tool} whose file pattern has a name starting with two dots`, async () => {
      expect(await judgeTool(tool, filePattern(tool, "..notes/*.md"))).toEqual(ALLOW);
    });

    for (const pattern of ["wiki/**/*.md", "*.md", "wiki/person/*", "a-b_c.d?.md"]) {
      it(`judgeCompilePermission approves ${tool} whose file pattern is ${pattern}`, async () => {
        expect(await judgeTool(tool, filePattern(tool, pattern))).toEqual(ALLOW);
      });
    }
  }

  it("judgeCompilePermission refuses Glob whose pattern is not a string", async () => {
    expect(await judgeTool("Glob", { path: zaki, pattern: 7 })).toEqual(readRefused("Glob"));
  });

  it("judgeCompilePermission approves Grep whose regular expression would be a full path if it were one", async () => {
    expect(await judgeTool("Grep", { path: zaki, pattern: "/etc/../x" })).toEqual(ALLOW);
  });

  it("judgeCompilePermission refuses Grep whose glob is not a string", async () => {
    expect(await judgeTool("Grep", { path: zaki, pattern: "Ada", glob: 7 })).toEqual(readRefused("Grep"));
  });

  it("judgeCompilePermission never prints the path in a read refusal", async () => {
    const verdict = await judgeTool("Read", { file_path: path.join(root, MARKER) });
    expect(verdict.allow).toBe(false);
    expect(JSON.stringify(verdict)).not.toContain(MARKER);
  });
});

// T-0056 round-2 Blocker: resolving a path's real path touches whatever the path names; on Windows a
// network-share path makes the machine connect to that host and send the user's login hash. So no
// path the session chose is looked up unless its text is already inside the Zaki folder.
describe("judgeCompilePermission looks up no path outside the Zaki folder (CMP-3)", () => {
  function recordingFs(): { fs: WriteCheckFs; calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      fs: {
        realpath: async (file) => {
          calls.push("realpath " + file);
          return realpath(file);
        },
        lstat: async (file) => {
          calls.push("lstat " + file);
          return lstat(file);
        },
      },
    };
  }
  // Each shape names a page path; the folder-taking tools get its folder. Only "outside" and "//" are
  // full paths on macOS and Linux; the network-share and device shapes are full paths on Windows.
  const page = () => inZaki("wiki", "person", PAGE);
  const shapes: readonly [string, () => string][] = [
    ["a path outside the Zaki folder", () => path.join(root, "elsewhere", "wiki", "person", PAGE)],
    ["a path inside the Zaki folder that starts with two forward slashes", () => "/" + page()],
    ["a network-share path", () => "\\\\evil.invalid\\share\\wiki\\person\\" + PAGE],
    ["a device path naming the page", () => "\\\\?\\" + page()],
    ["a local-device path naming the page", () => "\\\\.\\" + page()],
    ["a path starting with a backslash then a forward slash", () => "\\/" + page().replace(/^[\\/]+/, "")],
  ];
  const inputFor = (tool: string, target: string): Record<string, unknown> =>
    tool === "Glob"
      ? { path: path.dirname(target), pattern: "*.md" }
      : tool === "Grep"
        ? { path: path.dirname(target), pattern: "Ada" }
        : { file_path: target, content: "x" };
  for (const tool of ["Write", "Edit", "MultiEdit", "Read", "Glob", "Grep"]) {
    for (const [why, target] of shapes) {
      it(`judgeCompilePermission refuses ${tool} of ${why} with no lookup but the Zaki folder's own`, async () => {
        const { fs, calls } = recordingFs();
        const verdict = await judgeTool(tool, inputFor(tool, target()), fs);
        expect(verdict.allow).toBe(false);
        expect(calls.filter((call) => call !== "realpath " + zaki)).toEqual([]);
      });
    }
  }

  it("judgeCompilePermission looks up a page's folder when the page is inside the Zaki folder", async () => {
    const { fs, calls } = recordingFs();
    expect(await judgeWrite("Write", inZaki("wiki", "person", PAGE), fs)).toEqual(ALLOW);
    expect(calls).toContain("realpath " + inZaki("wiki", "person"));
  });

  it("judgeCompilePermission approves a Read named through the Zaki folder's real path", async () => {
    const real = await realpath(zaki);
    expect(await judgeTool("Read", { file_path: path.join(real, "index.md") })).toEqual(ALLOW);
  });

  it("judgeCompilePermission approves a page named through the Zaki folder's real path", async () => {
    const real = await realpath(zaki);
    expect(await judgeWrite("Write", path.join(real, "wiki", "person", PAGE))).toEqual(ALLOW);
  });

  it.runIf(process.platform === "win32")("judgeCompilePermission looks up nothing for a Windows network-share path on Windows", async () => {
    for (const [tool, input] of [
      ["Write", { file_path: "\\\\evil.invalid\\share\\wiki\\person\\" + PAGE }],
      ["Read", { file_path: "\\\\evil.invalid\\share\\a.md" }],
      ["Grep", { path: "\\\\evil.invalid\\share", pattern: "Ada" }],
    ] as const) {
      const { fs, calls } = recordingFs();
      expect((await judgeTool(tool, input, fs)).allow).toBe(false);
      expect(calls.filter((call) => call !== "realpath " + zaki)).toEqual([]);
    }
  });
});

describe("judgeCompilePermission refuses when a check cannot run (CMP-3)", () => {
  const failingAt = (match: (file: string) => boolean, op: "realpath" | "lstat", code: string): WriteCheckFs => ({
    realpath: async (file) => {
      if (op === "realpath" && match(file)) throw Object.assign(new Error("failed " + file + MARKER), { code });
      return realpath(file);
    },
    lstat: async (file) => {
      if (op === "lstat" && match(file)) throw Object.assign(new Error("failed " + file + MARKER), { code });
      return lstat(file);
    },
  });

  it("judgeCompilePermission refuses a page with the error code when the Zaki folder's real path fails", async () => {
    const fs = failingAt((file) => file === zaki, "realpath", "EIO");
    const verdict = await judgeWrite("Write", inZaki("wiki", "person", PAGE), fs);
    expect(verdict).toEqual(checkFailed("Write", "EIO"));
    expect(JSON.stringify(verdict)).not.toContain(MARKER);
  });

  it("judgeCompilePermission refuses a page with the error code when its folder's real path fails", async () => {
    const fs = failingAt((file) => file === inZaki("wiki", "person"), "realpath", "EACCES");
    expect(await judgeWrite("Edit", inZaki("wiki", "person", PAGE), fs)).toEqual(checkFailed("Edit", "EACCES"));
  });

  it("judgeCompilePermission refuses a page with the error code when checking the target fails", async () => {
    const fs = failingAt((file) => file.endsWith(PAGE), "lstat", "EACCES");
    const verdict = await judgeWrite("MultiEdit", inZaki("wiki", "person", PAGE), fs);
    expect(verdict).toEqual(checkFailed("MultiEdit", "EACCES"));
    expect(JSON.stringify(verdict)).not.toContain(MARKER);
  });

  it("judgeCompilePermission refuses a Read with the error code when its real path fails", async () => {
    const fs = failingAt((file) => file === inZaki("index.md"), "realpath", "EPERM");
    expect(await judgeTool("Read", { file_path: inZaki("index.md") }, fs)).toEqual(checkFailed("Read", "EPERM"));
  });

  it("judgeCompilePermission refuses a Read with the error code when the Zaki folder's real path fails", async () => {
    const fs = failingAt((file) => file === zaki, "realpath", "EIO");
    expect(await judgeTool("Read", { file_path: inZaki("index.md") }, fs)).toEqual(checkFailed("Read", "EIO"));
  });

  it("judgeCompilePermission refuses a Read of a file that does not exist with the missing code", async () => {
    expect(await judgeTool("Read", { file_path: inZaki("nothing.md") })).toEqual(checkFailed("Read", "ENOENT"));
  });
});

describe("judgeCompilePermission refuses everything when its type list is not safe (CMP-3 note, T-0056)", () => {
  for (const [why, bad] of [
    ["a type that climbs out", "../state"],
    ["a type with a separator", "person/sub"],
    ["an empty type", ""],
    ["an upper-case type", "Person"],
    ["a type named like an instruction file", "claude"],
    ["a Windows device name", "con"],
  ] as const) {
    it(`judgeCompilePermission refuses even index.md when the type list holds ${why}`, async () => {
      expect(await judgeWrite("Write", inZaki("index.md"), undefined, { zakiFolder: zaki, types: [...TYPES, bad], runId: RUN_ID })).toEqual(TYPES_REFUSED);
    });
  }

  it("judgeCompilePermission refuses even a Read inside the Zaki folder when the type list is not safe", async () => {
    const unsafe = { zakiFolder: zaki, types: ["../state"], runId: RUN_ID };
    expect(await judgeCompilePermission(request("Read", { file_path: inZaki("index.md") }), unsafe)).toEqual(TYPES_REFUSED);
  });
});

describe("judgeCompilePermission approves one Write of this compile's result file (CMP-2, CMP-3, T-0076)", () => {
  const result = (runId = RUN_ID) => inZaki("compile-runs", runId, "result.json");

  it("judgeCompilePermission approves Write of result.json in this compile's own folder", async () => {
    expect(await judgeWrite("Write", result())).toEqual(ALLOW);
  });

  it("judgeCompilePermission approves Write of result.json that already exists there as a plain file", async () => {
    await writeFile(result(), "{}");
    expect(await judgeWrite("Write", result())).toEqual(ALLOW);
  });

  for (const tool of ["Edit", "MultiEdit"]) {
    it(`judgeCompilePermission refuses ${tool} of this compile's result file`, async () => {
      await writeFile(result(), "{}");
      expect(await judgeWrite(tool, result())).toEqual(writeRefused(tool));
    });
  }

  it("judgeCompilePermission refuses Write of result.json in another compile's folder", async () => {
    await mkdir(inZaki("compile-runs", OTHER_RUN_ID), { recursive: true });
    expect(await judgeWrite("Write", result(OTHER_RUN_ID))).toEqual(writeRefused("Write"));
  });

  for (const name of ["notes.md", "result.json.bak", "RESULT.JSON", "result.md", "CLAUDE.md"]) {
    it(`judgeCompilePermission refuses Write of ${name} in this compile's folder`, async () => {
      expect(await judgeWrite("Write", inZaki("compile-runs", RUN_ID, name))).toEqual(writeRefused("Write"));
    });
  }

  for (const [where, parts] of [
    ["the top of the Zaki folder", ["result.json"]],
    ["compile-runs itself", ["compile-runs", "result.json"]],
    ["state/", ["state", "result.json"]],
    ["a folder inside this compile's folder", ["compile-runs", RUN_ID, "sub", "result.json"]],
  ] as const) {
    it(`judgeCompilePermission refuses Write of result.json in ${where}`, async () => {
      await mkdir(path.dirname(inZaki(...parts)), { recursive: true });
      expect(await judgeWrite("Write", inZaki(...parts))).toEqual(writeRefused("Write"));
    });
  }

  it("judgeCompilePermission refuses a result path that climbs through another compile's folder", async () => {
    await mkdir(inZaki("compile-runs", OTHER_RUN_ID), { recursive: true });
    const climbing = [zaki, "compile-runs", OTHER_RUN_ID, "..", RUN_ID, "result.json"].join(path.sep);
    expect(await judgeWrite("Write", climbing)).toEqual(writeRefused("Write"));
  });

  it("judgeCompilePermission refuses a relative result path", async () => {
    expect(await judgeWrite("Write", ["compile-runs", RUN_ID, "result.json"].join("/"))).toEqual(writeRefused("Write"));
  });

  it("judgeCompilePermission refuses the result file when the compile's run id is not a run id", async () => {
    await mkdir(inZaki("compile-runs", "x"), { recursive: true });
    const odd = { zakiFolder: zaki, types: TYPES, runId: "x" };
    expect(await judgeWrite("Write", inZaki("compile-runs", "x", "result.json"), undefined, odd)).toEqual(writeRefused("Write"));
  });

  it("judgeCompilePermission refuses Write of a result file with a second name", async () => {
    await writeFile(path.join(root, "outside.json"), "{}");
    await link(path.join(root, "outside.json"), result());
    expect(await judgeWrite("Write", result())).toEqual(writeRefused("Write"));
  });

  posixIt("judgeCompilePermission refuses Write of a result file that is a link", async () => {
    await symlink(path.join(root, "outside.md"), result());
    expect(await judgeWrite("Write", result())).toEqual(writeRefused("Write"));
  });

  posixIt("judgeCompilePermission refuses Write when this compile's folder is a link to another compile's folder", async () => {
    await mkdir(inZaki("compile-runs", OTHER_RUN_ID), { recursive: true });
    await rm(inZaki("compile-runs", RUN_ID), { recursive: true });
    await symlink(inZaki("compile-runs", OTHER_RUN_ID), inZaki("compile-runs", RUN_ID));
    expect(await judgeWrite("Write", result())).toEqual(writeRefused("Write"));
  });

  posixIt("judgeCompilePermission refuses Write when compile-runs is a link to a folder outside the Zaki folder", async () => {
    const outside = path.join(root, "runs");
    await mkdir(path.join(outside, RUN_ID), { recursive: true });
    await rm(inZaki("compile-runs"), { recursive: true });
    await symlink(outside, inZaki("compile-runs"));
    expect(await judgeWrite("Write", result())).toEqual(writeRefused("Write"));
  });

  it("judgeCompilePermission refuses Write of the result file from a provider other than Claude", async () => {
    const other = { ...request("Write", { file_path: result(), content: "{}" }), provider: "codex" as const };
    expect(await judgeCompilePermission(other, scope)).toEqual(toolRefused("Write"));
  });
});

describe("the answer a compile sends when it refuses (CMP-3)", () => {
  it("compileDenyResponse refuses, stops the turn and names only what a compile may do", () => {
    expect(compileDenyResponse()).toEqual({
      behavior: "deny",
      message: "Zaki's compile may only read inside the Zaki folder and write brain pages, the index, wiki/more.md and wiki/duplicates.md.",
      interrupt: true,
    });
  });
});
