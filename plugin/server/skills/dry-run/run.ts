// One dry run end to end (BT-5h/T-0242: LRN-3, LRN-8, AGT-4; critical paths 2 and 5). T-0225 built the request
// (request.ts), the judge (permission.ts) and the run folder (work-folder.ts, prepareDryRunFolder); this runs them in
// order and keeps the record. One run at a time per runner; the caller (T-0229) keeps one runner per daemon and calls
// run after a learning run that kept a draft, then waits for its answer.
//
// The order inside a run: a second run while one is in flight is refused before the first await; dry-run records left
// running by a stopped process are marked interrupted; a learning record that says running refuses; the draft's
// files (T-0221's {name, text}, mapped to T-0225's {path, content}) are checked; the episode must parse, be closed
// and have an outcome; its listed files; the run folder outside the Zaki folder; the request; the running record in
// state/runs/{run id}.json; then the session, every permission request answered by the dry-run judge. A refusal before
// the record writes no record of its own and returns none (the sweep before it may have marked stale ones). From the
// record on, every path ends in one finish of it; when that write fails the record is left running for the next sweep.
//
// RT1 B1: a sweep and a run's start take turns (one chain per runner), so a sweep reads the in-flight run id only
// after any start that began before it has written its record, and never marks the live run.
//
// AGT-4: the output is read only after the session ends idle, and only from output.md directly in the run folder by
// real path, a plain file with one name, at most 64 KiB, valid UTF-8, opened without following a link. The output's
// text goes back to the caller only; the record keeps its size in bytes and the session's usage (LRN-8), never its
// text, and no log line holds it. A failed run changes nothing in the Zaki folder but its record. Run folders under
// app data stay after the run (accepted for now, T-0225's note).
import { randomBytes as cryptoRandomBytes } from "node:crypto";
import path from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { EPISODE_ID_PATTERN } from "../../../shared/episode-id";
import { agentUsageSchema, newRunId, type AgentUsage } from "../../../shared/gather";
import type { LearnedSkillFile } from "../../../shared/learned-skill";
import type { ZakiSettings } from "../../../shared/settings";
import type { EnvLike } from "../../env-guard";
import { parseEpisodeFile } from "../../episodes/format";
import { listEpisodes, type EpisodeParser, type EpisodeStoreMeta } from "../../episodes/store";
import { errorCode } from "../../gather/notes";
import { listLearningRecords } from "../../learning/run";
import { allowResponse, nodeWriteCheckFs, type WriteCheckFs } from "../../permission-checks";
import { finishDryRunRecord, nodeStoreFs, startDryRunRecord, sweepStaleDryRuns, type DryRunEnding, type DryRunRecord, type RunsStoreDeps, type StoreFs } from "../../runs-store";
import { describe, driveSession, failed, type AgentHandle, type Ending, type WaitResult } from "../../session-loop";
import { appDataFor, prepareDryRunFolder, type DryRunFolderResult, type PrepareDryRunFolderInput } from "../../work-folder";
import { dryRunDenyResponse, dryRunJudge } from "./permission";
import { buildDryRunRequest, checkDraftFiles, DRY_RUN_MAX_OUTPUT_BYTES, dryRunListedFiles, dryRunOutputPath, type DraftFile, type DryRunEpisode } from "./request";

type Paseo = PluginHandlerContext["paseo"];
/** The part of the handler context's `paseo` a dry run uses. */
export type DryRunPaseo = { agents: Pick<Paseo["agents"], "create"> };

/** The dry run's time limit: a ceiling, as the learning run's (the orchestrator's ruling, 2026-12-13). */
export const DRY_RUN_TIME_LIMIT_MS = 20 * 60 * 1000;
export const DRY_RUN_TIMEOUT_REASON = "the dry run took longer than 20 minutes and was stopped";

/** The episode fields a dry run reads. */
export type DryRunFoundEpisode = DryRunEpisode & { status: "open" | "closed" };
export type FindEpisodeResult = { ok: true; episode: DryRunFoundEpisode } | { ok: false; message: string };

export interface DryRunInput {
  /** The resolved Zaki folder, already checked by the folder rules (SET-3). */
  zakiFolder: string;
  settings: ZakiSettings;
  episodeId: string;
  /** The rendered draft (T-0221's check answer): SKILL.md and its reference files. */
  files: readonly LearnedSkillFile[];
}

