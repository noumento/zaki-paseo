// BT-6d/T-0312 (UI-31, UI-32): Not now, the Coming back filter and what a set-aside task offers. Fixture tasks pass the
// shared task schema and today.read answers pass the call's own output schema, so nothing here is a shape the server
// cannot send. Whether a task is coming back comes from comeBackOf (TSK-19) on the day the due groups use; the
// fixtures hold tasks whose status or day would make a wider or narrower rule give a different set.
import { describe, expect, it } from "vitest";
import { type ComeBackKey, type Task, type TaskStatus, taskSchema } from "../shared/tasks";
import { tasksSetAsideRpc } from "../shared/tasks-rpc";
import { type TodayReadOutput, todayReadRpc, TODAY_REFUSALS } from "../shared/today-rpc";
import {
  addMonth,
  chosenDay,
  comeBackActions,
  DEFAULT_WHEN,
  gridStart,
  isComingBack,
  listRows,
  panelStart,
  replyTarget,
  setAsideInput,
  shownComeBack,
  shownListChip,
  splitComingBack,
  watchGuess,
  WHEN_CHOICES,
  whenDays,
} from "./come-back-list";
import { chipCounts, previewActions, taskStates } from "./tasks-list";

const NOTE = "sources/notion/20261203T100000Z-0a1b2c3d/meeting-notes.md";
const REPLY_NOTE = "sources/gmail/20261227T100000Z-0a1b2c3e/northwind-reply.md";
const SET = "2026-12-22T10:00:00.000Z";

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

const aside = (on: string, watch: string | null = null, reply?: ComeBackKey["reply"]): { come_back: ComeBackKey } => ({
  come_back: reply === undefined ? { on, watch, set: SET } : { on, watch, set: SET, reply },
});

const REPLY_SOURCES = [
  { note: NOTE, link: "https://www.notion.so/abc", quote: "Can you send it?", author: "Dot" },
  { note: REPLY_NOTE, link: "https://mail.example.com/m/northwind", quote: "Paid on Friday.", author: "Northwind" },
];

/** A today.read answer as the server sends it: parsed by the call's own output schema. */
function todayAnswer(states: { id: string; state: "needs-you" | "zaki-on-it" | "ready-to-review" | null }[], today = "2026-12-28"): TodayReadOutput {
  return todayReadRpc.output.parse({
    ok: true,
    today,
    needsYou: { count: 0, rows: [] },
    zakiOnIt: { count: 0, rows: [] },
    readyToReview: { count: 0, rows: [] },
    suggestions: { count: 0, ids: [], sources: [] },
    doneToday: { count: 0, ids: [] },
    comingBack: { count: 0, ids: [] },
    asks: { status: "valid", message: null },
    taskStates: states,
  });
}
const REFUSED: TodayReadOutput = { ok: false, reason: "sessions-unavailable", message: TODAY_REFUSALS["sessions-unavailable"] };

const DAY = "2026-12-28";
// Given out of day order, so the Coming back order is the filter's own.
const LATER_SUGGESTION = task("t-000000000002", "triage", aside("2026-12-30"));
const COMING_TODO = task("t-000000000001", "todo", aside("2026-12-29", "Northwind"));
const BACK_TODAY = task("t-000000000003", "todo", aside(DAY, "Contoso"));
const BACK_BY_REPLY = task("t-000000000004", "todo", { sources: REPLY_SOURCES, ...aside("2026-12-31", "Northwind", { at: "2026-12-27T09:00:00.000Z", note: REPLY_NOTE }) });
const PLAIN_TODO = task("t-000000000005", "todo");
const DONE_WITH_KEY = task("t-000000000006", "done", aside("2026-12-31"));
const RUNNING_WITH_KEY = task("t-000000000007", "in_progress", { session: "agent-a", ...aside("2026-12-31") });
const BACK_SUGGESTION = task("t-000000000008", "triage", aside("2026-12-27"));
const PLAIN_SUGGESTION = task("t-000000000009", "triage");
const ALL = [LATER_SUGGESTION, COMING_TODO, BACK_TODAY, BACK_BY_REPLY, PLAIN_TODO, DONE_WITH_KEY, RUNNING_WITH_KEY, BACK_SUGGESTION, PLAIN_SUGGESTION];
const ids = (tasks: readonly Task[]) => tasks.map((t) => t.id);
/** A meeting's task, the one kind with no source (TSK-16). */
const MEETING_TASK = task("t-000000000012", "todo", { sources: [], meeting: { connector: "gcal", event: "evt-1", occurrence: null, date: "2026-12-29", title: "Acme sync" } });

