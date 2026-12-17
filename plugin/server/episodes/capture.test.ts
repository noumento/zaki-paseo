// BT-5f/T-0192 (EPI-1, EPI-2, EPI-3, EPI-5): the turn-end hook that records his visible chats into episodes,
// driven through the typed Paseo fake's timeline. Real temporary Zaki folders, synthetic ids and text only.
import { promises as fsp } from "node:fs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Episode } from "../../shared/episodes";
import type { Task } from "../../shared/tasks";
import { registerZakiSettings, type ZakiSettingsHandle } from "../settings";
import { writeTask } from "../tasks/store";
import { ZAKI_WROTE_MARKER } from "../tasks/start";
import { createFakeServer, createFakeTimeline, fakeCanceledToolCall, fakeHookContext, fakeTurnAfterPayload, type FakeHookAgent, type FakeServer, type FakeTimeline } from "../testing/fake-paseo";
import type { SkillsState } from "../../shared/skills";
import { changeSkillsState, nodeSkillStoreDeps } from "../skills/store";
import { nodeStoreFs } from "../runs-store";
import {
  createEpisodeRecorder,
  createTurnRecorder,
  LAST_USE_NOT_RECORDED_PREFIX,
  NOT_RECORDED,
  NOT_RECORDED_PREFIX,
  SKILL_CALL_NO_STATUS_LINE,
  type TurnRecorderDeps,
} from "./capture";
import { parseEpisodeFile } from "./format";
import { addForgottenSession } from "./forgotten";
import { EPISODES_STATE_FILE } from "./state";
import { MAX_EPISODE_FILE_BYTES, updateLearned, writeEpisode } from "./store";

const T0 = "2026-12-10T10:00:00.000Z";
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const TOKEN = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";

const user = (text: string) => ({ type: "user_message", text, messageId: "m-u" });
const reply = (text: string) => ({ type: "assistant_message", text, messageId: "m-a" });
let callNo = 0;
const tool = (name: string, detail: Record<string, unknown>) => ({ type: "tool_call", callId: `call-${++callNo}`, name, status: "completed", error: null, detail });

let tmp: string;
let zaki: string;
let server: FakeServer;
let settings: ZakiSettingsHandle;
let timeline: FakeTimeline;
let logs: string[];
let clock: Date;

beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0192-capture-")));
  zaki = path.join(tmp, "Zaki");
  await fsp.mkdir(path.join(zaki, "state"), { recursive: true });
  await fsp.mkdir(path.join(zaki, "tasks"), { recursive: true });
  // Setup's manifest, which setup writes last: the folder counts as set up.
  await fsp.writeFile(path.join(zaki, "state", "templates.json"), "{}\n");
  server = createFakeServer();
  settings = registerZakiSettings(server);
  server.setSettingsValues("zaki", { folder: zaki });
  timeline = createFakeTimeline();
  logs = [];
  clock = new Date(T0);
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

function recorder(over: Partial<TurnRecorderDeps> = {}) {
  return createTurnRecorder({ settings, resolveFolder: () => ({ ok: true, folder: zaki }), log: (line) => logs.push(line), now: () => clock, ...over });
}

const CHAT: Partial<FakeHookAgent> & { id: string } = { id: "agent-chat", title: "Plan the trip" };

/** A turn of the session that ends: added to its timeline, then the hook fires. */
async function turn(record: ReturnType<typeof recorder>, agent: Partial<FakeHookAgent> & { id: string }, turnId: string, items: readonly unknown[]) {
  timeline.addTurn(agent.id, turnId, items);
  return record(fakeTurnAfterPayload(agent, turnId), fakeHookContext(undefined, timeline.paseo));
}

/** Every episode file under episodes/, as "YYYY-MM/<id>.md", sorted. */
function files(): string[] {
  const root = path.join(zaki, "episodes");
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .flatMap((month) => fs.readdirSync(path.join(root, month)).map((name) => `${month}/${name}`))
    .sort();
}

function episodes(): Episode[] {
  return files().map((rel) => {
    const parsed = parseEpisodeFile(fs.readFileSync(path.join(zaki, "episodes", rel), "utf8"));
    if (!parsed.ok) throw new Error("unparsed episode " + rel);
    return parsed.episode;
  });
}

const bytes = () => files().map((rel) => fs.readFileSync(path.join(zaki, "episodes", rel), "utf8")).join("\n");
const reasons = () => logs.filter((line) => line.startsWith(NOT_RECORDED_PREFIX)).map((line) => line.slice(NOT_RECORDED_PREFIX.length));

const TASK: Task = {
  id: "t-0123456789ab",
  title: "Pay the March invoice",
  status: "in_progress",
  created: T0,
  updated: T0,
  due: null,
  sources: [{ note: "sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md", link: "https://mail.example.test/m/1", quote: "QUOTE-CANARY from Bob", author: "Bob" }],
  related: [],
  session: "agent-task",
  rejectReason: null,
  rejectNote: null,
  project: null,
  proposed_project: null,
  brief: "BRIEF-CANARY",
  nextStep: "Open the invoice and pay it",
};
const TASK_AGENT = { id: "agent-task", title: "Pay the March invoice", metadata: { "zaki-task": TASK.id } };

