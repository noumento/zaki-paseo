// BT-5f/T-0195 (EPI-7, EPI-4): the handlers of episodes.list, episodes.read and episodes.forget (and T-0218's
// episodes.remove). Each parses its
// input with its schema before the settings are read or any file is touched. The list's fields are chosen in ONE
// place, episodeListMeta, the adapter from the episode format's parser to the store's: id, session id, start,
// title, kind and task type, never an episode's text; the answer is then checked against its strict schema.
// Forget adds the chat to the forgotten list first and only then deletes its episodes (forgotten.ts).
import type { EPISODE_KINDS } from "../../shared/episodes";
import { EPISODES_LIST_CAP, episodesForgetRpc, episodesListRpc, episodesReadRpc, episodesRemoveRpc } from "../../shared/episodes-rpc";
import type { EpisodesForgetOutput, EpisodesListOutput, EpisodesReadOutput, EpisodesRemoveOutput } from "../../shared/episodes-rpc";
import { type ConnectorsStoreDeps, nodeConnectorsDeps } from "../connectors/store";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { readZakiSettings } from "../settings";
import { parseEpisodeFile, type ParsedEpisodeFile } from "./format";
import { addForgottenSession } from "./forgotten";
import { deleteEpisode, deleteSessionEpisodes, type EpisodeParser, type EpisodeStoreDeps, type EpisodeStoreMeta, listEpisodes, nodeEpisodeStoreDeps, readEpisode } from "./store";

/** What the list may show of an episode, and what the store needs to file it. */
export interface EpisodeListMeta extends EpisodeStoreMeta {
  readonly title: string | null;
  readonly kind: (typeof EPISODE_KINDS)[number];
  readonly taskType: null;
}

export type EpisodeFileParser = (text: string) => ParsedEpisodeFile;

/** The adapter: the named metadata of an episode file that parses whole, field by field; null otherwise. */
export function episodeListMeta(parseFile: EpisodeFileParser = parseEpisodeFile): EpisodeParser<EpisodeListMeta> {
  return (text) => {
    const parsed = parseFile(text);
    if (!parsed.ok) return null;
    const episode = parsed.episode;
    // The task type stays off the list until a later ticket shows its page name rather than its slug (T-0202 plan ruling).
    return { id: episode.id, sessionId: episode.session, started: episode.started, title: episode.title, kind: episode.kind, taskType: null };
  };
}

export interface EpisodeCallsDeps extends ReadNoteHandlerDeps {
  store?: EpisodeStoreDeps;
  state?: ConnectorsStoreDeps;
  /** The episode format's parser; tests hand one that answers more than an episode. */
  parseFile?: EpisodeFileParser;
}

/** The Zaki folder and the settings, or null when either cannot be used. */
async function zakiRoot(deps: ReadNoteHandlerDeps): Promise<{ root: string; learnFromWork: boolean } | null> {
  const read = await readZakiSettings(deps.settings);
  if (!read.ok) return null;
  const resolved = await deps.resolveFolder(read.settings.folder);
  // Setup's folder messages name folders; the screen gets the reason only.
  if (!resolved.ok) return null;
  return { root: resolved.folder, learnFromWork: read.settings.learnFromWork };
}

