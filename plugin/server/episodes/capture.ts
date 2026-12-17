// BT-5f/T-0192 (EPI-1, EPI-2, EPI-3, EPI-5): the agent.turn.after hook that records each finished turn of his
// visible chats into that chat's episode, with no model call. Paseo does not wait for this hook (waits: false in
// @getpaseo/plugin 0.19.1), and it never throws: every turn it does not record is one fixed reason code in the log,
// never text from the chat.
//
// Agent control and writes into the Zaki folder (critical paths 2 and 5). In order, each step failing closed:
// 1. the payload alone: only a visible session (background false), with no parent agent (a helper is a step of its
//    chat's turn, never an episode: the Human's ruling 2026-12-11), without the plugin's own metadata key, with ids
//    of the episode schema's shape; nothing is read before this;
// 2. Zaki's settings (unreadable or invalid: nothing, the 22:51 acceptance), the folder check, setup finished;
// 3. state/episodes.json notes the setting seen; off, or that file damaged: nothing;
// 4. a chat already forgotten: nothing (the check that binds runs again inside the store's write, step 7);
// 5. the turn's entries, read at hook time by the documented whole-turn tail read, within a budget, keeping only
//    entries carrying this turn id (a newer turn started: none; a canceled turn's pending calls have no turn id);
// 6. the kind: a task only when the task file names this session back (the two-way check of today/read.ts); else an
//    interview when the metadata carries the interview key (INT-2, BT-5i/T-0259); else a chat;
// 7. one write queue per recorder: list this session's episodes, drop a turn already recorded in any of them, append
//    to the newest when it is open and its last turn is within the episode gap, or start a new one (a closed newest
//    episode always starts a new one: Part L planning note, DRM-4), and write it at the month of
//    its start (episodeMonthOf), within the store's size cap, with unlessForgotten as the store's write check.
import { randomBytes as nodeRandomBytes } from "node:crypto";
import { promises as fsp } from "node:fs";
import type { PluginHookContext, PluginHookPayload } from "@getpaseo/plugin/server";
import { type Episode, type EpisodeTrigger, PASEO_ID_PATTERN } from "../../shared/episodes";
import { LEARNED_SKILL_NAME_PREFIX } from "../../shared/learned-skill";
import type { SkillsState, SkillStateEntry } from "../../shared/skills";
import { isTaskId, type Task } from "../../shared/tasks";
import { PLUGIN_METADATA_KEY, setupDone, withinBudget } from "../brain/hook";
import { type ConnectorsStoreDeps, nodeConnectorsDeps } from "../connectors/store";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { readZakiSettings } from "../settings";
import { INTERVIEW_METADATA_KEY } from "../interview/start";
import { TASK_METADATA_KEY } from "../tasks/start";
import { nodeTaskStoreDeps, readTask, type TaskStoreDeps } from "../tasks/store";
import { parseEpisodeFile, renderEpisode } from "./format";
import { isSessionForgotten, unlessForgotten } from "./forgotten";
import { noteLearnSetting } from "./state";
import {
  type EpisodeParser,
  type EpisodeRef,
  type EpisodeStoreDeps,
  type EpisodeStoreMeta,
  episodeMonthOf,
  type LearnedUpdate,
  listEpisodes,
  MAX_EPISODE_FILE_BYTES,
  nodeEpisodeStoreDeps,
  updateLearned,
  writeEpisode,
} from "./store";
import { changeSkillsState, nodeSkillStoreDeps, readSkillsState, type SkillStoreDeps } from "../skills/store";
import { appendTurn, newEpisode, newEpisodeId, triggerFromTask, type TurnDelta, turnDelta } from "./turn";

/** Part K "Episode gap": a session with no turn for longer than this starts a new episode on its next turn. */
export const EPISODE_GAP_MS = 8 * 60 * 60 * 1000;
export const READ_BUDGET_MS = 5000;
export const HOOK_BUDGET_MS = 10000;
/** The most recordings waiting for the write queue; past it a turn is left to catch-up (T-0193). */
export const MAX_PENDING_RECORDINGS = 20;

