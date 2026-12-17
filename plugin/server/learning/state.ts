// The learning run's state and the reads apply and Accept share (BT-5g/T-0207: DRM-1, DRM-3, TTY-2 N4).
// state/learning.json keeps the last successful run (its id and start), written only after apply finished every
// step without a failure, and never moved backwards. BT-5g/T-0208 (DRM-1): it also keeps the last local night the
// scheduler decided (`night`, optional, so a file T-0207 wrote still reads). Each write reads the file and keeps the
// other key, one writer at a time per folder in this process, so a night written at 03:00 never undoes a cursor a
// Learn now run is writing. The forgotten chats and the episodes are read here once for
// apply's check and for Accept, through the same store helpers recording uses: a file that cannot be read answers
// null, and every caller refuses on null (fail closed).
import { z } from "zod";
import { RUN_ID_PATTERN, runIdSchema } from "../../shared/gather";
import { type ConnectorsStoreDeps, readStateFile, writeStateFile } from "../connectors/store";
import { parseEpisodeFile } from "../episodes/format";
import { FORGOTTEN_SESSIONS_FILE, forgottenSessionsFileSchema, MAX_FORGOTTEN_FILE_BYTES } from "../episodes/forgotten";
import { type EpisodeStoreDeps, type EpisodeStoreMeta, listEpisodes, nodeEpisodeStoreDeps } from "../episodes/store";
import { nodeStoreFs, type StoreFs } from "../runs-store";

export const LEARNING_STATE_FILE = "learning.json";
export const MAX_LEARNING_STATE_BYTES = 64 * 1024;

export interface LastSuccess {
  runId: string;
  startedAt: string;
}

const learningStateSchema = z.strictObject({
  schema: z.literal(1),
  lastSuccess: z.strictObject({ runId: runIdSchema, startedAt: z.iso.datetime() }).nullable(),
  /** T-0208: the local date of the last night the scheduler decided (started or skipped). */
  night: z.iso.date().optional(),
  /** T-0214 (TTY-6): when this setup's head start was done; a new setup's folder has none, so its first run does one. */
  headStart: z.strictObject({ runId: runIdSchema, at: z.iso.datetime() }).optional(),
  /** T-0214 rt1 S2: how many runs were started for the head start; HEAD_START_TRIES without the done mark gives it up. */
  headStartTries: z.number().int().positive().optional(),
});
type LearningState = z.infer<typeof learningStateSchema>;

const UNREADABLE = "Zaki cannot read its learning state (state/learning.json in the Zaki folder)";

/** The whole file, or null when there is none. Raises when it cannot be read. */
async function readLearningState(zakiFolder: string, fs: StoreFs): Promise<LearningState | null> {
  const read = await readStateFile(zakiFolder, LEARNING_STATE_FILE, MAX_LEARNING_STATE_BYTES, learningStateSchema, fs);
  if (read.status === "no-file") return null;
  if (read.status !== "valid") throw new Error(UNREADABLE);
  return read.value;
}

/** T-0208: the writes in flight per folder; each write waits for the one before it. */
const writers = new Map<string, Promise<void>>();
function oneWriter(zakiFolder: string, work: () => Promise<void>): Promise<void> {
  const before = writers.get(zakiFolder) ?? Promise.resolve();
  const mine = before.then(work, work);
  const settled = mine.then(
    () => {},
    () => {},
  );
  writers.set(zakiFolder, settled);
  void settled.then(() => {
    if (writers.get(zakiFolder) === settled) writers.delete(zakiFolder);
  });
  return mine;
}

/** DRM-1: the start of the last successful run, or null when none is recorded. Raises when the file cannot be read. */
export async function readLastSuccess(zakiFolder: string, fs: StoreFs = nodeStoreFs): Promise<string | null> {
  return (await readLearningState(zakiFolder, fs))?.lastSuccess?.startedAt ?? null;
}

