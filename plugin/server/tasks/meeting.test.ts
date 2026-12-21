// BT-6c/T-0303 (UI-30, TSK-16): calendar.start-task makes one task for the meeting and hands it to Zaki. Synthetic folders
// and the typed Paseo fake only.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CalendarEvent, CALENDAR_REFUSALS, meetingRefOf, storedCalendarSchema } from "../../shared/calendar";
import { calendarStartTaskRpc, MEETING_GONE } from "../../shared/meeting-tasks-rpc";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { Task } from "../../shared/tasks";
import { TASK_START_REFUSALS } from "../../shared/tasks-rpc";
import { calendarFileName, writeStoredCalendar } from "../calendar/store";
import { MEETING } from "../meetings/meeting.fixture";
import { writeBrief } from "../meetings/store";
import { createProject, nodeProjectStoreDeps } from "../projects/store";
import { nodeStoreFs } from "../runs-store";
import { createFakeServer, createFakeWorkspaces } from "../testing/fake-paseo";
import { createStartMeetingTaskHandler } from "./meeting";
import { createMoveTaskHandler } from "./moves";
import { buildTaskSessionRequest, createStartTaskHandler, nodeStartDeps, type StartDeps } from "./start";
import { listTasks, writeTask } from "./store";

const NOW = "2026-12-21T09:15:00.000Z";
const LINE = "Find their latest press";
let root: string;
let now: Date;
let made: number;
beforeEach(async () => {
  root = path.join(await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0303-task-"))), "Zaki");
  for (const folder of ["tasks", "projects", "state"]) await fsp.mkdir(path.join(root, folder), { recursive: true });
  expect((await createProject(root, "General", nodeProjectStoreDeps)).ok).toBe(true);
  now = new Date(NOW);
  made = 0;
  await store([MEETING]);
});
afterEach(async () => {
  await fsp.rm(path.dirname(root), { recursive: true, force: true });
});

const store = (events: CalendarEvent[]) => {
  const connector = events[0]?.connector ?? "outlook";
  return writeStoredCalendar(root, storedCalendarSchema.parse({ schema: 1, connector, readAt: NOW, events, lastPull: null }), { fs: nodeStoreFs, now: () => new Date() });
};
const start = (more: Partial<StartDeps> = {}): StartDeps => ({ ...nodeStartDeps, env: {}, now: () => now, timeZone: "UTC", ...more });
function handlerDeps() {
  const server = createFakeServer();
  const settings = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: root });
  return { settings, resolveFolder: async (folder: string) => ({ ok: true as const, folder }) };
}
/** Six bytes that differ each time: t-000000000001, t-000000000002, ... */
const randomBytes = (count: number) => Uint8Array.from({ length: count }, (_, i) => (i === count - 1 ? (made += 1) : 0));
const handlerWith = (more: Partial<StartDeps> = {}) => createStartMeetingTaskHandler({ ...handlerDeps(), task: { start: start(more), randomBytes } });
const REF = meetingRefOf(MEETING);
const input = (more: object = {}) => ({ meeting: REF, line: LINE, ...more });
function paseo(chats = 5) {
  const spaces = createFakeWorkspaces();
  for (let i = 0; i < chats; i += 1) spaces.agents.script({});
  return spaces;
}
const tasks = async (): Promise<Task[]> => {
  const listed = await listTasks(root);
  if (!listed.ok) throw new Error(listed.reason);
  return listed.tasks;
};
function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

