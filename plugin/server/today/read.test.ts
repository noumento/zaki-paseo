// BT-5c/T-0130 (UI-3, UI-4, UI-13): the one read behind Today and the sidebar pill. The classifier is driven
// with typed fakes of Paseo's session list (only shapes Paseo's list can carry); the handler with real
// temporary folders holding synthetic tasks and connector files.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ASKS_UNREADABLE, CONNECTORS_UNREADABLE, type ConnectorAsk } from "../../shared/connectors";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { Task } from "../../shared/tasks";
import { TODAY_REFUSALS, todayReadRpc, type TodayRead, type TodaySessionRow, type TodayState } from "../../shared/today-rpc";
import type { FolderResolution } from "../notes-read";
import { nodeStoreFs } from "../runs-store";
import { writeTask } from "../tasks/store";
import { createFakeAgentDirectory, createFakeServer, fakeDirectoryEntry, fakePermissionRequest, type FakeDirectoryAgent } from "../testing/fake-paseo";
import { classifyToday, createTodayHandler, localDate, reconciles, SESSION_PAGE_CAP, SESSION_PAGE_LIMIT, type TodayDeps, type TodayInputs } from "./read";

const TODAY = "2026-12-06";
const NOTION = "claude_ai_Notion";
const SEARCH = "mcp__claude_ai_Notion__notion-search";
const FETCH = "mcp__claude_ai_Notion__notion-fetch";
const GMAIL_NOTE = "sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md";
const NOTION_NOTE = "sources/notion/20261204T090000Z-0a1b2c3d/page-1.md";

const id = (n: number) => "t-" + n.toString(16).padStart(12, "0");

function task(n: number, over: Partial<Task> = {}): Task {
  return {
    id: id(n),
    title: "Task " + n,
    status: "todo",
    created: "2026-12-01T09:00:00.000Z",
    updated: "2026-12-01T09:00:00.000Z",
    due: null,
    sources: [{ note: GMAIL_NOTE, link: "https://mail.example.test/m/" + n, quote: "Please do it", author: null }],
    related: [],
    session: null,
    rejectReason: null,
    rejectNote: null,
    project: null,
    proposed_project: null,
    brief: "",
    nextStep: "Do it.",
    ...over,
  };
}
const due = (date: string) => ({ date, wording: "by " + date });
const inProgress = (n: number, agentId: string, over: Partial<Task> = {}) => task(n, { status: "in_progress", session: agentId, ...over });

function agent(agentId: string, taskN: number | null, over: Partial<FakeDirectoryAgent> = {}): FakeDirectoryAgent {
  return fakeDirectoryEntry({ id: agentId, metadata: taskN === null ? {} : { "zaki-task": id(taskN) }, ...over }).agent;
}
const permission = () => [fakePermissionRequest("Bash")];
const question = () => [fakePermissionRequest("AskUserQuestion", { kind: "question" })];
const ask = (tool: string): ConnectorAsk => ({ tool, server: tool.split("__")[1], job: "gather", at: "2026-12-05T09:00:00.000Z", description: null });

function inputs(over: Partial<TodayInputs>): TodayInputs {
  return { tasks: [], agents: [], asks: [], asksStatus: { status: "valid", message: null }, switchedOn: [], today: TODAY, timeZone: "UTC", ...over };
}

/** The sections a task id appears in, and its state for the chips. */
function placeOf(read: TodayRead, taskId: string): { sections: string[]; state: TodayState | null | "absent" } {
  const sections: string[] = [];
  for (const name of ["needsYou", "zakiOnIt", "readyToReview"] as const) {
    for (const row of read[name].rows) if ("taskId" in row && row.taskId === taskId) sections.push(name);
  }
  if (read.suggestions.ids.includes(taskId)) sections.push("suggestions");
  if (read.doneToday.ids.includes(taskId)) sections.push("doneToday");
  const entry = read.taskStates.find((s) => s.id === taskId);
  return { sections, state: entry === undefined ? "absent" : entry.state };
}

describe("TSK-16: a meeting's task with no source on Today", () => {
  const meeting = { connector: "outlook", event: "evt-1", occurrence: null, date: "2026-12-22", title: "Budget review" };

  it("classifyToday labels it with the meeting's connector, and by name when that connector is switched on", () => {
    const tasks = [task(1, { due: due(TODAY), sources: [], meeting }), task(2, { status: "triage", sources: [], meeting })];
    const labels = [["claude_ai_Outlook"], []].map((switchedOn) => {
      const { read } = classifyToday(inputs({ tasks, switchedOn }));
      return [read.needsYou.rows.map((row) => row.kind === "todo" && row.source), read.suggestions.sources];
    });
    expect(labels).toEqual([
      [["Outlook"], ["Outlook"]],
      [["outlook"], ["outlook"]],
    ]);
  });

  it("classifyToday keeps the source's label when a meeting's task has a source", () => {
    const { read } = classifyToday(inputs({ tasks: [task(1, { due: due(TODAY), meeting })] }));
    expect(read.needsYou.rows.map((row) => row.kind === "todo" && row.source)).toEqual(["gmail"]);
  });
});

