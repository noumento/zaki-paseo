// BT-5f/T-0193 (EPI-2): catch-up records each turn the hook missed, once, through the recorder's own queue and
// decision, reading only chats the session list shows as changed. Driven through the typed Paseo fake's session
// list and timeline; real temporary Zaki folders, synthetic ids and text only.
import { promises as fsp } from "node:fs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Episode } from "../../shared/episodes";
import type { Task } from "../../shared/tasks";
import { registerZakiSettings, type ZakiSettingsHandle } from "../settings";
import { writeTask } from "../tasks/store";
import {
  createFakeAgentDirectory,
  createFakeServer,
  createFakeTimeline,
  type FakeAgentDirectory,
  type FakeDirectoryAgent,
  type FakeDirectoryEntry,
  fakeDirectoryEntry,
  fakeHookContext,
  fakeTurnAfterPayload,
  type FakeHookAgent,
  type FakeServer,
  type FakeTimeline,
} from "../testing/fake-paseo";
import { createEpisodeRecorder, type EpisodeRecorder, NOT_RECORDED_PREFIX, type TurnRecorderDeps } from "./capture";
import { CATCH_UP_PAGE_CAP, CATCH_UP_PAGE_LIMIT, CATCH_UP_PREFIX, type CatchUpDeps, type CatchUpPaseo, createCatchUp, RUNNING_TURN_TOLERANCE_MS } from "./catch-up";
import { parseEpisodeFile, renderEpisode } from "./format";
import { addForgottenSession } from "./forgotten";
import { EPISODES_STATE_FILE } from "./state";
import { nodeEpisodeStoreDeps, writeEpisode } from "./store";

/** The fake timeline stamps its entries 2026-12-11T10:00:<n>Z, n counting up from 1. */
const SINCE = "2026-12-11T09:00:00.000Z";
const CHANGED = "2026-12-11T11:00:00.000Z";
const BEFORE_SINCE = "2026-12-11T08:00:00.000Z";
const LATER = "2026-12-11T12:00:00.000Z";

const user = (text: string) => ({ type: "user_message", text, messageId: "m-u" });
const reply = (text: string) => ({ type: "assistant_message", text, messageId: "m-a" });

let tmp: string;
let zaki: string;
let server: FakeServer;
let settings: ZakiSettingsHandle;
let timeline: FakeTimeline;
let listed: FakeDirectoryEntry[];
let directory: FakeAgentDirectory;
let logs: string[];
let clock: Date;

async function makeZaki(folder: string, since: string | null = SINCE) {
  await fsp.mkdir(path.join(folder, "state"), { recursive: true });
  await fsp.mkdir(path.join(folder, "tasks"), { recursive: true });
  // Setup's manifest, which setup writes last: the folder counts as set up.
  await fsp.writeFile(path.join(folder, "state", "templates.json"), "{}\n");
  if (since !== null) {
    await fsp.writeFile(path.join(folder, "state", EPISODES_STATE_FILE), JSON.stringify({ schema: 1, recordingSince: since, learnFromWork: true }) + "\n");
  }
}

beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0193-catch-up-")));
  zaki = path.join(tmp, "Zaki");
  await makeZaki(zaki);
  server = createFakeServer();
  settings = registerZakiSettings(server);
  server.setSettingsValues("zaki", { folder: zaki });
  timeline = createFakeTimeline();
  listed = [];
  directory = createFakeAgentDirectory(listed);
  logs = [];
  clock = new Date("2026-12-11T10:30:00.000Z");
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

function recorderOf(over: Partial<TurnRecorderDeps> = {}): EpisodeRecorder {
  return createEpisodeRecorder({ settings, resolveFolder: () => ({ ok: true, folder: zaki }), log: (line) => logs.push(line), now: () => clock, ...over });
}

function catchUpOf(recorder: EpisodeRecorder, over: Partial<CatchUpDeps> = {}) {
  return createCatchUp({ settings, resolveFolder: () => ({ ok: true, folder: zaki }), recorder, log: (line) => logs.push(line), now: () => clock, ...over });
}

const paseo = (): CatchUpPaseo => ({ agents: { list: directory.paseo.agents.list, ref: timeline.paseo.agents.ref } });

/** A session in Paseo's list: a visible, idle chat, last changed after recording started, unless told otherwise. */
function list(id: string, over: Partial<FakeDirectoryAgent> = {}) {
  listed.push(fakeDirectoryEntry({ id, status: "idle", title: "A chat", updatedAt: CHANGED, metadata: {}, ...over }));
}

/** A turn the hook saw end. */
function hooked(recorder: EpisodeRecorder, agent: Partial<FakeHookAgent> & { id: string }, turnId: string) {
  return recorder.hook(fakeTurnAfterPayload(agent, turnId), fakeHookContext(undefined, timeline.paseo));
}

