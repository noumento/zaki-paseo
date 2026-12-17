// What the projects view on the Zaki screen says and offers (BT-4/T-0100: PRJ-9, PG-5, US-PRJ-1 and
// US-PG-1 (PRD)). Plain functions, so tests reach them. Titles, slugs and page names are plain strings
// for Text. Which buttons a project or page shows follows only its status as the server sent it:
// General gets an active project's buttons and the server answers its archive with its own sentence.
// Every name rule and the folder depth come from shared/page-names.ts; the server checks them again and
// its refusal is shown. Counts come from the server's answer, never from a client-side recount.
import { isPageFolderName, isPageName, PAGE_EXTENSION, PAGE_MAX_FOLDER_DEPTH, PAGE_NAME_MAX } from "../shared/page-names";
import type { PageRefusalReason, PagesTreeOutput } from "../shared/pages-rpc";
import type { ProjectFile, ProjectStatus } from "../shared/projects";
import type { ProjectProposal } from "../shared/projects-rpc";
import type { Task } from "../shared/tasks";
import { sourceTarget, type SourceTarget } from "./source-target";
import { LINK_REFUSED_LINE, PREVIEW_HEADINGS, STATE_WORDS } from "./task-labels";
import type { RowState } from "./tasks-list";
import { plural } from "./ui/plural";
import { ago, type Offset } from "./ui/time";
import type {
  ProjectRefusalReason,
  ProjectsArchiveOutput,
  ProjectsCreateOutput,
  ProjectsListOutput,
  ProjectsOpenOutput,
  ProjectsRenameOutput,
  ProjectsUnarchiveOutput,
} from "../shared/projects-rpc";

export type ProjectAction = "open" | "rename" | "archive" | "unarchive";
export type FolderAction = "new-page" | "new-folder" | "rename" | "move";
export type PageAction = "open" | "rename" | "move" | "delete";

export const PROJECT_ACTION_LABELS: Record<ProjectAction, string> = { open: "Open", rename: "Rename", archive: "Archive", unarchive: "Unarchive" };
export const FOLDER_ACTION_LABELS: Record<FolderAction, string> = { "new-page": "New page", "new-folder": "New folder", rename: "Rename", move: "Move" };
export const PAGE_ACTION_LABELS: Record<PageAction, string> = { open: "Open", rename: "Rename", move: "Move", delete: "Delete" };
export const SHOW_ARCHIVED_LABEL = "Show archived";
/** The name a move target shows for the top of the project's pages folder. */
export const TOP_FOLDER_LABEL = "Top of the pages";

export type ProjectsSection = { rows: ProjectFile[]; lines: string[] };
export type ProjectAnswer = ProjectsCreateOutput | ProjectsRenameOutput | ProjectsArchiveOutput | ProjectsUnarchiveOutput | ProjectsOpenOutput;
export type PageRefusal = { ok: false; reason: PageRefusalReason } | { ok: false; reason: "unreadable"; code: string };
export type TreeEntry = Extract<PagesTreeOutput, { ok: true }>["entries"][number];
export type PageNode =
  | { kind: "folder"; path: string; name: string; children: PageNode[] }
  | { kind: "page"; path: string; name: string; size: number; modified: string };
export type NameResult = { ok: true; name: string } | { ok: false; line: string };
export type OpenProjectRoute = { kind: "navigate" } | { kind: "sentence"; text: string };

const NAME_RULE = `1 to ${PAGE_NAME_MAX} characters of letters, digits, spaces and - _ ( ) . , ' only, and cannot start with a full stop or a space or end with a space or a full stop.`;
export const PAGE_NAME_REFUSED = `A page name is ${NAME_RULE} Names Claude Code reads as instructions (such as CLAUDE.md) and names Windows reserves (such as CON) are not allowed.`;
export const FOLDER_NAME_REFUSED = `A folder name is ${NAME_RULE} Names Claude Code reads as instructions (such as .claude) and names Windows reserves (such as CON) are not allowed.`;

/**
 * PRJ-9: an active project (General included) can be opened, renamed and archived; an archived one only
 * unarchived, because the server refuses to open it. Its pages stay readable through the preview.
 */
export function projectActions(project: Pick<ProjectFile, "status">): ProjectAction[] {
  return project.status === "active" ? ["open", "rename", "archive"] : ["unarchive"];
}

