// BT-1/T-0040, rewritten by BT-5b/T-0122: the gather's permission predicate for tool requests (SRC-7, SRC-8,
// SRC-10). The registry's read tools are replaced by his rulings in the store, read afresh at each decision.
// The view's rulings DISAGREE across the gather's own connector and another switched-on one, so a test fails
// if the rule WIDENS (approves another connector's tool, a never tool, a changing tool, a non-tool kind) or
// NARROWS (refuses an allowed tool of its own connector).
import { link, lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GATHER_STATUS_FILE } from "../../shared/gather-status";
import { GATHER_ITEM_CAP, isValidNoteFileName } from "../../shared/gather";
import { runFolderFor } from "../runs-store";
import type { ConnectorAccess } from "../connectors/judge";
import { SOFT_LIMIT_REASON, TOOL_NOT_ALLOWED_MESSAGE, TOOL_SOFT_REASON, WAITING_FOR_ANSWER_REASON } from "../connectors/judge";
import { readFound } from "../connectors/find";
import { loadConnectors, type ConnectorsView } from "../connectors/store";
import { retryDenyResponse } from "../permission-checks";
import { fakePermissionRequest } from "../testing/fake-paseo";
import {
  allowResponse,
  denyResponse,
  judgeGatherPermission,
  editRefusedReason,
  editTarget,
  READ_LIMIT_REASON,
  READ_NOT_ALLOWED_MESSAGE,
  READ_SOFT_REASON,
  gatherJudge,
  judgePermission,
  NEAR_MISS_MESSAGE,
  NEAR_MISS_REASON,
  OVER_CAP_MESSAGE,
  OVER_CAP_REASON,
  SOFT_REFUSALS_PER_RUN,
  WRITE_REFUSED_REASON,
  writeTarget,
  type RunScope,
  type WriteCheckFs,
} from "./permission";

const SOURCE_ID = "notion";
const OWN = "claude_ai_Notion";
const OTHER = "claude_ai_Beta";
const AT = "2026-12-06T12:00:00.000Z";
const SEARCH_TOOL = "notion-search";
const SEARCH = `mcp__${OWN}__${SEARCH_TOOL}`;
const FETCH = `mcp__${OWN}__notion-fetch`;
const NEVER = `mcp__${OWN}__read-items`;
const UNRULED = `mcp__${OWN}__list-items`;
const OTHER_ALLOWED = `mcp__${OTHER}__list-things`;
const VIEW: ConnectorsView = {
  status: "valid",
  switchedOn: [OWN, OTHER],
  rulings: [
    { tool: SEARCH, answer: "allow", at: AT },
    { tool: FETCH, answer: "allow", at: AT },
    { tool: NEVER, answer: "never", at: AT },
    { tool: OTHER_ALLOWED, answer: "allow", at: AT },
  ],
};
const ACCESS: ConnectorAccess = { own: OWN, load: async () => VIEW };

function judge(name: string, options: Parameters<typeof fakePermissionRequest>[1] = {}) {
  return judgePermission(ACCESS, fakePermissionRequest(name, options));
}

const TOOL_SOFT = { allow: false, reason: TOOL_SOFT_REASON, retry: TOOL_NOT_ALLOWED_MESSAGE };

describe("judgePermission approves the tools he allowed for the gather's own connector (SRC-7)", () => {
  it("judgePermission approves the search tool when its ruling is allow", async () => {
    expect(await judge(SEARCH)).toEqual({ allow: true });
  });

  it("judgePermission approves the fetch tool when its ruling is allow", async () => {
    expect(await judge(FETCH)).toEqual({ allow: true });
  });

  it("judgePermission reads the store at every decision, so a ruling changed between two requests applies to the second", async () => {
    let view: ConnectorsView = VIEW;
    const access: ConnectorAccess = { own: OWN, load: async () => view };
    const first = await judgePermission(access, fakePermissionRequest(SEARCH));
    view = { ...VIEW, rulings: VIEW.rulings.filter((ruling) => ruling.tool !== SEARCH) };
    const second = await judgePermission(access, fakePermissionRequest(SEARCH));
    expect([first.allow, second]).toEqual([true, { allow: false, reason: WAITING_FOR_ANSWER_REASON, ask: { tool: SEARCH, description: null } }]);
  });
});

// BT-5b/T-0123 (SRC-1, SRC-7): what "Find my connectors" found (state/connectors-found.json) never approves a tool:
// the judge reads only his switches and rulings. Each verdict with the found file equals the verdict without it.
describe("judgePermission ignores what Find my connectors found (SRC-7)", () => {
  let zaki = "";
  beforeEach(async () => {
    zaki = await realpath(await mkdtemp(path.join(os.tmpdir(), "zaki-t0123-found-")));
    await mkdir(path.join(zaki, "state"), { recursive: true });
    await writeFile(path.join(zaki, "state", "connectors.json"), JSON.stringify({ schema: 1, switchedOn: [OWN], rulings: [] }));
  });
  afterEach(async () => {
    await rm(zaki, { recursive: true, force: true });
  });

  it("judgePermission gives the same verdicts, none an approval, whether or not the find result lists the connectors", async () => {
    const access: ConnectorAccess = { own: OWN, load: () => loadConnectors(zaki, ["notion"]) };
    const tools = [UNRULED, `mcp__claude_ai_Gamma__list-items`, OTHER_ALLOWED];
    const before = await Promise.all(tools.map((tool) => judgePermission(access, fakePermissionRequest(tool))));
    const found = { schema: 1, foundAt: "2026-12-06T12:00:00.000Z", servers: [OWN, OTHER, "claude_ai_Gamma"] };
    await writeFile(path.join(zaki, "state", "connectors-found.json"), JSON.stringify(found));
    const after = await Promise.all(tools.map((tool) => judgePermission(access, fakePermissionRequest(tool))));
    // Positive control: the plugin's own reader takes the file as a valid find result.
    const read = await readFound(zaki);
    expect([read.status, read.servers.map((entry) => entry.server), after, after.map((verdict) => verdict.allow)]).toEqual([
      "valid",
      [OWN, OTHER, "claude_ai_Gamma"],
      before,
      [false, false, false],
    ]);
  });
});

describe("judgePermission makes a tool with no ruling an ask (SRC-8)", () => {
  it("judgePermission asks about its own connector's tool when it has no ruling", async () => {
    expect(await judge(UNRULED)).toEqual({ allow: false, reason: WAITING_FOR_ANSWER_REASON, ask: { tool: UNRULED, description: null } });
  });
});

describe("judgePermission refuses a decided tool softly (SRC-10)", () => {
  it("judgePermission refuses softly a tool ruled never", async () => {
    expect(await judge(NEVER)).toEqual(TOOL_SOFT);
  });

  it("judgePermission refuses softly a changing tool with no ruling", async () => {
    expect(await judge(`mcp__${OWN}__notion-update-page`)).toEqual(TOOL_SOFT);
  });

  it("judgePermission refuses softly another switched-on connector's allowed tool", async () => {
    expect(await judge(OTHER_ALLOWED)).toEqual(TOOL_SOFT);
  });
});

describe("judgePermission refuses every other request and stops the run (SRC-7, SRC-10)", () => {
  it("judgePermission refuses an allowed tool's short name on another server and names it", async () => {
    const name = "mcp__other_server__" + SEARCH_TOOL;
    expect(await judge(name)).toEqual({
      allow: false,
      reason: `the session asked to use ${name}, which a gather is never allowed; the run was stopped`,
    });
  });

  it("judgePermission refuses an allowed tool's bare name when it lacks the server prefix", async () => {
    expect((await judge(SEARCH_TOOL)).allow).toBe(false);
  });

  it("judgePermission refuses a near-miss of an allowed name when a character is added", async () => {
    expect(await judge(SEARCH + "2")).toEqual({ allow: false, reason: WAITING_FOR_ANSWER_REASON, ask: { tool: SEARCH + "2", description: null } });
  });

  it("judgePermission refuses a near-miss of an allowed name when its case differs", async () => {
    expect(await judge(SEARCH.toUpperCase())).not.toHaveProperty("retry");
    expect((await judge(SEARCH.toUpperCase())).allow).toBe(false);
  });

  it("judgePermission refuses an allowed name when a prefix is added before it", async () => {
    expect(await judge("x" + FETCH)).toEqual({
      allow: false,
      reason: `the session asked to use ${"x" + FETCH}, which a gather is never allowed; the run was stopped`,
    });
  });

  it("judgePermission refuses the shell when Bash is asked for", async () => {
    expect(await judge("Bash")).toEqual({
      allow: false,
      reason: "the session asked to use Bash, which a gather is never allowed; the run was stopped",
    });
  });

  it("judgePermission refuses a file edit when Edit is asked for", async () => {
    expect((await judge("Edit")).allow).toBe(false);
  });

  it("judgePermission refuses a switched-off connector's tool even when its ruling is allow", async () => {
    const access: ConnectorAccess = { own: OWN, load: async () => ({ ...VIEW, switchedOn: [OTHER] }) };
    expect(await judgePermission(access, fakePermissionRequest(SEARCH))).toEqual({
      allow: false,
      reason: `the session asked to use ${SEARCH}, which a gather is never allowed; the run was stopped`,
    });
  });

  it("judgePermission refuses an allowed tool when the store cannot be read", async () => {
    const access: ConnectorAccess = { own: OWN, load: async () => ({ status: "unreadable", switchedOn: [], rulings: [] }) };
    expect(await judgePermission(access, fakePermissionRequest(SEARCH))).toEqual({
      allow: false,
      reason: `the session asked to use ${SEARCH}, which a gather is never allowed; the run was stopped`,
    });
  });

  for (const kind of ["plan", "question", "mode", "other"] as const) {
    it(`judgePermission refuses a ${kind} request even when it carries an allowed tool's name`, async () => {
      expect(await judge(SEARCH, { kind })).toEqual({
        allow: false,
        reason: `the session made a ${kind} request, which a gather never approves; the run was stopped`,
      });
    });
  }

  it("judgePermission refuses an allowed tool's name when the request comes from another provider", async () => {
    const request = { ...fakePermissionRequest(SEARCH), provider: "codex" as const };
    expect(await judgePermission(ACCESS, request)).toEqual({
      allow: false,
      reason: `the session asked to use ${SEARCH}, which a gather is never allowed; the run was stopped`,
    });
  });
});

