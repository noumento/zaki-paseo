// The triage rules file's one writer (BT-3/T-0089: TSK-7). When he rejects a task as not his, not
// actionable or for another reason, the plugin appends one line built from a fixed template; it never
// creates the file (setup writes it from its template, and once he edits it, it is his), and it
// rewrites it only to remove the one line a rejection wrote when he undoes that rejection (BT-5c/T-0133:
// UI-7). The file is opened only after it is found to be one plain file, with no other name, directly
// in know-how/ of the Zaki folder by real path; the opened file is checked again, and before a write the
// path is checked again and must still lead to the file opened (BT-5d/T-0173).
import { constants, promises as fsp } from "node:fs";
import path from "node:path";
import type { Task } from "../../shared/tasks";
import type { RULE_REASONS } from "../../shared/tasks-rpc";
import { errorCode } from "../gather/notes";
import { isFullPath, isNamedInside, nodeWriteCheckFs, type WriteCheckFs } from "../permission-checks";
import { nodeStoreFs, type StoreFs, writeWhole } from "../runs-store";
import { TRIAGE_RULES_PATH } from "../templates/triage-rules";

export type RuleReason = (typeof RULE_REASONS)[number];

/**
 * The file operations the append and the removal use: the containment check, the identity of the file at
 * a path (lstat, never following the last part), the open, and the removal's whole-file write. Tests
 * replace `open` to stand in for a change between check and open, and `fs` to fault one write.
 */
export interface RulesFileDeps {
  check: WriteCheckFs;
  identity: (file: string) => Promise<{ dev: bigint; ino: bigint }>;
  open: (file: string, flags: number) => Promise<fsp.FileHandle>;
  fs: StoreFs;
}
export const nodeRulesFileDeps: RulesFileDeps = {
  check: nodeWriteCheckFs,
  identity: (file) => fsp.lstat(file, { bigint: true }),
  open: (file, flags) => fsp.open(file, flags),
  fs: nodeStoreFs,
};

export type RuleAppend = { ok: true } | { ok: false; reason: "rules-file-unusable" } | { ok: false; reason: "unwritable"; code: string };

const REASON_LABELS: Record<RuleReason, string> = { not_mine: "not mine", not_actionable: "not actionable", other: "other" };

/**
 * Line breaks and control characters of every kind (C0, DEL, C1 including NEL, the Unicode line and
 * paragraph separators) and the bidi controls that reorder how a line reads: each run becomes one space.
 */
export const NOT_ONE_LINE = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]+/gu;

/**
 * One value of a rule line: one line, trimmed, and with every double quote turned into a single quote,
 * so a value inside the line's double quotes can never close them early.
 */
