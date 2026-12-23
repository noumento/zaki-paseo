// What the Tasks tab says (BT-3/T-0090, T-0091, BT-4/T-0104; BT-5c/T-0132: UI-2, UI-5, UI-18, TSK-5, TSK-6,
// TSK-7). Every word and sentence is pinned by equality, typed here by hand; outsider text (titles, quotes,
// briefs, next steps, wording, authors) is fixture data. Fixture tasks pass the shared schema, so nothing is
// tested on a task the server could not send.
import { describe, expect, it } from "vitest";
import { REJECT_REASONS, type Task, type TaskStatus, taskSchema } from "../shared/tasks";
import { projectFileSchema } from "../shared/projects";
import { projectProposalSchema, type ProjectsListOutput, PROPOSAL_REFUSALS, type ProposalsListOutput } from "../shared/projects-rpc";
import {
  NO_RULE_SENTENCE,
  RULE_SAVED_PREFIX,
  TASK_ACTION_REFUSALS,
  TASK_SET_PROJECT_REFUSALS,
  TASK_START_REFUSALS,
  type TaskActionRefusalReason,
} from "../shared/tasks-rpc";
import { TODAY_REFUSALS, type TodayRefusalReason } from "../shared/today-rpc";
import * as labels from "./task-labels";
import {
  ACTION_LABELS,
  actionRefusalLine,
  bannerParts,
  becameVisible,
  chatLine,
  CHIP_LABELS,
  dueLine,
  dueWords,
  EDIT_LABELS,
  emptyChipLine,
  emptyListLine,
  GROUP_TITLES,
  LINK_REFUSED_LINE,
  listLines,
  MENU_LABELS,
  openableLink,
  PREVIEW_HEADINGS,
  previewModel,
  previewView,
  projectLine,
  REJECT_REASON_LABELS,
  rejectNotice,
  setProjectNotice,
  sourceDisplayNames,
  startRefusalLine,
  STATE_WORDS,
  TASKS_LINES,
  taskRefusalLine,
  todayLine,
  unparsedLine,
} from "./task-labels";
import { type ChipId, DUE_GROUPS, type PreviewAction, type RowState } from "./tasks-list";

const NOTE = "sources/notion/20261203T100000Z-0a1b2c3d/meeting-notes.md";

function task(id: string, status: TaskStatus, over: Partial<Task> = {}): Task {
  return taskSchema.parse({
    id,
    title: "Send the term sheet to Acme",
    status,
    created: "2026-12-03T10:00:00.000Z",
    updated: "2026-12-03T10:00:00.000Z",
    due: null,
    sources: [{ note: NOTE, link: "https://www.notion.so/abc", quote: "Can you send the term sheet?", author: "Dot" }],
    related: [],
    session: null,
    rejectReason: null,
    rejectNote: null,
    project: null,
    proposed_project: null,
    brief: "Acme asked for the term sheet.",
    nextStep: "Draft the email.",
    ...over,
  });
}

const ROW_STATES: RowState[] = ["new", "todo", "zaki-on-it", "needs-you", "ready-to-review", "ready-for-you", "done", "not-for-me"];
const CHIPS: ChipId[] = ["all", "needs-you", "zaki-on-it", "ready-to-review", "not-for-me", "done", "new"];
const ACTION_KINDS: PreviewAction["kind"][] = ["keep", "start", "reject", "edit", "done", "back-to-todo", "back-to-suggestions", "open-chat"];

describe("plain words (UI-2)", () => {
  it("STATE_WORDS names each state as UI-2 says", () => {
    expect(ROW_STATES.map((state) => STATE_WORDS[state])).toEqual(["New", "To do", "Zaki is on it", "Needs you", "Ready to review", "Ready for you", "Done", "Not for me"]);
  });

  it("ACTION_LABELS names each action as UI-2 says", () => {
    expect(ACTION_KINDS.map((kind) => ACTION_LABELS[kind])).toEqual([
      // BT-5c/T-0163: the Human chose the prototype's wording for Keep.
      "Keep, I'll do it",
      "Hand to Zaki",
      "Not for me",
      "Edit next step",
      "Done",
      "Back to To do",
      "Back to suggestions",
      "Open chat",
    ]);
  });

  // BT-5c/T-0163 ruling: UI-5 names the chips, and the requirement wins over the prototype's shorter words.
  it("CHIP_LABELS names each chip", () => {
    expect(CHIPS.map((chip) => CHIP_LABELS[chip])).toEqual(["All", "Needs you", "Zaki is on it", "Ready to review", "Not for me", "Done", "New"]);
  });

  it("GROUP_TITLES names each due group in order", () => {
    expect(DUE_GROUPS.map((group) => GROUP_TITLES[group])).toEqual(["Overdue", "Today", "This week", "Later", "No date"]);
  });

  it("EDIT_LABELS, PREVIEW_HEADINGS and TASKS_LINES hold the tab's other words", () => {
    expect([EDIT_LABELS, PREVIEW_HEADINGS, TASKS_LINES]).toEqual([
      { save: "Save", saveAndKeep: "Save and keep", cancel: "Cancel" },
      { nextStep: "Next step", related: "From your brain", openOriginal: "Open original", openPage: "Open page" },
      {
        backToList: "Back to Tasks",
        noSelection: "Choose a task to see it here.",
        rejectPrompt: "Why is it not for you?",
        rejectNote: "A note (optional)",
        close: "Close",
        sortNow: "Sort now",
        current: " (current)",
        more: "\u22EF",
        moreActions: "More actions",
      },
    ]);
  });

  it("MENU_LABELS names what the preview's menu holds (T-0163)", () => {
    expect(MENU_LABELS).toEqual({ edit: "Edit next step", project: "Project" });
  });

  it("emptyChipLine gives one sentence per chip", () => {
    expect(CHIPS.map(emptyChipLine)).toEqual([
      "Nothing to do right now.",
      "Nothing needs you right now.",
      "Zaki is not working on anything right now.",
      "Nothing is ready to review.",
      "Nothing set aside as not for you.",
      "Nothing done yet.",
      "No new suggestions.",
    ]);
  });

  it("chatLine names the chat's tab for a host without navigation", () => {
    expect(chatLine("Task: Send the deck")).toBe('Your chat is in Paseo\'s sidebar: open the tab named "Task: Send the deck".');
  });
});

