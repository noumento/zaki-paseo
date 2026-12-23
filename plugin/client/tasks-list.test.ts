// BT-5c/T-0132 (UI-5, TSK-6): the Tasks tab's list logic. Fixture tasks pass the shared task schema and
// fixture today.read answers pass the call's own output schema, so nothing here is a shape the server
// cannot send. The chips read the server's states and never recompute one: the fixtures hold tasks
// whose due date or session would make a client-side guess differ from the server's answer.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type Task, type TaskStatus, taskSchema, TASK_STATUSES } from "../shared/tasks";
import { type TodayReadOutput, todayReadRpc, TODAY_REFUSALS } from "../shared/today-rpc";
import { cardsFor, settleRead, startReads } from "./sort-session";
import { SPACE } from "./ui/look";
import {
  actionLayout,
  addDays,
  chatTarget,
  chipCounts,
  chipRows,
  DUE_GROUPS,
  dueGroup,
  groupDay,
  groupTasks,
  previewActions,
  rowState,
  SET_ASIDE_CHIPS,
  shownChip,
  STATE_CHIPS,
  TASK_CHIPS,
  taskStates,
} from "./tasks-list";

const NOTE = "sources/notion/20261203T100000Z-0a1b2c3d/meeting-notes.md";

function task(id: string, status: TaskStatus, over: Partial<Task> = {}): Task {
  return taskSchema.parse({
    id,
    title: "Task " + id,
    status,
    created: "2026-12-03T10:00:00.000Z",
    updated: "2026-12-03T10:00:00.000Z",
    due: null,
    sources: [{ note: NOTE, link: "https://www.notion.so/abc", quote: "Can you send it?", author: "Dot" }],
    related: [],
    session: null,
    rejectReason: null,
    rejectNote: null,
    project: null,
    proposed_project: null,
    brief: "Acme asked.",
    nextStep: "Draft the email.",
    ...over,
  });
}

const due = (date: string) => ({ date, wording: "by " + date });

const row = (taskId: string, agentId: string | null) => ({
  kind: "session" as const,
  taskId,
  title: "Task " + taskId,
  why: null,
  source: "Notion",
  created: "2026-12-03T10:00:00.000Z",
  due: null,
  agentId,
});

/** A today.read answer as the server sends it: parsed by the call's own output schema. */
function todayAnswer(over: {
  today?: string;
  states?: { id: string; state: "needs-you" | "zaki-on-it" | "ready-to-review" | "ready-for-you" | null }[];
  needsYou?: ReturnType<typeof row>[];
  zakiOnIt?: ReturnType<typeof row>[];
  readyToReview?: ReturnType<typeof row>[];
}): TodayReadOutput {
  const needsYou = over.needsYou ?? [];
  const zakiOnIt = over.zakiOnIt ?? [];
  const readyToReview = over.readyToReview ?? [];
  return todayReadRpc.output.parse({
    ok: true,
    today: over.today ?? "2026-12-06",
    needsYou: { count: needsYou.length, rows: needsYou },
    zakiOnIt: { count: zakiOnIt.length, rows: zakiOnIt },
    readyToReview: { count: readyToReview.length, rows: readyToReview },
    suggestions: { count: 0, ids: [], sources: [] },
    doneToday: { count: 0, ids: [] },
    comingBack: { count: 0, ids: [] },
    asks: { status: "valid", message: null },
    taskStates: over.states ?? [],
  });
}

const REFUSED: TodayReadOutput = { ok: false, reason: "sessions-unavailable", message: TODAY_REFUSALS["sessions-unavailable"] };

