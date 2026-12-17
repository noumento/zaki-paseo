// What the Zaki screen says about the brain, its health and the schedule (BT-2/T-0062: BRV-1, BRV-2,
// BRV-3, SCH-10, GTH-12, GTH-14, US-BRN-7 (PRD); its types come from the server, BT-5/T-0113: ONB-5,
// ONB-2). Plain functions, so tests reach them. The copy says only what the server's answers show:
// every count printed is the length of the list printed beside it. Titles, summaries, names and
// reasons are returned as plain strings for Text; only a page body and the duplicates file become
// Markdown, after noteMarkdown has escaped their link and image syntax.
import type { BrainHealthOutput, BrainPageMentionsOutput, BrainPageReadOutput, BrainPagesListOutput, BrainRefusal, BrainTypesListOutput } from "../shared/brain-rpc";
import { isBrainPagePath, type LatestCompileOutput } from "../shared/compile-rpc";
import type { SkippedPage } from "../shared/gather";
import type { ScheduleSourceState, ScheduleStateOutput } from "../shared/schedule-rpc";
import type { NotesReadOutput } from "../shared/notes";
import type { Task, TaskStatus } from "../shared/tasks";
import type { TasksListOutput } from "../shared/tasks-rpc";
import { type BrainPageFrontmatter, type ClaimKind, claimParts, parseBrainPage, type TimelineRow } from "../shared/brain-page";
import { noteMarkdown } from "./note-markdown";
import { openableLink } from "./source-target";
import { formatRunTime } from "./run-labels";
import { columnStyle, type Look } from "./ui/look";
import { ago, dayMonth, deviceOffset, type Offset } from "./ui/time";
import type { BrainHealth } from "../shared/brain-health";

/** C4: brain.health's answer, holding C2's health file (T-0060). */
export type BrainHealthAnswer = BrainHealthOutput;

/** C3: schedule.state's answer and one source's row (T-0058). */
export type ScheduleAnswer = ScheduleStateOutput;
export type ScheduleSource = ScheduleSourceState;
/** How many names of one list the screen shows before "and N more". */
export const LIST_LIMIT = 10;
export const SKIPPED_LIMIT = 5;

function bounded(items: readonly string[], limit: number): string[] {
  const shown = items.slice(0, limit);
  return items.length > limit ? [...shown, "and " + (items.length - limit) + " more."] : shown;
}

const plural = (n: number, one: string, many: string) => n + " " + (n === 1 ? one : many);

/** One type the screen shows a section for, as brain.types.list answered it. */
export interface BrainTypeSection {
  id: string;
  heading: string;
}

/** The fixed sentence for an ontology file the server could not use (ONB-2). */
export const CUSTOM_TYPES_HIDDEN_LINE = "Your own kinds of page are hidden because the file that lists them cannot be read. Only the default kinds are shown.";

/** Where to go when the settings or folder cannot be used: Set up lives on the status page (UI-12). */
const SETTINGS_LINE = "The Zaki settings or folder need attention: open How Zaki keeps up.";

/**
 * The brain's sections, from brain.types.list's answer only (ONB-5): the screen keeps no list of types
 * of its own. Lines say it is checking, why the list was refused, or that his own types are hidden.
 */
export function brainTypesView(answer: BrainTypesListOutput | null): { types: BrainTypeSection[]; lines: string[] } {
  if (answer === null) return { types: [], lines: ["Checking the brain's types..."] };
  if (!answer.ok) return { types: [], lines: [brainRefusalLine(answer)] };
  return { types: answer.types, lines: answer.status === "unreadable" ? [CUSTOM_TYPES_HIDDEN_LINE] : [] };
}

/** Why a brain read was refused, as a fixed sentence; no refusal carries a path. */
export function brainRefusalLine(refusal: BrainRefusal): string {
  switch (refusal.reason) {
    case "settings-invalid":
      return SETTINGS_LINE;
    case "invalid-name":
      return "Zaki does not open a page with this name.";
    case "unknown-type":
      return "Zaki does not know this type of page.";
    case "outside-type-folder":
      return "This is not a plain file directly in its brain folder, so Zaki did not open it.";
    case "not-found":
      return "This is not in the brain yet.";
    case "not-a-file":
      return "This entry is not a file, so Zaki did not open it.";
    case "unreadable":
      return "Zaki could not read this from the disk (" + refusal.code + ").";
  }
}