describe("UI-3: each set's members and exclusions", () => {
  // Every arm holds the subject (task 1) beside an unrelated in-progress task that is running (task 9), so a
  // classifier that put everything in one place could not pass.
  const control = { task: inProgress(9, "agent-9"), agent: agent("agent-9", 9, { status: "running" }) };
  it.each<[string, Task, FakeDirectoryAgent[], { sections: string[]; state: TodayState | null | "absent" }]>([
    ["a to-do task due yesterday is in Needs you", task(1, { due: due("2026-12-05") }), [], { sections: ["needsYou"], state: "needs-you" }],
    ["a to-do task due today is in Needs you", task(1, { due: due(TODAY) }), [], { sections: ["needsYou"], state: "needs-you" }],
    ["a to-do task due tomorrow is in no section", task(1, { due: due("2026-12-07") }), [], { sections: [], state: null }],
    ["a to-do task with no date is in no section", task(1), [], { sections: [], state: null }],
    ["a running session with a pending permission is in Needs you", inProgress(1, "agent-1"), [agent("agent-1", 1, { status: "running", pendingPermissions: permission() })], { sections: ["needsYou"], state: "needs-you" }],
    ["a running session with a question is in Needs you", inProgress(1, "agent-1"), [agent("agent-1", 1, { status: "running", pendingPermissions: question() })], { sections: ["needsYou"], state: "needs-you" }],
    ["a session Paseo marks as waiting on a permission is in Needs you", inProgress(1, "agent-1"), [agent("agent-1", 1, { status: "idle", attentionReason: "permission" })], { sections: ["needsYou"], state: "needs-you" }],
    ["a running session with no pending request is in Zaki is on it", inProgress(1, "agent-1"), [agent("agent-1", 1, { status: "running" })], { sections: ["zakiOnIt"], state: "zaki-on-it" }],
    ["a starting session is in Zaki is on it", inProgress(1, "agent-1"), [agent("agent-1", 1, { status: "initializing" })], { sections: ["zakiOnIt"], state: "zaki-on-it" }],
    ["a finished session of an in-progress task is in Ready to review", inProgress(1, "agent-1"), [agent("agent-1", 1, { status: "idle" })], { sections: ["readyToReview"], state: "ready-to-review" }],
    ["a session that stopped on an error is in Ready to review", inProgress(1, "agent-1"), [agent("agent-1", 1, { status: "error" })], { sections: ["readyToReview"], state: "ready-to-review" }],
    ["a closed session is in Ready to review", inProgress(1, "agent-1"), [agent("agent-1", 1, { status: "closed" })], { sections: ["readyToReview"], state: "ready-to-review" }],
    ["an in-progress task whose session is not listed is in Ready to review", inProgress(1, "agent-1"), [], { sections: ["readyToReview"], state: "ready-to-review" }],
    ["a finished session of a done task is in no section", task(1, { status: "done", session: "agent-1" }), [agent("agent-1", 1, { status: "idle" })], { sections: [], state: "absent" }],
    ["a waiting session of a done task is in no section", task(1, { status: "done", session: "agent-1" }), [agent("agent-1", 1, { status: "running", pendingPermissions: permission() })], { sections: [], state: "absent" }],
    ["a session without the zaki-task key is not the task's session", inProgress(1, "agent-1"), [agent("agent-1", null, { status: "running", pendingPermissions: permission() })], { sections: ["readyToReview"], state: "ready-to-review" }],
    ["a session the task names that names another task is not its session", inProgress(1, "agent-1"), [agent("agent-1", 2, { status: "running", pendingPermissions: permission() })], { sections: ["readyToReview"], state: "ready-to-review" }],
    ["a session naming the task that the task does not name is not its session", inProgress(1, "agent-1"), [agent("agent-2", 1, { status: "running", pendingPermissions: permission() })], { sections: ["readyToReview"], state: "ready-to-review" }],
    ["a rejected task due yesterday is in no section", task(1, { status: "rejected", due: due("2026-12-05"), rejectReason: "not_mine" }), [], { sections: [], state: "absent" }],
    ["a triage task due yesterday is a suggestion only", task(1, { status: "triage", due: due("2026-12-05") }), [], { sections: ["suggestions"], state: "absent" }],
    ["an in-progress task with no session is in no section", task(1, { status: "in_progress" }), [], { sections: [], state: null }],
  ])("%s", (_name, subject, agents, expected) => {
    const { read } = classifyToday(inputs({ tasks: [subject, control.task], agents: [...agents, control.agent] }));
    expect([placeOf(read, subject.id), placeOf(read, control.task.id)]).toEqual([expected, { sections: ["zakiOnIt"], state: "zaki-on-it" }]);
  });

  it("an open ask is a Needs you row with its connector and tool words, beside the task rows", () => {
    const { read } = classifyToday(inputs({ tasks: [task(1, { due: due(TODAY) })], asks: [ask(SEARCH)] }));
    expect(read.needsYou).toEqual({
      count: 2,
      rows: [expect.objectContaining({ kind: "todo", taskId: id(1) }), { kind: "ask", ask: ask(SEARCH), connector: "Notion", tool: "notion-search" }],
    });
  });

  it("suggestions name each suggestion's first source once, most suggestions first then A to Z, and never a to-do task's source (UI-4)", () => {
    const from = (sourceId: string) => [{ note: "sources/" + sourceId + "/20261204T090000Z-0a1b2c3d/item-1.md", link: "https://example.test/x", quote: "q", author: null }];
    const tasks = [
      task(1, { status: "triage", sources: from("slack") }),
      task(2, { status: "triage", sources: from("notion") }),
      task(3, { status: "triage", sources: from("gmail") }),
      task(4, { status: "triage", sources: from("notion") }),
      task(5, { status: "triage", sources: [...from("notion"), ...from("linear")] }),
      task(6, { status: "todo", sources: from("linear") }),
    ];
    expect(classifyToday(inputs({ tasks, switchedOn: [NOTION] })).read.suggestions).toEqual({
      count: 5,
      ids: [id(1), id(2), id(3), id(4), id(5)],
      sources: ["Notion", "gmail", "slack"],
    });
  });

  it("done today counts done tasks moved on his local date only", () => {
    const tasks = [task(1, { status: "done", updated: "2026-12-06T08:00:00.000Z" }), task(2, { status: "done", updated: "2026-12-05T23:00:00.000Z" }), task(3, { status: "todo", updated: "2026-12-06T08:00:00.000Z" })];
    expect(classifyToday(inputs({ tasks })).read.doneToday).toEqual({ count: 1, ids: [id(1)] });
  });
});

