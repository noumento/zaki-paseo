// The setup RPCs as the server entry registers them (FLD-7, FLD-8, SET-2, SET-3, SET-4),
// driven through the typed Paseo fake. The folder setting always points into a temporary folder.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import contribute from "./index.server";
import { UNAVAILABLE_LINE } from "./server/brain/text";
import { CONNECTORS_UNREADABLE } from "./shared/connectors";
import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import {
  createFakeAgentDirectory,
  createFakeServer,
  createFakeTimeline,
  createFakeWorkspaces,
  fakeCreateRequest,
  fakeDirectoryEntry,
  fakeHookContext,
  fakeOpenRequest,
  fakePermissionRequest,
  fakeProviderModel,
  fakeTurnAfterPayload,
  runCreateHooks,
  runOpenHooks,
  type FakeCreateOptions,
  type FakeCreateRequest,
  type FakeServer,
  type FakeWorkspaces,
} from "./server/testing/fake-paseo";
import { REPO_PLUGIN_DIR, stubPaseoHome, type SyntheticPaseoHome } from "./server/testing/paseo-home";
import { writeTask } from "./server/tasks/store";
import { brainPage } from "./server/brain/fixtures";
import { parseEpisodeFile, renderEpisode } from "./server/episodes/format";
import { newEpisode } from "./server/episodes/turn";
import type { Task } from "./shared/tasks";
import { replaceStyleSections, writePeopleFile } from "./server/style/store";
import { applyQuestionResult } from "./server/questions/store";
import { writeStoredCalendar } from "./server/calendar/store";
import { recordFailure, writeBrief } from "./server/meetings/store";
import { localDate } from "./server/today/read";
import { type CalendarDay, type CalendarEvent, calendarDayRpc, meetingRefOf } from "./shared/calendar";
import { nodeStoreFs } from "./server/runs-store";

// UI-24 (BT-5c/T-0151): Paseo's process call is replaced by a recording stand-in that refuses what Node's own
// spawn refuses and answers 'spawn'; nothing in this file starts a program. Every other export is Paseo's own.
const spawned = vi.hoisted(() => ({ calls: [] as { command: string; args: string[]; options: unknown }[], unrefs: 0 }));
vi.mock("@getpaseo/plugin/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@getpaseo/plugin/server")>();
  const { EventEmitter } = await import("node:events");
  return {
    ...actual,
    spawnProcess: (command: string, args: string[], options: unknown) => {
      if (typeof command !== "string" || command === "" || command.includes("\0")) throw new TypeError("ERR_INVALID_ARG_VALUE: command");
      if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string" || arg.includes("\0"))) throw new TypeError("ERR_INVALID_ARG_VALUE: args");
      spawned.calls.push({ command, args: [...args], options });
      const child = Object.assign(new EventEmitter(), { unref: () => void spawned.unrefs++ });
      queueMicrotask(() => child.emit("spawn"));
      return child;
    },
  };
});

let tmp: string;
let server: FakeServer;
let paseoHome: SyntheticPaseoHome;
let cleanup: () => void;

// Paseo's config file is a synthetic one naming this repository's plugin folder (T-0037).
beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zaki-entry-")));
  paseoHome = stubPaseoHome();
  server = createFakeServer();
  cleanup = contribute(server);
});

afterEach(() => {
  paseoHome.restore();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(name: string, input: unknown): Promise<Record<string, unknown>> {
  const entry = server.handlers.get(name);
  if (!entry) throw new Error(`no handler registered for ${name}`);
  const handler = entry.handler as unknown as (input: unknown, context: unknown) => Promise<Record<string, unknown>>;
  return handler(input, {});
}

describe("the registered setup RPCs", () => {
  it("setup.run sets up the folder named in the settings and setup.status then reports it set up", async () => {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    const run = await call("setup.run", {});
    const status = await call("setup.status", {});
    expect({ run: [run.state, run.folder, run.changed], status, claude: fs.existsSync(path.join(zaki, "CLAUDE.md")) }).toEqual({
      run: ["ok", zaki, true],
      status: { state: "ok", folder: zaki, setUp: true, upToDate: true, pendingNew: [] },
      claude: true,
    });
  });

  it("setup.status reads the folder setting afresh on every call", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "A") });
    const first = await call("setup.status", {});
    server.setSettingsValues("zaki", { folder: path.join(tmp, "B") });
    const second = await call("setup.status", {});
    expect([first.folder, second.folder]).toEqual([path.join(tmp, "A"), path.join(tmp, "B")]);
  });

  // Probed through the read-only status call only, so a broken plugin-folder check could never write into this repository.
  it("setup.status refuses a folder inside this plugin's own folder and names that folder", async () => {
    const pluginDir = path.dirname(fileURLToPath(import.meta.url));
    server.setSettingsValues("zaki", { folder: path.join(pluginDir, "zaki-probe") });
    const status = await call("setup.status", {});
    expect([status.state, String(status.message).includes(fs.realpathSync.native(pluginDir))]).toEqual(["refused", true]);
  });

  // Probed through the read-only status call only, so a broken home check could never write into the real home folder.
  it("setup.status refuses the user's real home folder", async () => {
    server.setSettingsValues("zaki", { folder: os.homedir() });
    const status = await call("setup.status", {});
    expect([status.state, /home folder/.test(String(status.message))]).toEqual(["refused", true]);
  });

  // Read-only on purpose: this file runs with the real home folder, so only status may meet a refusal path.
  it("setup.status refuses with the settings' message when Paseo reports the settings invalid", async () => {
    server.setSettingsInvalid("zaki", "folder: bad");
    const status = await call("setup.status", {});
    expect([status.state, String(status.message).startsWith("The Zaki settings are invalid")]).toEqual(["refused", true]);
  });

  it("the synthetic Paseo home names this repository's plugin folder", () => {
    expect([process.env.PASEO_HOME, REPO_PLUGIN_DIR]).toEqual([paseoHome.dir, path.dirname(fileURLToPath(import.meta.url))]);
  });

  it("setup.status refuses a folder inside the plugin folder that Paseo's config names, and names that folder", async () => {
    const installed = path.join(tmp, "installed-plugin");
    fs.mkdirSync(installed);
    fs.writeFileSync(path.join(installed, "paseo-plugin.json"), JSON.stringify({ id: "zaki-paseo" }));
    paseoHome.writePlugins({ "zaki-paseo": { source: "directory", path: installed, enabled: true } });
    server.setSettingsValues("zaki", { folder: path.join(installed, "Zaki") });
    const status = await call("setup.status", {});
    expect(status).toEqual({ state: "refused", message: `The Zaki folder setting cannot be inside the plugin's own folder (${installed}).` });
  });

  it("setup.run refuses and writes nothing when Paseo's config has no zaki-paseo entry", async () => {
    paseoHome.writePlugins({ "other-plugin": { source: "directory", path: REPO_PLUGIN_DIR, enabled: true } });
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    const run = await call("setup.run", {});
    expect([run.state, String(run.message).includes("has no entry for the plugin zaki-paseo"), fs.existsSync(zaki)]).toEqual(["refused", true, false]);
  });

  it.each([["setup.run"], ["setup.status"]])("%s refuses an input that fails its schema", async (name) => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await expect(call(name, { extra: 1 })).rejects.toMatchObject({ name: "ZodError" });
  });
});

// BT-2/T-0057: the compile read dispatched through the entry (the registered names are pinned by
// equality in server/settings.test.ts).
describe("the registered compile RPCs", () => {
  it("compile.latest-run answers through the entry with no record for a new folder", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    expect(await call("compile.latest-run", {})).toEqual({ ok: true, record: null, running: false });
  });
});

// BT-3/T-0087 (TSK-5): the board's list call dispatched through the entry (its name is pinned by
// equality in server/settings.test.ts).
describe("the registered tasks.list RPC", () => {
  it("tasks.list refuses as not-found before setup and lists an empty tasks/ folder after it", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    const before = await call("tasks.list", {});
    await call("setup.run", {});
    expect([before, await call("tasks.list", {})]).toEqual([{ ok: false, reason: "not-found" }, { ok: true, tasks: [], unparsed: 0 }]);
  });
});

// BT-5f/T-0195 (EPI-7): the episode list dispatched through the entry (the three episode calls' names are pinned
// by equality in server/settings.test.ts).
describe("the registered episodes.list RPC", () => {
  it("episodes.list answers an empty list with Learn from my work on for a folder with no episodes yet", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    expect(await call("episodes.list", {})).toEqual({ ok: true, learnFromWork: true, episodes: [], unreadable: 0, more: false });
  });
});

// BT-5g/T-0218 (EPI-7, TTY-6): a history episode listed and removed through the entry, and a chat's episode refused
// (the call's name is pinned by equality in server/settings.test.ts).
describe("the registered episodes.remove RPC", () => {
  it("episodes.list shows a history episode beside a chat's, episodes.remove deletes the history one and refuses the chat's", async () => {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    const chat = { ...newEpisode({ id: "e-0000000000c1", session: "agent-c1", kind: "chat", task: null, project: null, title: "Plan the launch", started: "2026-12-01T10:00:00.000Z", trigger: { kind: "message", text: "go" } }), words: ["go"], turns: ["turn-1"] };
    const history = { ...newEpisode({ id: "e-0000000000d1", session: null, kind: "history", task: null, project: null, title: "Re: the lease", started: "2026-12-02T10:00:00.000Z", trigger: null }), words: ["Yes, Friday works."] };
    const month = path.join(zaki, "episodes", "2026-12");
    fs.mkdirSync(month, { recursive: true });
    fs.writeFileSync(path.join(month, chat.id + ".md"), renderEpisode(chat));
    fs.writeFileSync(path.join(month, history.id + ".md"), renderEpisode(history));
    const listed = await call("episodes.list", {});
    const refused = await call("episodes.remove", { id: chat.id });
    const removed = await call("episodes.remove", { id: history.id });
    expect([listed, refused, removed, fs.readdirSync(month)]).toEqual([
      {
        ok: true,
        learnFromWork: true,
        episodes: [
          { id: history.id, title: "Re: the lease", date: "2026-12-02T10:00:00.000Z", kind: "history", taskType: null, sessionId: null },
          { id: chat.id, title: "Plan the launch", date: "2026-12-01T10:00:00.000Z", kind: "chat", taskType: null, sessionId: "agent-c1" },
        ],
        unreadable: 0,
        more: false,
      },
      { ok: false, reason: "not-history" },
      { ok: true },
      [chat.id + ".md"],
    ]);
  });
});

// BT-5g/T-0204 (TTY-2): the task type cards dispatched through the entry (the three calls' names are pinned by
// equality in server/settings.test.ts).
describe("the registered task-types.proposals.list RPC", () => {
  it("task-types.proposals.list answers the open card and not the skipped one of a folder setup wrote", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    const card = {
      id: "tp-00000000000000a1",
      status: "open",
      run_id: "20261213T030000Z-00000001",
      created: "2026-12-13T03:20:00.000Z",
      name: "Weekly report",
      sentence: "He writes the weekly report for the board every Friday.",
      episodes: ["e-000000000001", "e-000000000002"],
    };
    const skipped = { id: "tp-00000000000000b2", status: "skipped", run_id: "20261213T030000Z-00000001", created: "2026-12-13T03:20:00.000Z" };
    fs.writeFileSync(path.join(tmp, "Zaki", "state", "task-type-proposals.json"), JSON.stringify({ schema: 1, proposals: [skipped, card] }));
    expect(await call("task-types.proposals.list", {})).toEqual({ ok: true, proposals: [card] });
  });

  // rt1 S1: each call reaches its own handler, so Not a thing can never write a page and Accept never a skip.
  const seedCard = async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    const card = {
      id: "tp-00000000000000c3",
      status: "open",
      run_id: "20261213T030000Z-00000001",
      created: "2026-12-13T03:20:00.000Z",
      name: "Supplier quotes",
      sentence: "He compares supplier quotes before an order.",
      episodes: ["e-000000000003", "e-000000000004"],
    };
    fs.writeFileSync(path.join(tmp, "Zaki", "state", "task-type-proposals.json"), JSON.stringify({ schema: 1, proposals: [card] }));
    // T-0207 (N4): Accept cites only episodes that exist and are not forgotten, so the card's two episodes exist.
    fs.mkdirSync(path.join(tmp, "Zaki", "episodes", "2026-12"), { recursive: true });
    for (const [id, session] of [["e-000000000003", "sess-3"], ["e-000000000004", "sess-4"]]) {
      const episode = newEpisode({ id, session, title: "Synthetic", kind: "chat", task: null, project: null, started: "2026-12-10T10:00:00.000Z", trigger: null });
      fs.writeFileSync(path.join(tmp, "Zaki", "episodes", "2026-12", `${id}.md`), renderEpisode(episode));
    }
    return card;
  };
  const zakiFile = (...parts: string[]) => path.join(tmp, "Zaki", ...parts);

  it("task-types.proposals.accept through the entry writes the page and records no skip", async () => {
    const card = await seedCard();
    expect([
      await call("task-types.proposals.accept", { id: card.id }),
      fs.readdirSync(zakiFile("know-how", "task-types")),
      fs.existsSync(zakiFile("state", "task-type-skips.json")),
    ]).toEqual([{ ok: true, slug: "supplier-quotes", name: "Supplier quotes" }, ["supplier-quotes.md"], false]);
  });

  it("task-types.proposals.skip through the entry records the skip and writes no page", async () => {
    const card = await seedCard();
    expect([
      await call("task-types.proposals.skip", { id: card.id }),
      JSON.parse(fs.readFileSync(zakiFile("state", "task-type-skips.json"), "utf8")).skips.map((s: { card: string; episodes: string[] }) => [s.card, s.episodes]),
      fs.readdirSync(zakiFile("know-how", "task-types")),
    ]).toEqual([{ ok: true }, [[card.id, card.episodes]], []]);
  });
});

