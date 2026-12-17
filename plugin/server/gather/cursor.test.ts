// BT-2/T-0051: the cursor file and the gather window (SCH-8, SCH-9), against temporary folders.
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nodeStoreFs, type RunsStoreDeps } from "../runs-store";
import {
  nextCursor,
  CURSOR_OVERLAP_MS,
  cursorFileName,
  FIRST_GATHER_LOOKBACK_MS,
  gatherWindow,
  MAX_GATHER_WINDOW_MS,
  readCursor,
  writeCursor,
} from "./cursor";

const NOW = new Date("2026-12-02T12:00:00.000Z");
const RUN = "20261202T110000Z-0000abcd";
const OTHER_RUN = "20261201T090000Z-0000beef";
const SOURCE = "notion";
const NAME = "state/cursors/notion.json";
const POSIX = process.platform !== "win32";

const at = (iso: string) => new Date(iso);
const iso = (window: { start: Date; end: Date }) => ({ start: window.start.toISOString(), end: window.end.toISOString() });

let root: string;
let zaki: string;
let store: RunsStoreDeps;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0051-cursor-"));
  zaki = path.join(root, "Zaki");
  await mkdir(zaki);
  store = { zakiFolder: zaki, now: () => NOW, fs: nodeStoreFs };
});

afterEach(async () => {
  await chmod(path.join(zaki, "state", "cursors"), 0o755).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
});

const cursorPath = () => path.join(zaki, "state", "cursors", "notion.json");

async function plant(text: string): Promise<void> {
  await mkdir(path.join(zaki, "state", "cursors"), { recursive: true });
  await writeFile(cursorPath(), text);
}

const VALID = { schema: 1, source: SOURCE, cursor: "2026-12-02T10:00:00.000Z", runId: OTHER_RUN };

describe("gather window constants (SCH-9, TRD Part D parameters)", () => {
  it("the overlap is 1 hour, the longest window 24 hours and the first look-back 30 days", () => {
    expect([CURSOR_OVERLAP_MS, MAX_GATHER_WINDOW_MS, FIRST_GATHER_LOOKBACK_MS]).toEqual([3600000, 86400000, 2592000000]);
  });
});

describe("gatherWindow (SCH-9)", () => {
  it("gatherWindow starts 30 days back and spans 24 hours when there is no cursor", () => {
    expect(iso(gatherWindow(null, NOW))).toEqual({ start: "2026-11-02T12:00:00.000Z", end: "2026-11-03T12:00:00.000Z" });
  });

  it("gatherWindow starts an hour before the cursor and ends now when the cursor is 2 hours old", () => {
    expect(iso(gatherWindow(at("2026-12-02T10:00:00.000Z"), NOW))).toEqual({ start: "2026-12-02T09:00:00.000Z", end: "2026-12-02T12:00:00.000Z" });
  });

  it("gatherWindow spans exactly 24 hours from an hour before the cursor when the cursor is 3 days old", () => {
    expect(iso(gatherWindow(at("2026-11-29T12:00:00.000Z"), NOW))).toEqual({ start: "2026-11-29T11:00:00.000Z", end: "2026-11-30T11:00:00.000Z" });
  });

  it("gatherWindow ends now, 24 hours after its start, when the cursor is exactly 23 hours old", () => {
    expect(iso(gatherWindow(at("2026-12-01T13:00:00.000Z"), NOW))).toEqual({ start: "2026-12-01T12:00:00.000Z", end: "2026-12-02T12:00:00.000Z" });
  });

  it("gatherWindow ends a millisecond before now when the cursor is 23 hours and 1 ms old", () => {
    expect(iso(gatherWindow(at("2026-12-01T12:59:59.999Z"), NOW))).toEqual({ start: "2026-12-01T11:59:59.999Z", end: "2026-12-02T11:59:59.999Z" });
  });

  it("gatherWindow starts an hour before now and ends now when the cursor is later than now", () => {
    expect(iso(gatherWindow(at("2026-12-05T00:00:00.000Z"), NOW))).toEqual({ start: "2026-12-02T11:00:00.000Z", end: "2026-12-02T12:00:00.000Z" });
  });

  it("gatherWindow starts an hour before now when the cursor equals now", () => {
    expect(iso(gatherWindow(NOW, NOW))).toEqual({ start: "2026-12-02T11:00:00.000Z", end: "2026-12-02T12:00:00.000Z" });
  });
});

