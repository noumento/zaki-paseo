// The scheduler (BT-2/T-0058: SCH-1, SCH-2, SCH-6, SCH-7, SCH-9, SET-2; the state read for SCH-10;
// BT-5b/T-0122: SCH-11, the switched-on connectors from the store, skipping one with an open ask, SRC-8).
// One timer, started when the first hook or RPC handler call hands the plugin Paseo's API object
// (SCH-6 note, T-0048) and cleared by the cleanup the plugin returns. Each tick reads the settings
// afresh and works out which sources are due from their run records on disk, never from timer
// state, so a plugin reload neither runs a source twice nor forgets one. A round gathers every due
// source through the same runner as Gather now (its one-run-per-source guard included), catches a
// source up with back-to-back day-sized windows, then starts at most one compile. Skips and
// refusals go to the daemon's log only, once per change of reason. BT-5b/T-0123: a connector whose latest run
// ended with the fixed cannot-list sentence is skipped until a later run ends another way (GTH-15, SCH-11), and
// a run that resumed from its latest note continues the catch-up (GTH-15 cap).
// BT-6b/T-0286 (SCH-12): a catching-up source's next round follows a 10-minute pause after its last gather ended.
import type { ScheduleHeld, ScheduleSourceState, ScheduleStateOutput } from "../../shared/schedule-rpc";
import { scheduleStateInputSchema } from "../../shared/schedule-rpc";
import type { RunRecord } from "../../shared/gather";
import type { ZakiSettings } from "../../shared/settings";
import { CONNECTORS_UNREADABLE, holdsGathers, openAsks, sourceIdFor } from "../../shared/connectors";
import { CANNOT_LIST_REASON } from "../../shared/gather-status";
import { loadConnectors, readAsks, type ConnectorsStoreDeps } from "../connectors/store";
import type { CompilePaseo, CompileRunner } from "../compile/run";
import { CURSOR_OVERLAP_MS, cursorFileName, gatherWindow, MAX_GATHER_WINDOW_MS, readCursor, type CursorRead } from "../gather/cursor";
import type { GatherPaseo, GatherRunner, GatherRunnerDeps } from "../gather/run";
import { describe } from "../session-loop";
import type { ZakiSettingsRead } from "../settings";
import type { CatchUp } from "../episodes/catch-up";
import { learningSkipWords, type LearningRunner, readLearningEpisodes } from "../learning/run";
import { LEARNING_END_MINUTES, LEARNING_START_MINUTES, localDay, readWorkingSessions, recentTurn, type WorkingRead } from "../learning/nightly";
import { readLearningNight, recordLearningNight } from "../learning/state";
import { PREPARE_TIME_LIMIT_MS, type PreparePaseo, type PrepareRunner } from "../prepare/run";
import { createPrepareStep, type PrepareStep } from "../prepare/schedule";
import type { CalendarPaseo } from "../calendar/run";
import { type CalendarStep, type CalendarStepDeps, createCalendarStep } from "../calendar/schedule";

/** How often the scheduler looks for due work; shorter than any interval, so a change applies soon. */
export const TICK_MS = 60 * 1000;
/** The most gathers of one source in one round (TRD Part D global parameters, SCH-9). */
export const MAX_GATHERS_PER_ROUND = 4;
/** SCH-12 (TRD Part P): how long a catching-up source waits after its last gather ended; fixed, not a setting. */
export const CATCH_UP_PAUSE_MS = 10 * 60 * 1000;
/** The log line's reason for a connector skipped while it waits for his answer (SRC-8). */
const WAITING_SKIP = "a question about one of its tools is waiting for your answer on the Zaki screen";
/** The log line's reason for a connector whose latest gather ended cannot-list (GTH-15, SCH-11). */
const CANNOT_LIST_SKIP = "its latest gather found no way to list what changed; Gather now still runs it";

const HOUR_MS = 60 * 60 * 1000;
const PREFIX = "zaki-paseo: schedule: ";

type SchedulerPaseo = GatherPaseo & CompilePaseo;
type SourceId = string;

