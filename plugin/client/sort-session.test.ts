// BT-5c/T-0134 (UI-6, UI-7, UI-2): Sort mode's pass, its tally, its undo window and its words. Every
// sentence is pinned by equality, typed here by hand; fixture tasks pass the shared schema, so the pass is
// never tested on a task the server could not send.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginTheme } from "@getpaseo/plugin";
import { describe, expect, it } from "vitest";
import { REJECT_REASONS, type Task, type TaskStatus, taskSchema } from "../shared/tasks";
import { keyAction, SORT_KEYS } from "./sort-keys";
import { makeLook, NARROW_BELOW, READING_WIDTH, SPACE } from "./ui/look";
import {
  actionToast,
  BRAIN_CARD_WAITING,
  brainCard,
  CARD_SUMMARY_MAX,
  cardSummary,
  cardSummaryLines,
  cardKey,
  cardsFor,
  applyAction,
  applyUndo,
  canUndo,
  chooserFor,
  currentId,
  dueWords,
  handedNoChatLine,
  isDone,
  laterDayToast,
  laterDays,
  laterFor,
  laterPress,
  setAsideCall,
  setAsideLanded,
  undoneToast,
  keysHeld,
  knownAuthor,
  laterUndoneLine,
  openedAnswer,
  openFor,
  type Pass,
  type Reads,
  progressFill,
  progressLine,
  quoteAttribution,
  reasonChips,
  settleRead,
  SORT_COLUMNS,
  SORT_LABELS,
  sortColumnStyles,
  sourceParts,
  startPass,
  startReads,
  tallyLine,
  undoCall,
  viewKeyState,
} from "./sort-session";

const NOTE = "sources/gmail/20261203T100000Z-0a1b2c3d/term-sheet.md";
const T0 = 1_800_000_000_000;
/** BT-6d/T-0314: her local date for every pass (startPass leaves out suggestions coming back after it). */
const TODAY = "2026-12-22";

function task(n: number, status: TaskStatus = "triage", over: Partial<Task> = {}): Task {
  return taskSchema.parse({
    id: "t-00000000000" + n,
    title: "Task " + n,
    status,
    created: "2026-12-03T10:00:00.000Z",
    updated: "2026-12-03T10:00:00.000Z",
    due: null,
    sources: [{ note: NOTE, link: "https://mail.example.com/x", quote: "Can you send it?", author: "Dot" }],
    related: [],
    session: null,
    rejectReason: null,
    rejectNote: null,
    project: null,
    proposed_project: null,
    brief: "Acme asked for it.",
    nextStep: "Draft the email.",
    ...over,
  });
}

const id = (n: number) => "t-00000000000" + n;

/** A pass over suggestions 1, 2 and 3, from a list that also holds tasks in every other state. */
const three = () => startPass([task(1), task(7, "todo"), task(2), task(8, "rejected"), task(3), task(9, "done"), task(6, "in_progress")], TODAY);

const view = (pass: Pass) => [currentId(pass), progressLine(pass), isDone(pass)];

describe("sort session: one suggestion at a time (UI-6)", () => {
  it("sort session advances past Hand to Zaki, Keep and Not for me and counts each when they are chosen in turn", () => {
    let pass = three();
    const seen = [view(pass)];
    pass = applyAction(pass, id(1), "Task 1", "hand", T0);
    seen.push(view(pass));
    pass = applyAction(pass, id(2), "Task 2", "keep", T0);
    seen.push(view(pass));
    pass = applyAction(pass, id(3), "Task 3", "not_for_me", T0);
    seen.push(view(pass));
    expect([pass.total, seen, pass.tally]).toEqual([
      3,
      [
        [id(1), "1 of 3", false],
        [id(2), "2 of 3", false],
        [id(3), "3 of 3", false],
        [null, "3 of 3", true],
      ],
      { hand: 1, keep: 1, later: 0, not_for_me: 1 },
    ]);
  });

  it("sort session moves a Later to the end and ends a pass of only Laters when every remaining task was put off", () => {
    let pass = three();
    pass = applyAction(pass, id(1), "Task 1", "later", T0);
    const afterLater = [...view(pass), [...pass.queue]];
    pass = applyAction(pass, id(2), "Task 2", "keep", T0);
    pass = applyAction(pass, id(3), "Task 3", "later", T0);
    const end = [...view(pass), pass.tally, tallyLine(pass.tally)];
    // A pass of nothing but Laters also ends, under a cap so a broken end check cannot loop.
    let laters = startPass([task(4), task(5)], TODAY);
    for (let step = 0; step < 10 && !isDone(laters); step++) {
      const current = currentId(laters);
      if (current === null) break;
      laters = applyAction(laters, current, "x", "later", T0);
    }
    expect([afterLater, end, view(laters), laters.tally.later]).toEqual([
      [id(2), "2 of 3", false, [id(2), id(3), id(1)]],
      [null, "3 of 3", true, { hand: 0, keep: 1, later: 2, not_for_me: 0 }, "0 handed to Zaki, 1 kept, 2 for later, 0 not for me."],
      [null, "2 of 2", true],
      2,
    ]);
  });

  it("sort session offers TSK-7's six reasons as chips in plain words when Not for me asks why", () => {
    expect([reasonChips().map((chip) => chip.reason), reasonChips().map((chip) => chip.label)]).toEqual([
      [...REJECT_REASONS],
      ["Not mine", "Already done", "Not actionable", "Duplicate", "Wrong details", "Something else"],
    ]);
  });
});

