// BT-6c/T-0297 (UI-29): the opened meeting, as plain functions: which row it is, where its card goes, how its tasks are
// split, and where the line about an action shows. An answer can arrive after she has opened another meeting, so each
// line keeps the meeting it is about.
import { type CalendarDay, meetingKey } from "../shared/calendar";
import type { DayRow } from "./calendar-grid";
import { meetingTitle } from "./calendar-labels";
import { SPACE } from "./ui/look";

export interface Notice {
  key: string;
  title: string;
  line: string;
}

/** The open meeting's row in the newest answer; null when nothing is open or the meeting is no longer there. */
export const openRow = (day: CalendarDay | null, openKey: string | null): DayRow | null => day?.events.find((row) => meetingKey(row.meeting) === openKey) ?? null;

/** A meeting's suggestions, waiting for her answer, and its other tasks. */
export function splitTasks(row: DayRow): { suggestions: DayRow["tasks"]; tasks: DayRow["tasks"] } {
  return { suggestions: row.tasks.filter((task) => task.status === "triage"), tasks: row.tasks.filter((task) => task.status !== "triage") };
}

/** A line about the meeting, kept with its key and the title shown for it. */
export const noticeOf = (row: DayRow, line: string): Notice => ({ key: meetingKey(row.meeting), title: meetingTitle(row.event), line });

/** Where a line shows: on the card of its own meeting, else above the grid with the meeting's title. */
export function noticePlace(notice: Notice | null, shownKey: string | null): { card: string | null; panel: string | null } {
  if (notice === null) return { card: null, panel: null };
  return notice.key === shownKey ? { card: notice.line, panel: null } : { card: null, panel: notice.title + ": " + notice.line };
}

/**
 * The card's top inside Today, from three places on the window: the press, the pressed meeting and Today's own top. The
 * card's title is level with the press, so it shows wherever she has scrolled to. A key press has no place, or 0: then
 * it is level with the meeting.
 */
export function cardTop(pressY: number | undefined, blockY: number, frameY: number): number {
  return Math.max(SPACE.l, (pressY || blockY) - frameY - SPACE.l);
}
