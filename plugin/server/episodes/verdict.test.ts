// BT-5f/T-0194 (EPI-3, TSK-6): His verdict lines, written into the newest episode of the chat a moved task names,
// through the one recorder's write queue. Episodes are made by the real turn-end hook from synthetic turns; real
// temporary Zaki folders, synthetic ids and text only.
import { promises as fsp } from "node:fs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Episode } from "../../shared/episodes";
import type { Task, TaskStatus } from "../../shared/tasks";
import { registerZakiSettings, type ZakiSettingsHandle } from "../settings";
import { writeTask } from "../tasks/store";
import { createFakeServer, createFakeTimeline, fakeHookContext, fakeTurnAfterPayload, type FakeHookAgent, type FakeServer, type FakeTimeline } from "../testing/fake-paseo";
import { createEpisodeRecorder, type EpisodeRecorder } from "./capture";
import { parseEpisodeFile } from "./format";
import { addForgottenSession } from "./forgotten";
import { nodeEpisodeStoreDeps, updateLearned, writeEpisode } from "./store";
import { createVerdictWriter, VERDICT_NOT_RECORDED_PREFIX, type VerdictWriterDeps } from "./verdict";

const T0 = "2026-12-10T10:00:00.000Z";
const AT = "2026-12-10T11:30:00.000Z";
const AT2 = "2026-12-10T11:45:00.000Z";
const HOUR = 60 * 60 * 1000;

let tmp: string;
let zaki: string;
let server: FakeServer;
let settings: ZakiSettingsHandle;
let timeline: FakeTimeline;
let logs: string[];
let clock: Date;
let recorder: EpisodeRecorder;

beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0194-verdict-")));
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
  recorder = createEpisodeRecorder({ settings, resolveFolder: () => ({ ok: true, folder: zaki }), log: (line) => logs.push(line), now: () => clock });
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

const TASK: Task = {
  id: "t-0123456789ab",
  title: "TITLE-SENTINEL Pay the March invoice",
  status: "in_progress",
  created: T0,
  updated: T0,
  due: null,
  sources: [{ note: "sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md", link: "https://mail.example.test/m/1", quote: "Could you pay it?", author: "Bob" }],
  related: [],
  session: "agent-task-sentinel",
  rejectReason: null,
  rejectNote: null,
  project: null,
  proposed_project: null,
  brief: "Bob asked.",
  nextStep: "Open the invoice and pay it",
};
const OTHER: Task = { ...TASK, id: "t-ba9876543210", title: "Book the train", session: "agent-other" };

const agentOf = (task: Task): Partial<FakeHookAgent> & { id: string } => ({ id: task.session ?? "none", title: task.title, metadata: { "zaki-task": task.id } });

/** One finished turn of the session, recorded by the real hook. */
async function turn(agent: Partial<FakeHookAgent> & { id: string }, turnId: string) {
  timeline.addTurn(agent.id, turnId, [{ type: "user_message", text: "go on", messageId: "m-u" }]);
  await recorder.hook(fakeTurnAfterPayload(agent, turnId), fakeHookContext(undefined, timeline.paseo));
}

/** A started task: its file names its chat, and one recorded turn made that chat's task episode. */
async function started(task: Task) {
  await writeTask(zaki, task);
  await turn(agentOf(task), "turn-1");
}

function files(): string[] {
  const root = path.join(zaki, "episodes");
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .flatMap((month) => fs.readdirSync(path.join(root, month)).map((name) => `${month}/${name}`))
    .sort();
}
const textOf = (rel: string) => fs.readFileSync(path.join(zaki, "episodes", rel), "utf8");
function episodesOf(session: string): Episode[] {
  return files().flatMap((rel) => {
    const parsed = parseEpisodeFile(textOf(rel));
    return parsed.ok && parsed.episode.session === session ? [parsed.episode] : [];
  });
}
const bytes = () => files().map((rel) => rel + "\n" + textOf(rel)).join("\n");
const reasons = () => logs.filter((line) => line.startsWith(VERDICT_NOT_RECORDED_PREFIX)).map((line) => line.slice(VERDICT_NOT_RECORDED_PREFIX.length));

const writer = (over: Partial<VerdictWriterDeps> = {}) => createVerdictWriter({ settings, recorder, log: (line) => logs.push(line), ...over });

