// When a prepare run starts (BT-5i/T-0269: TRU-4, SET; TRD Part N, "Prepare runs — at most 2 a day, on the learning
// model"). The scheduler's minute tick calls one step at a time (never the Keep button, so Undo on Keep never races a
// run). A step:
// 1. starts nothing while the setting "Prepare runs a day" is 0;
// 2. reads state/prepare-runs.json; one that cannot be read starts nothing and is never rewritten (fail closed: the cap
//    cannot be checked without it);
// 3. starts nothing while a row has no ending and is younger than the run's time limit (a run started before a plugin
//    reload may still be going in Paseo); an older row with no ending counts as a failed run of its day;
// 4. starts nothing once today's rows, refusals apart, reach the cap (a refusal made no session and spent nothing);
// 5. picks, from a fresh read of the tasks and their kinds of work, a task in To do whose kind of work is on, at
//    finished work and set by him (trust_set), kept on or after that time, with no drafts key, nothing named
//    drafts/{id}, no session and no started time (the Human's ruling of 2026-12-15, "Skip started tasks"), and no row
//    today (a failed or refused run is not tried again the same day);
// 6. orders them: tasks never tried first, then tasks tried before, each group by the earliest kept, then by task id;
// 7. writes the row BEFORE the run starts (a row that cannot be written starts nothing), runs it, then writes its
//    ending: refused when the runner started nothing, succeeded, or failed (a timed-out run included). An ending that
//    cannot be written leaves the row with none, which still counts toward the day's cap.
// The day is the local date in the scheduler's zone, as the learning night's. Just before the row is written the step
// asks whether its scheduler still runs (the plugin unloading); a stop seen then writes no row (T-0269 rt1 S1).
import { z } from "zod";
import type { ZakiSettings } from "../../shared/settings";
import { type Task, taskIdSchema, taskTypeOf } from "../../shared/tasks";
import type { TaskTypePage } from "../../shared/task-types";
import { type ConnectorsStoreDeps, readStateFile, writeStateFile } from "../connectors/store";
import type { FolderCheck } from "../folder";
import { localDay } from "../learning/nightly";
import type { StoreFs } from "../runs-store";
import { readTaskType } from "../task-types/store";
import { listTasks } from "../tasks/store";
import { draftsNamed, keptAfterLevel } from "./copy";
import type { PreparePaseo, PrepareRunner } from "./run";

export const PREPARE_RUNS_FILE = "prepare-runs.json";
export const MAX_PREPARE_RUNS_BYTES = 64 * 1024;
/** The rows the record keeps, the newest; the oldest leaves first. */
export const MAX_PREPARE_RUN_ROWS = 400;

export type PrepareRunEnd = "succeeded" | "failed" | "refused";

const rowSchema = z.strictObject({
  task: taskIdSchema,
  /** The local date the run started on. */
  day: z.iso.date(),
  /** When its row was written, just before the run started. */
  at: z.iso.datetime(),
  /** Null from the row's writing until the run's ending is written. */
  ended: z.enum(["succeeded", "failed", "refused"]).nullable(),
});
export type PrepareRunRow = z.infer<typeof rowSchema>;

const recordSchema = z.strictObject({ schema: z.literal(1), runs: z.array(rowSchema).max(MAX_PREPARE_RUN_ROWS) });

/** The rows, oldest first; none when there is no file; null when the file cannot be read. Never throws. */
export async function readPrepareRuns(zakiFolder: string, fs: StoreFs): Promise<PrepareRunRow[] | null> {
  const read = await readStateFile(zakiFolder, PREPARE_RUNS_FILE, MAX_PREPARE_RUNS_BYTES, recordSchema, fs);
  if (read.status === "no-file") return [];
  return read.status === "valid" ? read.value.runs : null;
}

/** Writes the rows, keeping the newest. Raises on any failure. */
async function writePrepareRuns(zakiFolder: string, rows: PrepareRunRow[], deps: ConnectorsStoreDeps): Promise<void> {
  await writeStateFile(zakiFolder, PREPARE_RUNS_FILE, MAX_PREPARE_RUNS_BYTES, recordSchema, { schema: 1, runs: rows.slice(-MAX_PREPARE_RUN_ROWS) }, deps);
}

/**
 * TRU-4: whether the task may be prepared, from the task and its kind of work's page (null when it has none or it cannot
 * be read). The drafts/{id} check on disk is apart.
 */
export function eligibleTask(task: Task, page: TaskTypePage | null): boolean {
  if (task.status !== "todo") return false;
  // The Human's ruling of 2026-12-15, "Skip started tasks": started survives a move back to To do; session covers a
  // task started, finished and reopened.
  if (task.started !== undefined || task.session !== null) return false;
  if (task.drafts !== undefined) return false;
  if (page === null) return false;
  if (page.status !== "active" || page.trust !== "finished-work") return false;
  return keptAfterLevel(task, page);
}

/** A row with no ending, younger than the limit either way (a clock moved back cannot block for ever). */
function busy(rows: readonly PrepareRunRow[], now: Date, limitMs: number): boolean {
  return rows.some((row) => row.ended === null && Math.abs(now.getTime() - Date.parse(row.at)) < limitMs);
}

/** Today's runs that may have spent his allowance: every row of today but a refusal. */
function usedOn(rows: readonly PrepareRunRow[], today: string): number {
  return rows.filter((row) => row.day === today && row.ended !== "refused").length;
}

