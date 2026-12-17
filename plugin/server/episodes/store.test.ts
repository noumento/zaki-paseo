// EPI-4, EPI-7 (BT-5f/T-0190): the episode store writes, reads, lists and deletes an episode file only at
// episodes/{YYYY-MM}/{episode id}.md, by real path inside the Zaki folder, as a plain file with no other name,
// whole; a file there that does not parse is counted, never named or changed. Synthetic folders only.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  deleteEpisode,
  deleteSessionEpisodes,
  type EpisodeRef,
  type EpisodeStoreDeps,
  type EpisodeStoreMeta,
  episodeMonthOf,
  type LearnedUpdate,
  listEpisodes,
  MAX_EPISODE_FILE_BYTES,
  nodeEpisodeStoreDeps,
  readEpisode,
  updateLearned,
  writeEpisode,
} from "./store";
import type { Episode } from "../../shared/episodes";
import { parseEpisodeFile, renderEpisode } from "./format";
import { addForgottenSession, FORGOTTEN_SESSIONS_FILE } from "./forgotten";

const POSIX_ONLY = process.platform === "win32";

const A = "e-0123456789ab";
const B = "e-00000000000b";
const C = "e-00000000000c";
const D = "e-00000000000d";

/** Episode text in a shape the fake parser reads; the real format is T-0189's. */
const text = (id: string, session: string, started: string, body = "") => `---\nid: ${id}\nsession: ${session}\nstarted: ${started}\n---\n\nTurn ${id}.${body}\n`;

/** Answers a complete meta or null, as the real parser can: never a partial meta. */
function parse(input: string): EpisodeStoreMeta | null {
  const match = /^---\nid: (\S+)\nsession: (\S+)\nstarted: (\S+)\n---\n/.exec(input);
  return match === null ? null : { id: match[1], sessionId: match[2], started: match[3] };
}

let tmp: string;
let root: string;
let outside: string;

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0190-episodes-"));
  root = path.join(tmp, "Zaki");
  outside = path.join(tmp, "outside");
  await fsp.mkdir(root);
  await fsp.mkdir(outside);
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

const at = (...parts: string[]) => path.join(root, "episodes", ...parts);

async function plant(month: string, name: string, content: string): Promise<void> {
  await fsp.mkdir(at(month), { recursive: true });
  await fsp.writeFile(at(month, name), content);
}

/** Every entry under a folder with its kind and bytes (a link by its target, never followed). */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(rel: string) {
    for (const name of (await fsp.readdir(path.join(dir, rel))).sort()) {
      const relName = rel === "" ? name : `${rel}/${name}`;
      const full = path.join(dir, relName);
      const stats = await fsp.lstat(full);
      if (stats.isSymbolicLink()) out[relName] = "link:" + (await fsp.readlink(full));
      else if (stats.isDirectory()) {
        out[relName + "/"] = "dir";
        await walk(relName);
      } else out[relName] = "file:" + (await fsp.readFile(full, "utf8"));
    }
  }
  await walk("");
  return out;
}

describe("EPI-4: the episode path shape", () => {
  // One arm per refused form; each is refused before any path is built, never normalised.
  const REFUSED: EpisodeRef[] = [
    { month: "2026-12", id: "../" + A },
    { month: "2026-12", id: "/tmp/" + A },
    { month: "2026-12", id: "E-0123456789AB" },
    { month: "2026-12", id: "e-0123456789a" },
    { month: "2026-12", id: "t-0123456789ab" },
    { month: "2026-12", id: "x/" + A },
    { month: "2026-13", id: A },
    { month: "26-12", id: A },
    { month: "2026-12/x", id: A },
    { month: "..", id: A },
  ];

  it.each(REFUSED)("writeEpisode, readEpisode and deleteEpisode refuse %j as bad-shape and touch nothing", async (ref) => {
    await plant("2026-12", A + ".md", text(A, "s-1", "2026-12-01T10:00:00.000Z"));
    const before = await snapshot(tmp);
    const results = [await writeEpisode(root, ref, "planted\n"), await readEpisode(root, ref), await deleteEpisode(root, ref)];
    expect([results.map((r) => (r.ok ? "ok" : r.reason)), await snapshot(tmp)]).toEqual([["bad-shape", "bad-shape", "bad-shape"], before]);
  });

  it("writeEpisode writes a well-shaped episode whole, making episodes/ and its month folder (legitimate control)", async () => {
    const result = await writeEpisode(root, { month: "2026-12", id: A }, "one\n");
    expect([result, await snapshot(root)]).toEqual([{ ok: true }, { "episodes/": "dir", "episodes/2026-12/": "dir", [`episodes/2026-12/${A}.md`]: "file:one\n" }]);
  });

  it("readEpisode, deleteEpisode and writeEpisode refuse a file whose name differs only in letter case when the disk ignores case, and find nothing when it does not", async () => {
    await plant("2026-12", "e-0123456789AB.md", "upper\n");
    const ignoresCase = await fsp
      .access(at("2026-12", A + ".md"))
      .then(() => true)
      .catch(() => false);
    const read = await readEpisode(root, { month: "2026-12", id: A });
    const removed = await deleteEpisode(root, { month: "2026-12", id: A });
    const write = await writeEpisode(root, { month: "2026-12", id: A }, "lower\n");
    const results = [read, removed, write].map((r) => (r.ok ? ("deleted" in r ? `deleted:${r.deleted}` : "ok") : r.reason));
    expect([results, await fsp.readFile(at("2026-12", "e-0123456789AB.md"), "utf8")]).toEqual(
      ignoresCase ? [["not-a-plain-file", "not-a-plain-file", "not-a-plain-file"], "upper\n"] : [["not-found", "deleted:false", "ok"], "upper\n"],
    );
  });
});

