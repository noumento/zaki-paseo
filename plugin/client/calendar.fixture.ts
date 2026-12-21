// BT-6c/T-0297: made-up meetings for the calendar's tests. Every row passes the contract's own schema, so no test
// rests on an answer the server could not send.
import { type BriefState, type CalendarDay, calendarDayRpc, type CalendarEvent, calendarEventSchema, dayEventSchema, meetingLinkOf, oldestReadAt } from "../shared/calendar";
import type { DayRow } from "./calendar-grid";

export const TODAY = "2026-12-21";
/** Two hours ahead of UTC, whatever the test machine's zone. */
export const PLUS_TWO = () => 120;
export const NOW = new Date("2026-12-21T09:15:00.000Z"); // 11:15 on her clock

/** An instant from her wall clock at +02:00: at("2026-12-21", "09:30"). */
export const at = (date: string, time: string) => new Date(date + "T" + time + ":00+02:00").toISOString();

const person = (name: string | null, email: string | null, more: object = {}) => ({ name, email, response: "accepted", me: false, ...more });
export const ME = person("Ana Moss", "ana@example.com", { me: true });
export const TOM = person("Tom Becker", "tom@example.com");
export const LENA = person("Lena Ortiz", "lena@example.com");
export { person };

export function meeting(start: string, end: string, more: object = {}): CalendarEvent {
  return calendarEventSchema.parse({
    connector: "outlook",
    id: "event-" + start + end,
    occurrence: null,
    title: "Budget check-in",
    cancelled: false,
    myResponse: "accepted",
    organiser: null,
    attendees: [ME, TOM],
    attendeesLeftOut: 0,
    location: null,
    joinLink: null,
    description: null,
    allDay: false,
    start,
    end,
    ...more,
  });
}
/** A meeting on the date's wall clock: today("09:30", "10:00"). */
export const today = (start: string, end: string, more: object = {}) => meeting(at(TODAY, start), at(TODAY, end), more);
export const allDay = (start: string, end: string, more: object = {}) => meeting(start, end, { allDay: true, ...more });

export const BRIEF = { about: "About it", whosComing: "Tom", expected: "Bring the numbers", links: [] };
export const kept = (preparedAt: string) => ({ preparedAt, brief: BRIEF });
export const NONE: BriefState = { state: "none" };
export const READY: BriefState = { state: "ready", ...kept(at(TODAY, "10:05")) };

export function row(event: CalendarEvent, brief: BriefState = NONE, more: object = {}): DayRow {
  const wall = (instant: Date) => new Date(instant.getTime() + 120 * 60_000).toISOString().slice(0, 10);
  return dayEventSchema.parse({ event, meeting: meetingLinkOf(event, wall), toPrepare: true, brief, tasks: [], ...more });
}

export const tool = (label: string, more: object = {}) => ({ connector: label.toLowerCase(), label, readAt: at(TODAY, "11:03"), reading: false, lastPull: "succeeded" as const, ...more });

export function day(more: Partial<CalendarDay> = {}): CalendarDay {
  const calendars = more.calendars ?? [tool("Outlook")];
  const answer = { ok: true, today: TODAY, date: TODAY, calendars, readAt: oldestReadAt(calendars), reading: calendars.some((one) => one.reading), meetingDays: [], events: [], ...more };
  return calendarDayRpc.output.parse(answer) as CalendarDay;
}
