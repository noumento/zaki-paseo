/**
 * BT-5g/T-0213 (TTY-6): every word of his addresses card on Today and his addresses list on How Zaki keeps up, and
 * what each one shows. Pure functions, no React, so they are tested; me-card.tsx only draws what these decide.
 * Every notice is a fixed sentence chosen by the answer's reason; the plugin's own message is never shown. Swept for
 * pipeline words (PLAIN_WORD_MODULES in status-labels.ts), comments included in the read but only strings judged.
 */
import { addressKey, isAddressShape, ME_MAX_LINES, type MeReadOutput, type MeRefusalReason, type MeWriteOutput } from "../shared/learning-rpc";

export const ME_WORDS = {
  heading: "Are these your addresses?",
  why: "Zaki counts a message as yours only when it comes from one of these. Remove any that are not yours.",
  remove: "Remove",
  addLabel: "Add an email address, @handle or phone number",
  add: "Add",
  confirm: "Confirm",
  notNow: "Not now",
  listHeading: "Your addresses",
  listWhy: "Zaki counts a message as yours only when it comes from one of these.",
  waiting: "Zaki found these. Confirm them, or change the list first.",
  none: "No addresses yet. Add yours so Zaki can tell the messages you sent.",
} as const;

export const CONFIRMED_LINE = "Saved. Zaki now knows which messages are yours.";
export const LATER_LINE = "Zaki will keep these for later. You can confirm them on How Zaki keeps up.";
export const ADDED_LINE = "Added.";
export const REMOVED_LINE = "Removed.";
/** rt1 N3: Confirm while the add box holds text would drop it, so Confirm waits. */
export const TYPED_NOT_ADDED_LINE = "Press Add first, or clear the box.";

/** One fixed sentence per refusal reason. */
export const ME_REFUSAL_LINES: Record<MeRefusalReason, string> = {
  "settings-invalid": "The Zaki settings or folder need attention: How Zaki keeps up says what to press.",
  "me-unreadable": "Zaki cannot read your addresses file (know-how/me.md). Fix or delete it, then try again.",
  "proposal-unreadable": "Zaki cannot read the addresses it found (state/me-proposal.json).",
  "no-proposal": "There are no addresses waiting to be confirmed.",
  "already-confirmed": "Your addresses are already confirmed. Change them on How Zaki keeps up.",
  "not-confirmed": "Your addresses are not confirmed yet.",
  "bad-shape": "That is not an email address, an @handle or a phone number.",
  empty: "Keep at least one address, or choose Not now.",
  "too-many": "Zaki keeps at most 20 addresses.",
  duplicate: "That address is already in the list.",
  "not-found": "That address is no longer in the list.",
  "last-line": "Zaki keeps at least one address. Add another before you remove this one.",
  unwritable: "Zaki could not save your addresses.",
};

/** What Today's card shows: the proposed lines while no me.md exists and the proposal is open; otherwise nothing. */
export interface MeCardModel {
  show: boolean;
  addresses: string[];
}

export function meCardModel(answer: MeReadOutput | null): MeCardModel {
  if (answer === null || !answer.ok || answer.confirmed !== null || answer.proposal === null || answer.proposal.status !== "open") return { show: false, addresses: [] };
  return { show: true, addresses: [...answer.proposal.addresses] };
}

/** Today says "No task needs you" while the card shows. */
export function meNeedsHim(model: MeCardModel): boolean {
  return model.show;
}

/** The status page's list: his lines, the waiting lines to confirm, Add only, or one sentence. */
export type MeListModel =
  | { mode: "confirmed"; lines: string[] }
  | { mode: "waiting"; lines: string[] }
  | { mode: "none" }
  | { mode: "loading" }
  | { mode: "line"; line: string };

export function meListModel(answer: MeReadOutput | null, error: string | null): MeListModel {
  if (error !== null) return { mode: "line", line: error };
  if (answer === null) return { mode: "loading" };
  if (!answer.ok) return { mode: "line", line: ME_REFUSAL_LINES[answer.reason] };
  if (answer.confirmed !== null) return { mode: "confirmed", lines: [...answer.confirmed] };
  if (answer.proposal !== null) return { mode: "waiting", lines: [...answer.proposal.addresses] };
  return { mode: "none" };
}

/** The lines he is editing on the card, and what he has typed in the add box. */
export interface MeDraft {
  lines: string[];
  typed: string;
}

export function draftOf(addresses: readonly string[]): MeDraft {
  return { lines: [...addresses], typed: "" };
}

export function withoutLine(draft: MeDraft, index: number): MeDraft {
  return { ...draft, lines: draft.lines.filter((_, i) => i !== index) };
}

/** Adds the typed line to the draft, or keeps the draft and says why not. */
export function withTyped(draft: MeDraft): { draft: MeDraft; notice: string | null } {
  const line = draft.typed.trim();
  if (line === "") return { draft, notice: null };
  if (!isAddressShape(line)) return { draft, notice: ME_REFUSAL_LINES["bad-shape"] };
  if (draft.lines.some((kept) => addressKey(kept) === addressKey(line))) return { draft, notice: ME_REFUSAL_LINES.duplicate };
  if (draft.lines.length >= ME_MAX_LINES) return { draft, notice: ME_REFUSAL_LINES["too-many"] };
  return { draft: { lines: [...draft.lines, line], typed: "" }, notice: null };
}

export type ConfirmSend = { kind: "send"; input: { addresses: string[] } } | { kind: "refuse"; notice: string };

export function confirmSend(draft: MeDraft): ConfirmSend {
  if (draft.typed.trim() !== "") return { kind: "refuse", notice: TYPED_NOT_ADDED_LINE };
  if (draft.lines.length === 0) return { kind: "refuse", notice: ME_REFUSAL_LINES.empty };
  return { kind: "send", input: { addresses: [...draft.lines] } };
}

export type MeAction = "confirm" | "later" | "add" | "remove";

/** The sentence after an answer: a fixed line for each success, the reason's own line for a refusal. */
const SUCCESS_LINES: Record<MeAction, string> = { confirm: CONFIRMED_LINE, later: LATER_LINE, add: ADDED_LINE, remove: REMOVED_LINE };

export function meNotice(action: MeAction, answer: MeWriteOutput): string {
  return answer.ok ? SUCCESS_LINES[action] : ME_REFUSAL_LINES[answer.reason];
}

/** Whether the card keeps his edit after an answer: only a success clears it. */
export function draftStays(answer: MeWriteOutput): boolean {
  return !answer.ok;
}
