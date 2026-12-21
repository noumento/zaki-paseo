// BT-5c/T-0144 (UI-19): times read as people say them, in his time zone, and never in UTC or as an ISO timestamp.
import { describe, expect, it } from "vitest";
import { ago, askedWords, atClock, dayMonth, deviceOffset, type Offset, taskAge, wallDate } from "./time";

/** 20:40 UTC on 6 December 2026: 22:40 two hours east of UTC, 15:40 five hours west. */
const NOW = new Date("2026-12-06T20:40:00.000Z");
const EAST: Offset = () => 120;
const WEST: Offset = () => -300;
const before = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/** A time in UTC, an ISO date, or a T between a date and a time. */
const FORBIDDEN = /UTC|\d{4}-\d{2}-\d{2}|\dT\d/;

describe("time (UI-19)", () => {
  it("time words each shape as people say it when the clock and time zone are fixed", () => {
    expect([
      ago(before(0.5), NOW, EAST),
      ago(before(5), NOW, EAST),
      ago(before(60), NOW, EAST),
      ago(before(120), NOW, EAST),
      ago(before(24 * 60 - 1), NOW, EAST),
      ago(before(24 * 60), NOW, EAST),
      ago("2026-10-21T10:00:00.000Z", NOW, EAST),
      dayMonth("2026-10-21T10:00:00.000Z", NOW, EAST),
      dayMonth("2025-10-21T10:00:00.000Z", NOW, EAST),
      atClock(NOW.toISOString(), EAST),
      atClock("2026-12-06T08:05:00.000Z", EAST),
    ]).toEqual(["just now", "5 min ago", "1 h ago", "2 h ago", "23 h ago", "5 Dec", "21 Oct", "21 Oct", "21 Oct 2025", "at 22:40", "at 10:05"]);
  });

  it("time follows his time zone when the offset east and west of UTC differ", () => {
    // 23:30 UTC on 21 October is 01:30 on the 22nd two hours east, and 18:30 on the 21st five hours west.
    const late = "2026-10-21T23:30:00.000Z";
    expect([atClock(NOW.toISOString(), WEST), atClock(late, EAST), atClock(late, WEST), dayMonth(late, NOW, EAST), dayMonth(late, NOW, WEST)]).toEqual([
      "at 15:40",
      "at 01:30",
      "at 18:30",
      "22 Oct",
      "21 Oct",
    ]);
  });

  it("time never shows UTC or an ISO timestamp when every output is swept with a matcher control", () => {
    const outputs = [EAST, WEST].flatMap((offset) => [
      ...[0.5, 5, 90, 60 * 30, 60 * 24 * 400].map((minutes) => ago(before(minutes), NOW, offset)),
      dayMonth("2025-01-02T03:04:00.000Z", NOW, offset),
      atClock("2026-12-06T00:00:00.000Z", offset),
    ]);
    // Matcher control, from planted strings only: each offender shape is flagged and each legitimate one cleared.
    const planted = ["2026-12-06 22:40 UTC", "2026-12-06T22:40:00Z", "22:40 UTC", "2026-12-06", "21 Oct", "at 22:40", "2 h ago", "21 Oct 2025"];
    expect([planted.map((text) => FORBIDDEN.test(text)), outputs.length, outputs.filter((text) => text === "" || FORBIDDEN.test(text))]).toEqual([
      [true, true, true, true, false, false, false, false],
      14,
      [],
    ]);
  });

  it("deviceOffset is his device's offset east of UTC at each instant when no offset is given", () => {
    const winter = new Date("2026-01-15T12:00:00.000Z");
    const summer = new Date("2026-07-15T12:00:00.000Z");
    expect([deviceOffset(winter), deviceOffset(summer)]).toEqual([-winter.getTimezoneOffset(), -summer.getTimezoneOffset()]);
  });
});

