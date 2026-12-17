// BT-4/T-0100: PRJ-9 and PG-5 (the screen side), US-PRJ-1 and US-PG-1 (PRD). The projects view's
// labels, buttons and page tree as plain functions; what the screen renders is proved by the walk.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ProjectFile } from "../shared/projects";
import { projectProposalSchema } from "../shared/projects-rpc";
import type { TasksListOutput } from "../shared/tasks-rpc";
import { relatedTaskRows } from "./brain-labels";
import { LINK_REFUSED_LINE, STATE_WORDS } from "./task-labels";
import { rowState, type TaskStates } from "./tasks-list";
import { type Task, taskSchema, type TaskStatus } from "../shared/tasks";
import { PROJECT_ACTION_REFUSALS, PROJECT_OPEN_REFUSALS, WORKSPACE_NOT_UPDATED } from "../shared/projects-rpc";
import {
  allFolderPaths,
  archivedLink,
  arrivalProject,
  canEditPage,
  editedLine,
  headerNewPage,
  openPageActions,
  projectsMiddle,
  projectsSelectionAfter,
  type ProjectsSelection,
  pageShownName,
  pageShownPath,
  projectSummaryLine,
  renameStartText,
  isProjectChat,
  pageMenuActions,
  projectMenuActions,
  projectOpenTasks,
  PROJECTS_LABELS,
  projectTaskCount,
  railStateWord,
  offersNewChat,
  suggestionSourceCards,
  buildPageTree,
  folderActions,
  FOLDER_NAME_REFUSED,
  folderNameFromInput,
  moveTargets,
  openProjectRoute,
  pageActions,
  pageAnswerLine,
  PAGE_NAME_REFUSED,
  pageNameFromInput,
  pageWritesAllowed,
  projectActions,
  projectAnswerLine,
  projectsSection,
  selectionShown,
  skippedLine,
  type TreeEntry,
  unreadableLine,
} from "./project-labels";

const TIME = "2026-12-04T10:00:00.000Z";
const project = (slug: string, title: string, status: "active" | "archived"): ProjectFile => ({
  title,
  slug,
  status,
  created: TIME,
  updated: TIME,
  workspace: null,
});
const ZETA = project("zeta", "Zeta", "active");
const GENERAL = project("general", "General", "active");
const ALPHA = project("alpha", "Alpha", "archived");