/** Whether the selected project is among the rows shown; when not, its page preview shows above the list. */
export function selectionShown(rows: readonly Pick<ProjectFile, "slug">[], slug: string | null): boolean {
  return slug !== null && rows.some((row) => row.slug === slug);
}

/** The server refuses page writes on an archived project (T-0098 ruling); the view does not offer them. */
export function pageWritesAllowed(status: ProjectStatus): boolean {
  return status === "active";
}

/** The server's count of folders in projects/ without a valid project file; never their names. */
export function unreadableLine(count: number): string | null {
  if (count === 0) return null;
  return count === 1
    ? "1 folder in the projects folder could not be read as a project."
    : count + " folders in the projects folder could not be read as projects.";
}

/** The rows in the server's order, archived ones only while the switch is on. */
export function projectsSection(answer: ProjectsListOutput | null, showArchived: boolean): ProjectsSection {
  if (answer === null) return { rows: [], lines: ["Loading projects..."] };
  if (!answer.ok) return { rows: [], lines: [projectRefusalLine(answer)] };
  const rows = answer.projects.filter((project) => showArchived || project.status === "active");
  const lines: string[] = [];
  const unreadable = unreadableLine(answer.unreadable);
  if (unreadable !== null) lines.push(unreadable);
  if (rows.length === 0) lines.push("No projects to show.");
  return { rows, lines };
}

const STORE_REFUSAL_LINES: Record<ProjectRefusalReason, string> = {
  "settings-invalid": "The Zaki settings or folder need attention: see Set up further down this screen.",
  "not-found": "Zaki cannot find the projects folder or this project's folder. Press Set up, then Refresh.",
  "outside-zaki-folder": "Zaki refused: the projects folder or this project's folder is a link out of the Zaki folder.",
  "not-a-plain-file": "Zaki refused: this project's file is a link or not a plain file.",
  "not-a-project": "This folder has no project file Zaki can read.",
  "bad-slug": "Zaki cannot use that project name.",
};

type StoreRefusal =
  | { ok: false; reason: ProjectRefusalReason }
  | { ok: false; reason: "unreadable"; code: string }
  | { ok: false; reason: "unwritable"; code: string };

function projectRefusalLine(refusal: StoreRefusal): string {
  if (refusal.reason === "unreadable") return "Zaki could not read the projects folder (system code " + refusal.code + ").";
  if (refusal.reason === "unwritable") return "Zaki could not save the project (system code " + refusal.code + ").";
  return STORE_REFUSAL_LINES[refusal.reason];
}

/** The line after a project call: a sentence the server sent is shown exactly as sent; nothing after a plain success. */
export function projectAnswerLine(answer: ProjectAnswer): string | null {
  if ("message" in answer) return answer.message;
  if (answer.ok) return null;
  return projectRefusalLine(answer);
}

/** R1: Paseo's navigation when the host has it; otherwise where the project's workspace is in Paseo's sidebar (group = slug, workspace = title, T-0096). */
export function openProjectRoute(hasNavigation: boolean, project: Pick<ProjectFile, "slug" | "title">): OpenProjectRoute {
  if (hasNavigation) return { kind: "navigate" };
  return { kind: "sentence", text: `Open it from Paseo's sidebar: under the project "${project.slug}", the workspace "${project.title}".` };
}

const PAGE_REFUSAL_LINES: Record<PageRefusalReason, string> = {
  "settings-invalid": "The Zaki settings or folder need attention: see Set up further down this screen.",
  "project-not-found": "Zaki cannot find this project. Refresh the projects list.",
  "project-archived": "This project is archived, so its pages cannot be changed. Unarchive it first.",
  "invalid-name": "That name is not one a page or folder can have.",
  "invalid-path": "Zaki cannot use that page path.",
  "not-found": "That page or folder is no longer there. Refresh the page list.",
  "outside-pages": "Zaki refused: that is not inside the project's pages folder.",
  "not-a-page": "That is not a page Zaki can use: it is a link, a folder or a file with a second name.",
  "not-a-folder": "That is not a folder Zaki can use.",
  exists: "A page or folder with that name is already there.",
  "too-deep": `Pages can sit at most ${PAGE_MAX_FOLDER_DEPTH} folders deep.`,
  "too-large": "That page is larger than 1 MiB, so Zaki does not show it here.",
};

