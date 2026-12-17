// The episode store (BT-5f/T-0190: EPI-4, EPI-7, FLD-2). The plugin is the only writer of episodes/: an episode
// file lives at episodes/{YYYY-MM}/{episode id}.md and is written whole (a temporary file, then a rename), read,
// listed and deleted only at a path of that shape, by a month and an id that pass shared/episode-id.ts before any
// path is built (anything else is refused, never normalised). episodes/ and the month folder must each be a real
// folder whose real path is exactly where the store named it (no link at any level), and an episode file must be
// a plain file with no other name, its name in exactly that letter case. A file in episodes/ that is not an
// episode is counted by the list, never named, read further or changed.
//
// The store does not read the episode format (T-0189 owns it) for its list, which takes a parser, nor for a write: it
// writes whatever text it is handed at a valid path. Writes and deletes run one at a time in this process.
// updateLearned (BT-5g/T-0202) is the one exception: a read, a change of the learned fields and a write of one episode,
// all under that same lock, so it reads the format itself.
import { constants, promises as fsp } from "node:fs";
import path from "node:path";
import { isEpisodeId, isEpisodeMonth } from "../../shared/episode-id";
import { errorCode } from "../gather/notes";
import { isDirectChild, readCapped, realpathOrNull } from "../notes-read";
import { isFullPath, isLoneFileOrMissing, isNamedInside, nodeWriteCheckFs, type WriteCheckFs } from "../permission-checks";
import { z } from "zod";
import { type DraftVerdict, draftVerdictSchema, EPISODE_CAPS, type Episode, episodeSchema } from "../../shared/episodes";
import { nodeStoreFs, type StoreFs, writeWhole } from "../runs-store";
import { parseEpisodeFile, renderEpisode } from "./format";
import { isSessionForgotten } from "./forgotten";
import { learnedText } from "./turn";

export const EPISODES_FOLDER = "episodes";
/** A file larger than this is never an episode (the store owns this cap; Part K's caps stay well below it). */
export const MAX_EPISODE_FILE_BYTES = 2 * 1024 * 1024;

/** What the list needs from an episode's text; the parser T-0195 adapts from T-0189 answers it. */
export interface EpisodeStoreMeta {
  readonly id: string;
  /** The Paseo session the episode records; null for a history episode, which has none (TTY-6). */
  readonly sessionId: string | null;
  /** When the episode started, an ISO-8601 instant. */
  readonly started: string;
}

/**
 * Answers the metadata of an episode's text, or null when the text is not an episode. The store hands back the
 * parser's answer as it is, so the parser is where the fields a caller may see are chosen (T-0195's adapter).
 */
export type EpisodeParser<M extends EpisodeStoreMeta = EpisodeStoreMeta> = (text: string) => M | null;

export interface EpisodeRef {
  readonly month: string;
  readonly id: string;
}

// "refused": a write's own check, run inside the write lock, said no (BT-5f/T-0195: a forgotten chat).
// "not-an-episode" and "invalid": updateLearned's own (T-0202): the file is not an episode at that ref, or the update
// would not make a valid episode.
export const EPISODE_REFUSALS = [
  "bad-shape",
  "outside-zaki-folder",
  "not-found",
  "not-a-plain-file",
  "too-large",
  "unreadable",
  "unwritable",
  "refused",
  "not-an-episode",
  "invalid",
] as const;

export interface EpisodeRefusal {
  ok: false;
  reason: (typeof EPISODE_REFUSALS)[number];
  code?: string;
}

/** The file operations the store uses; tests replace them to fault one call. */
export interface EpisodeStoreDeps {
  fs: StoreFs;
  check: WriteCheckFs;
  /** Opens an episode file to read it. */
  open: (file: string, flags: number) => Promise<fsp.FileHandle>;
}

export const nodeEpisodeStoreDeps: EpisodeStoreDeps = { fs: nodeStoreFs, check: nodeWriteCheckFs, open: (file, flags) => fsp.open(file, flags) };

export interface ListedEpisode<M extends EpisodeStoreMeta = EpisodeStoreMeta> {
  readonly month: string;
  readonly id: string;
  readonly meta: M;
}

// Read-only, never following a link in the last part, never waiting on a pipe (as the task store reads).
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

const refuse = (reason: EpisodeRefusal["reason"]): EpisodeRefusal => ({ ok: false, reason });
const failed = (reason: "unreadable" | "unwritable", error: unknown): EpisodeRefusal => ({ ok: false, reason, code: errorCode(error) });