describe("EPI-1: which sessions are recorded", () => {
  it("of a task session, a plain chat, a background job, a visible chat with the zaki-paseo key and a forgotten chat, only the first two are recorded", async () => {
    await writeTask(zaki, TASK);
    await addForgottenSession(zaki, "agent-forgot");
    const record = recorder();
    await turn(record, TASK_AGENT, "turn-1", [user("go"), reply("done")]);
    await turn(record, CHAT, "turn-1", [user("hello"), reply("hi")]);
    await turn(record, { id: "agent-bg", background: true }, "turn-1", [user("job"), reply("ok")]);
    await turn(record, { id: "agent-key", metadata: { "zaki-paseo": { job: "gather" } } }, "turn-1", [user("job"), reply("ok")]);
    await turn(record, { id: "agent-forgot" }, "turn-1", [user("secret plans"), reply("ok")]);
    const got = episodes()
      .map((episode) => [episode.session, episode.kind, episode.task])
      .sort();
    expect([got, reasons()]).toEqual([
      [
        ["agent-chat", "chat", null],
        ["agent-task", "task", TASK.id],
      ],
      ["background", "plugin-session", "forgotten"],
    ]);
  });

  it("a hook for a helper session (one with a parent agent) records nothing (the Human's ruling 2026-12-11)", async () => {
    await turn(recorder(), { id: "agent-helper", parentAgentId: "agent-chat" }, "turn-1", [user("sub task"), reply("ok")]);
    expect([files(), reasons()]).toEqual([[], ["helper"]]);
  });

  it("a session id or turn id outside the episode schema's shape, or metadata that is not an object, records nothing and reads nothing", async () => {
    const record = recorder();
    timeline.addTurn("agent/../x", "turn-1", [user("one")]);
    await record(fakeTurnAfterPayload({ id: "agent/../x" }, "turn-1"), fakeHookContext(undefined, timeline.paseo));
    timeline.addTurn(CHAT.id, "turn/1", [user("one")]);
    await record(fakeTurnAfterPayload(CHAT, "turn/1"), fakeHookContext(undefined, timeline.paseo));
    await record(fakeTurnAfterPayload({ ...CHAT, metadata: null as never }, "turn/1"), fakeHookContext(undefined, timeline.paseo));
    expect([files(), timeline.calls.length, reasons()]).toEqual([[], 0, ["bad-ids", "bad-ids", "bad-payload"]]);
  });

  it("a session whose zaki-task metadata names a task that names another session is recorded as a chat", async () => {
    await writeTask(zaki, { ...TASK, session: "agent-other" });
    await turn(recorder(), TASK_AGENT, "turn-1", [user("go"), reply("done")]);
    expect(episodes().map((episode) => [episode.kind, episode.task])).toEqual([["chat", null]]);
  });

  it("with Learn from my work off a turn writes no episode and the state file says off", async () => {
    server.setSettingsValues("zaki", { folder: zaki, learnFromWork: false });
    await turn(recorder(), CHAT, "turn-1", [user("hello"), reply("hi")]);
    const state = JSON.parse(fs.readFileSync(path.join(zaki, "state", EPISODES_STATE_FILE), "utf8"));
    expect([files(), fs.existsSync(path.join(zaki, "episodes")), state.learnFromWork, reasons()]).toEqual([[], false, false, ["learning-off"]]);
  });

  it("turned off then on again, the recording start time moves to the turn that saw it on, and that turn is recorded", async () => {
    const record = recorder();
    await turn(record, CHAT, "turn-1", [user("one"), reply("r")]);
    const first = JSON.parse(fs.readFileSync(path.join(zaki, "state", EPISODES_STATE_FILE), "utf8")).recordingSince;
    clock = new Date(Date.parse(T0) + HOUR);
    server.setSettingsValues("zaki", { folder: zaki, learnFromWork: false });
    await turn(record, CHAT, "turn-2", [user("two"), reply("r")]);
    clock = new Date(Date.parse(T0) + 2 * HOUR);
    server.setSettingsValues("zaki", { folder: zaki, learnFromWork: true });
    await turn(record, CHAT, "turn-3", [user("three"), reply("r")]);
    const state = JSON.parse(fs.readFileSync(path.join(zaki, "state", EPISODES_STATE_FILE), "utf8"));
    expect([first, state, episodes().map((episode) => episode.turns)]).toEqual([
      T0,
      { schema: 1, recordingSince: clock.toISOString(), learnFromWork: true },
      [["turn-1", "turn-3"]],
    ]);
  });

  it("when Zaki's settings are invalid nothing is recorded (22:51 acceptance: fails if recording goes ahead)", async () => {
    server.setSettingsInvalid("zaki", "folder: bad");
    await expect(turn(recorder(), CHAT, "turn-1", [user("hello"), reply("hi")])).resolves.toBeUndefined();
    expect([files(), reasons()]).toEqual([[], ["settings-invalid"]]);
  });

  it("when reading Zaki's settings throws nothing is recorded and the hook resolves", async () => {
    const throwing: ZakiSettingsHandle = { read: () => Promise.reject(new Error("settings store down")) };
    await expect(turn(recorder({ settings: throwing }), CHAT, "turn-1", [user("hello")])).resolves.toBeUndefined();
    expect([files(), reasons()]).toEqual([[], ["settings-invalid"]]);
  });

  it("a folder setup has not finished records nothing and makes no episodes folder", async () => {
    await fsp.rm(path.join(zaki, "state", "templates.json"));
    await turn(recorder(), CHAT, "turn-1", [user("hello"), reply("hi")]);
    expect([fs.existsSync(path.join(zaki, "episodes")), reasons()]).toEqual([false, ["setup-not-done"]]);
  });

  it("a damaged state/episodes.json records nothing and is not rewritten (plan ruling: fail closed)", async () => {
    const file = path.join(zaki, "state", EPISODES_STATE_FILE);
    await fsp.writeFile(file, "{damaged");
    await turn(recorder(), CHAT, "turn-1", [user("hello"), reply("hi")]);
    expect([files(), fs.readFileSync(file, "utf8"), reasons()]).toEqual([[], "{damaged", ["state-unreadable"]]);
  });
});