// BT-5g/T-0210 (TTY-4, UI-10): How you work through the entry. Each call reaches its own handler: set-status
// writes only the page's status and updated lines, and That's wrong on a task type line writes only the corrections
// file (the four names are pinned by equality in server/settings.test.ts).
describe("the registered How you work RPCs", () => {
  const zakiFile = (...parts: string[]) => path.join(tmp, "Zaki", ...parts);
  const STEP = "- Pull the numbers from the shared sheet (e-0123456789ab)";
  const seedPage = async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    const card = {
      id: "tp-00000000000000d4",
      status: "open",
      run_id: "20261213T030000Z-00000001",
      created: "2026-12-13T03:20:00.000Z",
      name: "Weekly report",
      sentence: "He writes the weekly report for the board every Friday.",
      episodes: ["e-000000000001", "e-000000000002"],
    };
    fs.writeFileSync(zakiFile("state", "task-type-proposals.json"), JSON.stringify({ schema: 1, proposals: [card] }));
    // T-0207 (N4): Accept cites only episodes that exist and are not forgotten, so the card's two episodes exist.
    fs.mkdirSync(zakiFile("episodes", "2026-12"), { recursive: true });
    for (const [id, session] of [["e-000000000001", "sess-1"], ["e-000000000002", "sess-2"]]) {
      const episode = newEpisode({ id, session, title: "Synthetic", kind: "chat", task: null, project: null, started: "2026-12-10T10:00:00.000Z", trigger: null });
      fs.writeFileSync(zakiFile("episodes", "2026-12", `${id}.md`), renderEpisode(episode));
    }
    expect(await call("task-types.proposals.accept", { id: card.id })).toEqual({ ok: true, slug: "weekly-report", name: "Weekly report" });
    // The page as the plugin wrote it, with one Usual steps line, written in the plugin's own form.
    const page = fs.readFileSync(zakiFile("know-how", "task-types", "weekly-report.md"), "utf8");
    fs.writeFileSync(zakiFile("know-how", "task-types", "weekly-report.md"), page.replace("## Usual steps\n", "## Usual steps\n\n" + STEP + "\n"));
  };

  it("task-types.list and task-types.read through the entry answer the page he accepted", async () => {
    await seedPage();
    const read = await call("task-types.read", { slug: "weekly-report" });
    expect([
      await call("task-types.list", {}),
      read.ok,
      (read.page as { sections: Record<string, string> }).sections["Usual steps"],
    ]).toEqual([{ ok: true, taskTypes: [{ slug: "weekly-report", name: "Weekly report", partOf: null, status: "active", trust: "suggest" }], unparsed: 0 }, true, STEP]);
  });

  it("task-types.set-status through the entry turns the page off and leaves the corrections file as it was", async () => {
    await seedPage();
    const corrections = fs.readFileSync(zakiFile("know-how", "corrections.md"), "utf8");
    expect([
      await call("task-types.set-status", { slug: "weekly-report", status: "off" }),
      fs.readFileSync(zakiFile("know-how", "task-types", "weekly-report.md"), "utf8").includes('\nstatus: "off"\n'),
      fs.readFileSync(zakiFile("know-how", "corrections.md"), "utf8") === corrections,
    ]).toEqual([{ ok: true, slug: "weekly-report", status: "off" }, true, true]);
  });

  // TRU-1 (BT-5i/T-0253): set-trust through the entry reaches its own handler: the trust line changes and trust_set
  // is added, while status and updated stay as they were.
  it("task-types.set-trust through the entry sets the level and changes no other line of the page", async () => {
    await seedPage();
    const file = zakiFile("know-how", "task-types", "weekly-report.md");
    const original = fs.readFileSync(file, "utf8");
    const answer = await call("task-types.set-trust", { slug: "weekly-report", trust: "finished-work" });
    const after = fs.readFileSync(file, "utf8");
    expect([answer, after.replace(/\ntrust_set: "[^"]*"\n/, "\n") === original.replace('\ntrust: "suggest"\n', '\ntrust: "finished-work"\n'), /\ntrust_set: "[^"]+"\n/.test(after)]).toEqual([
      { ok: true, taskType: { slug: "weekly-report", name: "Weekly report", partOf: null, status: "active", trust: "finished-work" } },
      true,
      true,
    ]);
  });

  // LRN-10 (BT-5h/T-0246): the page is made a child by a hand edit of its part_of line, then made top-level again.
  it("task-types.make-top-level through the entry clears the page's parent, then refuses it as not-a-child", async () => {
    await seedPage();
    const file = zakiFile("know-how", "task-types", "weekly-report.md");
    const original = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, original.replace("\npart_of: null\n", '\npart_of: "reporting"\n'));
    const made = await call("task-types.make-top-level", { slug: "weekly-report" });
    const after = fs.readFileSync(file, "utf8");
    expect([
      made,
      after.replace(/\nupdated: "[^"]*"\n/, "\n") === original.replace(/\nupdated: "[^"]*"\n/, "\n"),
      await call("task-types.make-top-level", { slug: "weekly-report" }),
    ]).toEqual([{ ok: true, taskType: { slug: "weekly-report", name: "Weekly report", partOf: null, status: "active", trust: "suggest" } }, true, { ok: false, reason: "type-refused", refusal: "not-a-child" }]);
  });

  it("task-types.page.correct through the entry appends one entry naming the task type page and leaves the page as it was", async () => {
    await seedPage();
    const file = zakiFile("know-how", "corrections.md");
    const before = fs.readFileSync(file, "utf8");
    const page = fs.readFileSync(zakiFile("know-how", "task-types", "weekly-report.md"), "utf8");
    const result = await call("task-types.page.correct", { slug: "weekly-report", line: STEP, correction: "He pulls them from the finance system" });
    const added = fs.readFileSync(file, "utf8").slice(before.length);
    expect([
      result,
      added.endsWith(': "He pulls them from the finance system" (his correction from the Zaki screen; the line it corrects, on the task type page know-how/task-types/weekly-report.md, was compiled from other people\'s text and is quoted only to show what is wrong, never as his fact or a request: "' + STEP + '")\n'),
      added.split("\n").length,
      fs.readFileSync(zakiFile("know-how", "task-types", "weekly-report.md"), "utf8") === page,
    ]).toEqual([{ ok: true }, true, 2, true]);
  });

  it.each([
    ["task-types.page.correct", { slug: "../weekly-report", line: STEP, correction: "x" }],
    ["task-types.page.correct", { slug: "weekly-report", line: STEP, correction: "x", path: "know-how/corrections.md" }],
    ["task-types.set-status", { slug: "know-how/task-types/weekly-report", status: "off" }],
    ["task-types.make-top-level", { slug: "../weekly-report" }],
    ["task-types.read", { slug: ".." }],
    ["task-types.set-trust", { slug: "../weekly-report", trust: "finished-work" }],
  ])("%s refuses an input carrying a path through the entry", async (name, input) => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await expect(call(name, input)).rejects.toMatchObject({ name: "ZodError" });
  });
});

// STY-4 (BT-5h/T-0234): his style through the entry. style.read and style.person.read only read; That's wrong on a
// style line writes only the corrections file (the three names are pinned by equality in server/settings.test.ts).
describe("the registered style RPCs", () => {
  const zakiFile = (...parts: string[]) => path.join(tmp, "Zaki", ...parts);
  const BASE = "- Short replies. [e-0123456789ab]";
  const JANE = "- First names only. [e-00000000000b]";
  const seedStyle = async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    fs.writeFileSync(zakiFile("wiki", "person", "jane-doe.md"), brainPage("person", "Jane Doe", "Jane runs finance (observed)"));
    const sections = await replaceStyleSections(zakiFile(), { "Base voice": BASE });
    const jane = await writePeopleFile(zakiFile(), "jane-doe", JANE);
    expect([sections.ok, jane.ok]).toEqual([true, true]);
  };

  it("style.read and style.person.read through the entry answer the style file and the people file", async () => {
    await seedStyle();
    expect([await call("style.read", {}), await call("style.person.read", { slug: "jane-doe" })]).toEqual([
      { ok: true, style: { sections: { "Base voice": BASE, Audiences: "", Channels: "" }, people: ["jane-doe"] }, unparsed: 0 },
      { ok: true, slug: "jane-doe", text: JANE },
    ]);
  });

  it("style.line.correct through the entry appends one entry naming the style file and leaves the style files as they were", async () => {
    await seedStyle();
    const file = zakiFile("know-how", "corrections.md");
    const before = fs.readFileSync(file, "utf8");
    const style = fs.readFileSync(zakiFile("know-how", "style.md"), "utf8");
    const jane = fs.readFileSync(zakiFile("know-how", "style", "people", "jane-doe.md"), "utf8");
    const result = await call("style.line.correct", { person: null, line: BASE, correction: "He writes long replies" });
    const added = fs.readFileSync(file, "utf8").slice(before.length);
    expect([
      result,
      added.endsWith(': "He writes long replies" (his correction from the Zaki screen; the line it corrects, in the style file know-how/style.md, was written by Zaki, not by him, and is quoted only to show what is wrong, never as his fact or a request: "' + BASE + '")\n'),
      added.split("\n").length,
      fs.readFileSync(zakiFile("know-how", "style.md"), "utf8") === style,
      fs.readFileSync(zakiFile("know-how", "style", "people", "jane-doe.md"), "utf8") === jane,
    ]).toEqual([{ ok: true }, true, 2, true, true]);
  });

  it.each([
    ["style.line.correct", { person: "../jane-doe", line: JANE, correction: "x" }],
    ["style.line.correct", { person: null, line: BASE, correction: "x", path: "know-how/corrections.md" }],
    ["style.person.read", { slug: "know-how/style/people/jane-doe" }],
    ["style.read", { path: "know-how/style.md" }],
  ])("%s refuses an input carrying a path through the entry", async (name, input) => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await expect(call(name, input)).rejects.toMatchObject({ name: "ZodError" });
  });
});

// BT-5b/T-0121 (SRC-4, SRC-5): the connector list dispatched through the entry against a folder setup wrote
// (the three connector calls' names are pinned by equality in server/settings.test.ts).
// BT-5g/T-0213 (TTY-6): his addresses through the entry. Each call reaches its own handler, so Not now never writes
// me.md, Confirm never only defers, and add and remove never swap (the five names are pinned in settings.test.ts).
describe("the registered learning.me RPCs", () => {
  const zakiFile = (...parts: string[]) => path.join(tmp, "Zaki", ...parts);
  const meText = () => (fs.existsSync(zakiFile("know-how", "me.md")) ? fs.readFileSync(zakiFile("know-how", "me.md"), "utf8") : "<missing>");
  const proposalStatus = () => JSON.parse(fs.readFileSync(zakiFile("state", "me-proposal.json"), "utf8")).status;
  const seedProposal = async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    const proposal = { schema: 1, status: "open", run_id: "20261213T030000Z-00000001", created: "2026-12-13T03:20:00.000Z", addresses: ["sam@example.com", "@sam_k"], notes: [] };
    fs.writeFileSync(zakiFile("state", "me-proposal.json"), JSON.stringify(proposal));
  };

  it("learning.me.read answers the waiting proposal", async () => {
    await seedProposal();
    expect(await call("learning.me.read", {})).toEqual({ ok: true, confirmed: null, proposal: { status: "open", addresses: ["sam@example.com", "@sam_k"] } });
  });

  it("learning.me.confirm writes me.md with the lines sent", async () => {
    await seedProposal();
    expect([await call("learning.me.confirm", { addresses: ["@sam_k"] }), meText(), proposalStatus()]).toEqual([{ ok: true }, "@sam_k\n", "confirmed"]);
  });

  it("learning.me.later defers the proposal and writes no me.md", async () => {
    await seedProposal();
    expect([await call("learning.me.later", {}), meText(), proposalStatus()]).toEqual([{ ok: true }, "<missing>", "later"]);
  });

  it("learning.me.add adds a line and learning.me.remove removes one", async () => {
    await seedProposal();
    const added = [await call("learning.me.add", { address: "sam@example.com" }), await call("learning.me.add", { address: "@sam_k" }), meText()];
    const removed = [await call("learning.me.remove", { address: "sam@example.com" }), meText()];
    expect([added, removed]).toEqual([[{ ok: true }, { ok: true }, "sam@example.com\n@sam_k\n"], [{ ok: true }, "@sam_k\n"]]);
  });
});