/**
 * SCH-11: the switched-on connectors by source id, and those an open ask holds (SRC-8), or the store's refusal.
 */
export type ScheduledConnectors = { ok: true; sources: string[]; waiting: string[] } | { ok: false; message: string };

/** SCH-11, SRC-8: reads the store for one tick. Never throws. */
export async function readScheduledConnectors(zakiFolder: string, settingsSources: readonly string[], deps: ConnectorsStoreDeps): Promise<ScheduledConnectors> {
  const view = await loadConnectors(zakiFolder, settingsSources, deps);
  if (view.status !== "valid") return { ok: false, message: CONNECTORS_UNREADABLE };
  // The connectors file's reader refuses a server whose source id SRC-2 refuses, so none is dropped here.
  const ids = (servers: readonly string[]) => servers.flatMap((server) => sourceIdFor(server) ?? []);
  const sources = ids(view.switchedOn);
  const asks = await readAsks(zakiFolder, deps.fs);
  // An asks file that cannot be read counts as an open ask for every connector (T-0121 lane note).
  if (asks.status !== "valid") return { ok: true, sources, waiting: sources };
  const waitingServers = new Set(openAsks(asks.asks, view.rulings).filter(holdsGathers).map((ask) => ask.server));
  return { ok: true, sources, waiting: ids(view.switchedOn.filter((server) => waitingServers.has(server))) };
}

export interface SchedulerDeps {
  /** Reads the settings afresh (SET-2); called on every tick and every state read. */
  readSettings(): Promise<ZakiSettingsRead>;
  /** SCH-11: the switched-on connectors and those waiting for his answer, read from the store at every tick. */
  readConnectors(settings: ZakiSettings): Promise<ScheduledConnectors>;
  /** Reads a source's cursor in the folder the settings name (SCH-8). */
  readCursor(settings: ZakiSettings, source: SourceId): Promise<CursorRead>;
  gather: Pick<GatherRunner, "startGather" | "latestRun" | "settled">;
  compile: Pick<CompileRunner, "startCompile" | "latestCompile">;
  now(): Date;
  /** The daemon's log; never a file in the Zaki folder. */
  log(line: string): void;
  /** BT-5g/T-0208 (DRM-1): the nightly learning run. */
  learning: SchedulerLearningDeps;
  /** BT-5i/T-0269 (TRU-4): one prepare step per tick, never two at once (prepare/schedule.ts). */
  prepare: Pick<PrepareStep, "step">;
  /** BT-6c/T-0295 (CAL-3): one calendar step per tick, which starts the pulls that are due (calendar/schedule.ts). */
  calendar: Pick<CalendarStep, "step">;
}

/** BT-5g/T-0208 (DRM-1): what the nightly learning step reads and starts. */
export interface SchedulerLearningDeps {
  /** T-0206's entry, and the same refusals asked before the quiet wait. */
  runner: Pick<LearningRunner, "startLearning" | "precheck">;
  /** EPI-2: one catch-up pass before the night's checks. */
  catchUp: Pick<CatchUp, "run">;
  /** The last night decided, from state/learning.json. */
  readNight(settings: ZakiSettings): Promise<{ ok: true; night: string | null } | { ok: false; message: string }>;
  /** Records the night before its run starts; null when written, else why not. */
  recordNight(settings: ZakiSettings, night: string): Promise<string | null>;
  /** The episodes' last turns, for the quiet wait; raises when they cannot be read. */
  readEpisodes(settings: ZakiSettings): Promise<readonly { last_turn: string }[]>;
  /** Paseo's session list read for a visible session at work; null when it cannot be read. */
  listWorking(paseo: unknown): Promise<WorkingRead | null>;
  /** The zone the learning hour is read in; none in the running plugin (the system's). */
  timeZone?: string;
}

export interface Scheduler {
  /** Hands the scheduler Paseo's API object; the first usable one starts the timer (SCH-6). */
  hold(paseo: unknown): void;
  /** Clears the timer; no further gather or compile starts (SCH-1). */
  stop(): void;
  /** The schedule.state RPC (contract C3). */
  state(input: unknown): Promise<ScheduleStateOutput>;
  /** Resolves once the current round, if any, has ended. */
  idle(): Promise<void>;
}