describe("due groups (UI-5: by due date in his local time)", () => {
  it("DUE_GROUPS lists Overdue, Today, This week, Later and No date in order", () => {
    expect([...DUE_GROUPS]).toEqual(["overdue", "today", "this-week", "later", "no-date"]);
  });

  it.each([
    ["yesterday", "2026-12-05", "overdue"],
    ["today", "2026-12-06", "today"],
    ["tomorrow", "2026-12-07", "this-week"],
    ["day 7", "2026-12-13", "this-week"],
    ["day 8", "2026-12-14", "later"],
    ["no date", null, "no-date"],
  ] as const)("dueGroup puts a task due %s in its group", (_arm, date, group) => {
    expect(dueGroup(date, "2026-12-06")).toBe(group);
  });

  it.each([
    ["across a month end", "2026-11-28", 7, "2026-12-05"],
    ["across a year end", "2026-12-28", 7, "2027-01-04"],
    ["across a leap day", "2028-02-25", 7, "2028-03-03"],
  ] as const)("addDays counts days %s", (_arm, from, days, to) => {
    expect(addDays(from, days)).toBe(to);
  });

  it("dueGroup puts day 7 across a year end in This week and day 8 in Later", () => {
    expect([dueGroup("2027-01-04", "2026-12-28"), dueGroup("2027-01-05", "2026-12-28")]).toEqual(["this-week", "later"]);
  });

  // 22:30 UTC on the 6th is the 7th in his zone; the server says so. A client that took the UTC date would put
  // a task due on the 7th in This week.
  it("groupDay takes the server's local date when today.read answered, not the client's UTC date", () => {
    const now = new Date("2026-12-06T22:30:00.000Z");
    const day = groupDay(todayAnswer({ today: "2026-12-07" }), now);
    expect([day, dueGroup("2026-12-07", day)]).toEqual(["2026-12-07", "today"]);
  });

  it("groupDay falls back to the client's local calendar date when today.read was refused", () => {
    expect(groupDay(REFUSED, new Date(2026, 11, 6, 23, 30))).toBe("2026-12-06");
  });

  it("groupDay falls back to the client's local calendar date before today.read answers", () => {
    expect(groupDay(null, new Date(2026, 11, 6, 0, 15))).toBe("2026-12-06");
  });

  it("groupTasks gives each non-empty group its tasks, earliest due first, in group order", () => {
    const tasks = [
      task("t-000000000001", "todo", { due: due("2026-12-20") }),
      task("t-000000000002", "in_progress", { due: due("2026-12-06") }),
      task("t-000000000003", "todo"),
      task("t-000000000004", "todo", { due: due("2026-12-01") }),
      task("t-000000000005", "todo", { due: due("2026-12-09") }),
      task("t-000000000006", "todo", { due: due("2026-12-08") }),
      task("t-000000000007", "todo", { due: due("2026-11-30") }),
    ];
    expect(groupTasks(tasks, "2026-12-06").map((g) => [g.group, g.tasks.map((t) => t.id)])).toEqual([
      ["overdue", ["t-000000000007", "t-000000000004"]],
      ["today", ["t-000000000002"]],
      ["this-week", ["t-000000000006", "t-000000000005"]],
      ["later", ["t-000000000001"]],
      ["no-date", ["t-000000000003"]],
    ]);
  });

  it("groupTasks keeps the server's order among tasks due the same day", () => {
    const tasks = [task("t-00000000000b", "todo", { due: due("2026-12-08") }), task("t-00000000000a", "todo", { due: due("2026-12-08") })];
    expect(groupTasks(tasks, "2026-12-06").map((g) => g.tasks.map((t) => t.id))).toEqual([["t-00000000000b", "t-00000000000a"]]);
  });
});