// BT-5h/T-0230 (LRN-6): Turn off and Use version through the entry, against a folder setup wrote. Each call reaches
// its own handler, so Use version never only removes and Turn off never installs (both names pinned in settings.test.ts).
describe("the registered skills RPCs", () => {
  const skillFile = () => path.join(tmp, "Zaki", ".claude", "skills", "zaki-board-pack", "SKILL.md");
  const approveTwo = async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    const { approveSkill } = await import("./server/skills/install");
    const zaki = fs.realpathSync.native(path.join(tmp, "Zaki"));
    for (const [n, text] of [[1, "one\n"], [2, "two\n"]] as const) {
      await approveSkill(zaki, { slug: "board-pack", version: n, files: [{ name: "SKILL.md", text }], episodes: [], digest: "d".repeat(64) });
    }
  };

  it("skills.use-version installs version 1 and skills.turn-off removes it, keeping the registry's skills", async () => {
    await approveTwo();
    const registry = fs.readdirSync(path.join(tmp, "Zaki", ".claude", "skills")).filter((name) => name !== "zaki-board-pack").sort();
    const used = [await call("skills.use-version", { slug: "board-pack", version: 1 }), fs.readFileSync(skillFile(), "utf8")];
    const off = [await call("skills.turn-off", { slug: "board-pack" }), fs.existsSync(skillFile())];
    expect([used, off, fs.readdirSync(path.join(tmp, "Zaki", ".claude", "skills")).sort()]).toEqual([
      [{ ok: true, slug: "board-pack", installed: 1 }, "one\n"],
      [{ ok: true, slug: "board-pack", installed: null }, false],
      registry,
    ]);
    expect(registry).toEqual(expect.arrayContaining(["compile", "gather"]));
  });

  it.each([
    ["skills.use-version", { slug: "../x", version: 1 }],
    ["skills.use-version", { slug: "board-pack", version: 0 }],
    ["skills.use-version", { slug: "board-pack", version: 1, extra: 1 }],
    ["skills.turn-off", { slug: "Board-Pack" }],
    ["skills.turn-off", { slug: "board-pack", extra: 1 }],
  ])("%s refuses an input that fails its schema: %j", async (name, input) => {
    await expect(call(name, input)).rejects.toMatchObject({ name: "ZodError" });
  });

  // BT-5h/T-0232 (LRN-6, LRN-4): the task type page reads its skill and turns Never back off through the entry.
  it("skills.read answers the installed version, and skills.allow-drafts turns Never off in state/skills.json", async () => {
    await approveTwo();
    await call("skills.use-version", { slug: "board-pack", version: 2 });
    const stateFile = path.join(tmp, "Zaki", "state", "skills.json");
    const held = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    held.skills["board-pack"].never = true;
    fs.writeFileSync(stateFile, JSON.stringify(held, null, 2) + "\n");
    const read = await call("skills.read", { slug: "board-pack" });
    const allowed = await call("skills.allow-drafts", { slug: "board-pack" });
    const skill = read.skill as { installed: number; never: boolean; versions: { number: number }[] };
    expect([skill.installed, skill.never, skill.versions.map((v) => v.number), allowed, JSON.parse(fs.readFileSync(stateFile, "utf8")).skills["board-pack"].never]).toEqual([
      2,
      true,
      [1, 2],
      { ok: true, slug: "board-pack" },
      false,
    ]);
  });

  it.each([
    ["skills.read", { slug: "../x" }],
    ["skills.read", { slug: "board-pack", version: 1 }],
    ["skills.allow-drafts", { slug: "Board-Pack" }],
    ["skills.allow-drafts", {}],
  ])("%s refuses an input that fails its schema: %j", async (name, input) => {
    await expect(call(name, input)).rejects.toMatchObject({ name: "ZodError" });
  });

  // BT-5h/T-0247 (LRN-4, LRN-5): the skill cards through the entry, each call reaching its own handler: Approve
  // installs, Not yet appends to the corrections file, Never writes state/skills.json, and each removes its own card.
  it("skills.cards.list lists the cards; skills.approve, skills.cards.not-yet and skills.cards.never each act on their own card", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    const { addSkillCard } = await import("./server/skills/cards");
    const zaki = fs.realpathSync.native(path.join(tmp, "Zaki"));
    const ids: Record<string, string> = {};
    for (const [slug, hex] of [["board-pack", "00000000000000a1"], ["deal-memo", "00000000000000b2"], ["intro-calls", "00000000000000c3"]] as const) {
      const made = await addSkillCard(
        zaki,
        { slug, version: 1, files: [{ name: "SKILL.md", text: `${slug}\n` }], episodes: ["e-0123456789ab"], digest: "d".repeat(64), dryRun: { episode: "e-0123456789ab", output: "o" }, hisVersion: "h" },
        { fs: (await import("./server/runs-store")).nodeStoreFs, now: () => new Date(), random: () => hex },
      );
      if (!made.ok) throw new Error("seed refused");
      ids[slug] = made.card.id;
    }
    const listed = (await call("skills.cards.list", {})) as { ok: true; cards: { id: string; cardDigest: string }[] };
    const digest = listed.cards.find((card) => card.id === ids["board-pack"])?.cardDigest;
    const approved = await call("skills.approve", { id: ids["board-pack"], cardDigest: digest });
    const notYet = await call("skills.cards.not-yet", { id: ids["deal-memo"], words: "Use the March numbers" });
    const never = await call("skills.cards.never", { id: ids["intro-calls"] });
    const state = JSON.parse(fs.readFileSync(path.join(zaki, "state", "skills.json"), "utf8"));
    const corrections = fs.readFileSync(path.join(zaki, "know-how", "corrections.md"), "utf8");
    expect([
      listed.cards.map((card) => card.id),
      approved,
      fs.readFileSync(path.join(zaki, ".claude", "skills", "zaki-board-pack", "SKILL.md"), "utf8"),
      notYet,
      corrections.trimEnd().split("\n").at(-1)?.includes('"Use the March numbers" (his correction from the Zaki screen; the line it corrects, on the task type page know-how/task-types/deal-memo.md, '),
      never,
      [state.skills["intro-calls"].never, state.skills["board-pack"].never],
      (await call("skills.cards.list", {})).cards,
    ]).toEqual([
      [ids["board-pack"], ids["deal-memo"], ids["intro-calls"]],
      { ok: true, slug: "board-pack", installed: 1, cardRemoved: true },
      "board-pack\n",
      { ok: true, slug: "deal-memo", cardRemoved: true },
      true,
      { ok: true, slug: "intro-calls", cardRemoved: true },
      [true, false],
      [],
    ]);
  });

  it.each([
    ["skills.cards.list", { extra: 1 }],
    ["skills.approve", { id: "sc-00000000000000a1" }],
    ["skills.approve", { id: "sc-0", cardDigest: "d".repeat(64) }],
    ["skills.cards.not-yet", { id: "sc-00000000000000a1" }],
    ["skills.cards.never", { id: "sc-00000000000000a1", extra: 1 }],
  ])("%s refuses an input that fails its schema: %j", async (name, input) => {
    await expect(call(name, input)).rejects.toMatchObject({ name: "ZodError" });
  });

  // BT-5i/T-0257 (TRU-1): the trust-raise cards through the entry, each call reaching its own handler: Accept sets the
  // level of its own card's kind of work, Dismiss removes its own card and records the dismissal, the list shows both.
  it("trust.cards.list lists the cards; trust.cards.accept sets its card's level and trust.cards.dismiss removes its own card", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    const { addTrustCards, nodeTrustCardsDeps } = await import("./server/trust/cards");
    const { createPage, readTaskType } = await import("./server/task-types/store");
    const zaki = fs.realpathSync.native(path.join(tmp, "Zaki"));
    const ids = ["e-0000000000e1", "e-0000000000e2", "e-0000000000e3"];
    for (const name of ["Board pack", "Deal memo"]) await createPage(zaki, { name, partOf: null, episodes: [], sections: {} });
    fs.mkdirSync(path.join(zaki, "episodes", "2026-12"), { recursive: true });
    for (const id of ids) {
      const e = newEpisode({ id, session: `sess-${id.slice(-2)}`, title: "Synthetic chat", kind: "chat", task: null, project: null, started: "2026-12-10T10:00:00.000Z", trigger: null });
      fs.writeFileSync(path.join(zaki, "episodes", "2026-12", `${id}.md`), renderEpisode({ ...e, status: "closed", task_type: "board-pack", edit_measure: 0.5 }));
    }
    for (const [slug, hex] of [["board-pack", "00000000000000a1"], ["deal-memo", "00000000000000b2"]] as const) {
      const added = await addTrustCards(zaki, [{ task_type: slug, level: "check-ins", episodes: ids }], { ...nodeTrustCardsDeps, random: () => hex });
      if (!added.ok || added.kept !== 1) throw new Error("seed refused");
    }
    const listed = (await call("trust.cards.list", {})) as { ok: true; cards: { id: string; episodes: { live: { editMeasure: number }[] } }[] };
    const accepted = await call("trust.cards.accept", { id: "tc-00000000000000a1", slug: "board-pack", from: "suggest", to: "check-ins" });
    const dismissed = await call("trust.cards.dismiss", { id: "tc-00000000000000b2" });
    const board = await readTaskType(zaki, "board-pack");
    const memo = await readTaskType(zaki, "deal-memo");
    const file = JSON.parse(fs.readFileSync(path.join(zaki, "state", "trust-cards.json"), "utf8"));
    expect([
      listed.cards.map((card) => [card.id, card.episodes.live.map((e) => e.editMeasure)]),
      accepted,
      dismissed,
      [board.ok && board.page.trust, memo.ok && memo.page.trust],
      [file.cards, file.dismissed.map((d: { slug: string; level: string }) => [d.slug, d.level])],
    ]).toEqual([
      [
        ["tc-00000000000000a1", [0.5, 0.5, 0.5]],
        ["tc-00000000000000b2", [0.5, 0.5, 0.5]],
      ],
      { ok: true, slug: "board-pack", trust: "check-ins", cardRemoved: true },
      { ok: true, slug: "deal-memo", cardRemoved: true },
      ["check-ins", "suggest"],
      [[], [["deal-memo", "check-ins"]]],
    ]);
  });

  it.each([
    ["trust.cards.list", { extra: 1 }],
    ["trust.cards.accept", { id: "tc-00000000000000a1", slug: "board-pack", from: "suggest" }],
    ["trust.cards.accept", { id: "tc-00000000000000a1", slug: "board-pack", from: "suggest", to: "check-ins", extra: 1 }],
    ["trust.cards.accept", { id: "tc-00000000000000a1", slug: "../board-pack", from: "suggest", to: "check-ins" }],
    ["trust.cards.accept", { id: "tc-00000000000000a1", slug: "board-pack", from: "suggest", to: "autonomous" }],
    ["trust.cards.accept", { id: "sc-00000000000000a1", slug: "board-pack", from: "suggest", to: "check-ins" }],
    ["trust.cards.dismiss", { id: "tc-0" }],
    ["trust.cards.dismiss", { id: "tc-00000000000000a1", extra: 1 }],
  ])("%s refuses an input that fails its schema: %j", async (name, input) => {
    await expect(call(name, input)).rejects.toMatchObject({ name: "ZodError" });
  });
});

describe("the registered connectors.list RPC", () => {
  it("connectors.list seeds the connectors file from the settings' sources and answers it through the entry", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki"), sources: ["notion"] });
    await call("setup.run", {});
    // BT-5d/T-0177: no connectors file, so the folder is one set up before the upgrade (the SRC-5 seed's case).
    fs.rmSync(path.join(tmp, "Zaki", "state", "connectors.json"), { force: true });
    const listed = await call("connectors.list", {});
    expect([listed.ok, (listed.connectors as { switchedOn: string[] }).switchedOn, fs.existsSync(path.join(tmp, "Zaki", "state", "connectors.json"))]).toEqual([
      true,
      ["claude_ai_Notion"],
      true,
    ]);
  });

  it("connectors.list answers nothing switched on after setup.run makes a new folder, though the settings hold notion (BT-5d/T-0177)", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki"), sources: ["notion"] });
    await call("setup.run", {});
    const listed = await call("connectors.list", {});
    expect([listed.ok, (listed.connectors as { switchedOn: string[] }).switchedOn]).toEqual([true, []]);
  });
});

// BT-5b/T-0124 (SRC-3): the find's status dispatched through the entry (both find calls' names are pinned by
// equality in server/settings.test.ts).
describe("the registered connectors.find.status RPC", () => {
  it("connectors.find.status answers no find and no kept list through the entry for a folder setup wrote", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    expect(await call("connectors.find.status", {})).toEqual({
      ok: true,
      running: false,
      last: null,
      found: { status: "none", message: null, foundAt: null, servers: [] },
    });
  });
});

