// BT-5b/T-0121 (SRC-4, SRC-5, SRC-9, SRC-11): the connectors.list, connectors.switch and connectors.rule
// handlers. Real temporary folders with synthetic content only. Each handler parses its input before any
// file is read, sends the store's refusals with their fixed sentences, and writes only the two connector files.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ASKS_UNREADABLE, CONNECTORS_UNREADABLE } from "../../shared/connectors";
import { CONNECTOR_REFUSALS, connectorsListRpc, connectorsRuleRpc, connectorsSwitchRpc } from "../../shared/connectors-rpc";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { FolderResolution } from "../notes-read";
import { nodeStoreFs } from "../runs-store";
import { createFakeServer } from "../testing/fake-paseo";
import { createConnectorHandlers } from "./rpc";
import type { ConnectorsStoreDeps } from "./store";

const NOW = new Date("2026-12-06T13:00:00.000Z");
const AT = NOW.toISOString();
const EARLIER = "2026-12-01T09:00:00.000Z";
const NOTION = "claude_ai_Notion";
const DOCS = "claude_ai_Claude_Docs";
const SEARCH = "mcp__claude_ai_Notion__notion-search";
const FETCH = "mcp__claude_ai_Notion__notion-fetch";
const TEAMS = "mcp__claude_ai_Notion__notion-get-teams";
const DOCS_READ = "mcp__claude_ai_Claude_Docs__read";
const UPDATE = "mcp__claude_ai_Notion__notion-update-page";

let root: string;
let zaki: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0121-rpc-"));
  zaki = path.join(root, "Zaki");
  await mkdir(path.join(zaki, "state"), { recursive: true });
  await mkdir(path.join(zaki, ".claude"), { recursive: true });
  await writeFile(path.join(zaki, ".claude", "settings.json"), '{ "permissions": { "deny": [] } }\n');
  await writeFile(path.join(zaki, "CLAUDE.md"), "# Zaki\n");
  // BT-5d/T-0177: Set up's record, so the folder is one set up before the upgrade (the SRC-5 seed's case).
  await writeFile(path.join(zaki, "state", "templates.json"), '{ "schema": 1, "files": {} }\n');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const at = (rel: string) => path.join(zaki, rel);
const json = (rel: string) => (fs.existsSync(at(rel)) ? JSON.parse(fs.readFileSync(at(rel), "utf8")) : "<missing>");
const ruling = (tool: string, answer = "allow", when = EARLIER) => ({ tool, answer, at: when });
const ask = (tool: string, job = "gather") => ({ tool, server: tool.split("__")[1], job, at: EARLIER, description: null });
const writeConnectors = (value: unknown) => writeFile(at("state/connectors.json"), JSON.stringify(value, null, 2) + "\n");
const writeAsks = (value: unknown) => writeFile(at("state/connector-asks.json"), JSON.stringify(value, null, 2) + "\n");
const storeDeps: ConnectorsStoreDeps = { fs: nodeStoreFs, now: () => NOW };
const VALID = { schema: 1, switchedOn: [NOTION, DOCS], rulings: [ruling(SEARCH), ruling(FETCH, "never")] };

function handlers(options: { sources?: string[]; folder?: FolderResolution; settingsInvalid?: boolean } = {}) {
  const server = createFakeServer();
  const settings = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, { sources: options.sources ?? [] });
  if (options.settingsInvalid) server.setSettingsInvalid(ZAKI_SETTINGS_ID, "values do not match the schema");
  const folder = options.folder ?? { ok: true, folder: zaki };
  return createConnectorHandlers({ settings, resolveFolder: () => folder }, storeDeps);
}

/** Every file under the temporary root, by path, with a digest of its bytes. */
function snapshot(): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.set(path.relative(root, full), createHash("sha256").update(fs.readFileSync(full)).digest("hex"));
    }
  };
  walk(root);
  return files;
}
function changed(before: Map<string, string>, after: Map<string, string>): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].filter((file) => before.get(file) !== after.get(file)).sort();
}

