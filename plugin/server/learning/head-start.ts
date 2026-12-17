// The head start (BT-5g/T-0214: TTY-6, EPI-5). The first learning run after he confirms his addresses
// (know-how/me.md), once per setup, is handed the raw notes of the messages he sent in the last 30 days, by path only,
// and may return one history episode per note. This module is the code on both sides of that run:
//
// - pickHeadStartNotes chooses the notes before the run: nothing unless this setup's head start is not yet done
//   (state/learning.json) and me.md is confirmed; then his notes (author one of his addresses, compared as the learning
//   check compares them) dated within the last 30 days, one per message, the 50 newest. No note text leaves here.
// - writeHistoryEpisodes keeps a history episode the run returned only when its note was handed to this run, its
//   words appear in his note and not in the note it answered (R2), and no text holds a secret. Its Trigger is built
//   here from the two notes' frontmatter (path, link, author), never from the run's text (EPI-5), and it is written
//   closed (R3), whole, through the episode store's one writer.
//
// The notes are read only as gather writes them: a plain folder at each level whose real path is exactly where it is
// named, a plain file with one name, at most the note size cap.
import { randomBytes as cryptoRandomBytes } from "node:crypto";
import path from "node:path";
import { isValidNoteFileName, RAW_NOTE_FIELDS, RUN_ID_PATTERN } from "../../shared/gather";
import { type Episode, episodeSchema, type HistoryTrigger, historyTriggerSchema } from "../../shared/episodes";
import { addressKey } from "../../shared/learning-rpc";
import type { HistoryEpisode } from "../../shared/learning-result";
import { isTaskNotePath } from "../../shared/tasks";
import { parseEpisodeFile, renderEpisode } from "../episodes/format";
import { type EpisodeRef, type EpisodeRefusal, type EpisodeStoreMeta, episodeMonthOf, listEpisodes, writeEpisode } from "../episodes/store";
import { newEpisode, newEpisodeId } from "../episodes/turn";
import { redactText } from "../gather/redact";
import { MAX_NOTE_BYTES, parseRawNote, splitRawNote } from "../gather/notes";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { isExactRealPath } from "../tasks/ingest";
import { addressForms } from "./check";
import { type MeRead, readMe } from "./me";
import { readHeadStart, readHeadStartTries } from "./state";

/** TTY-6: the window of his sent messages the head start reads. */
export const HEAD_START_DAYS = 30;
/** The plan ruling R4 of 2026-12-13: the most notes one head start hands the run, the newest. */
export const HEAD_START_NOTE_CAP = 50;
/** The most notes read while picking, newest gather runs first; the rest are left out. */
export const HEAD_START_READ_CAP = 5000;
/** rt1 S2: runs started for the head start before it is given up without the done mark. */
export const HEAD_START_TRIES = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface HeadStartPickDeps {
  fs: StoreFs;
  readMe(root: string): Promise<MeRead>;
  /** Raises when state/learning.json cannot be read, so no run starts from a guess. */
  readHeadStart(root: string): Promise<{ runId: string; at: string } | null>;
  /** rt1 S2: the head-start runs started so far; raises when state/learning.json cannot be read. */
  readHeadStartTries(root: string): Promise<number>;
  now(): Date;
}

export const nodeHeadStartDeps = (now: () => Date = () => new Date()): HeadStartPickDeps => ({
  fs: nodeStoreFs,
  readMe: (root) => readMe(root),
  readHeadStart: (root) => readHeadStart(root),
  readHeadStartTries: (root) => readHeadStartTries(root),
  now,
});

/** A note as gather wrote it: its frontmatter fields and the text after the frontmatter. */
export interface HeadStartNote {
  fields: Record<string, string>;
  body: string;
}

