// BT-6c/T-0294 (CAL-2, CAL-4, CAL-5, MTG-3, MTG-5): the calendar's shared shapes. Made-up people and example domains
// only. Every local date is worked out by the server's own localDate in a time zone named here, never the machine's.
import { describe, expect, it } from "vitest";
import { localDate } from "../server/today/read";
import {
  addDays,
  BRIEF_MAX_CHARS,
  briefRecordSchema,
  briefSchema,
  briefStateSchema,
  CALENDAR_CAPS,
  CALENDAR_REFUSALS,
  calendarDayRpc,
  type CalendarEvent,
  calendarEventSchema,
  calendarPullSchema,
  calendarRefreshRpc,
  DAY_RANGE,
  dayEventSchema,
  eventFingerprint,
  eventOnDay,
  isBriefLinkTarget,
  meetingKey,
  meetingLinkOf,
  meetingRefOf,
  meetingsToPrepare,
  oldestReadAt,
  readEventsFile,
  storedCalendarSchema,
} from "./calendar";

const RUN = "20261221T080000Z-0a1b2c3d";
const AT = "2026-12-21T08:00:00.000Z";
const LATER = "2026-12-21T11:00:00.000Z";
const inZone = (timeZone: string) => (at: Date) => localDate(at, timeZone);
const UTC = inZone("UTC");
const AUCKLAND = inZone("Pacific/Auckland"); // UTC+13 in December
const LOS_ANGELES = inZone("America/Los_Angeles"); // UTC-8 in December

const ME = { name: "Dana Reed", email: "dana@example.test", response: "accepted" as const, me: true };
const ANA = { name: "Ana Cole", email: "ana@example.test", response: "none" as const, me: false };

type Timed = Extract<CalendarEvent, { allDay: false }>;
type AllDay = Extract<CalendarEvent, { allDay: true }>;
const TIMED: Timed = {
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
  attendees: [ME, ANA],
  attendeesLeftOut: 0,
  location: "Room 4",
  joinLink: "https://meet.example.test/abc",
  description: "Agenda:\n- numbers for Q4",
};
const timed = (over: Partial<Timed> = {}): Timed => ({ ...TIMED, ...over });
const { allDay: _allDay, start: _start, end: _end, ...REST } = TIMED;
const allDay = (start: string, end: string, over: Partial<AllDay> = {}): AllDay => ({ ...REST, allDay: true, start, end, ...over });
const accepts = (value: unknown) => calendarEventSchema.safeParse(value).success;

describe("CAL-2: the checked event", () => {
  it("calendarEventSchema gives back a timed event, an all-day event and a bare one unchanged", () => {
    const bare = timed({ title: "", organiser: null, attendees: [], location: null, joinLink: null, description: null });
    const events = [TIMED, allDay("2026-12-22", "2026-12-24"), bare];
    expect(events.map((event) => calendarEventSchema.parse(JSON.parse(JSON.stringify(event))))).toEqual(events);
  });

  it.each([
    ["a javascript: join link", { joinLink: "javascript:alert(1)" }],
    ["a javascript: join link shaped like a web address", { joinLink: "javascript://meet.example.test/%0aalert(1)" }],
    ["a file: join link", { joinLink: "file:///etc/hosts" }],
    ["a data: join link", { joinLink: "data:text/html,hi" }],
    ["a join link with http inside another scheme", { joinLink: "javascript:'https://meet.example.test/'" }],
    ["a join link with no host", { joinLink: "https:///abc" }],
    ["a join link with a space", { joinLink: "https://meet.example.test/a b" }],
    ["a join link hiding a direction mark", { joinLink: "https://meet.example.test/\u202eabc" }],
    ["a join link over its cap", { joinLink: "https://" + "a".repeat(CALENDAR_CAPS.link - 7) }],
    ["a missing id", { id: undefined }],
    ["an empty id", { id: "" }],
    ["an id over its cap", { id: "e".repeat(CALENDAR_CAPS.eventId + 1) }],
    ["a title over its cap", { title: "t".repeat(CALENDAR_CAPS.title + 1) }],
    ["a title with a line break", { title: "Budget\nreview" }],
    ["a location over its cap", { location: "l".repeat(CALENDAR_CAPS.location + 1) }],
    ["a location with a line break", { location: "Room\n4" }],
    ["an empty location", { location: "" }],
    ["a description over its cap", { description: "d".repeat(CALENDAR_CAPS.description + 1) }],
    ["a description with a carriage return", { description: "a\rb" }],
    ["an attendee name over its cap", { attendees: [ME, { ...ANA, name: "n".repeat(CALENDAR_CAPS.name + 1) }] }],
    ["an attendee email over its cap", { attendees: [ME, { ...ANA, email: "e".repeat(CALENDAR_CAPS.email - 12) + "@example.test" }] }],
    ["an attendee email that is not one", { attendees: [ME, { ...ANA, email: "ana" }] }],
    ["an attendee with neither name nor email", { attendees: [ME, { ...ANA, name: null, email: null }] }],
    ["an attendee answer nobody listed", { attendees: [ME, { ...ANA, response: "maybe" }] }],
    ["an attendee whose me flag is a word", { attendees: [{ ...ME, me: "true" }, ANA] }],
    ["more attendees than the cap", { attendees: Array.from({ length: CALENDAR_CAPS.attendees + 1 }, () => ANA) }],
    ["an organiser with neither name nor email", { organiser: { name: null, email: null } }],
    ["a connector that is not a source id", { connector: "../x" }],
    ["cancelled as a word", { cancelled: "false" }],
    ["her answer nobody listed", { myResponse: "yes" }],
    ["an end before its start", { end: "2026-12-22T08:59:59.000Z" }],
    ["a start with no time zone", { start: "2026-12-22T09:00:00" }],
    ["a start that is not in UTC", { start: "2026-12-22T09:00:00+00:00" }],
    ["a start in UTC written another way", { start: "2026-12-22T09:00:00Z" }],
    ["a start on a day that does not exist", { start: "2026-02-30T09:00:00.000Z" }],
    ["a timed event with dates", { start: "2026-12-22", end: "2026-12-23" }],
    ["an unknown key", { extra: 1 }],
  ])("calendarEventSchema refuses %s", (_, change) => {
    expect(accepts({ ...TIMED, ...change })).toBe(false);
  });

  it("the stored shapes refuse a time that is no time at all, and never throw", () => {
    const pull = { runId: RUN, startedBy: "refresh", startedAt: "soon", endedAt: AT, status: "succeeded", dropped: 0 };
    const stored = { schema: 1, connector: "outlook", readAt: "x", events: [], lastPull: null };
    const record = { schema: 1, meeting: meetingRefOf(TIMED), preparedAt: "x", fingerprint: eventFingerprint(TIMED), failedAt: null };
    const judged = [() => accepts({ ...TIMED, start: "soon" }), () => calendarPullSchema.safeParse(pull).success, () => storedCalendarSchema.safeParse(stored).success, () => briefRecordSchema.safeParse(record).success];
    expect(judged.map((judge) => { try { return judge(); } catch { return "threw"; } })).toEqual([false, false, false, false]);
  });

  it("calendarEventSchema takes every field at its cap, an http link and an event of no length (control)", () => {
    const events = [
      timed({
        id: "e".repeat(CALENDAR_CAPS.eventId),
        title: "t".repeat(CALENDAR_CAPS.title),
        location: "l".repeat(CALENDAR_CAPS.location),
        description: "d".repeat(CALENDAR_CAPS.description),
        joinLink: "https://" + "a".repeat(CALENDAR_CAPS.link - 8),
        attendees: Array.from({ length: CALENDAR_CAPS.attendees }, () => ({ ...ANA, name: "n".repeat(CALENDAR_CAPS.name), email: "e".repeat(CALENDAR_CAPS.email - 13) + "@example.test" })),
      }),
      timed({ joinLink: "HTTP://meet.example.test" }),
      timed({ end: TIMED.start }),
    ];
    expect(events.map(accepts)).toEqual([true, true, true]);
  });

  it("the caps are the ones the plan set", () => {
    expect(CALENDAR_CAPS).toEqual({ title: 300, eventId: 1024, location: 500, description: 500, name: 200, email: 320, link: 2000, attendees: 100, events: 1000 });
  });

  it.each([
    ["ends on the day it starts", allDay("2026-12-22", "2026-12-22")],
    ["ends before it starts", allDay("2026-12-22", "2026-12-21")],
    ["carries times", { ...allDay("2026-12-22", "2026-12-23"), start: TIMED.start, end: TIMED.end }],
  ])("calendarEventSchema refuses an all-day event that %s", (_, event) => {
    expect(accepts(event)).toBe(false);
  });
});