/** Records a successful run; an older start than the one recorded leaves the file as it is. Raises on any failure. */
// The default is built at call time: a module-level default object read during an import cycle can still be undefined.
export function recordLastSuccess(zakiFolder: string, run: LastSuccess, deps: ConnectorsStoreDeps = { fs: nodeStoreFs, now: () => new Date() }): Promise<void> {
  return oneWriter(zakiFolder, async () => {
    const state = await readLearningState(zakiFolder, deps.fs);
    const current = state?.lastSuccess?.startedAt ?? null;
    if (current !== null && Date.parse(current) >= Date.parse(run.startedAt)) return;
    // Every other key is kept as it was (T-0208's night, T-0214's head start).
    await writeStateFile(zakiFolder, LEARNING_STATE_FILE, MAX_LEARNING_STATE_BYTES, learningStateSchema, { ...state, schema: 1, lastSuccess: { runId: run.runId, startedAt: run.startedAt } }, deps);
  });
}

/** T-0208 (DRM-1): the local date of the last night the scheduler decided, or null. Raises when the file cannot be read. */
export async function readLearningNight(zakiFolder: string, fs: StoreFs = nodeStoreFs): Promise<string | null> {
  return (await readLearningState(zakiFolder, fs))?.night ?? null;
}

/** T-0208 (DRM-1): records that this local night is decided, keeping the cursor. Raises on any failure. */
export function recordLearningNight(zakiFolder: string, night: string, deps: ConnectorsStoreDeps = { fs: nodeStoreFs, now: () => new Date() }): Promise<void> {
  return oneWriter(zakiFolder, async () => {
    const state = await readLearningState(zakiFolder, deps.fs);
    if (state?.night === night) return;
    await writeStateFile(zakiFolder, LEARNING_STATE_FILE, MAX_LEARNING_STATE_BYTES, learningStateSchema, { ...state, schema: 1, lastSuccess: state?.lastSuccess ?? null, night }, deps);
  });
}

/** T-0214 (TTY-6): when this setup's head start was done, or null. Raises when the file cannot be read. */
export async function readHeadStart(zakiFolder: string, fs: StoreFs = nodeStoreFs): Promise<{ runId: string; at: string } | null> {
  return (await readLearningState(zakiFolder, fs))?.headStart ?? null;
}

/**
 * T-0214 (TTY-6, R6): records that this setup's head start is done, keeping every other key. A head start already
 * recorded is kept as it is: once per setup. Raises on any failure.
 */
export function recordHeadStart(zakiFolder: string, runId: string, deps: ConnectorsStoreDeps = { fs: nodeStoreFs, now: () => new Date() }): Promise<void> {
  return oneWriter(zakiFolder, async () => {
    const state = await readLearningState(zakiFolder, deps.fs);
    if (state?.headStart !== undefined) return;
    await writeStateFile(zakiFolder, LEARNING_STATE_FILE, MAX_LEARNING_STATE_BYTES, learningStateSchema, { ...state, schema: 1, lastSuccess: state?.lastSuccess ?? null, headStart: { runId, at: deps.now().toISOString() } }, deps);
  });
}

/** T-0214 rt1 S2: how many runs were started for this setup's head start; 0 with no file. Raises when it cannot be read. */
export async function readHeadStartTries(zakiFolder: string, fs: StoreFs = nodeStoreFs): Promise<number> {
  return (await readLearningState(zakiFolder, fs))?.headStartTries ?? 0;
}

/**
 * T-0214 rt1 S2: counts one more head-start try, keeping every other key. Once the head start is done the count is
 * left as it is. Raises on any failure.
 */
export function recordHeadStartTry(zakiFolder: string, deps: ConnectorsStoreDeps = { fs: nodeStoreFs, now: () => new Date() }): Promise<void> {
  return oneWriter(zakiFolder, async () => {
    const state = await readLearningState(zakiFolder, deps.fs);
    if (state?.headStart !== undefined) return;
    await writeStateFile(zakiFolder, LEARNING_STATE_FILE, MAX_LEARNING_STATE_BYTES, learningStateSchema, { ...state, schema: 1, lastSuccess: state?.lastSuccess ?? null, headStartTries: (state?.headStartTries ?? 0) + 1 }, deps);
  });
}

