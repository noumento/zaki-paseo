// INT-2 (BT-5i/T-0259): state/interview.json, the last interview started. Real temporary folders only.
import { promises as fsp } from "node:fs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nodeStoreFs } from "../runs-store";
import { INTERVIEW_FILE, readLastInterview, writeLastInterview } from "./state";

const NOW = "2026-12-14T09:00:00.000Z";
let tmp: string;
let root: string;
const file = () => path.join(root, "state", INTERVIEW_FILE);

beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0259-state-")));
  root = path.join(tmp, "Zaki");
  await fsp.mkdir(path.join(root, "state"), { recursive: true });
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

describe("INT-2: the last interview started", () => {
  it("readLastInterview answers none before any interview, and the session and time once one is written", async () => {
    const before = await readLastInterview(root, nodeStoreFs);
    await writeLastInterview(root, { session: "agent-1", at: NOW }, { fs: nodeStoreFs, now: () => new Date(NOW) });
    expect([before, await readLastInterview(root, nodeStoreFs), JSON.parse(fs.readFileSync(file(), "utf8"))]).toEqual([
      { ok: true, last: null },
      { ok: true, last: { session: "agent-1", at: NOW } },
      { schema: 1, last: { session: "agent-1", at: NOW } },
    ]);
  });

  it.each([
    ["text that is not JSON", "{not json"],
    ["a session id of a path's shape", JSON.stringify({ schema: 1, last: { session: "../agent", at: NOW } })],
    ["a time that is not a time", JSON.stringify({ schema: 1, last: { session: "agent-1", at: "last week" } })],
    ["an unknown key", JSON.stringify({ schema: 1, last: null, extra: 1 })],
  ])("readLastInterview refuses %s", async (_label, text) => {
    fs.writeFileSync(file(), text);
    expect(await readLastInterview(root, nodeStoreFs)).toEqual({ ok: false });
  });

  it("writeLastInterview refuses a session id of a path's shape and writes nothing", async () => {
    await expect(writeLastInterview(root, { session: "../agent", at: NOW }, { fs: nodeStoreFs, now: () => new Date(NOW) })).rejects.toThrow();
    expect(fs.existsSync(file())).toBe(false);
  });
});
