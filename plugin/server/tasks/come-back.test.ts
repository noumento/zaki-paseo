// TSK-17, TSK-18 (BT-6d/T-0310): setting a task aside until a day, and bringing it back, are decided from the task
// file; for a task in progress, from whether its chat has finished on Paseo's session list (the same predicate Today
// uses). A refusal leaves every file byte-identical. Synthetic folders and typed fakes of Paseo's list only.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import { type ComeBackKey, latestComeBackDay, type Task, type TaskStatus } from "../../shared/tasks";
import { TASK_COME_BACK_REFUSALS, type TaskComeBackRefusalReason, tasksBringBackRpc, tasksSetAsideRpc } from "../../shared/tasks-rpc";
import type { VerdictWriter } from "../episodes/verdict";
import type { FolderResolution } from "../notes-read";
import { createFakeAgentDirectory, createFakeServer, fakeDirectoryEntry, fakePermissionRequest, type FakeDirectoryEntry } from "../testing/fake-paseo";
import { bringBack, type ComeBackDeps, createBringBackHandler, createSetAsideHandler, nodeComeBackDeps, setAside } from "./come-back";
import { editNextStep, nodeTaskActionDeps } from "./moves";
import { setTaskProject, nodeSetProjectDeps } from "./set-project";
import { withTaskWriteLock } from "./lock";
import { readTask, writeTask } from "./store";

const NOW = "2026-12-22T10:00:00.000Z";
const TZ = "UTC";
const TODAY = "2026-12-22";
const deps: ComeBackDeps = { ...nodeComeBackDeps, now: () => new Date(NOW), timeZone: TZ };

const BASE: Task = {
  id: "t-0123456789ab",
  title: "Send Sam the signed invoice",
  status: "triage",
  created: "2026-12-04T10:00:00.000Z",
  updated: "2026-12-04T10:00:00.000Z",
  due: { date: "2026-12-09", wording: "by next Wednesday" },
  sources: [{ note: "sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md", link: "https://mail.example.test/m/1", quote: "Could you send it?", author: "Sam Example" }],
  related: [],
  session: null,
  rejectReason: null,
  rejectNote: null,
  project: null,
  proposed_project: null,
  brief: "Sam asked for the signed invoice.",
  nextStep: "Reply with the PDF.",
};
const ID = BASE.id;
const OTHER_ID = "t-00000000beef";
const ON = "2026-12-29";
const WAITING: ComeBackKey = { on: ON, watch: "Northwind", set: NOW };

let tmp: string;
let root: string;

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0310-come-back-"));
  root = path.join(tmp, "Zaki");
  await fsp.mkdir(path.join(root, "tasks"), { recursive: true });
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

async function seed(extra: Partial<Task> = {}): Promise<Task> {
  const task = { ...BASE, ...extra };
  expect(await writeTask(root, task)).toEqual({ ok: true });
  return task;
}

/** Every entry under the temporary folder with its kind and bytes. */
async function snapshot(dir: string = tmp): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(rel: string) {
    for (const name of (await fsp.readdir(path.join(dir, rel))).sort()) {
      const relName = rel === "" ? name : `${rel}/${name}`;
      const full = path.join(dir, relName);
      const stats = await fsp.lstat(full);
      if (stats.isDirectory()) {
        out[relName] = "dir";
        await walk(relName);
      } else out[relName] = `file:${(await fsp.readFile(full)).toString("base64")}`;
    }
  }
  await walk("");
  return out;
}

const refusal = (reason: TaskComeBackRefusalReason) => ({ ok: false, reason, message: TASK_COME_BACK_REFUSALS[reason] });
const listed = (agentId: string, taskId: string, over: Partial<FakeDirectoryEntry["agent"]> = {}) => fakeDirectoryEntry({ id: agentId, metadata: { "zaki-task": taskId }, ...over });
const noSessions = () => createFakeAgentDirectory([]);
const onDisk = async () => {
  const read = await readTask(root, ID);
  return read.ok ? read.task : read;
};