function isPaseo(value: unknown): value is SchedulerPaseo {
  const agents = (value as { agents?: { create?: unknown } } | null | undefined)?.agents;
  return typeof agents?.create === "function";
}

/**
 * SCH-11, SRC-8, GTH-15: why the schedule skips a switched-on connector, or null when it reads it on time. The one
 * decision both the round and schedule.state use (BT-5c/T-0160): a connector an open ask holds waits for his answer;
 * one whose latest run ended with the fixed cannot-list sentence (the plugin's own, so a durable signal) is skipped
 * until a later run ends another way.
 */
export function heldBy(waiting: boolean, last: { status: string; failureReason: string | null } | null): ScheduleHeld | null {
  if (waiting) return "waiting";
  if (last !== null && last.status === "failed" && last.failureReason === CANNOT_LIST_REASON) return "cannot-list";
  return null;
}

function intervalMs(settings: ZakiSettings): number {
  return settings.gatherIntervalHours * HOUR_MS;
}

/** SCH-9, SCH-10: a source is catching up while its next window cannot reach now; an unreadable cursor is not. */
export function isCatchingUp(cursor: CursorRead, now: Date): boolean {
  return cursor.ok && gatherWindow(cursor.cursor, now).end.getTime() < now.getTime();
}

/**
 * SCH-7, SCH-12: when a source's next round is due, the one answer the round and schedule.state both read. A source
 * never gathered is due now. A catching-up source whose last gather ended succeeded or capped, and moved the cursor
 * past where its window began, is due one catch-up pause after it ended, or at its interval if that is sooner. Every
 * other source is due one gather interval after its last gather started: a failed or timed-out gather, and one whose
 * cursor did not move (a failed cursor write would otherwise re-read the same day every pause; SCH-9 T-0058 note).
 */
export function nextRoundAt(last: Pick<RunRecord, "status" | "startedAt" | "endedAt" | "window"> | null, cursor: CursorRead, settings: ZakiSettings, now: Date): Date {
  if (last === null) return now;
  const byInterval = Date.parse(last.startedAt) + intervalMs(settings);
  const ended = last.status === "succeeded" || last.status === "capped" ? last.endedAt : null;
  if (ended === null || !isCatchingUp(cursor, now) || !movedPast(cursor, last.window)) return new Date(byInterval);
  return new Date(Math.min(Date.parse(ended) + CATCH_UP_PAUSE_MS, byInterval));
}

/** Whether the cursor is past the position the gathered window started from (its start plus the overlap). */
function movedPast(cursor: CursorRead, window: RunRecord["window"]): boolean {
  if (!cursor.ok || cursor.cursor === null || window === undefined) return false;
  return cursor.cursor.getTime() > Date.parse(window.start) + CURSOR_OVERLAP_MS;
}