export function ruleValue(text: string): string {
  return text.replace(NOT_ONE_LINE, " ").trim().replace(/"/g, "'");
}

/**
 * The rule line for a rejection, without its "- " prefix: the date (UTC), the reason, the task's title,
 * the first source's author ("unknown" when it has none) and source id, and his note in quotes. A meeting's task
 * with no source (TSK-16) gives its calendar's connector as the source id.
 */
export function formatRuleLine(task: Task, reason: RuleReason, note: string | null, now: Date): string {
  const first = task.sources.at(0);
  const author = first === undefined || first.author === null ? "" : ruleValue(first.author);
  const cleanNote = note === null ? "" : ruleValue(note);
  // A task note path is sources/{source id}/{run id}/{note}; the task schema admits no other shape.
  const source = ruleValue((first === undefined ? task.meeting?.connector : first.note.split("/")[1]) ?? "");
  return [
    ruleValue(now.toISOString().slice(0, 10)),
    REASON_LABELS[reason],
    `task "${ruleValue(task.title)}"`,
    author === "" ? "from unknown" : `from "${author}"`,
    `source ${source === "" ? "unknown" : source}`,
    cleanNote === "" ? "no note" : `note "${cleanNote}"`,
  ].join(" — ");
}

// Read and append, never create or truncate, never follow a link in the last part, never wait on a
// pipe. O_NOFOLLOW and O_NONBLOCK do not exist on Windows.
export const APPEND_FLAGS = constants.O_RDWR | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

// Read only, never create, never follow a link in the last part, never wait on a pipe (as the append).
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** Codes that mean the file is not one plain file we may append to (gone, a link, a folder, a pipe). */
export const UNUSABLE_CODES = new Set(["ENOENT", "ENOTDIR", "ELOOP", "EISDIR", "ENXIO"]);

const unusable: RuleAppend = { ok: false, reason: "rules-file-unusable" };

/**
 * The one containment check of a file the plugin appends to in the Zaki folder (the rules file's append
 * and removal; the corrections file's append, BT-5c/T-0136): the real path of `relPath` under the Zaki
 * folder when it is one plain file with no other name and no link anywhere on the way, else null. A failed
 * lookup throws its error to the caller.
 */
export async function checkedKnowHowFile(root: string, relPath: string, deps: Pick<RulesFileDeps, "check">): Promise<string | null> {
  const parts = relPath.split("/");
  // path.join turns a leading "//" into "/" on macOS and Linux, so the folder's own text is checked first.
  if (!isFullPath(root) || !isNamedInside(root, [root])) return null;
  const realRoot = await deps.check.realpath(root);
  const real = await deps.check.realpath(path.join(root, ...parts));
  // No link anywhere between the Zaki folder and the file, and the file under exactly its own name.
  const expected = path.join(realRoot, ...parts);
  if (real !== expected) return null;
  const checked = await deps.check.lstat(expected);
  if (!checked.isFile() || checked.nlink !== 1) return null;
  return expected;
}

/**
 * Whether the rules file at `file` passes the containment check again and is the very file `opened` was
 * taken from (BT-5d/T-0173). O_NOFOLLOW guards only the last part of the path, and Windows has none: a
 * folder on the way swapped for a link between the check and the open, or before a write by path, would
 * reach a file elsewhere. A failed lookup throws its error to the caller.
 */
async function stillTheFileOpened(root: string, file: string, opened: { dev: bigint; ino: bigint }, deps: RulesFileDeps): Promise<boolean> {
  if ((await checkedKnowHowFile(root, TRIAGE_RULES_PATH, deps)) !== file) return false;
  const now = await deps.identity(file);
  return now.dev === opened.dev && now.ino === opened.ino;
}

/** Appends "- {rule}" as one line to know-how/triage-rules.md. Never throws: a disk error sends its code. */
export async function appendRuleLine(root: string, rule: string, deps: RulesFileDeps = nodeRulesFileDeps): Promise<RuleAppend> {
  try {
    const expected = await checkedKnowHowFile(root, TRIAGE_RULES_PATH, deps);
    if (expected === null) return unusable;
    const handle = await deps.open(expected, APPEND_FLAGS);
    try {
      // The file opened must still be one plain file with no other name, and the file now at the path.
      const opened = await handle.stat({ bigint: true });
      if (!opened.isFile() || opened.nlink !== 1n) return unusable;
      if (!(await stillTheFileOpened(root, expected, opened, deps))) return unusable;
      let separator = "";
      if (opened.size > 0n) {
        const last = Buffer.alloc(1);
        await handle.read(last, 0, 1, Number(opened.size - 1n));
        if (last[0] !== 0x0a) separator = "\n";
      }
      await handle.appendFile(`${separator}- ${rule}\n`, "utf8");
    } finally {
      await handle.close();
    }
    return { ok: true };
  } catch (error) {
    if (UNUSABLE_CODES.has((error as NodeJS.ErrnoException | null)?.code ?? "")) return unusable;
    return { ok: false, reason: "unwritable", code: errorCode(error) };
  }
}

/**
 * The text without the one line that reads exactly `line` (a trailing carriage return allowed), cut out
 * with its own line break; every other character kept. Null unless exactly one line matches. Plain
 * string equality: the line is data, never a pattern.
 */
export function withoutLine(text: string, line: string): string | null {
  let found: { start: number; end: number } | null = null;
  let start = 0;
  while (start < text.length) {
    const lineBreak = text.indexOf("\n", start);
    const end = lineBreak < 0 ? text.length : lineBreak + 1;
    const content = text.slice(start, lineBreak < 0 ? text.length : lineBreak);
    if ((content.endsWith("\r") ? content.slice(0, -1) : content) === line) {
      if (found !== null) return null;
      found = { start, end };
    }
    start = end;
  }
  return found === null ? null : text.slice(0, found.start) + text.slice(found.end);
}

/** A rules file larger than this is never rewritten: the line stays. */
export const MAX_RULES_FILE_BYTES = 1024 * 1024;

/**
 * UI-7: removes the line "- {rule}" from know-how/triage-rules.md when it is there exactly once, by a
 * whole-file write (a temporary file, then a rename). True only when it removed the line. Never throws.
 */
export async function removeRuleLine(root: string, rule: string, deps: RulesFileDeps = nodeRulesFileDeps): Promise<boolean> {
  // The record is one line by construction; anything else is never matched.
  if (rule === "" || /[\r\n]/.test(rule)) return false;
  try {
    const file = await checkedKnowHowFile(root, TRIAGE_RULES_PATH, deps);
    if (file === null) return false;
    const handle = await deps.open(file, READ_FLAGS);
    let bytes: Buffer;
    let opened: { dev: bigint; ino: bigint };
    try {
      // The file opened must still be one plain file with no other name.
      const stats = await handle.stat({ bigint: true });
      if (!stats.isFile() || stats.nlink !== 1n) return false;
      opened = stats;
      bytes = Buffer.alloc(MAX_RULES_FILE_BYTES + 1);
      let filled = 0;
      while (filled < bytes.length) {
        const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, filled);
        if (bytesRead === 0) break;
        filled += bytesRead;
      }
      if (filled > MAX_RULES_FILE_BYTES) return false;
      bytes = bytes.subarray(0, filled);
    } finally {
      await handle.close();
    }
    // Only text that is valid UTF-8 is rewritten, so the text written back is his bytes exactly; a byte
    // order mark is kept as text.
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      return false;
    }
    const next = withoutLine(text, `- ${rule}`);
    if (next === null) return false;
    // The write goes by path: just before it, the file there must still be the file opened and read.
    if (!(await stillTheFileOpened(root, file, opened, deps))) return false;
    await writeWhole({ zakiFolder: root, now: () => new Date(), fs: deps.fs }, file, next);
    return true;
  } catch {
    return false;
  }
}