describe("readCursor (SCH-8)", () => {
  it("cursorFileName names the source's file under state/cursors with forward slashes", () => {
    expect(cursorFileName(SOURCE)).toBe(NAME);
  });

  it("readCursor gives no cursor when the Zaki folder has no state folder", async () => {
    expect(await readCursor(store, SOURCE)).toEqual({ ok: true, cursor: null });
  });

  it("readCursor gives no cursor when state/cursors has no file for the source", async () => {
    await mkdir(path.join(zaki, "state", "cursors"), { recursive: true });
    await writeFile(path.join(zaki, "state", "cursors", "other.json"), JSON.stringify({ ...VALID, source: "other" }));
    expect(await readCursor(store, SOURCE)).toEqual({ ok: true, cursor: null });
  });

  it("readCursor gives the saved time when the file is valid", async () => {
    await plant(JSON.stringify(VALID));
    expect(await readCursor(store, SOURCE)).toEqual({ ok: true, cursor: at("2026-12-02T10:00:00.000Z") });
  });

  it("readCursor refuses naming the file when it is not JSON", async () => {
    await plant("{not json");
    const result = await readCursor(store, SOURCE);
    expect(result.ok === false && [result.message.includes(NAME), result.message.includes("not valid JSON")]).toEqual([true, true]);
  });

  it.each([
    ["an extra key", { ...VALID, until: "2026-12-03T00:00:00.000Z" }],
    ["schema version 2", { ...VALID, schema: 2 }],
    ["no schema version", { source: SOURCE, cursor: VALID.cursor, runId: OTHER_RUN }],
    ["a time with no time zone", { ...VALID, cursor: "2026-12-02T10:00:00" }],
    ["a date with no time", { ...VALID, cursor: "2026-12-02" }],
    ["a run id that is not one", { ...VALID, runId: "../x" }],
    ["an array", [VALID]],
  ])("readCursor refuses naming the file when it holds %s", async (_label, value) => {
    await plant(JSON.stringify(value));
    const result = await readCursor(store, SOURCE);
    expect(result.ok === false && [result.message.includes(NAME), result.message.includes("does not match")]).toEqual([true, true]);
  });

  it("readCursor refuses naming the file when it names another source", async () => {
    await plant(JSON.stringify({ ...VALID, source: "gmail" }));
    const result = await readCursor(store, SOURCE);
    expect(result.ok === false && [result.message.includes(NAME), result.message.includes("another source")]).toEqual([true, true]);
  });

  it("readCursor refuses naming the file when a folder stands at its path", async () => {
    await mkdir(cursorPath(), { recursive: true });
    const result = await readCursor(store, SOURCE);
    expect(result.ok === false && [result.message.includes(NAME), result.message.includes("not a plain file")]).toEqual([true, true]);
  });

  it.skipIf(!POSIX)("readCursor refuses naming the file when it is a link to a valid cursor on POSIX", async () => {
    const elsewhere = path.join(root, "elsewhere.json");
    await writeFile(elsewhere, JSON.stringify(VALID));
    await mkdir(path.join(zaki, "state", "cursors"), { recursive: true });
    await symlink(elsewhere, cursorPath());
    const result = await readCursor(store, SOURCE);
    expect(result.ok === false && [result.message.includes(NAME), result.message.includes("not a plain file")]).toEqual([true, true]);
  });

  it.skipIf(!POSIX || process.getuid?.() === 0)("readCursor refuses naming the file when it cannot be read on POSIX", async () => {
    await plant(JSON.stringify(VALID));
    await chmod(cursorPath(), 0o000);
    const result = await readCursor(store, SOURCE);
    expect(result.ok === false && [result.message.includes(NAME), result.message.includes("could not be read")]).toEqual([true, true]);
  });

  it.skipIf(!POSIX)("readCursor refuses naming the file when state/ links outside the Zaki folder on POSIX", async () => {
    const outside = path.join(root, "outside");
    await mkdir(path.join(outside, "cursors"), { recursive: true });
    await writeFile(path.join(outside, "cursors", "notion.json"), JSON.stringify(VALID));
    await symlink(outside, path.join(zaki, "state"));
    const result = await readCursor(store, SOURCE);
    expect(result.ok === false && [result.message.includes(NAME), result.message.includes("outside the Zaki folder")]).toEqual([true, true]);
  });

  it("readCursor never shows the file's text when it refuses", async () => {
    await plant(JSON.stringify({ ...VALID, cursor: "SENTINEL-cursor-text" }));
    const result = await readCursor(store, SOURCE);
    expect(result.ok === false && result.message.includes("SENTINEL")).toBe(false);
    expect(result.ok).toBe(false);
  });
});

