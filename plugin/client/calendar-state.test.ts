// BT-6c/T-0297 (UI-29): when the calendar asks again and which answer it shows, on a fake clock.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CALENDAR_REFUSALS, type CalendarDayOutput, type CalendarRefreshOutput, calendarRefreshRpc } from "../shared/calendar";
import { at, day, kept, NONE, READY, row, TODAY, today, tool } from "./calendar.fixture";
import { type CalendarState, createCalendarReader, inRange, pollDelay, refreshLines } from "./calendar-state";
import { UNREACHABLE_LINE } from "./failure-lines";

/** Requests answered by hand, in any order. */
function bench() {
  const asked: { offset: number; answer: (value: CalendarDayOutput) => void; fail: () => void }[] = [];
  const refreshes: { answer: (value: CalendarRefreshOutput) => void; fail: () => void }[] = [];
  const shown: CalendarState[] = [];
  const reader = createCalendarReader(
    {
      day: (offset) => new Promise((resolve, reject) => asked.push({ offset, answer: resolve, fail: () => reject(new Error("socket /Users/x")) })),
      refresh: () => new Promise((resolve, reject) => refreshes.push({ answer: resolve, fail: () => reject(new Error("socket /Users/x")) })),
    },
    (state) => shown.push(state),
  );
  return { asked, refreshes, shown, reader, last: () => shown[shown.length - 1], settle: () => vi.advanceTimersByTimeAsync(0) };
}
const TOMORROW = "2026-12-22";
const READING = day({ calendars: [tool("Outlook", { reading: true })] });
const STARTED = { ok: true, pulls: [{ connector: "outlook", outcome: "started" }] } as CalendarRefreshOutput;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("pollDelay", () => {
  it("pollDelay is 3 s while a calendar is read or a brief is prepared, else 60 s", () => {
    const preparing = row(today("09:00", "10:00"), { state: "preparing", last: kept(at(TODAY, "07:05")) });
    const quiet = [READY, NONE, { state: "failed", failedAt: at(TODAY, "10:00"), last: null } as const].map((brief) => row(today("09:00", "10:00"), brief));
    expect([pollDelay(READING), pollDelay(day({ events: [quiet[0], preparing] })), pollDelay(day({ events: quiet })), pollDelay(null)]).toEqual([3000, 3000, 60000, 60000]);
  });
});

