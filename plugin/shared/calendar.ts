// The calendar's shared shapes (BT-6c/T-0294: CAL-2, CAL-4, CAL-5, MTG-3, MTG-5, TSK-16): a checked event, the file a
// calendar pull writes, what is stored per connector, which meetings to prepare, a brief and its record, and the
// calendar.day and calendar.refresh contracts. Titles, descriptions, names and links were written by other people:
// they are data, checked here and never instructions. Imported by server and client, so this module imports neither
// Node nor React Native.
//
// Dates: an instant is stored in UTC, and what day it falls on is her local day. This module never works that out
// itself: a caller passes `dateOf` (on the server, localDate of server/today/read.ts) and `today` from the same helper.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { isPageName, WIKI_FOLDER } from "./brain-names";
import { isBrainTypeShape } from "./brain-rpc";
import { CONNECTORS_UNREADABLE } from "./connectors";
import { runIdSchema, sourceIdSchema } from "./gather";
import { isPageLink, MEETING_CAPS, type MeetingLink, meetingEventIdSchema, meetingLinkSchema, type MeetingRef, meetingRefSchema, meetingTitleSchema, taskIdSchema, taskStatusSchema } from "./tasks";
import { taskSessionIdSchema } from "./tasks-rpc";

export { MEETING_CAPS, type MeetingLink, meetingLinkSchema, type MeetingRef, meetingRefSchema };

/** Her local date, YYYY-MM-DD, at an instant. */
export type LocalDateOf = (at: Date) => string;

/** The day range: 7 days back, 14 ahead (the Human). */
export const DAY_RANGE = { back: 7, ahead: 14 } as const;

