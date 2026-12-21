// Raw-note reading for a gather run (BT-1/T-0011: GTH-3, GTH-4, WIN-4).
// The counts come from the run folder alone: nothing the session says is counted.
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { countNoteKinds, isValidNoteFileName, RAW_NOTE_FIELDS, type NoteKindCounts } from "../../shared/gather";

/** A note larger than this is not read and counts as invalid. */
export const MAX_NOTE_BYTES = 1024 * 1024;

export type ParsedNote =
  | { ok: true; fields: Record<string, string> }
  | { ok: false; reason: string };

export interface NoteEntry {
  file: string;
  valid: boolean;
  reason?: string;
}

export interface NoteCount {
  valid: number;
  invalid: number;
  notes: NoteEntry[];
  /** The valid notes counted by kind (GTH-20), from the same read that checked each note. */
  kinds: NoteKindCounts;
}

/** A frontmatter `key: value` line: the key, then the value after the colon and spaces or tabs (shared with redact.ts). */
export const RAW_NOTE_LINE = /^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]+(.*))?$/;

/** Reads a raw note's frontmatter: flat `key: value` lines between two `---` lines. */
export function parseRawNote(text: string): ParsedNote {
  const split = splitRawNote(text);
  if (!split.ok) return split;
  const { lines, close } = split;
  const fields = new Map<string, string>();
  for (let i = 1; i < close; i++) {
    const line = lines[i];
    if (line.trim() === "" || line.startsWith("#")) continue;
    const match = RAW_NOTE_LINE.exec(line);
    if (match === null) return { ok: false, reason: `frontmatter line ${i + 1} does not parse` };
    const key = match[1];
    if (fields.has(key)) return { ok: false, reason: `frontmatter key ${key} repeats` };
    fields.set(key, unquote((match[2] ?? "").trim()));
  }
  if (!fields.get(RAW_NOTE_FIELDS.sourceId)) return { ok: false, reason: "missing source_id" };
  return { ok: true, fields: Object.fromEntries(fields) };
}

/** A note split the way parseRawNote reads it, with the frontmatter's exact text (from a first line of --- through the next line of --- and its line end); redact.ts finds the frontmatter through this, so the two never disagree. */
export type RawNoteSplit =
  | { ok: true; lines: string[]; close: number; head: string }
  | { ok: false; reason: string };

export function splitRawNote(text: string): RawNoteSplit {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const parts = text.slice(bom.length).split(/(\r?\n)/);
  const lines = parts.filter((_, i) => i % 2 === 0);
  if (lines[0] !== "---") return { ok: false, reason: "no frontmatter" };
  const close = lines.indexOf("---", 1);
  if (close === -1) return { ok: false, reason: "frontmatter not closed" };
  return { ok: true, lines, close, head: bom + parts.slice(0, 2 * close + 2).join("") };
}

function unquote(value: string): string {
  const quoted = /^"(.*)"$|^'(.*)'$/.exec(value);
  if (quoted === null) return value;
  return quoted[1] ?? quoted[2];
}

/** Lists and checks every markdown file in a run folder; null when the folder does not exist. */
export async function countRunNotes(runFolder: string): Promise<NoteCount | null> {
  let names: string[];
  try {
    names = await readdir(runFolder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const notes: NoteEntry[] = [];
  const kinds: (string | undefined)[] = [];
  for (const file of names.filter((name) => name.toLowerCase().endsWith(".md")).sort()) {
    let checked: ParsedNote;
    try {
      checked = await checkNote(path.join(runFolder, file), file);
    } catch (error) {
      // A note that cannot be read (locked, no permission, gone since the listing) is shown
      // invalid; it never aborts the count of the others.
      checked = { ok: false, reason: `unreadable: ${errorCode(error)}` };
    }
    if (checked.ok) kinds.push(checked.fields[RAW_NOTE_FIELDS.kind]);
    notes.push(checked.ok ? { file, valid: true } : { file, valid: false, reason: checked.reason });
  }
  const valid = notes.filter((note) => note.valid).length;
  return { valid, invalid: notes.length - valid, notes, kinds: countNoteKinds(kinds) };
}

/** The error's system code (EACCES, EBUSY, ...), never its message, which names the path. */
export function errorCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : "error";
}

/** A valid note's fields (read and parsed once), or why it is invalid. Never follows a link. */
async function checkNote(fullPath: string, file: string): Promise<ParsedNote> {
  if (!isValidNoteFileName(file)) return { ok: false, reason: "file name not allowed" };
  const stats = await lstat(fullPath);
  if (!stats.isFile()) return { ok: false, reason: "not a regular file" };
  if (stats.size > MAX_NOTE_BYTES) return { ok: false, reason: "larger than 1 MiB" };
  return parseRawNote(await readFile(fullPath, "utf8"));
}