export function createScheduler(deps: SchedulerDeps): Scheduler {
  let paseo: SchedulerPaseo | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  let round: Promise<void> | null = null;
  // The last reason logged per key (a source, "round", "compile", "settings"); a line is logged
  // only when its key's reason changes.
  const lastReason = new Map<string, string>();

  function note(key: string, line: string) {
    if (lastReason.get(key) === line) return;
    lastReason.set(key, line);
    deps.log(PREFIX + line);
  }

  /** Gathers one due source, then its catch-up; true when a gather ended with new notes. */
  async function gatherSource(source: SourceId, settings: ZakiSettings, held: SchedulerPaseo): Promise<boolean> {
    const latest = await deps.gather.latestRun({ source });
    if (!latest.ok) {
      note(source, `${source} not checked: ${latest.message}`);
      return false;
    }
    const last = latest.record;
    // GTH-15, SCH-11: the latest run's reason is the plugin's own fixed sentence, so it is a durable signal; a
    // later run that ends another way (a Gather now) lifts the skip.
    if (heldBy(false, last) === "cannot-list") {
      note(source, `${source} skipped: ${CANNOT_LIST_SKIP}`);
      return false;
    }
    const now = deps.now();
    if (nextRoundAt(last, await deps.readCursor(settings, source), settings, now).getTime() > now.getTime()) return false;
    let produced = false;
    for (let count = 0; count < MAX_GATHERS_PER_ROUND; count++) {
      if (stopped) break;
      // The cursor before this gather, so a resumed run is told from one whose cursor did not move.
      const before = await deps.readCursor(settings, source);
      const started = await deps.gather.startGather({ source }, held);
      if (!started.ok) {
        note(source, `${source} gather not started: ${started.message}`);
        break;
      }
      // SCH-2: the runner's one-run-per-source guard answers for Gather now and the schedule alike.
      if (started.alreadyRunning) {
        note(source, `${source} skipped: its previous gather is still going`);
        break;
      }
      lastReason.delete(source);
      await deps.gather.settled(source);
      const after = await deps.gather.latestRun({ source });
      const ended = after.ok ? after.record : null;
      if (ended === null || ended.runId !== started.runId) {
        note(source, `${source} catch-up stopped: the record of gather ${started.runId} could not be read`);
        break;
      }
      if (ended.status !== "succeeded" && ended.status !== "capped") {
        note(source, `${source} catch-up stopped: gather ${ended.runId} ended ${ended.status}`);
        break;
      }
      if (ended.notesValid > 0) produced = true;
      if (ended.window === undefined) break;
      // Red-team round 1, S1: the next window comes from the cursor, so continue only when the cursor
      // moved; otherwise every further gather would re-read the same days.
      const cursor = await deps.readCursor(settings, source);
      if (!cursor.ok) {
        note(source, `${source} catch-up stopped: ${cursor.message}`);
        break;
      }
      const end = Date.parse(ended.window.end);
      const previous = before.ok && before.cursor !== null ? before.cursor.getTime() : null;
      // GTH-15 cap: a run that took the most items moved the cursor forward to its latest note, short of its
      // window's end, so the source is still behind whatever its window's length.
      const resumed = cursor.cursor !== null && cursor.cursor.getTime() < end && (previous === null || cursor.cursor.getTime() > previous);
      if (resumed) continue;
      // SCH-9: the source is still behind while the window just gathered was cut at the longest
      // window, short of the time it was chosen; a window that reached that time ends the catch-up.
      if (end - Date.parse(ended.window.start) < MAX_GATHER_WINDOW_MS) break;
      if (cursor.cursor === null || cursor.cursor.getTime() !== end) {
        note(source, `${source} catch-up stopped: its saved position (${cursorFileName(source)}) did not move after the gather, so the next one would read the same days again`);
        break;
      }
    }
    return produced;
  }

  async function compileAfter(held: SchedulerPaseo) {
    const latest = await deps.compile.latestCompile({});
    if (latest.ok && latest.running) return note("compile", "compile skipped: a compile is still going");
    if (stopped) return;
    const started = await deps.compile.startCompile({}, held);
    if (!started.ok) return note("compile", "compile not started: " + started.message);
    if (started.alreadyRunning) return note("compile", "compile skipped: a compile is still going");
    lastReason.delete("compile");
  }

  async function runRound(held: SchedulerPaseo) {
    const read = await deps.readSettings();
    if (!read.ok) return note("settings", "no round: " + read.message);
    lastReason.delete("settings");
    const settings = read.settings;
    // SCH-11: the switched-on connectors come from the store, read afresh at every tick.
    const connectors = await deps.readConnectors(settings);
    if (!connectors.ok) return note("connectors", "no round: " + connectors.message);
    lastReason.delete("connectors");
    const due: SourceId[] = [];
    for (const source of connectors.sources) {
      // SRC-8: a connector an open ask holds is not gathered; the skip is logged once, again only when the
      // reason changes or the ask closes.
      if (heldBy(connectors.waiting.includes(source), null) === "waiting") {
        note(source, `${source} skipped: ${WAITING_SKIP}`);
        continue;
      }
      if (lastReason.get(source) === `${source} skipped: ${WAITING_SKIP}`) lastReason.delete(source);
      due.push(source);
    }
    const results = await Promise.all(
      due.map((source) =>
        gatherSource(source, settings, held).catch((error) => {
          note(source, `${source} gather stopped: ${describe(error)}`);
          return false;
        }),
      ),
    );
    if (results.some(Boolean) && !stopped) await compileAfter(held);
  }

  // BT-5g/T-0208 (DRM-1): the learning step in flight, apart from the gather round so a long round never holds 03:00.
  let learningStep: Promise<void> | null = null;
  // Nights decided in this process (started or skipped), so a night whose record could not be written is not retried.
  const nightsDecided = new Set<string>();
  // Tonight's attempt: its night, whether catch-up ran, and whether it is waiting for him to stop working.
  let attempt: { night: string; caughtUp: boolean; waiting: boolean; cutLogged: boolean } | null = null;
  // rt1 B1: the night whose lines the log has; a new night logs its skip or wait again, even with the same words.
  let loggedNight: string | null = null;

  /** Ends the night: logged once with its fixed words, recorded in state/learning.json when it can be. */
  async function skipNight(night: string, line: string, settings: ZakiSettings | null) {
    nightsDecided.add(night);
    attempt = null;
    note("learning", line);
    if (settings !== null) {
      const refused = await deps.learning.recordNight(settings, night);
      if (refused !== null) note("learning-record", "learning night not recorded: " + refused);
    }
  }

  /**
   * DRM-1: one learning run a night at 03:00 local, at most. A night's attempt begins on a tick at or after 03:00 and
   * before 05:00; it runs catch-up once (EPI-2), asks the runner's own skips (learning off, a run going, nothing new:
   * each ends the night), then waits while he is working, until 05:00, when the night is skipped. The night is recorded
   * before the run starts, so a reload never starts a second one; a night that cannot be recorded starts nothing.
   */
  async function learningTick(held: SchedulerPaseo): Promise<void> {
    const learning = deps.learning;
    const now = deps.now();
    const local = localDay(now, learning.timeZone);
    if (local.minutes < LEARNING_START_MINUTES || nightsDecided.has(local.date)) return;
    if (loggedNight !== local.date) {
      loggedNight = local.date;
      lastReason.delete("learning");
      lastReason.delete("learning-record");
    }
    if (local.minutes >= LEARNING_END_MINUTES) {
      if (attempt !== null && attempt.night === local.date && attempt.waiting) {
        const read = await deps.readSettings();
        await skipNight(local.date, "learning skipped: he kept working", read.ok ? read.settings : null);
      }
      return;
    }
    const read = await deps.readSettings();
    if (!read.ok) return skipNight(local.date, "learning not started: " + read.message, null);
    const settings = read.settings;
    const recorded = await learning.readNight(settings);
    if (!recorded.ok) return skipNight(local.date, "learning not started: " + recorded.message, null);
    if (recorded.night === local.date) {
      nightsDecided.add(local.date);
      return;
    }
    if (attempt === null || attempt.night !== local.date) attempt = { night: local.date, caughtUp: false, waiting: false, cutLogged: false };
    const tonight = attempt;
    const agents = (held as { agents?: Record<string, unknown> }).agents;
    if (typeof agents?.list !== "function" || typeof agents?.ref !== "function") {
      return skipNight(local.date, "learning not started: Paseo's session list is not available", settings);
    }
    // EPI-2: catch-up first, once a night, so turns the hook missed count as new and as work.
    if (!tonight.caughtUp) {
      tonight.caughtUp = true;
      await learning.catchUp.run(held as unknown as Parameters<CatchUp["run"]>[0]);
    }
    if (stopped) return;
    const ready = await learning.runner.precheck();
    if (!ready.ok) return skipNight(local.date, skipLine(ready.message), settings);
    // The quiet wait: an episode turn under 30 minutes old, or a visible session at work. Unreadable counts as work.
    let working: boolean;
    let why = "he is working";
    try {
      working = recentTurn(await learning.readEpisodes(settings), deps.now());
    } catch {
      working = true;
      why = "the episodes could not be read";
    }
    if (!working) {
      const listed = await learning.listWorking(held);
      if (listed === null) {
        working = true;
        why = "the session list could not be read";
      } else {
        working = listed.working;
        if (listed.cut && !tonight.cutLogged) {
          tonight.cutLogged = true;
          deps.log(PREFIX + "learning: session list cut short");
        }
      }
    }
    if (working) {
      tonight.waiting = true;
      return note("learning", "learning waits: " + why);
    }
    if (stopped) return;
    const refused = await learning.recordNight(settings, local.date);
    nightsDecided.add(local.date);
    attempt = null;
    if (refused !== null) return note("learning", "learning not started: " + refused);
    // rt1 S1: a scheduler stopped while the night was being saved (the plugin unloading) starts nothing.
    if (stopped) return;
    const started = await learning.runner.startLearning({}, held);
    if (!started.ok) return note("learning", skipLine(started.message));
    lastReason.delete("learning");
    deps.log(PREFIX + "learning started");
  }

  // BT-5i/T-0269 (TRU-4): the prepare step in flight, apart from the gather round and the learning step.
  let prepareStep: Promise<void> | null = null;

  /**
   * TRU-4: one prepare step, with the settings read at this tick (SET-2). Its skip line is logged once per change; the
   * step itself logs each run it starts and ends.
   */
  async function prepareTick(held: SchedulerPaseo): Promise<void> {
    const read = await deps.readSettings();
    if (!read.ok) return note("prepare", "no prepare run: " + read.message);
    if (stopped) return;
    const result = await deps.prepare.step(read.settings, held as unknown as PreparePaseo, () => !stopped);
    if (!result.started) return note("prepare", result.line);
    lastReason.delete("prepare");
  }

  // BT-6c/T-0295 (CAL-3): the calendar step in flight, apart from the others. It ends when its pulls have started, not when they end.
  let calendarStep: Promise<void> | null = null;

  /** CAL-3: one calendar step, with the settings read at this tick (SET-2). It keeps its own lines through note. */
  async function calendarTick(held: SchedulerPaseo): Promise<void> {
    const read = await deps.readSettings();
    if (!read.ok) return note("calendar", "no calendar pull: " + read.message);
    if (stopped) return;
    await deps.calendar.step(read.settings, held as unknown as CalendarPaseo, () => !stopped, (key, line) => (line === null ? void lastReason.delete(key) : note(key, line)));
  }

  /** The runner's refusal as a log line: its fixed skip words, or why it did not start. */
  function skipLine(message: string): string {
    const words = learningSkipWords(message);
    return words === "not started" ? "learning not started: " + message : "learning skipped: " + words;
  }

  function tick() {
    if (stopped || paseo === null) return;
    if (learningStep === null) {
      const step = learningTick(paseo)
        .catch((error) => note("learning", "learning step failed: " + describe(error)))
        .finally(() => {
          if (learningStep === step) learningStep = null;
        });
      learningStep = step;
    }
    // TRU-4 (T-0269): never two prepare steps at once; a step lasts as long as its run.
    if (prepareStep === null) {
      const step = prepareTick(paseo)
        .catch((error) => note("prepare", "prepare step failed: " + describe(error)))
        .finally(() => {
          if (prepareStep === step) prepareStep = null;
        });
      prepareStep = step;
    }
    if (calendarStep === null) {
      const step = calendarTick(paseo)
        .catch((error) => note("calendar", "calendar step failed: " + describe(error)))
        .finally(() => {
          if (calendarStep === step) calendarStep = null;
        });
      calendarStep = step;
    }
    if (round !== null) return note("round", "round skipped: the previous round is still going");
    lastReason.delete("round");
    const current = runRound(paseo)
      .catch((error) => note("round", "round failed: " + describe(error)))
      .finally(() => {
        if (round === current) round = null;
      });
    round = current;
  }

  async function state(input: unknown): Promise<ScheduleStateOutput> {
    scheduleStateInputSchema.parse(input);
    const read = await deps.readSettings();
    if (!read.ok) return { ok: false, message: read.message };
    const settings = read.settings;
    const connectors = await deps.readConnectors(settings);
    if (!connectors.ok) return { ok: false, message: connectors.message };
    const sources: ScheduleSourceState[] = [];
    // SCH-11: every switched-on connector, from the store.
    for (const source of connectors.sources) {
      const cursor = await deps.readCursor(settings, source);
      if (!cursor.ok) return { ok: false, message: cursor.message };
      const latest = await deps.gather.latestRun({ source });
      if (!latest.ok) return { ok: false, message: latest.message };
      const now = deps.now();
      const lastRunAt = latest.record?.startedAt ?? null;
      const nextRunAt = nextRoundAt(latest.record, cursor, settings, now);
      const held = heldBy(connectors.waiting.includes(source), latest.record);
      sources.push({
        source,
        enabled: true,
        cursor: cursor.cursor?.toISOString() ?? null,
        lastRunAt,
        nextRunAt: nextRunAt.toISOString(),
        catchingUp: isCatchingUp(cursor, now),
        ...(held === null ? {} : { held }),
      });
    }
    return { ok: true, sources };
  }

  return {
    hold(candidate) {
      if (stopped || paseo !== null || !isPaseo(candidate)) return;
      paseo = candidate;
      timer = setInterval(tick, TICK_MS);
    },
    stop() {
      stopped = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
    },
    state,
    idle: async () => {
      await round;
      await learningStep;
      await prepareStep;
      await calendarStep;
    },
  };
}