export interface PageRow {
  name: string;
  title: string;
  summary: string;
}

/** One type's pages: rows to press, and plain lines for the state or the unlisted entries. */
export function pagesListSection(typeHeading: string, answer: BrainPagesListOutput | null): { rows: PageRow[]; lines: string[] } {
  const heading = typeHeading.toLowerCase();
  if (answer === null) return { rows: [], lines: ["Checking the " + heading + " pages..."] };
  if (!answer.ok) return { rows: [], lines: [brainRefusalLine(answer)] };
  const rows = answer.pages.map((page) => ({ name: page.name, title: page.title, summary: shortLine(page.firstSummaryLine) }));
  const lines: string[] = [];
  if (rows.length === 0 && answer.others === 0) lines.push("No " + heading + " pages yet.");
  if (answer.others > 0) {
    lines.push(answer.others === 1 ? "1 other file in this folder is not shown." : answer.others + " other files in this folder are not shown.");
  }
  return { rows, lines };
}

export type BrainBodyView = { kind: "page"; markdown: string; notice: string | null } | { kind: "message"; text: string };

/** An opened page: its body escaped for Markdown, or the plain sentence for why it was not opened. */
export function pageView(answer: BrainPageReadOutput): BrainBodyView {
  if (!answer.ok) return { kind: "message", text: brainRefusalLine(answer) };
  return { kind: "page", markdown: noteMarkdown(answer.text), notice: answer.truncated ? CUT_NOTICE : null };
}

/**
 * The schedule (SCH-10): one line per source the server says is switched on, each named by the display
 * name the screen passes for its source id (BT-5b/T-0125), or by the id when it has none.
 */
export function scheduleLines(answer: ScheduleAnswer | null, names: Readonly<Record<string, string>>): string[] {
  const sourceName = (id: string) => (Object.prototype.hasOwnProperty.call(names, id) ? names[id] : id);
  if (answer === null) return ["Checking the schedule..."];
  if (!answer.ok) return [answer.message];
  const on = answer.sources.filter((row) => row.enabled);
  if (on.length === 0) return ["No source is switched on, so nothing is scheduled."];
  return on.map(
    (row) =>
      sourceName(row.source) +
      ": " +
      (row.cursor === null ? "nothing gathered yet." : "gathered up to " + formatRunTime(row.cursor) + ".") +
      (row.lastRunAt === null ? " No run yet." : " Last run " + formatRunTime(row.lastRunAt) + ".") +
      (row.nextRunAt === null ? " No next run is due." : " Next run due " + formatRunTime(row.nextRunAt) + ".") +
      (row.catchingUp ? " Catching up." : " Not catching up."),
  );
}

const SKIP_REASON_WORDS: Record<SkippedPage["reason"], string> = { too_large: "too large", no_access: "no access" };

/** The pages a run skipped (GTH-14), as skippedPagesOf reads them, named with why, bounded; nothing when none was skipped. */
export function skippedPagesLines(name: string, pages: readonly SkippedPage[]): string[] {
  if (pages.length === 0) return [];
  return [
    name + " skipped " + plural(pages.length, "page", "pages") + " it could not fetch:",
    ...bounded(
      pages.map((page) => page.title + " (" + SKIP_REASON_WORDS[page.reason] + ")"),
      SKIPPED_LIMIT,
    ),
  ];
}

// ---- BT-5c/T-0146 (UI-20, UI-19, BRV-3): the status page's brain checks, each as one sentence. ----

/** A page a check names: its kind and page name (never a path), and the title shown on its button. */
export interface CheckPage {
  type: string;
  name: string;
  title: string;
}

/**
 * One brain check: its sentence, and the button that opens its pages ("Open" for one, "See both", "See N"),
 * or none when it names no page. `pages` is bounded at LIST_LIMIT; `more` counts the rest.
 */
export interface BrainCheck {
  key: string;
  sentence: string;
  button: string | null;
  pages: CheckPage[];
  more: number;
}

/** Page titles the brain lists answered, keyed by "type/page name". */
export type PageTitles = ReadonlyMap<string, string>;

/** The pointer to That's wrong (UI-20), in place of the corrections file's path. */
export const THATS_WRONG_POINTER = "Spot a mistake? Use That's wrong on any brain page. Your corrections always win over what Zaki read.";

/** The entry point of Shape my brain on the status page (UI-20). */
export const SUGGEST_KINDS_LABEL = "Suggest new kinds of page for my brain";

