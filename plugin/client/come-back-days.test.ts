// BT-6d/T-0314 (UI-34; shared with UI-31 and UI-36 by the orchestrator's ruling R5): the days a task can come back on.
// Every value is typed here by hand from a calendar: 1 Dec 2026 is a Tuesday, 22 Dec 2026 a Tuesday, 1 Dec 2027 a
// Wednesday, 1 Jan 2027 a Friday.
import { describe, expect, it } from "vitest";
import { addDays, type DayGrid, dayGrid, dayWords, monthWords, WEEK_HEADINGS } from "./come-back-days";

const TODAY = "2026-12-22";

/** A grid's weeks as day-of-month numbers (null outside the month), and the days she can choose. */
const shape = (grid: DayGrid) => ({
  weeks: grid.weeks.map((week) => week.map((cell) => (cell === null ? null : Number(cell.day.slice(8))))),
  selectable: grid.weeks.flat().flatMap((cell) => (cell !== null && cell.selectable ? [cell.day] : [])),
  prev: grid.prev,
  next: grid.next,
});

describe("come-back days (UI-34)", () => {
  it("addDays counts calendar days across a month end, a year end, a leap day and backwards when given a date", () => {
    expect([
      addDays(TODAY, 1),
      addDays(TODAY, 7),
      addDays("2026-12-31", 1),
      addDays("2026-12-31", 7),
      addDays("2028-02-28", 1),
      addDays("2027-02-28", 1),
      addDays("2027-03-01", -1),
      addDays("2026-03-28", 7),
      addDays(TODAY, 0),
    ]).toEqual(["2026-12-23", "2026-12-29", "2027-01-01", "2027-01-07", "2028-02-29", "2027-03-01", "2027-02-28", "2026-04-04", TODAY]);
  });

  it("dayWords names the weekday, day and month and adds the year only when it is not today's year", () => {
    expect([dayWords("2026-12-29", TODAY), dayWords("2026-12-23", TODAY), dayWords("2027-01-05", TODAY), dayWords("2027-01-05", "2027-01-01"), dayWords("2026-02-01", TODAY)]).toEqual([
      "Tue 29 Dec",
      "Wed 23 Dec",
      "Tue 5 Jan 2027",
      "Tue 5 Jan",
      "Sun 1 Feb",
    ]);
  });

  it("monthWords names a grid's month and year and the headings name its columns Monday first", () => {
    expect([monthWords("2026-12"), monthWords("2027-01"), [...WEEK_HEADINGS]]).toEqual(["December 2026", "January 2027", ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]]);
  });

  it("dayGrid lays today's month out Monday first with only the days after today choosable and no way back before it", () => {
    expect(shape(dayGrid("2026-12", TODAY))).toEqual({
      weeks: [
        [null, 1, 2, 3, 4, 5, 6],
        [7, 8, 9, 10, 11, 12, 13],
        [14, 15, 16, 17, 18, 19, 20],
        [21, 22, 23, 24, 25, 26, 27],
        [28, 29, 30, 31, null, null, null],
      ],
      selectable: ["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"],
      prev: null,
      next: "2027-01",
    });
  });

  it("dayGrid ends at the same date a year on and offers no month after it when the grid reaches the latest day", () => {
    const last = shape(dayGrid("2027-12", TODAY));
    expect([last.weeks[0], last.selectable.at(0), last.selectable.at(-1), last.selectable.length, last.prev, last.next]).toEqual([
      [null, null, 1, 2, 3, 4, 5],
      "2027-12-01",
      "2027-12-22",
      22,
      "2027-11",
      null,
    ]);
  });

  it("dayGrid lets every day of a month between the bounds be chosen and pages both ways from it", () => {
    const mid = shape(dayGrid("2027-01", TODAY));
    expect([mid.weeks[0], mid.selectable.length, mid.prev, mid.next]).toEqual([[null, null, null, null, 1, 2, 3], 31, "2026-12", "2027-02"]);
  });

  // Red-team r1 N2: from 29 February the latest day is 1 March a year on (latestComeBackDay), so March is the last month.
  it("dayGrid ends on 1 March a year on when today is 29 February", () => {
    const last = shape(dayGrid("2029-03", "2028-02-29"));
    expect([last.selectable, last.next, dayGrid("2029-02", "2028-02-29").next, shape(dayGrid("2028-02", "2028-02-29")).selectable]).toEqual([["2029-03-01"], null, "2029-03", []]);
  });

  it("dayGrid offers no choosable day and no paging outward when the month is before today's or after the latest", () => {
    const before = shape(dayGrid("2026-11", TODAY));
    const after = shape(dayGrid("2028-01", TODAY));
    expect([before.selectable, before.prev, after.selectable, after.next]).toEqual([[], null, [], null]);
  });
});