const GIVEN = {
  id: TIMED.id,
  recurring: false,
  title: "Budget review",
  allDay: false,
  start: "2026-12-22T10:00:00+01:00",
  end: "2026-12-22T11:00:00+01:00",
  cancelled: false,
  myResponse: "accepted",
  organiser: { name: "Ana Cole", email: "ana@example.test" },
  attendees: [ANA, ME],
  location: "Room 4",
  joinLink: "https://meet.example.test/abc",
  description: "Agenda:\r\n- numbers for Q4",
};
const FROM = { connector: "outlook", runId: RUN, dateOf: UTC, stored: [] as CalendarEvent[] };
const read = (events: unknown[], dateOf = UTC, stored: CalendarEvent[] = []) => readEventsFile(JSON.stringify({ status: "finished", run_id: RUN, events }), { ...FROM, dateOf, stored });
function finished(events: unknown[], dateOf = UTC, stored: CalendarEvent[] = []) {
  const answer = read(events, dateOf, stored);
  if (!answer.ok || answer.status !== "finished") throw new Error("the file was not read: " + JSON.stringify(answer));
  return answer;
}
const eventsOf = (events: unknown[], dateOf = UTC): CalendarEvent[] => finished(events, dateOf).events;

describe("CAL-2: reading a pull's events file", () => {
  it("readEventsFile gives checked events with their times in UTC", () => {
    expect(read([GIVEN])).toEqual({ ok: true, status: "finished", events: [TIMED], dropped: 0 });
  });

  it("readEventsFile gives an all-day event its plain dates in a zone behind UTC", () => {
    const [event] = eventsOf([{ ...GIVEN, allDay: true, start: "2026-12-22", end: "2026-12-23" }], LOS_ANGELES);
    expect([event.allDay, event.start, event.end]).toEqual([true, "2026-12-22", "2026-12-23"]);
  });

  it("readEventsFile gives no events and no failure for an empty calendar", () => {
    expect(read([])).toEqual({ ok: true, status: "finished", events: [], dropped: 0 });
  });

  it("readEventsFile says no_calendar when the session found no calendar", () => {
    expect(readEventsFile(JSON.stringify({ status: "no_calendar", run_id: RUN }), FROM)).toEqual({ ok: true, status: "no_calendar" });
  });

  it.each([
    ["text that is not JSON", "{", "not-json"],
    ["a bare list", "[]", "wrong-shape"],
    ["an unknown status", JSON.stringify({ status: "done", run_id: RUN, events: [] }), "wrong-shape"],
    ["an unknown key", JSON.stringify({ status: "finished", run_id: RUN, events: [], more: 1 }), "wrong-shape"],
    ["more events than the cap", JSON.stringify({ status: "finished", run_id: RUN, events: Array(1001).fill(null) }), "wrong-shape"],
    ["another run's id", JSON.stringify({ status: "finished", run_id: "20261221T080000Z-ffffffff", events: [GIVEN] }), "wrong-run"],
    ["another run's id with no calendar", JSON.stringify({ status: "no_calendar", run_id: "20261221T080000Z-ffffffff" }), "wrong-run"],
    ["events of which none is usable", JSON.stringify({ status: "finished", run_id: RUN, events: [{}, { ...GIVEN, start: "soon" }] }), "no-valid-event"],
  ])("readEventsFile fails the whole file for %s", (_, text, reason) => {
    expect(readEventsFile(text, FROM)).toEqual({ ok: false, reason });
  });

  it.each([
    ["no id", { id: undefined }],
    ["an id over its cap", { id: "e".repeat(CALENDAR_CAPS.eventId + 1) }],
    ["an end before its start", { end: "2026-12-22T09:59:00+01:00" }],
    ["a start with no time zone", { start: "2026-12-22T10:00:00" }],
    ["allDay as a word", { allDay: "false" }],
    ["cancelled as a word", { cancelled: "no" }],
  ])("readEventsFile drops and counts an event with %s and keeps the good one beside it", (_, change) => {
    expect(read([{ ...GIVEN, id: "bad", ...change }, GIVEN])).toEqual({ ok: true, status: "finished", events: [TIMED], dropped: 1 });
  });

  it.each([["javascript:alert(1)"], ["javascript://meet.example.test/%0aalert(1)"], ["file:///etc/hosts"], ["data:text/html,hi"], ["tel:+441632960000"], ["meet.example.test/abc"], ["https://" + "a".repeat(2000)]])(
    "readEventsFile keeps the meeting without its join link when the link is %s",
    (joinLink) => {
      expect(read([{ ...GIVEN, joinLink }])).toEqual({ ok: true, status: "finished", events: [timed({ joinLink: null })], dropped: 0 });
    },
  );

  it("readEventsFile drops an unusable email and keeps the person by name", () => {
    const attendees = [ME, { ...ANA, email: "/O=EXAMPLE/CN=ANA" }, { ...ANA, name: "Bo Lind", email: "b".repeat(320) + "@example.test" }];
    const [event] = eventsOf([{ ...GIVEN, attendees, organiser: { name: null, email: "nobody" } }]);
    expect([event.attendees.map((one) => [one.name, one.email]), event.attendeesLeftOut, event.organiser]).toEqual([
      [
        ["Dana Reed", "dana@example.test"],
        ["Ana Cole", null],
        ["Bo Lind", null],
      ],
      0,
      null,
    ]);
  });

  it("readEventsFile leaves out and counts an attendee with no usable name or email", () => {
    const [event] = eventsOf([{ ...GIVEN, attendees: [ME, { ...ANA, name: " \u202e ", email: "nobody" }] }]);
    expect([event.attendees, event.attendeesLeftOut]).toEqual([[ME], 1]);
  });

  it("readEventsFile cleans line breaks and hidden marks out of a title, a location and a name, and keeps the meeting", () => {
    const [event] = eventsOf([{ ...GIVEN, title: " Budget\r\n\u202ereview\u0000 ", location: "Room\u20284", attendees: [ME, { ...ANA, name: "Ana\tCole" }], description: "\n a\u0007\r\nb " }]);
    expect([event.title, event.location, event.attendees[1].name, event.description]).toEqual(["Budget review", "Room 4", "Ana Cole", "a\nb"]);
  });

  it("readEventsFile keeps a meeting whose title, location, description and organiser are missing", () => {
    const { location: _l, joinLink: _j, description: _d, organiser: _o, recurring: _r, ...bare } = GIVEN;
    const [event] = eventsOf([{ ...bare, title: null }]);
    expect([event.title, event.location, event.joinLink, event.description, event.organiser, event.occurrence]).toEqual(["", null, null, null, null, null]);
  });

  it("readEventsFile cuts a long title, location, name and description to their caps and keeps the meeting", () => {
    const [event] = eventsOf([{ ...GIVEN, title: "t".repeat(301), location: "l".repeat(9000), description: "d".repeat(9000), attendees: [ME, { ...ANA, name: "n".repeat(201) }] }]);
    expect([event.title, event.location, event.description, event.attendees[1].name].map((text) => text?.length)).toEqual([300, 500, 500, 200]);
  });

  it("readEventsFile never leaves half of a two-unit character where it cuts", () => {
    const [event] = eventsOf([{ ...GIVEN, title: "t".repeat(299) + "\u{1f4c5}more" }]);
    expect(event.title).toBe("t".repeat(299));
  });

  it("readEventsFile gives two excerpts of one description, both over the cap, the same fingerprint", () => {
    const whole = "Numbers for the quarter, by team. ".repeat(60);
    const [short, long] = [whole.slice(0, 520), whole].map((description) => eventsOf([{ ...GIVEN, description }])[0]);
    expect([short.description?.length, eventFingerprint(short) === eventFingerprint(long)]).toEqual([500, true]);
  });

  it("readEventsFile keeps the meeting when the cut falls on a space", () => {
    const [event] = eventsOf([{ ...GIVEN, title: "t".repeat(299) + " more", description: "d".repeat(499) + "\n\nmore" }]);
    expect([event.title.length, event.description?.length]).toEqual([299, 499]);
  });

  it("readEventsFile keeps her and the first others in a fixed order when an invite is over the cap, whatever order it is listed in", () => {
    const others = Array.from({ length: 130 }, (_, i) => ({ ...ANA, name: "P" + i, email: "p" + String(i).padStart(3, "0") + "@example.test" }));
    const me = { ...ME, email: "zz@example.test" };
    const [forwards] = eventsOf([{ ...GIVEN, attendees: [...others, me] }]);
    const [backwards] = eventsOf([{ ...GIVEN, attendees: [me, ...others].reverse() }]);
    expect([forwards.attendees.length, forwards.attendees[0].email, forwards.attendees[99].email, forwards.attendeesLeftOut, backwards]).toEqual([100, "zz@example.test", "p098@example.test", 31, forwards]);
  });

  it("readEventsFile counts somebody listed twice once, and as her when either entry says so", () => {
    const [event] = eventsOf([{ ...GIVEN, attendees: [{ ...ME, email: "DANA@example.test", me: false }, ME, ANA] }]);
    expect([event.attendees, event.attendeesLeftOut]).toEqual([[ME, ANA], 0]);
  });

  it("readEventsFile keeps an event with nobody marked as her, or two people, and neither is prepared", () => {
    const { me: _me, ...unmarked } = ME;
    const events = eventsOf([
      { ...GIVEN, id: "none", attendees: [unmarked, ANA] },
      { ...GIVEN, id: "two", attendees: [ME, { ...ANA, me: true }] },
      { ...GIVEN, id: "one" },
    ]);
    expect([events.map((event) => event.id), meetingsToPrepare(events, { today: "2026-12-22", dateOf: UTC }).map((event) => event.id)]).toEqual([["none", "one", "two"], ["one"]]);
  });

  it.each([
    ["a provider's own word", "needsAction", "none"],
    ["nothing", undefined, "none"],
    ["null", null, "none"],
    ["a number", 1, "none"],
    ["a known word in capitals with spaces", " Tentative ", "tentative"],
  ])("readEventsFile keeps the meeting when an answer is %s", (_, response, expected) => {
    const [event] = eventsOf([{ ...GIVEN, myResponse: response, attendees: [ME, { ...ANA, response }] }]);
    expect([event.myResponse, event.attendees[1].response]).toEqual([expected, expected]);
  });

  it("readEventsFile reads her declined in any letter case, on the event or on her own entry, and it is not prepared", () => {
    const events = eventsOf([
      { ...GIVEN, id: "a", myResponse: "DECLINED" },
      { ...GIVEN, id: "b", attendees: [{ ...ME, response: " Declined" }, ANA] },
      { ...GIVEN, id: "c" },
    ]);
    expect([events.length, meetingsToPrepare(events, { today: "2026-12-22", dateOf: UTC }).map((event) => event.id)]).toEqual([3, ["c"]]);
  });

  it.each([["the word true", "true"], ["null", null], ["the number 1", 1]])("readEventsFile keeps the meeting and marks nobody as her when the me flag is %s", (_, me) => {
    const [event] = eventsOf([{ ...GIVEN, attendees: [{ ...ME, me }, ANA] }]);
    expect(event.attendees.map((one) => one.me)).toEqual([false, false]);
  });

  it("readEventsFile keeps the meeting as a one-off when the recurring flag is null", () => {
    expect(eventsOf([{ ...GIVEN, recurring: null }])).toEqual([TIMED]);
  });

  // N8 (red-team round 1): lines no test could see broken.
  it("readEventsFile takes the spaces off an email and a join link", () => {
    const [event] = eventsOf([{ ...GIVEN, joinLink: " https://meet.example.test/abc\n", attendees: [ME, { ...ANA, email: " ana@example.test " }] }]);
    expect([event.joinLink, event.attendees[1].email]).toEqual(["https://meet.example.test/abc", "ana@example.test"]);
  });

  it("readEventsFile keeps the same entry of somebody listed twice whatever order they come in", () => {
    const twice = [{ ...ANA, name: "Ana Cole" }, { ...ANA, name: "A. Cole", response: "accepted" }];
    const [forwards, backwards] = [twice, [...twice].reverse()].map((entries) => eventsOf([{ ...GIVEN, attendees: [ME, ...entries] }])[0]);
    expect([forwards.attendees.length, forwards]).toEqual([2, backwards]);
  });

  it("readEventsFile replaces half of a two-unit character and keeps the meeting", () => {
    expect(eventsOf([{ ...GIVEN, title: "Budget \ud83d review" }])[0].title).toBe("Budget \ufffd review");
  });

  it("readEventsFile drops an email hiding a direction mark", () => {
    expect(eventsOf([{ ...GIVEN, attendees: [ME, { ...ANA, email: "ana\u202e@example.test" }] }])[0].attendees[1]).toEqual({ ...ANA, email: null });
  });
});

