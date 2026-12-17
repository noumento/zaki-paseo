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

/** "just now", "5 min ago", "2 h ago" under a day; after that, the date as dayMonth gives it. */
export function ago(iso: string, now: Date, offset: Offset = deviceOffset): string {
  const minutes = Math.floor((now.getTime() - Date.parse(iso)) / MINUTE);
  if (!(minutes >= 1)) return "just now";
  if (minutes < 60) return minutes + " min ago";
  if (minutes < 24 * 60) return Math.floor(minutes / 60) + " h ago";
  return dayMonth(iso, now, offset);
}