describe("EPI-4: by real path inside the Zaki folder, a plain file with no other name", () => {
  it.skipIf(POSIX_ONLY)("episodes/ linked out of the Zaki folder is refused for write, read, list and delete (POSIX-only)", async () => {
    await fsp.mkdir(path.join(outside, "2026-12"));
    await fsp.writeFile(path.join(outside, "2026-12", A + ".md"), text(A, "s-1", "2026-12-01T10:00:00.000Z"));
    await fsp.symlink(outside, path.join(root, "episodes"));
    const before = await snapshot(outside);
    const ref = { month: "2026-12", id: A };
    const results = [await writeEpisode(root, ref, "x\n"), await readEpisode(root, ref), await listEpisodes(root, parse), await deleteEpisode(root, ref)];
    expect([results.map((r) => (r.ok ? "ok" : r.reason)), await snapshot(outside)]).toEqual([
      ["outside-zaki-folder", "outside-zaki-folder", "outside-zaki-folder", "outside-zaki-folder"],
      before,
    ]);
  });

  it.skipIf(POSIX_ONLY)("a month folder linked out is refused for write, read and delete, and the list counts it and lists the rest (POSIX-only)", async () => {
    await fsp.mkdir(path.join(outside, "2026-12"));
    await fsp.writeFile(path.join(outside, "2026-12", A + ".md"), text(A, "s-1", "2026-12-01T10:00:00.000Z"));
    await plant("2026-11", B + ".md", text(B, "s-1", "2026-11-03T10:00:00.000Z"));
    await fsp.symlink(path.join(outside, "2026-12"), at("2026-12"));
    const before = await snapshot(outside);
    const ref = { month: "2026-12", id: A };
    const results = [await writeEpisode(root, ref, "x\n"), await readEpisode(root, ref), await deleteEpisode(root, ref)];
    const list = await listEpisodes(root, parse);
    expect([results.map((r) => (r.ok ? "ok" : r.reason)), list, await snapshot(outside)]).toEqual([
      ["outside-zaki-folder", "outside-zaki-folder", "outside-zaki-folder"],
      { ok: true, episodes: [{ month: "2026-11", id: B, meta: { id: B, sessionId: "s-1", started: "2026-11-03T10:00:00.000Z" } }], unparsed: 1 },
      before,
    ]);
  });

  it.skipIf(POSIX_ONLY)("a hard-linked episode file is refused for write, read and delete, and its other name keeps its bytes (POSIX-only)", async () => {
    const other = path.join(outside, "other.md");
    await fsp.writeFile(other, text(A, "s-1", "2026-12-01T10:00:00.000Z"));
    await fsp.mkdir(at("2026-12"), { recursive: true });
    await fsp.link(other, at("2026-12", A + ".md"));
    const ref = { month: "2026-12", id: A };
    const results = [await writeEpisode(root, ref, "x\n"), await readEpisode(root, ref), await deleteEpisode(root, ref)];
    expect([results.map((r) => (r.ok ? "ok" : r.reason)), await fsp.readFile(other, "utf8"), (await fsp.lstat(other)).nlink]).toEqual([
      ["not-a-plain-file", "not-a-plain-file", "not-a-plain-file"],
      text(A, "s-1", "2026-12-01T10:00:00.000Z"),
      2,
    ]);
  });
});