// BT-6b/T-0290 (UI-27): the asked date is a calendar day, compared to his local today as a day, never as an instant.
describe("asked words (UI-27)", () => {
  it("askedWords says today, yesterday or the date when the asked day and today are fixed", () => {
    expect([
      askedWords("2026-12-21", "2026-12-21"),
      askedWords("2026-12-20", "2026-12-21"),
      askedWords("2026-12-19", "2026-12-21"),
      askedWords("2026-12-03", "2026-12-21"),
      askedWords("2026-01-09", "2026-12-21"),
    ]).toEqual(["Asked today", "Asked yesterday", "Asked 19 Dec", "Asked 3 Dec", "Asked 9 Jan"]);
  });

  it("askedWords shows the year only when the asked day is in another year than today", () => {
    expect([askedWords("2025-12-30", "2026-01-01"), askedWords("2025-12-31", "2026-01-01"), askedWords("2026-01-01", "2026-12-31"), askedWords("2024-06-01", "2026-12-21")]).toEqual([
      "Asked 30 Dec 2025",
      "Asked yesterday",
      "Asked 1 Jan",
      "Asked 1 Jun 2024",
    ]);
  });

  it("askedWords counts yesterday across a month end and a leap day when the days are calendar days", () => {
    expect([askedWords("2026-11-30", "2026-12-01"), askedWords("2028-02-29", "2028-03-01"), askedWords("2028-02-28", "2028-03-01"), askedWords("2027-02-28", "2027-03-01")]).toEqual([
      "Asked yesterday",
      "Asked yesterday",
      "Asked 28 Feb",
      "Asked yesterday",
    ]);
  });

  it("askedWords shows the date, never today, when the asked day is after today", () => {
    expect([askedWords("2026-12-22", "2026-12-21"), askedWords("2027-01-02", "2026-12-21")]).toEqual(["Asked 22 Dec", "Asked 2 Jan 2027"]);
  });

  it("wallDate is his calendar day when the instant is near midnight east and west of UTC", () => {
    // 04:30 UTC on 22 Dec is 23:30 on the 21st five hours west; 23:30 UTC on 21 Dec is 00:30 on the 22nd one hour east.
    expect([wallDate(new Date("2026-12-22T04:30:00.000Z"), () => -300), wallDate(new Date("2026-12-21T23:30:00.000Z"), () => 60), wallDate(new Date("2026-12-21T12:00:00.000Z"), () => 0)]).toEqual([
      "2026-12-21",
      "2026-12-22",
      "2026-12-21",
    ]);
  });

  it("taskAge says Asked today west of UTC and Asked yesterday east of UTC when the clock is near midnight", () => {
    const westNow = new Date("2026-12-22T04:30:00.000Z");
    const eastNow = new Date("2026-12-21T23:30:00.000Z");
    const task = { asked: "2026-12-21", created: "2026-12-21T20:00:00.000Z" };
    expect([taskAge(task, westNow, wallDate(westNow, () => -300)), taskAge(task, eastNow, wallDate(eastNow, () => 60))]).toEqual(["Asked today", "Asked yesterday"]);
  });

  it("taskAge reads an age over a day on his calendar when the task has no asked date and the offset is given", () => {
    // 23:30 UTC on 21 October is the 22nd two hours east and the 21st five hours west.
    const created = "2026-10-21T23:30:00.000Z";
    expect([taskAge({ created }, NOW, "2026-12-06", EAST), taskAge({ created }, NOW, "2026-12-06", WEST)]).toEqual(["22 Oct", "21 Oct"]);
  });

  it("taskAge keeps the age from created when the task has no asked date", () => {
    expect([taskAge({ created: before(120) }, NOW, "2026-12-06"), taskAge({ created: before(0.5) }, NOW, "2026-12-06"), taskAge({ asked: "2026-12-01", created: before(120) }, NOW, "2026-12-06")]).toEqual([
      "2 h ago",
      "just now",
      "Asked 1 Dec",
    ]);
  });
});