function files(root = zaki): string[] {
  const dir = path.join(root, "episodes");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .flatMap((month) => fs.readdirSync(path.join(dir, month)).map((name) => `${month}/${name}`))
    .sort();
}

function episodes(root = zaki): Episode[] {
  return files(root).map((rel) => {
    const parsed = parseEpisodeFile(fs.readFileSync(path.join(root, "episodes", rel), "utf8"));
    if (!parsed.ok) throw new Error("unparsed episode " + rel);
    return parsed.episode;
  });
}

const bytes = () => files().map((rel) => fs.readFileSync(path.join(zaki, "episodes", rel), "utf8")).join("\n");
const readsOf = (id: string) => timeline.calls.filter((call) => call.agentId === id).length;
const catchUpLines = () => logs.filter((line) => line.startsWith(CATCH_UP_PREFIX)).map((line) => line.slice(CATCH_UP_PREFIX.length));
/** The time of the fake timeline's newest entry so far. */
const lastStamp = async (id: string) => {
  const page = await timeline.paseo.agents.ref(id).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
  timeline.calls.pop();
  return page.entries.at(-1)?.timestamp ?? "none";
};

const TASK: Task = {
  id: "t-0123456789ab",
  title: "Pay the March invoice",
  status: "in_progress",
  created: SINCE,
  updated: SINCE,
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

describe("EPI-2: a turn the hook missed is recorded once", () => {
  it("a missed turn is recorded by the next pass, and a second pass adds nothing", async () => {
    timeline.addTurn("agent-a", "turn-1", [user("hello"), reply("hi")]);
    list("agent-a");
    const catchUp = catchUpOf(recorderOf());
    await catchUp.run(paseo());
    const once = bytes();
    await catchUp.run(paseo());
    expect([episodes().map((episode) => [episode.session, episode.turns, episode.words]), bytes() === once]).toEqual([[["agent-a", ["turn-1"], ["hello"]]], true]);
  });

  it("T-0202: a pass with a history episode on disk leaves that file byte-identical and records a missed chat turn", async () => {
    const history: Episode = {
      id: "e-00000000000f",
      session: null,
      title: "Re: March invoice",
      kind: "history",
      task: null,
      project: null,
      started: "2026-12-01T10:00:00.000Z",
      last_turn: "2026-12-01T10:00:00.000Z",
      close_by: "2026-12-15",
      status: "open",
      task_type: null,
      skill_used: null,
      edit_measure: null,
      earlier_practice: null,
      turns: [],
      trigger: { kind: "message", text: "Paid, thanks." },
      words: ["Paid, thanks."],
      steps: [],
      brain_pages: [],
      files_written: [],
      last_reply: null,
      verdict: [],
      summary: null,
      outcome: null,
    };
    const historyText = renderEpisode(history);
    expect(await writeEpisode(zaki, { month: "2026-12", id: history.id }, historyText)).toEqual({ ok: true });
    timeline.addTurn("agent-a", "turn-1", [user("hello"), reply("hi")]);
    list("agent-a");
    await catchUpOf(recorderOf()).run(paseo());
    expect([
      episodes()
        .map((episode) => [episode.session, episode.turns])
        .sort(),
      fs.readFileSync(path.join(zaki, "episodes", "2026-12", history.id + ".md"), "utf8") === historyText,
    ]).toEqual([
      [
        [null, []],
        ["agent-a", ["turn-1"]],
      ],
      true,
    ]);
  });

  it("missed turns are appended oldest first, and the episode's last turn is the newest turn's own time", async () => {
    timeline.addTurn("agent-a", "turn-1", [user("first"), reply("r1")]);
    timeline.addTurn("agent-a", "turn-2", [user("second"), reply("r2")]);
    const end = await lastStamp("agent-a");
    list("agent-a");
    await catchUpOf(recorderOf()).run(paseo());
    expect(episodes().map((episode) => [episode.turns, episode.words, episode.last_turn, episode.started])).toEqual([[["turn-1", "turn-2"], ["first", "second"], end, "2026-12-11T10:00:02.000Z"]]);
  });

  it("a caught turn older than the episode's last turn joins it and leaves the last turn where it was", async () => {
    const recorder = recorderOf();
    timeline.addTurn("agent-a", "turn-1", [user("missed"), reply("r1")]);
    timeline.addTurn("agent-a", "turn-2", [user("hooked"), reply("r2")]);
    await hooked(recorder, { id: "agent-a" }, "turn-2");
    list("agent-a", { updatedAt: LATER });
    await catchUpOf(recorder).run(paseo());
    expect(episodes().map((episode) => [episode.turns, episode.last_turn])).toEqual([[["turn-2", "turn-1"], clock.toISOString()]]);
  });

  it("the hook and a pass delivering the same turn at once record it once, run after run, as a hook alone does in a clean folder", async () => {
    const counts: number[][] = [];
    for (let round = 0; round < 20; round += 1) {
      const raced = path.join(tmp, `raced-${round}`);
      const control = path.join(tmp, `control-${round}`);
      await makeZaki(raced);
      await makeZaki(control);
      const agent = `agent-r${round}`;
      timeline.addTurn(agent, "turn-1", [user("one"), reply("r")]);
      listed.splice(0, listed.length);
      list(agent);
      const racedRecorder = createEpisodeRecorder({ settings, resolveFolder: () => ({ ok: true, folder: raced }), log: (line) => logs.push(line), now: () => clock });
      const catchUp = createCatchUp({ settings, resolveFolder: () => ({ ok: true, folder: raced }), recorder: racedRecorder, log: (line) => logs.push(line), now: () => clock });
      await Promise.all([catchUp.run(paseo()), hooked(racedRecorder, { id: agent }, "turn-1")]);
      const controlRecorder = createEpisodeRecorder({ settings, resolveFolder: () => ({ ok: true, folder: control }), log: (line) => logs.push(line), now: () => clock });
      await hooked(controlRecorder, { id: agent }, "turn-1");
      counts.push([files(raced).length, episodes(raced).flatMap((episode) => episode.turns).length, files(control).length, episodes(control).flatMap((episode) => episode.turns).length]);
    }
    expect(counts).toEqual(Array.from({ length: 20 }, () => [1, 1, 1, 1]));
  });

  it("a hook turn and a catch-up turn on one chat landing together are both kept (the 10:25 acceptance)", async () => {
    // Every write waits a little, so two writers outside one queue would both read the episode before either writes.
    const slowWrite: typeof writeEpisode = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return writeEpisode(...args);
    };
    const recorder = recorderOf({ write: slowWrite });
    timeline.addTurn("agent-a", "turn-0", [user("zero"), reply("r0")]);
    await hooked(recorder, { id: "agent-a" }, "turn-0");
    timeline.addTurn("agent-a", "turn-1", [user("missed"), reply("r1")]);
    timeline.addTurn("agent-a", "turn-2", [user("hooked"), reply("r2")]);
    list("agent-a", { updatedAt: LATER });
    await Promise.all([catchUpOf(recorder).run(paseo()), hooked(recorder, { id: "agent-a" }, "turn-2")]);
    expect(episodes().map((episode) => [...episode.turns].sort())).toEqual([["turn-0", "turn-1", "turn-2"]]);
  });

  it("the pass's start snapshot is queued ahead of the hook that started it, so a turn missed before a hooked one is still found", async () => {
    // Catch-up's own listing of episodes is slow: a snapshot taken outside the queue would see the hooked turn.
    const slowStore = {
      ...nodeEpisodeStoreDeps,
      fs: {
        ...nodeEpisodeStoreDeps.fs,
        readdir: async (dir: string) => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return nodeEpisodeStoreDeps.fs.readdir(dir);
        },
      },
    };
    // The folder exists, so the listing reads it (an absent folder lists nothing without reading).
    await fsp.mkdir(path.join(zaki, "episodes"));
    const recorder = recorderOf();
    timeline.addTurn("agent-a", "turn-1", [user("missed during the reload"), reply("r1")]);
    timeline.addTurn("agent-a", "turn-2", [user("after the reload"), reply("r2")]);
    // The list's last change is the turn's end, earlier than the hook's recording time.
    list("agent-a", { updatedAt: await lastStamp("agent-a") });
    const catchUp = catchUpOf(recorder, { store: slowStore });
    catchUp.hold(paseo());
    await hooked(recorder, { id: "agent-a" }, "turn-2");
    await catchUp.idle();
    expect(episodes().map((episode) => [...episode.turns].sort())).toEqual([["turn-1", "turn-2"]]);
  });
});

