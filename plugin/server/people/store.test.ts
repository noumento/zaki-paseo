// BT-6c/T-0298 (PPL-3): the plugin's own record of who was looked up and when.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nodeStoreFs } from "../runs-store";
import { emptyPeopleState, type PeopleState, readPeopleState, writePeopleState } from "./store";

const NOW = new Date("2026-12-21T08:00:00.000Z");
const RUN = "20261221T080000Z-00000001";
const DEPS = { fs: nodeStoreFs, now: () => NOW };
let zaki: string;
beforeEach(async () => {
  zaki = await mkdtemp(path.join(os.tmpdir(), "zaki-t0298-store-"));
});
afterEach(() => rm(zaki, { recursive: true, force: true }));
const file = () => path.join(zaki, "state", "people-research.json");
const looked = (lookedUpAt: string | null, failedAt: string | null = null) => ({ lookedUpAt, failedAt, runId: lookedUpAt === null ? null : RUN });

describe("the people-research state (PPL-3)", () => {
  it("readPeopleState answers what writePeopleState wrote", async () => {
    const state: PeopleState = { schema: 1, people: { "lumi.t@example.com": looked("2026-12-20T08:00:00.000Z") }, lastRun: { runId: RUN, endedAt: NOW.toISOString(), usage: { inputTokens: 12 } } };
    await writePeopleState(zaki, state, DEPS);
    expect([await readPeopleState(zaki), existsSync(file())]).toEqual([state, true]);
  });

  it("readPeopleState is empty when there is no file, and null when the file cannot be trusted", async () => {
    const none = await readPeopleState(zaki);
    await mkdir(path.dirname(file()));
    await writeFile(file(), "{}");
    expect([none, await readPeopleState(zaki), await readFile(file(), "utf8")]).toEqual([emptyPeopleState(), null, "{}"]);
  });

  it("writePeopleState lets go of a person whose latest look-up is over 180 days old, and keeps the rest", async () => {
    const old = "2026-06-01T08:00:00.000Z";
    const kept = { "failed.lately@example.com": looked(old, "2026-12-20T08:00:00.000Z"), "in.july@example.com": looked("2026-07-20T08:00:00.000Z") };
    await writePeopleState(zaki, { schema: 1, people: { "old@example.com": looked(old), "old.failure@example.com": looked(null, old), ...kept }, lastRun: null }, DEPS);
    expect((await readPeopleState(zaki))?.people).toEqual(kept);
  });
});