describe("TSK-18: setting a task aside, from each state it is allowed from", () => {
  it("from a suggestion: the status stays, come_back holds the day, the watch and the time it was set", async () => {
    await seed();
    const directory = noSessions();
    const result = await setAside(root, ID, ON, "Northwind", directory.paseo, deps);
    const expected = { ...BASE, updated: NOW, come_back: WAITING };
    expect([result, await onDisk(), directory.calls]).toEqual([{ ok: true, task: expected }, expected, []]);
  });

  it("from To do with no watch: the status stays and the watch is null", async () => {
    await seed({ status: "todo" });
    const result = await setAside(root, ID, ON, null, noSessions().paseo, deps);
    expect([result.ok, await onDisk()]).toEqual([true, { ...BASE, status: "todo", updated: NOW, come_back: { ...WAITING, watch: null } }]);
  });

  it.each([
    ["names no chat", null, []],
    ["names a chat Paseo no longer lists", "agent-1", []],
    ["names a chat that is idle", "agent-1", [listed("agent-1", ID, { status: "idle" })]],
    ["names a chat that is closed", "agent-1", [listed("agent-1", ID, { status: "closed" })]],
    ["names a chat that errored", "agent-1", [listed("agent-1", ID, { status: "error" })]],
    ["names a chat Paseo lists as running under another task", "agent-1", [listed("agent-1", OTHER_ID, { status: "running" })]],
  ] as const)("from In progress when the task %s: it becomes To do with no chat in the same write", async (_name, session, entries) => {
    await seed({ status: "in_progress", session, started: "2026-12-20T09:00:00.000Z" });
    const result = await setAside(root, ID, ON, "Northwind", createFakeAgentDirectory([...entries]).paseo, deps);
    const expected = { ...BASE, status: "todo", session: null, started: "2026-12-20T09:00:00.000Z", updated: NOW, come_back: WAITING };
    expect([result, await onDisk()]).toEqual([{ ok: true, task: expected }, expected]);
  });

  it("from Done: it becomes To do in the same write and keeps its chat and its started time (UI-36's follow-up)", async () => {
    await seed({ status: "done", session: "agent-1", started: "2026-12-20T09:00:00.000Z" });
    const directory = noSessions();
    const result = await setAside(root, ID, ON, "Sam Example", directory.paseo, deps);
    const expected = { ...BASE, status: "todo", session: "agent-1", started: "2026-12-20T09:00:00.000Z", updated: NOW, come_back: { ...WAITING, watch: "Sam Example" } };
    expect([result, await onDisk(), directory.calls]).toEqual([{ ok: true, task: expected }, expected, []]);
  });

  it("trims the watch, and a watch of only spaces is no watch", async () => {
    await seed();
    const first = await setAside(root, ID, ON, "  Northwind  ", noSessions().paseo, deps);
    const second = await setAside(root, ID, ON, "   ", noSessions().paseo, deps);
    expect([first.ok && first.task.come_back?.watch, second.ok && second.task.come_back?.watch]).toEqual(["Northwind", null]);
  });

  it("setting aside a task already coming back replaces its whole come_back, a seen reply included", async () => {
    await seed({ come_back: { on: "2026-12-24", watch: "Northwind", set: "2026-12-01T09:00:00.000Z", reply: { at: "2026-12-21T09:00:00.000Z", note: BASE.sources[0].note } } });
    const result = await setAside(root, ID, ON, null, noSessions().paseo, deps);
    expect([result.ok, (await onDisk() as Task).come_back]).toEqual([true, { on: ON, watch: null, set: NOW }]);
  });
});