describe("EPI-2: his words in a task session's first turn caught late (the 10:34 acceptance)", () => {
  it("catch-up recording a task session's first turn after a later turn keeps none of its messages in his words or the Trigger, and a later caught turn keeps his", async () => {
    await writeTask(zaki, TASK);
    const recorder = recorderOf();
    const agent = { id: "agent-task", title: "Pay the March invoice", metadata: { "zaki-task": TASK.id } };
    timeline.addTurn(agent.id, "turn-1", [user("ZAKI-START-CANARY please pay"), user("ZAKI-SPLIT-CANARY"), reply("on it")]);
    timeline.addTurn(agent.id, "turn-2", [user("his second words"), reply("ok")]);
    await hooked(recorder, agent, "turn-2");
    timeline.addTurn(agent.id, "turn-3", [user("his third words"), reply("done")]);
    list(agent.id, { updatedAt: LATER, metadata: agent.metadata });
    await catchUpOf(recorder).run(paseo());
    const [episode] = episodes();
    const text = bytes();
    expect([episode.kind, [...episode.turns].sort(), episode.words, text.includes("CANARY"), episode.trigger?.kind]).toEqual(["task", ["turn-1", "turn-2", "turn-3"], ["his third words"], false, "task"]);
  });

  it("in a chat carrying the task key but bound to no task, a first turn caught late reaches neither his words nor the Trigger", async () => {
    await writeTask(zaki, { ...TASK, session: "agent-other" });
    const recorder = recorderOf();
    const agent = { id: "agent-task", metadata: { "zaki-task": TASK.id } };
    timeline.addTurn(agent.id, "turn-1", [user("ZAKI-START-CANARY please pay"), reply("on it")]);
    timeline.addTurn(agent.id, "turn-2", [user("his second words"), reply("ok")]);
    await hooked(recorder, agent, "turn-2");
    list(agent.id, { updatedAt: LATER, metadata: agent.metadata });
    await catchUpOf(recorder).run(paseo());
    const [episode] = episodes();
    expect([episode.kind, [...episode.turns].sort(), episode.words, episode.trigger]).toEqual(["chat", ["turn-1", "turn-2"], [], null]);
  });
});