describe("chips (UI-5: the server's states, never a client-side guess)", () => {
  // A to-do task due yesterday that the server did NOT mark Needs you: a due-date guess would.
  const OVERDUE_NOT_FLAGGED = task("t-000000000001", "todo", { due: due("2026-12-05") });
  // An in-progress task whose chat the server says finished: a "has a session, so Zaki is on it" guess would differ.
  const FINISHED = task("t-000000000002", "in_progress", { session: "agent-finished" });
  const WORKING = task("t-000000000003", "in_progress", { session: "agent-working" });
  const ASKING = task("t-000000000004", "in_progress", { session: "agent-asking" });
  const DUE_TODAY = task("t-000000000005", "todo", { due: due("2026-12-06") });
  const LATER = task("t-000000000006", "todo");
  const SUGGESTION = task("t-000000000007", "triage");
  const DONE = task("t-000000000008", "done");
  const REJECTED = task("t-000000000009", "rejected");
  const ALL = [OVERDUE_NOT_FLAGGED, FINISHED, WORKING, ASKING, DUE_TODAY, LATER, SUGGESTION, DONE, REJECTED];
  const ANSWER = todayAnswer({
    states: [
      { id: "t-000000000001", state: null },
      { id: "t-000000000002", state: "ready-to-review" },
      { id: "t-000000000003", state: "zaki-on-it" },
      { id: "t-000000000004", state: "needs-you" },
      { id: "t-000000000005", state: "needs-you" },
      { id: "t-000000000006", state: null },
      // A task the server classified that tasks.list no longer lists: neither shown nor counted.
      { id: "t-00000000000f", state: "needs-you" },
    ],
  });
  const STATES = taskStates(ANSWER);

  it("STATE_CHIPS are All, Needs you, Zaki is on it and Ready to review; Not for me and Done are set aside", () => {
    expect([[...STATE_CHIPS], [...SET_ASIDE_CHIPS]]).toEqual([
      ["all", "needs-you", "zaki-on-it", "ready-to-review"],
      ["not-for-me", "done"],
    ]);
  });

  it("taskStates is unknown when today.read was refused or has not answered", () => {
    expect([taskStates(REFUSED), taskStates(null)]).toEqual([null, null]);
  });

  it.each([
    ["all", ["t-000000000001", "t-000000000002", "t-000000000003", "t-000000000004", "t-000000000005", "t-000000000006"]],
    ["needs-you", ["t-000000000004", "t-000000000005"]],
    ["zaki-on-it", ["t-000000000003"]],
    ["ready-to-review", ["t-000000000002"]],
    ["not-for-me", ["t-000000000009"]],
    ["done", ["t-000000000008"]],
    ["new", ["t-000000000007"]],
  ] as const)("chipRows for %s shows the server's set", (chip, ids) => {
    expect(chipRows(ALL, STATES, chip).map((t) => t.id)).toEqual(ids);
  });

  it("chipCounts equal the rows each chip shows, never a count of a task tasks.list did not list", () => {
    expect(chipCounts(ALL, STATES)).toEqual({ all: 6, "needs-you": 2, "zaki-on-it": 1, "ready-to-review": 1, "not-for-me": 1, done: 1, new: 1 });
  });

  it("chipCounts gives the three state chips no count while the states are unknown", () => {
    expect(chipCounts(ALL, null)).toEqual({ all: 6, "needs-you": null, "zaki-on-it": null, "ready-to-review": null, "not-for-me": 1, done: 1, new: 1 });
  });

  // Ruling at the commit gate (S1): a selected state chip whose count is unknown shows All, never its empty sentence.
  it.each(["needs-you", "zaki-on-it", "ready-to-review"] as const)("shownChip falls back to All for %s while the states are unknown", (chip) => {
    expect(shownChip(chip, chipCounts(ALL, null))).toBe("all");
  });

  it("shownChip keeps a state chip once the states are known, and a set-aside chip either way", () => {
    expect([shownChip("needs-you", chipCounts(ALL, STATES)), shownChip("done", chipCounts(ALL, null)), shownChip("not-for-me", chipCounts(ALL, null))]).toEqual([
      "needs-you",
      "done",
      "not-for-me",
    ]);
  });

  it("chipRows shows nothing under a state chip while the states are unknown", () => {
    expect(["needs-you", "zaki-on-it", "ready-to-review"].map((chip) => chipRows(ALL, null, chip as "needs-you").length)).toEqual([0, 0, 0]);
  });

  it.each([
    ["an overdue to-do the server did not flag", OVERDUE_NOT_FLAGGED, "todo"],
    ["a to-do the server flagged", DUE_TODAY, "needs-you"],
    ["a finished chat", FINISHED, "ready-to-review"],
    ["a working chat", WORKING, "zaki-on-it"],
    ["a suggestion", SUGGESTION, "new"],
    ["a done task", DONE, "done"],
    ["a rejected task", REJECTED, "not-for-me"],
  ] as const)("rowState names %s", (_arm, subject, state) => {
    expect(rowState(subject, STATES)).toBe(state);
  });

  it("rowState gives an in-progress task with no state no word, and a to-do task its status word, while the states are unknown", () => {
    expect([rowState(WORKING, null), rowState(LATER, null)]).toEqual([null, "todo"]);
  });

  it("rowState gives an in-progress task the server placed in no section no word", () => {
    const noChat = task("t-00000000000c", "in_progress");
    expect(rowState(noChat, taskStates(todayAnswer({ states: [{ id: "t-00000000000c", state: null }] })))).toBeNull();
  });
});

