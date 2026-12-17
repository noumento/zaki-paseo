// One learning run end to end (BT-5g/T-0206: DRM-2, DRM-6, SCH-2, AGT-3, AGT-4, AGT-5; the onboarding runner's
// pattern, onboarding/run.ts, with compile's run record, compile/ledger.ts). One run at a time: a second start while
// one runs is refused with a sentence (SCH-2). Before the session the plugin checks Learn from my work is on, that
// the permission settings file and the learning skill are byte-equal to their templates, picks the open episodes
// (request.ts, the cursor seam), pairs each with the raw notes T-0205 matches, prepares the work folder outside the
// Zaki folder, builds the request, makes learning-runs/{run id}/ and records the run as running in
// state/runs/{run id}.json. The plugin then answers the session's permission requests with the learning judge
// through the shared session loop. A session that ends idle has succeeded only when it left result.json as a lone
// plain file within the size cap that parses as this run's result (T-0201). Only then is the result handed to
// apply (T-0207); an error, a usage limit, a refused tool, a timeout or a missing or invalid result changes nothing
// outside the run's record and folder, and apply is never called. The record carries counts, a failure reason and
// the session's usage (DRM-6), never text from the result file.
import { randomBytes as cryptoRandomBytes } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import type { Episode } from "../../shared/episodes";
import { agentUsageSchema, isValidNoteFileName, newRunId, RUN_ID_PATTERN, runIdSchema, type AgentUsage } from "../../shared/gather";
import {
  ALREADY_LEARNING,
  LEARNING_JOB,
  LEARNING_OFF,
  NOTHING_TO_LEARN,
  LEARNING_RESULTS_FOLDER,
  learningRecordSchema,
  learnInputSchema,
  latestLearningRpc,
  startLearningRpc,
  type LatestLearningOutput,
  type LearningAppliedCounts,
  type LearningRecord,
  type StartLearningOutput,
} from "../../shared/learning-rpc";
import { parseLearningResult, type LearningResult } from "../../shared/learning-result";
import type { StoredQuestion } from "../../shared/questions";
import { readOpenQuestions } from "../questions/store";
import type { ZakiSettings } from "../../shared/settings";
import type { EnvLike } from "../env-guard";
import { parseEpisodeFile } from "../episodes/format";
import { episodeMonthOf, listEpisodes, type EpisodeParser, type EpisodeStoreMeta } from "../episodes/store";
import { resolveZakiFolder, type FolderCheck } from "../folder";
import { errorCode, MAX_NOTE_BYTES, parseRawNote } from "../gather/notes";
import { checkTemplateGuardrails } from "../guardrails";
import type { InstallFolder } from "../install-folder";
import { allowResponse } from "../permission-checks";
import { INTERRUPTED_REASON, isRefusal, listDryRunRecords, MAX_REASON_CHARS, nodeStoreFs, openStateDir, writeWhole, type RunsStoreDeps, type StoreFs } from "../runs-store";
import { cardFromDraft, nodeDraftCardDeps, type DraftCardInput } from "../skills/cards";
import type { DryRunRunner } from "../skills/dry-run/run";
import { nodeDueDeps, readSkillDraftsDue, type SkillDraftsDueRead } from "../skills/due";
import { describe, driveSession, failed, type AgentHandle, type Ending, type WaitResult } from "../session-loop";
import { readZakiSettings, type ZakiSettingsHandle, type ZakiSettingsRead } from "../settings";
import { CLAUDE_SETTINGS_PATH } from "../templates/claude-settings";
import { LEARNING_SKILL_PATH } from "../templates/learning-skill";
import { appDataFor, prepareWorkFolder, type WorkFolderResult } from "../work-folder";
import type { EpisodeRecorder } from "../episodes/capture";
import { applyLearning, nodeApplyDeps } from "./apply";
import type { KeptSkillDraft, SkillDraftDue } from "./check";
import { nodeHeadStartDeps, pickHeadStartNotes } from "./head-start";
import { matchNotes, noteEvidence, type NoteEvidence } from "./evidence";
import { learningDenyResponse, learningJudge } from "./permission";
import { buildLearningRequest, learningResultPath, selectLearningEpisodes, type LearningRequestInput, type LearningRequestResult } from "./request";
import { nextLearningAt, somethingNew } from "./nightly";
import { readLastSuccess, readLearningNight, recordHeadStartTry } from "./state";

type Paseo = PluginHandlerContext["paseo"];
/** The part of the handler context's `paseo` a learning run uses. */
export type LearningPaseo = { agents: Pick<Paseo["agents"], "create"> };

/** The episode fields a learning run reads: picked, so fields added to the episode later merge cleanly. */
export type LearningEpisode = Pick<Episode, "id" | "status" | "started" | "last_turn" | "steps" | "files_written" | "last_reply" | "close_by" | "verdict">;

