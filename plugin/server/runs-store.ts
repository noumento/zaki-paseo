// The runs store: state/runs/{run id}.json and the run lines of log.md (BT-1/T-0011: GTH-3, GTH-7).
// Writes only inside the injected Zaki folder; the folder and the clock are injected, never read
// from settings here.
import { constants as fsConstants } from "node:fs";
import * as nodeFs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  agentUsageSchema,
  cappedDatesSchema,
  cappedDatesSentence,
  finishSkippedTitle,
  runIdSchema,
  runRecordSchema,
  sourceIdSchema,
  stripTitleControls,
  type AgentUsage,
  type RunRecord,
} from "../shared/gather";
import { compileRecordSchema } from "../shared/compile-rpc"; import { learningRecordSchema } from "../shared/learning-rpc"; import { episodeIdSchema } from "../shared/episode-id"; // one line: client/failure-lines.test.ts names lines below
import { skippedPageStatusSchema } from "../shared/gather-status";
import { countRunNotes, errorCode, type NoteCount } from "./gather/notes";
import { NOT_CHECKED_REASON, redactRunNotes, redactText } from "./gather/redact";

/** The file operations the store uses; tests replace it to fault one write at a time. */
export interface StoreFs {
  mkdir(dir: string, options: { recursive: true }): Promise<unknown>;
  /** Creates the file; fails when anything (a file or a link) already has its name. */
  writeFile(file: string, data: string): Promise<void>;
  unlink(file: string): Promise<void>;
  realpath(file: string): Promise<string>;
  lstat(file: string): Promise<{ isFile(): boolean; nlink: number }>;
  rename(from: string, to: string): Promise<void>;
  appendFile(file: string, data: string): Promise<void>;
  readFile(file: string): Promise<string>;
  readdir(dir: string): Promise<string[]>;
  /**
   * Opens a file without following a link (where the system offers that) and reports the opened
   * file's own type and link count; reads at most `maxBytes` + 1 bytes, and none unless it is a
   * plain file (T-0053).
   */
  readFileNoFollow(file: string, maxBytes: number): Promise<{ isFile: boolean; nlink: number; bytes: Buffer }>;
}

/** Windows has no O_NOFOLLOW; there, the lstat before the open is what refuses a link. */
const NO_FOLLOW = fsConstants.O_NOFOLLOW ?? 0;

async function readFileNoFollow(file: string, maxBytes: number): Promise<{ isFile: boolean; nlink: number; bytes: Buffer }> {
  const handle = await nodeFs.open(file, fsConstants.O_RDONLY | NO_FOLLOW);
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) return { isFile: false, nlink: stats.nlink, bytes: Buffer.alloc(0) };
    const buffer = Buffer.alloc(maxBytes + 1);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return { isFile: true, nlink: stats.nlink, bytes: buffer.subarray(0, filled) };
  } finally {
    await handle.close();
  }
}

export const nodeStoreFs: StoreFs = {
  mkdir: (dir, options) => nodeFs.mkdir(dir, options),
  writeFile: (file, data) => nodeFs.writeFile(file, data, { encoding: "utf8", flag: "wx" }),
  unlink: (file) => nodeFs.unlink(file),
  realpath: (file) => nodeFs.realpath(file),
  lstat: (file) => nodeFs.lstat(file),
  rename: (from, to) => nodeFs.rename(from, to),
  appendFile: (file, data) => nodeFs.appendFile(file, data, "utf8"),
  readFile: (file) => nodeFs.readFile(file, "utf8"),
  readdir: (dir) => nodeFs.readdir(dir),
  readFileNoFollow,
};

export interface RunsStoreDeps {
  zakiFolder: string;
  now: () => Date;
  fs: StoreFs;
}

/** A failure reason longer than this is cut in the record. */
export const MAX_REASON_CHARS = 2000;
/** A failure reason longer than this is cut in its log.md line. */
export const MAX_LOG_REASON_CHARS = 300;
/** The reason recorded for a run left as running by a previous process. */
export const INTERRUPTED_REASON = "interrupted";

