// BT-6c/T-0297 (UI-29, MTG-5): every word Today's calendar shows, from one calendar.day answer. The server decides what
// is prepared, what is being read and which days have meetings; this module only words it. A server refusal is shown by
// its own message. Titles and names were written by other people and are shown as plain Text. Pure: no React Native.
import { addDays, type BriefState, type Brief, CALENDAR_REFUSALS, type CalendarDay, type CalendarEvent, DAY_RANGE, type EventAttendee } from "../shared/calendar";
import { clock, type DayRow } from "./calendar-grid";
import type { CalendarState } from "./calendar-state";
import { ago, dayMonth, deviceOffset, type Offset, wallDate } from "./ui/time";
import { plural } from "./ui/plural";

export const CALENDAR_WORDS = {
  today: "Today",
  previous: "Previous day",
  next: "Next day",
  refresh: "Refresh calendar",
  close: "Close",
  reading: "Reading your calendar…",
  neverRead: "Your calendar has not been read yet. Press Refresh to read it.",
  noCalendar: "None of your tools has a calendar. Press Refresh to look again.",
  noMeetings: "No meetings",
  noTitle: "No title",
  allDay: "All day",
  cancelled: "Cancelled",
  declined: "You declined",
  expected: "What's expected of you",
  about: "About",
  whosComing: "Who's coming",
  invited: "Who's invited",
  links: "Useful links",
  tasks: "Tasks for this meeting",
  ask: "What should Zaki do for this meeting?",
  askHint: "What should Zaki do? For example: find their latest press",
  join: "Join the meeting",
} as const;

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86_400_000;

/** A calendar date's weekday, 0 for Sunday. */
const weekday = (date: string) => new Date(date + "T00:00:00Z").getUTCDay();
const daysFrom = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** "Mon 21 Dec". */
export function dayWords(date: string): string {
  const [, month, day] = date.split("-").map(Number);
  return DAYS[weekday(date)] + " " + day + " " + MONTHS[month - 1];
}

/** "Today, Mon 21 Dec", "Tomorrow, Tue 22 Dec", or the day alone. */
export function dayTitle(date: string, today: string): string {
  const days = daysFrom(today, date);
  return (days === 0 ? "Today, " : days === 1 ? "Tomorrow, " : "") + dayWords(date);
}

export interface StripDay {
  offset: number;
  letter: string;
  number: number;
  label: string;
  /** Outside the day range, so it cannot be chosen. */
  off: boolean;
  selected: boolean;
  today: boolean;
  dot: boolean;
}

