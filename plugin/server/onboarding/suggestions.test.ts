// ONB-7, ONB-8 (BT-5/T-0115): the suggestions an onboarding run leaves, and his accept or skip of each.
// Real temporary Zaki folders, set up from the templates, with synthetic content only. Every expected
// sentence and file is typed out here, never built from the module under test.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import { nodeIo, runSetup } from "../setup";
import { TEMPLATES } from "../templates/registry";
import { addCustomType, type AddTypeResult } from "../ontology/write";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { createFakeServer } from "../testing/fake-paseo";
import type { FolderResolution } from "../notes-read";
import {
  acceptSuggestion,
  createSuggestionHandlers,
  ingestOnboardingResult,
  nodeSuggestionsDeps,
  skipSuggestion,
  type SuggestionsDeps,
} from "./suggestions";

const posixIt = it.skipIf(process.platform === "win32");

const RUN_ID = "20261205T100000Z-00000001";
const RUN_ID_2 = "20261206T100000Z-00000001";
const NOW = new Date("2026-12-05T10:20:00.000Z");
const MAX = 256 * 1024;

const RESULT_NOT_USABLE = "the result file is not in the shape Zaki expects, so no suggestion was kept";
const STORE_UNREADABLE = "Zaki cannot read its suggestions file (state/ontology-suggestions.json), so no suggestion was kept";
const STORE_UNSAVED = "Zaki could not save the suggestions file, so no suggestion was kept";
const UNREADABLE = {
  ok: false,
  reason: "suggestions-unreadable",
  message:
    "Suggested page types are paused: Zaki cannot read its suggestions file (state/ontology-suggestions.json in the Zaki folder). Onboarding keeps no new suggestion until that file is a plain file Zaki can read.",
};
const NOT_OPEN = { ok: false, reason: "suggestion-not-open", message: "This suggestion was already accepted or skipped, or is no longer in the suggestions file." };
const UNWRITABLE = { ok: false, reason: "unwritable", message: "Zaki could not save the suggestions file, so nothing was changed." };

const SOURCE = { title: "Quote for the shop fit-out", url: "https://www.notion.so/2f1c03fd217f8000a1b2c3d4e5f60718" };
const CLIENT = {
  id: "client",
  heading: "Clients",
  description: "A business he does paid work for.",
  reason: "Pages in every period track work for named businesses.",
  sources: [SOURCE],
};
const VENDOR = { id: "vendor", heading: "Vendors", description: "A supplier the business buys from.", reason: "Orders recur.", sources: [SOURCE] };
const BAD = { ...CLIENT, id: "Bad" };

let tmp: string;
let zaki: string;