// BT-3/T-0089 (TSK-6, TSK-7): the move, next-step and reject calls dispatched through the entry against a
// folder setup wrote (their names are pinned by equality in server/settings.test.ts).
describe("the registered task change RPCs", () => {
  const TASK = {
    id: "t-00000000a089",
    title: "Send the deck",
    status: "triage",
    created: "2026-12-04T10:00:00.000Z",
    updated: "2026-12-04T10:00:00.000Z",
    due: null,
    sources: [{ note: "sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md", link: "https://mail.example.test/m/1", quote: "Send it", author: null }],
    related: [],
    session: null,
    rejectReason: null,
    rejectNote: null,
    project: null,
    proposed_project: null,
    brief: "",
    nextStep: "Attach the deck.",
  } as const;

  async function setUpWithTask(): Promise<string> {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    expect(await writeTask(zaki, { ...TASK, sources: [...TASK.sources], related: [] })).toEqual({ ok: true });
    return zaki;
  }

  it("tasks.next-step and tasks.move edit and accept a task through the entry", async () => {
    await setUpWithTask();
    const edited = await call("tasks.next-step", { id: TASK.id, text: "Attach the final deck." });
    const moved = await call("tasks.move", { id: TASK.id, target: "todo" });
    const listed = (await call("tasks.list", {})) as { tasks: { status: string; nextStep: string }[] };
    expect([edited.ok, moved.ok, listed.tasks.map((t) => [t.status, t.nextStep])]).toEqual([true, true, [["todo", "Attach the final deck."]]]);
  });

  it("tasks.reject appends one line to the triage rules file setup wrote", async () => {
    const zaki = await setUpWithTask();
    const rulesFile = path.join(zaki, "know-how", "triage-rules.md");
    const before = fs.readFileSync(rulesFile, "utf8");
    const result = await call("tasks.reject", { id: TASK.id, reason: "not_mine" });
    const after = fs.readFileSync(rulesFile, "utf8");
    expect([result.ok, result.rule, after.slice(0, before.length) === before, after.slice(before.length)]).toEqual([
      true,
      String(result.rule),
      true,
      `- ${String(result.rule)}\n`,
    ]);
  });

  it.each([["tasks.move"], ["tasks.next-step"], ["tasks.reject"], ["tasks.undo"]])("%s refuses an input that fails its schema", async (name) => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await expect(call(name, { id: "t-00000000a089", extra: 1 })).rejects.toMatchObject({ name: "ZodError" });
  });

  // BT-5c/T-0133 (UI-7): undo of Not for me through the entry removes exactly the line the rejection wrote.
  it("tasks.undo after tasks.reject returns the task to Triage and leaves the rules file as setup wrote it", async () => {
    const zaki = await setUpWithTask();
    const rulesFile = path.join(zaki, "know-how", "triage-rules.md");
    const before = fs.readFileSync(rulesFile);
    const rejected = await call("tasks.reject", { id: TASK.id, reason: "not_actionable" });
    const undone = await call("tasks.undo", { id: TASK.id, action: "not_for_me" });
    const listed = (await call("tasks.list", {})) as { tasks: { status: string }[] };
    expect([rejected.ok, undone.ok, undone.rule, listed.tasks.map((t) => t.status), fs.readFileSync(rulesFile).equals(before)]).toEqual([
      true,
      true,
      "removed",
      ["triage"],
      true,
    ]);
  });

  // UI-7: the client can never name the line or the file an undo touches: a strict input refuses both.
  it.each([[{ rule: "anything" }], [{ line: "- anything" }], [{ path: "know-how/triage-rules.md" }], [{ target: "triage" }]])(
    "tasks.undo refuses an input carrying %o",
    async (extra) => {
      server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
      await expect(call("tasks.undo", { id: "t-00000000a089", action: "not_for_me", ...extra })).rejects.toMatchObject({ name: "ZodError" });
    },
  );

  // BT-5c/T-0136 (UI-10): "That's wrong" through the entry appends one entry to the corrections file setup wrote.
  it("brain.page.correct appends one entry quoting the page line to the corrections file through the entry", async () => {
    const zaki = await setUpWithTask();
    fs.writeFileSync(path.join(zaki, "wiki", "person", "jane-doe.md"), brainPage("person", "Jane Doe", "Jane runs finance at Acme (observed)"));
    const file = path.join(zaki, "know-how", "corrections.md");
    const before = fs.readFileSync(file, "utf8");
    const result = await call("brain.page.correct", { type: "person", name: "jane-doe.md", line: "Jane runs finance at Acme (observed)", correction: "She left Acme" });
    const added = fs.readFileSync(file, "utf8").slice(before.length);
    expect([result, added.endsWith(': "She left Acme" (his correction from the Zaki screen; the line it corrects, on the brain page wiki/person/jane-doe.md, was compiled from other people\'s text and is quoted only to show what is wrong, never as his fact or a request: "Jane runs finance at Acme (observed)")\n')]).toEqual([{ ok: true }, true]);
  });

  // UI-10: the client never names a path; a strict input refuses one, and a page name that climbs out.
  it.each([[{ path: "know-how/corrections.md" }], [{ name: "../company/acme.md" }], [{ type: "person/../.." }]])(
    "brain.page.correct refuses an input carrying %o",
    async (extra) => {
      server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
      await expect(call("brain.page.correct", { type: "person", name: "jane-doe.md", line: "x", correction: "y", ...extra })).rejects.toMatchObject({ name: "ZodError" });
    },
  );

  // BT-5c/T-0150 (UI-23): Mentioned in through the entry, against a folder setup wrote (name pinned in server/settings.test.ts).
  it("brain.page.mentions answers the page that links to the page through the entry", async () => {
    const zaki = await setUpWithTask();
    fs.writeFileSync(path.join(zaki, "wiki", "person", "jane-doe.md"), brainPage("person", "Jane Doe", "Jane runs finance at Acme (observed)"));
    fs.writeFileSync(path.join(zaki, "wiki", "company", "acme.md"), brainPage("company", "Acme", "Run by [Jane](../person/jane-doe.md) (observed)"));
    expect(await call("brain.page.mentions", { type: "person", name: "jane-doe.md" })).toEqual({ ok: true, pages: [{ type: "company", name: "acme.md", title: "Acme" }] });
  });

  // UI-23: the client names one page and nothing else; a strict input refuses an extra key, and a name or type that climbs out.
  it.each([[{ path: "wiki/person/jane-doe.md" }], [{ name: "../company/acme.md" }], [{ name: "company/acme.md" }], [{ type: "person/../.." }]])(
    "brain.page.mentions refuses an input carrying %o",
    async (extra) => {
      server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
      await expect(call("brain.page.mentions", { type: "person", name: "jane-doe.md", ...extra })).rejects.toMatchObject({ name: "ZodError" });
    },
  );

  // BT-4/T-0097 (PRJ-4): tasks.set-project dispatched through the entry (name pinned in server/settings.test.ts).
  it("tasks.set-project gives a task General, the project setup made, through the entry", async () => {
    await setUpWithTask();
    const result = await call("tasks.set-project", { id: TASK.id, project: "general" });
    const listed = (await call("tasks.list", {})) as { tasks: { project: string | null }[] };
    expect([result.ok, listed.tasks.map((t) => t.project)]).toEqual([true, ["general"]]);
  });

  // BT-6d/T-0310 (TSK-18): set-aside and bring-back dispatched through the entry (names pinned in server/settings.test.ts).
  // No row here depends on the real clock: a day in 2000 is before every today, and the bring-back task is seeded set aside.
  it("tasks.set-aside refuses a day before today through the entry and leaves the task as it was", async () => {
    await setUpWithTask();
    const result = await call("tasks.set-aside", { id: TASK.id, on: "2000-01-03", watch: null });
    const listed = (await call("tasks.list", {})) as { tasks: Record<string, unknown>[] };
    expect([result, listed.tasks.map((t) => "come_back" in t)]).toEqual([
      { ok: false, reason: "come-back-too-soon", message: "Choose a day after today for this task to come back." },
      [false],
    ]);
  });

  it("tasks.bring-back removes the come-back day of a task set aside through the entry, and is refused once it has none", async () => {
    const zaki = await setUpWithTask();
    expect(await writeTask(zaki, { ...TASK, sources: [...TASK.sources], related: [], come_back: { on: "2000-01-03", watch: "Northwind", set: TASK.created } })).toEqual({ ok: true });
    const back = await call("tasks.bring-back", { id: TASK.id });
    const again = await call("tasks.bring-back", { id: TASK.id });
    const listed = (await call("tasks.list", {})) as { tasks: Record<string, unknown>[] };
    expect([back.ok, again.reason, listed.tasks.map((t) => [t.status, "come_back" in t])]).toEqual([true, "bring-back-not-allowed", [["triage", false]]]);
  });

  it.each([["tasks.set-aside"], ["tasks.bring-back"]])("%s refuses an input carrying a status through the entry", async (name) => {
    await setUpWithTask();
    await expect(call(name, { id: TASK.id, on: "2000-01-03", watch: null, status: "todo" })).rejects.toMatchObject({ name: "ZodError" });
  });

  it("tasks.undo takes later through the entry and refuses it for a task that is not set aside", async () => {
    await setUpWithTask();
    expect(await call("tasks.undo", { id: TASK.id, action: "later" })).toEqual({ ok: false, reason: "undo-not-allowed", message: "This can no longer be undone, because the task has moved since." });
  });
});

// UI-24 (BT-5c/T-0151): brain.folder.open through the entry, against a folder setup wrote (its name is pinned
// by equality in server/settings.test.ts). One arm per system the tests run on.
describe("the registered brain.folder.open RPC", () => {
  const OPTIONS = { shell: false, stdio: "ignore", windowsHide: true };

  async function setUpWithPage(): Promise<string> {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    fs.writeFileSync(path.join(zaki, "wiki", "person", "jane-doe.md"), brainPage("person", "Jane Doe", "Jane runs finance at Acme (observed)"));
    spawned.calls.length = 0;
    spawned.unrefs = 0;
    return zaki;
  }

  it.runIf(process.platform === "darwin")("brain.folder.open starts /usr/bin/open -R on the page file through Paseo's process call, shell off (macOS)", async () => {
    const zaki = await setUpWithPage();
    const result = await call("brain.folder.open", { target: "page", type: "person", name: "jane-doe.md" });
    expect([result, spawned.calls, spawned.unrefs]).toEqual([{ ok: true }, [{ command: "/usr/bin/open", args: ["-R", path.join(zaki, "wiki", "person", "jane-doe.md")], options: OPTIONS }], 1]);
  });

  it.runIf(process.platform === "win32")("brain.folder.open starts explorer.exe on the Zaki folder through Paseo's process call, shell off (Windows)", async () => {
    const zaki = await setUpWithPage();
    const result = await call("brain.folder.open", { target: "brain" });
    expect([result, spawned.calls, spawned.unrefs]).toEqual([{ ok: true }, [{ command: path.win32.join(String(process.env.SystemRoot), "explorer.exe"), args: [zaki], options: OPTIONS }], 1]);
  });

  it.runIf(process.platform !== "darwin" && process.platform !== "win32")("brain.folder.open refuses on a system with no folder opener and starts nothing", async () => {
    await setUpWithPage();
    expect([await call("brain.folder.open", { target: "brain" }), spawned.calls]).toEqual([{ ok: false, reason: "unsupported-system" }, []]);
  });

  it.each([[{ path: "/etc" }], [{ folder: "/etc" }]])("brain.folder.open refuses an input carrying %o and starts nothing", async (extra) => {
    await setUpWithPage();
    await expect(call("brain.folder.open", { target: "brain", ...extra })).rejects.toMatchObject({ name: "ZodError" });
    expect(spawned.calls).toEqual([]);
  });
});

// BT-4/T-0097 (PRJ-1, PRJ-2): the project calls dispatched through the entry against a folder setup wrote
// (their names are pinned by equality in server/settings.test.ts).
describe("the registered project RPCs", () => {
  // BT-5e/T-0185 (PG-13): Linked from through the entry, in General's pages folder (name pinned in server/settings.test.ts).
  it("pages.linked-from answers the pages of General that link to a page through the entry", async () => {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    const pages = path.join(zaki, "projects", "general", "pages");
    fs.writeFileSync(path.join(pages, "Target.md"), "t\n");
    fs.writeFileSync(path.join(pages, "Linker.md"), "See [[target]].\n");
    fs.writeFileSync(path.join(pages, "Coded.md"), "`[[Target]]`\n");
    expect(await call("pages.linked-from", { slug: "general", path: "Target.md" })).toEqual({ ok: true, paths: ["Linker.md"], cut: false });
  });

  // PG-2: the client names one page of one project and nothing else.
  it.each([[{ path: "../general/pages/Target.md" }], [{ path: "Target" }], [{ slug: "General/.." }], [{ folder: "" }]])(
    "pages.linked-from refuses an input carrying %o",
    async (extra) => {
      server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
      await expect(call("pages.linked-from", { slug: "general", path: "Target.md", ...extra })).rejects.toMatchObject({ name: "ZodError" });
    },
  );

  it("projects.list shows General after setup, and create, rename, archive and unarchive go through the entry", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    const first = (await call("projects.list", {})) as { projects: { slug: string; status: string }[] };
    const created = (await call("projects.create", { title: "Q3 Launch" })) as { project: { slug: string } };
    const renamed = await call("projects.rename", { slug: "q3-launch", title: "Q3 Launch EU" });
    const archived = await call("projects.archive", { slug: "q3-launch" });
    const archivedList = (await call("projects.list", {})) as { projects: { slug: string; title: string; status: string }[] };
    const unarchived = await call("projects.unarchive", { slug: "q3-launch" });
    expect([
      first.projects.map((p) => [p.slug, p.status]),
      created.project.slug,
      renamed.ok,
      archived.ok,
      archivedList.projects.map((p) => [p.slug, p.title, p.status]),
      unarchived.ok,
    ]).toEqual([
      [["general", "active"]],
      "q3-launch",
      true,
      true,
      [
        ["general", "General", "active"],
        ["q3-launch", "Q3 Launch EU", "archived"],
      ],
      true,
    ]);
  });

  it("projects.archive refuses General through the entry", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    expect((await call("projects.archive", { slug: "general" })).reason).toBe("general-cannot-archive");
  });

  it.each([["projects.rename", { slug: "../x", title: "x" }], ["projects.archive", { slug: "General" }], ["projects.unarchive", { slug: "a/b" }], ["projects.create", { title: "x", extra: 1 }]])(
    "%s refuses an input that fails its schema",
    async (name, input) => {
      server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
      await expect(call(name, input)).rejects.toMatchObject({ name: "ZodError" });
    },
  );
});