/** The week, Monday to Sunday, around the date. */
export function weekStrip(date: string, today: string, meetingDays: readonly string[]): StripDay[] {
  const monday = addDays(date, -((weekday(date) + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => {
    const day = addDays(monday, i);
    const offset = daysFrom(today, day);
    const dot = meetingDays.includes(day);
    return {
      offset,
      letter: DAYS[weekday(day)].charAt(0),
      number: Number(day.slice(8)),
      label: dayWords(day) + (offset === 0 ? ", today" : "") + (dot ? ", has meetings" : ""),
      off: offset < -DAY_RANGE.back || offset > DAY_RANGE.ahead,
      selected: day === date,
      today: offset === 0,
      dot,
    };
  });
}

export interface PanelHead {
  title: string;
  strip: StripDay[];
  previousOff: boolean;
  nextOff: boolean;
  /** Whether the way back to today shows. */
  away: boolean;
}

/** The title, week and day buttons. Until the server has said what today is, no day can be chosen. */
export function panelHead(state: Pick<CalendarState, "offset" | "day" | "today" | "meetingDays">): PanelHead {
  const away = state.offset !== 0;
  if (state.today === null) return { title: CALENDAR_WORDS.today, strip: [], previousOff: true, nextOff: true, away };
  const date = state.day?.date ?? addDays(state.today, state.offset);
  return {
    title: dayTitle(date, state.today),
    strip: weekStrip(date, state.today, state.meetingDays),
    previousOff: state.offset <= -DAY_RANGE.back,
    nextOff: state.offset >= DAY_RANGE.ahead,
    away,
  };
}

export interface PanelBody {
  /** Said in place of the grid; null when the grid shows, or when a note says it. */
  message: string | null;
  /** One line per tool whose calendar is missing or old. */
  notes: string[];
  grid: boolean;
  read: string | null;
  count: string | null;
}

/** What each tool's last read left to say. */
function toolNotes(day: CalendarDay): string[] {
  return day.calendars.flatMap((tool) => {
    if (tool.reading) return [];
    if (tool.lastPull === "failed") {
      return [tool.readAt === null ? "Zaki could not read " + tool.label + ". Press Refresh to try again." : "Zaki could not read " + tool.label + " the last time, so its meetings may be out of date."];
    }
    return tool.lastPull === null && tool.readAt === null && day.readAt !== null ? [tool.label + " has not been read yet."] : [];
  });
}

export function panelBody(day: CalendarDay, now: Date, offset: Offset = deviceOffset): PanelBody {
  const notes = toolNotes(day);
  const none = { notes, grid: false, read: null, count: null };
  if (day.calendars.length === 0) return { ...none, message: CALENDAR_REFUSALS["no-connectors"] };
  if (day.readAt === null) {
    if (day.reading) return { ...none, message: CALENDAR_WORDS.reading };
    if (day.calendars.every((tool) => tool.lastPull === "no_calendar")) return { ...none, message: CALENDAR_WORDS.noCalendar };
    return { ...none, message: notes.length > 0 ? null : CALENDAR_WORDS.neverRead };
  }
  return { message: null, notes, grid: true, read: day.reading ? CALENDAR_WORDS.reading : "Read " + ago(day.readAt, now, offset), count: countLine(day.events) };
}

/** Of the meetings listed that are neither all-day nor cancelled, how many have a brief, an earlier one included. */
export function countLine(rows: readonly DayRow[]): string {
  const meetings = rows.filter((row) => !row.event.allDay && !row.event.cancelled);
  if (meetings.length === 0) return CALENDAR_WORDS.noMeetings;
  return meetings.filter((row) => keptBrief(row.brief) !== null).length + " of " + meetings.length + " with a brief";
}

/** The brief to show: the finished one, or the one kept while a new one is made or after one failed. */
export function keptBrief(state: BriefState): { preparedAt: string; brief: Brief } | null {
  if (state.state === "none") return null;
  return state.state === "ready" ? { preparedAt: state.preparedAt, brief: state.brief } : state.last;
}

/** "10:05" today, "17 Dec at 07:05" on another day. */
function preparedWords(iso: string, now: Date, offset: Offset): string {
  const time = clock(iso, offset);
  return wallDate(new Date(iso), offset) === wallDate(now, offset) ? time : dayMonth(iso, now, offset) + " at " + time;
}

/** MTG-5: how fresh the brief is. The server sends no reason for a missing brief, so none is given. */
export function freshness(row: DayRow, now: Date, offset: Offset = deviceOffset): string {
  const { brief, event } = row;
  const kept = keptBrief(brief);
  const from = kept === null ? null : preparedWords(kept.preparedAt, now, offset);
  if (brief.state === "preparing") return from === null ? "Preparing the brief now" : "Brief from " + from + "; a new one is being prepared";
  if (brief.state === "failed") return from === null ? "Zaki could not prepare a brief" : "Brief from " + from + "; the last update failed";
  if (from !== null) return "Prepared " + from;
  return row.toPrepare && !event.allDay && Date.parse(event.end) > now.getTime() ? "Not prepared yet" : "Not prepared";
}

/** Her own answer, from the event or from her line in the attendees. */
const declined = (event: CalendarEvent) => event.myResponse === "declined" || event.attendees.some((one) => one.me && one.response === "declined");

/** The title to show for a meeting: the invite may have none. */
export const meetingTitle = (event: Pick<CalendarEvent, "title">): string => (event.title === "" ? CALENDAR_WORDS.noTitle : event.title);

/** What a block and an opened card both mark. */
export interface MeetingSigns {
  /** Cancelled or declined, in words; null otherwise. */
  off: string | null;
  /** The last update failed. */
  dot: boolean;
  struck: boolean;
}
export function meetingSigns({ event, brief }: DayRow): MeetingSigns {
  const off = event.cancelled ? CALENDAR_WORDS.cancelled : declined(event) ? CALENDAR_WORDS.declined : null;
  return { off, dot: off === null && brief.state === "failed", struck: event.cancelled };
}

export type BlockLook = "ready" | "preparing" | "plain";
export interface BlockView extends MeetingSigns {
  title: string;
  /** The block's state in words, shown at every size. */
  word: string;
  /** The start time, only when the meeting starts on the day shown. */
  time: string | null;
  look: BlockLook;
  label: string;
}

export function blockView(row: DayRow, date: string, now: Date, offset: Offset = deviceOffset): BlockView {
  const { event, brief } = row;
  const kept = keptBrief(brief) !== null;
  const signs = meetingSigns(row);
  const { off } = signs;
  const word = off ?? (brief.state === "preparing" ? "Preparing…" : !kept ? "No brief" : brief.state === "failed" ? "Update failed" : "Brief ready");
  const starts = !event.allDay && wallDate(new Date(event.start), offset) === date;
  return {
    title: meetingTitle(event),
    word,
    time: starts ? clock(event.start, offset) : null,
    look: off !== null ? "plain" : brief.state === "preparing" ? "preparing" : kept ? "ready" : "plain",
    ...signs,
    label: [meetingTitle(event), timeWords(event, offset), ...(off !== null ? [off] : []), freshness(row, now, offset)].join(", "),
  };
}

/** "09:30–10:00", with the days when it crosses midnight; an all-day event by its days. */
export function timeWords(event: CalendarEvent, offset: Offset = deviceOffset): string {
  if (event.allDay) {
    const last = addDays(event.end, -1);
    return CALENDAR_WORDS.allDay + (last === event.start ? "" : ", " + dayWords(event.start) + " to " + dayWords(last));
  }
  const [startDay, endDay] = [event.start, event.end].map((iso) => wallDate(new Date(iso), offset));
  const [start, end] = [clock(event.start, offset), clock(event.end, offset)];
  if (startDay !== endDay) return dayWords(startDay) + " " + start + " to " + dayWords(endDay) + " " + end;
  return event.start === event.end ? start : start + "–" + end;
}

const nameOf = (one: EventAttendee) => one.name ?? one.email ?? "";

/** "You, Tom Becker and 3 others". */
export function attendeeSummary(event: CalendarEvent): string {
  const others = event.attendees.filter((one) => !one.me);
  const total = others.length + event.attendeesLeftOut;
  if (total === 0) return "Only you";
  const named = others.slice(0, total <= 2 ? 2 : 1).map(nameOf);
  const rest = total - named.length;
  const parts = [...(others.length < event.attendees.length ? ["You"] : []), ...named, ...(rest > 0 ? [plural(rest, "other")] : [])];
  const last = parts.pop() as string;
  return parts.length === 0 ? last : parts.join(", ") + " and " + last;
}

export const INVITED_SHOWN = 20;
/** Everybody else invited, for a meeting without a brief. */
export function invitedLines(event: CalendarEvent): string[] {
  const others = event.attendees.filter((one) => !one.me);
  const shown = others.slice(0, INVITED_SHOWN).map((one) => nameOf(one) + (one.response === "declined" ? " (declined)" : ""));
  const rest = others.length + event.attendeesLeftOut - shown.length;
  return rest > 0 ? [...shown, "and " + rest + " more"] : shown;
}
