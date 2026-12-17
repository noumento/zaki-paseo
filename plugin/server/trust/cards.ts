// The trust-raise cards (BT-5i/T-0257: TRU-1, TRU-6, DRM-3). Critical path 5: accepting a card changes a kind of work's
// trust level, which steers background runs. state/trust-cards.json is written only here, through the connector store's
// state-file helpers (a plain file of the Zaki folder's own state/, at most 256 KiB, written whole), one change at a time
// in this process under the cards lock.
//
// addTrustCards (the learning run's apply step) keeps a card for a proposal the check kept only when, on the page read
// now: the kind of work is on; the proposed level is exactly one above the page's level; he did not dismiss the same kind
// of work and level in the last 30 days; and no card for it waits at the page's level (a waiting card whose level is no
// longer the page's is replaced). The list reads each episode's stored edit measure from its file (LRN-9 (2)), never a
// number from the result file. Accept is bound to the card's kind of work, the level it shows and the level it proposes;
// it re-reads the page, refuses when the level moved, and sets the level only through the task type store's setTrust,
// told to expect the card's level so a change he made meanwhile is never overwritten. Lock order (as T-0247): the cards
// lock first, then the page lock inside setTrust; nothing holding the page lock waits on the cards lock.
import { randomBytes } from "node:crypto";
import type { TrustProposal } from "../../shared/learning-result";
import { EMPTY_TRUST_CARDS, MAX_TRUST_DISMISSALS, nextTrustLevel, TRUST_CARDS_FILE, TRUST_DISMISS_DAYS, type TrustCard, type TrustCardsFile, trustCardsFileSchema } from "../../shared/trust-cards";
import { type TrustCardsAcceptOutput, trustCardsAcceptRpc, type TrustCardsDismissOutput, trustCardsDismissRpc, type TrustCardsListOutput, trustCardsListRpc, type TrustCardView } from "../../shared/trust-rpc";
import { readStateFile, writeStateFile } from "../connectors/store";
import { parseEpisodeFile } from "../episodes/format";
import { type EpisodeParser, type EpisodeStoreDeps, type EpisodeStoreMeta, listEpisodes, nodeEpisodeStoreDeps } from "../episodes/store";
import { MIN_TRUST_EPISODES } from "../learning/check";
import { readForgottenSessions } from "../learning/state";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { nodeTaskTypeStoreDeps, readTaskType, setTrust, type TaskTypeStoreDeps } from "../task-types/store";
import { taskRoot } from "../tasks/store";

export const MAX_TRUST_CARDS_FILE_BYTES = 256 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface TrustCardsDeps {
  fs: StoreFs;
  now(): Date;
  /** 16 lowercase hex digits for a card's id. */
  random(): string;
  taskTypes: TaskTypeStoreDeps;
  episodes: EpisodeStoreDeps;
  /** T-0253's setter, the one writer of a level; a test replaces it with a recording fake. */
  setTrust: typeof setTrust;
}
export const nodeTrustCardsDeps: TrustCardsDeps = {
  fs: nodeStoreFs,
  now: () => new Date(),
  random: () => randomBytes(8).toString("hex"),
  taskTypes: nodeTaskTypeStoreDeps,
  episodes: nodeEpisodeStoreDeps,
  setTrust,
};

/** The cards file; a missing file (or state folder) is empty, and one that cannot be read or parsed is null. Never throws. */
export async function readTrustCards(root: string, fs: StoreFs = nodeStoreFs): Promise<TrustCardsFile | null> {
  const read = await readStateFile(root, TRUST_CARDS_FILE, MAX_TRUST_CARDS_FILE_BYTES, trustCardsFileSchema, fs);
  if (read.status === "no-file") return EMPTY_TRUST_CARDS;
  return read.status === "valid" ? read.value : null;
}

const writeTrustCards = (root: string, file: TrustCardsFile, deps: TrustCardsDeps) =>
  writeStateFile(root, TRUST_CARDS_FILE, MAX_TRUST_CARDS_FILE_BYTES, trustCardsFileSchema, file, { fs: deps.fs, now: deps.now });

let queue: Promise<unknown> = Promise.resolve();
/** Runs every change of the cards file one at a time in this process (the cards lock). */
function withTrustCardsLock<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

/** The dismissals still within their 30 days at `now`, the newest MAX_TRUST_DISMISSALS. */
function standingDismissals(file: TrustCardsFile, now: Date): TrustCardsFile["dismissed"] {
  return file.dismissed.filter((dismissal) => now.getTime() - Date.parse(dismissal.at) < TRUST_DISMISS_DAYS * DAY_MS).slice(-MAX_TRUST_DISMISSALS);
}

/** Why addTrustCards kept no card for a proposal (counted under these learning-run drop keys). */
export const TRUST_CARD_DROPS = ["unknown-task-type", "trust-not-one-step", "trust-dismissed", "trust-card-waiting"] as const;
export type TrustCardDrop = (typeof TRUST_CARD_DROPS)[number];
export type TrustCardsAdded = { ok: true; kept: number; dropped: Record<TrustCardDrop, number> } | { ok: false };

