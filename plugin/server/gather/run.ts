// One gather run end to end (BT-1/T-0006: GTH-2, GTH-3, GTH-5, GTH-8, AGT-3, AGT-4, AGT-7, AGT-8;
// BT-2/T-0051: SCH-8, SCH-9, the window from the source's cursor and the cursor moved on success).
// Gather now starts at most one background session per source, records the run before the session
// starts, and records its ending from how the session ended and what it wrote, never from what it
// said. The plugin answers the session's permission requests itself (T-0040): it approves only the
// connector tools he allowed for this run's own connector (T-0122, SRC-7, read from the store at each
// decision) and (T-0042) Writes of notes and the status file directly inside the run's own folder, once
// each. A tool with no ruling is recorded as an ask and ends the run waiting for his answer (SRC-8); a
// decided refusal is soft (SRC-10); anything else is refused and fails the run. Whether a connector is
// switched on is the store's answer (SCH-11, GTH-2), never the settings' source list, which only seeds it.
// BT-5b/T-0123 (GTH-15): the same run for every connector. A run that took the most items one run takes
// resumes from its latest note (nextCursor), and a connector with no way to list by time ends with one fixed
// sentence (CANNOT_LIST_REASON).
import { randomBytes as cryptoRandomBytes } from "node:crypto";
import { lstat, mkdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import type { ZodType } from "zod";
import { agentUsageSchema, GATHER_ITEM_CAP, newRunId, RAW_NOTE_FIELDS, type AgentUsage, type RunRecord } from "../../shared/gather";
import {
  gatherSourceInputSchema,
  latestRunRpc,
  startGatherRpc,
  type LatestRunOutput,
  type StartGatherOutput,
} from "../../shared/gather-rpc";
import { CANNOT_LIST_REASON, GATHER_STATUS_FILE, gatherStatusSchema, type GatherStatus } from "../../shared/gather-status";
import type { ZakiSettings } from "../../shared/settings";
import { connectorLabel, CONNECTORS_UNREADABLE, sourceIdFor } from "../../shared/connectors";
import type { ConnectorAccess } from "../connectors/judge";
import { loadConnectors, recordAsk, type ConnectorsStoreDeps } from "../connectors/store";
import type { EnvLike } from "../env-guard";
import { isInside, resolveZakiFolder, type FolderCheck } from "../folder";
import type { InstallFolder } from "../install-folder";
import {
  finishRun,
  listRuns,
  markInterruptedRuns,
  nodeStoreFs,
  runFolderFor,
  startRun,
  type RunsStoreDeps,
  type StoreFs,
} from "../runs-store";
import { describe, driveSession, failed, type AgentHandle, type WaitResult } from "../session-loop";
import { checkTemplateGuardrails } from "../guardrails";
import { appDataFor, prepareWorkFolder, type WorkFolderResult } from "../work-folder";
import { readZakiSettings, type ZakiSettingsHandle, type ZakiSettingsRead } from "../settings";
import { CLAUDE_SETTINGS_PATH } from "../templates/claude-settings";
import { GATHER_SKILL_PATH } from "../templates/gather-skill";
import { TEMPLATES, type TemplateRegistry } from "../templates/registry";
import { cursorFileName, gatherWindow, nextCursor, readCursor, writeCursor, type GatherWindow } from "./cursor";
import { countRunNotes, parseRawNote } from "./notes";
import { allowResponse, denyResponse, gatherJudge } from "./permission";
import { buildGatherRequest, cappedDatesFor, type GatherRequestInput, type GatherRequestResult } from "./request";

type Paseo = PluginHandlerContext["paseo"];
/** The part of the handler context's `paseo` a run uses. */
// The loop's reasons and pause, named where the gather's tests and readers have always found them.
export { OTHER_SESSION_REASON, PERMISSION_REASON, STALE_ANSWER_PAUSE_MS } from "../session-loop";
export type GatherPaseo = { agents: Pick<Paseo["agents"], "create"> };

export interface GatherRunnerDeps {
  /** Reads the settings afresh (SET-2); called at the start of every run. */
  readSettings(): Promise<ZakiSettingsRead>;
  /** Resolves and checks the Zaki folder setting (SET-3). */
  resolveFolder(settings: ZakiSettings): FolderCheck;
  buildRequest(input: GatherRequestInput): GatherRequestResult;
  statusSchema: ZodType<GatherStatus>;
  now(): Date;
  randomBytes(count: number): Uint8Array;
  env: EnvLike;
  storeFs: StoreFs;
  timeLimitMs: number;
  log(message: string): void;
  /** Why the folder's guardrail files do not allow a gather, or null when they do (GTH-5). */
  checkGuardrails(zakiFolder: string): Promise<string | null>;
  /** SRC-12 (T-0126): makes and checks the working folder outside the Zaki folder the session starts in. */
  prepareWorkFolder(zakiFolder: string): Promise<WorkFolderResult>;
  /** Waits this long; used before waiting again when Paseo still shows an answered request. */
  pause(ms: number): Promise<void>;
}

/** The gather time limit (AGT-7). */
export const GATHER_TIME_LIMIT_MS = 15 * 60 * 1000;
/** A status file larger than this is not read. */
export const MAX_STATUS_BYTES = 64 * 1024;

export const TIMEOUT_REASON = "the gather took longer than 15 minutes and was stopped";
export const FOLDER_OUTSIDE_REASON = "the run folder resolves outside the Zaki folder";

export interface GatherRunner {
  startGather(input: unknown, paseo: GatherPaseo): Promise<StartGatherOutput>;
  latestRun(input: unknown): Promise<LatestRunOutput>;
  /** Resolves once the source's current run, if any, has recorded its ending. */
  settled(source: string): Promise<void>;
}

interface Ending {
  status: "succeeded" | "failed" | "timed_out" | "capped";
  reason: string | null;
  /** The capped dates the status file listed (GTH-12); never recorded as they are. */
  listed?: string[];
  /** The pages the status file says were skipped for size or access (GTH-14); cleaned when recorded. */
  skipped?: { title: string; reason: string }[];
}

interface InFlight {
  started: Promise<StartGatherOutput>;
  done: Promise<void>;
}

/** GTH-2, SCH-11: Gather now's refusal of a connector that is not switched on. Fixed text. */
export const SWITCHED_OFF_MESSAGE = "This tool is switched off. Switch it on in How Zaki keeps up, then try again.";

/** GTH-8: why a gather failed when its tool is missing or signed out, as the status page shows it. */
export function connectorMissingReason(server: string): string {
  const name = connectorLabel(server);
  return `${name} is missing or signed out in your Claude account. Connect it at claude.ai, then press Read ${name} now.`;
}

type SourceId = string;

/** GTH-15 cap: where the cursor moves after a run that ended succeeded or capped (nextCursor), from its notes. */
async function planCursor(runFolder: string, window: GatherWindow, previous: Date | null) {
  try {
    const count = await countRunNotes(runFolder);
    const validNotes = count?.valid ?? 0;
    if (validNotes < GATHER_ITEM_CAP) return nextCursor({ window, previous, validNotes, latestNoteTime: null }, GATHER_ITEM_CAP);
    return nextCursor({ window, previous, validNotes, latestNoteTime: await latestNoteTime(runFolder, window) }, GATHER_ITEM_CAP);
  } catch {
    // The notes could not be read: the cursor stays where it was, so the next gather reads the same window again.
    return null;
  }
}

/**
 * GTH-15 cap: the latest date among the run folder's valid notes that lies inside the window, or null. Read
 * from the notes the plugin counted; a note that cannot be read or whose date does not parse is passed over.
 */
async function latestNoteTime(runFolder: string, window: GatherWindow): Promise<Date | null> {
  const count = await countRunNotes(runFolder);
  let latest: number | null = null;
  for (const entry of count?.notes ?? []) {
    if (!entry.valid) continue;
    let text: string;
    try {
      text = await readFile(path.join(runFolder, entry.file), "utf8");
    } catch {
      continue;
    }
    const parsed = parseRawNote(text);
    if (!parsed.ok) continue;
    const time = Date.parse(parsed.fields[RAW_NOTE_FIELDS.date] ?? "");
    if (!Number.isFinite(time) || time < window.start.getTime() || time > window.end.getTime()) continue;
    if (latest === null || time > latest) latest = time;
  }
  return latest === null ? null : new Date(latest);
}

/** Creates sources/{source}/{run id} one level at a time; every level must resolve inside the folder. */
async function makeRunFolder(zakiFolder: string, source: SourceId, runId: string): Promise<string | null> {
  const realRoot = await realpath(zakiFolder);
  const levels = ["sources", source, runId];
  let current = zakiFolder;
  for (const [index, level] of levels.entries()) {
    current = path.join(current, level);
    const last = index === levels.length - 1;
    try {
      await mkdir(current);
    } catch (error) {
      // The run folder itself must be new: an existing one could hold notes the run did not write.
      if (last || (error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (!isInside(realRoot, await realpath(current))) return FOLDER_OUTSIDE_REASON;
  }
  return null;
}

/** The ending of a session that finished its turn, read from the status file it wrote last. */
async function endingFromStatus(
  runFolder: string,
  server: string,
  schema: ZodType<GatherStatus>,
): Promise<Ending> {
  const file = path.join(runFolder, GATHER_STATUS_FILE);
  let text: string;
  try {
    const stats = await lstat(file);
    if (!stats.isFile()) return failed("the status file is not a regular file");
    if (stats.size > MAX_STATUS_BYTES) return failed("the status file is too large to read");
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return failed("the session wrote no status file");
    return failed("the status file could not be read: " + describe(error));
  }
  let parsed: ReturnType<typeof schema.safeParse>;
  try {
    parsed = schema.safeParse(JSON.parse(text));
  } catch {
    return failed("the status file is not valid JSON");
  }
  if (!parsed.success) return failed("the status file does not match the expected format");
  const status = parsed.data;
  switch (status.status) {
    case "finished": {
      const skipped = status.skipped_pages ?? [];
      return status.capped ? { status: "capped", reason: null, listed: status.capped_dates ?? [], skipped } : { status: "succeeded", reason: null, skipped };
    }
    case "connector_missing":
      return failed(connectorMissingReason(server));
    case "cannot_list":
      return failed(CANNOT_LIST_REASON);
    case "error":
      return failed("the gather reported an error: " + status.message);
  }
}

/** The files a gather's read-only guarantee rests on: the permission rules and the gather skill. */
export const GUARDRAIL_PATHS = [CLAUDE_SETTINGS_PATH, GATHER_SKILL_PATH] as const;

/**
 * Refuses a gather unless each guardrail file is a plain file inside the folder whose bytes equal
 * the template the plugin writes. A user's own copy is kept by setup (FLD-7), and a gather must not
 * run under rules or a skill the plugin did not write.
 */
export function checkGatherGuardrails(zakiFolder: string, registry: TemplateRegistry = TEMPLATES): Promise<string | null> {
  return checkTemplateGuardrails(zakiFolder, GUARDRAIL_PATHS, { title: "Gather", name: "gather" }, registry);
}

function usageOf(result: WaitResult | null): AgentUsage | null {
  const parsed = agentUsageSchema.safeParse(result?.final?.lastUsage);
  return parsed.success ? parsed.data : null;
}

export function createGatherRunner(deps: GatherRunnerDeps): GatherRunner {
  const inFlight = new Map<SourceId, InFlight>();
  // Runs left as running by a previous process are marked failed (interrupted) once, before this
  // process's first start or latest-run read, so the sweep never sees a run of this process (S3).
  let startup: Promise<void> | null = null;
  const ready = () => (startup ??= sweep());

  /** Records the ending; returns the record as written (after the store's own checks), or null. */
  async function record(
    store: RunsStoreDeps,
    runId: string,
    ending: Ending,
    usage: AgentUsage | null,
    cappedDates?: string[],
  ): Promise<RunRecord | null> {
    try {
      const result = await finishRun(store, {
        runId,
        status: ending.status,
        failureReason: ending.reason,
        usage,
        cappedDates,
        skippedPages: ending.skipped,
      });
      if (result.ok) return result.record;
      deps.log(`zaki-paseo: run ${runId} ending not recorded: ${result.reason}`);
    } catch (error) {
      deps.log(`zaki-paseo: run ${runId} ending not recorded: ${describe(error)}`);
    }
    return null;
  }

  /**
   * Moves the source's cursor (SCH-8), only when the run was recorded succeeded or capped, to the position
   * `planCursor` worked out before the ending was recorded. A failed write leaves the old cursor, so the next
   * gather reads the same window again.
   */
  async function advanceCursor(store: RunsStoreDeps, source: SourceId, runId: string, recorded: RunRecord | null, cursor: Date | null) {
    if (recorded === null || (recorded.status !== "succeeded" && recorded.status !== "capped")) return;
    if (cursor === null) {
      deps.log(`zaki-paseo: run ${runId} cursor not moved: its notes could not be read`);
      return;
    }
    try {
      const result = await writeCursor(store, source, cursor, runId);
      if (!result.ok) deps.log(`zaki-paseo: run ${runId} cursor not moved: ${result.reason}`);
    } catch (error) {
      deps.log(`zaki-paseo: run ${runId} cursor not moved: ${describe(error)}`);
    }
  }

  /**
   * Waits for the session through the shared loop (one deadline, archive once), answering its
   * permission requests under the gather rule (GTH-5), then records the ending once. Never rejects.
   */
  async function runToEnd(
    store: RunsStoreDeps,
    source: SourceId,
    runId: string,
    handle: AgentHandle,
    window: GatherWindow,
    previous: Date | null,
    access: ConnectorAccess,
    connectors: ConnectorsStoreDeps,
  ) {
    const runFolder = runFolderFor(store.zakiFolder, source, runId);
    const scope = { zakiFolder: store.zakiFolder, runFolder };
    const outcome = await driveSession<Ending>(handle, {
      runId,
      now: deps.now,
      timeLimitMs: deps.timeLimitMs,
      timeoutReason: TIMEOUT_REASON,
      pause: deps.pause,
      log: deps.log,
      // One judge per run, so the cap on near-miss refusals counts this run only (T-0079).
      judge: gatherJudge(access, scope),
      allowResponse,
      denyResponse,
      onIdle: () => endingFromStatus(runFolder, access.own ?? source, deps.statusSchema),
      // SRC-8: the ask is recorded from the request's name, title and description only; a fault is logged and
      // the run still ends waiting for his answer, its cursor unmoved.
      onAsk: async (ask) => {
        const recorded = await recordAsk(store.zakiFolder, { tool: ask.tool, job: "gather", description: ask.description }, connectors);
        if (!recorded.ok) deps.log(`zaki-paseo: run ${runId} ask not recorded: ${recorded.reason}`);
      },
    });
    let ending: Ending = outcome.ending;
    let cursor: Date | null = window.end;
    // GTH-15 cap: a run that wrote the most notes one run takes resumes from its latest note's time, read from
    // the notes the plugin counted in its own run folder, never from anything the session said. Red-team round 1,
    // B1: a full run that cannot move forward is recorded capped with every date it searched, so the screen says
    // items on those dates may be missing.
    if (ending.status === "succeeded" || ending.status === "capped") {
      const next = await planCursor(runFolder, window, previous);
      cursor = next?.cursor ?? null;
      if (next?.stalled) {
        deps.log(`zaki-paseo: run ${runId} took the most items one run takes, but its notes' dates do not move the saved position forward, so it moved to the window's end and items may be missing`);
        ending = { ...ending, status: "capped", listed: [] };
      }
    }
    // GTH-12: the record names only dates this run searched, worked out from its window.
    const cappedDates = ending.status === "capped" ? cappedDatesFor(window, ending.listed ?? []) : undefined;
    await advanceCursor(store, source, runId, await record(store, runId, ending, usageOf(outcome.result), cappedDates), cursor);
  }

  /** Everything up to the session's creation; on success the run continues detached. */
  async function begin(source: SourceId, paseo: GatherPaseo, detach: (done: Promise<void>) => void) {
    const refuse = (message: string): StartGatherOutput => ({ ok: false, message });
    await ready();
    const read = await deps.readSettings();
    if (!read.ok) return refuse(read.message);
    const settings = read.settings;
    const folder = deps.resolveFolder(settings);
    if (!folder.ok) return refuse(folder.message);
    // Before the store is read, so a folder that is not set up is refused for that, and nothing is seeded in it.
    const guardrail = await deps.checkGuardrails(folder.folder);
    if (guardrail !== null) return refuse(guardrail);
    // SCH-11, GTH-2: the switches are the store's; the settings' source list only seeds a missing store (SRC-5).
    const connectors: ConnectorsStoreDeps = { fs: deps.storeFs, now: deps.now };
    const load = () => loadConnectors(folder.folder, settings.sources, connectors);
    const switches = await load();
    if (switches.status !== "valid") return refuse(CONNECTORS_UNREADABLE);
    const own = switches.switchedOn.find((server) => sourceIdFor(server) === source);
    if (own === undefined) return refuse(SWITCHED_OFF_MESSAGE);
    const access: ConnectorAccess = { own, load };
    const store: RunsStoreDeps = { zakiFolder: folder.folder, now: deps.now, fs: deps.storeFs };
    // SCH-8: an unusable cursor refuses before any run id, record or session exists.
    const cursor = await readCursor(store, source);
    if (!cursor.ok) return refuse(cursor.message);
    const now = deps.now();
    if (cursor.cursor !== null && cursor.cursor.getTime() > now.getTime()) {
      deps.log(`zaki-paseo: ${cursorFileName(source)}: the saved position is later than the computer's clock, so this gather reads the hour before now`);
    }
    const window = gatherWindow(cursor.cursor, now);
    const runId = newRunId(now, deps.randomBytes(4));
    // SRC-12 (T-0126): before the run is recorded or a session exists, so a refused folder leaves nothing behind.
    const work = await deps.prepareWorkFolder(folder.folder);
    if (!work.ok) return refuse(work.message);
    const built = deps.buildRequest({ settings, server: own, runId, zakiFolder: folder.folder, cwd: work.folder, now, window, env: deps.env });
    if (!built.ok) return refuse(built.message);
    const started = await startRun(store, {
      runId,
      source,
      model: settings.models.gather,
      window: { start: window.start.toISOString(), end: window.end.toISOString() },
    });
    if (!started.ok) return refuse("The run could not be recorded: " + started.reason);
    // From here a record exists, so every path ends in exactly one finishRun.
    let problem: string | null;
    try {
      problem = await makeRunFolder(folder.folder, source, runId);
    } catch (error) {
      problem = "the run folder could not be created: " + describe(error);
    }
    if (problem !== null) {
      await record(store, runId, failed(problem), null);
      return refuse("The gather did not start: " + problem);
    }
    let handle: AgentHandle;
    try {
      handle = await paseo.agents.create(built.request);
    } catch (error) {
      const reason = "the session could not be started: " + describe(error);
      await record(store, runId, failed(reason), null);
      return refuse("The gather did not start: " + reason);
    }
    detach(runToEnd(store, source, runId, handle, window, cursor.cursor, access, connectors));
    return { ok: true as const, runId, alreadyRunning: false };
  }

  async function startGather(input: unknown, paseo: GatherPaseo): Promise<StartGatherOutput> {
    const { source } = gatherSourceInputSchema.parse(input);
    const existing = inFlight.get(source);
    if (existing) {
      const result = await existing.started;
      return result.ok ? { ...result, alreadyRunning: true } : result;
    }
    // Registered before the first await, so a second start in the same tick finds it.
    let release: () => void = () => {};
    const entry: InFlight = {
      started: Promise.resolve({ ok: false, message: "starting" }),
      done: new Promise<void>((resolve) => (release = resolve)),
    };
    inFlight.set(source, entry);
    let detached = false;
    const clear = () => {
      inFlight.delete(source);
      release();
    };
    entry.started = begin(source, paseo, (done) => {
      detached = true;
      void done.finally(clear);
    })
      .catch((error): StartGatherOutput => ({ ok: false, message: "The gather did not start: " + describe(error) }))
      .finally(() => {
        if (!detached) clear();
      });
    return entry.started;
  }

  async function latestRun(input: unknown): Promise<LatestRunOutput> {
    const { source } = gatherSourceInputSchema.parse(input);
    await ready();
    const read = await deps.readSettings();
    if (!read.ok) return { ok: false, message: read.message };
    const folder = deps.resolveFolder(read.settings);
    if (!folder.ok) return { ok: false, message: folder.message };
    try {
      const { records } = await listRuns({ zakiFolder: folder.folder, now: deps.now, fs: deps.storeFs });
      const mine = records.filter((record) => record.source === source);
      return { ok: true, record: mine.at(-1) ?? null, running: inFlight.has(source) };
    } catch (error) {
      return { ok: false, message: "The runs could not be read: " + describe(error) };
    }
  }

  async function sweep(): Promise<void> {
    try {
      const read = await deps.readSettings();
      if (!read.ok) return deps.log("zaki-paseo: interrupted runs not checked: " + read.message);
      const folder = deps.resolveFolder(read.settings);
      if (!folder.ok) return deps.log("zaki-paseo: interrupted runs not checked: " + folder.message);
      const result = await markInterruptedRuns({ zakiFolder: folder.folder, now: deps.now, fs: deps.storeFs });
      if (!result.ok) return deps.log("zaki-paseo: interrupted runs not checked: " + result.reason);
      for (const problem of result.problems) deps.log("zaki-paseo: run record problem: " + problem);
    } catch (error) {
      deps.log("zaki-paseo: interrupted runs not checked: " + describe(error));
    }
  }

  return {
    startGather,
    latestRun,
    settled: async (source) => {
      await inFlight.get(source as SourceId)?.done;
    },
  };
}

const NO_PLUGIN_ROOT = "Zaki could not find the plugin's own folder, so it cannot check that the Zaki folder setting is safe.";

/** The runner's dependencies in the running plugin: settings read fresh, the real folder rules. */
export function createGatherDeps(settings: ZakiSettingsHandle, pluginRoot: () => InstallFolder, home: string): GatherRunnerDeps {
  return {
    readSettings: () => readZakiSettings(settings),
    resolveFolder: (current) => {
      const root = pluginRoot();
      return root.ok
        ? resolveZakiFolder(current.folder, { home, pluginRoot: root.root })
        : { ok: false, message: `${NO_PLUGIN_ROOT} ${root.reason}` };
    },
    buildRequest: buildGatherRequest,
    statusSchema: gatherStatusSchema,
    now: () => new Date(),
    randomBytes: (count) => cryptoRandomBytes(count),
    env: process.env,
    storeFs: nodeStoreFs,
    timeLimitMs: GATHER_TIME_LIMIT_MS,
    log: (line) => console.error(line),
    checkGuardrails: (folder) => checkGatherGuardrails(folder),
    prepareWorkFolder: (folder) =>
      prepareWorkFolder({ zakiFolder: folder, appData: appDataFor(process.platform, home), job: "gather", title: "Gather", log: (line) => console.error(line) }),
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

/** Registers Gather now and the latest-run read; the handler's own `paseo` starts the session. */
export function registerGatherRpcs(server: Pick<PluginServerContext, "handle">, runner: GatherRunner): void {
  server.handle(startGatherRpc, (input, context) => runner.startGather(input, context.paseo));
  server.handle(latestRunRpc, (input) => runner.latestRun(input));
}