describe("UI-4: what each row carries", () => {
  it("a row has the title, the brief's first line, its source's connector label, when it was made and its due date", () => {
    const subject = task(1, { due: due(TODAY), brief: "First line of the brief.\nSecond line.", sources: [{ note: NOTION_NOTE, link: "https://notion.example.test/p", quote: "q", author: null }] });
    const running = inProgress(2, "agent-2", { brief: "Only line." });
    const { read } = classifyToday(inputs({ tasks: [subject, running], agents: [agent("agent-2", 2, { status: "running" })], switchedOn: [NOTION] }));
    expect([read.needsYou.rows, read.zakiOnIt.rows]).toEqual([
      [{ kind: "todo", taskId: id(1), title: "Task 1", why: "First line of the brief.", source: "Notion", created: "2026-12-01T09:00:00.000Z", due: TODAY }],
      [{ kind: "session", taskId: id(2), title: "Task 2", why: "Only line.", source: "gmail", created: "2026-12-01T09:00:00.000Z", due: null, agentId: "agent-2" }],
    ]);
  });

  it("a Ready to review row names no chat when the task's chat is listed under another task, or not listed at all", () => {
    const tasks = [inProgress(1, "agent-1"), inProgress(2, "agent-2"), inProgress(3, "agent-3")];
    const agents = [agent("agent-1", 2, { status: "idle" }), agent("agent-3", 3, { status: "idle" })];
    const { read } = classifyToday(inputs({ tasks, agents }));
    expect(read.readyToReview.rows.map((row) => [row.taskId, row.kind === "session" ? row.agentId : "todo row"])).toEqual([
      [id(1), null],
      [id(2), null],
      [id(3), "agent-3"],
    ]);
  });

  it("a task with an empty brief has no why", () => {
    const { read } = classifyToday(inputs({ tasks: [task(1, { due: due(TODAY) })] }));
    expect(read.needsYou.rows.map((row) => ("why" in row ? row.why : "ask"))).toEqual([null]);
  });

  // BT-6b/T-0290 (UI-27): a row carries its task's asked date when it has one, and no asked key when it has none.
  it("a row carries the task's asked date when it has one and no asked key when it has none", () => {
    const tasks = [task(1, { due: due(TODAY), asked: "2026-12-03" }), task(2, { due: due(TODAY) }), inProgress(3, "agent-3", { asked: "2026-11-28" })];
    const { read } = classifyToday(inputs({ tasks, agents: [agent("agent-3", 3, { status: "running" })] }));
    const rows = [...read.needsYou.rows, ...read.zakiOnIt.rows].map((row) => ("taskId" in row ? [row.taskId, "asked" in row, row.asked] : ["ask"]));
    expect([rows, todayReadRpc.output.safeParse(read).success]).toEqual([
      [
        [id(1), true, "2026-12-03"],
        [id(2), false, undefined],
        [id(3), true, "2026-11-28"],
      ],
      true,
    ]);
  });

  it("the output schema refuses a row whose asked date is not a calendar date, and accepts one that is or none", () => {
    const { read } = classifyToday(inputs({ tasks: [task(1, { due: due(TODAY) })] }));
    const withAsked = (asked: unknown) => todayReadRpc.output.safeParse({ ...read, needsYou: { ...read.needsYou, rows: read.needsYou.rows.map((row) => ({ ...row, asked })) } }).success;
    const [row] = read.needsYou.rows;
    expect([
      withAsked("2026-12-03"),
      todayReadRpc.output.safeParse({ ...read, needsYou: { ...read.needsYou, rows: [row] } }).success,
      withAsked("3 Dec"),
      withAsked("2026-12-03T00:00:00.000Z"),
      withAsked("2026-13-01"),
      withAsked(""),
      withAsked(null),
    ]).toEqual([true, true, false, false, false, false, false]);
  });
});

/** One fixture holding every kind at once; its counts are written out by hand below. */
function everyKind(): TodayInputs {
  const tasks = [
    task(1, { due: due("2026-12-01") }), // needs you
    task(2, { due: due(TODAY) }), // needs you
    task(3, { due: due("2026-12-09") }), // none
    task(4), // none
    inProgress(5, "agent-5"), // needs you (permission)
    inProgress(6, "agent-6"), // needs you (question)
    inProgress(7, "agent-7"), // zaki is on it
    inProgress(8, "agent-8"), // ready to review (idle)
    inProgress(10, "agent-10"), // ready to review (not listed)
    task(11, { status: "triage" }),
    task(12, { status: "triage", due: due("2026-12-01") }),
    task(13, { status: "done", session: "agent-13", updated: "2026-12-06T10:00:00.000Z" }),
    task(14, { status: "done", updated: "2026-12-02T10:00:00.000Z" }),
    task(15, { status: "rejected", due: due("2026-12-01"), rejectReason: "not_mine" }),
  ];
  const agents = [
    agent("agent-5", 5, { status: "running", pendingPermissions: permission() }),
    agent("agent-6", 6, { status: "running", pendingPermissions: question() }),
    agent("agent-7", 7, { status: "running" }),
    agent("agent-8", 8, { status: "idle" }),
    agent("agent-13", 13, { status: "idle" }),
    agent("agent-99", null, { status: "running", pendingPermissions: permission() }),
  ];
  return inputs({ tasks, agents, asks: [ask(SEARCH)] });
}

describe("UI-3: counts equal their lists", () => {
  it("on a fixture holding every kind at once, each count is the hand-counted size of its list", () => {
    const { read } = classifyToday(everyKind());
    const shape = (section: { count: number; rows: unknown[] } | { count: number; ids: unknown[] }) => [section.count, "rows" in section ? section.rows.length : section.ids.length];
    expect([shape(read.needsYou), shape(read.zakiOnIt), shape(read.readyToReview), shape(read.suggestions), shape(read.doneToday)]).toEqual([
      [5, 5],
      [1, 1],
      [2, 2],
      [2, 2],
      [1, 1],
    ]);
  });

  it("the chip states name every to-do and in-progress task once, in task order", () => {
    const { read } = classifyToday(everyKind());
    expect(read.taskStates).toEqual([
      { id: id(1), state: "needs-you" },
      { id: id(2), state: "needs-you" },
      { id: id(3), state: null },
      { id: id(4), state: null },
      { id: id(5), state: "needs-you" },
      { id: id(6), state: "needs-you" },
      { id: id(7), state: "zaki-on-it" },
      { id: id(8), state: "ready-to-review" },
      { id: id(10), state: "ready-to-review" },
    ]);
  });
});

