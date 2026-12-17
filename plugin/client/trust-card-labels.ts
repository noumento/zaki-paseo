/**
 * BT-5i/T-0260 (TRU-1, TRU-6, US-LRN-7, UI-18): every word the cards on Today that suggest raising how much Zaki does
 * for a kind of work show, made from the trust.cards.list answer, and what Yes and Not now answered. The level now is
 * the answer's own, never one kept from an earlier list. The kind of work's name and the chat titles are text from a
 * file: each is handed to the card as it came, for trust-cards.tsx to draw as the only child of a plain Text. Yes
 * sends the card's id, kind of work and two levels exactly as the list gave them. Every notice is a fixed sentence
 * chosen by the answer's reason; a level named in a notice is the one the answer gave. Pure: no React Native. This
 * whole file is swept for internal words (PLAIN_WORD_MODULES in status-labels.ts), comments included.
 */
import type { TrustCardsAcceptOutput, TrustCardsDismissOutput, TrustCardsListOutput, TrustCardView } from "../shared/trust-rpc";
import { type TrustLevel, TRUST_LABELS, TRUST_LEVEL_WORDS, SKILL_LABELS, typeRefusalLine } from "./how-you-work-labels";
import { CHAT_TITLE_CAP, NO_SUCH_CARD_LINE } from "./skill-card-labels";
import { SETTINGS_LINE } from "./task-type-labels";

/** The card's fixed words (TRU-1). */
export const TRUST_CARD_WORDS = {
  yes: "Yes, raise it",
  notNow: "Not now",
  fromChats: "From these chats:",
} as const;

export const TRUST_CARDS_UNREADABLE_LINE = "Zaki could not read its suggestions to raise a level. Try again later.";
export const LEVEL_UNREAD_LINE = "Zaki could not read this kind of work's page, so its level now is not shown.";
export const MOVED_LINE = "You changed this level after Zaki made this card.";
export const CHATS_UNREADABLE_LINE = "Zaki cannot read your chats, so it cannot show which ones this card rests on.";
export const NOT_MEASURED_LINE = "Not measured.";
export const CARD_CHANGED_LINE = "This card changed since Today showed it, so nothing changed. Look at it again.";
export const TYPE_OFF_LINE = "This kind of work is turned off, so nothing changed.";
export const LEVEL_MOVED_LINE = "The level of this kind of work changed after Zaki made this card, so nothing changed.";
export const TOO_FEW_LINE = "Zaki no longer has 3 chats to rest this card on, so nothing changed.";
export const ACCEPT_CHATS_UNREADABLE_LINE = "Zaki could not read your chats to check this card, so nothing changed. Try again later.";
/** The page store could not find the page; How you work's own sentence names a Refresh button Today does not have. */
export const PAGE_NOT_FOUND_LINE = "Zaki could not find this kind of work's page, so nothing changed.";
export const DISMISSED_LINE = "Zaki will not suggest this again for 30 days.";
export const DISMISS_UNWRITABLE_LINE = "Zaki could not save your answer, so the card still shows. Try again.";
/** Added to a notice when the level was raised but its card could not be taken away. */
export const CARD_STILL_SHOWS = " Zaki could not take this card away, so it still shows.";

export interface TrustCardModel {
  id: string;
  /** Copied from the list's answer, never worked out here: Yes sends them back. */
  slug: string;
  from: TrustLevel;
  to: TrustLevel;
  heading: string;
  /** "Now: ..." from the answer's level now, or why it is not shown. */
  now: string;
  /** Shown when the level now differs from the level the card was made at. */
  moved: string | null;
  proposed: string;
  proposedLine: string;
  always: string;
  /** Each chat's title as it came, and how much of Zaki's draft he kept. */
  chats: { title: string; kept: string }[];
  /** "and N more", the chats no longer there, or that the chats cannot be read. */
  chatLines: string[];
}

export interface TrustCardsModel {
  lines: string[];
  cards: TrustCardModel[];
}

export function trustCardHeading(name: string | null): string {
  return "Raise how much Zaki does for " + (name === null ? "one of your kinds of work" : name) + "?";
}

/** How much of Zaki's draft he kept in one chat, from the measure stored on it (LRN-9 (2)); never "changed". */
function keptLine(editMeasure: number | null): string {
  return editMeasure === null ? NOT_MEASURED_LINE : "You kept " + Math.round(editMeasure * 100) + "% of Zaki's draft.";
}