describe("a new task from a meeting's card", () => {
  it("is in progress with its chat, has her line as title and next step, the server's own link, and nothing a prepare run looks for", async () => {
    const spaces = paseo();
    const answer = await handlerWith()(input(), { paseo: spaces.paseo });
    const written = {
      id: "t-000000000001", title: LINE, status: "in_progress", created: NOW, updated: NOW, due: null, sources: [], related: [], session: "agent-1", rejectReason: null, rejectNote: null,
      project: null, proposed_project: null, started: NOW, meeting: { ...REF, date: "2026-12-22", title: "Budget review" }, brief: "", nextStep: LINE,
    };
    expect([calendarStartTaskRpc.output.safeParse(answer).error, answer, await tasks()]).toEqual([
      undefined,
      { ok: true, task: written, start: { ok: true, task: written, agentId: "agent-1", sessionTitle: "Task: " + LINE, created: true } },
      [written],
    ]);
  });

  it("is in To do while its chat is being made", async () => {
    const spaces = createFakeWorkspaces();
    let during: Task[] = [];
    spaces.agents.script({ onCreate: async () => void (during = await tasks()) });
    await handlerWith()(input(), { paseo: spaces.paseo });
    expect(during.map((task) => [task.title, task.status, task.session])).toEqual([[LINE, "todo", null]]);
  });

  it("dates its link by her zone", async () => {
    await store([{ ...MEETING, start: "2026-12-22T20:00:00.000Z", end: "2026-12-22T21:00:00.000Z" }]);
    await handlerWith({ timeZone: "Pacific/Auckland" })(input(), { paseo: paseo().paseo });
    expect((await tasks())[0]?.meeting?.date).toBe("2026-12-23");
  });

  it("keeps a # that starts her line in the title, and leaves it out of the next step, where it would open a heading", async () => {
    await handlerWith()(input({ line: "# 1 thing" }), { paseo: paseo().paseo });
    expect((await tasks()).map((task) => [task.title, task.nextStep])).toEqual([["# 1 thing", "1 thing"]]);
  });

  it("asks Paseo for exactly what Hand to Zaki asks for, but for the meeting's part of the message", async () => {
    await writeBrief(root, { event: MEETING, preparedAt: "2026-12-21T07:05:00.000Z", brief: { about: "The budget.", whosComing: "", expected: "", links: [] }, tasks: [] });
    const spaces = paseo();
    await handlerWith()(input(), { paseo: spaces.paseo });
    const [created] = spaces.calls.filter((call) => call.op === "agents.create");
    const asked = created.op === "agents.create" ? created.options : null;
    const plain = buildTaskSessionRequest("2026-12-21", (await tasks())[0]);
    expect([{ ...asked, prompt: "" }, asked?.prompt?.startsWith(plain.prompt + "\nThis task belongs to a meeting"), asked?.prompt?.includes("\nAbout:\nThe budget.\n"), asked?.prompt?.includes("Room 4")]).toEqual([{ ...plain, prompt: "" }, true, true, true]);
  });
});

describe("a suggestion of the meeting, handed over from any screen", () => {
  it("carries the meeting and the brief as it is then, and one of no meeting reads neither", async () => {
    await writeBrief(root, { event: MEETING, preparedAt: "2026-12-21T07:05:00.000Z", brief: { about: "The newest.", whosComing: "", expected: "", links: [] }, tasks: [] });
    const base: Task = {
      id: "t-0000000000a1", title: "Bring numbers", status: "triage", created: NOW, updated: NOW, due: null, sources: [], related: [], session: null, rejectReason: null, rejectNote: null,
      project: null, proposed_project: null, meeting: { ...REF, date: "2026-12-22", title: "Budget review" }, brief: "", nextStep: "Bring them.",
    };
    const { meeting: _none, ...rest } = base;
    const other: Task = { ...rest, id: "t-0000000000a2", sources: [{ note: "sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md", link: "https://mail.example.test/m/1", quote: "Hi", author: null }] };
    for (const task of [base, other]) expect(await writeTask(root, task)).toEqual({ ok: true });
    const spaces = paseo();
    const hand = createStartTaskHandler({ ...handlerDeps(), start: start() });
    await hand({ id: base.id }, { paseo: spaces.paseo });
    await hand({ id: other.id }, { paseo: spaces.paseo });
    const prompts = spaces.calls.flatMap((call) => (call.op === "agents.create" ? [call.options.prompt ?? ""] : []));
    expect(prompts.map((prompt) => [prompt.includes("\nAbout:\nThe newest.\n"), prompt.includes("This task belongs to a meeting")])).toEqual([[true, true], [false, false]]);
  });

  it("gives the meeting's time and the brief's date in her zone", async () => {
    await writeBrief(root, { event: MEETING, preparedAt: "2026-12-21T23:30:00.000Z", brief: { about: "The budget.", whosComing: "", expected: "", links: [] }, tasks: [] });
    const spaces = paseo();
    await handlerWith({ timeZone: "Pacific/Auckland" })(input(), { paseo: spaces.paseo });
    const [prompt = ""] = spaces.calls.flatMap((call) => (call.op === "agents.create" ? [call.options.prompt] : []));
    expect([prompt.includes('"starts": "2026-12-22 22:00"'), prompt.includes("\nBrief, prepared on 2026-12-22.\n")]).toEqual([true, true]);
  });

  it("still starts when reading its meeting throws", async () => {
    const spaces = paseo();
    const answer = await handlerWith({
      readMeeting: async () => {
        throw new Error("EIO");
      },
    })(input(), { paseo: spaces.paseo });
    expect([answer.ok && answer.start.ok, spaces.agents.count("create")]).toEqual([true, 1]);
  });
});

