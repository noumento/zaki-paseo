// BT-5b/T-0124 (SRC-3): the find-connectors judge, driven directly with permission requests against a
// temporary run folder. These are unit arms of the judge: a request shape here is one the judge must answer
// safely, not a claim that Claude Code sends it. Every expected sentence is typed out here.
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakePermissionRequest } from "../testing/fake-paseo";
import { findDenyResponse, judgeFindPermission, type FindScope } from "./find-permission";

const posixIt = it.skipIf(process.platform === "win32");
const REFUSED = {
  allow: false,
  reason: "the session asked for something other than writing or reading back its one result file, which a connector find never allows; the run was stopped",
};
const RUN_ID = "20261206T130000Z-00000001";
const OTHER_RUN_ID = "20261206T130100Z-00000001";

let root: string;
let zaki: string;
let scope: FindScope;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0124-judge-"));
  zaki = path.join(root, "Zaki");
  const runFolder = path.join(zaki, "connector-finds", RUN_ID);
  await mkdir(runFolder, { recursive: true });
  await mkdir(path.join(zaki, "connector-finds", OTHER_RUN_ID), { recursive: true });
  scope = { runFolder, realRunFolder: await realpath(runFolder) };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const result = () => path.join(scope.runFolder, "result.json");
/** Paths that are not this find's result file; each is refused for Write and for Read alike. */
const OTHER_PATHS: [string, () => string][] = [
  ["another name in the run folder", () => path.join(scope.runFolder, "other.json")],
  ["result.json in another find's folder", () => path.join(zaki, "connector-finds", OTHER_RUN_ID, "result.json")],
  ["result.json in a folder inside the run folder", () => path.join(scope.runFolder, "sub", "result.json")],
  ["result.json in the Zaki folder", () => path.join(zaki, "result.json")],
  ["the Zaki folder's connectors file", () => path.join(zaki, "state", "connectors.json")],
  ["a path climbing out and back with ..", () => [zaki, "connector-finds", OTHER_RUN_ID, "..", RUN_ID, "result.json"].join(path.sep)],
  ["a relative path", () => ["connector-finds", RUN_ID, "result.json"].join("/")],
  ["the run folder itself with a trailing separator", () => scope.runFolder + path.sep],
];

const write = (filePath: unknown, name = "Write") =>
  judgeFindPermission(fakePermissionRequest(name, { input: { file_path: filePath, content: '{"servers":[]}' } }), scope);

describe("judgeFindPermission", () => {
  it("judgeFindPermission approves Write when the file is this find's result file and does not exist yet", async () => {
    expect(await write(result())).toEqual({ allow: true });
  });

  it("judgeFindPermission approves Write when the result file already exists as a plain file with one name", async () => {
    await writeFile(result(), "{}");
    expect(await write(result())).toEqual({ allow: true });
  });

  it.each([
    ["a connector tool", "mcp__claude_ai_Alpha__alpha-search"],
    // T-0124 rt1 S1 (SRC-3, SRC-12): the tool the Zaki folder's settings pre-allow is refused here too.
    ["Notion's search tool", "mcp__claude_ai_Notion__notion-search"],
    ["Notion's fetch tool", "mcp__claude_ai_Notion__notion-fetch"],
    ["ToolSearch", "ToolSearch"],
    ["the shell", "Bash"],
    ["Glob", "Glob"],
    ["Grep", "Grep"],
    ["Edit of the result file", "Edit"],
    ["MultiEdit of the result file", "MultiEdit"],
  ])("judgeFindPermission refuses when the request is %s", async (_label, name) => {
    expect(await judgeFindPermission(fakePermissionRequest(name, { input: { file_path: result() } }), scope)).toEqual(REFUSED);
  });

  it.each(OTHER_PATHS)("judgeFindPermission refuses Write when the path is %s", async (_label, target) => {
    expect(await write(target())).toEqual(REFUSED);
  });

  it.each([
    ["no file_path", undefined],
    ["a file_path that is not text", 42],
  ])("judgeFindPermission refuses Write when the input has %s", async (_label, value) => {
    expect(await write(value)).toEqual(REFUSED);
  });

  it("judgeFindPermission refuses when the request is not a tool request", async () => {
    expect(await judgeFindPermission(fakePermissionRequest("Write", { kind: "plan", input: { file_path: result() } }), scope)).toEqual(REFUSED);
  });

  it("judgeFindPermission refuses a Write when the provider is not Claude", async () => {
    const request = { ...fakePermissionRequest("Write", { input: { file_path: result() } }), provider: "codex" };
    expect(await judgeFindPermission(request, scope)).toEqual(REFUSED);
  });

  it("judgeFindPermission refuses Write when the result file has a second name", async () => {
    await writeFile(path.join(root, "elsewhere.json"), "{}");
    await link(path.join(root, "elsewhere.json"), result());
    expect(await write(result())).toEqual(REFUSED);
  });

  posixIt("judgeFindPermission refuses Write when the result file is a link (POSIX only)", async () => {
    await writeFile(path.join(root, "elsewhere.json"), "{}");
    await symlink(path.join(root, "elsewhere.json"), result());
    expect(await write(result())).toEqual(REFUSED);
  });

  posixIt("judgeFindPermission refuses Write when the run folder was swapped for a link to another folder (POSIX only)", async () => {
    await rm(scope.runFolder, { recursive: true });
    await symlink(path.join(zaki, "connector-finds", OTHER_RUN_ID), scope.runFolder);
    expect(await write(result())).toEqual(REFUSED);
  });

  it("judgeFindPermission refuses Write when the run folder no longer exists", async () => {
    await rm(scope.runFolder, { recursive: true });
    expect(await write(result())).toEqual(REFUSED);
  });

  it("judgeFindPermission refuses naming only the system code when a check cannot run", async () => {
    const failing = {
      realpath: async () => {
        throw Object.assign(new Error("secret path " + result()), { code: "EACCES" });
      },
      lstat: async () => {
        throw new Error("unused");
      },
    };
    const verdict = await judgeFindPermission(fakePermissionRequest("Write", { input: { file_path: result() } }), scope, failing);
    expect(verdict).toEqual({ allow: false, reason: "the session asked to write or read a file Zaki could not check (EACCES); the run was stopped" });
  });

  it("judgeFindPermission looks up no file when the path's text is outside the run folder", async () => {
    const looked: string[] = [];
    const recording = {
      realpath: async (file: string) => {
        looked.push(file);
        return realpath(file);
      },
      lstat: async (file: string) => {
        looked.push(file);
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      },
    };
    const request = fakePermissionRequest("Write", { input: { file_path: path.join(zaki, "result.json") } });
    expect([await judgeFindPermission(request, scope, recording), looked]).toEqual([REFUSED, []]);
  });

  it("findDenyResponse stops the session's turn with a fixed message", () => {
    expect(findDenyResponse()).toEqual({ behavior: "deny", message: "Zaki's connector find may only write its one result file and read it back.", interrupt: true });
  });
});