/** What apply (T-0207) is handed after a run ended succeeded. */
export interface LearningApplyInput {
  zakiFolder: string;
  runId: string;
  result: LearningResult;
  /** The episode ids the prompt named, in its order. */
  episodes: readonly string[];
  /** T-0214 (TTY-6): the head-start notes the prompt named; empty when this run did no head start. */
  headStartNotes: readonly string[];
  /** BT-5h/T-0229 (T-0226 rt1 S2): the due list the request printed, this very value; none keeps no draft. */
  skillDraftsDue?: readonly SkillDraftDue[];
  /** BT-5h/T-0229: the active task types' parents, read with the due list. */
  taskTypeParents?: ReadonlyMap<string, string | null>;
}
/**
 * A not-ok answer's reason is a fixed sentence or a system code: it goes into the record. `applied` holds counts only
 * (T-0207), recorded with either ending.
 */
export type LearningApplied =
  | { ok: true; applied?: LearningAppliedCounts; drafts?: readonly KeptSkillDraft[] }
  | { ok: false; reason: string; applied?: LearningAppliedCounts; drafts?: readonly KeptSkillDraft[] };

export interface LearningRunnerDeps {
  /** Reads the settings afresh (SET-2); called at the start of every run. */
  readSettings(): Promise<ZakiSettingsRead>;
  resolveFolder(settings: ZakiSettings): FolderCheck;
  buildRequest(input: LearningRequestInput): LearningRequestResult;
  now(): Date;
  randomBytes(count: number): Uint8Array;
  env: EnvLike;
  storeFs: StoreFs;
  timeLimitMs: number;
  log(message: string): void;
  /** Why the folder's guardrail files do not allow a run, or null when they do. */
  checkGuardrails(zakiFolder: string): Promise<string | null>;
  /** SRC-12 (T-0126): makes and checks the working folder outside the Zaki folder the session starts in. */
  prepareWorkFolder(zakiFolder: string): Promise<WorkFolderResult>;
  pause(ms: number): Promise<void>;
  /** Every episode that parses, read at the run's start. */
  readEpisodes(zakiFolder: string): Promise<LearningEpisode[]>;
  /** The cursor (T-0207): the last successful run's start from state/learning.json; null when none is recorded. */
  lastSuccess(zakiFolder: string): Promise<string | null>;
  /** T-0207's apply (apply.ts): called only after a run ended succeeded, before its record is finished. */
  apply(input: LearningApplyInput): Promise<LearningApplied>;
  /** T-0208: when know-how/corrections.md was last modified, or null when there is none. */
  correctionsChangedAt(zakiFolder: string): Promise<string | null>;
  /** T-0208: the last night the scheduler decided, from state/learning.json; raises when it cannot be read. */
  readNight(zakiFolder: string): Promise<string | null>;
  /**
   * T-0214 (TTY-6): the notes of his sent messages a pending head start would read (head-start.ts); empty when this
   * setup's head start is done or know-how/me.md is not confirmed. Raises when state/learning.json cannot be read.
   */
  headStartNotes(zakiFolder: string): Promise<string[]>;
  /** T-0214 rt1 S2: counts one head-start try in state/learning.json; raises when it cannot. */
  recordHeadStartTry(zakiFolder: string): Promise<void>;
  /** T-0208: the zone the learning hour is read in; none in the running plugin (the system's). */
  timeZone?: string;
  /**
   * BT-5h/T-0229 (LRN-1): the task types due a skill draft (skills/due.ts), worked out once before the request, and
   * the active task types' parents read with them. Never throws: a state it cannot read names none.
   */
  skillDraftsDue(zakiFolder: string): Promise<SkillDraftsDueRead>;
  /**
   * BT-5h/T-0229: the daemon's ONE dry-run runner (T-0242), shared with the dry run after a learning run. Its own
   * sweepStale marks records a stopped process left running, never its run in flight.
   */
  dryRuns: Pick<DryRunRunner, "sweepStale">;
  /** BT-5h/T-0229 (LRN-3, LRN-4): a kept draft's dry run and card (skills/cards.ts), after the record is finished. */
  draftCard(input: DraftCardInput): Promise<unknown>;
  /**
   * BT-5i/T-0256 (INT-1): the open and asked questions (questions/store.ts), read before the request so the run can
   * name the ones an interview answered. Never throws: a file it cannot read lists none.
   */
  readQuestions(zakiFolder: string): Promise<StoredQuestion[]>;
}

