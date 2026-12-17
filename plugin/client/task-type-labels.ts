/**
 * BT-5g/T-0209 (TTY-2): every word the "Zaki noticed a kind of work you do" cards on Today show, and which cards
 * show, made from the proposals list answer and the episodes list answer. Every notice is a fixed sentence chosen by
 * the answer's reason, never text the server sent. Pure: no React Native. This whole file is swept for internal
 * words (PLAIN_WORD_MODULES in status-labels.ts), comments included.
 */
import type { EpisodesListOutput } from "../shared/episodes-rpc";
import type { EPISODE_KINDS } from "../shared/episodes";
import {
  TASK_TYPE_PROPOSAL_REFUSALS,
  TASK_TYPE_REFUSAL_MESSAGES,
  type TaskTypeProposalsAcceptOutput,
  type TaskTypeProposalsListOutput,
  type TaskTypeProposalsSkipOutput,
} from "../shared/task-types-rpc";

type EpisodeKind = (typeof EPISODE_KINDS)[number];

/** The card's fixed words (TTY-2). */
export const TASK_TYPE_CARD_WORDS = {
  heading: "Zaki noticed a kind of work you do",
  accept: "Accept",
  rename: "Rename",
  notAThing: "Not a thing",
  cancel: "Cancel",
  nameLabel: "Name for this kind of work",
} as const;

/** A card shows at most this many example titles, then "and N more". */
export const EXAMPLE_TITLE_CAP = 5;

/** R3 (plan ruling): the chats behind the cards cannot be listed, so no card shows; this one line says so. */
export const EPISODES_UNLISTED_LINE = "Zaki noticed kinds of work you do but could not list the examples behind them.";
export const ACCEPTED_LINE = "Saved as a kind of work you do.";
export const SKIPPED_LINE = "Zaki will not suggest this again.";
/** After a refused Accept whose card could not be put back open: the card is closed for good. */
export const CARD_CLOSED_LINE = "Zaki could not put this card back, so it is closed.";
/** The same words the other cards use when the settings or the folder cannot be used. */
export const SETTINGS_LINE = "The Zaki settings or folder need attention: How Zaki keeps up says what to press.";

/** A title for an example with none, by its kind. */
export const UNTITLED_EXAMPLE: Record<EpisodeKind, string> = {
  task: "Untitled task",
  chat: "Untitled chat",
  interview: "Untitled interview",
  history: "Untitled message",
};

export interface TaskTypeCardView {
  id: string;
  name: string;
  sentence: string;
  /** "Seen 2 times in your work:" */
  examples: string;
  /** The example titles, newest first, at most EXAMPLE_TITLE_CAP. */
  titles: string[];
  /** "and N more" when examples are past the cap or not in the list; else null. */
  more: string | null;
}

export interface TaskTypeCardsModel {
  /** Fixed sentences shown above the cards (a refused list, the chats not listed). */
  lines: string[];
  cards: TaskTypeCardView[];
}

/** The examples line for a count of examples. An example is a chat or a message he sent, so it names neither (T-0218 rt1 N2). */
export function examplesLine(count: number): string {
  return count === 1 ? "Seen once in your work:" : "Seen " + count + " times in your work:";
}

/** The sorted set of episode ids the open cards hold, as one key: the episodes list is read again only when it changes. */
export function episodeIdsKey(list: TaskTypeProposalsListOutput | null): string {
  if (list === null || !list.ok) return "";
  return [...new Set(list.proposals.flatMap((card) => card.episodes))].sort().join(",");
}

/** A refused proposals list, in fixed words chosen by its reason. */
function listRefusalLine(list: Extract<TaskTypeProposalsListOutput, { ok: false }>): string {
  return list.reason === "settings-invalid" ? SETTINGS_LINE : TASK_TYPE_PROPOSAL_REFUSALS[list.reason];
}

/**
 * Which cards show and with what words (TTY-2). An example whose episode is not in a whole list is gone and left
 * out; when the list was cut (`more`), an example not in it is unknown and still counts (R2). A card with fewer than
 * two examples is not shown. While the chats cannot be listed no card shows, and one fixed line says so (R3).
 */
