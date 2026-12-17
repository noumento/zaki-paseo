// GTH-10 (BT-1/T-0007): the notes of a run are listed by name only, from the run folder T-0012's
// resolveRunFolder approves, and only when that folder is a real folder. A run folder linked
// outside, another run's notes and a note's text never reach the answer.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import contribute from "../index.server";
import { notesListRpc } from "../shared/notes-list";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../shared/settings";
import { createListNotesHandler, listRunNotes } from "./notes-list";
import type { FolderResolution } from "./notes-read";
import { createFakeServer } from "./testing/fake-paseo";
import { stubPaseoHome, type SyntheticPaseoHome } from "./testing/paseo-home";

const POSIX_ONLY = process.platform === "win32";
// The source id of the seeded connector (SRC-5): with no connectors file, the settings' list seeds it.
const SOURCE = "notion";
const RUN_A = "20261201T120000Z-0000000a";
const RUN_B = "20261201T130000Z-0000000b";
const RUN_MISSING = "20261201T140000Z-0000000c";
const RUN_LINKED = "20261201T150000Z-0000000d";
const RUN_FILE = "20261201T160000Z-0000000e";
const BODY = "BODY-SENTINEL-T0007";
const VALID_NOTE = `---\nsource: ${SOURCE}\nsource_id: item-1\n---\n${BODY}\n`;

let tmp: string;
let runA: string;
let outside: string;

beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0007-")));
  const within = path.join(tmp, "sources", SOURCE);
  runA = path.join(within, RUN_A);
  outside = path.join(tmp, "outside");
  await fsp.mkdir(runA, { recursive: true });
  await fsp.mkdir(path.join(within, RUN_B), { recursive: true });
  await fsp.mkdir(outside, { recursive: true });
  // BT-5d/T-0177: Set up's record, so the folder is one set up before the upgrade (the SRC-5 seed's case).
  await fsp.mkdir(path.join(tmp, "state"));
  await fsp.writeFile(path.join(tmp, "state", "templates.json"), '{ "schema": 1, "files": {} }\n');
  await fsp.writeFile(path.join(runA, "good.md"), VALID_NOTE);
  await fsp.writeFile(path.join(runA, "bad.md"), `no frontmatter ${BODY}\n`);
  await fsp.writeFile(path.join(runA, "a b.md"), VALID_NOTE);
  await fsp.writeFile(path.join(runA, "notes.txt"), "not markdown\n");
  await fsp.mkdir(path.join(runA, "dir.md"));
  await fsp.writeFile(path.join(within, RUN_B, "other-run.md"), VALID_NOTE);
  await fsp.writeFile(path.join(within, RUN_FILE), VALID_NOTE);
  await fsp.writeFile(path.join(outside, "secret.md"), VALID_NOTE);
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

function settingsHandle(values: unknown) {
  const server = createFakeServer();
  const handle = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, values);
  return { server, handle };
}

function resolvingTo(folder: string) {
  const calls: string[] = [];
  const resolveFolder = (setting: string): FolderResolution => {
    calls.push(setting);
    return { ok: true, folder };
  };
  return { calls, resolveFolder };
}

function handlerFor(values: unknown) {
  const { handle } = settingsHandle(values);
  return createListNotesHandler({ settings: handle, resolveFolder: resolvingTo(tmp).resolveFolder });
}

const RUN_A_LISTING = () => ({
  ok: true,
  folder: runA,
  notes: [
    { file: "bad.md", valid: false, reason: "no frontmatter" },
    { file: "dir.md", valid: false, reason: "not a regular file" },
    { file: "good.md", valid: true, reason: null },
  ],
  unnamed: 1,
});

describe("listRunNotes", () => {
  it("listRunNotes lists each note by name with its validity, counts a badly named one without naming it, and returns the folder", async () => {
    expect(await listRunNotes(runA)).toEqual(RUN_A_LISTING());
  });

  it("listRunNotes answers not-found when the run folder is a plain file", async () => {
    expect(await listRunNotes(path.join(tmp, "sources", SOURCE, RUN_FILE))).toEqual({ ok: false, reason: "not-found" });
  });

  it("listRunNotes answers not-found when the run folder does not exist", async () => {
    expect(await listRunNotes(path.join(tmp, "sources", SOURCE, RUN_MISSING))).toEqual({ ok: false, reason: "not-found" });
  });
});