/** One raw note at a note path, read only inside the real Zaki folder from a plain file with one name; undefined otherwise. */
export async function readHeadStartNote(root: string, notePath: string, fs: StoreFs = nodeStoreFs): Promise<HeadStartNote | undefined> {
  if (!isTaskNotePath(notePath)) return undefined;
  const parts = notePath.split("/");
  try {
    const folder = path.join(root, ...parts.slice(0, 3));
    if (!isExactRealPath(await fs.realpath(root), parts.slice(0, 3), await fs.realpath(folder))) return undefined;
    const read = await fs.readFileNoFollow(path.join(folder, parts[3]), MAX_NOTE_BYTES);
    if (!read.isFile || read.nlink !== 1 || read.bytes.length > MAX_NOTE_BYTES) return undefined;
    const text = read.bytes.toString("utf8");
    const parsed = parseRawNote(text);
    const split = splitRawNote(text);
    if (!parsed.ok || !split.ok) return undefined;
    return { fields: parsed.fields, body: text.slice(split.head.length) };
  } catch {
    return undefined;
  }
}

/** A name in a folder, or none when it cannot be listed. */
async function namesIn(fs: StoreFs, folder: string): Promise<string[]> {
  try {
    return [...(await fs.readdir(folder))];
  } catch {
    return [];
  }
}

/**
 * TTY-6: the notes of the messages he sent in the last 30 days, newest first, at most HEAD_START_NOTE_CAP, as paths
 * under sources/. Empty when this setup's head start is done, or me.md is not confirmed (missing, unreadable, or none
 * of his). Raises when state/learning.json cannot be read.
 */
