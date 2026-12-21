// BT-6c/T-0296 (CAL-5, MTG-5, TSK-16): the day read, over real temporary folders holding made-up tasks and connector
// files. The calendar and brief stores are fakes whose every answer is parsed with the stored shapes' own schemas, so
// they cannot hold a state the real stores cannot write.
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type Brief,
  type BriefRecord,
  briefRecordSchema,
  briefSchema,
  CALENDAR_REFUSALS,
  type CalendarDay,
  calendarDayRpc,
  type CalendarEvent,
  calendarEventSchema,
  type CalendarPull,
  eventFingerprint,
  meetingKey,
  type MeetingLink,
  type MeetingRef,
  type StoredCalendar,
  storedCalendarSchema,
} from "../../shared/calendar";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { Task } from "../../shared/tasks";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { nodeTaskStoreDeps, writeTask } from "../tasks/store";
import { createFakeAgentDirectory, createFakeServer, fakeDirectoryEntry } from "../testing/fake-paseo";
import { briefStateOf, createCalendarDayHandler, type KeptBrief } from "./day";
import type { StoredCalendarRead } from "./store";

const NOW = "2026-12-21T12:00:00.000Z";
const T1 = "2026-12-21T07:05:00.000Z";
const T2 = "2026-12-21T10:05:00.000Z";
const RUN = "20261221T070000Z-0a1b2c3d";
const id = (n: number) => "t-" + n.toString(16).padStart(12, "0");

const at = (day: string, time: string) => `2026-12-${day}T${time}:00.000Z`;
type Over = { [K in keyof CalendarEvent]?: unknown };
/** A meeting on the 21st at 09:00 UTC, with one other person, from the connector "outlook". */
const event = (name: string, over: Over = {}): CalendarEvent =>
  calendarEventSchema.parse({
    connector: "outlook",
    id: name,
    occurrence: null,
    title: "Meeting " + name,
    allDay: false,
    start: at("21", "09:00"),
    end: at("21", "10:00"),
    cancelled: false,
    myResponse: "accepted",
    organiser: null,
    attendees: [
      { name: "Ada", email: "ada@example.test", response: "accepted", me: true },
      { name: "Bo", email: "bo@example.test", response: "none", me: false },
    ],
    attendeesLeftOut: 0,
    location: null,
    joinLink: null,
    description: null,
    ...over,
  });
const allDay = (name: string, start: string, end: string, over: Over = {}) => event(name, { allDay: true, start, end, ...over });
const ref = (name: string, over: Partial<MeetingRef> = {}): MeetingRef => ({ connector: "outlook", event: name, occurrence: null, ...over });
const link = (name: string, over: Partial<MeetingLink> = {}): MeetingLink => ({ ...ref(name), date: "2026-12-21", title: "Meeting " + name, ...over });

const brief = (about: string): Brief => briefSchema.parse({ about, whosComing: "", expected: "", links: [] });
const record = (preparedAt: string | null, failedAt: string | null, meeting = ref("m")): BriefRecord =>
  briefRecordSchema.parse({ schema: 1, meeting, preparedAt, fingerprint: preparedAt === null ? null : eventFingerprint(event("m")), failedAt });

function task(n: number, meeting: MeetingLink | undefined, over: Partial<Task> = {}): Task {
  return {
    id: id(n),
    title: "Task " + n,
    status: "todo",
    created: "2026-12-01T09:00:00.000Z",
    updated: "2026-12-01T09:00:00.000Z",
    due: null,
    sources: meeting === undefined ? [{ note: "sources/gmail/20261204T090000Z-0a1b2c3d/m.md", link: "https://mail.example.test/m", quote: "q", author: null }] : [],
    related: [],
    session: null,
    rejectReason: null,
    rejectNote: null,
    project: null,
    proposed_project: null,
    brief: "",
    nextStep: "Do it.",
    ...(meeting === undefined ? {} : { meeting }),
    ...over,
  };
}

