// BT-5f/T-0194 (EPI-3, TSK-6): His verdict. When he moves a task whose file names a chat (move, reject or undo),
// the plugin appends one line, the new status and the move's time, to the newest episode of that chat.
//
// Writes into the Zaki folder (critical path 2). Every line goes through the one recorder's write queue (`serially`,
// the cross-lane contract of T-0193), never through a read and write of its own, so a turn of the same chat landing
// at the same moment is kept. In order, each step failing closed and writing nothing:
// 1. a task whose file names no chat: nothing is queued;
// 2. inside the queue: Zaki's settings (unreadable: nothing), "Learn from my work" off, a forgotten chat;
// 3. the chat's newest episode by last turn (the one capture.ts appends turns to); an episode file that does not
//    parse is invisible, so never written; none, or one that does not record this task: nothing;
// 4. that episode with the line added, rendered, within the store's cap, written with unlessForgotten as the
//    store's in-lock check.
// The writer never throws and never rejects: every line not written is one fixed reason in the log, never a title,
// a chat id or a path.
import type { DraftVerdict, Episode } from "../../shared/episodes";
import path from "node:path";
import { DRAFT_FILE_NAME, isTaskId } from "../../shared/tasks";
import { editMeasure } from "../learning/edit-measure";
import { realpathOrNull } from "../notes-read";
import { DRAFTS_FOLDER, MAX_DRAFT_FILE_BYTES } from "../prepare/copy";
import { PREPARE_WHAT_I_DID_FILE } from "../prepare/request";
import { childFolder, nodeTaskTypeStoreDeps, type TaskTypeStoreDeps } from "../task-types/store";
import { nodeTaskStoreDeps, readTask, type TaskStoreDeps } from "../tasks/store";
import type { Task, TaskStatus } from "../../shared/tasks";
import { type ConnectorsStoreDeps, nodeConnectorsDeps } from "../connectors/store";
import { readZakiSettings, type ZakiSettingsHandle } from "../settings";
import type { EpisodeRecorder } from "./capture";
import { parseEpisodeFile, renderEpisode } from "./format";
import { isSessionForgotten, unlessForgotten } from "./forgotten";
import { type EpisodeParser, type EpisodeStoreDeps, type EpisodeStoreMeta, episodeMonthOf, listEpisodes, MAX_EPISODE_FILE_BYTES, nodeEpisodeStoreDeps, writeEpisode } from "./store";

export const VERDICT_NOT_RECORDED = [
  "no-session",
  "settings-invalid",
  "learning-off",
  "forgotten",
  "episodes-unreadable",
  "no-episode",
  "other-task",
  "episode-invalid",
  "too-large",
  "write-failed",
  "queue-full",
  "unexpected",
] as const;
export type VerdictNotRecorded = (typeof VERDICT_NOT_RECORDED)[number];
export const VERDICT_NOT_RECORDED_PREFIX = "zaki-paseo: verdict not recorded: ";

export interface VerdictWriterDeps {
  settings: ZakiSettingsHandle;
  recorder: Pick<EpisodeRecorder, "serially">;
  log: (line: string) => void;
  store?: EpisodeStoreDeps;
  state?: ConnectorsStoreDeps;
  write?: typeof writeEpisode;
  render?: (episode: Episode) => string;
}

/**
 * Writes one His verdict line for a task moved to `to` at ISO time `at`; `before` is the task as it was before the
 * move (Back to To do from In progress clears its chat). Answers null when written, or why not.
 */
export type VerdictWriter = (root: string, before: Task, to: TaskStatus, at: string) => Promise<VerdictNotRecorded | null>;

interface ListedMeta extends EpisodeStoreMeta {
  readonly episode: Episode;
}
/** The store's list, keeping each whole episode that parses (as capture.ts lists). */
const wholeEpisodes: EpisodeParser<ListedMeta> = (text) => {
  const parsed = parseEpisodeFile(text);
  return parsed.ok ? { id: parsed.episode.id, sessionId: parsed.episode.session, started: parsed.episode.started, episode: parsed.episode } : null;
};