/** The date `days` after `date`, on the calendar alone, so a clock change never moves it. */
export function addDays(date: string, days: number): string {
  const [year, month, day] = z.iso.date().parse(date).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** Field caps. The reader cuts title, location, description and names to their cap; it never cuts an id, an email or a link. */
export const CALENDAR_CAPS = {
  title: MEETING_CAPS.title,
  eventId: MEETING_CAPS.event,
  location: 500,
  description: 500,
  name: 200,
  email: 320,
  link: 2000,
  attendees: 100,
  events: 1000,
} as const;

// \p{C}: control and format characters (bidirectional and zero-width ones included), lone surrogates, unassigned.
const HTTP_LINK = /^https?:\/\/[^\s\p{C}/\\?#][^\s\p{C}]*$/iu;
const EMAIL = /^[^\s\p{C}@]+@[^\s\p{C}@]+$/u;
/** What cleaning removes: controls but tab and line feed, line separators, and direction marks. */
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const LONE_SURROGATE = /\p{Cs}/gu;

/** CAL-2: an http or https link with a host and nothing hidden in it. */
export const httpLinkSchema = z.string().max(CALENDAR_CAPS.link).regex(HTTP_LINK);
const emailSchema = z.string().max(CALENDAR_CAPS.email).regex(EMAIL);

/** Text with nothing hidden in it and every line break a line feed. A brief's reader cleans a part with it, then sees to a line that starts with "#". */
export function cleanText(text: string): string {
  return text.replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n").replace(UNSAFE, "").replace(LONE_SURROGATE, "\ufffd").trim();
}
const cleanLine = (text: string) => cleanText(cleanText(text).replace(/\s+/g, " "));

/** The text's first `max` UTF-16 units, never half of a surrogate pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const kept = text.slice(0, max);
  return (/[\ud800-\udbff]$/.test(kept) ? kept.slice(0, -1) : kept).trimEnd();
}

const lineSchema = (max: number) => z.string().min(1).max(max).refine((text) => cleanLine(text) === text);

export const EVENT_RESPONSES = ["accepted", "tentative", "declined", "none"] as const;
/** "none": not answered, or not known. */
export const eventResponseSchema = z.enum(EVENT_RESPONSES);

const personShape = { name: lineSchema(CALENDAR_CAPS.name).nullable(), email: emailSchema.nullable() };
const named = (person: { name: string | null; email: string | null }) => person.name !== null || person.email !== null;
export const eventPersonSchema = z.strictObject(personShape).refine(named);
/** `me`: the calendar's own account (CAL-4). */
export const eventAttendeeSchema = z.strictObject({ ...personShape, response: eventResponseSchema, me: z.boolean() }).refine(named);
export type EventAttendee = z.output<typeof eventAttendeeSchema>;

/** An instant as toISOString writes it, so one moment has one spelling. Zod runs the refine on text that is no time too. */
const instantSchema = z.iso.datetime().refine((text) => !Number.isNaN(Date.parse(text)) && new Date(text).toISOString() === text);

const eventShape = {
  /** The source id of the connector it was read from. */
  connector: sourceIdSchema,
  /** The connector's own id for the event, never changed. */
  id: meetingEventIdSchema,
  /** For a recurring event, the local date this occurrence starts on, because occurrences may share an id; otherwise null. */
  occurrence: z.iso.date().nullable(),
  title: meetingTitleSchema,
  cancelled: z.boolean(),
  /** Her own answer. */
  myResponse: eventResponseSchema,
  organiser: eventPersonSchema.nullable(),
  attendees: z.array(eventAttendeeSchema).max(CALENDAR_CAPS.attendees),
  /** Attendees the invite has that are not listed: beyond the cap, or with no usable name or email. */
  attendeesLeftOut: z.int().nonnegative(),
  location: lineSchema(CALENDAR_CAPS.location).nullable(),
  joinLink: httpLinkSchema.nullable(),
  description: z.string().min(1).max(CALENDAR_CAPS.description).refine((text) => cleanText(text) === text).nullable(),
};

/** CAL-2: one checked event. */
export const calendarEventSchema = z.discriminatedUnion("allDay", [
  /** Whole days, with no time zone. `end` is the day after the last day. */
  z.strictObject({ ...eventShape, allDay: z.literal(true), start: z.iso.date(), end: z.iso.date() }).refine((event) => event.end > event.start),
  z
    .strictObject({ ...eventShape, allDay: z.literal(false), start: instantSchema, end: instantSchema })
    .refine((event) => Date.parse(event.end) >= Date.parse(event.start)),
]);
export type CalendarEvent = z.output<typeof calendarEventSchema>;

/** Which meeting an event is. */
export const meetingRefOf = (event: CalendarEvent): MeetingRef => ({ connector: event.connector, event: event.id, occurrence: event.occurrence });

/**
 * One string per meeting, for comparing and looking up. Event ids can differ only by letter case and hold characters
 * no file name may, so a file is named from a hash of this key, never from the id.
 */
export const meetingKey = (ref: MeetingRef): string => JSON.stringify([ref.connector, ref.event, ref.occurrence]);

/** The local date an event starts on. */
export const startDate = (event: Pick<CalendarEvent, "allDay" | "start">, dateOf: LocalDateOf): string => (event.allDay ? event.start : dateOf(new Date(event.start)));

/** TSK-16: what a task carries to belong to the event's meeting. */
export const meetingLinkOf = (event: CalendarEvent, dateOf: LocalDateOf): MeetingLink => ({ ...meetingRefOf(event), date: startDate(event, dateOf), title: event.title });

/** Whether any of the event falls on the local date. One that ends at midnight does not reach the day that begins then. */
export function eventOnDay(event: CalendarEvent, date: string, dateOf: LocalDateOf): boolean {
  if (event.allDay) return event.start <= date && date < event.end;
  const lastMoment = Math.max(Date.parse(event.start), Date.parse(event.end) - 1);
  return startDate(event, dateOf) <= date && date <= dateOf(new Date(lastMoment));
}

/**
 * CAL-4: the meetings to prepare, earliest first: starting today or tomorrow, not all-day, not cancelled, not declined
 * by her, with somebody else invited. "Her" is the one attendee marked as the calendar's own account: with none
 * marked, or more than one, the event is not prepared.
 */
export function meetingsToPrepare(events: readonly CalendarEvent[], at: { today: string; dateOf: LocalDateOf }): CalendarEvent[] {
  const days = [at.today, addDays(at.today, 1)];
  const wanted = events.filter((event) => {
    if (event.allDay || event.cancelled || event.myResponse === "declined") return false;
    const me = event.attendees.filter((attendee) => attendee.me);
    if (me.length !== 1 || me[0].response === "declined") return false;
    if (event.attendees.length === 1) return false;
    return days.includes(startDate(event, at.dateOf));
  });
  return wanted.sort(byStart);
}
/** By start, then by key. */
const byStart = (a: CalendarEvent, b: CalendarEvent): number => Date.parse(a.start) - Date.parse(b.start) || order(meetingKey(meetingRefOf(a)), meetingKey(meetingRefOf(b)));
/** Code-unit order, the same on every machine. */
const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Who an attendee is, whatever their answer: the email in lower case, or the name without one. */
const attendeeKey = (person: { name: string | null; email: string | null }): string => (person.email !== null ? "email:" + person.email.toLowerCase() : "name:" + (person.name ?? ""));

const plain = (text: string | null): string | null => (text === null ? null : text.normalize("NFC").replace(/\s+/g, " ").trim());

/**
 * What a brief was prepared from: the event's title, start, end, description, location, join link and who is invited.
 * An attendee's answer, and the order of the attendees, are not part of it. The same on every machine. Two events
 * could in principle share one: the hash is not a security check, and a match only keeps a brief until the next day's.
 */
export function eventFingerprint(event: CalendarEvent): string {
  const invited = event.attendees.map(attendeeKey).sort(order);
  return "v1-" + hash64(JSON.stringify([plain(event.title), event.start, event.end, plain(event.description), plain(event.location), event.joinLink, invited, event.attendeesLeftOut]));
}
export const eventFingerprintSchema = z.string().regex(/^v1-[0-9a-f]{16}$/);

/** cyrb53's two 32-bit halves, over UTF-16 units: pure arithmetic, because shared/ has no hash to import. */
function hash64(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    a = Math.imul(a ^ unit, 2654435761);
    b = Math.imul(b ^ unit, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return [b, a].map((half) => (half >>> 0).toString(16).padStart(8, "0")).join("");
}

// The file a calendar pull writes in its work folder (CAL-1): the one thing the session hands the plugin.

const givenPerson = z.object({ name: z.string().nullable().default(null), email: z.string().nullable().default(null) });
const givenInstant = z.iso.datetime({ offset: true });
/** A flag counts only when it is literally true. */
const givenFlag = z.unknown().optional().transform((value) => value === true);
/** An answer in any letter case; a word that is not one of ours, or none, is "none" and never costs the event. */
const givenResponse = z
  .unknown()
  .optional()
  .transform((value) => eventResponseSchema.safeParse(typeof value === "string" ? value.trim().toLowerCase() : value).data ?? "none");
/** An event as the session writes it, before cleaning. A key not listed is ignored. */
const givenEventSchema = z.object({
  id: z.string(),
  recurring: givenFlag,
  title: z.string().nullable(),
  allDay: z.boolean(),
  start: z.string(),
  end: z.string(),
  cancelled: z.boolean(),
  myResponse: givenResponse,
  organiser: givenPerson.nullable().default(null),
  attendees: z.array(givenPerson.extend({ response: givenResponse, me: givenFlag })),
  location: z.string().nullable().default(null),
  joinLink: z.string().nullable().default(null),
  description: z.string().nullable().default(null),
});
type GivenEvent = z.output<typeof givenEventSchema>;

const eventsFileSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("finished"), run_id: runIdSchema, events: z.array(z.unknown()).max(CALENDAR_CAPS.events) }),
  /** CAL-3: the connector offered no way to read a calendar. */
  z.strictObject({ status: z.literal("no_calendar"), run_id: runIdSchema }),
]);