describe("EPI-4: whole writes, one at a time", () => {
  it("a leftover temporary file does not block the next write", async () => {
    await plant("2026-12", A + ".md.tmp", "half a file");
    const result = await writeEpisode(root, { month: "2026-12", id: A }, "whole\n");
    expect([result, await snapshot(at())]).toEqual([{ ok: true }, { "2026-12/": "dir", [`2026-12/${A}.md`]: "file:whole\n" }]);
  });

  it("a failure in the rename leaves the old file intact and answers unwritable", async () => {
    await writeEpisode(root, { month: "2026-12", id: A }, "old\n");
    const failing: EpisodeStoreDeps = {
      ...nodeEpisodeStoreDeps,
      fs: { ...nodeEpisodeStoreDeps.fs, rename: async () => Promise.reject(Object.assign(new Error("rename failed"), { code: "EIO" })) },
    };
    const result = await writeEpisode(root, { month: "2026-12", id: A }, "new\n", failing);
    expect([result, await fsp.readFile(at("2026-12", A + ".md"), "utf8")]).toEqual([{ ok: false, reason: "unwritable", code: "EIO" }, "old\n"]);
  });

  it("a second write does not start until the first has renamed its file", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let gated!: () => void;
    const atGate = new Promise<void>((resolve) => (gated = resolve));
    const touchedB: string[] = [];
    const record = (file: string) => {
      if (file.includes(B)) touchedB.push(file);
    };
    const base = nodeEpisodeStoreDeps;
    const deps: EpisodeStoreDeps = {
      ...base,
      fs: {
        ...base.fs,
        realpath: (file) => (record(file), base.fs.realpath(file)),
        writeFile: (file, data) => (record(file), base.fs.writeFile(file, data)),
        unlink: (file) => (record(file), base.fs.unlink(file)),
        rename: async (from, to) => {
          record(to);
          if (to.includes(A)) {
            gated();
            await gate;
          }
          return base.fs.rename(from, to);
        },
      },
      check: { ...base.check, lstat: (file) => (record(file), base.check.lstat(file)) },
    };
    const first = writeEpisode(root, { month: "2026-12", id: A }, "a\n", deps);
    const second = writeEpisode(root, { month: "2026-12", id: B }, "b\n", deps);
    // Bounded: a store that never renames A never reaches the gate, and the assertion below names that.
    const reached = await Promise.race([atGate.then(() => true), new Promise<false>((resolve) => setTimeout(() => resolve(false), 2000))]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const beforeRelease = [...touchedB];
    release();
    expect([reached, beforeRelease, await first, await second, touchedB.length > 0]).toEqual([true, [], { ok: true }, { ok: true }, true]);
  });
});

describe("EPI-4, EPI-7: the list", () => {
  it("listEpisodes answers newest first with metadata only", async () => {
    await plant("2026-11", A + ".md", text(A, "s-1", "2026-11-30T10:00:00.000Z"));
    await plant("2026-12", B + ".md", text(B, "s-2", "2026-12-02T10:00:00.000Z"));
    await plant("2026-12", C + ".md", text(C, "s-1", "2026-12-01T10:00:00.000Z"));
    const list = await listEpisodes(root, parse);
    expect(list).toEqual({
      ok: true,
      episodes: [
        { month: "2026-12", id: B, meta: { id: B, sessionId: "s-2", started: "2026-12-02T10:00:00.000Z" } },
        { month: "2026-12", id: C, meta: { id: C, sessionId: "s-1", started: "2026-12-01T10:00:00.000Z" } },
        { month: "2026-11", id: A, meta: { id: A, sessionId: "s-1", started: "2026-11-30T10:00:00.000Z" } },
      ],
      unparsed: 0,
    });
  });

  it("listEpisodes counts, never names or changes, every file that does not parse or is not of the episode shape", async () => {
    await plant("2026-12", A + ".md", text(A, "s-1", "2026-12-01T10:00:00.000Z"));
    await plant("2026-12", B + ".md", "garbage-b-body\n");
    await plant("2026-12", C + ".md", text(D, "s-1", "2026-12-01T10:00:00.000Z"));
    await plant("2026-11", D + ".md", text(D, "s-1", "2026-12-01T10:00:00.000Z"));
    await plant("2026-12", "e-00000000000e.md", text("e-00000000000e", "s-1", "2026-12-01T10:00:00.000Z", "x".repeat(MAX_EPISODE_FILE_BYTES + 1)));
    await plant("2026-12", "notes-q7.md", text(A, "s-1", "2026-12-01T10:00:00.000Z"));
    await plant("2026-12", "e-00000000000f.txt", "x\n");
    await plant("2026-12", A + ".md.tmp", "x\n");
    await fsp.writeFile(at("readme-z9.md"), "x\n");
    const before = await snapshot(root);
    const list = await listEpisodes(root, parse);
    const printed = JSON.stringify(list);
    expect([
      list,
      [B, C, D, "e-00000000000e", "notes-q7", "e-00000000000f", ".tmp", "readme-z9", "garbage"].filter((name) => printed.includes(name)),
      await snapshot(root),
    ]).toEqual([{ ok: true, episodes: [{ month: "2026-12", id: A, meta: { id: A, sessionId: "s-1", started: "2026-12-01T10:00:00.000Z" } }], unparsed: 8 }, [], before]);
  });

  it("listEpisodes answers an empty list when nothing has been recorded yet", async () => {
    expect(await listEpisodes(root, parse)).toEqual({ ok: true, episodes: [], unparsed: 0 });
  });
});