describe("EPI-2: how a turn is captured", () => {
  it("the same turn delivered twice is recorded once", async () => {
    const record = recorder();
    await turn(record, CHAT, "turn-1", [user("hello"), reply("hi")]);
    await record(fakeTurnAfterPayload(CHAT, "turn-1"), fakeHookContext(undefined, timeline.paseo));
    expect([episodes().map((episode) => [episode.turns, episode.words]), reasons()]).toEqual([[[["turn-1"], ["hello"]]], ["already-recorded"]]);
  });

  it("a turn 7 hours 59 minutes after the last is appended to the same episode", async () => {
    const record = recorder();
    await turn(record, CHAT, "turn-1", [user("one")]);
    clock = new Date(Date.parse(T0) + 8 * HOUR - MINUTE);
    await turn(record, CHAT, "turn-2", [user("two")]);
    expect(episodes().map((episode) => episode.turns)).toEqual([["turn-1", "turn-2"]]);
  });

  it("a turn 8 hours 1 minute after the last starts a new episode", async () => {
    const record = recorder();
    await turn(record, CHAT, "turn-1", [user("one")]);
    clock = new Date(Date.parse(T0) + 8 * HOUR + MINUTE);
    await turn(record, CHAT, "turn-2", [user("two")]);
    expect(
      episodes()
        .map((episode) => episode.turns)
        .sort(),
    ).toEqual([["turn-1"], ["turn-2"]]);
  });

  it("DRM-4: a turn 1 hour after the chat's newest episode was closed starts a second episode, and the closed one is unchanged", async () => {
    const record = recorder();
    await turn(record, CHAT, "turn-1", [user("one")]);
    const [first] = files();
    const [month, name] = first.split("/");
    expect(await updateLearned(zaki, { month, id: name.slice(0, -".md".length) }, { outcome: "Nothing later was found.", close: true })).toMatchObject({ ok: true });
    const closed = fs.readFileSync(path.join(zaki, "episodes", first), "utf8");
    clock = new Date(Date.parse(T0) + HOUR);
    await turn(record, CHAT, "turn-2", [user("two")]);
    expect([
      episodes()
        .map((episode) => [episode.turns, episode.status])
        .sort(),
      fs.readFileSync(path.join(zaki, "episodes", first), "utf8") === closed,
      reasons(),
    ]).toEqual([
      [
        [["turn-1"], "closed"],
        [["turn-2"], "open"],
      ],
      true,
      [],
    ]);
  });

  it("DRM-4 control: the same turn 1 hour after an open episode joins it", async () => {
    const record = recorder();
    await turn(record, CHAT, "turn-1", [user("one")]);
    clock = new Date(Date.parse(T0) + HOUR);
    await turn(record, CHAT, "turn-2", [user("two")]);
    expect(episodes().map((episode) => [episode.turns, episode.status])).toEqual([[["turn-1", "turn-2"], "open"]]);
  });

  it("DRM-4: a turn of another chat leaves a closed episode as it is, and the closed chat's next turn still starts a new one", async () => {
    const record = recorder();
    await turn(record, CHAT, "turn-1", [user("one")]);
    const [first] = files();
    const [month, name] = first.split("/");
    await updateLearned(zaki, { month, id: name.slice(0, -".md".length) }, { close: true });
    const closed = fs.readFileSync(path.join(zaki, "episodes", first), "utf8");
    clock = new Date(Date.parse(T0) + MINUTE);
    await turn(record, { id: "agent-other", title: "Other" }, "turn-o", [user("other")]);
    clock = new Date(Date.parse(T0) + 2 * MINUTE);
    await turn(record, CHAT, "turn-2", [user("two")]);
    expect([files().length, fs.readFileSync(path.join(zaki, "episodes", first), "utf8") === closed]).toEqual([3, true]);
  });

  it("a turn already in an older episode of the session is not appended to the newest", async () => {
    const record = recorder();
    await turn(record, CHAT, "turn-1", [user("one")]);
    clock = new Date(Date.parse(T0) + 9 * HOUR);
    await turn(record, CHAT, "turn-2", [user("two")]);
    await turn(record, CHAT, "turn-1", [user("one again")]);
    expect([
      episodes()
        .map((episode) => episode.turns)
        .sort(),
      reasons(),
    ]).toEqual([[["turn-1"], ["turn-2"]], ["already-recorded"]]);
  });

  it("a read that finds a newer turn started records nothing and the hook resolves", async () => {
    const record = recorder();
    timeline.addTurn(CHAT.id, "turn-1", [user("one")]);
    timeline.addTurn(CHAT.id, "turn-2", []);
    await expect(record(fakeTurnAfterPayload(CHAT, "turn-1"), fakeHookContext(undefined, timeline.paseo))).resolves.toBeUndefined();
    expect([files(), reasons()]).toEqual([[], ["turn-not-found"]]);
  });

  it("a null turn id records nothing, reads nothing and the hook resolves", async () => {
    timeline.addTurn(CHAT.id, "turn-1", [user("one")]);
    await expect(recorder()(fakeTurnAfterPayload(CHAT, null), fakeHookContext(undefined, timeline.paseo))).resolves.toBeUndefined();
    expect([files(), timeline.calls.length, reasons()]).toEqual([[], 0, ["no-turn-id"]]);
  });

  it("a read that throws records nothing and the hook resolves", async () => {
    timeline.failNext(CHAT.id, new Error("daemon gone"));
    await expect(turn(recorder(), CHAT, "turn-1", [user("one")])).resolves.toBeUndefined();
    expect([files(), reasons()]).toEqual([[], ["read-failed"]]);
  });

  it("a read whose answer carries an error records nothing", async () => {
    timeline.errorNext(CHAT.id, "timeline unavailable");
    await turn(recorder(), CHAT, "turn-1", [user("one")]);
    expect([files(), reasons()]).toEqual([[], ["read-error"]]);
  });

  it("the read is made exactly as documented: tail, one turn, whole turns, on this session", async () => {
    await turn(recorder(), CHAT, "turn-1", [user("one")]);
    expect(timeline.calls).toEqual([{ agentId: CHAT.id, options: { direction: "tail", limit: 1, wholeTurns: true } }]);
  });

  it("a read past its budget records nothing, and its later rejection is not left unhandled", async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", listener);
    try {
      const release = timeline.holdNext(CHAT.id);
      await turn(recorder({ readBudgetMs: 20 }), CHAT, "turn-1", [user("one")]);
      release(new Error("late failure"));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect([files(), reasons(), unhandled]).toEqual([[], ["read-timeout"], []]);
    } finally {
      process.off("unhandledRejection", listener);
    }
  });

  it("a canceled turn's tool calls without a turn id are not recorded (T-0188 probe shape)", async () => {
    const record = recorder();
    timeline.addTurn(CHAT.id, "turn-1", [user("start it"), tool("Read", { type: "read", filePath: "/w/a.md" })]);
    for (const id of ["p-1", "p-2", "p-3"]) timeline.addLooseEntry(CHAT.id, fakeCanceledToolCall(id));
    await record(fakeTurnAfterPayload(CHAT, "turn-1", { kind: "canceled", reason: "user" }), fakeHookContext(undefined, timeline.paseo));
    expect(episodes().map((episode) => [episode.words, episode.steps])).toEqual([[["start it"], ["Read /w/a.md"]]]);
  });

  it("two turns of one chat recorded at once both land in one episode", async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    let entered: () => void = () => {};
    const inWrite = new Promise<void>((resolve) => (entered = resolve));
    let first = true;
    const write: typeof writeEpisode = async (...args) => {
      if (first) {
        first = false;
        entered();
        await gate;
      }
      return writeEpisode(...args);
    };
    const record = recorder({ write });
    const a = turn(record, CHAT, "turn-1", [user("one")]);
    await inWrite;
    const b = turn(record, CHAT, "turn-2", [user("two")]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    open();
    await Promise.all([a, b]);
    expect(episodes().map((episode) => episode.turns)).toEqual([["turn-1", "turn-2"]]);
  });

  it("past the pending cap a turn is left for catch-up", async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const write: typeof writeEpisode = async (...args) => {
      await gate;
      return writeEpisode(...args);
    };
    const record = recorder({ write, maxPending: 1 });
    const a = turn(record, CHAT, "turn-1", [user("one")]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await turn(record, { id: "agent-other" }, "turn-1", [user("two")]);
    open();
    await a;
    expect([episodes().map((episode) => episode.session), reasons()]).toEqual([["agent-chat"], ["queue-full"]]);
  });

  it("the hook resolves within its budget while a slow write goes on, and the write still lands", async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const write: typeof writeEpisode = async (...args) => {
      await gate;
      return writeEpisode(...args);
    };
    await turn(recorder({ write, hookBudgetMs: 20 }), CHAT, "turn-1", [user("one")]);
    const before = files().length;
    open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([before, files().length]).toEqual([0, 1]);
  });
});

