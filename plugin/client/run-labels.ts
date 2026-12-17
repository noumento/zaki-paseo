// What the Zaki screen says about gather runs and their notes (GTH-10, SET-4, US-SKL-4 (PRD)).
// Plain functions, so tests reach them. The copy says only what the run record and the
// server's answers show.
import { CONNECTORS_UNREADABLE } from "../shared/connectors";
import { GATHER_ITEM_CAP, type RunRecord } from "../shared/gather";
import type { LatestRunOutput, StartGatherOutput } from "../shared/gather-rpc";
import type { NotesReadOutput } from "../shared/notes";
import type { NotesListOutput } from "../shared/notes-list";
import { startRefusalLine, UNREACHABLE_LINE } from "./failure-lines";
import { noteMarkdown } from "./note-markdown";
import type { SetupStatus } from "./setup-view";
import { plural } from "./ui/plural";
import { atClock, dayMonth, type Offset } from "./ui/time";

export type LatestRun = LatestRunOutput;
export type StartGather = StartGatherOutput;
export type NotesList = NotesListOutput;
export type NotesRead = NotesReadOutput;

/** A record time (ISO, UTC) shown to the minute. Left for the brain half's callers (T-0146 moves them off it). */
export function formatRunTime(iso: string): string {
  const text = new Date(iso).toISOString();
  return text.slice(0, 10) + " " + text.slice(11, 16) + " UTC";
}

/**
 * BT-5c/T-0145 (UI-19): a moment on his clock, "today at 12:00" or "5 Dec at 10:00". Only times the server's
 * schema validated are passed in (the run record's and the schedule's), so no malformed time reaches it.
 */
export function momentWords(iso: string, now: Date, offset: Offset): string {
  const day = dayMonth(iso, now, offset);
  return (day === dayMonth(now.toISOString(), now, offset) ? "today" : day) + " " + atClock(iso, offset);
}

