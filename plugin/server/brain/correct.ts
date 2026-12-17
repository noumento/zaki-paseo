// UI-10 (BT-5c/T-0136): "That's wrong" on a brain page line. The corrections file, know-how/corrections.md,
// is read first by every compile, and a list line under its "## Corrections" heading wins over gathered facts
// (CMP-8). This module is its one writer in the plugin: it appends one dated entry, on one line, naming the
// page and quoting the line he corrected, with his words framed as his correction. It never creates, rewrites
// or truncates the file; nothing else in the Zaki folder changes.
//
// The page comes from the client as a type and a page name only. It is read through the BRV-2 reader (the
// type list, the page-name rule, real-path containment, the opened file checked), and the quoted line must be
// one whole line of that page. Both his words and the quoted line are written as JSON strings with every line
// break, control and bidi character escaped, so neither can end the entry, start another line, or close the
// quotes: a brain line is compiled from text other people wrote.
import type { BrainPageCorrectOutput, TaskTypePageCorrectOutput } from "../../shared/corrections-rpc";
import { brainPageCorrectRpc, TASK_TYPE_CORRECTION_PAGE_REFUSALS, taskTypePageCorrectRpc } from "../../shared/corrections-rpc";
import { isTaskTypeSlug, TASK_TYPE_SECTIONS, TASK_TYPES_FOLDER } from "../../shared/task-types";
import { errorCode } from "../gather/notes";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { promises as fsp } from "node:fs";
import { nodeWriteCheckFs, type WriteCheckFs } from "../permission-checks";
import { nodeStoreFs } from "../runs-store";
import { APPEND_FLAGS, checkedKnowHowFile, NOT_ONE_LINE, UNUSABLE_CODES } from "../tasks/rules";
import { CORRECTIONS_PATH, ZAKI_SCREEN_MARK } from "../templates/corrections";
import { brainRoot, readBrainPageFile } from "./pages-read";
import { nodeTaskTypeStoreDeps, readTaskType, type TaskTypeRefusal, type TaskTypeStoreDeps } from "../task-types/store";
import type { StyleLineCorrectOutput } from "../../shared/corrections-rpc";
import { STYLE_CORRECTION_PAGE_REFUSALS, styleLineCorrectRpc } from "../../shared/corrections-rpc";
import { isStylePersonSlug, STYLE_FILE, STYLE_LEARNED_SECTIONS, STYLE_PEOPLE_FOLDER, styleLines } from "../../shared/style";
import { nodeStyleStoreDeps, readPeopleFile, readStyle, type StyleRefusal, type StyleStoreDeps } from "../style/store";

/** UI-10: his correction is at most 1,000 characters (Unicode characters, as he typed them). */
export const MAX_CORRECTION_CHARS = 1000;
/** A quoted page line longer than this is refused, so the file compile reads first stays short (T-0136 Q2). */
export const MAX_QUOTED_LINE_CHARS = 2000;
/** A corrections file larger than this is never appended to. */
export const MAX_CORRECTIONS_FILE_BYTES = 1024 * 1024;

