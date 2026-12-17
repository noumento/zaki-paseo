// Brain page parsing (BT-2/T-0050: FLD-4, CMP-4, CMP-5, CMP-10, BRV-1, WIN-4).
// A pure function used by the server (compile's page checks, brain health) and the client (brain
// view), so this module imports neither Node nor React Native. The literal strings are the set the
// orchestrator agreed with T-0055's page template on 2026-12-02.
import { isValidNoteFileName, RUN_ID_PATTERN, SOURCE_ID_PATTERN } from "./gather";

export const MAX_BRAIN_PAGE_BYTES = 256 * 1024;

export const BRAIN_PAGE_KEYS = [
  "type", "title", "aliases", "emails", "handles", "tags", "status", "updated", "last_evidence",
] as const;
export type BrainPageKey = (typeof BRAIN_PAGE_KEYS)[number];

export const STATE_HEADING = "## State";
export const OPEN_THREADS_HEADING = "## Open threads";
export const TIMELINE_MARKER = "## Timeline";
export const CONFLICT_MARKER = "[conflict]";

export type BrainPageFrontmatter = { type: string; title: string } & Partial<
  Record<Exclude<BrainPageKey, "type" | "title">, string>
>;

export interface TimelineRow {
  date: string;
  label: string;
  source: string;
  summary: string;
  line: string;
}

export interface PageLink {
  type: string;
  page: string;
}

export interface BrainPage {
  frontmatter: BrainPageFrontmatter;
  summary: string;
  firstSummaryLine: string;
  state: string;
  openThreads: string;
  timeline: TimelineRow[];
  links: PageLink[];
  conflicts: number;
}

export type BrainPageError =
  | "too_large"
  | "no_frontmatter"
  | "frontmatter_not_closed"
  | "frontmatter_line"
  | "unknown_key"
  | "repeated_key"
  | "type_missing"
  | "type_mismatch"
  | "title_missing"
  | "bad_date"
  | "summary_missing"
  | "unexpected_heading"
  | "state_missing"
  | "open_threads_missing"
  | "timeline_marker_missing"
  | "timeline_empty"
  | "timeline_line_unrecognised"
  | "row_no_date"
  | "row_bad_date"
  | "row_no_link"
  | "row_link_not_source"
  | "row_no_summary";

export type ParsedBrainPage =
  | { ok: true; page: BrainPage }
  | { ok: false; code: BrainPageError; line?: number; reason: string };

class Invalid extends Error {
  constructor(
    readonly code: BrainPageError,
    readonly reason: string,
    readonly line?: number,
  ) {
    super(reason);
  }
}

/** UTF-8 byte length, counted by hand so this module needs neither Node's Buffer nor TextEncoder.
 * A lone surrogate counts 3 bytes, as its U+FFFD replacement is encoded. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

const DATE_SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar date written YYYY-MM-DD. */
export function isCalendarDate(value: string): boolean {
  const match = DATE_SHAPE.exec(value);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

const FRONTMATTER_LINE = /^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]+(.*))?$/;
const DATE_KEYS: readonly BrainPageKey[] = ["updated", "last_evidence"];
// Any line a markdown reader shows as a level-2 heading: up to 3 spaces, "##", then a space or end.
const LEVEL_2_HEADING = /^ {0,3}##(?:[ \t]|$)/;
// A line that turns the paragraph above it into a heading (a setext underline).
const UNDERLINE = /^ {0,3}(?:-+|=+)[ \t]*$/;
// Lines that are not paragraph lines, so an underline-shaped line under one is a divider or
// plain text, never a heading (BT-2/T-0065): a heading of any level and a non-empty bullet item.
const ANY_HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const BULLET_ITEM = /^ {0,3}[-+*][ \t]+\S/;
// A divider (a CommonMark thematic break): three or more of one of - * _, spaces allowed between.
const DIVIDER = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const SECTION_HEADINGS = [STATE_HEADING, OPEN_THREADS_HEADING, TIMELINE_MARKER] as const;
const ROW_LINK = /^\[([^\]\n]+)\]\(([^)\s]*)\)(?:[ \t]+(.*))?$/;
const SOURCES_PREFIX = "../../sources/";
// A page name (TRD Part D glossary): lower-case letter and digit groups joined by single hyphens,
// at most 80 characters, then .md. A type folder name: as an ontology type id.
const PAGE_LINK = /^\.\.\/([a-z][a-z0-9-]{0,39})\/((?=[a-z0-9-]{1,80}\.md$)[a-z0-9]+(?:-[a-z0-9]+)*\.md)$/;
// A label holds no bracket and a target no parenthesis, so each match attempt stops at the next
// bracket or parenthesis: the scan stays linear on a line of brackets (red-team round 1, B1).
const MARKDOWN_LINK = /\[[^[\]\n]*\]\(([^()\s]+)\)/g;