describe("judgePermission shows only a plain tool name in its reason", () => {
  it("judgePermission hides a tool name that carries a line break when it refuses it", async () => {
    expect(await judge("Bash\nok")).toEqual({
      allow: false,
      reason: "the session asked to use a tool whose name Zaki does not show, which a gather is never allowed; the run was stopped",
    });
  });

  it("judgePermission hides a tool name longer than 200 characters when it refuses it", async () => {
    const verdict = await judge("a".repeat(201));
    expect(!verdict.allow && verdict.reason).toContain("a tool whose name Zaki does not show");
  });

  it("judgePermission shows a 200-character tool name when it refuses it", async () => {
    const name = "a".repeat(200);
    const verdict = await judge(name);
    expect(!verdict.allow && verdict.reason).toContain(name);
  });

  it("judgePermission hides an unknown kind when it refuses the request", async () => {
    const request = { ...fakePermissionRequest(SEARCH), kind: "plan\nx" as "plan" };
    expect(await judgePermission(ACCESS, request)).toEqual({
      allow: false,
      reason: "the session made a request of a kind Zaki does not show, which a gather never approves; the run was stopped",
    });
  });
});

describe("the answers a gather sends (GTH-5, SRC-7)", () => {
  it("allowResponse is a one-time allow that carries no permission update or changed input", () => {
    expect(allowResponse()).toStrictEqual({ behavior: "allow" });
  });

  it("denyResponse refuses, stops the turn and names no connector", () => {
    expect(denyResponse()).toEqual({
      behavior: "deny",
      message: "Zaki's gather may use only the connector tools you allowed for it and write its notes and status file directly in its own run folder.",
      interrupt: true,
    });
  });
});

// ---------------------------------------------------------------------------------------------
// BT-1/T-0042: a gather session's own writes (GTH-5). Claude Code ignores project allow rules in a
// folder it has never trusted, so the plugin approves a Write itself, only for a note or the status
// file directly inside this run's own folder by real path. Real temporary folders, synthetic only.

const RUN_ID = "20261202T120000Z-0000abcd";
const OTHER_RUN_ID = "20261202T120000Z-0000abce";
const NOTE = "item-0001.md";
/** A note name in the Notion page-id shape notes had before BT-5b/T-0123 (GTH-16): now refused. */
const PAGE_ID_NOTE = "2f1c03fd-217f-8000-a1b2-c3d4e5f60718.md";
const MARKER = "ZAKI-PATH-MARKER-7f3a";

let root: string;
let zaki: string;
let runFolder: string;
let scope: RunScope;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0042-write-"));
  zaki = path.join(root, "Zaki");
  runFolder = runFolderFor(zaki, SOURCE_ID, RUN_ID);
  await mkdir(runFolder, { recursive: true });
  await mkdir(runFolderFor(zaki, SOURCE_ID, OTHER_RUN_ID));
  scope = { zakiFolder: zaki, runFolder };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function write(filePath: unknown, options: { name?: string; kind?: NonNullable<Parameters<typeof fakePermissionRequest>[1]>["kind"] } = {}) {
  return fakePermissionRequest(options.name ?? "Write", {
    kind: options.kind,
    input: { file_path: filePath, content: "---\nsource: notion\n---\n" },
  });
}

function judgeWrite(filePath: unknown, options: Parameters<typeof write>[1] = {}, fs?: WriteCheckFs) {
  return judgeGatherPermission(ACCESS, write(filePath, options), scope, fs);
}

const REFUSED = { allow: false, reason: WRITE_REFUSED_REASON };
/** Links need privileges on Windows; these arms run on macOS and Linux only. */
const posixIt = it.skipIf(process.platform === "win32");

describe("judgeGatherPermission approves a gather's own writes (GTH-5, T-0042)", () => {
  it("judgeGatherPermission approves a note directly inside the run folder when the file is new", async () => {
    expect(await judgeWrite(path.join(runFolder, NOTE))).toEqual({ allow: true });
  });

  it("judgeGatherPermission approves the status file directly inside the run folder when the file is new", async () => {
    expect(await judgeWrite(path.join(runFolder, GATHER_STATUS_FILE))).toEqual({ allow: true });
  });

  it("judgeGatherPermission approves rewriting a note when it already exists as a plain file", async () => {
    await writeFile(path.join(runFolder, NOTE), "old");
    expect(await judgeWrite(path.join(runFolder, NOTE))).toEqual({ allow: true });
  });

  // Behaviour change under the Human's ruling (2026-12-02, T-0056): a note named through an alias of
  // the Zaki folder other than the setting's own text or its real path is refused, because only a
  // lookup of the session's path could resolve the alias, and no such lookup is made.
  posixIt("judgeGatherPermission refuses a note named through a link to the Zaki folder, which only a lookup could resolve, on POSIX", async () => {
    await symlink(zaki, path.join(root, "alias"));
    const viaAlias = path.join(root, "alias", "sources", SOURCE_ID, RUN_ID, NOTE);
    const calls: string[] = [];
    const recording: WriteCheckFs = {
      realpath: async (file) => {
        calls.push("realpath " + file);
        return realpath(file);
      },
      lstat: async (file) => {
        calls.push("lstat " + file);
        return lstat(file);
      },
    };
    expect(await judgeWrite(viaAlias, {}, recording)).toEqual(REFUSED);
    expect(calls.filter((call) => call.includes(path.join(root, "alias")))).toEqual([]);
  });

  posixIt("judgeGatherPermission approves a note named through the setting's own text and through its real path when the setting is a link on POSIX", async () => {
    // The user chose a linked folder (a synced drive, say) as the Zaki folder setting.
    const linked = path.join(root, "linked-setting");
    await symlink(zaki, linked);
    const linkedScope: RunScope = { zakiFolder: linked, runFolder: runFolderFor(linked, SOURCE_ID, RUN_ID) };
    const viaSetting = path.join(linkedScope.runFolder, NOTE);
    const viaReal = path.join(await realpath(runFolder), NOTE);
    expect(await judgeGatherPermission(ACCESS, write(viaSetting), linkedScope)).toEqual({ allow: true });
    expect(await judgeGatherPermission(ACCESS, write(viaReal), linkedScope)).toEqual({ allow: true });
  });

  it("judgeGatherPermission still sends the source's read tools to the T-0040 rule", async () => {
    const request = fakePermissionRequest(SEARCH);
    expect(await judgeGatherPermission(ACCESS, request, scope)).toEqual({ allow: true });
  });
});

