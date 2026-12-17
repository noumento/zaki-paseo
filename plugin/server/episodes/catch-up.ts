// BT-5f/T-0193 (EPI-2 and its notes of 2026-12-10 and 2026-12-11): catch-up records each finished turn the
// agent.turn.after hook missed (Paseo dropped the event, or the plugin was not running), once, oldest first. One pass
// runs on the first hook or call that hands the plugin Paseo's API (as the scheduler's hold, SCH-6), and Part L runs
// it before each learning run (`run`). A pass already running is not started twice.
//
// Agent control and writes into the Zaki folder (critical paths 2 and 5). It never writes an episode itself: every
// turn goes through the recorder's recordTurn (capture.ts), the hook's own task check, his-words decision, queue and
// write, so a hook turn and a caught turn on one chat cannot lose each other (plan ruling 2026-12-11 10:54 UTC).
// In order, each step failing closed:
// 1. the start snapshot, queued through the recorder's queue before anything else, so it sits ahead of the write of
//    the hook that started the pass: settings, the folder check, setup finished, the setting noted in
//    state/episodes.json (off or damaged: nothing listed, nothing read), then every session's newest recorded turn;
// 2. Paseo's session list with archived chats (T-0188: an archived chat's timeline reads without reopening it),
//    page by page up to the page cap; past it the pass stops listing and says so;
// 3. per session, skipped without a read: a background, internal or plugin session, an id of another shape, a chat
//    whose last change (updatedAt) is not newer than both the recording start and its newest recorded turn
//    (updatedAt, because a turn Claude takes by itself moves only it), a forgotten chat;
// 4. one tail read of the session's newest entries, whole turns, within the read budget, checked against the pass's
//    time budget before it starts; the latest turn of a session still working is the hook's;
// 5. each turn not yet recorded that ended after recording started and no later than the list's last change for the
//    session (a newer one may still be running), oldest first, one at a time.
// After stop (the plugin reloading or removed), the pass lists, reads and records nothing more.
// The log says only fixed words and counts, never a chat's text or id.
import { promises as fsp } from "node:fs";
import type { PluginHookContext } from "@getpaseo/plugin/server";
import { PASEO_ID_PATTERN } from "../../shared/episodes";
import { PLUGIN_METADATA_KEY, setupDone, withinBudget } from "../brain/hook";
import { type ConnectorsStoreDeps, nodeConnectorsDeps } from "../connectors/store";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { readZakiSettings } from "../settings";
import { type EpisodeRecorder, NOT_RECORDED_PREFIX, READ_BUDGET_MS, type RecorderPaseo } from "./capture";
import { parseEpisodeFile } from "./format";
import { isSessionForgotten } from "./forgotten";
import { noteLearnSetting } from "./state";
import { type EpisodeParser, type EpisodeStoreDeps, type EpisodeStoreMeta, listEpisodes, nodeEpisodeStoreDeps } from "./store";

export const CATCH_UP_PREFIX = "zaki-paseo: catch-up: ";
/** Sessions asked for per page of Paseo's list (its request's maximum), and the most pages one pass reads. */
export const CATCH_UP_PAGE_LIMIT = 200;
export const CATCH_UP_PAGE_CAP = 10;
/** The newest timeline entries one read asks for (plan ruling 2026-12-11 10:54 UTC; the walk confirms it). */
export const CATCH_UP_TIMELINE_LIMIT = 500;
/** No chat's read starts after a pass has run this long. */
export const CATCH_UP_BUDGET_MS = 60 * 1000;
/**
 * How much newer than the list's last change a turn's last entry may be and still count as finished. Paseo moves the
 * last-change time a few milliseconds BEFORE it saves a turn Claude takes by itself (QUOTED from Paseo's source by the
 * round-2 reviewer, not measured), so only a turn MORE than this newer is left to the hook (ruling 2026-12-11 11:38 UTC).
 */
export const RUNNING_TURN_TOLERANCE_MS = 2 * 1000;

type ListFn = PluginHookContext["paseo"]["agents"]["list"];
export type CatchUpPaseo = { agents: { list: ListFn; ref: RecorderPaseo["agents"]["ref"] } };