function unquote(value: string): string {
  const quoted = /^"(.*)"$|^'(.*)'$/.exec(value);
  if (quoted === null) return value;
  return quoted[1] ?? quoted[2];
}

/** True when the link is a relative link from wiki/{type}/ to a raw note in sources/{source}/{run}/. */
function isSourceLink(target: string): boolean {
  if (!target.startsWith(SOURCES_PREFIX)) return false;
  const parts = target.slice(SOURCES_PREFIX.length).split("/");
  if (parts.length !== 3) return false;
  const [source, run, note] = parts;
  return SOURCE_ID_PATTERN.test(source) && RUN_ID_PATTERN.test(run) && isValidNoteFileName(note);
}

function parseFrontmatter(lines: string[], folderType: string): { frontmatter: BrainPageFrontmatter; end: number } {
  if (lines[0] !== "---") throw new Invalid("no_frontmatter", "the page does not start with a --- frontmatter line");
  const close = lines.indexOf("---", 1);
  if (close === -1) throw new Invalid("frontmatter_not_closed", "the frontmatter has no closing --- line");
  const fields = new Map<string, string>();
  for (let i = 1; i < close; i++) {
    const line = lines[i];
    if (line.trim() === "") continue;
    const match = FRONTMATTER_LINE.exec(line);
    if (match === null) throw new Invalid("frontmatter_line", `frontmatter line ${i + 1} is not key: value`, i + 1);
    const key = match[1];
    if (!(BRAIN_PAGE_KEYS as readonly string[]).includes(key)) {
      throw new Invalid("unknown_key", `frontmatter key ${key} is not a page key`, i + 1);
    }
    if (fields.has(key)) throw new Invalid("repeated_key", `frontmatter key ${key} repeats`, i + 1);
    const value = unquote((match[2] ?? "").trim()).trim();
    if (DATE_KEYS.includes(key as BrainPageKey) && !isCalendarDate(value)) {
      throw new Invalid("bad_date", `frontmatter ${key} is not a YYYY-MM-DD date`, i + 1);
    }
    fields.set(key, value);
  }
  const type = fields.get("type");
  if (!type) throw new Invalid("type_missing", "the frontmatter has no type");
  if (type !== folderType) throw new Invalid("type_mismatch", "the frontmatter type is not the page's folder");
  if (!fields.get("title")) throw new Invalid("title_missing", "the frontmatter has no title");
  return { frontmatter: Object.fromEntries(fields) as BrainPageFrontmatter, end: close };
}

/** The lines without blank lines at either end, joined. */
function block(lines: string[]): string {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") start++;
  while (end > start && lines[end - 1].trim() === "") end--;
  return lines.slice(start, end).join("\n");
}

