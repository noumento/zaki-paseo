/**
 * BT-5h/T-0231 (LRN-4, LRN-5, UI-2, UI-18): every word the "Zaki learned how you do" skill cards on Today show, and
 * which cards show, made from the skills.cards.list answer. The skill's files, its try on a past chat, his own
 * version and the chat titles are text from a file: each is handed to the card as it came, for skill-cards.tsx to draw
 * as plain Text. Approve sends the card's digest exactly as the list gave it. Every notice is a fixed sentence chosen
 * by the answer's reason; a version named in a notice is the one the answer gave. Pure: no React Native. This whole
 * file is swept for internal words (PLAIN_WORD_MODULES in status-labels.ts), comments included.
 */
import { SKILL_MAIN_FILE } from "../shared/skills";
import type { SkillCardsListOutput, SkillCardsNeverOutput, SkillCardsNotYetOutput, SkillCardView, SkillsApproveOutput } from "../shared/skills-rpc";
import { SKILL_LABELS, skillChangeLine, skillRefusalLine } from "./how-you-work-labels";
import { SETTINGS_LINE } from "./task-type-labels";

/** The card's fixed words (LRN-4). */
export const SKILL_CARD_WORDS = {
  approve: "Approve",
  notYet: "Not yet",
  never: "Never for this kind of work",
  cancel: "Cancel",
  noteLabel: "Anything Zaki should change? You can leave this empty.",
  learnedFrom: "Learned from these chats:",
  wrote: "What Zaki wrote:",
  sent: "What you sent:",
} as const;

export const MAIN_FILE_HEADING = "What Zaki will follow";
const PART_HEADING = "Part of it: ";
const REFERENCE_SUFFIX = ".md";
/** A card shows at most this many chat titles, then "and N more". */
export const CHAT_TITLE_CAP = 5;
const UNTITLED_TRY = "a chat with no title";

export const CARDS_UNREADABLE_LINE = "Zaki could not read its skill cards. Try again later.";
export const NO_SUCH_CARD_LINE = "This card is no longer waiting, so nothing changed.";
export const CARD_CHANGED_LINE = "This card changed since Today showed it, so nothing was approved. Look at it again before you approve.";
export const CHATS_UNREADABLE_APPROVE_LINE = "Zaki couldn't check which of your chats this skill came from, so nothing was approved; try again later.";
export const TRY_FORGOTTEN_LINE = "The chat Zaki tried this on was forgotten or is gone, so the try is not shown.";
export const TRY_UNKNOWN_LINE = "Zaki cannot read your chats, so it cannot show how this skill did.";
/** Added to a notice when the act was done but its card could not be taken away. */
export const CARD_STILL_SHOWS = " Zaki could not take this card away, so it still shows.";
export const NEVER_LINE = "Zaki will not learn a skill for this kind of work. You can turn this back on from its page in How you work.";
export const NOT_YET_WITH_NOTE_LINE = "Saved. Zaki will read your note the next time it learns this kind of work.";
export const NOT_YET_LINE = "Saved. Zaki will try again another time.";
/** The plan ruling's tail (Q2): after a refused install an earlier version may still be in use. */
const IN_USE_UNCHANGED = " The skill in use did not change.";

const NOT_YET_REFUSAL_LINES: Record<Extract<SkillCardsNotYetOutput, { reason: "not-recorded" }>["refusal"], string> = {
  "too-long": "Your note is longer than 1,000 characters. Shorten it, then press Not yet again.",
  "bad-shape": "Zaki does not change a skill with this name.",
  "corrections-file-unusable": "Zaki could not save your answer because the file it keeps your corrections in needs attention.",
  "corrections-file-unclear": "Zaki could not save your answer because the file it keeps your corrections in needs attention.",
  unwritable: "Zaki could not save your answer. Try again.",
};

export type SkillTryView = { kind: "shown"; on: string; output: string; his: string } | { kind: "hidden"; line: string };

export interface SkillCardModel {
  id: string;
  /** Copied from the list's answer, never worked out here: Approve sends it back. */
  cardDigest: string;
  heading: string;
  version: string | null;
  files: { heading: string; text: string }[];
  /** The chat titles, at most CHAT_TITLE_CAP. */
  chats: string[];
  /** "and N more", the chats no longer there, or that the chats cannot be read. */
  chatLines: string[];
  tryView: SkillTryView;
}

export interface SkillCardsModel {
  lines: string[];
  cards: SkillCardModel[];
}

export function skillCardHeading(name: string | null): string {
  return name === null ? "Zaki learned how you do one of your kinds of work" : "Zaki learned how you do " + name;
}

function fileHeading(name: string): string {
  if (name === SKILL_MAIN_FILE) return MAIN_FILE_HEADING;
  return PART_HEADING + (name.endsWith(REFERENCE_SUFFIX) ? name.slice(0, -REFERENCE_SUFFIX.length) : name);
}

function goneLine(gone: number): string | null {
  if (gone === 0) return null;
  return gone === 1 ? "1 chat it came from is no longer there." : gone + " chats it came from are no longer there.";
}

/**
 * What the card shows of the try on a past chat. Only a live chat with both texts shows them; a forgotten or gone chat,
 * or chats that cannot be read, show one fixed line and nothing made from that chat.
 */
