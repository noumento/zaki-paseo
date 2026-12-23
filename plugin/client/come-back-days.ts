/**
 * BT-6d/T-0314 (UI-34; shared with UI-31 and UI-36): the days a task can come back on, as calendar dates (YYYY-MM-DD).
 * Pure and free of any time zone: a date is read by its parts and counted in UTC, never as an instant, so the day
 * never moves west of UTC. Her today is passed in.
 */
import { latestComeBackDay } from "../shared/tasks";

/** One day of the month grid: the date, and whether she can choose it. */
export interface DayCell {
  readonly day: string;
  readonly selectable: boolean;
}

/** A month as Monday-first weeks; a cell outside the month is null. prev and next are YYYY-MM, or null at a bound. */
export interface DayGrid {
  readonly month: string;
  readonly weeks: readonly (readonly (DayCell | null)[])[];
  readonly prev: string | null;
  readonly next: string | null;
}

/** The grid's column headings, Monday first, as its weeks are laid out. */
export const WEEK_HEADINGS: readonly string[] = Object.freeze(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const two = (n: number) => String(n).padStart(2, "0");

/** A YYYY-MM-DD date as UTC midnight, only to count and name calendar days. */
function utc(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date));
}

const iso = (at: Date) => at.getUTCFullYear() + "-" + two(at.getUTCMonth() + 1) + "-" + two(at.getUTCDate());

/** The date `n` days after `day` (before it when `n` is negative). */
export function addDays(day: string, n: number): string {
  const at = utc(day);
  at.setUTCDate(at.getUTCDate() + n);
  return iso(at);
}

/** "Tue 29 Dec", with " 2027" added when its year is not today's. */
export function dayWords(day: string, today: string): string {
  const at = utc(day);
  const words = WEEKDAYS[at.getUTCDay()] + " " + at.getUTCDate() + " " + MONTHS[at.getUTCMonth()];
  return day.slice(0, 4) === today.slice(0, 4) ? words : words + " " + at.getUTCFullYear();
}

/** "December 2026": a grid's heading. */
export function monthWords(month: string): string {
  const [year, number] = month.split("-").map(Number);
  return MONTH_NAMES[number - 1] + " " + year;
}

/** The month before or after `month` (YYYY-MM). */
function shiftMonth(month: string, by: number): string {
  const [year, number] = month.split("-").map(Number);
  const at = new Date(Date.UTC(year, number - 1 + by, 1));
  return at.getUTCFullYear() + "-" + two(at.getUTCMonth() + 1);
}

/**
 * The month grid; a day is selectable when it is after today and no later than latestComeBackDay(today). prev is null
 * from today's month back, next is null from the latest day's month on. Dates are fixed-width ISO text, so code-unit
 * order is date order.
 */
export function dayGrid(month: string, today: string): DayGrid {
  const latest = latestComeBackDay(today);
  const first = utc(month + "-01");
  const length = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  // Monday first: Sunday (0) is the seventh column.
  const lead = (first.getUTCDay() + 6) % 7;
  const cells: (DayCell | null)[] = Array.from({ length: lead }, () => null);
  for (let date = 1; date <= length; date++) {
    const day = month + "-" + two(date);
    cells.push({ day, selectable: day > today && day <= latest });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (DayCell | null)[][] = [];
  for (let at = 0; at < cells.length; at += 7) weeks.push(cells.slice(at, at + 7));
  return {
    month,
    weeks,
    prev: month <= today.slice(0, 7) ? null : shiftMonth(month, -1),
    next: month >= latest.slice(0, 7) ? null : shiftMonth(month, 1),
  };
}
