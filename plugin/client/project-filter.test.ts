// BT-4/T-0104: the board's project filter, its Project control and the suggested-projects strip
// (PRJ-7, PRJ-8, US-PRJ-2 (PRD); orchestrator rulings R1, R3, R4, R5, Q2, Q3). Every sentence is pinned by
// equality, typed here by hand. Fixture projects, proposals and tasks pass the shared schemas, so nothing
// here is a shape the server could not send.
import { describe, expect, it } from "vitest";
import { type ProjectFile, projectFileSchema } from "../shared/projects";
import {
  type ProjectProposal,
  projectProposalSchema,
  PROJECT_ACTION_REFUSALS,
  PROPOSAL_REFUSALS,
  type ProjectsListOutput,
  type ProposalsListOutput,
} from "../shared/projects-rpc";
import { type Task, taskSchema, type TaskStatus, TASK_STATUSES } from "../shared/tasks";
import type { TasksListOutput } from "../shared/tasks-rpc";
import {
  acceptNotice,
  acceptTitle,
  ALL_FILTER,
  activeProjects,
  canChangeProject,
  choiceDisabled,
  dismissNotice,
  effectiveFilter,
  filterLine,
  filterOptions,
  filterTasks,
  namingCount,
  namingLine,
  NO_PROJECT_FILTER,
  openProposals,
  PROJECT_CONTROL_LABEL,
  projectChoices,
  projectFilterLabel,
  projectRefusalLine,
  projectsListLines,
  proposalsStripLines,
  reasonMarkdown,
  sameFilter,
  shownSuggestion,
  SUGGESTIONS_HEADING,
  suggestionNamingLine,
} from "./project-filter";
import { chipCounts, chipRows } from "./tasks-list";

const NOTE = "sources/notion/20261203T100000Z-0a1b2c3d/meeting-notes.md";
const TIME = "2026-12-04T10:00:00.000Z";

function project(slug: string, title: string, status: "active" | "archived" = "active"): ProjectFile {
  return projectFileSchema.parse({ title, slug, status, created: TIME, updated: TIME, workspace: null });
}

const GENERAL = project("general", "General");
const ACME = project("acme-deal", "Acme deal");
const OLD = project("old-fund", "Old fund", "archived");
const PROJECTS: ProjectsListOutput = { ok: true, projects: [ACME, GENERAL, OLD], unreadable: 0 };
const PROJECTS_REFUSED: ProjectsListOutput = { ok: false, reason: "not-found" };

function proposal(id: string, title: string, status: "open" | "accepted" | "dismissed" = "open"): ProjectProposal {
  return projectProposalSchema.parse({
    id,
    title,
    reason: "Several notes discuss the Cairo office lease.",
    sources: [{ note: NOTE, link: "https://www.notion.so/lease" }],
    status,
    created: TIME,
  });
}

const LEASE = proposal("p-00000000000a", "Cairo office lease");
const HIRING = proposal("p-00000000000b", "Hiring an analyst");
const GONE = proposal("p-00000000000c", "Old idea", "dismissed");
const PROPOSALS: ProposalsListOutput = { ok: true, proposals: [LEASE, GONE, HIRING] };
const PROPOSALS_REFUSED: ProposalsListOutput = {
  ok: false,
  reason: "proposals-unreadable",
  message: PROPOSAL_REFUSALS["proposals-unreadable"],
};

function task(id: string, status: TaskStatus, over: Partial<Task> = {}): Task {
  return taskSchema.parse({
    id,
    title: "Task " + id,
    status,
    created: TIME,
    updated: TIME,
    due: null,
    sources: [{ note: NOTE, link: "https://www.notion.so/abc", quote: "a quote", author: null }],
    related: [],
    session: null,
    rejectReason: null,
    rejectNote: null,
    project: null,
    proposed_project: null,
    brief: "",
    nextStep: "Next.",
    ...over,
  });
}