describe("EPI-2: which chats a pass reads", () => {
  it("of a changed chat, a chat whose last change is not newer than its last recorded turn and one last changed before recording started, only the first is read", async () => {
    const recorder = recorderOf();
    timeline.addTurn("agent-new", "turn-1", [user("new"), reply("r")]);
    timeline.addTurn("agent-seen", "turn-1", [user("seen"), reply("r")]);
    await hooked(recorder, { id: "agent-seen" }, "turn-1");
    timeline.addTurn("agent-old", "turn-1", [user("old"), reply("r")]);
    list("agent-new");
    list("agent-seen", { updatedAt: "2026-12-11T10:20:00.000Z" });
    list("agent-old", { updatedAt: BEFORE_SINCE });
    const before = ["agent-new", "agent-seen", "agent-old"].map(readsOf);
    await catchUpOf(recorder).run(paseo());
    const after = ["agent-new", "agent-seen", "agent-old"].map(readsOf);
    expect([after.map((count, index) => count - before[index]), episodes().map((episode) => episode.session).sort()]).toEqual([
      [1, 0, 0],
      ["agent-new", "agent-seen"],
    ]);
  });

  it("a turn that ended before recording started is not recorded, and a later turn of the same chat is", async () => {
    timeline.addTurn("agent-a", "turn-1", [user("before")]);
    timeline.addTurn("agent-a", "turn-2", [user("after")]);
    await fsp.writeFile(path.join(zaki, "state", EPISODES_STATE_FILE), JSON.stringify({ schema: 1, recordingSince: "2026-12-11T10:00:01.500Z", learnFromWork: true }) + "\n");
    list("agent-a");
    await catchUpOf(recorderOf()).run(paseo());
    expect(episodes().map((episode) => [episode.turns, episode.words])).toEqual([[["turn-2"], ["after"]]]);
  });

  it("a forgotten chat is not read, while a changed chat beside it is recorded", async () => {
    await addForgottenSession(zaki, "agent-forgot");
    timeline.addTurn("agent-forgot", "turn-1", [user("secret plans")]);
    timeline.addTurn("agent-a", "turn-1", [user("hello")]);
    list("agent-forgot");
    list("agent-a");
    await catchUpOf(recorderOf()).run(paseo());
    expect([readsOf("agent-forgot"), readsOf("agent-a"), episodes().map((episode) => episode.session)]).toEqual([0, 1, ["agent-a"]]);
  });

  it("a background session, an internal helper and a session carrying the plugin's key are not read, while a changed chat beside them is", async () => {
    for (const id of ["agent-bg", "agent-int", "agent-key", "agent-a"]) timeline.addTurn(id, "turn-1", [user("words of " + id)]);
    list("agent-bg", { background: true });
    list("agent-int", { internal: true });
    list("agent-key", { metadata: { "zaki-paseo": { job: "gather" } } });
    list("agent-a");
    await catchUpOf(recorderOf()).run(paseo());
    expect([["agent-bg", "agent-int", "agent-key", "agent-a"].map(readsOf), episodes().map((episode) => episode.session)]).toEqual([[0, 0, 0, 1], ["agent-a"]]);
  });

  it("a session id outside Paseo's shape is not read", async () => {
    timeline.addTurn("agent/../x", "turn-1", [user("one")]);
    timeline.addTurn("agent-a", "turn-1", [user("two")]);
    list("agent/../x");
    list("agent-a");
    await catchUpOf(recorderOf()).run(paseo());
    expect([readsOf("agent/../x"), readsOf("agent-a"), files().length]).toEqual([0, 1, 1]);
  });

  it("a running chat's latest turn is left to the hook, and its earlier missed turn is recorded", async () => {
    timeline.addTurn("agent-a", "turn-1", [user("finished"), reply("r")]);
    timeline.addTurn("agent-a", "turn-2", [user("still going")]);
    list("agent-a", { status: "running" });
    await catchUpOf(recorderOf()).run(paseo());
    expect(episodes().map((episode) => episode.turns)).toEqual([["turn-1"]]);
  });

  it("an idle chat with an active turn leaves that turn to the hook", async () => {
    timeline.addTurn("agent-a", "turn-1", [user("finished"), reply("r")]);
    timeline.addTurn("agent-a", "turn-2", [user("still going")]);
    list("agent-a", { activeTurn: { turnId: "turn-2" } as never });
    await catchUpOf(recorderOf()).run(paseo());
    expect(episodes().map((episode) => episode.turns)).toEqual([["turn-1"]]);
  });

  it("an archived chat is listed, read and its missed turn recorded", async () => {
    timeline.addTurn("agent-arch", "turn-1", [user("archived words")]);
    list("agent-arch", { archivedAt: "2026-12-11T10:10:00.000Z" });
    await catchUpOf(recorderOf()).run(paseo());
    expect([directory.calls[0]?.filter?.includeArchived, episodes().map((episode) => episode.session)]).toEqual([true, ["agent-arch"]]);
  });

  it("a chat whose read fails is logged and the next chat is still recorded", async () => {
    timeline.addTurn("agent-bad", "turn-1", [user("one")]);
    timeline.addTurn("agent-a", "turn-1", [user("two")]);
    timeline.failNext("agent-bad", new Error("gone"));
    list("agent-bad");
    list("agent-a");
    await catchUpOf(recorderOf()).run(paseo());
    expect([episodes().map((episode) => episode.session), catchUpLines().filter((line) => line.startsWith("a chat could not be read")).length]).toEqual([["agent-a"], 1]);
  });

  it("a read cut short by the entry limit while its oldest turn is after recording started is logged, and what it read is recorded", async () => {
    timeline.addTurn("agent-a", "turn-1", [user("one")]);
    timeline.addTurn("agent-a", "turn-2", [user("two")]);
    timeline.addTurn("agent-a", "turn-3", [user("three")]);
    list("agent-a");
    await catchUpOf(recorderOf(), { timelineLimit: 2 }).run(paseo());
    expect([episodes().map((episode) => episode.turns), catchUpLines().filter((line) => line.startsWith("a chat's read was cut")).length]).toEqual([[["turn-2", "turn-3"]], 1]);
  });
});

