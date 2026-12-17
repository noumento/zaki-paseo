// BT-5g/T-0207: the learning run's state (DRM-1 cursor, DRM-3 inputs): state/learning.json, the forgotten chats and
// the episodes apply reads. Synthetic content in a temporary folder only.
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderEpisode } from "../episodes/format";
import { newEpisode } from "../episodes/turn";
import { nodeStoreFs } from "../runs-store";
import { listLearnedEpisodes, readForgottenSessions, readHeadStart, readHeadStartTries, readLastSuccess, readLearningNight, readLiveEpisodeIds, recordHeadStart, recordHeadStartTry, recordLastSuccess, recordLearningNight, runStartOf } from "./state";

const posixIt = it.skipIf(process.platform === "win32");
let root: string;
let zaki: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0207-state-"));
  zaki = path.join(root, "Zaki");
  await mkdir(path.join(zaki, "episodes", "2026-12"), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const STATE = () => path.join(zaki, "state", "learning.json");
async function episodeFile(id: string, session: string | null, started: string, over: Record<string, unknown> = {}) {
  const episode = { ...newEpisode({ id, session, title: "Synthetic", kind: session === null ? "history" : "chat", task: null, project: null, started, trigger: null }), ...over };
  await writeFile(path.join(zaki, "episodes", started.slice(0, 7), `${id}.md`), renderEpisode(episode));
}
async function forget(...sessions: string[]) {
  await mkdir(path.join(zaki, "state"), { recursive: true });
  await writeFile(path.join(zaki, "state", "forgotten-sessions.json"), JSON.stringify({ schema: 1, sessions }));
}

describe("learning state", () => {
  it("runStartOf reads the run's start second from its id, and null for a text that is not a run id", () => {
    expect([runStartOf("20261213T030000Z-00000001"), runStartOf("nope")]).toEqual(["2026-12-13T03:00:00.000Z", null]);
  });

  it("readLastSuccess answers null when state/learning.json is missing, and the start once a success is recorded", async () => {
    const before = await readLastSuccess(zaki);
    await recordLastSuccess(zaki, { runId: "20261213T030000Z-00000001", startedAt: "2026-12-13T03:00:00.000Z" });
    expect([before, await readLastSuccess(zaki)]).toEqual([null, "2026-12-13T03:00:00.000Z"]);
  });

  it("recordLastSuccess never moves the cursor backwards when an older run is recorded after a newer one", async () => {
    await recordLastSuccess(zaki, { runId: "20261214T030000Z-00000002", startedAt: "2026-12-14T03:00:00.000Z" });
    await recordLastSuccess(zaki, { runId: "20261213T030000Z-00000001", startedAt: "2026-12-13T03:00:00.000Z" });
    expect(await readLastSuccess(zaki)).toBe("2026-12-14T03:00:00.000Z");
  });

  it("readLastSuccess raises when state/learning.json does not parse, so no run picks episodes from a guess", async () => {
    await mkdir(path.join(zaki, "state"), { recursive: true });
    await writeFile(STATE(), "{ not json");
    await expect(readLastSuccess(zaki)).rejects.toThrow("state/learning.json");
  });

  posixIt("recordLastSuccess refuses a state folder linked outside the Zaki folder and writes nothing there (POSIX links)", async () => {
    await mkdir(path.join(root, "elsewhere"));
    await symlink(path.join(root, "elsewhere"), path.join(zaki, "state"));
    await expect(recordLastSuccess(zaki, { runId: "20261213T030000Z-00000001", startedAt: "2026-12-13T03:00:00.000Z" })).rejects.toThrow();
    expect(existsSync(path.join(root, "elsewhere", "learning.json"))).toBe(false);
  });

  it("readForgottenSessions answers the listed chats, an empty set when there is no file, and null when it cannot be read", async () => {
    const none = await readForgottenSessions(zaki);
    await forget("sess-a");
    const listed = await readForgottenSessions(zaki);
    await writeFile(path.join(zaki, "state", "forgotten-sessions.json"), "[]");
    expect([none, listed, await readForgottenSessions(zaki)]).toEqual([new Set(), new Set(["sess-a"]), null]);
  });

  it("listLearnedEpisodes answers each episode's month, chat, status, close-by date, whether it has an outcome, its stored task type, its Last reply, its start, its earlier-practice date (T-0227) and its task (T-0264)", async () => {
    await episodeFile("e-00000000000a", "sess-a", "2026-12-01T10:00:00.000Z", { outcome: "Done." , status: "closed", task_type: "weekly-report", last_reply: "Here is the draft.", earlier_practice: "2026-12-05", kind: "task", task: "t-0123456789ab" });
    await episodeFile("e-00000000000b", null, "2026-12-02T10:00:00.000Z");
    const rows = await listLearnedEpisodes(zaki);
    expect(rows?.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "e-00000000000a", month: "2026-12", session: "sess-a", status: "closed", closeBy: "2026-12-15", hasOutcome: true, taskType: "weekly-report", lastReply: "Here is the draft.", started: "2026-12-01T10:00:00.000Z", earlierPractice: "2026-12-05", task: "t-0123456789ab" },
      { id: "e-00000000000b", month: "2026-12", session: null, status: "open", closeBy: "2026-12-16", hasOutcome: false, taskType: null, lastReply: null, started: "2026-12-02T10:00:00.000Z", earlierPractice: null, task: null },
    ]);
  });

  it("readLiveEpisodeIds leaves out an episode of a forgotten chat and keeps a history episode", async () => {
    await episodeFile("e-00000000000a", "sess-a", "2026-12-01T10:00:00.000Z");
    await episodeFile("e-00000000000b", "sess-b", "2026-12-01T11:00:00.000Z");
    await episodeFile("e-00000000000c", null, "2026-12-01T12:00:00.000Z");
    await forget("sess-b");
    expect(await readLiveEpisodeIds(zaki)).toEqual(new Set(["e-00000000000a", "e-00000000000c"]));
  });

  it("readLiveEpisodeIds answers null when the forgotten chats cannot be read, so no caller treats an episode as live", async () => {
    await episodeFile("e-00000000000a", "sess-a", "2026-12-01T10:00:00.000Z");
    await forget();
    await writeFile(path.join(zaki, "state", "forgotten-sessions.json"), "{");
    expect(await readLiveEpisodeIds(zaki)).toBeNull();
  });

  it("the cursor file holds only the run id and its start", async () => {
    await recordLastSuccess(zaki, { runId: "20261213T030000Z-00000001", startedAt: "2026-12-13T03:00:00.000Z" });
    expect(JSON.parse(readFileSync(STATE(), "utf8"))).toEqual({ schema: 1, lastSuccess: { runId: "20261213T030000Z-00000001", startedAt: "2026-12-13T03:00:00.000Z" } });
  });
});