function tryView(card: SkillCardView): SkillTryView {
  if (card.dryRunForgotten === true) return { kind: "hidden", line: TRY_FORGOTTEN_LINE };
  if (card.dryRunForgotten === null || card.dryRun.output === null || card.hisVersion === null) return { kind: "hidden", line: TRY_UNKNOWN_LINE };
  return { kind: "shown", on: "Zaki tried it on: " + (card.dryRun.episode.title ?? UNTITLED_TRY), output: card.dryRun.output, his: card.hisVersion };
}

/** One card as Today shows it (LRN-4). Every text from a file is kept as it came. */
export function skillCard(card: SkillCardView): SkillCardModel {
  const live = card.episodes.live;
  const chats = live === null ? [] : live.slice(0, CHAT_TITLE_CAP).map((chat) => chat.title ?? SKILL_LABELS.untitled);
  const chatLines: string[] = [];
  if (live === null) chatLines.push(SKILL_LABELS.chatsUnreadable);
  else {
    if (live.length > CHAT_TITLE_CAP) chatLines.push("and " + (live.length - CHAT_TITLE_CAP) + " more");
    const gone = card.episodes.gone === null ? null : goneLine(card.episodes.gone);
    if (gone !== null) chatLines.push(gone);
  }
  return {
    id: card.id,
    cardDigest: card.cardDigest,
    heading: skillCardHeading(card.name),
    version: card.version > 1 ? "If you approve, this becomes version " + card.version + " of this skill." : null,
    files: card.files.map((file) => ({ heading: fileHeading(file.name), text: file.text })),
    chats,
    chatLines,
    tryView: tryView(card),
  };
}

/** Which cards show (LRN-4): every listed card; a refused or failed list is one fixed line. */
export function skillCards(list: SkillCardsListOutput | null, listError: string | null): SkillCardsModel {
  if (listError !== null) return { lines: [listError], cards: [] };
  if (list === null) return { lines: [], cards: [] };
  if (!list.ok) return { lines: [list.reason === "settings-invalid" ? SETTINGS_LINE : CARDS_UNREADABLE_LINE], cards: [] };
  return { lines: [], cards: list.cards.map(skillCard) };
}

/** True while the cards say something to him, so Today never says "Nothing needs you" beside them. */
export function skillCardsNeedHim(model: SkillCardsModel): boolean {
  return model.lines.length > 0 || model.cards.length > 0;
}

/** What Approve sends (LRN-5): the card's id and the digest the list gave, as they came. */
export function approveInput(card: { id: string; cardDigest: string }): { id: string; cardDigest: string } {
  return { id: card.id, cardDigest: card.cardDigest };
}

const stillShows = (cardRemoved: boolean) => (cardRemoved ? "" : CARD_STILL_SHOWS);

/** A refusal every card act can answer, in fixed words. */
function sharedRefusal(reason: "settings-invalid" | "cards-unreadable" | "no-such-card"): string {
  if (reason === "settings-invalid") return SETTINGS_LINE;
  return reason === "cards-unreadable" ? CARDS_UNREADABLE_LINE : NO_SUCH_CARD_LINE;
}

/** What Approve answered, in fixed words; the version named is the one the answer installed. */
export function approveNotice(answer: SkillsApproveOutput): string {
  if (answer.ok) return (answer.installed === null ? "Approved." : "Approved. Version " + answer.installed + " of this skill is in use.") + stillShows(answer.cardRemoved);
  if (answer.reason === "card-changed") return CARD_CHANGED_LINE;
  if (answer.reason === "chats-unreadable") return CHATS_UNREADABLE_APPROVE_LINE;
  if (answer.reason === "skill-refused") {
    // The fallback after ?? is unreachable (skillChangeLine answers a sentence for every refusal); it is kept for the type.
    if (answer.refusal === "unexpected-entry") return skillChangeLine(answer) ?? skillRefusalLine(answer.refusal);
    return skillRefusalLine(answer.refusal) + IN_USE_UNCHANGED;
  }
  return sharedRefusal(answer.reason);
}

/** What Not yet answered, in fixed words. */
export function notYetNotice(answer: SkillCardsNotYetOutput, hadWords: boolean): string {
  if (answer.ok) return (hadWords ? NOT_YET_WITH_NOTE_LINE : NOT_YET_LINE) + stillShows(answer.cardRemoved);
  if (answer.reason === "not-recorded") return NOT_YET_REFUSAL_LINES[answer.refusal];
  return sharedRefusal(answer.reason);
}

/** Whether the Not yet box stays open, with his words, after Not yet answered: it closes only when it saved. */
export function notYetStaysOpen(answer: SkillCardsNotYetOutput): boolean {
  return !answer.ok;
}

/** What Never for this kind of work answered, in fixed words. */
export function neverNotice(answer: SkillCardsNeverOutput): string {
  if (answer.ok) return NEVER_LINE + stillShows(answer.cardRemoved);
  if (answer.reason === "skill-refused") return skillRefusalLine(answer.refusal) + " Nothing changed.";
  return sharedRefusal(answer.reason);
}
