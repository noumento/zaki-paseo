// The board's projects (BT-4/T-0104: PRJ-7, PRJ-8, US-PRJ-2 (PRD)): the project filter, the card's Project
// control and the suggested-projects strip, as plain functions so tests reach them. The filter changes
// only what the board shows, never a file. Project and suggestion titles are plain strings for Text; a
// suggestion's reason is Markdown only after the note escaping. A refusal with its own fixed sentence is
// shown exactly as sent. Counts are of what the board shows, never a copy of a server rule.
import type { ProjectFile } from "../shared/projects";
import type {
  ProjectProposal,
  ProjectRefusalReason,
  ProjectsListOutput,
  ProposalsAcceptOutput,
  ProposalsDismissOutput,
  ProposalsListOutput,
} from "../shared/projects-rpc";
import type { Task, TaskStatus } from "../shared/tasks";
import type { TasksListOutput } from "../shared/tasks-rpc";
import { noteMarkdown } from "./note-markdown";

export type ProjectFilter = { kind: "all" } | { kind: "project"; slug: string } | { kind: "none" };

export interface FilterOption {
  filter: ProjectFilter;
  label: string;
}

/** One entry of the card's Project control: a project's slug, or null for No project. */
export interface ProjectChoice {
  project: string | null;
  label: string;
}

export const ALL_FILTER: ProjectFilter = { kind: "all" };
export const NO_PROJECT_FILTER: ProjectFilter = { kind: "none" };
export const SUGGESTIONS_HEADING = "Suggested projects";
export const PROJECT_CONTROL_LABEL = "Project";
const NO_PROJECT_LABEL = "No project";
const SETTINGS_LINE = "The Zaki settings or folder need attention: see Set up further down this screen.";

/** The projects the board offers: active ones only (PRJ-2: archive hides a project from the board's choices), in the server's order. */
export function activeProjects(answer: ProjectsListOutput | null): ProjectFile[] {
  if (answer === null || !answer.ok) return [];
  return answer.projects.filter((project) => project.status === "active");
}

/** PRJ-8: All, each active project, then No project. */
export function filterOptions(answer: ProjectsListOutput | null): FilterOption[] {
  return [
    { filter: ALL_FILTER, label: "All" },
    ...activeProjects(answer).map((project) => ({ filter: { kind: "project", slug: project.slug } as const, label: project.title })),
    { filter: NO_PROJECT_FILTER, label: NO_PROJECT_LABEL },
  ];
}

/** Whether two filters are the same choice (the selected button). */
export function sameFilter(a: ProjectFilter, b: ProjectFilter): boolean {
  return a.kind === b.kind && (a.kind !== "project" || a.slug === (b as { kind: "project"; slug: string }).slug);
}

/** R1, Q3: a selected project that is not an offered option (gone, archived, or not listed) falls back to All. */
export function effectiveFilter(selection: ProjectFilter, answer: ProjectsListOutput | null): ProjectFilter {
  if (selection.kind !== "project") return selection;
  return activeProjects(answer).some((project) => project.slug === selection.slug) ? selection : ALL_FILTER;
}

/** What the board shows, after the fallback. */
export function filterLine(selection: ProjectFilter, answer: ProjectsListOutput | null): string {
  const filter = effectiveFilter(selection, answer);
  if (filter.kind === "none") return "Showing the tasks with no project.";
  if (filter.kind === "all") return "Showing all tasks.";
  const project = activeProjects(answer).find((p) => p.slug === filter.slug) as ProjectFile;
  return 'Showing the tasks of "' + project.title + '".';
}

/** PRJ-8: the tasks the board shows under the filter; No project means no project, whatever is suggested. */
export function filterTasks(tasks: readonly Task[], filter: ProjectFilter): Task[] {
  if (filter.kind === "all") return [...tasks];
  if (filter.kind === "none") return tasks.filter((task) => task.project === null);
  return tasks.filter((task) => task.project === filter.slug);
}

/** R3: the card's Project control lists the active projects and No project, never an archived one. */
export function projectChoices(answer: ProjectsListOutput | null): ProjectChoice[] {
  return [...activeProjects(answer).map((project) => ({ project: project.slug, label: project.title })), { project: null, label: NO_PROJECT_LABEL }];
}

/**
 * S3: a choice is off only when it is already the task's state: its project, with nothing suggested.
 * On a card with only a suggestion, "No project" stays on, because setting it clears the suggestion (PRJ-4).
 */
export function choiceDisabled(choice: ProjectChoice, task: Task): boolean {
  return choice.project === task.project && task.proposed_project === null;
}

/** R3, PRJ-4: a rejected task is not given a project. */
export function canChangeProject(status: TaskStatus): boolean {
  return status !== "rejected";
}

/** Why a project call was refused, as a fixed sentence; no refusal carries a path. */
export function projectRefusalLine(
  refusal: { ok: false; reason: ProjectRefusalReason } | { ok: false; reason: "unreadable" | "unwritable"; code: string },
): string {
  switch (refusal.reason) {
    case "settings-invalid":
      return SETTINGS_LINE;
    case "not-found":
      return "Zaki could not find the projects folder: press Set up further down this screen.";
    case "outside-zaki-folder":
      return "The projects folder is not a plain folder inside the Zaki folder, so Zaki did not use it.";
    case "not-a-plain-file":
      return "A project file is not a plain file, so Zaki did not change it.";
    case "not-a-project":
      return "A project file could not be read as a project, so Zaki did not change it.";
    case "bad-slug":
      return "That project's folder name is not one Zaki makes, so Zaki did not use it.";
    case "unreadable":
      return "Zaki could not read the projects from the disk (" + refusal.code + ").";
    case "unwritable":
      return "Zaki could not save the project to the disk (" + refusal.code + ").";
  }
}

