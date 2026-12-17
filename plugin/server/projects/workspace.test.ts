// PRJ-3, PRJ-5, PRJ-9 (BT-4/T-0099): each project has one Paseo workspace, made on first use with the
// project's real folder and title and recorded in the project file; a recorded workspace is reused only
// when Paseo still has it, active, in exactly that folder; rename and archive reach only the project's own
// workspace. Synthetic folders under a unique temporary folder and the typed workspaces fake only.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ProjectFile, serializeProjectFile } from "../../shared/projects";
import { PROJECT_OPEN_REFUSALS, projectsArchiveRpc, projectsOpenRpc, projectsRenameRpc, WORKSPACE_NOT_UPDATED } from "../../shared/projects-rpc";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { FolderResolution } from "../notes-read";
import { createFakeServer, createFakeWorkspaces, fakeWorkspaceDescriptor } from "../testing/fake-paseo";
import { createArchiveProjectHandler, createProject, createRenameProjectHandler, nodeProjectStoreDeps, type ProjectStoreDeps, readProject } from "./store";
import {
  createOpenProjectHandler,
  ensureProjectWorkspace,
  isProjectWorkspace,
  nodeWorkspaceDeps,
  WORKSPACE_LEFT_LINE,
  type WorkspaceDeps,
  workspaceFollowUps,
} from "./workspace";

const POSIX_ONLY = process.platform === "win32";
const NOW = "2026-12-04T16:00:00.000Z";
const projectDeps: ProjectStoreDeps = { ...nodeProjectStoreDeps, now: () => new Date(NOW) };

let tmp: string;
let root: string;
let alpha: string;
let beta: string;
let logged: string[];
let deps: WorkspaceDeps;

beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0099-workspace-")));
  root = path.join(tmp, "Zaki");
  await fsp.mkdir(path.join(root, "projects"), { recursive: true });
  expect((await createProject(root, "Alpha", projectDeps)).ok).toBe(true);
  expect((await createProject(root, "Beta", projectDeps)).ok).toBe(true);
  alpha = path.join(root, "projects", "alpha");
  beta = path.join(root, "projects", "beta");
  logged = [];
  deps = { projects: projectDeps, log: (line) => void logged.push(line), platform: process.platform };
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

/** Rewrites a project file with `change` applied, as a session or a hand edit could. */
async function editProject(slug: string, change: Partial<ProjectFile>): Promise<void> {
  const read = await readProject(root, slug, projectDeps);
  if (!read.ok) throw new Error("fixture: project unreadable");
  await fsp.writeFile(path.join(root, "projects", slug, "project.json"), serializeProjectFile({ ...read.project, ...change }));
}

async function recorded(slug: string): Promise<string | null> {
  const read = await readProject(root, slug, projectDeps);
  if (!read.ok) throw new Error("fixture: project unreadable");
  return read.project.workspace;
}

function handlerDeps() {
  const server = createFakeServer();
  const settings = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: root });
  const resolveFolder = async (folder: string): Promise<FolderResolution> => ({ ok: true, folder });
  return { settings, resolveFolder };
}