export function taskTypeCards(
  list: TaskTypeProposalsListOutput | null,
  listError: string | null,
  episodes: EpisodesListOutput | null,
  episodesError: string | null,
): TaskTypeCardsModel {
  if (listError !== null) return { lines: [listError], cards: [] };
  if (list === null) return { lines: [], cards: [] };
  if (!list.ok) return { lines: [listRefusalLine(list)], cards: [] };
  if (list.proposals.length === 0) return { lines: [], cards: [] };
  if (episodesError !== null || (episodes !== null && !episodes.ok)) return { lines: [EPISODES_UNLISTED_LINE], cards: [] };
  if (episodes === null) return { lines: [], cards: [] };
  const byId = new Map(episodes.episodes.map((row) => [row.id, row]));
  const cards: TaskTypeCardView[] = [];
  for (const card of list.proposals) {
    const known = card.episodes.flatMap((id) => {
      const found = byId.get(id);
      return found === undefined ? [] : [found];
    });
    const unknown = episodes.more ? card.episodes.length - known.length : 0;
    const count = known.length + unknown;
    if (count < 2) continue;
    const newest = [...known].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const titles = newest.slice(0, EXAMPLE_TITLE_CAP).map((found) => found.title ?? UNTITLED_EXAMPLE[found.kind]);
    const extra = count - titles.length;
    cards.push({ id: card.id, name: card.name, sentence: card.sentence, examples: examplesLine(count), titles, more: extra > 0 ? "and " + extra + " more" : null });
  }
  return { lines: [], cards };
}

/** The chat list as the cards hold it: the newest answer, or why it could not be had. */
export interface ChatsState {
  answer: EpisodesListOutput | null;
  error: string | null;
}
export type ChatsEvent = { kind: "ids-changed" } | { kind: "answered"; answer: EpisodesListOutput } | { kind: "failed"; error: string };

/**
 * rt1 S2: what the cards hold after an event on the chat list. When the cards' chats change (a card answered or a
 * new one listed) the previous list is kept until the new one lands, so the open cards stay; a new card whose chats
 * are not in it yet waits for the new list. A new answer replaces the old whole; a failure leaves no list (R3).
 */
export function nextChats(before: ChatsState, event: ChatsEvent): ChatsState {
  if (event.kind === "answered") return { answer: event.answer, error: null };
  if (event.kind === "failed") return { answer: null, error: event.error };
  return before;
}

/** rt1 S1: whether the next tick reads the chat list again although the cards' chats did not change. */
export function chatsNeedRetry(state: ChatsState): boolean {
  return state.error !== null || (state.answer !== null && !state.answer.ok);
}

/** rt1 S3: whether the Rename box stays open after Accept answered. */
export function renameStaysOpen(answer: TaskTypeProposalsAcceptOutput): boolean {
  return !answer.ok;
}

/** True while the cards say something to him, so Today never says "Nothing needs you" beside them. */
export function cardsNeedHim(model: TaskTypeCardsModel): boolean {
  return model.lines.length > 0 || model.cards.length > 0;
}

export type RenameSend = { kind: "send"; input: { id: string; name: string } } | { kind: "refuse"; notice: string };

/**
 * What Rename then Accept sends, or the fixed refusal when the name is empty: nothing is sent then, so the card
 * stays open (a refusal from the page store after the card is marked could close it for good).
 */
export function renameSend(id: string, text: string): RenameSend {
  const name = text.trim();
  if (name === "") return { kind: "refuse", notice: TASK_TYPE_REFUSAL_MESSAGES["name-unusable"] };
  return { kind: "send", input: { id, name } };
}

/** What Accept answered, in fixed words: the server's own message is never shown. */
export function acceptNotice(answer: TaskTypeProposalsAcceptOutput): string {
  if (answer.ok) return ACCEPTED_LINE;
  if (answer.reason === "settings-invalid") return SETTINGS_LINE;
  if (answer.reason === "type-refused") {
    const line = TASK_TYPE_REFUSAL_MESSAGES[answer.refusal];
    return answer.cardOpen ? line : line + " " + CARD_CLOSED_LINE;
  }
  return TASK_TYPE_PROPOSAL_REFUSALS[answer.reason];
}

/** What Not a thing answered, in fixed words. */
export function skipNotice(answer: TaskTypeProposalsSkipOutput): string {
  if (answer.ok) return SKIPPED_LINE;
  if (answer.reason === "settings-invalid") return SETTINGS_LINE;
  return TASK_TYPE_PROPOSAL_REFUSALS[answer.reason];
}