/** Every reason a turn is not recorded; each is logged as "zaki-paseo: episode not recorded: <reason>". */
export const NOT_RECORDED = [
  "bad-payload",
  "background",
  "helper",
  "plugin-session",
  "bad-ids",
  "no-turn-id",
  "settings-invalid",
  "folder-unusable",
  "setup-not-done",
  "learning-off",
  "state-unreadable",
  "state-unwritable",
  "forgotten",
  "read-failed",
  "read-timeout",
  "read-error",
  "turn-not-found",
  "queue-full",
  "episodes-unreadable",
  "already-recorded",
  "episode-invalid",
  "too-large",
  "write-failed",
  "unexpected",
] as const;
export type NotRecorded = (typeof NOT_RECORDED)[number];
export const NOT_RECORDED_PREFIX = "zaki-paseo: episode not recorded: ";
/** BT-5h/T-0235 (LRN-11 (3)): a recorded turn whose skills' last use could not be written; a fixed reason follows. */
export const LAST_USE_NOT_RECORDED_PREFIX = "zaki-paseo: skill last use not recorded: ";
/**
 * BT-5h/T-0235 (orchestrator's ruling Q3 (b)): a Skill call to a learned skill's name with no status at all. The status
 * is declared by Paseo, not measured here, so the walk must tell this silent case from "not used".
 */
export const SKILL_CALL_NO_STATUS_LINE = "zaki-paseo: a skill call had no status; not recorded";

export interface TurnRecorderDeps extends ReadNoteHandlerDeps {
  log: (line: string) => void;
  now?: () => Date;
  randomBytes?: (count: number) => Uint8Array;
  store?: EpisodeStoreDeps;
  /** The skill store's file operations (state/skills.json), T-0235. */
  skills?: SkillStoreDeps;
  state?: ConnectorsStoreDeps;
  tasks?: TaskStoreDeps;
  write?: typeof writeEpisode;
  render?: (episode: Episode) => string;
  readBudgetMs?: number;
  hookBudgetMs?: number;
  maxPending?: number;
}

export type TurnRecorder = (payload: PluginHookPayload<"agent.turn.after">, context: PluginHookContext) => Promise<void>;

/** One turn catch-up read from a session's timeline (T-0193), recorded through the hook's own decision and queue. */
export interface CaughtTurn {
  /** The Zaki folder, as catch-up resolved it. */
  root: string;
  session: string;
  title: string | null;
  turnId: string;
  /** The listed session's metadata. */
  metadata: Readonly<Record<string, unknown>>;
  /** The turn's timeline items, read as unknown. */
  items: readonly unknown[];
  /** ISO time the turn ended: its last entry's timestamp. */
  at: string;
  /** The turn ids before this turn in the timeline catch-up read. */
  earlier: readonly string[];
}

export interface EpisodeRecorder {
  /** The agent.turn.after hook. */
  hook: TurnRecorder;
  /**
   * The one write queue (cross-lane contract, T-0193/T-0194): `work` runs after every write queued before it, one
   * at a time. Past the pending cap it answers "queue-full" and `work` never runs. A rejection of `work` reaches the
   * caller and the queue goes on.
   */
  serially<T>(work: () => Promise<T>): Promise<T | "queue-full">;
  /** Catch-up's entry: the hook's own task check, his-words decision, queue and write. */
  recordTurn(turn: CaughtTurn): Promise<NotRecorded | null>;
  /**
   * The learning run's entry (BT-5g/T-0202, rt1 S1): store.ts's updateLearned, run through this queue so a turn or a
   * verdict written at the same moment cannot overwrite what it settled. The only way the learning run (T-0207) calls it.
   */
  updateLearned(root: string, ref: EpisodeRef, update: LearnedUpdate): Promise<Awaited<ReturnType<typeof updateLearned>> | "queue-full">;
}

type Record_ = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Record_ => typeof value === "object" && value !== null && !Array.isArray(value);
const isPaseoId = (value: unknown): value is string => typeof value === "string" && PASEO_ID_PATTERN.test(value);

/** The slice of the hook context's paseo the recorder uses. */
type TimelineRefetch = ReturnType<PluginHookContext["paseo"]["agents"]["ref"]>["timeline"]["refetch"];
export type RecorderPaseo = { agents: { ref: (agent: string) => { timeline: { refetch: TimelineRefetch } } } };