describe("sort session: undo (UI-7)", () => {
  it("sort session offers Undo only inside the five-second window and sends the undo matching the action when undone", () => {
    const after = (action: "hand" | "keep" | "later" | "not_for_me") => applyAction(three(), id(1), "Task 1", action, T0);
    const keep = after("keep");
    const no = after("not_for_me");
    const later = after("later");
    const hand = after("hand");
    expect([
      [canUndo(three(), T0), canUndo(keep, T0), canUndo(keep, T0 + 4999), canUndo(keep, T0 + 5000), canUndo(keep, T0 + 60_000)],
      [canUndo(no, T0 + 4999), canUndo(later, T0 + 4999), canUndo(hand, T0), canUndo(hand, T0 + 1)],
      [keep.last && undoCall(keep.last), no.last && undoCall(no.last), later.last && undoCall(later.last), hand.last && undoCall(hand.last)],
    ]).toEqual([
      [false, true, true, false, false],
      [true, true, false, false],
      [{ id: id(1), action: "keep" }, { id: id(1), action: "not_for_me" }, null, null],
    ]);
  });

  it("sort session replaces the first action with the second when two are chosen in turn", () => {
    const first = applyAction(three(), id(1), "Task 1", "keep", T0);
    const second = applyAction(first, id(2), "Task 2", "not_for_me", T0 + 1000);
    expect([second.last, second.seq - first.seq, second.last && undoCall(second.last)]).toEqual([
      { action: "not_for_me", id: id(2), title: "Task 2", at: T0 + 1000 },
      1,
      { id: id(2), action: "not_for_me" },
    ]);
  });

  it("sort session puts an undone task back in front and takes it off the tally when an undo lands", () => {
    const kept = applyAction(applyAction(three(), id(1), "Task 1", "keep", T0), id(2), "Task 2", "not_for_me", T0);
    const undone = applyUndo(kept);
    const laterPass = applyAction(three(), id(1), "Task 1", "later", T0);
    const laterUndone = applyUndo(laterPass);
    expect([
      [...view(undone), [...undone.queue], undone.tally, undone.last, canUndo(undone, T0)],
      [...view(laterUndone), [...laterUndone.queue], [...laterUndone.later], laterUndone.tally.later],
    ]).toEqual([
      [id(2), "2 of 3", false, [id(2), id(3)], { hand: 0, keep: 1, later: 0, not_for_me: 0 }, null, false],
      [id(1), "1 of 3", false, [id(1), id(2), id(3)], [], 0],
    ]);
  });
});

describe("sort session: the Not for me chooser (UI-6)", () => {
  it("sort session closes the Not for me chooser and drops its note when the current task changes", () => {
    const open = { id: id(1), note: "meant for task 1" };
    const kept = applyAction(three(), id(1), "Task 1", "keep", T0);
    const laterPass = applyAction(three(), id(1), "Task 1", "later", T0);
    const undone = applyUndo(applyAction(applyAction(three(), id(1), "Task 1", "keep", T0), id(2), "Task 2", "keep", T0));
    expect([
      chooserFor(open, currentId(three())),
      chooserFor(null, currentId(three())),
      chooserFor(open, currentId(kept)),
      chooserFor(open, currentId(laterPass)),
      chooserFor({ id: id(3), note: "meant for task 3" }, currentId(undone)),
      chooserFor(open, null),
    ]).toEqual([open, null, null, null, null, null]);
  });
});