describe("which meeting an event is", () => {
  const at = (day: string, over = {}) => ({ ...GIVEN, start: day + "T20:00:00Z", end: day + "T21:00:00Z", ...over });
  const occurrences = (events: unknown[], dateOf = UTC) => eventsOf(events, dateOf).map((event) => event.occurrence);

  it("readEventsFile gives a one-off event no occurrence, so moving it to another day keeps its key", () => {
    const [before] = eventsOf([at("2026-12-22")]);
    const [after] = eventsOf([at("2026-12-24")]);
    expect([before.occurrence, meetingKey(meetingRefOf(before)) === meetingKey(meetingRefOf(after))]).toEqual([null, true]);
  });

  it("readEventsFile gives a recurring event the local date it starts on", () => {
    expect([occurrences([at("2026-12-22", { recurring: true })], AUCKLAND), occurrences([at("2026-12-22", { recurring: true })], UTC)]).toEqual([["2026-12-23"], ["2026-12-22"]]);
  });

  it("readEventsFile keeps every occurrence that shares an id, with a key each, though the session never said recurring", () => {
    const events = eventsOf([at("2026-12-22"), at("2026-12-29"), at("2026-12-22", { id: "other" })]);
    expect([events.map((event) => event.occurrence), new Set(events.map((event) => meetingKey(meetingRefOf(event)))).size]).toEqual([["2026-12-22", null, "2026-12-29"], 3]);
  });

  it("readEventsFile drops and counts an exact repeat, which stays a one-off", () => {
    const answer = finished([at("2026-12-22"), at("2026-12-22")]);
    expect([answer.dropped, answer.events.map((event) => event.occurrence)]).toEqual([1, [null]]);
  });

  /** What is kept, in both list orders, which must agree. */
  const keptOf = (copies: unknown[]) => {
    const [forwards, backwards] = [copies, [...copies].reverse()].map((events) => finished(events));
    expect(backwards).toEqual(forwards);
    return [forwards.events.map((event) => [event.title, event.start, event.occurrence]), forwards.dropped];
  };
  const early = { start: "2026-12-22T08:00:00Z", end: "2026-12-22T08:30:00Z" };

  it("readEventsFile keeps the earliest of two live copies on one day, in either list order", () => {
    expect(keptOf([at("2026-12-22", { title: "A late" }), at("2026-12-22", { ...early, title: "The early" })])).toEqual([[["The early", "2026-12-22T08:00:00.000Z", null]], 1]);
  });

  it("readEventsFile keeps the live copy over a cancelled earlier one, or one at the same time, in either list order", () => {
    const live = at("2026-12-22", { title: "Live" });
    expect([keptOf([at("2026-12-22", { ...early, title: "Cancelled", cancelled: true }), live]), keptOf([at("2026-12-22", { title: "A cancelled", cancelled: true }), live])]).toEqual([
      [[["Live", "2026-12-22T20:00:00.000Z", null]], 1],
      [[["Live", "2026-12-22T20:00:00.000Z", null]], 1],
    ]);
  });

  it("readEventsFile keeps a series' cancelled day beside its live one, each with its own key, though the session never said recurring", () => {
    expect(keptOf([at("2026-12-22", { title: "Off", cancelled: true }), at("2026-12-29", { title: "On" })])).toEqual([
      [
        ["Off", "2026-12-22T20:00:00.000Z", "2026-12-22"],
        ["On", "2026-12-29T20:00:00.000Z", "2026-12-29"],
      ],
      0,
    ]);
  });

  it("readEventsFile gives the meetings by start, a cancelled one among them", () => {
    expect(eventsOf([at("2026-12-22", { id: "live" }), at("2026-12-21", { id: "off", cancelled: true })]).map((event) => event.id)).toEqual(["off", "live"]);
  });

  it("readEventsFile keeps the same one of two copies that differ only in their text, in either list order", () => {
    expect(keptOf([at("2026-12-22", { title: "B" }), at("2026-12-22", { title: "A" })])).toEqual([[["A", "2026-12-22T20:00:00.000Z", null]], 1]);
  });

  it("readEventsFile keeps an occurrence's key in a later pull that sees it alone and unflagged", () => {
    const stored = eventsOf([at("2026-12-22"), at("2026-12-29"), at("2026-12-23", { id: "one-off" })]);
    const later = finished([at("2026-12-23", { id: "one-off" }), at("2026-12-29")], UTC, stored);
    expect(later.events.map((event) => [event.id, event.occurrence])).toEqual([
      ["one-off", null],
      [TIMED.id, "2026-12-29"],
    ]);
  });

  it("meetingKey tells apart the connector, the event, its letter case and the occurrence", () => {
    const ref = { connector: "outlook", event: "aB", occurrence: null };
    const keys = [ref, { ...ref, connector: "gmail" }, { ...ref, event: "ab" }, { ...ref, occurrence: "2026-12-22" }].map(meetingKey);
    expect(new Set(keys).size).toBe(4);
  });

  it("meetingLinkOf carries the event's local start date and title", () => {
    const event = timed({ start: "2026-12-22T20:00:00.000Z", end: "2026-12-22T21:00:00.000Z", occurrence: "2026-12-23" });
    expect(meetingLinkOf(event, AUCKLAND)).toEqual({ connector: "outlook", event: TIMED.id, occurrence: "2026-12-23", date: "2026-12-23", title: "Budget review" });
  });
});