describe("writeCursor (SCH-8)", () => {
  it("writeCursor writes exactly the schema version, the source, the time and the run id", async () => {
    expect(await writeCursor(store, SOURCE, at("2026-12-02T12:00:00.000Z"), RUN)).toEqual({ ok: true });
    expect(JSON.parse(await readFile(cursorPath(), "utf8"))).toStrictEqual({ schema: 1, source: SOURCE, cursor: "2026-12-02T12:00:00.000Z", runId: RUN });
  });

  it("writeCursor replaces an existing cursor and leaves no temporary file", async () => {
    await plant(JSON.stringify(VALID));
    await writeCursor(store, SOURCE, at("2026-12-02T12:00:00.000Z"), RUN);
    expect(await readdir(path.join(zaki, "state", "cursors"))).toEqual(["notion.json"]);
    expect(JSON.parse(await readFile(cursorPath(), "utf8")).runId).toBe(RUN);
  });

  it("readCursor gives back exactly the time writeCursor wrote", async () => {
    const time = at("2026-12-02T11:59:59.999Z");
    await writeCursor(store, SOURCE, time, RUN);
    expect(await readCursor(store, SOURCE)).toEqual({ ok: true, cursor: time });
  });

  it.skipIf(!POSIX)("writeCursor refuses and writes nothing outside when state/ links outside the Zaki folder on POSIX", async () => {
    const outside = path.join(root, "outside");
    await mkdir(outside);
    await symlink(outside, path.join(zaki, "state"));
    const result = await writeCursor(store, SOURCE, NOW, RUN);
    expect(result.ok).toBe(false);
    expect(await readdir(outside)).toEqual([]);
  });

  it.skipIf(!POSIX)("writeCursor replaces a link planted at the cursor's name rather than writing through it on POSIX", async () => {
    const target = path.join(root, "target.json");
    await writeFile(target, "untouched");
    await mkdir(path.join(zaki, "state", "cursors"), { recursive: true });
    await symlink(target, cursorPath());
    await writeCursor(store, SOURCE, NOW, RUN);
    expect(await readFile(target, "utf8")).toBe("untouched");
    expect(JSON.parse(await readFile(cursorPath(), "utf8")).runId).toBe(RUN);
  });

  it("writeCursor refuses a run id that is not one and writes nothing", async () => {
    await expect(writeCursor(store, SOURCE, NOW, "../x")).rejects.toThrow();
    expect(await readdir(zaki)).toEqual([]);
  });
});

// BT-5b/T-0123 (GTH-15 cap, ruling Q3): a run that wrote the most notes one run takes resumes from its latest
// note inside the window, only when that moves the next window's start forward; every other run moves it to the
// window end. Red-team round 1, B1: the saved position is the latest note plus the overlap (at most the window's
// end), so the next window starts at that note and does not re-take the notes this run wrote.
describe("nextCursor (GTH-15 cap, SCH-8)", () => {
  const WINDOW = { start: new Date("2026-12-01T19:47:00.000Z"), end: new Date("2026-12-01T22:47:00.000Z") };
  const PREVIOUS = new Date("2026-12-01T20:47:00.000Z");
  const LATEST = new Date("2026-12-01T21:30:00.000Z");
  const run = (over: Partial<Parameters<typeof nextCursor>[0]> = {}) => ({ window: WINDOW, previous: PREVIOUS, validNotes: 60, latestNoteTime: LATEST, ...over });

  it("nextCursor resumes from the latest note when the run wrote the cap's number of notes and that note is after the previous cursor", () => {
    expect(nextCursor(run(), 60)).toEqual({ cursor: new Date("2026-12-01T22:30:00.000Z"), resumed: true, stalled: false });
  });

  it("nextCursor gives a position from which the next window starts exactly at the latest note (red-team round 1, B1)", () => {
    const next = nextCursor(run(), 60);
    expect(gatherWindow(next.cursor, WINDOW.end).start).toEqual(LATEST);
  });

  it("nextCursor moves to the window end when the run wrote one note fewer than the cap", () => {
    expect(nextCursor(run({ validNotes: 59 }), 60)).toEqual({ cursor: WINDOW.end, resumed: false, stalled: false });
  });

  it("nextCursor moves to the window end and says it stalled when the latest note is the window's start", () => {
    expect(nextCursor(run({ latestNoteTime: WINDOW.start }), 60)).toEqual({ cursor: WINDOW.end, resumed: false, stalled: true });
  });

  it("nextCursor says it stalled rather than move the cursor back when the previous cursor is later than the latest note plus the overlap", () => {
    expect(nextCursor(run({ previous: new Date("2026-12-01T22:40:00.000Z") }), 60)).toEqual({ cursor: WINDOW.end, resumed: false, stalled: true });
  });

  it("nextCursor says it stalled when the latest note is after the window's end", () => {
    expect(nextCursor(run({ latestNoteTime: new Date("2026-12-01T22:48:00.000Z") }), 60)).toEqual({ cursor: WINDOW.end, resumed: false, stalled: true });
  });

  it("nextCursor moves to the window end and says it stalled when no note's date lies inside the window", () => {
    expect(nextCursor(run({ latestNoteTime: null }), 60)).toEqual({ cursor: WINDOW.end, resumed: false, stalled: true });
  });

  it("nextCursor resumes from the latest note on a first gather when it is after the window's start", () => {
    expect(nextCursor(run({ previous: null }), 60)).toEqual({ cursor: new Date("2026-12-01T22:30:00.000Z"), resumed: true, stalled: false });
  });

  it("nextCursor moves to the window end and says it stalled on a first gather when the latest note is the window's start", () => {
    expect(nextCursor(run({ previous: null, latestNoteTime: WINDOW.start }), 60)).toEqual({ cursor: WINDOW.end, resumed: false, stalled: true });
  });

  it("nextCursor never moves past the window end when the latest note plus the overlap is after it", () => {
    expect(nextCursor(run({ latestNoteTime: new Date("2026-12-01T22:00:00.000Z") }), 60)).toEqual({ cursor: WINDOW.end, resumed: true, stalled: false });
  });
});