describe("sort session: words (UI-2)", () => {
  /** UI-2's words the main tabs never show, as whole words in any case, with a plural s. */
  const FORBIDDEN = /\b(gather|compile|run|cursor|triage|ontology|session|agent)s?\b/i;

  const later = task(1, "triage", { created: "2026-12-03T10:00:00.000Z" });

  /** Every sentence this module makes, with fixture text in its slots. */
  const sentences = () => [
    ...Object.values(SORT_LABELS),
    ...reasonChips().map((chip) => chip.label),
    tallyLine({ hand: 1, keep: 2, later: 0, not_for_me: 1 }),
    ...(["hand", "keep", "later", "not_for_me"] as const).map((action) => actionToast(action, "Task 1")),
    handedNoChatLine("Task 1", "Task: Task 1"),
    laterUndoneLine("Task 1"),
    laterDayToast("Task 1", "2026-12-23", TODAY),
    laterDayToast("Task 1", "2026-12-29", TODAY),
    progressLine(three()),
    quoteAttribution(sourceParts(later, { gmail: "Gmail" })),
    dueWords({ date: "2026-12-10", wording: "by Thursday" }, new Date("2026-12-06T12:00:00.000Z"), () => 0),
    BRAIN_CARD_WAITING,
  ];

  it("sort labels read as pinned and never name a pipeline word when every sentence is built", () => {
    const names = { gmail: "Gmail" };
    const offenders = ["Gather now", "compile ran", "a run", "the cursor", "Triage", "ontology", "Open session", "agents"];
    const nearMisses = ["brunch", "the agenda", "sessional", "running late"];
    expect([
      { ...SORT_LABELS },
      [
        actionToast("hand", "Task 1"),
        actionToast("keep", "Task 1"),
        actionToast("later", "Task 1"),
        actionToast("not_for_me", "Task 1"),
        handedNoChatLine("Task 1", "Task: Task 1"),
        laterUndoneLine("Task 1"),
      ],
      [quoteAttribution(sourceParts(later, names)), quoteAttribution(sourceParts(task(2, "triage", { sources: [{ ...later.sources[0], author: null }] }), {}))],
      // Matcher control: one offender per word is caught, near-misses are cleared, then the real sweep.
      offenders.filter((text) => FORBIDDEN.test(text)).length,
      nearMisses.filter((text) => FORBIDDEN.test(text)),
      sentences().length > 20,
      sentences().filter((text) => FORBIDDEN.test(text)),
    ]).toEqual([
      {
        heading: "Sorting suggestions",
        hand: "Hand to Zaki",
        keep: "Keep, I'll do it",
        later: "Later",
        notForMe: "Not for me",
        whyNot: "Why not?",
        note: "A note for Zaki (optional)",
        cancel: "Cancel",
        zakiWould: "Zaki would",
        fromYourBrain: "From your brain",
        brainHint: "Pages in your brain about this. Open one to read it.",
        openOriginal: "Open original",
        allSorted: "All sorted",
        backToToday: "Back to Today",
        undo: "Undo",
        openChat: "Open chat",
        empty: "No new suggestions to sort.",
        loading: "Reading your suggestions...",
        inABit: "In a bit",
        tomorrow: "Tomorrow",
        nextWeek: "Next week",
        pickDay: "Pick a day...",
        laterHint: "In a bit moves it to the end of this round. A day takes it out of sorting until then.",
        enterKey: "Enter",
        prevMonth: "Previous month",
        nextMonth: "Next month",
      },
      [
        'Handed "Task 1" to Zaki.',
        'Kept "Task 1". It is in To do.',
        'Moved "Task 1" to the end.',
        'Marked "Task 1" Not for me.',
        'Handed "Task 1" to Zaki. Its chat is in Paseo\'s sidebar: open the tab named "Task: Task 1".',
        '"Task 1" is back.',
      ],
      ["Dot, Gmail", "gmail"],
      8,
      [],
      true,
      [],
    ]);
  });
});