/** The folder a run's notes are written to: sources/{source}/{run id} under the Zaki folder. */
export function runFolderFor(zakiFolder: string, source: string, runId: string): string {
  return path.join(checkedFolder(zakiFolder), "sources", sourceIdSchema.parse(source), runIdSchema.parse(runId));
}

function checkedFolder(zakiFolder: string): string {
  if (!path.isAbsolute(zakiFolder)) throw new Error("the Zaki folder must be an absolute path");
  return zakiFolder;
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** Why the store wrote nothing: its state folder resolves outside the Zaki folder. */
export interface StoreRefusal {
  ok: false;
  reason: string;
}

export const STATE_OUTSIDE_REASON = "state folder outside the Zaki folder";

/** True when `inner` is `outer` or below it (both already resolved through links). */
function isInside(outer: string, inner: string): boolean {
  const relative = path.relative(outer, inner);
  return relative === "" || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
}

/**
 * Resolves state/{level}, or state/ itself when the level is null, checking that state/ and
 * state/{level}/ (as they resolve through links) stay inside the Zaki folder before anything under
 * them is read or written. With `create`, each level is made inside a level already checked.
 * Returns null when the folder does not exist.
 */
export async function openStateDir(
  deps: RunsStoreDeps,
  stateLevel: string | null,
  create: boolean,
): Promise<string | null | StoreRefusal> {
  const root = checkedFolder(deps.zakiFolder);
  if (create) await deps.fs.mkdir(root, { recursive: true });
  let realRoot: string;
  try {
    realRoot = await deps.fs.realpath(root);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  let dir = root;
  for (const level of stateLevel === null ? ["state"] : ["state", stateLevel]) {
    dir = path.join(dir, level);
    if (create) await deps.fs.mkdir(dir, { recursive: true });
    let real: string;
    try {
      real = await deps.fs.realpath(dir);
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    if (!isInside(realRoot, real)) return { ok: false, reason: STATE_OUTSIDE_REASON };
  }
  return dir;
}

function openRunsDir(deps: RunsStoreDeps, create: boolean): Promise<string | null | StoreRefusal> {
  return openStateDir(deps, "runs", create);
}

export function isRefusal(value: unknown): value is StoreRefusal {
  return typeof value === "object" && value !== null && (value as StoreRefusal).ok === false;
}

function recordPathIn(runsDir: string, runId: string): string {
  return path.join(runsDir, runId + ".json");
}

/**
 * Writes a file whole inside a checked folder: any leftover temporary file is removed by name (a
 * planted link is removed, never followed), a new one is created exclusively, then renamed over
 * the file (a rename replaces a planted link rather than writing through it); see renameInto (T-0200).
 */
export async function writeWhole(deps: RunsStoreDeps, file: string, text: string, wait: Wait = pause): Promise<void> {
  const temporary = file + ".tmp";
  try {
    await deps.fs.unlink(temporary);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  await writeTemporary(deps.fs, temporary, text);
  await renameInto(deps.fs, temporary, file, wait);
}

async function writeRecord(deps: RunsStoreDeps, runsDir: string, record: RunRecord): Promise<void> {
  const file = recordPathIn(runsDir, record.runId);
  await writeWhole(deps, file, JSON.stringify(runRecordSchema.parse(record), null, 2) + "\n");
}

async function readRunIn(deps: RunsStoreDeps, runsDir: string | null, runId: string): Promise<RunRecord | null> {
  runIdSchema.parse(runId); // the only run id that reaches a path here; records are parsed before writing
  if (runsDir === null) return null;
  let text: string;
  try {
    text = await deps.fs.readFile(recordPathIn(runsDir, runId));
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const record = runRecordSchema.parse(JSON.parse(text));
  if (record.runId !== runId) throw new Error(`record ${runId}.json names another run`);
  return record;
}

export type StoreResult = { ok: true; record: RunRecord } | StoreRefusal;

export interface StartRunInput {
  runId: string;
  source: string;
  model: string;
  /** The gather window the plugin chose (T-0051, SCH-9). */
  window?: { start: string; end: string };
}

/** Records a run as running before its session starts. */
export async function startRun(deps: RunsStoreDeps, input: StartRunInput): Promise<StoreResult> {
  const record = runRecordSchema.parse({
    runId: input.runId,
    source: input.source,
    status: "running",
    failureReason: null,
    startedAt: deps.now().toISOString(),
    endedAt: null,
    notesValid: 0,
    notesInvalid: 0,
    model: input.model,
    usage: null,
    ...(input.window === undefined ? {} : { window: input.window }),
  });
  const runsDir = await openRunsDir(deps, true);
  if (isRefusal(runsDir)) return runsDir;
  if (runsDir === null) throw new Error("state/runs could not be created");
  const existing = await readRunIn(deps, runsDir, record.runId);
  if (existing !== null) {
    const same =
      existing.status === "running" && existing.source === record.source && existing.model === record.model;
    if (!same) throw new Error(`run ${record.runId} already has a record`);
    return { ok: true, record: existing };
  }
  await writeRecord(deps, runsDir, record);
  return { ok: true, record };
}

export interface FinishRunInput {
  runId: string;
  status: "succeeded" | "failed" | "timed_out" | "capped";
  failureReason: string | null;
  usage: AgentUsage | null;
  /** The capped dates the runner worked out from the window (GTH-12); given only with capped. */
  cappedDates?: string[];
  /** The pages the status file says were skipped, titles as the session wrote them (GTH-14). */
  skippedPages?: { title: string; reason: string }[];
  /** Secrets the caller replaced before it wrote the notes (the page snapshot, T-0102), added to the pass's count. */
  secretsRemovedBefore?: number;
}

const finishInputSchema = z.object({
  runId: runIdSchema,
  status: z.enum(["succeeded", "failed", "timed_out", "capped"]),
  failureReason: z.string().nullable(),
  usage: agentUsageSchema.nullable(),
  cappedDates: cappedDatesSchema.optional(),
  skippedPages: z.array(skippedPageStatusSchema).optional(),
  secretsRemovedBefore: z.number().int().nonnegative().optional(),
}).refine((ending) => (ending.status === "capped") === (ending.cappedDates !== undefined), "only a capped ending names capped dates");

/** The reason added when log.md is not a plain file the plugin may append to. */
export const LOG_REFUSED_REASON = "log.md not written: not a regular file";

/**
 * Removes secrets from the run folder's notes (GTH-13), counts the notes, records how the run
 * ended and logs it once. Notes are touched only while the record says running, so a note is never
 * edited again once its run has ended.
 */
export async function finishRun(deps: RunsStoreDeps, input: FinishRunInput): Promise<StoreResult> {
  const ending = finishInputSchema.parse(input);
  const runsDir = await openRunsDir(deps, false);
  if (isRefusal(runsDir)) return runsDir;
  const existing = await readRunIn(deps, runsDir, ending.runId);
  if (runsDir === null || existing === null) throw new Error(`no run record for ${ending.runId}`);
  if (existing.status !== "running") {
    await ensureLogLine(deps, existing);
    return { ok: true, record: existing };
  }
  // Secrets go first, so the count, the record and the cursor that reads it see the redacted notes.
  const redaction = await redactRunNotes(deps, existing.source, existing.runId);
  // Whatever the folder holds, the run gets an ending: a folder that is missing or cannot be
  // listed fails a run the caller called succeeded, and never leaves the record running.
  let count: NoteCount | null = null;
  let folderProblem: string | null = null;
  try {
    count = await countRunNotes(runFolderFor(deps.zakiFolder, existing.source, existing.runId));
    if (count === null) folderProblem = "run folder missing";
  } catch (error) {
    folderProblem = `run folder unreadable: ${errorCode(error)}`;
  }
  let status: RunRecord["status"] = ending.status;
  // A capped run keeps its notes like a succeeded one (GTH-12), so every check below fails it too.
  const kept = () => status === "succeeded" || status === "capped";
  // A session-written status message can reach the reason, so it passes the same shapes (T-0053).
  let reason = kept() ? null : redactText(ending.failureReason?.trim() || "no reason given").text;
  if (kept() && folderProblem !== null) {
    status = "failed";
    reason = folderProblem;
  } else if (kept() && count !== null && count.invalid > 0) {
    status = "failed";
    reason = `invalid notes: ${count.invalid}`;
  }
  // A note that could not be checked may still hold a secret: the run is never counted clean.
  const unchecked =
    redaction.folderProblem !== null
      ? `${NOT_CHECKED_REASON}: ${redaction.folderProblem}`
      : redaction.unchecked > 0
        ? `${NOT_CHECKED_REASON}: ${redaction.unchecked}`
        : null;
  if (unchecked !== null) {
    if (kept()) status = "failed";
    reason = reason === null ? unchecked : `${reason}; ${unchecked}`;
  }
  // A log.md the plugin may not append to fails the run (it would go unlogged), and says why.
  if (!(await logIsWritable(deps))) {
    if (kept()) status = "failed";
    reason = reason === null ? LOG_REFUSED_REASON : `${reason}; ${LOG_REFUSED_REASON}`;
  }
  // A title is outsider text: control characters go first so none can split a secret from its label,
  // then the secret shapes, then spaces and length (GTH-14).
  const skippedPages = (ending.skippedPages ?? []).map((page) => ({
    title: finishSkippedTitle(redactText(stripTitleControls(page.title)).text),
    reason: page.reason,
  }));
  const record = runRecordSchema.parse({
    ...existing,
    status,
    failureReason: reason === null ? null : reason.slice(0, MAX_REASON_CHARS),
    endedAt: deps.now().toISOString(),
    notesValid: count?.valid ?? 0,
    notesInvalid: count?.invalid ?? 0,
    usage: ending.usage,
    secretsRemoved: redaction.removed + (ending.secretsRemovedBefore ?? 0),
    ...(status === "capped" ? { cappedDates: ending.cappedDates } : {}),
    ...(skippedPages.length > 0 ? { skippedPages } : {}),
    ...(count !== null ? { kindCounts: count.kinds } : {}),
  });
  await writeRecord(deps, runsDir, record);
  await ensureLogLine(deps, record);
  return { ok: true, record };
}


function logPathFor(deps: RunsStoreDeps): string {
  return path.join(checkedFolder(deps.zakiFolder), "log.md");
}

/** log.md may be appended to when it is missing or one plain file (no link, no second name). */
export async function logIsWritable(deps: RunsStoreDeps): Promise<boolean> {
  try {
    const stats = await deps.fs.lstat(logPathFor(deps));
    return stats.isFile() && stats.nlink === 1;
  } catch (error) {
    if (isMissing(error)) return true;
    throw error;
  }
}

/** Appends the run's log.md line unless a line for the run is already there. Never rewrites. */
async function ensureLogLine(deps: RunsStoreDeps, record: RunRecord): Promise<void> {
  let text = `${record.source} ${record.status} ${record.endedAt} notes ${record.notesValid} valid, ${record.notesInvalid} invalid`;
  if (record.failureReason !== null) text += ": " + oneLine(record.failureReason, MAX_LOG_REASON_CHARS);
  if (record.cappedDates !== undefined) text += ": " + oneLine(cappedDatesSentence(record.source, record.cappedDates), MAX_LOG_REASON_CHARS);
  await appendRunLogLine(deps, record.runId, text);
}

/**
 * Appends "- {run id} {text}" to log.md unless a line for the run is already there, and only while
 * log.md is missing or one plain file. Never rewrites. The text must already be one line.
 */
export async function appendRunLogLine(deps: RunsStoreDeps, runId: string, text: string): Promise<void> {
  if (!(await logIsWritable(deps))) return;
  const file = logPathFor(deps);
  let content = "";
  try {
    content = await deps.fs.readFile(file);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const marker = `- ${runIdSchema.parse(runId)} `;
  // A CRLF line keeps its trailing CR after this split, which a prefix match does not see.
  if (content.split("\n").some((existing) => existing.startsWith(marker))) return;
  const line = marker + text;
  const separator = content === "" || content.endsWith("\n") ? "" : "\n";
  await deps.fs.appendFile(file, separator + line + "\n");
}

/** Reads one run record; null when there is none. Raises when state/ resolves outside the folder. */
export async function readRun(deps: RunsStoreDeps, runId: string): Promise<RunRecord | null> {
  const runsDir = await openRunsDir(deps, false);
  if (isRefusal(runsDir)) throw new Error(runsDir.reason);
  return readRunIn(deps, runsDir, runId);
}

export interface RunList {
  records: RunRecord[];
  /** File names under state/runs that are not a readable run record. */
  problems: string[];
}

/** Every run record, oldest first. Raises when state/ resolves outside the folder. */
export async function listRuns(deps: RunsStoreDeps): Promise<RunList> {
  const runsDir = await openRunsDir(deps, false);
  if (isRefusal(runsDir)) throw new Error(runsDir.reason);
  return listRunsIn(deps, runsDir);
}

/**
 * Whether state/runs/{run id}.json is a compile record (T-0057), a learning record (BT-5g/T-0206) or a dry-run record
 * (BT-5h/T-0242) naming that run: a positive match of each kind's own format, never "anything the gather format refuses".
 */
async function isOtherJobRecord(deps: RunsStoreDeps, runsDir: string, runId: string): Promise<boolean> {
  try {
    const value: unknown = JSON.parse(await deps.fs.readFile(recordPathIn(runsDir, runId)));
    return [compileRecordSchema, learningRecordSchema, dryRunRecordSchema].some((schema) => {
      const parsed = schema.safeParse(value);
      return parsed.success && parsed.data.runId === runId;
    });
  } catch {
    return false;
  }
}

/** A file that is not a readable record is reported, not skipped; a compile or learning record is left out. */
async function listRunsIn(deps: RunsStoreDeps, runsDir: string | null): Promise<RunList> {
  if (runsDir === null) return { records: [], problems: [] };
  const names = await deps.fs.readdir(runsDir);
  const records: RunRecord[] = [];
  const problems: string[] = [];
  for (const name of [...names].sort()) {
    if (name.endsWith(".json.tmp")) continue;
    const runId = name.endsWith(".json") ? name.slice(0, -".json".length) : "";
    const valid = runIdSchema.safeParse(runId).success;
    try {
      const record = valid ? await readRunIn(deps, runsDir, runId) : null;
      if (record === null) problems.push(name);
      else records.push(record);
    } catch {
      if (!(await isOtherJobRecord(deps, runsDir, runId))) problems.push(name);
    }
  }
  return { records, problems };
}

export type InterruptedRuns =
  | {
      ok: true;
      interrupted: string[];
      /** Files that are not a readable record, and runs that could not be finished, with why. */
      problems: string[];
    }
  | StoreRefusal;

/**
 * Marks every run left as running as failed: interrupted. Call it only before this process
 * starts its first run: it cannot tell a run of a previous process from a live one.
 */
export async function markInterruptedRuns(deps: RunsStoreDeps): Promise<InterruptedRuns> {
  const runsDir = await openRunsDir(deps, false);
  if (isRefusal(runsDir)) return runsDir;
  const { records, problems } = await listRunsIn(deps, runsDir);
  const interrupted: string[] = [];
  for (const record of records) {
    if (record.status !== "running") continue;
    try {
      const result = await finishRun(deps, {
        runId: record.runId,
        status: "failed",
        failureReason: INTERRUPTED_REASON,
        usage: null,
      });
      if (result.ok) interrupted.push(record.runId);
      else problems.push(`${record.runId}: ${result.reason}`);
    } catch (error) {
      problems.push(`${record.runId}: ${oneLine(String((error as Error).message), MAX_LOG_REASON_CHARS)}`);
    }
  }
  return { ok: true, interrupted, problems };
}

/** One line of text, safe to append to log.md: no line breaks or control characters. */
export function oneLine(text: string, max: number): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, max);
}

/**
 * The codes a rename gets on Windows while another handle holds the file open (a reader, a virus scanner):
 * each clears when that handle closes (T-0200). On macOS and Linux they mean a lasting refusal, and the
 * retries only delay the same answer.
 */
export const RENAME_RETRY_CODES: ReadonlySet<string> = new Set(["EPERM", "EACCES", "EBUSY"]);
/** The waits between rename attempts: at most 5 retries and 775 ms of waiting in all (T-0200). */
export const RENAME_RETRY_WAITS_MS: readonly number[] = [25, 50, 100, 200, 400];

export type Wait = (ms: number) => Promise<void>;

const pause: Wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Removes a file, ignoring a failure: the caller reports the write's own error. */
async function removeQuietly(fs: StoreFs, file: string): Promise<void> {
  try {
    await fs.unlink(file);
  } catch {
    // The next writeWhole of this file removes a leftover first.
  }
}

/** Creates the temporary file; on a failure other than "the name is taken" removes what this call made. */
async function writeTemporary(fs: StoreFs, temporary: string, text: string): Promise<void> {
  try {
    await fs.writeFile(temporary, text);
  } catch (error) {
    // EEXIST: another writer's file holds the name, and it is not this call's to remove.
    if ((error as NodeJS.ErrnoException | null)?.code !== "EEXIST") await removeQuietly(fs, temporary);
    throw error;
  }
}

/**
 * Renames the temporary file over the file. A rename refused with a code in RENAME_RETRY_CODES is tried
 * again after each wait in RENAME_RETRY_WAITS_MS; any other failure, or the last one, removes the
 * temporary file and raises the rename's own error.
 */
async function renameInto(fs: StoreFs, temporary: string, file: string, wait: Wait): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(temporary, file);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code ?? "";
      if (attempt >= RENAME_RETRY_WAITS_MS.length || !RENAME_RETRY_CODES.has(code)) {
        await removeQuietly(fs, temporary);
        throw error;
      }
      await wait(RENAME_RETRY_WAITS_MS[attempt]);
    }
  }
}

// BT-5h/T-0242 (LRN-3, LRN-8, AGT-4): the dry run's record, a kind of its own in state/runs/{run id}.json (the
// learning record's pattern, shared/learning-rpc.ts). It holds the checked episode id, fixed reasons, the session's
// usage and the output's size in bytes, never text from the session or its output file. Appended at the end of this
// file, below the lines client/failure-lines.test.ts names by number.

/** The job name a dry-run record carries: request.ts's DRY_RUN_JOB, pinned equal by a test (an import would cycle). */
export const DRY_RUN_RECORD_JOB = "skill-dry-run";

const dryRunTime = z.string().datetime();

/** The record of one dry run (LRN-3, LRN-8). */
export const dryRunRecordSchema = z
  .strictObject({
    job: z.literal(DRY_RUN_RECORD_JOB),
    runId: runIdSchema,
    status: z.enum(["running", "succeeded", "failed", "timed_out"]),
    failureReason: z.string().min(1).nullable(),
    startedAt: dryRunTime,
    endedAt: dryRunTime.nullable(),
    model: z.string().min(1),
    /** LRN-8: what the run cost, from the session's last usage; null when none was reported. */
    usage: agentUsageSchema.nullable(),
    /** The episode the dry run did, an id the plugin checked. */
    episodeId: episodeIdSchema,
    /** The output file's size in bytes when it was read; null otherwise. A count only, never the text. */
    outputBytes: z.number().int().nonnegative().nullable(),
  })
  .superRefine((record, ctx) => {
    const running = record.status === "running";
    const failing = record.status === "failed" || record.status === "timed_out";
    if (running !== (record.endedAt === null)) ctx.addIssue({ code: "custom", path: ["endedAt"], message: "only a running record has no end time" });
    if (failing !== (record.failureReason !== null)) ctx.addIssue({ code: "custom", path: ["failureReason"], message: "only a failed or timed-out record has a reason" });
    // RT1 N7: a succeeded record always says how large its output was, and no other record does.
    if ((record.status === "succeeded") !== (record.outputBytes !== null)) ctx.addIssue({ code: "custom", path: ["outputBytes"], message: "only a succeeded record has an output size" });
  });
export type DryRunRecord = z.infer<typeof dryRunRecordSchema>;

/** How a dry run ended, as its record keeps it. */
export interface DryRunEnding {
  status: "succeeded" | "failed" | "timed_out";
  reason: string | null;
  usage: AgentUsage | null;
  outputBytes: number | null;
}

const dryRunRecordPath = (runsDir: string, runId: string) => path.join(runsDir, runIdSchema.parse(runId) + ".json");

/** The dry-run record in state/runs/{run id}.json, or null when the file is missing or is not one naming that run. */
async function readDryRunRecordIn(store: RunsStoreDeps, runsDir: string, runId: string): Promise<DryRunRecord | null> {
  try {
    const parsed = dryRunRecordSchema.safeParse(JSON.parse(await store.fs.readFile(dryRunRecordPath(runsDir, runId))));
    return parsed.success && parsed.data.runId === runId ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Records a dry run as running before its session starts. Returns the record, or why not. */
export async function startDryRunRecord(store: RunsStoreDeps, input: { runId: string; model: string; episodeId: string }): Promise<{ ok: true; record: DryRunRecord } | StoreRefusal> {
  const record = dryRunRecordSchema.parse({
    job: DRY_RUN_RECORD_JOB,
    runId: input.runId,
    status: "running",
    failureReason: null,
    startedAt: store.now().toISOString(),
    endedAt: null,
    model: input.model,
    usage: null,
    episodeId: input.episodeId,
    outputBytes: null,
  });
  const runsDir = await openRunsDir(store, true);
  if (isRefusal(runsDir)) return runsDir;
  if (runsDir === null) return { ok: false, reason: "state/runs could not be made" };
  try {
    await store.fs.lstat(dryRunRecordPath(runsDir, record.runId));
    return { ok: false, reason: "the run already has a record" };
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  await writeWhole(store, dryRunRecordPath(runsDir, record.runId), JSON.stringify(record, null, 2) + "\n");
  return { ok: true, record };
}

/** Records how a dry run ended, once: an ended record is returned as it is. Raises when there is no record. */
export async function finishDryRunRecord(store: RunsStoreDeps, runId: string, ending: DryRunEnding): Promise<DryRunRecord> {
  const runsDir = await openRunsDir(store, false);
  if (isRefusal(runsDir)) throw new Error(runsDir.reason);
  const existing = runsDir === null ? null : await readDryRunRecordIn(store, runsDir, runId);
  if (runsDir === null || existing === null) throw new Error(`no dry-run record for ${runId}`);
  if (existing.status !== "running") return existing;
  const reason = ending.status === "succeeded" ? null : (ending.reason?.trim() || "no reason given").slice(0, MAX_REASON_CHARS);
  const record = dryRunRecordSchema.parse({
    ...existing,
    status: ending.status,
    failureReason: reason,
    endedAt: store.now().toISOString(),
    usage: ending.usage,
    outputBytes: ending.status === "succeeded" ? ending.outputBytes : null,
  });
  await writeWhole(store, dryRunRecordPath(runsDir, runId), JSON.stringify(record, null, 2) + "\n");
  return record;
}

/** Every dry-run record, oldest first. Raises when state/ resolves outside the Zaki folder. */
export async function listDryRunRecords(store: RunsStoreDeps): Promise<DryRunRecord[]> {
  const runsDir = await openRunsDir(store, false);
  if (isRefusal(runsDir)) throw new Error(runsDir.reason);
  if (runsDir === null) return [];
  const records: DryRunRecord[] = [];
  for (const name of [...(await store.fs.readdir(runsDir))].sort()) {
    if (!name.endsWith(".json")) continue;
    const runId = name.slice(0, -".json".length);
    if (!runIdSchema.safeParse(runId).success) continue;
    const found = await readDryRunRecordIn(store, runsDir, runId);
    if (found !== null) records.push(found);
  }
  return records;
}

/**
 * Marks every dry-run record still saying running, except `skipRunId`, failed with the reason interrupted, and returns
 * the run ids it marked. Raises when state/ resolves outside the Zaki folder. A caller outside the dry-run runner
 * calls the runner's sweepStale, which passes the id of the run in flight in this process, never this function with
 * null, which would mark a live run failed.
 */
export async function sweepStaleDryRuns(store: RunsStoreDeps, skipRunId: string | null): Promise<string[]> {
  const swept: string[] = [];
  for (const found of await listDryRunRecords(store)) {
    if (found.status !== "running" || found.runId === skipRunId) continue;
    const ended = await finishDryRunRecord(store, found.runId, { status: "failed", reason: INTERRUPTED_REASON, usage: null, outputBytes: null });
    if (ended.failureReason === INTERRUPTED_REASON && ended.endedAt !== null) swept.push(found.runId);
  }
  return swept;
}