/** The eligible tasks not tried today, never-tried first, each group by the earliest kept, then by id. */
export function prepareOrder(tasks: readonly Task[], rows: readonly PrepareRunRow[], today: string): Task[] {
  const tried = new Set(rows.map((row) => row.task));
  const triedToday = new Set(rows.filter((row) => row.day === today).map((row) => row.task));
  const key = (task: Task) => [tried.has(task.id) ? 1 : 0, Date.parse(task.kept ?? ""), task.id] as const;
  return tasks
    .filter((task) => !triedToday.has(task.id))
    .sort((a, b) => {
      const [ga, ka, ia] = key(a);
      const [gb, kb, ib] = key(b);
      if (ga !== gb) return ga - gb;
      if (ka !== kb) return ka - kb;
      return ia < ib ? -1 : ia > ib ? 1 : 0;
    });
}

/** The tasks a prepare run may start for, from a fresh read; null when the tasks cannot be read. */
async function eligibleTasks(zakiFolder: string): Promise<Task[] | null> {
  const listed = await listTasks(zakiFolder);
  if (!listed.ok) return null;
  const pages = new Map<string, TaskTypePage | null>();
  const found: Task[] = [];
  for (const task of listed.tasks) {
    // Each kind of work's page is read once per step, by the task's own tag.
    const slug = taskTypeOf(task);
    if (slug !== null && !pages.has(slug)) {
      const read = await readTaskType(zakiFolder, slug);
      pages.set(slug, read.ok ? read.page : null);
    }
    if (!eligibleTask(task, slug === null ? null : (pages.get(slug) ?? null))) continue;
    // Anything named drafts/{id} (a copy-back whose task write failed) would be refused by the runner every time; a
    // check that cannot run leaves the task out.
    try {
      if (await draftsNamed(zakiFolder, task.id)) continue;
    } catch {
      continue;
    }
    found.push(task);
  }
  return found;
}

export interface PrepareStepDeps {
  /** The Zaki folder by the settings' check (SET-3). */
  resolveFolder(settings: ZakiSettings): FolderCheck;
  runner: Pick<PrepareRunner, "run">;
  fs: StoreFs;
  now(): Date;
  /** The zone the day is read in; none in the running plugin (the system's). */
  timeZone?: string;
  /** The prepare run's time limit: a row with no ending younger than this blocks a new run. */
  limitMs: number;
  /** One line per run started and ended. */
  log(line: string): void;
}

export type PrepareStepResult = { started: false; line: string } | { started: true; taskId: string; ended: PrepareRunEnd };

export interface PrepareStep {
  /** live: whether the scheduler still runs, asked just before the row is written. */
  step(settings: ZakiSettings, paseo: PreparePaseo, live: () => boolean): Promise<PrepareStepResult>;
}

const NO_RUN = "no prepare run: ";
const LINE_OFF = "prepare runs are off (Prepare runs a day is 0)";
const LINE_UNREADABLE = NO_RUN + "Zaki cannot read its prepare runs (state/prepare-runs.json in the Zaki folder)";
const LINE_BUSY = NO_RUN + "one is still going";
const LINE_CAPPED = NO_RUN + "today's prepare runs are used; the next one waits for tomorrow";
const LINE_TASKS = NO_RUN + "the tasks could not be read";
const LINE_NONE = NO_RUN + "no task is waiting for one";
const LINE_UNWRITTEN = NO_RUN + "its record could not be written";
const LINE_STOPPING = NO_RUN + "Zaki is stopping";

export function createPrepareStep(deps: PrepareStepDeps): PrepareStep {
  const skip = (line: string): PrepareStepResult => ({ started: false, line });

  async function step(settings: ZakiSettings, paseo: PreparePaseo, live: () => boolean): Promise<PrepareStepResult> {
    const cap = settings.prepareRunsPerDay;
    if (cap === 0) return skip(LINE_OFF);
    const folder = deps.resolveFolder(settings);
    if (!folder.ok) return skip(NO_RUN + folder.message);
    const zaki = folder.folder;
    const rows = await readPrepareRuns(zaki, deps.fs);
    if (rows === null) return skip(LINE_UNREADABLE);
    const now = deps.now();
    if (busy(rows, now, deps.limitMs)) return skip(LINE_BUSY);
    const today = localDay(now, deps.timeZone).date;
    if (usedOn(rows, today) >= cap) return skip(LINE_CAPPED);
    const tasks = await eligibleTasks(zaki);
    if (tasks === null) return skip(LINE_TASKS);
    const next = prepareOrder(tasks, rows, today)[0];
    if (next === undefined) return skip(LINE_NONE);
    if (!live()) return skip(LINE_STOPPING);
    const row: PrepareRunRow = { task: next.id, day: today, at: now.toISOString(), ended: null };
    const store = { fs: deps.fs, now: deps.now };
    try {
      await writePrepareRuns(zaki, [...rows, row], store);
    } catch {
      return skip(LINE_UNWRITTEN);
    }
    deps.log(`prepare run started for ${next.id}`);
    const outcome = await deps.runner.run({ zakiFolder: zaki, settings, taskId: next.id }, paseo);
    const ended: PrepareRunEnd = !outcome.started ? "refused" : outcome.ending.status === "succeeded" ? "succeeded" : "failed";
    try {
      const after = await readPrepareRuns(zaki, deps.fs);
      if (after === null) throw new Error("unreadable");
      // The row this step wrote, by its task and time; when it has gone, the ending is not written.
      const index = after.findLastIndex((other) => other.task === row.task && other.at === row.at);
      if (index < 0) throw new Error("row gone");
      await writePrepareRuns(zaki, after.map((other, k) => (k === index ? { ...other, ended } : other)), store);
      deps.log(`prepare run for ${next.id} ended ${ended}`);
    } catch {
      deps.log(`prepare run for ${next.id} ended ${ended}, but its record could not be written`);
    }
    return { started: true, taskId: next.id, ended };
  }

  return { step };
}
