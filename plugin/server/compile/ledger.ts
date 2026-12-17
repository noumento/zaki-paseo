// The compile ledger and the compile records (BT-2/T-0057: CMP-1, CMP-2, CMP-9). state/compile.json
// lists the gather runs already compiled; only the plugin writes it, whole, and only after a compile
// that was handed those runs ended succeeded. Each compile is recorded as state/runs/{run id}.json
// with one log.md line, beside the gather records.
import path from "node:path";
import { z } from "zod";
import { COMPILE_JOB, compileRecordSchema, brainPagePathSchema, MAX_PAGE_REASON_CHARS, type CompileRecord, type PageProblem } from "../../shared/compile-rpc";
import { agentUsageSchema, runIdSchema, type AgentUsage, type RunRecord, type RunStatus } from "../../shared/gather";
import { errorCode } from "../gather/notes";
import {
  appendRunLogLine,
  isRefusal,
  LOG_REFUSED_REASON,
  logIsWritable,
  MAX_LOG_REASON_CHARS,
  MAX_REASON_CHARS,
  oneLine,
  openStateDir,
  writeWhole,
  type RunsStoreDeps,
  type StoreRefusal,
} from "../runs-store";

/** The ledger's path relative to the Zaki folder, as messages name it. */
export const LEDGER_FILE = "state/compile.json";
export const LEDGER_SCHEMA_VERSION = 1;

export const ledgerFileSchema = z.strictObject({
  schema: z.literal(LEDGER_SCHEMA_VERSION),
  compiled: z.array(runIdSchema),
});

/** The gather run statuses whose notes a compile is handed (T-0053 note; GTH-12: a capped run keeps its notes). */
export const COMPILABLE_STATUSES: readonly RunStatus[] = ["succeeded", "capped"];

/** The most gather run folders one compile is handed (CMP-1 note, orchestrator ruling 2026-12-02). */
export const MAX_RUNS_PER_COMPILE = 10;

export type LedgerRead = { ok: true; compiled: string[] } | { ok: false; message: string };

/** Reads the ledger; a missing file is an empty ledger, any other problem refuses (CMP-2). */
export async function readLedger(store: RunsStoreDeps): Promise<LedgerRead> {
  // Never the file's text: a reason shows only what is wrong with it.
  const refuse = (why: string): LedgerRead => ({
    ok: false,
    message: `Compile is off: ${LEDGER_FILE} in the Zaki folder ${why}. Fix it; Zaki compiles nothing until it can read it.`,
  });
  let text: string;
  try {
    const dir = await openStateDir(store, null, false);
    if (isRefusal(dir)) return refuse("is in a state folder that leads outside the Zaki folder");
    if (dir === null) return { ok: true, compiled: [] };
    const file = path.join(dir, "compile.json");
    const stats = await store.fs.lstat(file);
    if (!stats.isFile()) return refuse("is not a plain file");
    text = await store.fs.readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, compiled: [] };
    return refuse(`could not be read (${errorCode(error)})`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return refuse("is not valid JSON");
  }
  const parsed = ledgerFileSchema.safeParse(value);
  if (!parsed.success) return refuse("does not match the ledger format");
  return { ok: true, compiled: parsed.data.compiled };
}

/** Writes the ledger whole (temporary file, then rename) inside the checked state folder. */
export async function writeLedger(store: RunsStoreDeps, compiled: readonly string[]): Promise<{ ok: true } | StoreRefusal> {
  const body = ledgerFileSchema.parse({ schema: LEDGER_SCHEMA_VERSION, compiled: [...compiled] });
  const dir = await openStateDir(store, null, true);
  if (isRefusal(dir)) return dir;
  if (dir === null) throw new Error("state could not be created");
  await writeWhole(store, path.join(dir, "compile.json"), JSON.stringify(body, null, 2) + "\n");
  return { ok: true };
}

/**
 * The gather runs the next compile is handed: recorded with a compilable status, not yet in the
 * ledger, oldest first, at most MAX_RUNS_PER_COMPILE.
 */