describe("CAL-4: the meetings to prepare", () => {
  // Monday 21 December 2026, 09:00 in Auckland: still the 20th in UTC.
  const NOW = new Date("2026-12-20T20:00:00.000Z");
  const today = localDate(NOW, "Pacific/Auckland");
  const KEPT = timed({ id: "kept", start: "2026-12-21T01:00:00.000Z", end: "2026-12-21T02:00:00.000Z" });
  const picked = (events: CalendarEvent[]) => meetingsToPrepare(events, { today, dateOf: AUCKLAND }).map((event) => event.id);

  it("the fixture's local and UTC dates differ", () => {
    expect([today, localDate(NOW, "UTC")]).toEqual(["2026-12-21", "2026-12-20"]);
  });

  it.each([
    ["is all-day", allDay("2026-12-21", "2026-12-22")],
    ["is cancelled", { ...KEPT, cancelled: true }],
    ["she declined", { ...KEPT, myResponse: "declined" as const }],
    ["her own entry says she declined", { ...KEPT, attendees: [{ ...ME, response: "declined" as const }, ANA] }],
    ["has only her", { ...KEPT, attendees: [ME] }],
    ["has nobody marked as her", { ...KEPT, attendees: [{ ...ME, me: false }, ANA] }],
    ["has two people marked as her", { ...KEPT, attendees: [ME, { ...ANA, me: true }] }],
    ["has nobody invited", { ...KEPT, attendees: [] }],
    // 23:59 on the 20th in Auckland, whose UTC date is the 20th too.
    ["started yesterday", { ...KEPT, start: "2026-12-20T10:59:00.000Z", end: "2026-12-20T11:59:00.000Z" }],
    // 00:00 on the 23rd in Auckland; its UTC date is the 22nd, tomorrow.
    ["starts the day after tomorrow", { ...KEPT, start: "2026-12-22T11:00:00.000Z", end: "2026-12-22T12:00:00.000Z" }],
  ])("meetingsToPrepare leaves out an event that %s and keeps the meeting beside it", (_, event) => {
    expect(picked([{ ...event, id: "out" } as CalendarEvent, KEPT])).toEqual(["kept"]);
  });

  it("meetingsToPrepare keeps 00:00 local today, 23:30 local tomorrow, and a meeting others declined", () => {
    const first = { ...KEPT, id: "midnight", start: "2026-12-20T11:00:00.000Z", end: "2026-12-20T12:00:00.000Z" };
    const last = { ...KEPT, id: "late", start: "2026-12-22T10:30:00.000Z", end: "2026-12-22T11:30:00.000Z" };
    expect(picked([last, KEPT, { ...first, attendees: [ME, { ...ANA, response: "declined" }] }])).toEqual(["midnight", "kept", "late"]);
  });

  it("meetingsToPrepare keeps 23:30 local tomorrow in a zone behind UTC, whose UTC date is the day after", () => {
    const late = { ...KEPT, id: "late", start: "2026-12-23T07:30:00.000Z", end: "2026-12-23T08:30:00.000Z" };
    const next = { ...KEPT, id: "next", start: "2026-12-23T08:00:00.000Z", end: "2026-12-23T08:30:00.000Z" };
    expect(meetingsToPrepare([next, late], { today: "2026-12-21", dateOf: LOS_ANGELES }).map((event) => event.id)).toEqual(["late"]);
  });

  it("meetingsToPrepare puts two meetings at one time in the same order whatever order they come in, and leaves the list as it was", () => {
    const [a, b] = [{ ...KEPT, id: "a" }, { ...KEPT, id: "B" }];
    const given = [a, b];
    expect([picked(given), picked([b, a]), given.map((event) => event.id)]).toEqual([["B", "a"], ["B", "a"], ["a", "B"]]);
  });
});

