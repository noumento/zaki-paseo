// TSK-14 (BT-6b/T-0288): a raw note's own date field (GTH-4) read as the user's local date. Time zones are passed
// explicitly, so no result depends on the zone of the machine running the tests.
import { describe, expect, it } from "vitest";
import { noteAskedDate } from "./note-date";

describe("TSK-14: noteAskedDate", () => {
  it.each([
    ["a date alone, as written", "2026-12-03", "UTC", "2026-12-03"],
    ["a date alone, whatever the zone", "2026-12-03", "Pacific/Auckland", "2026-12-03"],
    ["a UTC time, in UTC", "2026-12-03T23:30:00Z", "UTC", "2026-12-03"],
    ["a UTC time, on the next day in Auckland", "2026-12-03T23:30:00Z", "Pacific/Auckland", "2026-12-04"],
    ["a UTC time with milliseconds, on the day before in Los Angeles", "2026-12-03T05:00:00.000Z", "America/Los_Angeles", "2026-12-02"],
    ["a time with an offset, in UTC", "2026-12-03T01:00:00+02:00", "UTC", "2026-12-02"],
    ["a time with an offset and no seconds", "2026-12-03T10:00+02:00", "UTC", "2026-12-03"],
    ["a time with a negative offset, on the next day in UTC", "2026-12-03T22:00:00-05:00", "UTC", "2026-12-04"],
    ["a time with an offset written without a colon", "2026-12-03T01:00:00+0200", "UTC", "2026-12-02"],
    ["a UTC time with no seconds", "2026-12-03T23:30Z", "Pacific/Auckland", "2026-12-04"],
    // Shape (c): refusing a format the model may write would drop the suggestion for good (orchestrator's ruling R2).
    ["a time with no offset, by its written date", "2026-12-03T23:30:00", "Pacific/Auckland", "2026-12-03"],
  ])("noteAskedDate reads %s", (_, raw, zone, expected) => {
    expect(noteAskedDate(raw, zone)).toBe(expected);
  });

  it.each([
    ["no date field", undefined],
    ["an empty date", ""],
    ["a date with a space before the time", "2026-12-03 10:00:00"],
    ["a date with a weekday", "Thu, 3 Dec 2026 10:00:00 +0000"],
    ["a day that does not exist", "2026-02-30"],
    ["a month 13", "2026-13-01"],
    ["a time that does not exist", "2026-12-03T25:00:00Z"],
    ["a day-first date", "03/12/2026"],
    ["words", "yesterday"],
    ["a date with text after it", "2026-12-03 (approx)"],
    ["a date with surrounding spaces", " 2026-12-03 "],
    ["a time on a day that does not exist", "2026-02-30T10:00:00Z"],
    ["a minute 60", "2026-12-03T10:60:00Z"],
    ["a second 60", "2026-12-03T10:00:60Z"],
    ["an offset of hours only", "2026-12-03T10:00:00+02"],
    ["an offset hour 24", "2026-12-03T10:00:00+24:00"],
    ["an offset minute 60", "2026-12-03T10:00:00+02:60"],
    ["a lower-case z", "2026-12-03T10:00:00z"],
    // An instant past year 9999 has no YYYY-MM-DD form: "10000-01-01" would sort before every real date (rt1 S1).
    ["a time whose local date falls past year 9999", "9999-12-31T23:30:00-05:00"],
  ])("noteAskedDate gives null for %s", (_, raw) => {
    expect(noteAskedDate(raw, "UTC")).toBeNull();
  });

  it("noteAskedDate gives null for a year-0099 time, never a year of the 1900s, and keeps a year-0099 date alone as written (rt1 S1)", () => {
    expect([noteAskedDate("0099-06-01T10:00:00Z", "UTC"), noteAskedDate("0099-06-01", "UTC")]).toEqual([null, "0099-06-01"]);
  });

  it("noteAskedDate reads a good date beside a broken one (control for the null rows)", () => {
    expect([noteAskedDate("2026-12-03", "UTC"), noteAskedDate("2026-12-3", "UTC")]).toEqual(["2026-12-03", null]);
  });
});