// Two projects, no project, a suggestion only, an archived project, and a rejected task naming a suggestion.
const TASKS: Task[] = [
  task("t-000000000001", "triage", { project: "acme-deal" }),
  task("t-000000000002", "todo", { project: "general" }),
  task("t-000000000003", "triage"),
  task("t-000000000004", "triage", { proposed_project: "p-00000000000a" }),
  task("t-000000000005", "done", { project: "old-fund" }),
  task("t-000000000006", "rejected", { proposed_project: "p-00000000000a" }),
  task("t-000000000007", "todo", { project: "acme-deal", proposed_project: "p-00000000000a" }),
];
const ids = (tasks: readonly Task[]) => tasks.map((t) => t.id);

describe("the filter (PRJ-8: all, one project, no project)", () => {
  it("filterTasks keeps every task under All", () => {
    expect(ids(filterTasks(TASKS, ALL_FILTER))).toEqual(ids(TASKS));
  });

  it("filterTasks keeps only one project's tasks under that project", () => {
    expect(ids(filterTasks(TASKS, { kind: "project", slug: "acme-deal" }))).toEqual(["t-000000000001", "t-000000000007"]);
  });

  it("filterTasks keeps the tasks with no project, a suggestion alone included, under No project", () => {
    expect(ids(filterTasks(TASKS, NO_PROJECT_FILTER))).toEqual(["t-000000000003", "t-000000000004", "t-000000000006"]);
  });

  it("filterOptions offers All, each active project in the server's order, then No project", () => {
    expect(filterOptions(PROJECTS)).toEqual([
      { filter: { kind: "all" }, label: "All" },
      { filter: { kind: "project", slug: "acme-deal" }, label: "Acme deal" },
      { filter: { kind: "project", slug: "general" }, label: "General" },
      { filter: { kind: "none" }, label: "No project" },
    ]);
  });

  it("filterOptions offers All and No project when the projects could not be listed", () => {
    expect(filterOptions(PROJECTS_REFUSED).map((option) => option.label)).toEqual(["All", "No project"]);
  });

  it("activeProjects leaves archived projects out", () => {
    expect(activeProjects(PROJECTS).map((p) => p.slug)).toEqual(["acme-deal", "general"]);
  });

  it("effectiveFilter keeps a selected active project", () => {
    expect(effectiveFilter({ kind: "project", slug: "general" }, PROJECTS)).toEqual({ kind: "project", slug: "general" });
  });

  it.each([
    ["no longer in projects.list", { kind: "project", slug: "gone" } as const, PROJECTS],
    ["archived (Q3)", { kind: "project", slug: "old-fund" } as const, PROJECTS],
    ["selected while projects.list is refused", { kind: "project", slug: "general" } as const, PROJECTS_REFUSED],
    ["selected before projects.list answered", { kind: "project", slug: "general" } as const, null],
  ])("effectiveFilter falls back to All for a project %s (R1)", (_arm, selection, answer) => {
    expect(effectiveFilter(selection, answer)).toEqual({ kind: "all" });
  });

  it("effectiveFilter keeps No project whatever projects.list says", () => {
    expect([effectiveFilter(NO_PROJECT_FILTER, PROJECTS_REFUSED), effectiveFilter(ALL_FILTER, PROJECTS)]).toEqual([{ kind: "none" }, { kind: "all" }]);
  });

  it("sameFilter tells the selected choice from the others", () => {
    const acme = { kind: "project", slug: "acme-deal" } as const;
    expect([
      sameFilter(ALL_FILTER, { kind: "all" }),
      sameFilter(acme, { kind: "project", slug: "acme-deal" }),
      sameFilter(acme, { kind: "project", slug: "general" }),
      sameFilter(acme, ALL_FILTER),
      sameFilter(NO_PROJECT_FILTER, ALL_FILTER),
    ]).toEqual([true, true, false, false, false]);
  });

  it("filterLine names what the board shows", () => {
    expect([
      filterLine(ALL_FILTER, PROJECTS),
      filterLine({ kind: "project", slug: "acme-deal" }, PROJECTS),
      filterLine(NO_PROJECT_FILTER, PROJECTS),
      filterLine({ kind: "project", slug: "old-fund" }, PROJECTS),
    ]).toEqual(["Showing all tasks.", 'Showing the tasks of "Acme deal".', "Showing the tasks with no project.", "Showing all tasks."]);
  });

  it("projectsListLines says why the projects could not be listed, and nothing otherwise", () => {
    expect([projectsListLines(PROJECTS), projectsListLines(null), projectsListLines(PROJECTS_REFUSED)]).toEqual([
      [],
      [],
      ["Zaki could not find the projects folder: press Set up further down this screen."],
    ]);
  });
});