/**
 * ok: the record says succeeded and `output` is the output file's text. Not ok: a fixed sentence, and the record when
 * one was written (null when the run was refused before it, or when its ending could not be recorded: that record is
 * left running, and the next sweep marks it interrupted).
 */
export type DryRunOutcome = { ok: true; record: DryRunRecord; output: string } | { ok: false; record: DryRunRecord | null; message: string };

export interface DryRunRunnerDeps {
  now(): Date;
  randomBytes(count: number): Uint8Array;
  env: EnvLike;
  storeFs: StoreFs;
  /** appDataFor's answer for this machine. */
  appData: string;
  timeLimitMs: number;
  log(line: string): void;
  pause(ms: number): Promise<void>;
  /** findDryRunEpisode in the running plugin. */
  findEpisode(zakiFolder: string, episodeId: string): Promise<FindEpisodeResult>;
  /** prepareDryRunFolder in the running plugin. */
  prepareFolder(input: PrepareDryRunFolderInput): Promise<DryRunFolderResult>;
  /** The file checks the judge and the output read use; the real ones unless a test faults one. */
  judgeFs?: WriteCheckFs;
}

export interface DryRunRunner {
  run(input: DryRunInput, paseo: DryRunPaseo): Promise<DryRunOutcome>;
  /**
   * Marks dry-run records left running by a stopped process failed (interrupted), never the run in flight in this
   * runner. T-0229's learning guard calls this, on the same runner, before it checks for a running dry run.
   */
  sweepStale(zakiFolder: string): Promise<string[]>;
}

const NOT_STARTED = "The dry run did not start: ";
const ALREADY = "A dry run is already going. Wait for it to finish before you start another.";
const LEARNING_GOING = NOT_STARTED + "a learning run is going.";
const BAD_EPISODE_ID = NOT_STARTED + "the episode id is not valid.";
const EPISODE_OPEN = NOT_STARTED + "the episode is still open.";
const NO_OUTCOME = NOT_STARTED + "the episode has no outcome yet.";
const NOT_LISTED = NOT_STARTED + "the episode's files could not be listed.";
const FAILED = "The dry run did not finish; its record says why.";
const NOT_RECORDED = "The dry run's ending could not be recorded.";

const NO_OUTPUT = "the session wrote no output file, so the dry run did not finish";
const EMPTY = "the output file is empty";
const NOT_FILE = "the output file is not a plain file";
const NOT_IN_FOLDER = "the output file is not directly in the dry run's folder";
const TOO_LARGE = "the output file is too large to read";
const NOT_TEXT = "the output file is not valid text";

interface ListedDryRunEpisode extends EpisodeStoreMeta {
  readonly episode: DryRunFoundEpisode;
}
const dryRunEpisodes: EpisodeParser<ListedDryRunEpisode> = (text) => {
  const parsed = parseEpisodeFile(text);
  if (!parsed.ok) return null;
  const { id, status, started, brain_pages, outcome } = parsed.episode;
  return { id, sessionId: parsed.episode.session, started, episode: { id, status, started, brain_pages, outcome } };
};

/** One episode by id, from the episode store: only a file that parses, in the month its start names, counts. */
export async function findDryRunEpisode(zakiFolder: string, episodeId: string): Promise<FindEpisodeResult> {
  const listing = await listEpisodes(zakiFolder, dryRunEpisodes);
  if (!listing.ok) return { ok: false, message: NOT_STARTED + "the episodes could not be read." };
  const found = listing.episodes.filter((listed) => listed.meta.id === episodeId);
  if (found.length === 0) return { ok: false, message: NOT_STARTED + "the episode was not found." };
  if (found.length > 1) return { ok: false, message: NOT_STARTED + "the episode was found twice." };
  return { ok: true, episode: found[0].meta.episode };
}

/** A finished session's ending, with the output's text when it was read. */
type DryRunSessionEnding = Ending & { output?: string; bytes?: number };

/** Whether two real paths name the same folder. */
const samePath = (a: string, b: string) => path.relative(a, b) === "";