let root: string;
let zaki: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0296-day-"));
  zaki = path.join(root, "Zaki");
  await mkdir(path.join(zaki, "tasks"), { recursive: true });
  await mkdir(path.join(zaki, "state"), { recursive: true });
  await switchOn("claude_ai_Outlook", "claude_ai_Google_Calendar");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const switchOn = (...switchedOn: string[]) => writeFile(path.join(zaki, "state", "connectors.json"), JSON.stringify({ schema: 1, switchedOn, rulings: [] }));
async function saveTasks(...tasks: Task[]) {
  for (const one of tasks) expect(await writeTask(zaki, one)).toEqual({ ok: true });
}

/** The stored calendar of one connector, checked as the store checks it. */
const stored = (connector: string, events: CalendarEvent[], over: Partial<StoredCalendar> = {}): StoredCalendarRead => ({
  status: "valid",
  value: storedCalendarSchema.parse({ schema: 1, connector, readAt: T1, events, lastPull: null, ...over }),
});
const pull = (status: CalendarPull["status"]): CalendarPull => ({ runId: RUN, startedBy: "schedule", startedAt: T1, endedAt: T2, status, dropped: 0 });

interface World {
  now?: string;
  timeZone?: string;
  calendars?: Record<string, StoredCalendarRead>;
  reading?: string[];
  briefs?: [MeetingRef, KeptBrief][];
  preparing?: MeetingRef[];
  settingsInvalid?: boolean;
  fs?: StoreFs;
  /** Called at the start of each store read: a run that ends while the day is being read. */
  whileReading?: (what: "calendar" | "brief") => unknown;
  chats?: { id: string; metadata?: Record<string, string>; status?: "running" | "idle" }[];
  chatsFail?: boolean;
}
function world(w: World) {
  const server = createFakeServer();
  const settings = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: zaki, sources: ["notion"] });
  if (w.settingsInvalid) server.setSettingsInvalid(ZAKI_SETTINGS_ID, "values do not match the schema");
  const asked = { calendars: [] as [string, string][], briefs: [] as [string, MeetingRef][] };
  const directory = createFakeAgentDirectory((w.chats ?? []).map((chat) => fakeDirectoryEntry(chat)), w.chatsFail ? new Error("daemon gone") : undefined);
  const briefs = new Map((w.briefs ?? []).map(([meeting, kept]) => [meetingKey(meeting), kept]));
  const handler = createCalendarDayHandler(
    { settings, resolveFolder: () => ({ ok: true, folder: zaki }) },
    {
      now: () => new Date(w.now ?? NOW),
      timeZone: w.timeZone ?? "UTC",
      readStoredCalendar: async (folder, connector) => {
        asked.calendars.push([folder, connector]);
        w.whileReading?.("calendar");
        return w.calendars?.[connector] ?? { status: "no-file" };
      },
      isReading: (connector) => (w.reading ?? []).includes(connector),
      readStoredBrief: async (folder, meeting) => {
        asked.briefs.push([folder, meeting]);
        w.whileReading?.("brief");
        return briefs.get(meetingKey(meeting)) ?? { record: null, brief: null };
      },
      isPreparing: (meeting) => (w.preparing ?? []).some((one) => meetingKey(one) === meetingKey(meeting)),
      ...(w.fs === undefined ? {} : { connectorsFs: w.fs, tasks: { ...nodeTaskStoreDeps, fs: w.fs } }),
    },
  );
  return { asked, directory, ask: (input: unknown) => handler(input, { paseo: directory.paseo }) };
}
/** One day's answer, which must also pass the contract's own output schema. */
async function day(w: World, offset = 0): Promise<CalendarDay> {
  const answer = await world(w).ask({ offset });
  if (!answer.ok) throw new Error("refused: " + answer.reason);
  expect(calendarDayRpc.output.safeParse(answer).error).toBeUndefined();
  return answer;
}
const ids = (answer: CalendarDay) => answer.events.map((row) => row.event.id);