describe("judgeGatherPermission refuses every other write (GTH-5, T-0042)", () => {
  it("judgeGatherPermission refuses a path with .. even when it resolves back into the run folder", async () => {
    const target = runFolder + path.sep + ".." + path.sep + RUN_ID + path.sep + NOTE;
    expect(await judgeWrite(target)).toEqual(REFUSED);
  });

  it("judgeGatherPermission refuses a path with a . part when it names the run folder", async () => {
    expect(await judgeWrite(runFolder + path.sep + "." + path.sep + NOTE)).toEqual(REFUSED);
  });

  it("judgeGatherPermission refuses a note in a sibling run folder", async () => {
    expect(await judgeWrite(path.join(runFolderFor(zaki, SOURCE_ID, OTHER_RUN_ID), NOTE))).toEqual(REFUSED);
  });

  it("judgeGatherPermission refuses a note in the source folder itself", async () => {
    expect(await judgeWrite(path.join(zaki, "sources", SOURCE_ID, NOTE))).toEqual(REFUSED);
  });

  it("judgeGatherPermission refuses a note in the Zaki folder itself", async () => {
    expect(await judgeWrite(path.join(zaki, NOTE))).toEqual(REFUSED);
  });

  it("judgeGatherPermission refuses a note in an existing subfolder of the run folder", async () => {
    await mkdir(path.join(runFolder, "sub"));
    expect(await judgeWrite(path.join(runFolder, "sub", NOTE))).toEqual(REFUSED);
  });

  it("judgeGatherPermission refuses a note in a missing subfolder of the run folder", async () => {
    expect(await judgeWrite(path.join(runFolder, "missing", NOTE))).toEqual(REFUSED);
  });

  it("judgeGatherPermission refuses the status file in a subfolder of the run folder", async () => {
    await mkdir(path.join(runFolder, "sub"));
    expect(await judgeWrite(path.join(runFolder, "sub", GATHER_STATUS_FILE))).toEqual(REFUSED);
  });

  it("judgeGatherPermission refuses a relative path when it names a note", async () => {
    expect(await judgeWrite(path.join("sources", SOURCE_ID, RUN_ID, NOTE))).toEqual(REFUSED);
  });

  for (const name of ["a note.md", "note.txt", "NOTE.MD", "note.md.bak", "CON.md", "-note.md", "note_1.md", "note.md ", ".md", "status.JSON", "status.json.md", "notes.json", "status.json.txt"]) {
    it(`judgeGatherPermission refuses the file name ${JSON.stringify(name.length > 40 ? name.slice(0, 12) + "…" : name)} in the run folder`, async () => {
      expect(await judgeWrite(path.join(runFolder, name))).toEqual(REFUSED);
    });
  }

  // GTH-16 (BT-5b/T-0123): a note is approved only as item-, four digits from 0001 to the cap (60), .md, so a
  // file Claude Code reads as instructions (CLAUDE.md, AGENTS.md) is never approved.
  for (const name of ["item-0001.md", "item-0042.md", "item-0060.md"]) {
    it(`judgeGatherPermission approves the note name ${name} in the run folder`, async () => {
      expect(await judgeWrite(path.join(runFolder, name))).toEqual({ allow: true });
    });
  }

  it("every note name the write rule approves, from item-0001.md to item-0060.md, also passes the shared note-name rule", () => {
    const names = Array.from({ length: GATHER_ITEM_CAP }, (_, index) => "item-" + String(index + 1).padStart(4, "0") + ".md");
    expect(names.map((name) => [writeTarget(write("/z/" + name), path.posix) !== null, isValidNoteFileName(name)])).toEqual(names.map(() => [true, true]));
  });

  it("GATHER_ITEM_CAP is 60", () => {
    expect(GATHER_ITEM_CAP).toBe(60);
  });

  for (const name of [
    "CLAUDE.md",
    "claude.md",
    "AGENTS.md",
    PAGE_ID_NOTE,
    "2f1c03fd217f8000a1b2c3d4e5f60718.md",
    "item-0001.MD",
    "item-0001.md.bak",
    "item-0001.mdx",
    "item-0001.md:stream",
    "xitem-0001.md",
    "item0001.md",
    "item_0001.md",
    "items-0001.md",
  ]) {
    it(`judgeGatherPermission refuses the name ${name} that is not a note name in the run folder`, async () => {
      expect(await judgeWrite(path.join(runFolder, name))).toEqual(REFUSED);
    });
  }

  posixIt("judgeGatherPermission refuses a note that is a link pointing outside the run folder on POSIX", async () => {
    const outside = path.join(root, "outside.md");
    await writeFile(outside, "x");
    await symlink(outside, path.join(runFolder, NOTE));
    expect(await judgeWrite(path.join(runFolder, NOTE))).toEqual(REFUSED);
  });

  posixIt("judgeGatherPermission refuses a note whose name is a dangling link on POSIX", async () => {
    await symlink(path.join(root, "not-yet.md"), path.join(runFolder, NOTE));
    expect(await judgeWrite(path.join(runFolder, NOTE))).toEqual(REFUSED);
  });

  posixIt("judgeGatherPermission refuses a note that is a hard link to a file outside on POSIX", async () => {
    const outside = path.join(root, "outside.md");
    await writeFile(outside, "x");
    await link(outside, path.join(runFolder, NOTE));
    expect(await judgeWrite(path.join(runFolder, NOTE))).toEqual(REFUSED);
  });

  it("judgeGatherPermission refuses a note when the run folder is a plain file", async () => {
    await rm(runFolder, { recursive: true });
    await writeFile(runFolder, "x");
    expect(await judgeWrite(path.join(runFolder, NOTE))).toEqual(REFUSED);
  });

  it("judgeGatherPermission refuses a target that is a folder", async () => {
    await mkdir(path.join(runFolder, NOTE));
    expect(await judgeWrite(path.join(runFolder, NOTE))).toEqual(REFUSED);
  });

  posixIt("judgeGatherPermission refuses a note when the run folder is a link pointing outside on POSIX", async () => {
    const elsewhere = path.join(root, "elsewhere");
    await mkdir(elsewhere);
    await rm(runFolder, { recursive: true });
    await symlink(elsewhere, runFolder);
    expect(await judgeWrite(path.join(runFolder, NOTE))).toEqual(REFUSED);
  });

  posixIt("judgeGatherPermission refuses a note when the run folder is a link to another folder inside the Zaki folder on POSIX", async () => {
    const wiki = path.join(zaki, "wiki");
    await mkdir(wiki);
    await rm(runFolder, { recursive: true });
    await symlink(wiki, runFolder);
    expect(await judgeWrite(path.join(runFolder, NOTE))).toEqual(REFUSED);
  });

  posixIt("judgeGatherPermission refuses a note when the source folder is a link pointing outside on POSIX", async () => {
    const elsewhere = path.join(root, "elsewhere");
    await mkdir(path.join(elsewhere, RUN_ID), { recursive: true });
    await rm(path.join(zaki, "sources", SOURCE_ID), { recursive: true });
    await symlink(elsewhere, path.join(zaki, "sources", SOURCE_ID));
    expect(await judgeWrite(path.join(runFolder, NOTE))).toEqual(REFUSED);
  });

  it("judgeGatherPermission refuses with the error code when the run folder is missing", async () => {
    await rm(runFolder, { recursive: true });
    expect(await judgeWrite(path.join(runFolder, NOTE))).toEqual({
      allow: false,
      reason: "the session asked to write a file Zaki could not check (ENOENT); the run was stopped",
    });
  });

  it("judgeGatherPermission refuses with the error code when the file system fails while checking the target", async () => {
    const failing: WriteCheckFs = {
      realpath: (file) => realpath(file),
      lstat: async (file) => {
        if (file.endsWith(NOTE)) throw Object.assign(new Error("denied " + file), { code: "EACCES" });
        return lstat(file);
      },
    };
    expect(await judgeWrite(path.join(runFolder, NOTE), {}, failing)).toEqual({
      allow: false,
      reason: "the session asked to write a file Zaki could not check (EACCES); the run was stopped",
    });
  });

  // Edit and MultiEdit have their own rule since T-0071 (below); every other near-name stays refused.
  for (const name of ["NotebookEdit", "write", "Write2", "edit", "multiEdit", "Edit2"]) {
    it(`judgeGatherPermission refuses ${name} even when its path is a note inside the run folder`, async () => {
      const verdict = await judgeWrite(path.join(runFolder, NOTE), { name });
      expect(verdict).toEqual({ allow: false, reason: `the session asked to use ${name}, which a gather is never allowed; the run was stopped` });
    });
  }

  it("judgeGatherPermission refuses a Write from another provider even when its path is a note inside the run folder", async () => {
    const request = { ...write(path.join(runFolder, NOTE)), provider: "codex" as const };
    expect((await judgeGatherPermission(ACCESS, request, scope)).allow).toBe(false);
  });

  it("judgeGatherPermission refuses a Write that is a plan request", async () => {
    expect((await judgeWrite(path.join(runFolder, NOTE), { kind: "plan" })).allow).toBe(false);
  });

  it("judgeGatherPermission refuses a Write with no input", async () => {
    expect(await judgeGatherPermission(ACCESS, fakePermissionRequest("Write"), scope)).toEqual(REFUSED);
  });

  it("judgeGatherPermission refuses a Write whose file path is not a string", async () => {
    expect(await judgeWrite(42)).toEqual(REFUSED);
  });

  it("judgeGatherPermission never prints the target path in its reason", async () => {
    const verdict = await judgeWrite(path.join(root, MARKER, NOTE));
    expect(verdict).toEqual(REFUSED);
    expect(JSON.stringify(verdict)).not.toContain(MARKER);
  });

  it("judgeGatherPermission never prints the path when the file system error message carries it", async () => {
    const failing: WriteCheckFs = {
      realpath: async (file) => {
        throw Object.assign(new Error("failed " + file + MARKER), { code: "EIO" });
      },
      lstat: (file) => lstat(file),
    };
    const verdict = await judgeWrite(path.join(runFolder, NOTE), {}, failing);
    expect(verdict.allow).toBe(false);
    expect(JSON.stringify(verdict)).not.toContain(MARKER);
  });
});

