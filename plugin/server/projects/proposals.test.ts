// PRJ-6, PRJ-7 (BT-4/T-0103): the proposals file only the plugin writes, and his accept and dismiss. A
// proposals file that cannot be read refuses and is never rewritten; a refusal leaves every file
// byte-identical. Synthetic folders only; every expected value is typed out here.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ProjectFile, serializeProjectFile } from "../../shared/projects";
import { PROPOSAL_REFUSALS, PROPOSALS_FILE, type ProjectProposal } from "../../shared/projects-rpc";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { Task } from "../../shared/tasks";
import type { FolderResolution } from "../notes-read";
import { createFakeServer, createFakeWorkspaces } from "../testing/fake-paseo";
import { withTaskWriteLock } from "../tasks/lock";
import { readTask, writeTask } from "../tasks/store";
import {
  acceptProposal,
  createAcceptProposalHandler,
  createDismissProposalHandler,
  createListProposalsHandler,
  dismissProposal,
  ensureProposalsFile,
  MAX_PROPOSALS_FILE_BYTES,
  nodeProposalsDeps,
  type ProposalsDeps,
  readProposals,
  writeProposals,
} from "./proposals";
import { createRenameProjectHandler, listProjects, nodeProjectStoreDeps, readProject } from "./store";
import { workspaceFollowUps } from "./workspace";

const posixIt = it.skipIf(process.platform === "win32");
const NOW = "2026-12-05T09:00:00.000Z";
const CREATED = "2026-12-04T12:00:00.000Z";
const deps: ProposalsDeps = {
  ...nodeProposalsDeps,
  now: () => new Date(NOW),
  projects: { ...nodeProjectStoreDeps, now: () => new Date(NOW) },
};

const P1 = "p-00000000000a";
const P2 = "p-00000000000b";
const P3 = "p-00000000000c";
const NOTE = "sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md";

const proposal = (id: string, title: string, status: ProjectProposal["status"] = "open"): ProjectProposal => ({
  id,
  title,
  reason: `Several notes are about ${title}.`,
  sources: [{ note: NOTE, link: "https://mail.example.test/m/1" }],
  status,
  created: CREATED,
});

const BASE: Task = {
  id: "t-000000000001",
  title: "Book the movers",
  status: "triage",
  created: CREATED,
  updated: CREATED,
  due: null,
  sources: [{ note: NOTE, link: "https://mail.example.test/m/1", quote: "Can you book the movers?", author: "Sam Example" }],
  related: [],
  session: null,
  rejectReason: null,
  rejectNote: null,
  project: null,
  proposed_project: P1,
  brief: "Sam asked.",
  nextStep: "Call the movers.",
};

let tmp: string;
let root: string;
const statePath = () => path.join(root, "state", PROPOSALS_FILE);

const projectFile = (slug: string, title: string): ProjectFile => ({
  title,
  slug,
  status: "active",
  created: CREATED,
  updated: CREATED,
  workspace: null,
});

async function seedProject(slug: string, title: string): Promise<void> {
  await fsp.mkdir(path.join(root, "projects", slug, "pages"), { recursive: true });
  await fsp.writeFile(path.join(root, "projects", slug, "project.json"), serializeProjectFile(projectFile(slug, title)));
}

async function seedProposals(proposals: ProjectProposal[]): Promise<void> {
  await fsp.writeFile(statePath(), JSON.stringify({ schema: 1, proposals }, null, 2) + "\n");
}

async function seedTask(extra: Partial<Task>): Promise<Task> {
  const task = { ...BASE, ...extra };
  expect(await writeTask(root, task)).toEqual({ ok: true });
  return task;
}

async function storedProposals(): Promise<unknown> {
  return JSON.parse(await fsp.readFile(statePath(), "utf8"));
}

