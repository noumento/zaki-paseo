/**
 * BT-5c/T-0144 (UI-19): times as people say them, in his time zone: "2 h ago", "21 Oct", "at 22:40". Never a
 * time in UTC and never an ISO timestamp. Pure: no React Native import, so the label modules and their tests use it.
 */

/** Minutes east of UTC in his time zone at that instant (taken per instant, so a summer-time change is respected). */
export type Offset = (at: Date) => number;

/** His device's time zone, as the app reports it. */
export const deviceOffset: Offset = (at) => -at.getTimezoneOffset();

const MINUTE = 60_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The instant moved onto his wall clock, to be read with the UTC getters. */
function wall(at: Date, offset: Offset): Date {
  return new Date(at.getTime() + offset(at) * MINUTE);
}

const two = (n: number) => String(n).padStart(2, "0");

/** "21 Oct", or "21 Oct 2025" when the year differs from now's, on his calendar. */
export function dayMonth(iso: string, now: Date, offset: Offset = deviceOffset): string {
  const at = wall(new Date(iso), offset);
  const text = at.getUTCDate() + " " + MONTHS[at.getUTCMonth()];
  return at.getUTCFullYear() === wall(now, offset).getUTCFullYear() ? text : text + " " + at.getUTCFullYear();
}

/** "at 22:40" on his clock. */
export function atClock(iso: string, offset: Offset = deviceOffset): string {
  const at = wall(new Date(iso), offset);
  return "at " + two(at.getUTCHours()) + ":" + two(at.getUTCMinutes());
}

/** His calendar date, YYYY-MM-DD, at `now` on his clock. */
export function wallDate(now: Date, offset: Offset = deviceOffset): string {
  const at = wall(now, offset);
  return at.getUTCFullYear() + "-" + two(at.getUTCMonth() + 1) + "-" + two(at.getUTCDate());
}

/** A YYYY-MM-DD calendar date as a UTC midnight, only to count whole days between two such dates. */
function calendarDay(date: string): Date {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day));
}

/**
 * BT-6b/T-0290 (UI-27): "Asked today", "Asked yesterday" or "Asked 3 Dec" ("Asked 3 Dec 2025" when the year is not
 * today's). The asked date and today are calendar dates (YYYY-MM-DD), compared as days and never read as instants,
 * which would move the day west of UTC. A date after today shows as a date.
 */
export function askedWords(asked: string, today: string): string {
  const at = calendarDay(asked);
  const now = calendarDay(today);
  const days = Math.round((now.getTime() - at.getTime()) / 86_400_000);
  if (days === 0) return "Asked today";
  if (days === 1) return "Asked yesterday";
  const text = "Asked " + at.getUTCDate() + " " + MONTHS[at.getUTCMonth()];
  return at.getUTCFullYear() === now.getUTCFullYear() ? text : text + " " + at.getUTCFullYear();
}

/**
 * UI-27: a task's age on a card: its asked words when it has an asked date, else its age from created. Today passes
 * the server's local date; Sort and the Tasks preview pass wallDate(now). The two agree when the app and the daemon
 * share a time zone.
 */
export function taskAge(task: { asked?: string; created: string }, now: Date, today: string, offset: Offset = deviceOffset): string {
  return task.asked === undefined ? ago(task.created, now, offset) : askedWords(task.asked, today);
}

/** "just now", "5 min ago", "2 h ago" under a day; after that, the date as dayMonth gives it. */
export function ago(iso: string, now: Date, offset: Offset = deviceOffset): string {
  const minutes = Math.floor((now.getTime() - Date.parse(iso)) / MINUTE);
  if (!(minutes >= 1)) return "just now";
  if (minutes < 60) return minutes + " min ago";
  if (minutes < 24 * 60) return Math.floor(minutes / 60) + " h ago";
  return dayMonth(iso, now, offset);
}