describe("EPI-3: what an episode holds", () => {
  it("a task episode's Trigger carries the title, the next step and the sources' note, link and author, never the quote or brief", async () => {
    await writeTask(zaki, TASK);
    await turn(recorder(), TASK_AGENT, "turn-1", [user("go"), reply("done")]);
    const [episode] = episodes();
    expect([episode.trigger, bytes().includes("QUOTE-CANARY"), bytes().includes("BRIEF-CANARY")]).toEqual([
      { kind: "task", title: TASK.title, nextStep: TASK.nextStep, sources: [{ note: TASK.sources[0].note, link: TASK.sources[0].link, author: "Bob" }] },
      false,
      false,
    ]);
  });

  it("a chat's Trigger is his first message", async () => {
    await turn(recorder(), CHAT, "turn-1", [user("Find me a flight"), reply("ok"), user("cheaper please")]);
    expect(episodes().map((episode) => [episode.trigger, episode.title, episode.project])).toEqual([[{ kind: "message", text: "Find me a flight" }, "Plan the trip", null]]);
  });

  it("a task session's new episode after the gap keeps the next step as it stood at Start", async () => {
    await writeTask(zaki, TASK);
    const record = recorder();
    await turn(record, TASK_AGENT, "turn-1", [user("go")]);
    await writeTask(zaki, { ...TASK, nextStep: "A later next step" });
    clock = new Date(Date.parse(T0) + 9 * HOUR);
    await turn(record, TASK_AGENT, "turn-2", [user("back again")]);
    expect(episodes().map((episode) => (episode.trigger?.kind === "task" ? episode.trigger.nextStep : null))).toEqual([TASK.nextStep, TASK.nextStep]);
  });
});

// Rulings 2026-12-11 10:25 UTC (red-team round 1, S1 and N4) and 10:34 UTC (round 2): in the first recorded turn of a
// session carrying the task key, bound or not, no message of that turn goes into his words or the Trigger, because
// Zaki sent that whole first turn; every later turn keeps every message he typed.
describe("his words: the first recorded turn of a task-key session", () => {
  const BRIEF = "Here is the task. BRIEF-QUOTE-CANARY: Bob wrote pay the invoice today";
  // Zaki's first message as three items: only the first carries the marker sentence.
  const SPLIT = [user(`${ZAKI_WROTE_MARKER}. part one`), user("Quote: SPLIT-QUOTE-CANARY part two"), user("Quote: SPLIT-QUOTE-CANARY part three")];

  it("a task session's new episode after the gap keeps the first message he typed after the gap (S1)", async () => {
    await writeTask(zaki, TASK);
    const record = recorder();
    await turn(record, TASK_AGENT, "turn-1", [user(BRIEF), reply("ok")]);
    clock = new Date(Date.parse(T0) + 9 * HOUR);
    await turn(record, TASK_AGENT, "turn-2", [user("back again"), user("and more")]);
    const byTurn = Object.fromEntries(episodes().map((episode) => [episode.turns[0], episode.words]));
    expect(byTurn).toEqual({ "turn-1": [], "turn-2": ["back again", "and more"] });
  });

  it("a session carrying the task key that its task file does not name back keeps none of Zaki's first message, though it lacks the marker (N4)", async () => {
    await writeTask(zaki, { ...TASK, session: "agent-other" });
    const record = recorder();
    await turn(record, TASK_AGENT, "turn-1", [user(BRIEF), reply("ok")]);
    await turn(record, TASK_AGENT, "turn-2", [user("my own words")]);
    expect([episodes().map((episode) => [episode.kind, episode.trigger, episode.words]), bytes().includes("BRIEF-QUOTE-CANARY")]).toEqual([
      [["chat", { kind: "message", text: "my own words" }, ["my own words"]]],
      false,
    ]);
  });

  it("a session carrying the task key whose task file is missing keeps no message of its first recorded turn (N4)", async () => {
    await turn(recorder(), TASK_AGENT, "turn-1", [user(BRIEF), user("second item")]);
    expect(episodes().map((episode) => [episode.kind, episode.trigger, episode.words])).toEqual([["chat", null, []]]);
  });

  it("a bound task session's first recorded turn keeps none of its messages", async () => {
    await writeTask(zaki, TASK);
    await turn(recorder(), TASK_AGENT, "turn-1", [user(BRIEF), user("second item")]);
    expect(episodes().map((episode) => [episode.kind, episode.words])).toEqual([["task", []]]);
  });

  it("Zaki's first message split into three items, the first with the marker, keeps the quote out of his words and the Trigger in a bound task session", async () => {
    await writeTask(zaki, TASK);
    await turn(recorder(), TASK_AGENT, "turn-1", [...SPLIT, reply("ok")]);
    expect([episodes().map((episode) => [episode.kind, episode.trigger?.kind, episode.words]), bytes().includes("SPLIT-QUOTE-CANARY")]).toEqual([[["task", "task", []]], false]);
  });

  it("Zaki's first message split into three items keeps the quote out of his words and the Trigger in a session its task file does not name back", async () => {
    await writeTask(zaki, { ...TASK, session: "agent-other" });
    await turn(recorder(), TASK_AGENT, "turn-1", [...SPLIT, reply("ok")]);
    expect([episodes().map((episode) => [episode.kind, episode.trigger, episode.words]), bytes().includes("SPLIT-QUOTE-CANARY")]).toEqual([[["chat", null, []]], false]);
  });

  it("a plain chat's first turn keeps every message (control)", async () => {
    await turn(recorder(), CHAT, "turn-1", [user("first of mine"), user("second of mine")]);
    expect(episodes().map((episode) => episode.words)).toEqual([["first of mine", "second of mine"]]);
  });

  it("a task session's second turn keeps every message (control)", async () => {
    await writeTask(zaki, TASK);
    const record = recorder();
    await turn(record, TASK_AGENT, "turn-1", [user(BRIEF)]);
    await turn(record, TASK_AGENT, "turn-2", [user("follow up"), user("and another")]);
    expect(episodes().map((episode) => episode.words)).toEqual([["follow up", "and another"]]);
  });

  // Accepted by the ruling of 2026-12-11 10:34 UTC: "first" is the session's first RECORDED turn, so these two
  // measured cases (red-team round 2, S1) lose his words; they never record other people's text as his.
  it("accepted loss: when the session's first turn was not recorded, the next recorded turn keeps none of its messages", async () => {
    await writeTask(zaki, TASK);
    const record = recorder();
    timeline.failNext(TASK_AGENT.id, new Error("daemon gone"));
    await turn(record, TASK_AGENT, "turn-1", [user(BRIEF)]);
    await turn(record, TASK_AGENT, "turn-2", [user("HIS-FIRST-TYPED"), user("his second")]);
    expect(episodes().map((episode) => [episode.turns, episode.words])).toEqual([[["turn-2"], []]]);
  });

  it("accepted loss: when the session's earlier episode no longer reads, the next turn after the gap keeps none of its messages", async () => {
    await writeTask(zaki, TASK);
    const record = recorder();
    await turn(record, TASK_AGENT, "turn-1", [user(BRIEF)]);
    const [first] = files();
    fs.writeFileSync(path.join(zaki, "episodes", first), "not an episode any more\n");
    clock = new Date(Date.parse(T0) + 9 * HOUR);
    await turn(record, TASK_AGENT, "turn-2", [user("HIS-AFTER-GAP")]);
    expect([files().length, bytes().includes("HIS-AFTER-GAP")]).toEqual([2, false]);
  });
});

