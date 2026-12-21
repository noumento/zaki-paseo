// TSK-14 (BT-6b/T-0288): a raw note's own date field (GTH-4) as the user's local date, YYYY-MM-DD. Ingest takes a
// task's asked date from it; T-0289 checks the suggestion window with it. Only ISO 8601 shapes are read; anything
// else, a missing field included, is null.
import { z } from "zod";
import { localDate } from "../today/read";

const DATE_ONLY = z.iso.date();
/** A date, T, hours and minutes, optional seconds and fraction, then optional Z or an offset of hours and minutes. */
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:(Z)|([+-])(\d{2}):?(\d{2}))?$/;

/** The note's date as a local date in `timeZone` (the daemon's own zone when unset), or null when it cannot be read. */
export function noteAskedDate(raw: string | undefined, timeZone?: string): string | null {
  if (raw === undefined) return null;
  // A date alone names a day, not an instant: kept as written.
  if (DATE_ONLY.safeParse(raw).success) return raw;
  const match = DATE_TIME.exec(raw);
  if (match === null || !DATE_ONLY.safeParse(match[1]).success) return null;
  const [, day, hh, mm, ss = "0", zulu, sign, oh, om] = match;
  const [hours, minutes, seconds] = [Number(hh), Number(mm), Number(ss)];
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  // A time with no zone names no instant: its written date is the source's own day.
  if (zulu === undefined && sign === undefined) return day;
  if (sign !== undefined && (Number(oh) > 23 || Number(om) > 59)) return null;
  const offset = sign === undefined ? 0 : (sign === "-" ? -1 : 1) * (Number(oh) * 60 + Number(om));
  const [year, month, date] = day.split("-").map(Number);
  // setUTCFullYear, not Date.UTC: Date.UTC reads years 0 to 99 as 1900 to 1999 (rt1 S1).
  const instant = new Date(0);
  instant.setUTCFullYear(year, month - 1, date);
  instant.setUTCHours(hours, minutes - offset, seconds, 0);
  const local = localDate(instant, timeZone);
  // Past year 9999 or before year 1000 the local date has no YYYY-MM-DD form; such a value would sort wrongly (rt1 S1).
  return DATE_ONLY.safeParse(local).success ? local : null;
}
