// BT-5i/T-0261 (the orchestrator's acceptance, T-0266 rt1 S1; TRU-5, DRM-2): the running plugin's learning dependencies,
// driven through the real factory index.server.ts calls, prepare the learning job's work folder, whose settings deny
// every MCP tool. A factory wired to another job's folder (onboarding, gather) or another app-data folder fails here.
// Synthetic folders only, under one temporary root; nothing else of the factory is called.
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appDataFor, workFolderFor } from "../work-folder";
import { createLearningDeps } from "./run";

let root: string;
let zaki: string;
let home: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0261-wiring-"));
  zaki = path.join(root, "Zaki");
  home = path.join(root, "home");
  await mkdir(zaki, { recursive: true });
  await mkdir(home, { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("createLearningDeps, the running plugin's wiring (TRU-5, DRM-2)", () => {
  it("createLearningDeps prepares the learning job's work folder under the home's app-data folder, with the mcp__* deny exactly once", async () => {
    const deps = createLearningDeps(
      {} as never,
      () => ({ ok: false, reason: "unused" }) as never,
      home,
      { updateLearned: async () => undefined } as never,
      { run: async () => undefined, sweepStale: async () => [] } as never,
    );
    const made = await deps.prepareWorkFolder(zaki);
    const folder = workFolderFor(appDataFor(process.platform, home), "learning");
    const settings = JSON.parse(await readFile(path.join(folder, ".claude", "settings.json"), "utf8")) as { permissions: { deny: string[] } };
    expect([made, settings.permissions.deny.filter((rule) => rule === "mcp__*").length]).toEqual([{ ok: true, folder }, 1]);
  });
});
