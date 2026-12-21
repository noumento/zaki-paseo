// BT-6c/T-0301 (MTG-1): when a meeting is due for a prep, one arm per reason and per reason not to. The time zone is
// always passed, never the test machine's.
import { describe, expect, it } from "vitest";
import { type BriefRecord, eventFingerprint, meetingRefOf } from "../../shared/calendar";
import { localDate } from "../today/read";
import { prepReason } from "./due";
import { MEETING, type TimedEvent } from "./meeting.fixture";

const NOW = "2026-12-21T12:00:00.000Z";
const brief = (over: Partial<BriefRecord> = {}): BriefRecord => ({
  schema: 1,
  meeting: meetingRefOf(MEETING),
  preparedAt: "2026-12-21T08:00:00.000Z",
  fingerprint: eventFingerprint(MEETING),
  failedAt: null,
  ...over,
});
const judge = (record: BriefRecord | null, over: { event?: TimedEvent; now?: string; zone?: string; owed?: boolean } = {}) =>
  prepReason(over.event ?? MEETING, record, { now: new Date(over.now ?? NOW), dateOf: (at) => localDate(at, over.zone ?? "UTC"), owed: over.owed ?? false });
const at = (start: string, end: string): TimedEvent => ({ ...MEETING, start, end });

describe("prepReason (MTG-1)", () => {
  it("says no-brief-today when there is no record, which is also how a brief that cannot be read reads", () => {
    expect(judge(null)).toBe("no-brief-today");
  });
  it("says no-brief-today when only failures are recorded", () => {
    expect(judge(brief({ preparedAt: null, fingerprint: null, failedAt: "2026-12-21T09:00:00.000Z" }))).toBe("no-brief-today");
  });
  it("says current when the brief is from today and nothing changed", () => {
    expect(judge(brief())).toBe("current");
  });
  it("says no-brief-today when the brief is from yesterday, also on an afternoon", () => {
    expect(judge(brief({ preparedAt: "2026-12-20T15:00:00.000Z" }), { now: "2026-12-21T15:30:00.000Z" })).toBe("no-brief-today");
  });
  it("says no-brief-today when the brief's day is after today, as after a clock set back", () => {
    expect(judge(brief({ preparedAt: "2026-12-22T08:00:00.000Z" }))).toBe("no-brief-today");
  });
  it.each([
    // 23:30 and 00:30 in Auckland (UTC+13): one UTC day, two of hers.
    ["one UTC day, two local days", "2026-12-21T10:30:00.000Z", "2026-12-21T11:30:00.000Z", "Pacific/Auckland", "no-brief-today"],
    // 17:00 and 21:00 in New York (UTC-5): two UTC days, one of hers.
    ["two UTC days, one local day", "2026-12-21T22:00:00.000Z", "2026-12-22T02:00:00.000Z", "America/New_York", "current"],
  ])("reads today in her time zone: %s", (_name, preparedAt, now, zone, expected) => {
    expect(judge(brief({ preparedAt }), { now, zone })).toBe(expected);
  });
  it("says changed when the event is not the one the brief was prepared from, and not when only an answer changed", () => {
    const answered = { ...MEETING, attendees: MEETING.attendees.map((one) => ({ ...one, response: "declined" as const })) };
    expect([judge(brief(), { event: { ...MEETING, location: "Room 5" } }), judge(brief(), { event: answered })]).toEqual(["changed", "current"]);
  });
  it("says failed when the latest prep failed after today's brief", () => {
    expect(judge(brief({ failedAt: "2026-12-21T11:00:00.000Z" }))).toBe("failed");
  });
  it("says refresh when a Refresh is owed and nothing else makes it due", () => {
    expect([judge(brief(), { owed: true }), judge(null, { owed: true })]).toEqual(["refresh", "no-brief-today"]);
  });
  it.each([true, false])("says ended when the meeting is over, a Refresh owed or not (%s)", (owed) => {
    expect([judge(null, { event: at("2026-12-21T10:00:00.000Z", NOW), owed }), judge(null, { event: at("2026-12-21T10:00:00.000Z", "2026-12-21T12:00:00.001Z"), owed })]).toEqual([
      "ended",
      "no-brief-today",
    ]);
  });
});