/** The ending of a session that finished its turn: succeeded only when its output file passes every check (AGT-4). */
async function endingFromOutput(runFolder: string, realRunFolder: string, store: StoreFs): Promise<DryRunSessionEnding> {
  const file = dryRunOutputPath(runFolder);
  try {
    // The run folder must still be the one the plugin made, by real path, before and after the read.
    const inPlace = async () => samePath(realRunFolder, await store.realpath(runFolder));
    if (!(await inPlace())) return failed(NOT_IN_FOLDER);
    // lstat never follows a link; a file with a second name is refused like a link.
    const stats = await store.lstat(file);
    if (!stats.isFile() || stats.nlink !== 1) return failed(NOT_FILE);
    const read = await store.readFileNoFollow(file, DRY_RUN_MAX_OUTPUT_BYTES);
    if (!read.isFile || read.nlink !== 1) return failed(NOT_FILE);
    if (!(await inPlace())) return failed(NOT_IN_FOLDER);
    if (read.bytes.length > DRY_RUN_MAX_OUTPUT_BYTES) return failed(TOO_LARGE);
    if (read.bytes.length === 0) return failed(EMPTY);
    let output: string;
    try {
      output = new TextDecoder("utf-8", { fatal: true }).decode(read.bytes);
    } catch {
      return failed(NOT_TEXT);
    }
    return { status: "succeeded", reason: null, output, bytes: read.bytes.length };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return failed(NO_OUTPUT);
    return failed(`the output file could not be checked (${errorCode(error)})`);
  }
}

function usageOf(result: WaitResult | null): AgentUsage | null {
  const parsed = agentUsageSchema.safeParse(result?.final?.lastUsage);
  return parsed.success ? parsed.data : null;
}

const refused = (message: string): DryRunOutcome => ({ ok: false, record: null, message });