describe("createCalendarReader", () => {
  it("the reader asks again 60 s after a quiet answer and 3 s after a busy one", async () => {
    const b = bench();
    b.reader.read();
    b.asked[0].answer(day());
    await b.settle();
    await vi.advanceTimersByTimeAsync(59_999);
    const before = b.asked.length;
    await vi.advanceTimersByTimeAsync(1);
    const after = b.asked.length;
    b.asked[1].answer(READING);
    await vi.advanceTimersByTimeAsync(2_999);
    const beforeBusy = b.asked.length;
    await vi.advanceTimersByTimeAsync(1);
    expect([before, after, beforeBusy, b.asked.length]).toEqual([1, 2, 2, 3]);
  });

  it("a failed look keeps the pace of the last good answer", async () => {
    const b = bench();
    b.reader.read();
    b.asked[0].answer(READING);
    await b.settle();
    b.reader.read();
    b.asked[1].fail();
    await b.settle();
    await vi.advanceTimersByTimeAsync(3_000);
    expect([b.last().day, b.asked.length]).toEqual([null, 3]);
  });

  it("the reader starts no request by the clock while one is out", async () => {
    const b = bench();
    b.reader.read();
    await vi.advanceTimersByTimeAsync(600_000);
    expect([b.asked.length, vi.getTimerCount()]).toEqual([1, 0]);
  });

  it("the reader keeps one timer when it is asked to read many times", async () => {
    const b = bench();
    b.reader.read();
    b.asked[0].answer(day());
    await b.settle();
    b.reader.read();
    b.reader.read();
    const waiting = vi.getTimerCount();
    b.asked[1].answer(day());
    b.asked[2].answer(day());
    await b.settle();
    expect([waiting, vi.getTimerCount()]).toEqual([0, 1]);
  });

  it("a late answer for another day is dropped when she has moved on", async () => {
    const b = bench();
    b.reader.read();
    b.reader.move(1);
    b.asked[0].answer(day({ events: [row(today("09:00", "10:00"))] }));
    await b.settle();
    const afterLate = b.last();
    b.asked[1].answer(day({ date: TOMORROW }));
    await b.settle();
    expect([b.asked.map((one) => one.offset), afterLate.day, b.last().day?.date]).toEqual([[0, 1], null, TOMORROW]);
  });

  it("the older of two answers for one day is dropped when it arrives last", async () => {
    const b = bench();
    b.reader.read();
    b.reader.read();
    b.asked[1].answer(READING);
    await b.settle();
    b.asked[0].answer(day());
    await b.settle();
    expect(b.last().day?.reading).toBe(true);
  });

  it("moving clears the meetings at once and keeps today and the week's dots", async () => {
    const b = bench();
    b.reader.read();
    b.asked[0].answer(day({ meetingDays: [TODAY] }));
    await b.settle();
    b.reader.move(3);
    expect([b.last().offset, b.last().day, b.last().today, b.last().meetingDays]).toEqual([3, null, TODAY, [TODAY]]);
  });

  it("the reader never asks for a day outside -7 to 14", () => {
    const b = bench();
    for (const offset of [-8, 15, -7, 14]) b.reader.move(offset);
    expect([b.asked.map((one) => one.offset), [-8, -7, 14, 15].map(inRange)]).toEqual([[-7, 14], [false, true, true, false]]);
  });

  it("a refusal shows its own message and an unreachable plugin the fixed sentence, with no earlier day left", async () => {
    const b = bench();
    b.reader.read();
    b.asked[0].answer(day());
    await b.settle();
    b.reader.read();
    b.asked[1].answer({ ok: false, reason: "calendar-unreadable", message: CALENDAR_REFUSALS["calendar-unreadable"] });
    await b.settle();
    const refused = b.last();
    b.reader.read();
    b.asked[2].answer(day());
    await b.settle();
    b.reader.read();
    b.asked[3].fail();
    await b.settle();
    expect([refused.line, refused.day, b.last().day, b.last().line, vi.getTimerCount()]).toEqual([CALENDAR_REFUSALS["calendar-unreadable"], null, null, UNREACHABLE_LINE, 1]);
  });

  it("a good answer clears an earlier refusal", async () => {
    const b = bench();
    b.reader.read();
    b.asked[0].fail();
    await b.settle();
    b.reader.read();
    b.asked[1].answer(day());
    await b.settle();
    expect([b.last().line, b.last().day?.date]).toEqual([null, TODAY]);
  });

  it("Refresh is asked for once until it answers, then the day is read at once", async () => {
    const b = bench();
    b.reader.refresh();
    b.reader.refresh();
    const during = [b.refreshes.length, b.last().refreshing, b.asked.length];
    b.refreshes[0].answer(STARTED);
    await b.settle();
    expect([during, b.last().refreshing, b.asked.length]).toEqual([[1, true, 0], false, 1]);
  });

  it.each([
    ["3 s after a Refresh that started a pull", STARTED, 3_000],
    ["60 s after a Refresh every calendar refused", calendarRefreshRpc.output.parse({ ok: true, pulls: [{ connector: "outlook", outcome: "refused", message: "Outlook waits for your answer." }] }), 60_000],
  ])("a failed look is followed by another %s", async (_arm, answer, wait) => {
    const b = bench();
    b.reader.refresh();
    b.refreshes[0].answer(answer);
    await b.settle();
    b.asked[0].fail();
    await b.settle();
    await vi.advanceTimersByTimeAsync(wait - 1);
    const before = b.asked.length;
    await vi.advanceTimersByTimeAsync(1);
    expect([before, b.asked.length]).toEqual([1, 2]);
  });

  it("a Refresh that cannot reach Zaki says so, still reads the day, and the next press clears it", async () => {
    const b = bench();
    b.reader.refresh();
    b.refreshes[0].fail();
    await b.settle();
    const failed = [b.last().refreshLines, b.asked.length];
    b.reader.refresh();
    expect([failed, b.last().refreshLines]).toEqual([[[UNREACHABLE_LINE], 1], []]);
  });

  it("nothing is shown, asked or timed once the reader is disposed", async () => {
    const b = bench();
    b.reader.read();
    b.asked[0].answer(day());
    await b.settle();
    b.reader.read();
    b.reader.refresh();
    const shown = b.shown.length;
    b.reader.dispose();
    b.asked[1].answer(day());
    b.refreshes[0].answer(STARTED);
    await b.settle();
    const armed = vi.getTimerCount();
    await vi.advanceTimersByTimeAsync(600_000);
    b.reader.refresh();
    b.reader.move(1);
    expect([b.shown.length - shown, b.asked.length, b.refreshes.length, armed, vi.getTimerCount()]).toEqual([0, 2, 1, 0, 0]);
  });

  it("dispose stops the waiting timer", async () => {
    const b = bench();
    b.reader.read();
    b.asked[0].answer(day());
    await b.settle();
    const armed = vi.getTimerCount();
    b.reader.dispose();
    expect([armed, vi.getTimerCount()]).toEqual([1, 0]);
  });
});

describe("refreshLines", () => {
  it("refreshLines gives each refusal exactly as sent, once, and nothing for started or joined pulls", () => {
    const pulls = [
      { connector: "outlook", outcome: "refused", message: "Outlook waits for your answer." },
      { connector: "teams", outcome: "joined" },
      { connector: "gmail", outcome: "refused", message: "Outlook waits for your answer." },
      { connector: "notion", outcome: "started" },
    ];
    const parse = (answer: object) => calendarRefreshRpc.output.parse(answer);
    expect([
      refreshLines(parse({ ok: true, pulls })),
      refreshLines(STARTED),
      refreshLines(parse({ ok: false, reason: "no-connectors", message: CALENDAR_REFUSALS["no-connectors"] })),
      refreshLines(parse({ ok: false, reason: "credentials-set", message: "ANTHROPIC_API_KEY is set." })),
    ]).toEqual([["Outlook waits for your answer."], [], [CALENDAR_REFUSALS["no-connectors"]], ["ANTHROPIC_API_KEY is set."]]);
  });
});