describe("the Project control (PRJ-8, PRJ-4; R3)", () => {
  it("PROJECT_CONTROL_LABEL names the control", () => {
    expect(PROJECT_CONTROL_LABEL).toBe("Project");
  });

  it("projectChoices lists the active projects, then No project, and never an archived one", () => {
    expect(projectChoices(PROJECTS)).toEqual([
      { project: "acme-deal", label: "Acme deal" },
      { project: "general", label: "General" },
      { project: null, label: "No project" },
    ]);
  });

  it("choiceDisabled leaves No project on for a card with only a suggestion, so he can decline it (S3)", () => {
    expect(choiceDisabled({ project: null, label: "No project" }, TASKS[3])).toBe(false);
  });

  it("choiceDisabled turns No project off on a card with no project and no suggestion", () => {
    expect(choiceDisabled({ project: null, label: "No project" }, TASKS[2])).toBe(true);
  });

  it("choiceDisabled turns the current project off, and another project on", () => {
    expect([
      choiceDisabled({ project: "acme-deal", label: "Acme deal" }, TASKS[0]),
      choiceDisabled({ project: "general", label: "General" }, TASKS[0]),
    ]).toEqual([true, false]);
  });

  it("canChangeProject offers the control on every status but rejected", () => {
    expect(TASK_STATUSES.map((status) => [status, canChangeProject(status)])).toEqual([
      ["triage", true],
      ["todo", true],
      ["in_progress", true],
      ["done", true],
      ["rejected", false],
    ]);
  });

  it.each([
    ["settings-invalid", { ok: false, reason: "settings-invalid" } as const, "The Zaki settings or folder need attention: see Set up further down this screen."],
    ["not-found", { ok: false, reason: "not-found" } as const, "Zaki could not find the projects folder: press Set up further down this screen."],
    ["outside-zaki-folder", { ok: false, reason: "outside-zaki-folder" } as const, "The projects folder is not a plain folder inside the Zaki folder, so Zaki did not use it."],
    ["not-a-plain-file", { ok: false, reason: "not-a-plain-file" } as const, "A project file is not a plain file, so Zaki did not change it."],
    ["not-a-project", { ok: false, reason: "not-a-project" } as const, "A project file could not be read as a project, so Zaki did not change it."],
    ["bad-slug", { ok: false, reason: "bad-slug" } as const, "That project's folder name is not one Zaki makes, so Zaki did not use it."],
    ["unreadable", { ok: false, reason: "unreadable", code: "EACCES" } as const, "Zaki could not read the projects from the disk (EACCES)."],
    ["unwritable", { ok: false, reason: "unwritable", code: "ENOSPC" } as const, "Zaki could not save the project to the disk (ENOSPC)."],
  ])("projectRefusalLine gives %s its sentence", (_arm, refusal, line) => {
    expect(projectRefusalLine(refusal)).toBe(line);
  });
});