// BT-5c/T-0153 (UI-6, UI-8, UI-19): the card's tag, attribution, due words, progress bar, brain cards and held keys.
describe("sort session: the card as designed (UI-6, UI-19)", () => {
  const withAuthor = (author: string | null) => task(1, "triage", { sources: [{ note: NOTE, link: "https://mail.example.com/x", quote: "q", author }] });

  it("sort attribution drops an author left as unknown in any case and keeps a named author when the source names one", () => {
    const authors = ["unknown", "Unknown", " UNKNOWN ", null, "Dot", "Unknowns"];
    expect([
      authors.map(knownAuthor),
      authors.map((author) => quoteAttribution(sourceParts(withAuthor(author), { gmail: "Gmail" }))),
    ]).toEqual([
      [null, null, null, null, "Dot", "Unknowns"],
      ["Gmail", "Gmail", "Gmail", "Gmail", "Dot, Gmail", "Unknowns, Gmail"],
    ]);
  });

  it("sort progress reads 1 of 6 with an empty bar at the start, 6 of 6 on the last card and a full bar when all are sorted", () => {
    const six = startPass([1, 2, 3, 4, 5, 6].map((n) => task(n)), TODAY);
    const keepFirst = (pass: Pass) => applyAction(pass, currentId(pass) ?? "", "t", "keep", T0);
    const fifth = [1, 2, 3, 4, 5].reduce(keepFirst, six);
    const done = keepFirst(fifth);
    // A task put off with Later counts as seen, in the bar as in the line (T-0134: "2 of 3" after a Later).
    const putOff = applyAction(six, id(1), "Task 1", "later", T0);
    expect([
      [progressLine(six), progressFill(six)],
      [progressLine(fifth), progressFill(fifth)],
      [progressLine(done), progressFill(done), isDone(done)],
      [progressLine(putOff), progressFill(putOff)],
    ]).toEqual([
      ["1 of 6", 0],
      ["6 of 6", 5 / 6],
      ["6 of 6", 1, true],
      ["2 of 6", 1 / 6],
    ]);
  });

  it("sort due words read the calendar date as written and add the year only when it is not his current year", () => {
    const due = (date: string) => ({ date, wording: "by Thursday" });
    const west = () => -480;
    const east = () => 120;
    expect([
      dueWords(due("2026-12-10"), new Date("2026-12-06T12:00:00.000Z"), west),
      dueWords(due("2027-01-05"), new Date("2026-12-06T12:00:00.000Z"), west),
      // 23:30 UTC on 31 Dec is already 1 Jan 2027 on his clock two hours east.
      dueWords(due("2027-01-05"), new Date("2026-12-31T23:30:00.000Z"), east),
      dueWords(null, new Date("2026-12-06T12:00:00.000Z"), west),
    ]).toEqual(["Due 10 Dec", "Due 5 Jan 2027", "Due 5 Jan", ""]);
  });

  /** A page with the whole anatomy parseBrainPage requires: summary, State, Open threads and a one-row timeline. */
  const page = (type: string, title: string, summary: string) =>
    [
      "---",
      "type: " + type,
      "title: " + title,
      "---",
      "",
      "# " + title,
      "",
      "<!-- zaki:summary -->",
      summary,
      "Second line (observed)",
      "",
      "## State",
      "",
      "## Open threads",
      "",
      "## Timeline",
      "",
      "- 2026-11-30 [gmail](../../sources/gmail/20261130T091500Z-4e5f6a7b/3a2d03fd-217f-8000-b1c2-d3e4f5a60719.md) Asked.",
      "",
    ].join("\n");
  const PERSON = page("person", "Dot Dummling", "Runs the [Acme](../company/acme.md) deal (observed)");
  const MEETING = page("meeting", "Weekly IC · Thu 15:30", "Three deals on the agenda (inferred)");

  it("sort brain cards take each page's title, kind and summary from that page's read and name that page to open", () => {
    const related = [
      { type: "person", page: "dot-dummling.md" },
      { type: "meeting", page: "weekly-ic.md" },
    ];
    const cards = [
      brainCard(related[0], 0, { kind: "answer", answer: { ok: true, text: PERSON, truncated: false } }),
      brainCard(related[1], 1, { kind: "answer", answer: { ok: true, text: MEETING, truncated: false } }),
    ];
    expect(cards).toEqual([
      { key: "0|person/dot-dummling.md", type: "person", page: "dot-dummling.md", kind: "Person", title: "Dot Dummling", summary: "Runs the Acme deal" },
      { key: "1|meeting/weekly-ic.md", type: "meeting", page: "weekly-ic.md", kind: "Meeting", title: "Weekly IC · Thu 15:30", summary: "Three deals on the agenda" },
    ]);
  });

  it("sort brain cards show the page name without a file ending when the read is waiting, refused, unparsed or unreachable", () => {
    const page = { type: "project-note", page: "acme-plan.md" };
    expect([
      brainCard(page, 0, { kind: "waiting" }),
      brainCard(page, 0, { kind: "answer", answer: { ok: false, reason: "not-found" } }),
      brainCard(page, 0, { kind: "answer", answer: { ok: true, text: "no frontmatter", truncated: false } }),
      brainCard(page, 0, { kind: "unreachable", line: "Could not reach the Zaki plugin: down" }),
    ].map((card) => [card.kind, card.title, card.summary])).toEqual([
      ["Project note", "acme-plan", BRAIN_CARD_WAITING],
      ["Project note", "acme-plan", "This is not in the brain yet."],
      ["Project note", "acme-plan", ""],
      ["Project note", "acme-plan", "Could not reach the Zaki plugin: down"],
    ]);
  });

  // BT-5c/T-0161 (UI-6, UI-19): a card is short, its page summary cut to 80 characters.
  it("sort card summary keeps a summary of up to 80 characters and cuts a longer one at the last word that fits when it is too long", () => {
    const exact = "x".repeat(70) + " " + "y".repeat(9);
    const oneOver = "x".repeat(70) + " " + "y".repeat(10);
    const spaceAtCut = "c".repeat(10) + " " + "a".repeat(66) + " " + "b".repeat(10);
    const clause = "p".repeat(60) + "; " + "q".repeat(30);
    const oneWord = "z".repeat(120);
    const results = [cardSummary(exact), cardSummary(oneOver), cardSummary(spaceAtCut), cardSummary(clause), cardSummary(oneWord), cardSummary("Three deals on the agenda"), cardSummary("")];
    expect([CARD_SUMMARY_MAX, exact.length, oneOver.length, results, results.every((text) => text.length <= CARD_SUMMARY_MAX)]).toEqual([
      80,
      80,
      81,
      [exact, "x".repeat(70) + "...", "c".repeat(10) + " " + "a".repeat(66) + "...", "p".repeat(60) + "...", "z".repeat(77) + "...", "Three deals on the agenda", ""],
      true,
    ]);
  });

  it("sort card summaries are clamped to two lines only when the read answered with a page and show whole when it was refused, waiting, unreachable or for another suggestion", () => {
    const current = task(1, "triage", { related: [{ type: "person", page: "a.md" }, { type: "person", page: "b.md" }, { type: "person", page: "c.md" }, { type: "person", page: "d.md" }] });
    const keys = current.related.map((page, index) => cardKey(page, index));
    let reads: Reads | null = startReads(current);
    reads = settleRead(reads, current.id, keys[0], { kind: "answer", answer: { ok: true, text: page("person", "A", "Runs the Acme deal"), truncated: false } });
    reads = settleRead(reads, current.id, keys[1], { kind: "answer", answer: { ok: false, reason: "not-found" } });
    reads = settleRead(reads, current.id, keys[2], { kind: "unreachable", line: "Could not reach the Zaki plugin: down" });
    const other = { ...reads!, taskId: "t-other" };
    expect([
      [0, 1, 2, 3].map((index) => cardSummaryLines(current, reads, index)),
      cardSummaryLines(current, other, 0),
      cardsFor(current, reads)[1].canOpen,
    ]).toEqual([[2, undefined, undefined, undefined], undefined, true]);
  });

  it("sort brain cards cut an answered page's long summary and keep a long waiting or unreachable sentence whole when the card is built", () => {
    const long = "Runs the Acme deal and the Harbour lease and the Delta refinancing and the quarterly board pack";
    const unreachableLine = "Could not reach the Zaki plugin: " + "the daemon did not answer in time, ".repeat(3).trim();
    const related = { type: "person", page: "dot-dummling.md" };
    expect([
      long.length > CARD_SUMMARY_MAX,
      unreachableLine.length > CARD_SUMMARY_MAX,
      brainCard(related, 0, { kind: "answer", answer: { ok: true, text: page("person", "Dot Dummling", long), truncated: false } }).summary,
      brainCard(related, 0, { kind: "unreachable", line: unreachableLine }).summary,
    ]).toEqual([true, true, "Runs the Acme deal and the Harbour lease and the Delta refinancing and the...", unreachableLine]);
  });
});