/** A page's name in words when no list gave its title: "acme-gulf.md" reads "acme gulf". */
const nameWords = (name: string) => name.replace(/\.md$/i, "").replace(/-/g, " ");

/** A page of kind `type` and page name `name`, titled from the lists when they hold it. */
function titled(type: string, name: string, titles: PageTitles, fallback?: string): CheckPage {
  return { type, name, title: titles.get(type + "/" + name) ?? fallback ?? nameWords(name) };
}

/** A brain page path (wiki/{type}/{name}) as the page it names, titled from the lists, or by its name in words. */
export function checkPage(path: string, titles: PageTitles): CheckPage | null {
  if (!isBrainPagePath(path)) return null;
  const [, type, name] = path.split("/");
  return titled(type, name, titles);
}

/** The button that opens a check's pages: one page opens, two or more are listed first. */
const openLabel = (n: number) => (n === 1 ? "Open" : n === 2 ? "See both" : "See " + n);

/**
 * One check over a list of pages (each named once, in the list's order): its sentence for one page names it,
 * its sentence for more counts them; the pages are bounded at LIST_LIMIT.
 */
function pagesCheck(key: string, paths: readonly string[], titles: PageTitles, one: (title: string) => string, more: (n: number) => string): BrainCheck[] {
  const pages: CheckPage[] = [];
  for (const path of paths) {
    const found = checkPage(path, titles);
    if (found !== null && !pages.some((p) => p.type === found.type && p.name === found.name)) pages.push(found);
  }
  if (pages.length === 0) return [];
  return [
    {
      key,
      sentence: pages.length === 1 ? one(pages[0].title) : more(pages.length),
      button: openLabel(pages.length),
      pages: pages.slice(0, LIST_LIMIT),
      more: Math.max(0, pages.length - LIST_LIMIT),
    },
  ];
}

/** The checks health names: facts that disagree, pages out of date, pages nothing links to. */
export function healthChecks(health: BrainHealth, titles: PageTitles): BrainCheck[] {
  return [
    ...pagesCheck(
      "conflicts",
      health.conflicts.map((c) => c.page),
      titles,
      (title) => "Facts disagree on 1 page: " + title + ". Which is right?",
      (n) => "Facts disagree on " + n + " pages. Which is right?",
    ),
    ...pagesCheck("stale", health.stale, titles, (title) => "1 page may be out of date: " + title + ".", (n) => n + " pages may be out of date."),
    ...pagesCheck(
      "orphans",
      health.orphans,
      titles,
      (title) => "1 page has no other page linking to it: " + title + ".",
      (n) => n + " pages have no other page linking to them.",
    ),
  ];
}

/** The pages the last update left unreadable, by name; nothing when there are none. */
export function invalidChecks(latest: LatestCompileOutput | null, titles: PageTitles): BrainCheck[] {
  if (latest === null || !latest.ok || latest.record === null) return [];
  return pagesCheck(
    "invalid",
    latest.record.pagesInvalid.map((problem) => problem.page),
    titles,
    (title) => "1 page could not be read after the last update: " + title + ".",
    (n) => n + " pages could not be read after the last update.",
  );
}

// The compile skill's line for a pair: `- [{title A}]({type}/{page a}.md) and [{title B}]({type}/{page b}.md): {why}`.
const PAIR_LINE = /^[-*] \[([^\[\]\n]+)\]\(([^()\s]+)\) and \[([^\[\]\n]+)\]\(([^()\s]+)\)(?::.*)?$/;
/** A list item: every one is a pair or is counted as unread, never dropped. */
const LIST_ITEM = /^[-*] /;

/** The pairs wiki/duplicates.md lists in the compile skill's line shape, and how many list lines do not read as one. */
export function parseDuplicates(text: string): { pairs: [CheckPage, CheckPage][]; unread: number } {
  const pairs: [CheckPage, CheckPage][] = [];
  let unread = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!LIST_ITEM.test(line)) continue;
    const match = PAIR_LINE.exec(line);
    const a = match === null ? null : checkPage("wiki/" + match[2], new Map());
    const b = match === null ? null : checkPage("wiki/" + match[4], new Map());
    if (match === null || a === null || b === null) {
      unread += 1;
      continue;
    }
    pairs.push([
      { ...a, title: match[1].trim() },
      { ...b, title: match[3].trim() },
    ]);
  }
  return { pairs, unread };
}