describe("UI-3: the server refuses rather than send a count that disagrees with its list", () => {
  type Mutate = (read: TodayRead) => TodayRead;
  const bump = <K extends "needsYou" | "zakiOnIt" | "readyToReview" | "suggestions" | "doneToday" | "comingBack">(key: K): Mutate => (read) => ({ ...read, [key]: { ...read[key], count: read[key].count + 1 } });
  it.each<[string, Mutate]>([
    ["Needs you's count is one more than its list", bump("needsYou")],
    ["Zaki is on it's count is one more than its list", bump("zakiOnIt")],
    ["Ready to review's count is one more than its list", bump("readyToReview")],
    ["the suggestions count is one more than its list", bump("suggestions")],
    ["the done-today count is one more than its list", bump("doneToday")],
    ["the coming-back count is one more than its list", bump("comingBack")],
    ["a Ready to review row moved to Zaki is on it, counts kept equal", (read) => ({ ...read, zakiOnIt: { count: 2, rows: [...read.zakiOnIt.rows, read.readyToReview.rows[0] as TodaySessionRow] }, readyToReview: { count: 1, rows: read.readyToReview.rows.slice(1) } })],
    ["a task with a state has no row", (read) => ({ ...read, readyToReview: { count: 1, rows: read.readyToReview.rows.slice(1) } })],
    ["a chip state is missing", (read) => ({ ...read, taskStates: read.taskStates.slice(1) })],
    ["a task in two sections", (read) => ({ ...read, readyToReview: { count: 3, rows: [...read.readyToReview.rows, read.readyToReview.rows[0]] } })],
    ["a chip state that no section shows", (read) => ({ ...read, taskStates: read.taskStates.map((s) => (s.id === id(3) ? { ...s, state: "zaki-on-it" as const } : s)) })],
  ])("reconciles refuses an answer where %s", (_name, mutate) => {
    const { read, states } = classifyToday(everyKind());
    expect([reconciles(read, states), reconciles(mutate(read), states)]).toEqual([true, false]);
  });

  it("every classified answer parses with the output schema, and the schema refuses a count that is off by one", () => {
    const { read } = classifyToday(everyKind());
    expect([todayReadRpc.output.safeParse(read).success, todayReadRpc.output.safeParse({ ...read, needsYou: { ...read.needsYou, count: 4 } }).success]).toEqual([true, false]);
  });
});

// TRU-4, UI-2, UI-3 (BT-5i/T-0263): a To do task whose prepared drafts are waiting is Ready for you, in Today's Ready
// to review section as a todo row, even when it is due (the orchestrator's ruling, 2026-12-15: it then leaves the
// Needs you count). The drafts key counts only when copy-back's own name check passes every name.
describe("TRU-4: a prepared To do task is Ready for you", () => {
  const KEY = ["reply-to-sam.md", "what-i-did.md"];
  const control = { task: inProgress(9, "agent-9"), agent: agent("agent-9", 9, { status: "running" }) };
  it.each<[string, Task, FakeDirectoryAgent[], { sections: string[]; state: TodayState | null | "absent" }]>([
    ["a prepared to-do task not due is Ready for you", task(1, { drafts: KEY }), [], { sections: ["readyToReview"], state: "ready-for-you" }],
    ["a prepared to-do task due tomorrow is Ready for you", task(1, { drafts: KEY, due: due("2026-12-07") }), [], { sections: ["readyToReview"], state: "ready-for-you" }],
    ["a prepared to-do task due today is Ready for you, not Needs you", task(1, { drafts: KEY, due: due(TODAY) }), [], { sections: ["readyToReview"], state: "ready-for-you" }],
    ["a prepared to-do task overdue is Ready for you, not Needs you", task(1, { drafts: KEY, due: due("2026-12-01") }), [], { sections: ["readyToReview"], state: "ready-for-you" }],
    ["a to-do task with no drafts and not due is in no section (control)", task(1), [], { sections: [], state: null }],
    ["a to-do task with no drafts due today is Needs you (control)", task(1, { due: due(TODAY) }), [], { sections: ["needsYou"], state: "needs-you" }],
    ["a to-do task whose drafts name claude.md is in no section", task(1, { drafts: ["claude.md", "what-i-did.md"] }), [], { sections: [], state: null }],
    ["a to-do task whose drafts name agents.md is in no section", task(1, { drafts: ["agents.md", "what-i-did.md"] }), [], { sections: [], state: null }],
    ["a to-do task whose drafts name con.md is in no section", task(1, { drafts: ["con.md", "what-i-did.md"] }), [], { sections: [], state: null }],
    ["a to-do task whose drafts name claude.md and is due today is Needs you", task(1, { drafts: ["claude.md", "what-i-did.md"], due: due(TODAY) }), [], { sections: ["needsYou"], state: "needs-you" }],
    ["a to-do task whose drafts lack what-i-did.md is in no section", task(1, { drafts: ["reply-to-sam.md"] }), [], { sections: [], state: null }],
    ["an in-progress task with drafts whose chat is running is Zaki is on it", inProgress(1, "agent-1", { drafts: KEY }), [agent("agent-1", 1, { status: "running" })], { sections: ["zakiOnIt"], state: "zaki-on-it" }],
    ["an in-progress task with drafts whose chat stopped is Ready to review", inProgress(1, "agent-1", { drafts: KEY }), [agent("agent-1", 1, { status: "idle" })], { sections: ["readyToReview"], state: "ready-to-review" }],
    ["a done task with drafts has no state", task(1, { status: "done", drafts: KEY }), [], { sections: [], state: "absent" }],
    ["a suggestion with drafts is a suggestion only", task(1, { status: "triage", drafts: KEY }), [], { sections: ["suggestions"], state: "absent" }],
  ])("%s", (_name, subject, agents, expected) => {
    const { read, states } = classifyToday(inputs({ tasks: [subject, control.task], agents: [...agents, control.agent] }));
    expect([placeOf(read, id(1)), placeOf(read, id(9)), reconciles(read, states)]).toEqual([expected, { sections: ["zakiOnIt"], state: "zaki-on-it" }, true]);
  });

  it("a Ready for you row is a todo row with the task's words and no chat, beside a stopped chat's session row", () => {
    const tasks = [task(1, { drafts: KEY, brief: "Sam asked.\nMore.", due: due(TODAY) }), inProgress(2, "agent-2")];
    const { read } = classifyToday(inputs({ tasks, agents: [agent("agent-2", 2, { status: "idle" })] }));
    expect(read.readyToReview).toEqual({
      count: 2,
      rows: [
        { kind: "todo", taskId: id(1), title: "Task 1", why: "Sam asked.", source: "gmail", created: "2026-12-01T09:00:00.000Z", due: TODAY },
        { kind: "session", taskId: id(2), title: "Task 2", why: null, source: "gmail", created: "2026-12-01T09:00:00.000Z", due: null, agentId: "agent-2" },
      ],
    });
  });

  it("Needs you's count no longer counts a prepared task that is due, and Ready to review's does", () => {
    const tasks = [task(1, { drafts: KEY, due: due(TODAY) }), task(2, { due: due(TODAY) })];
    const { read } = classifyToday(inputs({ tasks }));
    expect([read.needsYou.count, read.readyToReview.count]).toEqual([1, 1]);
  });

  type Mutate = (read: TodayRead) => TodayRead;
  const prepared = () => classifyToday(inputs({ tasks: [task(1, { drafts: KEY }), inProgress(2, "agent-2"), task(3, { due: due(TODAY) })] }));
  it.each<[string, Mutate]>([
    ["a Ready for you row moved to Needs you, counts kept equal", (read) => ({ ...read, needsYou: { count: 2, rows: [...read.needsYou.rows, read.readyToReview.rows[0]] }, readyToReview: { count: 1, rows: read.readyToReview.rows.slice(1) } })],
    ["a Needs you to-do row moved to Ready to review, counts kept equal", (read) => ({ ...read, needsYou: { count: 0, rows: [] }, readyToReview: { count: 3, rows: [...read.readyToReview.rows, read.needsYou.rows[0] as TodaySessionRow] } })],
    ["Ready to review's count is one more than its list", (read) => ({ ...read, readyToReview: { ...read.readyToReview, count: read.readyToReview.count + 1 } })],
    ["a Ready for you chip state sent as Ready to review", (read) => ({ ...read, taskStates: read.taskStates.map((s) => (s.id === id(1) ? { ...s, state: "ready-to-review" as const } : s)) })],
  ])("reconciles refuses an answer where %s", (_name, mutate) => {
    const { read, states } = prepared();
    expect([reconciles(read, states), reconciles(mutate(read), states)]).toEqual([true, false]);
  });

  it("reconciles refuses a Ready for you task whose row is a session row", () => {
    const { read, states } = prepared();
    const asSession = { ...read, readyToReview: { ...read.readyToReview, rows: read.readyToReview.rows.map((row) => (row.taskId === id(1) ? { ...row, kind: "session" as const, agentId: null } : row)) } };
    expect([reconciles(read, states), reconciles(asSession, states)]).toEqual([true, false]);
  });

  it("an answer with a Ready for you row parses with the output schema", () => {
    const { read } = prepared();
    expect([read.readyToReview.rows.map((row) => row.kind), todayReadRpc.output.safeParse(read).success]).toEqual([["todo", "session"], true]);
  });
});