describe("sort session: keys while a brain page is open (UI-8)", () => {
  it("sort keys do nothing while a brain page or the reason chooser is open and map every key to its action when neither is", () => {
    const press = (key: string, state: { chooserOpen: boolean; pageOpen: boolean; busy: boolean }) => keyAction({ key }, keysHeld(state));
    const idle = { chooserOpen: false, pageOpen: false, busy: false };
    const keys = Object.keys(SORT_KEYS);
    expect([
      keys.map((key) => press(key, idle)),
      keys.map((key) => press(key, { ...idle, pageOpen: true })),
      keys.map((key) => press(key, { ...idle, chooserOpen: true })),
      keys.map((key) => press(key, { ...idle, busy: true })),
    ]).toEqual([
      ["hand", "keep", "later", "not_for_me", "undo"],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
    ]);
  });
});

// BT-5c/T-0153 red-team S1 and S2 (ruled Blockers): the screen's wiring and its columns, as pure functions.
describe("sort session: brain cards and keys as the screen wires them (UI-6, UI-8)", () => {
  const page = (type: string, title: string) =>
    ["---", "type: " + type, "title: " + title, "---", "", "<!-- zaki:summary -->", title + " summary", "", "## State", "", "## Open threads", "", "## Timeline", "", "- 2026-11-30 [gmail](../../sources/gmail/20261130T091500Z-4e5f6a7b/3a2d03fd-217f-8000-b1c2-d3e4f5a60719.md) Asked.", ""].join("\n");
  const related = [
    { type: "person", page: "dot-dummling.md" },
    { type: "meeting", page: "weekly-ic.md" },
  ];
  const one = task(1, "triage", { related });
  const two = task(2, "triage", { related });
  const answerA = { ok: true as const, text: page("person", "Dot Dummling"), truncated: false };
  const answerB = { ok: true as const, text: page("meeting", "Weekly IC"), truncated: false };
  const keyA = cardKey(related[0], 0);
  const keyB = cardKey(related[1], 1);
  const answered = () => settleRead(settleRead(startReads(one), one.id, keyA, { kind: "answer", answer: answerA }), one.id, keyB, { kind: "answer", answer: answerB });

  it("sort reads start waiting for the current suggestion and drop an answer that lands for another suggestion", () => {
    const late = settleRead(startReads(two), one.id, keyA, { kind: "answer", answer: answerA });
    // Suggestion 2's own answer for its second page lands after the late one: its first page is still waiting.
    const ownAfterLate = settleRead(late, two.id, keyB, { kind: "answer", answer: answerB });
    expect([
      cardsFor(one, startReads(one)).map(({ card, canOpen }) => [card.key, card.summary, canOpen]),
      cardsFor(two, late).map(({ card, canOpen }) => [card.title, canOpen]),
      cardsFor(one, answered()).map(({ card, canOpen }) => [card.title, canOpen]),
      // Reads kept for suggestion 1 are not shown on suggestion 2's cards.
      cardsFor(two, answered()).map(({ card, canOpen }) => [card.title, canOpen]),
      settleRead(null, one.id, keyA, { kind: "answer", answer: answerA }),
      cardsFor(two, ownAfterLate).map(({ card, canOpen }) => [card.title, canOpen]),
    ]).toEqual([
      [
        [keyA, BRAIN_CARD_WAITING, false],
        [keyB, BRAIN_CARD_WAITING, false],
      ],
      [
        ["dot-dummling", false],
        ["weekly-ic", false],
      ],
      [
        ["Dot Dummling", true],
        ["Weekly IC", true],
      ],
      [
        ["dot-dummling", false],
        ["weekly-ic", false],
      ],
      null,
      [
        ["dot-dummling", false],
        ["Weekly IC", true],
      ],
    ]);
  });

  it("sort opens a card on its own read and closes the page when another suggestion becomes current", () => {
    const cards = cardsFor(one, answered());
    const openedB = { taskId: one.id, card: cards[1].card };
    const openedA = { taskId: one.id, card: cards[0].card };
    expect([
      openedAnswer(openedB, one.id, answered()),
      openedAnswer(openedA, one.id, answered()),
      openFor(openedB, one.id),
      openFor(openedB, two.id),
      openFor(openedB, null),
      openedAnswer(openedB, two.id, answered()),
      openedAnswer(openedB, one.id, startReads(one)),
    ]).toEqual([answerB, answerA, openedB, null, null, null, null]);
  });

  it("sort keys as the screen builds them do nothing while a page or the chooser is open on the current suggestion", () => {
    const cards = cardsFor(one, answered());
    const opened = { taskId: one.id, card: cards[0].card };
    const press = (state: Parameters<typeof viewKeyState>[0]) => Object.keys(SORT_KEYS).map((key) => keyAction({ key }, viewKeyState(state)));
    const idle = { choosing: null, opened: null, current: one.id, busy: false };
    const none = [null, null, null, null, null];
    expect([
      press(idle),
      press({ ...idle, opened }),
      press({ ...idle, choosing: { id: one.id, note: "zz" } }),
      press({ ...idle, busy: true }),
      // A page or chooser left from another suggestion is closed, so it holds nothing.
      press({ ...idle, opened, current: two.id }),
      press({ ...idle, choosing: { id: one.id, note: "" }, current: two.id }),
    ]).toEqual([["hand", "keep", "later", "not_for_me", "undo"], none, none, none, ["hand", "keep", "later", "not_for_me", "undo"], ["hand", "keep", "later", "not_for_me", "undo"]]);
  });
});

