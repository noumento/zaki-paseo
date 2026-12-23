// What the Tasks tab says (BT-3/T-0090, T-0091, BT-4/T-0104; BT-5c/T-0132: UI-2, UI-5, UI-18, TSK-5, TSK-6,
// TSK-7). Every word and sentence the tab shows is here, pinned by equality in task-labels.test.ts, which also
// sweeps them for the pipeline words UI-2 bans. Text from a task file is outsider text: a title, a quote, the
// brief, the next step, a due date's wording, an author and a page name are returned unchanged, as plain
// strings for Text, never as Markdown. A server refusal with its own sentence is shown exactly as sent (UI-18).
import type { ProjectsListOutput, ProposalsListOutput } from "../shared/projects-rpc";
import type { TaskActionRefusalReason, TasksBringBackOutput, TasksSetAsideOutput, TaskWriteRefusal, TasksListOutput, TasksSetProjectOutput, TasksStartOutput } from "../shared/tasks-rpc";
import { PAGE_NOTES_SOURCE, type RejectReason, type Task } from "../shared/tasks";
import { shownComeBack, type WhenChoice, whenDays } from "./come-back-list";
import { dayWords } from "./come-back-days";
import { backLine } from "./come-back-labels";
import { type ConnectorsList, sourceNames } from "./connectors-labels";
import type { TodayReadOutput } from "../shared/today-rpc";
import { shownSuggestion } from "./project-filter";
import { quoteAttribution, sourceParts } from "./sort-session";
import { openableLink, type SourceTarget, sourceTarget } from "./source-target";
import type { ChipId, DueGroup, MenuItem, PreviewAction, RowState } from "./tasks-list";
import { plural } from "./ui/plural";
import { askedWords, deviceOffset, type Offset, wallDate } from "./ui/time";

export { openableLink };

/** UI-2's state words. */
export const STATE_WORDS: Readonly<Record<RowState, string>> = {
  new: "New",
  todo: "To do",
  "zaki-on-it": "Zaki is on it",
  "needs-you": "Needs you",
  "ready-to-review": "Ready to review",
  "ready-for-you": "Ready for you",
  done: "Done",
  "not-for-me": "Not for me",
};

/** UI-2's action names, one per preview action. */
export const ACTION_LABELS: Readonly<Record<PreviewAction["kind"], string>> = {
  keep: "Keep, I'll do it",
  start: "Hand to Zaki",
  reject: "Not for me",
  edit: "Edit next step",
  done: "Done",
  "back-to-todo": "Back to To do",
  "back-to-suggestions": "Back to suggestions",
  "open-chat": "Open chat",
};

export const CHIP_LABELS: Readonly<Record<ChipId, string>> = {
  all: "All",
  "needs-you": "Needs you",
  "zaki-on-it": "Zaki is on it",
  "ready-to-review": "Ready to review",
  "not-for-me": "Not for me",
  done: "Done",
  new: "New",
};

export const GROUP_TITLES: Readonly<Record<DueGroup, string>> = {
  overdue: "Overdue",
  today: "Today",
  "this-week": "This week",
  later: "Later",
  "no-date": "No date",
};

/** BT-5c/T-0163: what the preview's "⋯" menu holds, by name. */
export const MENU_LABELS: Readonly<Record<MenuItem, string>> = { edit: "Edit next step", project: "Project" };

export const EDIT_LABELS = { save: "Save", saveAndKeep: "Save and keep", cancel: "Cancel" } as const;

export const PREVIEW_HEADINGS = { nextStep: "Next step", related: "From your brain", openOriginal: "Open original", openPage: "Open page" } as const;

export const TASKS_LINES = {
  backToList: "Back to Tasks",
  noSelection: "Choose a task to see it here.",
  rejectPrompt: "Why is it not for you?",
  rejectNote: "A note (optional)",
  close: "Close",
  sortNow: "Sort now",
  current: " (current)",
  more: "\u22EF",
  moreActions: "More actions",
} as const;

const EMPTY_CHIP_LINES: Readonly<Record<ChipId, string>> = {
  all: "Nothing to do right now.",
  "needs-you": "Nothing needs you right now.",
  "zaki-on-it": "Zaki is not working on anything right now.",
  "ready-to-review": "Nothing is ready to review.",
  "not-for-me": "Nothing set aside as not for you.",
  done: "Nothing done yet.",
  new: "No new suggestions.",
};