// BT-5g/T-0208 (DRM-1): one attempt per local night, kept beside the cursor in the same file.
describe("the learning night in state/learning.json", () => {
  const SUCCESS = { runId: "20261213T030000Z-00000001", startedAt: "2026-12-13T03:00:00.000Z" };
  it("readLearningNight answers null with no file, and the night once one is recorded", async () => {
    const before = await readLearningNight(zaki);
    await recordLearningNight(zaki, "2026-12-13");
    expect([before, await readLearningNight(zaki)]).toEqual([null, "2026-12-13"]);
  });
  it("a file T-0207 wrote, with no night key, still reads: the cursor as before and no night", async () => {
    await mkdir(path.join(zaki, "state"), { recursive: true });
    await writeFile(STATE(), JSON.stringify({ schema: 1, lastSuccess: SUCCESS }));
    expect([await readLastSuccess(zaki), await readLearningNight(zaki)]).toEqual([SUCCESS.startedAt, null]);
  });
  it("recording the night keeps the cursor, and recording the cursor keeps the night", async () => {
    await recordLastSuccess(zaki, SUCCESS);
    await recordLearningNight(zaki, "2026-12-13");
    const afterNight = JSON.parse(readFileSync(STATE(), "utf8"));
    await recordLastSuccess(zaki, { runId: "20261214T030000Z-00000002", startedAt: "2026-12-14T03:00:00.000Z" });
    expect([afterNight, JSON.parse(readFileSync(STATE(), "utf8"))]).toEqual([
      { schema: 1, lastSuccess: SUCCESS, night: "2026-12-13" },
      { schema: 1, lastSuccess: { runId: "20261214T030000Z-00000002", startedAt: "2026-12-14T03:00:00.000Z" }, night: "2026-12-13" },
    ]);
  });
  it("the night and the cursor written at the same moment are both kept (one writer at a time)", async () => {
    await recordLastSuccess(zaki, SUCCESS);
    await Promise.all([recordLearningNight(zaki, "2026-12-14"), recordLastSuccess(zaki, { runId: "20261214T030000Z-00000002", startedAt: "2026-12-14T03:00:00.000Z" })]);
    expect([await readLearningNight(zaki), await readLastSuccess(zaki)]).toEqual(["2026-12-14", "2026-12-14T03:00:00.000Z"]);
  });
  it("readLearningNight raises on a night key of the wrong shape, naming the file", async () => {
    await mkdir(path.join(zaki, "state"), { recursive: true });
    await writeFile(STATE(), JSON.stringify({ schema: 1, lastSuccess: null, night: "13/12/2026" }));
    await expect(readLearningNight(zaki)).rejects.toThrow("state/learning.json");
  });
  it("recordLearningNight refuses a night of the wrong shape and writes nothing", async () => {
    await expect(recordLearningNight(zaki, "tonight")).rejects.toThrow();
    expect(existsSync(STATE())).toBe(false);
  });
});