describe("EPI-5: other people's text stays out, end to end", () => {
  it("a tool's output, a source quote and a secret planted in the turn are absent from the file, while the step is kept", async () => {
    const shell = { ...tool("Bash", { type: "shell", command: "cat notes", output: "OUTPUT-CANARY" }) };
    await turn(recorder(), CHAT, "turn-1", [user(`my key is ${TOKEN}`), shell, reply("QUOTE-CANARY said so")]);
    const text = bytes();
    expect([text.includes("OUTPUT-CANARY"), text.includes(TOKEN), text.includes("cat notes"), episodes()[0].steps]).toEqual([false, false, false, ["Bash"]]);
  });
});

describe("23:03 acceptance: the month and the size cap", () => {
  it("an episode started in November keeps its file in November's folder when its next turn lands in December", async () => {
    clock = new Date("2026-11-30T23:30:00.000Z");
    const record = recorder();
    await turn(record, CHAT, "turn-1", [user("one")]);
    clock = new Date("2026-12-01T01:00:00.000Z");
    await turn(record, CHAT, "turn-2", [user("two")]);
    expect([files().map((rel) => rel.slice(0, 8)), episodes()[0].turns]).toEqual([["2026-11/"], ["turn-1", "turn-2"]]);
  });

  it("a text over the store's 2 MiB cap is never handed to the store", async () => {
    const handed: number[] = [];
    const write: typeof writeEpisode = async (root, ref, text, ...rest) => {
      handed.push(Buffer.byteLength(text));
      return writeEpisode(root, ref, text, ...rest);
    };
    await turn(recorder({ write, render: () => "x".repeat(MAX_EPISODE_FILE_BYTES + 1) }), CHAT, "turn-1", [user("one")]);
    expect([handed, files(), reasons()]).toEqual([[], [], ["too-large"]]);
  });

  it("a text of exactly 2 MiB is handed to the store (control)", async () => {
    const handed: number[] = [];
    const write: typeof writeEpisode = async (root, ref, text, ...rest) => {
      handed.push(Buffer.byteLength(text));
      return writeEpisode(root, ref, text, ...rest);
    };
    await turn(recorder({ write, render: () => "x".repeat(MAX_EPISODE_FILE_BYTES) }), CHAT, "turn-1", [user("one")]);
    expect(handed).toEqual([MAX_EPISODE_FILE_BYTES]);
  });
});

describe("00:01 acceptance: the forgotten-chat check runs inside the store's write", () => {
  it("a chat forgotten after the recorder's own check but before the write is not written", async () => {
    const write: typeof writeEpisode = async (root, ref, text, deps, allow) => {
      await addForgottenSession(zaki, CHAT.id);
      return writeEpisode(root, ref, text, deps, allow);
    };
    await turn(recorder({ write }), CHAT, "turn-1", [user("one")]);
    expect([files(), reasons()]).toEqual([[], ["forgotten"]]);
  });
});

describe("the hook's log lines", () => {
  it("every reason a turn is not recorded is one of a fixed list", () => {
    expect(NOT_RECORDED).toEqual([
      "bad-payload",
      "background",
      "helper",
      "plugin-session",
      "bad-ids",
      "no-turn-id",
      "settings-invalid",
      "folder-unusable",
      "setup-not-done",
      "learning-off",
      "state-unreadable",
      "state-unwritable",
      "forgotten",
      "read-failed",
      "read-timeout",
      "read-error",
      "turn-not-found",
      "queue-full",
      "episodes-unreadable",
      "already-recorded",
      "episode-invalid",
      "too-large",
      "write-failed",
      "unexpected",
    ]);
  });

  it("no log line carries text from the chat: its title, his message or the reply", async () => {
    const SENTINEL = "SENTINEL-7c1f";
    const agent = { id: "agent-chat", title: `Title ${SENTINEL}` };
    const items = [user(`Message ${SENTINEL}`), reply(`Reply ${SENTINEL}`)];
    const record = recorder();
    await turn(record, agent, "turn-1", items);
    await turn(record, agent, "turn-1", items);
    timeline.errorNext(agent.id, `error ${SENTINEL}`);
    await turn(record, agent, "turn-2", items);
    timeline.failNext(agent.id, new Error(`thrown ${SENTINEL}`));
    await turn(record, agent, "turn-3", items);
    await turn(recorder({ render: () => "x".repeat(MAX_EPISODE_FILE_BYTES + 1) }), agent, "turn-4", items);
    await turn(recorder({ render: () => { throw new Error(`render ${SENTINEL}`); } }), agent, "turn-5", items);
    expect([logs.length, logs.filter((line) => line.includes(SENTINEL)), bytes().includes(SENTINEL)]).toEqual([5, [], true]);
  });
});