/** Every entry under the temporary folder with its kind and bytes (a link by its target, never followed). */
async function snapshot(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(rel: string) {
    for (const name of (await fsp.readdir(path.join(tmp, rel))).sort()) {
      const relName = rel === "" ? name : `${rel}/${name}`;
      const full = path.join(tmp, relName);
      const stats = await fsp.lstat(full);
      if (stats.isSymbolicLink()) out[relName] = `link:${await fsp.readlink(full)}`;
      else if (stats.isDirectory()) {
        out[relName] = "dir";
        await walk(relName);
      } else out[relName] = (await fsp.readFile(full)).toString("utf8");
    }
  }
  await walk("");
  return out;
}

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0103-proposals-"));
  root = path.join(tmp, "Zaki");
  await fsp.mkdir(path.join(root, "tasks"), { recursive: true });
  await fsp.mkdir(path.join(root, "state"), { recursive: true });
  await seedProject("general", "General");
});
afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

const UNREADABLE = { ok: false, reason: "proposals-unreadable", message: PROPOSAL_REFUSALS["proposals-unreadable"] };
const NOT_OPEN = { ok: false, reason: "proposal-not-open", message: PROPOSAL_REFUSALS["proposal-not-open"] };

describe("PRJ-6: the proposals file", () => {
  it("the refusal sentences are fixed text the board shows as sent (T-0104)", () => {
    expect(PROPOSAL_REFUSALS).toEqual({
      "proposals-unreadable":
        "Project suggestions are paused: Zaki cannot read its suggestions file (state/project-proposals.json in the Zaki folder). Compile suggests no new project until that file is a plain file Zaki can read.",
      "proposal-not-open": "This suggestion was already accepted or dismissed, or is no longer in the suggestions file.",
    });
  });

  it("the proposals file is state/project-proposals.json, read at most 1 MiB", () => {
    expect([PROPOSALS_FILE, MAX_PROPOSALS_FILE_BYTES]).toEqual(["project-proposals.json", 1024 * 1024]);
  });

  it("readProposals reads a missing file as no proposals", async () => {
    expect(await readProposals(root, deps.fs)).toEqual({ ok: true, proposals: [] });
  });

  it("readProposals reads every stored proposal in its order", async () => {
    await seedProposals([proposal(P1, "Flat move"), proposal(P2, "Garden", "dismissed")]);
    expect(await readProposals(root, deps.fs)).toEqual({ ok: true, proposals: [proposal(P1, "Flat move"), proposal(P2, "Garden", "dismissed")] });
  });

  it.each([
    ["text that is not JSON", "{"],
    ["another schema version", JSON.stringify({ schema: 2, proposals: [] })],
    ["a proposal with a bad id", JSON.stringify({ schema: 1, proposals: [{ ...proposal(P1, "Flat move"), id: "p-XYZ" }] })],
    ["a proposal with a bidirectional control in its title", JSON.stringify({ schema: 1, proposals: [proposal(P1, "Flat ‮move")] })],
    ["an unknown key", JSON.stringify({ schema: 1, proposals: [], extra: true })],
  ])("readProposals refuses %s", async (_, text) => {
    await fsp.writeFile(statePath(), text);
    expect(await readProposals(root, deps.fs)).toEqual({ ok: false });
  });

  it("readProposals refuses a file over 1 MiB", async () => {
    await fsp.writeFile(statePath(), JSON.stringify({ schema: 1, proposals: [] }) + " ".repeat(MAX_PROPOSALS_FILE_BYTES));
    expect(await readProposals(root, deps.fs)).toEqual({ ok: false });
  });

  it("readProposals refuses a folder at the file's name", async () => {
    await fsp.mkdir(statePath());
    expect(await readProposals(root, deps.fs)).toEqual({ ok: false });
  });

  posixIt("readProposals refuses a link at the file's name, though its target is a valid file (POSIX only)", async () => {
    const outside = path.join(tmp, "outside.json");
    await fsp.writeFile(outside, JSON.stringify({ schema: 1, proposals: [] }));
    await fsp.symlink(outside, statePath());
    expect(await readProposals(root, deps.fs)).toEqual({ ok: false });
  });

  posixIt("readProposals refuses a file with a second name (POSIX only)", async () => {
    await seedProposals([]);
    await fsp.link(statePath(), path.join(tmp, "second-name.json"));
    expect(await readProposals(root, deps.fs)).toEqual({ ok: false });
  });

  posixIt("readProposals refuses a state folder that is a link out of the Zaki folder (POSIX only)", async () => {
    await fsp.rm(path.join(root, "state"), { recursive: true });
    await fsp.mkdir(path.join(tmp, "elsewhere"));
    await fsp.writeFile(path.join(tmp, "elsewhere", PROPOSALS_FILE), JSON.stringify({ schema: 1, proposals: [] }));
    await fsp.symlink(path.join(tmp, "elsewhere"), path.join(root, "state"));
    expect(await readProposals(root, deps.fs)).toEqual({ ok: false });
  });

  it("writeProposals writes the file whole, and readProposals reads back what it wrote", async () => {
    await writeProposals(root, deps.fs, deps.now, [proposal(P1, "Flat move")]);
    expect([await storedProposals(), await readProposals(root, deps.fs)]).toEqual([
      { schema: 1, proposals: [proposal(P1, "Flat move")] },
      { ok: true, proposals: [proposal(P1, "Flat move")] },
    ]);
  });

  it("writeProposals makes the state folder when it is missing", async () => {
    await fsp.rm(path.join(root, "state"), { recursive: true });
    await writeProposals(root, deps.fs, deps.now, [proposal(P1, "Flat move")]);
    expect(await storedProposals()).toEqual({ schema: 1, proposals: [proposal(P1, "Flat move")] });
  });

  it("writeProposals throws on a proposal that does not parse, and writes nothing", async () => {
    await expect(writeProposals(root, deps.fs, deps.now, [{ ...proposal(P1, "Flat move"), title: "" }])).rejects.toThrow();
    await expect(fsp.access(statePath())).rejects.toMatchObject({ code: "ENOENT" });
  });
});