export function createDryRunRunner(deps: DryRunRunnerDeps): DryRunRunner {
  // Set before the first await of a run, so a second run in the same tick finds it.
  let inFlight = false;
  // The run id of the run in flight, set before its record is written, so a sweep never marks it.
  let currentRunId: string | null = null;
  // Sweeps and record starts run one after another, so a sweep never lists records while a start writes one (RT1 B1).
  let turns: Promise<unknown> = Promise.resolve();
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = turns.then(work, work);
    turns = next.catch(() => undefined);
    return next;
  }
  // RT1 N4: a log line that cannot be written never changes how a run ends.
  const log = (line: string) => {
    try {
      deps.log(line);
    } catch {
      // Nothing to do: the record says how the run ended.
    }
  };
  /** Marks stale dry-run records, never the run in flight, read inside the turn (ruling (a), RT1 B1). */
  const sweep = (store: RunsStoreDeps) => inTurn(() => sweepStaleDryRuns(store, currentRunId));

  const storeAt = (zakiFolder: string): RunsStoreDeps => ({ zakiFolder, now: deps.now, fs: deps.storeFs });

  async function finish(store: RunsStoreDeps, runId: string, ending: Ending, usage: AgentUsage | null, read?: { output: string; bytes: number }): Promise<DryRunOutcome> {
    const recorded: DryRunEnding = { status: ending.status, reason: ending.reason, usage, outputBytes: read?.bytes ?? null };
    let record: DryRunRecord;
    try {
      record = await finishDryRunRecord(store, runId, recorded);
    } catch (error) {
      log(`zaki-paseo: dry run ${runId} ending not recorded (${errorCode(error)})`);
      return { ok: false, record: null, message: NOT_RECORDED };
    }
    // The answer is the record's: output goes back only when the record says succeeded.
    return record.status === "succeeded" && read !== undefined ? { ok: true, record, output: read.output } : { ok: false, record, message: FAILED };
  }

  async function runToEnd(handle: AgentHandle, store: RunsStoreDeps, runId: string, scope: Parameters<typeof dryRunJudge>[0]): Promise<DryRunOutcome> {
    // One judge per run, so the cap on soft refusals counts this run only.
    const judge = dryRunJudge(scope, deps.judgeFs ?? nodeWriteCheckFs);
    const outcome = await driveSession<DryRunSessionEnding>(handle, {
      runId,
      now: deps.now,
      timeLimitMs: deps.timeLimitMs,
      timeoutReason: DRY_RUN_TIMEOUT_REASON,
      pause: deps.pause,
      log,
      judge: async (request) => {
        try {
          return await judge(request);
        } catch (error) {
          return { allow: false, reason: `the request could not be checked (${errorCode(error)})` };
        }
      },
      allowResponse,
      denyResponse: dryRunDenyResponse,
      onIdle: () => endingFromOutput(scope.runFolder, scope.realRunFolder, deps.storeFs),
    });
    const ending = outcome.ending as DryRunSessionEnding;
    const read = ending.status === "succeeded" && ending.output !== undefined && ending.bytes !== undefined ? { output: ending.output, bytes: ending.bytes } : undefined;
    // AGT-4: an ending called succeeded without a read output is not one.
    const recorded: Ending = ending.status === "succeeded" && read === undefined ? failed(NO_OUTPUT) : { status: ending.status, reason: ending.reason };
    return finish(store, runId, recorded, usageOf(outcome.result), read);
  }

  async function begin(input: DryRunInput, paseo: DryRunPaseo): Promise<DryRunOutcome> {
    const store = storeAt(input.zakiFolder);
    try {
      await sweep(store);
      if ((await listLearningRecords(store)).some((found) => found.status === "running")) return refused(LEARNING_GOING);
    } catch (error) {
      return refused(NOT_STARTED + `its records could not be read (${errorCode(error)}).`);
    }
    const files: DraftFile[] = input.files.map((file) => ({ path: file.name, content: file.text }));
    const draft = checkDraftFiles(files);
    if (!draft.ok) return refused(draft.message);
    if (!EPISODE_ID_PATTERN.test(input.episodeId)) return refused(BAD_EPISODE_ID);
    const found = await deps.findEpisode(input.zakiFolder, input.episodeId);
    if (!found.ok) return refused(found.message);
    if (found.episode.status !== "closed") return refused(EPISODE_OPEN);
    if (found.episode.outcome === null || found.episode.outcome.trim() === "") return refused(NO_OUTCOME);
    const listed = dryRunListedFiles(found.episode);
    if (listed === null) return refused(NOT_LISTED);
    const runId = newRunId(deps.now(), deps.randomBytes(4));
    const prepared = await deps.prepareFolder({ zakiFolder: input.zakiFolder, appData: deps.appData, runId, files, log });
    if (!prepared.ok) return refused(prepared.message);
    const built = buildDryRunRequest({ settings: input.settings, runId, zakiFolder: input.zakiFolder, cwd: prepared.folder, episodeId: input.episodeId, listed, env: deps.env });
    if (!built.ok) return refused(built.message);
    let opened: Awaited<ReturnType<typeof startDryRunRecord>>;
    try {
      opened = await inTurn(() => {
        // In the same turn as the write, so a sweep sees either no record or this id as in flight.
        currentRunId = runId;
        return startDryRunRecord(store, { runId, model: input.settings.models.learning, episodeId: input.episodeId });
      });
    } catch (error) {
      return refused(`The dry run could not be recorded (${errorCode(error)}).`);
    }
    if (!opened.ok) return refused("The dry run could not be recorded: " + opened.reason);
    // From here a record exists, so every path ends in exactly one finish.
    let handle: AgentHandle;
    try {
      handle = await paseo.agents.create(built.request);
    } catch (error) {
      return finish(store, runId, failed("the session could not be started: " + describe(error)), null);
    }
    return runToEnd(handle, store, runId, { zakiFolder: input.zakiFolder, listed, runFolder: prepared.folder, realRunFolder: prepared.realFolder });
  }

  async function run(input: DryRunInput, paseo: DryRunPaseo): Promise<DryRunOutcome> {
    if (inFlight) return refused(ALREADY);
    inFlight = true;
    try {
      return await begin(input, paseo);
    } catch (error) {
      // Only a step before the record can raise here: runToEnd and finish catch their own failures and log safely.
      return refused(NOT_STARTED + `something could not be checked (${errorCode(error)}).`);
    } finally {
      inFlight = false;
      currentRunId = null;
    }
  }

  return {
    run,
    sweepStale: (zakiFolder) => sweep(storeAt(zakiFolder)),
  };
}

/**
 * The runner's dependencies in the running plugin (BT-5i/T-0261: moved here from index.server.ts so a test drives the
 * real wiring, T-0266 rt1 S1): each run's own folder under this machine's app-data folder, with the mcp__* deny.
 */
export function createDryRunDeps(home: string): DryRunRunnerDeps {
  return {
    now: () => new Date(),
    randomBytes: (count) => cryptoRandomBytes(count),
    env: process.env,
    storeFs: nodeStoreFs,
    appData: appDataFor(process.platform, home),
    timeLimitMs: DRY_RUN_TIME_LIMIT_MS,
    log: (line) => console.error(line),
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    findEpisode: findDryRunEpisode,
    prepareFolder: prepareDryRunFolder,
  };
}