export type EventsFileRead =
  | { ok: true; status: "finished"; events: CalendarEvent[]; dropped: number }
  | { ok: true; status: "no_calendar" }
  | { ok: false; reason: "not-json" | "wrong-shape" | "wrong-run" | "no-valid-event" };

const emptyToNull = (text: string): string | null => (text === "" ? null : text);
const line = (text: string | null, max: number): string | null => (text === null ? null : emptyToNull(cut(cleanLine(text), max)));

function person(given: { name: string | null; email: string | null }): { name: string | null; email: string | null } {
  const email = emailSchema.safeParse(given.email?.trim());
  return { name: line(given.name, CALENDAR_CAPS.name), email: email.success ? email.data : null };
}

/**
 * The attendees kept: whoever is marked as her, then the others in a fixed order, so the session's order never matters.
 * Somebody listed twice counts once, and as her when either entry says so.
 */
function attendeesOf(given: GivenEvent["attendees"]): Pick<CalendarEvent, "attendees" | "attendeesLeftOut"> {
  const usable = given.map((one) => ({ ...person(one), response: one.response, me: one.me })).filter(named);
  usable.sort((a, b) => Number(b.me) - Number(a.me) || order(attendeeKey(a), attendeeKey(b)) || order(JSON.stringify([a.name, a.email, a.response]), JSON.stringify([b.name, b.email, b.response])));
  const people = new Map<string, EventAttendee>();
  for (const one of usable) if (!people.has(attendeeKey(one))) people.set(attendeeKey(one), one);
  const attendees = [...people.values()].slice(0, CALENDAR_CAPS.attendees);
  return { attendees, attendeesLeftOut: given.length - usable.length + people.size - attendees.length };
}