/** The documented read of the turn that just ended (agent.turn.after's own comment). */
export const WHOLE_TURN_READ = { direction: "tail", limit: 1, wholeTurns: true } as const;

interface ListedMeta extends EpisodeStoreMeta {
  readonly episode: Episode;
}
/** The store's list, keeping each whole episode that parses. */
const wholeEpisodes: EpisodeParser<ListedMeta> = (text) => {
  const parsed = parseEpisodeFile(text);
  return parsed.ok ? { id: parsed.episode.id, sessionId: parsed.episode.session, started: parsed.episode.started, episode: parsed.episode } : null;
};

interface Turn {
  root: string;
  session: string;
  title: string | null;
  turnId: string;
  task: Task | null;
  delta: TurnDelta;
  /** Whether the session's metadata carries the task key (TASK_METADATA_KEY), bound or not. */
  taskKey: boolean;
  /** Whether the session's metadata carries the interview key (INTERVIEW_METADATA_KEY, INT-2). */
  interviewKey: boolean;
  /** When the turn ended; null for the hook, whose turn has just ended (the recorder's clock). */
  at: Date | null;
  /** The turn ids known to come before this turn; "all" for the hook, whose turn is the session's newest. */
  earlier: ReadonlySet<string> | "all";
}

export function createTurnRecorder(deps: TurnRecorderDeps): TurnRecorder {
  return createEpisodeRecorder(deps).hook;
}