describe("TSK-18: setting a task aside is refused with a fixed sentence and writes nothing", () => {
  it("TASK_COME_BACK_REFUSALS holds exactly the seven reasons this ticket ships", () => {
    expect(Object.keys(TASK_COME_BACK_REFUSALS)).toEqual([
      "set-aside-rejected",
      "set-aside-chat-running",
      "come-back-too-soon",
      "come-back-too-far",
      "watch-invalid",
      "sessions-unavailable",
      "bring-back-not-allowed",
    ]);
  });

  it("for a task marked Not for me", async () => {
    await seed({ status: "rejected", rejectReason: "not_mine", rejectNote: null });
    const before = await snapshot();
    expect([await setAside(root, ID, ON, null, noSessions().paseo, deps), await snapshot()]).toEqual([refusal("set-aside-rejected"), before]);
  });

  it.each([
    ["running", [listed("agent-1", ID, { status: "running" })]],
    ["initializing", [listed("agent-1", ID, { status: "initializing" })]],
    ["idle but holding a permission request", [listed("agent-1", ID, { status: "idle", pendingPermissions: [fakePermissionRequest("Bash")] })]],
    ["idle but asking for permission", [listed("agent-1", ID, { status: "idle", attentionReason: "permission" })]],
  ] as const)("for a task in progress whose chat is %s", async (_name, entries) => {
    await seed({ status: "in_progress", session: "agent-1" });
    const before = await snapshot();
    const directory = createFakeAgentDirectory([...entries]);
    expect([await setAside(root, ID, ON, null, directory.paseo, deps), await snapshot(), directory.calls.length > 0]).toEqual([refusal("set-aside-chat-running"), before, true]);
  });

  it("for a task in progress when Paseo's session list cannot be read", async () => {
    await seed({ status: "in_progress", session: "agent-1" });
    const before = await snapshot();
    const directory = createFakeAgentDirectory([], new Error("daemon gone"));
    expect([await setAside(root, ID, ON, null, directory.paseo, deps), await snapshot()]).toEqual([refusal("sessions-unavailable"), before]);
  });

  it.each([
    ["today", TODAY, "come-back-too-soon"],
    ["yesterday", "2026-12-21", "come-back-too-soon"],
    ["a year ago", "2025-12-22", "come-back-too-soon"],
    ["the day after the latest day", "2027-12-23", "come-back-too-far"],
    ["two years ahead", "2028-12-22", "come-back-too-far"],
  ] as const)("for a day that is %s", async (_name, on, reason) => {
    await seed();
    const before = await snapshot();
    expect([await setAside(root, ID, on, null, noSessions().paseo, deps), await snapshot()]).toEqual([refusal(reason), before]);
  });

  it("takes tomorrow and the latest day a year ahead (control for the day refusals)", async () => {
    await seed();
    const tomorrow = await setAside(root, ID, "2026-12-23", null, noSessions().paseo, deps);
    const latest = await setAside(root, ID, latestComeBackDay(TODAY), null, noSessions().paseo, deps);
    expect([tomorrow.ok, latest.ok, latestComeBackDay(TODAY)]).toEqual([true, true, "2027-12-22"]);
  });

  it.each([
    ["over 80 characters", "w".repeat(81)],
    ["with a line break", "North\nwind"],
    ["with a line separator", "North\u2028wind"],
    ["that reverses the text after it", "North \u202ewind"],
  ])("for a watch %s", async (_name, watch) => {
    await seed();
    const before = await snapshot();
    expect([await setAside(root, ID, ON, watch, noSessions().paseo, deps), await snapshot()]).toEqual([refusal("watch-invalid"), before]);
  });

  it("takes a watch of exactly 80 characters after trimming (control for the watch refusals)", async () => {
    await seed();
    const result = await setAside(root, ID, ON, ` ${"w".repeat(80)} `, noSessions().paseo, deps);
    expect(result.ok && result.task.come_back?.watch).toBe("w".repeat(80));
  });

  it("for an id that names no task, with the store's own refusal", async () => {
    await seed();
    const before = await snapshot();
    expect([await setAside(root, OTHER_ID, ON, null, noSessions().paseo, deps), await snapshot()]).toEqual([{ ok: false, reason: "not-found" }, before]);
  });
});

describe("TSK-18: today is her local date, at both ends of the day", () => {
  // 00:00 on 23 December in Auckland is still 22 December in UTC; 23:59 on 22 December in Los Angeles is already 23 December in UTC.
  it.each([
    ["the start of the day in Auckland", "2026-12-22T11:00:00.000Z", "Pacific/Auckland", "2026-12-23", "2026-12-24"],
    ["the end of the day in Auckland", "2026-12-23T10:59:59.000Z", "Pacific/Auckland", "2026-12-23", "2026-12-24"],
    ["the start of the day in Los Angeles", "2026-12-22T08:00:00.000Z", "America/Los_Angeles", "2026-12-22", "2026-12-23"],
    ["the end of the day in Los Angeles", "2026-12-23T07:59:59.000Z", "America/Los_Angeles", "2026-12-22", "2026-12-23"],
  ])("at %s, her today is refused and her tomorrow taken", async (_name, now, timeZone, today, tomorrow) => {
    await seed();
    const at: ComeBackDeps = { ...deps, now: () => new Date(now), timeZone };
    const refused = await setAside(root, ID, today, null, noSessions().paseo, at);
    const taken = await setAside(root, ID, tomorrow, null, noSessions().paseo, at);
    expect([refused, taken.ok]).toEqual([refusal("come-back-too-soon"), true]);
  });

  it("the latest day follows her local today too: a year after her today is taken, the day after refused", async () => {
    await seed();
    const at: ComeBackDeps = { ...deps, now: () => new Date("2026-12-22T11:00:00.000Z"), timeZone: "Pacific/Auckland" };
    const taken = await setAside(root, ID, "2027-12-23", null, noSessions().paseo, at);
    const refused = await setAside(root, ID, "2027-12-24", null, noSessions().paseo, at);
    expect([taken.ok, refused]).toEqual([true, refusal("come-back-too-far")]);
  });
});