describe("the suggested-projects strip (PRJ-7; R4, R5, Q1, Q2)", () => {
  it("SUGGESTIONS_HEADING names the strip", () => {
    expect(SUGGESTIONS_HEADING).toBe("Suggested projects");
  });

  it("openProposals keeps only the open suggestions, in the server's order", () => {
    expect(openProposals(PROPOSALS).map((p) => p.id)).toEqual(["p-00000000000a", "p-00000000000b"]);
  });

  it("openProposals has none when the list was refused or has not answered", () => {
    expect([openProposals(PROPOSALS_REFUSED), openProposals(null)]).toEqual([[], []]);
  });

  it("proposalsStripLines shows the unreadable-file refusal exactly as sent", () => {
    expect(proposalsStripLines(PROPOSALS_REFUSED)).toEqual([PROPOSAL_REFUSALS["proposals-unreadable"]]);
  });

  it("proposalsStripLines points to Set up when the settings are unusable, and says nothing otherwise", () => {
    expect([proposalsStripLines({ ok: false, reason: "settings-invalid" }), proposalsStripLines(PROPOSALS), proposalsStripLines(null)]).toEqual([
      ["The Zaki settings or folder need attention: see Set up further down this screen."],
      [],
      [],
    ]);
  });

  it("shownSuggestion is the open suggestion a task with no project names", () => {
    expect(shownSuggestion(TASKS[3], PROPOSALS)).toEqual(LEASE);
  });

  it.each([
    ["has a project", TASKS[6], PROPOSALS],
    ["names no suggestion", TASKS[2], PROPOSALS],
    ["names a dismissed suggestion", task("t-000000000008", "triage", { proposed_project: "p-00000000000c" }), PROPOSALS],
    ["names a suggestion while the list is refused", TASKS[3], PROPOSALS_REFUSED],
  ])("shownSuggestion is null for a task that %s", (_arm, subject, answer) => {
    expect(shownSuggestion(subject, answer)).toBeNull();
  });

  it("namingCount counts the cards that show the suggestion, a rejected card included (Q2)", () => {
    // t-...4 (triage) and t-...6 (rejected) show it; t-...7 names it but shows its project.
    expect([namingCount("p-00000000000a", TASKS, PROPOSALS), namingCount("p-00000000000b", TASKS, PROPOSALS)]).toEqual([2, 0]);
  });

  it("namingLine says how many tasks name the suggestion", () => {
    expect([namingLine(0), namingLine(1), namingLine(2)]).toEqual([
      "No task names this suggestion.",
      "1 task names this suggestion.",
      "2 tasks name this suggestion.",
    ]);
  });

  // BT-5d/T-0172 (PRJ-7, UI-11): the naming line speaks only when the tasks were read. The source cards' successor test is in project-labels.test.ts.
  it.each([
    ["the tasks were listed and none names it", "p-00000000000b", { ok: true, tasks: TASKS, unparsed: 0 }, "No task names this suggestion."],
    ["the tasks were listed and two name it", "p-00000000000a", { ok: true, tasks: TASKS, unparsed: 0 }, "2 tasks name this suggestion."],
    ["the tasks were not loaded", "p-00000000000b", null, null],
    ["the task list was refused", "p-00000000000b", { ok: false, reason: "not-found" }, null],
  ] as const)("suggestionNamingLine speaks about naming only when the tasks were read, when %s", (_arm, id, tasks, line) => {
    expect(suggestionNamingLine(id, tasks as TasksListOutput | null, PROPOSALS)).toBe(line);
  });

  it("reasonMarkdown escapes a reason with the note escaping (R5)", () => {
    expect(reasonMarkdown("see [x](javascript:alert(1)) <img src=x> a@b.c")).toBe("see \\[x\\](javascript\\:alert(1)) \\<img src=x> a\\@b.c");
  });

  it.each([
    ["trimmed", "  Cairo lease  ", "Cairo lease"],
    ["unchanged", "Cairo lease", "Cairo lease"],
    ["empty", "", null],
    ["only spaces", "   ", null],
    ["only a line break", "\n", null],
  ])("acceptTitle sends the edited title %s (R4)", (_arm, edited, sent) => {
    expect(acceptTitle(edited)).toBe(sent);
  });
});