/** The UTC month (YYYY-MM) of an episode's start, which names its month folder; null when the start is not a date. */
export function episodeMonthOf(started: string): string | null {
  const ms = Date.parse(started);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString().slice(0, 7);
}

function isRef(ref: EpisodeRef): boolean {
  return typeof ref.month === "string" && typeof ref.id === "string" && isEpisodeMonth(ref.month) && isEpisodeId(ref.id);
}

let queue: Promise<unknown> = Promise.resolve();

/** Runs every write and delete of an episode one at a time in this process. */
function withEpisodeLock<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

/** A folder found (null when it does not exist), or why it is refused. */
type Folder = { ok: true; folder: string | null } | EpisodeRefusal;

/**
 * The real path of `name` directly in the real folder `parent`, made first when `create`: refused unless its real
 * path is exactly <parent>/<name> (no link) and it is a folder. Throws on an unexpected error.
 */
async function childFolder(parent: string, name: string, create: boolean, deps: EpisodeStoreDeps): Promise<Folder> {
  const expected = path.join(parent, name);
  if (create) await deps.fs.mkdir(expected, { recursive: true });
  const real = await realpathOrNull(deps.fs.realpath, expected);
  if (real === null) return { ok: true, folder: null };
  if (path.relative(expected, real) !== "") return refuse("outside-zaki-folder");
  if (!(await deps.check.lstat(real)).isDirectory()) return refuse("not-found");
  return { ok: true, folder: real };
}

/** The real episodes/ folder. Refuses a Zaki folder that is not a full path before any lookup. */
async function episodesFolder(root: string, create: boolean, deps: EpisodeStoreDeps): Promise<Folder> {
  const expected = path.join(root, EPISODES_FOLDER);
  // path.join turns a leading "//" into "/" on macOS and Linux, so the folder's own text is checked too.
  if (!isFullPath(root) || !isNamedInside(root, [root]) || !isNamedInside(expected, [root])) return refuse("outside-zaki-folder");
  const realRoot = await realpathOrNull(deps.fs.realpath, root);
  if (realRoot === null) return { ok: true, folder: null };
  return childFolder(realRoot, EPISODES_FOLDER, create, deps);
}

/** The real month folder of a checked ref; levels are made one at a time when `create`. */
async function monthFolder(root: string, month: string, create: boolean, deps: EpisodeStoreDeps): Promise<Folder> {
  const episodes = await episodesFolder(root, create, deps);
  if (!episodes.ok || episodes.folder === null) return episodes;
  return childFolder(episodes.folder, month, create, deps);
}

/**
 * Whether the name `fileName` in the real month folder is free or names that very entry: its real path, when it
 * has one, sits directly in the folder under exactly that name, letter case included (on a disk that ignores case,
 * "e-0123456789AB.md" would otherwise answer for "e-0123456789ab.md").
 */
async function isOwnName(folder: string, fileName: string, deps: EpisodeStoreDeps): Promise<boolean> {
  const real = await realpathOrNull(deps.fs.realpath, path.join(folder, fileName));
  return real === null || (isDirectChild(folder, real) && path.basename(real) === fileName);
}