/** One given event as a checked one with no occurrence yet, or null when it cannot be one. */
function checkedEvent(value: unknown, connector: string): { event: CalendarEvent; flagged: boolean } | null {
  const parsed = givenEventSchema.safeParse(value);
  if (!parsed.success) return null;
  const given = parsed.data;
  if (!given.allDay && ![given.start, given.end].every((at) => givenInstant.safeParse(at).success)) return null;
  const when = (at: string) => (given.allDay ? at : new Date(at).toISOString());
  const organiser = given.organiser === null ? null : person(given.organiser);
  const link = httpLinkSchema.safeParse(given.joinLink?.trim());
  const event = calendarEventSchema.safeParse({
    connector,
    id: given.id,
    occurrence: null,
    title: line(given.title, CALENDAR_CAPS.title) ?? "",
    allDay: given.allDay,
    start: when(given.start),
    end: when(given.end),
    cancelled: given.cancelled,
    myResponse: given.myResponse,
    organiser: organiser !== null && named(organiser) ? organiser : null,
    ...attendeesOf(given.attendees),
    location: line(given.location, CALENDAR_CAPS.location),
    joinLink: link.success ? link.data : null,
    description: given.description === null ? null : emptyToNull(cut(cleanText(given.description), CALENDAR_CAPS.description)),
  });
  return event.success ? { event: event.data, flagged: given.recurring } : null;
}

/**
 * CAL-2: reads a pull's events file. The file fails as a whole when it is not JSON, has another shape or another run's
 * id, or lists events of which none is usable (so a broken read never empties a calendar). Otherwise an event that is not
 * usable is dropped and counted. Long text is cut and a link or email that fails its shape becomes null, so what a
 * stranger wrote in an invite never hides the meeting. The answer does not depend on the order the events are listed in.
 *
 * An id is recurring when the session says so, when it is on more than one day of this file, or when one of
 * `from.stored`, the events this connector has stored now, already has an occurrence of it. A meeting's key can still
 * change between pulls when an unflagged series is seen on one day only and no occurrence of it is stored. Of several
 * copies of one meeting the live one is kept, then the earliest; the others are counted as dropped.
 */