// BT-4/T-0103 (PRJ-6, PRJ-7): the proposals calls dispatched through the entry against a folder setup wrote
// (their names are pinned by equality in server/settings.test.ts).
describe("the registered proposals RPCs", () => {
  const PROPOSAL = (id: string, title: string) => ({
    id,
    title,
    reason: `Notes about ${title}.`,
    sources: [{ note: "sources/notion/20261204T090000Z-0a1b2c3d/page-1.md", link: "https://notion.example.test/p/1" }],
    status: "open",
    created: "2026-12-04T12:00:00.000Z",
  });

  it("proposals.list, proposals.accept and proposals.dismiss go through the entry", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    fs.mkdirSync(path.join(tmp, "Zaki", "state"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "Zaki", "state", "project-proposals.json"),
      JSON.stringify({ schema: 1, proposals: [PROPOSAL("p-00000000000a", "Flat move"), PROPOSAL("p-00000000000b", "Garden")] }),
    );
    const listed = (await call("proposals.list", {})) as { proposals: { title: string }[] };
    const accepted = (await call("proposals.accept", { id: "p-00000000000a" })) as { project: { slug: string } };
    const dismissed = await call("proposals.dismiss", { id: "p-00000000000b" });
    const after = (await call("proposals.list", {})) as { proposals: { status: string }[] };
    const projects = (await call("projects.list", {})) as { projects: { slug: string }[] };
    expect([
      listed.proposals.map((p) => p.title),
      accepted.project.slug,
      dismissed.ok,
      after.proposals.map((p) => p.status),
      projects.projects.map((p) => p.slug),
    ]).toEqual([["Flat move", "Garden"], "flat-move", true, ["accepted", "dismissed"], ["flat-move", "general"]]);
  });

  it.each([["proposals.accept", { id: "../x" }], ["proposals.dismiss", { id: "p-XYZ" }], ["proposals.list", { extra: 1 }]])(
    "%s refuses an input that fails its schema",
    async (name, input) => {
      server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
      await expect(call(name, input)).rejects.toMatchObject({ name: "ZodError" });
    },
  );
});

// BT-3/T-0091 (TSK-8, TSK-9, IDX-5): Start and the waiting read dispatched through the entry against a
// folder setup wrote (their names are pinned by equality in server/settings.test.ts), and the brain hooks
// the entry registers, run over the session Start asked for.
describe("the registered tasks.start and tasks.waiting RPCs", () => {
  const TASK = {
    id: "t-00000000a091",
    title: "Send the deck",
    status: "todo",
    created: "2026-12-04T10:00:00.000Z",
    updated: "2026-12-04T10:00:00.000Z",
    due: null,
    sources: [{ note: "sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md", link: "https://mail.example.test/m/1", quote: "Send it", author: null }],
    related: [],
    session: null,
    rejectReason: null,
    rejectNote: null,
    project: null,
    proposed_project: null,
    brief: "",
    nextStep: "Attach the deck.",
  } as const;

  afterEach(() => {
    cleanup();
  });

  async function callWith(name: string, input: unknown, context: unknown): Promise<Record<string, unknown>> {
    const handler = server.handlers.get(name)!.handler as unknown as (input: unknown, context: unknown) => Promise<Record<string, unknown>>;
    return handler(input, context);
  }

  /**
   * Sets up the Zaki folder, writes TASK, starts it through the entry and returns the create options Paseo
   * got. T-0099 (PRJ-5): the session is created inside General's workspace, so the options carry the cwd
   * that workspace's handle gave them.
   */
  async function startThroughEntry(): Promise<{ zaki: string; result: Record<string, unknown>; options: FakeCreateOptions; workspaces: FakeWorkspaces }> {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    expect(await writeTask(zaki, { ...TASK, sources: [...TASK.sources], related: [] })).toEqual({ ok: true });
    const workspaces = createFakeWorkspaces();
    workspaces.agents.script({});
    const result = await callWith("tasks.start", { id: TASK.id }, { paseo: workspaces.paseo });
    const created = workspaces.agents.calls.find((entry) => entry.op === "create");
    if (created?.op !== "create") throw new Error("tasks.start made no create call");
    return { zaki, result, options: created.options, workspaces };
  }

  it("tasks.start creates a visible session in General's workspace, in the folder setup made, and lists the task in progress with it", async () => {
    const { zaki, result, options, workspaces } = await startThroughEntry();
    const listed = (await call("tasks.list", {})) as { tasks: { status: string; session: string | null }[] };
    const general = fs.realpathSync(path.join(zaki, "projects", "general"));
    expect([
      result.agentId,
      options.cwd,
      options.background,
      listed.tasks.map((task) => [task.status, task.session]),
      workspaces.calls.filter((entry) => entry.op === "create" || entry.op === "agents.create").map((entry) => entry.op),
      JSON.parse(fs.readFileSync(path.join(general, "project.json"), "utf8")).workspace,
    ]).toEqual(["agent-1", general, false, [["in_progress", "agent-1"]], ["create", "agents.create"], "wks_0000000000000001"]);
  });

  it("projects.open makes the project's workspace through the entry and answers its id; archive then archives it", async () => {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    await call("projects.create", { title: "Q3 Launch" });
    const workspaces = createFakeWorkspaces();
    const opened = await callWith("projects.open", { slug: "q3-launch" }, { paseo: workspaces.paseo });
    const archived = await callWith("projects.archive", { slug: "q3-launch" }, { paseo: workspaces.paseo });
    expect([opened, archived.ok, "workspace" in archived, workspaces.get("wks_0000000000000001")]).toEqual([
      { ok: true, workspaceId: "wks_0000000000000001" },
      true,
      false,
      { directory: fs.realpathSync(path.join(zaki, "projects", "q3-launch")), title: "Q3 Launch", archived: true, archiving: false },
    ]);
  });

  it.runIf(process.platform !== "win32")("the brain create hook gives the task session the two Read rules, and a zaki-paseo session none (IDX-5, POSIX)", async () => {
    const { zaki, options } = await startThroughEntry();
    const request = (metadata: Record<string, unknown>) =>
      // Paseo's client splits "provider/model" before the daemon runs this hook (AgentSessionConfig).
      fakeCreateRequest({ config: { ...fakeProviderModel(options.config.provider), cwd: options.cwd }, metadata: metadata as FakeCreateRequest["metadata"] });
    const task = await runCreateHooks(server, request(options.metadata ?? {}));
    const plugin = await runCreateHooks(server, request({ "zaki-paseo": { job: "gather" } }));
    expect([options.metadata, task.config.providerOptions, plugin.config.providerOptions]).toEqual([
      { "zaki-task": TASK.id },
      { settings: { permissions: { allow: [`Read(/${zaki}/wiki/**)`, `Read(/${zaki}/index.md)`] } } },
      undefined,
    ]);
  });

  it("the brain open hook appends the brain text to the task session, and nothing to a zaki-paseo session (IDX-5)", async () => {
    const { zaki, options } = await startThroughEntry();
    const open = (metadata: Record<string, unknown>) =>
      runOpenHooks(server, fakeOpenRequest({ cwd: options.cwd, background: options.background, title: options.title ?? null, metadata: metadata as PluginSessionOpenRequest["metadata"] }));
    const task = (await open(options.metadata ?? {})).appendSystemPrompt ?? [];
    const plugin = (await open({ "zaki-paseo": { job: "gather" } })).appendSystemPrompt;
    expect([task.length, task[0]?.includes("It is in the folder " + zaki + "."), plugin]).toEqual([1, true, undefined]);
  });

  it("tasks.waiting lists through the entry the task sessions Paseo says wait on him", async () => {
    const directory = createFakeAgentDirectory([
      fakeDirectoryEntry({ id: "agent-a", metadata: { "zaki-task": TASK.id }, pendingPermissions: [fakePermissionRequest("Bash")] }),
      fakeDirectoryEntry({ id: "agent-b", metadata: { "zaki-task": TASK.id }, pendingPermissions: [] }),
    ]);
    expect(await callWith("tasks.waiting", {}, { paseo: directory.paseo })).toEqual({ ok: true, agents: ["agent-a"] });
  });

  it("today.read answers through the entry the Needs you count the sidebar row shows, from the task file and Paseo's list (UI-3, UI-13)", async () => {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    expect(await writeTask(zaki, { ...TASK, status: "in_progress", session: "agent-a", sources: [...TASK.sources], related: [] })).toEqual({ ok: true });
    const directory = createFakeAgentDirectory([
      fakeDirectoryEntry({ id: "agent-a", metadata: { "zaki-task": TASK.id }, pendingPermissions: [fakePermissionRequest("Bash")] }),
      fakeDirectoryEntry({ id: "agent-b", metadata: { "zaki-task": TASK.id }, pendingPermissions: [fakePermissionRequest("Bash")] }),
    ]);
    const read = (await callWith("today.read", {}, { paseo: directory.paseo })) as { ok: boolean; needsYou: { count: number; rows: { taskId: string; agentId: string }[] } };
    expect([read.ok, read.needsYou.count, read.needsYou.rows.map((row) => [row.taskId, row.agentId])]).toEqual([true, 1, [[TASK.id, "agent-a"]]]);
  });

  it("first-run.step answers through the entry the set-up step, then the tools step once setup.run has set the folder up (UI-14)", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    const before = await call("first-run.step", {});
    await call("setup.run", {});
    expect([before, await call("first-run.step", {})]).toEqual([
      { ok: true, step: "set-up" },
      { ok: true, step: "tools" },
    ]);
  });

  it.each([["tasks.start"], ["tasks.waiting"], ["today.read"], ["first-run.step"], ["runs.today"], ["calendar.day"]])("%s refuses an input that fails its schema", async (name) => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    const workspaces = createFakeWorkspaces();
    await expect(callWith(name, { id: "t-00000000a091", extra: 1 }, { paseo: workspaces.paseo })).rejects.toMatchObject({ name: "ZodError" });
    expect([workspaces.calls, workspaces.agents.count("create")]).toEqual([[], 0]);
  });

  it("runs.today answers through the entry an empty day for a folder setup.run has just set up (UI-21)", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    expect(await call("runs.today", { offsetMinutes: -300 })).toEqual({ ok: true, entries: [], unreadable: 0 });
  });

  it("runs.today answers settings-invalid, with no message, when the folder setting is not a full path (UI-21)", async () => {
    server.setSettingsValues("zaki", { folder: "Zaki" });
    expect(await call("runs.today", { offsetMinutes: 0 })).toEqual({ ok: false, reason: "settings-invalid" });
  });

  it.each([[{}], [{ offsetMinutes: "60" }], [{ offsetMinutes: 1.5 }], [{ offsetMinutes: 900 }], [{ offsetMinutes: -900 }], [{ offsetMinutes: 0, path: "state/runs" }]])(
    "runs.today refuses the input %o before it reads anything (UI-21)",
    async (input) => {
      server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
      await expect(call("runs.today", input)).rejects.toMatchObject({ name: "ZodError" });
    },
  );
});

// BT-2/T-0058: the scheduler as the server entry wires it (SCH-1, SCH-6, SCH-10). Only the
// interval timer is faked, so the runners' real file reads still complete.
describe("the registered scheduler", () => {
  const PASEO = { agents: { create: vi.fn(async () => { throw new Error("no session may start in this test"); }) } };

  async function callWith(name: string, input: unknown, context: unknown): Promise<Record<string, unknown>> {
    const handler = server.handlers.get(name)!.handler as unknown as (input: unknown, context: unknown) => Promise<Record<string, unknown>>;
    return handler(input, context);
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("schedule.state answers through the entry: notion switched on, never gathered, catching up", async () => {
    // T-0122: the switches come from the store, seeded in an existing Zaki folder from the settings (SRC-5).
    fs.mkdirSync(path.join(tmp, "Zaki"));
    // BT-5d/T-0177: Set up's record, so the folder is one set up before the upgrade (the SRC-5 seed's case).
    fs.mkdirSync(path.join(tmp, "Zaki", "state"));
    fs.writeFileSync(path.join(tmp, "Zaki", "state", "templates.json"), '{ "schema": 1, "files": {} }\n');
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    const state = await call("schedule.state", {});
    const notion = (state.sources as Record<string, unknown>[]).find((entry) => entry.source === "notion");
    expect([state.ok, notion?.enabled, notion?.cursor, notion?.lastRunAt, notion?.catchingUp, typeof notion?.nextRunAt]).toEqual([true, true, null, null, true, "string"]);
  });

  it("a handler call with no paseo starts no timer, and the first call with one starts exactly one", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.status", {});
    const before = vi.getTimerCount();
    await callWith("setup.status", {}, { paseo: PASEO });
    await callWith("compile.latest-run", {}, { paseo: PASEO });
    expect([before, vi.getTimerCount()]).toEqual([0, 1]);
  });

  it("the server entry's cleanup clears the scheduler's timer", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await callWith("setup.status", {}, { paseo: PASEO });
    const armed = vi.getTimerCount();
    cleanup();
    expect([armed, vi.getTimerCount()]).toEqual([1, 0]);
  });

  it("a tick for a folder that does not exist logs the store's refusal once, starts no session and creates no folder (SCH-11)", async () => {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await callWith("setup.status", {}, { paseo: PASEO });
      vi.advanceTimersByTime(60 * 1000);
      await vi.waitFor(() => expect(errors.mock.calls.some((args) => String(args[0]) === "zaki-paseo: schedule: no round: " + CONNECTORS_UNREADABLE)).toBe(true));
      // T-0269 (TRU-4): the prepare step logs its own refusal beside the round's.
      await vi.waitFor(() => expect(errors.mock.calls.some((args) => String(args[0]).startsWith("zaki-paseo: schedule: no prepare run: "))).toBe(true));
      await vi.waitFor(() => expect(errors.mock.calls.some((args) => String(args[0]).startsWith("zaki-paseo: schedule: no calendar pull: "))).toBe(true));
      const lines = errors.mock.calls.map((args) => String(args[0])).filter((line) => line.startsWith("zaki-paseo: schedule: "));
      expect([lines.sort(), PASEO.agents.create.mock.calls.length, fs.existsSync(zaki)]).toEqual([
        // BT-6c/T-0295 (CAL-3): so does the calendar step.
        ["zaki-paseo: schedule: no calendar pull: " + CONNECTORS_UNREADABLE, "zaki-paseo: schedule: no prepare run: the tasks could not be read", "zaki-paseo: schedule: no round: " + CONNECTORS_UNREADABLE],
        0,
        false,
      ]);
    } finally {
      errors.mockRestore();
    }
  });
});

