// One compile run end to end (BT-2/T-0057: CMP-1, CMP-2, CMP-4, CMP-5, CMP-9, AGT-3, AGT-4, AGT-7,
// AGT-8, AGT-9). Compile now starts at most one background session at a time. Before the session
// the plugin snapshots every page; after it, the plugin checks each page the session touched
// (CMP-4, CMP-5), records the run (CMP-9), and adds the handed gather runs to the ledger only when
// the run is recorded succeeded (CMP-2). The plugin answers the session's permission requests
// under the compile rule (T-0056) through the shared session loop. A session that ends idle has
// succeeded only when it wrote a valid result file last (T-0076); the page check can still fail it.
// After every compile whose session ran, plugin code works out brain health and saves it; the next
// compile is handed its stale and orphan pages (T-0060: CMP-10).
import { randomBytes as cryptoRandomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { compileInputSchema, latestCompileRpc, startCompileRpc, type LatestCompileOutput, type StartCompileOutput } from "../../shared/compile-rpc";
import { agentUsageSchema, newRunId, type AgentUsage } from "../../shared/gather";
import type { ZakiSettings } from "../../shared/settings";
import type { EnvLike } from "../env-guard";
import { errorCode } from "../gather/notes";
import { resolveZakiFolder, type FolderCheck } from "../folder";
import { checkTemplateGuardrails } from "../guardrails";
import { computeHealth, pagesToFixFrom, readHealth, writeHealth } from "../brain/health";
import type { InstallFolder } from "../install-folder";
import { allowResponse } from "../permission-checks";
import { INTERRUPTED_REASON, listRuns, nodeStoreFs, type RunsStoreDeps, type StoreFs } from "../runs-store";
import { describe, driveSession, failed, type AgentHandle, type Ending, type WaitResult } from "../session-loop";
import { readZakiSettings, type ZakiSettingsHandle, type ZakiSettingsRead } from "../settings";
import { CLAUDE_SETTINGS_PATH } from "../templates/claude-settings";
import { COMPILE_SKILL_PATH } from "../templates/compile-skill";
import { readTypeIds } from "../ontology/read";
import { checkPages, invalidPagesReason, snapshotPages, type PageSnapshot } from "./check";
import { finishCompileRecord, listCompileRecords, pendingGatherRuns, readLedger, recordCompileTasks, startCompileRecord, writeLedger } from "./ledger";
import { compileDenyResponse, judgeCompilePermission } from "./permission";
import { buildCompileRequest, type CompileRequestInput, type CompileRequestResult } from "./request";
import { endingFromResult, makeResultFolder, type CompileEnding } from "./result";
import { ingestDrafts, readActiveTaskTypes } from "../tasks/ingest";
import { snapshotChangedPages, type PageSources } from "../pages/snapshot";
import { listPageFiles, readPageText } from "../pages/store";
import { listProjects } from "../projects/store";
import { withTaskWriteLock } from "../tasks/lock";
import { ensureProposalsFile } from "../projects/proposals";

type Paseo = PluginHandlerContext["paseo"];
/** The part of the handler context's `paseo` a compile uses. */
export type CompilePaseo = { agents: Pick<Paseo["agents"], "create"> };

export interface CompileRunnerDeps {
  /** Reads the settings afresh (SET-2); called at the start of every compile. */
  readSettings(): Promise<ZakiSettingsRead>;
  resolveFolder(settings: ZakiSettings): FolderCheck;
  buildRequest(input: CompileRequestInput): CompileRequestResult;
  now(): Date;
  randomBytes(count: number): Uint8Array;
  env: EnvLike;
  storeFs: StoreFs;
  timeLimitMs: number;
  log(message: string): void;
  /** Why the folder's guardrail files do not allow a compile, or null when they do. */
  checkGuardrails(zakiFolder: string): Promise<string | null>;
  pause(ms: number): Promise<void>;
  /**
   * The page types the compile may write in (CMP-3 note): the ontology reader's list (ONB-1), read once
   * at the start of each compile.
   */
  readTypes(zakiFolder: string): Promise<readonly string[]>;
  /**
   * TTY-3: the active task types the prompt lists, read once at the start of each compile; none when they cannot be
   * read. The ingest reads them again when the session has ended, and that read alone decides which tag is kept.
   */
  readTaskTypes(zakiFolder: string): Promise<readonly { slug: string; name: string }[]>;
  /** Holds every other writer of tasks/ off while a compile's drafts are ingested (T-0088, T-0089). */
  taskLock: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Copies the pages changed since the last compile into a pages run (PG-6, T-0102); called before the waiting runs are listed. */
  snapshotPages(zakiFolder: string): Promise<void>;
}

/** The compile time limit (AGT-7; TRD Part D global parameters). */
export const COMPILE_TIME_LIMIT_MS = 20 * 60 * 1000;
export const COMPILE_TIMEOUT_REASON = "the compile took longer than 20 minutes and was stopped";
export const NOTHING_TO_COMPILE = "Nothing new to compile: no gathered notes are waiting.";
/** The refusal when the suggestions file's name holds something other than a plain file (T-0103, PRJ-6). */
export const PROPOSALS_NOT_READABLE =
  "The compile did not start: the suggestions file state/project-proposals.json in the Zaki folder is not a plain file, so the compile session could not read it.";
/** The files a compile's guarantees rest on: the permission rules and the compile skill. */
export const COMPILE_GUARDRAIL_PATHS = [CLAUDE_SETTINGS_PATH, COMPILE_SKILL_PATH] as const;

export function checkCompileGuardrails(zakiFolder: string): Promise<string | null> {
  return checkTemplateGuardrails(zakiFolder, COMPILE_GUARDRAIL_PATHS, { title: "Compile", name: "compile" });
}

export interface CompileRunner {
  startCompile(input: unknown, paseo: CompilePaseo): Promise<StartCompileOutput>;
  latestCompile(input: unknown): Promise<LatestCompileOutput>;
  /** Resolves once the current compile, if any, has recorded its ending. */
  settled(): Promise<void>;
}

interface InFlight {
  started: Promise<StartCompileOutput>;
  done: Promise<void>;
}

/** What a started compile carries from before its session to after it. */
interface Started {
  store: RunsStoreDeps;
  runId: string;
  handed: string[];
  /** The handed gather runs with their sources: a task draft's note must be in one (TSK-2). */
  handedRuns: { source: string; runId: string }[];
  compiled: string[];
  snapshot: PageSnapshot;
  /** The type list read at this compile's start; everything the compile hands a list to takes this one. */
  types: readonly string[];
}

function usageOf(result: WaitResult | null): AgentUsage | null {
  const parsed = agentUsageSchema.safeParse(result?.final?.lastUsage);
  return parsed.success ? parsed.data : null;
}

export function createCompileRunner(deps: CompileRunnerDeps): CompileRunner {
  let inFlight: InFlight | null = null;
  // Compiles left as running by a previous process are recorded failed (interrupted) once, before
  // this process's first start or latest read, so the sweep never sees a compile of this process.
  let startup: Promise<void> | null = null;
  const ready = () => (startup ??= sweep());

  async function folderOf(): Promise<{ ok: true; settings: ZakiSettings; folder: string } | { ok: false; message: string }> {
    const read = await deps.readSettings();
    if (!read.ok) return { ok: false, message: read.message };
    const folder = deps.resolveFolder(read.settings);
    if (!folder.ok) return { ok: false, message: folder.message };
    return { ok: true, settings: read.settings, folder: folder.folder };
  }

  const storeAt = (zakiFolder: string): RunsStoreDeps => ({ zakiFolder, now: deps.now, fs: deps.storeFs });

  /** Records the ending; returns the record's status as written, or null when nothing was written. */
  async function record(store: RunsStoreDeps, runId: string, ending: Ending, usage: AgentUsage | null, pages: { written: string[]; invalid: { page: string; reason: string }[] }) {
    try {
      const result = await finishCompileRecord(store, {
        runId,
        status: ending.status,
        failureReason: ending.reason,
        usage,
        pagesWritten: pages.written,
        pagesInvalid: pages.invalid,
      });
      if (result.ok) return result.record.status;
      deps.log(`zaki-paseo: compile ${runId} ending not recorded: ${result.reason}`);
    } catch (error) {
      deps.log(`zaki-paseo: compile ${runId} ending not recorded: ${describe(error)}`);
    }
    return null;
  }

  /** Writes the ledger with the handed runs added; returns why it could not, or null. */
  async function addToLedger(store: RunsStoreDeps, compiled: readonly string[]): Promise<string | null> {
    try {
      const result = await writeLedger(store, compiled);
      return result.ok ? null : "the ledger could not be written: " + result.reason;
    } catch (error) {
      return `the ledger could not be written (${errorCode(error)})`;
    }
  }

  /**
   * After the compile is recorded succeeded: its task drafts become task files and the record gets the
   * counts (TSK-2). A problem is logged as a fixed sentence or a system code, never with draft text, and
   * never changes the compile's own verdict.
   */
  async function ingestTasks({ store, runId, handedRuns, types }: Started, tasks: unknown, projects: unknown) {
    try {
      const counts = await ingestDrafts(
        { zakiFolder: store.zakiFolder, handed: handedRuns, types, tasks, projects },
        { lock: deps.taskLock, now: deps.now, randomBytes: deps.randomBytes },
      );
      const written = await recordCompileTasks(store, runId, counts);
      if (!written.ok) deps.log(`zaki-paseo: compile ${runId} task counts not recorded: ${written.reason}`);
    } catch (error) {
      deps.log(`zaki-paseo: compile ${runId} tasks not ingested (${errorCode(error)})`);
    }
  }

  /** After the session is archived: checks the pages, then records the run and keeps the ledger. */
  async function finish(started: Started, ending: CompileEnding | Ending, usage: AgentUsage | null) {
    const { store, runId, handed, compiled, snapshot, types } = started;
    let pages = { written: [] as string[], invalid: [] as { page: string; reason: string }[] };
    let outcome = ending;
    try {
      const check = await checkPages(store.zakiFolder, types, snapshot);
      if (check.ok) {
        pages = { written: check.written, invalid: check.invalid };
        if (outcome.status === "succeeded" && (check.invalid.length > 0 || check.files.length > 0)) outcome = failed(invalidPagesReason(check.invalid, check.files));
      } else if (outcome.status === "succeeded") {
        outcome = failed(check.reason);
      }
    } catch (error) {
      if (outcome.status === "succeeded") outcome = failed("the pages could not be checked: " + describe(error));
    }
    // CMP-2: the ledger is written before the record, so a ledger that cannot be written fails the
    // run; if the record then does not read succeeded, the ledger is put back as it was.
    let ledgerWritten = false;
    if (outcome.status === "succeeded") {
      const problem = await addToLedger(store, [...compiled, ...handed.filter((id) => !compiled.includes(id))]);
      if (problem === null) ledgerWritten = true;
      else outcome = failed(problem);
    }
    const status = await record(store, runId, outcome, usage, pages);
    if (ledgerWritten && status !== "succeeded") {
      const problem = await addToLedger(store, compiled);
      if (problem !== null) deps.log(`zaki-paseo: compile ${runId} was not recorded succeeded, and ${problem}`);
    }
    // TSK-2: drafts are ingested only once the record says succeeded; a failed compile writes no task.
    if (status === "succeeded") await ingestTasks(started, "tasks" in ending ? ending.tasks : undefined, "projects" in ending ? ending.projects : undefined);
  }

  async function runToEnd(started: Started, handle: AgentHandle) {
    const scope = { zakiFolder: started.store.zakiFolder, types: started.types, runId: started.runId };
    const outcome = await driveSession<CompileEnding>(handle, {
      runId: started.runId,
      now: deps.now,
      timeLimitMs: deps.timeLimitMs,
      timeoutReason: COMPILE_TIMEOUT_REASON,
      pause: deps.pause,
      log: deps.log,
      judge: async (request) => {
        try {
          return await judgeCompilePermission(request, scope);
        } catch (error) {
          return { allow: false, reason: "the request could not be checked: " + describe(error) };
        }
      },
      allowResponse,
      denyResponse: compileDenyResponse,
      onIdle: () => endingFromResult(started.store.zakiFolder, started.runId),
    });
    await finish(started, outcome.ending, usageOf(outcome.result));
    await saveHealth(started);
  }

  /** Works out brain health from the pages the session left (CMP-10); a problem is only logged. */
  async function saveHealth({ store, runId, types }: Started) {
    try {
      const health = await computeHealth(store.zakiFolder, types, deps.now());
      const written = await writeHealth(store, health);
      if (!written.ok) deps.log(`zaki-paseo: compile ${runId} brain health not saved: ${written.reason}`);
    } catch (error) {
      deps.log(`zaki-paseo: compile ${runId} brain health not saved: ${describe(error)}`);
    }
  }

  /** Everything up to the session's creation; on success the compile continues detached. */
  async function begin(paseo: CompilePaseo, detach: (done: Promise<void>) => void): Promise<StartCompileOutput> {
    const refuse = (message: string): StartCompileOutput => ({ ok: false, message });
    await ready();
    const where = await folderOf();
    if (!where.ok) return refuse(where.message);
    const { settings, folder } = where;
    const guardrail = await deps.checkGuardrails(folder);
    if (guardrail !== null) return refuse(guardrail);
    // ONB-1: the type list, read afresh for this compile only.
    const types = await deps.readTypes(folder);
    const store = storeAt(folder);
    const ledger = await readLedger(store);
    if (!ledger.ok) return refuse(ledger.message);
    // PG-6: changed pages become a pages run before the waiting runs are listed, so this compile takes it.
    // A snapshot problem never stops the compile; the snapshot logs its own, and this logs only a code.
    try {
      await deps.snapshotPages(folder);
    } catch (error) {
      deps.log(`zaki-paseo: page snapshot stopped (${errorCode(error)})`);
    }
    const { records } = await listRuns(store);
    const pending = pendingGatherRuns(records, ledger.compiled);
    if (pending.length === 0) return refuse(NOTHING_TO_COMPILE);
    const snapshot = await snapshotPages(folder, types);
    if (!snapshot.ok) return refuse(snapshot.message);
    const runId = newRunId(deps.now(), deps.randomBytes(4));
    // The stale and orphan pages the last health found; a missing or invalid file hands none (CMP-10).
    const toFix = pagesToFixFrom(await readHealth(folder, deps.storeFs), types);
    const built = deps.buildRequest({
      settings,
      runId,
      zakiFolder: folder,
      gatherRuns: pending.map((run) => ({ source: run.source, runId: run.runId })),
      pagesToFix: toFix.pages,
      morePagesToFix: toFix.more,
      types,
      taskTypes: await deps.readTaskTypes(folder),
      env: deps.env,
      now: deps.now(),
    });
    if (!built.ok) return refuse(built.message);
    // The skill reads the proposals file, and the judge refuses a Read of a missing file, so an empty one is
    // made first; after the guardrail, nothing-to-compile, page and request checks, so a compile they refuse
    // writes no proposals file (T-0103).
    if (!(await deps.taskLock(() => ensureProposalsFile(folder, deps.storeFs, deps.now)))) return refuse(PROPOSALS_NOT_READABLE);
    // The folder the session writes its result file in, new for this compile (T-0076).
    const folderProblem = await makeResultFolder(folder, runId);
    if (folderProblem !== null) return refuse("The compile did not start: " + folderProblem);
    const handed = pending.map((run) => run.runId);
    const opened = await startCompileRecord(store, { runId, model: settings.models.compile, gatherRuns: handed });
    if (!opened.ok) return refuse("The compile could not be recorded: " + opened.reason);
    // From here a record exists, so every path ends in exactly one finishCompileRecord.
    const handedRuns = pending.map((run) => ({ source: run.source, runId: run.runId }));
    const started: Started = { store, runId, handed, handedRuns, compiled: ledger.compiled, snapshot: snapshot.snapshot, types };
    let handle: AgentHandle;
    try {
      handle = await paseo.agents.create(built.request);
    } catch (error) {
      const reason = "the session could not be started: " + describe(error);
      await record(store, runId, failed(reason), null, { written: [], invalid: [] });
      return refuse("The compile did not start: " + reason);
    }
    detach(runToEnd(started, handle));
    return { ok: true, runId, alreadyRunning: false };
  }

  async function startCompile(input: unknown, paseo: CompilePaseo): Promise<StartCompileOutput> {
    compileInputSchema.parse(input);
    if (inFlight) {
      const result = await inFlight.started;
      return result.ok ? { ...result, alreadyRunning: true } : result;
    }
    // Registered before the first await, so a second start in the same tick finds it.
    let release: () => void = () => {};
    const entry: InFlight = {
      started: Promise.resolve({ ok: false, message: "starting" }),
      done: new Promise<void>((resolve) => (release = resolve)),
    };
    inFlight = entry;
    let detached = false;
    const clear = () => {
      if (inFlight === entry) inFlight = null;
      release();
    };
    entry.started = begin(paseo, (done) => {
      detached = true;
      void done.finally(clear);
    })
      .catch((error): StartCompileOutput => ({ ok: false, message: "The compile did not start: " + describe(error) }))
      .finally(() => {
        if (!detached) clear();
      });
    return entry.started;
  }

  async function latestCompile(input: unknown): Promise<LatestCompileOutput> {
    compileInputSchema.parse(input);
    await ready();
    const where = await folderOf();
    if (!where.ok) return { ok: false, message: where.message };
    try {
      const records = await listCompileRecords(storeAt(where.folder));
      return { ok: true, record: records.at(-1) ?? null, running: inFlight !== null };
    } catch (error) {
      return { ok: false, message: "The compile records could not be read: " + describe(error) };
    }
  }

  async function sweep(): Promise<void> {
    try {
      const where = await folderOf();
      if (!where.ok) return deps.log("zaki-paseo: interrupted compiles not checked: " + where.message);
      const store = storeAt(where.folder);
      for (const found of await listCompileRecords(store)) {
        if (found.status !== "running") continue;
        await record(store, found.runId, failed(INTERRUPTED_REASON), null, { written: [], invalid: [] });
      }
    } catch (error) {
      deps.log("zaki-paseo: interrupted compiles not checked: " + describe(error));
    }
  }

  return {
    startCompile,
    latestCompile,
    settled: async () => {
      await inFlight?.done;
    },
  };
}

/** The page snapshot reads pages only through the projects store and the page store, with their own checks (PG-6). */
const PAGE_STORES: PageSources = {
  listProjects: (root) => listProjects(root),
  listPageFiles: (project) => listPageFiles(project),
  readPageText: (project, pagePath) => readPageText(project, pagePath),
};

const NO_PLUGIN_ROOT = "Zaki could not find the plugin's own folder, so it cannot check that the Zaki folder setting is safe.";

/** The runner's dependencies in the running plugin: settings read fresh, the real folder rules. */
export function createCompileDeps(settings: ZakiSettingsHandle, pluginRoot: () => InstallFolder, home: string): CompileRunnerDeps {
  return {
    readSettings: () => readZakiSettings(settings),
    resolveFolder: (current) => {
      const root = pluginRoot();
      return root.ok
        ? resolveZakiFolder(current.folder, { home, pluginRoot: root.root })
        : { ok: false, message: `${NO_PLUGIN_ROOT} ${root.reason}` };
    },
    buildRequest: buildCompileRequest,
    now: () => new Date(),
    randomBytes: (count) => cryptoRandomBytes(count),
    env: process.env,
    storeFs: nodeStoreFs,
    timeLimitMs: COMPILE_TIME_LIMIT_MS,
    log: (line) => console.error(line),
    checkGuardrails: checkCompileGuardrails,
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    readTypes: (zakiFolder) => readTypeIds(zakiFolder),
    // TTY-3: the one definition of an active task type; a folder that cannot be read lists none.
    readTaskTypes: async (zakiFolder) => (await readActiveTaskTypes(zakiFolder)) ?? [],
    // The one process-wide lock every task change runs under (T-0089), so an ingest never interleaves with a move.
    taskLock: withTaskWriteLock,
    snapshotPages: async (zakiFolder) => {
      await snapshotChangedPages({
        store: { zakiFolder, now: () => new Date(), fs: nodeStoreFs },
        pages: PAGE_STORES,
        randomBytes: (count) => cryptoRandomBytes(count),
        mkdirOne: (dir) => mkdir(dir),
        log: (line) => console.error(line),
      });
    },
  };
}

/** Registers Compile now and the latest-compile read; the handler's own `paseo` starts the session. */
export function registerCompileRpcs(server: Pick<PluginServerContext, "handle">, runner: CompileRunner): void {
  server.handle(startCompileRpc, (input, context) => runner.startCompile(input, context.paseo));
  server.handle(latestCompileRpc, (input) => runner.latestCompile(input));
}