/** TRU-1: the learning run's checked proposals as cards. A file that cannot be read is never rewritten. Raises when it cannot be written. */
export function addTrustCards(root: string, proposals: readonly TrustProposal[], deps: TrustCardsDeps = nodeTrustCardsDeps): Promise<TrustCardsAdded> {
  return withTrustCardsLock(async (): Promise<TrustCardsAdded> => {
    const file = await readTrustCards(root, deps.fs);
    if (file === null) return { ok: false };
    const now = deps.now();
    const dropped: Record<TrustCardDrop, number> = { "unknown-task-type": 0, "trust-not-one-step": 0, "trust-dismissed": 0, "trust-card-waiting": 0 };
    const dismissed = standingDismissals(file, now);
    let cards = [...file.cards];
    let kept = 0;
    for (const proposal of proposals) {
      const slug = proposal.task_type;
      // The page as it is now: the kind of work on, and the proposal exactly one step above its level.
      const page = await readTaskType(root, slug, deps.taskTypes);
      if (!page.ok || page.page.status !== "active") {
        dropped["unknown-task-type"] += 1;
        continue;
      }
      const from = page.page.trust;
      if (nextTrustLevel(from) !== proposal.level) {
        dropped["trust-not-one-step"] += 1;
        continue;
      }
      if (dismissed.some((dismissal) => dismissal.slug === slug && dismissal.level === proposal.level)) {
        dropped["trust-dismissed"] += 1;
        continue;
      }
      // One card per kind of work: one still at the page's level waits; one whose level moved since is replaced.
      if (cards.some((card) => card.slug === slug && card.from === from)) {
        dropped["trust-card-waiting"] += 1;
        continue;
      }
      cards = cards.filter((card) => card.slug !== slug);
      cards.push({ id: "tc-" + deps.random(), slug, from, to: proposal.level, episodes: [...proposal.episodes], createdAt: now.toISOString() });
      kept += 1;
    }
    if (kept > 0) await writeTrustCards(root, { schema: 1, cards, dismissed }, deps);
    return { ok: true, kept, dropped };
  });
}

/** An episode as its file stores it, for a card: what the list shows and what Accept and the check judge (rt1 S1-S3). */
export type TrustEpisodeFacts = {
  readonly title: string | null;
  readonly status: "open" | "closed";
  readonly taskType: string | null;
  /** The date it was marked earlier practice (LRN-9 (3)), or null. */
  readonly earlierPractice: string | null;
  /** The stored edit measure (LRN-9 (2)), or null when none. */
  readonly editMeasure: number | null;
  /** When it started: the field the episode store orders by, newest first. */
  readonly started: string;
};
type CardEpisodeMeta = EpisodeStoreMeta & { readonly facts: TrustEpisodeFacts };
const cardEpisodes: EpisodeParser<CardEpisodeMeta> = (text) => {
  const parsed = parseEpisodeFile(text);
  if (!parsed.ok) return null;
  const e = parsed.episode;
  return { id: e.id, sessionId: e.session, started: e.started, facts: { title: e.title, status: e.status, taskType: e.task_type, earlierPractice: e.earlier_practice, editMeasure: e.edit_measure, started: e.started } };
};

/**
 * The episodes that exist and whose chat is not forgotten, by id, as their files store them; null when the episodes or
 * the forgotten chats cannot be read. The learning run's apply reads it too (rt1 S1, S2), before it writes anything.
 */
export async function readLiveTrustEpisodes(root: string, deps: Pick<TrustCardsDeps, "fs" | "episodes"> = nodeTrustCardsDeps): Promise<Map<string, TrustEpisodeFacts> | null> {
  try {
    const forgotten = await readForgottenSessions(root, deps.fs);
    if (forgotten === null) return null;
    const listing = await listEpisodes(root, cardEpisodes, deps.episodes);
    if (!listing.ok) return null;
    const live = new Map<string, TrustEpisodeFacts>();
    for (const { meta } of listing.episodes) if (meta.sessionId === null || !forgotten.has(meta.sessionId)) live.set(meta.id, meta.facts);
    return live;
  } catch {
    return null;
  }
}
const liveEpisodes = readLiveTrustEpisodes;

/** TRU-1, TRU-6: every waiting card as Today shows it, with each live episode's stored edit measure. */
export async function listTrustCards(root: string, deps: TrustCardsDeps = nodeTrustCardsDeps): Promise<TrustCardsListOutput> {
  const file = await readTrustCards(root, deps.fs);
  if (file === null) return { ok: false, reason: "cards-unreadable" };
  const episodes = file.cards.length === 0 ? null : await liveEpisodes(root, deps);
  const cards: TrustCardView[] = [];
  for (const card of file.cards) {
    const page = await readTaskType(root, card.slug, deps.taskTypes);
    const live = episodes === null ? null : card.episodes.flatMap((id) => {
      const found = episodes.get(id);
      return found === undefined ? [] : [{ id, title: found.title, editMeasure: found.editMeasure }];
    });
    cards.push({
      id: card.id,
      slug: card.slug,
      name: page.ok ? page.page.name : null,
      from: card.from,
      to: card.to,
      levelNow: page.ok ? page.page.trust : null,
      episodes: live === null ? { live: null, gone: null } : { live, gone: card.episodes.length - live.length },
      createdAt: card.createdAt,
    });
  }
  return { ok: true, cards };
}