describe("the Coming back filter (UI-32)", () => {
  it("splitComingBack takes out exactly the suggestions and to-do tasks still coming back, earliest day first", () => {
    const split = splitComingBack(ALL, DAY);
    expect([ids(split.comingBack), ids(split.listed)]).toEqual([
      ["t-000000000001", "t-000000000002"],
      ["t-000000000003", "t-000000000004", "t-000000000005", "t-000000000006", "t-000000000007", "t-000000000008", "t-000000000009"],
    ]);
  });

  it.each([
    ["the day before its day", "2026-12-28", true],
    ["on its day", "2026-12-29", false],
    ["after its day", "2026-12-30", false],
  ] as const)("isComingBack for a task due back on 29 Dec, %s", (_arm, day, coming) => {
    expect(isComingBack(COMING_TODO, day)).toBe(coming);
  });

  it.each([
    ["a done task", DONE_WITH_KEY],
    ["an in-progress task", RUNNING_WITH_KEY],
    ["a rejected task", task("t-000000000010", "rejected", aside("2026-12-31"))],
  ] as const)("isComingBack leaves out %s whatever its key says (R2)", (_arm, subject) => {
    expect(isComingBack(subject, DAY)).toBe(false);
  });

  it("listRows under All, New and Done leave coming-back tasks out and keep the tasks that are back", () => {
    const split = splitComingBack(ALL, DAY);
    expect(["all", "new", "done", "coming-back"].map((chip) => ids(listRows(split, null, chip as "all")))).toEqual([
      ["t-000000000003", "t-000000000004", "t-000000000005", "t-000000000007"],
      ["t-000000000008", "t-000000000009"],
      ["t-000000000006"],
      ["t-000000000001", "t-000000000002"],
    ]);
  });

  it("listRows under every state chip leave a coming-back task out even when today.read placed it there", () => {
    const states = taskStates(
      todayAnswer([
        { id: "t-000000000001", state: "needs-you" },
        { id: "t-000000000003", state: "needs-you" },
        { id: "t-000000000007", state: "zaki-on-it" },
      ]),
    );
    const split = splitComingBack(ALL, DAY);
    expect(["needs-you", "zaki-on-it", "ready-to-review"].map((chip) => ids(listRows(split, states, chip as "needs-you")))).toEqual([["t-000000000003"], ["t-000000000007"], []]);
  });

  it("shownListChip keeps Coming back while the states are unknown, and a state chip still falls back to All", () => {
    const counts = chipCounts(ALL, null);
    expect([shownListChip("coming-back", counts), shownListChip("needs-you", counts), shownListChip("done", counts)]).toEqual(["coming-back", "all", "done"]);
  });
});