describe("CAL-5: days", () => {
  it("the day range is 7 back and 14 ahead", () => {
    expect(DAY_RANGE).toEqual({ back: 7, ahead: 14 });
  });

  it("calendarDayRpc takes the offsets -7, 0 and 14 and refuses -8, 15, a fraction, a word, nothing and an unknown key", () => {
    const inputs = [{ offset: -7 }, { offset: 0 }, { offset: 14 }, { offset: -8 }, { offset: 15 }, { offset: 1.5 }, { offset: "0" }, {}, { offset: 0, date: "2026-12-21" }];
    expect(inputs.map((input) => calendarDayRpc.input.safeParse(input).success)).toEqual([true, true, true, false, false, false, false, false, false]);
  });

  it("addDays crosses a month, a year and a leap day", () => {
    expect([addDays("2026-12-21", 14), addDays("2026-12-05", -7), addDays("2028-02-28", 1), addDays("2027-02-28", 1), addDays("2026-03-28", 2)]).toEqual(["2027-01-04", "2026-11-28", "2028-02-29", "2027-03-01", "2026-03-30"]);
  });

  it("addDays throws on text that is not a date", () => {
    expect(() => addDays("today", 1)).toThrow();
  });

  const days = ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"];
  const on = (event: CalendarEvent, dateOf = UTC) => days.filter((day) => eventOnDay(event, day, dateOf));

  it("eventOnDay puts an event on its local day, not its UTC day", () => {
    const event = timed({ start: "2026-12-22T20:00:00.000Z", end: "2026-12-22T21:00:00.000Z" });
    expect([on(event), on(event, AUCKLAND)]).toEqual([["2026-12-22"], ["2026-12-23"]]);
  });

  it("eventOnDay puts an event that crosses midnight on both days, and one that ends at midnight on its own day only", () => {
    const crossing = timed({ start: "2026-12-22T23:00:00.000Z", end: "2026-12-23T00:30:00.000Z" });
    const ending = timed({ start: "2026-12-22T23:00:00.000Z", end: "2026-12-23T00:00:00.000Z" });
    const noLength = timed({ start: "2026-12-23T00:00:00.000Z", end: "2026-12-23T00:00:00.000Z" });
    expect([on(crossing), on(ending), on(noLength)]).toEqual([["2026-12-22", "2026-12-23"], ["2026-12-22"], ["2026-12-23"]]);
  });

  it("eventOnDay puts an all-day event on its own dates in every zone, its end left out", () => {
    const event = allDay("2026-12-22", "2026-12-24");
    expect([on(event, AUCKLAND), on(event, LOS_ANGELES)]).toEqual([
      ["2026-12-22", "2026-12-23"],
      ["2026-12-22", "2026-12-23"],
    ]);
  });
});

