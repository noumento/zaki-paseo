// BT-5c/T-0147 (UI-21, UI-19): the words of "What Zaki did today": one row per entry with its time on his clock and
// one plain sentence from the entry's own record, and one sentence in place of rows that cannot be trusted. A fixed
// Offset is passed, so no test depends on the machine's zone.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DID_TODAY_TIME_STYLE, didTodayModel, todayOffset } from "./did-today-labels";

const PLUS_2 = () => 120;
const NAMES = new Map([
  ["gmail", "Gmail"],
  ["notion", "Notion"],
]);
const ok = (entries: unknown[], unreadable = 0) => ({ answer: { ok: true, entries, unreadable }, error: null });
const read = (source: string, status: string, startedAt: string, items: number) => ({ kind: "read", source, status, startedAt, items });
const update = (status: string, startedAt: string, pages: number) => ({ kind: "update", status, startedAt, pages });

describe("didTodayModel words each thing Zaki did today (UI-21)", () => {
  it("didTodayModel gives every kind and status its own sentence and his clock time, in the answer's order, when the answer parses", () => {
    const model = didTodayModel(
      ok([
        read("gmail", "running", "2026-12-07T17:43:00.000Z", 0),
        update("running", "2026-12-07T17:30:00.000Z", 0),
        read("gmail", "succeeded", "2026-12-07T16:00:00.000Z", 23),
        read("notion", "succeeded", "2026-12-07T15:00:00.000Z", 1),
        read("notion", "succeeded", "2026-12-07T14:00:00.000Z", 0),
        read("gmail", "capped", "2026-12-07T13:00:00.000Z", 40),
        read("notion", "failed", "2026-12-07T12:00:00.000Z", 0),
        read("gmail", "timed_out", "2026-12-07T11:00:00.000Z", 0),
        update("succeeded", "2026-12-07T10:04:00.000Z", 43),
        update("succeeded", "2026-12-07T09:00:00.000Z", 1),
        update("succeeded", "2026-12-07T08:00:00.000Z", 0),
        update("failed", "2026-12-07T07:00:00.000Z", 0),
      ]),
      NAMES,
      PLUS_2,
    );
    expect(model).toEqual({
      rows: [
        { time: "19:43", text: "Reading Gmail..." },
        { time: "19:30", text: "Updating your brain..." },
        { time: "18:00", text: "Read 23 items from Gmail." },
        { time: "17:00", text: "Read 1 item from Notion." },
        { time: "16:00", text: "Read Notion: nothing new." },
        { time: "15:00", text: "Read 40 items from Gmail, up to its limit." },
        { time: "14:00", text: "Couldn't read Notion." },
        { time: "13:00", text: "Couldn't finish reading Gmail in time." },
        { time: "12:04", text: "Updated 43 brain pages." },
        { time: "11:00", text: "Updated 1 brain page." },
        { time: "10:00", text: "Updated your brain: no page changed." },
        { time: "09:00", text: "Couldn't update your brain." },
      ],
      lines: [],
    });
  });

  it("didTodayModel names his project pages, a source with no row on the page as a tool, a timed-out update, and caps the list at 12 rows", () => {
    const entries = [
      read("pages", "succeeded", "2026-12-07T17:00:00.000Z", 4),
      read("google-drive", "failed", "2026-12-07T16:00:00.000Z", 0),
      update("timed_out", "2026-12-07T15:00:00.000Z", 0),
      ...Array.from({ length: 12 }, (_, i) => read("gmail", "succeeded", `2026-12-07T${String(14 - i).padStart(2, "0")}:00:00.000Z`, 2)),
    ];
    const model = didTodayModel(ok(entries, 1), NAMES, PLUS_2);
    expect({ first: model.rows.slice(0, 3), count: model.rows.length, lastTime: model.rows[11].time, lines: model.lines }).toEqual({
      first: [
        { time: "19:00", text: "Read 4 items from your project pages." },
        { time: "18:00", text: "Couldn't read a tool." },
        { time: "17:00", text: "Couldn't finish updating your brain in time." },
      ],
      count: 12,
      lastTime: "08:00",
      lines: ["And 3 more today.", "Some of Zaki's records could not be read, so this list may miss something."],
    });
  });

  it("didTodayModel shows one sentence and no time when the answer is missing, refused, unreachable, empty or fails its schema", () => {
    const cases = [
      { answer: null, error: null },
      { answer: { ok: false, reason: "settings-invalid" }, error: null },
      { answer: { ok: false, reason: "unreadable" }, error: null },
      { answer: null, error: "Could not reach the Zaki plugin: /Users/jo/Zaki/state/runs is gone" },
      ok([]),
      ok([read("gmail", "succeeded", "2026-12-07 16:00", 3)]),
      ok([{ ...read("gmail", "succeeded", "2026-12-07T16:00:00.000Z", 3), runId: "20261207T160000Z-00000001" }]),
    ];
    expect(cases.map((state) => didTodayModel(state, NAMES, PLUS_2))).toEqual([
      { rows: [], lines: ["Checking what Zaki did today..."] },
      { rows: [], lines: ["Zaki could not find its folder, so it cannot say what it did today."] },
      { rows: [], lines: ["Zaki could not read what it did today."] },
      { rows: [], lines: ["Could not reach the Zaki plugin: a folder on this computer is gone"] },
      { rows: [], lines: ["Nothing yet today."] },
      { rows: [], lines: ["Zaki could not read what it did today."] },
      { rows: [], lines: ["Zaki could not read what it did today."] },
    ]);
  });
});

// BT-6c/T-0298 (PPL-2): research notes are a run of the source "web".
describe("didTodayModel names the web (PPL-2)", () => {
  it("didTodayModel says the web, and still says a tool for a source it does not know", () => {
    const at = "2026-12-07T16:00:00.000Z";
    expect(didTodayModel(ok([read("web", "succeeded", at, 3), read("web2", "succeeded", at, 3)]), NAMES, PLUS_2).rows.map((row) => row.text)).toEqual(["Read 3 items from the web.", "Read 3 items from a tool."]);
  });
});

describe("todayOffset sends the offset in force at his local midnight (UI-21)", () => {
  it("todayOffset answers the offset at midnight, not the one now, on the day the clocks go forward at 01:00 UTC", () => {
    const london = (at: Date) => (at.getTime() >= Date.parse("2026-03-29T01:00:00.000Z") ? 60 : 0);
    expect([todayOffset(new Date("2026-03-29T12:00:00.000Z"), london), todayOffset(new Date("2026-03-30T12:00:00.000Z"), london), todayOffset(new Date("2026-12-07T15:00:00.000Z"), () => -300)]).toEqual([0, 60, -300]);
  });
});

// BT-5c/T-0160 (UI-21, UI-19): the walk showed "04:4 / 0", a time broken over two lines in a column narrower than it.
describe("the time column keeps a whole time on one line (UI-21)", () => {
  it("DID_TODAY_TIME_STYLE never lets the column shrink below its time and leaves it room for 23:59", () => {
    expect(DID_TODAY_TIME_STYLE).toEqual({ minWidth: 44, flexShrink: 0 });
  });

  it("the status page's time Text uses DID_TODAY_TIME_STYLE on one line, and no fixed width (source pin)", () => {
    const view = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "status-view.tsx"), "utf8");
    const pinned = "<Text style={[styles.muted, DID_TODAY_TIME_STYLE]} numberOfLines={1}>";
    expect([view.split(pinned).length - 1, view.split("{ width: 38 }").length - 1]).toEqual([1, 0]);
  });
});