describe("sort session: columns (UI-19)", () => {
  const theme: PluginTheme = {
    colors: {
      surface0: "s0",
      surface1: "s1",
      surface2: "s2",
      border: "b",
      foreground: "f",
      foregroundMuted: "fm",
      accent: "a",
      accentForeground: "af",
      statusSuccess: "ss",
      statusWarning: "sw",
      statusDanger: "sd",
    },
  };
  const wide = makeLook(theme, { compact: false, platform: "web" }, 1200);
  const narrow = makeLook(theme, { compact: false, platform: "web" }, 400);

  it("sort columns let the reading column shrink below a readable maximum and keep the brain column whole at the narrow threshold", () => {
    // At the narrowest side-by-side width, the screen's padding, both columns' padding, the rail's minimum and the divider leave the card this much.
    const cardAtThreshold = NARROW_BELOW - 2 * SPACE.xl - 4 * SPACE.xl - SORT_COLUMNS.railWidth - 1;
    expect([SORT_COLUMNS.railWidth, cardAtThreshold >= 320]).toEqual([240, true]);
  });

  // BT-5c/T-0161 (UI-6, UI-19): the brain column takes the rest of the row, from 240 up to a readable width.
  it("sort columns keep the reading column at a readable width and grow the brain column from 240 to 640 with no flex key when the window is wide", () => {
    const { reading, rail } = sortColumnStyles(wide);
    expect([reading, rail, "flex" in reading, "flex" in rail, SORT_COLUMNS.railMax]).toStrictEqual([
      { minWidth: 0, padding: SPACE.xl, gap: SPACE.m, flexGrow: 0, flexShrink: 1, flexBasis: READING_WIDTH, maxWidth: READING_WIDTH },
      { minWidth: 240, padding: SPACE.xl, gap: SPACE.m, flexGrow: 1, flexShrink: 0, flexBasis: 240, maxWidth: 640 },
      false,
      false,
      640,
    ]);
  });

  it("sort columns stack as plain columns with the reading column capped when the window is narrow", () => {
    const { reading, rail } = sortColumnStyles(narrow);
    expect([narrow.narrow, rail === narrow.styles.column, reading]).toStrictEqual([
      true,
      true,
      { flex: 1, minWidth: 0, padding: SPACE.l, gap: SPACE.m, flexShrink: 1, maxWidth: READING_WIDTH },
    ]);
  });

  it("sort view draws the brain column with sortColumnStyles, a hint and clamped page summaries and never as a fixed Column when its source is read", () => {
    const view = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "sort-view.tsx"), "utf8");
    const FIXED_COLUMN = /<Column\s+width=/;
    // Red-team S1: a clamp chosen in the view from whether the card opens, rather than from cardSummaryLines.
    const CLAMP_IN_VIEW = /numberOfLines=\{(?!cardSummaryLines\(task, reads, index\)\})/;
    // Matcher controls: the old rail line and the old clamp are flagged; a plain Column, a View and the new clamp are cleared.
    expect([
      FIXED_COLUMN.test("<Column width={look.narrow ? undefined : SORT_COLUMNS.railWidth}>"),
      ["<Column>", "<View style={columns.rail}>"].filter((text) => FIXED_COLUMN.test(text)),
      [CLAMP_IN_VIEW.test("numberOfLines={opens ? 2 : undefined}"), CLAMP_IN_VIEW.test("numberOfLines={2}"), CLAMP_IN_VIEW.test("numberOfLines={cardSummaryLines(task, reads, index)}")],
      FIXED_COLUMN.test(view),
      CLAMP_IN_VIEW.test(view),
      view.includes("const columns = sortColumnStyles(look);"),
      view.includes("<View style={columns.reading}>"),
      view.includes("<View style={columns.rail}>"),
      view.includes("{SORT_LABELS.brainHint}"),
      view.includes("numberOfLines={cardSummaryLines(task, reads, index)}"),
    ]).toEqual([true, [], [true, true, false], false, false, true, true, true, true, true]);
  });
});