export function createEpisodeRecorder(deps: TurnRecorderDeps): EpisodeRecorder {
  const now = deps.now ?? (() => new Date());
  const randomBytes = deps.randomBytes ?? ((count: number) => nodeRandomBytes(count));
  const store = deps.store ?? nodeEpisodeStoreDeps;
  const state = deps.state ?? nodeConnectorsDeps;
  const tasks = deps.tasks ?? nodeTaskStoreDeps;
  const write = deps.write ?? writeEpisode;
  const render = deps.render ?? renderEpisode;
  const readBudgetMs = deps.readBudgetMs ?? READ_BUDGET_MS;
  const hookBudgetMs = deps.hookBudgetMs ?? HOOK_BUDGET_MS;
  const maxPending = deps.maxPending ?? MAX_PENDING_RECORDINGS;
  const skillDeps = deps.skills ?? nodeSkillStoreDeps;

  let queue: Promise<unknown> = Promise.resolve();
  let pending = 0;

  function log(line: string): void {
    try {
      deps.log(line);
    } catch {
      // A log that fails changes nothing.
    }
  }

  /** The turn's entries: those carrying this turn id, from the documented whole-turn read. */
  async function readTurn(paseo: RecorderPaseo, session: string, turnId: string): Promise<unknown[] | NotRecorded> {
    let read: ReturnType<TimelineRefetch>;
    try {
      read = paseo.agents.ref(session).timeline.refetch({ ...WHOLE_TURN_READ });
    } catch {
      return "read-failed";
    }
    let page: Awaited<ReturnType<TimelineRefetch>> | "timeout";
    try {
      // withinBudget handles a read that rejects after the budget, so it is never an unhandled rejection.
      page = await withinBudget(read, readBudgetMs);
    } catch {
      return "read-failed";
    }
    if (page === "timeout") return "read-timeout";
    if (!isRecord(page) || page.error !== null || !Array.isArray(page.entries)) return "read-error";
    // Entries are read as unknown: every field is checked before it is used.
    const entries: readonly unknown[] = page.entries;
    const items = entries.filter((entry): entry is Record_ => isRecord(entry) && entry.turnId === turnId).map((entry) => entry.item);
    return items.length === 0 ? "turn-not-found" : items;
  }

  /** The episode this turn goes into, and that episode with the turn added; or why not. */
  async function save(turn: Turn): Promise<NotRecorded | null> {
    const listing = await listEpisodes(turn.root, wholeEpisodes, store);
    if (!listing.ok) return "episodes-unreadable";
    const mine = listing.episodes.map((listed) => listed.meta.episode).filter((episode) => episode.session === turn.session);
    // EPI-2: a turn is appended at most once, whichever of the session's episodes holds it.
    if (mine.some((episode) => episode.turns.includes(turn.turnId))) return "already-recorded";
    const at = turn.at ?? now();
    // T-0235: state/skills.json, read once and only when the turn used a learned skill; a refusal's reason otherwise.
    const learned = turn.delta.learnedSkills;
    const skills = learned.length === 0 ? null : await readSkills(turn.root);
    const newest = mine.reduce<Episode | null>((best, episode) => (best === null || Date.parse(episode.last_turn) > Date.parse(best.last_turn) ? episode : best), null);
    // A caught turn older than the newest episode's last turn joins it without moving its last turn back (T-0193).
    let appendAt = at;
    let updated: Episode;
    try {
      let episode: Episode;
      // DRM-4 (T-0202): an episode the learning run or the plugin closed takes no more turns, even inside the gap.
      if (newest !== null && newest.status === "open" && at.getTime() - Date.parse(newest.last_turn) <= EPISODE_GAP_MS) {
        episode = newest;
        if (Date.parse(newest.last_turn) > at.getTime()) appendAt = new Date(newest.last_turn);
      } else {
        episode = newEpisode({
          id: newEpisodeId(randomBytes),
          session: turn.session,
          title: turn.title,
          // INT-2 (T-0259): a task bound by the two-way check, else the interview by its key, else a chat.
          kind: turn.task !== null ? "task" : turn.interviewKey ? "interview" : "chat",
          task: turn.task?.id ?? null,
          project: turn.task?.project ?? null,
          started: at.toISOString(),
          trigger: turn.task === null ? null : taskTrigger(mine, turn.task),
        });
      }
      // "First": no recorded turn of the session is known to come before this one (rulings 10:25 and 10:34 UTC).
      const earlier = turn.earlier;
      const first = !mine.some((recorded) => recorded.turns.some((id) => earlier === "all" || earlier.has(id)));
      updated = appendTurn(episode, hisWords(turn, first), appendAt.toISOString());
      // An older turn added late never changes Last reply, even an empty one (red-team rounds 1 S2 and 2 N-a).
      if (appendAt !== at) updated = { ...updated, last_reply: episode.last_reply };
      // LRN-9 (1), the orchestrator's ruling Q2: the first learned skill the episode records stays.
      if (updated.skill_used === null && skills !== null) {
        const slug = learned[0];
        const version = typeof skills === "string" ? null : versionAt(entryOf(skills, slug), at, turn.at === null);
        updated = { ...updated, skill_used: { name: LEARNED_SKILL_NAME_PREFIX + slug, version } };
      }
    } catch {
      return "episode-invalid";
    }
    // The 23:03 acceptance: the month only from the start, and never a text over the store's cap.
    const month = episodeMonthOf(updated.started);
    if (month === null) return "episode-invalid";
    let text: string;
    try {
      text = render(updated);
    } catch {
      return "episode-invalid";
    }
    if (Buffer.byteLength(text, "utf8") > MAX_EPISODE_FILE_BYTES) return "too-large";
    // The 00:01 acceptance: the forgotten-chat check runs inside the store's write lock.
    const written = await write(turn.root, { month, id: updated.id }, text, store, unlessForgotten(turn.root, turn.session, state.fs));
    if (written.ok) {
      if (skills !== null) await noteLastUse(turn.root, learned, at, skills);
      return null;
    }
    return written.reason === "refused" ? "forgotten" : "write-failed";
  }

  /** The skills state, or the reason it could not be read. Never throws. */
  async function readSkills(root: string): Promise<SkillsState | string> {
    try {
      const read = await readSkillsState(root, skillDeps);
      return read.ok ? read.state : read.reason;
    } catch {
      return "unexpected";
    }
  }

  /**
   * LRN-11 (3): moves each used skill's last use to the turn's time, never back, after the episode was written. Only an
   * entry that exists and is installed moves (the orchestrator's ruling Q1); a state that could not be read is never
   * written. Runs inside the episode queue, then takes the skill store's lock: install never waits on the episode queue.
   */
  async function noteLastUse(root: string, slugs: readonly string[], at: Date, skills: SkillsState | string): Promise<void> {
    if (typeof skills === "string") {
      log(LAST_USE_NOT_RECORDED_PREFIX + skills);
      return;
    }
    const moved = (state: SkillsState): Record<string, SkillStateEntry> => {
      const next: Record<string, SkillStateEntry> = {};
      for (const slug of slugs) {
        const entry = entryOf(state, slug);
        if (entry === undefined || entry.installed === null) continue;
        if (entry.lastUsed !== null && Date.parse(entry.lastUsed) >= at.getTime()) continue;
        next[slug] = { ...entry, lastUsed: at.toISOString() };
      }
      return next;
    };
    if (Object.keys(moved(skills)).length === 0) return;
    try {
      const changed = await changeSkillsState(root, (current) => ({ ...current, skills: { ...current.skills, ...moved(current) } }), skillDeps);
      if (!changed.ok) log(LAST_USE_NOT_RECORDED_PREFIX + changed.reason);
    } catch {
      log(LAST_USE_NOT_RECORDED_PREFIX + "unexpected");
    }
  }

  /** One piece of work at a time; past the cap nothing runs and the answer is "queue-full". */
  function serially<T>(work: () => Promise<T>): Promise<T | "queue-full"> {
    if (pending >= maxPending) return Promise.resolve("queue-full");
    pending += 1;
    // The slot is freed before the caller sees the answer, so a caller queuing one piece after another never meets a full queue.
    const run = queue.then(work).finally(() => {
      pending -= 1;
    });
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** One write at a time; past the cap a turn is left to catch-up (T-0193). */
  function enqueue(turn: Turn): Promise<NotRecorded | null> {
    return serially(() => save(turn)).catch((): NotRecorded => "unexpected");
  }

  /** Step 6 and 7, shared by the hook and catch-up: the two-way task check, the turn's delta, the queue. */
  async function queueTurn(
    root: string,
    session: string,
    title: string | null,
    turnId: string,
    metadata: Record_,
    items: readonly unknown[],
    at: Date | null,
    earlier: ReadonlySet<string> | "all",
  ): Promise<NotRecorded | null> {
    const metadataTask = metadata[TASK_METADATA_KEY];
    let task: Task | null = null;
    if (typeof metadataTask === "string" && isTaskId(metadataTask)) {
      const read = await readTask(root, metadataTask, tasks);
      if (read.ok && read.task.session === session) task = read.task;
    }
    const delta = turnDelta(turnId, items, { zakiFolder: root });
    if (delta.skillCallsWithoutStatus > 0) log(SKILL_CALL_NO_STATUS_LINE);
    return enqueue({
      root,
      session,
      title,
      turnId,
      task,
      delta,
      taskKey: Object.hasOwn(metadata, TASK_METADATA_KEY),
      interviewKey: Object.hasOwn(metadata, INTERVIEW_METADATA_KEY),
      at,
      earlier,
    });
  }

  async function recordTurn(turn: CaughtTurn): Promise<NotRecorded | null> {
    if (!isRecord(turn.metadata)) return "bad-payload";
    if (Object.hasOwn(turn.metadata, PLUGIN_METADATA_KEY)) return "plugin-session";
    if (!isPaseoId(turn.session) || !isPaseoId(turn.turnId)) return "bad-ids";
    const at = new Date(turn.at);
    if (Number.isNaN(at.getTime())) return "bad-payload";
    return queueTurn(turn.root, turn.session, turn.title, turn.turnId, turn.metadata, turn.items, at, new Set(turn.earlier));
  }

  async function record(payload: unknown, context: unknown): Promise<NotRecorded | null> {
    // 1. The payload alone, before any read.
    if (!isRecord(payload) || !isRecord(payload.agent)) return "bad-payload";
    const agent = payload.agent;
    if (agent.background !== false) return "background";
    if (agent.parentAgentId !== null) return "helper";
    if (!isRecord(agent.metadata)) return "bad-payload";
    if (Object.hasOwn(agent.metadata, PLUGIN_METADATA_KEY)) return "plugin-session";
    if (!isPaseoId(agent.id)) return "bad-ids";
    if (payload.turnId === null) return "no-turn-id";
    if (!isPaseoId(payload.turnId)) return "bad-ids";
    const session = agent.id;
    const turnId = payload.turnId;
    const metadata = agent.metadata;
    const title = typeof agent.title === "string" ? agent.title : null;

    // 2. Settings, folder, setup.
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

    // 3. The setting seen, in state/episodes.json.
    // The start time is this turn's time, on the recorder's clock.
    const noted = await noteLearnSetting(root, settings.settings.learnFromWork, { ...state, now });
    if (!noted.ok) return noted.reason;

    // 4. A chat he forgot.
    if (await isSessionForgotten(root, session, state.fs)) return "forgotten";

    // 5. The turn's entries.
    const paseo = isRecord(context) ? (context.paseo as RecorderPaseo | undefined) : undefined;
    if (paseo === undefined) return "read-failed";
    const items = await readTurn(paseo, session, turnId);
    if (!Array.isArray(items)) return items;

    // 6. Task or chat: the two-way check; 7. the episode.
    return queueTurn(root, session, title, turnId, metadata, items, null, "all");
  }

  const hook: TurnRecorder = async (payload, context) => {
    const work = record(payload, context).then(
      (reason) => {
        if (reason !== null) log(NOT_RECORDED_PREFIX + reason);
      },
      () => log(NOT_RECORDED_PREFIX + "unexpected"),
    );
    await withinBudget(work, hookBudgetMs);
  };
  const learned: EpisodeRecorder["updateLearned"] = (root, ref, update) => serially(() => updateLearned(root, ref, update, { ...store, stateFs: state.fs }));
  return { hook, serially, recordTurn, updateLearned: learned };
}

/**
 * The turn's words as the episode keeps them (rulings 2026-12-11 10:25 and 10:34 UTC). In the first recorded turn of
 * a session carrying the task key, bound to its task or not, no message goes into his words (nor, through them, a
 * chat's Trigger): Zaki sent that whole first turn, and Paseo may split it into several items of which only the first
 * carries the marker sentence. "First" is the session's first RECORDED turn: no recorded turn of the session is known to
 * come before it (for the hook, none is recorded; for catch-up, none of the turns before it in the timeline it read
 * is recorded, T-0193). When that turn was missed, a message he typed is lost, never other people's text kept.
 * Every later turn keeps every message. The decision is made here, so
 * appendTurn's own first-message rule is never asked.
 */
function hisWords(turn: Turn, firstOfSession: boolean): TurnDelta {
  // INT-2 (T-0259): the interview's first message is Zaki's question list, so its first recorded turn is dropped too.
  const drop = (turn.taskKey || turn.interviewKey) && firstOfSession;
  return { ...turn.delta, words: drop ? [] : turn.delta.words, firstMessageInWords: false };
}

/** A skill's own entry in the state; never one an object's prototype answers (a slug such as "constructor"). */
function entryOf(state: SkillsState, slug: string): SkillStateEntry | undefined {
  return Object.hasOwn(state.skills, slug) ? state.skills[slug] : undefined;
}

/**
 * LRN-9 (1), the orchestrator's ruling Q4: the version installed at the turn, or null when it cannot be known. On the
 * live hook, the installed version when it was approved at or before the turn. For a turn catch-up records late, the
 * installed version may have changed since and Use version keeps no time, so only the one version approved by then.
 */
function versionAt(entry: SkillStateEntry | undefined, at: Date, live: boolean): number | null {
  if (entry === undefined) return null;
  const approved = entry.versions.filter((version) => Date.parse(version.approvedAt) <= at.getTime()).map((version) => version.number);
  if (live) return entry.installed !== null && approved.includes(entry.installed) ? entry.installed : null;
  return approved.length === 1 ? approved[0] : null;
}

/** A new episode's task trigger: the session's earlier one, so it keeps the next step as it stood at Start. */
function taskTrigger(earlier: readonly Episode[], task: Task): EpisodeTrigger | null {
  const kept = [...earlier]
    .sort((a, b) => Date.parse(a.started) - Date.parse(b.started))
    .find((episode) => episode.trigger?.kind === "task");
  if (kept?.trigger) return kept.trigger;
  try {
    return triggerFromTask(task);
  } catch {
    return null;
  }
}
