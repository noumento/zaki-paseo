// BT-5c/T-0144 (UI-19): times read as people say them, in his time zone, and never in UTC or as an ISO timestamp.
import { describe, expect, it } from "vitest";
import { ago, atClock, dayMonth, deviceOffset, type Offset } from "./time";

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