describe("projects list (PRJ-9)", () => {
  it("projectActions offers open, rename and archive when the project is active", () => {
    expect(projectActions(ZETA)).toEqual(["open", "rename", "archive"]);
  });

  it("projectActions offers only unarchive when the project is archived, as the server refuses to open one", () => {
    expect(projectActions(ALPHA)).toEqual(["unarchive"]);
  });

  it("selectionShown is true only when the selected project is among the rows shown", () => {
    expect([selectionShown([ZETA, GENERAL], "general"), selectionShown([ZETA, GENERAL], "alpha"), selectionShown([ZETA], null)]).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("projectActions offers General an active project's buttons, leaving its archive refusal to the server", () => {
    expect(projectActions(GENERAL)).toEqual(projectActions(ZETA));
  });

  it("pageWritesAllowed is true only when the project is active", () => {
    expect([pageWritesAllowed("active"), pageWritesAllowed("archived")]).toEqual([true, false]);
  });

  it("projectsSection hides archived projects and keeps the server's order when the switch is off", () => {
    const answer = { ok: true as const, projects: [ZETA, GENERAL, ALPHA], unreadable: 0 };
    expect(projectsSection(answer, false)).toEqual({ rows: [ZETA, GENERAL], lines: [] });
  });

  it("projectsSection shows archived projects in the server's order when the switch is on", () => {
    const answer = { ok: true as const, projects: [ZETA, GENERAL, ALPHA], unreadable: 0 };
    expect(projectsSection(answer, true)).toEqual({ rows: [ZETA, GENERAL, ALPHA], lines: [] });
  });

  it("projectsSection counts unreadable folders and says so when no project is shown", () => {
    const answer = { ok: true as const, projects: [ALPHA], unreadable: 2 };
    expect(projectsSection(answer, false)).toEqual({
      rows: [],
      lines: ["2 folders in the projects folder could not be read as projects.", "No projects to show."],
    });
  });

  it("projectsSection says it is loading when there is no answer yet", () => {
    expect(projectsSection(null, false)).toEqual({ rows: [], lines: ["Loading projects..."] });
  });

  it("projectsSection shows the refusal's sentence when the list is refused", () => {
    expect(projectsSection({ ok: false, reason: "unreadable", code: "EACCES" }, false)).toEqual({
      rows: [],
      lines: ["Zaki could not read the projects folder (system code EACCES)."],
    });
  });

  it("unreadableLine says nothing when the count is 0", () => {
    expect(unreadableLine(0)).toBeNull();
  });

  it("unreadableLine gives the count in the singular when it is 1", () => {
    expect(unreadableLine(1)).toBe("1 folder in the projects folder could not be read as a project.");
  });

  it("unreadableLine gives the count in the plural when it is 2", () => {
    expect(unreadableLine(2)).toBe("2 folders in the projects folder could not be read as projects.");
  });
});

describe("project answers shown as sent (PRJ-9, R5)", () => {
  it("projectAnswerLine says nothing when a change succeeded", () => {
    expect(projectAnswerLine({ ok: true, project: ZETA })).toBeNull();
  });

  it.each([
    ["rename", { ok: true as const, project: ZETA, workspace: "not-updated" as const, message: WORKSPACE_NOT_UPDATED.rename }],
    ["archive", { ok: true as const, project: ZETA, workspace: "not-updated" as const, message: WORKSPACE_NOT_UPDATED.archive }],
  ])("projectAnswerLine shows the workspace sentence as sent when a %s's workspace was not updated", (_arm, answer) => {
    expect(projectAnswerLine(answer)).toBe(answer.message);
  });

  it.each([
    ["title-invalid", PROJECT_ACTION_REFUSALS["title-invalid"]],
    ["general-cannot-archive", PROJECT_ACTION_REFUSALS["general-cannot-archive"]],
    ["project-archived", PROJECT_OPEN_REFUSALS["project-archived"]],
    ["workspace-failed", PROJECT_OPEN_REFUSALS["workspace-failed"]],
    ["workspace-elsewhere", PROJECT_OPEN_REFUSALS["workspace-elsewhere"]],
  ] as const)("projectAnswerLine shows the %s refusal's sentence as sent", (reason, message) => {
    expect(projectAnswerLine({ ok: false, reason, message } as never)).toBe(message);
  });

  it.each([
    ["settings-invalid", "The Zaki settings or folder need attention: see Set up further down this screen."],
    ["not-found", "Zaki cannot find the projects folder or this project's folder. Press Set up, then Refresh."],
    ["outside-zaki-folder", "Zaki refused: the projects folder or this project's folder is a link out of the Zaki folder."],
    ["not-a-plain-file", "Zaki refused: this project's file is a link or not a plain file."],
    ["not-a-project", "This folder has no project file Zaki can read."],
    ["bad-slug", "Zaki cannot use that project name."],
  ] as const)("projectAnswerLine gives a fixed sentence when the store refuses with %s", (reason, line) => {
    expect(projectAnswerLine({ ok: false, reason })).toBe(line);
  });

  it("projectAnswerLine names only the system code when the project could not be saved", () => {
    expect(projectAnswerLine({ ok: false, reason: "unwritable", code: "ENOSPC" })).toBe("Zaki could not save the project (system code ENOSPC).");
  });
});

describe("open project (PRJ-9, R1)", () => {
  it("openProjectRoute navigates when the host has navigation", () => {
    expect(openProjectRoute(true, { slug: "q3-fundraise", title: "Q3 fundraise" })).toEqual({ kind: "navigate" });
  });

  it("openProjectRoute names the sidebar's project group by slug and workspace by title when the host has no navigation", () => {
    expect(openProjectRoute(false, { slug: "q3-fundraise", title: "Q3 fundraise" })).toEqual({
      kind: "sentence",
      text: 'Open it from Paseo\'s sidebar: under the project "q3-fundraise", the workspace "Q3 fundraise".',
    });
  });
});

// The server sends the tree in any order; a page whose folder is not listed still appears.
const ENTRIES: TreeEntry[] = [
  { kind: "folder", path: "Notes", modified: TIME },
  { kind: "page", path: "Overview.md", size: 10, modified: TIME },
  { kind: "folder", path: "Notes/2026", modified: TIME },
  { kind: "page", path: "Notes/2026/Q1/plan.md", size: 3, modified: TIME },
  { kind: "page", path: "Notes/b.md", size: 1, modified: TIME },
  { kind: "page", path: "Notes/A.md", size: 2, modified: TIME },
  { kind: "folder", path: "archive", modified: TIME },
  { kind: "page", path: "alpha.md", size: 4, modified: TIME },
];

describe("page tree (PG-5, US-PG-1 (PRD))", () => {
  it("buildPageTree nests 3 levels, folders before pages, by name ignoring letter case, when the list is flat and unordered", () => {
    expect(buildPageTree(ENTRIES)).toEqual([
      { kind: "folder", path: "archive", name: "archive", children: [] },
      {
        kind: "folder",
        path: "Notes",
        name: "Notes",
        children: [
          {
            kind: "folder",
            path: "Notes/2026",
            name: "2026",
            children: [
              {
                kind: "folder",
                path: "Notes/2026/Q1",
                name: "Q1",
                children: [{ kind: "page", path: "Notes/2026/Q1/plan.md", name: "plan.md", size: 3, modified: TIME }],
              },
            ],
          },
          { kind: "page", path: "Notes/A.md", name: "A.md", size: 2, modified: TIME },
          { kind: "page", path: "Notes/b.md", name: "b.md", size: 1, modified: TIME },
        ],
      },
      { kind: "page", path: "alpha.md", name: "alpha.md", size: 4, modified: TIME },
      { kind: "page", path: "Overview.md", name: "Overview.md", size: 10, modified: TIME },
    ]);
  });

  it("buildPageTree orders two names equal but for letter case by the exact name", () => {
    const pages: TreeEntry[] = [
      { kind: "page", path: "a.md", size: 1, modified: TIME },
      { kind: "page", path: "A.md", size: 1, modified: TIME },
    ];
    expect(buildPageTree(pages).map((node) => node.path)).toEqual(["A.md", "a.md"]);
  });

  it("allFolderPaths lists every folder of the tree, parents first", () => {
    expect(allFolderPaths(buildPageTree(ENTRIES))).toEqual(["archive", "Notes", "Notes/2026", "Notes/2026/Q1"]);
  });

  it("skippedLine says nothing when the server skipped no entry", () => {
    expect(skippedLine(0)).toBeNull();
  });

  it("skippedLine gives the count when the server skipped entries", () => {
    expect([skippedLine(1), skippedLine(3)]).toEqual([
      "1 entry in this project's pages folder is not shown.",
      "3 entries in this project's pages folder are not shown.",
    ]);
  });
});

describe("page buttons (US-PG-1 (PRD), PRJ-2 archived reads only)", () => {
  it("pageActions offers open, rename, move and delete when the project is active", () => {
    expect(pageActions("active")).toEqual(["open", "rename", "move", "delete"]);
  });

  it("pageActions offers only open when the project is archived", () => {
    expect(pageActions("archived")).toEqual(["open"]);
  });

  it("folderActions offers new page and new folder at the top of an active project's pages", () => {
    expect(folderActions("", "active")).toEqual(["new-page", "new-folder"]);
  });

  it("folderActions offers every folder button when an active project's folder is above the depth limit", () => {
    expect(folderActions("Notes", "active")).toEqual(["new-page", "new-folder", "rename", "move"]);
  });

  it("folderActions offers no new folder when the folder is at the shared depth limit", () => {
    expect(folderActions("Notes/2026/Q1", "active")).toEqual(["new-page", "rename", "move"]);
  });

  it("folderActions offers nothing when the project is archived", () => {
    expect([folderActions("", "archived"), folderActions("Notes", "archived")]).toEqual([[], []]);
  });

  const FOLDERS = ["archive", "Notes", "Notes/2026", "Notes/2026/Q1"];

  it("moveTargets offers the top and every folder but the page's own when the entry is a page", () => {
    expect(moveTargets(FOLDERS, { kind: "page", path: "Notes/A.md" })).toEqual(["", "archive", "Notes/2026", "Notes/2026/Q1"]);
  });

  it("moveTargets leaves out the folder itself, its own folder and its sub-folders when the entry is a folder", () => {
    expect(moveTargets(FOLDERS, { kind: "folder", path: "Notes/2026" })).toEqual(["", "archive"]);
  });

  it("moveTargets leaves out a target where the moved folder would sit deeper than the shared limit", () => {
    expect(moveTargets(FOLDERS, { kind: "folder", path: "archive" })).toEqual(["Notes", "Notes/2026"]);
  });
});

describe("names typed for pages and folders (PG-1 via shared/page-names)", () => {
  it("pageNameFromInput trims the name and adds .md when it has none", () => {
    expect([pageNameFromInput("  Plan "), pageNameFromInput("Plan.md")]).toEqual([
      { ok: true, name: "Plan.md" },
      { ok: true, name: "Plan.md" },
    ]);
  });

  it.each(["", "CLAUDE", "claude.md", "con", "a/b", ".hidden"])("pageNameFromInput refuses %j with the fixed sentence", (text) => {
    expect(pageNameFromInput(text)).toEqual({ ok: false, line: PAGE_NAME_REFUSED });
  });

  it("PAGE_NAME_REFUSED names the rule", () => {
    expect(PAGE_NAME_REFUSED).toBe(
      "A page name is 1 to 80 characters of letters, digits, spaces and - _ ( ) . , ' only, and cannot start with a full stop or a space or end with a space or a full stop. Names Claude Code reads as instructions (such as CLAUDE.md) and names Windows reserves (such as CON) are not allowed.",
    );
  });

  it("folderNameFromInput trims the name", () => {
    expect(folderNameFromInput(" Notes ")).toEqual({ ok: true, name: "Notes" });
  });

  it.each([".claude", "CON", "x/y", ""])("folderNameFromInput refuses %j with the fixed sentence", (text) => {
    expect(folderNameFromInput(text)).toEqual({ ok: false, line: FOLDER_NAME_REFUSED });
  });

  it("FOLDER_NAME_REFUSED names the rule", () => {
    expect(FOLDER_NAME_REFUSED).toBe(
      "A folder name is 1 to 80 characters of letters, digits, spaces and - _ ( ) . , ' only, and cannot start with a full stop or a space or end with a space or a full stop. Names Claude Code reads as instructions (such as .claude) and names Windows reserves (such as CON) are not allowed.",
    );
  });
});

describe("page answers (PG-2 refusals, R5)", () => {
  it.each([
    ["settings-invalid", "The Zaki settings or folder need attention: see Set up further down this screen."],
    ["project-not-found", "Zaki cannot find this project. Refresh the projects list."],
    ["project-archived", "This project is archived, so its pages cannot be changed. Unarchive it first."],
    ["invalid-name", "That name is not one a page or folder can have."],
    ["invalid-path", "Zaki cannot use that page path."],
    ["not-found", "That page or folder is no longer there. Refresh the page list."],
    ["outside-pages", "Zaki refused: that is not inside the project's pages folder."],
    ["not-a-page", "That is not a page Zaki can use: it is a link, a folder or a file with a second name."],
    ["not-a-folder", "That is not a folder Zaki can use."],
    ["exists", "A page or folder with that name is already there."],
    ["too-deep", "Pages can sit at most 3 folders deep."],
    ["too-large", "That page is larger than 1 MiB, so Zaki does not show it here."],
  ] as const)("pageAnswerLine gives a fixed sentence when the page call refuses with %s", (reason, line) => {
    expect(pageAnswerLine({ ok: false, reason })).toBe(line);
  });

  it("pageAnswerLine names only the system code when the pages folder could not be read", () => {
    expect(pageAnswerLine({ ok: false, reason: "unreadable", code: "EPERM" })).toBe("Zaki could not read or change the pages folder (system code EPERM).");
  });
});

// BT-5c/T-0137 (UI-11, PRJ-7, PRJ-9, PG-5): the Projects tab.
function task(id: string, status: TaskStatus, project: string | null): Task {
  return taskSchema.parse({
    id,
    title: "Task " + id,
    status,
    created: TIME,
    updated: TIME,
    due: null,
    sources: [{ note: "sources/notion/20261203T100000Z-0a1b2c3d/meeting-notes.md", link: "https://www.notion.so/abc", quote: "a quote", author: null }],
    related: [],
    session: null,
    rejectReason: null,
    rejectNote: null,
    project,
    proposed_project: null,
    brief: "",
    nextStep: "Next.",
  });
}

// Project "acme" has one task of every status; "other" and no project each hold an open task that must stay out.
const RAIL_TASKS: Task[] = [
  task("t-000000000001", "todo", "acme"),
  task("t-000000000002", "in_progress", "other"),
  task("t-000000000003", "triage", "acme"),
  task("t-000000000004", "in_progress", "acme"),
  task("t-000000000005", "todo", null),
  task("t-000000000006", "done", "acme"),
  task("t-000000000007", "rejected", "acme"),
  task("t-000000000008", "todo", "acme"),
];

describe("the Projects tab (UI-11)", () => {
  it("PROJECTS_LABELS gives every word of the tab when it renders", () => {
    expect(PROJECTS_LABELS).toEqual({
      newProject: "+ New project",
      suggestsHeading: "Zaki suggests",
      create: "Create",
      notNow: "Not now",
      pagesHeading: "Pages",
      newPage: "New page",
      edit: "Edit beside chats",
      more: "⋯",
      backToPages: "‹ Pages",
      tasksHeading: "Tasks",
      chatsHeading: "Chats",
      newChat: "New chat in this project",
      pickProject: "Pick a project to see its pages, tasks and chats.",
      noOpenTasks: "No open tasks in this project.",
      noChats: "No chats in this project yet.",
      editArchived: "This project is archived, so its pages can only be read here. Unarchive it from its ⋯ menu to edit.",
    });
  });

  it("projectOpenTasks lists only this project's to-do and in-progress tasks when other projects and statuses are present", () => {
    expect(projectOpenTasks(RAIL_TASKS, "acme").map((t) => t.id)).toEqual(["t-000000000001", "t-000000000004", "t-000000000008"]);
  });

  it("projectTaskCount equals the length of each project's rail list when tasks are mixed", () => {
    expect(["acme", "other", "none"].map((slug) => [projectTaskCount(RAIL_TASKS, slug), projectOpenTasks(RAIL_TASKS, slug).length])).toEqual([
      [3, 3],
      [1, 1],
      [0, 0],
    ]);
  });

  it("the menus and Edit follow PRJ-9 and PG when the project is active or archived", () => {
    expect({
      active: [projectMenuActions("active"), pageMenuActions("active"), canEditPage("active")],
      archived: [projectMenuActions("archived"), pageMenuActions("archived"), canEditPage("archived")],
    }).toEqual({
      active: [["rename", "archive"], ["rename", "move", "delete"], true],
      archived: [["unarchive"], [], false],
    });
  });

  it("isProjectChat keeps only foreground agents of the project's workspace when others are present", () => {
    expect([
      isProjectChat({ workspaceId: "ws-acme", background: false }, "ws-acme"),
      isProjectChat({ workspaceId: "ws-other", background: false }, "ws-acme"),
      isProjectChat({ workspaceId: "ws-acme", background: true }, "ws-acme"),
      isProjectChat({ workspaceId: "", background: false }, null),
      isProjectChat({ workspaceId: "ws-acme", background: false }, null),
    ]).toEqual([true, false, false, false, false]);
  });

  it("archivedLink counts the archived projects and hides at zero when the switch is off or on", () => {
    expect([archivedLink(0, false), archivedLink(1, false), archivedLink(2, false), archivedLink(2, true)]).toEqual([
      null,
      "Archived · 1",
      "Archived · 2",
      "Hide archived",
    ]);
  });
});

describe("the Projects tab, as designed (UI-11, UI-19)", () => {
  it("projectSummaryLine counts open tasks, pages and chats with the right plurals when each is zero, one or many", () => {
    expect([
      projectSummaryLine({ tasks: 0, pages: 0, chats: 0 }),
      projectSummaryLine({ tasks: 1, pages: 1, chats: 1 }),
      projectSummaryLine({ tasks: 3, pages: 4, chats: 2 }),
    ]).toEqual(["0 open tasks · 0 pages · 0 chats", "1 open task · 1 page · 1 chat", "3 open tasks · 4 pages · 2 chats"]);
  });

  it("projectSummaryLine leaves out a count that is not known yet and says nothing when none is", () => {
    expect([
      projectSummaryLine({ tasks: null, pages: 2, chats: 0 }),
      projectSummaryLine({ tasks: 5, pages: null, chats: null }),
      projectSummaryLine({ tasks: null, pages: null, chats: null }),
    ]).toEqual(["2 pages · 0 chats", "5 open tasks", null]);
  });

  it("pageShownName and pageShownPath drop one trailing .md when the page is nested or its name has dots", () => {
    expect([
      pageShownName("Overview.md"),
      pageShownName("v1.2 notes.md"),
      pageShownName("a.md.md"),
      pageShownPath("Clients/Acme.md"),
      pageShownPath("Clients/2026/Call notes 3.12.md"),
    ]).toEqual(["Overview", "v1.2 notes", "a.md", "Clients/Acme", "Clients/2026/Call notes 3.12"]);
  });

  it("renameStartText starts from the shown name only when typing it back names the same page", () => {
    expect([renameStartText("Overview.md"), renameStartText("v1.2 notes.md"), renameStartText("a.md.md")]).toEqual(["Overview", "v1.2 notes", "a.md.md"]);
  });

  it("arrivalProject opens the first active project in the server's order when nothing is selected", () => {
    expect(arrivalProject({ ok: true, projects: [ALPHA, ZETA, GENERAL], unreadable: 0 }, null)).toEqual("zeta");
  });

  it("arrivalProject keeps a selection and opens nothing when the list is not loaded, refused or has no active project", () => {
    const listed = { ok: true as const, projects: [ALPHA, ZETA, GENERAL], unreadable: 0 };
    expect([
      arrivalProject(listed, "general"),
      arrivalProject(listed, "alpha"),
      arrivalProject(null, null),
      arrivalProject({ ok: false, reason: "unreadable", code: "EACCES" }, null),
      arrivalProject({ ok: true, projects: [ALPHA], unreadable: 0 }, null),
    ]).toEqual([null, null, null, null, null]);
  });

  it("editedLine says when the page changed as people say it in his time zone when it is recent or older", () => {
    const now = new Date("2026-12-06T13:00:00.000Z");
    const twoHoursEast = () => 120;
    expect([editedLine("2026-12-06T11:00:00.000Z", now, twoHoursEast), editedLine("2026-10-20T23:30:00.000Z", now, twoHoursEast)]).toEqual([
      "Edited 2 h ago",
      "Edited 21 Oct",
    ]);
  });
});

describe("the header's New page (UI-11, red-team round 1 S1)", () => {
  it("headerNewPage shows only for an active project whose page list has loaded for it", () => {
    const loaded = { slug: "zeta", answer: { ok: true as const, entries: [], skipped: 0 } };
    expect([
      headerNewPage("active", "zeta", loaded),
      headerNewPage("active", "zeta", null),
      headerNewPage("active", "zeta", { slug: "zeta", answer: { ok: false, reason: "project-not-found" } }),
      headerNewPage("active", "zeta", { slug: "other", answer: loaded.answer }),
      headerNewPage("archived", "zeta", loaded),
    ]).toEqual([true, false, false, false, false]);
  });
});

describe("a pressed page opens in place of the page list (UI-11, T-0164)", () => {
  const OPEN: ProjectsSelection = { slug: "acme", path: "notes/plan.md" };

  it("projectsMiddle shows a page only when both its project and its path are named", () => {
    expect([
      projectsMiddle({ slug: null, path: null }),
      projectsMiddle({ slug: "acme", path: null }),
      projectsMiddle({ slug: null, path: "notes/plan.md" }),
      projectsMiddle(OPEN),
    ]).toEqual([{ kind: "list" }, { kind: "list" }, { kind: "list" }, { kind: "page", slug: "acme", path: "notes/plan.md" }]);
  });

  it("projectsSelectionAfter returns an open page to the list when he goes back, switches project or deletes it", () => {
    const back = projectsSelectionAfter(OPEN, { kind: "back" });
    const switched = projectsSelectionAfter(OPEN, { kind: "select-project", slug: "zeta" });
    const deleted = projectsSelectionAfter(OPEN, { kind: "deleted", slug: "acme", path: "notes/plan.md" });
    expect([OPEN, back, switched, deleted].map((selection) => [selection, projectsMiddle(selection).kind])).toEqual([
      [{ slug: "acme", path: "notes/plan.md" }, "page"],
      [{ slug: "acme", path: null }, "list"],
      [{ slug: "zeta", path: null }, "list"],
      [{ slug: "acme", path: null }, "list"],
    ]);
  });

  it("projectsSelectionAfter keeps the open page when another page or another project's page of the same path is deleted", () => {
    expect([
      projectsSelectionAfter(OPEN, { kind: "deleted", slug: "acme", path: "notes/other.md" }),
      projectsSelectionAfter(OPEN, { kind: "deleted", slug: "zeta", path: "notes/plan.md" }),
      projectsSelectionAfter(OPEN, { kind: "deleted", slug: "acme", path: "notes" }),
    ]).toEqual([OPEN, OPEN, OPEN]);
  });

  it("openPageActions offers the page menu only for an active project's page that is in the loaded page list", () => {
    expect([
      openPageActions("active", true),
      openPageActions("active", false),
      openPageActions("archived", true),
      openPageActions("archived", false),
      openPageActions(null, true),
      openPageActions(null, false),
    ]).toEqual([["back", "edit", "more"], ["back", "edit"], ["back"], ["back"], ["back"], ["back"]]);
  });
});

// BT-5d/T-0172 (UI-11, PRJ-7, PRJ-9): the side lists use the Tasks words; true suggestion lines; New chat; no source paths.
const CLIENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const clientSource = (name: string) => readFile(path.join(CLIENT_DIR, name), "utf8");
const count = (text: string, pattern: RegExp) => (text.match(new RegExp(pattern.source, "g")) ?? []).length;

const PAGE = { type: "deal", page: "acme-seed.md" };
function railTask(id: string, status: TaskStatus): Task {
  return taskSchema.parse({
    id,
    title: "Task " + id,
    status,
    created: TIME,
    updated: TIME,
    due: null,
    sources: [{ note: "sources/notion/20261203T100000Z-0a1b2c3d/meeting-notes.md", link: "https://www.notion.so/abc", quote: "a quote", author: null }],
    related: [PAGE],
    session: null,
    rejectReason: status === "rejected" ? "not_mine" : null,
    rejectNote: null,
    project: "acme",
    proposed_project: null,
    brief: "",
    nextStep: "Next.",
  });
}
const ID = "t-0000000000aa";
const known = (state: "needs-you" | "zaki-on-it" | "ready-to-review" | null): TaskStates => new Map([[ID, state]]);
const NONE_KNOWN: TaskStates = new Map([["t-0000000000bb", "needs-you"]]);

describe("a task reads the same on the Projects rail, the Brain rail and Tasks (UI-11, UI-2)", () => {
  // Words typed by hand, never read from STATE_WORDS, so a changed word on any surface fails here.
  it.each([
    ["a suggestion", "triage", NONE_KNOWN, "New"],
    ["a to-do task Today places nowhere", "todo", NONE_KNOWN, "To do"],
    ["a to-do task while Today has not answered", "todo", null, "To do"],
    ["a to-do task that needs him", "todo", known("needs-you"), "Needs you"],
    ["an in-progress task Zaki is on", "in_progress", known("zaki-on-it"), "Zaki is on it"],
    ["an in-progress task ready to review", "in_progress", known("ready-to-review"), "Ready to review"],
    ["an in-progress task Today names with no state", "in_progress", known(null), null],
    ["an in-progress task while Today has not answered", "in_progress", null, null],
    ["a done task", "done", NONE_KNOWN, "Done"],
    ["a rejected task", "rejected", NONE_KNOWN, "Not for me"],
  ] as const)("each surface shows %s with the same word", (_arm, status, states, word) => {
    const subject = railTask(ID, status);
    const state = rowState(subject, states);
    const list: TasksListOutput = { ok: true, tasks: [subject], unparsed: 0 };
    const brain = relatedTaskRows(list, PAGE.type, PAGE.page, (t) => railStateWord(rowState(t, states))).rows.map((row) => row.word);
    expect({ tasks: state === null ? null : STATE_WORDS[state], projects: railStateWord(state), brain }).toEqual({ tasks: word, projects: word, brain: [word] });
  });

  // The two views are not rendered by a unit test, so their one call is pinned by its text; each matcher is shown a sample of the old call.
  const PROJECTS_RAIL = /meta=\{railStateWord\(rowState\(task, states\)\) \?\? undefined\}/;
  const PROJECTS_STATES = /const states = taskStates\(props\.today\);/;
  const BRAIN_RAIL = /relatedTaskRows\(tasks, type, name, \(task\) => railStateWord\(rowState\(task, states\)\)\)/;
  const BRAIN_STATES = /const states = taskStates\(today\);/;
  it("the Projects view words its rail from Today's states, and the matcher refuses the old status-only call", async () => {
    const view = await clientSource("projects-view.tsx");
    expect([count(view, PROJECTS_RAIL), count(view, PROJECTS_STATES), count(view, /railStateWord\(task\)/)]).toEqual([1, 1, 0]);
    expect(count("meta={railStateWord(task)}", PROJECTS_RAIL)).toBe(0);
  });

  it("the Brain page words its rail from Today's states, and the matcher refuses the old call", async () => {
    const view = await clientSource("brain-page-view.tsx");
    expect([count(view, BRAIN_RAIL), count(view, BRAIN_STATES), count(view, /relatedTaskRows\(tasks, type, name\)/)]).toEqual([1, 1, 0]);
    expect(count("relatedTaskRows(tasks, type, name)", BRAIN_RAIL)).toBe(0);
  });
});

describe("New chat follows projectActions (PRJ-9, UI-11)", () => {
  it("offersNewChat is off for an archived project and on for an active one and General", () => {
    expect([offersNewChat(ALPHA), offersNewChat(ZETA), offersNewChat(GENERAL)]).toEqual([false, true, true]);
  });

  it("the Projects view shows New chat only where offersNewChat allows, and the matcher refuses the old inline check", async () => {
    const view = await clientSource("projects-view.tsx");
    const GUARDED = /\{offersNewChat\(current\) \? <Button label=\{PROJECTS_LABELS\.newChat\}/;
    expect([count(view, /PROJECTS_LABELS\.newChat/), count(view, GUARDED)]).toEqual([1, 1]);
    expect(count('{current.status === "active" ? <Button label={PROJECTS_LABELS.newChat}', GUARDED)).toBe(0);
  });
});

describe("a suggestion's source shows no file path (PRJ-7, UI-11)", () => {
  const PAGE_NOTE = "sources/pages/20261204T100000Z-0a1b2c3d/acme-overview-0a1b2c3d.md";
  const WEB_NOTE = "sources/notion/20261203T100000Z-0a1b2c3d/meeting-notes.md";
  const SUGGESTION = projectProposalSchema.parse({
    id: "p-00000000000a",
    title: "Cairo office lease",
    reason: "Several notes discuss the lease.",
    sources: [
      { note: WEB_NOTE, link: "https://www.notion.so/lease" },
      { note: PAGE_NOTE, link: "projects/acme-deal/pages/Overview.md" },
      { note: WEB_NOTE, link: "https:///Users/dot/private/lease.md" },
    ],
    status: "open",
    created: TIME,
  });

  it("suggestionSourceCards gives Open original, Open page, or the refused sentence, and never a note or a link", () => {
    const cards = suggestionSourceCards(SUGGESTION);
    expect(cards).toEqual([
      { open: { label: "Open original", target: { kind: "web", url: "https://www.notion.so/lease" } }, refused: null },
      { open: { label: "Open page", target: { kind: "page", slug: "acme-deal", path: "Overview.md" } }, refused: null },
      { open: null, refused: LINK_REFUSED_LINE },
    ]);
    const shown = JSON.stringify(cards.map((card) => [card.open === null ? null : card.open.label, card.refused]));
    const given = JSON.stringify(SUGGESTION);
    const paths = [WEB_NOTE, PAGE_NOTE, "projects/acme-deal/pages/Overview.md", "https:///Users/dot/private/lease.md"];
    expect([paths.map((p) => given.includes(p)), paths.map((p) => shown.includes(p))]).toEqual([
      [true, true, true, true],
      [false, false, false, false],
    ]);
  });

  it("the suggestion cards print no source's note or link, and the matcher catches each", async () => {
    const strip = await clientSource("proposals-strip.tsx");
    const RAW = /source\.(note|link)\b/;
    expect([count(strip, RAW), count(strip, /suggestionSourceCards\(proposal\)/)]).toEqual([0, 2]);
    expect([count("{source.note}", RAW), count("link={source.link}", RAW), count("source.notes", RAW)]).toEqual([1, 1, 0]);
  });
});

// BT-5d/T-0172 rt1 S1-S3: where Today's answer and the task list reach the rails and the naming line.
describe("the wiring that feeds the rails and the naming line (UI-11, PRJ-7)", () => {
  it("the Brain page reads today.read and keeps its answer, and the matcher refuses a page that never reads it", async () => {
    const view = await clientSource("brain-page-view.tsx");
    const READS = /rpc\.current\.readToday\(\{\}\)\.then\(\s*\(answer\) => \{\s*if \(alive\.current\) setToday\(answer\);/;
    expect(count("rpc.current.listTasks({}).then(\n      (list) => {\n        if (alive.current) setTasks(list);", READS)).toBe(0);
    expect([count(view, READS), count(view, /useRpc\(todayReadRpc\)/)]).toEqual([1, 1]);
  });

  it("the Zaki screen hands the Projects tab its today.read answer, and the matcher refuses a null one", async () => {
    const screen = await clientSource("zaki-screen.tsx");
    const HANDS = /<ProjectsView\b(?:(?!\/>)[\s\S])*?\btoday=\{today\.answer\}/;
    expect(count('<ProjectsView\n  key="projects"\n  today={null}\n/>', HANDS)).toBe(0);
    expect(count(screen, HANDS)).toBe(1);
  });

  it("the suggestion cards word the naming line from the task list answer, and the matcher refuses the old count over a list", async () => {
    const strip = await clientSource("proposals-strip.tsx");
    const view = await clientSource("projects-view.tsx");
    const cards = strip.slice(strip.indexOf("export function SuggestionCards("));
    const LINE = /const naming = \(id: string\) => suggestionNamingLine\(id, tasks, answer\);/;
    const SHOWN = /\{naming\(proposal\.id\) !== null \? <Text style=\{styles\.muted\}>\{naming\(proposal\.id\)\}<\/Text> : null\}/;
    const PASSED = /<SuggestionCards\s+answer=\{proposals\}\s+tasks=\{tasks\}/;
    const old = "<Text style={styles.muted}>{namingLine(namingCount(proposal.id, tasks, answer))}</Text>";
    expect([count(old, LINE), count(old, SHOWN), count("<SuggestionCards\n        answer={proposals}\n        tasks={allTasks}", PASSED)]).toEqual([0, 0, 0]);
    expect([cards.length > 0, count(cards, LINE), count(cards, SHOWN), count(cards, /namingLine\(/), count(view, PASSED)]).toEqual([true, 1, 1, 0, 1]);
  });
});