describe("what is refused leaves no task and no chat", () => {
  async function refused(more: object, deps: Partial<StartDeps> = {}) {
    const spaces = paseo();
    const answer = await handlerWith(deps)(input(more), { paseo: spaces.paseo });
    return [answer, await tasks(), spaces.calls];
  }

  it.each([
    ["the event is not stored", { event: "gone" }],
    ["only another occurrence is stored", { occurrence: "2026-12-22" }],
    ["the calendar was never read", { connector: "gmail" }],
  ])("when %s", async (_why, ref) => {
    expect(await refused({ meeting: { ...REF, ...ref } })).toEqual([{ ok: false, reason: "meeting-gone", message: MEETING_GONE }, [], []]);
  });

  it("when what Zaki kept of the calendar cannot be read", async () => {
    await fsp.writeFile(path.join(root, "state", calendarFileName("outlook")), "{");
    expect(await refused({})).toEqual([{ ok: false, reason: "calendar-unreadable", message: CALENDAR_REFUSALS["calendar-unreadable"] }, [], []]);
  });

  it("when a Claude credential is set, naming it and never its value", async () => {
    const [answer, left, calls] = await refused({}, { env: { ANTHROPIC_API_KEY: "sk-secret" } });
    expect([answer, JSON.stringify(answer).includes("ANTHROPIC_API_KEY"), JSON.stringify(answer).includes("sk-secret"), left, calls]).toEqual([expect.objectContaining({ ok: false, reason: "credentials-set" }), true, false, [], []]);
  });

  it("when the Zaki folder cannot be used", async () => {
    const spaces = paseo();
    const handle = createStartMeetingTaskHandler({ ...handlerDeps(), resolveFolder: async () => ({ ok: false as const, message: "no" }), task: { start: start(), randomBytes } });
    expect([await handle(input(), { paseo: spaces.paseo }), await tasks(), spaces.calls]).toEqual([{ ok: false, reason: "settings-invalid" }, [], []]);
  });

  it("when there is no tasks folder", async () => {
    await fsp.rm(path.join(root, "tasks"), { recursive: true });
    const spaces = paseo();
    expect([await handlerWith()(input(), { paseo: spaces.paseo }), spaces.calls]).toEqual([{ ok: false, reason: "not-found" }, []]);
  });

  it("when what is sent fails the schema", async () => {
    const spaces = paseo();
    for (const more of [{ line: "one\ntwo" }, { title: "Forged" }]) await expect(handlerWith()(input(more), { paseo: spaces.paseo })).rejects.toMatchObject({ name: "ZodError" });
    expect([await tasks(), spaces.calls]).toEqual([[], []]);
  });

  it("when the new id is already a file's name: that file is left as it is", async () => {
    const file = path.join(root, "tasks", "t-000000000001.md");
    await fsp.writeFile(file, "her own note");
    const spaces = paseo();
    const answer = await handlerWith()(input(), { paseo: spaces.paseo });
    expect([answer.ok, await fsp.readFile(file, "utf8"), spaces.calls]).toEqual([false, "her own note", []]);
  });

  it("when the new id is already a task's: that task is left as it is", async () => {
    await handlerWith()(input({ line: "The first" }), { paseo: paseo().paseo });
    const file = path.join(root, "tasks", "t-000000000001.md");
    const before = await fsp.readFile(file, "utf8");
    made = 0;
    const spaces = paseo();
    const answer = await handlerWith()(input(), { paseo: spaces.paseo });
    expect([answer.ok, await fsp.readFile(file, "utf8"), spaces.calls]).toEqual([false, before, []]);
  });

  it("when the task cannot be written", async () => {
    const rename = async () => Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" }));
    const store = { ...nodeStartDeps.store, fs: { ...nodeStartDeps.store.fs, rename } };
    expect(await refused({}, { store })).toEqual([{ ok: false, reason: "unwritable", code: "EACCES" }, [], []]);
  });
});

