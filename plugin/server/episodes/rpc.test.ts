// BT-5f/T-0195 (EPI-7, EPI-4): episodes.list, episodes.read and episodes.forget against real temporary Zaki folders
// holding synthetic episodes only. Every file call the handlers make goes through counting stand-ins of the store's
// and the state file's operations, so "no file call" is measured, not assumed.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Episode } from "../../shared/episodes";
import { EPISODES_LIST_CAP } from "../../shared/episodes-rpc";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { ConnectorsStoreDeps } from "../connectors/store";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { createFakeServer } from "../testing/fake-paseo";
import { parseEpisodeFile, renderEpisode } from "./format";
import { FORGOTTEN_SESSIONS_FILE, isSessionForgotten, MAX_FORGOTTEN_SESSIONS, unlessForgotten } from "./forgotten";
import { createEpisodeHandlers, type EpisodeFileParser, episodeListMeta } from "./rpc";
import { type EpisodeStoreDeps, episodeMonthOf, nodeEpisodeStoreDeps, writeEpisode } from "./store";

const NOW = new Date("2026-12-10T12:00:00.000Z");
const A = "e-00000000000a";
const B = "e-00000000000b";
const C = "e-00000000000c";
const D = "e-00000000000d";
const JUNK = "e-00000000000f";
/** Text that is in every episode file and must never reach a list answer. */
const WORDS = "WORDS-NEVER-LISTED";
const REPLY = "REPLY-NEVER-LISTED";

function episode(id: string, session: string | null, started: string, extra: Partial<Episode> = {}): Episode {
  return {
    id,
    session,
    title: "Chat " + id,
    kind: "chat",
    task: null,
    project: null,
    started,
    last_turn: started,
    close_by: "2026-12-24",
    status: "open",
    task_type: null,
    skill_used: null,
    edit_measure: null,
    earlier_practice: null,
    turns: ["turn-1"],
    trigger: { kind: "message", text: WORDS },
    words: [WORDS],
    steps: ["Read"],
    brain_pages: [],
    files_written: [],
    last_reply: REPLY,
    verdict: [],
    summary: null,
    outcome: null,
    ...extra,
  };
}

let tmp: string;
let zaki: string;

beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0195-episodes-")));
  zaki = path.join(tmp, "Zaki");
  await fsp.mkdir(zaki);
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

const fileOf = (ep: Episode) => path.join(zaki, "episodes", episodeMonthOf(ep.started) as string, ep.id + ".md");

async function plant(...episodes: Episode[]): Promise<void> {
  for (const ep of episodes) {
    const written = await writeEpisode(zaki, { month: episodeMonthOf(ep.started) as string, id: ep.id }, renderEpisode(ep));
    if (!written.ok) throw new Error("fixture not written: " + written.reason);
  }
}

async function plantRaw(month: string, name: string, text: string): Promise<void> {
  await fsp.mkdir(path.join(zaki, "episodes", month), { recursive: true });
  await fsp.writeFile(path.join(zaki, "episodes", month, name), text);
}

const exists = (file: string) =>
  fsp.lstat(file).then(
    () => true,
    () => false,
  );
const forgottenFile = () => path.join(zaki, "state", FORGOTTEN_SESSIONS_FILE);
const readForgotten = async () => ((await exists(forgottenFile())) ? JSON.parse(await fsp.readFile(forgottenFile(), "utf8")) : "<missing>");

/** Every name under episodes/, sorted. */
async function episodeFiles(): Promise<string[]> {
  const out: string[] = [];
  const base = path.join(zaki, "episodes");
  if (!(await exists(base))) return out;
  for (const month of (await fsp.readdir(base)).sort()) for (const name of (await fsp.readdir(path.join(base, month))).sort()) out.push(`${month}/${name}`);
  return out;
}

/** Wraps every function of an object so each call is recorded under `label`. */
function counted<T extends object>(label: string, target: T, calls: string[]): T {
  return Object.fromEntries(
    Object.entries(target).map(([key, value]) => [key, typeof value === "function" ? (...args: unknown[]) => (calls.push(`${label}.${key}`), (value as (...a: unknown[]) => unknown)(...args)) : value]),
  ) as T;
}