describe("EPI-7: deletion", () => {
  it("deleteEpisode deletes only the named episode, and answers false when it is already gone", async () => {
    await plant("2026-12", A + ".md", text(A, "s-1", "2026-12-01T10:00:00.000Z"));
    await plant("2026-12", B + ".md", text(B, "s-1", "2026-12-02T10:00:00.000Z"));
    const first = await deleteEpisode(root, { month: "2026-12", id: A });
    const again = await deleteEpisode(root, { month: "2026-12", id: A });
    expect([first, again, await snapshot(at())]).toEqual([
      { ok: true, deleted: true },
      { ok: true, deleted: false },
      { "2026-12/": "dir", [`2026-12/${B}.md`]: "file:" + text(B, "s-1", "2026-12-02T10:00:00.000Z") },
    ]);
  });

  it("deleteSessionEpisodes deletes every episode of one session and leaves another session's and an unparseable file", async () => {
    await plant("2026-11", A + ".md", text(A, "s-1", "2026-11-30T10:00:00.000Z"));
    await plant("2026-12", B + ".md", text(B, "s-1", "2026-12-02T10:00:00.000Z"));
    await plant("2026-12", C + ".md", text(C, "s-2", "2026-12-01T10:00:00.000Z"));
    await plant("2026-12", D + ".md", "session: s-1 but no frontmatter\n");
    const result = await deleteSessionEpisodes(root, "s-1", parse);
    expect([result, await snapshot(at())]).toEqual([
      { ok: true, deleted: 2, failed: 0, unparsed: 1 },
      {
        "2026-11/": "dir",
        "2026-12/": "dir",
        [`2026-12/${C}.md`]: "file:" + text(C, "s-2", "2026-12-01T10:00:00.000Z"),
        [`2026-12/${D}.md`]: "file:session: s-1 but no frontmatter\n",
      },
    ]);
  });

  it("deleteSessionEpisodes counts a delete that fails and still deletes the session's other episodes", async () => {
    await plant("2026-11", A + ".md", text(A, "s-1", "2026-11-30T10:00:00.000Z"));
    await plant("2026-12", B + ".md", text(B, "s-1", "2026-12-02T10:00:00.000Z"));
    const failing: EpisodeStoreDeps = {
      ...nodeEpisodeStoreDeps,
      fs: {
        ...nodeEpisodeStoreDeps.fs,
        unlink: async (file) => (file.includes(B) ? Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" })) : nodeEpisodeStoreDeps.fs.unlink(file)),
      },
    };
    const result = await deleteSessionEpisodes(root, "s-1", parse, failing);
    expect([result, Object.keys(await snapshot(at()))]).toEqual([{ ok: true, deleted: 1, failed: 1, unparsed: 0 }, ["2026-11/", "2026-12/", `2026-12/${B}.md`]]);
  });
});

describe("EPI-3, EPI-4: the month of an episode", () => {
  it("episodeMonthOf answers the UTC month of the start in any local time zone, and null for a start that is not a date", () => {
    const saved = process.env.TZ;
    const months: (string | null)[][] = [];
    try {
      // A zone ahead of UTC and one behind it: a local-time month differs from the UTC one at each edge.
      for (const zone of ["Pacific/Kiritimati", "America/Los_Angeles"]) {
        process.env.TZ = zone;
        months.push(["2026-12-31T23:30:00.000Z", "2027-01-01T00:30:00.000Z", "2026-12-31T23:30:00-02:00", "not a date"].map(episodeMonthOf));
      }
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
    expect(months).toEqual([
      ["2026-12", "2027-01", "2027-01", null],
      ["2026-12", "2027-01", "2027-01", null],
    ]);
  });
});

describe("EPI-7: a write's own check (BT-5f/T-0195)", () => {
  it("writeEpisode writes nothing and answers refused when its check says no, and when its check throws", async () => {
    const no = await writeEpisode(root, { month: "2026-12", id: A }, "a\n", nodeEpisodeStoreDeps, async () => false);
    const throws = await writeEpisode(root, { month: "2026-12", id: B }, "b\n", nodeEpisodeStoreDeps, async () => {
      throw new Error("check failed");
    });
    expect([no, throws, await snapshot(root)]).toEqual([{ ok: false, reason: "refused" }, { ok: false, reason: "refused" }, {}]);
  });

  it("writeEpisode writes when its check says yes (control)", async () => {
    const yes = await writeEpisode(root, { month: "2026-12", id: A }, "a\n", nodeEpisodeStoreDeps, async () => true);
    expect([yes, await snapshot(at())]).toEqual([{ ok: true }, { "2026-12/": "dir", [`2026-12/${A}.md`]: "file:a\n" }]);
  });

  it("writeEpisode runs its check inside the write lock, after a write queued before it has finished", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const order: string[] = [];
    const held: EpisodeStoreDeps = {
      ...nodeEpisodeStoreDeps,
      fs: {
        ...nodeEpisodeStoreDeps.fs,
        rename: async (from, to) => {
          await gate;
          await nodeEpisodeStoreDeps.fs.rename(from, to);
          order.push("first renamed");
        },
      },
    };
    const first = writeEpisode(root, { month: "2026-12", id: A }, "a\n", held);
    const second = writeEpisode(root, { month: "2026-12", id: B }, "b\n", nodeEpisodeStoreDeps, async () => (order.push("check"), true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const beforeRelease = [...order];
    release();
    expect([await first, await second, beforeRelease, order]).toEqual([{ ok: true }, { ok: true }, [], ["first renamed", "check"]]);
  });
});

describe("DRM-3, DRM-4, TTY-3: updateLearned writes what the learning run settled into one episode (T-0202)", () => {
  const TOKEN = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
  const CHAT_EPISODE: Episode = {
    id: A,
    session: "agent-1",
    title: "Plan the trip",
    kind: "chat",
    task: null,
    project: null,
    started: "2026-12-01T10:00:00.000Z",
    last_turn: "2026-12-01T11:00:00.000Z",
    close_by: "2026-12-15",
    status: "open",
    task_type: null,
    skill_used: null,
    edit_measure: null,
    earlier_practice: null,
    turns: ["turn-1"],
    trigger: { kind: "message", text: "Book the train" },
    words: ["Book the train"],
    steps: ["Bash"],
    brain_pages: [],
    files_written: [],
    last_reply: "Booked.",
    verdict: [],
    summary: null,
    outcome: null,
  };
  const HISTORY_EPISODE: Episode = { ...CHAT_EPISODE, id: B, kind: "history", session: null, turns: [], steps: [], last_reply: null };
  const REF = { month: "2026-12", id: A };
  const HISTORY_REF = { month: "2026-12", id: B };

  async function plantEpisode(episode: Episode): Promise<string> {
    const written = renderEpisode(episode);
    await plant("2026-12", episode.id + ".md", written);
    return written;
  }
  const fileText = (id: string) => fsp.readFile(at("2026-12", id + ".md"), "utf8");
  async function fileEpisode(id: string): Promise<Episode | string> {
    const parsed = parseEpisodeFile(await fileText(id));
    return parsed.ok ? parsed.episode : parsed.code;
  }
  async function forget(session: string): Promise<void> {
    await fsp.mkdir(path.join(root, "state"), { recursive: true });
    expect(await addForgottenSession(root, session)).toEqual({ ok: true });
  }

  it("updateLearned on a forgotten chat's episode writes nothing and answers refused", async () => {
    const before = await plantEpisode(CHAT_EPISODE);
    await forget("agent-1");
    const answer = await updateLearned(root, REF, { summary: "He booked the train.", taskType: "booking-travel", outcome: "It ran on time.", close: true });
    expect([answer, await fileText(A)]).toEqual([{ ok: false, reason: "refused" }, before]);
  });

  it("updateLearned on a chat another chat's forgetting does not name writes (control for the forgotten row)", async () => {
    await plantEpisode(CHAT_EPISODE);
    await forget("agent-OTHER");
    const answer = await updateLearned(root, REF, { summary: "He booked the train." });
    expect([answer.ok, await fileEpisode(A)]).toEqual([true, { ...CHAT_EPISODE, summary: "He booked the train." }]);
  });

  it("updateLearned refuses when the forgotten-chats file cannot be read, and writes nothing (fail closed)", async () => {
    const before = await plantEpisode(CHAT_EPISODE);
    await fsp.mkdir(path.join(root, "state"), { recursive: true });
    await fsp.writeFile(path.join(root, "state", FORGOTTEN_SESSIONS_FILE), "{ not json");
    const answer = await updateLearned(root, REF, { summary: "x" });
    expect([answer, await fileText(A)]).toEqual([{ ok: false, reason: "refused" }, before]);
  });

  it("updateLearned writes a summary, a task type, an outcome and closed, and answers the episode written", async () => {
    await plantEpisode(CHAT_EPISODE);
    const answer = await updateLearned(root, REF, { summary: "He booked the train.", taskType: "booking-travel", outcome: "It ran on time.", close: true });
    const expected: Episode = { ...CHAT_EPISODE, summary: "He booked the train.", task_type: "booking-travel", outcome: "It ran on time.", status: "closed" };
    expect([answer, await fileEpisode(A)]).toEqual([{ ok: true, episode: expected }, expected]);
  });

  it("updateLearned leaves every field it is not given as it was", async () => {
    await plantEpisode({ ...CHAT_EPISODE, summary: "Old summary", task_type: "booking-travel" });
    await updateLearned(root, REF, { outcome: "It ran on time." });
    expect(await fileEpisode(A)).toEqual({ ...CHAT_EPISODE, summary: "Old summary", task_type: "booking-travel", outcome: "It ran on time." });
  });

  it("updateLearned removes a task type given as null", async () => {
    await plantEpisode({ ...CHAT_EPISODE, task_type: "booking-travel" });
    await updateLearned(root, REF, { taskType: null });
    expect(await fileEpisode(A)).toEqual(CHAT_EPISODE);
  });

  it("updateLearned updates a history episode, which has no chat to forget", async () => {
    await plantEpisode(HISTORY_EPISODE);
    await fsp.mkdir(path.join(root, "state"), { recursive: true });
    await fsp.writeFile(path.join(root, "state", FORGOTTEN_SESSIONS_FILE), "{ not json");
    const answer = await updateLearned(root, HISTORY_REF, { summary: "He thanked the supplier." });
    expect([answer.ok, await fileEpisode(B)]).toEqual([true, { ...HISTORY_EPISODE, summary: "He thanked the supplier." }]);
  });

  it("updateLearned runs the secret pass over the summary and the outcome (DRM-3, GTH-13)", async () => {
    await plantEpisode(CHAT_EPISODE);
    await updateLearned(root, REF, { summary: `token ${TOKEN} used`, outcome: `again ${TOKEN}` });
    const written = await fileText(A);
    expect([written.includes(TOKEN), written.includes("token "), written.includes("again ")]).toEqual([false, true, true]);
  });

  it("updateLearned cuts a summary and an outcome at their caps, and turns CR LF into line breaks", async () => {
    await plantEpisode(CHAT_EPISODE);
    await updateLearned(root, REF, { summary: "s".repeat(2500), outcome: "a\r\nb" + "o".repeat(5000) });
    const episode = await fileEpisode(A);
    expect(typeof episode === "string" ? episode : [Array.from(episode.summary ?? "").length, Array.from(episode.outcome ?? "").length, episode.outcome?.slice(0, 3)]).toEqual([2000, 4000, "a\nb"]);
  });

  it("closing a closed episode keeps it closed, and no update reopens one", async () => {
    await plantEpisode({ ...CHAT_EPISODE, status: "closed" });
    const again = await updateLearned(root, REF, { close: true });
    const summaryOnly = await updateLearned(root, REF, { summary: "Later summary." });
    const reopen = await updateLearned(root, REF, { close: false } as unknown as { close: true });
    expect([again.ok, summaryOnly.ok, reopen, await fileEpisode(A)]).toEqual([true, true, { ok: false, reason: "invalid" }, { ...CHAT_EPISODE, status: "closed", summary: "Later summary." }]);
  });

  it.each([
    ["a task type that is not a slug", { taskType: "../x" }],
    ["a summary of spaces only", { summary: "   " }],
    ["an outcome of spaces only", { outcome: "\n\n" }],
    ["a field it does not know", { status: "open" }],
  ])("updateLearned refuses %s as invalid and writes nothing", async (_, update) => {
    const before = await plantEpisode(CHAT_EPISODE);
    const answer = await updateLearned(root, REF, update as never);
    expect([answer, await fileText(A)]).toEqual([{ ok: false, reason: "invalid" }, before]);
  });

  it("updateLearned answers not-found for an episode that is not there, and makes no file", async () => {
    const answer = await updateLearned(root, REF, { summary: "x" });
    expect([answer, await snapshot(root)]).toEqual([{ ok: false, reason: "not-found" }, {}]);
  });

  it.each([
    ["text that is not an episode", "hello\n"],
    ["another episode's id", () => renderEpisode({ ...CHAT_EPISODE, id: C })],
    ["an episode started in another month", () => renderEpisode({ ...CHAT_EPISODE, started: "2026-11-30T10:00:00.000Z" })],
  ])("updateLearned refuses a file holding %s as not-an-episode and leaves it as it is", async (_, content) => {
    const planted = typeof content === "string" ? content : content();
    await plant("2026-12", A + ".md", planted);
    const answer = await updateLearned(root, REF, { summary: "x" });
    expect([answer, await fileText(A)]).toEqual([{ ok: false, reason: "not-an-episode" }, planted]);
  });

  it.each([[{ month: "2026-12", id: "../" + A }], [{ month: "..", id: A }]])("updateLearned refuses %j as bad-shape and touches nothing", async (ref) => {
    await plantEpisode(CHAT_EPISODE);
    const before = await snapshot(tmp);
    expect([await updateLearned(root, ref, { summary: "x" }), await snapshot(tmp)]).toEqual([{ ok: false, reason: "bad-shape" }, before]);
  });

  it("updateLearned reads the episode only after a write queued before it has finished, so that write is kept", async () => {
    await plantEpisode(CHAT_EPISODE);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const held: EpisodeStoreDeps = {
      ...nodeEpisodeStoreDeps,
      fs: {
        ...nodeEpisodeStoreDeps.fs,
        rename: async (from, to) => {
          await gate;
          await nodeEpisodeStoreDeps.fs.rename(from, to);
        },
      },
    };
    const first = writeEpisode(root, REF, renderEpisode({ ...CHAT_EPISODE, turns: ["turn-1", "turn-2"] }), held);
    const second = updateLearned(root, REF, { summary: "He booked the train." });
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    expect([await first, (await second).ok, await fileEpisode(A)]).toEqual([{ ok: true }, true, { ...CHAT_EPISODE, turns: ["turn-1", "turn-2"], summary: "He booked the train." }]);
  });

  describe("BT-5h/T-0227 (LRN-9 (2) and (3)): the edit measure and the earlier-practice date", () => {
    it("updateLearned writes an edit measure with the close, and answers the episode written", async () => {
      await plantEpisode(CHAT_EPISODE);
      const answer = await updateLearned(root, REF, { close: true, outcome: "He sent it.", editMeasure: 0.75 });
      const expected: Episode = { ...CHAT_EPISODE, status: "closed", outcome: "He sent it.", edit_measure: 0.75 };
      expect([answer, await fileEpisode(A)]).toEqual([{ ok: true, episode: expected }, expected]);
    });

    it("updateLearned never overwrites an edit measure the episode already holds", async () => {
      await plantEpisode({ ...CHAT_EPISODE, status: "closed", edit_measure: 0.25 });
      const answer = await updateLearned(root, REF, { editMeasure: 0.9 });
      expect([answer.ok, await fileEpisode(A)]).toEqual([true, { ...CHAT_EPISODE, status: "closed", edit_measure: 0.25 }]);
    });

    it("updateLearned never overwrites an edit measure of exactly 0, which is a measure, not none (rt1 S4)", async () => {
      await plantEpisode({ ...CHAT_EPISODE, status: "closed", edit_measure: 0 });
      await updateLearned(root, REF, { editMeasure: 0.9 });
      expect(await fileEpisode(A)).toEqual({ ...CHAT_EPISODE, status: "closed", edit_measure: 0 });
    });

    it("updateLearned with an edit measure and no close leaves an open episode open (nothing closes or reopens but close)", async () => {
      await plantEpisode(CHAT_EPISODE);
      await updateLearned(root, REF, { editMeasure: 0.5 });
      expect(await fileEpisode(A)).toEqual({ ...CHAT_EPISODE, edit_measure: 0.5 });
    });

    it.each([
      ["an open episode stays open", "open"],
      ["a closed episode stays closed", "closed"],
    ] as const)("updateLearned writes an earlier-practice date, and %s", async (_, status) => {
      await plantEpisode({ ...CHAT_EPISODE, status });
      const answer = await updateLearned(root, REF, { earlierPractice: "2026-12-20" });
      expect([answer.ok, await fileEpisode(A)]).toEqual([true, { ...CHAT_EPISODE, status, earlier_practice: "2026-12-20" }]);
    });

    it("updateLearned never overwrites the date an episode was first marked earlier practice", async () => {
      await plantEpisode({ ...CHAT_EPISODE, earlier_practice: "2026-12-14" });
      await updateLearned(root, REF, { earlierPractice: "2026-12-20" });
      expect(await fileEpisode(A)).toEqual({ ...CHAT_EPISODE, earlier_practice: "2026-12-14" });
    });

    it("updateLearned on a forgotten chat's episode writes no mark and no measure, and answers refused", async () => {
      const before = await plantEpisode(CHAT_EPISODE);
      await forget("agent-1");
      const answer = await updateLearned(root, REF, { earlierPractice: "2026-12-20", editMeasure: 0.5 });
      expect([answer, await fileText(A)]).toEqual([{ ok: false, reason: "refused" }, before]);
    });

    it.each([
      ["a measure below 0", { editMeasure: -0.01 }],
      ["a measure above 1", { editMeasure: 1.01 }],
      ["a measure that is not a number", { editMeasure: Number.NaN }],
      ["a measure given as text", { editMeasure: "0.5" }],
      ["a date and time as the mark", { earlierPractice: "2026-12-20T03:00:00.000Z" }],
      ["a mark that is not a date", { earlierPractice: "soon" }],
    ])("updateLearned refuses %s as invalid and writes nothing", async (_, update) => {
      const before = await plantEpisode(CHAT_EPISODE);
      const answer = await updateLearned(root, REF, update as unknown as LearnedUpdate);
      expect([answer, await fileText(A)]).toEqual([{ ok: false, reason: "invalid" }, before]);
    });
  });

  describe("BT-5i/T-0264 (TRU-6): the draft verdict", () => {
    const TASK_EPISODE: Episode = { ...CHAT_EPISODE, kind: "task", task: "t-0123456789ab" };
    const AS_IT_WAS = { at: "2026-12-02T09:00:00.000Z", draft: "reply.md", kept: 100 };
    const EDITED = { at: "2026-12-02T09:00:00.000Z", draft: "other.md", kept: 40 };

    it("updateLearned writes a draft verdict in the same write as the close and the measure", async () => {
      await plantEpisode(TASK_EPISODE);
      const answer = await updateLearned(root, REF, { close: true, outcome: "He sent it.", editMeasure: 0.75, draftVerdict: AS_IT_WAS });
      const expected: Episode = { ...TASK_EPISODE, status: "closed", outcome: "He sent it.", edit_measure: 0.75, draft_verdict: AS_IT_WAS };
      expect([answer, await fileEpisode(A)]).toEqual([{ ok: true, episode: expected }, expected]);
    });

    it("updateLearned never replaces a draft verdict the episode already holds", async () => {
      await plantEpisode({ ...TASK_EPISODE, status: "closed", draft_verdict: EDITED });
      const answer = await updateLearned(root, REF, { draftVerdict: AS_IT_WAS });
      expect([answer.ok, await fileEpisode(A)]).toEqual([true, { ...TASK_EPISODE, status: "closed", draft_verdict: EDITED }]);
    });

    it("updateLearned refuses a draft verdict on an episode that records no task, and writes nothing", async () => {
      const before = await plantEpisode(CHAT_EPISODE);
      const answer = await updateLearned(root, REF, { close: true, draftVerdict: AS_IT_WAS });
      expect([answer, await fileText(A)]).toEqual([{ ok: false, reason: "invalid" }, before]);
    });

    it.each([
      ["a share that is not whole", { ...EDITED, kept: 40.5 }],
      ["a share past 100", { ...EDITED, kept: 101 }],
      ["a share below 0", { ...EDITED, kept: -1 }],
      ["a draft name of another shape", { ...EDITED, draft: "../task.md" }],
      ["an instruction file's name", { ...EDITED, draft: "CLAUDE.md" }],
      ["a time that is not a time", { ...EDITED, at: "yesterday" }],
      ["an extra key", { ...EDITED, text: "x" }],
    ])("updateLearned refuses a draft verdict with %s as invalid and writes nothing", async (_, draftVerdict) => {
      const before = await plantEpisode(TASK_EPISODE);
      const answer = await updateLearned(root, REF, { draftVerdict } as unknown as LearnedUpdate);
      expect([answer, await fileText(A)]).toEqual([{ ok: false, reason: "invalid" }, before]);
    });
  });
});