export interface CatchUpDeps extends ReadNoteHandlerDeps {
  recorder: Pick<EpisodeRecorder, "serially" | "recordTurn">;
  log: (line: string) => void;
  now?: () => Date;
  state?: ConnectorsStoreDeps;
  store?: EpisodeStoreDeps;
  readBudgetMs?: number;
  passBudgetMs?: number;
  pageCap?: number;
  timelineLimit?: number;
}

export type CatchUpOutcome =
  | { status: "done"; listed: number; read: number; unchanged: number; recorded: number }
  | { status: "already-running" }
  | { status: "stopped" }
  | { status: "not-run"; reason: string };

export interface CatchUp {
  /** Starts one pass on the first usable Paseo object; every later call does nothing. */
  hold(paseo: unknown): void;
  /** One pass now, unless one is running (Part L). Never throws. */
  run(paseo: CatchUpPaseo): Promise<CatchUpOutcome>;
  /** No pass starts after this. */
  stop(): void;
  /** Resolves once the running pass, if any, has ended. */
  idle(): Promise<void>;
}

type Record_ = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Record_ => typeof value === "object" && value !== null && !Array.isArray(value);
const isPaseoId = (value: unknown): value is string => typeof value === "string" && PASEO_ID_PATTERN.test(value);

function isCatchUpPaseo(value: unknown): value is CatchUpPaseo {
  const agents = isRecord(value) ? value.agents : undefined;
  return isRecord(agents) && typeof agents.list === "function" && typeof agents.ref === "function";
}

interface SessionMeta extends EpisodeStoreMeta {
  readonly lastTurn: number;
  readonly turns: readonly string[];
}
const sessionMeta: EpisodeParser<SessionMeta> = (text) => {
  const parsed = parseEpisodeFile(text);
  if (!parsed.ok) return null;
  const { episode } = parsed;
  return { id: episode.id, sessionId: episode.session, started: episode.started, lastTurn: Date.parse(episode.last_turn), turns: episode.turns };
};

interface Snapshot {
  root: string;
  since: number;
  /** Per session: its newest recorded turn's time and every turn id recorded. */
  sessions: Map<string, { lastTurn: number; turns: Set<string> }>;
}

interface TurnGroup {
  turnId: string;
  items: unknown[];
  /** The time of the turn's last entry; NaN when any of its entries has no readable time. */
  end: number;
}

export const WORKING = new Set(["running", "initializing"]);