describe("connectors.list (SRC-4, SRC-5)", () => {
  it("connectors.list answers the switches, the rulings and the open asks only", async () => {
    await writeConnectors(VALID);
    await writeAsks({ schema: 1, asks: [ask(TEAMS), ask(SEARCH, "onboarding")] });
    expect(await handlers().list({})).toEqual({
      ok: true,
      connectors: { status: "valid", message: null, switchedOn: [NOTION, DOCS], rulings: VALID.rulings },
      asks: { status: "valid", message: null, open: [ask(TEAMS)] },
    });
  });

  it("connectors.list seeds a missing connectors file from the settings' sources", async () => {
    const listed = await handlers({ sources: ["notion"] }).list({});
    expect([listed.ok && listed.connectors.switchedOn, json("state/connectors.json").rulings]).toEqual([[NOTION], [ruling(SEARCH, "allow", AT), ruling(FETCH, "allow", AT)]]);
  });

  it("connectors.list answers everything off with the fixed sentence, and no open ask, when the connectors file cannot be read", async () => {
    await writeFile(at("state/connectors.json"), "{ broken");
    await writeAsks({ schema: 1, asks: [ask(TEAMS)] });
    expect(await handlers().list({})).toEqual({
      ok: true,
      connectors: { status: "unreadable", message: CONNECTORS_UNREADABLE, switchedOn: [], rulings: [] },
      asks: { status: "valid", message: null, open: [] },
    });
  });

  it("connectors.list answers the asks file's fixed sentence when it cannot be read, and still lists the switches", async () => {
    await writeConnectors(VALID);
    await writeFile(at("state/connector-asks.json"), "{ broken");
    expect(await handlers().list({})).toEqual({
      ok: true,
      connectors: { status: "valid", message: null, switchedOn: [NOTION, DOCS], rulings: VALID.rulings },
      asks: { status: "unreadable", message: ASKS_UNREADABLE, open: [] },
    });
  });

  it("connectors.list answers settings-invalid and writes nothing when the folder cannot be resolved", async () => {
    const before = snapshot();
    expect([await handlers({ folder: { ok: false, message: "no folder" } }).list({}), changed(before, snapshot())]).toEqual([{ ok: false, reason: "settings-invalid" }, []]);
  });

  it("connectors.list answers settings-invalid when the settings do not parse", async () => {
    expect(await handlers({ settingsInvalid: true }).list({})).toEqual({ ok: false, reason: "settings-invalid" });
  });

  it("connectors.list refuses an input with a key at the parse", async () => {
    await expect(handlers().list({ all: true })).rejects.toThrow();
  });
});

describe("connectors.switch (SRC-2, SRC-4)", () => {
  it("connectors.switch switches a connector on and off", async () => {
    await writeConnectors({ ...VALID, switchedOn: [NOTION] });
    const calls = handlers();
    expect([await calls.switch({ server: DOCS, on: true }), await calls.switch({ server: NOTION, on: false })]).toEqual([
      { ok: true, switchedOn: [NOTION, DOCS] },
      { ok: true, switchedOn: [DOCS] },
    ]);
  });

  it.each([
    ["a server outside the shape", { server: "paseo", on: true }],
    ["a server with a space", { server: "claude_ai_Google Drive", on: true }],
    ["on as text", { server: DOCS, on: "true" }],
    ["on as a number", { server: DOCS, on: 1 }],
    ["an extra key", { server: DOCS, on: true, force: true }],
  ])("connectors.switch refuses %s at the parse and writes nothing", async (_why, input) => {
    await writeConnectors({ ...VALID, switchedOn: [NOTION] });
    const before = snapshot();
    await expect(handlers().switch(input)).rejects.toThrow();
    expect(changed(before, snapshot())).toEqual([]);
  });

  it.each([
    ["bad-source-id", "claude_ai_Pages", { ...VALID, switchedOn: [NOTION] }],
    ["source-id-collision", "claude_ai_notion", { ...VALID, switchedOn: [NOTION] }],
  ])("connectors.switch sends the store's %s refusal with its fixed sentence", async (reason, server, file) => {
    await writeConnectors(file);
    expect(await handlers().switch({ server, on: true })).toEqual({ ok: false, reason, message: CONNECTOR_REFUSALS[reason as "bad-source-id"] });
  });

  it("connectors.switch sends connectors-unreadable with its fixed sentence", async () => {
    await writeFile(at("state/connectors.json"), "{ broken");
    expect(await handlers().switch({ server: DOCS, on: true })).toEqual({ ok: false, reason: "connectors-unreadable", message: CONNECTORS_UNREADABLE });
  });

  it("connectors.switch answers settings-invalid when the folder cannot be resolved", async () => {
    expect(await handlers({ folder: { ok: false, message: "no folder" } }).switch({ server: DOCS, on: true })).toEqual({ ok: false, reason: "settings-invalid" });
  });
});