describe("EPI-3: a move of a started task is written into its episode", () => {
  it("a started task moved to Done appends exactly one His verdict line with the move's time, and changes nothing else", async () => {
    await started(TASK);
    const [before] = episodesOf("agent-task-sentinel");
    const answer = await writer()(zaki, TASK, "done", AT);
    const [after] = episodesOf("agent-task-sentinel");
    expect([answer, after, files().length, textOf(files()[0]).includes(`- ${AT} moved to done\n`)]).toEqual([null, { ...before, verdict: [{ to: "done", at: AT }] }, 1, true]);
  });

  it("two moves append two lines in the order they were made", async () => {
    await started(TASK);
    const write = writer();
    await write(zaki, TASK, "done", AT);
    await write(zaki, { ...TASK, status: "done" }, "todo", AT2);
    expect(episodesOf("agent-task-sentinel")[0].verdict).toEqual([
      { to: "done", at: AT },
      { to: "todo", at: AT2 },
    ]);
  });

  it.each(["todo", "done", "triage", "rejected"] as const)("a move to %s is written and reads back as that status", async (to: TaskStatus) => {
    await started(TASK);
    await writer()(zaki, TASK, to, AT);
    expect(episodesOf("agent-task-sentinel")[0].verdict).toEqual([{ to, at: AT }]);
  });

  it("the line goes to the newest episode of the chat (by last turn), and the older episode stays byte-identical", async () => {
    await started(TASK);
    // A turn more than the episode gap later starts a second episode of the same chat.
    clock = new Date(Date.parse(T0) + 9 * HOUR);
    await turn(agentOf(TASK), "turn-2");
    const older = files().find((rel) => parseEpisodeFile(textOf(rel)).ok && (parseEpisodeFile(textOf(rel)) as { episode: Episode }).episode.turns.includes("turn-1"));
    if (older === undefined) throw new Error("no older episode");
    const olderText = textOf(older);
    await writer()(zaki, TASK, "done", AT);
    const got = episodesOf("agent-task-sentinel")
      .map((episode) => [episode.turns.join(","), episode.verdict.length])
      .sort();
    expect([got, textOf(older) === olderText]).toEqual([
      [
        ["turn-1", 0],
        ["turn-2", 1],
      ],
      true,
    ]);
  });

  it("T-0202: after the chat's episode was closed and a later turn opened a new one, the line goes to the new open episode and the closed one stays byte-identical", async () => {
    await started(TASK);
    const [closedRel] = files();
    const [month, name] = closedRel.split("/");
    expect(await updateLearned(zaki, { month, id: name.slice(0, -".md".length) }, { close: true })).toMatchObject({ ok: true });
    const closedText = textOf(closedRel);
    clock = new Date(Date.parse(T0) + HOUR);
    await turn(agentOf(TASK), "turn-2");
    await writer()(zaki, TASK, "done", AT);
    const got = episodesOf("agent-task-sentinel")
      .map((episode) => [episode.turns.join(","), episode.status, episode.verdict.length])
      .sort();
    expect([got, textOf(closedRel) === closedText]).toEqual([
      [
        ["turn-1", "closed", 0],
        ["turn-2", "open", 1],
      ],
      true,
    ]);
  });

  it("T-0202 (ruled 13:18Z): a closed episode that is still the chat's newest and records the task receives the line and stays closed", async () => {
    await started(TASK);
    const [closedRel] = files();
    const [month, name] = closedRel.split("/");
    await updateLearned(zaki, { month, id: name.slice(0, -".md".length) }, { close: true, outcome: "Paid." });
    const answer = await writer()(zaki, TASK, "done", AT);
    const [after] = episodesOf("agent-task-sentinel");
    expect([answer, files().length, after.status, after.outcome, after.verdict]).toEqual([null, 1, "closed", "Paid.", [{ to: "done", at: AT }]]);
  });

  it("another task's chat never receives the line, and its episode stays byte-identical", async () => {
    await started(TASK);
    await started(OTHER);
    const otherBefore = JSON.stringify(episodesOf("agent-other"));
    const otherFile = files().find((rel) => textOf(rel).includes("agent-other"));
    const otherText = otherFile === undefined ? "" : textOf(otherFile);
    await writer()(zaki, TASK, "done", AT);
    expect([episodesOf("agent-task-sentinel")[0].verdict.length, JSON.stringify(episodesOf("agent-other")), otherText.length > 0 && textOf(otherFile as string) === otherText]).toEqual([1, otherBefore, true]);
  });
});