export function emptyChipLine(chip: ChipId): string {
  return EMPTY_CHIP_LINES[chip];
}

/** TSK-7's reasons as the chooser's one-tap buttons, in the shared order. */
export const REJECT_REASON_LABELS: Record<RejectReason, string> = {
  not_mine: "Not mine",
  already_done: "Already done",
  not_actionable: "Not actionable",
  duplicate: "Duplicate",
  wrong_details: "Wrong details",
  other: "Other",
};

export const LINK_REFUSED_LINE = "This link is not a web address, so Zaki does not open it.";

/** T-0089's refusals that carry their own fixed sentence (TASK_ACTION_REFUSALS), shown exactly as sent. */
export type MessageRefusal = { ok: false; reason: TaskActionRefusalReason; message: string };

/** What a move or a next-step edit answers, as far as the tab reads it. */
export type ActionAnswer = { ok: true } | MessageRefusal | TaskWriteRefusal;

export interface SourceView {
  quote: string;
  from: string;
  link: string;
  /** BT-4/T-0104 (PG-7): where pressing the link leads: a page, a web address, or nowhere. */
  target: SourceTarget;
}

export interface PreviewView {
  title: string;
  due: string;
  why: string;
  sources: SourceView[];
  /** `key` is unique per entry, even when a page is named twice (T-0095 R14). */
  related: { key: string; type: string; page: string; label: string }[];
  nextStep: string;
  rejected: string | null;
}

export function dueLine(due: Task["due"]): string {
  return due === null ? "No due date." : "Due " + due.date + ' ("' + due.wording + '").';
}

/** The server's count of files in tasks/ that are not tasks; nothing when there are none. */
export function unparsedLine(count: number): string | null {
  if (count === 0) return null;
  return count === 1
    ? "1 file in the tasks folder could not be read as a task."
    : count + " files in the tasks folder could not be read as tasks.";
}

/** Why a task call was refused, as a fixed sentence; no refusal carries a path. */
export function taskRefusalLine(refusal: TaskWriteRefusal): string {
  switch (refusal.reason) {
    case "settings-invalid":
      return "The Zaki settings or folder need attention: open How Zaki keeps up and press Set up.";
    case "not-found":
      return "There is no tasks folder yet: open How Zaki keeps up and press Set up.";
    case "outside-zaki-folder":
      return "The tasks folder is not a plain folder inside the Zaki folder, so Zaki did not use it.";
    case "not-a-plain-file":
      return "This task file is not a plain file, so Zaki did not change it.";
    case "not-a-task":
      return "This task file could not be read as a task, so Zaki did not change it.";
    case "unreadable":
      return "Zaki could not read the tasks from the disk (" + refusal.code + ").";
    case "unwritable":
      return "Zaki could not save the task to the disk (" + refusal.code + ").";
  }
}

/** The lines above the list: the list's state, its refusal, or the unparsed count. */
export function listLines(answer: TasksListOutput | null): string[] {
  if (answer === null) return ["Checking the tasks..."];
  if (!answer.ok) return [taskRefusalLine(answer)];
  const unparsed = unparsedLine(answer.unparsed);
  return unparsed === null ? [] : [unparsed];
}

/** today.read's refusal, exactly as sent; nothing before it answers or when it answered. */
export function todayLine(answer: TodayReadOutput | null): string | null {
  return answer === null || answer.ok ? null : answer.message;
}

/** What a move or a next-step edit answered: nothing on success, else the refusal's sentence. */
export function actionRefusalLine(answer: ActionAnswer): string | null {
  if (answer.ok) return null;
  if ("message" in answer) return answer.message;
  return taskRefusalLine(answer);
}

/**
 * After Not for me (TSK-7), in the tab's own words (the server's sentence names the triage rules, which UI-2
 * keeps off this tab). The rule line is his text and is shown as plain text.
 */