/** Each possible duplicate pair as a sentence, at most LIST_LIMIT, and the lines for the rest and what could not be read. */
export function duplicateChecks(answer: BrainPageReadOutput | null, titles: PageTitles): { checks: BrainCheck[]; lines: string[] } {
  if (answer === null) return { checks: [], lines: [] };
  // not-found also answers a wiki folder that is not a folder, so it claims nothing either way.
  if (!answer.ok) return { checks: [], lines: answer.reason === "not-found" ? [] : ["Zaki could not read the list of possible duplicates."] };
  const { pairs, unread } = parseDuplicates(answer.text);
  const checks = pairs.slice(0, LIST_LIMIT).map(([a, b], i): BrainCheck => {
    const pages = [titled(a.type, a.name, titles, a.title), titled(b.type, b.name, titles, b.title)];
    return { key: "duplicates|" + i, sentence: "“" + pages[0].title + "” and “" + pages[1].title + "” might be the same person or company.", button: openLabel(2), pages, more: 0 };
  });
  const lines: string[] = [];
  if (pairs.length > LIST_LIMIT) lines.push("And " + (pairs.length - LIST_LIMIT) + " more possible duplicates.");
  if (unread > 0) lines.push(plural(unread, "line", "lines") + " of the list of possible duplicates could not be read.");
  if (answer.truncated) lines.push("Only the first part of the list of possible duplicates was read.");
  return { checks, lines };
}

/** The pages the brain lists hold, keyed for checkPage, and their count; the count is null unless every kind's list answered. */
export function brainPagesSummary(types: BrainTypesListOutput | null, lists: ReadonlyMap<string, BrainPagesListOutput>): { titles: PageTitles; count: number | null } {
  const titles = new Map<string, string>();
  let count: number | null = types !== null && types.ok ? 0 : null;
  for (const type of types !== null && types.ok ? types.types : []) {
    const list = lists.get(type.id);
    if (list === undefined || !list.ok) {
      count = null;
      continue;
    }
    for (const page of list.pages) titles.set(type.id + "/" + page.name, page.title);
    if (count !== null) count += list.pages.length;
  }
  return { titles, count };
}

export type PressableCheck = Omit<BrainCheck, "pages"> & { pages: (CheckPage & { press: () => void })[] };

/** Each named page's press, built from that page's own kind and page name; the view passes these to onPress unchanged. */
export function checkPresses(checks: readonly BrainCheck[], open: (type: string, name: string, title: string) => void): PressableCheck[] {
  return checks.map((check) => ({ ...check, pages: check.pages.map((target) => ({ ...target, press: () => open(target.type, target.name, target.title) })) }));
}

/** "743 pages · checked 4 h ago": either part only when it is known. health.computedAt is a time the server's schema checked. */
export function brainHeadLine(count: number | null, health: BrainHealthAnswer | null, now: Date, offset: Offset = deviceOffset): string | null {
  const checked = health !== null && health.ok && health.health !== null ? "checked " + ago(health.health.computedAt, now, offset) : null;
  if (count === null) return checked === null ? null : "C" + checked.slice(1);
  return plural(count, "page", "pages") + (checked === null ? "" : " · " + checked);
}

// ---- BT-5c/T-0135 (UI-9, UI-2, UI-18, ONB-5, BRV-2): the Brain tab's page view. ----

/** One claim of a shown line (UI-22): its words, plain, and its chip ("Seen 21 Oct"), or null when it has no suffix. */
export interface ShownPart {
  text: string;
  chip: string | null;
}
/** A line of a page as written in the file (`raw`, what a correction quotes) and as shown (`parts`, plain, no link syntax). */
export interface SourceLine {
  raw: string;
  parts: ShownPart[];
}
export interface PropertyRow {
  label: string;
  value: string;
}
/** Where a timeline row's note is, as notes.read takes it. */
export interface NoteAddress {
  source: string;
  runId: string;
  fileName: string;
}
export interface TimelineRowView {
  /** The row's date as people say it ("30 Nov"). */
  date: string;
  /** The source's name as the row's link names it; the view adds the arrow. */
  chip: { label: string; note: NoteAddress };
  line: SourceLine;
}
export type BrainPageModel =
  | {
      kind: "page";
      title: string;
      properties: PropertyRow[];
      summary: SourceLine[];
      state: SourceLine[];
      openThreads: SourceLine[];
      timeline: TimelineRowView[];
      markdown: string;
      notice: string | null;
    }
  | { kind: "text"; markdown: string; notice: string | null; line: string }
  | { kind: "message"; text: string };

