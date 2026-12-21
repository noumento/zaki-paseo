// BT-6c/T-0295 (CAL-2): the stored calendar's file, one per connector, in the Zaki folder's state.
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StoredCalendar } from "../../shared/calendar";
import { nodeStoreFs } from "../runs-store";
import { calendarFileName, MAX_CALENDAR_FILE_BYTES, readStoredCalendar, writeStoredCalendar } from "./store";

let zaki: string;
beforeEach(async () => {
  zaki = await mkdtemp(path.join(os.tmpdir(), "zaki-t0295-store-"));
  await mkdir(path.join(zaki, "state"));
});
afterEach(async () => {
  await rm(zaki, { recursive: true, force: true });
});
const DEPS = { fs: nodeStoreFs, now: () => new Date("2026-12-21T09:00:00.000Z") };
const empty = (connector: string): StoredCalendar => ({ schema: 1, connector, readAt: "2026-12-21T09:00:00.000Z", events: [], lastPull: null });
const stateFile = (name: string) => path.join(zaki, "state", name);

describe("the stored calendar (CAL-2)", () => {
  it("writeStoredCalendar keeps one file per connector that readStoredCalendar gives back, and leaves no temporary file", async () => {
    await writeStoredCalendar(zaki, empty("alpha"), DEPS);
    await writeStoredCalendar(zaki, { ...empty("beta-mail"), readAt: null }, DEPS);
    expect([await readStoredCalendar(zaki, "alpha"), await readStoredCalendar(zaki, "beta-mail"), (await readdir(path.join(zaki, "state"))).sort()]).toEqual([
      { status: "valid", value: empty("alpha") },
      { status: "valid", value: { ...empty("beta-mail"), readAt: null } },
      ["calendar-alpha.json", "calendar-beta-mail.json"],
    ]);
  });

  it("readStoredCalendar tells no file from one it cannot use", async () => {
    await writeFile(stateFile("calendar-alpha.json"), "{");
    await writeFile(stateFile("calendar-gamma.json"), JSON.stringify({ ...empty("gamma"), extra: 1 }));
    expect([await readStoredCalendar(zaki, "alpha"), await readStoredCalendar(zaki, "beta"), await readStoredCalendar(zaki, "gamma")]).toEqual([{ status: "unreadable" }, { status: "no-file" }, { status: "unreadable" }]);
  });

  it("readStoredCalendar refuses a file that holds another connector's calendar", async () => {
    await writeFile(stateFile("calendar-alpha.json"), JSON.stringify(empty("beta")));
    expect(await readStoredCalendar(zaki, "alpha")).toEqual({ status: "unreadable" });
  });

  it("calendarFileName throws for a connector id that is not a source id, so no path is built from it", () => {
    expect(["../x", "Alpha", "a/b", "a\\b", ""].map((id) => { try { return calendarFileName(id); } catch { return "threw"; } })).toEqual(["threw", "threw", "threw", "threw", "threw"]);
  });

  it("writeStoredCalendar retries a rename Windows refuses while the file is open", async () => {
    let refusals = 2;
    const rename = async (from: string, to: string) => {
      if (refusals-- > 0) throw Object.assign(new Error("open"), { code: "EPERM" });
      await nodeStoreFs.rename(from, to);
    };
    await writeStoredCalendar(zaki, empty("alpha"), { fs: { ...nodeStoreFs, rename }, now: () => new Date() });
    expect([refusals, (await readStoredCalendar(zaki, "alpha")).status]).toEqual([-1, "valid"]);
  });

  it("the store's cap is far above the session file's", () => {
    expect(MAX_CALENDAR_FILE_BYTES).toBe(16 * 1024 * 1024);
  });
});