// Red-team round 1, S1: the compile makes the file before its session reads it (server/compile/run.ts).
describe("PRJ-6: ensureProposalsFile", () => {
  const EMPTY = '{\n  "schema": 1,\n  "proposals": []\n}\n';

  it("ensureProposalsFile makes the state folder and an empty file when both are missing", async () => {
    await fsp.rm(path.join(root, "state"), { recursive: true });
    expect([await ensureProposalsFile(root, deps.fs, deps.now), await fsp.readFile(statePath(), "utf8")]).toEqual([true, EMPTY]);
  });

  it("ensureProposalsFile refuses a file with a second name and leaves both names as they were", async () => {
    await seedProposals([proposal(P1, "Flat move")]);
    await fsp.link(statePath(), path.join(tmp, "second-name.json"));
    const before = await snapshot();
    expect(await ensureProposalsFile(root, deps.fs, deps.now)).toBe(false);
    expect(await snapshot()).toEqual(before);
  });

  it("ensureProposalsFile refuses, and writes nothing, when the file cannot be checked", async () => {
    const fs = { ...deps.fs, lstat: async (file: string) => (file === statePath() ? Promise.reject(Object.assign(new Error("x"), { code: "EIO" })) : deps.fs.lstat(file)) };
    expect(await ensureProposalsFile(root, fs, deps.now)).toBe(false);
    await expect(fsp.access(statePath())).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("ensureProposalsFile refuses when the empty file cannot be written", async () => {
    const fs = { ...deps.fs, writeFile: async () => Promise.reject(Object.assign(new Error("x"), { code: "EACCES" })) };
    expect(await ensureProposalsFile(root, fs, deps.now)).toBe(false);
  });
});

describe("PRJ-7: accept", () => {
  it("acceptProposal creates the project with the proposal's title and gives it to every task naming the proposal with no project", async () => {
    await seedProposals([proposal(P1, "Flat move"), proposal(P2, "Garden")]);
    const triage = await seedTask({ id: "t-000000000001", status: "triage" });
    const done = await seedTask({ id: "t-000000000002", status: "done" });
    const result = await acceptProposal(root, P1, undefined, deps);
    expect(result).toEqual({
      ok: true,
      project: { title: "Flat move", slug: "flat-move", status: "active", created: NOW, updated: NOW, workspace: null },
      tasks: { updated: 2, failed: 0 },
    });
    expect([await readTask(root, triage.id), await readTask(root, done.id)]).toEqual([
      { ok: true, task: { ...triage, project: "flat-move", proposed_project: null, updated: NOW } },
      { ok: true, task: { ...done, project: "flat-move", proposed_project: null, updated: NOW } },
    ]);
  });

  it("acceptProposal marks only that proposal accepted", async () => {
    await seedProposals([proposal(P1, "Flat move"), proposal(P2, "Garden")]);
    await acceptProposal(root, P1, undefined, deps);
    expect(await storedProposals()).toEqual({ schema: 1, proposals: [proposal(P1, "Flat move", "accepted"), proposal(P2, "Garden")] });
  });

  it("acceptProposal creates the project with his edited title, cleaned to one line", async () => {
    await seedProposals([proposal(P1, "Flat move")]);
    const result = await acceptProposal(root, P1, "  Moving   to\nthe new flat ", deps);
    const read = await readProject(root, "moving-to-the-new-flat");
    expect([result.ok && result.project.title, read.ok && read.project.title]).toEqual(["Moving to the new flat", "Moving to the new flat"]);
  });

  it("acceptProposal leaves a task that has a project, a rejected task and a task naming another proposal unchanged", async () => {
    await seedProposals([proposal(P1, "Flat move"), proposal(P2, "Garden")]);
    await seedProject("q3-launch", "Q3 launch");
    const own = await seedTask({ id: "t-000000000001", project: "q3-launch" });
    const rejected = await seedTask({ id: "t-000000000002", status: "rejected", rejectReason: "not_mine" });
    const other = await seedTask({ id: "t-000000000003", proposed_project: P2 });
    const result = await acceptProposal(root, P1, undefined, deps);
    expect([result.ok && result.tasks, await readTask(root, own.id), await readTask(root, rejected.id), await readTask(root, other.id)]).toEqual([
      { updated: 0, failed: 0 },
      { ok: true, task: own },
      { ok: true, task: rejected },
      { ok: true, task: other },
    ]);
  });

  it.each([
    ["accepted", "accepted" as const],
    ["dismissed", "dismissed" as const],
  ])("acceptProposal refuses a proposal already %s and leaves every file unchanged", async (_, status) => {
    await seedProposals([proposal(P1, "Flat move", status)]);
    await seedTask({});
    const before = await snapshot();
    expect([await acceptProposal(root, P1, undefined, deps), await snapshot()]).toEqual([NOT_OPEN, before]);
  });

  it("acceptProposal refuses an id the file does not hold and leaves every file unchanged", async () => {
    await seedProposals([proposal(P1, "Flat move")]);
    const before = await snapshot();
    expect([await acceptProposal(root, P3, undefined, deps), await snapshot()]).toEqual([NOT_OPEN, before]);
  });

  it.each([["an empty title", "   "], ["a title of 61 characters", "t".repeat(61)]])("acceptProposal refuses %s and leaves every file unchanged", async (_, title) => {
    await seedProposals([proposal(P1, "Flat move")]);
    await seedTask({});
    const before = await snapshot();
    const result = await acceptProposal(root, P1, title, deps);
    expect([result.ok === false && result.reason, await snapshot()]).toEqual(["title-invalid", before]);
  });

  it("acceptProposal refuses when the proposals file cannot be read, creates no project and leaves it as it was", async () => {
    await fsp.writeFile(statePath(), "{ not json");
    await seedTask({});
    const before = await snapshot();
    expect([await acceptProposal(root, P1, undefined, deps), await snapshot()]).toEqual([UNREADABLE, before]);
  });

  it("acceptProposal refuses when projects/ cannot be used, and the proposal stays open", async () => {
    await seedProposals([proposal(P1, "Flat move")]);
    await fsp.rm(path.join(root, "projects"), { recursive: true });
    const result = await acceptProposal(root, P1, undefined, deps);
    expect([result.ok, await storedProposals()]).toEqual([false, { schema: 1, proposals: [proposal(P1, "Flat move")] }]);
  });

  it("acceptProposal takes a new slug when the title's slug is taken (PRJ-1)", async () => {
    await seedProposals([proposal(P1, "General")]);
    const result = await acceptProposal(root, P1, undefined, deps);
    expect(result.ok && result.project.slug).toBe("general-2");
  });
});

describe("PRJ-7: dismiss", () => {
  it("dismissProposal marks the proposal dismissed and clears it from every task naming it, keeping their project", async () => {
    await seedProposals([proposal(P1, "Flat move"), proposal(P2, "Garden")]);
    const a = await seedTask({ id: "t-000000000001" });
    const b = await seedTask({ id: "t-000000000002", status: "in_progress", session: "agent-1" });
    const other = await seedTask({ id: "t-000000000003", proposed_project: P2 });
    expect(await dismissProposal(root, P1, deps)).toEqual({ ok: true, tasks: { updated: 2, failed: 0 } });
    expect([await storedProposals(), await readTask(root, a.id), await readTask(root, b.id), await readTask(root, other.id)]).toEqual([
      { schema: 1, proposals: [proposal(P1, "Flat move", "dismissed"), proposal(P2, "Garden")] },
      { ok: true, task: { ...a, proposed_project: null, updated: NOW } },
      { ok: true, task: { ...b, proposed_project: null, updated: NOW } },
      { ok: true, task: other },
    ]);
  });

  it("dismissProposal creates no project", async () => {
    await seedProposals([proposal(P1, "Flat move")]);
    await dismissProposal(root, P1, deps);
    const listed = await listProjects(root);
    expect(listed.ok && listed.projects.map((p) => p.slug)).toEqual(["general"]);
  });

  it("dismissProposal leaves a rejected task naming the proposal unchanged", async () => {
    await seedProposals([proposal(P1, "Flat move")]);
    const rejected = await seedTask({ status: "rejected", rejectReason: "not_mine" });
    await dismissProposal(root, P1, deps);
    expect(await readTask(root, rejected.id)).toEqual({ ok: true, task: rejected });
  });

  it.each([["accepted" as const], ["dismissed" as const]])("dismissProposal refuses a proposal already %s and leaves every file unchanged", async (status) => {
    await seedProposals([proposal(P1, "Flat move", status)]);
    await seedTask({});
    const before = await snapshot();
    expect([await dismissProposal(root, P1, deps), await snapshot()]).toEqual([NOT_OPEN, before]);
  });

  it("dismissProposal refuses when the proposals file cannot be read and leaves it as it was", async () => {
    await fsp.writeFile(statePath(), JSON.stringify({ schema: 7 }));
    await seedTask({});
    const before = await snapshot();
    expect([await dismissProposal(root, P1, deps), await snapshot()]).toEqual([UNREADABLE, before]);
  });
});

describe("PRJ-6, PRJ-7: the proposals handlers", () => {
  function handlerDeps() {
    const server = createFakeServer();
    const settings = server.registerSettings(zakiSettings);
    server.setSettingsValues(ZAKI_SETTINGS_ID, {});
    return { settings, resolveFolder: (): FolderResolution => ({ ok: true, folder: root }) };
  }

  it("proposals.list answers every stored proposal", async () => {
    await seedProposals([proposal(P1, "Flat move"), proposal(P2, "Garden", "dismissed")]);
    expect(await createListProposalsHandler(handlerDeps(), deps)({})).toEqual({ ok: true, proposals: [proposal(P1, "Flat move"), proposal(P2, "Garden", "dismissed")] });
  });

  it("proposals.list answers its fixed sentence when the file cannot be read, so the board can say suggestions stopped", async () => {
    await fsp.writeFile(statePath(), "{");
    expect(await createListProposalsHandler(handlerDeps(), deps)({})).toEqual(UNREADABLE);
  });

  it("proposals.list answers settings-invalid when the folder cannot be resolved", async () => {
    const bad = { ...handlerDeps(), resolveFolder: (): FolderResolution => ({ ok: false, message: "no folder" }) };
    expect(await createListProposalsHandler(bad, deps)({})).toEqual({ ok: false, reason: "settings-invalid" });
  });

  it("proposals.accept accepts through its input, with an edited title", async () => {
    await seedProposals([proposal(P1, "Flat move")]);
    const result = await createAcceptProposalHandler(handlerDeps(), deps)({ id: P1, title: "New flat" });
    expect(result.ok && result.project.slug).toBe("new-flat");
  });

  it("proposals.dismiss dismisses through its input", async () => {
    await seedProposals([proposal(P1, "Flat move")]);
    expect(await createDismissProposalHandler(handlerDeps(), deps)({ id: P1 })).toEqual({ ok: true, tasks: { updated: 0, failed: 0 } });
  });

  it.each([["p-XYZ"], ["../p-00000000000a"], ["p-00000000000A"], [""]])("proposals.accept and proposals.dismiss refuse the id %j before reading anything", async (id) => {
    await expect(createAcceptProposalHandler(handlerDeps(), deps)({ id })).rejects.toMatchObject({ name: "ZodError" });
    await expect(createDismissProposalHandler(handlerDeps(), deps)({ id })).rejects.toMatchObject({ name: "ZodError" });
  });

  it("proposals.list refuses an input with a key", async () => {
    await expect(createListProposalsHandler(handlerDeps(), deps)({ status: "open" })).rejects.toMatchObject({ name: "ZodError" });
  });

  it("proposals.accept waits for a task change already running (the task write lock)", async () => {
    await seedProposals([proposal(P1, "Flat move")]);
    let release: () => void = () => {};
    const held = withTaskWriteLock(() => new Promise<void>((resolve) => (release = resolve)));
    const accepting = createAcceptProposalHandler(handlerDeps(), deps)({ id: P1 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const whileHeld = await listProjects(root);
    release();
    await held;
    await accepting;
    const after = await listProjects(root);
    expect([whileHeld.ok && whileHeld.projects.length, after.ok && after.projects.length]).toEqual([1, 2]);
  });

  // Sprint-wide lock order (orchestrator, BT-4): task write lock OUTER, project write lock INNER, never the
  // reverse. An accept holds both; a rename holds only the project lock; neither may wait on the other forever.
  it("an accept and a projects.rename started together both complete within 3 seconds (lock order)", async () => {
    await seedProposals([proposal(P1, "Flat move")]);
    const timeout = new Promise<"timed out">((resolve) => setTimeout(() => resolve("timed out"), 3000));
    const both = Promise.all([
      createAcceptProposalHandler(handlerDeps(), deps)({ id: P1 }),
      // T-0099: rename now takes the workspace follow-ups and the handler context (PRJ-3).
      createRenameProjectHandler(handlerDeps(), workspaceFollowUps, deps.projects)({ slug: "general", title: "General work" }, { paseo: createFakeWorkspaces().paseo }),
    ]);
    const outcome = await Promise.race([both, timeout]);
    expect(outcome === "timed out" ? outcome : outcome.map((r) => r.ok)).toEqual([true, true]);
  });

  it("proposals.dismiss waits for a task change already running (the task write lock)", async () => {
    await seedProposals([proposal(P1, "Flat move")]);
    let release: () => void = () => {};
    const held = withTaskWriteLock(() => new Promise<void>((resolve) => (release = resolve)));
    const dismissing = createDismissProposalHandler(handlerDeps(), deps)({ id: P1 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const whileHeld = await storedProposals();
    release();
    await held;
    await dismissing;
    expect([whileHeld, await storedProposals()]).toEqual([
      { schema: 1, proposals: [proposal(P1, "Flat move")] },
      { schema: 1, proposals: [proposal(P1, "Flat move", "dismissed")] },
    ]);
  });
});