export function createCatchUp(deps: CatchUpDeps): CatchUp {
  const now = deps.now ?? (() => new Date());
  const state = deps.state ?? nodeConnectorsDeps;
  const store = deps.store ?? nodeEpisodeStoreDeps;
  const readBudgetMs = deps.readBudgetMs ?? READ_BUDGET_MS;
  const passBudgetMs = deps.passBudgetMs ?? CATCH_UP_BUDGET_MS;
  const pageCap = deps.pageCap ?? CATCH_UP_PAGE_CAP;
  const timelineLimit = deps.timelineLimit ?? CATCH_UP_TIMELINE_LIMIT;

  let running: Promise<CatchUpOutcome> | null = null;
  let held = false;
  let stopped = false;

  function log(line: string): void {
    try {
      deps.log(line);
    } catch {
      // A log that fails changes nothing.
    }
  }

  /** Step 1, run inside the recorder's queue. */
  async function snapshot(): Promise<Snapshot | string> {
    let settings: Awaited<ReturnType<typeof readZakiSettings>>;
    try {
      settings = await readZakiSettings(deps.settings);
    } catch {
      return "settings-invalid";
    }
    if (!settings.ok) return "settings-invalid";
    let root: string;
    try {
      const resolved = await deps.resolveFolder(settings.settings.folder);
      if (!resolved.ok) return "folder-unusable";
      root = resolved.folder;
    } catch {
      return "folder-unusable";
    }
    const setup = await setupDone(root, { lstat: (file) => fsp.lstat(file, { bigint: true }) });
    if (setup !== "yes") return "setup-not-done";
    const noted = await noteLearnSetting(root, settings.settings.learnFromWork, { ...state, now });
    if (!noted.ok) return noted.reason;
    const since = Date.parse(noted.since);
    if (Number.isNaN(since)) return "state-unreadable";
    const listing = await listEpisodes(root, sessionMeta, store);
    if (!listing.ok) return "episodes-unreadable";
    const sessions = new Map<string, { lastTurn: number; turns: Set<string> }>();
    for (const { meta } of listing.episodes) {
      // A history episode (TTY-6) records no chat, so it says nothing about which chats to read.
      if (meta.sessionId === null) continue;
      const known = sessions.get(meta.sessionId) ?? { lastTurn: Number.NEGATIVE_INFINITY, turns: new Set<string>() };
      if (meta.lastTurn > known.lastTurn) known.lastTurn = meta.lastTurn;
      for (const id of meta.turns) known.turns.add(id);
      sessions.set(meta.sessionId, known);
    }
    return { root, since, sessions };
  }

  /** Step 2: the listed sessions, up to the page cap; "stopped" once the plugin is stopping. */
  async function listSessions(paseo: CatchUpPaseo): Promise<unknown[] | null | "stopped"> {
    const agents: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < pageCap; page += 1) {
      if (stopped) return "stopped";
      let listed: unknown;
      try {
        const request = paseo.agents.list({
          filter: { includeArchived: true },
          sort: [{ key: "updated_at", direction: "desc" }],
          page: cursor === undefined ? { limit: CATCH_UP_PAGE_LIMIT } : { limit: CATCH_UP_PAGE_LIMIT, cursor },
        });
        listed = await withinBudget(request, readBudgetMs);
      } catch {
        listed = null;
      }
      if (!isRecord(listed) || !Array.isArray(listed.entries) || !isRecord(listed.pageInfo)) {
        log(CATCH_UP_PREFIX + "the session list could not be read");
        return agents.length === 0 ? null : agents;
      }
      const entries: readonly unknown[] = listed.entries;
      agents.push(...entries.map((entry) => (isRecord(entry) ? entry.agent : null)));
      if (listed.pageInfo.hasMore !== true) return agents;
      const next = listed.pageInfo.nextCursor;
      if (typeof next !== "string" || next === "") {
        log(CATCH_UP_PREFIX + "the session list gave no next page");
        return agents;
      }
      cursor = next;
    }
    log(CATCH_UP_PREFIX + "the session list stopped at the page cap");
    return agents;
  }

  /** Step 4: the session's newest turns, whole, in timeline order; or null when the read failed. */
  async function readTurns(paseo: CatchUpPaseo, session: string, since: number): Promise<TurnGroup[] | null> {
    let page: unknown;
    try {
      page = await withinBudget(paseo.agents.ref(session).timeline.refetch({ direction: "tail", limit: timelineLimit, wholeTurns: true }), readBudgetMs);
    } catch {
      page = null;
    }
    if (!isRecord(page) || page.error !== null || !Array.isArray(page.entries)) return null;
    const entries: readonly unknown[] = page.entries;
    const groups: TurnGroup[] = [];
    const byId = new Map<string, TurnGroup>();
    let oldest = Number.POSITIVE_INFINITY;
    for (const entry of entries) {
      if (!isRecord(entry)) continue;
      const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
      if (!Number.isNaN(at) && at < oldest) oldest = at;
      if (!isPaseoId(entry.turnId)) continue;
      let group = byId.get(entry.turnId);
      if (group === undefined) {
        group = { turnId: entry.turnId, items: [], end: Number.NEGATIVE_INFINITY };
        byId.set(entry.turnId, group);
        groups.push(group);
      }
      group.items.push(entry.item);
      // A turn's time is its last entry's; an entry with no readable time makes the turn's time unknown (NaN stays NaN).
      group.end = Math.max(group.end, at);
    }
    if (page.hasOlder === true && oldest > since) log(CATCH_UP_PREFIX + "a chat's read was cut at the entry limit; older turns are not caught");
    return groups;
  }

  async function pass(paseo: CatchUpPaseo): Promise<CatchUpOutcome> {
    const started = now().getTime();
    // Step 1: queued before anything else (the first statement, so before any await).
    const taken = await deps.recorder.serially(snapshot);
    if (taken === "queue-full") return notRun("queue-full");
    if (typeof taken === "string") return notRun(taken);
    const { root, since, sessions } = taken;

    // Step 2.
    const agents = await listSessions(paseo);
    if (agents === "stopped") return halted();
    if (agents === null) return notRun("list-failed");

    let read = 0;
    let unchanged = 0;
    let recorded = 0;
    for (const agent of agents) {
      // Step 3.
      if (!isRecord(agent) || !isPaseoId(agent.id)) continue;
      if (agent.background === true || agent.internal === true) continue;
      const metadata = agent.metadata === undefined || agent.metadata === null ? {} : agent.metadata;
      if (!isRecord(metadata) || Object.hasOwn(metadata, PLUGIN_METADATA_KEY)) continue;
      const session = agent.id;
      const known = sessions.get(session);
      const updated = typeof agent.updatedAt === "string" ? Date.parse(agent.updatedAt) : Number.NaN;
      if (Number.isNaN(updated)) continue;
      if (updated <= Math.max(since, known?.lastTurn ?? Number.NEGATIVE_INFINITY)) {
        unchanged += 1;
        continue;
      }
      if (await isSessionForgotten(root, session, state.fs)) continue;

      // Step 4. A stopped catch-up (the plugin reloading) reads and writes nothing more (red-team round 1, S3).
      if (stopped) return halted();
      if (now().getTime() - started >= passBudgetMs) {
        log(CATCH_UP_PREFIX + "the pass stopped at its time budget");
        break;
      }
      read += 1;
      const groups = await readTurns(paseo, session, since);
      if (groups === null) {
        log(CATCH_UP_PREFIX + "a chat could not be read");
        continue;
      }
      const working = (typeof agent.status === "string" && WORKING.has(agent.status)) || (agent.activeTurn !== undefined && agent.activeTurn !== null);
      if (working) groups.pop();

      // Step 5.
      const title = typeof agent.title === "string" ? agent.title : null;
      let stop = false;
      for (const [index, group] of groups.entries()) {
        if (known?.turns.has(group.turnId)) continue;
        if (Number.isNaN(group.end) || group.end <= since) continue;
        // A turn with an entry newer than the list's last change may still be running when read: the hook's
        // (red-team round 1, S1). Paseo's list predates it, so its status above says nothing about it.
        if (group.end > updated + RUNNING_TURN_TOLERANCE_MS) {
          log(CATCH_UP_PREFIX + "a turn newer than the session list was left to the hook");
          continue;
        }
        if (stopped) return halted();
        const reason = await deps.recorder.recordTurn({
          root,
          session,
          title,
          turnId: group.turnId,
          metadata,
          items: group.items,
          at: new Date(group.end).toISOString(),
          earlier: groups.slice(0, index).map((earlier) => earlier.turnId),
        });
        if (reason === null) {
          recorded += 1;
        } else if (reason === "queue-full") {
          log(CATCH_UP_PREFIX + "the write queue is full; the next pass goes on");
          stop = true;
          break;
        } else if (reason !== "already-recorded") {
          log(NOT_RECORDED_PREFIX + reason);
        }
      }
      if (stop) break;
    }
    log(CATCH_UP_PREFIX + `pass done: ${agents.length} chats listed, ${read} read, ${unchanged} unchanged, ${recorded} turns recorded`);
    return { status: "done", listed: agents.length, read, unchanged, recorded };
  }

  function halted(): CatchUpOutcome {
    log(CATCH_UP_PREFIX + "the pass stopped: the plugin is stopping");
    return { status: "stopped" };
  }

  function notRun(reason: string): CatchUpOutcome {
    log(CATCH_UP_PREFIX + "not run: " + reason);
    return { status: "not-run", reason };
  }

  function run(paseo: CatchUpPaseo): Promise<CatchUpOutcome> {
    if (running !== null) return Promise.resolve({ status: "already-running" });
    const current = pass(paseo)
      .catch((): CatchUpOutcome => notRun("unexpected"))
      .finally(() => {
        if (running === current) running = null;
      });
    running = current;
    return current;
  }

  return {
    hold(candidate) {
      if (stopped || held || !isCatchUpPaseo(candidate)) return;
      held = true;
      void run(candidate);
    },
    run,
    stop() {
      stopped = true;
    },
    idle: async () => {
      await running;
    },
  };
}