/** The start second in a run id, as an ISO time; null when the text is not a run id. */
export function runStartOf(runId: string): string | null {
  if (!RUN_ID_PATTERN.test(runId)) return null;
  const s = runId.slice(0, 15);
  const ms = Date.parse(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}Z`);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** The chats he has forgotten; an empty set when there is no file, null when it cannot be read. */
export async function readForgottenSessions(zakiFolder: string, fs: StoreFs = nodeStoreFs): Promise<Set<string> | null> {
  const read = await readStateFile(zakiFolder, FORGOTTEN_SESSIONS_FILE, MAX_FORGOTTEN_FILE_BYTES, forgottenSessionsFileSchema, fs);
  if (read.status === "no-file") return new Set();
  if (read.status !== "valid") return null;
  return new Set(read.value.sessions);
}

/** One episode as apply reads it: where it lives, its chat, and what decides a past-due close. */
export interface LearnedEpisodeRow {
  readonly id: string;
  readonly month: string;
  readonly session: string | null;
  readonly status: "open" | "closed";
  readonly closeBy: string;
  readonly hasOutcome: boolean;
  /** T-0227: the task type tag the episode holds on disk (TTY-3), before this run's updates; null when none. */
  readonly taskType: string | null;
  /** T-0227: Claude's last reply as the episode holds it, for the edit measure (LRN-9 (2)); null when none. */
  readonly lastReply: string | null;
  /** T-0227 rt1 S2: when the episode started, an ISO-8601 instant; only a note he sent at or after it is measured. */
  readonly started: string;
  /** T-0227 rt1 N3: the date the episode was marked earlier practice (LRN-9 (3)); null when it is not. */
  readonly earlierPractice: string | null;
  /** BT-5i/T-0264 (TRU-6): the task the episode records; null when none. */
  readonly task: string | null;
}

interface RowMeta extends EpisodeStoreMeta {
  readonly row: Omit<LearnedEpisodeRow, "month">;
}

const rowParser = (text: string): RowMeta | null => {
  const parsed = parseEpisodeFile(text);
  if (!parsed.ok) return null;
  const e = parsed.episode;
  return { id: e.id, sessionId: e.session, started: e.started, row: { id: e.id, session: e.session, status: e.status, closeBy: e.close_by, hasOutcome: e.outcome !== null, taskType: e.task_type, lastReply: e.last_reply, started: e.started, earlierPractice: e.earlier_practice, task: e.task } };
};

/** Every episode that parses, as rows; null when the store refuses or throws. */
export async function listLearnedEpisodes(zakiFolder: string, deps: EpisodeStoreDeps = nodeEpisodeStoreDeps): Promise<LearnedEpisodeRow[] | null> {
  try {
    const listing = await listEpisodes(zakiFolder, rowParser, deps);
    if (!listing.ok) return null;
    return listing.episodes.map((listed) => ({ ...listed.meta.row, month: listed.month }));
  } catch {
    return null;
  }
}

/** TTY-2 N4: the ids of the episodes that exist and whose chat is not forgotten; null when either cannot be read. */
export async function readLiveEpisodeIds(zakiFolder: string, deps: { episodes?: EpisodeStoreDeps; fs?: StoreFs } = {}): Promise<Set<string> | null> {
  const forgotten = await readForgottenSessions(zakiFolder, deps.fs ?? nodeStoreFs);
  if (forgotten === null) return null;
  const rows = await listLearnedEpisodes(zakiFolder, deps.episodes ?? nodeEpisodeStoreDeps);
  if (rows === null) return null;
  return new Set(rows.filter((row) => row.session === null || !forgotten.has(row.session)).map((row) => row.id));
}