describe("EPI-1, EPI-2: a pass that records nothing", () => {
  it("with Learn from my work off, nothing is listed, read or written", async () => {
    server.setSettingsValues("zaki", { folder: zaki, learnFromWork: false });
    timeline.addTurn("agent-a", "turn-1", [user("one")]);
    list("agent-a");
    await catchUpOf(recorderOf()).run(paseo());
    expect([directory.calls.length, timeline.calls.length, files()]).toEqual([0, 0, []]);
  });

  it("before setup is done, nothing is listed, read or written, as for the hook", async () => {
    await fsp.rm(path.join(zaki, "state", "templates.json"));
    timeline.addTurn("agent-a", "turn-1", [user("one")]);
    list("agent-a");
    await catchUpOf(recorderOf()).run(paseo());
    expect([directory.calls.length, timeline.calls.length, files()]).toEqual([0, 0, []]);
  });

  it("with settings that cannot be read, nothing is listed, read or written", async () => {
    server.setSettingsInvalid("zaki", "folder: bad");
    timeline.addTurn("agent-a", "turn-1", [user("one")]);
    list("agent-a");
    await catchUpOf(recorderOf()).run(paseo());
    expect([directory.calls.length, timeline.calls.length, files()]).toEqual([0, 0, []]);
  });

  it("with state/episodes.json damaged, nothing is listed, read or written", async () => {
    await fsp.writeFile(path.join(zaki, "state", EPISODES_STATE_FILE), "{ not json");
    timeline.addTurn("agent-a", "turn-1", [user("one")]);
    list("agent-a");
    await catchUpOf(recorderOf()).run(paseo());
    expect([directory.calls.length, timeline.calls.length, files()]).toEqual([0, 0, []]);
  });

  it("on a first pass with no recording start yet, recording starts now and no earlier turn is recorded", async () => {
    await fsp.rm(path.join(zaki, "state", EPISODES_STATE_FILE));
    timeline.addTurn("agent-a", "turn-1", [user("one")]);
    list("agent-a");
    await catchUpOf(recorderOf()).run(paseo());
    const state = JSON.parse(await fsp.readFile(path.join(zaki, "state", EPISODES_STATE_FILE), "utf8")) as { recordingSince: string };
    expect([state.recordingSince, files()]).toEqual([clock.toISOString(), []]);
  });
});

