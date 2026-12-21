// BT-6c/T-0303 (UI-30): the box on a meeting's card, its rows' buttons, and what each answer says.
import { describe, expect, it } from "vitest";
import { type CalendarStartTaskOutput, MEETING_GONE } from "../shared/meeting-tasks-rpc";
import { TASK_STATUSES, type Task } from "../shared/tasks";
import { TASK_START_REFUSALS, type TasksStartOutput } from "../shared/tasks-rpc";
import { checkLine, newTaskSays, openSays, startSays, taskAction, typedFor, withTyped } from "./calendar-start";

const TASK = { title: "Find their latest press" } as Task;
const STARTED: TasksStartOutput = { ok: true, task: TASK, agentId: "agent-1", sessionTitle: "Task: Find their latest press", created: true };
const REFUSED: TasksStartOutput = { ok: false, reason: "create-failed", message: TASK_START_REFUSALS["create-failed"] };
const SIDEBAR = 'Your chat is in Paseo\'s sidebar: open the tab named "Task: Find their latest press".';

describe("what she types", () => {
  it("is kept for each meeting on its own", () => {
    const typed = withTyped(withTyped(new Map(), "a", "One"), "b", "Two");
    expect([typedFor(typed, "a"), typedFor(typed, "b"), typedFor(typed, "c"), typedFor(withTyped(typed, "a", ""), "a"), typedFor(withTyped(typed, "a", ""), "b")]).toEqual(["One", "Two", "", "", "Two"]);
  });

  it("is sent as one clean line, and nothing is sent or said for an empty box or a line that says nothing", () => {
    expect(["  Find\nit ", "", "  ", "# #", "\u200b"].map(checkLine)).toEqual([{ line: "Find it", problem: null }, ...Array(4).fill({ line: null, problem: null })]);
  });

  it("says how long the trimmed line is when it is over 120 characters", () => {
    expect([checkLine(" " + "a".repeat(120) + " "), checkLine(" " + "a".repeat(134) + " ")]).toEqual([
      { line: "a".repeat(120), problem: null },
      { line: null, problem: "Keep it to 120 characters. This is 134." },
    ]);
  });
});

describe("a task's button", () => {
  it("is Open chat with a chat, whatever the status, and Hand to Zaki only in To do without one", () => {
    expect(TASK_STATUSES.map((status) => [status, taskAction({ status, agentId: "agent-1" }), taskAction({ status, agentId: null })])).toEqual(
      TASK_STATUSES.map((status) => [status, { kind: "open", agentId: "agent-1" }, status === "todo" ? { kind: "start" } : null]),
    );
  });
});

describe("what an answer says", () => {
  it("openSays opens the chat, or names its tab where the host cannot navigate", () => {
    expect([openSays("agent-1", TASK.title, true), openSays("agent-1", TASK.title, false)]).toEqual([{ open: "agent-1", line: null }, { open: null, line: SIDEBAR }]);
  });

  it("startSays opens the chat, names its tab, or gives the server's reason", () => {
    expect([startSays(STARTED, true), startSays(STARTED, false), startSays(REFUSED, true), startSays({ ok: false, reason: "not-found" }, true)]).toEqual([
      { open: "agent-1", line: null },
      { open: null, line: SIDEBAR },
      { open: null, line: TASK_START_REFUSALS["create-failed"] },
      { open: null, line: "There is no tasks folder yet: open How Zaki keeps up and press Set up." },
    ]);
  });

  it("newTaskSays empties the box only once the task is kept, and says it is saved when its chat was not made", () => {
    const answers: CalendarStartTaskOutput[] = [
      { ok: true, task: TASK, start: STARTED },
      { ok: true, task: TASK, start: REFUSED },
      { ok: false, reason: "meeting-gone", message: MEETING_GONE },
      { ok: false, reason: "not-found" },
    ];
    expect([...answers.map((answer) => newTaskSays(answer, true)), newTaskSays(answers[0], false)]).toEqual([
      { made: true, open: "agent-1", line: null },
      { made: true, open: null, line: "Your task is saved in To do. " + TASK_START_REFUSALS["create-failed"] },
      { made: false, open: null, line: MEETING_GONE },
      { made: false, open: null, line: "There is no tasks folder yet: open How Zaki keeps up and press Set up." },
      { made: true, open: null, line: SIDEBAR },
    ]);
  });
});
