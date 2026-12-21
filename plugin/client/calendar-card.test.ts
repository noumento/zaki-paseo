// BT-6c/T-0297 (UI-29): the opened meeting's row, tasks, place and lines.
import { describe, expect, it } from "vitest";
import { meetingKey } from "../shared/calendar";
import { TASK_STATUSES } from "../shared/tasks";
import { cardTop, noticeOf, noticePlace, openRow, splitTasks } from "./calendar-card";
import { day, NONE, row, today } from "./calendar.fixture";

const [first, second] = [row(today("09:00", "10:00")), row(today("11:00", "12:00"))];
const [KEY, OTHER] = [first, second].map((one) => meetingKey(one.meeting));
const notice = { key: KEY, title: "Budget check-in", line: "This task cannot move there from where it is now." };

describe("the opened meeting", () => {
  it("openRow is the meeting with the open key in the newest answer, and null when it is gone or nothing is open", () => {
    const both = day({ events: [first, second] });
    expect([openRow(both, OTHER), openRow(day({ events: [first] }), OTHER), openRow(both, null), openRow(null, KEY)]).toEqual([second, null, null, null]);
  });

  it("splitTasks gives the suggestions and every other task, one of each status", () => {
    const tasks = TASK_STATUSES.map((status, i) => ({ taskId: "t-00000000000" + i, title: status, status, agentId: null }));
    const split = splitTasks(row(today("09:00", "10:00"), NONE, { tasks }));
    expect([split.suggestions.map((task) => task.title), split.tasks.map((task) => task.title)]).toEqual([["triage"], TASK_STATUSES.filter((status) => status !== "triage")]);
  });

  it("noticePlace shows a line on its own meeting's card, and with the title above the grid when another or none is open", () => {
    const above = { card: null, panel: "Budget check-in: This task cannot move there from where it is now." };
    expect([noticePlace(notice, KEY), noticePlace(notice, OTHER), noticePlace(notice, null), noticePlace(null, null)]).toEqual([{ card: notice.line, panel: null }, above, above, { card: null, panel: null }]);
  });

  it("noticeOf keeps the meeting's key and title, and says No title for one without", () => {
    const untitled = row(today("09:00", "10:00", { title: "" }));
    expect([noticeOf(first, "Saved."), noticePlace(noticeOf(untitled, "Saved."), null).panel]).toEqual([{ key: KEY, title: "Budget check-in", line: "Saved." }, "No title: Saved."]);
  });

  it("cardTop starts the card level with the press, so its title is where she is looking, and never above the top", () => {
    expect([cardTop(1000, 900, 100), cardTop(60, 20, -400), cardTop(110, 105, 100)]).toEqual([884, 444, 16]);
  });

  it("cardTop is level with the meeting when a key opened it and there is no pointer, or one at 0", () => {
    expect([cardTop(undefined, 300, -400), cardTop(0, 300, -400)]).toEqual([684, 684]);
  });
});
