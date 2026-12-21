// Calendar pulls (BT-6c/T-0295: CAL-1, CAL-2, CAL-3, SRC-8, SRC-12). One pull reads one connector's calendar in a short
// background session and stores its checked events. The schedule and Refresh start pulls through startPull, so one connector
// never has two at once. That a pull is running, that a Refresh was pressed during it, and that a connector's last pull was a
// refused empty list are known here in memory only; what is stored is a finished pull.
//
// How a pull ends:
// - succeeded: the events file is finished and read whole. An empty list counts only when a connector tool was approved, and
//   over stored events only when the connector's pull before it was itself an empty list refused by this rule. Any other
//   ending in between, or a restart, and the next empty list is refused again (rt1 N1, rt2 S1).
// - no_calendar: the session said the connector has none, and it was never read successfully (ruling C2). The schedule then
//   leaves it alone until a Refresh.
// - failed: anything else, a tool waiting for her answer included.
// Only a pull that succeeded changes the stored events and their read time. A stored file that cannot be read is left as it
// is until a pull succeeds.
import { randomBytes as cryptoRandomBytes } from "node:crypto";
import path from "node:path";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import {
  CALENDAR_REFUSALS,
  type CalendarEvent,
  type CalendarPull,
  type CalendarRefreshOutput,
  calendarRefreshRpc,
  type EventsFileRead,
  readEventsFile,
  type StoredCalendar,
} from "../../shared/calendar";
import { CONNECTORS_UNREADABLE, sourceIdFor } from "../../shared/connectors";
import { newRunId, sourceIdSchema } from "../../shared/gather";
import type { ZakiSettings } from "../../shared/settings";
import { fixedReason } from "../connectors/find";
import { type ConnectorsStoreDeps, loadConnectors, recordAsk } from "../connectors/store";
import { checkClaudeCredentials, type EnvLike } from "../env-guard";
import { type FolderCheck, resolveZakiFolder } from "../folder";
import { errorCode } from "../gather/notes";
import { checkTemplateGuardrails } from "../guardrails";
import type { InstallFolder } from "../install-folder";
import { allowResponse, isMissing } from "../permission-checks";
import { nodeStoreFs } from "../runs-store";
import { type AgentHandle, describe, driveSession, type Ending, failed } from "../session-loop";
import { readZakiSettings, type ZakiSettingsHandle, type ZakiSettingsRead } from "../settings";
import { CALENDAR_SKILL_PATH } from "../templates/calendar-skill";
import { CLAUDE_SETTINGS_PATH } from "../templates/claude-settings";
import { localDate } from "../today/read";
import { appDataFor, prepareWorkFolder, type WorkFolderResult } from "../work-folder";
import { calendarDenyResponse, calendarJudge, type CalendarJudge, type CalendarScope } from "./permission";
import { buildCalendarRequest } from "./request";
import { readStoredCalendar, writeStoredCalendar } from "./store";

type Paseo = PluginHandlerContext["paseo"];
/** The part of Paseo's API object a pull uses. */
export type CalendarPaseo = { agents: Pick<Paseo["agents"], "create"> };

export const CALENDAR_TIME_LIMIT_MS = 15 * 60 * 1000;
/** An events file larger than this is not read. */
export const MAX_EVENTS_FILE_BYTES = 1024 * 1024;
/** The files a pull's guarantees rest on: the permission rules and the skill. */
export const CALENDAR_GUARDRAIL_PATHS: readonly string[] = [CLAUDE_SETTINGS_PATH, CALENDAR_SKILL_PATH];

const JOB = { title: "The calendar read", name: "calendar read" };
const NOT_STARTED = "The calendar read did not start: ";
const SWITCHED_OFF = "This tool is switched off. Switch it on in How Zaki keeps up, then try again.";
const NOT_READ: Record<Extract<EventsFileRead, { ok: false }>["reason"], string> = {
  "not-json": "the events file is not valid JSON",
  "wrong-shape": "the events file is not finished or does not match the expected format",
  "wrong-run": "the events file names another run",
  "no-valid-event": "no event in the events file could be used",
};