export function rejectNotice(answer: { rule: string | null }, title: string): string {
  const head = 'Not for me: "' + title + '".';
  return answer.rule === null ? head + " This reason does not change what Zaki suggests." : head + " Zaki will suggest fewer tasks like this, by this rule: " + answer.rule;
}

/** TSK-8: where the host offers no navigation, the tab names the chat's tab in Paseo's sidebar. */
export function chatLine(chatTitle: string): string {
  return "Your chat is in Paseo's sidebar: open the tab named \"" + chatTitle + '".';
}

/** Why Hand to Zaki was refused: the server's own sentence where it sent one, else the store refusal's sentence. */
export function startRefusalLine(answer: Extract<TasksStartOutput, { ok: false }>): string {
  if ("message" in answer) return answer.message;
  return taskRefusalLine(answer);
}

/** The preview's text (UI-5): every piece of task-file text unchanged, for plain Text. */
export function previewView(task: Task): PreviewView {
  let rejected: string | null = null;
  if (task.status === "rejected") {
    const reason = task.rejectReason === null ? "no reason given" : REJECT_REASON_LABELS[task.rejectReason];
    rejected = STATE_WORDS["not-for-me"] + ": " + reason + (task.rejectNote === null || task.rejectNote === "" ? "." : ' ("' + task.rejectNote + '").');
  }
  return {
    title: task.title,
    due: dueLine(task.due),
    why: task.brief === "" ? "No reason given." : task.brief,
    sources: task.sources.map((source) => ({
      quote: source.quote,
      // UI-19 (T-0153): the gather skill writes "unknown" when it cannot tell; same rule as knownAuthor in sort-session.ts.
      from: source.author === null || source.author.trim().toLowerCase() === "unknown" ? "From an unknown sender" : "From " + source.author,
      link: source.link,
      target: sourceTarget(source.link),
    })),
    related: task.related.map((page, index) => ({
      key: index + "|" + page.type + "/" + page.page,
      type: page.type,
      page: page.page,
      label: page.page.slice(0, -".md".length) + " (" + page.type + ")",
    })),
    nextStep: task.nextStep,
    rejected,
  };
}

// BT-4/T-0104 (PRJ-8, PRJ-4): the task's project line and what the Project control answers.

/**
 * PRJ-8: a task's project as plain text: its project's title (marked when archived; its slug when the
 * projects could not be listed), else the open suggestion it names marked as suggested (shownSuggestion),
 * else no project. A suggestion that cannot be found among the open ones is not named.
 */
export function projectLine(task: Task, projects: ProjectsListOutput | null, proposals: ProposalsListOutput | null): string {
  if (task.project !== null) {
    const project = projects !== null && projects.ok ? projects.projects.find((p) => p.slug === task.project) : undefined;
    if (project === undefined) return "Project: " + task.project;
    return "Project: " + project.title + (project.status === "archived" ? " (archived)" : "");
  }
  if (task.proposed_project === null) return "No project.";
  const suggestion = shownSuggestion(task, proposals);
  return suggestion === null ? "No project. Its suggested project could not be read." : "Suggested project: " + suggestion.title;
}

/** What tasks.set-project answered; nothing when it was set. A refusal with its own sentence is shown as sent. */
export function setProjectNotice(answer: TasksSetProjectOutput): string | null {
  if (answer.ok) return null;
  if ("message" in answer) return answer.message;
  return taskRefusalLine(answer);
}

// BT-5c/T-0152 (UI-5, UI-18, UI-19): the compact Tasks tab. The preview model is built on previewView, which
// it leaves unchanged; it holds no raw link as text and no filler line ("No due date.", "No project.").

/** UI-5: the empty list on All names the suggestions waiting; every other chip keeps its own sentence. */
export function emptyListLine(chip: ChipId, suggestions: number | null): string {
  const line = EMPTY_CHIP_LINES[chip];
  if (chip !== "all" || suggestions === null || suggestions === 0) return line;
  return line + " Zaki has " + plural(suggestions, "suggestion") + " for you to sort.";
}