/** The same moment after a verb: "today at 12:00" or "on 5 Dec at 10:00". */
export function momentAfterVerb(iso: string, now: Date, offset: Offset): string {
  const words = momentWords(iso, now, offset);
  return words.startsWith("today ") ? words : "on " + words;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * A whole date as the run record keeps it ("2026-12-05", already on his calendar's terms: a search date), as
 * "5 Dec", with the year when it is not now's year. Read from its digits, never shifted through a time zone.
 */
export function dateWords(date: string, now: Date, offset: Offset): string {
  const [year, month, day] = date.split("-").map(Number);
  const words = day + " " + MONTHS[month - 1];
  const nowYear = new Date(now.getTime() + offset(now) * 60_000).getUTCFullYear();
  return year === nowYear ? words : words + " " + year;
}

/** GTH-12: a capped read names each capped date and says items changed on it may be missing (shared wording, dates in words). */
export function cappedSentence(name: string, dates: readonly string[], now: Date, offset: Offset): string {
  return "Some items from " + name + " changed on " + dates.map((date) => dateWords(date, now, offset)).join(", ") + " may be missing";
}

/** The status of a source's latest run, from the record and the server's running flag. */
export function runStatusLine(name: string, latest: LatestRun | null, now: Date, offset: Offset): string {
  const at = (iso: string) => momentAfterVerb(iso, now, offset);
  if (latest === null) return "Checking the latest run of " + name + "...";
  if (!latest.ok) return latest.message;
  const { record, running } = latest;
  if (running && (record === null || record.status !== "running")) return "A read of " + name + " is starting.";
  if (record === null) return "No run of " + name + " is recorded yet.";
  // A missing end time prints no time rather than a wrong one.
  const ended = record.endedAt === null ? "" : " " + at(record.endedAt);
  switch (record.status) {
    case "running":
      return running
        ? "Gathering from " + name + ": started " + at(record.startedAt) + "."
        : "The latest run's record says it is running, started " + at(record.startedAt) + ", but no read of " + name + " is going.";
    case "succeeded":
      return "Latest run finished" + ended + ".";
    case "failed":
      return "Latest run failed" + ended + ": " + record.failureReason;
    case "timed_out":
      return "Latest run timed out" + ended + ": " + record.failureReason;
    case "capped":
      return "Latest run ended" + ended + ". " + cappedSentence(name, record.cappedDates ?? [], now, offset) + ".";
  }
}

function count(n: number, what: string): string {
  return n + " " + what + (n === 1 ? " note" : " notes");
}

/** The note counts the record holds; a running record has none yet. */
export function runCountsLine(record: RunRecord): string {
  if (record.status === "running") return "Notes are counted when the run ends.";
  // A zero count is never printed as a number.
  const parts: string[] = [];
  if (record.notesValid > 0) parts.push(count(record.notesValid, "valid"));
  if (record.notesInvalid > 0) parts.push(count(record.notesInvalid, "invalid"));
  return "Counted when the run ended: " + (parts.length > 0 ? parts.join(", ") : "no notes") + ".";
}

export interface NoteRow {
  file: string;
  label: string;
}

export interface NotesSection {
  folderLine: string | null;
  rows: NoteRow[];
  /** Invalid notes the server counted but did not name (their file names fail the note-name rule). */
  unnamedLine: string | null;
  message: string | null;
}

export interface RequestGate {
  /** Marks a new request as sent and returns its token. */
  next(): number;
  /** True when no request was sent after the one holding this token. */
  isLatest(token: number): boolean;
}

/** Drops answers that arrive out of order: only the most recent request's answer is applied. */
export function latestRequestGate(): RequestGate {
  let sent = 0;
  return {
    next: () => ++sent,
    isLatest: (token) => token === sent,
  };
}

export interface SetupState {
  status: SetupStatus | null;
  error: string | null;
}

/** The screen's setup state after the newest setup.status answer; a failed check asserts no folder. */
export function setupStateAfter(answer: { ok: true; status: SetupStatus } | { ok: false; error: string }): SetupState {
  return answer.ok ? { status: answer.status, error: null } : { status: null, error: answer.error };
}

/** True when a listing's folder is the run folder of this run id: its last path segment equals the id. */
export function listIsForRun(folder: string, runId: string): boolean {
  return folder.split(/[\\/]/).at(-1) === runId;
}

const MISMATCH = "The run folder no longer matches this run's record, so its notes are not listed.";

const NOTHING: NotesSection = { folderLine: null, rows: [], unnamedLine: null, message: null };

/**
 * An ended run's folder and notes. The list is shown only when its valid and invalid counts
 * equal the record's: a count and the list beside it are two derivations of one fact.
 */
export function notesSection(name: string, record: RunRecord | null, list: NotesList | null): NotesSection {
  if (record === null || record.status === "running") return NOTHING;
  if (list === null) return { ...NOTHING, message: "Loading this run's notes..." };
  if (!list.ok) {
    switch (list.reason) {
      case "source-off":
        return { ...NOTHING, message: name + " is switched off on the Zaki screen, so this run's notes are not listed." };
      case "connectors-unreadable":
        return { ...NOTHING, message: CONNECTORS_UNREADABLE };
      case "not-found":
        return { ...NOTHING, message: "This run's folder was not found, so its notes are not listed." };
      case "outside-run-folder":
        return { ...NOTHING, message: "This run's folder is not where Zaki puts run folders, so its notes are not listed." };
      case "settings-invalid":
        return { ...NOTHING, message: list.message };
    }
  }
  // A listing of another run (a late answer) is refused before anything of it is shown.
  if (!listIsForRun(list.folder, record.runId)) return { ...NOTHING, message: MISMATCH };
  const folderLine = "Run folder: " + list.folder;
  const valid = list.notes.filter((note) => note.valid).length;
  const invalid = list.notes.length - valid + list.unnamed;
  if (valid !== record.notesValid || invalid !== record.notesInvalid) {
    return { ...NOTHING, folderLine, message: MISMATCH };
  }
  const rows = list.notes.map((note) => ({
    file: note.file,
    label: note.valid ? note.file : note.file + " (invalid: " + note.reason + ")",
  }));
  const unnamedLine =
    list.unnamed === 0
      ? null
      : list.unnamed === 1
        ? "1 more invalid note has a file name Zaki does not open, so it is not listed by name."
        : list.unnamed + " more invalid notes have file names Zaki does not open, so they are not listed by name.";
  return { folderLine, rows, unnamedLine, message: null };
}

export interface GatherButton {
  label: string;
  disabled: boolean;
  /** Shown beside the button when it is disabled for a reason the user can act on. */
  note: string | null;
}

/**
 * Read now (UI-2's name for Gather now) is offered only when setup.status says the folder is set up, no gather is running
 * on the server and no start is pending. A refused or failed setup status explains itself in
 * the setup section, so the button adds no note then.
 */
export function gatherButton(running: boolean, pending: boolean, setup: SetupStatus | null): GatherButton {
  if (running || pending) return { label: "Reading...", disabled: true, note: null };
  if (setup === null || setup.state !== "ok") return { label: "Read now", disabled: true, note: null };
  if (!setup.setUp) return { label: "Read now", disabled: true, note: "Set up the Zaki folder first." };
  return { label: "Read now", disabled: false, note: null };
}

/** What a Gather now press adds to the panel; a new run speaks through the status line. */
export function startResultLine(name: string, result: StartGather): string | null {
  if (!result.ok) return startRefusalLine(result.message);
  return result.alreadyRunning ? "A read of " + name + " was already running, so no new one was started." : null;
}

export type NoteView = { kind: "note"; markdown: string; notice: string | null } | { kind: "message"; text: string };

/** One note as the screen shows it, or the plain sentence for why it was not opened. */
export function noteView(result: NotesRead): NoteView {
  if (result.ok) {
    return { kind: "note", markdown: noteMarkdown(result.text), notice: result.truncated ? "Only the first part of this note is shown." : null };
  }
  switch (result.reason) {
    case "invalid-name":
      return { kind: "message", text: "Zaki does not open a note with this file name." };
    case "outside-run-folder":
      return { kind: "message", text: "This note is not inside its run's folder, so Zaki did not open it." };
    case "not-found":
      return { kind: "message", text: "This note is no longer in the run's folder." };
    case "not-a-file":
      return { kind: "message", text: "This entry is not a file, so Zaki did not open it." };
    case "source-off":
      return { kind: "message", text: "This source is switched off on the Zaki screen, so Zaki did not open the note." };
    case "connectors-unreadable":
      return { kind: "message", text: CONNECTORS_UNREADABLE };
    case "settings-invalid":
      return { kind: "message", text: result.message };
  }
}

// BT-5c/T-0156 (UI-20, UI-19, UI-18, GTH-10): the items Zaki read in a tool's latest run, listed by title.

/**
 * One note's read, as the items list keeps it: its title (null when it has none, so the list says "Item n") and its
 * quoted text, worked out once when the read lands (itemParts), or that it could not be used. The note itself is not kept.
 */
export type ItemRead = { ok: true; title: string | null; text: string; truncated: boolean } | { ok: false };

/** What the items list has so far: the notes list answer (or why it could not be had) and each note read. */
export interface ItemsState {
  list: NotesList | null;
  listError: string | null;
  reads: ReadonlyMap<string, ItemRead>;
}

export interface ItemLine {
  title: string;
  text: string;
  notice: string | null;
}

export interface ItemsModel {
  heading: string | null;
  items: ItemLine[];
  unusable: string | null;
  message: string | null;
}

export interface ItemCalls<S extends string> {
  list: (request: { source: S; runId: string }) => Promise<NotesList>;
  read: (request: { source: S; runId: string; fileName: string }) => Promise<NotesRead>;
}

/** The longest item title shown, in characters. */
export const ITEM_TITLE_MAX = 120;

/** Control characters (C0 and C1) and the characters that reorder text on screen (direction embeddings, overrides, isolates). */
const UNSHOWN = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;
/** The same, keeping tabs and line breaks, for an item's text. */
const UNSHOWN_IN_TEXT = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

/**
 * The lines of a note's quoted block: the first fence of four or more tildes after the frontmatter, up to a line of
 * at least as many tildes (or the end, when the note was cut). Null when there is no frontmatter or no block, so a
 * frontmatter line is never read as the item's text.
 */
function quotedLines(noteText: string): string[] | null {
  const lines = noteText.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0] !== "---") return null;
  const close = lines.indexOf("---", 1);
  if (close === -1) return null;
  for (let i = close + 1; i < lines.length; i++) {
    const open = /^(~{4,})[^~]*$/.exec(lines[i]);
    if (open === null) continue;
    const end = lines.findIndex((line, j) => j > i && new RegExp("^~{" + open[1].length + ",}\\s*$").test(line));
    return lines.slice(i + 1, end === -1 ? lines.length : end);
  }
  return null;
}

