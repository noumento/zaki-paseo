// BT-2/T-0062: brain.health, contract C4 (BRV-3, CMP-10). The handler parses its empty input, takes the
// Zaki folder from setup's check and answers T-0060's readHealth result. Each arm runs in its own
// temporary folder.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import contribute from "../../index.server";
import { brainHealthRpc } from "../../shared/brain-rpc";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { FolderResolution } from "../notes-read";
import { createFakeServer } from "../testing/fake-paseo";
import { stubPaseoHome, type SyntheticPaseoHome } from "../testing/paseo-home";
import { createBrainHealthHandler } from "./health-read";

const HEALTH = {
  computedAt: "2026-12-03T08:30:00.000Z",
  stale: ["wiki/person/jane-doe.md"],
  orphans: ["wiki/topic/engines.md"],
  conflicts: [{ page: "wiki/company/acme.md", line: 7 }],
  skipped: 2,
};

let tmp: string;
let zaki: string;

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zaki-t0062-health-")));
  zaki = path.join(tmp, "Zaki");
  fs.mkdirSync(path.join(zaki, "state"), { recursive: true });
  fs.writeFileSync(path.join(zaki, "state", "health.json"), JSON.stringify(HEALTH));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function handler(resolveFolder: () => FolderResolution = () => ({ ok: true, folder: zaki })) {
  const server = createFakeServer();
  const handle = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: "/sentinel" });
  return createBrainHealthHandler({ settings: handle, resolveFolder });
}

describe("brain.health answers the health file of the folder in use (BRV-3, C4)", () => {
  it("the health handler returns state/health.json parsed", async () => {
    await expect(handler()({})).resolves.toEqual({ ok: true, health: HEALTH });
  });

  it("the health handler answers null when there is no health file yet", async () => {
    fs.rmSync(path.join(zaki, "state", "health.json"));
    await expect(handler()({})).resolves.toEqual({ ok: true, health: null });
  });

  it("the health handler answers null when the health file fails its schema", async () => {
    fs.writeFileSync(path.join(zaki, "state", "health.json"), JSON.stringify({ ...HEALTH, stale: ["../../etc/hosts"] }));
    await expect(handler()({})).resolves.toEqual({ ok: true, health: null });
  });

  it("the health handler reads the folder setup resolves, not another", async () => {
    const other = path.join(tmp, "Other");
    fs.mkdirSync(path.join(other, "state"), { recursive: true });
    fs.writeFileSync(path.join(other, "state", "health.json"), JSON.stringify({ ...HEALTH, skipped: 9 }));
    await expect(handler(() => ({ ok: true, folder: other }))({})).resolves.toEqual({ ok: true, health: { ...HEALTH, skipped: 9 } });
  });

  it("the health handler refuses as settings-invalid with no message when the folder cannot be resolved", async () => {
    await expect(handler(() => ({ ok: false, message: `The folder ${tmp} sentinel` }))({})).resolves.toEqual({ ok: false, reason: "settings-invalid" });
  });

  it.each([
    { label: "carries a folder", input: { folder: "/etc" } },
    { label: "is not an object", input: "health" },
  ])("the health handler throws when its input $label", async ({ input }) => {
    await expect(handler()(input)).rejects.toThrow();
  });
});

describe("server registration of brain.health", () => {
  let paseoHome: SyntheticPaseoHome;
  beforeEach(() => {
    paseoHome = stubPaseoHome();
  });
  afterEach(() => {
    paseoHome.restore();
  });

  it("contribute registers the brainHealthRpc contract under brain.health", () => {
    const server = createFakeServer();
    contribute(server);
    expect(server.handlers.get("brain.health")?.contract).toBe(brainHealthRpc);
  });

  it("the registered brain.health handler reads the health of the folder in the settings", async () => {
    const server = createFakeServer();
    contribute(server);
    server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: zaki });
    const h = server.handlers.get("brain.health")?.handler as (input: unknown) => Promise<unknown>;
    await expect(h({})).resolves.toEqual({ ok: true, health: HEALTH });
  });
});
