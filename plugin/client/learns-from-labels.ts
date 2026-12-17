// BT-5f/T-0196 (EPI-7, GTH-10, US-LRN-1): the words of "What Zaki learns from" at the end of the status page's main
// column. Plain functions, so tests reach them. Each answer is parsed against its schema here before anything is
// shown: an answer that does not parse says one sentence. "Recording off" comes only from the list answer's own
// learnFromWork; a refused list says it could not read, never the empty state or the recording-off line. Only fixed
// sentences and his own titles (as text) reach the screen: no ids, file names or counts of Zaki's own entries.
import { episodesForgetOutputSchema, episodesListOutputSchema, episodesReadOutputSchema, episodesRemoveOutputSchema } from "../shared/episodes-rpc";
import type { EPISODE_KINDS } from "../shared/episodes";
import { UNREACHABLE_LINE } from "./failure-lines";
import { noteMarkdown } from "./note-markdown";
import { momentWords } from "./run-labels";
import { LEARN_FROM_WORK } from "./settings-labels";
import type { Offset } from "./ui/time";

export const LEARNS_FROM_HEADING = "What Zaki learns from";
export const LEARNS_FROM_CHECKING = "Checking what Zaki has recorded...";
export const LEARNS_FROM_UNREADABLE = "Zaki could not read what it has recorded.";
export const LEARNS_FROM_EMPTY = "Nothing recorded yet. Your chats in Paseo show here once they finish.";
export const LEARNS_FROM_RECORDING_OFF = 'Zaki is not recording your chats. Turn on "' + LEARN_FROM_WORK.label + '" in Zaki settings to let it learn from them.';
export const EPISODE_GONE = "This record is no longer there.";
export const EPISODE_CANNOT_OPEN = "Zaki could not open this record.";
export const FORGET_UNFINISHED = "Zaki could not forget all of this chat. Press Forget again to finish.";
/** EPI-7 note: Forget acts on the whole chat, and the button says so. */
export const FORGET_BUTTON = "Forget this chat";
export const FORGET_QUESTION = "Forget this chat? Zaki deletes what it recorded from it and won't record it again.";
export const FORGET_CONFIRM = "Forget";
export const FORGET_KEEP = "Keep";
export const CLOSE_EPISODE = "Close";
/** BT-5g/T-0218 (EPI-7, TTY-6): a history record is one message he sent, with no chat; Remove deletes that record only. */
export const REMOVE_BUTTON = "Remove this message";
export const REMOVE_QUESTION = "Remove this message? Zaki deletes its record of it.";
export const REMOVE_CONFIRM = "Remove";
export const REMOVE_FAILED = "Zaki could not remove this message.";

/** A call's last answer as it arrived (parsed here), or that the call failed (the view's fixed unreachable sentence). */
export interface CallState {
  answer: unknown;
  error: string | null;
}

/** What an opened record offers: Forget for a chat's record (the whole chat), Remove for a history record (T-0218). */
export type RowAction = { kind: "forget"; sessionId: string } | { kind: "remove" };

export interface LearnsFromRow {
  id: string;
  action: RowAction;
  title: string;
  line: string;
}

export interface LearnsFromModel {
  rows: LearnsFromRow[];
  /** Sentences under the rows, or in their place. */
  lines: string[];
}

export type EpisodeView = { kind: "loading" } | { kind: "markdown"; markdown: string } | { kind: "message"; text: string };

type Kind = (typeof EPISODE_KINDS)[number];

const KIND_WORDS: Record<Kind, string> = { task: "Task", chat: "Chat", interview: "Interview", history: "History" };
const UNTITLED: Record<Kind, string> = { task: "Untitled task", chat: "Untitled chat", interview: "Untitled interview", history: "Untitled message" };

/** "today at 10:30 · Chat", "5 Dec at 22:15 · Task · Writing a brief": when, on his clock, what kind, and the task type when there is one. */
export function rowLine(row: { date: string; kind: Kind; taskType: string | null }, now: Date, offset: Offset): string {
  const parts = [momentWords(row.date, now, offset), KIND_WORDS[row.kind]];
  if (row.taskType !== null) parts.push(row.taskType);
  return parts.join(" · ");
}