/**
 * A note's title and text from one parse: the title is the first non-empty line of its quoted block, cleaned and
 * cut (null when there is none); the text is the quoted block verbatim but for control characters ("" when none).
 */
export function itemParts(noteText: string): { title: string | null; text: string } {
  const lines = quotedLines(noteText) ?? [];
  let title: string | null = null;
  for (const line of lines) {
    const clean = line.replace(UNSHOWN, " ").replace(/\s+/g, " ").trim();
    if (clean === "") continue;
    const chars = Array.from(clean);
    title = chars.length > ITEM_TITLE_MAX ? chars.slice(0, ITEM_TITLE_MAX - 1).join("") + "…" : clean;
    break;
  }
  return { title, text: lines.join("\n").replace(UNSHOWN_IN_TEXT, "") };
}

/** UI-20: an item's title, the first non-empty line of its quoted block, cleaned and cut; else "Item n". */
export function itemTitle(noteText: string, n: number): string {
  return itemParts(noteText).title ?? "Item " + n;
}

/** GTH-10, UI-18: an item's quoted text as plain text, verbatim but for control characters; empty when it has none. */
export function itemText(noteText: string): string {
  return itemParts(noteText).text;
}

/** The notes of a run whose list is this run's and whose counts equal the record's: its valid named notes, at most 60. */
export function itemsToRead(record: RunRecord, list: NotesList): string[] {
  if (!listMatches(record, list)) return [];
  return list.notes.filter((note) => note.valid).slice(0, GATHER_ITEM_CAP).map((note) => note.file);
}