// A whole line that is only an HTML comment: a marker a template left, never shown (T-0080).
const MARKER_LINE = /^\s*<!--.*-->\s*$/;
// A link or image: a label with no bracket, then a target with no space and at most one level of
// parentheses inside, so a scan stops at the next bracket and stays linear.
const LINK_TARGET = String.raw`\((?:[^()\s]|\([^()\s]*\))*\)`;
const IMAGE = new RegExp(String.raw`!\[([^[\]\n]*)\]` + LINK_TARGET, "g");
const LINK = new RegExp(String.raw`\[([^[\]\n]*)\]` + LINK_TARGET, "g");
const BULLET = /^ {0,3}[-*+][ \t]+/;

/** Text from his sources as plain text (UI-18): a link or an image shows only its label; nothing else changes. */
export function plainText(raw: string): string {
  return raw.replace(IMAGE, "$1").replace(LINK, "$1");
}

/** A claim line's shown parts: link syntax shown as its label, each claim's suffix moved into its chip (UI-22). */
function shownParts(line: string, now: Date, offset: Offset): ShownPart[] {
  return claimParts(plainText(line)).map((part) => ({ text: part.text, chip: claimChip(part.kind, part.date, now, offset) }));
}

/** A block's lines as shown: blank and marker lines dropped, a leading bullet taken off the shown text. */
function sourceLines(block: string, bullets: boolean, now: Date, offset: Offset): SourceLine[] {
  return block
    .split("\n")
    .filter((raw) => raw.trim() !== "" && !MARKER_LINE.test(raw))
    .map((raw) => ({ raw, parts: shownParts(bullets ? raw.replace(BULLET, "") : raw, now, offset) }));
}

/** The words a claim's chip starts with, by its provenance (UI-22). */
const CLAIM_WORDS: Record<ClaimKind, string> = { observed: "Seen", "self-described": "Said", inferred: "Inferred", "his correction": "Corrected" };

/**
 * A calendar date written YYYY-MM-DD as people say it ("21 Oct", or "21 Oct 2025" in another year of his
 * calendar). The date is a day, not an instant, so no time zone moves it.
 */
export function calendarDay(date: string, now: Date, offset: Offset = deviceOffset): string {
  // Read the day at UTC midnight with no offset, against "now" moved onto his calendar for the year.
  const hisNow = new Date(now.getTime() + offset(now) * 60_000);
  return dayMonth(date + "T00:00:00.000Z", hisNow, () => 0);
}

/** A claim's chip: "Seen 21 Oct", the word alone without a date, the date alone without a kind; null for neither. */
export function claimChip(kind: ClaimKind | null, date: string | null, now: Date, offset: Offset = deviceOffset): string | null {
  const words = [kind === null ? null : CLAIM_WORDS[kind], date === null ? null : calendarDay(date, now, offset)].filter((word) => word !== null);
  return words.length === 0 ? null : words.join(" ");
}

/** The short line of a page in the list (UI-22): the first summary line without its date, suffix or link syntax. */
export function shortLine(firstSummaryLine: string): string {
  return claimParts(plainText(firstSummaryLine))
    .map((part) => part.text)
    .join("; ");
}

/** The properties a page shows (UI-22), in this order, under plain labels; a date as people say it. */
const PROPERTY_LABELS: ReadonlyArray<[keyof BrainPageFrontmatter, string]> = [
  ["last_evidence", "Last seen in your tools"],
  ["aliases", "Also known as"],
  ["emails", "Email"],
  ["handles", "Handles"],
];

function propertyRows(frontmatter: BrainPageFrontmatter, now: Date, offset: Offset): PropertyRow[] {
  const rows: PropertyRow[] = [];
  for (const [key, label] of PROPERTY_LABELS) {
    const written = frontmatter[key];
    if (written === undefined) continue;
    if (key === "last_evidence") {
      rows.push({ label, value: calendarDay(written, now, offset) });
      continue;
    }
    const list = /^\[(.*)\]$/.exec(written);
    const value = list === null ? written.trim() : list[1].split(",").map((item) => item.trim()).filter((item) => item !== "").join(", ");
    if (value !== "") rows.push({ label, value: plainText(value) });
  }
  return rows;
}

const SOURCES_PREFIX = "../../sources/";