describe("EPI-3: when nothing is written", () => {
  it("a task with no chat writes nothing, queues nothing and never lists the episodes", async () => {
    await started(TASK);
    const before = bytes();
    let listed = 0;
    const store = { ...nodeEpisodeStoreDeps, fs: { ...nodeEpisodeStoreDeps.fs, readdir: (async (dir: string) => ((listed += 1), nodeEpisodeStoreDeps.fs.readdir(dir))) as typeof nodeEpisodeStoreDeps.fs.readdir } };
    let queued = 0;
    const counting = { serially: <T>(work: () => Promise<T>) => ((queued += 1), recorder.serially(work)) };
    const answer = await writer({ store, recorder: counting })(zaki, { ...TASK, session: null }, "done", AT);
    expect([answer, bytes() === before, listed, queued, logs]).toEqual(["no-session", true, 0, 0, []]);
  });

  it("a chat with no episode writes nothing and logs no-episode", async () => {
    await started(OTHER);
    const before = bytes();
    const answer = await writer()(zaki, TASK, "done", AT);
    expect([answer, bytes() === before, reasons()]).toEqual(["no-episode", true, ["no-episode"]]);
  });

  it("a forgotten chat writes nothing", async () => {
    await started(TASK);
    const before = bytes();
    await addForgottenSession(zaki, "agent-task-sentinel");
    const answer = await writer()(zaki, TASK, "done", AT);
    expect([answer, bytes() === before, reasons()]).toEqual(["forgotten", true, ["forgotten"]]);
  });

  it("a chat forgotten after the line was prepared is refused by the store's in-lock check", async () => {
    await started(TASK);
    const before = bytes();
    // Forget lands between the queued work's checks and the write: only the check inside the write lock sees it.
    const write: typeof writeEpisode = async (root, ref, text, store, allow) => {
      await addForgottenSession(zaki, "agent-task-sentinel");
      return writeEpisode(root, ref, text, store, allow);
    };
    const answer = await writer({ write })(zaki, TASK, "done", AT);
    expect([answer, bytes() === before, reasons()]).toEqual(["forgotten", true, ["forgotten"]]);
  });

  it("Learn from my work off writes nothing", async () => {
    await started(TASK);
    const before = bytes();
    server.setSettingsValues("zaki", { folder: zaki, learnFromWork: false });
    const answer = await writer()(zaki, TASK, "done", AT);
    expect([answer, bytes() === before, reasons()]).toEqual(["learning-off", true, ["learning-off"]]);
  });

  it("settings that cannot be read write nothing", async () => {
    await started(TASK);
    const before = bytes();
    server.setSettingsInvalid("zaki", "broken");
    const answer = await writer()(zaki, TASK, "done", AT);
    expect([answer, bytes() === before, reasons()]).toEqual(["settings-invalid", true, ["settings-invalid"]]);
  });

  it("a chat whose newest episode does not record this task (a plain chat episode) writes nothing", async () => {
    await writeTask(zaki, TASK);
    // The same chat recorded without the task marker: a chat episode.
    await turn({ id: "agent-task-sentinel" }, "turn-1");
    const before = bytes();
    const answer = await writer()(zaki, TASK, "done", AT);
    expect([answer, bytes() === before, episodesOf("agent-task-sentinel").map((e) => e.kind), reasons()]).toEqual(["other-task", true, ["chat"], ["other-task"]]);
  });

  it("an episode file that does not parse is never written", async () => {
    await started(TASK);
    const [rel] = files();
    const original = textOf(rel);
    fs.writeFileSync(path.join(zaki, "episodes", rel), original.replace('kind: "task"', 'kind: "tusk"'));
    const before = bytes();
    const answer = await writer()(zaki, TASK, "done", AT);
    // The damage landed: the file changed and no longer parses.
    expect([textOf(rel) !== original, parseEpisodeFile(textOf(rel)).ok, answer, bytes() === before, reasons()]).toEqual([true, false, "no-episode", true, ["no-episode"]]);
  });

  it("an episodes folder that cannot be listed writes nothing", async () => {
    await started(TASK);
    const before = bytes();
    const store = { ...nodeEpisodeStoreDeps, fs: { ...nodeEpisodeStoreDeps.fs, readdir: (async () => Promise.reject(Object.assign(new Error("disk"), { code: "EIO" }))) as typeof nodeEpisodeStoreDeps.fs.readdir } };
    const answer = await writer({ store })(zaki, TASK, "done", AT);
    expect([answer, bytes() === before, reasons()]).toEqual(["episodes-unreadable", true, ["episodes-unreadable"]]);
  });

  it("an episode that will not render, and a text over the store's cap, are not written", async () => {
    await started(TASK);
    const before = bytes();
    const invalid = await writer({
      render: () => {
        throw new Error("bad");
      },
    })(zaki, TASK, "done", AT);
    const large = await writer({ render: () => "x".repeat(2 * 1024 * 1024 + 1) })(zaki, TASK, "done", AT);
    expect([invalid, large, bytes() === before, reasons()]).toEqual(["episode-invalid", "too-large", true, ["episode-invalid", "too-large"]]);
  });

  it("a failing write is logged as write-failed and the writer still answers", async () => {
    await started(TASK);
    const before = bytes();
    const answer = await writer({ write: async () => ({ ok: false, reason: "unwritable" }) })(zaki, TASK, "done", AT);
    expect([answer, bytes() === before, reasons()]).toEqual(["write-failed", true, ["write-failed"]]);
  });

  it("a full queue and a write that throws are logged, and the writer's promise still resolves", async () => {
    await started(TASK);
    const full = await writer({ recorder: { serially: async () => "queue-full" as const } })(zaki, TASK, "done", AT);
    const thrown = await writer({
      write: async () => {
        throw new Error("boom");
      },
    })(zaki, TASK, "done", AT);
    expect([full, thrown, reasons()]).toEqual(["queue-full", "unexpected", ["queue-full", "unexpected"]]);
  });

  it("every log line is fixed words: never the task's title, its chat's id or the folder's path", async () => {
    await started(TASK);
    const write = writer({ write: async () => ({ ok: false, reason: "unwritable" }) });
    await write(zaki, TASK, "done", AT);
    await writer()(zaki, { ...TASK, session: "agent-none-sentinel" }, "done", AT);
    await writer({
      write: async () => {
        throw new Error("TITLE-SENTINEL " + zaki);
      },
    })(zaki, TASK, "done", AT);
    server.setSettingsInvalid("zaki", "TITLE-SENTINEL");
    await writer()(zaki, TASK, "done", AT);
    const mine = logs.filter((line) => line.startsWith(VERDICT_NOT_RECORDED_PREFIX));
    // Positive control: four lines were logged, each with the prefix.
    expect([mine.length, logs.length, logs.some((line) => line.includes("SENTINEL") || line.includes("agent-task") || line.includes(tmp))]).toEqual([4, 4, false]);
  });
});