// TRU-4, UI-5 (BT-5i/T-0263): a To do task the server says is Ready for you shows that word and sits under the Ready
// to review chip beside finished chats. The client never reads the drafts key: a prepared task the server placed in
// no section is plain To do.
describe("chips: a prepared task is Ready for you (TRU-4)", () => {
  const KEY = ["reply-to-sam.md", "what-i-did.md"];
  const PREPARED = task("t-000000000011", "todo", { drafts: KEY, due: due("2026-12-06") });
  const FINISHED = task("t-000000000012", "in_progress", { session: "agent-finished" });
  const UNPLACED = task("t-000000000013", "todo", { drafts: KEY });
  const ASKING = task("t-000000000014", "todo", { due: due("2026-12-05") });
  const ALL = [PREPARED, FINISHED, UNPLACED, ASKING];
  const STATES = taskStates(
    todayAnswer({
      states: [
        { id: "t-000000000011", state: "ready-for-you" },
        { id: "t-000000000012", state: "ready-to-review" },
        { id: "t-000000000013", state: null },
        { id: "t-000000000014", state: "needs-you" },
      ],
    }),
  );

  it("rowState names a task the server placed as Ready for you, and a prepared task it placed nowhere To do", () => {
    expect([rowState(PREPARED, STATES), rowState(UNPLACED, STATES), rowState(FINISHED, STATES)]).toEqual(["ready-for-you", "todo", "ready-to-review"]);
  });

  it("the Ready to review chip shows Ready for you tasks beside finished chats, and Needs you shows neither", () => {
    expect([chipRows(ALL, STATES, "ready-to-review").map((t) => t.id), chipRows(ALL, STATES, "needs-you").map((t) => t.id)]).toEqual([
      ["t-000000000011", "t-000000000012"],
      ["t-000000000014"],
    ]);
  });

  it("chipCounts counts a Ready for you task under Ready to review", () => {
    expect(chipCounts(ALL, STATES)).toEqual({ all: 4, "needs-you": 1, "zaki-on-it": 0, "ready-to-review": 2, "not-for-me": 0, done: 0, new: 0 });
  });

  it("a Ready for you task offers Hand to Zaki, as any task in To do", () => {
    expect(previewActions(PREPARED, null).map((action) => action.kind)).toEqual(["start", "done", "edit"]);
  });
});

describe("open chat (UI-5, the T-0130 rows' agentId)", () => {
  const ANSWER = todayAnswer({
    states: [
      { id: "t-000000000001", state: "needs-you" },
      { id: "t-000000000002", state: "zaki-on-it" },
      { id: "t-000000000003", state: "ready-to-review" },
      { id: "t-000000000004", state: "ready-to-review" },
    ],
    needsYou: [row("t-000000000001", "agent-a")],
    zakiOnIt: [row("t-000000000002", "agent-b")],
    readyToReview: [row("t-000000000003", "agent-c"), row("t-000000000004", null)],
  });

  it.each([
    ["Needs you", "t-000000000001", "agent-a"],
    ["Zaki is on it", "t-000000000002", "agent-b"],
    ["Ready to review", "t-000000000003", "agent-c"],
    ["Ready to review with no chat tied both ways", "t-000000000004", null],
    ["a task in no section", "t-000000000005", null],
  ] as const)("chatTarget for a %s row", (_arm, id, agent) => {
    expect(chatTarget(id, ANSWER)).toBe(agent);
  });

  it("chatTarget never names the session from the task file when today.read was refused", () => {
    expect(chatTarget("t-000000000001", REFUSED)).toBeNull();
  });
});