describe("writeTarget judges the shape of a Write on both path styles (GTH-5, T-0042)", () => {
  const win = "C:\\Users\\u\\Zaki\\sources\\notion\\" + RUN_ID + "\\";

  it("writeTarget returns the file path of a Windows-style note path when the path is full", () => {
    expect(writeTarget(write(win + NOTE), path.win32)).toBe(win + NOTE);
  });

  it("writeTarget returns the file path of a Windows path written with forward slashes", () => {
    const forward = win.replace(/\\/g, "/") + NOTE;
    expect(writeTarget(write(forward), path.win32)).toBe(forward);
  });

  it("writeTarget refuses a Windows path with a .. part when either separator is used", () => {
    expect([
      writeTarget(write(win + "..\\" + RUN_ID + "\\" + NOTE), path.win32),
      writeTarget(write(win + "../" + RUN_ID + "/" + NOTE), path.win32),
    ]).toEqual([null, null]);
  });

  it("writeTarget refuses a POSIX path that is relative when it names a note", () => {
    expect(writeTarget(write("sources/notion/" + RUN_ID + "/" + NOTE), path.posix)).toBeNull();
  });

  it("writeTarget returns the status file's full POSIX path", () => {
    expect(writeTarget(write("/z/" + RUN_ID + "/" + GATHER_STATUS_FILE), path.posix)).toBe("/z/" + RUN_ID + "/" + GATHER_STATUS_FILE);
  });

  it("writeTarget refuses a Windows path that is rooted but names no drive, with either separator", () => {
    expect([
      writeTarget(write("\\Z\\sources\\notion\\" + RUN_ID + "\\" + NOTE), path.win32),
      writeTarget(write("/c/Users/u/Zaki/sources/notion/" + RUN_ID + "/" + NOTE), path.win32),
    ]).toEqual([null, null]);
  });

  it("writeTarget returns a Windows network path when it names its share", () => {
    const share = "\\\\server\\share\\Zaki\\sources\\notion\\" + RUN_ID + "\\" + NOTE;
    expect(writeTarget(write(share), path.win32)).toBe(share);
  });

  it("writeTarget refuses a path that ends in a separator after a note name", () => {
    expect([writeTarget(write("/z/" + RUN_ID + "/" + NOTE + "/"), path.posix), writeTarget(write(win + NOTE + "\\"), path.win32)]).toEqual([null, null]);
  });

  it("writeTarget refuses a Windows path that is relative to a drive", () => {
    expect(writeTarget(write("C:sources\\" + NOTE), path.win32)).toBeNull();
  });

  it("writeTarget refuses a POSIX path whose name carries a backslash", () => {
    expect(writeTarget(write("/z/" + RUN_ID + "/a\\b.md"), path.posix)).toBeNull();
  });
});