/** The learning time limit: as compile's (AGT-7; Part L sets none). */
export const LEARNING_TIME_LIMIT_MS = 20 * 60 * 1000;
export const LEARNING_TIMEOUT_REASON = "the learning run took longer than 20 minutes and was stopped";
/** T-0201's file cap is 2,000,000 code points; at most 4 bytes each. */
export const MAX_LEARNING_RESULT_BYTES = 8 * 1024 * 1024;
/** The most raw notes read for matching in one run, oldest gather runs first; past it the rest are left out and logged. */
export const MAX_EVIDENCE_NOTES = 5000;
// T-0208: the three skip sentences live in the shared contract, so the status page can tell them apart.
export { ALREADY_LEARNING, LEARNING_OFF, NOTHING_TO_LEARN };
/** T-0208 (DRM-1, T-0206 rt1 N2): the fixed words a skip is logged with, by equality on the runner's sentences. */
export function learningSkipWords(message: string): "learning off" | "already running" | "nothing new" | "not started" {
  if (message === LEARNING_OFF) return "learning off";
  if (message === ALREADY_LEARNING) return "already running";
  if (message === NOTHING_TO_LEARN) return "nothing new";
  return "not started";
}
/** The files a learning run's guarantees rest on: the permission rules and the learning skill. */
export const LEARNING_GUARDRAIL_PATHS: readonly string[] = [CLAUDE_SETTINGS_PATH, LEARNING_SKILL_PATH];

const NOT_STARTED = "The learning run did not start: ";
const NO_RESULT = "the session wrote no result file, so the learning run did not finish";
const NOT_FILE = "the result file is not a plain file";
const TOO_LARGE = "the result file is too large to read";
const INVALID = "the result file is not a valid learning result";
const FOLDER_EXISTS = "the learning run's folder already exists";
const FOLDER_LINKED = "the learning run's folder is not a plain folder inside the Zaki folder";
const BAD_RUN_ID = "the learning run's id is not valid";
/** BT-5h/T-0229: a learning run never starts while a skill dry run is going. */
const DRY_RUN_GOING = NOT_STARTED + "a skill dry run is going.";

export function checkLearningGuardrails(zakiFolder: string): Promise<string | null> {
  return checkTemplateGuardrails(zakiFolder, LEARNING_GUARDRAIL_PATHS, { title: "Learning", name: "learning run" });
}

/**
 * Makes learning-runs/{run id} one level at a time; each level's real path must be exactly where the plugin named it,
 * so a linked level is refused before the next is made. The run's folder must be new. Returns why not, or null.
 * (A copy of onboarding's makeRunFolder.)
 */
async function makeRunFolder(zakiFolder: string, runId: string): Promise<string | null> {
  if (!runIdSchema.safeParse(runId).success) return BAD_RUN_ID;
  const levels = [LEARNING_RESULTS_FOLDER, runId];
  try {
    const realRoot = await realpath(zakiFolder);
    for (let index = 0; index < levels.length; index++) {
      const current = path.join(zakiFolder, ...levels.slice(0, index + 1));
      try {
        await mkdir(current);
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
        if (index === levels.length - 1) return FOLDER_EXISTS;
      }
      const expected = path.join(realRoot, ...levels.slice(0, index + 1));
      if (path.relative(expected, await realpath(current)) !== "") return FOLDER_LINKED;
    }
  } catch (error) {
    return `the learning run's folder could not be made (${errorCode(error)})`;
  }
  return null;
}

/** A finished session's ending, with the parsed result when it succeeded. */
type LearningEnding = Ending & { result?: LearningResult };

/** The ending of a session that finished its turn: succeeded only when it left a valid result file of this run. */
async function endingFromResultFile(zakiFolder: string, runId: string, fs: StoreFs): Promise<LearningEnding> {
  const file = learningResultPath(zakiFolder, runId);
  try {
    // lstat never follows a link; a file with a second name is refused like a link.
    const stats = await fs.lstat(file);
    if (!stats.isFile() || stats.nlink !== 1) return failed(NOT_FILE);
    const read = await fs.readFileNoFollow(file, MAX_LEARNING_RESULT_BYTES);
    if (!read.isFile || read.nlink !== 1) return failed(NOT_FILE);
    if (read.bytes.length > MAX_LEARNING_RESULT_BYTES) return failed(TOO_LARGE);
    const parsed = parseLearningResult(read.bytes.toString("utf8"), runId);
    return parsed.ok ? { status: "succeeded", reason: null, result: parsed.result } : failed(INVALID);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return failed(NO_RESULT);
    return failed(`the result file could not be checked (${errorCode(error)})`);
  }
}

function usageOf(result: WaitResult | null): AgentUsage | null {
  const parsed = agentUsageSchema.safeParse(result?.final?.lastUsage);
  return parsed.success ? parsed.data : null;
}

const recordPathIn = (runsDir: string, runId: string) => path.join(runsDir, runIdSchema.parse(runId) + ".json");