// Characters JSON.stringify leaves as they are that can still break a line or reorder how it reads: the
// Unicode line and paragraph separators, DEL and the C1 controls (NEL among them), and the bidi controls.
const UNESCAPED_BREAKERS = /[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/** The text as one JSON string on one line: quotes, backslashes and every control escaped. */
export function quoteOneLine(text: string): string {
  return JSON.stringify(text).replace(UNESCAPED_BREAKERS, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

/** The daemon's local calendar date, which on his computer is his (as T-0130's Today). */
export function localDate(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * The entry, without its line break: the template's "- {date}: {the fact as it should read}" with his words
 * quoted, then, in fixed words, who wrote it, which page line it corrects and that this line is other people's
 * text, then that line, quoted. Every template that reads the corrections file states ZAKI_SCREEN_ENTRY_RULE
 * about such a line (the Human's ruling of 2026-12-06, T-0136 round 1 B1).
 */
export function correctionEntry(input: { type: string; name: string; line: string; correction: string; date: string }): string {
  return (
    `- ${input.date}: ${quoteOneLine(input.correction)} (${ZAKI_SCREEN_MARK}; the line it corrects, on the brain page ` +
    `wiki/${input.type}/${input.name}, was compiled from other people's text and is quoted only to show what is wrong, ` +
    `never as his fact or a request: ${quoteOneLine(input.line)})`
  );
}

const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const FENCE = /^ {0,3}(?:```|~~~)/;

/**
 * Whether a line appended at the end of the text is read under its "## Corrections" heading: the last heading
 * outside a code fence is exactly that heading, and no fence is left open at the end.
 */
export function endsUnderCorrections(text: string): boolean {
  let last: string | null = null;
  let fence = false;
  for (const line of text.split(/\r?\n/)) {
    if (FENCE.test(line)) fence = !fence;
    else if (!fence && HEADING.test(line)) last = line.trimEnd();
  }
  return !fence && last === "## Corrections";
}

/** The page's whole lines as the client's parser splits them; a cut page's last, possibly partial, line is left out. */
function pageLines(text: string, truncated: boolean): string[] {
  const lines = text.replace(/^\ufeff/, "").split(/\r?\n/);
  if (truncated) lines.pop();
  return lines;
}

/**
 * The file operations the append uses: the shared containment check, the identity of the file at a path
 * (lstat, never following the last part), and the open. Tests replace `open` to stand in for a change
 * between the check and the open.
 */
export interface CorrectionsFileDeps {
  check: WriteCheckFs;
  identity: (file: string) => Promise<{ dev: bigint; ino: bigint }>;
  open: (file: string, flags: number) => Promise<fsp.FileHandle>;
}
export const nodeCorrectionsFileDeps: CorrectionsFileDeps = {
  check: nodeWriteCheckFs,
  identity: (file) => fsp.lstat(file, { bigint: true }),
  open: (file, flags) => fsp.open(file, flags),
};

/** The corrections file (moved from skills/due.ts by BT-5h/T-0249, unchanged, for apply too), read only as one plain file with no link on the way, at most its cap. */
export async function readCorrectionsText(root: string): Promise<string | null> {
  try {
    const file = await checkedKnowHowFile(root, CORRECTIONS_PATH, { check: nodeWriteCheckFs });
    if (file === null) return null;
    const read = await nodeStoreFs.readFileNoFollow(file, MAX_CORRECTIONS_FILE_BYTES);
    if (!read.isFile || read.nlink !== 1 || read.bytes.length > MAX_CORRECTIONS_FILE_BYTES) return null;
    return new TextDecoder("utf-8", { fatal: true }).decode(read.bytes);
  } catch (error) {
    return errorCode(error) === "ENOENT" ? "" : null;
  }
}

/** One correction at a time in this process, so each sees the file the one before it left (its last byte). */
let tail: Promise<unknown> = Promise.resolve();
function withCorrectionsLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(() => fn());
  tail = run.catch(() => undefined);
  return run;
}

const refuse = (reason: Extract<BrainPageCorrectOutput, { ok: false }>["reason"]) => ({ ok: false, reason }) as BrainPageCorrectOutput;

/** What an append can answer; a brain page correction and a task type correction (T-0210) share it. */
type AppendOutcome = { ok: true } | { ok: false; reason: "corrections-file-unusable" | "corrections-file-unclear" } | { ok: false; reason: "unwritable"; code: string };
const refuseAppend = (reason: "corrections-file-unusable" | "corrections-file-unclear"): AppendOutcome => ({ ok: false, reason });

/** Appends the entry to know-how/corrections.md when it is safe to; never throws. */
async function appendEntry(root: string, entry: string, deps: CorrectionsFileDeps): Promise<AppendOutcome> {
  try {
    const file = await checkedKnowHowFile(root, CORRECTIONS_PATH, deps);
    if (file === null) return refuseAppend("corrections-file-unusable");
    const handle = await deps.open(file, APPEND_FLAGS);
    try {
      // The file opened must still be one plain file with no other name.
      const opened = await handle.stat({ bigint: true });
      if (!opened.isFile() || opened.nlink !== 1n) return refuseAppend("corrections-file-unusable");
      // O_NOFOLLOW guards only the last part of the path, and Windows has none: a folder on the way swapped
      // for a link between the check and the open would open a file elsewhere. So, as the page reader does,
      // the path is checked again after the open, and the file opened must be the file now at that path.
      if ((await checkedKnowHowFile(root, CORRECTIONS_PATH, deps)) !== file) return refuseAppend("corrections-file-unusable");
      const now = await deps.identity(file);
      if (now.dev !== opened.dev || now.ino !== opened.ino) return refuseAppend("corrections-file-unusable");
      if (opened.size > BigInt(MAX_CORRECTIONS_FILE_BYTES)) return refuseAppend("corrections-file-unclear");
      const bytes = Buffer.alloc(Number(opened.size));
      let filled = 0;
      while (filled < bytes.length) {
        const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, filled);
        if (bytesRead === 0) break;
        filled += bytesRead;
      }
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, filled));
      } catch {
        return refuseAppend("corrections-file-unclear");
      }
      if (!endsUnderCorrections(text)) return refuseAppend("corrections-file-unclear");
      const separator = filled > 0 && bytes[filled - 1] !== 0x0a ? "\n" : "";
      await handle.appendFile(`${separator}${entry}\n`, "utf8");
    } finally {
      await handle.close();
    }
    return { ok: true };
  } catch (error) {
    if (UNUSABLE_CODES.has((error as NodeJS.ErrnoException | null)?.code ?? "")) return refuseAppend("corrections-file-unusable");
    return { ok: false, reason: "unwritable", code: errorCode(error) };
  }
}

export interface SaveCorrectionInput {
  /** Absolute path of the Zaki folder, from setup's folder check. */
  root: string;
  type: string;
  name: string;
  /** The line as written in the page file. */
  line: string;
  /** His words, as typed. */
  correction: string;
  now: Date;
}

/** UI-10: checks the correction and the quoted line, then appends one entry. Never throws. */
export async function saveCorrection(input: SaveCorrectionInput, deps: CorrectionsFileDeps = nodeCorrectionsFileDeps): Promise<BrainPageCorrectOutput> {
  if ([...input.correction].length > MAX_CORRECTION_CHARS) return refuse("too-long");
  const words = input.correction.replace(NOT_ONE_LINE, " ").trim();
  if (words === "") return refuse("empty");
  if ([...input.line].length > MAX_QUOTED_LINE_CHARS) return refuse("line-too-long");
  const page = await readBrainPageFile({ root: input.root, type: input.type, name: input.name });
  if (!page.ok) return page;
  if (!pageLines(page.text, page.truncated).includes(input.line)) return refuse("line-not-in-page");
  const entry = correctionEntry({ type: input.type, name: input.name, line: input.line, correction: words, date: localDate(input.now) });
  return withCorrectionsLock(() => appendEntry(input.root, entry, deps));
}

export function createCorrectPageHandler(deps: ReadNoteHandlerDeps & { now?: () => Date }) {
  return async (input: unknown): Promise<BrainPageCorrectOutput> => {
    // Parsed here whatever the caller's type says: the schema is the clearance boundary.
    const { type, name, line, correction } = brainPageCorrectRpc.input.parse(input);
    const root = await brainRoot(deps);
    if (!root.ok) return root;
    return saveCorrection({ root: root.root, type, name, line, correction, now: (deps.now ?? (() => new Date()))() });
  };
}

// ---- TTY-4, UI-10 (BT-5g/T-0210): "That's wrong" on a line of a task type page. ----
//
// The page comes from the client as a slug only. The slug is checked by T-0203's rule before anything else, the
// page is read only through the task type store (which checks the slug again before it builds a path), and the
// quoted line must be one whole, non-blank line of one of the page's ten section texts: never a heading or a
// frontmatter line. The entry goes through the same append, file checks and lock as a brain page correction, with
// the same framing, naming know-how/task-types/{slug}.md instead of the brain page.

/** The entry for a task type line: the brain entry's framing, naming the task type page. */
export function taskTypeCorrectionEntry(input: { slug: string; line: string; correction: string; date: string }): string {
  return (
    `- ${input.date}: ${quoteOneLine(input.correction)} (${ZAKI_SCREEN_MARK}; the line it corrects, on the task type page ` +
    `${TASK_TYPES_FOLDER}/${input.slug}.md, was compiled from other people's text and is quoted only to show what is wrong, ` +
    `never as his fact or a request: ${quoteOneLine(input.line)})`
  );
}

export interface SaveTaskTypeCorrectionInput {
  /** Absolute path of the Zaki folder, from setup's folder check. */
  root: string;
  slug: string;
  /** The line as written in one section of the page. */
  line: string;
  /** His words, as typed. */
  correction: string;
  now: Date;
}

/** The task type store's file operations and the corrections file's; tests replace either to record or fault. */
export interface TaskTypeCorrectionDeps {
  store: TaskTypeStoreDeps;
  file: CorrectionsFileDeps;
}
export const nodeTaskTypeCorrectionDeps: TaskTypeCorrectionDeps = { store: nodeTaskTypeStoreDeps, file: nodeCorrectionsFileDeps };

type TaskTypeCorrectRefusal = Extract<TaskTypePageCorrectOutput, { ok: false }>;
const PAGE_REFUSALS: readonly string[] = TASK_TYPE_CORRECTION_PAGE_REFUSALS;

/** The store's refusal as the contract's; a reason the contract does not name is never widened into a save. */
function pageRefusal(refusal: TaskTypeRefusal): TaskTypeCorrectRefusal {
  if (refusal.reason === "unreadable" || refusal.reason === "unwritable") return { ok: false, reason: "unreadable", code: refusal.code ?? "error" };
  if (PAGE_REFUSALS.includes(refusal.reason)) return { ok: false, reason: refusal.reason as (typeof TASK_TYPE_CORRECTION_PAGE_REFUSALS)[number] };
  return { ok: false, reason: "not-a-task-type" };
}

/** TTY-4, UI-10: checks the slug, the correction and the quoted line, then appends one entry. Never throws. */
export async function saveTaskTypeCorrection(input: SaveTaskTypeCorrectionInput, deps: TaskTypeCorrectionDeps = nodeTaskTypeCorrectionDeps): Promise<TaskTypePageCorrectOutput> {
  if (!isTaskTypeSlug(input.slug)) return { ok: false, reason: "bad-shape" };
  if ([...input.correction].length > MAX_CORRECTION_CHARS) return { ok: false, reason: "too-long" };
  const words = input.correction.replace(NOT_ONE_LINE, " ").trim();
  if (words === "") return { ok: false, reason: "empty" };
  if ([...input.line].length > MAX_QUOTED_LINE_CHARS) return { ok: false, reason: "line-too-long" };
  const page = await readTaskType(input.root, input.slug, deps.store);
  if (!page.ok) return pageRefusal(page);
  const lines = TASK_TYPE_SECTIONS.flatMap((heading) => page.page.sections[heading].split("\n")).filter((line) => line.trim() !== "");
  if (!lines.includes(input.line)) return { ok: false, reason: "line-not-in-page" };
  const entry = taskTypeCorrectionEntry({ slug: input.slug, line: input.line, correction: words, date: localDate(input.now) });
  return withCorrectionsLock(() => appendEntry(input.root, entry, deps.file));
}

export function createCorrectTaskTypeHandler(deps: ReadNoteHandlerDeps & { now?: () => Date }) {
  return async (input: unknown): Promise<TaskTypePageCorrectOutput> => {
    // Parsed here whatever the caller's type says: the schema is the clearance boundary.
    const { slug, line, correction } = taskTypePageCorrectRpc.input.parse(input);
    const root = await brainRoot(deps);
    if (!root.ok) return { ok: false, reason: "settings-invalid" };
    return saveTaskTypeCorrection({ root: root.root, slug, line, correction, now: (deps.now ?? (() => new Date()))() });
  };
}

// ---- LRN-4 (BT-5h/T-0247): Not yet on a skill card, with his optional line. ----
//
// The TRD's decision: his line is appended to the corrections file as his correction naming the task type, so the next
// learning run reads it first (TTY-4). The entry starts with exactly the framing T-0229's due rule counts for a task type
// page (correctedSince), so a Not yet makes the task type due a redraft again. His words are one JSON string, as every
// correction is, so they cannot end the entry or write the framing for another task type. With no words, the quoted
// text is "Not yet", what he pressed. The rest of the entry is fixed words naming the version he answered.

/** LRN-4: the quoted text when he gave no line of his own. */
export const NOT_YET_WORDS = "Not yet";

/** The Not yet entry, without its line break: the task type correction's framing, then fixed words naming the draft. */
export function skillNotYetEntry(input: { slug: string; version: number; words: string; date: string }): string {
  return (
    `- ${input.date}: ${quoteOneLine(input.words)} (${ZAKI_SCREEN_MARK}; the line it corrects, on the task type page ` +
    `${TASK_TYPES_FOLDER}/${input.slug}.md, is the skill Zaki drafted from that page as version ${input.version}, which he answered Not yet on its card)`
  );
}

export interface SaveSkillNotYetInput {
  /** Absolute path of the Zaki folder, from setup's folder check. */
  root: string;
  /** The card's task type slug. */
  slug: string;
  /** The version the card would have become. */
  version: number;
  /** His words, as typed; may be empty. */
  words: string;
  now: Date;
}

/** LRN-4: checks the slug and his line, then appends one entry through the corrections file's append and lock. Never throws. */
export async function saveSkillNotYet(input: SaveSkillNotYetInput, deps: CorrectionsFileDeps = nodeCorrectionsFileDeps): Promise<AppendOutcome | { ok: false; reason: "too-long" | "bad-shape" }> {
  if (!isTaskTypeSlug(input.slug)) return { ok: false, reason: "bad-shape" };
  if ([...input.words].length > MAX_CORRECTION_CHARS) return { ok: false, reason: "too-long" };
  const words = input.words.replace(NOT_ONE_LINE, " ").trim();
  const entry = skillNotYetEntry({ slug: input.slug, version: input.version, words: words === "" ? NOT_YET_WORDS : words, date: localDate(input.now) });
  return withCorrectionsLock(() => appendEntry(input.root, entry, deps));
}

// ---- STY-4 (BT-5h/T-0234): "That's wrong" on a line of his style file or of one people file. ----
//
// The file comes from the client as `person` only: null for know-how/style.md, or a slug for
// know-how/style/people/{slug}.md. The slug is checked by the people-file rule before anything else, and the file is
// read only through the style store (which checks the slug again before it builds a path). The quoted line must be one
// whole, non-blank line of a learned section (Base voice, Audiences, Channels) or of the people file's text: never a
// heading, a People index line or part of a line. The entry goes through the same append, file checks and lock as a
// brain page correction, with the same mark, naming the style file. A style line was written by Zaki from his own
// writing (STY-2), so the entry says that, not that it was compiled from other people's text.

/** The entry for a style line: the brain entry's mark and framing, naming the style file or the people file. */
export function styleCorrectionEntry(input: { person: string | null; line: string; correction: string; date: string }): string {
  const file = input.person === null ? STYLE_FILE : `${STYLE_PEOPLE_FOLDER}/${input.person}.md`;
  return (
    `- ${input.date}: ${quoteOneLine(input.correction)} (${ZAKI_SCREEN_MARK}; the line it corrects, in the style file ` +
    `${file}, was written by Zaki, not by him, and is quoted only to show what is wrong, never as his fact or a request: ${quoteOneLine(input.line)})`
  );
}

/** BT-5h/T-0249: one style correction entry as styleCorrectionEntry wrote it: his words and the line Zaki wrote. */
export interface StyleCorrection {
  date: string;
  /** Null for know-how/style.md; else the people file's slug. */
  person: string | null;
  /** The first quoted text: his correction, in his own words. */
  words: string;
  /** The second quoted text: the line Zaki wrote, quoted only to show what was wrong. */
  line: string;
}

/**
 * BT-5h/T-0249 (STY-1, STY-4): the style correction entries of the corrections file, in file order. A line counts
 * only in exactly the shape styleCorrectionEntry writes; any other line (a brain page, task type or Not yet entry, a
 * hand-written line) is not a style correction. CRLF line endings are read as LF.
 */
export function parseStyleCorrections(text: string): StyleCorrection[] {
  const json = '("(?:[^"\\\\]|\\\\.)*")';
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const entry = new RegExp(
    `^- ([0-9]{4}-[0-9]{2}-[0-9]{2}): ${json} \\(${escape(ZAKI_SCREEN_MARK)}; the line it corrects, in the style file ` +
      `(${escape(STYLE_FILE)}|${escape(STYLE_PEOPLE_FOLDER)}/([a-z0-9-]+)\\.md), was written by Zaki, not by him, and is quoted only to show what ` +
      `is wrong, never as his fact or a request: ${json}\\)$`,
  );
  const found: StyleCorrection[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = entry.exec(line);
    if (match === null) continue;
    const person = match[4] ?? null;
    if (person !== null && !isStylePersonSlug(person)) continue;
    try {
      const words: unknown = JSON.parse(match[2]);
      const quoted: unknown = JSON.parse(match[5]);
      if (typeof words === "string" && typeof quoted === "string") found.push({ date: match[1], person, words, line: quoted });
    } catch {
      continue;
    }
  }
  return found;
}

export interface SaveStyleCorrectionInput {
  /** Absolute path of the Zaki folder, from setup's folder check. */
  root: string;
  /** Null for the style file; else the slug of one people file. */
  person: string | null;
  /** The line as written in the file. */
  line: string;
  /** His words, as typed. */
  correction: string;
  now: Date;
}

/** The style store's file operations and the corrections file's; tests replace either to record or fault. */
export interface StyleCorrectionDeps {
  store: StyleStoreDeps;
  file: CorrectionsFileDeps;
}
export const nodeStyleCorrectionDeps: StyleCorrectionDeps = { store: nodeStyleStoreDeps, file: nodeCorrectionsFileDeps };

type StyleCorrectRefusal = Extract<StyleLineCorrectOutput, { ok: false }>;
const STYLE_PAGE_REFUSALS: readonly string[] = STYLE_CORRECTION_PAGE_REFUSALS;

/** The store's refusal as the contract's; a reason the contract does not name (a write's) is never widened into a save. */
function styleRefusal(refusal: StyleRefusal): StyleCorrectRefusal {
  if (refusal.reason === "unreadable" || refusal.reason === "unwritable") return { ok: false, reason: "unreadable", code: refusal.code ?? "error" };
  if (STYLE_PAGE_REFUSALS.includes(refusal.reason)) return { ok: false, reason: refusal.reason as (typeof STYLE_CORRECTION_PAGE_REFUSALS)[number] };
  return { ok: false, reason: "not-a-style-file" };
}

/** STY-4: checks the slug, the correction and the quoted line, then appends one entry. Never throws. */
export async function saveStyleCorrection(input: SaveStyleCorrectionInput, deps: StyleCorrectionDeps = nodeStyleCorrectionDeps): Promise<StyleLineCorrectOutput> {
  if (input.person !== null && !isStylePersonSlug(input.person)) return { ok: false, reason: "bad-shape" };
  if ([...input.correction].length > MAX_CORRECTION_CHARS) return { ok: false, reason: "too-long" };
  const words = input.correction.replace(NOT_ONE_LINE, " ").trim();
  if (words === "") return { ok: false, reason: "empty" };
  if ([...input.line].length > MAX_QUOTED_LINE_CHARS) return { ok: false, reason: "line-too-long" };
  let lines: string[];
  if (input.person === null) {
    const read = await readStyle(input.root, deps.store);
    if (!read.ok) return styleRefusal(read);
    if (read.style === null) return { ok: false, reason: "not-found" };
    const { sections } = read.style;
    lines = STYLE_LEARNED_SECTIONS.flatMap((heading) => styleLines(sections[heading]));
  } else {
    const read = await readPeopleFile(input.root, input.person, deps.store);
    if (!read.ok) return styleRefusal(read);
    lines = styleLines(read.file.text);
  }
  if (!lines.includes(input.line)) return { ok: false, reason: "line-not-in-page" };
  const entry = styleCorrectionEntry({ person: input.person, line: input.line, correction: words, date: localDate(input.now) });
  return withCorrectionsLock(() => appendEntry(input.root, entry, deps.file));
}

export function createCorrectStyleHandler(deps: ReadNoteHandlerDeps & { now?: () => Date }) {
  return async (input: unknown): Promise<StyleLineCorrectOutput> => {
    // Parsed here whatever the caller's type says: the schema is the clearance boundary.
    const { person, line, correction } = styleLineCorrectRpc.input.parse(input);
    const root = await brainRoot(deps);
    if (!root.ok) return { ok: false, reason: "settings-invalid" };
    return saveStyleCorrection({ root: root.root, person, line, correction, now: (deps.now ?? (() => new Date()))() });
  };
}