describe("preview actions (TSK-6: only the moves the server allows)", () => {
  const ANSWERED = todayAnswer({});
  const WITH_CHAT = todayAnswer({ states: [{ id: "t-000000000001", state: "zaki-on-it" }], zakiOnIt: [row("t-000000000001", "agent-a")] });
  const NO_CHAT = todayAnswer({ states: [{ id: "t-000000000001", state: "ready-to-review" }], readyToReview: [row("t-000000000001", null)] });
  const RUNNING = task("t-000000000001", "in_progress", { session: "agent-a" });

  it.each([
    ["a suggestion", task("t-000000000001", "triage"), ANSWERED, [{ kind: "keep", target: "todo" }, { kind: "start" }, { kind: "reject" }, { kind: "edit" }]],
    ["a to-do task", task("t-000000000001", "todo"), ANSWERED, [{ kind: "start" }, { kind: "done", target: "done" }, { kind: "edit" }]],
    ["an in-progress task with a chat", RUNNING, WITH_CHAT, [{ kind: "open-chat", agentId: "agent-a" }, { kind: "done", target: "done" }]],
    ["an in-progress task today.read gave no chat to open", RUNNING, NO_CHAT, [{ kind: "done", target: "done" }, { kind: "back-to-todo", target: "todo" }]],
    ["a done task", task("t-000000000001", "done"), null, [{ kind: "back-to-todo", target: "todo" }]],
    ["a rejected task", task("t-000000000001", "rejected"), null, [{ kind: "back-to-suggestions", target: "triage" }]],
  ] as const)("previewActions for %s", (_arm, subject, today, actions) => {
    expect(previewActions(subject, today)).toEqual(actions);
  });

  // Ruling at the commit gate (S2): while the states are unknown, a chat may still be running; Back to To do would
  // clear its link and orphan it, so it is offered only once today.read has answered and named no chat.
  it.each([
    ["before today.read answers", null],
    ["when today.read was refused", REFUSED],
  ] as const)("previewActions offers an in-progress task only Done %s", (_arm, today) => {
    expect(previewActions(RUNNING, today)).toEqual([{ kind: "done", target: "done" }]);
  });

  it("previewActions opens the chat the server named, not the session in the task file", () => {
    const subject = task("t-000000000001", "in_progress", { session: "agent-from-file" });
    const today = todayAnswer({ states: [{ id: "t-000000000001", state: "needs-you" }], needsYou: [row("t-000000000001", "agent-from-server")] });
    expect(previewActions(subject, today)[0]).toEqual({ kind: "open-chat", agentId: "agent-from-server" });
  });

  it("previewActions never moves a task into in progress, across every status", () => {
    const targets = TASK_STATUSES.flatMap((status) => previewActions(task("t-000000000001", status), ANSWERED).map((a): string | null => ("target" in a ? a.target : null)));
    expect([targets.filter((t) => t !== null).length > 0, targets.filter((t) => t === "in_progress")]).toEqual([true, []]);
  });
});

// UI-18 (the T-0116 rule; orchestrator ruling at the plan gate): the Tasks view imports no Markdown, so task-file
// text (titles, quotes, why, next step) reaches the screen only as plain Text. A related brain page is drawn by
// brain-body.tsx, the brain view's renderer. One matcher serves the planted controls and the real file.
const CLIENT_DIR = dirname(fileURLToPath(import.meta.url));

/** True when the source names Markdown outside a comment: an import of it, a namespace use or a JSX tag. */
function namesMarkdown(source: string): boolean {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  return /\bMarkdown\b/.test(code);
}