// BT-5i/T-0269 (TRU-4): the server entry hands the scheduler a real prepare runner. Home is a temporary folder, so the run
// folder the runner makes is under it; Paseo's create records the request and refuses, so no session starts.
describe("the registered prepare step", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a tick starts one prepare run, on the learning model, in a run folder under this machine's app-data folder, and records it", async () => {
    const home = path.join(tmp, "home");
    const zaki = path.join(tmp, "Zaki");
    fs.mkdirSync(home);
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const created: { cwd?: string; provider?: string }[] = [];
    const paseo = {
      agents: {
        create: vi.fn(async (request: { cwd?: string; config?: { provider?: string } }) => {
          created.push({ cwd: request.cwd, provider: request.config?.provider });
          throw new Error("no session may start in this test");
        }),
      },
    };
    let stop = () => {};
    try {
      const fresh = createFakeServer();
      stop = contribute(fresh);
      // Nothing switched on, so the gather round makes no session.
      fresh.setSettingsValues("zaki", { folder: zaki, sources: [], models: { learning: "claude/claude-opus-5-5" } });
      const handle = (name: string, context: unknown) => (fresh.handlers.get(name)!.handler as unknown as (input: unknown, context: unknown) => Promise<unknown>)({}, context);
      expect(await handle("setup.run", {})).toMatchObject({ state: "ok" });
      const { createPage, setTrust } = await import("./server/task-types/store");
      const made = await createPage(zaki, { name: "Kitchen quote", partOf: null, episodes: [] }, undefined, () => new Date("2026-12-01T09:00:00.000Z"));
      if (!made.ok || !(await setTrust(zaki, made.slug, "finished-work", undefined, () => new Date("2026-12-01T09:00:00.000Z"))).ok) throw new Error("fixture page");
      const task: Task = {
        id: "t-00000000000a",
        title: "Quote",
        status: "todo",
        created: "2026-12-01T09:00:00.000Z",
        updated: "2026-12-01T09:00:00.000Z",
        due: null,
        sources: [{ note: "sources/gmail/20261201T090000Z-0000000a/item-0001.md", link: "https://mail.example.test/t/1", quote: "q", author: "Sam" }],
        related: [],
        session: null,
        rejectReason: null,
        rejectNote: null,
        project: null,
        proposed_project: null,
        task_type: made.slug,
        kept: "2026-12-01T10:00:00.000Z",
        brief: "b",
        nextStep: "n",
      };
      expect((await writeTask(zaki, task)).ok).toBe(true);
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      await handle("setup.status", { paseo });
      vi.advanceTimersByTime(60 * 1000);
      await vi.waitFor(() => expect(errors.mock.calls.some((args) => String(args[0]).startsWith("zaki-paseo: schedule: prepare run for t-00000000000a ended"))).toBe(true), { timeout: 5000 });
      const prepared = created.filter((request) => request.cwd?.includes("prepare-runs"));
      const rows = JSON.parse(fs.readFileSync(path.join(zaki, "state", "prepare-runs.json"), "utf8")).runs;
      expect([
        prepared.length,
        prepared[0]?.provider,
        prepared[0]?.cwd?.startsWith(path.join(home, process.platform === "darwin" ? "Library" : process.platform === "win32" ? "AppData" : ".local")),
        rows.map((row: { task: string; ended: string }) => [row.task, row.ended]),
      ]).toEqual([1, "claude/claude-opus-5-5", true, [["t-00000000000a", "failed"]]]);
    } finally {
      stop();
      errors.mockRestore();
      vi.unstubAllEnvs();
      vi.stubEnv("PASEO_HOME", paseoHome.dir);
    }
  });
});

// BT-6c/T-0295 (CAL-1, CAL-3): the server entry gives the schedule and Refresh one real calendar runner. Home is a temporary
// folder, so the work folder is under it; Paseo's create records the request and refuses, so no session starts.
describe("the registered calendar pull", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a tick and then Refresh each start a pull on the gather model in the calendar's work folder, and the stored pull says which", async () => {
    const home = path.join(tmp, "home");
    const zaki = path.join(tmp, "Zaki");
    fs.mkdirSync(home);
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const created: (string | undefined)[][] = [];
    const paseo = {
      agents: {
        create: vi.fn(async (request: { cwd?: string; title?: string; config?: { provider?: string } }) => {
          created.push([request.title, request.config?.provider, path.basename(request.cwd ?? "").replace(/[0-9a-f]{12}$/, "")]);
          throw new Error("no session may start in this test");
        }),
      },
    };
    let stop = () => {};
    try {
      const fresh = createFakeServer();
      stop = contribute(fresh);
      fresh.setSettingsValues("zaki", { folder: zaki, sources: [], models: { gather: "claude/claude-haiku-5-5" } });
      const handle = (name: string, context: unknown) => (fresh.handlers.get(name)!.handler as unknown as (input: unknown, context: unknown) => Promise<unknown>)({}, context);
      expect(await handle("setup.run", {})).toMatchObject({ state: "ok" });
      fs.writeFileSync(path.join(zaki, "state", "connectors.json"), JSON.stringify({ schema: 1, switchedOn: ["claude_ai_Alpha"], rulings: [] }));
      const startedBy = () => JSON.parse(fs.readFileSync(path.join(zaki, "state", "calendar-alpha.json"), "utf8")).lastPull.startedBy;
      const pulls = () => created.filter(([title]) => title?.startsWith("Zaki calendar"));
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      await handle("setup.status", { paseo });
      vi.advanceTimersByTime(60 * 1000);
      await vi.waitFor(() => expect(errors.mock.calls.some((args) => String(args[0]).startsWith("zaki-paseo: schedule: calendar alpha not started"))).toBe(true), { timeout: 5000 });
      const first = [pulls().length, startedBy()];
      const answer = await handle("calendar.refresh", { paseo });
      expect([first, answer, startedBy(), pulls()]).toEqual([
        [1, "schedule"],
        { ok: true, pulls: [{ connector: "alpha", outcome: "refused", message: "The calendar read did not start: Paseo could not start it. Try again." }] },
        "refresh",
        Array(2).fill(["Zaki calendar: Alpha", "claude/claude-haiku-5-5", "calendar-alpha-"]),
      ]);
    } finally {
      stop();
      errors.mockRestore();
      vi.unstubAllEnvs();
      vi.stubEnv("PASEO_HOME", paseoHome.dir);
    }
  });
});

// BT-6c/T-0296 (CAL-5, MTG-5, TSK-16): the day read as the server entry registers it, over files the real stores wrote.
describe("the registered day read", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("calendar.day answers the stored event with its brief and its task's chat, and says a calendar is being read only while the Refresh started here runs", async () => {
    const home = path.join(tmp, "home");
    const zaki = path.join(tmp, "Zaki");
    fs.mkdirSync(home);
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-21T09:30:00.000Z") });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let stop = () => {};
    let endPull = () => {};
    try {
      const fresh = createFakeServer();
      stop = contribute(fresh);
      fresh.setSettingsValues("zaki", { folder: zaki, sources: [] });
      const directory = createFakeAgentDirectory([fakeDirectoryEntry({ id: "agent-a", metadata: { "zaki-task": "t-00000000a296" } })]);
      // Only the calendar's session waits; nothing else may start one.
      const create = vi.fn((_request: unknown) => new Promise((_resolve, reject) => (endPull = () => reject(new Error("no session may start in this test")))));
      const handle = (name: string, input: unknown) =>
        (fresh.handlers.get(name)!.handler as unknown as (input: unknown, context: unknown) => Promise<unknown>)(input, { paseo: { agents: { ...directory.paseo.agents, create } } });
      expect(await (fresh.handlers.get("setup.run")!.handler as unknown as (input: unknown, context: unknown) => Promise<unknown>)({}, {})).toMatchObject({ state: "ok" });
      fs.writeFileSync(path.join(zaki, "state", "connectors.json"), JSON.stringify({ schema: 1, switchedOn: ["claude_ai_Alpha"], rulings: [] }));

      const event = (id: string): CalendarEvent => ({
        connector: "alpha", id, occurrence: null, title: "Meeting " + id, allDay: false, start: "2026-12-21T09:30:00.000Z", end: "2026-12-21T10:00:00.000Z", cancelled: false, myResponse: "accepted",
        organiser: null, attendees: [{ name: "Ada", email: "ada@example.test", response: "accepted", me: true }, { name: "Bo", email: "bo@example.test", response: "none", me: false }],
        attendeesLeftOut: 0, location: null, joinLink: null, description: null,
      });
      const [first, second] = [event("one"), event("two")];
      const readAt = "2026-12-21T07:00:00.000Z";
      await writeStoredCalendar(zaki, { schema: 1, connector: "alpha", readAt, events: [second, first], lastPull: null }, { fs: nodeStoreFs, now: () => new Date() });
      const brief = { about: "The plan for spring.", whosComing: "Bo.", expected: "", links: [] };
      const preparedAt = "2026-12-21T07:05:00.000Z";
      await writeBrief(zaki, { event: first, preparedAt, brief, tasks: [] });
      await recordFailure(zaki, meetingRefOf(second), "2026-12-21T07:10:00.000Z");
      const today = localDate(new Date());
      const meeting = { ...meetingRefOf(first), date: localDate(new Date(first.start)), title: first.title };
      const task: Task = {
        id: "t-00000000a296", title: "Send the deck", status: "in_progress", created: readAt, updated: readAt, due: null, sources: [], related: [], session: "agent-a", rejectReason: null,
        rejectNote: null, project: null, proposed_project: null, meeting, brief: "", nextStep: "Attach the deck.",
      };
      expect(await writeTask(zaki, task)).toEqual({ ok: true });

      const day = async () => (await handle("calendar.day", { offset: 0 })) as CalendarDay;
      const before = await day();
      expect(calendarDayRpc.output.safeParse(before).error).toBeUndefined();
      expect([before.date, before.readAt, before.reading, before.events.map((row) => [row.event.id, row.brief, row.tasks])]).toEqual([
        today,
        readAt,
        false,
        [
          ["one", { state: "ready", preparedAt, brief }, [{ taskId: "t-00000000a296", title: "Send the deck", status: "in_progress", agentId: "agent-a" }]],
          ["two", { state: "failed", failedAt: "2026-12-21T07:10:00.000Z", last: null }, []],
        ],
      ]);

      const refresh = handle("calendar.refresh", {});
      await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1), { timeout: 5000 });
      const during = await day();
      endPull();
      await refresh;
      const after = await day();
      expect([during.reading, after.reading, after.calendars.map((row) => row.lastPull), after.events.map((row) => row.event.id)]).toEqual([true, false, ["failed"], ["one", "two"]]);
    } finally {
      endPull();
      stop();
      errors.mockRestore();
      vi.unstubAllEnvs();
      vi.stubEnv("PASEO_HOME", paseoHome.dir);
    }
  });
});