export function readEventsFile(text: string, from: { connector: string; runId: string; dateOf: LocalDateOf; stored: readonly CalendarEvent[] }): EventsFileRead {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not-json" };
  }
  const file = eventsFileSchema.safeParse(value);
  if (!file.success) return { ok: false, reason: "wrong-shape" };
  if (file.data.run_id !== from.runId) return { ok: false, reason: "wrong-run" };
  if (file.data.status === "no_calendar") return { ok: true, status: "no_calendar" };

  const given = file.data.events;
  const copies = given.flatMap((one) => checkedEvent(one, from.connector) ?? []);
  copies.sort(({ event: a }, { event: b }) => Number(a.cancelled) - Number(b.cancelled) || byStart(a, b) || order(JSON.stringify(a), JSON.stringify(b)));

  const recurring = new Set(from.stored.flatMap((event) => (event.occurrence === null ? [] : event.id)));
  const days = new Map<string, string>();
  for (const { event, flagged } of copies) {
    const day = startDate(event, from.dateOf);
    if (flagged || (days.get(event.id) ?? day) !== day) recurring.add(event.id);
    days.set(event.id, day);
  }

  const events = new Map<string, CalendarEvent>();
  for (const { event } of copies) {
    const whole = calendarEventSchema.safeParse({ ...event, occurrence: recurring.has(event.id) ? startDate(event, from.dateOf) : null });
    if (!whole.success) continue;
    const key = meetingKey(meetingRefOf(whole.data));
    if (!events.has(key)) events.set(key, whole.data);
  }
  if (given.length > 0 && events.size === 0) return { ok: false, reason: "no-valid-event" };
  return { ok: true, status: "finished", events: [...events.values()].sort(byStart), dropped: given.length - events.size };
}

// What is stored per connector (CAL-2, CAL-3): one document each, so two connectors' pulls never write over each other.

/** What started a pull. One that a Refresh joined while it ran is stored as "refresh". */
export const pullStartedBySchema = z.enum(["schedule", "refresh"]);
export const pullStatusSchema = z.enum(["succeeded", "failed", "no_calendar"]);
/** A finished pull. One under way is known by the runner alone, so it never hides how the last one ended. */
export const calendarPullSchema = z.strictObject({
  runId: runIdSchema,
  startedBy: pullStartedBySchema,
  startedAt: instantSchema,
  endedAt: instantSchema,
  status: pullStatusSchema,
  /** Events the reader dropped. */
  dropped: z.int().nonnegative(),
});
export type CalendarPull = z.output<typeof calendarPullSchema>;

export const storedCalendarSchema = z
  .strictObject({
    schema: z.literal(1),
    connector: sourceIdSchema,
    /** When `events` were read, by the last pull that succeeded; null before the first. */
    readAt: instantSchema.nullable(),
    events: z.array(calendarEventSchema),
    lastPull: calendarPullSchema.nullable(),
  })
  .refine((stored) => stored.readAt !== null || stored.events.length === 0)
  .refine((stored) => stored.events.every((event) => event.connector === stored.connector))
  .refine((stored) => new Set(stored.events.map((event) => meetingKey(meetingRefOf(event)))).size === stored.events.length);
export type StoredCalendar = z.output<typeof storedCalendarSchema>;

// A brief and its record (MTG-3, MTG-5).

/** MTG-3: the most characters a brief holds, its four parts together. */
export const BRIEF_MAX_CHARS = 12_000;
export const BRIEF_MAX_LINKS = 30;

/** MTG-3: where a brief's link may lead: an http(s) address, wiki/{type}/{page}.md, or projects/{slug}/pages/{page path}. */
export function isBriefLinkTarget(target: string): boolean {
  if (httpLinkSchema.safeParse(target).success || isPageLink(target)) return true;
  const [wiki, type, page, ...rest] = target.split("/");
  return wiki === WIKI_FOLDER && rest.length === 0 && isBrainTypeShape(type ?? "") && isPageName(page ?? "");
}

