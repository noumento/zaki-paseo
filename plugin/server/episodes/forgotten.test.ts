// BT-5f/T-0195 (EPI-7): the forgotten-chats file and the check recording uses. The check fails closed: a file that
// cannot be read counts every chat as forgotten. Real temporary folders, synthetic ids only.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FORGOTTEN_SESSIONS_FILE, isSessionForgotten, MAX_FORGOTTEN_FILE_BYTES } from "./forgotten";

let tmp: string;
let zaki: string;

beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0195-forgotten-")));
  zaki = path.join(tmp, "Zaki");
  await fsp.mkdir(path.join(zaki, "state"), { recursive: true });
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

const file = () => path.join(zaki, "state", FORGOTTEN_SESSIONS_FILE);
const both = async () => [await isSessionForgotten(zaki, "s-1"), await isSessionForgotten(zaki, "s-2")];

describe("EPI-7: isSessionForgotten", () => {
  it("answers false for every chat when nothing has been forgotten yet (no file)", async () => {
    expect(await both()).toEqual([false, false]);
  });

  it("answers true only for a listed chat (control)", async () => {
    await fsp.writeFile(file(), JSON.stringify({ schema: 1, sessions: ["s-1"] }));
    expect(await both()).toEqual([true, false]);
  });

  it("answers true for every chat when the file is not JSON", async () => {
    await fsp.writeFile(file(), "{ not json");
    expect(await both()).toEqual([true, true]);
  });

  it("answers true for every chat when the file does not match its schema", async () => {
    await fsp.writeFile(file(), JSON.stringify({ schema: 2, sessions: ["s-1"] }));
    expect(await both()).toEqual([true, true]);
  });

  it("answers true for every chat when the file is over its cap", async () => {
    await fsp.writeFile(file(), JSON.stringify({ schema: 1, sessions: ["s-1"] }) + " ".repeat(MAX_FORGOTTEN_FILE_BYTES));
    expect(await both()).toEqual([true, true]);
  });

  it("answers true for every chat when the file is a link (POSIX only)", async () => {
    if (process.platform === "win32") return;
    const target = path.join(tmp, "elsewhere.json");
    await fsp.writeFile(target, JSON.stringify({ schema: 1, sessions: [] }));
    await fsp.symlink(target, file());
    expect(await both()).toEqual([true, true]);
  });
});