/** Reads one episode file in a resolved month folder: a plain file with no other name, at most the cap. */
async function readIn(folder: string, id: string, deps: EpisodeStoreDeps): Promise<{ ok: true; text: string } | EpisodeRefusal> {
  const fileName = id + ".md";
  const file = path.join(folder, fileName);
  try {
    if (!(await isOwnName(folder, fileName, deps))) return refuse("not-a-plain-file");
    let checked: Awaited<ReturnType<WriteCheckFs["lstat"]>>;
    try {
      checked = await deps.check.lstat(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return refuse("not-found");
      throw error;
    }
    if (!checked.isFile() || checked.nlink !== 1) return refuse("not-a-plain-file");
    let handle: fsp.FileHandle;
    try {
      handle = await deps.open(file, READ_FLAGS);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return refuse("not-found");
      // A link swapped in after the check: O_NOFOLLOW refuses to open it.
      if (code === "ELOOP") return refuse("not-a-plain-file");
      throw error;
    }
    try {
      // The file opened must still be a plain file with no other name.
      const opened = await handle.stat();
      if (!opened.isFile() || opened.nlink !== 1) return refuse("not-a-plain-file");
      const read = await readCapped(handle, MAX_EPISODE_FILE_BYTES);
      if (read.truncated) return refuse("too-large");
      return { ok: true, text: read.text };
    } finally {
      await handle.close();
    }
  } catch (error) {
    return failed("unreadable", error);
  }
}

/**
 * The only writer of episode files: whole, at a checked path, over nothing or a plain file with no other name.
 * `allow`, when given, runs inside the write lock before anything is made; anything but true (a throw included)
 * refuses the write. Deletes run under the same lock, so a check made there sees every Forget that came first.
 */
export async function writeEpisode(
  root: string,
  ref: EpisodeRef,
  text: string,
  deps: EpisodeStoreDeps = nodeEpisodeStoreDeps,
  allow?: () => Promise<boolean>,
): Promise<{ ok: true } | EpisodeRefusal> {
  if (!isRef(ref)) return refuse("bad-shape");
  return withEpisodeLock(async () => {
    if (allow !== undefined) {
      let allowed = false;
      try {
        allowed = (await allow()) === true;
      } catch {
        allowed = false;
      }
      if (!allowed) return refuse("refused");
    }
    let target: string;
    try {
      const month = await monthFolder(root, ref.month, true, deps);
      if (!month.ok) return month;
      if (month.folder === null) return refuse("not-found");
      const fileName = ref.id + ".md";
      target = path.join(month.folder, fileName);
      if (!(await isOwnName(month.folder, fileName, deps))) return refuse("not-a-plain-file");
      if (!(await isLoneFileOrMissing(target, deps.check))) return refuse("not-a-plain-file");
    } catch (error) {
      return failed("unwritable", error);
    }
    try {
      await writeWhole({ zakiFolder: root, now: () => new Date(), fs: deps.fs }, target, text);
      return { ok: true };
    } catch (error) {
      return failed("unwritable", error);
    }
  });
}

/** Reads one episode's text. */
export async function readEpisode(root: string, ref: EpisodeRef, deps: EpisodeStoreDeps = nodeEpisodeStoreDeps): Promise<{ ok: true; text: string } | EpisodeRefusal> {
  if (!isRef(ref)) return refuse("bad-shape");
  try {
    const month = await monthFolder(root, ref.month, false, deps);
    if (!month.ok) return month;
    if (month.folder === null) return refuse("not-found");
    return readIn(month.folder, ref.id, deps);
  } catch (error) {
    return failed("unreadable", error);
  }
}

type Listing<M extends EpisodeStoreMeta> = { ok: true; episodes: ListedEpisode<M>[]; unparsed: number } | EpisodeRefusal;

/** Code-unit order, never locale order. */
const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

async function listUnlocked<M extends EpisodeStoreMeta>(root: string, parse: EpisodeParser<M>, deps: EpisodeStoreDeps): Promise<Listing<M>> {
  let months: string[];
  let episodesRoot: string;
  try {
    const episodes = await episodesFolder(root, false, deps);
    if (!episodes.ok) return episodes;
    if (episodes.folder === null) return { ok: true, episodes: [], unparsed: 0 };
    episodesRoot = episodes.folder;
    months = await deps.fs.readdir(episodesRoot);
  } catch (error) {
    return failed("unreadable", error);
  }
  const listed: ListedEpisode<M>[] = [];
  let unparsed = 0;
  for (const month of months) {
    let folder: string | null = null;
    let names: string[] = [];
    try {
      if (isEpisodeMonth(month)) {
        const resolved = await childFolder(episodesRoot, month, false, deps);
        if (resolved.ok && resolved.folder !== null) {
          folder = resolved.folder;
          names = await deps.fs.readdir(folder);
        }
      }
    } catch {
      folder = null;
    }
    // Not a month name, a link, not a folder, or unreadable: counted, never read into.
    if (folder === null) {
      unparsed += 1;
      continue;
    }
    for (const name of names) {
      const id = name.endsWith(".md") ? name.slice(0, -".md".length) : "";
      if (!isEpisodeId(id)) {
        unparsed += 1;
        continue;
      }
      const read = await readIn(folder, id, deps);
      const meta = read.ok ? parse(read.text) : null;
      if (meta === null || meta.id !== id || episodeMonthOf(meta.started) !== month) {
        unparsed += 1;
        continue;
      }
      listed.push({ month, id, meta });
    }
  }
  listed.sort((a, b) => Date.parse(b.meta.started) - Date.parse(a.meta.started) || cmp(b.id, a.id));
  return { ok: true, episodes: listed, unparsed };
}

/** Every episode that parses, newest first, with the parser's metadata only, and a count of every other entry. */
export async function listEpisodes<M extends EpisodeStoreMeta>(root: string, parse: EpisodeParser<M>, deps: EpisodeStoreDeps = nodeEpisodeStoreDeps): Promise<Listing<M>> {
  return listUnlocked(root, parse, deps);
}

async function deleteUnlocked(root: string, ref: EpisodeRef, deps: EpisodeStoreDeps): Promise<{ ok: true; deleted: boolean } | EpisodeRefusal> {
  try {
    const month = await monthFolder(root, ref.month, false, deps);
    if (!month.ok) return month;
    if (month.folder === null) return { ok: true, deleted: false };
    const fileName = ref.id + ".md";
    const file = path.join(month.folder, fileName);
    if (!(await isOwnName(month.folder, fileName, deps))) return refuse("not-a-plain-file");
    let checked: Awaited<ReturnType<WriteCheckFs["lstat"]>>;
    try {
      checked = await deps.check.lstat(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, deleted: false };
      throw error;
    }
    if (!checked.isFile() || checked.nlink !== 1) return refuse("not-a-plain-file");
    await deps.fs.unlink(file);
    return { ok: true, deleted: true };
  } catch (error) {
    return failed("unwritable", error);
  }
}

/** Deletes one episode file (EPI-7). Answers deleted: false when there is none. */
export async function deleteEpisode(root: string, ref: EpisodeRef, deps: EpisodeStoreDeps = nodeEpisodeStoreDeps): Promise<{ ok: true; deleted: boolean } | EpisodeRefusal> {
  if (!isRef(ref)) return refuse("bad-shape");
  return withEpisodeLock(() => deleteUnlocked(root, ref, deps));
}

/**
 * Deletes every episode of one session (EPI-7 note: Forget acts on the chat). A file that does not parse is never
 * changed, only counted; a delete that fails is counted and the others still run.
 */
export async function deleteSessionEpisodes<M extends EpisodeStoreMeta>(
  root: string,
  sessionId: string,
  parse: EpisodeParser<M>,
  deps: EpisodeStoreDeps = nodeEpisodeStoreDeps,
): Promise<{ ok: true; deleted: number; failed: number; unparsed: number } | EpisodeRefusal> {
  return withEpisodeLock(async () => {
    const listing = await listUnlocked(root, parse, deps);
    if (!listing.ok) return listing;
    let deleted = 0;
    let failedCount = 0;
    for (const episode of listing.episodes) {
      if (episode.meta.sessionId !== sessionId) continue;
      const result = await deleteUnlocked(root, { month: episode.month, id: episode.id }, deps);
      if (result.ok && result.deleted) deleted += 1;
      else failedCount += 1;
    }
    return { ok: true, deleted, failed: failedCount, unparsed: listing.unparsed };
  });
}

/** What the learning run settled about one episode (DRM-3, DRM-4, TTY-3); a field left out is left as it is. */
export interface LearnedUpdate {
  readonly summary?: string;
  /** A task type's slug, or null to remove the tag. */
  readonly taskType?: string | null;
  readonly outcome?: string;
  /** Closes the episode; nothing reopens one. */
  readonly close?: true;
  /** LRN-9 (2), BT-5h/T-0227: the edit measure, from 0 to 1. Written only while the episode has none; never overwritten. */
  readonly editMeasure?: number;
  /** LRN-9 (3), BT-5h/T-0227: the UTC date the episode is marked earlier practice. Written only while it has none. */
  readonly earlierPractice?: string;
  /** TRU-6, BT-5i/T-0264: his review of the task's prepared draft. Written only while the episode has none; never replaced. */
  readonly draftVerdict?: DraftVerdict;
}

/** The update as a caller hands it, checked at runtime whatever its type says: no other key, close only true. */
const learnedUpdateSchema = z.strictObject({
  summary: z.string().optional(),
  taskType: z.string().nullable().optional(),
  outcome: z.string().optional(),
  close: z.literal(true).optional(),
  editMeasure: z.number().min(0).max(1).optional(),
  earlierPractice: z.iso.date().optional(),
  draftVerdict: draftVerdictSchema.optional(),
});

export interface LearnedDeps extends EpisodeStoreDeps {
  /** The state folder's file operations, for the forgotten-chats file. */
  stateFs?: StoreFs;
}

/**
 * Writes what the learning run settled into one episode (BT-5g/T-0202): its summary, task type, outcome and closed;
 * BT-5h/T-0227: its edit measure and earlier-practice date, each only while the episode has none.
 * The only writer of those fields. Under the store's write lock it reads the episode at `ref`, refuses a chat he has
 * forgotten (EPI-7: checked here, inside the lock, so a Forget that came first always wins; a forgotten-chats file
 * that cannot be read refuses too), applies the update, and writes the episode whole. The summary and outcome pass
 * the secret pass and their caps (learnedText). A history episode has no chat, so no forgotten check applies to it.
 *
 * Callers queue it through the episode recorder's `serially` (capture.ts), as recorded turns are: a turn's write reads
 * the episode before the lock, so an update made between that read and its write would otherwise be lost.
 */
export async function updateLearned(
  root: string,
  ref: EpisodeRef,
  update: LearnedUpdate,
  deps: LearnedDeps = nodeEpisodeStoreDeps,
): Promise<{ ok: true; episode: Episode } | EpisodeRefusal> {
  if (!isRef(ref)) return refuse("bad-shape");
  const checked = learnedUpdateSchema.safeParse(update);
  if (!checked.success) return refuse("invalid");
  const change = checked.data;
  return withEpisodeLock(async () => {
    let text: string;
    try {
      const month = await monthFolder(root, ref.month, false, deps);
      if (!month.ok) return month;
      if (month.folder === null) return refuse("not-found");
      const read = await readIn(month.folder, ref.id, deps);
      if (!read.ok) return read;
      text = read.text;
    } catch (error) {
      return failed("unreadable", error);
    }
    const parsed = parseEpisodeFile(text);
    if (!parsed.ok || parsed.episode.id !== ref.id || episodeMonthOf(parsed.episode.started) !== ref.month) return refuse("not-an-episode");
    const episode = parsed.episode;
    if (episode.session !== null) {
      let forgotten = true;
      try {
        forgotten = await isSessionForgotten(root, episode.session, deps.stateFs ?? nodeStoreFs);
      } catch {
        forgotten = true;
      }
      if (forgotten) return refuse("refused");
    }
    const summary = change.summary === undefined ? episode.summary : learnedText(change.summary, EPISODE_CAPS.summaryChars);
    const outcome = change.outcome === undefined ? episode.outcome : learnedText(change.outcome, EPISODE_CAPS.outcomeChars);
    if (summary === null && change.summary !== undefined) return refuse("invalid");
    if (outcome === null && change.outcome !== undefined) return refuse("invalid");
    const next = episodeSchema.safeParse({
      ...episode,
      summary,
      outcome,
      task_type: change.taskType === undefined ? episode.task_type : change.taskType,
      status: change.close === true ? "closed" : episode.status,
      // T-0227: the first measure and the first mark date stay (history stays); a later one never overwrites them.
      edit_measure: episode.edit_measure ?? change.editMeasure ?? null,
      earlier_practice: episode.earlier_practice ?? change.earlierPractice ?? null,
      // T-0264: the first draft verdict stays; a later one never replaces it.
      ...(episode.draft_verdict === undefined && change.draftVerdict !== undefined ? { draft_verdict: change.draftVerdict } : {}),
    });
    if (!next.success) return refuse("invalid");
    let written: string;
    try {
      written = renderEpisode(next.data);
    } catch {
      return refuse("invalid");
    }
    if (Buffer.byteLength(written, "utf8") > MAX_EPISODE_FILE_BYTES) return refuse("too-large");
    try {
      const month = await monthFolder(root, ref.month, false, deps);
      if (!month.ok) return month;
      if (month.folder === null) return refuse("not-found");
      const fileName = ref.id + ".md";
      const target = path.join(month.folder, fileName);
      if (!(await isOwnName(month.folder, fileName, deps))) return refuse("not-a-plain-file");
      if (!(await isLoneFileOrMissing(target, deps.check))) return refuse("not-a-plain-file");
      await writeWhole({ zakiFolder: root, now: () => new Date(), fs: deps.fs }, target, written);
      return { ok: true, episode: next.data };
    } catch (error) {
      return failed("unwritable", error);
    }
  });
}