/** A row's chip: its source's name and date, and the note its link names (the parser has checked the link's shape). */
function timelineRow(row: TimelineRow, now: Date, offset: Offset): TimelineRowView {
  const [source, runId, fileName] = row.source.slice(SOURCES_PREFIX.length).split("/");
  return {
    date: calendarDay(row.date, now, offset),
    chip: { label: row.label, note: { source, runId, fileName } },
    line: { raw: row.line, parts: [{ text: plainText(row.summary), chip: null }] },
  };
}

/** Newest first: by date, and on one date the row written later first. */
function newestFirst(rows: readonly TimelineRow[]): TimelineRow[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => (a.row.date === b.row.date ? b.index - a.index : a.row.date < b.row.date ? 1 : -1))
    .map(({ row }) => row);
}

export const CUT_NOTICE = "Only the first 256 KiB of this page is shown.";
export const NOT_A_PAGE_LINE = "Zaki cannot show this page as a page, so it is shown as text.";

/**
 * An opened page (UI-9, BRV-2): its parsed parts with every source text plain, or, when it does not parse,
 * its text view. Both keep the escaped body for "View as text" and the cut mark.
 */
export function brainPageModel(answer: BrainPageReadOutput, type: string, now: Date, offset: Offset = deviceOffset): BrainPageModel {
  if (!answer.ok) return { kind: "message", text: brainRefusalLine(answer) };
  const markdown = noteMarkdown(answer.text);
  const notice = answer.truncated ? CUT_NOTICE : null;
  const parsed = parseBrainPage(answer.text, type);
  if (!parsed.ok) return { kind: "text", markdown, notice, line: NOT_A_PAGE_LINE };
  const page = parsed.page;
  return {
    kind: "page",
    title: page.frontmatter.title,
    properties: propertyRows(page.frontmatter, now, offset),
    summary: sourceLines(page.summary, false, now, offset),
    state: sourceLines(page.state, true, now, offset),
    openThreads: sourceLines(page.openThreads, true, now, offset),
    timeline: newestFirst(page.timeline).map((row) => timelineRow(row, now, offset)),
    markdown,
    notice,
  };
}

/**
 * The web link a source chip opens (UI-9): the one `link:` line of the note's frontmatter, unquoted, and
 * only when openableLink passes it (http or https). No frontmatter, no link or two links: nothing to open.
 */
export function noteWebLink(noteText: string): string | null {
  const lines = noteText.replace(/^﻿/, "").split(/\r?\n/);
  if (lines[0] !== "---") return null;
  const close = lines.indexOf("---", 1);
  if (close === -1) return null;
  const links = lines.slice(1, close).filter((line) => /^link:/.test(line));
  if (links.length !== 1) return null;
  const value = links[0].slice("link:".length).trim();
  const quoted = /^"(.*)"$|^'(.*)'$/.exec(value);
  return openableLink(quoted === null ? value : (quoted[1] ?? quoted[2]));
}

/** What a pressed chip says when it opens nothing; null when it opened the link. */
export function sourceChipLine(answer: NotesReadOutput, link: string | null): string | null {
  if (answer.ok) return link !== null ? null : "This source has no web link to open.";
  switch (answer.reason) {
    case "settings-invalid":
      return SETTINGS_LINE;
    case "source-off":
      return "This source is switched off, so Zaki does not open it.";
    case "connectors-unreadable":
      return "Zaki cannot tell whether this source is switched on, so it does not open it.";
    case "not-found":
      return "Zaki cannot find this source's note any more.";
    case "invalid-name":
    case "outside-run-folder":
    case "not-a-file":
      return "Zaki did not open this source's note.";
  }
}

export interface KindRow {
  id: string;
  heading: string;
  count: number | null;
}

/** His kinds of page in the server's order (ONB-5), each counted by the pages its list names; no count until it is listed. */
export function kindRows(types: readonly BrainTypeSection[], lists: ReadonlyMap<string, BrainPagesListOutput>): KindRow[] {
  return types.map(({ id, heading }) => {
    const list = lists.get(id);
    return { id, heading, count: list !== undefined && list.ok ? list.pages.length : null };
  });
}

export interface RelatedTaskRow {
  id: string;
  title: string;
  /** The caller's word for the task (T-0172: the Tasks tab's, from today.read); null shows none. */
  word: string | null;
  status: TaskStatus;
}