/** TRU-1: Accept, bound to the card's kind of work and both its levels. The card goes only when the level was set. */
export function acceptTrustCard(root: string, input: { id: string; slug: string; from: TrustCard["from"]; to: TrustCard["to"] }, deps: TrustCardsDeps = nodeTrustCardsDeps): Promise<TrustCardsAcceptOutput> {
  return withTrustCardsLock(async (): Promise<TrustCardsAcceptOutput> => {
    const file = await readTrustCards(root, deps.fs);
    if (file === null) return { ok: false, reason: "cards-unreadable" };
    const card = file.cards.find((waiting) => waiting.id === input.id);
    if (card === undefined) return { ok: false, reason: "no-such-card" };
    if (card.slug !== input.slug || card.from !== input.from || card.to !== input.to) return { ok: false, reason: "card-changed" };
    // The page again, for a clear early answer; setTrust judges the level once more under its own lock.
    const page = await readTaskType(root, card.slug, deps.taskTypes);
    if (!page.ok) return { ok: false, reason: "page-refused", refusal: page.reason };
    if (page.page.status !== "active") return { ok: false, reason: "type-off" };
    if (page.page.trust !== card.from) return { ok: false, reason: "level-moved" };
    // rt1 S3: it still rests on at least 3 episodes that, as their files store them NOW, are there and not forgotten
    // (forget is a promise to him), closed, of this kind of work, not marked earlier practice and measured.
    const live = await liveEpisodes(root, deps);
    if (live === null) return { ok: false, reason: "chats-unreadable" };
    const standing = card.episodes.filter((id) => {
      const facts = live.get(id);
      return facts !== undefined && facts.status === "closed" && facts.taskType === card.slug && facts.earlierPractice === null && facts.editMeasure !== null;
    });
    if (standing.length < MIN_TRUST_EPISODES) return { ok: false, reason: "too-few-episodes" };
    const set = await deps.setTrust(root, card.slug, card.to, deps.taskTypes, deps.now, card.from);
    if (!set.ok) return set.reason === "level-moved" ? { ok: false, reason: "level-moved" } : { ok: false, reason: "page-refused", refusal: set.reason };
    let cardRemoved = false;
    try {
      const after = await readTrustCards(root, deps.fs);
      if (after !== null) {
        await writeTrustCards(root, { ...after, cards: after.cards.filter((waiting) => waiting.id !== card.id), dismissed: standingDismissals(after, deps.now()) }, deps);
        cardRemoved = true;
      }
    } catch {
      cardRemoved = false;
    }
    return { ok: true, slug: card.slug, trust: card.to, cardRemoved };
  });
}

/** TRU-1: Dismiss removes the card and hides a proposal for the same kind of work and level for 30 days. */
export function dismissTrustCard(root: string, id: string, deps: TrustCardsDeps = nodeTrustCardsDeps): Promise<TrustCardsDismissOutput> {
  return withTrustCardsLock(async (): Promise<TrustCardsDismissOutput> => {
    const file = await readTrustCards(root, deps.fs);
    if (file === null) return { ok: false, reason: "cards-unreadable" };
    const card = file.cards.find((waiting) => waiting.id === id);
    if (card === undefined) return { ok: false, reason: "no-such-card" };
    const now = deps.now();
    const dismissed = [...standingDismissals(file, now), { slug: card.slug, level: card.to, at: now.toISOString() }].slice(-MAX_TRUST_DISMISSALS);
    try {
      await writeTrustCards(root, { schema: 1, cards: file.cards.filter((waiting) => waiting.id !== id), dismissed }, deps);
    } catch {
      return { ok: false, reason: "unwritable" };
    }
    return { ok: true, slug: card.slug, cardRemoved: true };
  });
}

const settingsInvalid = { ok: false as const, reason: "settings-invalid" as const };

/** trust.cards.list, trust.cards.accept and trust.cards.dismiss. Each parses its input before the Zaki folder is looked up. */
export function createTrustCardHandlers(handlerDeps: ReadNoteHandlerDeps, deps: TrustCardsDeps = nodeTrustCardsDeps) {
  return {
    list: async (input: unknown): Promise<TrustCardsListOutput> => {
      trustCardsListRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      return root.ok ? listTrustCards(root.root, deps) : settingsInvalid;
    },
    accept: async (input: unknown): Promise<TrustCardsAcceptOutput> => {
      const parsed = trustCardsAcceptRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      return root.ok ? acceptTrustCard(root.root, parsed, deps) : settingsInvalid;
    },
    dismiss: async (input: unknown): Promise<TrustCardsDismissOutput> => {
      const { id } = trustCardsDismissRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      return root.ok ? dismissTrustCard(root.root, id, deps) : settingsInvalid;
    },
  };
}