describe("what Accept and Dismiss answer (PRJ-7; R4)", () => {
  const CREATED = project("cairo-lease", "Cairo lease");

  it.each([
    ["moved one task", { updated: 1, failed: 0 }, 'Project "Cairo lease" created. 1 task was moved to it.'],
    ["moved several", { updated: 3, failed: 0 }, 'Project "Cairo lease" created. 3 tasks were moved to it.'],
    ["moved none", { updated: 0, failed: 0 }, 'Project "Cairo lease" created. No task was moved to it.'],
    ["could not save one", { updated: 2, failed: 1 }, 'Project "Cairo lease" created. 2 tasks were moved to it. 1 task could not be saved.'],
    ["could not save several", { updated: 0, failed: 2 }, 'Project "Cairo lease" created. No task was moved to it. 2 tasks could not be saved.'],
    ["could not list the tasks", null, 'Project "Cairo lease" created. Zaki could not list the tasks, so none was moved to it.'],
  ])("acceptNotice reports a project created that %s", (_arm, tasks, line) => {
    expect(acceptNotice({ ok: true, project: CREATED, tasks })).toBe(line);
  });

  it.each([
    ["proposals-unreadable", { ok: false, reason: "proposals-unreadable", message: PROPOSAL_REFUSALS["proposals-unreadable"] } as const],
    ["proposal-not-open", { ok: false, reason: "proposal-not-open", message: PROPOSAL_REFUSALS["proposal-not-open"] } as const],
    ["title-invalid", { ok: false, reason: "title-invalid", message: PROJECT_ACTION_REFUSALS["title-invalid"] } as const],
  ])("acceptNotice shows the %s refusal exactly as sent", (_arm, answer) => {
    expect(acceptNotice(answer)).toBe(answer.message);
  });

  it("acceptNotice gives a store refusal its sentence", () => {
    expect(acceptNotice({ ok: false, reason: "not-a-project" })).toBe("A project file could not be read as a project, so Zaki did not change it.");
  });

  it("acceptNotice does not say what an unwritable save left behind, since the project may already exist", () => {
    expect(acceptNotice({ ok: false, reason: "unwritable", code: "EACCES" })).toBe(
      "Zaki could not save a change to the disk (EACCES). The project may already exist: check the project filter before accepting again.",
    );
  });

  it.each([
    ["cleared one task", { updated: 1, failed: 0 }, "Suggestion dismissed. 1 task no longer names it."],
    ["cleared several", { updated: 2, failed: 0 }, "Suggestion dismissed. 2 tasks no longer name it."],
    ["cleared none", { updated: 0, failed: 0 }, "Suggestion dismissed. No task named it."],
    ["could not save one", { updated: 1, failed: 1 }, "Suggestion dismissed. 1 task no longer names it. 1 task could not be saved."],
    ["could not list the tasks", null, "Suggestion dismissed. Zaki could not list the tasks, so some may still name it."],
  ])("dismissNotice reports a dismissal that %s", (_arm, tasks, line) => {
    expect(dismissNotice({ ok: true, tasks })).toBe(line);
  });

  it.each([
    ["proposals-unreadable", { ok: false, reason: "proposals-unreadable", message: PROPOSAL_REFUSALS["proposals-unreadable"] } as const],
    ["proposal-not-open", { ok: false, reason: "proposal-not-open", message: PROPOSAL_REFUSALS["proposal-not-open"] } as const],
  ])("dismissNotice shows the %s refusal exactly as sent", (_arm, answer) => {
    expect(dismissNotice(answer)).toBe(answer.message);
  });

  it("dismissNotice gives a store refusal its sentence", () => {
    expect([dismissNotice({ ok: false, reason: "settings-invalid" }), dismissNotice({ ok: false, reason: "unwritable", code: "EROFS" })]).toEqual([
      "The Zaki settings or folder need attention: see Set up further down this screen.",
      "Zaki could not save the suggestions file to the disk (EROFS), so the suggestion is still open.",
    ]);
  });
});

// BT-5c/T-0152 (UI-5): the compact project control, and the filter still narrowing the rows and chip counts.
describe("the compact project control (UI-5, T-0152)", () => {
  it("projectFilterLabel names the shown filter, an archived project falling back to All", () => {
    expect([
      projectFilterLabel(ALL_FILTER, PROJECTS),
      projectFilterLabel({ kind: "project", slug: "acme-deal" }, PROJECTS),
      projectFilterLabel(NO_PROJECT_FILTER, PROJECTS),
      projectFilterLabel({ kind: "project", slug: "old-fund" }, PROJECTS),
    ]).toEqual(["Project: All", "Project: Acme deal", "Project: No project", "Project: All"]);
  });

  it("a project filter narrows the rows and every chip count (kept from T-0132)", () => {
    const states = new Map([
      ["t-000000000002", "needs-you" as const],
      ["t-000000000007", "needs-you" as const],
    ]);
    const acme = filterTasks(TASKS, { kind: "project", slug: "acme-deal" });
    expect([ids(chipRows(acme, states, "all")), chipCounts(acme, states), chipCounts(TASKS, states)["needs-you"]]).toEqual([
      ["t-000000000007"],
      { all: 1, "needs-you": 1, "zaki-on-it": 0, "ready-to-review": 0, "not-for-me": 0, done: 0, new: 1 },
      2,
    ]);
  });
});