describe("what a task offers beside its usual actions (UI-31, UI-32)", () => {
  const ANSWERED = todayAnswer([]);

  it.each([
    ["a suggestion", PLAIN_SUGGESTION, ANSWERED, [{ kind: "not-now" }]],
    ["a to-do task", PLAIN_TODO, ANSWERED, [{ kind: "not-now" }]],
    ["a to-do task while today.read has not answered", PLAIN_TODO, null, [{ kind: "not-now" }]],
    ["a to-do task that is back", BACK_TODAY, ANSWERED, [{ kind: "not-now" }]],
    ["a suggestion that is back", BACK_SUGGESTION, ANSWERED, [{ kind: "not-now" }]],
    ["a to-do task coming back", COMING_TODO, ANSWERED, [{ kind: "bring-back" }]],
    ["a suggestion coming back", LATER_SUGGESTION, ANSWERED, [{ kind: "bring-back" }]],
    ["an in-progress task ready to review", task("t-000000000011", "in_progress"), todayAnswer([{ id: "t-000000000011", state: "ready-to-review" }]), [{ kind: "not-now" }]],
    ["an in-progress task in no section", task("t-000000000011", "in_progress"), ANSWERED, [{ kind: "not-now" }]],
    ["an in-progress task Zaki is on", task("t-000000000011", "in_progress"), todayAnswer([{ id: "t-000000000011", state: "zaki-on-it" }]), []],
    ["an in-progress task that needs her", task("t-000000000011", "in_progress"), todayAnswer([{ id: "t-000000000011", state: "needs-you" }]), []],
    ["an in-progress task while today.read has not answered", task("t-000000000011", "in_progress"), null, []],
    ["an in-progress task while today.read was refused", task("t-000000000011", "in_progress"), REFUSED, []],
    ["a done task", task("t-000000000011", "done"), ANSWERED, []],
    ["a done task holding a key", DONE_WITH_KEY, ANSWERED, []],
    ["a rejected task", task("t-000000000011", "rejected"), ANSWERED, []],
  ] as const)("comeBackActions for %s", (_arm, subject, today, actions) => {
    expect(comeBackActions(subject, today, DAY)).toEqual(actions);
  });

  it("previewActions of a coming-back task are its usual actions, unchanged", () => {
    expect([previewActions(COMING_TODO, ANSWERED), previewActions(LATER_SUGGESTION, ANSWERED)]).toEqual([
      [{ kind: "start" }, { kind: "done", target: "done" }, { kind: "edit" }],
      [{ kind: "keep", target: "todo" }, { kind: "start" }, { kind: "reject" }, { kind: "edit" }],
    ]);
  });
});

describe("the Not now panel (UI-31)", () => {
  it("WHEN_CHOICES are Tomorrow, Next week, In a month and a day, with Next week chosen first", () => {
    expect([[...WHEN_CHOICES], DEFAULT_WHEN]).toEqual([["tomorrow", "next-week", "in-a-month", "a-day"], "next-week"]);
  });

  it.each([
    ["22 Dec", "2026-12-22", "2027-01-22"],
    ["31 Dec", "2026-12-31", "2027-01-31"],
    ["31 Jan", "2027-01-31", "2027-02-28"],
    ["31 Jan in a leap year", "2028-01-31", "2028-02-29"],
    ["31 Mar", "2027-03-31", "2027-04-30"],
    ["28 Feb", "2027-02-28", "2027-03-28"],
  ] as const)("addMonth from %s is the same date next month, or that month's last day", (_arm, date, next) => {
    expect(addMonth(date)).toBe(next);
  });

  it.each([
    ["the first source's author, not a later one's", task("t-000000000001", "todo", { sources: [{ ...REPLY_SOURCES[0], author: "Dot" }, { ...REPLY_SOURCES[1], author: "Sam" }] }), "Dot"],
    ["nothing when the first source names no author, even when a later one does", task("t-000000000001", "todo", { sources: [{ ...REPLY_SOURCES[0], author: null }, { ...REPLY_SOURCES[1], author: "Sam" }] }), null],
    ["nothing for an author written as unknown", task("t-000000000001", "todo", { sources: [{ ...REPLY_SOURCES[0], author: "Unknown" }] }), null],
    ["nothing for a task with no source", MEETING_TASK, null],
    ["at most 80 characters, with no space left at the end", task("t-000000000001", "todo", { sources: [{ ...REPLY_SOURCES[0], author: "A".repeat(79) + " " + "B".repeat(40) }] }), "A".repeat(79)],
    ["nothing for an author holding a direction mark", task("t-000000000001", "todo", { sources: [{ ...REPLY_SOURCES[0], author: "Dot\u202eevil" }] }), null],
  ] as const)("watchGuess is %s", (_arm, subject, guess) => {
    expect(watchGuess(subject)).toBe(guess);
  });

  it.each([
    ["ticked with the guess when there is one", PLAIN_TODO, { when: "next-week", picked: null, ticked: true, watch: "Dot" }],
    ["unticked and empty when there is none", MEETING_TASK, { when: "next-week", picked: null, ticked: false, watch: "" }],
  ] as const)("panelStart is %s", (_arm, subject, state) => {
    expect(panelStart(subject)).toEqual(state);
  });

  it.each([
    ["unticked", false, "Northwind", null],
    ["ticked with only spaces", true, "   ", null],
    ["ticked, trimmed", true, "  Northwind  ", "Northwind"],
  ] as const)("setAsideInput sends the id, the day and the watch %s, and never a status", (_arm, ticked, typed, watch) => {
    const input = setAsideInput("t-000000000001", "2026-12-29", ticked, typed);
    expect([input, tasksSetAsideRpc.input.parse(input)]).toEqual([
      { id: "t-000000000001", on: "2026-12-29", watch },
      { id: "t-000000000001", on: "2026-12-29", watch },
    ]);
  });
});

