// BT-6c/T-0297 (UI-29, MTG-5): every word Today's calendar shows.
import { describe, expect, it } from "vitest";
import { type BriefState, CALENDAR_REFUSALS } from "../shared/calendar";
import { allDay, at, BRIEF, day, kept, LENA, ME, meeting, NONE, NOW, person, PLUS_TWO, READY, row, TODAY, today, TOM, tool } from "./calendar.fixture";
import { attendeeSummary, blockView, CALENDAR_WORDS, countLine, dayTitle, freshness, INVITED_SHOWN, invitedLines, keptBrief, meetingTitle, panelBody, panelHead, timeWords, weekStrip } from "./calendar-labels";

const EARLIER = kept(at(TODAY, "07:05"));
const FAILED_AT = at(TODAY, "10:00");
const PREPARING: BriefState = { state: "preparing", last: null };
const PREPARING_AGAIN: BriefState = { state: "preparing", last: EARLIER };
const FAILED: BriefState = { state: "failed", failedAt: FAILED_AT, last: null };
const FAILED_AGAIN: BriefState = { state: "failed", failedAt: FAILED_AT, last: EARLIER };
const LATER = today("14:00", "15:00");

describe("the day", () => {
  it("dayTitle says Today, Tomorrow or the day alone", () => {
    expect(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-20", "2027-01-01"].map((date) => dayTitle(date, TODAY))).toEqual(["Today, Mon 21 Dec", "Tomorrow, Tue 22 Dec", "Wed 23 Dec", "Sun 20 Dec", "Fri 1 Jan"]);
  });

  it("weekStrip runs Monday to Sunday across a year's end, with dots and days outside the range off", () => {
    const strip = weekStrip("2027-01-03", TODAY, ["2026-12-31", "2027-01-05"]);
    expect([strip.map((one) => one.letter + one.number), strip.map((one) => one.offset), strip.map((one) => one.dot), strip.map((one) => one.selected), weekStrip("2027-01-04", TODAY, []).map((one) => one.off), strip[3].label, strip[4].label]).toEqual([
      ["M28", "T29", "W30", "T31", "F1", "S2", "S3"],
      [7, 8, 9, 10, 11, 12, 13],
      [false, false, false, true, false, false, false],
      [false, false, false, false, false, false, true],
      [false, true, true, true, true, true, true],
      "Thu 31 Dec, has meetings",
      "Fri 1 Jan",
    ]);
  });

  it("weekStrip marks today and turns off the days before -7", () => {
    const strip = weekStrip("2026-12-14", TODAY, []);
    expect([strip.map((one) => one.off), weekStrip("2026-12-13", TODAY, []).map((one) => one.off), weekStrip(TODAY, TODAY, []).map((one) => one.today), weekStrip(TODAY, TODAY, [TODAY]).map((one) => one.label).slice(0, 2)]).toEqual([
      Array(7).fill(false),
      Array(7).fill(true),
      [true, false, false, false, false, false, false],
      ["Mon 21 Dec, today, has meetings", "Tue 22 Dec"],
    ]);
  });

  it("panelHead turns the day buttons off at -7 and 14 and offers the way back only away from today", () => {
    const head = (offset: number) => panelHead({ offset, day: null, today: TODAY, meetingDays: [] });
    expect([-7, -6, 0, 13, 14].map((offset) => [head(offset).title, head(offset).previousOff, head(offset).nextOff, head(offset).away])).toEqual([
      ["Mon 14 Dec", true, false, true],
      ["Tue 15 Dec", false, false, true],
      ["Today, Mon 21 Dec", false, false, false],
      ["Sun 3 Jan", false, false, true],
      ["Mon 4 Jan", false, true, true],
    ]);
  });

  it("panelHead takes the day from the answer, and offers no day before the server said what today is", () => {
    const answered = panelHead({ offset: 1, day: day({ date: "2026-12-22" }), today: TODAY, meetingDays: ["2026-12-22"] });
    expect([answered.title, answered.strip[1].dot, panelHead({ offset: 0, day: null, today: null, meetingDays: [] })]).toEqual(["Tomorrow, Tue 22 Dec", true, { title: "Today", strip: [], previousOff: true, nextOff: true, away: false }]);
  });
});

describe("the read", () => {
  const body = (calendars: ReturnType<typeof tool>[]) => panelBody(day({ calendars: calendars as never }), NOW, PLUS_TWO);
  const never = { readAt: null, lastPull: null };

  it("panelBody says when the calendar was read, or that it is being read with the earlier meetings kept", () => {
    expect([body([tool("Outlook")]), body([tool("Outlook", { reading: true })]).read, body([tool("Outlook", { reading: true })]).grid]).toEqual([
      { message: null, notes: [], grid: true, read: "Read 12 min ago", count: "No meetings" },
      "Reading your calendar…",
      true,
    ]);
  });

  it.each([
    ["never read", [tool("Outlook", never)], "Your calendar has not been read yet. Press Refresh to read it.", []],
    ["reading for the first time", [tool("Outlook", { ...never, reading: true })], "Reading your calendar…", []],
    ["no calendar anywhere", [tool("Notion", { readAt: null, lastPull: "no_calendar" })], "None of your tools has a calendar. Press Refresh to look again.", []],
    ["no tool switched on", [], CALENDAR_REFUSALS["no-connectors"], []],
    ["one without a calendar and one never read", [tool("Notion", { readAt: null, lastPull: "no_calendar" }), tool("Outlook", never)], "Your calendar has not been read yet. Press Refresh to read it.", []],
    ["the first read failed", [tool("Outlook", { readAt: null, lastPull: "failed" })], null, ["Zaki could not read Outlook. Press Refresh to try again."]],
  ])("panelBody shows no grid and says why when it is %s", (_arm, calendars, message, notes) => {
    expect(body(calendars as never)).toEqual({ message, notes, grid: false, read: null, count: null });
  });

  it("panelBody names each tool whose calendar is old or missing beside the ones it has", () => {
    const calendars = [tool("Outlook", { lastPull: "failed" }), tool("Gmail", never), tool("Notion", { readAt: null, lastPull: "no_calendar" }), tool("Teams"), tool("Slack", { lastPull: "failed", reading: true })];
    expect(body(calendars)).toMatchObject({ grid: true, message: null, notes: ["Zaki could not read Outlook the last time, so its meetings may be out of date.", "Gmail has not been read yet."] });
  });

  it("countLine counts kept briefs among the meetings listed, without all-day and cancelled ones", () => {
    const rows = [row(LATER, READY), row(LATER, FAILED_AGAIN), row(LATER, PREPARING_AGAIN), row(LATER, FAILED), row(LATER), row(allDay(TODAY, "2026-12-22"), READY), row(today("16:00", "17:00", { cancelled: true }), READY)];
    expect([countLine(rows), countLine(rows.slice(5)), countLine([])]).toEqual(["3 of 5 with a brief", "No meetings", "No meetings"]);
  });
});

describe("a meeting", () => {
  // [arm, brief, block's word, look, dot, card's freshness]
  const STATES: [string, BriefState, string, string, boolean, string][] = [
    ["no brief", NONE, "No brief", "plain", false, "Not prepared yet"],
    ["first prep running", PREPARING, "Preparing…", "preparing", false, "Preparing the brief now"],
    ["prep running over a brief", PREPARING_AGAIN, "Preparing…", "preparing", false, "Brief from 07:05; a new one is being prepared"],
    ["ready", READY, "Brief ready", "ready", false, "Prepared 10:05"],
    ["failed over a brief", FAILED_AGAIN, "Update failed", "ready", true, "Brief from 07:05; the last update failed"],
    ["failed without a brief", FAILED, "No brief", "plain", true, "Zaki could not prepare a brief"],
  ];

  it.each(STATES)("blockView and freshness say it in words when it is %s", (_arm, brief, word, look, dot, fresh) => {
    const one = row(LATER, brief);
    expect([blockView(one, TODAY, NOW, PLUS_TWO), freshness(one, NOW, PLUS_TWO)]).toEqual([
      { title: "Budget check-in", word, time: "14:00", look, dot, struck: false, off: null, label: "Budget check-in, 14:00–15:00, " + fresh },
      fresh,
    ]);
  });

  it("a meeting without a title is called No title on its block, in its label and on its card", () => {
    const untitled = row(today("14:00", "15:00", { title: "" }));
    const view = blockView(untitled, TODAY, NOW, PLUS_TWO);
    expect([view.title, view.label, meetingTitle(untitled.event), meetingTitle(LATER)]).toEqual(["No title", "No title, 14:00–15:00, Not prepared yet", "No title", "Budget check-in"]);
  });

  it("the states above are every state the contract has", () => {
    expect([...new Set(STATES.map(([, brief]) => brief.state))].sort()).toEqual(["failed", "none", "preparing", "ready"]);
  });

  it("freshness says yet only for a meeting to prepare that has not ended", () => {
    const over = row(today("09:00", "11:15"));
    expect([freshness(over, NOW, PLUS_TWO), freshness(row(LATER, NONE, { toPrepare: false }), NOW, PLUS_TWO), freshness(row(allDay(TODAY, "2026-12-22"), NONE), NOW, PLUS_TWO), freshness(row(today("11:00", "11:16")), NOW, PLUS_TWO)]).toEqual(["Not prepared", "Not prepared", "Not prepared", "Not prepared yet"]);
  });

  it("freshness names the day of a brief from another day, on her clock", () => {
    // 23:30 UTC on the 17th is 01:30 on the 18th for her.
    expect(freshness(row(LATER, { state: "ready", ...kept("2026-12-17T23:30:00.000Z") }), NOW, PLUS_TWO)).toBe("Prepared 18 Dec at 01:30");
  });

  it("blockView shows a cancelled and a declined meeting plain with the word, whatever its brief", () => {
    const views = [today("14:00", "15:00", { cancelled: true }), today("14:00", "15:00", { myResponse: "declined" }), today("14:00", "15:00", { attendees: [{ ...ME, response: "declined" }, TOM] }), today("14:00", "15:00", { attendees: [ME, { ...TOM, response: "declined" }] })].map((event) => blockView(row(event, FAILED_AGAIN), TODAY, NOW, PLUS_TWO));
    expect(views.map((view) => [view.word, view.look, view.dot, view.struck, view.off])).toEqual([
      ["Cancelled", "plain", false, true, "Cancelled"],
      ["You declined", "plain", false, false, "You declined"],
      ["You declined", "plain", false, false, "You declined"],
      ["Update failed", "ready", true, false, null],
    ]);
  });

  it("blockView gives no start time on the second day of a meeting across midnight, nor for an all-day event", () => {
    const night = row(meeting(at(TODAY, "23:00"), at("2026-12-22", "01:00")));
    expect([blockView(night, TODAY, NOW, PLUS_TWO).time, blockView(night, "2026-12-22", NOW, PLUS_TWO).time, blockView(row(allDay(TODAY, "2026-12-22")), TODAY, NOW, PLUS_TWO).time]).toEqual(["23:00", null, null]);
  });

  it("timeWords gives the times, the days across midnight, and an all-day event's days", () => {
    const events = [LATER, today("09:00", "09:00"), meeting(at(TODAY, "23:00"), at("2026-12-22", "01:00")), allDay(TODAY, "2026-12-22"), allDay(TODAY, "2026-12-24")];
    expect(events.map((event) => timeWords(event, PLUS_TWO))).toEqual(["14:00–15:00", "09:00", "Mon 21 Dec 23:00 to Tue 22 Dec 01:00", "All day", "All day, Mon 21 Dec to Wed 23 Dec"]);
  });

  it("attendeeSummary names people and counts the rest, the ones left out included", () => {
    const nameless = person(null, "sam@example.com");
    const cases: [object[], number][] = [[[ME], 0], [[], 0], [[ME, TOM], 0], [[ME, TOM, LENA], 0], [[ME, TOM, LENA, nameless], 1], [[ME, TOM], 1], [[ME], 3], [[TOM], 0], [[TOM, LENA], 0], [[ME, nameless], 0]];
    expect(cases.map(([attendees, attendeesLeftOut]) => attendeeSummary(today("14:00", "15:00", { attendees, attendeesLeftOut })))).toEqual([
      "Only you",
      "Only you",
      "You and Tom Becker",
      "You, Tom Becker and Lena Ortiz",
      "You, Tom Becker and 3 others",
      "You, Tom Becker and 1 other",
      "You and 3 others",
      "Tom Becker",
      "Tom Becker and Lena Ortiz",
      "You and sam@example.com",
    ]);
  });

  it("invitedLines lists the others, who declined, and how many more", () => {
    const many = Array.from({ length: INVITED_SHOWN + 2 }, (_, i) => person("Guest " + i, null));
    expect([invitedLines(today("14:00", "15:00", { attendees: [ME, TOM, { ...LENA, response: "declined" }] })), invitedLines(today("14:00", "15:00", { attendees: [ME, ...many], attendeesLeftOut: 3 })).slice(-2)]).toEqual([
      ["Tom Becker", "Lena Ortiz (declined)"],
      ["Guest 19", "and 5 more"],
    ]);
  });

  it("keptBrief is the finished brief or the one kept, and null without one", () => {
    expect([NONE, READY, PREPARING, PREPARING_AGAIN, FAILED, FAILED_AGAIN].map((brief) => keptBrief(brief)?.brief ?? null)).toEqual([null, BRIEF, null, BRIEF, null, BRIEF]);
  });
});

describe("the fixed words", () => {
  it("CALENDAR_WORDS is typed out", () => {
    expect(CALENDAR_WORDS).toEqual({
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
    });
  });
});