/** What the hook below is told: a pull that succeeded, as it was stored. */
export interface FinishedPull {
  zakiFolder: string;
  settings: ZakiSettings;
  connector: string;
  pull: CalendarPull;
  events: readonly CalendarEvent[];
}
/**
 * T-0301's hook: called once after each pull that succeeded, when its events are stored and the connector may be pulled
 * again. Several connectors may finish together, so whatever limit there is on the work it starts is its own. The runner
 * does not wait for it; a failure is logged.
 */
export type AfterPull = (finished: FinishedPull, paseo: CalendarPaseo) => Promise<void>;

/** "joined": a pull of this connector was running already. */
export type PullStart = { outcome: "started" | "joined" } | { outcome: "refused"; message: string };

export interface CalendarRunnerDeps {
  readSettings(): Promise<ZakiSettingsRead>;
  resolveFolder(settings: ZakiSettings): FolderCheck;
  /** Why the folder's guardrail files do not allow a pull, or null when they do. */
  checkGuardrails(zakiFolder: string): Promise<string | null>;
  /** Makes and checks the connector's own work folder: a session can read all of its folder, so no two share one. */
  prepareWorkFolder(zakiFolder: string, connector: string): Promise<WorkFolderResult>;
  now(): Date;
  randomBytes(count: number): Uint8Array;
  env: EnvLike;
  store: ConnectorsStoreDeps;
  timeLimitMs: number;
  log(line: string): void;
  pause(ms: number): Promise<void>;
  /** The time zone her days are read in; the computer's when unset. */
  timeZone?: string;
  afterPull?: AfterPull;
}

export interface CalendarRunner {
  /** Starts a pull of one connector, by source id, or joins the one running: a Refresh that joins marks it as a Refresh. */
  startPull(connector: string, startedBy: CalendarPull["startedBy"], paseo: CalendarPaseo): Promise<PullStart>;
  /** calendar.refresh: a pull of every switched-on connector now, whatever the schedule would do. */
  refresh(input: unknown, paseo: CalendarPaseo): Promise<CalendarRefreshOutput>;
  isReading(connector: string): boolean;
  /** When this process last tried to create a session for the connector, in milliseconds; null when it has not. */
  lastStarted(connector: string): number | null;
  /** Resolves once the connector's current pull, if any, has ended. */
  settled(connector: string): Promise<void>;
}

/** The one file a connector's pull writes in its own work folder. */
export function eventsFileName(connector: string): string {
  return `events-${sourceIdSchema.parse(connector)}.json`;
}

/** "empty_refused": an empty list over stored events that was not believed; stored as a failed pull. */
type PullEnding = Ending | { status: "read"; events: CalendarEvent[]; dropped: number } | { status: "no_calendar" } | { status: "empty_refused"; reason: string };

/** One pull in flight. */
interface InFlight {
  startedBy: CalendarPull["startedBy"];
  started: Promise<PullStart>;
  done: Promise<void>;
}

/** One pull whose session was created. */
interface PullRun {
  runId: string;
  startedAt: Date;
  zakiFolder: string;
  settings: ZakiSettings;
  scope: CalendarScope;
  paseo: CalendarPaseo;
}