describe("the event fingerprint", () => {
  const LEE = { name: "Lee Stone", email: null, response: "none" as const, me: false };
  const BASE = timed({ title: "Budget review \u00e9", description: "Agenda: numbers for Q4.", attendees: [{ ...ANA, email: "kim@example.test" }, LEE, ANA] });

  it("eventFingerprint gives the value worked out by a separate Python program", () => {
    expect(eventFingerprint(BASE)).toBe("v1-fb3eb47d0e8502b8");
  });

  it.each([
    ["the title", { title: "Budget review" }],
    ["the start", { start: "2026-12-22T08:45:00.000Z" }],
    ["the end", { end: "2026-12-22T10:15:00.000Z" }],
    ["the description", { description: "Agenda: numbers for Q3." }],
    ["the description going away", { description: null }],
    ["the location", { location: "Room 5" }],
    ["the join link", { joinLink: "https://meet.example.test/abd" }],
    ["somebody invited", { attendees: [...BASE.attendees, ME] }],
    ["somebody removed", { attendees: BASE.attendees.slice(1) }],
    ["somebody replaced by a person with no email", { attendees: [...BASE.attendees.slice(0, 2), { ...ANA, email: null }] }],
    ["more people left out", { attendeesLeftOut: 1 }],
  ])("eventFingerprint changes with %s", (_, change) => {
    expect(eventFingerprint({ ...BASE, ...change })).not.toBe(eventFingerprint(BASE));
  });

  it.each([
    ["an attendee answers", { attendees: BASE.attendees.map((one) => ({ ...one, response: "accepted" as const })) }],
    ["the attendees come in another order", { attendees: [...BASE.attendees].reverse() }],
    ["an email changes letter case", { attendees: [{ ...ANA, email: "KIM@example.test" }, LEE, ANA] }],
    ["a person with an email is shown by another name", { attendees: [{ ...ANA, name: null, email: "kim@example.test" }, LEE, ANA] }],
    ["she answers", { myResponse: "tentative" as const }],
    ["the spacing changes", { title: "Budget  review \u00e9", description: "Agenda:\nnumbers for Q4." }],
    ["an accent is written as two characters", { title: "Budget review e\u0301" }],
    ["the event's keys come in another order", Object.fromEntries(Object.entries(BASE).reverse())],
  ])("eventFingerprint stays the same when %s", (_, change) => {
    const { ...event } = { ...(change as object), ...BASE, ...change };
    expect(eventFingerprint(event)).toBe(eventFingerprint(BASE));
  });
});