describe("EPI-2: a pass is bounded", () => {
  it("a list longer than the page cap stops at the cap and says so in the log", async () => {
    for (let n = 0; n < CATCH_UP_PAGE_LIMIT * CATCH_UP_PAGE_CAP + 1; n += 1) list(`agent-${n}`, { updatedAt: BEFORE_SINCE });
    await catchUpOf(recorderOf()).run(paseo());
    expect([directory.calls.length, catchUpLines().filter((line) => line.startsWith("the session list stopped at the page cap")).length]).toEqual([CATCH_UP_PAGE_CAP, 1]);
  });

  it("a list that fits reads every page and logs no cap", async () => {
    for (let n = 0; n < CATCH_UP_PAGE_LIMIT + 1; n += 1) list(`agent-${n}`, { updatedAt: BEFORE_SINCE });
    await catchUpOf(recorderOf()).run(paseo());
    expect([directory.calls.length, catchUpLines().filter((line) => line.startsWith("the session list stopped at the page cap")).length]).toEqual([2, 0]);
  });

  it("a pass whose time budget is spent reads no further chat and says so", async () => {
    timeline.addTurn("agent-a", "turn-1", [user("one")]);
    list("agent-a");
    await catchUpOf(recorderOf(), { passBudgetMs: 0 }).run(paseo());
    expect([readsOf("agent-a"), files(), catchUpLines().filter((line) => line.startsWith("the pass stopped at its time budget")).length]).toEqual([0, [], 1]);
  });

  it("a pass started while one runs does nothing", async () => {
    timeline.addTurn("agent-a", "turn-1", [user("one")]);
    list("agent-a");
    const catchUp = catchUpOf(recorderOf());
    const [first, second] = await Promise.all([catchUp.run(paseo()), catchUp.run(paseo())]);
    expect([first.status, second.status, readsOf("agent-a"), directory.calls.length]).toEqual(["done", "already-running", 1, 1]);
  });

  it("hold starts one pass on the first usable Paseo object only, and none on an object without the list or the timeline", async () => {
    timeline.addTurn("agent-a", "turn-1", [user("one")]);
    list("agent-a");
    const catchUp = catchUpOf(recorderOf());
    catchUp.hold(undefined);
    catchUp.hold({ agents: { list: directory.paseo.agents.list } });
    catchUp.hold({ agents: { ref: timeline.paseo.agents.ref } });
    await catchUp.idle();
    const beforeUsable = directory.calls.length;
    catchUp.hold(paseo());
    await catchUp.idle();
    catchUp.hold(paseo());
    await catchUp.idle();
    expect([beforeUsable, directory.calls.length, files().length]).toEqual([0, 1, 1]);
  });

  it("after stop, hold starts no pass: nothing is listed and the recording start is not even noted", async () => {
    await fsp.rm(path.join(zaki, "state", EPISODES_STATE_FILE));
    list("agent-a");
    const catchUp = catchUpOf(recorderOf());
    catchUp.stop();
    catchUp.hold(paseo());
    await catchUp.idle();
    expect([directory.calls.length, fs.existsSync(path.join(zaki, "state", EPISODES_STATE_FILE))]).toEqual([0, false]);
  });

  it("a pass logs one summary line of fixed words and counts, never a chat's text or id", async () => {
    timeline.addTurn("agent-a", "turn-1", [user("PRIVATE-CANARY")]);
    list("agent-a", { title: "TITLE-CANARY" });
    list("agent-b", { updatedAt: BEFORE_SINCE });
    await catchUpOf(recorderOf()).run(paseo());
    expect([catchUpLines(), logs.some((line) => /CANARY|agent-a|agent-b/.test(line))]).toEqual([["pass done: 2 chats listed, 1 read, 1 unchanged, 1 turns recorded"], false]);
  });
});

