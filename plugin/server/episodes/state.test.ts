// BT-5f/T-0192 (EPI-1, EPI-2 note (3)): state/episodes.json, when recording started and the last setting a turn saw.
// Real temporary folders, synthetic times only.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nodeConnectorsDeps, type ConnectorsStoreDeps } from "../connectors/store";
import { nodeStoreFs } from "../runs-store";
import { EPISODES_STATE_FILE, noteLearnSetting } from "./state";

const T1 = "2026-12-10T10:00:00.000Z";
const T2 = "2026-12-10T12:00:00.000Z";

let tmp: string;
let zaki: string;

beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0192-state-")));
  zaki = path.join(tmp, "Zaki");
  await fsp.mkdir(path.join(zaki, "state"), { recursive: true });
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

const file = () => path.join(zaki, "state", EPISODES_STATE_FILE);
const at = (iso: string): ConnectorsStoreDeps => ({ ...nodeConnectorsDeps, now: () => new Date(iso) });
const read = async () => JSON.parse(await fsp.readFile(file(), "utf8"));

describe("noteLearnSetting", () => {
  it("the first turn seen on sets the start time to its time", async () => {
    const note = await noteLearnSetting(zaki, true, at(T1));
    expect([note, await read()]).toEqual([{ ok: true, since: T1 }, { schema: 1, recordingSince: T1, learnFromWork: true }]);
  });

  it("a later turn seen on keeps the start time", async () => {
    await noteLearnSetting(zaki, true, at(T1));
    const note = await noteLearnSetting(zaki, true, at(T2));
    expect([note, await read()]).toEqual([{ ok: true, since: T1 }, { schema: 1, recordingSince: T1, learnFromWork: true }]);
  });

  it("a turn seen off answers learning-off and stores only that it was off, keeping the start time", async () => {
    await noteLearnSetting(zaki, true, at(T1));
    const note = await noteLearnSetting(zaki, false, at(T2));
    expect([note, await read()]).toEqual([{ ok: false, reason: "learning-off" }, { schema: 1, recordingSince: T1, learnFromWork: false }]);
  });

  it("a turn seen off with no file yet stores off with no start time", async () => {
    const note = await noteLearnSetting(zaki, false, at(T1));
    expect([note, await read()]).toEqual([{ ok: false, reason: "learning-off" }, { schema: 1, recordingSince: null, learnFromWork: false }]);
  });

  it("a turn seen on after one seen off moves the start time to its own time", async () => {
    await noteLearnSetting(zaki, true, at(T1));
    await noteLearnSetting(zaki, false, at(T1));
    const note = await noteLearnSetting(zaki, true, at(T2));
    expect([note, await read()]).toEqual([{ ok: true, since: T2 }, { schema: 1, recordingSince: T2, learnFromWork: true }]);
  });

  it("a damaged file answers state-unreadable, seen on or off, and is never rewritten", async () => {
    await fsp.writeFile(file(), '{"schema":1,"recordingSince":"yesterday","learnFromWork":true}');
    const on = await noteLearnSetting(zaki, true, at(T1));
    const off = await noteLearnSetting(zaki, false, at(T1));
    expect([on, off, await fsp.readFile(file(), "utf8")]).toEqual([
      { ok: false, reason: "state-unreadable" },
      { ok: false, reason: "state-unreadable" },
      '{"schema":1,"recordingSince":"yesterday","learnFromWork":true}',
    ]);
  });

  it("a write that fails answers state-unwritable", async () => {
    const failing: ConnectorsStoreDeps = { now: () => new Date(T1), fs: { ...nodeStoreFs, rename: () => Promise.reject(Object.assign(new Error("no"), { code: "EACCES" })) } };
    expect(await noteLearnSetting(zaki, true, failing)).toEqual({ ok: false, reason: "state-unwritable" });
  });

  it("two turns noted at once both answer on with one start time", async () => {
    const [a, b] = await Promise.all([noteLearnSetting(zaki, true, at(T1)), noteLearnSetting(zaki, true, at(T2))]);
    expect([a, b, await read()]).toEqual([{ ok: true, since: T1 }, { ok: true, since: T1 }, { schema: 1, recordingSince: T1, learnFromWork: true }]);
  });
});