export function pendingGatherRuns(records: readonly RunRecord[], compiled: readonly string[]): RunRecord[] {
  const done = new Set(compiled);
  // A run id starts with its UTC start second, so its text order is its start order.
  return records
    .filter((record) => COMPILABLE_STATUSES.includes(record.status) && !done.has(record.runId))
    .sort((a, b) => (a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0))
    .slice(0, MAX_RUNS_PER_COMPILE);
}

export type CompileStoreResult = { ok: true; record: CompileRecord } | StoreRefusal;

export interface StartCompileInput {
  runId: string;
  model: string;
  gatherRuns: readonly string[];
}

const recordPathIn = (runsDir: string, runId: string) => path.join(runsDir, runIdSchema.parse(runId) + ".json");

async function readCompileIn(store: RunsStoreDeps, runsDir: string, runId: string): Promise<CompileRecord | null> {
  let text: string;
  try {
    text = await store.fs.readFile(recordPathIn(runsDir, runId));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const record = compileRecordSchema.parse(JSON.parse(text));
  if (record.runId !== runId) throw new Error(`record ${runId}.json names another run`);
  return record;
}

async function writeCompile(store: RunsStoreDeps, runsDir: string, record: CompileRecord): Promise<void> {
  await writeWhole(store, recordPathIn(runsDir, record.runId), JSON.stringify(compileRecordSchema.parse(record), null, 2) + "\n");
}

/** Records a compile as running before its session starts. */
export async function startCompileRecord(store: RunsStoreDeps, input: StartCompileInput): Promise<CompileStoreResult> {
  const record = compileRecordSchema.parse({
    job: COMPILE_JOB,
    runId: input.runId,
    status: "running",
    failureReason: null,
    startedAt: store.now().toISOString(),
    endedAt: null,
    model: input.model,
    usage: null,
    gatherRuns: [...input.gatherRuns],
    pagesWritten: [],
    pagesInvalid: [],
  });
  const runsDir = await openStateDir(store, "runs", true);
  if (isRefusal(runsDir)) return runsDir;
  if (runsDir === null) throw new Error("state/runs could not be created");
  let taken = true;
  try {
    await store.fs.lstat(recordPathIn(runsDir, record.runId));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    taken = false;
  }
  if (taken) throw new Error(`run ${record.runId} already has a record`);
  await writeCompile(store, runsDir, record);
  return { ok: true, record };
}

export interface FinishCompileInput {
  runId: string;
  status: "succeeded" | "failed" | "timed_out";
  failureReason: string | null;
  usage: AgentUsage | null;
  pagesWritten: readonly string[];
  pagesInvalid: readonly PageProblem[];
}

const finishInputSchema = z.object({
  runId: runIdSchema,
  status: z.enum(["succeeded", "failed", "timed_out"]),
  failureReason: z.string().nullable(),
  usage: agentUsageSchema.nullable(),
  pagesWritten: z.array(brainPagePathSchema),
  // A reason is cut to one line below, so an over-long or empty one cannot stop the record ending.
  pagesInvalid: z.array(z.object({ page: brainPagePathSchema, reason: z.string() })),
});

/** The compile's log.md line after its run id, one line (CMP-9, as GTH-7). */
function logText(record: CompileRecord): string {
  let text =
    `${COMPILE_JOB} ${record.status} ${record.endedAt} ` +
    `pages ${record.pagesWritten.length} written, ${record.pagesInvalid.length} invalid`;
  if (record.failureReason !== null) text += ": " + oneLine(record.failureReason, MAX_LOG_REASON_CHARS);
  return text;
}

/** Records how a compile ended and logs it once. An ended record is returned as it is. */
export async function finishCompileRecord(store: RunsStoreDeps, input: FinishCompileInput): Promise<CompileStoreResult> {
  const ending = finishInputSchema.parse(input);
  const runsDir = await openStateDir(store, "runs", false);
  if (isRefusal(runsDir)) return runsDir;
  const existing = runsDir === null ? null : await readCompileIn(store, runsDir, ending.runId);
  if (runsDir === null || existing === null) throw new Error(`no compile record for ${ending.runId}`);
  if (existing.status !== "running") {
    await appendRunLogLine(store, existing.runId, logText(existing));
    return { ok: true, record: existing };
  }
  let status: CompileRecord["status"] = ending.status;
  let reason = ending.status === "succeeded" ? null : ending.failureReason?.trim() || "no reason given";
  // A log.md the plugin may not append to fails the compile (it would go unlogged), and says why.
  if (!(await logIsWritable(store))) {
    status = "failed";
    reason = reason === null ? LOG_REFUSED_REASON : `${reason}; ${LOG_REFUSED_REASON}`;
  }
  const record = compileRecordSchema.parse({
    ...existing,
    status,
    failureReason: reason === null ? null : reason.slice(0, MAX_REASON_CHARS),
    endedAt: store.now().toISOString(),
    usage: ending.usage,
    pagesWritten: ending.pagesWritten,
    pagesInvalid: ending.pagesInvalid.map(({ page, reason }) => ({
      page,
      reason: oneLine(reason, MAX_PAGE_REASON_CHARS) || "no reason given",
    })),
  });
  await writeCompile(store, runsDir, record);
  await appendRunLogLine(store, record.runId, logText(record));
  return { ok: true, record };
}

/** How many task drafts a compile's ingest created, merged and dropped (TSK-2). */
export interface CompileTaskCounts {
  created: number;
  merged: number;
  dropped: number;
  /** PRJ-6: how many project proposals were kept and dropped; absent when the result file had no projects value. */
  proposals?: { kept: number; dropped: number };
}

const NO_RECORD = "there is no compile record for this run";
const NOT_SUCCEEDED = "the compile record does not say succeeded";
const COUNTS_RECORDED = "the compile record already has task counts";

/**
 * Writes the task counts onto a compile already recorded succeeded (TSK-2), once. Never touches
 * log.md: the compile's line was written when it ended, and no count or draft text is added to it.
 */
export async function recordCompileTasks(store: RunsStoreDeps, runId: string, counts: CompileTaskCounts): Promise<CompileStoreResult> {
  runIdSchema.parse(runId);
  const runsDir = await openStateDir(store, "runs", false);
  if (isRefusal(runsDir)) return runsDir;
  const existing = runsDir === null ? null : await readCompileIn(store, runsDir, runId);
  if (runsDir === null || existing === null) return { ok: false, reason: NO_RECORD };
  if (existing.status !== "succeeded") return { ok: false, reason: NOT_SUCCEEDED };
  if (existing.tasks !== undefined) return { ok: false, reason: COUNTS_RECORDED };
  const proposals = counts.proposals === undefined ? {} : { proposals: { kept: counts.proposals.kept, dropped: counts.proposals.dropped } };
  const record = compileRecordSchema.parse({ ...existing, tasks: { created: counts.created, merged: counts.merged, dropped: counts.dropped }, ...proposals });
  await writeCompile(store, runsDir, record);
  return { ok: true, record };
}

/** Every compile record, oldest first; a file that is not one is left to the gather list. */
export async function listCompileRecords(store: RunsStoreDeps): Promise<CompileRecord[]> {
  const runsDir = await openStateDir(store, "runs", false);
  if (isRefusal(runsDir)) throw new Error(runsDir.reason);
  if (runsDir === null) return [];
  const records: CompileRecord[] = [];
  for (const name of [...(await store.fs.readdir(runsDir))].sort()) {
    if (!name.endsWith(".json")) continue;
    const runId = name.slice(0, -".json".length);
    if (!runIdSchema.safeParse(runId).success) continue;
    const record = await readCompileRecordFile(store, runsDir, runId);
    if (record !== null) records.push(record);
  }
  return records;
}

/** The compile record in state/runs/{run id}.json, or null when the file is missing or is not a
 * compile record naming that run. */
async function readCompileRecordFile(store: RunsStoreDeps, runsDir: string, runId: string): Promise<CompileRecord | null> {
  try {
    const parsed = compileRecordSchema.safeParse(JSON.parse(await store.fs.readFile(recordPathIn(runsDir, runId))));
    return parsed.success && parsed.data.runId === runId ? parsed.data : null;
  } catch {
    return null;
  }
}