/** Why a page call was refused, as a fixed sentence; no refusal carries a path. */
export function pageAnswerLine(answer: PageRefusal): string {
  if (answer.reason === "unreadable") return "Zaki could not read or change the pages folder (system code " + answer.code + ").";
  return PAGE_REFUSAL_LINES[answer.reason];
}

const fold = (name: string) => name.toLowerCase();
function byName(a: PageNode, b: PageNode): number {
  if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
  const fa = fold(a.name);
  const fb = fold(b.name);
  if (fa !== fb) return fa < fb ? -1 : 1;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/** PG-5: the flat pages.tree list as nested folders; a page whose folder the list does not name still appears under it. */
export function buildPageTree(entries: readonly TreeEntry[]): PageNode[] {
  const root: PageNode[] = [];
  const folders = new Map<string, Extract<PageNode, { kind: "folder" }>>();
  const folderAt = (path: string): PageNode[] => {
    if (path === "") return root;
    const known = folders.get(path);
    if (known) return known.children;
    const cut = path.lastIndexOf("/");
    const node: Extract<PageNode, { kind: "folder" }> = { kind: "folder", path, name: path.slice(cut + 1), children: [] };
    folders.set(path, node);
    folderAt(cut === -1 ? "" : path.slice(0, cut)).push(node);
    return node.children;
  };
  for (const entry of entries) {
    if (entry.kind === "folder") {
      folderAt(entry.path);
      continue;
    }
    const cut = entry.path.lastIndexOf("/");
    folderAt(cut === -1 ? "" : entry.path.slice(0, cut)).push({
      kind: "page",
      path: entry.path,
      name: entry.path.slice(cut + 1),
      size: entry.size,
      modified: entry.modified,
    });
  }
  const sort = (nodes: PageNode[]) => {
    nodes.sort(byName);
    for (const node of nodes) if (node.kind === "folder") sort(node.children);
  };
  sort(root);
  return root;
}

/** Every folder of a built tree, parents before their children, in the tree's order. */
export function allFolderPaths(nodes: readonly PageNode[]): string[] {
  const paths: string[] = [];
  for (const node of nodes) {
    if (node.kind !== "folder") continue;
    paths.push(node.path);
    paths.push(...allFolderPaths(node.children));
  }
  return paths;
}

/** The server's count of entries it did not name; never their names. */
export function skippedLine(count: number): string | null {
  if (count === 0) return null;
  return count === 1 ? "1 entry in this project's pages folder is not shown." : count + " entries in this project's pages folder are not shown.";
}

const depthOf = (folderPath: string) => (folderPath === "" ? 0 : folderPath.split("/").length);

/** A folder's buttons ("" is the top of pages/): nothing on an archived project; no new folder at the shared depth limit. */
export function folderActions(folderPath: string, status: ProjectStatus): FolderAction[] {
  if (!pageWritesAllowed(status)) return [];
  const actions: FolderAction[] = ["new-page"];
  if (depthOf(folderPath) < PAGE_MAX_FOLDER_DEPTH) actions.push("new-folder");
  if (folderPath !== "") actions.push("rename", "move");
  return actions;
}

/** A page's buttons: an archived project's pages can only be opened. */
export function pageActions(status: ProjectStatus): PageAction[] {
  return pageWritesAllowed(status) ? ["open", "rename", "move", "delete"] : ["open"];
}

const parentOf = (path: string) => {
  const cut = path.lastIndexOf("/");
  return cut === -1 ? "" : path.slice(0, cut);
};

/**
 * Where an entry may be moved: the top ("") and the given folders, without its own folder. A folder is
 * not offered itself, its sub-folders, or a target where it and its deepest sub-folder would sit deeper
 * than the shared limit. The server checks the move again.
 */
export function moveTargets(folders: readonly string[], entry: { kind: "folder" | "page"; path: string }): string[] {
  const current = parentOf(entry.path);
  let height = 0;
  if (entry.kind === "folder") {
    const own = depthOf(entry.path);
    height = 1;
    for (const folder of folders) {
      if (folder.startsWith(entry.path + "/")) height = Math.max(height, depthOf(folder) - own + 1);
    }
  }
  return ["", ...folders].filter((target) => {
    if (target === current) return false;
    if (entry.kind === "page") return true;
    if (target === entry.path || target.startsWith(entry.path + "/")) return false;
    return depthOf(target) + height <= PAGE_MAX_FOLDER_DEPTH;
  });
}

/** A typed page name: trimmed, ".md" added when missing, then PG-1's shared check. */
export function pageNameFromInput(text: string): NameResult {
  const trimmed = text.trim();
  const name = trimmed.endsWith(PAGE_EXTENSION) ? trimmed : trimmed + PAGE_EXTENSION;
  return isPageName(name) ? { ok: true, name } : { ok: false, line: PAGE_NAME_REFUSED };
}

/** A typed folder name: trimmed, then PG-1's shared check. */
export function folderNameFromInput(text: string): NameResult {
  const name = text.trim();
  return isPageFolderName(name) ? { ok: true, name } : { ok: false, line: FOLDER_NAME_REFUSED };
}

// BT-5c/T-0137 (UI-11): the Projects tab's words, its rail and its menus. Plain functions, so tests reach them.

/** Every word the Projects tab shows that is not a server's sentence (UI-2, UI-11). */
export const PROJECTS_LABELS = {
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
} as const;

/** The quiet link at the foot of the project list: null when nothing is archived. The count is of the server's list. */
export function archivedLink(count: number, shown: boolean): string | null {
  if (count === 0) return null;
  if (shown) return "Hide archived";
  return "Archived · " + count;
}

/** UI-11: the rail's open tasks are this project's to-do and in-progress tasks, in the server's order. */
export function projectOpenTasks(tasks: readonly Task[], slug: string): Task[] {
  return tasks.filter((task) => task.project === slug && (task.status === "todo" || task.status === "in_progress"));
}

/** The count beside a project: the length of its rail list, so the two cannot disagree. */
export function projectTaskCount(tasks: readonly Task[], slug: string): number {
  return projectOpenTasks(tasks, slug).length;
}

/**
 * BT-5d/T-0172 (UI-11, UI-2): a side list's state word is the Tasks tab's, for the state rowState gives from
 * today.read's answer; no word where Tasks shows none. rowState is called by the view, because tasks-list.ts
 * imports this file through page-save.ts.
 */
export function railStateWord(state: RowState | null): string | null {
  return state === null ? null : STATE_WORDS[state];
}

/** PRJ-9: "New chat in this project" is projectActions' Open, so an archived project offers none. */
export function offersNewChat(project: Pick<ProjectFile, "status">): boolean {
  return projectActions(project).includes("open");
}

/** A suggestion's source as the card shows it. */
export interface SuggestionSourceCard {
  open: { label: string; target: SourceTarget } | null;
  refused: string | null;
}

/**
 * PRJ-7, UI-11: a suggestion's sources as the Tasks preview words them: "Open original" for a web address, "Open
 * page" for a page link, the refused sentence otherwise. The note's path and the link's text are never shown.
 */
export function suggestionSourceCards(proposal: ProjectProposal): SuggestionSourceCard[] {
  return proposal.sources.map((source) => {
    const target = sourceTarget(source.link);
    if (target.kind === "none") return { open: null, refused: LINK_REFUSED_LINE };
    return { open: { label: target.kind === "web" ? PREVIEW_HEADINGS.openOriginal : PREVIEW_HEADINGS.openPage, target }, refused: null };
  });
}

export type ProjectMenuAction = "rename" | "archive" | "unarchive";
export type PageMenuAction = "rename" | "move" | "delete";

/** PRJ-9 behind the ⋯ menu: Open is "New chat in this project", so the menu holds the rest. */
export function projectMenuActions(status: ProjectStatus): ProjectMenuAction[] {
  return status === "active" ? ["rename", "archive"] : ["unarchive"];
}

/** A page's ⋯ menu: an archived project's pages can only be read. */
export function pageMenuActions(status: ProjectStatus): PageMenuAction[] {
  return pageWritesAllowed(status) ? ["rename", "move", "delete"] : [];
}

/** PG-5: Edit opens the Zaki page tab, offered only for an active project's page. */
export function canEditPage(status: ProjectStatus): boolean {
  return status === "active";
}

/** A chat of this project: a Paseo agent in the project's workspace that is not a background helper. */
export function isProjectChat(agent: { workspaceId: string; background: boolean }, workspace: string | null): boolean {
  // A null workspace (none made yet) never equals an agent's workspace id, which is always a string.
  return agent.workspaceId === workspace && !agent.background;
}

// BT-5c/T-0154 (UI-11, UI-19): the Projects tab's summary line, page names without ".md", the project open on arrival.

/** UI-11: the line under a project's title; each count is the length of the list shown beside it, null while unknown. */
export function projectSummaryLine(counts: { tasks: number | null; pages: number | null; chats: number | null }): string | null {
  const parts: string[] = [];
  if (counts.tasks !== null) parts.push(plural(counts.tasks, "open task"));
  if (counts.pages !== null) parts.push(plural(counts.pages, "page"));
  if (counts.chats !== null) parts.push(plural(counts.chats, "chat"));
  return parts.length > 0 ? parts.join(" · ") : null;
}

const withoutExtension = (text: string) => (text.endsWith(PAGE_EXTENSION) ? text.slice(0, -PAGE_EXTENSION.length) : text);

/** UI-19: a page's name as shown: one trailing ".md" removed. */
export function pageShownName(name: string): string {
  return withoutExtension(name);
}

/** UI-19: a page's path as shown: one trailing ".md" removed. */
export function pageShownPath(path: string): string {
  return withoutExtension(path);
}

/** The Rename box's first text: the shown name only when typing it back names the same page ("a.md.md" keeps its whole name). */
export function renameStartText(name: string): string {
  const shown = pageShownName(name);
  const back = pageNameFromInput(shown);
  return back.ok && back.name === name ? shown : name;
}

/** UI-11: with nothing selected, the first active project of the server's list; null otherwise (a page link's selection stays). */
export function arrivalProject(answer: ProjectsListOutput | null, selectedSlug: string | null): string | null {
  if (selectedSlug !== null || answer === null || !answer.ok) return null;
  const first = answer.projects.find((project) => project.status === "active");
  return first === undefined ? null : first.slug;
}

/** UI-19: when the page last changed, as people say it ("Edited 2 h ago", "Edited 21 Oct"). */
export function editedLine(modified: string, now: Date, offset?: Offset): string {
  return "Edited " + ago(modified, now, offset);
}

/**
 * The header's "New page": only for an active project whose page list has loaded for it. Its form is drawn at
 * the top of that list, so while the list is loading, refused or unreachable the button would press into nothing.
 */
export function headerNewPage(status: ProjectStatus, slug: string, tree: { slug: string; answer: PagesTreeOutput } | null): boolean {
  if (tree === null || tree.slug !== slug || !tree.answer.ok) return false;
  return folderActions("", status).includes("new-page");
}

// BT-5c/T-0164 (UI-11): a pressed page opens in place of the page list, with "‹ Pages" to go back.

/** The project open in the Projects tab and the page open in it; both null when none. */
export type ProjectsSelection = { slug: string | null; path: string | null };

/** What the middle column shows: the project's page list, or one page at reading width in its place. */
export type ProjectsMiddle = { kind: "list" } | { kind: "page"; slug: string; path: string };

/** What closes the open page: "‹ Pages", another project chosen, a page deleted. */
export type ProjectsEvent =
  | { kind: "back" }
  | { kind: "select-project"; slug: string | null }
  | { kind: "deleted"; slug: string; path: string };

/** A button above the open page: back to the list, Edit beside chats, the page's ⋯ menu. */
export type OpenPageAction = "back" | "edit" | "more";

/** UI-11: a page is open only when both its project and its path are named. */
export function projectsMiddle(selection: ProjectsSelection): ProjectsMiddle {
  const { slug, path } = selection;
  return slug !== null && path !== null ? { kind: "page", slug, path } : { kind: "list" };
}

/** UI-11: the selection after one event; choosing a project or going back always returns to the page list. */
export function projectsSelectionAfter(selection: ProjectsSelection, event: ProjectsEvent): ProjectsSelection {
  switch (event.kind) {
    case "back":
      return { slug: selection.slug, path: null };
    case "select-project":
      return { slug: event.slug, path: null };
    case "deleted":
      return selection.slug === event.slug && selection.path === event.path ? { slug: selection.slug, path: null } : selection;
  }
}

/**
 * UI-11: the open page's buttons, in order; null is a project the list does not name, whose page can only be read.
 * The ⋯ menu (rename, move, delete) is offered only for a page the loaded page list holds, as on its row in the list.
 */
export function openPageActions(status: ProjectStatus | null, inTree: boolean): OpenPageAction[] {
  if (status === null) return ["back"];
  const actions: OpenPageAction[] = ["back"];
  if (canEditPage(status)) actions.push("edit");
  if (inTree && pageMenuActions(status).length > 0) actions.push("more");
  return actions;
}