interface Options {
  settings?: Record<string, unknown>;
  settingsInvalid?: boolean;
  store?: EpisodeStoreDeps;
  stateFs?: StoreFs;
  parseFile?: EpisodeFileParser;
}

function handlers(options: Options = {}) {
  const calls: string[] = [];
  const server = createFakeServer();
  const handle = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: zaki, ...(options.settings ?? {}) });
  if (options.settingsInvalid) server.setSettingsInvalid(ZAKI_SETTINGS_ID, "values do not match the schema");
  const baseStore = options.store ?? nodeEpisodeStoreDeps;
  const store: EpisodeStoreDeps = { fs: counted("store.fs", baseStore.fs, calls), check: counted("store.check", baseStore.check, calls), open: counted("store", { open: baseStore.open }, calls).open };
  const state: ConnectorsStoreDeps = { fs: counted("state.fs", options.stateFs ?? nodeStoreFs, calls), now: () => NOW };
  const settings = { read: () => (calls.push("settings.read"), handle.read()) };
  const resolveFolder = () => (calls.push("resolveFolder"), { ok: true as const, folder: zaki });
  return { calls, ...createEpisodeHandlers({ settings, resolveFolder, store, state, parseFile: options.parseFile }) };
}

const isZodError = (error: unknown) => (error as { name?: unknown } | null)?.name === "ZodError";
async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "answered";
  } catch (error) {
    return isZodError(error) ? "ZodError" : "other: " + String(error);
  }
}

describe("EPI-4: every input is parsed before the settings or any file", () => {
  it.each([[{ id: "../" + A }], [{ id: "e-ABC" }], [{ id: null }], [{ id: 5 }], [null], [{ id: A, month: "2026-12" }]])(
    "episodes.read refuses %j with the schema error and makes no settings read or file call",
    async (input) => {
      await plant(episode(A, "s-1", "2026-12-01T10:00:00.000Z"));
      const h = handlers();
      expect([await refusal(() => h.read(input)), h.calls]).toEqual(["ZodError", []]);
    },
  );

  it.each([[{ sessionId: "s".repeat(201) }], [{ sessionId: "a/b" }], [{ sessionId: null }], [{ sessionId: 5 }], [null], [{ sessionId: "s-1", id: A }]])(
    "episodes.forget refuses %j with the schema error, makes no settings read or file call and deletes nothing",
    async (input) => {
      await plant(episode(A, "s-1", "2026-12-01T10:00:00.000Z"));
      const h = handlers();
      expect([await refusal(() => h.forget(input)), h.calls, await episodeFiles(), await exists(forgottenFile())]).toEqual(["ZodError", [], [`2026-12/${A}.md`], false]);
    },
  );

  it.each([[{ id: "../" + A }], [{ id: "e-ABC" }], [{ id: "episodes/2026-12/" + A + ".md" }], [{ id: null }], [{ id: 5 }], [null], [{ id: A, month: "2026-12" }], [{ sessionId: "s-1" }]])(
    "T-0218: episodes.remove refuses %j with the schema error, makes no settings read or file call and deletes nothing",
    async (input) => {
      await plant(episode(A, null, "2026-12-01T10:00:00.000Z", { kind: "history", turns: [], steps: [], last_reply: null }));
      const h = handlers();
      expect([await refusal(() => h.remove(input)), h.calls, await episodeFiles()]).toEqual(["ZodError", [], [`2026-12/${A}.md`]]);
    },
  );

  it.each([[{ folder: "/tmp" }], [null]])("episodes.list refuses %j with the schema error and makes no settings read or file call", async (input) => {
    const h = handlers();
    expect([await refusal(() => h.list(input)), h.calls]).toEqual(["ZodError", []]);
  });

  it("a well-shaped read reaches the settings and the files (control for the counting stand-ins)", async () => {
    await plant(episode(A, "s-1", "2026-12-01T10:00:00.000Z"));
    const h = handlers();
    await h.read({ id: A });
    expect([h.calls[0], h.calls.some((call) => call.startsWith("store."))]).toEqual(["settings.read", true]);
  });
});