describe("createListNotesHandler", () => {
  it("the list-notes handler lists the run's notes when the source is switched on", async () => {
    await expect(handlerFor({ sources: [SOURCE] })({ source: SOURCE, runId: RUN_A })).resolves.toEqual(RUN_A_LISTING());
  });

  it("the list-notes handler never returns a note's text", async () => {
    const answer = await handlerFor({ sources: [SOURCE] })({ source: SOURCE, runId: RUN_A });
    expect([JSON.stringify(answer).includes(BODY), JSON.stringify(answer).includes("good.md")]).toEqual([false, true]);
  });

  it("the list-notes handler lists only the asked run's notes", async () => {
    await expect(handlerFor({ sources: [SOURCE] })({ source: SOURCE, runId: RUN_B })).resolves.toEqual({
      ok: true,
      folder: path.join(tmp, "sources", SOURCE, RUN_B),
      notes: [{ file: "other-run.md", valid: true, reason: null }],
      unnamed: 0,
    });
  });

  it("the list-notes handler answers not-found when the run folder is a plain file", async () => {
    await expect(handlerFor({ sources: [SOURCE] })({ source: SOURCE, runId: RUN_FILE })).resolves.toEqual({
      ok: false,
      reason: "not-found",
    });
  });

  it("the list-notes handler answers not-found when the run folder does not exist", async () => {
    await expect(handlerFor({ sources: [SOURCE] })({ source: SOURCE, runId: RUN_MISSING })).resolves.toEqual({
      ok: false,
      reason: "not-found",
    });
  });

  it.skipIf(POSIX_ONLY)("the list-notes handler refuses a run folder linked outside the source folder (POSIX only)", async () => {
    await fsp.symlink(outside, path.join(tmp, "sources", SOURCE, RUN_LINKED));
    const answer = await handlerFor({ sources: [SOURCE] })({ source: SOURCE, runId: RUN_LINKED });
    expect([answer, JSON.stringify(answer).includes("secret.md")]).toEqual([{ ok: false, reason: "outside-run-folder" }, false]);
  });

  it.skipIf(POSIX_ONLY)("the list-notes handler refuses a source folder linked elsewhere (POSIX only)", async () => {
    await fsp.rm(path.join(tmp, "sources", SOURCE), { recursive: true });
    await fsp.mkdir(path.join(outside, RUN_A));
    await fsp.symlink(outside, path.join(tmp, "sources", SOURCE));
    await expect(handlerFor({ sources: [SOURCE] })({ source: SOURCE, runId: RUN_A })).resolves.toEqual({
      ok: false,
      reason: "outside-run-folder",
    });
  });

  it("the list-notes handler refuses as source-off when the source is not switched on", async () => {
    await expect(handlerFor({ sources: [] })({ source: SOURCE, runId: RUN_A })).resolves.toEqual({ ok: false, reason: "source-off" });
  });

  // BT-5b/T-0123 (SRC-1, SRC-4): his switches come from the connectors store, never from the settings' list.
  const writeConnectors = async (content: string) => {
    await fsp.mkdir(path.join(tmp, "state"), { recursive: true });
    await fsp.writeFile(path.join(tmp, "state", "connectors.json"), content);
  };

  it("the list-notes handler refuses as source-off when the store has the connector switched off and the settings list it", async () => {
    await writeConnectors(JSON.stringify({ schema: 1, switchedOn: [], rulings: [] }));
    await expect(handlerFor({ sources: [SOURCE] })({ source: SOURCE, runId: RUN_A })).resolves.toEqual({ ok: false, reason: "source-off" });
  });

  it("the list-notes handler lists a run of a connector the store has switched on that the settings do not list", async () => {
    await writeConnectors(JSON.stringify({ schema: 1, switchedOn: ["claude_ai_Beta"], rulings: [] }));
    await fsp.mkdir(path.join(tmp, "sources", "beta", RUN_A), { recursive: true });
    await fsp.writeFile(path.join(tmp, "sources", "beta", RUN_A, "item-0001.md"), VALID_NOTE);
    const answer = await handlerFor({ sources: [SOURCE] })({ source: "beta", runId: RUN_A });
    expect(answer.ok && answer.notes.map((note) => note.file)).toEqual(["item-0001.md"]);
  });

  it("the list-notes handler refuses as connectors-unreadable when the connectors file cannot be read", async () => {
    await writeConnectors("{not json");
    await expect(handlerFor({ sources: [SOURCE] })({ source: SOURCE, runId: RUN_A })).resolves.toEqual({ ok: false, reason: "connectors-unreadable" });
  });

  // The GTH-16 ticket row: notes already on disk under page-id names stay counted and listed.
  it("the list-notes handler lists a note named by a page id, as notes written before BT-5b were", async () => {
    await fsp.writeFile(path.join(runA, "2f1c03fd-217f-8000-a1b2-c3d4e5f60718.md"), VALID_NOTE);
    const answer = await handlerFor({ sources: [SOURCE] })({ source: SOURCE, runId: RUN_A });
    expect(answer.ok && answer.notes.filter((note) => note.file === "2f1c03fd-217f-8000-a1b2-c3d4e5f60718.md")).toEqual([
      { file: "2f1c03fd-217f-8000-a1b2-c3d4e5f60718.md", valid: true, reason: null },
    ]);
  });

  it("the list-notes handler refuses as settings-invalid with the reader's message when the settings are invalid", async () => {
    const { server, handle } = settingsHandle({ sources: [SOURCE] });
    server.setSettingsInvalid(ZAKI_SETTINGS_ID, "sentinel-broken");
    const handler = createListNotesHandler({ settings: handle, resolveFolder: resolvingTo(tmp).resolveFolder });
    await expect(handler({ source: SOURCE, runId: RUN_A })).resolves.toEqual({
      ok: false,
      reason: "settings-invalid",
      message: "The Zaki settings are invalid (sentinel-broken). Open Zaki's settings and save them again.",
    });
  });

  it("the list-notes handler refuses as settings-invalid with the resolver's message and passes it the folder setting", async () => {
    const { handle } = settingsHandle({ folder: "/sentinel/zaki-setting", sources: [SOURCE] });
    const calls: string[] = [];
    const handler = createListNotesHandler({
      settings: handle,
      resolveFolder: (setting) => {
        calls.push(setting);
        return { ok: false, message: "sentinel folder message" };
      },
    });
    const answer = await handler({ source: SOURCE, runId: RUN_A });
    expect([answer, calls]).toEqual([{ ok: false, reason: "settings-invalid", message: "sentinel folder message" }, ["/sentinel/zaki-setting"]]);
  });

  it.each([
    { label: "run id climbs out", input: { source: SOURCE, runId: "../" + RUN_A } },
    { label: "run id is not a run id", input: { source: SOURCE, runId: "latest" } },
    { label: "source climbs out", input: { source: "..", runId: RUN_A } },
    { label: "input has an extra key", input: { source: SOURCE, runId: RUN_A, folder: "/" } },
  ])("the list-notes handler throws before listing when the $label", async ({ input }) => {
    const { handle } = settingsHandle({ sources: [SOURCE] });
    const resolver = resolvingTo(tmp);
    await expect(createListNotesHandler({ settings: handle, resolveFolder: resolver.resolveFolder })(input)).rejects.toThrow();
    expect(resolver.calls).toEqual([]);
  });
});