describe("CAL-5: the day's events", () => {
  it("lists the events of every switched-on connector in start order when they are stored out of order", async () => {
    const answer = await day({
      calendars: {
        outlook: stored("outlook", [event("late", { start: at("21", "15:00"), end: at("21", "16:00") }), event("early", { start: at("21", "08:00") })]),
        "google-calendar": stored("google-calendar", [event("middle", { connector: "google-calendar", start: at("21", "09:30") })]),
      },
    });
    expect(ids(answer)).toEqual(["early", "middle", "late"]);
  });

  it("orders events that start together by their key when they are stored either way round", async () => {
    const pair = [event("a"), event("b")];
    const answers = [await day({ calendars: { outlook: stored("outlook", pair) } }), await day({ calendars: { outlook: stored("outlook", [...pair].reverse()) } })];
    expect(answers.map(ids)).toEqual([["a", "b"], ["a", "b"]]);
  });

  it("lists the same meeting once per connector when two connectors hold it", async () => {
    const answer = await day({
      calendars: { outlook: stored("outlook", [event("m")]), "google-calendar": stored("google-calendar", [event("m", { connector: "google-calendar" })]) },
    });
    expect(answer.events.map((row) => row.meeting.connector)).toEqual(["google-calendar", "outlook"]);
  });

  it.each([
    ["Pacific/Auckland", "2026-12-21T12:00:00.000Z", "2026-12-22", ["next-utc-morning", "evening"], ["2026-12-21", "2026-12-22", "2026-12-23"]],
    ["America/Los_Angeles", "2026-12-21T03:00:00.000Z", "2026-12-20", ["before"], ["2026-12-20", "2026-12-21", "2026-12-22"]],
  ])("takes the date, the day's events, their link dates and the marked days from her local day when it is not the UTC day, in %s", async (timeZone, now, today, expected, meetingDays) => {
    const events = [
      event("before", { start: at("21", "01:00"), end: at("21", "02:00") }), // Auckland 14:00 on the 21st, Los Angeles 17:00 on the 20th
      event("next-utc-morning", { start: at("21", "20:00"), end: at("21", "21:00") }), // Auckland 09:00 on the 22nd, Los Angeles 12:00 on the 21st
      event("evening", { start: at("22", "05:00"), end: at("22", "06:00") }), // Auckland 18:00 on the 22nd, Los Angeles 21:00 on the 21st
      event("after", { start: at("22", "12:00"), end: at("22", "13:00") }), // Auckland 01:00 on the 23rd, Los Angeles 04:00 on the 22nd
    ];
    const answer = await day({ timeZone, now, calendars: { outlook: stored("outlook", events) } });
    expect([answer.today, answer.date, ids(answer), answer.meetingDays]).toEqual([today, today, expected, meetingDays]);
    expect(answer.events.map((row) => [row.meeting.date, row.toPrepare])).toEqual(expected.map(() => [today, true]));
  });

  it("puts an all-day event before a meeting at 00:30 when her zone is east of UTC", async () => {
    const events = [event("half-past-midnight", { start: at("20", "11:30"), end: at("20", "12:00") }), allDay("holiday", "2026-12-21", "2026-12-22")];
    const answer = await day({ timeZone: "Pacific/Auckland", now: at("20", "20:00"), calendars: { outlook: stored("outlook", events) } });
    expect(ids(answer)).toEqual(["holiday", "half-past-midnight"]);
  });

  it.each([[-7, "2026-12-14"], [0, "2026-12-21"], [14, "2027-01-04"]])("answers the day %i days from today as %s", async (offset, date) => {
    const events = ["2026-12-14", "2026-12-21", "2027-01-04"].map((start) => event("on-" + start, { start: start + "T09:00:00.000Z", end: start + "T10:00:00.000Z" }));
    const answer = await day({ calendars: { outlook: stored("outlook", events) } }, offset);
    expect([answer.today, answer.date, ids(answer)]).toEqual(["2026-12-21", date, ["on-" + date]]);
  });

  it.each([[{ offset: -8 }], [{ offset: 15 }], [{ offset: 1.5 }], [{ offset: "1" }], [{}], [{ offset: 0, date: "2026-12-21" }]])("refuses %j before anything is read", async (input) => {
    const subject = world({ calendars: { outlook: stored("outlook", [event("m")]) } });
    await expect(subject.ask(input)).rejects.toMatchObject({ name: "ZodError" });
    expect([subject.asked, subject.directory.calls]).toEqual([{ calendars: [], briefs: [] }, []]);
  });

  it("marks only the meetings to prepare, and still lists cancelled and declined ones", async () => {
    const events = [event("a-wanted"), event("b-cancelled", { cancelled: true }), event("c-declined", { myResponse: "declined" })];
    const answer = await day({ calendars: { outlook: stored("outlook", events) } });
    expect(answer.events.map((row) => [row.event.id, row.toPrepare])).toEqual([["a-wanted", true], ["b-cancelled", false], ["c-declined", false]]);
  });

  it.each([
    ["Pacific/Auckland", "2026-12-20T12:00:00.000Z", at("22", "12:00")], // today is the 21st; the meeting is at 01:00 on the 23rd
    ["America/Los_Angeles", "2026-12-20T12:00:00.000Z", at("22", "09:00")], // today is the 20th; the meeting is at 01:00 on the 22nd
  ])("does not mark a meeting to prepare when it starts two local days ahead, in %s", async (timeZone, now, start) => {
    const answer = await day({ timeZone, now, calendars: { outlook: stored("outlook", [event("m", { start, end: start })]) } }, 2);
    expect(answer.events.map((row) => row.toPrepare)).toEqual([false]);
  });

  it("marks the meetings to prepare from today, whichever day is asked for", async () => {
    const on = (date: string) => event("on-" + date, { start: date + "T09:00:00.000Z", end: date + "T10:00:00.000Z" });
    const calendars = { outlook: stored("outlook", ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23"].map(on)) };
    const marks = [];
    for (const offset of [-1, 0, 1, 2]) marks.push((await day({ calendars }, offset)).events.map((row) => row.toPrepare));
    expect(marks).toEqual([[false], [true], [true], [false]]);
  });

  it("marks the days of the range with a meeting, leaving out all-day and cancelled events and days outside the range", async () => {
    const on = (name: string, date: string, over: Over = {}) => event(name, { start: date + "T09:00:00.000Z", end: date + "T10:00:00.000Z", ...over });
    const events = [
      on("too-old", "2026-12-13"),
      on("first", "2026-12-14"),
      on("cancelled", "2026-12-16", { cancelled: true }),
      allDay("holiday", "2026-12-17", "2026-12-18"),
      event("over-midnight", { start: at("19", "23:00"), end: at("20", "01:00") }),
      on("last", "2027-01-04"),
      on("too-far", "2027-01-05"),
    ];
    const answer = await day({ calendars: { outlook: stored("outlook", events) } });
    expect(answer.meetingDays).toEqual(["2026-12-14", "2026-12-19", "2026-12-20", "2027-01-04"]);
  });
});

describe("CAL-5: the calendars behind the day", () => {
  it("answers a row per switched-on connector, with when it was read, how its last pull ended and whether it is being read", async () => {
    const answer = await day({
      calendars: { outlook: stored("outlook", [], { readAt: T2, lastPull: pull("failed") }), "google-calendar": stored("google-calendar", [], { readAt: T1, lastPull: pull("succeeded") }) },
      reading: ["outlook"],
    });
    expect([answer.calendars, answer.readAt, answer.reading]).toEqual([
      [
        { connector: "outlook", label: "Outlook", readAt: T2, reading: true, lastPull: "failed" },
        { connector: "google-calendar", label: "Google Calendar", readAt: T1, reading: false, lastPull: "succeeded" },
      ],
      T1,
      true,
    ]);
  });

  it("answers an empty day with nothing read when no calendar has been stored", async () => {
    const answer = await day({});
    expect([answer.events, answer.readAt, answer.reading, answer.calendars.map((row) => [row.readAt, row.lastPull])]).toEqual([[], null, false, [[null, null], [null, null]]]);
  });

  it("leaves out a switched-off connector, whose file is kept", async () => {
    await switchOn("claude_ai_Google_Calendar");
    const answer = await day({ calendars: { outlook: stored("outlook", [event("off")]), "google-calendar": stored("google-calendar", [event("on", { connector: "google-calendar" })]) } });
    expect([ids(answer), answer.calendars.map((row) => row.connector)]).toEqual([["on"], ["google-calendar"]]);
  });

  it("shows no event of a connector whose last pull found no calendar, and still lists its row", async () => {
    const answer = await day({
      calendars: { outlook: stored("outlook", [event("old")], { lastPull: pull("no_calendar") }), "google-calendar": stored("google-calendar", [event("on", { connector: "google-calendar" })]) },
    });
    expect([ids(answer), answer.meetingDays, answer.calendars.map((row) => row.lastPull)]).toEqual([["on"], ["2026-12-21"], ["no_calendar", null]]);
  });

  it("keeps the last good events of a connector whose last pull failed", async () => {
    expect(ids(await day({ calendars: { outlook: stored("outlook", [event("kept")], { lastPull: pull("failed") }) } }))).toEqual(["kept"]);
  });
});

describe("MTG-5: how fresh a brief is", () => {
  const NEW = brief("The new one.");
  it.each<[string, KeptBrief, boolean, ReturnType<typeof briefStateOf>]>([
    ["none when nothing is stored", { record: null, brief: null }, false, { state: "none" }],
    ["none when the brief is there and its record is not", { record: null, brief: NEW }, false, { state: "none" }],
    ["none when the brief cannot be read", { record: record(T1, null), brief: null }, false, { state: "none" }],
    ["ready with the time it was prepared", { record: record(T1, null), brief: NEW }, false, { state: "ready", preparedAt: T1, brief: NEW }],
    ["failed with the brief from before", { record: record(T1, T2), brief: NEW }, false, { state: "failed", failedAt: T2, last: { preparedAt: T1, brief: NEW } }],
    ["failed with no brief when there never was one", { record: record(null, T2), brief: null }, false, { state: "failed", failedAt: T2, last: null }],
    ["failed with no brief when the one from before cannot be read", { record: record(T1, T2), brief: null }, false, { state: "failed", failedAt: T2, last: null }],
    ["preparing with no brief yet", { record: null, brief: null }, true, { state: "preparing", last: null }],
    ["preparing with the brief kept meanwhile", { record: record(T1, null), brief: NEW }, true, { state: "preparing", last: { preparedAt: T1, brief: NEW } }],
    ["preparing again after a failure", { record: record(T1, T2), brief: NEW }, true, { state: "preparing", last: { preparedAt: T1, brief: NEW } }],
  ])("briefStateOf is %s", (_name, kept, preparing, expected) => {
    expect(briefStateOf(kept, preparing)).toEqual(expected);
  });

  it("gives each event its own brief and its own running prep", async () => {
    const answer = await day({
      calendars: { outlook: stored("outlook", [event("a"), event("b"), event("c")]) },
      briefs: [
        [ref("a"), { record: record(T1, null, ref("a")), brief: brief("About a.") }],
        [ref("b"), { record: record(T2, null, ref("b")), brief: brief("About b.") }],
      ],
      preparing: [ref("b")],
    });
    expect(answer.events.map((row) => row.brief)).toEqual([
      { state: "ready", preparedAt: T1, brief: brief("About a.") },
      { state: "preparing", last: { preparedAt: T2, brief: brief("About b.") } },
      { state: "none" },
    ]);
  });
});

describe("a run that ends while the day is being read", () => {
  it("still shows a pull as reading when it ends while its calendar is read", async () => {
    const reading = ["outlook"];
    const answer = await day({ calendars: { outlook: stored("outlook", []) }, reading, whileReading: () => reading.splice(0) });
    expect([answer.reading, reading]).toEqual([true, []]);
  });

  it("still shows a prep as preparing when it ends while its brief is read", async () => {
    const preparing = [ref("m")];
    const answer = await day({ calendars: { outlook: stored("outlook", [event("m")]) }, preparing, whileReading: (what) => what === "brief" && preparing.splice(0) });
    expect([answer.events[0].brief.state, preparing]).toEqual(["preparing", []]);
  });

  it("still shows a prep as preparing when it ends while the tasks are read", async () => {
    const preparing = [ref("m")];
    const fs: StoreFs = {
      ...nodeStoreFs,
      readdir: async (dir) => {
        if (path.basename(dir) === "tasks") preparing.splice(0);
        return nodeStoreFs.readdir(dir);
      },
    };
    const answer = await day({ calendars: { outlook: stored("outlook", [event("m")]) }, preparing, fs });
    expect([answer.events[0].brief.state, preparing]).toEqual(["preparing", []]);
  });
});

describe("TSK-16: the tasks linked to a meeting", () => {
  const calendars = { outlook: stored("outlook", [event("m"), event("n", { start: at("21", "11:00"), end: at("21", "12:00") })]) };
  const rows = (answer: CalendarDay) => answer.events.map((row) => row.tasks.map((one) => one.taskId));

  it("lists a task under its own meeting only, by connector, event id and occurrence", async () => {
    await saveTasks(
      task(1, link("m")),
      task(2, link("n")),
      task(3, link("m", { connector: "google-calendar" })),
      task(4, link("m", { occurrence: "2026-12-21" })),
      task(5, link("M")),
      task(6, undefined),
    );
    expect(rows(await day({ calendars }))).toEqual([[id(1)], [id(2)]]);
  });

  it("tells one occurrence of a recurring meeting from another", async () => {
    const weekly = [event("w", { occurrence: "2026-12-21" }), event("w", { occurrence: "2026-12-22", start: at("22", "09:00"), end: at("22", "10:00") })];
    await saveTasks(task(1, link("w", { occurrence: "2026-12-21" })), task(2, link("w", { occurrence: "2026-12-22" })));
    const answers = [await day({ calendars: { outlook: stored("outlook", weekly) } }), await day({ calendars: { outlook: stored("outlook", weekly) } }, 1)];
    expect(answers.map(rows)).toEqual([[[id(1)]], [[id(2)]]]);
  });

  it("finds a past meeting's tasks, and one whose link holds the meeting's old date and title", async () => {
    const past = event("p", { start: at("16", "09:00"), end: at("16", "10:00") });
    await saveTasks(task(1, link("p", { date: "2026-12-16" })), task(2, link("p", { date: "2026-12-11", title: "Its old name" })));
    const answer = await day({ calendars: { outlook: stored("outlook", [past]) } }, -5);
    expect([rows(answer), answer.events[0].meeting]).toEqual([[[id(1), id(2)]], link("p", { date: "2026-12-16" })]);
  });

  it("lists every status, a suggestion and a dismissed task included", async () => {
    await saveTasks(
      task(1, link("m"), { status: "triage" }),
      task(2, link("m")),
      task(3, link("m"), { status: "in_progress" }),
      task(4, link("m"), { status: "done" }),
      task(5, link("m"), { status: "rejected", rejectReason: "not_mine" }),
    );
    expect((await day({ calendars })).events[0].tasks).toEqual([
      { taskId: id(1), title: "Task 1", status: "triage", agentId: null },
      { taskId: id(2), title: "Task 2", status: "todo", agentId: null },
      { taskId: id(3), title: "Task 3", status: "in_progress", agentId: null },
      { taskId: id(4), title: "Task 4", status: "done", agentId: null },
      { taskId: id(5), title: "Task 5", status: "rejected", agentId: null },
    ]);
  });

  it("gives a task its chat only when the task and the chat name each other", async () => {
    await saveTasks(
      task(1, link("m"), { status: "in_progress", session: "agent-1" }),
      task(2, link("m"), { status: "in_progress", session: "agent-2" }),
      task(3, link("m"), { status: "in_progress", session: "agent-gone" }),
      task(4, link("m"), { status: "done", session: "agent-4" }),
      task(5, link("m")),
    );
    const chats = [
      { id: "agent-1", metadata: { "zaki-task": id(1) } },
      { id: "agent-2", metadata: { "zaki-task": id(9) } },
      { id: "agent-4", metadata: { "zaki-task": id(4) }, status: "idle" as const },
      { id: "agent-5", metadata: { "zaki-task": id(5) } },
    ];
    expect((await day({ calendars, chats })).events[0].tasks.map((one) => one.agentId)).toEqual(["agent-1", null, null, "agent-4", null]);
  });

  it("leaves out a task file that cannot be read and keeps the ones that can", async () => {
    await saveTasks(task(1, link("m")));
    await writeFile(path.join(zaki, "tasks", id(2) + ".md"), "not a task");
    expect(rows(await day({ calendars }))[0]).toEqual([id(1)]);
  });
});

describe("calendar.day: refusals and what is read", () => {
  const calendars = { outlook: stored("outlook", [event("m")]) };
  const refusal = (reason: keyof typeof CALENDAR_REFUSALS) => ({ ok: false, reason, message: CALENDAR_REFUSALS[reason] });

  it("refuses with settings-invalid when the settings cannot be used", async () => {
    expect(await world({ calendars, settingsInvalid: true }).ask({ offset: 0 })).toEqual(refusal("settings-invalid"));
  });

  it("refuses with connectors-unreadable when the connectors file cannot be read", async () => {
    await writeFile(path.join(zaki, "state", "connectors.json"), "{ not json");
    expect(await world({ calendars }).ask({ offset: 0 })).toEqual(refusal("connectors-unreadable"));
  });

  it("refuses with calendar-unreadable, and no part of the day, when one of two calendars cannot be read", async () => {
    expect(await world({ calendars: { ...calendars, "google-calendar": { status: "unreadable" } } }).ask({ offset: 0 })).toEqual(refusal("calendar-unreadable"));
  });

  it("refuses with tasks-unreadable when the tasks folder is missing", async () => {
    await rm(path.join(zaki, "tasks"), { recursive: true });
    expect(await world({ calendars }).ask({ offset: 0 })).toEqual(refusal("tasks-unreadable"));
  });

  it("refuses with sessions-unavailable when a linked task names a chat and Paseo's list fails", async () => {
    await saveTasks(task(1, link("m"), { status: "in_progress", session: "agent-1" }));
    expect(await world({ calendars, chatsFail: true }).ask({ offset: 0 })).toEqual(refusal("sessions-unavailable"));
  });

  it("asks for the briefs of the asked day alone, in the Zaki folder", async () => {
    const subject = world({ calendars: { outlook: stored("outlook", [event("m"), event("tomorrow", { start: at("22", "09:00"), end: at("22", "10:00") })]) } });
    await subject.ask({ offset: 0 });
    expect(subject.asked).toEqual({ calendars: [[zaki, "outlook"], [zaki, "google-calendar"]], briefs: [[zaki, ref("m")]] });
  });

  it("does not list Paseo's chats when no task of the day names one", async () => {
    await saveTasks(task(1, link("m")), task(2, link("elsewhere"), { status: "in_progress", session: "agent-2" }));
    const subject = world({ calendars, chatsFail: true });
    expect([(await subject.ask({ offset: 0 })).ok, subject.directory.calls]).toEqual([true, []]);
  });

  it("does not read the tasks when the day has no event", async () => {
    await rm(path.join(zaki, "tasks"), { recursive: true });
    expect((await world({ calendars }).ask({ offset: 1 })).ok).toBe(true);
  });

  it.each([["a", true], ["no", false]])("writes nothing in a folder with %s connectors file", async (_name, hasFile) => {
    await saveTasks(task(1, link("m"), { status: "in_progress", session: "agent-1" }));
    // Set up's record: with it, the seeding reader of connectors/store.ts would write a missing connectors file.
    await writeFile(path.join(zaki, "state", "templates.json"), "{}");
    if (!hasFile) await rm(path.join(zaki, "state", "connectors.json"));
    const writes: string[] = [];
    const spy = (name: string) => async () => {
      writes.push(name);
      throw new Error("the day read wrote: " + name);
    };
    const fs: StoreFs = { ...nodeStoreFs, mkdir: spy("mkdir"), writeFile: spy("writeFile"), unlink: spy("unlink"), rename: spy("rename"), appendFile: spy("appendFile") };
    const contents = async () => {
      const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
      return Promise.all(files.sort().map(async (file) => [file, await readFile(file, "utf8")]));
    };
    const before = await contents();
    const answer = await world({ calendars, fs, chats: [{ id: "agent-1", metadata: { "zaki-task": id(1) } }] }).ask({ offset: 0 });
    expect([answer.ok && answer.events.length, writes, await contents()]).toEqual([hasFile ? 1 : 0, [], before]);
  });
});