export function createVerdictWriter(deps: VerdictWriterDeps): VerdictWriter {
  const store = deps.store ?? nodeEpisodeStoreDeps;
  const state = deps.state ?? nodeConnectorsDeps;
  const write = deps.write ?? writeEpisode;
  const render = deps.render ?? renderEpisode;

  function log(reason: VerdictNotRecorded): void {
    try {
      deps.log(VERDICT_NOT_RECORDED_PREFIX + reason);
    } catch {
      // A log that fails changes nothing.
    }
  }

  async function save(root: string, task: Task, session: string, to: TaskStatus, at: string): Promise<VerdictNotRecorded | null> {
    let settings: Awaited<ReturnType<typeof readZakiSettings>>;
    try {
      settings = await readZakiSettings(deps.settings);
    } catch {
      return "settings-invalid";
    }
    if (!settings.ok) return "settings-invalid";
    if (!settings.settings.learnFromWork) return "learning-off";
    if (await isSessionForgotten(root, session, state.fs)) return "forgotten";
    const listing = await listEpisodes(root, wholeEpisodes, store);
    if (!listing.ok) return "episodes-unreadable";
    const newest = listing.episodes
      .map((listed) => listed.meta.episode)
      .filter((episode) => episode.session === session)
      .reduce<Episode | null>((best, episode) => (best === null || Date.parse(episode.last_turn) > Date.parse(best.last_turn) ? episode : best), null);
    if (newest === null) return "no-episode";
    if (newest.task !== task.id) return "other-task";
    const updated: Episode = { ...newest, verdict: [...newest.verdict, { to, at }] };
    const month = episodeMonthOf(updated.started);
    if (month === null) return "episode-invalid";
    let text: string;
    try {
      text = render(updated);
    } catch {
      return "episode-invalid";
    }
    if (Buffer.byteLength(text, "utf8") > MAX_EPISODE_FILE_BYTES) return "too-large";
    const written = await write(root, { month, id: updated.id }, text, store, unlessForgotten(root, session, state.fs));
    if (written.ok) return null;
    return written.reason === "refused" ? "forgotten" : "write-failed";
  }

  return (root, before, to, at) => {
    const session = before.session;
    if (session === null) return Promise.resolve("no-session");
    let queued: Promise<VerdictNotRecorded | null | "queue-full">;
    try {
      // Queued now, with no wait before it, so lines join the queue in the order the moves were made.
      queued = deps.recorder.serially(() => save(root, before, session, to, at));
    } catch {
      queued = Promise.resolve("unexpected");
    }
    return queued.then(
      (reason) => {
        if (reason !== null) log(reason);
        return reason;
      },
      (): VerdictNotRecorded => {
        log("unexpected");
        return "unexpected";
      },
    );
  };
}

// BT-5i/T-0264 (TRU-6, LRN-9 (2), EPI-3): his review of a prepared draft. When the learning run closes an episode of a
// task against the note he sent (the note the edit measure reads, apply.ts), each draft in the task's drafts/{task id}/
// but what-i-did.md (the run's own account, never sent) is measured against that note with the edit measure; the best
// share wins, a tie going to the first name in the task's drafts list, and becomes the episode's draft verdict line.

/** A share as the line shows it: a whole percent rounded down, so only a share of exactly 1 shows 100. */
export function keptPercent(share: number): number {
  // The small nudge keeps an exact share such as 0.29 (28.999... in floating point) at 29, and 1 at 100; a share
  // below 1 by even one word in 50,000 stays below 100.
  return Math.floor(share * 100 + 1e-9);
}

export interface DraftReadDeps {
  tasks: TaskStoreDeps;
  folders: TaskTypeStoreDeps;
}
export const nodeDraftReadDeps: DraftReadDeps = { tasks: nodeTaskStoreDeps, folders: nodeTaskTypeStoreDeps };

/**
 * The draft verdict of task `taskId` against `sentBody` (the note after its frontmatter), dated `at`; null when the
 * task cannot be read, has no drafts, or no draft can be read and measured. Never throws.
 */
export async function measureDraft(root: string, taskId: string, sentBody: string, at: string, deps: DraftReadDeps = nodeDraftReadDeps): Promise<DraftVerdict | null> {
  try {
    // The id is checked before any path is built from it (readTask would throw on another shape).
    if (!isTaskId(taskId)) return null;
    const read = await readTask(root, taskId, deps.tasks);
    if (!read.ok || read.task.drafts === undefined) return null;
    const folder = await draftsFolder(root, taskId, deps.folders);
    if (folder === null) return null;
    let best: DraftVerdict | null = null;
    let bestShare = -1;
    for (const name of read.task.drafts) {
      if (name === PREPARE_WHAT_I_DID_FILE || !DRAFT_FILE_NAME.test(name)) continue;
      const text = await readDraft(path.join(folder, name), deps.folders);
      if (text === null) continue;
      const share = editMeasure(text, sentBody);
      // Strictly better only, so a tie keeps the name listed first.
      if (share === null || share <= bestShare) continue;
      bestShare = share;
      best = { at, draft: name, kept: keptPercent(share) };
    }
    return best;
  } catch {
    return null;
  }
}

/** The real drafts/{task id}/ folder: drafts/ and it each a real folder exactly where named (no link); null otherwise. */
async function draftsFolder(root: string, taskId: string, deps: TaskTypeStoreDeps): Promise<string | null> {
  const realRoot = await realpathOrNull(deps.fs.realpath, root);
  if (realRoot === null) return null;
  const drafts = await childFolder(realRoot, DRAFTS_FOLDER, false, deps);
  if (!drafts.ok || drafts.folder === null) return null;
  const own = await childFolder(drafts.folder, taskId, false, deps);
  return own.ok ? own.folder : null;
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

/** One draft's text: a plain file with no other name, at most 256 KiB, valid UTF-8; null otherwise. */
async function readDraft(file: string, deps: TaskTypeStoreDeps): Promise<string | null> {
  try {
    const checked = await deps.check.lstat(file);
    // A link is not a file to lstat, on every system.
    if (!checked.isFile() || checked.nlink !== 1) return null;
    const read = await deps.fs.readFileNoFollow(file, MAX_DRAFT_FILE_BYTES);
    if (!read.isFile || read.nlink !== 1 || read.bytes.length > MAX_DRAFT_FILE_BYTES) return null;
    return UTF8.decode(read.bytes);
  } catch {
    return null;
  }
}