describe("connectors.rule (SRC-6, SRC-9)", () => {
  it("connectors.rule saves his answer and removes the ask", async () => {
    await writeConnectors(VALID);
    await writeAsks({ schema: 1, asks: [ask(TEAMS)] });
    expect([await handlers().rule({ tool: TEAMS, answer: "allow" }), json("state/connector-asks.json").asks]).toEqual([
      { ok: true, ruling: ruling(TEAMS, "allow", AT), askRemoved: true },
      [],
    ]);
  });

  it.each([
    ["changing-tool", UPDATE, "allow"],
    ["changing-tool", UPDATE, "never"],
    ["not-switched-on", DOCS_READ, "allow"],
    ["not-asked", TEAMS, "allow"],
  ])("connectors.rule sends the store's %s refusal with its fixed sentence (%s, %s)", async (reason, tool, answer) => {
    await writeConnectors({ ...VALID, switchedOn: [NOTION] });
    await writeAsks({ schema: 1, asks: [ask(DOCS_READ)] });
    expect(await handlers().rule({ tool, answer })).toEqual({ ok: false, reason, message: CONNECTOR_REFUSALS[reason as "changing-tool"] });
  });

  it("connectors.rule sends asks-unreadable with its fixed sentence", async () => {
    await writeConnectors(VALID);
    await writeFile(at("state/connector-asks.json"), "{ broken");
    expect(await handlers().rule({ tool: SEARCH, answer: "never" })).toEqual({ ok: false, reason: "asks-unreadable", message: ASKS_UNREADABLE });
  });

  it.each([
    ["a name outside the full form", { tool: "mcp__paseo__create_agent", answer: "allow" }],
    ["shell syntax in the short name", { tool: "mcp__claude_ai_Notion__x;rm -rf ~", answer: "allow" }],
    ["an ambiguous name", { tool: "mcp__claude_ai_A__b__c", answer: "allow" }],
    ["a third answer", { tool: TEAMS, answer: "ask" }],
    ["an answer as a boolean", { tool: TEAMS, answer: true }],
    ["an extra key", { tool: TEAMS, answer: "allow", permanent: true }],
  ])("connectors.rule refuses %s at the parse and writes nothing", async (_why, input) => {
    await writeConnectors(VALID);
    await writeAsks({ schema: 1, asks: [ask(TEAMS)] });
    const before = snapshot();
    await expect(handlers().rule(input)).rejects.toThrow();
    expect(changed(before, snapshot())).toEqual([]);
  });

  it("connectors.rule answers settings-invalid when the folder cannot be resolved", async () => {
    expect(await handlers({ folder: { ok: false, message: "no folder" } }).rule({ tool: TEAMS, answer: "allow" })).toEqual({ ok: false, reason: "settings-invalid" });
  });
});

describe("the calls write only the two connector files (SRC-11)", () => {
  it("changed() names a file changed outside the two connector files (matcher control)", async () => {
    const before = snapshot();
    await writeFile(path.join(zaki, ".claude", "settings.local.json"), "{}\n");
    await writeFile(path.join(zaki, "CLAUDE.md"), "# changed\n");
    expect(changed(before, snapshot())).toEqual([path.join("Zaki", ".claude", "settings.local.json"), path.join("Zaki", "CLAUDE.md")]);
  });

  it("a switch and a rule write state/connectors.json and state/connector-asks.json and nothing else", async () => {
    await writeAsks({ schema: 1, asks: [ask(TEAMS)] });
    const before = snapshot();
    const calls = handlers({ sources: ["notion"] });
    const switched = await calls.switch({ server: DOCS, on: true });
    const ruled = await calls.rule({ tool: TEAMS, answer: "allow" });
    expect([switched.ok, ruled.ok, changed(before, snapshot())]).toEqual([
      true,
      true,
      [path.join("Zaki", "state", "connector-asks.json"), path.join("Zaki", "state", "connectors.json")],
    ]);
  });
});

describe("the contracts", () => {
  it("the three calls are named connectors.list, connectors.switch and connectors.rule", () => {
    expect([connectorsListRpc.name, connectorsSwitchRpc.name, connectorsRuleRpc.name]).toEqual(["connectors.list", "connectors.switch", "connectors.rule"]);
  });

  it("every refusal sentence says that nothing was changed or what he can do", () => {
    expect(CONNECTOR_REFUSALS).toEqual({
      "connectors-unreadable": CONNECTORS_UNREADABLE,
      "asks-unreadable": ASKS_UNREADABLE,
      "bad-source-id":
        "Zaki cannot switch this tool on, because its name is too long or matches a folder name Zaki or Windows keeps for itself. Nothing was changed.",
      "source-id-collision":
        "Zaki cannot switch this tool on, because another tool that is on has a name Zaki would keep in the same place. Switch that one off first. Nothing was changed.",
      "changing-tool": "Zaki never lets a background job use a tool that changes things, so this answer cannot be saved. Nothing was changed.",
      "not-switched-on": "This tool is switched off. Switch it on first, then answer. Nothing was changed.",
      "not-asked": "No question is waiting about this tool, so there is nothing to answer. Nothing was changed.",
      full: "Zaki has no room left in the file where it keeps your answers about your tools, so this change was not saved. Nothing was changed.",
      unwritable: "Zaki could not save your change in the Zaki folder. Nothing was changed. Try again.",
    });
  });
});