describe("EPI-7: the list", () => {
  it("episodes.list answers newest first with id, title, date, kind, task type and session id only", async () => {
    await plant(
      episode(A, "s-1", "2026-11-30T10:00:00.000Z"),
      episode(B, "s-2", "2026-12-02T10:00:00.000Z", { kind: "task", title: "Pay the invoice", task: "t-0123456789ab", project: "general" }),
      episode(C, "s-1", "2026-12-01T10:00:00.000Z", { title: null }),
    );
    expect(await handlers().list({})).toEqual({
      ok: true,
      learnFromWork: true,
      episodes: [
        { id: B, title: "Pay the invoice", date: "2026-12-02T10:00:00.000Z", kind: "task", taskType: null, sessionId: "s-2" },
        { id: C, title: null, date: "2026-12-01T10:00:00.000Z", kind: "chat", taskType: null, sessionId: "s-1" },
        { id: A, title: "Chat " + A, date: "2026-11-30T10:00:00.000Z", kind: "chat", taskType: null, sessionId: "s-1" },
      ],
      unreadable: 0,
      more: false,
    });
  });

  it("episodes.list counts, never names, a file that does not parse, a name that is not an episode and a folder that is not a month", async () => {
    await plant(episode(A, "s-1", "2026-12-01T10:00:00.000Z"));
    await plantRaw("2026-12", JUNK + ".md", "not an episode\n");
    await plantRaw("2026-12", "notes-private.txt", "x\n");
    await plantRaw("misc-folder", "x.md", "x\n");
    const answer = await handlers().list({});
    const json = JSON.stringify(answer);
    expect([answer.ok && answer.unreadable, answer.ok && answer.episodes.map((row) => row.id), json.includes(A), [JUNK, "notes-private", "misc-folder", "not an episode"].filter((name) => json.includes(name))]).toEqual([
      3,
      [A],
      true,
      [],
    ]);
  });

  it("episodes.list never carries an episode's text: his words and the last reply stay out (control: they are in the file)", async () => {
    const ep = episode(A, "s-1", "2026-12-01T10:00:00.000Z");
    await plant(ep);
    const json = JSON.stringify(await handlers().list({}));
    const file = await fsp.readFile(fileOf(ep), "utf8");
    expect([file.includes(WORDS), file.includes(REPLY), json.includes(WORDS), json.includes(REPLY)]).toEqual([true, true, false, false]);
  });

  it("episodes.list hands on none of a parser answer's extra fields or text (T-0190 S3)", async () => {
    await plant(episode(A, "s-1", "2026-12-01T10:00:00.000Z"));
    let parsed = 0;
    const planted: EpisodeFileParser = (text) => {
      const result = parseEpisodeFile(text);
      parsed += 1;
      return result.ok ? { ok: true, episode: { ...result.episode, words: ["PLANTED-TEXT"], last_reply: "PLANTED-TEXT", planted: "PLANTED-FIELD" } as Episode } : result;
    };
    const answer = await handlers({ parseFile: planted }).list({});
    const json = JSON.stringify(answer);
    expect([parsed > 0, json.includes("PLANTED"), answer.ok && answer.episodes.map((row) => Object.keys(row).sort())]).toEqual([
      true,
      false,
      [["date", "id", "kind", "sessionId", "taskType", "title"]],
    ]);
  });

  it("the adapter answers exactly the named metadata of a parser answer carrying more, and null for a file that does not parse", () => {
    const ep = episode(A, "s-1", "2026-12-01T10:00:00.000Z");
    const planted: EpisodeFileParser = () => ({ ok: true, episode: { ...ep, planted: "PLANTED-FIELD" } as Episode });
    expect([episodeListMeta(planted)("any text"), episodeListMeta()("not an episode")]).toEqual([
      { id: A, sessionId: "s-1", started: "2026-12-01T10:00:00.000Z", title: "Chat " + A, kind: "chat", taskType: null },
      null,
    ]);
  });

  // T-0218 replaces T-0202's row "episodes.list leaves out a history episode": the EPI-3 note (2026-12-13, T-0202)
  // left them out only "until T-0214 shows them", and T-0218 shows them. Same fixture, the expectation turned.
  it("T-0218: episodes.list shows a history episode with no chat beside a chat's episode, which is unchanged (EPI-7, TTY-6)", async () => {
    await plant(episode(A, "s-1", "2026-12-01T10:00:00.000Z"), episode(B, null, "2026-12-02T10:00:00.000Z", { kind: "history", turns: [], steps: [], last_reply: null }));
    expect(await handlers().list({})).toEqual({
      ok: true,
      learnFromWork: true,
      episodes: [
        { id: B, title: "Chat " + B, date: "2026-12-02T10:00:00.000Z", kind: "history", taskType: null, sessionId: null },
        { id: A, title: "Chat " + A, date: "2026-12-01T10:00:00.000Z", kind: "chat", taskType: null, sessionId: "s-1" },
      ],
      unreadable: 0,
      more: false,
    });
  });

  it("T-0202: episodes.list shows no task type for a tagged episode until a later ticket names its page (plan ruling)", async () => {
    await plant(episode(A, "s-1", "2026-12-01T10:00:00.000Z", { task_type: "paying-invoices", status: "closed", summary: "S", outcome: "O" }));
    const answer = await handlers().list({});
    expect(answer.ok && answer.episodes.map((row) => [row.id, row.taskType])).toEqual([[A, null]]);
  });

  it("T-0202: episodes.forget never deletes a history episode", async () => {
    const history = episode(B, null, "2026-12-02T10:00:00.000Z", { kind: "history", turns: [], steps: [], last_reply: null });
    await plant(episode(A, "s-1", "2026-12-01T10:00:00.000Z"), history);
    await fsp.mkdir(path.join(zaki, "state"), { recursive: true });
    const answer = await handlers().forget({ sessionId: "s-1" });
    expect([answer, await fsp.readFile(fileOf(history), "utf8")]).toEqual([{ ok: true, deleted: 1, notDeleted: 0 }, renderEpisode(history)]);
  });

  it("episodes.list says Learn from my work is off when the setting is off", async () => {
    const answer = await handlers({ settings: { learnFromWork: false } }).list({});
    expect(answer).toEqual({ ok: true, learnFromWork: false, episodes: [], unreadable: 0, more: false });
  });

  it("episodes.list answers settings-invalid with Learn from my work off, and touches no file, when the settings cannot be read", async () => {
    await plant(episode(A, "s-1", "2026-12-01T10:00:00.000Z"));
    const h = handlers({ settingsInvalid: true });
    const answer = await h.list({});
    expect([answer, h.calls.filter((call) => call.startsWith("store.") || call.startsWith("state."))]).toEqual([{ ok: false, reason: "settings-invalid", learnFromWork: false }, []]);
  });

  it("episodes.list keeps the newest EPISODES_LIST_CAP episodes and says there are more", async () => {
    const all: Episode[] = [];
    for (let index = 0; index <= EPISODES_LIST_CAP; index++) {
      all.push(episode("e-" + index.toString(16).padStart(12, "0"), "s-1", new Date(Date.UTC(2026, 11, 1) + index * 60_000).toISOString()));
    }
    await plant(...all);
    const answer = await handlers().list({});
    const ids = answer.ok ? answer.episodes.map((row) => row.id) : [];
    expect([ids.length, ids[0], ids.includes(all[0].id), answer.ok && answer.more]).toEqual([EPISODES_LIST_CAP, all[EPISODES_LIST_CAP].id, false, true]);
  });
});