/** The rail (UI-9): every task whose related pages name this page, by type and page name together, in the list's order, worded by wordOf. */
export function relatedTaskRows(answer: TasksListOutput | null, type: string, name: string, wordOf: (task: Task) => string | null): { rows: RelatedTaskRow[]; line: string | null } {
  if (answer === null) return { rows: [], line: "Checking your tasks..." };
  if (!answer.ok) return { rows: [], line: "Zaki could not read your tasks." };
  const rows = answer.tasks
    .filter((task) => task.related.some((page) => page.type === type && page.page === name))
    .map((task) => ({ id: task.id, title: task.title, word: wordOf(task), status: task.status }));
  return { rows, line: rows.length === 0 ? "No task mentions this page yet." : null };
}

export interface MentionRow {
  type: string;
  name: string;
  title: string;
  kind: string;
}

/**
 * The rail's Mentioned in (UI-23): the pages brain.page.mentions answered, each with its kind in words, in the
 * server's order; one sentence while it reads, when it cannot, and when no other page links here.
 */
export function mentionRows(answer: BrainPageMentionsOutput | null, error: string | null): { rows: MentionRow[]; line: string | null } {
  if (error !== null) return { rows: [], line: error };
  if (answer === null) return { rows: [], line: "Checking which pages mention this one..." };
  if (!answer.ok) return { rows: [], line: "Zaki could not read which pages mention this one." };
  const rows = answer.pages.map((page) => ({ type: page.type, name: page.name, title: page.title, kind: kindWords(page.type) }));
  return { rows, line: rows.length === 0 ? "No other page links here yet." : null };
}

/** The page list as the filter box narrows it (UI-22): titles holding the words, letter case ignored. */
export function filterPages(rows: readonly PageRow[], query: string): { rows: PageRow[]; line: string | null } {
  const words = query.trim().toLowerCase();
  if (words === "") return { rows: [...rows], line: null };
  const kept = rows.filter((row) => row.title.toLowerCase().includes(words));
  return { rows: kept, line: kept.length === 0 ? BRAIN_TAB_LABELS.noMatch : null };
}

/** The filter box's hint: "Filter 12 deals" (the kind's heading as the server names it, lower-cased). */
export function filterHint(heading: string, count: number | null): string {
  return "Filter " + (count === null ? "" : count + " ") + heading.toLowerCase();
}

/** The kind a page shows above its title: its type id in words ("board member"). */
export function kindWords(type: string): string {
  return type.replace(/-/g, " ");
}

/**
 * Which lines offer "That's wrong" (UI-22, UI-10): the line the pointer is on and the line he pressed.
 * Lines are keyed by their section and place. A pointed line the pointer has left stays offered until
 * `leaving` (a time in ms), so a short slip off the line or a late event never hides it (T-0158).
 */
export interface LineFocus {
  pointed: string | null;
  selected: string | null;
  leaving: number | null;
}
export type LineEvent = { kind: "enter" | "leave" | "press"; key: string; at: number } | { kind: "settle"; at: number };
export const NO_FOCUS: LineFocus = { pointed: null, selected: null, leaving: null };

/** How long a pointed line keeps "That's wrong" after the pointer leaves it (T-0158). */
export const LEAVE_GRACE_MS = 120;

export function focusLine(focus: LineFocus, event: LineEvent): LineFocus {
  switch (event.kind) {
    case "enter":
      // One line at a time: entering a line drops any other at once, and cancels its own pending leave.
      return { ...focus, pointed: event.key, leaving: null };
    case "leave":
      // Leaving a line the pointer already left (events can arrive late) keeps the newer one.
      return focus.pointed === event.key ? { ...focus, leaving: event.at + LEAVE_GRACE_MS } : focus;
    case "press":
      return { ...focus, selected: event.key };
    case "settle":
      return focus.leaving !== null && event.at >= focus.leaving ? { ...focus, pointed: null, leaving: null } : focus;
  }
}

/**
 * A line's words beside the "That's wrong" slot (T-0158): longhands only (no flex shorthand, T-0157); the
 * zero basis keeps the slot on the line's first row, so the words wrap and the slot never moves.
 */
export const LINE_WORDS_STYLE = {
  flexDirection: "row",
  flexWrap: "wrap",
  alignItems: "center",
  flexGrow: 1,
  flexShrink: 1,
  flexBasis: 0,
  minWidth: 0,
} as const;