describe("the reply that brought a task back (UI-32)", () => {
  it("replyTarget opens the answering source's own link, not the task's first source", () => {
    expect(replyTarget(BACK_BY_REPLY)).toEqual({ kind: "web", url: "https://mail.example.com/m/northwind" });
  });

  it.each([
    ["a task back on its day", BACK_TODAY],
    ["a task with no key", PLAIN_TODO],
    ["a reply whose source has no openable link", task("t-000000000004", "todo", { sources: [REPLY_SOURCES[0], { ...REPLY_SOURCES[1], link: "https:///no-host" }], ...aside("2026-12-31", "Northwind", { at: "2026-12-27T09:00:00.000Z", note: REPLY_NOTE }) })],
  ] as const)("replyTarget is nothing for %s", (_arm, subject) => {
    expect(replyTarget(subject)).toBeNull();
  });
});

describe("the day each choice sends (UI-31)", () => {
  it("whenDays from 31 Dec are 1 Jan, 7 Jan and 31 Jan", () => {
    expect(whenDays("2026-12-31")).toEqual({ tomorrow: "2027-01-01", "next-week": "2027-01-07", "in-a-month": "2027-01-31" });
  });

  it.each([
    ["Next week as the panel opens", { when: "next-week", picked: null, ticked: false, watch: "" }, "2026-12-29"],
    ["Tomorrow", { when: "tomorrow", picked: "2027-02-14", ticked: false, watch: "" }, "2026-12-23"],
    ["In a month", { when: "in-a-month", picked: null, ticked: false, watch: "" }, "2027-01-22"],
    ["a day she picked", { when: "a-day", picked: "2027-02-14", ticked: false, watch: "" }, "2027-02-14"],
    ["a day before she picks one", { when: "a-day", picked: null, ticked: false, watch: "" }, null],
  ] as const)("chosenDay for %s", (_arm, state, on) => {
    expect(chosenDay(state, "2026-12-22")).toBe(on);
  });
});

describe("what the preview says of a set-aside task (UI-32)", () => {
  it.each([
    ["a to-do task coming back", COMING_TODO, { state: "coming_back", on: "2026-12-29", watch: "Northwind" }],
    ["a to-do task back on its day", BACK_TODAY, { state: "back", reason: "no_reply" }],
    ["a to-do task back by a reply", BACK_BY_REPLY, { state: "back", reason: "reply" }],
    ["a suggestion back as a reminder", BACK_SUGGESTION, { state: "back", reason: "reminder" }],
    ["a task with no key", PLAIN_TODO, null],
    ["a done task holding a key", DONE_WITH_KEY, null],
    ["an in-progress task holding a key", RUNNING_WITH_KEY, null],
  ] as const)("shownComeBack for %s", (_arm, subject, shown) => {
    expect(shownComeBack(subject, DAY)).toEqual(shown);
  });
});

describe("the month the day calendar opens on (UI-31)", () => {
  it.each([
    ["the month of tomorrow, on 22 Dec", "2026-12-22", "2026-12"],
    ["the next month, on the last day of one", "2026-12-31", "2027-01"],
  ] as const)("gridStart is %s", (_arm, day, month) => {
    expect(gridStart(day)).toBe(month);
  });
});
