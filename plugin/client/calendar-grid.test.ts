// BT-6c/T-0297 (UI-29): where meetings sit in the hour grid. The zone is passed in, so no test reads the machine's.
import { describe, expect, it } from "vitest";
import { at, allDay, meeting, NOW, PLUS_TWO, row, today, TODAY } from "./calendar.fixture";
import { clock, dayGrid, nowTop } from "./calendar-grid";

const grid = (...events: ReturnType<typeof today>[]) => dayGrid(events.map((event) => row(event)), TODAY, PLUS_TWO);
const lanes = (...times: [string, string][]) => grid(...times.map(([from, to]) => today(from, to))).blocks.map((block) => [block.lane, block.lanes]);
const boxes = (g: ReturnType<typeof dayGrid>) => g.blocks.map((block) => [block.top, block.height]);

describe("dayGrid", () => {
  it("dayGrid places a block by its start and sizes it by its length on her wall clock when the zone is ahead of UTC", () => {
    // 52 px an hour from 08:00, one px of air above and below: 09:30 is 78 px down, 90 minutes are 78 px.
    expect(boxes(grid(today("09:30", "11:00")))).toEqual([[79, 76]]);
  });

  it("dayGrid shows 08:00 to 18:00 with nine hour labels when no meeting needs more", () => {
    const g = grid(today("08:00", "18:00"));
    expect([g.from, g.to, g.height, g.hours[0], g.hours[8], g.hours.length]).toEqual([8, 18, 520, { label: "09:00", top: 52 }, { label: "17:00", top: 468 }, 9]);
  });

  it("dayGrid widens to whole hours when a meeting starts before 08:00 or ends after 18:00", () => {
    const [early, late, short] = [grid(today("06:45", "07:15")), grid(today("18:30", "19:10")), grid(today("17:50", "17:55"))];
    expect([[early.from, early.to, early.hours[0].label], boxes(early), [late.from, late.to], [short.from, short.to]]).toEqual([[6, 18, "07:00"], [[40, 24]], [8, 20], [8, 19]]);
  });

  it("dayGrid puts two overlapping meetings side by side and a later one alone", () => {
    expect(lanes(["09:00", "10:00"], ["09:30", "10:30"], ["11:00", "12:00"])).toEqual([[0, 2], [1, 2], [0, 1]]);
  });

  it("dayGrid puts three overlapping meetings in three lanes", () => {
    expect(lanes(["09:00", "11:00"], ["09:15", "10:30"], ["09:30", "10:15"])).toEqual([[0, 3], [1, 3], [2, 3]]);
  });

  it("dayGrid gives a chain two lanes and reuses the first when the third meeting meets only the second", () => {
    expect(lanes(["09:00", "10:00"], ["09:30", "11:00"], ["10:00", "10:45"])).toEqual([[0, 2], [1, 2], [0, 2]]);
  });

  it("dayGrid keeps back-to-back meetings in one lane, and draws the longer first when two start together", () => {
    const together = grid(today("09:00", "09:45"), today("09:00", "11:00"));
    expect([lanes(["09:00", "10:00"], ["10:00", "11:00"]), together.blocks.map((block) => [block.height, block.lane])]).toEqual([[[0, 1], [0, 1]], [[102, 0], [37, 1]]]);
  });

  it("dayGrid draws a five-minute and a zero-length meeting 24 px high, and never over the next one", () => {
    const g = grid(today("09:00", "09:05"), today("09:10", "09:10"), today("09:30", "10:00"));
    expect([boxes(g).map(([, height]) => height), g.blocks.map((block) => [block.lane, block.lanes])]).toEqual([[24, 24, 24], [[0, 2], [1, 2], [0, 2]]]);
  });

  it("dayGrid cuts a meeting across midnight to the day shown on both days", () => {
    const event = meeting(at(TODAY, "23:00"), at("2026-12-22", "01:30"));
    const [first, second] = [TODAY, "2026-12-22"].map((date) => dayGrid([row(event)], date, PLUS_TWO));
    expect([[first.from, first.to], boxes(first), [second.from, second.to], boxes(second)]).toEqual([[8, 24], [[781, 50]], [0, 18], [[1, 76]]]);
  });

  it("dayGrid keeps a block inside the day when it starts in the last minutes, or when the app is in another zone", () => {
    const late = grid(today("23:50", "23:55"));
    // 2026-12-21 at +02:00 but the app's clock is ten hours behind UTC: the server's day ends before it starts there.
    const elsewhere = dayGrid([row(today("09:00", "10:00"))], TODAY, () => -600);
    expect([boxes(late), late.to, boxes(elsewhere)]).toEqual([[[807, 24]], 24, [[1, 24]]]);
  });

  it("dayGrid follows the wall clock on the day the clocks change", () => {
    // 2027-03-28 in Athens: 03:00 becomes 04:00 at 01:00 UTC.
    const athens = (instant: Date) => (instant.getTime() < Date.parse("2027-03-28T01:00:00Z") ? 120 : 180);
    const g = dayGrid([row(meeting("2027-03-28T06:00:00.000Z", "2027-03-28T07:00:00.000Z"))], "2027-03-28", athens);
    expect(boxes(g)).toEqual([[53, 50]]);
  });

  it("dayGrid gives an all-day event no block and does not widen for it", () => {
    const g = dayGrid([row(allDay(TODAY, "2026-12-22")), row(today("09:00", "10:00"))], TODAY, PLUS_TWO);
    expect([g.blocks.length, g.from, g.to]).toEqual([1, 8, 18]);
  });

  it("dayGrid gives a second line from 45 minutes", () => {
    expect(grid(today("09:00", "09:44"), today("10:00", "10:45")).blocks.map((block) => block.twoLines)).toEqual([false, true]);
  });
});

describe("nowTop", () => {
  it("nowTop is on her wall clock today, and null on another day or outside the hours shown", () => {
    const hours = { from: 8, to: 18 };
    const other = "2026-12-22";
    expect([
      nowTop(NOW, { date: TODAY, today: TODAY }, hours, PLUS_TWO),
      nowTop(NOW, { date: other, today: TODAY }, { from: 0, to: 24 }, PLUS_TWO),
      // The app's clock is already on the 22nd while the server's today is the 21st.
      nowTop(new Date(at(other, "09:00")), { date: other, today: TODAY }, hours, PLUS_TWO),
      nowTop(new Date(at(TODAY, "07:59")), { date: TODAY, today: TODAY }, hours, PLUS_TWO),
      nowTop(new Date(at(TODAY, "18:01")), { date: TODAY, today: TODAY }, hours, PLUS_TWO),
    ]).toEqual([169, null, null, null, null]);
  });

  it("clock is the time alone on her clock", () => {
    expect(clock(at(TODAY, "09:05"), PLUS_TWO)).toBe("09:05");
  });
});