describe("UI-3: his local date", () => {
  it.each([
    ["Pacific/Auckland at 23:30 UTC on the 6th is the 7th", "2026-12-06T23:30:00.000Z", "Pacific/Auckland", "2026-12-07"],
    ["America/Los_Angeles at 05:00 UTC on the 7th is the 6th", "2026-12-07T05:00:00.000Z", "America/Los_Angeles", "2026-12-06"],
    ["UTC at 23:59 on the 6th is the 6th", "2026-12-06T23:59:00.000Z", "UTC", "2026-12-06"],
  ])("localDate: %s", (_name, instant, zone, expected) => {
    expect(localDate(new Date(instant), zone)).toBe(expected);
  });

  it("around midnight in Auckland, a task due on his date is in and done today follows his date, though UTC is a day behind", () => {
    const tasks = [
      task(1, { due: due("2026-12-07") }),
      task(2, { status: "done", updated: "2026-12-06T11:30:00.000Z" }), // 00:30 on the 7th in Auckland
      task(3, { status: "done", updated: "2026-12-06T10:30:00.000Z" }), // 23:30 on the 6th in Auckland
    ];
    const { read } = classifyToday(inputs({ tasks, today: "2026-12-07", timeZone: "Pacific/Auckland" }));
    expect([placeOf(read, id(1)).sections, read.doneToday.ids]).toEqual([["needsYou"], [id(2)]]);
  });
});

// ------------------------------------------------------------------------------------------------
// The handler, over real temporary folders.

let root: string;
let zaki: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0130-today-"));
  zaki = path.join(root, "Zaki");
  await mkdir(path.join(zaki, "tasks"), { recursive: true });
  await mkdir(path.join(zaki, "state"), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const NOW = new Date("2026-12-06T12:00:00.000Z");
function handler(options: { folder?: FolderResolution; settingsInvalid?: boolean; classify?: TodayDeps["classify"] } = {}) {
  const server = createFakeServer();
  const settings = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: zaki, sources: [] });
  if (options.settingsInvalid) server.setSettingsInvalid(ZAKI_SETTINGS_ID, "values do not match the schema");
  const folder = options.folder ?? { ok: true, folder: zaki };
  return createTodayHandler({ settings, resolveFolder: () => folder }, { now: () => NOW, timeZone: "UTC", connectors: { fs: nodeStoreFs, now: () => NOW }, classify: options.classify });
}
const writeJson = (rel: string, value: unknown) => writeFile(path.join(zaki, rel), JSON.stringify(value, null, 2) + "\n");
const CONNECTORS = { schema: 1, switchedOn: [NOTION], rulings: [{ tool: FETCH, answer: "allow", at: "2026-12-05T09:00:00.000Z" }] };