export function createCalendarRunner(deps: CalendarRunnerDeps): CalendarRunner {
  // Set before the first await of a start, so a second start finds it.
  const inFlight = new Map<string, InFlight>();
  const lastStarted = new Map<string, number>();
  /** The connectors whose last finished pull was a refused empty list. */
  const refusedEmpty = new Set<string>();
  const timeZone = () => deps.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { fs } = deps.store;

  /** Removes the pull's events file. A missing one is fine; any other failure throws. */
  async function removeEventsFile(scope: CalendarScope): Promise<void> {
    try {
      await fs.unlink(path.join(scope.folder, scope.eventsFile));
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }

  /** The events file's text, read only as a plain file with one name in the folder the plugin made. */
  async function readEventsText(scope: CalendarScope): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
    const file = path.join(scope.folder, scope.eventsFile);
    try {
      if (path.relative(scope.realFolder, await fs.realpath(scope.folder)) !== "") return { ok: false, reason: "the calendar's work folder is not the folder Zaki made" };
      const stats = await fs.lstat(file);
      if (!stats.isFile() || stats.nlink !== 1) return { ok: false, reason: "the events file is not a plain file" };
      const opened = await fs.readFileNoFollow(file, MAX_EVENTS_FILE_BYTES);
      if (!opened.isFile || opened.nlink !== 1) return { ok: false, reason: "the events file is not a plain file" };
      if (opened.bytes.length > MAX_EVENTS_FILE_BYTES) return { ok: false, reason: "the events file is too large to read" };
      return { ok: true, text: opened.bytes.toString("utf8") };
    } catch (error) {
      if (isMissing(error)) return { ok: false, reason: "the session wrote no events file" };
      return { ok: false, reason: `the events file could not be checked (${errorCode(error)})` };
    }
  }

  /** The ending of a session that finished its turn, from its events file. */
  async function endingFrom(connector: string, run: PullRun, judge: CalendarJudge): Promise<PullEnding> {
    const file = await readEventsText(run.scope);
    if (!file.ok) return failed(file.reason);
    const stored = await readStoredCalendar(run.zakiFolder, connector, fs);
    const read = readEventsFile(file.text, {
      connector,
      runId: run.runId,
      dateOf: (at) => localDate(at, timeZone()),
      stored: stored.status === "valid" ? stored.value.events : [],
    });
    if (!read.ok) return failed(NOT_READ[read.reason]);
    if (read.status === "no_calendar") {
      const neverRead = stored.status === "no-file" || (stored.status === "valid" && stored.value.readAt === null);
      return neverRead ? { status: "no_calendar" } : failed("the session found no calendar, though this one was read before");
    }
    if (read.events.length === 0) {
      if (judge.approvedTools() === 0) return failed("the session listed no events and read nothing through the tool");
      const hasEvents = stored.status === "valid" && stored.value.events.length > 0;
      if (hasEvents && !refusedEmpty.has(connector)) return { status: "empty_refused", reason: "the session listed no events, though the last read had some" };
    }
    return { status: "read", events: read.events, dropped: read.dropped };
  }

  /**
   * Stores the finished pull and lets the connector go. A Refresh pressed while the file is being written is written again
   * with its mark; the last look at the mark and the release are one step, so none is lost between them.
   */
  async function store(connector: string, entry: InFlight, run: PullRun, finished: Omit<CalendarPull, "startedBy">, kept: Pick<StoredCalendar, "readAt" | "events">): Promise<CalendarPull> {
    for (;;) {
      const pull: CalendarPull = { ...finished, startedBy: entry.startedBy };
      await writeStoredCalendar(run.zakiFolder, { schema: 1, connector, ...kept, lastPull: pull }, deps.store);
      if (entry.startedBy === pull.startedBy) {
        inFlight.delete(connector);
        return pull;
      }
    }
  }

  async function finish(connector: string, entry: InFlight, run: PullRun, ending: PullEnding, usage: unknown): Promise<void> {
    if (ending.status === "empty_refused") refusedEmpty.add(connector);
    else refusedEmpty.delete(connector);
    const endedAt = deps.now();
    const base = { runId: run.runId, startedAt: run.startedAt.toISOString(), endedAt: endedAt.toISOString() };
    const say = (status: string, events: number, dropped: number, reason: string | null) =>
      deps.log(
        `zaki-paseo: calendar: ${connector} pull ${run.runId} ${status} after ${Math.round((endedAt.getTime() - run.startedAt.getTime()) / 1000)} s, started by ${entry.startedBy}, ` +
          `${events} events, ${dropped} dropped, usage ${JSON.stringify(usage ?? null)}${reason === null ? "" : ": " + reason}`,
      );
    let reason: string | null = null;
    if (ending.status === "read") {
      const { events, dropped } = ending;
      try {
        const pull = await store(connector, entry, run, { ...base, status: "succeeded", dropped }, { readAt: base.endedAt, events });
        say("succeeded", events.length, dropped, null);
        void (async () => deps.afterPull?.({ zakiFolder: run.zakiFolder, settings: run.settings, connector, pull, events }, run.paseo))().catch((error) =>
          deps.log(`zaki-paseo: calendar: what follows the ${connector} pull failed: ${describe(error)}`),
        );
        return;
      } catch (error) {
        reason = `the events could not be saved (${errorCode(error)})`;
      }
    } else if (ending.status !== "no_calendar") {
      reason = fixedReason(ending.reason ?? "the pull did not finish");
    }
    const status = ending.status === "no_calendar" ? "no_calendar" : "failed";
    say(status, 0, 0, reason);
    const before = await readStoredCalendar(run.zakiFolder, connector, fs);
    if (before.status === "unreadable") return;
    const kept = before.status === "valid" ? { readAt: before.value.readAt, events: before.value.events } : { readAt: null, events: [] };
    await store(connector, entry, run, { ...base, status, dropped: 0 }, kept);
  }

  async function runToEnd(connector: string, server: string, entry: InFlight, run: PullRun, handle: AgentHandle): Promise<void> {
    const judge = calendarJudge({ own: server, load: () => loadConnectors(run.zakiFolder, run.settings.sources, deps.store) }, run.scope);
    const outcome = await driveSession<PullEnding>(handle, {
      runId: run.runId,
      now: deps.now,
      timeLimitMs: deps.timeLimitMs,
      timeoutReason: "the calendar read took longer than 15 minutes and was stopped",
      pause: deps.pause,
      log: deps.log,
      judge: judge.judge,
      allowResponse,
      denyResponse: calendarDenyResponse,
      onIdle: () => endingFrom(connector, run, judge),
      onAsk: async (ask) => {
        const recorded = await recordAsk(run.zakiFolder, { tool: ask.tool, job: "calendar", description: ask.description }, deps.store);
        if (!recorded.ok) deps.log(`zaki-paseo: calendar: run ${run.runId} ask not recorded: ${recorded.reason}`);
      },
    });
    await removeEventsFile(run.scope).catch((error) => deps.log(`zaki-paseo: calendar: run ${run.runId} events file not removed (${errorCode(error)})`));
    await finish(connector, entry, run, outcome.ending, outcome.result?.final?.lastUsage);
  }

  /** Everything up to the session's creation; on success the pull goes on detached. */
  async function begin(connector: string, entry: InFlight, paseo: CalendarPaseo, detach: (running: Promise<void>) => void): Promise<PullStart> {
    const refuse = (message: string): PullStart => ({ outcome: "refused", message });
    const read = await deps.readSettings();
    if (!read.ok) return refuse(read.message);
    const where = deps.resolveFolder(read.settings);
    if (!where.ok) return refuse(where.message);
    const zakiFolder = where.folder;
    const view = await loadConnectors(zakiFolder, read.settings.sources, deps.store);
    if (view.status !== "valid") return refuse(CONNECTORS_UNREADABLE);
    const server = view.switchedOn.find((name) => sourceIdFor(name) === connector);
    if (server === undefined) return refuse(SWITCHED_OFF);
    const guardrail = await deps.checkGuardrails(zakiFolder);
    if (guardrail !== null) return refuse(guardrail);
    const work = await deps.prepareWorkFolder(zakiFolder, connector);
    if (!work.ok) return refuse(work.message);
    const startedAt = deps.now();
    const scope: CalendarScope = { folder: work.folder, realFolder: await fs.realpath(work.folder), eventsFile: eventsFileName(connector) };
    const run: PullRun = { runId: newRunId(startedAt, deps.randomBytes(4)), startedAt, zakiFolder, settings: read.settings, scope, paseo };
    const built = buildCalendarRequest({
      settings: read.settings,
      server,
      runId: run.runId,
      cwd: work.folder,
      eventsFile: path.join(work.folder, scope.eventsFile),
      today: localDate(startedAt, timeZone()),
      timeZone: timeZone(),
      env: deps.env,
    });
    if (!built.ok) return refuse(built.message);
    await removeEventsFile(scope);
    lastStarted.set(connector, startedAt.getTime());
    let handle: AgentHandle;
    try {
      handle = await paseo.agents.create(built.request);
    } catch (error) {
      deps.log(`zaki-paseo: calendar: run ${run.runId} not started: ${describe(error)}`);
      await finish(connector, entry, run, failed("the session could not be started"), null);
      return refuse(NOT_STARTED + "Paseo could not start it. Try again.");
    }
    detach(runToEnd(connector, server, entry, run, handle));
    return { outcome: "started" };
  }

  async function startPull(connector: string, startedBy: CalendarPull["startedBy"], paseo: CalendarPaseo): Promise<PullStart> {
    const running = inFlight.get(connector);
    if (running !== undefined) {
      if (startedBy === "refresh") running.startedBy = "refresh";
      const first = await running.started;
      return first.outcome === "refused" ? first : { outcome: "joined" };
    }
    let resolveDone: () => void = () => {};
    const entry: InFlight = { startedBy, started: Promise.resolve({ outcome: "started" }), done: new Promise<void>((resolve) => (resolveDone = resolve)) };
    inFlight.set(connector, entry);
    // The store step released it already when the pull was saved; a pull that was not is released here.
    const release = () => {
      if (inFlight.get(connector) === entry) inFlight.delete(connector);
      resolveDone();
    };
    let detached = false;
    entry.started = begin(connector, entry, paseo, (going) => {
      detached = true;
      void going.catch((error) => deps.log(`zaki-paseo: calendar: ${connector} pull not saved: ${describe(error)}`)).finally(release);
    })
      .catch((error): PullStart => {
        deps.log(`zaki-paseo: calendar: ${connector} pull not started: ${describe(error)}`);
        return { outcome: "refused", message: NOT_STARTED + "something went wrong in Zaki. Try again." };
      })
      .finally(() => {
        if (!detached) release();
      });
    return entry.started;
  }

  async function refresh(input: unknown, paseo: CalendarPaseo): Promise<CalendarRefreshOutput> {
    calendarRefreshRpc.input.parse(input);
    const refuse = <R extends "settings-invalid" | "connectors-unreadable" | "no-connectors">(reason: R) => ({ ok: false as const, reason, message: CALENDAR_REFUSALS[reason] });
    const read = await deps.readSettings();
    if (!read.ok) return refuse("settings-invalid");
    const where = deps.resolveFolder(read.settings);
    if (!where.ok) return refuse("settings-invalid");
    const credentials = checkClaudeCredentials(deps.env);
    if (!credentials.ok) return { ok: false, reason: "credentials-set", message: credentials.message };
    const view = await loadConnectors(where.folder, read.settings.sources, deps.store);
    if (view.status !== "valid") return refuse("connectors-unreadable");
    const connectors = view.switchedOn.flatMap((server) => sourceIdFor(server) ?? []);
    if (connectors.length === 0) return refuse("no-connectors");
    return { ok: true, pulls: await Promise.all(connectors.map(async (connector) => ({ connector, ...(await startPull(connector, "refresh", paseo)) }))) };
  }

  return {
    startPull,
    refresh,
    isReading: (connector) => inFlight.has(connector),
    lastStarted: (connector) => lastStarted.get(connector) ?? null,
    settled: async (connector) => {
      await inFlight.get(connector)?.done;
    },
  };
}