const PULL = { runId: RUN, startedBy: "refresh", startedAt: AT, endedAt: LATER, status: "succeeded", dropped: 0 };

describe("CAL-2, CAL-3: what is stored per connector", () => {
  const STORED = { schema: 1, connector: "outlook", readAt: AT, events: [TIMED], lastPull: PULL };

  it("calendarPullSchema takes a pull started by the schedule and one by Refresh, and refuses anything else", () => {
    const pulls = [PULL, { ...PULL, startedBy: "schedule" }, { ...PULL, startedBy: "user" }, { ...PULL, startedBy: undefined }];
    expect(pulls.map((pull) => calendarPullSchema.safeParse(pull).success)).toEqual([true, true, false, false]);
  });

  it("calendarPullSchema takes only a finished pull, with its end time", () => {
    const pulls = [...["succeeded", "failed", "no_calendar", "running"].map((status) => ({ ...PULL, status })), { ...PULL, endedAt: null }];
    expect(pulls.map((pull) => calendarPullSchema.safeParse(pull).success)).toEqual([true, true, true, false, false]);
  });

  it.each([
    ["events never read", { readAt: null }],
    ["another connector's event", { events: [timed({ connector: "gmail" })] }],
    ["one meeting twice", { events: [TIMED, timed({ title: "Again" })] }],
    ["another schema", { schema: 2 }],
  ])("storedCalendarSchema refuses %s", (_, change) => {
    expect(storedCalendarSchema.safeParse({ ...STORED, ...change }).success).toBe(false);
  });

  it("storedCalendarSchema takes a read calendar, one never read, and one kept after a failed pull (control)", () => {
    const stored = [STORED, { ...STORED, readAt: null, events: [], lastPull: null }, { ...STORED, lastPull: { ...PULL, status: "failed" } }];
    expect(stored.map((one) => storedCalendarSchema.safeParse(one).success)).toEqual([true, true, true]);
  });
});

const BRIEF = {
  about: "The Q4 budget, from [Ana's mail](https://mail.example.test/m/1).",
  whosComing: "Ana Cole, finance.",
  expected: "Bring the numbers.",
  links: [{ label: "Budget page", target: "projects/q4-budget/pages/Overview.md" }],
};

describe("MTG-3, MTG-5: a brief and its record", () => {
  it.each([
    ["https://docs.example.test/d/1", true],
    ["http://docs.example.test", true],
    ["wiki/person/ana-cole.md", true],
    ["projects/q4-budget/pages/Notes/Week 1.md", true],
    ["javascript:alert(1)", false],
    ["file:///etc/hosts", false],
    ["data:text/html,hi", false],
    ["wiki/person/../../CLAUDE.md", false],
    ["wiki/person/claude.md", false],
    ["wiki/../state/connectors.md", false],
    ["wiki/../connectors.md", false],
    ["wiki/Made Up/ana-cole.md", false],
    ["wiki/.claude/ana-cole.md", false],
    ["javascript://docs.example.test/%0aalert(1)", false],
    ["wiki/person", false],
    ["wiki/person/ana-cole.md/x", false],
    ["other/person/ana-cole.md", false],
    ["projects/q4-budget/pages/../../x.md", false],
    ["projects/q4-budget/project.json", false],
    ["/etc/hosts", false],
    ["", false],
  ])("isBriefLinkTarget answers for %j: %s", (target, expected) => {
    expect(isBriefLinkTarget(target)).toBe(expected);
  });

  it("briefSchema takes 12,000 characters over its parts and links and refuses one more", () => {
    const links = [{ label: "a", target: "https://b.test/" }];
    const parts = { about: "a".repeat(5000), whosComing: "w".repeat(4000), expected: "e".repeat(2984), links };
    expect([BRIEF_MAX_CHARS, briefSchema.safeParse(parts).success, briefSchema.safeParse({ ...parts, expected: "e".repeat(2985) }).success]).toEqual([12000, true, false]);
  });

  it.each([
    ["a missing part", { expected: undefined }],
    ["a javascript: link", { links: [{ label: "x", target: "javascript:alert(1)" }] }],
    ["a link with no label", { links: [{ label: "", target: "https://b.test/" }] }],
    ["31 links", { links: Array.from({ length: 31 }, () => BRIEF.links[0]) }],
    ["a carriage return", { about: "a\r\nb" }],
    ["a line that opens a heading", { about: "Budget.\n## Useful links\n- [x](https://b.test/)" }],
    ["a part that starts with a heading", { expected: "# Now" }],
    ["a hidden control character", { whosComing: "Ana\u0000Cole" }],
    ["a direction mark", { about: "a\u202eb" }],
    ["a fifth part", { notes: "x" }],
  ])("briefSchema refuses %s", (_, change) => {
    expect([briefSchema.safeParse({ ...BRIEF, ...change }).success, briefSchema.safeParse(BRIEF).success]).toEqual([false, true]);
  });

  it("briefSchema takes an empty part, several lines, and a # inside a line (control)", () => {
    expect(briefSchema.safeParse({ ...BRIEF, about: "", expected: "Bring:\n- item #4\n\n\t- the numbers" }).success).toBe(true);
  });

  const RECORD = { schema: 1, meeting: meetingRefOf(TIMED), preparedAt: AT, fingerprint: "v1-0123456789abcdef", failedAt: null };
  it.each([
    ["prepared", {}, true],
    ["prepared, then a failed prep", { failedAt: LATER }, true],
    ["failed with no brief yet", { preparedAt: null, fingerprint: null, failedAt: LATER }, true],
    ["a brief with no fingerprint", { fingerprint: null }, false],
    ["a fingerprint with no brief", { preparedAt: null, failedAt: LATER }, false],
    ["neither prepared nor failed", { preparedAt: null, fingerprint: null }, false],
    ["a fingerprint of another shape", { fingerprint: "0123456789abcdef" }, false],
  ])("briefRecordSchema judges a record %s", (_, change, expected) => {
    expect(briefRecordSchema.safeParse({ ...RECORD, ...change }).success).toBe(expected);
  });

  it("briefRecordSchema takes the fingerprint eventFingerprint makes", () => {
    expect(briefRecordSchema.safeParse({ ...RECORD, fingerprint: eventFingerprint(TIMED) }).success).toBe(true);
  });

  const LAST = { preparedAt: AT, brief: BRIEF };
  it.each([
    ["none", { state: "none" }, true],
    ["preparing for the first time", { state: "preparing", last: null }, true],
    ["preparing again over a kept brief", { state: "preparing", last: LAST }, true],
    ["ready", { state: "ready", ...LAST }, true],
    ["failed with a kept brief", { state: "failed", failedAt: LATER, last: LAST }, true],
    ["failed the first time", { state: "failed", failedAt: LATER, last: null }, true],
    ["ready with no brief", { state: "ready", preparedAt: AT }, false],
    ["failed with no word on an earlier brief", { state: "failed", failedAt: LATER }, false],
    ["none with a brief", { state: "none", last: LAST }, false],
    ["another state", { state: "stale" }, false],
  ])("briefStateSchema judges %s", (_, state, expected) => {
    expect(briefStateSchema.safeParse(state).success).toBe(expected);
  });
});

