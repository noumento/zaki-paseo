// PRJ-4 (BT-4/T-0097): one call sets a task's project to an active project or to none, in any status but
// rejected, and clears its proposed project; it never changes the task's status, brief, next step or
// session. A refusal leaves every file byte-identical. Synthetic folders only.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ProjectFile, serializeProjectFile } from "../../shared/projects";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { Task, TaskStatus } from "../../shared/tasks";
import { TASK_SET_PROJECT_REFUSALS } from "../../shared/tasks-rpc";
import type { FolderResolution } from "../notes-read";
import { createFakeServer } from "../testing/fake-paseo";
import { withTaskWriteLock } from "./lock";
import { createSetProjectHandler, nodeSetProjectDeps, type SetProjectDeps, setTaskProject } from "./set-project";
import { readTask, writeTask } from "./store";

const POSIX_ONLY = process.platform === "win32";
const NOW = "2026-12-05T09:00:00.000Z";
const deps: SetProjectDeps = { ...nodeSetProjectDeps, now: () => new Date(NOW) };

const BASE: Task = {
  id: "t-0123456789ab",
  title: "Send Sam the signed invoice",
  status: "in_progress",
  created: "2026-12-04T10:00:00.000Z",
  updated: "2026-12-04T10:00:00.000Z",
  due: null,
  sources: [{ note: "sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md", link: "https://mail.example.test/m/1", quote: "Could you send it?", author: "Sam Example" }],
  related: [],
  session: "agent-1",
  rejectReason: null,
  rejectNote: null,
  project: null,
  proposed_project: "p-0123456789ab",
  brief: "Sam asked for the signed invoice.",
  nextStep: "Reply with the PDF.",
};
const ID = BASE.id;

let tmp: string;
let root: string;

const project = (slug: string, status: ProjectFile["status"] = "active"): ProjectFile => ({
  title: slug,
  slug,
  status,
  created: "2026-12-01T10:00:00.000Z",
  updated: "2026-12-01T10:00:00.000Z",
  workspace: null,
});

async function seedProject(slug: string, status: ProjectFile["status"] = "active"): Promise<void> {
  await fsp.mkdir(path.join(root, "projects", slug, "pages"), { recursive: true });
  await fsp.writeFile(path.join(root, "projects", slug, "project.json"), serializeProjectFile(project(slug, status)));
}

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0097-set-project-"));
  root = path.join(tmp, "Zaki");
  await fsp.mkdir(path.join(root, "tasks"), { recursive: true });
  await seedProject("general");
  await seedProject("q3-launch");
  await seedProject("old", "archived");
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

async function seed(extra: Partial<Task> = {}): Promise<Task> {
  const task = { ...BASE, ...extra };
  expect(await writeTask(root, task)).toEqual({ ok: true });
  return task;
}