describe("pressed again", () => {
  it("a chat that could not be made leaves the task in To do, and the next press gives that task its chat", async () => {
    const spaces = createFakeWorkspaces();
    spaces.agents.script({ createThrows: new Error("no") });
    spaces.agents.script({});
    const press = handlerWith();
    const first = await press(input(), { paseo: spaces.paseo });
    const between = await tasks();
    const second = await press(input(), { paseo: spaces.paseo });
    expect([first, between.map((task) => task.status), second.ok && second.start.ok && second.start.agentId, (await tasks()).map((task) => [task.id, task.status])]).toEqual([
      { ok: true, task: between[0], start: { ok: false, reason: "create-failed", message: TASK_START_REFUSALS["create-failed"] } },
      ["todo"],
      "agent-1",
      [["t-000000000001", "in_progress"]],
    ]);
  });

  it("two presses at once make one task and one chat, and both answers name it", async () => {
    const spaces = paseo();
    const press = handlerWith();
    const answers = await Promise.all([press(input(), { paseo: spaces.paseo }), press(input({ line: " " + LINE }), { paseo: spaces.paseo })]);
    expect([answers.map((answer) => answer.ok && answer.start.ok && answer.start.agentId), spaces.agents.count("create"), (await tasks()).length]).toEqual([["agent-1", "agent-1"], 1, 1]);
  });

  it("uses the task again though the meeting was renamed in between", async () => {
    const [spaces, press] = [paseo(), handlerWith()];
    await press(input(), { paseo: spaces.paseo });
    await store([{ ...MEETING, title: "Budget review, moved" }]);
    await press(input(), { paseo: spaces.paseo });
    expect([(await tasks()).length, spaces.agents.count("create")]).toEqual([1, 1]);
  });

  it.each([
    ["just under 2 minutes later", 119_999, 1],
    ["2 minutes later", 120_000, 2],
    ["with the clock set back a minute", -60_000, 1],
    ["with the clock set back an hour", -3_600_000, 2],
  ])("the same line %s", async (_when, later, count) => {
    const [spaces, press] = [paseo(), handlerWith()];
    await press(input(), { paseo: spaces.paseo });
    now = new Date(Date.parse(NOW) + later);
    await press(input(), { paseo: spaces.paseo });
    expect([(await tasks()).length, spaces.agents.count("create")]).toEqual([count, count]);
  });

  it.each([
    ["another line", { line: LINE + "!" }],
    ["another event", { meeting: { ...REF, event: "second" } }],
    ["another occurrence of the event", { meeting: { ...REF, occurrence: "2026-12-22" } }],
    ["the same event id in another calendar", { meeting: { ...REF, connector: "gmail" } }],
  ])("%s makes a new task", async (_what, more) => {
    await store([MEETING, { ...MEETING, id: "second" }, { ...MEETING, occurrence: "2026-12-22" }]);
    await store([{ ...MEETING, connector: "gmail" }]);
    const [spaces, press] = [paseo(), handlerWith()];
    await press(input(), { paseo: spaces.paseo });
    await press(input(more), { paseo: spaces.paseo });
    expect([(await tasks()).length, spaces.agents.count("create")]).toEqual([2, 2]);
  });

  it.each([
    ["done", { status: "done" }],
    ["waiting for her answer", { status: "triage", session: null }],
    ["marked Not for me", { status: "rejected", session: null, rejectReason: "other" }],
  ] as const)("a task %s is never used again", async (_state, change) => {
    const [spaces, press] = [paseo(), handlerWith()];
    await press(input(), { paseo: spaces.paseo });
    const [before] = await tasks();
    const set = { ...before, ...change } as Task;
    expect(await writeTask(root, set)).toEqual({ ok: true });
    const answer = await press(input(), { paseo: spaces.paseo });
    expect([answer.ok && answer.task.id, (await tasks()).find((task) => task.id === before.id), spaces.agents.count("create")]).toEqual(["t-000000000002", set, 2]);
  });

  it("a move sent while the chat is being made waits, and is not lost", async () => {
    const spaces = createFakeWorkspaces();
    const [creating, hold] = [deferred(), deferred()];
    spaces.agents.script({
      onCreate: async () => {
        creating.resolve();
        await hold.promise;
      },
    });
    const deps = handlerDeps();
    const pressed = createStartMeetingTaskHandler({ ...deps, task: { start: start(), randomBytes } })(input(), { paseo: spaces.paseo });
    await creating.promise;
    const move = createMoveTaskHandler(deps)({ id: "t-000000000001", target: "done" });
    hold.resolve();
    const [, moved] = await Promise.all([pressed, move]);
    expect([moved.ok, (await tasks()).map((task) => [task.status, task.session])]).toEqual([true, [["done", "agent-1"]]]);
  });
});
