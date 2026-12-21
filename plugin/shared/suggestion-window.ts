// BT-6b/T-0287 (TSK-13, CMP-11): the suggestion window, defined only here: today and the 6 days before it, 7
// calendar days. A leaf module: it imports nothing, so the server and client halves can both use it.

/** How many calendar days the suggestion window holds, today included (the Human's ruling of 2026-12-21). */
export const SUGGESTION_WINDOW_DAYS = 7;

const DATE_SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

/** The first date, YYYY-MM-DD, of the suggestion window that ends on `today` (a YYYY-MM-DD date); null when `today` is not one. */
export function suggestionWindowStart(today: string): string | null {
  const parts = DATE_SHAPE.exec(today);
  if (parts === null) return null;
  const at = Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]));
  // A date such as 2026-02-30 rolls over to another day: it is not a date.
  if (new Date(at).toISOString().slice(0, 10) !== today) return null;
  return new Date(at - (SUGGESTION_WINDOW_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
}