/** Every entry under a folder with its kind and bytes (a link by its target, never followed). */
async function snapshot(dir: string = tmp): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(rel: string) {
    for (const name of (await fsp.readdir(path.join(dir, rel))).sort()) {
      const relName = rel === "" ? name : `${rel}/${name}`;
      const full = path.join(dir, relName);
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

describe("PRJ-4: setTaskProject", () => {
  it("setTaskProject sets an active project, clears the proposed project and changes nothing else", async () => {
    const task = await seed();
    const expected = { ...task, project: "q3-launch", proposed_project: null, updated: NOW };
    expect([await setTaskProject(root, ID, "q3-launch", deps), await readTask(root, ID)]).toEqual([
      { ok: true, task: expected },
      { ok: true, task: expected },
    ]);
  });

  it("setTaskProject clears a task's project with null, and clears the proposed project", async () => {
    const task = await seed({ project: "q3-launch" });
    const expected = { ...task, project: null, proposed_project: null, updated: NOW };
    expect([await setTaskProject(root, ID, null, deps), await readTask(root, ID)]).toEqual([
      { ok: true, task: expected },
      { ok: true, task: expected },
    ]);
  });

  it.each<[TaskStatus]>([["triage"], ["todo"], ["in_progress"], ["done"]])("setTaskProject works on a task in %s and keeps its status", async (status) => {
    await seed({ status, session: status === "in_progress" ? "agent-1" : null });
    const result = await setTaskProject(root, ID, "general", deps);
    expect(result.ok && [result.task.status, result.task.project]).toEqual([status, "general"]);
  });

  it("setTaskProject never changes the status, brief, next step or session (each differs from a default)", async () => {
    const task = await seed({ status: "in_progress", session: "agent-xyz", brief: "A brief.", nextStep: "A step." });
    const result = await setTaskProject(root, ID, "q3-launch", deps);
    expect(result.ok && [result.task.status, result.task.brief, result.task.nextStep, result.task.session]).toEqual([task.status, task.brief, task.nextStep, task.session]);
  });

  it("setTaskProject refuses a rejected task with its sentence and leaves every file unchanged", async () => {
    await seed({ status: "rejected", rejectReason: "not_mine", session: null });
    const before = await snapshot();
    expect([await setTaskProject(root, ID, "q3-launch", deps), await snapshot()]).toEqual([
      { ok: false, reason: "set-project-rejected", message: TASK_SET_PROJECT_REFUSALS["set-project-rejected"] },
      before,
    ]);
  });

  it("setTaskProject refuses clearing the project of a rejected task too", async () => {
    await seed({ status: "rejected", rejectReason: "not_mine", session: null, project: "q3-launch" });
    expect((await setTaskProject(root, ID, null, deps)).ok).toBe(false);
  });

  it.each([["an archived project", "old"], ["an unknown project", "nope"]])("setTaskProject refuses %s and leaves every file unchanged", async (_, slug) => {
    await seed();
    const before = await snapshot();
    expect([await setTaskProject(root, ID, slug, deps), await snapshot()]).toEqual([
      { ok: false, reason: "project-not-active", message: TASK_SET_PROJECT_REFUSALS["project-not-active"] },
      before,
    ]);
  });

  it.skipIf(POSIX_ONLY)("setTaskProject refuses a project whose folder is a link out of the Zaki folder (POSIX only)", async () => {
    await seed();
    await fsp.mkdir(path.join(tmp, "outside", "evil"), { recursive: true });
    await fsp.writeFile(path.join(tmp, "outside", "evil", "project.json"), serializeProjectFile(project("evil")));
    await fsp.symlink(path.join(tmp, "outside", "evil"), path.join(root, "projects", "evil"));
    const before = await snapshot();
    expect([(await setTaskProject(root, ID, "evil", deps)).ok, await snapshot()]).toEqual([false, before]);
  });

  it("setTaskProject refuses a missing task as not-found", async () => {
    expect(await setTaskProject(root, ID, "general", deps)).toEqual({ ok: false, reason: "not-found" });
  });
});

describe("PRJ-4: the tasks.set-project handler", () => {
  function handler() {
    const server = createFakeServer();
    const settings = server.registerSettings(zakiSettings);
    server.setSettingsValues(ZAKI_SETTINGS_ID, {});
    return createSetProjectHandler({ settings, resolveFolder: (): FolderResolution => ({ ok: true, folder: root }), setProject: deps });
  }

  it("the handler sets the project through its input", async () => {
    await seed();
    const result = await handler()({ id: ID, project: "q3-launch" });
    expect(result.ok && result.task.project).toBe("q3-launch");
  });

  it.each([["../x"], ["General"], ["a/b"], ["abc-"], [""]])("the handler refuses the slug %j before reading anything", async (slug) => {
    await expect(handler()({ id: ID, project: slug })).rejects.toMatchObject({ name: "ZodError" });
  });

  it("the handler refuses an input carrying a proposed project or a status", async () => {
    await expect(handler()({ id: ID, project: null, status: "done" })).rejects.toMatchObject({ name: "ZodError" });
  });

  it("the handler waits for the task write lock before it reads the task", async () => {
    await seed();
    let release!: () => void;
    const held = withTaskWriteLock(() => new Promise<void>((resolve) => (release = resolve)));
    const call = handler()({ id: ID, project: "q3-launch" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const whileHeld = await readTask(root, ID);
    release();
    await held;
    const result = await call;
    expect([whileHeld.ok && whileHeld.task.project, result.ok]).toEqual([null, true]);
  });
});