/** EPI-7: his recorded chats newest first, as the server ordered them, or one sentence in their place. */
export function learnsFromModel(state: CallState, now: Date, offset: Offset): LearnsFromModel {
  if (state.error !== null) return { rows: [], lines: [UNREACHABLE_LINE] };
  if (state.answer === null) return { rows: [], lines: [LEARNS_FROM_CHECKING] };
  const parsed = episodesListOutputSchema.safeParse(state.answer);
  if (!parsed.success || !parsed.data.ok) return { rows: [], lines: [LEARNS_FROM_UNREADABLE] };
  const answer = parsed.data;
  const rows = answer.episodes.map((episode) => ({
    id: episode.id,
    action: episode.sessionId === null ? { kind: "remove" as const } : { kind: "forget" as const, sessionId: episode.sessionId },
    title: episode.title ?? UNTITLED[episode.kind],
    line: rowLine(episode, now, offset),
  }));
  const lines: string[] = [];
  if (!answer.learnFromWork) lines.push(LEARNS_FROM_RECORDING_OFF);
  else if (rows.length === 0) lines.push(LEARNS_FROM_EMPTY);
  return { rows, lines };
}

const HEADER_OPEN = "---\n";
const HEADER_CLOSE = "\n---\n";

/**
 * A record's body: the file without the header block it begins with (its ids and field names are Zaki's own, never
 * shown). Null when the text does not begin with a whole header block, so the raw file is never shown (rt1 B1).
 */
function recordBody(text: string): string | null {
  // CR LF tolerated, as the server's reader tolerates it.
  const lf = text.replace(/\r\n/g, "\n");
  if (!lf.startsWith(HEADER_OPEN)) return null;
  const close = lf.indexOf(HEADER_CLOSE, HEADER_OPEN.length - 1);
  return close < 0 ? null : lf.slice(close + HEADER_CLOSE.length);
}

/** GTH-10: an opened record's body, escaped by noteMarkdown before it is rendered, or one plain sentence. */
export function episodeView(state: CallState): EpisodeView {
  if (state.error !== null) return { kind: "message", text: UNREACHABLE_LINE };
  if (state.answer === null) return { kind: "loading" };
  const parsed = episodesReadOutputSchema.safeParse(state.answer);
  if (!parsed.success) return { kind: "message", text: EPISODE_CANNOT_OPEN };
  const answer = parsed.data;
  if (!answer.ok) return { kind: "message", text: answer.reason === "not-found" ? EPISODE_GONE : EPISODE_CANNOT_OPEN };
  const body = recordBody(answer.text);
  return body === null ? { kind: "message", text: EPISODE_CANNOT_OPEN } : { kind: "markdown", markdown: noteMarkdown(body) };
}

/** What a Forget press adds: nothing when every record of the chat went (the list is read again), else Forget again. */
export function forgetLine(state: CallState): string | null {
  if (state.error !== null) return UNREACHABLE_LINE;
  const parsed = episodesForgetOutputSchema.safeParse(state.answer);
  if (parsed.success && parsed.data.ok && parsed.data.notDeleted === 0) return null;
  return FORGET_UNFINISHED;
}

/** The words an opened record shows, from its action only (T-0218 rt1 S1): Forget's for a chat, Remove's for a message. */
export function actionWords(action: RowAction): { button: string; question: string; confirm: string; keep: string; keepLabel: string } {
  if (action.kind === "forget") return { button: FORGET_BUTTON, question: FORGET_QUESTION, confirm: FORGET_CONFIRM, keep: FORGET_KEEP, keepLabel: FORGET_KEEP + " this chat" };
  return { button: REMOVE_BUTTON, question: REMOVE_QUESTION, confirm: REMOVE_CONFIRM, keep: FORGET_KEEP, keepLabel: FORGET_KEEP + " this message" };
}

/** What a Remove press adds (T-0218): nothing when the record went (the list is read again), else one fixed sentence. */
export function removeLine(state: CallState): string | null {
  if (state.error !== null) return UNREACHABLE_LINE;
  const parsed = episodesRemoveOutputSchema.safeParse(state.answer);
  if (!parsed.success) return REMOVE_FAILED;
  if (parsed.data.ok) return null;
  return parsed.data.reason === "not-found" ? EPISODE_GONE : REMOVE_FAILED;
}