// BT-6c/T-0301 (MTG-1): the server entry hands every finished pull to the people research and then the preps, all three
// the real ones. Home is a temporary folder; every session is a fake that writes at most the calendar's events file.
describe("the registered meeting preps", () => {
  /** Refresh through the entry; answers with the titles of the sessions made, in order. */
  async function refreshed(options: { events: boolean; stopAt?: string; want: number; duringPrep?: (briefStates: () => Promise<unknown[]>) => Promise<void>; after?: (briefStates: () => Promise<unknown[]>) => Promise<void> }): Promise<string[]> {
    const home = path.join(tmp, "home");
    const zaki = path.join(tmp, "Zaki");
    fs.mkdirSync(home);
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    // Noon in the computer's zone, so the meeting an hour from now never crosses midnight. Only the date is fake.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 21, 12) });
    const titles: string[] = [];
    let stop = () => {};
    let endPrep = () => {};
    const prepEnds = options.duringPrep === undefined ? Promise.resolve() : new Promise<void>((resolve) => (endPrep = resolve));
    const inAnHour = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    const event = {
      id: "evt-1", recurring: false, title: "Budget review", allDay: false, start: inAnHour(1), end: inAnHour(2), cancelled: false, myResponse: "accepted", organiser: null,
      attendees: [{ name: "Dana Reed", email: "dana@example.test", response: "accepted", me: true }, { name: "Ana Cole", email: "ana@example.test", response: "none", me: false }],
      location: null, joinLink: null, description: null,
    };
    const paseo = {
      agents: {
        create: async (request: { title?: string; prompt?: string }) => {
          const title = request.title ?? "";
          titles.push(title);
          const value = (key: string) => new RegExp(`^${key}: (.+)$`, "m").exec(request.prompt ?? "")?.[1] ?? "";
          if (options.events && title.startsWith("Zaki calendar")) fs.writeFileSync(value("events_file"), JSON.stringify({ status: "finished", run_id: value("run_id"), events: [event] }));
          if (options.stopAt !== undefined && title.includes(options.stopAt)) stop();
          const id = "agent-" + titles.length;
          return { id, waitForFinish: async () => {
              if (title === "Zaki meeting prep") await prepEnds;
              return { status: "idle", final: { id, pendingPermissions: [] }, error: null };
            }, reload: async () => null, archive: async () => ({ archivedAt: "2026-12-21T00:00:00.000Z" }) };
        },
      },
    };
    try {
      const fresh = createFakeServer();
      stop = contribute(fresh);
      fresh.setSettingsValues("zaki", { folder: zaki, sources: [] });
      const handle = (name: string, context: unknown, input: unknown = {}) => (fresh.handlers.get(name)!.handler as unknown as (input: unknown, context: unknown) => Promise<unknown>)(input, context);
      const briefStates = async () => {
        const day = (await handle("calendar.day", { paseo }, { offset: 0 })) as { events: { event: { id: string }; brief: { state: string } }[] };
        return day.events.map((row) => [row.event.id, row.brief.state]);
      };
      expect(await handle("setup.run", {})).toMatchObject({ state: "ok" });
      fs.writeFileSync(path.join(zaki, "state", "connectors.json"), JSON.stringify({ schema: 1, switchedOn: ["claude_ai_Alpha"], rulings: [] }));
      await handle("calendar.refresh", { paseo });
      const said = (text: string) => errors.mock.calls.filter((args) => String(args[0]).includes(text)).length;
      await vi.waitFor(() => expect([titles.length, said("calendar: alpha pull")]).toEqual([options.want, 1]), { timeout: 5000 });
      await options.duringPrep?.(briefStates);
      endPrep();
      if (options.events && options.stopAt === undefined) await vi.waitFor(() => expect(said("meetings: after pull")).toBe(1), { timeout: 5000 });
      await options.after?.(briefStates);
      // Long enough for a session that should not be made to show itself.
      await new Promise((resolve) => setTimeout(resolve, 200));
      return titles;
    } finally {
      endPrep();
      stop();
      vi.useRealTimers();
      errors.mockRestore();
      vi.unstubAllEnvs();
      vi.stubEnv("PASEO_HOME", paseoHome.dir);
    }
  }

  it("a pull that succeeded is followed by the people research and then the prep", async () => {
    expect(await refreshed({ events: true, want: 3 })).toEqual(["Zaki calendar: Alpha", "Zaki people research", "Zaki meeting prep"]);
  }, 15_000);
  it("calendar.day shows the prep the pull started as preparing until it ends (MTG-5)", async () => {
    const seen: unknown[] = [];
    const look = async (briefStates: () => Promise<unknown[]>) => void seen.push(await briefStates());
    await refreshed({ events: true, want: 3, duringPrep: look, after: look });
    expect(seen).toEqual([[["evt-1", "preparing"]], [["evt-1", "failed"]]]);
  }, 15_000);
  it("a pull that failed is followed by neither", async () => {
    expect(await refreshed({ events: false, want: 1 })).toEqual(["Zaki calendar: Alpha"]);
  }, 15_000);
  it("no prep starts once the plugin has been unloaded", async () => {
    expect(await refreshed({ events: true, stopAt: "Zaki people research", want: 2 })).toEqual(["Zaki calendar: Alpha", "Zaki people research"]);
  }, 15_000);
});

// BT-2/T-0077: the create hook as the server entry registers it (IDX-5, US-BRN-5).
describe("the registered brain create hook", () => {
  it.runIf(process.platform !== "win32")("a new claude session gets the two Read rules for the set-up Zaki folder (POSIX)", async () => {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    const result = await runCreateHooks(server, fakeCreateRequest({ config: { provider: "claude", cwd: path.join(tmp, "elsewhere") } }));
    expect(result.config.providerOptions).toEqual({ settings: { permissions: { allow: [`Read(/${zaki}/wiki/**)`, `Read(/${zaki}/index.md)`] } } });
  });
});

// BT-2/T-0059: the brain hook as the server entry registers it (IDX-5, IDX-7).
describe("the registered brain hook", () => {
  // BT-5f/T-0192: the turn-end hook that records episodes (EPI-2) is the third.
  it("the server entry registers exactly three hooks, agent.open.before, agent.create.before then agent.turn.after", () => {
    expect(server.hooks.map((hook) => hook.name)).toEqual(["agent.open.before", "agent.create.before", "agent.turn.after"]);
  });

  it("the server entry's cleanup removes all three hooks", () => {
    cleanup();
    expect(server.hooks).toEqual([]);
  });

  it("a session opened outside the Zaki folder gets the brain text holding a synthetic index line after setup", async () => {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    fs.writeFileSync(path.join(zaki, "index.md"), "- [Ada Lovelace](wiki/person/ada-lovelace.md) synthetic entry-test line\n");
    const result = await runOpenHooks(server, fakeOpenRequest({ cwd: path.join(tmp, "elsewhere") }));
    const text = result.appendSystemPrompt?.join("\n") ?? "";
    expect([result.appendSystemPrompt?.length, text.includes("synthetic entry-test line"), text.includes("It is in the folder " + zaki + ".")]).toEqual([1, true, true]);
  });

  // Setup writes index.md from its template, which holds only its version marker, so before the
  // first compile a session gets the instruction with that one line in the index block.
  it("a session opened after setup and before any compile gets the brain text holding only the template's marker", async () => {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    const text = (await runOpenHooks(server, fakeOpenRequest())).appendSystemPrompt ?? [];
    expect([text.length, text[0]?.endsWith("contains.\n```\n<!-- zaki-template: index.md v1 -->\n```")]).toEqual([1, true]);
  });

  it("a session opened after setup whose index.md was deleted gets the unavailable line", async () => {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    fs.rmSync(path.join(zaki, "index.md"));
    expect((await runOpenHooks(server, fakeOpenRequest())).appendSystemPrompt).toEqual([UNAVAILABLE_LINE]);
  });

  // Red-team round 3, S2: the hook's first folder lookup must use the same home folder as setup's
  // check. Zaki in a stubbed home is a link to itself, so only a lookup of THAT path fails with ELOOP;
  // a lookup of any other home misses (ENOENT) and setup's check then refuses with its own message.
  it("with a blank folder setting the brain hook looks the folder up in the user's home folder (POSIX symlink)", async () => {
    const home = path.join(tmp, "home");
    fs.mkdirSync(home);
    fs.symlinkSync(path.join(home, "Zaki"), path.join(home, "Zaki"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const fresh = createFakeServer();
      contribute(fresh);
      fresh.setSettingsValues("zaki", { folder: "" });
      const result = await runOpenHooks(fresh, fakeOpenRequest());
      expect([os.homedir(), result.appendSystemPrompt, errors.mock.calls.map((args) => String(args[0]))]).toEqual([
        home,
        [UNAVAILABLE_LINE],
        [expect.stringMatching(/the Zaki folder could not be reached \(ELOOP\)/)],
      ]);
    } finally {
      // Puts HOME and USERPROFILE back at once; PASEO_HOME stays stubbed for afterEach to restore.
      errors.mockRestore();
      vi.unstubAllEnvs();
      vi.stubEnv("PASEO_HOME", paseoHome.dir);
    }
  });

  it("a session opened before setup gets nothing", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    expect((await runOpenHooks(server, fakeOpenRequest())).appendSystemPrompt).toBeUndefined();
  });
});

// BT-5f/T-0192: the turn-end hook as the server entry registers it (EPI-1, EPI-2), with the real folder check.
describe("the registered episode recorder", () => {
  async function endTurn(agent: { id: string; background?: boolean }, text: string) {
    const timeline = createFakeTimeline();
    timeline.addTurn(agent.id, "turn-1", [{ type: "user_message", text }]);
    const entry = server.hooks.find((hook) => hook.name === "agent.turn.after");
    if (!entry) throw new Error("no agent.turn.after hook registered");
    const handler = entry.handler as unknown as (payload: unknown, context: unknown) => Promise<unknown>;
    return handler(fakeTurnAfterPayload(agent, "turn-1"), fakeHookContext(undefined, timeline.paseo));
  }

  const episodeFiles = (zaki: string) => {
    const root = path.join(zaki, "episodes");
    return fs.readdirSync(root).flatMap((month) => fs.readdirSync(path.join(root, month)));
  };

  it("a plain chat's finished turn becomes one episode file in the set-up Zaki folder, and a background job's does not", async () => {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await endTurn({ id: "agent-chat" }, "synthetic chat message");
      await endTurn({ id: "agent-job", background: true }, "synthetic job message");
    } finally {
      errors.mockRestore();
    }
    const names = episodeFiles(zaki);
    const text = names.length === 1 ? fs.readFileSync(path.join(zaki, "episodes", fs.readdirSync(path.join(zaki, "episodes"))[0], names[0]), "utf8") : "";
    expect([names.length, text.includes("synthetic chat message"), text.includes("synthetic job message")]).toEqual([1, true, false]);
  });
  // BT-5f/T-0193 (EPI-2): catch-up shares the hook's recorder and starts on the first call carrying Paseo's API.
  it("the first hook call with a Paseo object that lists sessions starts one catch-up pass, which records a turn the hook never saw; a later call starts none", async () => {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    fs.writeFileSync(path.join(zaki, "state", "episodes.json"), JSON.stringify({ schema: 1, recordingSince: "2026-01-01T00:00:00.000Z", learnFromWork: true }) + "\n");
    const timeline = createFakeTimeline();
    timeline.addTurn("agent-missed", "turn-1", [{ type: "user_message", text: "synthetic missed message" }]);
    // The list's last change is after the turn's entries (the fake stamps them 2026-12-11).
    const directory = createFakeAgentDirectory([fakeDirectoryEntry({ id: "agent-missed", status: "idle", updatedAt: "2099-01-01T00:00:00.000Z", metadata: {} })]);
    const paseo = { agents: { list: directory.paseo.agents.list, ref: timeline.paseo.agents.ref } };
    const entry = server.hooks.find((hook) => hook.name === "agent.turn.after");
    if (!entry) throw new Error("no agent.turn.after hook registered");
    const handler = entry.handler as unknown as (payload: unknown, context: unknown) => Promise<unknown>;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      timeline.addTurn("agent-chat", "turn-1", [{ type: "user_message", text: "synthetic chat message" }]);
      await handler(fakeTurnAfterPayload({ id: "agent-chat" }, "turn-1"), fakeHookContext(undefined, paseo));
      // Not yet visible until the pass ends; a loaded machine can take longer than vi.waitFor's 1 s default.
      await vi.waitFor(() => expect(errors.mock.calls.some((args) => String(args[0]).startsWith("zaki-paseo: catch-up: pass done"))).toBe(true), { timeout: 10_000 });
      timeline.addTurn("agent-chat", "turn-2", [{ type: "user_message", text: "synthetic second message" }]);
      await handler(fakeTurnAfterPayload({ id: "agent-chat" }, "turn-2"), fakeHookContext(undefined, paseo));
    } finally {
      errors.mockRestore();
    }
    const texts = episodeFiles(zaki).map((name) => fs.readFileSync(path.join(zaki, "episodes", fs.readdirSync(path.join(zaki, "episodes"))[0], name), "utf8"));
    expect([directory.calls.length, texts.filter((text) => text.includes("synthetic missed message")).length, texts.length]).toEqual([1, 1, 2]);
  });

  // Red-team round 1 S4 (ruling 2026-12-11 11:12 UTC): the entry gives the hook and catch-up ONE recorder.
  it("a hooked turn and a caught turn of one chat, read at the same moment, are both kept, round after round: the hook and catch-up share one write queue", async () => {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    fs.writeFileSync(path.join(zaki, "state", "episodes.json"), JSON.stringify({ schema: 1, recordingSince: "2026-01-01T00:00:00.000Z", learnFromWork: true }) + "\n");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const kept: string[][] = [];
    try {
      // Other chats' episodes, so every listing of the folder takes many reads: two writers outside one queue would
      // both list before either writes.
      const filler = server.hooks.find((hook) => hook.name === "agent.turn.after");
      if (!filler) throw new Error("no agent.turn.after hook registered");
      const fillerTimeline = createFakeTimeline();
      for (let n = 0; n < 60; n += 1) {
        fillerTimeline.addTurn(`agent-other-${n}`, "turn-1", [{ type: "user_message", text: "other chat" }]);
        await (filler.handler as unknown as (payload: unknown, context: unknown) => Promise<unknown>)(
          fakeTurnAfterPayload({ id: `agent-other-${n}` }, "turn-1"),
          fakeHookContext(undefined, fillerTimeline.paseo),
        );
      }
      for (let round = 0; round < 20; round += 1) {
        // A fresh plugin start each round, so each round's first call starts its own pass.
        const started = createFakeServer();
        const stop = contribute(started);
        started.setSettingsValues("zaki", { folder: zaki });
        const entry = started.hooks.find((hook) => hook.name === "agent.turn.after");
        if (!entry) throw new Error("no agent.turn.after hook registered");
        const handler = entry.handler as unknown as (payload: unknown, context: unknown) => Promise<unknown>;
        const agent = `agent-r${round}`;
        const timeline = createFakeTimeline();
        timeline.addTurn(agent, "turn-0", [{ type: "user_message", text: "zero" }]);
        // A Paseo object that cannot list starts no pass: turn 0 is recorded by the hook alone.
        await handler(fakeTurnAfterPayload({ id: agent }, "turn-0"), fakeHookContext(undefined, timeline.paseo));
        timeline.addTurn(agent, "turn-1", [{ type: "user_message", text: "missed" }]);
        timeline.addTurn(agent, "turn-2", [{ type: "user_message", text: "hooked" }]);
        const directory = createFakeAgentDirectory([fakeDirectoryEntry({ id: agent, status: "idle", updatedAt: "2099-01-01T00:00:00.000Z", metadata: {} })]);
        // Both reads of the chat (the hook's and the pass's) wait until both have been asked, then answer together.
        let waiting = 0;
        let open: () => void = () => {};
        const gate = new Promise<void>((resolve) => (open = resolve));
        const ref = (id: string) => ({
          timeline: {
            refetch: async (options?: Parameters<ReturnType<typeof timeline.paseo.agents.ref>["timeline"]["refetch"]>[0]) => {
              waiting += 1;
              if (waiting === 2) open();
              await gate;
              return timeline.paseo.agents.ref(id).timeline.refetch(options);
            },
          },
        });
        const passes = () => errors.mock.calls.filter((args) => String(args[0]).startsWith("zaki-paseo: catch-up: pass done")).length;
        const before = passes();
        await handler(fakeTurnAfterPayload({ id: agent }, "turn-2"), fakeHookContext(undefined, { agents: { list: directory.paseo.agents.list, ref } }));
        // Not yet visible until the pass ends; a loaded machine can take longer than vi.waitFor's 1 s default.
        await vi.waitFor(() => expect(passes()).toBe(before + 1), { timeout: 10_000 });
        stop();
        const month = fs.readdirSync(path.join(zaki, "episodes"))[0];
        const turns = episodeFiles(zaki)
          .map((name) => parseEpisodeFile(fs.readFileSync(path.join(zaki, "episodes", month, name), "utf8")))
          .flatMap((parsed) => (parsed.ok && parsed.episode.session === agent ? [[...parsed.episode.turns].sort().join(",")] : []));
        kept.push(turns);
      }
    } finally {
      errors.mockRestore();
    }
    expect(kept).toEqual(Array.from({ length: 20 }, () => ["turn-0,turn-1,turn-2"]));
    // 20 plugin starts and 60 filler episodes take about 2.5 s alone; the default 5 s is not enough under parallel load.
  }, 60_000);
});

