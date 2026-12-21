// BT-6c/T-0297 (UI-29): where each meeting sits in the day's hour grid. Times are placed on her wall clock, through
// ui/time.ts. Pure, so the positions are tested without a screen.
import type { CalendarDay } from "../shared/calendar";
import { atClock, deviceOffset, type Offset, wallDate } from "./ui/time";

export type DayRow = CalendarDay["events"][number];

export const HOUR_PX = 52;
/** The hours shown when no meeting needs more. */
export const GRID_HOURS = { from: 8, to: 18 } as const;
/** A shorter meeting is drawn as this long, so it can be read and pressed. */
export const SHORTEST_DRAWN = 30;
/** From this length a block has a second line. */
const TWO_LINES_FROM = 45;
const DAY_MINUTES = 24 * 60;

export interface GridBlock {
  row: DayRow;
  top: number;
  height: number;
  /** Its place among the `lanes` meetings side by side, from 0. */
  lane: number;
  lanes: number;
  twoLines: boolean;
}
export interface DayGrid {
  from: number;
  to: number;
  height: number;
  hours: { label: string; top: number }[];
  blocks: GridBlock[];
}

/** "09:30" on her clock. */
export const clock = (iso: string, offset: Offset = deviceOffset): string => atClock(iso, offset).slice("at ".length);

/** Minutes from the date's midnight to the instant on her wall clock; negative before that date. */
function minutesOn(iso: string, date: string, offset: Offset): number {
  const days = (Date.parse(wallDate(new Date(iso), offset)) - Date.parse(date)) / 86_400_000;
  const [hours, minutes] = clock(iso, offset).split(":").map(Number);
  return days * DAY_MINUTES + hours * 60 + minutes;
}

const within = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Timed meetings only: an all-day event is a row above the grid. A meeting across midnight is cut to the date. */
export function dayGrid(rows: readonly DayRow[], date: string, offset: Offset = deviceOffset): DayGrid {
  const spans = rows
    .filter((row) => !row.event.allDay)
    .map((row) => {
      const start = within(minutesOn(row.event.start, date, offset), 0, DAY_MINUTES - SHORTEST_DRAWN);
      const end = within(minutesOn(row.event.end, date, offset), start, DAY_MINUTES);
      return { row, start, end: Math.max(end, start + SHORTEST_DRAWN) };
    })
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const from = Math.min(GRID_HOURS.from, ...spans.map((span) => Math.floor(span.start / 60)));
  const to = Math.max(GRID_HOURS.to, ...spans.map((span) => Math.ceil(span.end / 60)));
  const px = (minutes: number) => ((minutes - from * 60) / 60) * HOUR_PX;

  const blocks: GridBlock[] = [];
  // A group is a run of meetings each overlapping an earlier one of it; they share one number of lanes.
  let group: GridBlock[] = [];
  let laneEnds: number[] = [];
  const close = () => {
    for (const block of group) block.lanes = laneEnds.length;
    group = [];
    laneEnds = [];
  };
  for (const { row, start, end } of spans) {
    if (laneEnds.every((busyUntil) => busyUntil <= start)) close();
    const free = laneEnds.findIndex((busyUntil) => busyUntil <= start);
    const lane = free === -1 ? laneEnds.length : free;
    laneEnds[lane] = end;
    const block = { row, top: px(start) + 1, height: px(end) - px(start) - 2, lane, lanes: 1, twoLines: end - start >= TWO_LINES_FROM };
    group.push(block);
    blocks.push(block);
  }
  close();
  const hours = Array.from({ length: to - from - 1 }, (_, i) => ({ label: String(from + i + 1).padStart(2, "0") + ":00", top: (i + 1) * HOUR_PX }));
  return { from, to, height: (to - from) * HOUR_PX, hours, blocks };
}

/** Where the line for now goes, or null on another day and outside the hours shown. */
export function nowTop(now: Date, day: { date: string; today: string }, grid: Pick<DayGrid, "from" | "to">, offset: Offset = deviceOffset): number | null {
  if (day.date !== day.today) return null;
  const minutes = minutesOn(now.toISOString(), day.date, offset);
  return minutes < grid.from * 60 || minutes > grid.to * 60 ? null : ((minutes - grid.from * 60) / 60) * HOUR_PX;
}