describe("today.read: the handler", () => {
  it("answers every set from the task files, the open asks and Paseo's list, an answered ask left out", async () => {
    for (const t of everyKind().tasks) expect(await writeTask(zaki, t)).toEqual({ ok: true });
    await writeJson("state/connectors.json", CONNECTORS);
    await writeJson("state/connector-asks.json", { schema: 1, asks: [ask(SEARCH), ask(FETCH)] });
    const directory = createFakeAgentDirectory(everyKind().agents.map((a) => fakeDirectoryEntry(a)));
    const read = await handler()({}, { paseo: directory.paseo });
    if (!read.ok) throw new Error("refused: " + read.reason);
    expect([read.today, read.needsYou.count, read.zakiOnIt.count, read.readyToReview.count, read.suggestions.count, read.doneToday.count, read.needsYou.rows.filter((r) => r.kind === "ask"), read.asks]).toEqual([
      TODAY,
      5,
      1,
      2,
      2,
      1,
      [{ kind: "ask", ask: ask(SEARCH), connector: "Notion", tool: "notion-search" }],
      { status: "valid", message: null },
    ]);
  });

  it("parses its input whatever the caller's type says, and lists nothing on a refused input", async () => {
    const directory = createFakeAgentDirectory([]);
    await expect(handler()({ extra: 1 }, { paseo: directory.paseo })).rejects.toMatchObject({ name: "ZodError" });
    expect(directory.calls).toEqual([]);
  });

  it("answers one refusal, not an empty Today, when Paseo's list fails", async () => {
    await writeTask(zaki, task(1, { due: due(TODAY) }));
    const directory = createFakeAgentDirectory([], new Error("daemon gone"));
    expect(await handler()({}, { paseo: directory.paseo })).toEqual({ ok: false, reason: "sessions-unavailable", message: TODAY_REFUSALS["sessions-unavailable"] });
  });

  it("answers tasks-unreadable when the tasks folder is missing, and settings-invalid when the settings are", async () => {
    const directory = createFakeAgentDirectory([]);
    const invalid = await handler({ settingsInvalid: true })({}, { paseo: directory.paseo });
    await rm(path.join(zaki, "tasks"), { recursive: true });
    const missing = await handler()({}, { paseo: directory.paseo });
    expect([invalid, missing]).toEqual([
      { ok: false, reason: "settings-invalid", message: TODAY_REFUSALS["settings-invalid"] },
      { ok: false, reason: "tasks-unreadable", message: TODAY_REFUSALS["tasks-unreadable"] },
    ]);
  });

  it.each([
    ["the asks file", "state/connector-asks.json", ASKS_UNREADABLE],
    ["the connectors file", "state/connectors.json", CONNECTORS_UNREADABLE],
  ])("still answers when %s cannot be read, with no ask row and that file's sentence", async (_name, broken, sentence) => {
    await writeTask(zaki, task(1, { due: due(TODAY) }));
    await writeJson("state/connectors.json", CONNECTORS);
    await writeJson("state/connector-asks.json", { schema: 1, asks: [ask(SEARCH)] });
    await writeFile(path.join(zaki, broken), "{ not json");
    const read = await handler()({}, { paseo: createFakeAgentDirectory([]).paseo });
    if (!read.ok) throw new Error("refused: " + read.reason);
    expect([read.needsYou.rows.map((r) => r.kind), read.needsYou.count, read.asks]).toEqual([["todo"], 1, { status: "unreadable", message: sentence }]);
  });

  it("reads every page of Paseo's list: a running task session past the first page is still Zaki is on it", async () => {
    await writeTask(zaki, inProgress(1, "agent-task"));
    const others = Array.from({ length: SESSION_PAGE_LIMIT + 40 }, (_, i) => fakeDirectoryEntry({ id: "agent-other-" + i, status: "idle" }));
    const directory = createFakeAgentDirectory([...others, fakeDirectoryEntry({ id: "agent-task", status: "running", metadata: { "zaki-task": id(1) } })]);
    const read = await handler()({}, { paseo: directory.paseo });
    if (!read.ok) throw new Error("refused: " + read.reason);
    expect([read.zakiOnIt.rows.map((r) => r.taskId), read.readyToReview.count, directory.calls]).toEqual([
      [id(1)],
      0,
      [{ page: { limit: SESSION_PAGE_LIMIT } }, { page: { limit: SESSION_PAGE_LIMIT, cursor: String(SESSION_PAGE_LIMIT) } }],
    ]);
  });

  it("refuses rather than guess when Paseo's list runs past the page cap", async () => {
    const entries = Array.from({ length: SESSION_PAGE_LIMIT * SESSION_PAGE_CAP + 1 }, (_, i) => fakeDirectoryEntry({ id: "agent-" + i, status: "idle" }));
    const directory = createFakeAgentDirectory(entries);
    expect([await handler()({}, { paseo: directory.paseo }), directory.calls.length]).toEqual([
      { ok: false, reason: "sessions-unavailable", message: TODAY_REFUSALS["sessions-unavailable"] },
      SESSION_PAGE_CAP,
    ]);
  });

  it("answers the inconsistent refusal when its classification does not reconcile, and the answer otherwise", async () => {
    const offByOne: TodayDeps["classify"] = (given) => {
      const { read, states } = classifyToday(given);
      return { read: { ...read, needsYou: { ...read.needsYou, count: read.needsYou.count + 1 } }, states };
    };
    await writeTask(zaki, task(1, { due: due(TODAY) }));
    const directory = createFakeAgentDirectory([]);
    const [refused, answered] = [await handler({ classify: offByOne })({}, { paseo: directory.paseo }), await handler()({}, { paseo: directory.paseo })];
    expect([refused, answered.ok]).toEqual([{ ok: false, reason: "inconsistent", message: TODAY_REFUSALS.inconsistent }, true]);
  });

  it("every handler answer parses with the output schema", async () => {
    for (const t of everyKind().tasks) await writeTask(zaki, t);
    const ok = await handler()({}, { paseo: createFakeAgentDirectory(everyKind().agents.map((a) => fakeDirectoryEntry(a))).paseo });
    const refused = await handler()({}, { paseo: createFakeAgentDirectory([], new Error("x")).paseo });
    expect([ok.ok, todayReadRpc.output.safeParse(ok).success, todayReadRpc.output.safeParse(refused).success]).toEqual([true, true, true]);
  });
});