describe("EPI-2: catch-up records only through the recorder", () => {
  it("a turn the recorder refuses is logged with the recorder's reason and the pass goes on", async () => {
    const refusing: EpisodeRecorder = { ...recorderOf(), recordTurn: async () => "too-large" };
    timeline.addTurn("agent-a", "turn-1", [user("one")]);
    list("agent-a");
    const outcome = await catchUpOf(refusing).run(paseo());
    expect([outcome, logs.filter((line) => line === NOT_RECORDED_PREFIX + "too-large").length]).toEqual([{ status: "done", listed: 1, read: 1, unchanged: 0, recorded: 0 }, 1]);
  });

  it("a full queue stops the pass", async () => {
    const full: EpisodeRecorder = { ...recorderOf(), recordTurn: async () => "queue-full" };
    timeline.addTurn("agent-a", "turn-1", [user("one")]);
    timeline.addTurn("agent-b", "turn-1", [user("two")]);
    list("agent-a");
    list("agent-b");
    await catchUpOf(full).run(paseo());
    expect([readsOf("agent-a"), readsOf("agent-b"), catchUpLines().filter((line) => line.startsWith("the write queue is full")).length]).toEqual([1, 0, 1]);
  });
});

// Red-team round 1 fixes (ruling 2026-12-11 11:12 UTC): S1, S2's Last reply part, S3.
describe("S1: a turn that may still be running is left to the hook", () => {
  it("a turn he starts after the list was read is not recorded by the pass, and the hook later records it whole", async () => {
    const recorder = recorderOf();
    timeline.addTurn("agent-a", "turn-1", [user("earlier"), reply("r1")]);
    list("agent-a", { updatedAt: await lastStamp("agent-a") });
    // He types in the chat after Paseo answered the list and before the pass reads the chat.
    const typing: CatchUpPaseo = {
      agents: {
        list: (async (options?: Parameters<CatchUpPaseo["agents"]["list"]>[0]) => {
          const page = await directory.paseo.agents.list(options);
          // The fake stamps each entry a second after the one before: three entries elsewhere put his new turn
          // four seconds after the list's last change, past the tolerance.
          for (let n = 0; n < 3; n += 1) timeline.addLooseEntry("agent-clock", user("tick"));
          timeline.addTurn("agent-a", "turn-2", [user("typing now")]);
          return page;
        }) as CatchUpPaseo["agents"]["list"],
        ref: timeline.paseo.agents.ref,
      },
    };
    await catchUpOf(recorder).run(typing);
    const afterPass = episodes().map((episode) => episode.turns);
    timeline.addTurn("agent-a", "turn-2", [reply("final reply")]);
    await hooked(recorder, { id: "agent-a" }, "turn-2");
    expect([afterPass, episodes().map((episode) => [episode.turns, episode.words, episode.last_reply])]).toEqual([
      [["turn-1"]],
      [[["turn-1", "turn-2"], ["earlier", "typing now"], "final reply"]],
    ]);
  });
});

describe("S2: an older turn added late never replaces a newer Last reply", () => {
  it("when the hook records the newer turn first, the caught older turn leaves Last reply as the newer turn's", async () => {
    const recorder = recorderOf();
    timeline.addTurn("agent-a", "turn-1", [user("missed"), reply("older reply")]);
    timeline.addTurn("agent-a", "turn-2", [user("hooked"), reply("newer reply")]);
    await hooked(recorder, { id: "agent-a" }, "turn-2");
    list("agent-a", { updatedAt: LATER });
    await catchUpOf(recorder).run(paseo());
    expect(episodes().map((episode) => [[...episode.turns].sort(), episode.last_reply])).toEqual([[["turn-1", "turn-2"], "newer reply"]]);
  });

  it("when the pass records the older turn first, the hook's newer turn sets Last reply", async () => {
    const recorder = recorderOf();
    timeline.addTurn("agent-a", "turn-1", [user("missed"), reply("older reply")]);
    list("agent-a", { updatedAt: await lastStamp("agent-a") });
    await catchUpOf(recorder).run(paseo());
    timeline.addTurn("agent-a", "turn-2", [user("hooked"), reply("newer reply")]);
    await hooked(recorder, { id: "agent-a" }, "turn-2");
    expect(episodes().map((episode) => [episode.turns, episode.last_reply])).toEqual([[["turn-1", "turn-2"], "newer reply"]]);
  });
});