function parseRow(line: string, lineNumber: number): TimelineRow {
  if (!line.startsWith("- ")) {
    throw new Invalid("timeline_line_unrecognised", `timeline line ${lineNumber} is not a row`, lineNumber);
  }
  const rest = line.slice(2);
  const dateMatch = /^(\S+)(?:[ \t]+(.*))?$/.exec(rest);
  const date = dateMatch?.[1] ?? "";
  if (!DATE_SHAPE.test(date)) throw new Invalid("row_no_date", `timeline row ${lineNumber} has no date`, lineNumber);
  if (!isCalendarDate(date)) {
    throw new Invalid("row_bad_date", `timeline row ${lineNumber} has a date not on the calendar`, lineNumber);
  }
  const link = ROW_LINK.exec((dateMatch?.[2] ?? "").trim());
  if (link === null) throw new Invalid("row_no_link", `timeline row ${lineNumber} has no source link`, lineNumber);
  if (!isSourceLink(link[2])) {
    throw new Invalid("row_link_not_source", `timeline row ${lineNumber} links outside sources/`, lineNumber);
  }
  const summary = (link[3] ?? "").trim();
  if (summary === "") throw new Invalid("row_no_summary", `timeline row ${lineNumber} has no summary`, lineNumber);
  return { date, label: link[1], source: link[2], summary, line };
}

function missingSection(index: number): never {
  if (index === 0) throw new Invalid("state_missing", "the page has no ## State section");
  if (index === 1) throw new Invalid("open_threads_missing", "the page has no ## Open threads section");
  throw new Invalid("timeline_marker_missing", "the page has no ## Timeline marker");
}

function pageLinks(text: string): PageLink[] {
  const links: PageLink[] = [];
  for (const match of text.matchAll(MARKDOWN_LINK)) {
    const page = PAGE_LINK.exec(match[1]);
    if (page === null) continue;
    if (links.some((l) => l.type === page[1] && l.page === page[2])) continue;
    links.push({ type: page[1], page: page[2] });
  }
  return links;
}