export function createEpisodeHandlers(deps: EpisodeCallsDeps) {
  const store = deps.store ?? nodeEpisodeStoreDeps;
  const state = deps.state ?? nodeConnectorsDeps;
  const parseFile = deps.parseFile ?? parseEpisodeFile;
  const adapter = episodeListMeta(parseFile);

  // Each input is parsed here, whatever the caller's type says, before the settings or any file: the schema is the
  // clearance boundary (the store's own ref check throws on null).
  const list = async (input: unknown): Promise<EpisodesListOutput> => {
    episodesListRpc.input.parse(input);
    const zaki = await zakiRoot(deps);
    // Settings that cannot be read report recording as off (fail closed).
    if (zaki === null) return { ok: false, reason: "settings-invalid", learnFromWork: false };
    const listing = await listEpisodes(zaki.root, adapter, store);
    if (!listing.ok) return { ok: false, reason: "unreadable", learnFromWork: zaki.learnFromWork };
    // A history episode (TTY-6) is listed with no chat id; the screen offers Remove for it, never Forget (T-0218).
    const rows = listing.episodes.slice(0, EPISODES_LIST_CAP).map(({ meta }) => {
      const { started, ...named } = meta;
      return { ...named, date: started };
    });
    return episodesListRpc.output.parse({ ok: true, learnFromWork: zaki.learnFromWork, episodes: rows, unreadable: listing.unparsed, more: listing.episodes.length > EPISODES_LIST_CAP });
  };

  const read = async (input: unknown): Promise<EpisodesReadOutput> => {
    const { id } = episodesReadRpc.input.parse(input);
    const zaki = await zakiRoot(deps);
    if (zaki === null) return { ok: false, reason: "settings-invalid" };
    // The month comes from the same pass the list makes: only an episode the list would show is read.
    const listing = await listEpisodes(zaki.root, adapter, store);
    if (!listing.ok) return { ok: false, reason: "unreadable" };
    const found = listing.episodes.find((episode) => episode.id === id);
    if (found === undefined) return { ok: false, reason: "not-found" };
    const text = await readEpisode(zaki.root, { month: found.month, id }, store);
    if (!text.ok) return { ok: false, reason: text.reason === "not-found" ? "not-found" : "unreadable" };
    // The file can change between the two reads: it is answered only if it is still that episode, whole.
    const parsed = parseFile(text.text);
    if (!parsed.ok || parsed.episode.id !== id) return { ok: false, reason: "not-found" };
    return episodesReadRpc.output.parse({ ok: true, text: text.text });
  };

  const forget = async (input: unknown): Promise<EpisodesForgetOutput> => {
    const { sessionId } = episodesForgetRpc.input.parse(input);
    const zaki = await zakiRoot(deps);
    if (zaki === null) return { ok: false, reason: "settings-invalid" };
    // The chat is forgotten first, so a turn arriving from here on is refused and a failed delete still leaves it
    // forgotten; nothing is deleted unless that write succeeded.
    const added = await addForgottenSession(zaki.root, sessionId, state);
    if (!added.ok) return { ok: false, reason: added.reason };
    const deleted = await deleteSessionEpisodes(zaki.root, sessionId, adapter, store);
    if (!deleted.ok) return { ok: false, reason: "unreadable" };
    return { ok: true, deleted: deleted.deleted, notDeleted: deleted.failed };
  };

  // T-0218 (EPI-7, TTY-6): one history episode, found by id in the same pass the list makes (so its month comes from
  // the store, never from input), deleted through the store's delete. A chat's episode is refused: Forget acts on chats.
  // Accepted residual (orchestrator, plan gate): the kind is checked before the delete, not under its lock, so a file
  // edited outside the plugin between the two could be deleted; no plugin writer changes an episode's kind.
  const remove = async (input: unknown): Promise<EpisodesRemoveOutput> => {
    const { id } = episodesRemoveRpc.input.parse(input);
    const zaki = await zakiRoot(deps);
    if (zaki === null) return { ok: false, reason: "settings-invalid" };
    const listing = await listEpisodes(zaki.root, adapter, store);
    if (!listing.ok) return { ok: false, reason: "unreadable" };
    const found = listing.episodes.find((episode) => episode.id === id);
    if (found === undefined) return { ok: false, reason: "not-found" };
    if (found.meta.kind !== "history") return { ok: false, reason: "not-history" };
    const deleted = await deleteEpisode(zaki.root, { month: found.month, id }, store);
    if (!deleted.ok) return { ok: false, reason: "unwritable" };
    return deleted.deleted ? { ok: true } : { ok: false, reason: "not-found" };
  };

  return { list, read, forget, remove };
}