function goneLine(gone: number): string | null {
  if (gone === 0) return null;
  return gone === 1 ? "1 chat this card rests on is no longer there." : gone + " chats this card rests on are no longer there.";
}

/** One card as Today shows it (TRU-1). The level now is the answer's levelNow; the moved line compares two of its fields. */
export function trustCard(card: TrustCardView): TrustCardModel {
  const live = card.episodes.live;
  const chats = live === null ? [] : live.slice(0, CHAT_TITLE_CAP).map((chat) => ({ title: chat.title ?? SKILL_LABELS.untitled, kept: keptLine(chat.editMeasure) }));
  const chatLines: string[] = [];
  if (live === null) chatLines.push(CHATS_UNREADABLE_LINE);
  else {
    if (live.length > CHAT_TITLE_CAP) chatLines.push("and " + (live.length - CHAT_TITLE_CAP) + " more");
    const gone = card.episodes.gone === null ? null : goneLine(card.episodes.gone);
    if (gone !== null) chatLines.push(gone);
  }
  return {
    id: card.id,
    slug: card.slug,
    from: card.from,
    to: card.to,
    heading: trustCardHeading(card.name),
    now: card.levelNow === null ? LEVEL_UNREAD_LINE : "Now: " + TRUST_LEVEL_WORDS[card.levelNow].label,
    moved: card.levelNow !== null && card.levelNow !== card.from ? MOVED_LINE : null,
    proposed: "Zaki suggests: " + TRUST_LEVEL_WORDS[card.to].label,
    proposedLine: TRUST_LEVEL_WORDS[card.to].line,
    always: TRUST_LABELS.always,
    chats,
    chatLines,
  };
}

/** Which cards show: every listed card; a refused or failed list is one fixed line. */
export function trustCards(list: TrustCardsListOutput | null, listError: string | null): TrustCardsModel {
  if (listError !== null) return { lines: [listError], cards: [] };
  if (list === null) return { lines: [], cards: [] };
  if (!list.ok) return { lines: [list.reason === "settings-invalid" ? SETTINGS_LINE : TRUST_CARDS_UNREADABLE_LINE], cards: [] };
  return { lines: [], cards: list.cards.map(trustCard) };
}

/** True while the cards say something to him, so Today never says "Nothing needs you" beside them. */
export function trustCardsNeedHim(model: TrustCardsModel): boolean {
  return model.lines.length > 0 || model.cards.length > 0;
}

/** What Yes sends: the card's id, kind of work and two levels as the list gave them. */
export function acceptInput(card: TrustCardModel): { id: string; slug: string; from: TrustLevel; to: TrustLevel } {
  return { id: card.id, slug: card.slug, from: card.from, to: card.to };
}

/** A refusal both answers can give, in fixed words. */
function sharedRefusal(reason: "settings-invalid" | "cards-unreadable" | "no-such-card"): string {
  if (reason === "settings-invalid") return SETTINGS_LINE;
  return reason === "cards-unreadable" ? TRUST_CARDS_UNREADABLE_LINE : NO_SUCH_CARD_LINE;
}

/** What Yes answered, in fixed words; the level named is the one the answer saved. */
export function acceptNotice(answer: TrustCardsAcceptOutput): string {
  if (answer.ok) return "Raised. This kind of work is now at " + TRUST_LEVEL_WORDS[answer.trust].label + "." + (answer.cardRemoved ? "" : CARD_STILL_SHOWS);
  switch (answer.reason) {
    case "card-changed":
      return CARD_CHANGED_LINE;
    case "type-off":
      return TYPE_OFF_LINE;
    case "level-moved":
      return LEVEL_MOVED_LINE;
    case "too-few-episodes":
      return TOO_FEW_LINE;
    case "chats-unreadable":
      return ACCEPT_CHATS_UNREADABLE_LINE;
    case "page-refused":
      return answer.refusal === "not-found" ? PAGE_NOT_FOUND_LINE : typeRefusalLine(answer.refusal);
    default:
      return sharedRefusal(answer.reason);
  }
}

/** What Not now answered, in fixed words. */
export function dismissNotice(answer: TrustCardsDismissOutput): string {
  if (answer.ok) return DISMISSED_LINE;
  return answer.reason === "unwritable" ? DISMISS_UNWRITABLE_LINE : sharedRefusal(answer.reason);
}