// ------------------------------------------------------------------------------------------------
// UI-33 (BT-6d/T-0313): Today shows what came back and counts nothing still coming back. Whether a task is back is
// comeBackOf's answer (TSK-19) with the read's own today; the key counts only on a suggestion or a to-do task.

const SET = "2026-12-01T09:00:00.000Z";
/** Coming back on `on` (after TODAY), waiting on `watch`. */
const aside = (on: string, watch: string | null = null): NonNullable<Task["come_back"]> => ({ on, watch, set: SET });
/** Back because Northwind's note answered: the reply names the task's own source. */
const replied: NonNullable<Task["come_back"]> = { on: "2026-12-29", watch: "Northwind", set: SET, reply: { at: "2026-12-05T09:00:00.000Z", note: GMAIL_NOTE } };
const LATER = "2026-12-29";

/** Every kind of come-back task at once, beside unrelated tasks that must keep their places. */
function comeBackKinds(): TodayInputs {
  const tasks = [
    task(1, { come_back: replied }), // to do, back: reply
    task(2, { come_back: aside("2026-12-01", "Northwind") }), // to do, back: no reply yet (day passed)
    task(3, { come_back: aside(TODAY) }), // to do, back: reminder (day is today)
    task(4, { come_back: aside(LATER, "Contoso"), due: due(TODAY) }), // to do, coming back, due today
    task(5, { come_back: aside(LATER), due: due("2026-12-01") }), // to do, coming back, overdue
    task(6, { status: "triage", come_back: aside(LATER), sources: [{ note: NOTION_NOTE, link: "https://notes.example.test/p/6", quote: "Look", author: null }] }), // suggestion, coming back
    task(7, { status: "triage", come_back: aside(TODAY) }), // suggestion, back
    task(8, { due: due(TODAY) }), // to do, no key, due today: Needs you as before
    task(9, { status: "triage" }), // suggestion, no key
    task(10), // to do, no key, not due: no section
  ];
  return inputs({ tasks });
}

describe("UI-33: a to-do task that is back is in Needs you with why", () => {
  it("a to-do task back for each of the three reasons is a Needs you row carrying its reason and watch, though none is due", () => {
    const { read } = classifyToday(comeBackKinds());
    const rows = read.needsYou.rows.filter((row) => row.kind === "todo").map((row) => [row.taskId, row.back]);
    expect(rows).toEqual([
      [id(1), { reason: "reply", watch: "Northwind" }],
      [id(2), { reason: "no_reply", watch: "Northwind" }],
      [id(3), { reason: "reminder", watch: null }],
      [id(8), undefined],
    ]);
  });

  it("a back task's chip state is Needs you, and Needs you's count is its rows", () => {
    const { read, states } = classifyToday(comeBackKinds());
    expect([[1, 2, 3].map((n) => placeOf(read, id(n)).state), read.needsYou.count, reconciles(read, states)]).toEqual([["needs-you", "needs-you", "needs-you"], 4, true]);
  });

  it("a back to-do task with prepared drafts stays Ready for you, its row still carrying why it is back (R2)", () => {
    const subject = task(1, { drafts: ["reply-to-sam.md", "what-i-did.md"], come_back: aside("2026-12-01", "Northwind") });
    const { read, states } = classifyToday(inputs({ tasks: [subject] }));
    expect([placeOf(read, id(1)), read.readyToReview.rows.map((row) => row.kind === "todo" && row.back), reconciles(read, states)]).toEqual([
      { sections: ["readyToReview"], state: "ready-for-you" },
      [{ reason: "no_reply", watch: "Northwind" }],
      true,
    ]);
  });

  it("a row of a task without the key has no back field at all, so the row reads exactly as before", () => {
    const { read } = classifyToday(inputs({ tasks: [task(8, { due: due(TODAY) }), task(11, { drafts: ["reply-to-sam.md", "what-i-did.md"] })] }));
    expect([...read.needsYou.rows, ...read.readyToReview.rows].map((row) => Object.keys(row).includes("back"))).toEqual([false, false]);
  });
});

describe("UI-33: a task still coming back is counted nowhere but its own list", () => {
  it("a coming-back to-do task due today or overdue is in no section and its chip state is none", () => {
    const { read } = classifyToday(comeBackKinds());
    expect([placeOf(read, id(4)), placeOf(read, id(5))]).toEqual([
      { sections: [], state: null },
      { sections: [], state: null },
    ]);
  });

  it("a coming-back suggestion is out of the suggestions ids, count and sources, and a back one is in", () => {
    const { read } = classifyToday(comeBackKinds());
    expect(read.suggestions).toEqual({ count: 2, ids: [id(7), id(9)], sources: ["gmail"] });
  });

  it("the coming-back list holds exactly the suggestions and to-do tasks still coming back, in task order, its count its length", () => {
    const { read, states } = classifyToday(comeBackKinds());
    expect([read.comingBack, reconciles(read, states)]).toEqual([{ count: 3, ids: [id(4), id(5), id(6)] }, true]);
  });

  it("a coming-back to-do task with prepared drafts is in no section either: coming back is decided before Ready for you (rt1 S1)", () => {
    const subject = task(1, { drafts: ["reply-to-sam.md", "what-i-did.md"], come_back: aside(LATER) });
    const { read, states } = classifyToday(inputs({ tasks: [subject] }));
    expect([placeOf(read, id(1)), read.comingBack.ids, reconciles(read, states)]).toEqual([{ sections: [], state: null }, [id(1)], true]);
  });

  it("the key counts only on a suggestion or a to-do task: an in-progress, done or rejected task's status decides (R3)", () => {
    const tasks = [
      inProgress(1, "agent-1", { come_back: aside(LATER) }),
      task(2, { status: "done", updated: "2026-12-06T10:00:00.000Z", come_back: aside(LATER) }),
      task(3, { status: "rejected", rejectReason: "not_mine", come_back: aside(LATER) }),
      task(4, { come_back: aside(LATER) }), // control: a to-do task coming back
    ];
    const { read, states } = classifyToday(inputs({ tasks, agents: [agent("agent-1", 1, { status: "running" })] }));
    expect([placeOf(read, id(1)), placeOf(read, id(2)), read.comingBack.ids, reconciles(read, states)]).toEqual([
      { sections: ["zakiOnIt"], state: "zaki-on-it" },
      { sections: ["doneToday"], state: "absent" },
      [id(4)],
      true,
    ]);
  });

  it("with no come-back key anywhere the coming-back list is empty and every other set is unchanged", () => {
    const { read } = classifyToday(everyKind());
    expect([read.comingBack, read.needsYou.count, read.suggestions.count]).toEqual([{ count: 0, ids: [] }, 5, 2]);
  });
});