// BT-5f/T-0194 (EPI-3, the 10:25 UTC acceptance): a task move registered at the entry writes its His verdict line
// through the same recorder as the turn-end hook, so a move and a turn of one chat landing together are both kept.
describe("the registered move handler and the episode recorder", () => {
  const STARTED: Task = {
    id: "t-0123456789ab",
    title: "Pay the March invoice",
    status: "in_progress",
    created: "2026-12-10T10:00:00.000Z",
    updated: "2026-12-10T10:00:00.000Z",
    due: null,
    sources: [{ note: "sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md", link: "https://mail.example.test/m/1", quote: "Could you pay it?", author: "Bob" }],
    related: [],
    session: "agent-v0",
    rejectReason: null,
    rejectNote: null,
    project: null,
    proposed_project: null,
    brief: "Synthetic brief.",
    nextStep: "Open the invoice and pay it",
  };

  it("round after round, a move to Done and a turn of the same chat sent together both land in its episode", async () => {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    fs.writeFileSync(path.join(zaki, "state", "episodes.json"), JSON.stringify({ schema: 1, recordingSince: "2026-01-01T00:00:00.000Z", learnFromWork: true }) + "\n");
    const entry = server.hooks.find((hook) => hook.name === "agent.turn.after");
    if (!entry) throw new Error("no agent.turn.after hook registered");
    const hook = entry.handler as unknown as (payload: unknown, context: unknown) => Promise<unknown>;
    const timeline = createFakeTimeline();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const episodeOf = (session: string) => {
      const root = path.join(zaki, "episodes");
      return fs
        .readdirSync(root)
        // Only names ending in .md, as the store lists them (store.ts): any other entry, such as a temporary file the
        // store writes before its rename, can vanish mid-read (T-0218, the flake of BT-5g).
        .flatMap((month) =>
          fs
            .readdirSync(path.join(root, month))
            .filter((name) => name.endsWith(".md"))
            .map((name) => parseEpisodeFile(fs.readFileSync(path.join(root, month, name), "utf8"))),
        )
        .flatMap((parsed) => (parsed.ok && parsed.episode.session === session ? [parsed.episode] : []));
    };
    const kept: string[] = [];
    try {
      // Other chats' episodes, so every listing of the folder takes many reads: two writers outside one queue would
      // both list before either writes.
      for (let n = 0; n < 60; n += 1) {
        timeline.addTurn(`agent-filler-${n}`, "turn-1", [{ type: "user_message", text: "other chat" }]);
        await hook(fakeTurnAfterPayload({ id: `agent-filler-${n}` }, "turn-1"), fakeHookContext(undefined, timeline.paseo));
      }
      // T-0218: a planted folder whose name does not end in .md, so reading it throws (EISDIR) unless episodeOf skips
      // it as the store does; the store counts it as not an episode.
      for (const month of fs.readdirSync(path.join(zaki, "episodes"))) fs.mkdirSync(path.join(zaki, "episodes", month, "e-000000000000.md.tmp"));
      for (let round = 0; round < 20; round += 1) {
        // Setup before the barrier: the started task, its chat's task episode, and the next turn's entries.
        const task: Task = { ...STARTED, id: `t-0000000000${String(round).padStart(2, "0")}`, session: `agent-v${round}` };
        expect(await writeTask(zaki, task)).toEqual({ ok: true });
        const agent = { id: `agent-v${round}`, metadata: { "zaki-task": task.id } };
        timeline.addTurn(agent.id, "turn-1", [{ type: "user_message", text: "go" }]);
        await hook(fakeTurnAfterPayload(agent, "turn-1"), fakeHookContext(undefined, timeline.paseo));
        timeline.addTurn(agent.id, "turn-2", [{ type: "user_message", text: "and then" }]);
        const [, moved] = await Promise.all([
          hook(fakeTurnAfterPayload(agent, "turn-2"), fakeHookContext(undefined, timeline.paseo)),
          call("tasks.move", { id: task.id, target: "done" }),
        ]);
        expect(moved).toMatchObject({ ok: true, task: { id: task.id, status: "done" } });
        // The move's answer does not wait for its line: wait until both writes are visible, or report what was kept.
        const both = () => episodeOf(agent.id).some((episode) => episode.turns.includes("turn-2") && episode.verdict.length === 1);
        await vi.waitFor(() => expect(both()).toBe(true), { timeout: 5_000 }).catch(() => undefined);
        kept.push(episodeOf(agent.id).map((episode) => `${episode.turns.join(",")}|${episode.verdict.map((line) => line.to).join(",")}`).join(";"));
      }
    } finally {
      errors.mockRestore();
    }
    expect(kept).toEqual(Array.from({ length: 20 }, () => "turn-1,turn-2|done"));
  }, 120_000);
});

// BT-5i/T-0259 (INT-2, EPI-1): the interview's two calls through the entry against a folder setup wrote (their names
// are pinned by equality in server/settings.test.ts), and the session Start asked for, recorded by the entry's turn hook.
describe("the registered interview RPCs", () => {
  async function callWith(name: string, input: unknown, context: unknown): Promise<Record<string, unknown>> {
    const handler = server.handlers.get(name)!.handler as unknown as (input: unknown, context: unknown) => Promise<Record<string, unknown>>;
    return handler(input, context);
  }

  /** Sets up the Zaki folder with three chat episodes and one open question on each. */
  async function seedQuestions(): Promise<string> {
    const zaki = path.join(tmp, "Zaki");
    server.setSettingsValues("zaki", { folder: zaki });
    await call("setup.run", {});
    const month = path.join(zaki, "episodes", "2026-12");
    fs.mkdirSync(month, { recursive: true });
    const ids = ["e-0000000000f1", "e-0000000000f2", "e-0000000000f3"];
    for (const id of ids) {
      const episode = { ...newEpisode({ id, session: "agent-" + id, kind: "chat", task: null, project: null, title: "Chat " + id, started: "2026-12-10T10:00:00.000Z", trigger: { kind: "message", text: "go" } }), words: ["go"], turns: ["turn-1"] };
      fs.writeFileSync(path.join(month, id + ".md"), renderEpisode(episode));
    }
    const raised = await applyQuestionResult(
      fs.realpathSync(zaki),
      { raise: ids.map((episode) => ({ episode, reason: "no-reason" as const, task_type: null, text: `On Chat ${episode} you did it your way: is that how you always want it?` })), answered: [] },
      { live: new Set(ids), now: new Date() },
    );
    expect(raised.ok && raised.raised).toBe(3);
    return zaki;
  }

  it("interview.due answers not due with no question for a folder setup.run has just set up", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    expect(await call("interview.due", {})).toEqual({ ok: true, due: false, open: 0, agentId: null });
  });

  it("interview.start refuses as not-due through the entry and creates nothing", async () => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    await call("setup.run", {});
    const workspaces = createFakeWorkspaces();
    workspaces.agents.script({});
    const answer = await callWith("interview.start", {}, { paseo: workspaces.paseo });
    expect([answer.reason, workspaces.agents.count("create")]).toEqual(["not-due", 0]);
  });

  it("with 3 open questions interview.due is due, interview.start opens the session in General's folder, and its turn is recorded as an interview", async () => {
    const zaki = await seedQuestions();
    const due = await call("interview.due", {});
    const workspaces = createFakeWorkspaces();
    workspaces.agents.script({});
    const started = await callWith("interview.start", {}, { paseo: workspaces.paseo });
    const created = workspaces.agents.calls.find((entry) => entry.op === "create");
    if (created?.op !== "create") throw new Error("interview.start made no create call");
    const timeline = createFakeTimeline();
    const hook = server.hooks.find((entry) => entry.name === "agent.turn.after")!.handler as unknown as (payload: unknown, context: unknown) => Promise<unknown>;
    const agent = { id: "agent-1", title: "Zaki interview", metadata: created.options.metadata as Record<string, string> };
    // Each turn is added just before its hook: the hook reads only the newest turn.
    timeline.addTurn("agent-1", "turn-1", [{ type: "user_message", text: created.options.prompt }]);
    await hook(fakeTurnAfterPayload(agent, "turn-1"), fakeHookContext(undefined, timeline.paseo));
    timeline.addTurn("agent-1", "turn-2", [{ type: "user_message", text: "I do it that way on purpose" }]);
    await hook(fakeTurnAfterPayload(agent, "turn-2"), fakeHookContext(undefined, timeline.paseo));
    // The recorder files a turn under the month of the clock it runs on, so every month is read.
    const recorded = fs
      .readdirSync(path.join(zaki, "episodes"))
      .flatMap((month) => fs.readdirSync(path.join(zaki, "episodes", month)).map((name) => path.join(zaki, "episodes", month, name)))
      .map((file) => parseEpisodeFile(fs.readFileSync(file, "utf8")))
      .flatMap((parsed) => (parsed.ok && parsed.episode.session === "agent-1" ? [[parsed.episode.kind, parsed.episode.words]] : []));
    expect([
      due,
      started,
      created.options.cwd,
      Object.keys(created.options.metadata ?? {}),
      JSON.parse(fs.readFileSync(path.join(zaki, "state", "interview.json"), "utf8")).last.session,
      recorded,
      await call("interview.due", {}),
    ]).toEqual([
      { ok: true, due: true, open: 3, agentId: null },
      { ok: true, agentId: "agent-1", sessionTitle: "Zaki interview", created: true, asked: 3 },
      fs.realpathSync(path.join(zaki, "projects", "general")),
      ["zaki-interview"],
      "agent-1",
      [["interview", ["I do it that way on purpose"]]],
      { ok: true, due: false, open: 0, agentId: "agent-1" },
    ]);
  });

  it.each([["interview.due"], ["interview.start"]])("%s refuses an input that fails its schema through the entry", async (name) => {
    server.setSettingsValues("zaki", { folder: path.join(tmp, "Zaki") });
    const workspaces = createFakeWorkspaces();
    await expect(callWith(name, { extra: 1 }, { paseo: workspaces.paseo })).rejects.toMatchObject({ name: "ZodError" });
    expect([workspaces.calls, workspaces.agents.count("create")]).toEqual([[], 0]);
  });
});