/** The not-offered "That's wrong" slot (T-0158): an inert, invisible stand-in of the button's size. */
export const HIDDEN_SLOT_PROPS = { "aria-hidden": true, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" } as const;
export const HIDDEN_SLOT_STYLE = { opacity: 0, pointerEvents: "none" } as const;

export function offersCorrection(focus: LineFocus, key: string): boolean {
  return focus.pointed === key || focus.selected === key;
}

/**
 * What a line's "That's wrong" shows (UI-10): its box while open and its sentence once saved, whatever the
 * pointer does, so typed words survive the pointer leaving; the button only on an offered line.
 */
export function correctionShows(box: "closed" | "open" | "saved", offered: boolean): "nothing" | "button" | "box" | "saved" {
  if (box === "open") return "box";
  if (box === "saved") return "saved";
  return offered ? "button" : "nothing";
}

/**
 * T-0162 (UI-22): a bulleted line's words with the bullet beside them, top-aligned, so the dot sits on the
 * line's first row however many rows the words take. Longhands only (T-0157); no wrap, so the dot never
 * sits alone on a row above its words.
 */
export const BULLET_LINE_STYLE = {
  flexDirection: "row",
  flexWrap: "nowrap",
  alignItems: "flex-start",
  flexGrow: 1,
  flexShrink: 1,
  flexBasis: 0,
  minWidth: 0,
} as const;

/** T-0162 (UI-22): a timeline row's source chip names the tool as the status page does; an unknown source keeps the link's label. */
export function sourceChipName(chip: TimelineRowView["chip"], names: Readonly<Record<string, string>>): string {
  const source = chip.note.source;
  return Object.prototype.hasOwnProperty.call(names, source) ? names[source] : chip.label;
}

/** T-0162 (UI-19): the Brain tab's fixed column widths: the kinds fit their names and counts. */
export const BRAIN_WIDTHS = { kinds: 210, pages: 240, rail: 220 } as const;

/**
 * T-0162 (UI-19): under this measured width of the page view, the rail goes under the page: the rail (220), the
 * divider (1), the page column's padding (48) and 480 of page text, rounded up to 750.
 */
export const RAIL_BESIDE_MIN = 750;

/** T-0162 (UI-19, UI-22): the rail goes under the page on a narrow window or when the page view is too narrow for both; before it is measured, beside. */
export function railBelow(narrow: boolean, width: number | null): boolean {
  if (narrow) return true;
  return width !== null && width < RAIL_BESIDE_MIN;
}

/** T-0162 (UI-22): a timeline row's date and entry, top-aligned, so the date sits beside the entry's first line. */
export const TIMELINE_ROW_LAYOUT = { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start" } as const;
/** T-0162 (UI-22): a timeline entry takes the rest of its row from a zero basis (longhands, T-0157), so its chip line never squeezes the words. */
export const TIMELINE_ENTRY_LAYOUT = { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 } as const;

/**
 * T-0162 (UI-19, UI-22): the page view's layout, as styles for ONE tree whose direction and rail style change,
 * so switching never remounts the page (an open "That's wrong" box keeps his words). Beside: a row, the page
 * taking the rest, a thin vertical divider, the rail at its width. Below: a column, a thin rule, the rail
 * under the page. The frame is invisible until the page view is measured, so no first-frame switch shows.
 */
export function pageLayoutStyles(look: Look, width: number | null) {
  const frame = { opacity: width === null ? 0 : 1 };
  if (!railBelow(look.narrow, width)) {
    return { frame, columns: look.styles.columns, page: look.styles.column, rule: look.styles.columnDivider, rail: columnStyle(look, BRAIN_WIDTHS.rail) };
  }
  return {
    frame,
    columns: { flexDirection: "column" as const, alignItems: "stretch" as const },
    page: look.styles.columnBox,
    rule: { height: 1, alignSelf: "stretch" as const, backgroundColor: look.colors.border },
    rail: look.styles.columnBox,
  };
}

/** The Brain tab's fixed words (UI-2: none is a pipeline word). */
export const BRAIN_TAB_LABELS = {
  kinds: "Kinds of page",
  refresh: "Refresh",
  back: "Back",
  viewAsText: "View as text",
  viewAsPage: "View as page",
  summary: "Summary",
  state: "State",
  openThreads: "Open threads",
  timeline: "Timeline",
  tasks: "Tasks",
  mentionedIn: "Mentioned in",
  opening: "Opening the source...",
  choosePage: "Choose a page to read it.",
  noMatch: "No page matches.",
  filter: "Filter pages",
} as const;