describe("TSK-18: Bring back now", () => {
  it("removes come_back and keeps the status", async () => {
    await seed({ status: "todo", come_back: WAITING });
    const result = await bringBack(root, ID, deps);
    const expected = { ...BASE, status: "todo", updated: NOW };
    expect([result, await onDisk()]).toEqual([{ ok: true, task: expected }, expected]);
  });

  it("is refused for a task that is not set aside, and writes nothing", async () => {
    await seed({ status: "todo" });
    const before = await snapshot();
    expect([await bringBack(root, ID, deps), await snapshot()]).toEqual([refusal("bring-back-not-allowed"), before]);
  });

  it("answers the store's refusal for an id that names no task", async () => {
    expect(await bringBack(root, OTHER_ID, deps)).toEqual({ ok: false, reason: "not-found" });
  });
});

// R8 (orchestrator's ruling): the writers that do not move a task keep its come_back, so a later change dropping it fails.
describe("TSK-17: the writers that do not move a task keep come_back", () => {
  it("an edit of the next step keeps come_back", async () => {
    await seed({ come_back: WAITING });
    const result = await editNextStep(root, ID, "Send the PDF today.", { ...nodeTaskActionDeps, now: () => new Date(NOW) });
    expect([result.ok, (await onDisk() as Task).come_back]).toEqual([true, WAITING]);
  });

  it("giving the task a project keeps come_back", async () => {
    await seed({ come_back: WAITING });
    const result = await setTaskProject(root, ID, null, { ...nodeSetProjectDeps, now: () => new Date(NOW) });
    expect([result.ok, (await onDisk() as Task).come_back]).toEqual([true, WAITING]);
  });
});