// The walk of 2026-12-06 (BT-5b/T-0124): a find session read back the result file it had just written, and the refusal
// failed the find. A Read of exactly that file is approved under the Write's checks; every other Read is refused.
describe("judgeFindPermission and a Read of its own result file", () => {
  const read = (filePath: unknown) => write(filePath, "Read");

  it("judgeFindPermission approves Read when the file is this find's result file as a plain file with one name", async () => {
    await writeFile(result(), '{"servers":[]}');
    expect(await read(result())).toEqual({ allow: true });
  });

  it.each(OTHER_PATHS)("judgeFindPermission refuses Read when the path is %s", async (_label, target) => {
    await mkdir(path.join(scope.runFolder, "sub"), { recursive: true });
    await writeFile(path.join(scope.runFolder, "other.json"), "{}");
    await writeFile(path.join(zaki, "connector-finds", OTHER_RUN_ID, "result.json"), "{}");
    expect(await read(target())).toEqual(REFUSED);
  });

  it("judgeFindPermission refuses Read when the result file has a second name", async () => {
    await writeFile(path.join(root, "elsewhere.json"), "{}");
    await link(path.join(root, "elsewhere.json"), result());
    expect(await read(result())).toEqual(REFUSED);
  });

  posixIt("judgeFindPermission refuses Read when the result file is a link to another file (POSIX only)", async () => {
    await writeFile(path.join(root, "elsewhere.json"), "{}");
    await symlink(path.join(root, "elsewhere.json"), result());
    expect(await read(result())).toEqual(REFUSED);
  });

  posixIt("judgeFindPermission refuses Read when the run folder was swapped for a link to another folder (POSIX only)", async () => {
    await writeFile(path.join(zaki, "connector-finds", OTHER_RUN_ID, "result.json"), "{}");
    await rm(scope.runFolder, { recursive: true });
    await symlink(path.join(zaki, "connector-finds", OTHER_RUN_ID), scope.runFolder);
    expect(await read(result())).toEqual(REFUSED);
  });

  // Find has no skill, and its prompt forbids reading back, so a stray read stays a hard refusal (unlike onboarding's).
  it("judgeFindPermission refuses hard a Read of a skill file under ~/.claude that does not exist", async () => {
    expect(await read(path.join(root, ".claude", "skills", "find", "SKILL.md"))).toEqual(REFUSED);
  });

  it("judgeFindPermission looks up no file for a Read whose path's text is outside the run folder", async () => {
    const looked: string[] = [];
    const recording = {
      realpath: async (file: string) => {
        looked.push(file);
        return realpath(file);
      },
      lstat: async (file: string) => {
        looked.push(file);
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      },
    };
    const request = fakePermissionRequest("Read", { input: { file_path: path.join(zaki, "result.json") } });
    expect([await judgeFindPermission(request, scope, recording), looked]).toEqual([REFUSED, []]);
  });

  it("judgeFindPermission refuses a Read from a provider other than Claude", async () => {
    await writeFile(result(), "{}");
    const request = { ...fakePermissionRequest("Read", { input: { file_path: result() } }), provider: "codex" };
    expect(await judgeFindPermission(request, scope)).toEqual(REFUSED);
  });
});
