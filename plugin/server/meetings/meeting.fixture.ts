// One synthetic checked event for the prep's tests (BT-6c/T-0300). Made-up people and example domains only.
import type { CalendarEvent } from "../../shared/calendar";

export type TimedEvent = Extract<CalendarEvent, { allDay: false }>;

export const MEETING: TimedEvent = {
  connector: "outlook",
  id: "AAMkAD=_evt-1",
  occurrence: null,
  title: "Budget review",
  allDay: false,
  start: "2026-12-22T09:00:00.000Z",
  end: "2026-12-22T10:00:00.000Z",
  cancelled: false,
  myResponse: "accepted",
  organiser: { name: "Ana Cole", email: "ana@example.test" },
  attendees: [
    { name: "Dana Reed", email: "dana@example.test", response: "accepted", me: true },
    { name: "Ana Cole", email: "ana@example.test", response: "none", me: false },
  ],
  attendeesLeftOut: 0,
  location: "Room 4",
  joinLink: "https://meet.example.test/abc",
  description: "Agenda:\n- numbers for Q4",
};
