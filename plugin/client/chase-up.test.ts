// BT-6d/T-0315 (UI-35): when the preview offers Ask Zaki to draft a chase-up, and what it sends. Fixture tasks pass the
// shared task schema; whether a task is back with no reply comes from comeBackOf (TSK-19) on the list's day. Every row
// but one holds a task a wider rule would show the button on.
import { describe, expect, it } from "vitest";
import { type ComeBackKey, type Task, type TaskStatus, taskSchema } from "../shared/tasks";
import { tasksStartRpc } from "../shared/tasks-rpc";
import { chaseUpInput, showsChaseUp } from "./chase-up";
import { COME_BACK_LABELS } from "./task-labels";

const NOTE = "sources/gmail/20261220T100000Z-0a1b2c3d/invoice.md";
const SET = "2026-12-15T10:00:00.000Z";
const DAY = "2026-12-22";
const ID = "t-0123456789ab";

function task(status: TaskStatus, comeBack?: ComeBackKey, over: Partial<Task> = {}): Task {
  return taskSchema.parse({
    id: ID,
    title: "Chase the invoice",
    status,
    created: "2026-12-03T10:00:00.000Z",
    updated: "2026-12-03T10:00:00.000Z",
    due: null,
    sources: [{ note: NOTE, link: "https://mail.example.com/m/1", quote: "We will pay soon.", author: "Northwind" }],
    related: [],
    session: null,
    rejectReason: null,
    rejectNote: null,
    project: null,
    proposed_project: null,
    brief: "Northwind owes the invoice.",
    nextStep: "Chase them.",
    ...(comeBack === undefined ? {} : { come_back: comeBack }),
    ...over,
  });
}

const NO_REPLY: ComeBackKey = { on: DAY, watch: "Northwind", set: SET };

describe("showsChaseUp (UI-35)", () => {
  it.each([
    ["a to-do task back with no reply today", task("todo", NO_REPLY), true],
    ["a suggestion back with no reply", task("triage", NO_REPLY), true],
    ["a to-do task whose no-reply day passed", task("todo", { ...NO_REPLY, on: "2026-12-01" }), true],
    ["a task with no come_back", task("todo"), false],
    ["a task coming back tomorrow", task("todo", { ...NO_REPLY, on: "2026-12-23" }), false],
    ["a task back with a reply", task("todo", { ...NO_REPLY, reply: { at: "2026-12-21T10:00:00.000Z", note: NOTE } }), false],
    ["a task back as a reminder (no watch)", task("todo", { ...NO_REPLY, watch: null }), false],
    ["a task in progress with a no-reply key", task("in_progress", NO_REPLY, { session: "agent-1" }), false],
    ["a done task with a no-reply key", task("done", NO_REPLY), false],
    ["a rejected task with a no-reply key", task("rejected", NO_REPLY, { rejectReason: "not_mine" }), false],
  ])("showsChaseUp for %s", (_label, subject, expected) => {
    expect(showsChaseUp(subject, DAY)).toBe(expected);
  });

  it("showsChaseUp follows the list's day: the same task is not offered the day before it comes back", () => {
    const subject = task("todo", NO_REPLY);
    expect([showsChaseUp(subject, "2026-12-21"), showsChaseUp(subject, DAY)]).toEqual([false, true]);
  });
});

describe("chaseUpInput (UI-35)", () => {
  it("chaseUpInput sends the id and the flag only, and parses with the tasks.start input", () => {
    const input = chaseUpInput(ID);
    expect([input, tasksStartRpc.input.safeParse(input).success]).toEqual([{ id: ID, chaseUp: true }, true]);
  });
});

describe("the chase-up label (UI-35)", () => {
  it("names the button as UI-35 does", () => {
    expect(COME_BACK_LABELS.chaseUp).toBe("Ask Zaki to draft a chase-up");
  });
});