/** The learning record in state/runs/{run id}.json, or null when the file is missing or is not one naming that run. */
async function readLearningRecordFile(store: RunsStoreDeps, runsDir: string, runId: string): Promise<LearningRecord | null> {
  try {
    const parsed = learningRecordSchema.safeParse(JSON.parse(await store.fs.readFile(recordPathIn(runsDir, runId))));
    return parsed.success && parsed.data.runId === runId ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Every learning record, oldest first. Raises when state/ resolves outside the Zaki folder. */
export async function listLearningRecords(store: RunsStoreDeps): Promise<LearningRecord[]> {
  const runsDir = await openStateDir(store, "runs", false);
  if (isRefusal(runsDir)) throw new Error(runsDir.reason);
  if (runsDir === null) return [];
  const records: LearningRecord[] = [];
  for (const name of [...(await store.fs.readdir(runsDir))].sort()) {
    if (!name.endsWith(".json")) continue;
    const runId = name.slice(0, -".json".length);
    if (!runIdSchema.safeParse(runId).success) continue;
    const found = await readLearningRecordFile(store, runsDir, runId);
    if (found !== null) records.push(found);
  }
  return records;
}

/** Records a learning run as running before its session starts. Returns why not, or null. */
async function startLearningRecord(store: RunsStoreDeps, input: { runId: string; model: string; episodes: number }): Promise<string | null> {
  const record = learningRecordSchema.parse({
    job: LEARNING_JOB,
    runId: input.runId,
    status: "running",
    failureReason: null,
    startedAt: store.now().toISOString(),
    endedAt: null,
    model: input.model,
    usage: null,
    episodes: input.episodes,
  });
  const runsDir = await openStateDir(store, "runs", true);
  if (isRefusal(runsDir)) return runsDir.reason;
  if (runsDir === null) return "state/runs could not be made";
  try {
    await store.fs.lstat(recordPathIn(runsDir, record.runId));
    return "the run already has a record";
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  await writeWhole(store, recordPathIn(runsDir, record.runId), JSON.stringify(record, null, 2) + "\n");
  return null;
}

/** Records how a learning run ended, once: an ended record is left as it is. */
async function finishLearningRecord(store: RunsStoreDeps, runId: string, ending: Ending, usage: AgentUsage | null, applied?: LearningAppliedCounts): Promise<void> {
  const runsDir = await openStateDir(store, "runs", false);
  if (isRefusal(runsDir)) throw new Error(runsDir.reason);
  const existing = runsDir === null ? null : await readLearningRecordFile(store, runsDir, runId);
  if (runsDir === null || existing === null) throw new Error(`no learning record for ${runId}`);
  if (existing.status !== "running") return;
  const reason = ending.status === "succeeded" ? null : (ending.reason?.trim() || "no reason given").slice(0, MAX_REASON_CHARS);
  const record = learningRecordSchema.parse({ ...existing, status: ending.status, failureReason: reason, endedAt: store.now().toISOString(), usage, ...(applied === undefined ? {} : { applied }) });
  await writeWhole(store, recordPathIn(runsDir, runId), JSON.stringify(record, null, 2) + "\n");
}

/** The start of the gather run in a run folder's name, in ms; NaN when it is not a run id. */
function runStartMs(run: string): number {
  if (!RUN_ID_PATTERN.test(run)) return Number.NaN;
  const s = run.slice(0, 16);
  return Date.parse(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}Z`);
}

/**
 * DRM-4 (T-0205's gotcha: hand in every note since the oldest open episode started): the raw notes of the gather runs
 * that started at or after `sinceMs`, oldest runs first, as matcher input. Only a plain folder and a plain file with
 * one name, inside the Zaki folder by real path, is read; a note is read whole up to the note cap and only its
 * frontmatter's link and source id leave here, never its text. A note that cannot be read is skipped and counted in
 * one log line with no path; at most MAX_EVIDENCE_NOTES are read.
 */
export async function listEvidenceNotes(zakiFolder: string, sinceMs: number, fs: StoreFs, log: (line: string) => void): Promise<NoteEvidence[]> {
  const sources = path.join(zakiFolder, "sources");
  let realSources: string;
  try {
    realSources = await fs.realpath(sources);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  // sources/ itself must be exactly where it is named, so a linked sources/ is never read.
  if (path.relative(path.join(await fs.realpath(zakiFolder), "sources"), realSources) !== "") return [];
  /** A level that is not a file and whose real path is exactly where it is named: a link resolves elsewhere. */
  const isPlainFolder = async (folder: string) => {
    try {
      const stats = await fs.lstat(folder);
      return !stats.isFile() && path.relative(path.join(realSources, path.relative(sources, folder)), await fs.realpath(folder)) === "";
    } catch {
      return false;
    }
  };
  /** A folder's names, or none when it cannot be listed (a file, a device, a folder gone since). */
  const namesIn = async (folder: string) => {
    try {
      return [...(await fs.readdir(folder))].sort();
    } catch {
      return [];
    }
  };
  const runs: { source: string; run: string }[] = [];
  for (const source of await namesIn(sources)) {
    if (!(await isPlainFolder(path.join(sources, source)))) continue;
    for (const run of await namesIn(path.join(sources, source))) {
      const start = runStartMs(run);
      if (!(start >= Math.floor(sinceMs / 1000) * 1000)) continue;
      if (await isPlainFolder(path.join(sources, source, run))) runs.push({ source, run });
    }
  }
  runs.sort((a, b) => (a.run < b.run ? -1 : a.run > b.run ? 1 : a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
  const notes: NoteEvidence[] = [];
  let skipped = 0;
  let cut = false;
  for (const { source, run } of runs) {
    for (const file of await namesIn(path.join(sources, source, run))) {
      if (!isValidNoteFileName(file)) continue;
      if (notes.length + skipped >= MAX_EVIDENCE_NOTES) {
        cut = true;
        break;
      }
      const rel = `sources/${source}/${run}/${file}`;
      try {
        const read = await fs.readFileNoFollow(path.join(sources, source, run, file), MAX_NOTE_BYTES);
        const parsed = read.isFile && read.nlink === 1 && read.bytes.length <= MAX_NOTE_BYTES ? parseRawNote(read.bytes.toString("utf8")) : null;
        const evidence = parsed !== null && parsed.ok ? noteEvidence(rel, parsed.fields) : null;
        if (evidence === null) skipped += 1;
        else notes.push(evidence);
      } catch {
        skipped += 1;
      }
    }
    if (cut) break;
  }
  if (skipped > 0) log(`zaki-paseo: learning evidence skipped ${skipped} note${skipped === 1 ? "" : "s"} that could not be read`);
  if (cut) log(`zaki-paseo: learning evidence read the first ${MAX_EVIDENCE_NOTES} notes and left the rest out`);
  return notes;
}

interface ListedLearningEpisode extends EpisodeStoreMeta {
  readonly episode: LearningEpisode;
}
const learningEpisodes: EpisodeParser<ListedLearningEpisode> = (text) => {
  const parsed = parseEpisodeFile(text);
  if (!parsed.ok) return null;
  const { id, status, started, last_turn, steps, files_written, last_reply, close_by, verdict } = parsed.episode;
  return { id, sessionId: parsed.episode.session, started, episode: { id, status, started, last_turn, steps, files_written, last_reply, close_by, verdict } };
};

/** Every episode that parses, with the fields a learning run reads. Raises when the store refuses. */
export async function readLearningEpisodes(zakiFolder: string): Promise<LearningEpisode[]> {
  const listing = await listEpisodes(zakiFolder, learningEpisodes);
  if (!listing.ok) throw new Error(`the episodes could not be read (${listing.reason})`);
  return listing.episodes.map((listed) => listed.meta.episode);
}

/** BT-5h/T-0229: what a run carries from its request to the card after it. */
interface Drafting extends SkillDraftsDueRead {
  settings: ZakiSettings;
  paseo: LearningPaseo;
}

export interface LearningRunner {
  startLearning(input: unknown, paseo: LearningPaseo): Promise<StartLearningOutput>;
  /** T-0208: the scheduler's question before the quiet wait: the refusal Learn now would give for a run going, learning off or nothing new. */
  precheck(): Promise<{ ok: true } | { ok: false; message: string }>;
  latestLearning(input: unknown): Promise<LatestLearningOutput>;
  /** Resolves once the current run, if any, has recorded its ending. */
  settled(): Promise<void>;
}

export function createLearningRunner(deps: LearningRunnerDeps): LearningRunner {
  // The run in flight, registered before the first await of a start, so a second start in the same tick finds it.
  let inFlight: Promise<void> | null = null;
  // Runs left as running by a previous process are recorded failed (interrupted) once, before this process's first
  // start or latest read, so the sweep never sees a run of this process.
  let startup: Promise<void> | null = null;
  const ready = () => (startup ??= sweep());

  const storeAt = (zakiFolder: string): RunsStoreDeps => ({ zakiFolder, now: deps.now, fs: deps.storeFs });

  async function folderOf(): Promise<{ ok: true; settings: ZakiSettings; folder: string } | { ok: false; message: string }> {
    const read = await deps.readSettings();
    if (!read.ok) return { ok: false, message: read.message };
    const where = deps.resolveFolder(read.settings);
    if (!where.ok) return { ok: false, message: where.message };
    return { ok: true, settings: read.settings, folder: where.folder };
  }

  /**
   * BT-5h/T-0229: why a learning run may not start because of a dry run, or null. The shared runner's own sweep runs
   * first (T-0242 ruling: never the store's sweep on its own), so a record a stopped process left running never blocks.
   */
  async function dryRunGoing(folder: string): Promise<string | null> {
    try {
      await deps.dryRuns.sweepStale(folder);
      return (await listDryRunRecords(storeAt(folder))).some((found) => found.status === "running") ? DRY_RUN_GOING : null;
    } catch (error) {
      return NOT_STARTED + `the dry run records could not be read (${errorCode(error)})`;
    }
  }

  /**
   * DRM-1 (T-0208): the episodes a run would read, or null when there is nothing new (somethingNew, the one predicate
   * the scheduler's skip shares) or no open episode to hand the session. T-0214 (TTY-6): a pending head start (notes
   * picked, so me.md is confirmed and this setup has not done one) is work on its own, with or without open episodes.
   */
  async function newWork(folder: string): Promise<{ episodes: LearningEpisode[]; headStart: string[] } | null> {
    const episodes = await deps.readEpisodes(folder);
    const since = await deps.lastSuccess(folder);
    const headStart = await deps.headStartNotes(folder);
    const fresh = somethingNew(episodes, since, await deps.correctionsChangedAt(folder), deps.now());
    const selected = selectLearningEpisodes(episodes, since);
    if (headStart.length === 0 && (!fresh || selected.length === 0)) return null;
    return { episodes: selected, headStart };
  }

  async function finish(store: RunsStoreDeps, runId: string, ending: Ending, usage: AgentUsage | null, applied?: LearningAppliedCounts) {
    try {
      await finishLearningRecord(store, runId, ending, usage, applied);
    } catch (error) {
      deps.log(`zaki-paseo: learning run ${runId} ending not recorded (${errorCode(error)})`);
    }
  }

  async function runToEnd(handle: AgentHandle, store: RunsStoreDeps, runId: string, episodes: readonly string[], headStartNotes: readonly string[], drafting: Drafting) {
    // One judge per run, so the cap on soft refusals counts this run only.
    const judge = learningJudge({ zakiFolder: store.zakiFolder, runId });
    const outcome = await driveSession<LearningEnding>(handle, {
      runId,
      now: deps.now,
      timeLimitMs: deps.timeLimitMs,
      timeoutReason: LEARNING_TIMEOUT_REASON,
      pause: deps.pause,
      log: deps.log,
      judge: async (request) => {
        try {
          return await judge(request);
        } catch (error) {
          return { allow: false, reason: "the request could not be checked: " + describe(error) };
        }
      },
      allowResponse,
      denyResponse: learningDenyResponse,
      onIdle: () => endingFromResultFile(store.zakiFolder, runId, deps.storeFs),
    });
    let ending: Ending = { status: outcome.ending.status, reason: outcome.ending.reason };
    let appliedCounts: LearningAppliedCounts | undefined;
    let drafts: readonly KeptSkillDraft[] = [];
    const result = "result" in outcome.ending ? outcome.ending.result : undefined;
    // AGT-4, DRM-2: apply only after a run that ended succeeded with a parsed result; never otherwise.
    if (ending.status === "succeeded" && result !== undefined) {
      try {
        const applied = await deps.apply({ zakiFolder: store.zakiFolder, runId, result, episodes, headStartNotes, skillDraftsDue: drafting.due, taskTypeParents: drafting.parents });
        appliedCounts = applied.applied;
        drafts = applied.drafts ?? [];
        if (!applied.ok) ending = failed(applied.reason);
      } catch (error) {
        ending = failed(`what the learning run found could not be applied (${errorCode(error)})`);
      }
    } else if (ending.status === "succeeded") {
      ending = failed(INVALID);
    }
    await finish(store, runId, ending, usageOf(outcome.result), appliedCounts);
    // LRN-3 (BT-5h/T-0229): only after the record is finished (T-0242's dry run refuses while a learning record says
    // running), only after a run that succeeded, and only for the one draft of a type the request named due.
    const draft = drafts.at(0);
    const due = draft === undefined ? undefined : drafting.due.find((entry) => entry.slug === draft.task_type);
    if (ending.status !== "succeeded" || draft === undefined || due === undefined) return;
    try {
      await deps.draftCard({ zakiFolder: store.zakiFolder, settings: drafting.settings, draft, due, paseo: drafting.paseo });
    } catch (error) {
      deps.log(`zaki-paseo: learning run ${runId} kept no skill card (${errorCode(error)})`);
    }
  }

  /** Everything up to the session's creation; on success the run continues detached. */
  async function begin(paseo: LearningPaseo, detach: (done: Promise<void>) => void): Promise<StartLearningOutput> {
    const refuse = (message: string): StartLearningOutput => ({ ok: false, message });
    await ready();
    const where = await folderOf();
    if (!where.ok) return refuse(where.message);
    const { settings, folder } = where;
    // DRM-1: "switched off" is Learn from my work (Part L planning note); Learn now keeps this skip.
    if (!settings.learnFromWork) return refuse(LEARNING_OFF);
    const dryRun = await dryRunGoing(folder);
    if (dryRun !== null) return refuse(dryRun);
    const guardrail = await deps.checkGuardrails(folder);
    if (guardrail !== null) return refuse(guardrail);
    const found = await newWork(folder);
    if (found === null) return refuse(NOTHING_TO_LEARN);
    const { episodes: selected, headStart } = found;
    const oldestStart = Math.min(...selected.map((episode) => Date.parse(episode.started)));
    // T-0214: a head-start run with no open episode matches no evidence.
    const notes = selected.length === 0 ? [] : await listEvidenceNotes(folder, oldestStart, deps.storeFs, deps.log);
    const matched = new Map(matchNotes(selected, notes).map((pair) => [pair.episodeId, pair.notes]));
    const episodes = [];
    for (const episode of selected) {
      const month = episodeMonthOf(episode.started);
      if (month === null) return refuse(NOT_STARTED + "an episode's start is not a date");
      episodes.push({ id: episode.id, month, notes: matched.get(episode.id) ?? [] });
    }
    // SRC-12 (T-0126): before the run folder or a session exists, so a refused folder leaves nothing behind.
    const work = await deps.prepareWorkFolder(folder);
    if (!work.ok) return refuse(work.message);
    const runId = newRunId(deps.now(), deps.randomBytes(4));
    // LRN-1 (BT-5h/T-0229): worked out once; the request prints this value and apply judges drafts against it.
    const dueRead = await deps.skillDraftsDue(folder);
    const questions = await deps.readQuestions(folder);
    const built = deps.buildRequest({ settings, runId, zakiFolder: folder, cwd: work.folder, episodes, headStartNotes: headStart, skillDraftsDue: dueRead.due, questions, env: deps.env });
    if (!built.ok) return refuse(built.message);
    // T-0214 rt1 S2: a head-start try is counted before its session exists, so a run that never ends well still spends
    // one of HEAD_START_TRIES; a try that cannot be counted starts nothing.
    if (headStart.length > 0) {
      try {
        await deps.recordHeadStartTry(folder);
      } catch (error) {
        return refuse(NOT_STARTED + `the head start could not be counted (${errorCode(error)})`);
      }
    }
    const folderProblem = await makeRunFolder(folder, runId);
    if (folderProblem !== null) return refuse(NOT_STARTED + folderProblem);
    const store = storeAt(folder);
    const opened = await startLearningRecord(store, { runId, model: settings.models.learning, episodes: episodes.length });
    if (opened !== null) return refuse("The learning run could not be recorded: " + opened);
    // From here a record exists, so every path ends in exactly one finish.
    let handle: AgentHandle;
    try {
      handle = await paseo.agents.create(built.request);
    } catch (error) {
      const reason = "the session could not be started: " + describe(error);
      await finish(store, runId, failed(reason), null);
      return refuse(NOT_STARTED + reason);
    }
    detach(runToEnd(handle, store, runId, episodes.map((episode) => episode.id), headStart, { ...dueRead, settings, paseo }));
    return { ok: true, runId };
  }

  async function startLearning(input: unknown, paseo: LearningPaseo): Promise<StartLearningOutput> {
    learnInputSchema.parse(input);
    if (inFlight) return { ok: false, message: ALREADY_LEARNING };
    let release: () => void = () => {};
    const entry = new Promise<void>((resolve) => (release = resolve));
    inFlight = entry;
    let detached = false;
    const clear = () => {
      if (inFlight === entry) inFlight = null;
      release();
    };
    return begin(paseo, (done) => {
      detached = true;
      void done.catch((error) => deps.log("zaki-paseo: learning run stopped: " + describe(error))).finally(clear);
    })
      .catch((error): StartLearningOutput => ({ ok: false, message: NOT_STARTED + describe(error) }))
      .finally(() => {
        if (!detached) clear();
      });
  }

  async function latestLearning(input: unknown): Promise<LatestLearningOutput> {
    learnInputSchema.parse(input);
    await ready();
    const where = await folderOf();
    if (!where.ok) return { ok: false, message: where.message };
    try {
      const records = await listLearningRecords(storeAt(where.folder));
      // DRM-6 (T-0208): the next night from the same clock rule the scheduler keeps; none while learning is off.
      const nextAt = where.settings.learnFromWork ? nextLearningAt(deps.now(), await deps.readNight(where.folder), deps.timeZone).toISOString() : null;
      return { ok: true, record: records.at(-1) ?? null, running: inFlight !== null, nextAt };
    } catch (error) {
      return { ok: false, message: "The learning records could not be read: " + describe(error) };
    }
  }

  async function sweep(): Promise<void> {
    try {
      const where = await folderOf();
      if (!where.ok) return deps.log("zaki-paseo: interrupted learning runs not checked: " + where.message);
      const store = storeAt(where.folder);
      for (const found of await listLearningRecords(store)) {
        if (found.status === "running") await finish(store, found.runId, failed(INTERRUPTED_REASON), null);
      }
    } catch (error) {
      deps.log("zaki-paseo: interrupted learning runs not checked: " + describe(error));
    }
  }

  /**
   * T-0208: the same checks, in the same order, as a start makes before its guardrail check. Nothing is written but what
   * the shared dry-run runner's sweep writes: dry-run records a stopped process left running, marked failed (rt1 N-1).
   */
  async function precheck(): Promise<{ ok: true } | { ok: false; message: string }> {
    if (inFlight) return { ok: false, message: ALREADY_LEARNING };
    try {
      await ready();
      const where = await folderOf();
      if (!where.ok) return { ok: false, message: where.message };
      if (!where.settings.learnFromWork) return { ok: false, message: LEARNING_OFF };
      const dryRun = await dryRunGoing(where.folder);
      if (dryRun !== null) return { ok: false, message: dryRun };
      if ((await newWork(where.folder)) === null) return { ok: false, message: NOTHING_TO_LEARN };
      return { ok: true };
    } catch (error) {
      return { ok: false, message: NOT_STARTED + describe(error) };
    }
  }

  return {
    startLearning,
    precheck,
    latestLearning,
    settled: async () => {
      await inFlight;
    },
  };
}

const NO_PLUGIN_ROOT = "Zaki could not find the plugin's own folder, so it cannot check that the Zaki folder setting is safe.";

/** The runner's dependencies in the running plugin: settings read fresh, the real folder rules. */
export function createLearningDeps(
  settings: ZakiSettingsHandle,
  pluginRoot: () => InstallFolder,
  home: string,
  recorder: Pick<EpisodeRecorder, "updateLearned">,
  dryRuns: Pick<DryRunRunner, "run" | "sweepStale">,
): LearningRunnerDeps {
  const applyDeps = nodeApplyDeps(recorder, (line) => console.error(line));
  return {
    readSettings: () => readZakiSettings(settings),
    resolveFolder: (current) => {
      const root = pluginRoot();
      return root.ok ? resolveZakiFolder(current.folder, { home, pluginRoot: root.root }) : { ok: false, message: `${NO_PLUGIN_ROOT} ${root.reason}` };
    },
    buildRequest: buildLearningRequest,
    now: () => new Date(),
    randomBytes: (count) => cryptoRandomBytes(count),
    env: process.env,
    storeFs: nodeStoreFs,
    timeLimitMs: LEARNING_TIME_LIMIT_MS,
    log: (line) => console.error(line),
    checkGuardrails: checkLearningGuardrails,
    prepareWorkFolder: (folder) =>
      prepareWorkFolder({ zakiFolder: folder, appData: appDataFor(process.platform, home), job: "learning", title: "Learning", log: (line) => console.error(line) }),
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    readEpisodes: readLearningEpisodes,
    // T-0207: the last successful run's start, from state/learning.json; a file that cannot be read refuses the run.
    lastSuccess: (folder) => readLastSuccess(folder),
    // T-0207: writes what the check keeps, closes past-due episodes, then moves the cursor.
    apply: (input) => applyLearning(input, applyDeps),
    // T-0208: "something new" reads when the corrections file last changed; no file is no change.
    correctionsChangedAt: async (folder) => {
      try {
        return (await lstat(path.join(folder, "know-how", "corrections.md"))).mtime.toISOString();
      } catch (error) {
        if (errorCode(error) === "ENOENT") return null;
        throw error;
      }
    },
    readNight: (folder) => readLearningNight(folder),
    // T-0214 (TTY-6): only with a confirmed me.md, once per setup, his sent notes of the last 30 days.
    headStartNotes: (folder) => pickHeadStartNotes(folder, nodeHeadStartDeps()),
    recordHeadStartTry: (folder) => recordHeadStartTry(folder),
    // BT-5h/T-0229: the due list, the daemon's one dry-run runner, and the card after a run that kept a draft.
    skillDraftsDue: (folder) => readSkillDraftsDue(folder, nodeDueDeps((line) => console.error(line))),
    dryRuns,
    draftCard: (input) => cardFromDraft(input, nodeDraftCardDeps(dryRuns, (line) => console.error(line))),
    // BT-5i/T-0256 (INT-1): a questions file, episodes or forgotten chats that cannot be read list none, with one fixed line.
    readQuestions: async (folder) => {
      const read = await readOpenQuestions(folder);
      if (read.ok) return read.questions;
      console.error("zaki-paseo: learning run lists no question: the questions file cannot be read");
      return [];
    },
  };
}

/**
 * Registers Learn now and the latest learning read; the handler's own `paseo` starts the session. T-0206 rt1 N2
 * (T-0208): a Learn now that is refused is logged with fixed words only.
 */
export function registerLearningRpcs(server: Pick<PluginServerContext, "handle">, runner: LearningRunner, log: (line: string) => void = (line) => console.error(line)): void {
  server.handle(startLearningRpc, async (input, context) => {
    const answer = await runner.startLearning(input, context.paseo);
    if (!answer.ok) log("zaki-paseo: learn now skipped: " + learningSkipWords(answer.message));
    return answer;
  });
  server.handle(latestLearningRpc, (input) => runner.latestLearning(input));
}