describe("the Tasks view renders task-file text as plain text (UI-18)", () => {
  it("namesMarkdown flags each way a file could draw Markdown", () => {
    expect([
      namesMarkdown('import { Markdown } from "@getpaseo/plugin/client/ui";'),
      namesMarkdown('import { TextInput, Markdown as M } from "@getpaseo/plugin/client/ui";'),
      namesMarkdown("const x = <UI.Markdown>{quote}</UI.Markdown>;"),
    ]).toEqual([true, true, true]);
  });

  it("namesMarkdown clears a comment and a renderer imported from elsewhere", () => {
    expect([
      namesMarkdown("// this file imports no Markdown\nconst a = 1;"),
      namesMarkdown("/* no Markdown */ const a = 1;"),
      namesMarkdown('import { BrainPageBody } from "./brain-body";'),
    ]).toEqual([false, false, false]);
  });

  it("tasks-view.tsx names no Markdown and draws a related page through brain-body", () => {
    const source = readFileSync(join(CLIENT_DIR, "tasks-view.tsx"), "utf8");
    expect([source.includes('from "./brain-body"'), namesMarkdown(source)]).toEqual([true, false]);
  });
});

// BT-5c/T-0163 (UI-5, UI-19, screenshot 04): chips that fit, the actions with a "⋯" menu, and Sort's brain cards.
describe("the Tasks tab as screenshot 04 lays it out (T-0163)", () => {
  it("TASK_CHIPS draws compact chips in a row that wraps (UI-5, UI-19)", () => {
    expect(TASK_CHIPS).toEqual({
      row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.xs },
      chip: { paddingHorizontal: SPACE.s },
    });
  });

  /** True when the code (comments left out) holds a horizontal ScrollView, which scrolls the chips sideways. */
  const scrollsSideways = (source: string): boolean => /<ScrollView\b[^>]*\bhorizontal\b/.test(source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, ""));

  it("scrollsSideways flags a horizontal ScrollView and clears a vertical one and a comment", () => {
    expect([
      scrollsSideways("<ScrollView horizontal showsHorizontalScrollIndicator={false}>"),
      scrollsSideways("<ScrollView contentContainerStyle={s.row} horizontal>"),
      scrollsSideways("<ScrollView style={s.list}>"),
      scrollsSideways("// no <ScrollView horizontal> here"),
    ]).toEqual([true, true, false, false]);
  });

  it("tasks-view.tsx scrolls no chips sideways, draws its brain cards through cardsFor and shows no page label", () => {
    const source = readFileSync(join(CLIENT_DIR, "tasks-view.tsx"), "utf8");
    expect([scrollsSideways(source), /import \{[^}]*\bcardsFor\b[^}]*\} from "\.\/sort-session"/.test(source), source.includes("page.label")]).toEqual([false, true, false]);
  });

  const ANSWERED = todayAnswer({});
  const WITH_CHAT = todayAnswer({ states: [{ id: "t-000000000001", state: "zaki-on-it" }], zakiOnIt: [row("t-000000000001", "agent-a")] });
  const NO_CHAT = todayAnswer({ states: [{ id: "t-000000000001", state: "ready-to-review" }], readyToReview: [row("t-000000000001", null)] });
  const RUNNING = task("t-000000000001", "in_progress", { session: "agent-a" });

  it.each([
    ["a suggestion", task("t-000000000001", "triage"), ANSWERED, [{ kind: "keep", target: "todo" }, { kind: "start" }, { kind: "reject" }], ["edit", "project"]],
    ["a to-do task", task("t-000000000001", "todo"), ANSWERED, [{ kind: "start" }, { kind: "done", target: "done" }], ["edit", "project"]],
    ["an in-progress task with a chat", RUNNING, WITH_CHAT, [{ kind: "open-chat", agentId: "agent-a" }, { kind: "done", target: "done" }], ["project"]],
    ["an in-progress task with no chat to open", RUNNING, NO_CHAT, [{ kind: "done", target: "done" }, { kind: "back-to-todo", target: "todo" }], ["project"]],
    ["an in-progress task before today.read answers", RUNNING, null, [{ kind: "done", target: "done" }], ["project"]],
    ["a done task", task("t-000000000001", "done"), null, [{ kind: "back-to-todo", target: "todo" }], ["project"]],
    ["a rejected task", task("t-000000000001", "rejected"), null, [{ kind: "back-to-suggestions", target: "triage" }], []],
  ] as const)("actionLayout for %s keeps every move as a button and puts Edit next step and Project behind the menu (UI-5, TSK-6)", (_arm, subject, today, buttons, menu) => {
    expect(actionLayout(previewActions(subject, today), subject.status)).toEqual({ buttons, menu });
  });

  it("the preview's brain cards show each page's kind, title and short line once read, and its name, never a file name, while waiting", () => {
    const page = (type: string, title: string) => ["---", "type: " + type, "title: " + title, "---", "", "<!-- zaki:summary -->", title + " runs the deal", "", "## State", "", "## Open threads", "", "## Timeline", "", "- 2026-11-30 [gmail](../../sources/gmail/20261130T091500Z-4e5f6a7b/3a2d03fd-217f-8000-b1c2-d3e4f5a60719.md) Asked.", ""].join("\n");
    const subject = task("t-000000000001", "todo", { related: [{ type: "company", page: "mytos.md" }, { type: "person", page: "dot-dummling.md" }] });
    const other = task("t-000000000002", "todo", { related: subject.related });
    const reads = settleRead(
      settleRead(startReads(subject), subject.id, "0|company/mytos.md", { kind: "answer", answer: { ok: true, text: page("company", "Mytos"), truncated: false } }),
      other.id,
      "1|person/dot-dummling.md",
      { kind: "answer", answer: { ok: true, text: page("person", "Dot Dummling"), truncated: false } },
    );
    expect(cardsFor(subject, reads).map(({ card, canOpen }) => [card.kind, card.title, card.summary, canOpen])).toEqual([
      ["Company", "Mytos", "Mytos runs the deal", true],
      ["Person", "dot-dummling", "Reading...", false],
    ]);
  });
});