describe("EPI-7: read", () => {
  it("episodes.read answers an episode's text from any month", async () => {
    const ep = episode(A, "s-1", "2026-11-30T10:00:00.000Z");
    await plant(ep, episode(B, "s-2", "2026-12-02T10:00:00.000Z"));
    expect(await handlers().read({ id: A })).toEqual({ ok: true, text: renderEpisode(ep) });
  });

  it("episodes.read answers not-found for an id with no file, and for a file that does not parse, without its content", async () => {
    await plant(episode(A, "s-1", "2026-12-01T10:00:00.000Z"));
    await plantRaw("2026-12", JUNK + ".md", "JUNK-CONTENT\n");
    const h = handlers();
    expect([await h.read({ id: B }), await h.read({ id: JUNK })]).toEqual([
      { ok: false, reason: "not-found" },
      { ok: false, reason: "not-found" },
    ]);
  });
});

describe("EPI-7: read, the file changing under it", () => {
  it("episodes.read answers not-found when the file no longer parses at the second read", async () => {
    await plant(episode(A, "s-1", "2026-12-01T10:00:00.000Z"));
    await plantRaw("2026-11", JUNK + ".md", "JUNK-CONTENT\n");
    const junk = path.join(zaki, "episodes", "2026-11", JUNK + ".md");
    let opensOfA = 0;
    // The list's read of A sees the episode; the read's own read sees a file swapped for one that does not parse.
    const swapped: EpisodeStoreDeps = {
      ...nodeEpisodeStoreDeps,
      open: (file, flags) => (file.endsWith(A + ".md") && ++opensOfA === 2 ? nodeEpisodeStoreDeps.open(junk, flags) : nodeEpisodeStoreDeps.open(file, flags)),
    };
    const answer = await handlers({ store: swapped }).read({ id: A });
    expect([answer, opensOfA, JSON.stringify(answer).includes("JUNK")]).toEqual([{ ok: false, reason: "not-found" }, 2, false]);
  });
});