// BT-5f/T-0193: the queue entry point catch-up and His verdict (T-0194) write through, and catch-up's turn entry.
describe("the recorder's queue and catch-up's entry (T-0193)", () => {
  const episodeRecorder = (over: Partial<TurnRecorderDeps> = {}) =>
    createEpisodeRecorder({ settings, resolveFolder: () => ({ ok: true, folder: zaki }), log: (line) => logs.push(line), now: () => clock, ...over });

  it("work handed to serially runs only after a write queued before it has finished", async () => {
    let writing: () => void = () => {};
    const started = new Promise<void>((resolve) => (writing = resolve));
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow: typeof writeEpisode = async (...args) => {
      writing();
      await gate;
      return writeEpisode(...args);
    };
    const record = episodeRecorder({ write: slow });
    timeline.addTurn(CHAT.id, "turn-1", [user("hello")]);
    const hooked = record.hook(fakeTurnAfterPayload(CHAT, "turn-1"), fakeHookContext(undefined, timeline.paseo));
    await started;
    const seen = record.serially(async () => files().length);
    release();
    await hooked;
    expect(await seen).toBe(1);
  });

  it("T-0202 rt1 S1: a learned update made while a turn of the same episode is being written lands after it: both are kept, the summary survives and the episode stays closed", async () => {
    const plain = episodeRecorder();
    await turn(plain.hook, CHAT, "turn-1", [user("one")]);
    const [rel] = files();
    const [month, name] = rel.split("/");
    let writing: () => void = () => {};
    const started = new Promise<void>((resolve) => (writing = resolve));
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow: typeof writeEpisode = async (...args) => {
      writing();
      await gate;
      return writeEpisode(...args);
    };
    const record = episodeRecorder({ write: slow });
    clock = new Date(Date.parse(T0) + MINUTE);
    timeline.addTurn(CHAT.id, "turn-2", [user("two")]);
    const hooked = record.hook(fakeTurnAfterPayload(CHAT, "turn-2"), fakeHookContext(undefined, timeline.paseo));
    // The turn has read the episode and waits to write it; the learning run's update arrives now.
    await started;
    const updated = record.updateLearned(zaki, { month, id: name.slice(0, -".md".length) }, { summary: "He planned the trip.", close: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    await hooked;
    expect([await updated, episodes().map((episode) => [episode.turns, episode.status, episode.summary])]).toMatchObject([
      { ok: true },
      [[["turn-1", "turn-2"], "closed", "He planned the trip."]],
    ]);
  });

  it("T-0202 rt1 S1: recorder.updateLearned answers queue-full past the pending cap and changes nothing", async () => {
    const plain = episodeRecorder();
    await turn(plain.hook, CHAT, "turn-1", [user("one")]);
    const [rel] = files();
    const [month, name] = rel.split("/");
    const before = bytes();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const record = episodeRecorder({ maxPending: 1 });
    const held = record.serially(() => gate);
    const answer = await record.updateLearned(zaki, { month, id: name.slice(0, -".md".length) }, { close: true });
    release();
    await held;
    expect([answer, bytes() === before]).toEqual(["queue-full", true]);
  });

  it("past the pending cap serially answers queue-full and never runs the work, and the queue takes work again once it drains", async () => {
    const record = episodeRecorder({ maxPending: 1 });
    let release: () => void = () => {};
    const blocker = record.serially(() => new Promise<string>((resolve) => (release = () => resolve("first"))));
    let ran = false;
    const refused = await record.serially(async () => {
      ran = true;
      return "second";
    });
    release();
    expect([refused, ran, await blocker, await record.serially(async () => "third")]).toEqual(["queue-full", false, "first", "third"]);
  });

  it("a rejection of work handed to serially reaches its caller and the queue goes on", async () => {
    const record = episodeRecorder();
    const failed = await record.serially(() => Promise.reject(new Error("boom"))).then(() => "resolved", (error: Error) => error.message);
    expect([failed, await record.serially(async () => "next")]).toEqual(["boom", "next"]);
  });

  it("recordTurn refuses a session carrying the plugin's key, ids outside Paseo's shape and a time that does not parse, and writes nothing", async () => {
    const record = episodeRecorder();
    const base = { root: zaki, session: "agent-chat", title: null, turnId: "turn-1", metadata: {}, items: [user("hello")], at: "2026-12-10T10:00:00.000Z", earlier: [] };
    const answers = [
      await record.recordTurn({ ...base, metadata: { "zaki-paseo": { job: "gather" } } }),
      await record.recordTurn({ ...base, session: "agent/../x" }),
      await record.recordTurn({ ...base, turnId: "turn/1" }),
      await record.recordTurn({ ...base, at: "not a time" }),
    ];
    expect([answers, files()]).toEqual([["plugin-session", "bad-ids", "bad-ids", "bad-payload"], []]);
  });

  it("recordTurn records a turn at its own time through the two-way task check", async () => {
    await writeTask(zaki, TASK);
    const record = episodeRecorder();
    const answer = await record.recordTurn({ root: zaki, session: TASK_AGENT.id, title: TASK_AGENT.title, turnId: "turn-1", metadata: TASK_AGENT.metadata, items: [user("go"), reply("done")], at: "2026-12-09T08:00:00.000Z", earlier: [] });
    expect([answer, episodes().map((episode) => [episode.kind, episode.task, episode.started, episode.last_turn, episode.words])]).toEqual([
      null,
      [["task", TASK.id, "2026-12-09T08:00:00.000Z", "2026-12-09T08:00:00.000Z", []]],
    ]);
  });
});

// BT-5h/T-0235 (LRN-9 (1), EPI-3, LRN-11 (3)): the learned skill and version a chat used, and the skill's last use.
// state/skills.json is seeded through the skill store's own writer (changeSkillsState), never hand-written, except
// the damaged copy, which no store statement can produce.
describe("LRN-9 (1), LRN-11 (3): the skill used and its last use", () => {
  const skillCall = (name: string) => tool("Skill", { type: "plain_text", label: name, icon: "sparkles", text: "SKILL-TEXT" });
  const BEFORE = "2026-12-01T09:00:00.000Z";
  const BETWEEN = "2026-12-05T09:00:00.000Z";
  const AFTER = "2026-12-20T09:00:00.000Z";
  const OLD_USE = "2026-11-01T09:00:00.000Z";
  const version = (number: number, approvedAt: string) => ({ number, approvedAt, episodes: [], digest: "d".repeat(64) });
  const STATE: SkillsState = {
    schema: 1,
    skills: {
      invoices: { installed: 2, versions: [version(1, BEFORE), version(2, BETWEEN)], never: false, lastUsed: OLD_USE },
      "board-pack": { installed: 1, versions: [version(1, BEFORE)], never: false, lastUsed: OLD_USE },
      "intro-calls": { installed: null, versions: [version(1, BEFORE)], never: false, lastUsed: OLD_USE },
      late: { installed: 1, versions: [version(1, AFTER)], never: false, lastUsed: null },
    },
  };
  const stateFile = () => path.join(zaki, "state", "skills.json");
  const seed = async (state: SkillsState = STATE) => {
    const written = await changeSkillsState(zaki, () => state);
    if (!written.ok) throw new Error("seed failed: " + written.reason);
  };
  const state = (): SkillsState => JSON.parse(fs.readFileSync(stateFile(), "utf8"));
  const used = () => episodes().map((episode) => episode.skill_used);
  const lastUseLogs = () => logs.filter((line) => line.startsWith(LAST_USE_NOT_RECORDED_PREFIX));

  it("a completed call to an installed learned skill records its name and installed version, and moves only its last use", async () => {
    await seed();
    await turn(recorder(), CHAT, "turn-1", [user("draft it"), skillCall("zaki-invoices"), reply("done")]);
    const after = state();
    expect([used(), after.skills.invoices.lastUsed, after.skills["board-pack"], after.skills["intro-calls"], after.skills.late, reasons()]).toEqual([
      [{ name: "zaki-invoices", version: 2 }],
      T0,
      STATE.skills["board-pack"],
      STATE.skills["intro-calls"],
      STATE.skills.late,
      [],
    ]);
  });

  it.each([
    ["a registry skill", "brain-search"],
    ["the plugin form", "zaki:invoices"],
    ["a near-miss name", "zaki-Invoices"],
  ])("%s is never recorded and moves no last use", async (_, name) => {
    await seed();
    const bytes0 = fs.readFileSync(stateFile(), "utf8");
    await turn(recorder(), CHAT, "turn-1", [user("go"), skillCall(name), reply("done")]);
    expect([used(), fs.readFileSync(stateFile(), "utf8") === bytes0]).toEqual([[null], true]);
  });

  it.each([
    ["turned off", "zaki-intro-calls", "intro-calls"],
    ["installed, but approved after the turn", "zaki-late", "late"],
  ])("a skill %s on the live hook records its name with no version", async (_, name, slug) => {
    await seed();
    await turn(recorder(), CHAT, "turn-1", [user("go"), skillCall(name), reply("done")]);
    const moved = slug === "late" ? T0 : OLD_USE;
    expect([used(), state().skills[slug].lastUsed]).toEqual([[{ name, version: null }], moved]);
  });

  it("a learned name with no entry (one an object's prototype answers, too) records no version and creates no entry", async () => {
    await seed();
    const bytes0 = fs.readFileSync(stateFile(), "utf8");
    await turn(recorder(), CHAT, "turn-1", [user("go"), skillCall("zaki-constructor"), skillCall("zaki-unknown"), reply("done")]);
    expect([used(), fs.readFileSync(stateFile(), "utf8") === bytes0, lastUseLogs()]).toEqual([[{ name: "zaki-constructor", version: null }], true, []]);
  });

  it("a turn whose learned skills move no last use never writes state/skills.json", async () => {
    await seed();
    const failing = { ...nodeSkillStoreDeps, fs: { ...nodeStoreFs, rename: async () => Promise.reject(Object.assign(new Error("no"), { code: "EACCES" })) } };
    await turn(recorder({ skills: failing }), CHAT, "turn-1", [user("go"), skillCall("zaki-unknown"), skillCall("zaki-intro-calls"), reply("done")]);
    expect([used(), lastUseLogs()]).toEqual([[{ name: "zaki-unknown", version: null }], []]);
  });

  it("with state/skills.json unreadable, the name is recorded with no version, the file is left as it was and the reason is logged", async () => {
    await fsp.writeFile(stateFile(), "{ not json");
    await turn(recorder(), CHAT, "turn-1", [user("go"), skillCall("zaki-invoices"), reply("done")]);
    expect([used(), fs.readFileSync(stateFile(), "utf8"), lastUseLogs(), reasons()]).toEqual([
      [{ name: "zaki-invoices", version: null }],
      "{ not json",
      [LAST_USE_NOT_RECORDED_PREFIX + "unreadable"],
      [],
    ]);
  });

  // Red-team rt1 S1: the last use is written from the state read inside the skill store's lock, never the earlier copy.
  it("a Turn off landing between the version read and the last-use write stays turned off", async () => {
    await seed();
    const write: TurnRecorderDeps["write"] = async (...args) => {
      const written = await writeEpisode(...args);
      const off = await changeSkillsState(zaki, (s) => ({ ...s, skills: { ...s.skills, invoices: { ...s.skills.invoices, installed: null } } }));
      if (!off.ok) throw new Error("turn off failed: " + off.reason);
      return written;
    };
    await turn(recorder({ write }), CHAT, "turn-1", [user("go"), skillCall("zaki-invoices"), reply("done")]);
    const after = state().skills.invoices;
    expect([used(), after.installed, after.lastUsed]).toEqual([[{ name: "zaki-invoices", version: 2 }], null, OLD_USE]);
  });

  // Red-team rt1 N1: a version approved at the turn's very time was installed at that turn.
  it("a version approved at exactly the turn's time is the version recorded", async () => {
    await seed({ ...STATE, skills: { ...STATE.skills, late: { ...STATE.skills.late, versions: [version(1, T0)] } } });
    await turn(recorder(), CHAT, "turn-1", [user("go"), skillCall("zaki-late"), reply("done")]);
    expect(used()).toEqual([{ name: "zaki-late", version: 1 }]);
  });

  it("a later turn using another skill keeps the first skill used and moves the other's last use", async () => {
    await seed();
    const record = recorder();
    await turn(record, CHAT, "turn-1", [user("go"), skillCall("zaki-invoices"), reply("done")]);
    clock = new Date(Date.parse(T0) + HOUR);
    await turn(record, CHAT, "turn-2", [user("and the pack"), skillCall("zaki-board-pack"), reply("done")]);
    const after = state();
    expect([used(), after.skills.invoices.lastUsed, after.skills["board-pack"].lastUsed]).toEqual([
      [{ name: "zaki-invoices", version: 2 }],
      T0,
      clock.toISOString(),
    ]);
  });

  it("a Skill call to a learned name with no status records nothing and logs the fixed line", async () => {
    await seed();
    const bare = { ...skillCall("zaki-invoices") } as Record<string, unknown>;
    delete bare.status;
    await turn(recorder(), CHAT, "turn-1", [user("go"), bare, reply("done")]);
    expect([used(), state().skills.invoices.lastUsed, logs.filter((line) => line === SKILL_CALL_NO_STATUS_LINE).length]).toEqual([[null], OLD_USE, 1]);
  });

  it("a last use that cannot be written leaves the episode recorded and logs the reason", async () => {
    await seed();
    const failing = { ...nodeSkillStoreDeps, fs: { ...nodeStoreFs, rename: async () => Promise.reject(Object.assign(new Error("no"), { code: "EACCES" })) } };
    await turn(recorder({ skills: failing }), CHAT, "turn-1", [user("go"), skillCall("zaki-invoices"), reply("done")]);
    expect([used(), state().skills.invoices.lastUsed, lastUseLogs(), reasons()]).toEqual([
      [{ name: "zaki-invoices", version: 2 }],
      OLD_USE,
      [LAST_USE_NOT_RECORDED_PREFIX + "unwritable"],
      [],
    ]);
  });

  describe("a turn catch-up records late", () => {
    const caught = (turnId: string, at: string, name: string) => ({
      root: zaki,
      session: CHAT.id,
      title: null,
      turnId,
      metadata: {},
      items: [user("go"), skillCall(name), reply("done")],
      at,
      earlier: [],
    });
    const episodeRecorder = () =>
      createEpisodeRecorder({ settings, resolveFolder: () => ({ ok: true, folder: zaki }), log: (line) => logs.push(line), now: () => clock });

    it("records the one version approved by the turn's time, though another is installed now", async () => {
      await seed();
      const answer = await episodeRecorder().recordTurn(caught("turn-1", "2026-12-03T09:00:00.000Z", "zaki-invoices"));
      expect([answer, used(), state().skills.invoices.lastUsed]).toEqual([null, [{ name: "zaki-invoices", version: 1 }], "2026-12-03T09:00:00.000Z"]);
    });

    it("records no version when two versions were approved by the turn's time", async () => {
      await seed();
      await episodeRecorder().recordTurn(caught("turn-1", "2026-12-06T09:00:00.000Z", "zaki-invoices"));
      expect(used()).toEqual([{ name: "zaki-invoices", version: null }]);
    });

    // Red-team rt1 N3: a late turn joining a newer episode moves the last use to its own time, never the episode's.
    it("a late turn joining a newer episode moves the last use to the late turn's own time", async () => {
      await seed();
      const record = episodeRecorder();
      const answers = [
        await record.recordTurn({ ...caught("turn-2", T0, "zaki-board-pack"), earlier: ["turn-1"] }),
        await record.recordTurn(caught("turn-1", "2026-12-10T09:00:00.000Z", "zaki-invoices")),
      ];
      expect([answers, episodes().map((episode) => [episode.turns, episode.last_turn]), state().skills.invoices.lastUsed]).toEqual([
        [null, null],
        [[["turn-2", "turn-1"], T0]],
        "2026-12-10T09:00:00.000Z",
      ]);
    });

    it("never moves a last use back to an older turn's time", async () => {
      const newer = "2026-12-08T09:00:00.000Z";
      await seed({ ...STATE, skills: { ...STATE.skills, invoices: { ...STATE.skills.invoices, lastUsed: newer } } });
      await episodeRecorder().recordTurn(caught("turn-1", "2026-12-06T09:00:00.000Z", "zaki-invoices"));
      expect([used().length, state().skills.invoices.lastUsed]).toEqual([1, newer]);
    });

    it("a forgotten chat writes neither an episode nor a last use", async () => {
      await seed();
      const bytes0 = fs.readFileSync(stateFile(), "utf8");
      await addForgottenSession(zaki, CHAT.id);
      const answer = await episodeRecorder().recordTurn(caught("turn-1", "2026-12-03T09:00:00.000Z", "zaki-invoices"));
      expect([answer, files(), fs.readFileSync(stateFile(), "utf8") === bytes0]).toEqual(["forgotten", [], true]);
    });
  });
});

// BT-5i/T-0259 (INT-2, EPI-1, EPI-3): the weekly interview, a visible session carrying the zaki-interview key, is
// recorded as kind interview. Its first message is Zaki's question list (text a learning run wrote from episodes that
// quote other people), so the first recorded turn keeps none of its messages, as a task session's does.
describe("EPI-1, EPI-3: the interview session", () => {
  const INTERVIEW_AGENT = { id: "agent-interview", title: "Zaki interview", metadata: { "zaki-interview": T0 } };
  // Zaki's first message as two items: only the first carries the marker sentence.
  const QUESTIONS = [user(`Zaki started this session for the user's weekly interview. ${ZAKI_WROTE_MARKER}.`), user("1. QUESTION-CANARY On Bob's invoice you paid early: is that how you always want it?")];

  it("a session with the zaki-interview key is recorded as kind interview, and a chat without it as kind chat", async () => {
    const record = recorder();
    await turn(record, INTERVIEW_AGENT, "turn-1", [...QUESTIONS, reply("First question?")]);
    await turn(record, CHAT, "turn-1", [user("hello"), reply("hi")]);
    const got = episodes()
      .map((episode) => [episode.session, episode.kind, episode.task])
      .sort();
    expect(got).toEqual([
      ["agent-chat", "chat", null],
      ["agent-interview", "interview", null],
    ]);
  });

  it("the interview's first recorded turn keeps none of Zaki's question list, and his answer in the next turn is kept as his words and Trigger", async () => {
    const record = recorder();
    await turn(record, INTERVIEW_AGENT, "turn-1", [...QUESTIONS, reply("First question?")]);
    await turn(record, INTERVIEW_AGENT, "turn-2", [user("I always pay early when the supplier is small"), reply("Thanks. Next?")]);
    expect([episodes().map((episode) => [episode.kind, episode.trigger, episode.words, episode.turns]), bytes().includes("QUESTION-CANARY")]).toEqual([
      [["interview", { kind: "message", text: "I always pay early when the supplier is small" }, ["I always pay early when the supplier is small"], ["turn-1", "turn-2"]]],
      false,
    ]);
  });

  it("a session carrying both the zaki-paseo and the zaki-interview keys is never recorded", async () => {
    await turn(recorder(), { ...INTERVIEW_AGENT, metadata: { "zaki-interview": T0, "zaki-paseo": { job: "gather" } } }, "turn-1", [user("job"), reply("ok")]);
    expect([files(), reasons()]).toEqual([[], ["plugin-session"]]);
  });

  it("catch-up's recordTurn records an interview turn as kind interview and keeps none of its first turn's messages", async () => {
    const answer = await createEpisodeRecorder({ settings, resolveFolder: () => ({ ok: true, folder: zaki }), log: (line) => logs.push(line), now: () => clock }).recordTurn({
      root: zaki,
      session: INTERVIEW_AGENT.id,
      title: INTERVIEW_AGENT.title,
      turnId: "turn-1",
      metadata: INTERVIEW_AGENT.metadata,
      items: [...QUESTIONS, reply("First question?")],
      at: "2026-12-09T08:00:00.000Z",
      earlier: [],
    });
    expect([answer, episodes().map((episode) => [episode.kind, episode.words]), bytes().includes("QUESTION-CANARY")]).toEqual([null, [["interview", []]], false]);
  });

  it("a session bound to its task through the two-way check stays kind task even when it also carries the zaki-interview key", async () => {
    await writeTask(zaki, TASK);
    await turn(recorder(), { ...TASK_AGENT, metadata: { ...TASK_AGENT.metadata, "zaki-interview": T0 } }, "turn-1", [user("go"), reply("done")]);
    expect(episodes().map((episode) => [episode.kind, episode.task])).toEqual([["task", TASK.id]]);
  });
});