// BT-5c/T-0163 rt1 S2 and S3: the screen hands both views the display names, and the Tasks view draws its chips with TASK_CHIPS.
describe("the Tasks tab's wiring (T-0163 rt1)", () => {
  const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  /** True when the named element's own tag (up to its "/>") is given names={sourceDisplayNames(connectors.list)}. */
  const getsNames = (source: string, element: string): boolean => {
    const tag = new RegExp("<" + element + "\\b[\\s\\S]*?\\/>").exec(code(source));
    return tag !== null && tag[0].includes("names={sourceDisplayNames(connectors.list)}");
  };
  /** True when the chips' row and each chip use TASK_CHIPS. */
  const usesTaskChips = (source: string): boolean => /<View style=\{TASK_CHIPS\.row\}>/.test(code(source)) && /TASK_CHIPS\.chip\]/.test(code(source));

  it("getsNames finds the prop on its own element only, and clears the old names and a comment", () => {
    expect([
      getsNames('<TasksView key="t" names={sourceDisplayNames(connectors.list)} />', "TasksView"),
      getsNames('<TasksView onOpenPage={(a) => open(a)} names={sourceDisplayNames(connectors.list)} />', "TasksView"),
      getsNames('<TasksView key="t" names={sourceNames(connectors.list)} />', "TasksView"),
      getsNames('<TasksView key="t" />\n<SortView names={sourceDisplayNames(connectors.list)} />', "TasksView"),
      getsNames('// <TasksView names={sourceDisplayNames(connectors.list)} />', "TasksView"),
    ]).toEqual([true, true, false, false, false]);
  });

  it("usesTaskChips finds the row and the chip style and clears a row without them", () => {
    expect([
      usesTaskChips("<View style={TASK_CHIPS.row}>\nstyle={[a, TASK_CHIPS.chip]}"),
      usesTaskChips("<View style={s.chipRow}>\nstyle={[a, TASK_CHIPS.chip]}"),
      usesTaskChips("<View style={TASK_CHIPS.row}>\nstyle={[a]}"),
    ]).toEqual([true, false, false]);
  });

  it("zaki-screen.tsx hands Tasks and Sort the display names, and tasks-view.tsx draws its chips with TASK_CHIPS", () => {
    const screen = readFileSync(join(CLIENT_DIR, "zaki-screen.tsx"), "utf8");
    const view = readFileSync(join(CLIENT_DIR, "tasks-view.tsx"), "utf8");
    expect([getsNames(screen, "TasksView"), getsNames(screen, "SortView"), usesTaskChips(view)]).toEqual([true, true, true]);
  });
});