describe("server registration of notes.list", () => {
  let paseoHome: SyntheticPaseoHome;
  beforeEach(() => {
    paseoHome = stubPaseoHome();
  });
  afterEach(() => {
    paseoHome.restore();
  });

  it("the registered notes.list handler lists a run through setup's folder resolver", async () => {
    const server = createFakeServer();
    contribute(server);
    server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: tmp, sources: [SOURCE] });
    const handler = server.handlers.get("notes.list")?.handler as (input: unknown) => Promise<unknown>;
    await expect(handler({ source: SOURCE, runId: RUN_A })).resolves.toEqual(RUN_A_LISTING());
  });

  it("the registered notes.list handler refuses a relative folder setting with setup's message", async () => {
    const server = createFakeServer();
    contribute(server);
    server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: "relative-zaki", sources: [SOURCE] });
    const handler = server.handlers.get("notes.list")?.handler as (input: unknown) => Promise<{ reason?: string; message?: string }>;
    const result = await handler({ source: SOURCE, runId: RUN_A });
    expect([result.reason, result.message?.startsWith("The Zaki folder setting must be a full path")]).toEqual(["settings-invalid", true]);
  });

  it("contribute registers the notesListRpc contract under notes.list when the server loads", () => {
    const server = createFakeServer();
    contribute(server);
    expect(server.handlers.get("notes.list")?.contract).toBe(notesListRpc);
  });
});