describe("EPI-7: an episodes folder the store refuses (POSIX only: a link)", () => {
  it("episodes.list answers unreadable, and Forget still forgets the chat and answers unreadable", async () => {
    if (process.platform === "win32") return;
    const elsewhere = path.join(tmp, "elsewhere");
    await fsp.mkdir(path.join(elsewhere, "2026-12"), { recursive: true });
    await fsp.writeFile(path.join(elsewhere, "2026-12", A + ".md"), renderEpisode(episode(A, "s-1", "2026-12-01T10:00:00.000Z")));
    await fsp.symlink(elsewhere, path.join(zaki, "episodes"));
    const list = await handlers().list({});
    const forget = await handlers().forget({ sessionId: "s-1" });
    expect([list, forget, await readForgotten(), await exists(path.join(elsewhere, "2026-12", A + ".md"))]).toEqual([
      { ok: false, reason: "unreadable", learnFromWork: true },
      { ok: false, reason: "unreadable" },
      { schema: 1, sessions: ["s-1"] },
      true,
    ]);
  });
});

describe("EPI-7: forget acts on the chat", () => {
  const a1 = () => episode(A, "s-1", "2026-11-30T10:00:00.000Z");
  const a2 = () => episode(C, "s-1", "2026-12-01T10:00:00.000Z");
  const b1 = () => episode(B, "s-2", "2026-12-02T10:00:00.000Z");

  it("episodes.forget deletes every episode of chat A and none of chat B's, and lists A as forgotten", async () => {
    await plant(a1(), a2(), b1());
    const before = await fsp.readFile(fileOf(b1()), "utf8");
    const answer = await handlers().forget({ sessionId: "s-1" });
    expect([answer, await episodeFiles(), await fsp.readFile(fileOf(b1()), "utf8"), await readForgotten(), await isSessionForgotten(zaki, "s-1"), await isSessionForgotten(zaki, "s-2")]).toEqual([
      { ok: true, deleted: 2, notDeleted: 0 },
      [`2026-12/${B}.md`],
      before,
      { schema: 1, sessions: ["s-1"] },
      true,
      false,
    ]);
  });

  it("a turn of chat A after Forget writes nothing, and a turn of chat B still writes (control)", async () => {
    await plant(a1(), b1());
    await handlers().forget({ sessionId: "s-1" });
    const later = episode(D, "s-1", "2026-12-03T10:00:00.000Z");
    const ofB = episode(D, "s-2", "2026-12-03T10:00:00.000Z");
    const refused = await writeEpisode(zaki, { month: "2026-12", id: D }, renderEpisode(later), nodeEpisodeStoreDeps, unlessForgotten(zaki, "s-1"));
    const refusedFiles = await episodeFiles();
    const written = await writeEpisode(zaki, { month: "2026-12", id: D }, renderEpisode(ofB), nodeEpisodeStoreDeps, unlessForgotten(zaki, "s-2"));
    expect([refused, refusedFiles, written]).toEqual([{ ok: false, reason: "refused" }, [`2026-12/${B}.md`], { ok: true }]);
  });

  it("with one delete failing, chat A is still forgotten, its leftover stays listed, and a second Forget deletes the rest", async () => {
    await plant(a1(), a2(), b1());
    const failing: EpisodeStoreDeps = {
      ...nodeEpisodeStoreDeps,
      fs: { ...nodeEpisodeStoreDeps.fs, unlink: async (file) => (file.includes(C) ? Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" })) : nodeEpisodeStoreDeps.fs.unlink(file)) },
    };
    const first = await handlers({ store: failing }).forget({ sessionId: "s-1" });
    const forgotten = await isSessionForgotten(zaki, "s-1");
    const listed = await handlers().list({});
    const second = await handlers().forget({ sessionId: "s-1" });
    expect([first, forgotten, listed.ok && listed.episodes.map((row) => row.id), second, await episodeFiles(), await readForgotten()]).toEqual([
      { ok: true, deleted: 1, notDeleted: 1 },
      true,
      [B, C],
      { ok: true, deleted: 1, notDeleted: 0 },
      [`2026-12/${B}.md`],
      { schema: 1, sessions: ["s-1"] },
    ]);
  });

  it("when the forgotten list cannot be written, Forget deletes nothing", async () => {
    await plant(a1(), a2());
    const failing: StoreFs = { ...nodeStoreFs, rename: async () => Promise.reject(Object.assign(new Error("disk full"), { code: "ENOSPC" })) };
    const answer = await handlers({ stateFs: failing }).forget({ sessionId: "s-1" });
    expect([answer, await episodeFiles()]).toEqual([{ ok: false, reason: "unwritable" }, [`2026-11/${A}.md`, `2026-12/${C}.md`]]);
  });

  it("when the forgotten list cannot be read, Forget deletes nothing and leaves the file as it was", async () => {
    await plant(a1());
    await fsp.mkdir(path.join(zaki, "state"));
    await fsp.writeFile(forgottenFile(), "{ not json");
    const answer = await handlers().forget({ sessionId: "s-1" });
    expect([answer, await episodeFiles(), await fsp.readFile(forgottenFile(), "utf8")]).toEqual([{ ok: false, reason: "forget-list-unreadable" }, [`2026-11/${A}.md`], "{ not json"]);
  });

  it("when the forgotten list is full, Forget deletes nothing", async () => {
    await plant(a1());
    await fsp.mkdir(path.join(zaki, "state"));
    const full = { schema: 1, sessions: Array.from({ length: MAX_FORGOTTEN_SESSIONS }, (_, index) => "x-" + index) };
    await fsp.writeFile(forgottenFile(), JSON.stringify(full));
    const answer = await handlers().forget({ sessionId: "s-1" });
    expect([answer, await episodeFiles(), (await readForgotten()).sessions.length]).toEqual([{ ok: false, reason: "forget-list-full" }, [`2026-11/${A}.md`], MAX_FORGOTTEN_SESSIONS]);
  });

  it("a chat already forgotten is not written to the list again, and its episodes are still deleted", async () => {
    await plant(a1());
    await fsp.mkdir(path.join(zaki, "state"));
    const text = JSON.stringify({ schema: 1, sessions: ["s-0", "s-1"] });
    await fsp.writeFile(forgottenFile(), text);
    const answer = await handlers().forget({ sessionId: "s-1" });
    expect([answer, await episodeFiles(), await fsp.readFile(forgottenFile(), "utf8")]).toEqual([{ ok: true, deleted: 1, notDeleted: 0 }, [], text]);
  });

  it("episodes.forget answers settings-invalid and touches no file when the settings cannot be read", async () => {
    await plant(a1());
    const h = handlers({ settingsInvalid: true });
    const answer = await h.forget({ sessionId: "s-1" });
    expect([answer, h.calls.filter((call) => call.startsWith("store.") || call.startsWith("state.")), await episodeFiles()]).toEqual([
      { ok: false, reason: "settings-invalid" },
      [],
      [`2026-11/${A}.md`],
    ]);
  });
});

/** A store whose `op` waits at a gate for files of `id`, reporting when it got there. */
function gatedStore(op: "rename" | "readdir", match: (file: string) => boolean) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let reached!: () => void;
  const atGate = new Promise<void>((resolve) => (reached = resolve));
  const base = nodeEpisodeStoreDeps;
  const fs = { ...base.fs } as StoreFs;
  if (op === "rename") {
    fs.rename = async (from, to) => {
      if (match(to)) {
        reached();
        await gate;
      }
      return base.fs.rename(from, to);
    };
  } else {
    fs.readdir = async (dir) => {
      if (match(dir)) {
        reached();
        await gate;
      }
      return base.fs.readdir(dir);
    };
  }
  const bounded = Promise.race([atGate.then(() => true), new Promise<false>((resolve) => setTimeout(() => resolve(false), 2000))]);
  return { deps: { ...base, fs } as EpisodeStoreDeps, release, reached: bounded };
}

describe("EPI-7: a turn arriving while the chat is being forgotten", () => {
  it("a write of chat A already under way when Forget starts is deleted by that Forget", async () => {
    await plant(episode(B, "s-2", "2026-12-02T10:00:00.000Z"));
    const held = gatedStore("rename", (file) => file.endsWith(A + ".md"));
    const write = writeEpisode(zaki, { month: "2026-12", id: A }, renderEpisode(episode(A, "s-1", "2026-12-03T10:00:00.000Z")), held.deps, unlessForgotten(zaki, "s-1"));
    const reached = await held.reached;
    const forget = handlers().forget({ sessionId: "s-1" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    held.release();
    expect([reached, await write, await forget, await episodeFiles()]).toEqual([true, { ok: true }, { ok: true, deleted: 1, notDeleted: 0 }, [`2026-12/${B}.md`]]);
  });

  it("a write of chat A arriving while Forget is deleting is refused once it runs", async () => {
    await plant(episode(B, "s-2", "2026-12-02T10:00:00.000Z"));
    const held = gatedStore("readdir", (dir) => dir.endsWith(path.join("episodes", "2026-12")));
    const forget = handlers({ store: held.deps }).forget({ sessionId: "s-1" });
    const reached = await held.reached;
    const write = writeEpisode(zaki, { month: "2026-12", id: A }, renderEpisode(episode(A, "s-1", "2026-12-03T10:00:00.000Z")), nodeEpisodeStoreDeps, unlessForgotten(zaki, "s-1"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    held.release();
    expect([reached, await forget, await write, await episodeFiles()]).toEqual([true, { ok: true, deleted: 0, notDeleted: 0 }, { ok: false, reason: "refused" }, [`2026-12/${B}.md`]]);
  });
});

// BT-5g/T-0218 (EPI-7, TTY-6): Remove deletes one history episode, by id, through the store's delete; a chat's
// episode is refused (Forget acts on chats) and stays byte for byte.
describe("EPI-7: remove acts on one history episode (T-0218)", () => {
  const history = () => episode(B, null, "2026-12-02T10:00:00.000Z", { kind: "history", turns: [], steps: [], last_reply: null });
  const otherHistory = () => episode(D, null, "2026-12-03T10:00:00.000Z", { kind: "history", turns: [], steps: [], last_reply: null });
  const chat = () => episode(A, "s-1", "2026-12-01T10:00:00.000Z");
  const task = () => episode(C, "s-2", "2026-11-30T10:00:00.000Z", { kind: "task", task: "t-0123456789ab", project: "general" });

  it("episodes.remove deletes the named history episode only, and the chat's, the task's and the other history episode stay as they were", async () => {
    await plant(chat(), history(), otherHistory(), task());
    const kept = await Promise.all([chat(), otherHistory(), task()].map((ep) => fsp.readFile(fileOf(ep), "utf8")));
    const answer = await handlers().remove({ id: B });
    expect([answer, await episodeFiles(), await Promise.all([chat(), otherHistory(), task()].map((ep) => fsp.readFile(fileOf(ep), "utf8")))]).toEqual([
      { ok: true },
      [`2026-11/${C}.md`, `2026-12/${A}.md`, `2026-12/${D}.md`],
      kept,
    ]);
  });

  it.each([
    ["a chat's", chat, A],
    ["a task's", task, C],
  ])("episodes.remove refuses %s episode with not-history and deletes nothing", async (_label, make, id) => {
    await plant(make(), history());
    const before = await fsp.readFile(fileOf(make()), "utf8");
    const answer = await handlers().remove({ id });
    expect([answer, await fsp.readFile(fileOf(make()), "utf8"), (await episodeFiles()).length]).toEqual([{ ok: false, reason: "not-history" }, before, 2]);
  });

  it("episodes.remove answers not-found for an id with no episode, and deletes nothing", async () => {
    await plant(chat(), history());
    const answer = await handlers().remove({ id: D });
    expect([answer, await episodeFiles()]).toEqual([{ ok: false, reason: "not-found" }, [`2026-12/${A}.md`, `2026-12/${B}.md`]]);
  });

  it("episodes.remove answers not-found for a file under that id that does not parse, and leaves it", async () => {
    await plantRaw("2026-12", B + ".md", "not an episode\n");
    const answer = await handlers().remove({ id: B });
    expect([answer, await episodeFiles()]).toEqual([{ ok: false, reason: "not-found" }, [`2026-12/${B}.md`]]);
  });

  it("episodes.remove answers not-found when the file is gone by the time the store deletes it (another remove got there first)", async () => {
    await plant(history());
    let seen = 0;
    const racing: EpisodeStoreDeps = {
      ...nodeEpisodeStoreDeps,
      check: {
        ...nodeEpisodeStoreDeps.check,
        // The list's read checks the file first; before the delete's own check, the file is removed from under it.
        lstat: async (file) => {
          if (file === fileOf(history()) && ++seen === 2) await fsp.unlink(file);
          return nodeEpisodeStoreDeps.check.lstat(file);
        },
      },
    };
    const answer = await handlers({ store: racing }).remove({ id: B });
    expect([answer, seen, await episodeFiles()]).toEqual([{ ok: false, reason: "not-found" }, 2, []]);
  });

  it("episodes.remove answers unwritable when the store cannot delete the file, and the file stays", async () => {
    await plant(history());
    const failing: EpisodeStoreDeps = { ...nodeEpisodeStoreDeps, fs: { ...nodeEpisodeStoreDeps.fs, unlink: async () => Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" })) } };
    const answer = await handlers({ store: failing }).remove({ id: B });
    expect([answer, await episodeFiles()]).toEqual([{ ok: false, reason: "unwritable" }, [`2026-12/${B}.md`]]);
  });

  it("episodes.remove answers settings-invalid and touches no file when the settings cannot be read", async () => {
    await plant(history());
    const h = handlers({ settingsInvalid: true });
    const answer = await h.remove({ id: B });
    expect([answer, h.calls.filter((call) => call.startsWith("store.") || call.startsWith("state.")), await episodeFiles()]).toEqual([{ ok: false, reason: "settings-invalid" }, [], [`2026-12/${B}.md`]]);
  });

  it("episodes.remove still removes when Learn from my work is off, and never touches the forgotten-chats file", async () => {
    await plant(history());
    const answer = await handlers({ settings: { learnFromWork: false } }).remove({ id: B });
    expect([answer, await episodeFiles(), await exists(forgottenFile())]).toEqual([{ ok: true }, [], false]);
  });

  it("the episode list answers unreadable for remove when the episodes folder is a link (POSIX only)", async () => {
    if (process.platform === "win32") return;
    const elsewhere = path.join(tmp, "elsewhere");
    await fsp.mkdir(path.join(elsewhere, "2026-12"), { recursive: true });
    await fsp.writeFile(path.join(elsewhere, "2026-12", B + ".md"), renderEpisode(history()));
    await fsp.symlink(elsewhere, path.join(zaki, "episodes"));
    const answer = await handlers().remove({ id: B });
    expect([answer, await exists(path.join(elsewhere, "2026-12", B + ".md"))]).toEqual([{ ok: false, reason: "unreadable" }, true]);
  });
});