/** One part's markdown. No line starts with "#", so a reader that takes only a "#" in the first column as a heading finds the four parts whole. */
const partSchema = z.string().refine((text) => cleanText(text) === text && !/^#/m.test(text));
export const briefSchema = z
  .strictObject({
    about: partSchema,
    whosComing: partSchema,
    expected: partSchema,
    links: z.array(z.strictObject({ label: lineSchema(200), target: z.string().max(CALENDAR_CAPS.link).refine(isBriefLinkTarget) })).max(BRIEF_MAX_LINKS),
  })
  .refine((brief) => brief.about.length + brief.whosComing.length + brief.expected.length + brief.links.reduce((sum, link) => sum + link.label.length + link.target.length, 0) <= BRIEF_MAX_CHARS);
export type Brief = z.output<typeof briefSchema>;

/** MTG-5: how a meeting's prep stands. A prep under way is known by the runner alone, so a crash never leaves one here. */
export const briefRecordSchema = z
  .strictObject({
    schema: z.literal(1),
    meeting: meetingRefSchema,
    /** When the kept brief was prepared, and the fingerprint of the event it was prepared from; both null without one. */
    preparedAt: instantSchema.nullable(),
    fingerprint: eventFingerprintSchema.nullable(),
    /** Set when the latest prep failed, and cleared by the next one that succeeds. */
    failedAt: instantSchema.nullable(),
  })
  .refine((record) => (record.preparedAt === null) === (record.fingerprint === null))
  .refine((record) => record.preparedAt !== null || record.failedAt !== null);
export type BriefRecord = z.output<typeof briefRecordSchema>;

// The day view (CAL-5, MTG-5, TSK-16).

/** Days from her local today: 0 is today. The server turns it into a date. */
export const dayOffsetSchema = z.int().min(-DAY_RANGE.back).max(DAY_RANGE.ahead);

const readyShape = { preparedAt: instantSchema, brief: briefSchema };
const lastGood = z.strictObject(readyShape).nullable();
export const briefStateSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("none") }),
  /** A prep is running; `last` is the brief kept meanwhile. */
  z.strictObject({ state: z.literal("preparing"), last: lastGood }),
  z.strictObject({ state: z.literal("ready"), ...readyShape }),
  /** The latest prep failed; `last` is the brief from before, or null. */
  z.strictObject({ state: z.literal("failed"), failedAt: instantSchema, last: lastGood }),
]);
export type BriefState = z.output<typeof briefStateSchema>;

/** A task of the meeting. `agentId` is its chat, only when the task and the chat name each other (as todaySessionRowSchema). */
export const meetingTaskRowSchema = z.strictObject({ taskId: taskIdSchema, title: z.string(), status: taskStatusSchema, agentId: taskSessionIdSchema.nullable() });

export const dayEventSchema = z
  .strictObject({
    event: calendarEventSchema,
    /** The link a task made from this event carries. */
    meeting: meetingLinkSchema,
    /** Whether meetingsToPrepare picks it. */
    toPrepare: z.boolean(),
    brief: briefStateSchema,
    /** Every task linked to the meeting, suggestions and dismissed ones included. */
    tasks: z.array(meetingTaskRowSchema),
  })
  .refine((row) => meetingKey(row.meeting) === meetingKey(meetingRefOf(row.event)));

/** One switched-on connector, as the calendar knows it. */
export const calendarRowSchema = z.strictObject({
  connector: sourceIdSchema,
  label: z.string().min(1),
  /** Its last successful read; null when it has not had one. */
  readAt: instantSchema.nullable(),
  reading: z.boolean(),
  /** How its last finished pull ended; null before the first. */
  lastPull: pullStatusSchema.nullable(),
});
export type CalendarRow = z.output<typeof calendarRowSchema>;