/** The scheduler's dependencies in the running plugin: the gather runner's own settings, folder and store rules. */
export function createSchedulerDeps(
  base: Pick<GatherRunnerDeps, "readSettings" | "resolveFolder" | "storeFs" | "now" | "log">,
  gather: SchedulerDeps["gather"],
  compile: SchedulerDeps["compile"],
  learning: Pick<SchedulerLearningDeps, "runner" | "catchUp" | "timeZone">,
  prepare: { runner: Pick<PrepareRunner, "run"> },
  calendar: Pick<CalendarStepDeps, "runner">,
): SchedulerDeps {
  return {
    readSettings: base.readSettings,
    readConnectors: async (settings) => {
      const folder = base.resolveFolder(settings);
      if (!folder.ok) return { ok: false, message: folder.message };
      return readScheduledConnectors(folder.folder, settings.sources, { fs: base.storeFs, now: base.now });
    },
    readCursor: async (settings, source) => {
      const folder = base.resolveFolder(settings);
      if (!folder.ok) return { ok: false, message: folder.message };
      return readCursor({ zakiFolder: folder.folder, now: base.now, fs: base.storeFs }, source);
    },
    gather,
    compile,
    now: base.now,
    log: base.log,
    learning: {
      ...learning,
      readNight: async (settings) => {
        const folder = base.resolveFolder(settings);
        if (!folder.ok) return { ok: false, message: folder.message };
        try {
          return { ok: true, night: await readLearningNight(folder.folder, base.storeFs) };
        } catch (error) {
          return { ok: false, message: describe(error) };
        }
      },
      recordNight: async (settings, night) => {
        const folder = base.resolveFolder(settings);
        if (!folder.ok) return folder.message;
        try {
          await recordLearningNight(folder.folder, night, { fs: base.storeFs, now: base.now });
          return null;
        } catch (error) {
          return describe(error);
        }
      },
      readEpisodes: async (settings) => {
        const folder = base.resolveFolder(settings);
        if (!folder.ok) throw new Error(folder.message);
        return readLearningEpisodes(folder.folder);
      },
      listWorking: (paseo) => readWorkingSessions(paseo),
    },
    // TRU-4 (T-0269): the day is read in the learning night's zone; the record lives in the folder the settings name.
    prepare: createPrepareStep({
      resolveFolder: base.resolveFolder,
      runner: prepare.runner,
      fs: base.storeFs,
      now: base.now,
      timeZone: learning.timeZone,
      limitMs: PREPARE_TIME_LIMIT_MS,
      log: (line) => base.log(PREFIX + line),
    }),
    calendar: createCalendarStep({ resolveFolder: base.resolveFolder, runner: calendar.runner, store: { fs: base.storeFs, now: base.now } }),
  };
}
