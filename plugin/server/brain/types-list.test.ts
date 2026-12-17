// BT-5/T-0113: brain.types.list (ONB-5, ONB-2). The handler parses its empty input, takes the Zaki
// folder from setup's check and answers the ontology reader's list: the default types under their fixed
// headings, then his custom types under theirs, in the file's order, with the reader's status. Real
// temporary folders with synthetic content only.
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import contribute from "../../index.server";
import { brainTypesListRpc } from "../../shared/brain-rpc";
import { DEFAULT_TYPE_HEADINGS } from "../../shared/ontology";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { FolderResolution } from "../notes-read";
import { DEFAULT_TYPE_IDS } from "../ontology/read";
import { createFakeServer } from "../testing/fake-paseo";
import { stubPaseoHome, type SyntheticPaseoHome } from "../testing/paseo-home";
import { createListBrainTypesHandler } from "./types-list";

/** The default types and headings, typed by hand from the TRD's list and the screen's headings. */
const DEFAULTS = [
  { id: "person", heading: "People" },
  { id: "company", heading: "Companies" },
  { id: "project", heading: "Projects" },
  { id: "meeting", heading: "Meetings" },
  { id: "topic", heading: "Topics" },
  { id: "decision", heading: "Decisions" },
];
const DEAL = { id: "deal", heading: "Deals", description: "A sale he is working on, with its buyer and stage" };
const FUND = { id: "fund", heading: "Funds we track", description: "An investment fund he follows" };

let tmp: string;
let zaki: string;

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), "zaki-t0113-types-")));
  zaki = path.join(tmp, "Zaki");
  await mkdir(path.join(zaki, "state"), { recursive: true });
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const writeOntology = (folder: string, value: unknown) => writeFile(path.join(folder, "state", "ontology.json"), JSON.stringify(value));

function handler(resolveFolder: () => FolderResolution = () => ({ ok: true, folder: zaki })) {
  const server = createFakeServer();
  const handle = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: "/sentinel" });
  return createListBrainTypesHandler({ settings: handle, resolveFolder });
}

describe("the default headings (ONB-5)", () => {
  it("DEFAULT_TYPE_HEADINGS has a heading for each default type, in the reader's order", () => {
    expect(Object.keys(DEFAULT_TYPE_HEADINGS)).toEqual([...DEFAULT_TYPE_IDS]);
  });
});

describe("brain.types.list answers the reader's list with headings (ONB-5)", () => {
  it("the types handler answers the six defaults then deal and fund in the file's order with their headings", async () => {
    await writeOntology(zaki, { schema: 1, types: [DEAL, FUND] });
    await expect(handler()({})).resolves.toEqual({
      ok: true,
      status: "valid",
      types: [...DEFAULTS, { id: "deal", heading: "Deals" }, { id: "fund", heading: "Funds we track" }],
    });
  });

  it("the types handler keeps the file's order when fund was accepted before deal", async () => {
    await writeOntology(zaki, { schema: 1, types: [FUND, DEAL] });
    const answer = await handler()({});
    expect(answer.ok ? answer.types.map((type) => type.id) : answer).toEqual([...DEFAULT_TYPE_IDS, "fund", "deal"]);
  });

  it("the types handler answers the defaults with status no-file when there is no ontology file", async () => {
    await expect(handler()({})).resolves.toEqual({ ok: true, status: "no-file", types: DEFAULTS });
  });

  it("the types handler reads the folder setup resolves, not another", async () => {
    const other = path.join(tmp, "Other");
    await mkdir(path.join(other, "state"), { recursive: true });
    await writeOntology(other, { schema: 1, types: [FUND] });
    await writeOntology(zaki, { schema: 1, types: [DEAL] });
    await expect(handler(() => ({ ok: true, folder: other }))({})).resolves.toEqual({
      ok: true,
      status: "valid",
      types: [...DEFAULTS, { id: "fund", heading: "Funds we track" }],
    });
  });

  it("the types handler reads the file afresh on every call", async () => {
    const h = handler();
    await h({});
    await writeOntology(zaki, { schema: 1, types: [DEAL] });
    await expect(h({})).resolves.toEqual({ ok: true, status: "valid", types: [...DEFAULTS, { id: "deal", heading: "Deals" }] });
  });

  it("the types handler's answer passes the contract's output schema", async () => {
    await writeOntology(zaki, { schema: 1, types: [DEAL, FUND] });
    expect(brainTypesListRpc.output.safeParse(await handler()({})).success).toBe(true);
  });

  it("the types handler refuses as settings-invalid with no message when the folder cannot be resolved", async () => {
    await expect(handler(() => ({ ok: false, message: `The folder ${tmp} sentinel` }))({})).resolves.toEqual({ ok: false, reason: "settings-invalid" });
  });

  it.each([
    { label: "carries a folder", input: { folder: "/etc" } },
    { label: "is not an object", input: "types" },
  ])("the types handler throws when its input $label", async ({ input }) => {
    await expect(handler()(input)).rejects.toThrow();
  });
});

describe("brain.types.list falls back to the defaults, whole, for an unreadable file (ONB-2)", () => {
  it.each([
    { label: "does not parse", text: "{ not json" },
    { label: "holds a valid type beside an invalid one", text: JSON.stringify({ schema: 1, types: [DEAL, { ...FUND, id: "con" }] }) },
    { label: "holds a type that takes a default id", text: JSON.stringify({ schema: 1, types: [DEAL, { ...FUND, id: "Person" }] }) },
  ])("the types handler answers the defaults only with status unreadable when the file $label", async ({ text }) => {
    await writeFile(path.join(zaki, "state", "ontology.json"), text);
    await expect(handler()({})).resolves.toEqual({ ok: true, status: "unreadable", types: DEFAULTS });
  });
});

describe("server registration of brain.types.list (ONB-5)", () => {
  let paseoHome: SyntheticPaseoHome;
  beforeEach(() => {
    paseoHome = stubPaseoHome();
  });
  afterEach(() => {
    paseoHome.restore();
  });

  it("contribute registers the brainTypesListRpc contract under brain.types.list", () => {
    const server = createFakeServer();
    contribute(server);
    expect(server.handlers.get("brain.types.list")?.contract).toBe(brainTypesListRpc);
  });

  it("the registered brain.types.list handler answers the types of the folder in the settings", async () => {
    await writeOntology(zaki, { schema: 1, types: [DEAL] });
    const server = createFakeServer();
    contribute(server);
    server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: zaki });
    const h = server.handlers.get("brain.types.list")?.handler as (input: unknown) => Promise<unknown>;
    await expect(h({})).resolves.toEqual({ ok: true, status: "valid", types: [...DEFAULTS, { id: "deal", heading: "Deals" }] });
  });
});