/** Why the projects could not be listed; nothing while waiting or when they were. */
export function projectsListLines(answer: ProjectsListOutput | null): string[] {
  if (answer === null || answer.ok) return [];
  return [projectRefusalLine(answer)];
}

/** PRJ-7: the suggestions the strip shows, in the order they were made. */
export function openProposals(answer: ProposalsListOutput | null): ProjectProposal[] {
  if (answer === null || !answer.ok) return [];
  return answer.proposals.filter((proposal) => proposal.status === "open");
}

/**
 * The open suggestion a card shows as its project: the task has no project and names an open suggestion.
 * projectLine and namingCount both read this, so the count matches the cards (Q2).
 */
export function shownSuggestion(task: Task, answer: ProposalsListOutput | null): ProjectProposal | null {
  if (task.project !== null || task.proposed_project === null) return null;
  return openProposals(answer).find((proposal) => proposal.id === task.proposed_project) ?? null;
}

/** Q2: how many cards show this suggestion, whatever their status. */
export function namingCount(id: string, tasks: readonly Task[], answer: ProposalsListOutput | null): number {
  return tasks.filter((task) => shownSuggestion(task, answer)?.id === id).length;
}

export function namingLine(count: number): string {
  if (count === 0) return "No task names this suggestion.";
  return count === 1 ? "1 task names this suggestion." : count + " tasks name this suggestion.";
}

/** BT-5d/T-0172: the naming line only once the tasks were listed; nothing while they load, are refused or unreachable. */
export function suggestionNamingLine(id: string, tasks: TasksListOutput | null, answer: ProposalsListOutput | null): string | null {
  if (tasks === null || !tasks.ok) return null;
  return namingLine(namingCount(id, tasks.tasks, answer));
}

/** The strip's line when the suggestions could not be listed: the server's sentence as sent, or Set up. */
export function proposalsStripLines(answer: ProposalsListOutput | null): string[] {
  if (answer === null || answer.ok) return [];
  return "message" in answer ? [answer.message] : [SETTINGS_LINE];
}

/** R5: a reason is the session's own words from outsiders' notes, so it is escaped like a note. */
export function reasonMarkdown(reason: string): string {
  return noteMarkdown(reason);
}

/** R4: Accept sends the edited title, trimmed; an empty title disables Accept (null). */
export function acceptTitle(edited: string): string | null {
  const title = edited.trim();
  return title === "" ? null : title;
}

const tasks = (n: number) => (n === 1 ? "1 task" : n + " tasks");

function failedPart(failed: number): string {
  return failed === 0 ? "" : " " + tasks(failed) + " could not be saved.";
}

/** What Accept answered: the server's own counts, or its refusal. */
export function acceptNotice(answer: ProposalsAcceptOutput): string {
  if (answer.ok) {
    const head = 'Project "' + answer.project.title + '" created.';
    if (answer.tasks === null) return head + " Zaki could not list the tasks, so none was moved to it.";
    const { updated, failed } = answer.tasks;
    const moved = updated === 0 ? " No task was moved to it." : updated === 1 ? " 1 task was moved to it." : " " + updated + " tasks were moved to it.";
    return head + moved + failedPart(failed);
  }
  if ("message" in answer) return answer.message;
  // The suggestions file is saved after the project is made, so this cannot say which write failed.
  if (answer.reason === "unwritable") {
    return "Zaki could not save a change to the disk (" + answer.code + "). The project may already exist: check the project filter before accepting again.";
  }
  return projectRefusalLine(answer);
}

/** What Dismiss answered: the server's own counts, or its refusal. */
export function dismissNotice(answer: ProposalsDismissOutput): string {
  if (answer.ok) {
    const head = "Suggestion dismissed.";
    if (answer.tasks === null) return head + " Zaki could not list the tasks, so some may still name it.";
    const { updated, failed } = answer.tasks;
    const cleared = updated === 0 ? " No task named it." : updated === 1 ? " 1 task no longer names it." : " " + updated + " tasks no longer name it.";
    return head + cleared + failedPart(failed);
  }
  if ("message" in answer) return answer.message;
  if (answer.reason === "settings-invalid") return SETTINGS_LINE;
  return "Zaki could not save the suggestions file to the disk (" + answer.code + "), so the suggestion is still open.";
}

/** BT-5c/T-0152 (UI-5): the compact project control's words: the shown filter, after the fallback. */
export function projectFilterLabel(selection: ProjectFilter, answer: ProjectsListOutput | null): string {
  const filter = effectiveFilter(selection, answer);
  if (filter.kind === "all") return "Project: All";
  if (filter.kind === "none") return "Project: " + NO_PROJECT_LABEL;
  const project = activeProjects(answer).find((p) => p.slug === filter.slug);
  return "Project: " + (project === undefined ? filter.slug : project.title);
}