// UI-2's sweep: every word and sentence this module makes, from every constant and every function over its
// inputs. Server sentences passed through as sent (UI-18) are not this module's words and are not swept.
const PIPELINE_WORD = /\b(?:gather\w*|compil\w*|runs?|running|cursors?|triage\w*|ontolog\w*|sessions?|agents?)\b/i;

function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value !== null && typeof value === "object") return Object.values(value).flatMap(stringsIn);
  return [];
}

const TASK = task("t-000000000001", "rejected", { rejectReason: "not_mine", rejectNote: "x", related: [{ type: "person", page: "dot.md" }] });
const ownWords = (): string[] => [
  ...stringsIn([labels.STATE_WORDS, labels.ACTION_LABELS, labels.CHIP_LABELS, labels.GROUP_TITLES, labels.EDIT_LABELS, labels.PREVIEW_HEADINGS, labels.TASKS_LINES, labels.MENU_LABELS]),
  ...stringsIn([labels.REJECT_REASON_LABELS, labels.LINK_REFUSED_LINE]),
  ...stringsIn([labels.COME_BACK_LABELS, labels.WHEN_LABELS, labels.FOLLOW_UP_LABELS]),
  labels.followUpLine({ on: "2026-12-29", watch: "x" }, "2026-12-22"),
  ...CHIPS.map(emptyChipLine),
  ...[0, 1, 2].flatMap((n) => stringsIn(bannerParts(n))),
  ...CHIPS.flatMap((chip) => [0, 1, 2].map((n) => emptyListLine(chip, n))),
  ...stringsIn(previewModel(TASK, "not-for-me", null, null, {}, new Date("2026-12-06T12:00:00.000Z"), () => 0)),
  ...stringsIn(previewModel(task("t-000000000002", "todo", { due: { date: "2027-01-03", wording: "soon" }, project: "acme" }), "zaki-on-it", null, null, { notion: "Notion" }, new Date("2026-12-06T12:00:00.000Z"), () => 0)),
  ...[0, 1, 2].map((n) => unparsedLine(n) ?? ""),
  ...stringsIn(listLines(null)),
  ...(["settings-invalid", "not-found", "outside-zaki-folder", "not-a-plain-file", "not-a-task"] as const).map((reason) => taskRefusalLine({ ok: false, reason })),
  taskRefusalLine({ ok: false, reason: "unreadable", code: "EIO" }),
  taskRefusalLine({ ok: false, reason: "unwritable", code: "EIO" }),
  dueLine(null),
  dueLine({ date: "2026-12-10", wording: "soon" }),
  chatLine("Task: x"),
  rejectNotice({ rule: "r" }, "t"),
  rejectNotice({ rule: null }, "t"),
  ...stringsIn(previewView(TASK)),
  ...stringsIn(previewView(task("t-000000000002", "todo", { brief: "" }))),
  projectLine(task("t-000000000001", "todo"), null, null),
  ...stringsIn(sourceDisplayNames(null)),
];