// The handlers parse their input, read the settings and decide under the task write lock; the verdict of EPI-3 is
// queued only when a set-aside moved the task between statuses, the way the equivalent move queues it (R6).
describe("TSK-18: the handlers", () => {
  function settingsHandle() {
    const server = createFakeServer();
    const handle = server.registerSettings(zakiSettings);
    server.setSettingsValues(ZAKI_SETTINGS_ID, {});
    return handle;
  }
  let verdicts: [string, string | null, TaskStatus][];
  const verdict: VerdictWriter = (_root, before, to) => {
    verdicts.push([before.id, before.session, to]);
    return Promise.resolve(null);
  };
  const handlerDeps = () => ({ settings: settingsHandle(), resolveFolder: (): FolderResolution => ({ ok: true, folder: root }), comeBack: deps, verdict });
  beforeEach(() => {
    verdicts = [];
  });

  it.each([["status"], ["from"], ["set"], ["reply"]])("tasks.set-aside refuses an input carrying a %s key and writes nothing", async (key) => {
    await seed();
    const before = await snapshot();
    await expect(createSetAsideHandler(handlerDeps())({ id: ID, on: ON, watch: null, [key]: "triage" }, { paseo: noSessions().paseo })).rejects.toMatchObject({ name: "ZodError" });
    expect(await snapshot()).toEqual(before);
  });

  it.each([
    ["no watch key", { id: ID, on: ON }],
    ["a day that is a time", { id: ID, on: "2026-12-29T00:00:00.000Z", watch: null }],
    ["a watch over the input cap", { id: ID, on: ON, watch: "w".repeat(401) }],
    ["an id of the wrong shape", { id: "../t-0123456789ab", on: ON, watch: null }],
  ])("tasks.set-aside refuses an input with %s", async (_name, input) => {
    await seed();
    await expect(createSetAsideHandler(handlerDeps())(input, { paseo: noSessions().paseo })).rejects.toMatchObject({ name: "ZodError" });
  });

  it("tasks.bring-back refuses an input carrying a status key", async () => {
    await seed({ come_back: WAITING });
    await expect(createBringBackHandler(handlerDeps())({ id: ID, status: "todo" })).rejects.toMatchObject({ name: "ZodError" });
  });

  it("the two contracts are named tasks.set-aside and tasks.bring-back", () => {
    expect([tasksSetAsideRpc.name, tasksBringBackRpc.name]).toEqual(["tasks.set-aside", "tasks.bring-back"]);
  });

  it.each([
    ["Done", { status: "done", session: "agent-1" }, [["t-0123456789ab", "agent-1", "todo"]]],
    ["In progress with its chat finished", { status: "in_progress", session: "agent-1" }, [["t-0123456789ab", "agent-1", "todo"]]],
    ["a suggestion", { status: "triage" }, []],
    ["To do with a chat", { status: "todo", session: "agent-1" }, []],
  ] as const)("a set-aside from %s through the handler queues the expected verdicts", async (_name, extra, expected) => {
    await seed(extra as Partial<Task>);
    const result = await createSetAsideHandler(handlerDeps())({ id: ID, on: ON, watch: null }, { paseo: noSessions().paseo });
    expect([result.ok, verdicts]).toEqual([true, expected]);
  });

  it("a set-aside then a bring-back through the handlers leaves the task as it was but for its updated time, and queues no verdict", async () => {
    await seed({ status: "todo", session: "agent-1" });
    const set = await createSetAsideHandler(handlerDeps())({ id: ID, on: ON, watch: "Northwind" }, { paseo: noSessions().paseo });
    const back = await createBringBackHandler(handlerDeps())({ id: ID });
    expect([set.ok && set.task.come_back, back, verdicts]).toEqual([WAITING, { ok: true, task: { ...BASE, status: "todo", session: "agent-1", updated: NOW } }, []]);
  });

  it("a refused set-aside through the handler queues no verdict", async () => {
    await seed({ status: "done", session: "agent-1" });
    const result = await createSetAsideHandler(handlerDeps())({ id: ID, on: TODAY, watch: null }, { paseo: noSessions().paseo });
    expect([result, verdicts]).toEqual([refusal("come-back-too-soon"), []]);
  });

  // Round 1 S1: setAside awaits Paseo's session list between its read and its write, so the lock is what keeps a
  // Start or a move from landing in between. A change queued before it runs first, and the handler reads after it.
  it("tasks.set-aside waits for the task write lock before it reads the task", async () => {
    await seed({ status: "in_progress", session: "agent-1" });
    let release!: () => void;
    const held = withTaskWriteLock(() => new Promise<void>((resolve) => (release = resolve)));
    const directory = noSessions();
    const call = createSetAsideHandler(handlerDeps())({ id: ID, on: ON, watch: null }, { paseo: directory.paseo });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const whileHeld = [await onDisk(), directory.calls.length];
    await writeTask(root, { ...BASE, status: "done", session: "agent-1", updated: NOW });
    release();
    await held;
    const result = await call;
    expect([whileHeld, result.ok && [result.task.status, result.task.session], directory.calls.length]).toEqual([
      [{ ...BASE, status: "in_progress", session: "agent-1" }, 0],
      ["todo", "agent-1"],
      0,
    ]);
  });

  it("tasks.bring-back waits for the task write lock before it reads the task", async () => {
    await seed({ come_back: WAITING });
    let release!: () => void;
    const held = withTaskWriteLock(() => new Promise<void>((resolve) => (release = resolve)));
    const call = createBringBackHandler(handlerDeps())({ id: ID });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const whileHeld = await onDisk();
    await writeTask(root, { ...BASE, status: "todo", come_back: WAITING });
    release();
    await held;
    const result = await call;
    expect([whileHeld, result.ok && [result.task.status, "come_back" in result.task]]).toEqual([{ ...BASE, come_back: WAITING }, ["todo", false]]);
  });

  it("answers settings-invalid when no Zaki folder is set, and lists no session", async () => {
    const directory = noSessions();
    const result = await createSetAsideHandler({ ...handlerDeps(), resolveFolder: (): FolderResolution => ({ ok: false, message: "Choose your Zaki folder." }) })(
      { id: ID, on: ON, watch: null },
      { paseo: directory.paseo },
    );
    expect([result.ok, directory.calls]).toEqual([false, []]);
  });
});