describe("sourceParts of a meeting's task with no source (TSK-16)", () => {
  const meeting = { connector: "outlook", event: "evt-1", occurrence: null, date: "2026-12-22", title: "Budget review" };

  it("sourceParts names the meeting's connector and no author, by the connector's name when it has one", () => {
    const suggestion = task(1, "triage", { sources: [], meeting });
    expect([sourceParts(suggestion, { outlook: "Outlook" }), sourceParts(suggestion, {})]).toEqual([
      { tool: "Outlook", author: null },
      { tool: "outlook", author: null },
    ]);
  });
});

// BT-6d/T-0314 (UI-34, TSK-18, TSK-19): Later offers In a bit (today's Later, unchanged) or a day, which sets the
// suggestion aside with no watch and takes it out of the pass; a pass leaves out suggestions coming back.
describe("sort session: Later with a day (UI-34)", () => {
  const SET = "2026-12-20T10:00:00.000Z";
  const aside = (on: string, watch: string | null = null) => ({ come_back: { on, watch, set: SET } });

  it("sort pass leaves out a suggestion coming back and takes in one that is back by its day or by a reply when it starts", () => {
    const tasks = [
      task(1),
      task(2, "triage", aside("2026-12-23")),
      task(3, "triage", aside(TODAY)),
      task(4, "triage", { come_back: { on: "2026-12-29", watch: "Dot", set: SET, reply: { at: SET, note: NOTE } } }),
      task(5, "todo", aside("2026-12-29")),
      task(6, "triage", aside("2026-12-21", "Dot")),
    ];
    const pass = startPass(tasks, TODAY);
    const dayLater = startPass(tasks, "2026-12-23");
    expect([[...pass.queue], pass.total, [...dayLater.queue]]).toEqual([[id(1), id(3), id(4), id(6)], 4, [id(1), id(2), id(3), id(4), id(6)]]);
  });

  it("sort session takes a Later with a day out of the pass, counts it for later and sends the server undo for it when undone", () => {
    const dated = applyAction(three(), id(1), "Task 1", "later", T0, "2026-12-29");
    const inABit = applyAction(three(), id(1), "Task 1", "later", T0);
    const undone = applyUndo(dated);
    let both = applyAction(three(), id(1), "Task 1", "later", T0, "2026-12-23");
    both = applyAction(both, id(2), "Task 2", "later", T0, "2026-12-29");
    expect([
      [...view(dated), [...dated.queue], [...dated.later], dated.tally, dated.last],
      [dated.last && undoCall(dated.last), canUndo(dated, T0 + 4999), canUndo(dated, T0 + 5000)],
      [inABit.last !== null && "on" in inABit.last, inABit.last && undoCall(inABit.last)],
      [...view(undone), [...undone.queue], undone.tally.later],
      [...view(both), both.tally.later],
    ]).toEqual([
      [id(2), "2 of 3", false, [id(2), id(3)], [], { hand: 0, keep: 0, later: 1, not_for_me: 0 }, { action: "later", id: id(1), title: "Task 1", at: T0, on: "2026-12-29" }],
      [{ id: id(1), action: "later" }, true, false],
      [false, null],
      [id(1), "1 of 3", false, [id(1), id(2), id(3)], 0],
      [id(3), "3 of 3", false, 2],
    ]);
  });

  // Red-team r1 S1: the screen's pass update after a set-aside lands, as the pure function the view calls.
  it("sort takes a set-aside suggestion out of the pass with that day and a server undo when the set-aside lands", () => {
    const landed = setAsideLanded(three(), { id: id(1), title: "Task 1" }, "2026-12-29", T0);
    expect([[...landed.queue], [...landed.later], landed.last, landed.last && undoCall(landed.last), landed.tally.later]).toEqual([
      [id(2), id(3)],
      [],
      { action: "later", id: id(1), title: "Task 1", at: T0, on: "2026-12-29" },
      { id: id(1), action: "later" },
      1,
    ]);
  });

  it("sort sets a suggestion aside with that day and no watch when a day is chosen", () => {
    expect(setAsideCall(id(1), "2026-12-29")).toStrictEqual({ id: id(1), on: "2026-12-29", watch: null });
  });

  it("sort Later offers tomorrow and the same weekday next week from her today across a year end", () => {
    expect([laterDays(TODAY), laterDays("2026-12-31")]).toEqual([
      { tomorrow: "2026-12-23", nextWeek: "2026-12-29" },
      { tomorrow: "2027-01-01", nextWeek: "2027-01-07" },
    ]);
  });

  it("sort Later panel shows only for its own suggestion and a second Later takes In a bit when it is open", () => {
    const panel = { id: id(1), month: null };
    const grid = { id: id(1), month: "2027-01" };
    expect([
      [laterFor(panel, id(1)), laterFor(grid, id(1)), laterFor(panel, id(2)), laterFor(panel, null), laterFor(null, id(1))],
      [laterPress(null, id(1)), laterPress(panel, id(1)), laterPress(panel, id(2)), laterPress(grid, id(1))],
    ]).toEqual([
      [panel, grid, null, null, null],
      ["open", "in_a_bit", "open", "in_a_bit"],
    ]);
  });

  it("sort Later with a day names the day it comes back on and an undone Later reads as back when the server answers", () => {
    const dated = applyAction(three(), id(1), "Task 1", "later", T0, "2026-12-29").last;
    const kept = applyAction(three(), id(1), "Task 1", "keep", T0).last;
    expect([
      laterDayToast("Task 1", "2026-12-23", TODAY),
      laterDayToast("Task 1", "2026-12-29", TODAY),
      laterDayToast("Task 1", "2027-01-05", TODAY),
      dated && undoneToast(dated, "Moved back to suggestions."),
      kept && undoneToast(kept, "Moved back to suggestions."),
    ]).toEqual([
      '"Task 1" comes back tomorrow.',
      '"Task 1" comes back on Tue 29 Dec.',
      '"Task 1" comes back on Tue 5 Jan 2027.',
      '"Task 1" is back.',
      "Moved back to suggestions.",
    ]);
  });

  it("sort keys as the screen builds them take In a bit on Enter and close the panel on Escape only while its suggestion's panel is open", () => {
    const VIEW = { node: "view" };
    const CHIP = { node: "chip" };
    const enter = { key: "Enter", target: VIEW, currentTarget: VIEW };
    const escape = { key: "Escape", target: CHIP, currentTarget: VIEW };
    const idle = { choosing: null, opened: null, current: id(1), busy: false };
    const panel = { id: id(1), month: null };
    expect([
      [keyAction(enter, viewKeyState({ ...idle, later: panel })), keyAction(escape, viewKeyState({ ...idle, later: panel }))],
      [keyAction(enter, viewKeyState({ ...idle, later: panel, current: id(2) })), keyAction(escape, viewKeyState({ ...idle, later: panel, current: id(2) }))],
      [keyAction(enter, viewKeyState(idle)), keyAction(enter, viewKeyState({ ...idle, later: panel, busy: true }))],
    ]).toEqual([
      ["later", "close"],
      [null, null],
      [null, null],
    ]);
  });

  it("sort view starts its pass on her today, sets aside through setAsideCall and builds the Later panel from the shared functions when its source is read", () => {
    const view = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "sort-view.tsx"), "utf8");
    expect(
      [
        "startPass(answer.tasks, wallDate(new Date()))",
        "tasksSetAsideRpc",
        "setAside(setAsideCall(target.id, on))",
        "laterFor(laterPanel, current)",
        "laterPress(laterPanel, current)",
        "undoneToast(last, answer.sentence)",
        "dayGrid(",
        "laterDays(today)",
        "later: laterPanel",
        // Red-team r1 S1: the landed and refused branches of a set-aside, as the view writes them.
        "updatePass((before) => setAsideLanded(before, target, on, Date.now()));",
        "showToast(laterDayToast(target.title, on, today), { kind: \"undo\" });",
        "const answer = await setAside(setAsideCall(target.id, on));\n      if (!alive.current) return;\n      if (!answer.ok) {\n        showToast(refusalLine(answer), null);\n        return;\n      }",
      ].filter((text) => !view.includes(text)),
    ).toEqual([]);
  });
});