/** A promise with its resolve function, to hold a fake create open. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe("R3: isProjectWorkspace", () => {
  // path.resolve adds the current drive on Windows, where a full path without one is refused on purpose.
  const FOLDER = path.resolve(path.sep, "real", "Zaki", "projects", "alpha");
  const own = fakeWorkspaceDescriptor("wks_1", FOLDER, "Alpha");

  it("isProjectWorkspace accepts an active workspace whose folder is exactly the project's", () => {
    expect(isProjectWorkspace(own, FOLDER)).toBe(true);
  });

  it.each([
    ["Paseo no longer has it (null)", null],
    ["another project's folder", { ...own, workspaceDirectory: path.join(path.dirname(FOLDER), "beta") }],
    ["a folder inside the project's", { ...own, workspaceDirectory: path.join(FOLDER, "pages") }],
    ["the projects folder above it", { ...own, workspaceDirectory: path.dirname(FOLDER) }],
    // The descriptor's output type always carries a folder; Paseo's own client still checks for an empty one.
    ["an empty folder", { ...own, workspaceDirectory: "" }],
    ["a relative folder", { ...own, workspaceDirectory: path.join("projects", "alpha") }],
    // Built by hand: path.join would fold the ".." away.
    ["a folder with ..", { ...own, workspaceDirectory: FOLDER + path.sep + ".." + path.sep + "alpha" }],
    ["an archive under way", { ...own, archivingAt: "2026-12-04T16:28:32.000Z" }],
  ])("isProjectWorkspace refuses a workspace with %s", (_label, snapshot) => {
    expect(isProjectWorkspace(snapshot, FOLDER)).toBe(false);
  });

  it.skipIf(process.platform !== "darwin" && process.platform !== "linux")("isProjectWorkspace compares letter case exactly on macOS and Linux", () => {
    expect(isProjectWorkspace({ ...own, workspaceDirectory: FOLDER.replace("alpha", "Alpha") }, FOLDER)).toBe(false);
  });

  // Red-team S3 (orchestrator ruling 2026-12-04): the plugin runs on Windows too, so the comparison runs
  // here under Windows path rules too. The trailing-separator row pins what path.win32.relative gave when
  // measured (an empty answer, so a match).
  const WIN_FOLDER = "C:\\Users\\Sam\\Zaki\\projects\\alpha";
  const winOwn = fakeWorkspaceDescriptor("wks_1", WIN_FOLDER, "Alpha");
  it.each([
    ["letter case differs", "c:\\users\\sam\\zaki\\projects\\ALPHA", true],
    ["forward slashes against backslashes", "C:/Users/Sam/Zaki/projects/alpha", true],
    ["a trailing separator (measured: path.win32.relative answers empty)", WIN_FOLDER + "\\", true],
    ["the drive letter differs", "D:\\Users\\Sam\\Zaki\\projects\\alpha", false],
    ["another folder", "C:\\Users\\Sam\\Zaki\\projects\\beta", false],
  ])("isProjectWorkspace under Windows path rules: %s -> %s", (_label, directory, expected) => {
    expect(isProjectWorkspace({ ...winOwn, workspaceDirectory: directory }, WIN_FOLDER, path.win32)).toBe(expected);
  });

  it("isProjectWorkspace under Windows path rules accepts the exact folder (control)", () => {
    expect(isProjectWorkspace(winOwn, WIN_FOLDER, path.win32)).toBe(true);
  });
});

describe("PRJ-3: ensureProjectWorkspace", () => {
  it("the first use creates one workspace with the project's real folder and title, and records its id", async () => {
    const ws = createFakeWorkspaces();
    const result = await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    const created = ws.calls.filter((call) => call.op === "create");
    expect([result.ok && result.workspaceId, result.ok && result.created, created, await recorded("alpha"), await recorded("beta")]).toEqual([
      "wks_0000000000000001",
      true,
      [{ op: "create", options: { source: { kind: "directory", path: alpha }, title: "Alpha" } }],
      "wks_0000000000000001",
      null,
    ]);
  });

  it("a second use reuses the recorded workspace and creates none", async () => {
    const ws = createFakeWorkspaces();
    const first = await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    const second = await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    expect([ws.count("create"), first.ok && first.workspaceId, second.ok && second.workspaceId, second.ok && second.created, second.ok && second.handle.id]).toEqual([
      1,
      "wks_0000000000000001",
      "wks_0000000000000001",
      false,
      "wks_0000000000000001",
    ]);
  });

  it("a recorded workspace in the project's folder, made earlier, is reused and its handle is the one refreshed", async () => {
    const ws = createFakeWorkspaces();
    const id = ws.add(alpha, "Alpha");
    await editProject("alpha", { workspace: id });
    const result = await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    expect([ws.count("create"), result.ok && result.workspaceId, result.ok && result.handle.current()?.workspaceDirectory]).toEqual([0, id, alpha]);
  });

  it.each([
    ["Paseo never had", "wks_00000000deadbeef"],
    ["is archived", "archived"],
    ["is being archived", "archiving"],
  ])("a recorded workspace Paseo %s gets a new workspace, recorded in its place", async (_label, kind) => {
    const ws = createFakeWorkspaces();
    const old = kind === "archived" ? ws.add(alpha, "Alpha", { archived: true }) : kind === "archiving" ? ws.add(alpha, "Alpha", { archiving: true }) : kind;
    await editProject("alpha", { workspace: old });
    const result = await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    const fresh = result.ok ? result.workspaceId : "none";
    expect([ws.count("create"), fresh !== old, await recorded("alpha")]).toEqual([1, true, fresh]);
  });

  it("R3: a recorded id naming another project's workspace is ignored: a new one is made and the other is left alone", async () => {
    const ws = createFakeWorkspaces();
    const foreign = ws.add(beta, "Beta");
    await editProject("alpha", { workspace: foreign });
    const result = await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    expect([
      ws.count("create"),
      result.ok && result.workspaceId !== foreign,
      result.ok && result.handle.current()?.workspaceDirectory,
      ws.get(foreign),
      ws.calls.filter((call) => (call.op === "setTitle" || call.op === "archive") && call.workspaceId === foreign),
    ]).toEqual([1, true, alpha, { directory: beta, title: "Beta", archived: false, archiving: false }, []]);
  });

  it("two uses at once make one workspace", async () => {
    const ws = createFakeWorkspaces();
    const hold = deferred();
    ws.fault({ onCreate: () => hold.promise });
    const first = ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    const second = ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    hold.resolve();
    const results = await Promise.all([first, second]);
    expect([ws.count("create"), results.map((r) => r.ok && r.workspaceId)]).toEqual([1, ["wks_0000000000000001", "wks_0000000000000001"]]);
  });

  it("a reused workspace whose name differs from the project's title is renamed to it (the rename put right at next use)", async () => {
    const ws = createFakeWorkspaces();
    const id = ws.add(alpha, "Old name");
    await editProject("alpha", { workspace: id });
    const result = await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    expect([result.ok, ws.calls.filter((call) => call.op === "setTitle"), ws.get(id)?.title]).toEqual([true, [{ op: "setTitle", workspaceId: id, title: "Alpha" }], "Alpha"]);
  });

  it("a failed rename of a reused workspace does not stop its use", async () => {
    const ws = createFakeWorkspaces();
    const id = ws.add(alpha, "Old name");
    await editProject("alpha", { workspace: id });
    ws.fault({ setTitle: new Error("daemon said no") });
    const result = await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    expect([result.ok && result.workspaceId, ws.count("create")]).toEqual([id, 0]);
  });

  it("a reused workspace already named as the project is not renamed", async () => {
    const ws = createFakeWorkspaces();
    await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    expect(ws.count("setTitle")).toBe(0);
  });

  it("R4: an archived project is refused and no workspace is made or touched", async () => {
    const ws = createFakeWorkspaces();
    await editProject("alpha", { status: "archived" });
    expect([await ensureProjectWorkspace(root, "alpha", ws.paseo, deps), ws.calls]).toEqual([{ ok: false, reason: "project-archived" }, []]);
  });

  it.each([
    ["no folder", "gamma", "not-found"],
    ["a slug of the wrong shape", "../alpha", "bad-slug"],
    ["a slug in another letter case", "Alpha", "bad-slug"],
  ])("a project with %s is refused as missing and Paseo is not called", async (_label, slug, store) => {
    const ws = createFakeWorkspaces();
    expect([await ensureProjectWorkspace(root, slug, ws.paseo, deps), ws.calls]).toEqual([{ ok: false, reason: "project-missing", store }, []]);
  });

  it("a project folder whose project file does not parse is refused as missing and Paseo is not called", async () => {
    const ws = createFakeWorkspaces();
    await fsp.writeFile(path.join(alpha, "project.json"), "{not json");
    expect([await ensureProjectWorkspace(root, "alpha", ws.paseo, deps), ws.calls]).toEqual([{ ok: false, reason: "project-missing", store: "not-a-project" }, []]);
  });

  it.skipIf(POSIX_ONLY)("a project folder that is a link to a folder outside the Zaki folder is refused and Paseo is not called (POSIX symlink)", async () => {
    const ws = createFakeWorkspaces();
    const outside = path.join(tmp, "outside");
    await fsp.cp(alpha, outside, { recursive: true });
    await fsp.rm(alpha, { recursive: true });
    await fsp.symlink(outside, alpha);
    expect([await ensureProjectWorkspace(root, "alpha", ws.paseo, deps), ws.calls]).toEqual([{ ok: false, reason: "project-missing", store: "outside-zaki-folder" }, []]);
  });

  it.skipIf(POSIX_ONLY)("a projects folder that is a link is refused and Paseo is not called (POSIX symlink)", async () => {
    const ws = createFakeWorkspaces();
    const outside = path.join(tmp, "outside-projects");
    await fsp.rename(path.join(root, "projects"), outside);
    await fsp.symlink(outside, path.join(root, "projects"));
    expect([await ensureProjectWorkspace(root, "alpha", ws.paseo, deps), ws.calls]).toEqual([{ ok: false, reason: "project-missing", store: "outside-zaki-folder" }, []]);
  });

  it("a workspace create Paseo refuses gives workspace-failed and leaves the project file byte-identical", async () => {
    const ws = createFakeWorkspaces();
    const before = await fsp.readFile(path.join(alpha, "project.json"));
    ws.fault({ create: new Error("Directory not found: /Users/someone/secret") });
    const result = await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    expect([result, (await fsp.readFile(path.join(alpha, "project.json"))).equals(before)]).toEqual([{ ok: false, reason: "workspace-failed" }, true]);
  });

  it("a refresh that fails gives workspace-failed and makes no new workspace (a daemon error is not an unknown workspace)", async () => {
    const ws = createFakeWorkspaces();
    const id = ws.add(alpha, "Alpha");
    await editProject("alpha", { workspace: id });
    ws.fault({ refreshThrows: new Error("socket closed") });
    expect([await ensureProjectWorkspace(root, "alpha", ws.paseo, deps), ws.count("create"), await recorded("alpha")]).toEqual([
      { ok: false, reason: "workspace-failed" },
      0,
      id,
    ]);
  });

  it("Q-B: a new workspace Paseo placed in another folder is refused, not recorded, and logged by lengths and platform only", async () => {
    const elsewhere = path.join(tmp, "Elsewhere", "alpha");
    const ws = createFakeWorkspaces({ reportDirectory: () => elsewhere });
    const result = await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    expect([result, await recorded("alpha"), logged]).toEqual([
      { ok: false, reason: "workspace-elsewhere" },
      null,
      [`zaki-paseo: Paseo placed a new project workspace in another folder (expected ${alpha.length} characters, got ${elsewhere.length}; platform ${process.platform})`],
    ]);
  });

  // Red-team S1 (orchestrator ruling 2026-12-04): a workspace this call made and then refused is archived,
  // best effort, so a refused Start or Open leaves nothing in his sidebar.
  it("S1: the Q-B refusal archives exactly the workspace it just made", async () => {
    const ws = createFakeWorkspaces({ reportDirectory: (given) => given + "-x" });
    await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    expect([ws.calls.filter((call) => call.op === "archive"), ws.get("wks_0000000000000001")?.archived]).toEqual([
      [{ op: "archive", workspaceId: "wks_0000000000000001" }],
      true,
    ]);
  });

  it("S1: a project file that cannot be written after the create archives exactly the workspace it just made", async () => {
    const ws = createFakeWorkspaces();
    const failing = { ...projectDeps, fs: { ...projectDeps.fs, rename: async () => Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" })) } };
    const result = await ensureProjectWorkspace(root, "alpha", ws.paseo, { ...deps, projects: failing });
    expect([result, ws.calls.filter((call) => call.op === "archive"), ws.get("wks_0000000000000001")?.archived]).toEqual([
      { ok: false, reason: "unwritable", code: "EACCES" },
      [{ op: "archive", workspaceId: "wks_0000000000000001" }],
      true,
    ]);
  });

  it("S1: a new id of a shape the project file cannot hold is refused and that workspace archived", async () => {
    const ws = createFakeWorkspaces({ idFor: () => "wks bad/id" });
    const result = await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    expect([result, ws.calls.filter((call) => call.op === "archive"), await recorded("alpha")]).toEqual([
      { ok: false, reason: "workspace-failed" },
      [{ op: "archive", workspaceId: "wks bad/id" }],
      null,
    ]);
  });

  it("S1: an archive that throws is logged by one fixed line and the refusal is unchanged", async () => {
    const ws = createFakeWorkspaces({ reportDirectory: (given) => given + "-x" });
    ws.fault({ archiveThrows: new Error("/Users/someone/secret") });
    const result = await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    expect([result, logged.slice(1)]).toEqual([{ ok: false, reason: "workspace-elsewhere" }, [WORKSPACE_LEFT_LINE]]);
  });

  it("S1: an archive Paseo answers with an error is logged by the same fixed line", async () => {
    const ws = createFakeWorkspaces({ reportDirectory: (given) => given + "-x" });
    ws.fault({ archiveError: "Workspace is busy: /Users/someone/secret" });
    await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    expect(logged.slice(1)).toEqual([WORKSPACE_LEFT_LINE]);
  });

  it("S1 control: a reused workspace is never archived when a later step refuses", async () => {
    const ws = createFakeWorkspaces();
    await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    const failing = { ...projectDeps, fs: { ...projectDeps.fs, rename: async () => Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" })) } };
    // The second use reuses the recorded workspace, writes nothing, and must archive nothing.
    const second = await ensureProjectWorkspace(root, "alpha", ws.paseo, { ...deps, projects: failing });
    expect([second.ok && second.created, ws.count("archive"), ws.get("wks_0000000000000001")?.archived]).toEqual([false, 0, false]);
  });

  it("S1 control: a refused Start or Open on a refused project file archives nothing it did not make", async () => {
    const ws = createFakeWorkspaces();
    const other = ws.add(alpha, "Alpha");
    await editProject("alpha", { workspace: other, status: "archived" });
    await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    expect([ws.count("archive"), ws.get(other)?.archived]).toEqual([0, false]);
  });

  it("Q-B: the log line names no path", async () => {
    const ws = createFakeWorkspaces({ reportDirectory: (given) => given + "-x" });
    await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    expect([logged.length, logged.some((line) => line.includes(tmp) || line.includes("alpha"))]).toEqual([1, false]);
  });

  it("a project file that cannot be written after the create answers unwritable", async () => {
    const ws = createFakeWorkspaces();
    const failing = { ...projectDeps, fs: { ...projectDeps.fs, rename: async () => Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" })) } };
    const result = await ensureProjectWorkspace(root, "alpha", ws.paseo, { ...deps, projects: failing });
    expect([result, ws.count("create")]).toEqual([{ ok: false, reason: "unwritable", code: "EACCES" }, 1]);
  });

  it("the default deps log through the plugin log and read the real platform", () => {
    expect([nodeWorkspaceDeps.platform, nodeWorkspaceDeps.projects]).toEqual([process.platform, nodeProjectStoreDeps]);
  });
});

describe("PRJ-3: rename and archive reach the project's own workspace", () => {
  async function project(slug: string): Promise<{ project: ProjectFile; folder: string }> {
    const read = await readProject(root, slug, projectDeps);
    if (!read.ok) throw new Error("fixture: project unreadable");
    return { project: read.project, folder: read.folder };
  }

  it("rename sets the title of the project's own workspace", async () => {
    const ws = createFakeWorkspaces();
    const id = ws.add(alpha, "Alpha");
    await editProject("alpha", { workspace: id, title: "Alpha Two" });
    const { project: p, folder } = await project("alpha");
    expect([await workspaceFollowUps.rename(p, folder, ws.paseo), ws.get(id)?.title]).toEqual([{ updated: true }, "Alpha Two"]);
  });

  it.each([
    ["another project's workspace", "foreign"],
    ["an archived workspace", "archived"],
    ["an id Paseo never had", "unknown"],
  ])("rename leaves %s alone and reports the project as updated", async (_label, kind) => {
    const ws = createFakeWorkspaces();
    const id = kind === "foreign" ? ws.add(beta, "Beta") : kind === "archived" ? ws.add(alpha, "Alpha", { archived: true }) : "wks_00000000deadbeef";
    await editProject("alpha", { workspace: id, title: "Alpha Two" });
    const { project: p, folder } = await project("alpha");
    expect([await workspaceFollowUps.rename(p, folder, ws.paseo), ws.count("setTitle"), ws.count("archive")]).toEqual([{ updated: true }, 0, 0]);
  });

  it("rename with no recorded workspace calls Paseo not at all", async () => {
    const ws = createFakeWorkspaces();
    const { project: p, folder } = await project("alpha");
    expect([await workspaceFollowUps.rename(p, folder, ws.paseo), ws.calls]).toEqual([{ updated: true }, []]);
  });

  it.each([
    ["the rename throws", { setTitle: new Error("no") }],
    ["the refresh throws", { refreshThrows: new Error("no") }],
  ])("rename reports not updated when %s", async (_label, fault) => {
    const ws = createFakeWorkspaces();
    const id = ws.add(alpha, "Alpha");
    await editProject("alpha", { workspace: id, title: "Alpha Two" });
    const { project: p, folder } = await project("alpha");
    ws.fault(fault);
    expect(await workspaceFollowUps.rename(p, folder, ws.paseo)).toEqual({ updated: false });
  });

  it("archive archives the project's own workspace", async () => {
    const ws = createFakeWorkspaces();
    const id = ws.add(alpha, "Alpha");
    await editProject("alpha", { workspace: id, status: "archived" });
    const { project: p, folder } = await project("alpha");
    expect([await workspaceFollowUps.archive(p, folder, ws.paseo), ws.get(id)?.archived]).toEqual([{ updated: true }, true]);
  });

  it.each([
    ["another project's workspace", "foreign"],
    ["an archived workspace", "archived"],
    ["an id Paseo never had", "unknown"],
  ])("archive leaves %s alone and reports the project as updated (R2, R3)", async (_label, kind) => {
    const ws = createFakeWorkspaces();
    const id = kind === "foreign" ? ws.add(beta, "Beta") : kind === "archived" ? ws.add(alpha, "Alpha", { archived: true }) : "wks_00000000deadbeef";
    await editProject("alpha", { workspace: id, status: "archived" });
    const { project: p, folder } = await project("alpha");
    expect([await workspaceFollowUps.archive(p, folder, ws.paseo), ws.count("archive"), kind === "foreign" ? ws.get(id)?.archived : false]).toEqual([{ updated: true }, 0, false]);
  });

  it("R2: an archive Paseo answers with Workspace not found counts as archived", async () => {
    const ws = createFakeWorkspaces();
    const id = ws.add(alpha, "Alpha");
    await editProject("alpha", { workspace: id, status: "archived" });
    const { project: p, folder } = await project("alpha");
    ws.fault({ archiveError: `Workspace not found: ${id}` });
    expect([await workspaceFollowUps.archive(p, folder, ws.paseo), ws.count("archive")]).toEqual([{ updated: true }, 1]);
  });

  it.each([
    ["the archive answers another error", { archiveError: "Workspace is busy" }],
    ["the archive throws", { archiveThrows: new Error("no") }],
    ["the refresh throws", { refreshThrows: new Error("no") }],
  ])("archive reports not updated when %s", async (_label, fault) => {
    const ws = createFakeWorkspaces();
    const id = ws.add(alpha, "Alpha");
    await editProject("alpha", { workspace: id, status: "archived" });
    const { project: p, folder } = await project("alpha");
    ws.fault(fault);
    expect(await workspaceFollowUps.archive(p, folder, ws.paseo)).toEqual({ updated: false });
  });

  it("the rename handler renames the project, then its workspace", async () => {
    const ws = createFakeWorkspaces();
    await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    const result = await createRenameProjectHandler(handlerDeps(), workspaceFollowUps, projectDeps)({ slug: "alpha", title: "Alpha Two" }, { paseo: ws.paseo });
    expect([result.ok && result.project.title, "workspace" in result, ws.get("wks_0000000000000001")?.title]).toEqual(["Alpha Two", false, "Alpha Two"]);
  });

  it("the rename handler keeps the new title and says so in a fixed sentence when Paseo cannot rename the workspace", async () => {
    const ws = createFakeWorkspaces();
    await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    ws.fault({ setTitle: new Error("/Users/someone/secret") });
    const result = await createRenameProjectHandler(handlerDeps(), workspaceFollowUps, projectDeps)({ slug: "alpha", title: "Alpha Two" }, { paseo: ws.paseo });
    const read = await readProject(root, "alpha", projectDeps);
    expect([result, projectsRenameRpc.output.safeParse(result).success, read.ok && read.project.title]).toEqual([
      { ok: true, project: expect.objectContaining({ title: "Alpha Two" }), workspace: "not-updated", message: WORKSPACE_NOT_UPDATED.rename },
      true,
      "Alpha Two",
    ]);
  });

  it("the archive handler archives the project, then its workspace", async () => {
    const ws = createFakeWorkspaces();
    await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    const result = await createArchiveProjectHandler(handlerDeps(), workspaceFollowUps, projectDeps)({ slug: "alpha" }, { paseo: ws.paseo });
    expect([result.ok && result.project.status, "workspace" in result, ws.get("wks_0000000000000001")?.archived]).toEqual(["archived", false, true]);
  });

  it("the archive handler keeps the project archived and says so in a fixed sentence when Paseo cannot archive the workspace", async () => {
    const ws = createFakeWorkspaces();
    await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    ws.fault({ archiveThrows: new Error("/Users/someone/secret") });
    const result = await createArchiveProjectHandler(handlerDeps(), workspaceFollowUps, projectDeps)({ slug: "alpha" }, { paseo: ws.paseo });
    expect([result, projectsArchiveRpc.output.safeParse(result).success]).toEqual([
      { ok: true, project: expect.objectContaining({ status: "archived" }), workspace: "not-updated", message: WORKSPACE_NOT_UPDATED.archive },
      true,
    ]);
  });

  it("the archive handler refuses General before Paseo is called", async () => {
    const ws = createFakeWorkspaces();
    expect((await createProject(root, "General", projectDeps)).ok).toBe(true);
    const result = await createArchiveProjectHandler(handlerDeps(), workspaceFollowUps, projectDeps)({ slug: "general" }, { paseo: ws.paseo });
    expect([result.ok === false && result.reason, ws.calls]).toEqual(["general-cannot-archive", []]);
  });

  it("an archived project's workspace is replaced at the first use after unarchive (PRJ-3)", async () => {
    const ws = createFakeWorkspaces();
    await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    await createArchiveProjectHandler(handlerDeps(), workspaceFollowUps, projectDeps)({ slug: "alpha" }, { paseo: ws.paseo });
    await editProject("alpha", { status: "active" });
    const result = await ensureProjectWorkspace(root, "alpha", ws.paseo, deps);
    expect([result.ok && result.workspaceId, ws.count("create"), await recorded("alpha")]).toEqual(["wks_0000000000000002", 2, "wks_0000000000000002"]);
  });
});

describe("PRJ-9, R7: projects.open", () => {
  it("projects.open makes the workspace and answers its id only", async () => {
    const ws = createFakeWorkspaces();
    const result = await createOpenProjectHandler(handlerDeps(), deps)({ slug: "alpha" }, { paseo: ws.paseo });
    expect([result, projectsOpenRpc.output.safeParse(result).success]).toEqual([{ ok: true, workspaceId: "wks_0000000000000001" }, true]);
  });

  it("projects.open's success answer cannot carry a path (strict schema)", () => {
    expect(projectsOpenRpc.output.safeParse({ ok: true, workspaceId: "wks_1", folder: alpha }).success).toBe(false);
  });

  it("projects.open refuses an archived project with its fixed sentence and calls Paseo not at all", async () => {
    const ws = createFakeWorkspaces();
    await editProject("alpha", { status: "archived" });
    const result = await createOpenProjectHandler(handlerDeps(), deps)({ slug: "alpha" }, { paseo: ws.paseo });
    expect([result, ws.calls]).toEqual([{ ok: false, reason: "project-archived", message: PROJECT_OPEN_REFUSALS["project-archived"] }, []]);
  });

  it.each([
    ["workspace-failed", { create: new Error("/Users/someone/secret") }, {}],
    ["workspace-elsewhere", {}, { reportDirectory: (given: string) => given + "-x" }],
  ] as const)("projects.open answers %s with its fixed sentence", async (reason, fault, options) => {
    const ws = createFakeWorkspaces(options);
    ws.fault(fault);
    const result = await createOpenProjectHandler(handlerDeps(), deps)({ slug: "alpha" }, { paseo: ws.paseo });
    expect([result, projectsOpenRpc.output.safeParse(result).success]).toEqual([{ ok: false, reason, message: PROJECT_OPEN_REFUSALS[reason] }, true]);
  });

  it("projects.open answers not-found for a project with no folder", async () => {
    const ws = createFakeWorkspaces();
    expect([await createOpenProjectHandler(handlerDeps(), deps)({ slug: "gamma" }, { paseo: ws.paseo }), ws.calls]).toEqual([{ ok: false, reason: "not-found" }, []]);
  });

  it.each([{ slug: "../alpha" }, { slug: "Alpha" }, { slug: "alpha", extra: 1 }, {}])("projects.open refuses the input %j before any read or Paseo call", async (input) => {
    const ws = createFakeWorkspaces();
    await expect(createOpenProjectHandler(handlerDeps(), deps)(input, { paseo: ws.paseo })).rejects.toThrow();
    expect(ws.calls).toEqual([]);
  });
});