describe("the 10:25 UTC acceptance: a move and a turn of the same chat landing together are both kept", () => {
  it("round after round, a verdict and a hooked turn of one chat queued at the same moment are both in the episode", async () => {
    // Other chats' episodes, so every listing of the folder takes many reads: two writers outside one queue would
    // both list before either writes.
    for (let n = 0; n < 60; n += 1) await turn({ id: `agent-filler-${n}` }, "turn-1");
    const kept: string[] = [];
    for (let round = 0; round < 20; round += 1) {
      // Setup before the barrier: the task file, its first turn's episode and the next turn's timeline entries.
      const task: Task = { ...TASK, id: `t-0000000000${String(round).padStart(2, "0")}`, session: `agent-race-${round}` };
      await started(task);
      timeline.addTurn(task.session as string, "turn-2", [{ type: "user_message", text: "and then", messageId: "m-u" }]);
      const write = writer();
      await Promise.all([recorder.hook(fakeTurnAfterPayload(agentOf(task), "turn-2"), fakeHookContext(undefined, timeline.paseo)), write(zaki, task, "done", AT)]);
      const mine = episodesOf(task.session as string);
      kept.push(mine.map((episode) => `${episode.turns.join(",")}|${episode.verdict.map((entry) => entry.to).join(",")}`).join(";"));
    }
    expect(kept).toEqual(Array.from({ length: 20 }, () => "turn-1,turn-2|done"));
  }, 60_000);

  it("control: with no verdict queued, the same rounds keep both turns and no line", async () => {
    for (let n = 0; n < 5; n += 1) await turn({ id: `agent-filler-${n}` }, "turn-1");
    const task: Task = { ...TASK, session: "agent-race-control" };
    await started(task);
    timeline.addTurn("agent-race-control", "turn-2", [{ type: "user_message", text: "and then", messageId: "m-u" }]);
    await recorder.hook(fakeTurnAfterPayload(agentOf(task), "turn-2"), fakeHookContext(undefined, timeline.paseo));
    const [episode] = episodesOf("agent-race-control");
    expect([episode.turns, episode.verdict]).toEqual([["turn-1", "turn-2"], []]);
  });
});