export async function pickHeadStartNotes(root: string, deps: HeadStartPickDeps): Promise<string[]> {
  if ((await deps.readHeadStart(root)) !== null) return [];
  // rt1 S2: given up after HEAD_START_TRIES runs that did not mark it done.
  if ((await deps.readHeadStartTries(root)) >= HEAD_START_TRIES) return [];
  const me = await deps.readMe(root);
  if (me.state !== "present") return [];
  const his = new Set(me.addresses.map(addressKey));
  const now = deps.now().getTime();
  const from = now - HEAD_START_DAYS * DAY_MS;
  let realRoot: string;
  try {
    realRoot = await deps.fs.realpath(root);
  } catch {
    return [];
  }
  const sources = path.join(root, "sources");
  const runs: { source: string; run: string }[] = [];
  for (const source of await namesIn(deps.fs, sources)) {
    for (const run of await namesIn(deps.fs, path.join(sources, source))) {
      if (!RUN_ID_PATTERN.test(run)) continue;
      runs.push({ source, run });
    }
  }
  // Newest gather runs first, so a read cap leaves out the oldest; ordinal, never locale order.
  runs.sort((a, b) => (a.run < b.run ? 1 : a.run > b.run ? -1 : a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
  /** One note per message, by its source and its id at the source; the newest gather run's note wins. */
  const byMessage = new Map<string, { path: string; date: number }>();
  let read = 0;
  for (const { source, run } of runs) {
    let real: string;
    try {
      real = await deps.fs.realpath(path.join(sources, source, run));
    } catch {
      continue;
    }
    // Each level must be exactly where it is named: a linked sources/, source or run folder is never read.
    if (!isExactRealPath(realRoot, ["sources", source, run], real)) continue;
    for (const file of (await namesIn(deps.fs, real)).sort()) {
      if (!isValidNoteFileName(file)) continue;
      const rel = `sources/${source}/${run}/${file}`;
      if (!isTaskNotePath(rel)) continue;
      if (read >= HEAD_START_READ_CAP) break;
      read += 1;
      const note = await readHeadStartNote(root, rel, deps.fs);
      if (note === undefined) continue;
      const author = note.fields[RAW_NOTE_FIELDS.author];
      if (typeof author !== "string" || !addressForms(author).some((form) => his.has(form))) continue;
      const date = Date.parse(note.fields[RAW_NOTE_FIELDS.date] ?? "");
      if (Number.isNaN(date) || date < from || date > now) continue;
      const key = `${source}\u0000${note.fields[RAW_NOTE_FIELDS.sourceId]}`;
      if (!byMessage.has(key)) byMessage.set(key, { path: rel, date });
    }
  }
  return [...byMessage.values()]
    .sort((a, b) => b.date - a.date || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .slice(0, HEAD_START_NOTE_CAP)
    .map((note) => note.path);
}

/** Line ends and every run of white space as one space, trimmed: how his words are compared with a note. */
const normalised = (text: string) => text.replace(/\s+/g, " ").trim();

/** The shortest stretch of the answered note that counts as copied when it appears inside his words. */
export const ANSWERED_OVERLAP_CHARS = 20;

/** T-0243: a line ends at CRLF, LF, a lone CR, a line separator or a paragraph separator. */
const LINE_BREAK = /\r\n|[\n\r\u{2028}\u{2029}]/u;
/** rt1 N5: where the answered note is cut into fragments: any line end, or white space after a sentence end. */
const FRAGMENT_BREAK = new RegExp(String.raw`${LINE_BREAK.source}|(?<=[.!?])\s+`, "u");
/** A quoted line starts with `>` or a full-width `＞` (T-0243). */
const QUOTED_LINE = /^\s*[>\u{FF1E}]/u;
const REPLY_HEADER = [/^\s*On\s.*\swrote:\s*$/i, /^\s*From:\s/i, /^\s*-{2,}\s*Original Message\s*-{2,}\s*$/i, /^\s*_{10,}\s*$/];
/**
 * T-0243: the reply headers the T-0223 red-team measured in other languages, each a whole line: Greek Gmail
 * (`Στις … έγραψε:`), French Gmail (`Le … a écrit :`), German Gmail (`Am … schrieb Sam:`, tested in three parts so no
 * pattern holds two open runs). A line of his own in one of these shapes is cut with the quote: the safe direction.
 */
const OTHER_REPLY_HEADER: readonly ((line: string) => boolean)[] = [
  (line) => /^\s*Στις\s/iu.test(line) && /\sέγραψε\s*:\s*$/iu.test(line),
  (line) => /^\s*Le\s/i.test(line) && /\sa\s+écrit\s*:\s*$/i.test(line),
  (line) => /^\s*Am\s/i.test(line) && /\sschrieb\s/i.test(line) && /:\s*$/.test(line),
];
const isReplyHeader = (line: string, next: string | undefined) =>
  REPLY_HEADER.some((header) => header.test(line)) ||
  (/^\s*On\s/i.test(line) && next !== undefined && /\swrote:\s*$/i.test(next)) ||
  // rt1 N1: accents stored decomposed (NFD) are composed first, so `έγραψε` and `écrit` match either way.
  OTHER_REPLY_HEADER.some((header) => header(line.normalize("NFC"))) ||
  // T-0243: a German Outlook header block, `Von:` followed by `Gesendet:`.
  (/^\s*Von:\s/i.test(line) && next !== undefined && /^\s*Gesendet:/i.test(next));

/**
 * rt1 B1: the part of his note he wrote himself. A reply's quoted region is someone else's text, so it is cut away
 * whatever note the run names as answered: every line starting with `>` or `＞`, and everything from a reply header line
 * on (`On ... wrote:`, also split over two lines, `From:`, `-----Original Message-----`, an Outlook rule line, and the
 * Greek, French and German headers of OTHER_REPLY_HEADER and `Von:` above `Gesendet:`). Any line end splits lines.
 */
export function ownText(hisBody: string): string {
  return splitReply(hisBody).own;
}

/** His note split into what he wrote and the reply's quoted region (the `>` lines and everything from a header on). */
function splitReply(hisBody: string): { own: string; quoted: string } {
  const lines = hisBody.split(LINE_BREAK);
  const cut = lines.findIndex((line, i) => isReplyHeader(line, lines[i + 1]));
  const head = cut === -1 ? lines : lines.slice(0, cut);
  const tail = cut === -1 ? [] : lines.slice(cut);
  return { own: head.filter((line) => !QUOTED_LINE.test(line)).join("\n"), quoted: [...head.filter((line) => QUOTED_LINE.test(line)), ...tail].join("\n") };
}

/**
 * TTY-6/EPI-5: his words are kept only when they appear in what he wrote himself (`ownText`), carry no quoted line,
 * do not appear in the note it answered (R2), and share no line or sentence of ANSWERED_OVERLAP_CHARS or more with it.
 */
export function wordsKept(words: string, hisBody: string, answeredBody: string | null): boolean {
  const mine = normalised(words);
  if (mine === "" || words.split(LINE_BREAK).some((line) => QUOTED_LINE.test(line))) return false;
  if (!normalised(ownText(hisBody)).includes(mine)) return false;
  if (answeredBody === null) return true;
  if (normalised(answeredBody).includes(mine)) return false;
  return !answeredBody
    .split(FRAGMENT_BREAK)
    .map(normalised)
    .some((fragment) => fragment.length >= ANSWERED_OVERLAP_CHARS && mine.includes(fragment));
}

/**
 * rt1 S1 (EPI-5): the run's summary is kept only when it carries no quoted line and shares no stretch of
 * ANSWERED_OVERLAP_CHARS or more (case and spacing ignored) with someone else's text: the answered note and the
 * quoted region of his own note.
 */
export function summaryKept(summary: string, hisBody: string, answeredBody: string | null): boolean {
  if (summary.split(LINE_BREAK).some((line) => QUOTED_LINE.test(line))) return false;
  const theirs = [splitReply(hisBody).quoted, answeredBody ?? ""].map((text) => normalised(text).toLowerCase());
  const stretches = new Set<string>();
  for (const text of theirs) {
    for (let i = 0; i + ANSWERED_OVERLAP_CHARS <= text.length; i += 1) stretches.add(text.slice(i, i + ANSWERED_OVERLAP_CHARS));
  }
  const mine = normalised(summary).toLowerCase();
  for (let i = 0; i + ANSWERED_OVERLAP_CHARS <= mine.length; i += 1) {
    if (stretches.has(mine.slice(i, i + ANSWERED_OVERLAP_CHARS))) return false;
  }
  return true;
}

export const HISTORY_DROPS = ["not-in-run", "malformed", "unknown-note", "words-not-found", "summary-quotes", "history-exists", "secret", "store-refused"] as const;
export type HistoryDrop = (typeof HISTORY_DROPS)[number];

export interface HistoryDeps {
  readNote(root: string, notePath: string): Promise<HeadStartNote | undefined>;
  /** The sent notes every history episode already names; null when the episodes cannot be listed. */
  listHistorySent(root: string): Promise<Set<string> | null>;
  writeEpisode(root: string, ref: EpisodeRef, text: string): Promise<{ ok: true } | EpisodeRefusal>;
  randomBytes(count: number): Uint8Array;
}

interface SentMeta extends EpisodeStoreMeta {
  readonly sent: string | null;
}
const sentParser = (text: string): SentMeta | null => {
  const parsed = parseEpisodeFile(text);
  if (!parsed.ok) return null;
  const e = parsed.episode;
  return { id: e.id, sessionId: e.session, started: e.started, sent: e.trigger?.kind === "sent" ? e.trigger.sent.note : null };
};

/** Every sent note a history episode names; null when the store refuses or throws. */
export async function listHistorySent(root: string): Promise<Set<string> | null> {
  try {
    const listing = await listEpisodes(root, sentParser);
    if (!listing.ok) return null;
    return new Set(listing.episodes.flatMap((listed) => (listed.meta.sent === null ? [] : [listed.meta.sent])));
  } catch {
    return null;
  }
}

export const nodeHistoryDeps: HistoryDeps = {
  readNote: (root, notePath) => readHeadStartNote(root, notePath),
  listHistorySent: (root) => listHistorySent(root),
  writeEpisode: (root, ref, text) => writeEpisode(root, ref, text),
  randomBytes: (count) => cryptoRandomBytes(count),
};

export interface HistoryWritten {
  written: number;
  dropped: Record<HistoryDrop, number>;
  /** Codes of writes or reads that failed; the caller fails the run on any. */
  failures: string[];
}

const hasSecret = (text: string) => redactText(text).count > 0;

/** A frontmatter link as a Trigger may hold it, or empty. */
function linkOf(notePath: string, fields: Record<string, string>): string {
  const link = (fields[RAW_NOTE_FIELDS.link] ?? "").trim();
  return historyTriggerSchema.shape.sent.safeParse({ note: notePath, link }).success ? link : "";
}

/** A frontmatter author as a Trigger may hold it (one clean line within the cap), or null. */
function authorOf(notePath: string, fields: Record<string, string>): string | null {
  const author = (fields[RAW_NOTE_FIELDS.author] ?? "").trim();
  if (author === "") return null;
  const probe = historyTriggerSchema.shape.answered.safeParse({ note: notePath, link: "", author });
  return probe.success ? author : null;
}

/**
 * TTY-6/EPI-5: writes the history episodes the check kept, each only when it passes the keep filter, and answers what
 * was written, dropped and failed. `listed` is the head-start notes this run's prompt named.
 */
export async function writeHistoryEpisodes(root: string, kept: readonly HistoryEpisode[], listed: readonly string[], deps: HistoryDeps): Promise<HistoryWritten> {
  const dropped = Object.fromEntries(HISTORY_DROPS.map((reason) => [reason, 0])) as Record<HistoryDrop, number>;
  const answer: HistoryWritten = { written: 0, dropped, failures: [] };
  if (kept.length === 0) return answer;
  const existing = await deps.listHistorySent(root);
  if (existing === null) {
    answer.failures.push("episodes-unreadable");
    return answer;
  }
  const handed = new Set(listed);
  for (const history of kept) {
    const drop = (reason: HistoryDrop) => {
      dropped[reason] += 1;
    };
    if (!handed.has(history.note)) {
      drop("not-in-run");
      continue;
    }
    if (history.answers === history.note) {
      drop("malformed");
      continue;
    }
    if (existing.has(history.note)) {
      drop("history-exists");
      continue;
    }
    const mine = await deps.readNote(root, history.note);
    const theirs = history.answers === null ? null : await deps.readNote(root, history.answers);
    if (mine === undefined || theirs === undefined) {
      drop("unknown-note");
      continue;
    }
    if (!wordsKept(history.words, mine.body, theirs === null ? null : theirs.body)) {
      drop("words-not-found");
      continue;
    }
    if (!summaryKept(history.summary, mine.body, theirs === null ? null : theirs.body)) {
      drop("summary-quotes");
      continue;
    }
    if (hasSecret(history.words) || hasSecret(history.summary)) {
      drop("secret");
      continue;
    }
    const sentAt = Date.parse(mine.fields[RAW_NOTE_FIELDS.date] ?? "");
    if (Number.isNaN(sentAt)) {
      drop("malformed");
      continue;
    }
    // EPI-5: the Trigger holds only frontmatter values of the two notes, read here.
    const trigger: HistoryTrigger = {
      kind: "sent",
      sent: { note: history.note, link: linkOf(history.note, mine.fields) },
      answered: history.answers === null || theirs === null ? null : { note: history.answers, link: linkOf(history.answers, theirs.fields), author: authorOf(history.answers, theirs.fields) },
    };
    const started = new Date(sentAt).toISOString();
    let episode: Episode;
    let text: string;
    try {
      const fresh = newEpisode({ id: newEpisodeId(deps.randomBytes), session: null, title: null, kind: "history", task: null, project: null, started, trigger });
      // R3: written closed; his sent message is His words; no steps.
      episode = episodeSchema.parse({ ...fresh, status: "closed", words: [history.words], summary: history.summary, task_type: history.task_type });
      text = renderEpisode(episode);
    } catch {
      drop("store-refused");
      continue;
    }
    const month = episodeMonthOf(episode.started);
    if (month === null) {
      drop("malformed");
      continue;
    }
    const written = await deps.writeEpisode(root, { month, id: episode.id }, text);
    if (written.ok) {
      answer.written += 1;
      existing.add(history.note);
    } else if (written.reason === "unwritable" || written.reason === "unreadable") {
      answer.failures.push(written.reason);
    } else {
      drop("store-refused");
    }
  }
  return answer;
}