/** The oldest successful read among the connectors that have a calendar; null when none has been read. */
export function oldestReadAt(rows: readonly Pick<CalendarRow, "readAt" | "lastPull">[]): string | null {
  const reads = rows.flatMap((row) => (row.lastPull === "no_calendar" || row.readAt === null ? [] : [row.readAt]));
  return reads.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
}

/** Fixed refusal sentences; the screen shows `message` exactly as sent (UI-18). */
export const CALENDAR_REFUSALS = {
  "settings-invalid": "Zaki's folder is not set up or cannot be used, so your calendar cannot be shown. Press Set up on the Zaki screen.",
  "connectors-unreadable": CONNECTORS_UNREADABLE,
  "calendar-unreadable": "Zaki cannot read what it kept of your calendar. Press Refresh to read it again.",
  "tasks-unreadable": "Zaki cannot read the tasks folder in the Zaki folder, so your calendar cannot be shown. Press Set up on the Zaki screen, then try again.",
  "sessions-unavailable": "Zaki could not read Paseo's list of chats, so your calendar cannot be shown right now. Try again in a moment.",
  "no-connectors": "None of your tools is switched on, so there is no calendar to read. Switch one on in How Zaki keeps up.",
} as const;
export type CalendarRefusalReason = keyof typeof CALENDAR_REFUSALS;
const refusal = <R extends CalendarRefusalReason>(reason: R) => z.strictObject({ ok: z.literal(false), reason: z.literal(reason), message: z.literal(CALENDAR_REFUSALS[reason]) });

const ascendingDates = (dates: readonly string[]) => dates.every((date, i) => i === 0 || dates[i - 1] < date);

export const calendarDayRpc = defineRpc({
  name: "calendar.day",
  input: z.strictObject({ offset: dayOffsetSchema }),
  output: z.union([
    z
      .strictObject({
        ok: z.literal(true),
        /** Her local today, and the date asked for: today plus the offset. */
        today: z.iso.date(),
        date: z.iso.date(),
        calendars: z.array(calendarRowSchema),
        /** oldestReadAt of `calendars`. */
        readAt: instantSchema.nullable(),
        /** Whether any of `calendars` is being read now. */
        reading: z.boolean(),
        /** The dates of the whole day range with an event that is neither all-day nor cancelled, ascending: the week strip's dots. */
        meetingDays: z.array(z.iso.date()).refine(ascendingDates),
        /** The date's events, all-day ones included, in start order. */
        events: z.array(dayEventSchema),
      })
      .refine((day) => day.readAt === oldestReadAt(day.calendars))
      .refine((day) => day.reading === day.calendars.some((row) => row.reading)),
    refusal("settings-invalid"),
    refusal("connectors-unreadable"),
    refusal("calendar-unreadable"),
    refusal("tasks-unreadable"),
    refusal("sessions-unavailable"),
  ]),
});
export type CalendarDayOutput = z.output<typeof calendarDayRpc.output>;
export type CalendarDay = Extract<CalendarDayOutput, { ok: true }>;

export const calendarRefreshRpc = defineRpc({
  name: "calendar.refresh",
  input: z.strictObject({}),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      /** One row per switched-on connector. "joined": a pull was running already, and now counts as a Refresh. */
      pulls: z
        .array(
          z.discriminatedUnion("outcome", [
            z.strictObject({ connector: sourceIdSchema, outcome: z.enum(["started", "joined"]) }),
            z.strictObject({ connector: sourceIdSchema, outcome: z.literal("refused"), message: z.string().min(1) }),
          ]),
        )
        .min(1),
    }),
    refusal("settings-invalid"),
    refusal("connectors-unreadable"),
    refusal("no-connectors"),
    /** AGT-2: a credential variable is set in Paseo's environment; the message names it, never its value. */
    z.strictObject({ ok: z.literal(false), reason: z.literal("credentials-set"), message: z.string().min(1) }),
  ]),
});
export type CalendarRefreshOutput = z.output<typeof calendarRefreshRpc.output>;