function parse(text: string, folderType: string): BrainPage {
  if (utf8ByteLength(text) > MAX_BRAIN_PAGE_BYTES) throw new Invalid("too_large", "the page is over 256 KiB");
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const { frontmatter, end } = parseFrontmatter(lines, folderType);

  // Walk the body: summary, then each section heading exactly once and in order.
  const parts: string[][] = [[]];
  let next = 0;
  let timelineAt = -1;
  for (let i = end + 1; i < lines.length && timelineAt === -1; i++) {
    const line = lines[i];
    const previous = i > end + 1 ? lines[i - 1] : "";
    if (LEVEL_2_HEADING.test(line)) {
      if (line !== SECTION_HEADINGS[next]) {
        // A section whose heading the body never has is named as missing; any other heading
        // here is out of order, repeated or not in the anatomy.
        if (!lines.slice(end + 1).includes(SECTION_HEADINGS[next])) missingSection(next);
        throw new Invalid("unexpected_heading", `line ${i + 1} is a heading the page anatomy does not have here`, i + 1);
      }
      next++;
      if (line === TIMELINE_MARKER) timelineAt = i;
      else parts.push([]);
      continue;
    }
    // Under a bullet only an unindented underline is exempt: indented to the item's text it makes
    // that text a heading inside the item. A divider such as "- - -" is not a bullet.
    const underBullet = () => BULLET_ITEM.test(previous) && !DIVIDER.test(previous) && !line.startsWith(" ");
    if (UNDERLINE.test(line) && previous.trim() !== "" && !ANY_HEADING.test(previous) && !underBullet()) {
      throw new Invalid("unexpected_heading", `line ${i + 1} underlines the line above it into a heading`, i + 1);
    }
    parts[parts.length - 1].push(line);
  }
  if (timelineAt === -1) missingSection(next);

  const summaryLines = parts[0];
  const firstContent = summaryLines.findIndex((l) => l.trim() !== "");
  if (firstContent !== -1 && /^# /.test(summaryLines[firstContent])) summaryLines.splice(firstContent, 1);
  const summary = block(summaryLines);
  // The summary is kept as written; its first line is the first one that is neither blank nor a divider.
  const summaryText = summary.split("\n").filter((l) => l.trim() !== "" && !DIVIDER.test(l));
  if (summaryText.length === 0) throw new Invalid("summary_missing", "the page has no summary before ## State");
  const state = block(parts[1]);
  const openThreads = block(parts[2]);

  const timeline: TimelineRow[] = [];
  for (let i = timelineAt + 1; i < lines.length; i++) {
    if (lines[i].trim() === "") continue;
    timeline.push(parseRow(lines[i], i + 1));
  }
  if (timeline.length === 0) throw new Invalid("timeline_empty", "the timeline has no rows");

  const compiled = [summary, state, openThreads].join("\n");
  const conflicts = compiled.split("\n").filter((l) => l.includes(CONFLICT_MARKER)).length;
  return {
    frontmatter,
    summary,
    firstSummaryLine: summaryText[0].trim(),
    state,
    openThreads,
    timeline,
    links: pageLinks(compiled),
    conflicts,
  };
}

/** Reads a brain page (FLD-4) found in the folder wiki/{folderType}/. Never throws: an invalid
 * page comes back with a code naming the first check it failed, and the line when there is one. */
export function parseBrainPage(text: string, folderType: string): ParsedBrainPage {
  try {
    return { ok: true, page: parse(text, folderType) };
  } catch (error) {
    if (!(error instanceof Invalid)) throw error;
    return error.line === undefined
      ? { ok: false, code: error.code, reason: error.reason }
      : { ok: false, code: error.code, line: error.line, reason: error.reason };
  }
}

// ---- BT-5c/T-0149 (UI-22, UI-19): a claim line's date and provenance suffix, read for the chip. ----

/** The provenance a claim line ends with (the compile skill's CLAIM_LABELS, without brackets). */
export type ClaimKind = "observed" | "self-described" | "inferred" | "his correction";

/** One claim of a line: its words without the suffix, and the suffix's kind and date when it has them. */
export interface ClaimPart {
  text: string;
  kind: ClaimKind | null;
  date: string | null;
}

/**
 * A claim line split into its claims (UI-22): "Text, asked 2026-11-30 (observed)" is one part with text
 * "Text", kind observed and date 2026-11-30. A line with no suffix, or a malformed one, is one part holding
 * the line unchanged with no kind and no date. A line splits at "; " only when every part parses; a [conflict]
 * line with a part that does not parse is shown unchanged with no chip.
 */
export function claimParts(line: string): ClaimPart[] {
  const pieces = line.split("; ");
  if (pieces.length > 1) {
    const parts = pieces.map(claimOf);
    if (parts.every((part) => part !== null)) return parts as ClaimPart[];
    // Every claim of a [conflict] line carries its own date and kind, so a part that does not parse is malformed:
    // the line shows as written, with no chip that would cover both claims (T-0149 red-team round 1, S1).
    if (line.startsWith(CONFLICT_MARKER)) return [{ text: line, kind: null, date: null }];
  }
  return [claimOf(line) ?? { text: line, kind: null, date: null }];
}

const KIND = String.raw`\((observed|self-described|inferred|his correction)\)`;
// ", [one lower-case lead word] YYYY-MM-DD", then " (kind)" or nothing, at the end of the claim.
const DATED = new RegExp(String.raw`^(.*\S)\s*,[ \t]+(?:[a-z]+[ \t]+)?(\d{4}-\d{2}-\d{2})(?:[ \t]+` + KIND + String.raw`)?[ \t]*$`);
const KIND_ONLY = new RegExp(String.raw`^(.*\S)[ \t]+` + KIND + String.raw`[ \t]*$`);

/** One claim's suffix; null when it has none or a malformed one (a date not on the calendar, an unknown kind). */
function claimOf(claim: string): ClaimPart | null {
  const dated = DATED.exec(claim);
  if (dated !== null) {
    if (!isCalendarDate(dated[2])) return null;
    return { text: dated[1], kind: (dated[3] as ClaimKind | undefined) ?? null, date: dated[2] };
  }
  const kindOnly = KIND_ONLY.exec(claim);
  if (kindOnly !== null) return { text: kindOnly[1], kind: kindOnly[2] as ClaimKind, date: null };
  return null;
}