beforeEach(async () => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zaki-t0115-suggest-")));
  zaki = path.join(tmp, "Zaki");
  fs.mkdirSync(zaki);
  const setup = await runSetup(zaki, TEMPLATES, nodeIo);
  if (setup.state !== "ok") throw new Error("setup failed in the fixture");
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const at = (rel: string) => path.join(zaki, ...rel.split("/"));
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
/** A file's bytes as a hash, or "<missing>", so a file the subject failed to write fails an assertion. */
const hashOf = (rel: string) => (fs.existsSync(at(rel)) ? sha256(fs.readFileSync(at(rel))) : "<missing>");
const store = () => (fs.existsSync(at("state/ontology-suggestions.json")) ? JSON.parse(fs.readFileSync(at("state/ontology-suggestions.json"), "utf8")) : "<missing>");
const ontology = () => (fs.existsSync(at("state/ontology.json")) ? JSON.parse(fs.readFileSync(at("state/ontology.json"), "utf8")) : "<missing>");
const resultRel = (runId = RUN_ID) => `onboarding-runs/${runId}/result.json`;

function writeResult(suggestions: unknown[], runId = RUN_ID) {
  fs.mkdirSync(at(`onboarding-runs/${runId}`), { recursive: true });
  fs.writeFileSync(at(resultRel(runId)), JSON.stringify({ status: "finished", run_id: runId, suggestions }));
}
const stored = (s: object, status: string, runId = RUN_ID) => ({ ...s, status, run_id: runId, created: NOW.toISOString() });
/** A skipped or accepted suggestion as the file keeps it: its id, status, run and time only (rt1 B1). */
const closed = (id: string, status: string, runId = RUN_ID) => ({ id, status, run_id: runId, created: NOW.toISOString() });
function seedStore(suggestions: unknown[]) {
  fs.mkdirSync(at("state"), { recursive: true });
  fs.writeFileSync(at("state/ontology-suggestions.json"), JSON.stringify({ schema: 1, suggestions }, null, 2) + "\n");
}

const deps = (over: Partial<SuggestionsDeps> = {}): SuggestionsDeps => ({ ...nodeSuggestionsDeps, now: () => NOW, ...over });

describe("ONB-7: ingestOnboardingResult keeps the valid suggestions of a finished run", () => {
  it("ingestOnboardingResult saves each valid suggestion as open and counts the dropped one", async () => {
    writeResult([CLIENT, BAD, VENDOR]);
    expect([await ingestOnboardingResult(zaki, RUN_ID, MAX, deps()), store()]).toEqual([
      { ok: true, kept: 2, dropped: 1 },
      { schema: 1, suggestions: [stored(CLIENT, "open"), stored(VENDOR, "open")] },
    ]);
  });

  it("ingestOnboardingResult writes no suggestions file when it keeps nothing", async () => {
    writeResult([BAD]);
    expect([await ingestOnboardingResult(zaki, RUN_ID, MAX, deps()), store()]).toEqual([{ ok: true, kept: 0, dropped: 1 }, "<missing>"]);
  });

  it.each([
    ["open from an earlier run", "open"],
    ["skipped before", "skipped"],
    ["accepted before", "accepted"],
  ])("ingestOnboardingResult drops a suggestion whose id is %s and keeps the others", async (_name, status) => {
    const earlier = status === "open" ? stored({ ...VENDOR, heading: "Old vendors" }, status, RUN_ID_2) : closed("vendor", status, RUN_ID_2);
    seedStore([earlier]);
    writeResult([CLIENT, { ...VENDOR, id: "vendor" }]);
    expect([await ingestOnboardingResult(zaki, RUN_ID, MAX, deps()), store().suggestions]).toEqual([
      { ok: true, kept: 1, dropped: 1 },
      [earlier, stored(CLIENT, "open")],
    ]);
  });

  it("ingestOnboardingResult drops a suggestion whose id is already a custom type in the ontology file", async () => {
    const added = await addCustomType(zaki, { id: "vendor", heading: "Vendors", description: "A supplier." });
    writeResult([CLIENT, VENDOR]);
    expect([added.state, await ingestOnboardingResult(zaki, RUN_ID, MAX, deps()), store().suggestions]).toEqual([
      "added",
      { ok: true, kept: 1, dropped: 1 },
      [stored(CLIENT, "open")],
    ]);
  });

  it("ingestOnboardingResult drops a suggestion whose id is a default type", async () => {
    writeResult([CLIENT, { ...VENDOR, id: "meeting" }]);
    expect(await ingestOnboardingResult(zaki, RUN_ID, MAX, deps())).toEqual({ ok: true, kept: 1, dropped: 1 });
  });

  it.each([
    ["the heading", { ...VENDOR, heading: "Password: hunter2-ZAKI-0115" }],
    ["the description", { ...VENDOR, description: "Password: hunter2-ZAKI-0115" }],
    ["the reason", { ...VENDOR, reason: "Password: hunter2-ZAKI-0115" }],
    ["a source title", { ...VENDOR, sources: [{ ...SOURCE, title: "Password: hunter2-ZAKI-0115" }] }],
    ["a source link", { ...VENDOR, sources: [{ ...SOURCE, url: "https://x.test/p?token=ghp_abcdefghijklmnopqrstuvwxyz0123456789" }] }],
  ])("ingestOnboardingResult drops a suggestion with a secret in %s and keeps the others", async (_name, secret) => {
    writeResult([CLIENT, secret]);
    expect([await ingestOnboardingResult(zaki, RUN_ID, MAX, deps()), store().suggestions]).toEqual([{ ok: true, kept: 1, dropped: 1 }, [stored(CLIENT, "open")]]);
  });

  it.each([
    [
      "another run's id",
      () => {
        writeResult([CLIENT], RUN_ID_2);
        fs.renameSync(at(`onboarding-runs/${RUN_ID_2}`), at(`onboarding-runs/${RUN_ID}`));
      },
    ],
    [
      "text that is not JSON",
      () => {
        fs.mkdirSync(at(`onboarding-runs/${RUN_ID}`), { recursive: true });
        fs.writeFileSync(at(resultRel()), "{ not json");
      },
    ],
    [
      "no result file",
      () => {
        fs.mkdirSync(at(`onboarding-runs/${RUN_ID}`), { recursive: true });
      },
    ],
    [
      // Valid JSON padded past the cap: a read that stops at the cap would still parse, so only the cap refuses it.
      "a result file over the cap",
      () => {
        fs.mkdirSync(at(`onboarding-runs/${RUN_ID}`), { recursive: true });
        fs.writeFileSync(at(resultRel()), JSON.stringify({ status: "finished", run_id: RUN_ID, suggestions: [CLIENT] }) + " ".repeat(MAX));
      },
    ],
  ])("ingestOnboardingResult refuses %s with a fixed sentence and writes nothing", async (_name, arrange) => {
    arrange();
    expect([await ingestOnboardingResult(zaki, RUN_ID, MAX, deps()), store()]).toEqual([{ ok: false, reason: RESULT_NOT_USABLE }, "<missing>"]);
  });

  posixIt("ingestOnboardingResult refuses a result file that is a link (POSIX only)", async () => {
    fs.mkdirSync(at(`onboarding-runs/${RUN_ID_2}`), { recursive: true });
    fs.writeFileSync(at(resultRel(RUN_ID_2)), JSON.stringify({ status: "finished", run_id: RUN_ID, suggestions: [CLIENT] }));
    fs.mkdirSync(at(`onboarding-runs/${RUN_ID}`));
    fs.symlinkSync(at(resultRel(RUN_ID_2)), at(resultRel()));
    expect([await ingestOnboardingResult(zaki, RUN_ID, MAX, deps()), store()]).toEqual([{ ok: false, reason: RESULT_NOT_USABLE }, "<missing>"]);
  });

  posixIt("ingestOnboardingResult refuses a result file with a second name (POSIX only)", async () => {
    writeResult([CLIENT]);
    fs.linkSync(at(resultRel()), at("wiki/planted.json"));
    expect([await ingestOnboardingResult(zaki, RUN_ID, MAX, deps()), store()]).toEqual([{ ok: false, reason: RESULT_NOT_USABLE }, "<missing>"]);
  });

  posixIt("ingestOnboardingResult refuses a run folder that is a link to another folder (POSIX only)", async () => {
    fs.mkdirSync(at("wiki/topic/elsewhere"), { recursive: true });
    fs.writeFileSync(at("wiki/topic/elsewhere/result.json"), JSON.stringify({ status: "finished", run_id: RUN_ID, suggestions: [CLIENT] }));
    fs.mkdirSync(at("onboarding-runs"));
    fs.symlinkSync(at("wiki/topic/elsewhere"), at(`onboarding-runs/${RUN_ID}`));
    expect([await ingestOnboardingResult(zaki, RUN_ID, MAX, deps()), store()]).toEqual([{ ok: false, reason: RESULT_NOT_USABLE }, "<missing>"]);
  });

  it("ingestOnboardingResult refuses, and leaves the file byte-identical, when the suggestions file does not parse", async () => {
    fs.mkdirSync(at("state"), { recursive: true });
    fs.writeFileSync(at("state/ontology-suggestions.json"), "{ skipped ids live here");
    const before = hashOf("state/ontology-suggestions.json");
    writeResult([CLIENT]);
    expect([await ingestOnboardingResult(zaki, RUN_ID, MAX, deps()), hashOf("state/ontology-suggestions.json")]).toEqual([
      { ok: false, reason: STORE_UNREADABLE },
      before,
    ]);
  });

  posixIt("ingestOnboardingResult refuses when state/ is a link to a folder inside the Zaki folder (POSIX only)", async () => {
    fs.mkdirSync(at("wiki/topic/state"), { recursive: true });
    fs.rmSync(at("state"), { recursive: true, force: true });
    fs.symlinkSync(at("wiki/topic/state"), at("state"));
    writeResult([CLIENT]);
    expect([await ingestOnboardingResult(zaki, RUN_ID, MAX, deps()), fs.readdirSync(at("wiki/topic/state"))]).toEqual([{ ok: false, reason: STORE_UNREADABLE }, []]);
  });

  it("ingestOnboardingResult answers a fixed sentence when the suggestions file cannot be saved", async () => {
    const failingRename: StoreFs = { ...nodeStoreFs, rename: async () => Promise.reject(Object.assign(new Error("no"), { code: "EACCES" })) };
    writeResult([CLIENT]);
    expect([await ingestOnboardingResult(zaki, RUN_ID, MAX, deps({ fs: failingRename })), store()]).toEqual([{ ok: false, reason: STORE_UNSAVED }, "<missing>"]);
  });
});

describe("ONB-8: accept adds the type, then closes the suggestion", () => {
  it("acceptSuggestion with an edited heading adds the type with his heading and closes the suggestion", async () => {
    seedStore([stored(CLIENT, "open"), stored(VENDOR, "open")]);
    const answer = await acceptSuggestion(zaki, "client", { heading: "Customers" }, deps());
    expect([answer, ontology(), store().suggestions, fs.existsSync(at("wiki/client")) && fs.lstatSync(at("wiki/client")).isDirectory()]).toEqual([
      { ok: true, type: { id: "client", heading: "Customers", description: CLIENT.description }, page: "written", pageMessage: null, closed: true },
      { schema: 1, types: [{ id: "client", heading: "Customers", description: CLIENT.description }] },
      [closed("client", "accepted"), stored(VENDOR, "open")],
      true,
    ]);
  });

  it("acceptSuggestion puts his heading and description in ontology.md and never the reason or a source", async () => {
    seedStore([stored({ ...CLIENT, reason: "REASON-SENTINEL-0115", sources: [{ title: "TITLE-SENTINEL-0115", url: "https://x.test/URL-SENTINEL-0115" }] }, "open")]);
    await acceptSuggestion(zaki, "client", { heading: "Customers", description: "DESCRIPTION-EDIT-0115" }, deps());
    const page = fs.existsSync(at("ontology.md")) ? fs.readFileSync(at("ontology.md"), "utf8") : "<missing>";
    expect([page.includes("`Customers`"), page.includes("`DESCRIPTION-EDIT-0115`"), /SENTINEL-0115/.test(page), /SENTINEL-0115/.test(JSON.stringify(ontology()))]).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it.each([
    ["a heading with a line break", { heading: "Customers\nand more" }, "bad-heading", "A type's heading must be one line of at most 40 characters. Nothing was changed."],
    ["a heading of 41 characters", { heading: "h".repeat(41) }, "bad-heading", "A type's heading must be one line of at most 40 characters. Nothing was changed."],
    ["a blank description", { description: "  " }, "bad-description", "A type's description must be one line of at most 200 characters. Nothing was changed."],
  ])("acceptSuggestion of an edit with %s says why and changes nothing", async (_name, edits, refusal, message) => {
    seedStore([stored(CLIENT, "open")]);
    const before = [hashOf("state/ontology-suggestions.json"), hashOf("ontology.md"), hashOf("state/ontology.json"), fs.existsSync(at("wiki/client"))];
    const answer = await acceptSuggestion(zaki, "client", edits, deps());
    expect([answer, [hashOf("state/ontology-suggestions.json"), hashOf("ontology.md"), hashOf("state/ontology.json"), fs.existsSync(at("wiki/client"))]]).toEqual([
      { ok: false, reason: "type-refused", refusal, message },
      before,
    ]);
  });

  it("acceptSuggestion leaves the suggestion open when the writer fails", async () => {
    seedStore([stored(CLIENT, "open")]);
    const failing = async (): Promise<AddTypeResult> => ({ state: "failed", message: "WRITER-FAILED-0115" });
    expect([await acceptSuggestion(zaki, "client", {}, deps({ addType: failing })), store().suggestions[0].status]).toEqual([
      { ok: false, reason: "type-failed", message: "WRITER-FAILED-0115" },
      "open",
    ]);
  });

  it("acceptSuggestion answers the writer's page message when ontology.md could not be written, and closes the suggestion", async () => {
    seedStore([stored(CLIENT, "open")]);
    const type = { id: "client", heading: "Clients", description: CLIENT.description };
    const pageFailed = async (): Promise<AddTypeResult> => ({ state: "added", type, types: [type], page: "failed", message: "PAGE-FAILED-0115" });
    expect([await acceptSuggestion(zaki, "client", {}, deps({ addType: pageFailed })), store().suggestions[0].status]).toEqual([
      { ok: true, type, page: "failed", pageMessage: "PAGE-FAILED-0115", closed: true },
      "accepted",
    ]);
  });

  it("acceptSuggestion answers closed false when the type was added but the suggestions file could not be saved", async () => {
    seedStore([stored(CLIENT, "open")]);
    const failingRename: StoreFs = { ...nodeStoreFs, rename: async () => Promise.reject(Object.assign(new Error("no"), { code: "EACCES" })) };
    const answer = await acceptSuggestion(zaki, "client", {}, deps({ fs: failingRename }));
    expect([answer, JSON.stringify(ontology()), store().suggestions[0].status]).toEqual([
      { ok: true, type: { id: "client", heading: "Clients", description: CLIENT.description }, page: "written", pageMessage: null, closed: false },
      JSON.stringify({ schema: 1, types: [{ id: "client", heading: "Clients", description: CLIENT.description }] }),
      "open",
    ]);
  });

  it("acceptSuggestion passes only the id, heading and description to the writer", async () => {
    seedStore([stored(CLIENT, "open")]);
    const seen: unknown[] = [];
    const recording = async (_root: string, candidate: unknown): Promise<AddTypeResult> => {
      seen.push(candidate);
      return { state: "failed", message: "x" };
    };
    await acceptSuggestion(zaki, "client", { description: "His words." }, deps({ addType: recording }));
    expect(seen).toEqual([{ id: "client", heading: "Clients", description: "His words." }]);
  });
});

describe("ONB-8: accept and skip refuse what is not open", () => {
  it.each([
    ["skipped", [closed("client", "skipped")]],
    ["accepted", [closed("client", "accepted")]],
    ["unknown", [stored(VENDOR, "open")]],
  ])("acceptSuggestion and skipSuggestion of a %s id answer not open and change nothing", async (_name, seeded) => {
    seedStore(seeded);
    const before = hashOf("state/ontology-suggestions.json");
    expect([await acceptSuggestion(zaki, "client", {}, deps()), await skipSuggestion(zaki, "client", deps()), hashOf("state/ontology-suggestions.json"), ontology()]).toEqual([
      NOT_OPEN,
      NOT_OPEN,
      before,
      "<missing>",
    ]);
  });

  it("acceptSuggestion and skipSuggestion refuse, and leave the file byte-identical, when the suggestions file does not parse", async () => {
    fs.mkdirSync(at("state"), { recursive: true });
    fs.writeFileSync(at("state/ontology-suggestions.json"), "{ skipped ids live here");
    const before = hashOf("state/ontology-suggestions.json");
    expect([await acceptSuggestion(zaki, "client", {}, deps()), await skipSuggestion(zaki, "client", deps()), hashOf("state/ontology-suggestions.json"), ontology()]).toEqual([
      UNREADABLE,
      UNREADABLE,
      before,
      "<missing>",
    ]);
  });
});

describe("ONB-8: skip marks a suggestion skipped for good", () => {
  it("skipSuggestion marks it skipped, and the next run's suggestion with the same id is dropped", async () => {
    seedStore([stored(CLIENT, "open"), stored(VENDOR, "open")]);
    const skipped = await skipSuggestion(zaki, "client", deps());
    writeResult([{ ...CLIENT, heading: "Clients again" }, { ...VENDOR, id: "supplier" }], RUN_ID_2);
    const ingested = await ingestOnboardingResult(zaki, RUN_ID_2, MAX, deps());
    expect([skipped, ingested, store().suggestions]).toEqual([
      { ok: true },
      { ok: true, kept: 1, dropped: 1 },
      [closed("client", "skipped"), stored(VENDOR, "open"), stored({ ...VENDOR, id: "supplier" }, "open", RUN_ID_2)],
    ]);
  });

  it("ingestOnboardingResult refuses a run that would take the suggestions file past its cap, and skip still works and makes room (rt1 B1)", async () => {
    // The largest suggestion every check passes: CJK text at each cap, five sources with the longest links.
    const huge = (id: string) => ({
      id,
      heading: "界".repeat(40),
      description: "界".repeat(200),
      reason: "界".repeat(300),
      sources: Array.from({ length: 5 }, () => ({ title: "界".repeat(200), url: "https://" + "界".repeat(1992) })),
    });
    const runIds = [1, 2, 3, 4, 5].map((n) => `20261205T10000${n}Z-00000001`);
    const answers = [];
    for (const [n, runId] of runIds.entries()) {
      writeResult([1, 2, 3, 4, 5, 6].map((k) => huge(`kind-${String.fromCharCode(96 + n + 1)}${String.fromCharCode(96 + k)}`)), runId);
      answers.push(await ingestOnboardingResult(zaki, runId, MAX, deps()));
    }
    const full = hashOf("state/ontology-suggestions.json");
    const skipped = await skipSuggestion(zaki, "kind-aa", deps());
    const size = fs.statSync(at("state/ontology-suggestions.json")).size;
    expect([
      answers,
      full === "<missing>",
      skipped,
      size <= 1024 * 1024,
      (await createSuggestionHandlers(handlerDepsAt(zaki), deps()).list({})).ok,
    ]).toEqual([
      [
        { ok: true, kept: 6, dropped: 0 },
        { ok: true, kept: 6, dropped: 0 },
        { ok: true, kept: 6, dropped: 0 },
        { ok: true, kept: 6, dropped: 0 },
        { ok: false, reason: "Zaki's suggestions file is full, so no suggestion was kept. Accept or skip the suggestions waiting, then shape your brain again." },
      ],
      false,
      { ok: true },
      true,
      true,
    ]);
  });

  it("skipSuggestion answers unwritable and leaves the suggestion open when the file cannot be saved", async () => {
    seedStore([stored(CLIENT, "open")]);
    const failingRename: StoreFs = { ...nodeStoreFs, rename: async () => Promise.reject(Object.assign(new Error("no"), { code: "EACCES" })) };
    expect([await skipSuggestion(zaki, "client", deps({ fs: failingRename })), store().suggestions[0].status]).toEqual([UNWRITABLE, "open"]);
  });
});

function handlerDepsAt(folder: string) {
  const server = createFakeServer();
  const settings = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, {});
  return { settings, resolveFolder: (): FolderResolution => ({ ok: true, folder }) };
}

describe("the suggestions handlers", () => {
  function handlerDeps(folder: FolderResolution = { ok: true, folder: "" }) {
    const server = createFakeServer();
    const settings = server.registerSettings(zakiSettings);
    server.setSettingsValues(ZAKI_SETTINGS_ID, {});
    return { settings, resolveFolder: (): FolderResolution => (folder.ok ? { ok: true, folder: zaki } : folder) };
  }

  it("onboarding.suggestions.list answers the open suggestions only, in stored order", async () => {
    seedStore([closed("client", "skipped"), stored(VENDOR, "open"), closed("supplier", "accepted"), stored({ ...CLIENT, id: "buyer" }, "open")]);
    expect(await createSuggestionHandlers(handlerDeps(), deps()).list({})).toEqual({
      ok: true,
      suggestions: [stored(VENDOR, "open"), stored({ ...CLIENT, id: "buyer" }, "open")],
    });
  });

  it("onboarding.suggestions.list answers an empty list when there is no suggestions file", async () => {
    expect(await createSuggestionHandlers(handlerDeps(), deps()).list({})).toEqual({ ok: true, suggestions: [] });
  });

  it("onboarding.suggestions.list answers unreadable for a suggestions file that does not parse", async () => {
    fs.mkdirSync(at("state"), { recursive: true });
    fs.writeFileSync(at("state/ontology-suggestions.json"), "[]");
    expect(await createSuggestionHandlers(handlerDeps(), deps()).list({})).toEqual(UNREADABLE);
  });

  it("each suggestions handler answers settings-invalid when the Zaki folder cannot be found", async () => {
    const calls = createSuggestionHandlers(handlerDeps({ ok: false, message: "no folder" }), deps());
    expect([await calls.list({}), await calls.accept({ id: "client" }), await calls.skip({ id: "client" })]).toEqual([
      { ok: false, reason: "settings-invalid" },
      { ok: false, reason: "settings-invalid" },
      { ok: false, reason: "settings-invalid" },
    ]);
  });

  it("onboarding.suggestions.accept and skip act through their handlers", async () => {
    seedStore([stored(CLIENT, "open"), stored(VENDOR, "open")]);
    const calls = createSuggestionHandlers(handlerDeps(), deps());
    const accepted = await calls.accept({ id: "client", heading: "Customers", description: "His words." });
    expect([accepted, await calls.skip({ id: "vendor" }), store().suggestions.map((s: { status: string }) => s.status)]).toEqual([
      { ok: true, type: { id: "client", heading: "Customers", description: "His words." }, page: "written", pageMessage: null, closed: true },
      { ok: true },
      ["accepted", "skipped"],
    ]);
  });

  it.each([["../x"], ["Client"], ["c"], [""]])("the accept and skip handlers refuse the id %j before reading any file", async (id) => {
    const calls = createSuggestionHandlers(handlerDeps(), deps());
    await expect(calls.accept({ id })).rejects.toMatchObject({ name: "ZodError" });
    await expect(calls.skip({ id })).rejects.toMatchObject({ name: "ZodError" });
  });

  it("the handlers refuse an input with an extra key or an edit over 1000 characters", async () => {
    const calls = createSuggestionHandlers(handlerDeps(), deps());
    await expect(calls.list({ status: "open" })).rejects.toMatchObject({ name: "ZodError" });
    await expect(calls.accept({ id: "client", reason: "x" })).rejects.toMatchObject({ name: "ZodError" });
    await expect(calls.accept({ id: "client", heading: "h".repeat(1001) })).rejects.toMatchObject({ name: "ZodError" });
    await expect(calls.skip({ id: "client", heading: "x" })).rejects.toMatchObject({ name: "ZodError" });
  });
});