describe("no pipeline word on the Tasks tab (UI-2)", () => {
  it("the matcher flags one offender per word, in each form the tab could say it", () => {
    const offenders = ["Gather now", "compiled", "a run", "runs", "running", "cursor", "Triage", "ontology", "session", "Sessions", "agent", "agents"];
    expect(offenders.map((text) => PIPELINE_WORD.test(text))).toEqual(offenders.map(() => true));
  });

  it("the matcher clears near-misses that only share letters", () => {
    expect(["runway", "agenda", "brunch", "prune", "urgent", "Back to suggestions"].map((text) => PIPELINE_WORD.test(text))).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("no word or sentence this module makes holds a pipeline word", () => {
    const words = ownWords();
    expect([words.length > 60, words.includes("Hand to Zaki"), words.filter((text) => PIPELINE_WORD.test(text))]).toEqual([true, true, []]);
  });
});

describe("list answer (TSK-5)", () => {
  it("unparsedLine says nothing when every file parsed", () => {
    expect(unparsedLine(0)).toBeNull();
  });

  it("unparsedLine counts one file in the singular", () => {
    expect(unparsedLine(1)).toBe("1 file in the tasks folder could not be read as a task.");
  });

  it("unparsedLine counts several files in the plural", () => {
    expect(unparsedLine(3)).toBe("3 files in the tasks folder could not be read as tasks.");
  });

  it("listLines says it is checking before the answer arrives", () => {
    expect(listLines(null)).toEqual(["Checking the tasks..."]);
  });

  it("listLines gives the unparsed sentence beside an answer", () => {
    expect(listLines({ ok: true, tasks: [], unparsed: 2 })).toEqual(["2 files in the tasks folder could not be read as tasks."]);
  });

  it("listLines gives nothing for a clean answer", () => {
    expect(listLines({ ok: true, tasks: [], unparsed: 0 })).toEqual([]);
  });

  it("listLines gives the refusal sentence for a refused list", () => {
    expect(listLines({ ok: false, reason: "not-found" })).toEqual(["There is no tasks folder yet: open How Zaki keeps up and press Set up."]);
  });
});

describe("refusals (UI-18: one plain sentence; the server's own sentence as sent)", () => {
  it("taskRefusalLine gives a fixed sentence per reason", () => {
    expect([
      taskRefusalLine({ ok: false, reason: "settings-invalid" }),
      taskRefusalLine({ ok: false, reason: "not-found" }),
      taskRefusalLine({ ok: false, reason: "outside-zaki-folder" }),
      taskRefusalLine({ ok: false, reason: "not-a-plain-file" }),
      taskRefusalLine({ ok: false, reason: "not-a-task" }),
      taskRefusalLine({ ok: false, reason: "unreadable", code: "EACCES" }),
      taskRefusalLine({ ok: false, reason: "unwritable", code: "ENOSPC" }),
    ]).toEqual([
      "The Zaki settings or folder need attention: open How Zaki keeps up and press Set up.",
      "There is no tasks folder yet: open How Zaki keeps up and press Set up.",
      "The tasks folder is not a plain folder inside the Zaki folder, so Zaki did not use it.",
      "This task file is not a plain file, so Zaki did not change it.",
      "This task file could not be read as a task, so Zaki did not change it.",
      "Zaki could not read the tasks from the disk (EACCES).",
      "Zaki could not save the task to the disk (ENOSPC).",
    ]);
  });

  it("actionRefusalLine says nothing after a move or an edit that succeeded", () => {
    expect(actionRefusalLine({ ok: true })).toBeNull();
  });

  it("actionRefusalLine shows every fixed move, edit and rejection refusal exactly as sent", () => {
    const reasons = Object.keys(TASK_ACTION_REFUSALS) as TaskActionRefusalReason[];
    expect([reasons.length, reasons.map((reason) => actionRefusalLine({ ok: false, reason, message: TASK_ACTION_REFUSALS[reason] }))]).toEqual([
      5,
      reasons.map((reason) => TASK_ACTION_REFUSALS[reason]),
    ]);
  });

  it("actionRefusalLine gives a store refusal its fixed sentence", () => {
    expect(actionRefusalLine({ ok: false, reason: "unwritable", code: "EROFS" })).toBe("Zaki could not save the task to the disk (EROFS).");
  });

  it.each(Object.keys(TASK_START_REFUSALS) as (keyof typeof TASK_START_REFUSALS)[])("startRefusalLine shows the %s sentence exactly as the server sent it", (reason) => {
    expect(startRefusalLine({ ok: false, reason, message: TASK_START_REFUSALS[reason] } as never)).toBe(TASK_START_REFUSALS[reason]);
  });

  it("startRefusalLine shows the credentials sentence the server sent", () => {
    expect(startRefusalLine({ ok: false, reason: "credentials-set", message: "Zaki can't start this job because ANTHROPIC_API_KEY is set." })).toBe(
      "Zaki can't start this job because ANTHROPIC_API_KEY is set.",
    );
  });

  it("startRefusalLine gives a store refusal its fixed sentence", () => {
    expect([startRefusalLine({ ok: false, reason: "not-found" }), startRefusalLine({ ok: false, reason: "unwritable", code: "EACCES" })]).toEqual([
      "There is no tasks folder yet: open How Zaki keeps up and press Set up.",
      "Zaki could not save the task to the disk (EACCES).",
    ]);
  });

  it.each(Object.keys(TODAY_REFUSALS) as TodayRefusalReason[])("todayLine shows the %s refusal exactly as sent", (reason) => {
    expect(todayLine({ ok: false, reason, message: TODAY_REFUSALS[reason] } as never)).toBe(TODAY_REFUSALS[reason]);
  });

  it("todayLine says nothing before today.read answers", () => {
    expect(todayLine(null)).toBeNull();
  });
});

describe("Not for me (TSK-7, UI-2)", () => {
  it("REJECT_REASON_LABELS has one label per reason, in the shared order", () => {
    expect(REJECT_REASONS.map((reason) => REJECT_REASON_LABELS[reason])).toEqual(["Not mine", "Already done", "Not actionable", "Duplicate", "Wrong details", "Other"]);
  });

  // Q1 ruling: the server's success sentence says "triage", so the tab uses its own words; the rule line is his text, as plain text.
  it("rejectNotice names the task and the rule line that was saved, in the tab's own words", () => {
    expect(rejectNotice({ rule: '2026-12-04 · not mine · "Acme [news](javascript:x)" from "Dot"' }, "Call [Bob]")).toBe(
      'Not for me: "Call [Bob]". Zaki will suggest fewer tasks like this, by this rule: 2026-12-04 · not mine · "Acme [news](javascript:x)" from "Dot"',
    );
  });

  it("rejectNotice says no rule was saved for a reason that teaches nothing", () => {
    expect(rejectNotice({ rule: null }, "Call Bob")).toBe('Not for me: "Call Bob". This reason does not change what Zaki suggests.');
  });

  it("rejectNotice never shows the server's sentence, which names the triage rules", () => {
    expect([rejectNotice({ rule: "r" }, "t").includes(RULE_SAVED_PREFIX), rejectNotice({ rule: null }, "t") === NO_RULE_SENTENCE]).toEqual([false, false]);
  });
});

describe("due date (TSK-5, US-TSK-1 wording kept)", () => {
  it("dueLine says there is no due date when the task has none", () => {
    expect(dueLine(null)).toBe("No due date.");
  });

  it("dueLine gives the date and the source's own wording", () => {
    expect(dueLine({ date: "2026-12-10", wording: "next Thursday" })).toBe('Due 2026-12-10 ("next Thursday").');
  });
});

describe("link guard (TSK-5: only http and https open)", () => {
  const REFUSED: Array<[string, string]> = [
    ["javascript", "javascript:alert(1)"],
    ["mixed-case javascript", "JaVaScRiPt:alert(1)"],
    ["file", "file:///etc/passwd"],
    ["relative path", "/notes/a.md"],
    ["parent path", "../a.md"],
    ["scheme-relative", "//evil.example/x"],
    ["no host", "https://"],
    ["space inside", "https://a b.example"],
    ["control character", "https://a.example/\u0000x"],
    ["line break", "https://a.example/\nx"],
    ["leading space", " https://a.example"],
    ["data", "data:text/html,<b>x</b>"],
    ["mailto", "mailto:a@b.example"],
    ["empty", ""],
  ];

  it.each(REFUSED)("openableLink refuses a %s link", (_arm, link) => {
    expect(openableLink(link)).toBeNull();
  });

  it("openableLink opens an https link unchanged", () => {
    expect(openableLink("https://www.notion.so/abc?x=1")).toBe("https://www.notion.so/abc?x=1");
  });

  it("openableLink opens an upper-case http link, as the server's check allows", () => {
    expect(openableLink("HTTP://example.test/a")).toBe("HTTP://example.test/a");
  });

  it("LINK_REFUSED_LINE is the sentence shown in place of a refused link", () => {
    expect(LINK_REFUSED_LINE).toBe("This link is not a web address, so Zaki does not open it.");
  });
});

describe("the preview's text (UI-5, UI-18: task-file text is plain text, never Markdown)", () => {
  const HOSTILE = "see [x](javascript:alert(1)) <img src=x> a@b.c";
  const TILDES = "~~~\nquoted line";

  it("previewView keeps a quote, the why and the next step exactly as written, Markdown link syntax and a tilde fence included", () => {
    const view = previewView(
      task("t-000000000001", "todo", {
        sources: [{ note: NOTE, link: "https://www.notion.so/abc", quote: HOSTILE + "\n" + TILDES, author: "Dot" }],
        brief: "Brief " + HOSTILE,
        nextStep: "Next " + TILDES,
      }),
    );
    expect([view.sources[0].quote, view.why, view.nextStep]).toEqual([HOSTILE + "\n" + TILDES, "Brief " + HOSTILE, "Next " + TILDES]);
  });

  it("previewView keeps the title and due wording as plain text", () => {
    const view = previewView(task("t-000000000001", "todo", { title: "Call [Bob]", due: { date: "2026-12-10", wording: "by <Thursday>" } }));
    expect([view.title, view.due]).toEqual(["Call [Bob]", 'Due 2026-12-10 ("by <Thursday>").']);
  });

  it("previewView names each source's author, or says it is unknown", () => {
    const view = previewView(
      task("t-000000000001", "todo", {
        sources: [
          { note: NOTE, link: "https://www.notion.so/a", quote: "one", author: "Dot" },
          { note: NOTE, link: "https://www.notion.so/b", quote: "two", author: null },
          // BT-5c/T-0153 (UI-19): the gather skill writes "unknown" when it cannot tell; it is never shown as a name.
          { note: NOTE, link: "https://www.notion.so/c", quote: "three", author: "unknown" },
          { note: NOTE, link: "https://www.notion.so/d", quote: "four", author: " UNKNOWN " },
          { note: NOTE, link: "https://www.notion.so/e", quote: "five", author: "Unknowns" },
        ],
      }),
    );
    expect(view.sources.map((source) => source.from)).toEqual(["From Dot", "From an unknown sender", "From an unknown sender", "From an unknown sender", "From Unknowns"]);
  });

  it("previewView gives each source where its link leads: a page or a web address (PG-7, TSK-5; the task schema admits no other link)", () => {
    const view = previewView(
      task("t-000000000001", "todo", {
        sources: [
          { note: NOTE, link: "https://www.notion.so/a", quote: "one", author: null },
          { note: "sources/pages/20261204T100000Z-0a1b2c3d/acme-overview-0a1b2c3d.md", link: "projects/acme-deal/pages/Plans/Q1.md", quote: "two", author: null },
        ],
      }),
    );
    expect(view.sources.map((source) => [source.link, source.target])).toEqual([
      ["https://www.notion.so/a", { kind: "web", url: "https://www.notion.so/a" }],
      ["projects/acme-deal/pages/Plans/Q1.md", { kind: "page", slug: "acme-deal", path: "Plans/Q1.md" }],
    ]);
  });

  // T-0095 R14: two entries naming the same page get different keys.
  it("previewView labels each related page and keys each entry apart, a repeated page included", () => {
    const view = previewView(
      task("t-000000000001", "todo", {
        related: [
          { type: "person", page: "dot-dummling.md" },
          { type: "company", page: "acme.md" },
          { type: "person", page: "dot-dummling.md" },
        ],
      }),
    );
    expect(view.related).toEqual([
      { key: "0|person/dot-dummling.md", type: "person", page: "dot-dummling.md", label: "dot-dummling (person)" },
      { key: "1|company/acme.md", type: "company", page: "acme.md", label: "acme (company)" },
      { key: "2|person/dot-dummling.md", type: "person", page: "dot-dummling.md", label: "dot-dummling (person)" },
    ]);
  });

  it("previewView says there is no reason when the brief is empty", () => {
    expect(previewView(task("t-000000000001", "todo", { brief: "" })).why).toBe("No reason given.");
  });

  it("previewView shows a rejected task's reason and note", () => {
    expect(previewView(task("t-000000000001", "rejected", { rejectReason: "not_mine", rejectNote: "newsletter" })).rejected).toBe('Not for me: Not mine ("newsletter").');
  });

  it("previewView shows a rejected task's reason alone when there is no note", () => {
    expect(previewView(task("t-000000000001", "rejected", { rejectReason: "duplicate", rejectNote: null })).rejected).toBe("Not for me: Duplicate.");
  });

  it("previewView shows no rejection line on a task that is not rejected", () => {
    expect(previewView(task("t-000000000001", "todo")).rejected).toBeNull();
  });
});

// BT-4/T-0104 (PRJ-8, PRJ-4).
describe("the task's project (PRJ-8)", () => {
  const TIME = "2026-12-04T10:00:00.000Z";
  const projectFile = (slug: string, title: string, status: "active" | "archived") =>
    projectFileSchema.parse({ title, slug, status, created: TIME, updated: TIME, workspace: null });
  const PROJECTS: ProjectsListOutput = { ok: true, projects: [projectFile("acme-deal", "Acme [deal]", "active"), projectFile("old-fund", "Old fund", "archived")], unreadable: 0 };
  const proposal = (id: string, title: string, status: "open" | "dismissed") =>
    projectProposalSchema.parse({ id, title, reason: "Several notes.", sources: [{ note: NOTE, link: "https://www.notion.so/x" }], status, created: TIME });
  const PROPOSALS: ProposalsListOutput = { ok: true, proposals: [proposal("p-00000000000a", "Cairo lease", "open"), proposal("p-00000000000c", "Old idea", "dismissed")] };
  const REFUSED: ProposalsListOutput = { ok: false, reason: "proposals-unreadable", message: PROPOSAL_REFUSALS["proposals-unreadable"] };

  it.each([
    ["an active project", { project: "acme-deal" }, PROJECTS, PROPOSALS, "Project: Acme [deal]"],
    ["an archived project", { project: "old-fund" }, PROJECTS, PROPOSALS, "Project: Old fund (archived)"],
    ["a project not in the list", { project: "gone" }, PROJECTS, PROPOSALS, "Project: gone"],
    ["a project while the list is refused", { project: "acme-deal" }, { ok: false, reason: "not-found" } as const, PROPOSALS, "Project: acme-deal"],
    ["a project and a suggestion", { project: "acme-deal", proposed_project: "p-00000000000a" }, PROJECTS, PROPOSALS, "Project: Acme [deal]"],
    ["an open suggestion", { proposed_project: "p-00000000000a" }, PROJECTS, PROPOSALS, "Suggested project: Cairo lease"],
    ["a dismissed suggestion", { proposed_project: "p-00000000000c" }, PROJECTS, PROPOSALS, "No project. Its suggested project could not be read."],
    ["a suggestion while the list is refused", { proposed_project: "p-00000000000a" }, PROJECTS, REFUSED, "No project. Its suggested project could not be read."],
    ["no project and no suggestion", {}, PROJECTS, PROPOSALS, "No project."],
  ])("projectLine names %s", (_arm, over, projects, proposals, line) => {
    expect(projectLine(task("t-000000000001", "todo", over), projects, proposals)).toBe(line);
  });

  it.each([
    ["set-project-rejected", { ok: false, reason: "set-project-rejected", message: TASK_SET_PROJECT_REFUSALS["set-project-rejected"] } as const],
    ["project-not-active", { ok: false, reason: "project-not-active", message: TASK_SET_PROJECT_REFUSALS["project-not-active"] } as const],
  ])("setProjectNotice shows the %s refusal exactly as sent", (_arm, answer) => {
    expect(setProjectNotice(answer)).toBe(answer.message);
  });

  it("setProjectNotice gives a store refusal its fixed sentence", () => {
    expect(setProjectNotice({ ok: false, reason: "not-a-task" })).toBe("This task file could not be read as a task, so Zaki did not change it.");
  });

  it("setProjectNotice shows nothing when the project was set", () => {
    expect(setProjectNotice({ ok: true, task: task("t-000000000001", "todo", { project: "acme-deal" }) })).toBeNull();
  });
});

// BT-5c/T-0152 (UI-5, UI-18, UI-19, US-UI-8 (PRD)): the compact Tasks tab's words and preview model.
describe("the compact Tasks tab (T-0152)", () => {
  const NOW = new Date("2026-12-06T12:00:00.000Z");
  const UTC = () => 0;
  const NAMES = { notion: "Notion", gmail: "Gmail" };
  const TIME = "2026-12-04T10:00:00.000Z";
  const PROJECTS: ProjectsListOutput = {
    ok: true,
    projects: [projectFileSchema.parse({ title: "Fund Nine", slug: "fund-nine", status: "active", created: TIME, updated: TIME, workspace: null })],
    unreadable: 0,
  };
  const PROPOSALS: ProposalsListOutput = {
    ok: true,
    proposals: [projectProposalSchema.parse({ id: "p-00000000000a", title: "Cairo lease", reason: "Notes.", sources: [{ note: NOTE, link: "https://www.notion.so/x" }], status: "open", created: TIME })],
  };

  // The words the preview shows (tasks-view renders exactly these). A source's open target and a related page's
  // key and file name are what a press reads, never shown, so they are not swept.
  const shownText = (model: ReturnType<typeof previewModel>): string[] =>
    [
      model.meta,
      model.title,
      model.why,
      ...model.sources.flatMap((source) => [source.quote, source.from, source.open?.label ?? null, source.refused]),
      model.nextStep,
      model.rejected,
    ].filter((text): text is string => text !== null);

  it.each([
    ["all", 0, "Nothing to do right now."],
    ["all", null, "Nothing to do right now."],
    ["all", 1, "Nothing to do right now. Zaki has 1 suggestion for you to sort."],
    ["all", 31, "Nothing to do right now. Zaki has 31 suggestions for you to sort."],
    ["done", 31, "Nothing done yet."],
    ["needs-you", 31, "Nothing needs you right now."],
  ] as const)("emptyListLine on %s with %s suggestions waiting names them (UI-5, UI-18)", (chip, count, line) => {
    expect(emptyListLine(chip, count)).toBe(line);
  });

  it.each([
    [0, null],
    [1, { count: "1", words: "new suggestion to sort" }],
    [6, { count: "6", words: "new suggestions to sort" }],
  ] as const)("bannerParts for %i suggestions gives the badge and its words (UI-5, UI-18)", (count, parts) => {
    expect(bannerParts(count)).toEqual(parts);
  });

  it("previewModel gives an https source its author and Open original, a javascript: source nothing to press, and no raw web address as text (UI-5, TSK-5)", () => {
    const HTTPS = "https://mail.example.com/thread/42";
    // The task schema refuses a javascript: link, so this fixture is built past it: the model's own guard is what is tested.
    const parsed = task("t-000000000001", "todo");
    const fixture: Task = {
      ...parsed,
      sources: [
        { note: NOTE, link: HTTPS, quote: "Could you send the deck?", author: "Suki Stubsworth" },
        { note: NOTE, link: "javascript:alert(1)", quote: "Click here", author: "Orrin" },
      ],
    };
    const model = previewModel(fixture, "needs-you", PROJECTS, PROPOSALS, NAMES, NOW, UTC);
    expect(model.sources.map((source) => [source.quote, source.from.includes(source === model.sources[0] ? "Suki Stubsworth" : "Orrin"), source.open, source.refused])).toEqual([
      ["Could you send the deck?", true, { label: "Open original", target: { kind: "web", url: HTTPS } }, null],
      ["Click here", true, null, LINK_REFUSED_LINE],
    ]);
    expect(shownText(model).filter((text) => text.includes(HTTPS) || text.includes("javascript:"))).toEqual([]);
  });

  it("previewModel shows no filler line for a missing due date, project or why, and no page file name (UI-19)", () => {
    const bare = previewModel(task("t-000000000001", "todo", { brief: "", related: [{ type: "person", page: "dot.md" }] }), "todo", PROJECTS, PROPOSALS, NAMES, NOW, UTC);
    const fillers = shownText(bare).filter((text) => ["No due date.", "No project.", "No reason given."].some((filler) => text.includes(filler)) || text.endsWith(".md"));
    const full = previewModel(task("t-000000000001", "todo", { due: { date: "2026-12-10", wording: "by Thursday" }, project: "fund-nine" }), "todo", PROJECTS, PROPOSALS, NAMES, NOW, UTC);
    // T-0163: related pages are drawn as Sort's brain cards (cardsFor), so the model carries no page label at all.
    expect([fillers, bare.meta, bare.why, "related" in bare, full.meta, full.why, full.nextStep]).toEqual([
      [],
      "To do",
      null,
      false,
      "To do · Due 10 Dec · Fund Nine",
      "Acme asked for the term sheet.",
      "Next step: Draft the email.",
    ]);
  });

  // BT-5c/T-0163 (UI-5, UI-18, UI-19): each quote card names its own source's tool, and its author only when one is known.
  it("previewModel names each source's tool and its known author, never an unknown one", () => {
    const GMAIL = "sources/gmail/20261203T100000Z-0a1b2c3d/thread.md";
    const model = previewModel(
      task("t-000000000001", "todo", {
        sources: [
          { note: NOTE, link: "https://www.notion.so/a", quote: "one", author: "Dot" },
          { note: GMAIL, link: "https://mail.example.com/b", quote: "two", author: "Orrin" },
          { note: NOTE, link: "https://www.notion.so/c", quote: "three", author: null },
          { note: GMAIL, link: "https://mail.example.com/d", quote: "four", author: "unknown" },
          { note: NOTE, link: "https://www.notion.so/e", quote: "five", author: " UNKNOWN " },
          { note: NOTE, link: "https://www.notion.so/f", quote: "six", author: "Unknowns" },
        ],
      }),
      "todo",
      PROJECTS,
      PROPOSALS,
      NAMES,
      NOW,
      UTC,
    );
    expect(model.sources.map((source) => source.from)).toEqual(["Dot, Notion", "Orrin, Gmail", "Notion", "Gmail", "Notion", "Unknowns, Notion"]);
  });

  it("previewModel names a tool missing from his tools' names by its source id", () => {
    expect(previewModel(task("t-000000000001", "todo"), "todo", PROJECTS, PROPOSALS, {}, NOW, UTC).sources.map((source) => source.from)).toEqual(["Dot, notion"]);
  });

  it.each([
    ["state, due this year and a project", "needs-you", { due: { date: "2026-12-10", wording: "soon" }, project: "fund-nine" }, UTC, "Needs you · Due 10 Dec · Fund Nine"],
    ["a due date in another year", "todo", { due: { date: "2027-01-03", wording: "soon" } }, UTC, "To do · Due 3 Jan 2027"],
    ["an open suggested project", "todo", { proposed_project: "p-00000000000a" }, UTC, "To do · Suggested: Cairo lease"],
    ["a project not in the list", "todo", { project: "gone" }, UTC, "To do · gone"],
    ["no state word and nothing else", null, {}, UTC, ""],
    // BT-6b/T-0290 (UI-27): the asked words follow the state; with no asked date the line is as it was, with no age.
    ["an asked date two days back, a due date and a project", "needs-you", { asked: "2026-12-04", due: { date: "2026-12-10", wording: "soon" }, project: "fund-nine" }, UTC, "Needs you · Asked 4 Dec · Due 10 Dec · Fund Nine"],
    ["an asked date today", "todo", { asked: "2026-12-06" }, UTC, "To do · Asked today"],
    ["an asked date in another year", "todo", { asked: "2025-12-05" }, UTC, "To do · Asked 5 Dec 2025"],
    ["an asked date that is today thirteen hours west of UTC, where UTC is a day ahead", "todo", { asked: "2026-12-05" }, (): number => -780, "To do · Asked today"],
    ["an asked date and no state word", null, { asked: "2026-12-05" }, UTC, "Asked yesterday"],
    ["no asked date: no age, the line unchanged", "todo", { due: { date: "2026-12-10", wording: "soon" } }, UTC, "To do · Due 10 Dec"],
  ] as const)("previewModel's meta line for %s (UI-5, UI-19)", (_arm, state, over, offset, meta) => {
    expect(previewModel(task("t-000000000001", "todo", over as Partial<Task>), state, PROJECTS, PROPOSALS, NAMES, NOW, offset).meta).toBe(meta);
  });

  it("dueWords reads the date's own parts, so west of UTC it is still the 10th, and the year follows his calendar (UI-19)", () => {
    // 03:00 UTC on 1 Jan 2027 is still 31 Dec 2026 five hours west of UTC.
    const newYearUtc = new Date("2027-01-01T03:00:00.000Z");
    const west = () => -300;
    expect([dueWords({ date: "2026-12-10", wording: "x" }, newYearUtc, west), dueWords({ date: "2027-01-01", wording: "x" }, newYearUtc, west), dueWords(null, NOW, UTC)]).toEqual([
      "Due 10 Dec",
      "Due 1 Jan 2027",
      null,
    ]);
  });
});

// BT-5c/T-0152 rt1 B1: the tab stays mounted while hidden (another tab, Sort mode), so being shown again re-reads its lists.
describe("re-reading the lists when the Tasks tab is shown again (UI-5, UI-18)", () => {
  it.each([
    [false, true, true],
    [true, true, false],
    [true, false, false],
    [false, false, false],
  ] as const)("becameVisible from %s to %s is %s", (before, now, reread) => {
    expect(becameVisible(before, now)).toBe(reread);
  });
});

// BT-5c/T-0163 rt1 S1 (UI-19): a source line names a project page as such, never by its folder id "pages".
describe("sourceDisplayNames (T-0163 rt1 S1)", () => {
  const LIST = {
    ok: true as const,
    connectors: { status: "valid" as const, message: null, switchedOn: ["claude_ai_Notion"], rulings: [] },
    asks: { status: "valid" as const, message: null, open: [] },
  };

  it("sourceDisplayNames gives his switched-on tools' names and project pages a word", () => {
    expect([sourceDisplayNames(LIST), sourceDisplayNames(null)]).toEqual([{ notion: "Notion", pages: "project page" }, { pages: "project page" }]);
  });

  it("a quote from a project page reads its author and project page", () => {
    const PAGE_NOTE = "sources/pages/20261203T100000Z-0a1b2c3d/q3-plan.md";
    const subject = task("t-000000000001", "todo", { sources: [{ note: PAGE_NOTE, link: "projects/fund-nine/pages/q3-plan.md", quote: "one", author: "Dot" }] });
    expect(previewModel(subject, "todo", null, null, sourceDisplayNames(null), new Date("2026-12-06T12:00:00.000Z"), () => 0).sources.map((source) => source.from)).toEqual(["Dot, project page"]);
  });
});

// BT-6d/T-0312 (UI-31, UI-32): the words of Not now, Coming back and a task that is back, pinned by equality and swept
// for UI-2's pipeline words with the matcher above. The watch is other people's text, fixture data here.
describe("Not now and Coming back words (UI-31, UI-32)", () => {
  it("COME_BACK_LABELS name the buttons, the filter and the panel", () => {
    expect(labels.COME_BACK_LABELS).toEqual({
      notNow: "Not now\u2026",
      bringBack: "Bring back now",
      chip: "Coming back",
      empty: "Nothing is coming back.",
      heading: "When should this come back?",
      watch: "Bring it back sooner if I hear from",
      watchBox: "Who you are waiting to hear from",
      confirm: "Bring it back then",
      cancel: "Cancel",
      openReply: "Open the reply",
      previousMonth: "Previous month",
      nextMonth: "Next month",
      chaseUp: "Ask Zaki to draft a chase-up",
    });
  });

  it("WHEN_LABELS name each choice of when a task comes back", () => {
    expect(labels.WHEN_LABELS).toEqual({ tomorrow: "Tomorrow", "next-week": "Next week", "in-a-month": "In a month", "a-day": "Another day" });
  });

  it.each([
    ["a reply from the watch", { reason: "reply", watch: "Northwind" }, "Northwind replied."],
    ["a reply with no watch", { reason: "reply", watch: null }, "A reply came in."],
    ["no reply yet", { reason: "no_reply", watch: "Northwind" }, "No reply from Northwind yet."],
    ["no reply with no watch", { reason: "no_reply", watch: null }, "No reply yet."],
    ["the reminder she set", { reason: "reminder", watch: null }, "You asked to see this again."],
  ] as const)("backPreviewLine for %s", (_arm, back, line) => {
    expect(labels.backPreviewLine(back)).toBe(line);
  });

  it("comeBackRefusalLine shows the server's sentence as sent, a store refusal's own sentence, and nothing on success", () => {
    expect([
      labels.comeBackRefusalLine({ ok: false, reason: "come-back-too-soon", message: "Choose a day after today for this task to come back." }),
      labels.comeBackRefusalLine({ ok: false, reason: "unwritable", code: "EIO" }),
      labels.comeBackRefusalLine({ ok: false, reason: "not-a-task" }),
      labels.comeBackRefusalLine({ ok: true, task: task("t-000000000001", "todo") }),
    ]).toEqual([
      "Choose a day after today for this task to come back.",
      "Zaki could not save the task to the disk (EIO).",
      "This task file could not be read as a task, so Zaki did not change it.",
      null,
    ]);
  });

  it("no word or sentence of Not now or Coming back holds a pipeline word", () => {
    const words = [
      ...stringsIn([labels.COME_BACK_LABELS, labels.WHEN_LABELS]),
      ...(["reply", "no_reply", "reminder"] as const).flatMap((reason) => [labels.backPreviewLine({ reason, watch: "Northwind" }), labels.backPreviewLine({ reason, watch: null })]),
    ];
    expect([words.length, words.includes("Bring back now"), words.filter((text) => PIPELINE_WORD.test(text))]).toEqual([23, true, []]);
  });
});

// BT-6d/T-0312 after the T-0313 and T-0314 merges (R10, R12): the come-back line on its days, the row line from
// backLine, and the panel's chips with their days. Her today is 22 Dec 2026 in every row.
describe("Coming back days and lines (UI-31, UI-32)", () => {
  const TODAY = "2026-12-22";
  const SET = "2026-12-21T10:00:00.000Z";
  const REPLY_NOTE = "sources/gmail/20261227T100000Z-0a1b2c3e/northwind-reply.md";
  const aside = (status: TaskStatus, on: string, watch: string | null, reply = false) =>
    task("t-000000000001", status, {
      sources: [
        { note: NOTE, link: "https://www.notion.so/abc", quote: "one", author: "Dot" },
        { note: REPLY_NOTE, link: "https://mail.example.com/m/1", quote: "two", author: "Northwind" },
      ],
      come_back: reply ? { on, watch, set: SET, reply: { at: SET, note: REPLY_NOTE } } : { on, watch, set: SET },
    });

  it.each([
    ["with a watch", "2026-12-29", "Northwind", "Back Tue 29 Dec, or sooner if Northwind replies"],
    ["with no watch", "2026-12-29", null, "Back Tue 29 Dec"],
    ["in another year", "2027-01-05", "Contoso", "Back Tue 5 Jan 2027, or sooner if Contoso replies"],
  ] as const)("comingBackLine %s", (_arm, on, watch, line) => {
    expect(labels.comingBackLine(on, watch, TODAY)).toBe(line);
  });

  it.each([
    ["a to-do task coming back", aside("todo", "2026-12-29", "Northwind"), "Back Tue 29 Dec, or sooner if Northwind replies"],
    ["a suggestion coming back", aside("triage", "2026-12-30", null), "Back Wed 30 Dec"],
    ["a task back with no reply", aside("todo", "2026-12-22", "Contoso"), "Back: no reply from Contoso yet."],
    ["a task back as a reminder", aside("todo", "2026-12-20", null), "Back: you asked to see this again."],
    ["a task back by a reply", aside("todo", "2026-12-31", "Northwind", true), "Back: Northwind replied."],
    ["a task with no key", task("t-000000000001", "todo"), null],
    ["a done task holding a key", aside("done", "2026-12-29", "Northwind"), null],
  ] as const)("comeBackRowLine for %s", (_arm, subject, line) => {
    expect(labels.comeBackRowLine(subject, TODAY)).toBe(line);
  });

  it.each([
    ["a task coming back", aside("todo", "2026-12-29", "Northwind"), "Back Tue 29 Dec, or sooner if Northwind replies."],
    ["a task back with no reply", aside("todo", "2026-12-22", "Contoso"), "No reply from Contoso yet."],
    ["a task back by a reply", aside("todo", "2026-12-31", "Northwind", true), "Northwind replied."],
    ["a task with no key", task("t-000000000001", "todo"), null],
    ["an in-progress task holding a key", aside("in_progress", "2026-12-29", "Northwind"), null],
  ] as const)("comeBackPreviewLine for %s", (_arm, subject, line) => {
    expect(labels.comeBackPreviewLine(subject, TODAY)).toBe(line);
  });

  it.each([
    ["the task the server set aside", aside("todo", "2026-12-29", "Northwind"), "Set aside. Back Tue 29 Dec, or sooner if Northwind replies."],
    ["a returned task that is not coming back", aside("todo", "2026-12-22", null), null],
  ] as const)("setAsideNotice for %s", (_arm, subject, line) => {
    expect(labels.setAsideNotice(subject, TODAY)).toBe(line);
  });

  it.each([
    ["Tomorrow", "tomorrow", null, "Tomorrow \u00b7 Wed 23 Dec"],
    ["Next week", "next-week", null, "Next week \u00b7 Tue 29 Dec"],
    ["In a month", "in-a-month", null, "In a month \u00b7 Fri 22 Jan 2027"],
    ["Another day before a day is picked", "a-day", null, "Another day"],
    ["Another day once one is picked", "a-day", "2027-02-14", "Another day \u00b7 Sun 14 Feb 2027"],
  ] as const)("whenChipLabel for %s", (_arm, when, picked, label) => {
    expect(labels.whenChipLabel(when, picked, TODAY)).toBe(label);
  });

  it("no come-back line, notice or chip holds a pipeline word", () => {
    const subjects = [aside("todo", "2026-12-29", "Northwind"), aside("todo", "2026-12-22", "Contoso"), aside("todo", "2026-12-20", null), aside("todo", "2026-12-31", "Northwind", true)];
    const words = [
      ...subjects.flatMap((subject) => [labels.comeBackRowLine(subject, TODAY) ?? "", labels.comeBackPreviewLine(subject, TODAY) ?? "", labels.setAsideNotice(subject, TODAY) ?? ""]),
      ...(["tomorrow", "next-week", "in-a-month", "a-day"] as const).map((when) => labels.whenChipLabel(when, "2027-02-14", TODAY)),
    ].filter((text) => text !== "");
    expect([words.length, words.includes("Back: you asked to see this again."), words.filter((text) => PIPELINE_WORD.test(text))]).toEqual([13, true, []]);
  });
});