const NO_PLUGIN_ROOT = "Zaki could not find the plugin's own folder, so it cannot check that the Zaki folder setting is safe.";

/** The runner's dependencies in the running plugin: settings read fresh, the real folder rules. */
export function createCalendarDeps(settings: ZakiSettingsHandle, pluginRoot: () => InstallFolder, home: string, afterPull?: AfterPull): CalendarRunnerDeps {
  const log = (line: string) => console.error(line);
  return {
    readSettings: () => readZakiSettings(settings),
    resolveFolder: (current) => {
      const root = pluginRoot();
      return root.ok ? resolveZakiFolder(current.folder, { home, pluginRoot: root.root }) : { ok: false, message: `${NO_PLUGIN_ROOT} ${root.reason}` };
    },
    checkGuardrails: (zakiFolder) => checkTemplateGuardrails(zakiFolder, CALENDAR_GUARDRAIL_PATHS, JOB),
    prepareWorkFolder: (zakiFolder, connector) => prepareWorkFolder({ zakiFolder, appData: appDataFor(process.platform, home), job: "calendar", part: connector, title: JOB.title, log }),
    now: () => new Date(),
    randomBytes: (count) => cryptoRandomBytes(count),
    env: process.env,
    store: { fs: nodeStoreFs, now: () => new Date() },
    timeLimitMs: CALENDAR_TIME_LIMIT_MS,
    log,
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    afterPull,
  };
}

/** Registers Refresh; the handler's own `paseo` starts the sessions. */
export function registerCalendarRpcs(server: Pick<PluginServerContext, "handle">, runner: CalendarRunner): void {
  server.handle(calendarRefreshRpc, (input, context) => runner.refresh(input, context.paseo));
}