describe("S3: a stopped catch-up reads and writes nothing more", () => {
  it("stopped while the list is read, it asks for no further page", async () => {
    for (let n = 0; n < CATCH_UP_PAGE_LIMIT + 1; n += 1) list(`agent-${n}`, { updatedAt: BEFORE_SINCE });
    const catchUp = catchUpOf(recorderOf());
    const stopping: CatchUpPaseo = {
      agents: {
        list: (async (options?: Parameters<CatchUpPaseo["agents"]["list"]>[0]) => {
          catchUp.stop();
          return directory.paseo.agents.list(options);
        }) as CatchUpPaseo["agents"]["list"],
        ref: timeline.paseo.agents.ref,
      },
    };
    await catchUp.run(stopping);
    expect(directory.calls.length).toBe(1);
  });

  it("stopped while the list is read, it reads no chat", async () => {
    timeline.addTurn("agent-a", "turn-1", [user("one")]);
    list("agent-a");
    const catchUp = catchUpOf(recorderOf());
    const stopping: CatchUpPaseo = {
      agents: {
        list: (async (options?: Parameters<CatchUpPaseo["agents"]["list"]>[0]) => {
          catchUp.stop();
          return directory.paseo.agents.list(options);
        }) as CatchUpPaseo["agents"]["list"],
        ref: timeline.paseo.agents.ref,
      },
    };
    await catchUp.run(stopping);
    expect([readsOf("agent-a"), files()]).toEqual([0, []]);
  });

  it("stopped while a chat's read is in flight, it records none of that chat's turns", async () => {
    timeline.addTurn("agent-a", "turn-1", [user("one")]);
    list("agent-a");
    const release = timeline.holdNext("agent-a");
    const catchUp = catchUpOf(recorderOf());
    const pass = catchUp.run(paseo());
    await vi.waitFor(() => expect(readsOf("agent-a")).toBe(1));
    catchUp.stop();
    release("answer");
    await pass;
    expect(files()).toEqual([]);
  });

  it("stopped after recording one turn, it records no further turn", async () => {
    timeline.addTurn("agent-a", "turn-1", [user("one")]);
    timeline.addTurn("agent-a", "turn-2", [user("two")]);
    list("agent-a");
    const inner = recorderOf();
    let catchUp: ReturnType<typeof catchUpOf> | null = null;
    const stopAfterOne: EpisodeRecorder = {
      ...inner,
      recordTurn: async (turn) => {
        const answer = await inner.recordTurn(turn);
        catchUp?.stop();
        return answer;
      },
    };
    catchUp = catchUpOf(stopAfterOne);
    await catchUp.run(paseo());
    expect(episodes().map((episode) => episode.turns)).toEqual([["turn-1"]]);
  });
});

// Red-team round 2 (ruling 2026-12-11 11:38 UTC): S1-R, the tolerance, and N-a.
const shifted = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

describe("S1-R: a finished turn whose last entry is only a little newer than the list's last change is still recorded", () => {
  it("a turn whose last entry is a few milliseconds newer than the list's last change is recorded", async () => {
    timeline.addTurn("agent-a", "turn-1", [reply("a reply Claude gave by itself")]);
    list("agent-a", { updatedAt: shifted(await lastStamp("agent-a"), -5) });
    await catchUpOf(recorderOf()).run(paseo());
    expect(episodes().map((episode) => episode.turns)).toEqual([["turn-1"]]);
  });

  it("a turn whose last entry is exactly the tolerance newer than the list's last change is recorded (only MORE than the tolerance is the hook's)", async () => {
    timeline.addTurn("agent-a", "turn-1", [reply("a reply Claude gave by itself")]);
    list("agent-a", { updatedAt: shifted(await lastStamp("agent-a"), -RUNNING_TURN_TOLERANCE_MS) });
    await catchUpOf(recorderOf()).run(paseo());
    expect([RUNNING_TURN_TOLERANCE_MS, episodes().map((episode) => episode.turns)]).toEqual([2000, [["turn-1"]]]);
  });

  it("a turn whose last entry is 2.5 seconds newer than the list's last change is left to the hook", async () => {
    timeline.addTurn("agent-a", "turn-1", [user("earlier"), reply("r1")]);
    const firstEnd = await lastStamp("agent-a");
    timeline.addTurn("agent-a", "turn-2", [user("maybe still going")]);
    list("agent-a", { updatedAt: shifted(await lastStamp("agent-a"), -2500) });
    await catchUpOf(recorderOf()).run(paseo());
    // turn-1 ends 1.5 s after the listed change (inside the tolerance); turn-2 ends 2.5 s after it (outside).
    expect([Date.parse(firstEnd) - Date.parse(shifted(await lastStamp("agent-a"), -2500)), episodes().map((episode) => episode.turns)]).toEqual([1500, [["turn-1"]]]);
  });
});

describe("N-a: a turn added late never changes Last reply", () => {
  it("when the newer turn had no reply, the caught older turn leaves Last reply empty", async () => {
    const recorder = recorderOf();
    timeline.addTurn("agent-a", "turn-1", [user("missed"), reply("older reply")]);
    timeline.addTurn("agent-a", "turn-2", [user("hooked, canceled before any reply")]);
    await hooked(recorder, { id: "agent-a" }, "turn-2");
    list("agent-a", { updatedAt: LATER });
    await catchUpOf(recorder).run(paseo());
    expect(episodes().map((episode) => [[...episode.turns].sort(), episode.last_reply])).toEqual([[["turn-1", "turn-2"], null]]);
  });
});