/** GTH-10: the list is this run's (its folder is the run's) and its valid and invalid counts equal the record's. */
function listMatches(record: RunRecord, list: NotesList): list is Extract<NotesList, { ok: true }> {
  if (!list.ok || !listIsForRun(list.folder, record.runId)) return false;
  const valid = list.notes.filter((note) => note.valid).length;
  return valid === record.notesValid && list.notes.length - valid + list.unnamed === record.notesInvalid;
}

const NO_ITEMS: ItemsModel = { heading: null, items: [], unusable: null, message: null };

/**
 * What a tool's row shows of the items Zaki read in its latest run. A list of another run, or whose counts differ
 * from the record, shows one sentence and nothing else. Invalid and unnamed notes, notes that could not be read
 * and any past the cap become one line. Server text passes through `scrub` (the page's path scrub, UI-19).
 */
export function itemsModel(name: string, record: RunRecord | null, state: ItemsState, scrub: (text: string) => string): ItemsModel {
  if (record === null || record.status === "running") return NO_ITEMS;
  const notListed = (why: string) => ({ ...NO_ITEMS, message: why });
  if (state.listError !== null) return notListed(scrub(state.listError));
  const list = state.list;
  if (list === null) return notListed("Reading the list of what Zaki read in " + name + "...");
  if (!list.ok) {
    switch (list.reason) {
      case "source-off":
        return notListed(name + " is switched off, so what Zaki read in it is not listed.");
      case "connectors-unreadable":
        return notListed(CONNECTORS_UNREADABLE);
      case "not-found":
        return notListed("Zaki's record of that read was not found, so what it read is not listed.");
      case "outside-run-folder":
        return notListed("Zaki's record of that read is not where Zaki keeps them, so what it read is not listed.");
      case "settings-invalid":
        return notListed(scrub(list.message));
    }
  }
  if (!listMatches(record, list)) return notListed("What Zaki read in " + name + " has changed since that read, so it is not listed.");
  const files = itemsToRead(record, list);
  const items: ItemLine[] = [];
  let failed = 0;
  files.forEach((file, i) => {
    const read = state.reads.get(file);
    if (read === undefined) return;
    if (!read.ok) {
      failed++;
      return;
    }
    items.push({ title: read.title ?? "Item " + (i + 1), text: read.text, notice: read.truncated ? "Only the first part of this item is shown." : null });
  });
  const done = files.every((file) => state.reads.has(file));
  const unusable = list.notes.length + list.unnamed - files.length + failed;
  const readWords = items.length === 0 ? "Zaki read nothing it could use in " + name + "." : "Zaki read " + plural(items.length, "item") + " in " + name + ":";
  return {
    heading: done ? readWords : "Reading " + state.reads.size + " of " + plural(files.length, "item") + " in " + name + "...",
    items,
    unusable: unusable > 0 ? plural(unusable, "item") + " could not be used." : null,
    message: null,
  };
}

/**
 * Lists a run's notes with this tool's source and the run's id, then reads each note itemsToRead names, one after
 * another, handing each step to `land`. Once `current` says the answer is no longer wanted (the row closed, the
 * run changed, the page left), nothing more is sent and nothing more lands.
 */
export async function loadItems<S extends string>(
  calls: ItemCalls<S>,
  source: S,
  record: RunRecord,
  current: () => boolean,
  land: (state: ItemsState) => void,
): Promise<void> {
  const runId = record.runId;
  let list: NotesList;
  try {
    list = await calls.list({ source, runId });
  } catch (error) {
    if (current()) land({ list: null, listError: UNREACHABLE_LINE, reads: new Map() });
    return;
  }
  if (!current()) return;
  const reads = new Map<string, ItemRead>();
  land({ list, listError: null, reads: new Map(reads) });
  for (const fileName of itemsToRead(record, list)) {
    if (!current()) return;
    let read: ItemRead;
    try {
      const answer = await calls.read({ source, runId, fileName });
      read = answer.ok ? { ok: true, ...itemParts(answer.text), truncated: answer.truncated } : { ok: false };
    } catch {
      read = { ok: false };
    }
    if (!current()) return;
    reads.set(fileName, read);
    land({ list, listError: null, reads: new Map(reads) });
  }
}