describe("UI-33, UI-3: the coming-back count reconciles like every other count", () => {
  type Mutate = (read: TodayRead) => TodayRead;
  it.each<[string, Mutate]>([
    ["the coming-back count is one more than its list", (read) => ({ ...read, comingBack: { ...read.comingBack, count: read.comingBack.count + 1 } })],
    ["the coming-back count is one less than its list", (read) => ({ ...read, comingBack: { count: read.comingBack.count - 1, ids: read.comingBack.ids } })],
    ["a coming-back task is also a suggestion", (read) => ({ ...read, suggestions: { ...read.suggestions, count: read.suggestions.count + 1, ids: [...read.suggestions.ids, id(6)] } })],
    ["a coming-back task is also a Needs you row", (read) => ({ ...read, comingBack: { count: read.comingBack.count + 1, ids: [...read.comingBack.ids, id(1)] } })],
    ["a coming-back task is also a Ready to review row", (read) => ({ ...read, comingBack: { count: read.comingBack.count + 1, ids: [...read.comingBack.ids, id(11)] } })],
    ["a coming-back task is listed twice", (read) => ({ ...read, comingBack: { count: read.comingBack.count + 1, ids: [...read.comingBack.ids, id(4)] } })],
  ])("reconciles refuses an answer where %s", (_name, mutate) => {
    const kinds = comeBackKinds();
    const { read, states } = classifyToday({ ...kinds, tasks: [...kinds.tasks, task(11, { drafts: ["reply-to-sam.md", "what-i-did.md"] })] });
    expect([reconciles(read, states), reconciles(mutate(read), states)]).toEqual([true, false]);
  });

  it("the output schema refuses a coming-back count off by one, an unknown reason, a back field on a chat's row, no reply with no watch and a reminder with one", () => {
    const { read } = classifyToday({ ...comeBackKinds(), tasks: [...comeBackKinds().tasks, inProgress(12, "agent-12")], agents: [agent("agent-12", 12, { status: "idle" })] });
    const sessionRow = read.readyToReview.rows.find((row) => row.kind === "session") as TodaySessionRow;
    const backRow = read.needsYou.rows[0];
    expect([
      todayReadRpc.output.safeParse(read).success,
      todayReadRpc.output.safeParse({ ...read, comingBack: { ...read.comingBack, count: 2 } }).success,
      todayReadRpc.output.safeParse({ ...read, needsYou: { ...read.needsYou, rows: [{ ...backRow, back: { reason: "chased", watch: null } }, ...read.needsYou.rows.slice(1)] } }).success,
      todayReadRpc.output.safeParse({ ...read, readyToReview: { ...read.readyToReview, rows: [{ ...sessionRow, back: { reason: "reminder", watch: null } }] } }).success,
      todayReadRpc.output.safeParse({ ...read, needsYou: { ...read.needsYou, rows: [{ ...backRow, back: { reason: "no_reply", watch: null } }, ...read.needsYou.rows.slice(1)] } }).success,
      todayReadRpc.output.safeParse({ ...read, needsYou: { ...read.needsYou, rows: [{ ...backRow, back: { reason: "reminder", watch: "Northwind" } }, ...read.needsYou.rows.slice(1)] } }).success,
    ]).toEqual([true, false, false, false, false, false]);
  });
});

// Red-team N4 carried from T-0310: the back / coming-back boundary sits on her local midnight, judged where the
// read computes today, with the time zone given explicitly; each case is one where UTC gives the other answer.
describe("UI-33: the boundary is her local midnight, through the handler and the task files", () => {
  const comingDay = "2026-12-29";
  async function readAt(instant: string, timeZone: string) {
    await writeTask(zaki, task(1, { come_back: aside(comingDay, "Northwind") }));
    await writeTask(zaki, task(2, { status: "triage", come_back: aside(comingDay) }));
    const server = createFakeServer();
    const settings = server.registerSettings(zakiSettings);
    server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: zaki, sources: [] });
    const now = new Date(instant);
    const read = await createTodayHandler({ settings, resolveFolder: () => ({ ok: true, folder: zaki }) }, { now: () => now, timeZone, connectors: { fs: nodeStoreFs, now: () => now } })(
      {},
      { paseo: createFakeAgentDirectory([]).paseo },
    );
    if (!read.ok) throw new Error("refused: " + read.reason);
    return [read.today, read.comingBack.ids, read.needsYou.rows.map((row) => row.kind === "todo" && [row.taskId, row.back]), read.suggestions.ids];
  }

  it.each([
    ["23:59 on the 28th in Los Angeles (07:59 UTC on the 29th): still coming back", "2026-12-29T07:59:00.000Z", "America/Los_Angeles", ["2026-12-28", [id(1), id(2)], [], []]],
    ["00:00 on the 29th in Los Angeles (08:00 UTC): back", "2026-12-29T08:00:00.000Z", "America/Los_Angeles", ["2026-12-29", [], [[id(1), { reason: "no_reply", watch: "Northwind" }]], [id(2)]]],
    ["00:00 on the 29th in Auckland (11:00 UTC on the 28th): back", "2026-12-28T11:00:00.000Z", "Pacific/Auckland", ["2026-12-29", [], [[id(1), { reason: "no_reply", watch: "Northwind" }]], [id(2)]]],
    ["23:59 on the 28th in Auckland (10:59 UTC on the 28th): still coming back", "2026-12-28T10:59:00.000Z", "Pacific/Auckland", ["2026-12-28", [id(1), id(2)], [], []]],
  ])("%s", async (_name, instant, zone, expected) => {
    expect(await readAt(instant, zone)).toEqual(expected);
  });
});