/** UI-5: the banner's badge and words, from today.read's suggestions count; nothing at zero. */
export function bannerParts(count: number): { count: string; words: string } | null {
  if (count === 0) return null;
  return { count: String(count), words: count === 1 ? "new suggestion to sort" : "new suggestions to sort" };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * UI-19: "Due 10 Dec", with the year only when it is not this year on his calendar. A due date is a plain
 * calendar date, so it is read from its own parts and never parsed as an instant (which would show the day
 * before west of UTC).
 */
export function dueWords(due: Task["due"], now: Date, offset: Offset = deviceOffset): string | null {
  if (due === null) return null;
  const [year, month, day] = due.date.split("-").map(Number) as [number, number, number];
  const thisYear = new Date(now.getTime() + offset(now) * 60_000).getUTCFullYear();
  return "Due " + day + " " + MONTHS[month - 1] + (year === thisYear ? "" : " " + year);
}

export interface PreviewSourceCard {
  quote: string;
  from: string;
  /** Where pressing the card's link leads; null when the link is neither a page nor an http or https address. */
  open: { label: string; target: SourceTarget } | null;
  /** LINK_REFUSED_LINE when nothing can be opened; never the link itself. */
  refused: string | null;
}

export interface PreviewModel {
  meta: string;
  title: string;
  why: string | null;
  sources: PreviewSourceCard[];
  nextStep: string;
  rejected: string | null;
}

/** The project words of the meta line: its title (its slug when not listed), an open suggestion, or nothing. */
function projectWords(task: Task, projects: ProjectsListOutput | null, proposals: ProposalsListOutput | null): string | null {
  if (task.project !== null) {
    const project = projects !== null && projects.ok ? projects.projects.find((p) => p.slug === task.project) : undefined;
    if (project === undefined) return task.project;
    return project.title + (project.status === "archived" ? " (archived)" : "");
  }
  const suggestion = shownSuggestion(task, proposals);
  return suggestion === null ? null : "Suggested: " + suggestion.title;
}

/** UI-5, UI-19: the preview as screenshot 04 lays it out. Task-file text stays unchanged, for plain Text. */
export function previewModel(
  task: Task,
  state: RowState | null,
  projects: ProjectsListOutput | null,
  proposals: ProposalsListOutput | null,
  names: Readonly<Record<string, string>>,
  now: Date,
  offset: Offset = deviceOffset,
): PreviewModel {
  const view = previewView(task);
  // UI-27 (BT-6b/T-0290): the asked words after the state, only when the task has an asked date; the preview shows no age otherwise.
  const asked = task.asked === undefined ? null : askedWords(task.asked, wallDate(now, offset));
  const meta = [state === null ? null : STATE_WORDS[state], asked, dueWords(task.due, now, offset), projectWords(task, projects, proposals)];
  return {
    meta: meta.filter((part): part is string => part !== null).join(" · "),
    title: view.title,
    why: task.brief === "" ? null : task.brief,
    sources: view.sources.map((source, index) => ({
      quote: source.quote,
      // T-0163 (UI-19): Sort's attribution, one source at a time: "Dot, " and the tool's name, or the tool alone when the author is not known.
      from: quoteAttribution(sourceParts({ ...task, sources: [task.sources[index]] }, names)),
      open: source.target.kind === "web" ? { label: PREVIEW_HEADINGS.openOriginal, target: source.target } : source.target.kind === "page" ? { label: PREVIEW_HEADINGS.openPage, target: source.target } : null,
      refused: source.target.kind === "none" ? LINK_REFUSED_LINE : null,
    })),
    nextStep: PREVIEW_HEADINGS.nextStep + ": " + view.nextStep,
    rejected: view.rejected,
  };
}

/** BT-5c/T-0152 rt1 B1 (UI-5, UI-18): the Tasks tab stays mounted while hidden, so it re-reads its lists when it is shown again. */
export function becameVisible(before: boolean, now: boolean): boolean {
  return !before && now;
}

/**
 * BT-5c/T-0163 rt1 S1 (UI-19): the names a quote's source line gives each source, for Tasks and Sort: his switched-on
 * tools' names, and "project page" for a task taken from one of his project pages (whose notes sit under pages/).
 */
export function sourceDisplayNames(list: ConnectorsList | null): Record<string, string> {
  return { ...sourceNames(list), [PAGE_NOTES_SOURCE]: "project page" };
}

// BT-6d/T-0312 (UI-31, UI-32): Not now, the Coming back filter, and the line at the top of a task that is back. The
// watch is other people's text, often a source's author: it is returned unchanged inside a sentence, for plain Text.

export const COME_BACK_LABELS = {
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
  /** UI-35 (BT-6d/T-0315). */
  chaseUp: "Ask Zaki to draft a chase-up",
} as const;

export const WHEN_LABELS: Readonly<Record<WhenChoice, string>> = { tomorrow: "Tomorrow", "next-week": "Next week", "in-a-month": "In a month", "a-day": "Another day" };

/** UI-32: the line at the top of the preview of a task that is back, for the reason comeBackOf gave. */
export function backPreviewLine(back: { reason: "reply" | "no_reply" | "reminder"; watch: string | null }): string {
  switch (back.reason) {
    case "reply":
      return back.watch === null ? "A reply came in." : back.watch + " replied.";
    case "no_reply":
      return back.watch === null ? "No reply yet." : "No reply from " + back.watch + " yet.";
    case "reminder":
      return "You asked to see this again.";
  }
}

/** What tasks.set-aside or tasks.bring-back answered: nothing on success; a refusal's own sentence exactly as sent. */
export function comeBackRefusalLine(answer: TasksSetAsideOutput | TasksBringBackOutput): string | null {
  if (answer.ok) return null;
  if ("message" in answer) return answer.message;
  return taskRefusalLine(answer);
}

// BT-6d/T-0312 after the T-0313 and T-0314 merges (R10, R12): the days come from come-back-days.ts and a back task's
// row line from come-back-labels.ts, so Tasks, Today and Sort say them one way. Whether a task is coming back or back
// is shownComeBack's answer (comeBackOf on the list's day, honoured on a suggestion and a to-do task only).

/** UI-32: "Back Tue 29 Dec, or sooner if Northwind replies"; the year only when it is not her today's. */
export function comingBackLine(on: string, watch: string | null, today: string): string {
  return "Back " + dayWords(on, today) + (watch === null ? "" : ", or sooner if " + watch + " replies");
}

/** UI-32: a row's line for a task coming back or back; none for any other task, whose row keeps its own line. */
export function comeBackRowLine(task: Task, day: string): string | null {
  const shown = shownComeBack(task, day);
  if (shown === null) return null;
  if (shown.state === "coming_back") return comingBackLine(shown.on, shown.watch, day);
  return backLine({ reason: shown.reason, watch: task.come_back?.watch ?? null });
}

/** UI-32: the line at the top of the preview of a task coming back or back; none for any other task. */
export function comeBackPreviewLine(task: Task, day: string): string | null {
  const shown = shownComeBack(task, day);
  if (shown === null) return null;
  if (shown.state === "coming_back") return comingBackLine(shown.on, shown.watch, day) + ".";
  return backPreviewLine({ reason: shown.reason, watch: task.come_back?.watch ?? null });
}

/** R6: after Not now, from the task the server returned: when it comes back; nothing when the answer does not say it is coming back. */
export function setAsideNotice(task: Task, day: string): string | null {
  const shown = shownComeBack(task, day);
  return shown !== null && shown.state === "coming_back" ? "Set aside. " + comingBackLine(shown.on, shown.watch, day) + "." : null;
}

/** UI-31: a When chip: its name and the day it sends; Another day names the day once one is picked. */
export function whenChipLabel(when: WhenChoice, picked: string | null, day: string): string {
  const on = when === "a-day" ? picked : whenDays(day)[when];
  return WHEN_LABELS[when] + (on === null ? "" : " \u00b7 " + dayWords(on, day));
}

// BT-6d/T-0316 (UI-36): the follow-up offered after Done. The watch is a source's author, other people's text: it is
// returned unchanged inside the sentence, for plain Text.

export const FOLLOW_UP_LABELS = { yes: "Yes, watch for it", no: "No, it's finished" } as const;

/** UI-36: "Bring this back on Tue 29 Dec if Northwind hasn't replied, or sooner if they reply?" */
export function followUpLine(offer: { on: string; watch: string }, day: string): string {
  return "Bring this back on " + dayWords(offer.on, day) + " if " + offer.watch + " hasn't replied, or sooner if they reply?";
}