// BT-5g/T-0214 (TTY-6): the head start is done once per setup, kept beside the cursor and the night in the folder's own
// state/learning.json (schema 1, an optional key, as T-0208 added the night).
describe("the head start in state/learning.json", () => {
  const SUCCESS = { runId: "20261213T030000Z-00000001", startedAt: "2026-12-13T03:00:00.000Z" };
  const HEAD_RUN = "20261214T030000Z-0000000a";
  const clock = () => new Date("2026-12-14T03:05:00.000Z");
  it("readHeadStart answers null with no file, and the run and time once one is recorded", async () => {
    const before = await readHeadStart(zaki);
    await recordHeadStart(zaki, HEAD_RUN, { fs: nodeStoreFs, now: clock });
    expect([before, await readHeadStart(zaki)]).toEqual([null, { runId: HEAD_RUN, at: "2026-12-14T03:05:00.000Z" }]);
  });
  it("a file T-0207 or T-0208 wrote, with no headStart key, still reads: no head start, and the cursor and night as before", async () => {
    await mkdir(path.join(zaki, "state"), { recursive: true });
    await writeFile(STATE(), JSON.stringify({ schema: 1, lastSuccess: SUCCESS, night: "2026-12-13" }));
    expect([await readHeadStart(zaki), await readLastSuccess(zaki), await readLearningNight(zaki)]).toEqual([null, SUCCESS.startedAt, "2026-12-13"]);
  });
  it("recording the head start keeps the cursor and the night, and recording either keeps the head start", async () => {
    await recordLastSuccess(zaki, SUCCESS);
    await recordLearningNight(zaki, "2026-12-13");
    await recordHeadStart(zaki, HEAD_RUN, { fs: nodeStoreFs, now: clock });
    const afterHead = JSON.parse(readFileSync(STATE(), "utf8"));
    await recordLearningNight(zaki, "2026-12-14");
    await recordLastSuccess(zaki, { runId: HEAD_RUN, startedAt: "2026-12-14T03:00:00.000Z" });
    expect([afterHead, JSON.parse(readFileSync(STATE(), "utf8"))]).toEqual([
      { schema: 1, lastSuccess: SUCCESS, night: "2026-12-13", headStart: { runId: HEAD_RUN, at: "2026-12-14T03:05:00.000Z" } },
      { schema: 1, lastSuccess: { runId: HEAD_RUN, startedAt: "2026-12-14T03:00:00.000Z" }, night: "2026-12-14", headStart: { runId: HEAD_RUN, at: "2026-12-14T03:05:00.000Z" } },
    ]);
  });
  it("a second record keeps the first head start (once per setup)", async () => {
    await recordHeadStart(zaki, HEAD_RUN, { fs: nodeStoreFs, now: clock });
    await recordHeadStart(zaki, "20261215T030000Z-0000000b", { fs: nodeStoreFs, now: () => new Date("2026-12-15T03:05:00.000Z") });
    expect(await readHeadStart(zaki)).toEqual({ runId: HEAD_RUN, at: "2026-12-14T03:05:00.000Z" });
  });
  it("rt1 S2: each head-start try is counted, the cursor and night writes keep the count, and a done head start stops counting", async () => {
    const none = await readHeadStartTries(zaki);
    await recordLastSuccess(zaki, SUCCESS);
    await recordLearningNight(zaki, "2026-12-12");
    await recordHeadStartTry(zaki);
    await recordHeadStartTry(zaki);
    const afterTries = [await readHeadStartTries(zaki), await readLastSuccess(zaki), await readLearningNight(zaki)];
    await recordLearningNight(zaki, "2026-12-13");
    await recordLastSuccess(zaki, SUCCESS);
    const two = [await readHeadStartTries(zaki), await readLastSuccess(zaki), await readLearningNight(zaki)];
    await recordHeadStart(zaki, HEAD_RUN, { fs: nodeStoreFs, now: clock });
    await recordHeadStartTry(zaki);
    expect([none, afterTries, two, await readHeadStartTries(zaki), await readHeadStart(zaki)]).toEqual([
      0,
      [2, SUCCESS.startedAt, "2026-12-12"],
      [2, SUCCESS.startedAt, "2026-12-13"],
      2,
      { runId: HEAD_RUN, at: "2026-12-14T03:05:00.000Z" },
    ]);
  });
  it("rt1 S2: readHeadStartTries raises on a count of the wrong shape, naming the file", async () => {
    await mkdir(path.join(zaki, "state"), { recursive: true });
    await writeFile(STATE(), JSON.stringify({ schema: 1, lastSuccess: null, headStartTries: 0 }));
    await expect(readHeadStartTries(zaki)).rejects.toThrow("state/learning.json");
  });
  it("readHeadStart raises on a headStart key of the wrong shape, naming the file", async () => {
    await mkdir(path.join(zaki, "state"), { recursive: true });
    await writeFile(STATE(), JSON.stringify({ schema: 1, lastSuccess: null, headStart: true }));
    await expect(readHeadStart(zaki)).rejects.toThrow("state/learning.json");
  });
});