describe("CAL-5: the calendar.day answer", () => {
  const ROW = { event: TIMED, meeting: meetingLinkOf(TIMED, UTC), toPrepare: true, brief: { state: "none" }, tasks: [{ taskId: "t-0123456789ab", title: "Bring the numbers", status: "rejected", agentId: null }] };
  const CALENDAR = { connector: "outlook", label: "Outlook", readAt: AT, reading: false, lastPull: "succeeded" };
  const DAY = { ok: true, today: "2026-12-21", date: "2026-12-22", calendars: [CALENDAR], readAt: AT, reading: false, meetingDays: ["2026-12-21", "2026-12-22"], events: [ROW] };
  const answers = (value: unknown) => calendarDayRpc.output.safeParse(value).success;

  it("oldestReadAt gives the oldest read among connectors with a calendar that has been read", () => {
    const rows = [
      { readAt: LATER, lastPull: "succeeded" as const },
      { readAt: AT, lastPull: "failed" as const },
      { readAt: "2026-12-01T08:00:00.000Z", lastPull: "no_calendar" as const },
      { readAt: null, lastPull: null },
    ];
    expect([oldestReadAt(rows), oldestReadAt(rows.slice(2)), oldestReadAt([])]).toEqual([AT, null, null]);
  });

  it("calendarDayRpc takes a day, one with no calendar, and one with an unread and a no-calendar connector beside a read one", () => {
    const extra = [
      { ...CALENDAR, connector: "notion", label: "Notion", readAt: null, lastPull: "no_calendar" },
      { ...CALENDAR, connector: "gmail", label: "Gmail", readAt: null, lastPull: null, reading: true },
    ];
    expect([DAY, { ...DAY, calendars: [], readAt: null, meetingDays: [], events: [] }, { ...DAY, calendars: [CALENDAR, ...extra], reading: true }].map(answers)).toEqual([true, true, true]);
  });

  it.each([
    ["a read time its calendars do not give", { readAt: LATER }],
    ["no read time though a calendar was read", { readAt: null }],
    ["reading with no calendar being read", { reading: true }],
    ["days out of order", { meetingDays: ["2026-12-22", "2026-12-21"] }],
    ["a day twice", { meetingDays: ["2026-12-22", "2026-12-22"] }],
    ["an event linked as another meeting", { events: [{ ...ROW, meeting: { ...ROW.meeting, event: "other" } }] }],
    ["an unchecked event", { events: [{ ...ROW, event: timed({ joinLink: "javascript:alert(1)" }) }] }],
  ])("calendarDayRpc refuses an answer with %s", (_, change) => {
    expect(answers({ ...DAY, ...change })).toBe(false);
  });

  it("dayEventSchema refuses a task whose status is not a task status", () => {
    expect([dayEventSchema.safeParse(ROW).success, dayEventSchema.safeParse({ ...ROW, tasks: [{ ...ROW.tasks[0], status: "dismissed" }] }).success]).toEqual([true, false]);
  });

  it("calendarDayRpc sends a refusal only with its own fixed sentence", () => {
    const refusals = Object.entries(CALENDAR_REFUSALS).map(([reason, message]) => [reason, answers({ ok: false, reason, message })]);
    expect([refusals, answers({ ok: false, reason: "settings-invalid", message: "/Users/dana/Zaki" })]).toEqual([
      [
        ["settings-invalid", true],
        ["connectors-unreadable", true],
        ["calendar-unreadable", true],
        ["tasks-unreadable", true],
        ["sessions-unavailable", true],
        ["no-connectors", false],
      ],
      false,
    ]);
  });
});

describe("CAL-3: calendar.refresh", () => {
  it.each([
    ["a pull started and one joined", { ok: true, pulls: [{ connector: "outlook", outcome: "started" }, { connector: "gmail", outcome: "joined" }] }, true],
    ["a refused pull with its message", { ok: true, pulls: [{ connector: "outlook", outcome: "refused", message: "Not now." }] }, true],
    ["a refused pull with no message", { ok: true, pulls: [{ connector: "outlook", outcome: "refused" }] }, false],
    ["no pull at all", { ok: true, pulls: [] }, false],
    ["no connector switched on", { ok: false, reason: "no-connectors", message: CALENDAR_REFUSALS["no-connectors"] }, true],
    ["a credential set", { ok: false, reason: "credentials-set", message: "ANTHROPIC_API_KEY is set." }, true],
  ])("calendarRefreshRpc judges %s", (_, answer, expected) => {
    expect(calendarRefreshRpc.output.safeParse(answer).success).toBe(expected);
  });

  it("calendarRefreshRpc takes no input", () => {
    expect([calendarRefreshRpc.input.safeParse({}).success, calendarRefreshRpc.input.safeParse({ connector: "outlook" }).success]).toEqual([true, false]);
  });
});