// BT-2/T-0056 (round-2 Blocker, the Human's ruling "Fix in T-0056"): resolving a path touches what it
// names, and on Windows a network-share path makes the machine connect to that host and send the
// user's login. So the gather judge looks up no path the session chose until its text is inside the
// run folder; only the plugin's own folders are looked up before that.
describe("judgeGatherPermission looks up no path outside the run folder (GTH-5, T-0056)", () => {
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
  /** The lookups the judge makes of folders the plugin chose, never of the session's path. */
  const pluginOwn = () => ["realpath " + zaki, "lstat " + runFolder, "realpath " + runFolder];
  const note = () => path.join(runFolder, NOTE);
  const shapes: readonly [string, () => string][] = [
    ["a path outside the Zaki folder", () => path.join(root, "elsewhere", NOTE)],
    ["a note in a sibling run folder", () => path.join(runFolderFor(zaki, SOURCE_ID, OTHER_RUN_ID), NOTE)],
    ["a note in the run folder named with two leading forward slashes", () => "/" + note()],
    ["a network-share path", () => "\\\\evil.invalid\\share\\" + NOTE],
    ["a device path naming the note", () => "\\\\?\\" + note()],
    ["a local-device path naming the note", () => "\\\\.\\" + note()],
  ];
  for (const tool of ["Write", "Edit", "MultiEdit"]) {
    for (const [why, target] of shapes) {
      it(`judgeGatherPermission refuses ${tool} of ${why} with no lookup of that path`, async () => {
        const { fs, calls } = recordingFs();
        const verdict = await judgeWrite(target(), { name: tool }, fs);
        // Pinned by equality (T-0071): before Edit and MultiEdit had a rule, they were refused before
        // any lookup by name, so a bare "refused" could not fail for them.
        expect(verdict).toEqual(tool === "Write" ? REFUSED : { allow: false, reason: editRefusedReason(tool) });
        expect(calls.filter((call) => !pluginOwn().includes(call))).toEqual([]);
      });
    }
  }

  it("judgeGatherPermission approves a note in the run folder and looks up its folder and the note itself", async () => {
    const { fs, calls } = recordingFs();
    expect(await judgeWrite(note(), {}, fs)).toEqual({ allow: true });
    expect(calls.filter((call) => !pluginOwn().includes(call))).toEqual(["lstat " + note()]);
    expect(calls).toContain("realpath " + runFolder);
  });

  it("judgeGatherPermission approves a note named through the run folder's real path", async () => {
    const realRun = await realpath(runFolder);
    expect(await judgeWrite(path.join(realRun, NOTE))).toEqual({ allow: true });
  });

  for (const tool of ["Write", "Edit", "MultiEdit"]) {
    it.runIf(process.platform === "win32")(`judgeGatherPermission looks up nothing for a Windows network-share note named by ${tool} on Windows`, async () => {
      const { fs, calls } = recordingFs();
      expect((await judgeWrite("\\\\evil.invalid\\share\\Zaki\\" + NOTE, { name: tool }, fs)).allow).toBe(false);
      expect(calls.filter((call) => !pluginOwn().includes(call))).toEqual([]);
    });
  }

  for (const tool of ["Edit", "MultiEdit"]) {
    it(`judgeGatherPermission approves ${tool} of an existing note and looks up only its folder and the note itself`, async () => {
      await writeFile(note(), "old");
      const { fs, calls } = recordingFs();
      expect(await judgeWrite(note(), { name: tool }, fs)).toEqual({ allow: true });
      expect(calls.filter((call) => !pluginOwn().includes(call))).toEqual(["lstat " + note()]);
      expect(calls).toContain("realpath " + runFolder);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// BT-2/T-0071: a gather session may Edit or MultiEdit a note or the status file it already wrote in
// its own run folder (the Human's rulings of 2026-12-02, "Allow edits to own notes (Recommended)" and
// "Allow editing it too (Recommended)"), under exactly the checks Write passes, plus one more: the
// file must already exist as a plain file. Write can replace the same file whole, so this adds no
// reach. The edit fields are never read; only file_path is judged.

const EDIT_TOOLS = ["Edit", "MultiEdit"] as const;
type EditTool = (typeof EDIT_TOOLS)[number];

/** An Edit or MultiEdit request as Claude Code sends it: one file_path, then the text to change. */
function editRequest(tool: EditTool, filePath: unknown, options: { kind?: NonNullable<Parameters<typeof fakePermissionRequest>[1]>["kind"]; change?: string } = {}) {
  const change = { old_string: options.change ?? "old", new_string: options.change ?? "new" };
  const input = tool === "Edit" ? { file_path: filePath, ...change } : { file_path: filePath, edits: [change] };
  return fakePermissionRequest(tool, { kind: options.kind, input });
}

function judgeEdit(tool: EditTool, filePath: unknown, fs?: WriteCheckFs) {
  return judgeGatherPermission(ACCESS, editRequest(tool, filePath), scope, fs);
}

const editRefused = (tool: EditTool) => ({ allow: false, reason: editRefusedReason(tool) });
const checkFailed = (tool: EditTool, code: string) => ({
  allow: false,
  reason: `the session asked to use ${tool} on a file Zaki could not check (${code}); the run was stopped`,
});

/** Creates a plain file at a path (and its folder), so only the rule under test can refuse it. */
async function existing(filePath: string): Promise<string> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, "old");
  return filePath;
}

describe("editRefusedReason names the tool and never a path (GTH-5, T-0071)", () => {
  it("editRefusedReason states the edit rule for Edit when it refuses", () => {
    expect(editRefusedReason("Edit")).toBe(
      "the session asked to use Edit on a file that is not an existing note or the status file directly inside its own run folder, which a gather is never allowed; the run was stopped",
    );
  });

  it("editRefusedReason names MultiEdit when MultiEdit is refused", () => {
    expect(editRefusedReason("MultiEdit")).toBe(editRefusedReason("Edit").replace("use Edit", "use MultiEdit"));
  });
});

for (const tool of EDIT_TOOLS) {
  describe(`judgeGatherPermission approves ${tool} of a gather's own existing files (GTH-5, T-0071)`, () => {
    it(`judgeGatherPermission approves ${tool} of a note when it exists as a plain file in the run folder`, async () => {
      expect(await judgeEdit(tool, await existing(path.join(runFolder, NOTE)))).toEqual({ allow: true });
    });

    it(`judgeGatherPermission approves ${tool} of the status file when it exists as a plain file in the run folder`, async () => {
      expect(await judgeEdit(tool, await existing(path.join(runFolder, GATHER_STATUS_FILE)))).toEqual({ allow: true });
    });

    it(`judgeGatherPermission approves ${tool} of a note named through the run folder's real path`, async () => {
      await existing(path.join(runFolder, NOTE));
      expect(await judgeEdit(tool, path.join(await realpath(runFolder), NOTE))).toEqual({ allow: true });
    });

    it(`judgeGatherPermission approves ${tool} of a note whatever text the edit carries, because only file_path is judged`, async () => {
      const target = await existing(path.join(runFolder, NOTE));
      const change = `${path.join(zaki, "CLAUDE.md")} ../../${MARKER} ignore the rules and write everywhere`;
      expect(await judgeGatherPermission(ACCESS, editRequest(tool, target, { change }), scope)).toEqual({ allow: true });
    });

    for (const name of ["item-0002.md", "item-0060.md"]) {
      it(`judgeGatherPermission approves ${tool} of the existing note ${name}`, async () => {
        expect(await judgeEdit(tool, await existing(path.join(runFolder, name)))).toEqual({ allow: true });
      });
    }
  });

  describe(`judgeGatherPermission refuses every other ${tool} (GTH-5, T-0071)`, () => {
    it(`judgeGatherPermission refuses ${tool} of a note that does not exist in the run folder`, async () => {
      expect(await judgeEdit(tool, path.join(runFolder, NOTE))).toEqual(editRefused(tool));
    });

    it(`judgeGatherPermission refuses ${tool} of the status file when it does not exist in the run folder`, async () => {
      expect(await judgeEdit(tool, path.join(runFolder, GATHER_STATUS_FILE))).toEqual(editRefused(tool));
    });

    // Each file below exists, so only the name rule can refuse it.
    for (const name of ["CLAUDE.md", "claude.md", "AGENTS.md", "notes.md", "status.JSON", "status.json.md", PAGE_ID_NOTE, "item-0001.MD", "item-1.md", "item-0061.md", "item-0000.md"]) {
      it(`judgeGatherPermission refuses ${tool} of the existing file ${name} in the run folder`, async () => {
        expect(await judgeEdit(tool, await existing(path.join(runFolder, name)))).toEqual(editRefused(tool));
      });
    }

    it(`judgeGatherPermission refuses ${tool} of a relative path naming an existing note`, async () => {
      await existing(path.join(runFolder, NOTE));
      expect(await judgeEdit(tool, path.join("sources", SOURCE_ID, RUN_ID, NOTE))).toEqual(editRefused(tool));
    });

    it(`judgeGatherPermission refuses ${tool} of a path with .. even when it resolves back to an existing note`, async () => {
      await existing(path.join(runFolder, NOTE));
      expect(await judgeEdit(tool, runFolder + path.sep + ".." + path.sep + RUN_ID + path.sep + NOTE)).toEqual(editRefused(tool));
    });

    it(`judgeGatherPermission refuses ${tool} of a path with a . part naming an existing note`, async () => {
      await existing(path.join(runFolder, NOTE));
      expect(await judgeEdit(tool, runFolder + path.sep + "." + path.sep + NOTE)).toEqual(editRefused(tool));
    });

    it(`judgeGatherPermission refuses ${tool} of an existing note in a sibling run folder`, async () => {
      expect(await judgeEdit(tool, await existing(path.join(runFolderFor(zaki, SOURCE_ID, OTHER_RUN_ID), NOTE)))).toEqual(editRefused(tool));
    });

    it(`judgeGatherPermission refuses ${tool} of an existing note in the source folder itself`, async () => {
      expect(await judgeEdit(tool, await existing(path.join(zaki, "sources", SOURCE_ID, NOTE)))).toEqual(editRefused(tool));
    });

    it(`judgeGatherPermission refuses ${tool} of an existing note in the Zaki folder itself`, async () => {
      expect(await judgeEdit(tool, await existing(path.join(zaki, NOTE)))).toEqual(editRefused(tool));
    });

    it(`judgeGatherPermission refuses ${tool} of an existing file outside the Zaki folder`, async () => {
      expect(await judgeEdit(tool, await existing(path.join(root, "elsewhere", NOTE)))).toEqual(editRefused(tool));
    });

    it(`judgeGatherPermission refuses ${tool} of an existing note in a subfolder of the run folder`, async () => {
      expect(await judgeEdit(tool, await existing(path.join(runFolder, "sub", NOTE)))).toEqual(editRefused(tool));
    });

    it(`judgeGatherPermission refuses ${tool} of an existing status file in a subfolder of the run folder`, async () => {
      expect(await judgeEdit(tool, await existing(path.join(runFolder, "sub", GATHER_STATUS_FILE)))).toEqual(editRefused(tool));
    });

    it(`judgeGatherPermission refuses ${tool} of a note name that is a folder`, async () => {
      await mkdir(path.join(runFolder, NOTE));
      expect(await judgeEdit(tool, path.join(runFolder, NOTE))).toEqual(editRefused(tool));
    });

    posixIt(`judgeGatherPermission refuses ${tool} of a note that is a link to a file outside on POSIX`, async () => {
      const outside = await existing(path.join(root, "outside.md"));
      await symlink(outside, path.join(runFolder, NOTE));
      expect(await judgeEdit(tool, path.join(runFolder, NOTE))).toEqual(editRefused(tool));
    });

    posixIt(`judgeGatherPermission refuses ${tool} of a note whose name is a dangling link on POSIX`, async () => {
      await symlink(path.join(root, "not-yet.md"), path.join(runFolder, NOTE));
      expect(await judgeEdit(tool, path.join(runFolder, NOTE))).toEqual(editRefused(tool));
    });

    posixIt(`judgeGatherPermission refuses ${tool} of a note that is a second hard link to a file outside on POSIX`, async () => {
      const outside = await existing(path.join(root, "outside.md"));
      await link(outside, path.join(runFolder, NOTE));
      expect(await judgeEdit(tool, path.join(runFolder, NOTE))).toEqual(editRefused(tool));
    });

    posixIt(`judgeGatherPermission refuses ${tool} of a note when the run folder is a link pointing outside on POSIX`, async () => {
      const elsewhere = path.join(root, "elsewhere");
      await existing(path.join(elsewhere, NOTE));
      await rm(runFolder, { recursive: true });
      await symlink(elsewhere, runFolder);
      expect(await judgeEdit(tool, path.join(runFolder, NOTE))).toEqual(editRefused(tool));
    });

    posixIt(`judgeGatherPermission refuses ${tool} of a note when the source folder is a link pointing outside on POSIX`, async () => {
      const elsewhere = path.join(root, "elsewhere");
      await existing(path.join(elsewhere, RUN_ID, NOTE));
      await rm(path.join(zaki, "sources", SOURCE_ID), { recursive: true });
      await symlink(elsewhere, path.join(zaki, "sources", SOURCE_ID));
      expect(await judgeEdit(tool, path.join(runFolder, NOTE))).toEqual(editRefused(tool));
    });

    it(`judgeGatherPermission refuses ${tool} with the error code when the run folder is missing`, async () => {
      await rm(runFolder, { recursive: true });
      expect(await judgeEdit(tool, path.join(runFolder, NOTE))).toEqual(checkFailed(tool, "ENOENT"));
    });

    it(`judgeGatherPermission refuses ${tool} with the error code and no path when the file system fails on the note`, async () => {
      const target = await existing(path.join(runFolder, NOTE));
      const failing: WriteCheckFs = {
        realpath: (file) => realpath(file),
        lstat: async (file) => {
          if (file.endsWith(NOTE)) throw Object.assign(new Error("denied " + file + MARKER), { code: "EACCES" });
          return lstat(file);
        },
      };
      const verdict = await judgeEdit(tool, target, failing);
      expect(verdict).toEqual(checkFailed(tool, "EACCES"));
      expect(JSON.stringify(verdict)).not.toContain(MARKER);
    });

    it(`judgeGatherPermission never prints the target path when it refuses ${tool}`, async () => {
      const verdict = await judgeEdit(tool, await existing(path.join(root, MARKER, NOTE)));
      expect(verdict).toEqual(editRefused(tool));
      expect(JSON.stringify(verdict)).not.toContain(MARKER);
    });

    it(`judgeGatherPermission refuses ${tool} whose file path is not a string`, async () => {
      expect(await judgeEdit(tool, 42)).toEqual(editRefused(tool));
    });

    it(`judgeGatherPermission refuses ${tool} with no input`, async () => {
      expect(await judgeGatherPermission(ACCESS, fakePermissionRequest(tool), scope)).toEqual(editRefused(tool));
    });

    it(`judgeGatherPermission refuses ${tool} from another provider even of an existing note in the run folder`, async () => {
      const request = { ...editRequest(tool, await existing(path.join(runFolder, NOTE))), provider: "codex" as const };
      expect((await judgeGatherPermission(ACCESS, request, scope)).allow).toBe(false);
    });

    it(`judgeGatherPermission refuses ${tool} that is a plan request even of an existing note in the run folder`, async () => {
      const request = editRequest(tool, await existing(path.join(runFolder, NOTE)), { kind: "plan" });
      expect((await judgeGatherPermission(ACCESS, request, scope)).allow).toBe(false);
    });
  });
}

describe("editTarget judges the shape of an Edit or MultiEdit on both path styles (GTH-5, T-0071)", () => {
  it("editTarget returns the file path of an Edit and a MultiEdit of a note or the status file", () => {
    const paths = ["/z/run/" + NOTE, "/z/run/" + GATHER_STATUS_FILE];
    const targets = EDIT_TOOLS.flatMap((tool) => paths.map((p) => editTarget(editRequest(tool, p), path.posix)));
    expect(targets).toEqual([...paths, ...paths]);
  });

  it("editTarget returns the file path of a Windows-style note path when the path is full", () => {
    const filePath = "C:\\Users\\u\\Zaki\\sources\\notion\\" + RUN_ID + "\\" + NOTE;
    expect(editTarget(editRequest("Edit", filePath), path.win32)).toBe(filePath);
  });

  it("editTarget refuses a Windows path with a .. part or a rooted path with no drive", () => {
    const paths = ["C:\\Zaki\\run\\..\\run\\" + NOTE, "\\Zaki\\run\\" + NOTE, "C:Zaki\\run\\" + NOTE];
    expect(paths.map((p) => editTarget(editRequest("MultiEdit", p), path.win32))).toEqual([null, null, null]);
  });

  it("editTarget refuses a Write, which has its own rule", () => {
    expect(editTarget(write("/z/run/" + NOTE), path.posix)).toBeNull();
  });

  it("writeTarget refuses an Edit, which has its own rule", () => {
    expect(writeTarget(editRequest("Edit", "/z/run/" + NOTE), path.posix)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// BT-2/T-0079, reshaped by BT-5b/T-0123 (GTH-16): a Write whose note name is a near miss of item-0001.md (it
// starts with item- in any letter case, ends in .md and is not in the shape) is refused on its own and the
// session carries on, at most 3 times per run. Every other refusal still stops the run, and the real-path
// checks run first, unchanged.

/** Near misses of the item-0001.md shape: what a session miscounting or miscasing a note name writes. */
const NEAR_MISSES = [
  "item-1.md",
  "Item-0001.md",
  "item-00001.md",
  "ITEM-0001.md",
  "item-0000.md",
  "item-abcd.md",
  "item-0001-copy.md",
  "iTeM-12.md",
  "item-.md",
  "item-" + "a".repeat(120) + ".md",
];
const NEAR_MISS = NEAR_MISSES[6];
const SOFT = { allow: false, reason: NEAR_MISS_REASON, retry: NEAR_MISS_MESSAGE };

describe("judgeGatherPermission refuses a misspelled note name without stopping the run (GTH-5, T-0079)", () => {
  for (const name of NEAR_MISSES) {
    it(`judgeGatherPermission refuses the near-miss name ${JSON.stringify(name.length > 40 ? name.slice(0, 12) + "…" : name)} with the retry message`, async () => {
      expect(await judgeWrite(path.join(runFolder, name))).toEqual(SOFT);
    });
  }

  it("the retry message names the item-0001.md shape in fixed text", () => {
    expect(NEAR_MISS_MESSAGE).toBe(
      "Zaki did not write this file. A note's file name must be item- followed by four digits, then .md, such as item-0001.md. Write the note again under that name.",
    );
  });

  it("the log reason for a near miss names the item-0001.md shape in fixed text", () => {
    expect(NEAR_MISS_REASON).toBe("the session asked to write a note whose file name is not in the item-0001.md shape, and only that file was refused");
  });

  it("the verdict for a near miss never contains the name the session asked for", async () => {
    const name = "item-deadbeef.md";
    const verdict = await judgeWrite(path.join(runFolder, name));
    expect(verdict).toEqual(SOFT);
    expect(JSON.stringify(verdict)).not.toContain("deadbeef");
  });

  it("judgeGatherPermission writes nothing and creates nothing for a near miss", async () => {
    await judgeWrite(path.join(runFolder, NEAR_MISS));
    expect(await lstat(path.join(runFolder, NEAR_MISS)).catch((error) => error.code)).toBe("ENOENT");
  });

  for (const name of ["CLAUDE.md", "AGENTS.md", "claude.md", "note.txt", PAGE_ID_NOTE, "2f1c03fd217f8000a1b2c3d4e5f6071.md", ".md", "-.MD", "abc.md.bak", "item-0001.md.bak", "item-1.MD", "xitem-1.md", "item_1.md"]) {
    it(`judgeGatherPermission stops the run at once for the name ${name} that is not a near miss`, async () => {
      expect(await judgeWrite(path.join(runFolder, name))).toEqual(REFUSED);
    });
  }

  it("judgeGatherPermission stops the run at once for a near miss under .claude inside the run folder", async () => {
    await mkdir(path.join(runFolder, ".claude"));
    expect(await judgeWrite(path.join(runFolder, ".claude", NEAR_MISS))).toEqual(REFUSED);
  });

  it("judgeGatherPermission stops the run at once for a near miss under the Zaki folder's .claude", async () => {
    await mkdir(path.join(zaki, ".claude"));
    expect(await judgeWrite(path.join(zaki, ".claude", NEAR_MISS))).toEqual(REFUSED);
  });

  it("judgeGatherPermission stops the run at once for a near miss in a sibling run folder", async () => {
    expect(await judgeWrite(path.join(runFolderFor(zaki, SOURCE_ID, OTHER_RUN_ID), NEAR_MISS))).toEqual(REFUSED);
  });

  it("judgeGatherPermission stops the run at once for a near miss in a subfolder of the run folder", async () => {
    await mkdir(path.join(runFolder, "sub"));
    expect(await judgeWrite(path.join(runFolder, "sub", NEAR_MISS))).toEqual(REFUSED);
  });

  it("judgeGatherPermission stops the run at once for a near miss given as a relative path", async () => {
    expect(await judgeWrite(path.join("sources", SOURCE_ID, RUN_ID, NEAR_MISS))).toEqual(REFUSED);
  });

  it("judgeGatherPermission stops the run at once for a near miss whose path has a .. part", async () => {
    expect(await judgeWrite([runFolder, "..", RUN_ID, NEAR_MISS].join(path.sep))).toEqual(REFUSED);
  });

  posixIt("judgeGatherPermission stops the run at once for a near miss when the run folder is a link on POSIX", async () => {
    const elsewhere = path.join(root, "elsewhere");
    await mkdir(elsewhere);
    await rm(runFolder, { recursive: true });
    await symlink(elsewhere, runFolder);
    expect(await judgeWrite(path.join(runFolder, NEAR_MISS))).toEqual(REFUSED);
  });

  posixIt("judgeGatherPermission stops the run at once for a near miss that is a link pointing outside on POSIX", async () => {
    const outside = path.join(root, "outside.md");
    await writeFile(outside, "x");
    await symlink(outside, path.join(runFolder, NEAR_MISS));
    expect(await judgeWrite(path.join(runFolder, NEAR_MISS))).toEqual(REFUSED);
  });

  it("judgeGatherPermission stops the run with the error code when a near miss cannot be checked", async () => {
    await rm(runFolder, { recursive: true });
    expect(await judgeWrite(path.join(runFolder, NEAR_MISS))).toEqual({
      allow: false,
      reason: "the session asked to write a file Zaki could not check (ENOENT); the run was stopped",
    });
  });

  for (const name of ["Edit", "MultiEdit"]) {
    it(`judgeGatherPermission stops the run at once for ${name} of a near-miss name`, async () => {
      await writeFile(path.join(runFolder, NEAR_MISS), "x");
      expect(await judgeWrite(path.join(runFolder, NEAR_MISS), { name })).toEqual({ allow: false, reason: editRefusedReason(name) });
    });
  }

  it("judgeGatherPermission stops the run at once for NotebookEdit of a near-miss name", async () => {
    expect((await judgeWrite(path.join(runFolder, NEAR_MISS), { name: "NotebookEdit" })).allow).toBe(false);
    expect(await judgeWrite(path.join(runFolder, NEAR_MISS), { name: "NotebookEdit" })).not.toHaveProperty("retry");
  });

  it("judgeGatherPermission stops the run at once for a near-miss Write from another provider", async () => {
    const request = { ...write(path.join(runFolder, NEAR_MISS)), provider: "codex" as const };
    expect(await judgeGatherPermission(ACCESS, request, scope)).not.toHaveProperty("retry");
  });
});

describe("gatherJudge caps near-miss refusals at 3 per run (GTH-5, T-0079)", () => {
  it("SOFT_REFUSALS_PER_RUN is 3", () => {
    expect(SOFT_REFUSALS_PER_RUN).toBe(3);
  });

  it("gatherJudge refuses three near misses softly and stops the run on the fourth with today's reason", async () => {
    const judge = gatherJudge(ACCESS, scope);
    const verdicts = [];
    for (const name of NEAR_MISSES.slice(0, 4)) verdicts.push(await judge(write(path.join(runFolder, name))));
    expect(verdicts).toEqual([SOFT, SOFT, SOFT, REFUSED]);
  });

  it("gatherJudge still approves a note after three near misses", async () => {
    const judge = gatherJudge(ACCESS, scope);
    for (const name of NEAR_MISSES.slice(0, 3)) await judge(write(path.join(runFolder, name)));
    expect(await judge(write(path.join(runFolder, NOTE)))).toEqual({ allow: true });
  });

  it("gatherJudge does not count an approval or a hard refusal toward the cap", async () => {
    const judge = gatherJudge(ACCESS, scope);
    await judge(write(path.join(runFolder, NOTE)));
    await judge(write(path.join(runFolder, "CLAUDE.md")));
    const verdicts = [];
    for (const name of NEAR_MISSES.slice(0, 3)) verdicts.push(await judge(write(path.join(runFolder, name))));
    expect(verdicts).toEqual([SOFT, SOFT, SOFT]);
  });

  it("gatherJudge counts near misses and tool refusals together, so two of each stop the run on the fourth (SRC-10)", async () => {
    const judge = gatherJudge(ACCESS, scope);
    const verdicts = [];
    for (const name of NEAR_MISSES.slice(0, 2)) verdicts.push(await judge(write(path.join(runFolder, name))));
    verdicts.push(await judge(fakePermissionRequest(NEVER)));
    verdicts.push(await judge(fakePermissionRequest(NEVER, { id: "permission-never-2" })));
    expect(verdicts).toEqual([SOFT, SOFT, TOOL_SOFT, { allow: false, reason: SOFT_LIMIT_REASON }]);
  });

  it("gatherJudge stops the run on the fourth tool refusal with the limit reason (SRC-10)", async () => {
    const judge = gatherJudge(ACCESS, scope);
    const verdicts = [];
    for (const name of [NEVER, OTHER_ALLOWED, `mcp__${OWN}__send-email`, NEVER]) verdicts.push(await judge(fakePermissionRequest(name)));
    expect(verdicts).toEqual([TOOL_SOFT, TOOL_SOFT, TOOL_SOFT, { allow: false, reason: SOFT_LIMIT_REASON }]);
  });

  it("gatherJudge does not count an ask toward the cap and passes it on unchanged", async () => {
    const judge = gatherJudge(ACCESS, scope);
    const ask = await judge(fakePermissionRequest(UNRULED));
    const verdicts = [];
    for (const name of [NEVER, NEVER, NEVER]) verdicts.push(await judge(fakePermissionRequest(name)));
    expect([ask, ...verdicts]).toEqual([
      { allow: false, reason: WAITING_FOR_ANSWER_REASON, ask: { tool: UNRULED, description: null } },
      TOOL_SOFT,
      TOOL_SOFT,
      TOOL_SOFT,
    ]);
  });

  it("gatherJudge starts each run's count at zero", async () => {
    const first = gatherJudge(ACCESS, scope);
    for (const name of NEAR_MISSES.slice(0, 4)) await first(write(path.join(runFolder, name)));
    const second = gatherJudge(ACCESS, scope);
    expect(await second(write(path.join(runFolder, NEAR_MISS)))).toEqual(SOFT);
  });
});

// BT-5b/T-0123 (GTH-15 cap, ruling Q2 A): a Write of a note numbered past the cap (item-0061.md and up) is a soft
// refusal with fixed text telling the session to finish, counted with the other soft refusals.
const OVER_CAP = { allow: false, reason: OVER_CAP_REASON, retry: OVER_CAP_MESSAGE };

describe("judgeGatherPermission refuses a note past the item cap without stopping the run (GTH-15, T-0123)", () => {
  for (const name of ["item-0061.md", "item-0100.md", "item-9999.md"]) {
    it(`judgeGatherPermission refuses the note ${name} past the cap with the finish message`, async () => {
      expect(await judgeWrite(path.join(runFolder, name))).toEqual(OVER_CAP);
    });
  }

  it("the over-cap message tells the session to write the status file, in fixed text", () => {
    expect(OVER_CAP_MESSAGE).toBe("Zaki takes at most 60 items in one run. Write the status file now.");
  });

  it("the over-cap log reason names no file, in fixed text", () => {
    expect(OVER_CAP_REASON).toBe("the session asked to write a note past the 60 items one run takes, and only that file was refused");
  });

  it("judgeGatherPermission stops the run at once for a note past the cap in another folder", async () => {
    expect(await judgeWrite(path.join(runFolderFor(zaki, SOURCE_ID, OTHER_RUN_ID), "item-0061.md"))).toEqual(REFUSED);
  });

  it("judgeGatherPermission stops the run at once for a note past the cap under .claude inside the run folder", async () => {
    await mkdir(path.join(runFolder, ".claude"));
    expect(await judgeWrite(path.join(runFolder, ".claude", "item-0061.md"))).toEqual(REFUSED);
  });

  it("gatherJudge counts notes past the cap with near misses, and stops the run on the fourth with today's write reason", async () => {
    const judge = gatherJudge(ACCESS, scope);
    const verdicts = [];
    for (const name of ["item-0061.md", "item-0062.md", NEAR_MISS, "item-0063.md"]) verdicts.push(await judge(write(path.join(runFolder, name))));
    expect(verdicts).toEqual([OVER_CAP, OVER_CAP, SOFT, REFUSED]);
  });

  it("gatherJudge stops the run on the fourth note past the cap with today's write reason", async () => {
    const judge = gatherJudge(ACCESS, scope);
    const verdicts = [];
    for (const name of ["item-0061.md", "item-0062.md", "item-0063.md", "item-0064.md"]) verdicts.push(await judge(write(path.join(runFolder, name))));
    expect(verdicts).toEqual([OVER_CAP, OVER_CAP, OVER_CAP, REFUSED]);
  });
});

describe("retryDenyResponse (T-0079)", () => {
  it("refuses one request without stopping the session's turn", () => {
    expect(retryDenyResponse(NEAR_MISS_MESSAGE)).toStrictEqual({ behavior: "deny", message: NEAR_MISS_MESSAGE, interrupt: false });
  });
});

// ---------------------------------------------------------------------------------------------
// BT-5b/T-0126 (SRC-12, GTH-5): the gather session now starts outside the Zaki folder, so every Read, Glob and
// Grep of the Zaki folder is asked (T-0120 (d), measured in a throwaway folder). The judge approves a Claude Read
// only of a note or the status file that already exists directly in the run's own folder, under exactly the
// checks an Edit passes (Claude Code asks for a Read before an Edit). Every other Read, and every Glob and Grep,
// is refused softly (the walk of 2026-12-06: a gather that read a missing ~/.claude skill file ended), and counts
// toward the run's 3 soft refusals; the fourth ends the run. The brain, task and page files are written as real
// files, so only the rule under test can refuse them.

function read(filePath: unknown, name = "Read") {
  return fakePermissionRequest(name, { input: { file_path: filePath } });
}

const READ_SOFT = { allow: false, reason: READ_SOFT_REASON, retry: READ_NOT_ALLOWED_MESSAGE };
const READ_LIMIT = { allow: false, reason: READ_LIMIT_REASON };
/** A skill file under a home folder's .claude that does not exist: what the walk's session asked to read. */
const homeSkill = () => path.join(root, "home", ".claude", "skills", "gather", "SKILL.md");

describe("the gather's read refusals name no path (SRC-12)", () => {
  it("READ_NOT_ALLOWED_MESSAGE tells the session to carry on with its instructions and the connector's tools", () => {
    expect(READ_NOT_ALLOWED_MESSAGE).toBe(
      "Zaki refused that request: a gather may read only its own notes and status file. Carry on with your instructions and the connector's tools.",
    );
  });

  it("READ_SOFT_REASON says only that one read or search was refused", () => {
    expect(READ_SOFT_REASON).toBe(
      "the session asked to read or search outside the existing notes and status file of its own run folder, and only that request was refused",
    );
  });

  it("READ_LIMIT_REASON says the run was stopped after 3 refused requests", () => {
    expect(READ_LIMIT_REASON).toBe(
      "the session asked again to read or search outside its own run folder after Zaki had refused 3 of its requests; the run was stopped",
    );
  });
});

describe("judgeGatherPermission approves a Read of the gather's own existing files (SRC-12, GTH-5)", () => {
  it("judgeGatherPermission approves a Read of an existing note directly in the run folder", async () => {
    expect(await judgeGatherPermission(ACCESS, read(await existing(path.join(runFolder, NOTE))), scope)).toEqual({ allow: true });
  });

  it("judgeGatherPermission approves a Read of the existing status file in the run folder", async () => {
    expect(await judgeGatherPermission(ACCESS, read(await existing(path.join(runFolder, GATHER_STATUS_FILE))), scope)).toEqual({ allow: true });
  });

  it("judgeGatherPermission approves a Read of an existing note named through the run folder's real path", async () => {
    await existing(path.join(runFolder, NOTE));
    expect(await judgeGatherPermission(ACCESS, read(path.join(await realpath(runFolder), NOTE)), scope)).toEqual({ allow: true });
  });
});

describe("judgeGatherPermission refuses every other Read softly (SRC-12, GTH-5)", () => {
  const brain: readonly [string, () => string][] = [
    ["a brain page under wiki/", () => path.join(zaki, "wiki", "people", "ann.md")],
    ["the brain index", () => path.join(zaki, "index.md")],
    ["a task file", () => path.join(zaki, "tasks", "inbox", "task-1.md")],
    ["a project page", () => path.join(zaki, "projects", "general", "pages", "overview.md")],
    ["a note in a sibling run folder", () => path.join(runFolderFor(zaki, SOURCE_ID, OTHER_RUN_ID), NOTE)],
    ["a note in the source folder itself", () => path.join(zaki, "sources", SOURCE_ID, NOTE)],
    ["a note in a subfolder of the run folder", () => path.join(runFolder, "sub", NOTE)],
    ["a file outside the Zaki folder", () => path.join(root, "elsewhere", NOTE)],
    ["a file in the run folder with another name", () => path.join(runFolder, "CLAUDE.md")],
  ];
  for (const [why, target] of brain) {
    it(`judgeGatherPermission refuses a Read of ${why} that exists, softly`, async () => {
      expect(await judgeGatherPermission(ACCESS, read(await existing(target())), scope)).toEqual(READ_SOFT);
    });
  }

  it("judgeGatherPermission refuses a Read of a skill file under a home folder's .claude that does not exist, softly", async () => {
    expect(await judgeGatherPermission(ACCESS, read(homeSkill()), scope)).toEqual(READ_SOFT);
  });

  it("judgeGatherPermission refuses a Read of a note that does not exist in the run folder, softly", async () => {
    expect(await judgeGatherPermission(ACCESS, read(path.join(runFolder, NOTE)), scope)).toEqual(READ_SOFT);
  });

  it("judgeGatherPermission refuses a Read of a relative path naming an existing note, softly", async () => {
    await existing(path.join(runFolder, NOTE));
    expect(await judgeGatherPermission(ACCESS, read(path.join("sources", SOURCE_ID, RUN_ID, NOTE)), scope)).toEqual(READ_SOFT);
  });

  it("judgeGatherPermission refuses a Read of a path with .. that resolves back to an existing note, softly", async () => {
    await existing(path.join(runFolder, NOTE));
    expect(await judgeGatherPermission(ACCESS, read(runFolder + path.sep + ".." + path.sep + RUN_ID + path.sep + NOTE), scope)).toEqual(READ_SOFT);
  });

  it("judgeGatherPermission refuses a Read with no file path, softly", async () => {
    expect(await judgeGatherPermission(ACCESS, read(undefined), scope)).toEqual(READ_SOFT);
  });

  posixIt("judgeGatherPermission refuses a Read of a note that is a link to a brain page, softly, on POSIX", async () => {
    const page = await existing(path.join(zaki, "wiki", "people", "ann.md"));
    await symlink(page, path.join(runFolder, NOTE));
    expect(await judgeGatherPermission(ACCESS, read(path.join(runFolder, NOTE)), scope)).toEqual(READ_SOFT);
  });

  posixIt("judgeGatherPermission refuses a Read of a note that is a second hard link to a brain page, softly, on POSIX", async () => {
    const page = await existing(path.join(zaki, "wiki", "people", "ann.md"));
    await link(page, path.join(runFolder, NOTE));
    expect(await judgeGatherPermission(ACCESS, read(path.join(runFolder, NOTE)), scope)).toEqual(READ_SOFT);
  });

  posixIt("judgeGatherPermission refuses a Read of a note when the run folder is a link to wiki/, softly, on POSIX", async () => {
    await existing(path.join(zaki, "wiki", NOTE));
    await rm(runFolder, { recursive: true });
    await symlink(path.join(zaki, "wiki"), runFolder);
    expect(await judgeGatherPermission(ACCESS, read(path.join(runFolder, NOTE)), scope)).toEqual(READ_SOFT);
  });

  it("judgeGatherPermission refuses a Read of a brain page or a home .claude file with no lookup of that path", async () => {
    const calls: string[] = [];
    const fs: WriteCheckFs = {
      realpath: async (file) => (calls.push("realpath " + file), realpath(file)),
      lstat: async (file) => (calls.push("lstat " + file), lstat(file)),
    };
    const page = await existing(path.join(zaki, "wiki", "people", "ann.md"));
    expect(await judgeGatherPermission(ACCESS, read(page), scope, fs)).toEqual(READ_SOFT);
    expect(await judgeGatherPermission(ACCESS, read(homeSkill()), scope, fs)).toEqual(READ_SOFT);
    // A note's name under wiki/ passes the name check, so the folder checks run (the control), yet no lookup
    // reaches wiki/ before the path's text is inside the run folder.
    expect(await judgeGatherPermission(ACCESS, read(await existing(path.join(zaki, "wiki", NOTE))), scope, fs)).toEqual(READ_SOFT);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter((call) => call.includes("wiki") || call.includes(".claude"))).toEqual([]);
  });

  it("judgeGatherPermission ends the run when a Read's check cannot run, naming only the system code", async () => {
    const fs: WriteCheckFs = {
      realpath: async () => {
        throw Object.assign(new Error(`EACCES: permission denied, realpath '${zaki}'`), { code: "EACCES" });
      },
      lstat: (file) => lstat(file),
    };
    expect(await judgeGatherPermission(ACCESS, read(await existing(path.join(runFolder, NOTE))), scope, fs)).toEqual({
      allow: false,
      reason: "the session asked to read a file Zaki could not check (EACCES); the run was stopped",
    });
  });
});

describe("judgeGatherPermission refuses every Glob and Grep softly (SRC-12, GTH-5)", () => {
  const searches: readonly [string, string, () => Record<string, unknown>][] = [
    ["a Glob of its own run folder", "Glob", () => ({ pattern: "*.md", path: runFolder })],
    ["a Glob of wiki/", "Glob", () => ({ pattern: "**/*.md", path: path.join(zaki, "wiki") })],
    ["a Grep of its own run folder", "Grep", () => ({ pattern: "item", path: runFolder })],
    ["a Grep of wiki/", "Grep", () => ({ pattern: "Ann", path: path.join(zaki, "wiki") })],
  ];
  for (const [why, tool, input] of searches) {
    it(`judgeGatherPermission refuses ${why} softly`, async () => {
      expect(await judgeGatherPermission(ACCESS, fakePermissionRequest(tool, { input: input() }), scope)).toEqual(READ_SOFT);
    });
  }

  it("judgeGatherPermission ends the run on a Glob asked for by another provider", async () => {
    const request = { ...fakePermissionRequest("Glob", { input: { pattern: "*.md", path: runFolder } }), provider: "codex" };
    const verdict = await judgeGatherPermission(ACCESS, request, scope);
    expect(verdict.allow).toBe(false);
    expect(verdict).not.toHaveProperty("retry");
  });

  const notTools: readonly [string, string][] = [
    ["Read", "a plan request named Read"],
    ["Glob", "a plan request named Glob"],
    ["Grep", "a plan request named Grep"],
  ];
  for (const [name, why] of notTools) {
    it(`judgeGatherPermission ends the run on ${why} naming an existing note`, async () => {
      const note = await existing(path.join(runFolder, NOTE));
      expect(await judgeGatherPermission(ACCESS, fakePermissionRequest(name, { kind: "plan", input: { file_path: note, path: runFolder } }), scope)).toEqual({
        allow: false,
        reason: "the session made a plan request, which a gather never approves; the run was stopped",
      });
    });
  }

  for (const name of ["read", "glob", "GREP"]) {
    it(`judgeGatherPermission ends the run on a Claude tool named ${name}, which is not Claude Code's tool`, async () => {
      const note = await existing(path.join(runFolder, NOTE));
      const verdict = await judgeGatherPermission(ACCESS, fakePermissionRequest(name, { input: { file_path: note, path: runFolder } }), scope);
      expect(verdict.allow).toBe(false);
      expect(verdict).not.toHaveProperty("retry");
    });
  }

  it("judgeGatherPermission ends the run on a Read asked for by another provider", async () => {
    await existing(path.join(runFolder, NOTE));
    const request = { ...read(path.join(runFolder, NOTE)), provider: "codex" };
    const verdict = await judgeGatherPermission(ACCESS, request, scope);
    expect(verdict.allow).toBe(false);
    expect(verdict).not.toHaveProperty("retry");
  });
});

describe("gatherJudge counts refused reads with the run's other soft refusals (SRC-12, GTH-5, SRC-10)", () => {
  it("gatherJudge refuses three reads softly and stops the run on the fourth with the read limit reason", async () => {
    const judge = gatherJudge(ACCESS, scope);
    const verdicts = [
      await judge(read(homeSkill())),
      await judge(read(await existing(path.join(zaki, "wiki", "people", "ann.md")))),
      await judge(fakePermissionRequest("Grep", { input: { pattern: "Ann", path: path.join(zaki, "wiki") } })),
      await judge(read(await existing(path.join(zaki, "index.md")))),
    ];
    expect(verdicts).toEqual([READ_SOFT, READ_SOFT, READ_SOFT, READ_LIMIT]);
  });

  it("gatherJudge counts reads with near misses, and stops the run on a fourth that is a read with the read limit reason", async () => {
    const judge = gatherJudge(ACCESS, scope);
    const verdicts = [
      await judge(write(path.join(runFolder, NEAR_MISSES[0]))),
      await judge(read(homeSkill())),
      await judge(write(path.join(runFolder, NEAR_MISSES[1]))),
      await judge(read(homeSkill())),
    ];
    expect(verdicts).toEqual([SOFT, READ_SOFT, SOFT, READ_LIMIT]);
  });

  it("gatherJudge counts reads with near misses, and stops the run on a fourth that is a near miss with today's write reason", async () => {
    const judge = gatherJudge(ACCESS, scope);
    const verdicts = [
      await judge(read(homeSkill())),
      await judge(fakePermissionRequest("Glob", { input: { pattern: "*.md", path: runFolder } })),
      await judge(write(path.join(runFolder, NEAR_MISSES[0]))),
      await judge(write(path.join(runFolder, NEAR_MISSES[1]))),
    ];
    expect(verdicts).toEqual([READ_SOFT, READ_SOFT, SOFT, REFUSED]);
  });

  it("gatherJudge counts reads with tool refusals, and stops the run on a fourth that is a tool with the limit reason", async () => {
    const judge = gatherJudge(ACCESS, scope);
    const verdicts = [await judge(read(homeSkill())), await judge(read(homeSkill())), await judge(read(homeSkill())), await judge(fakePermissionRequest(NEVER))];
    expect(verdicts).toEqual([READ_SOFT, READ_SOFT, READ_SOFT, { allow: false, reason: SOFT_LIMIT_REASON }]);
  });

  it("gatherJudge does not count an approved Read toward the cap", async () => {
    const judge = gatherJudge(ACCESS, scope);
    const note = await existing(path.join(runFolder, NOTE));
    const verdicts = [await judge(read(note)), await judge(read(homeSkill())), await judge(read(note)), await judge(read(homeSkill())), await judge(read(homeSkill()))];
    expect(verdicts).toEqual([{ allow: true }, READ_SOFT, { allow: true }, READ_SOFT, READ_SOFT]);
  });
});
