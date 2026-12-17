// Evidence keys and note matching for the learning run (BT-5g/T-0205: TRD Part L, DRM-4).
//
// Before a learning run, each open episode is paired with the raw notes gathered since it started that share one
// of its evidence keys: a link, a message or thread id, or a note's file path, read from the episode's Steps, Files
// written and Last reply (Part L "Evidence key"; Trigger and his words are not keys, plan ruling 2026-12-13).
// The pairs reach the run's prompt (agent control, critical path 5): only note paths leave this module, never note
// text, and every path returned is a note path under sources/ (isTaskNotePath), whatever the episode or the
// note list holds. Pure: the caller lists sources/ and reads each note with parseRawNote.
import type { Episode } from "../../shared/episodes";
import { RAW_NOTE_FIELDS, RUN_ID_PATTERN } from "../../shared/gather";
import { isTaskNotePath } from "../../shared/tasks";

/** The most note paths listed beside one episode (the ticket); the oldest are kept. */
export const MATCHED_NOTES_CAP = 10;

/** The episode fields read here, picked so fields added to the episode later merge cleanly. */
export type EvidenceEpisode = Pick<Episode, "id" | "status" | "started" | "steps" | "files_written" | "last_reply">;

/** What a raw note contributes: its path under sources/ and two frontmatter fields, never its text. */
export interface NoteEvidence {
  path: string;
  link: string;
  sourceId: string;
}

export interface EvidenceKeys {
  /** Normalised links that had no fragment: lower-case host, no trailing slash. */
  links: ReadonlySet<string>;
  /** Id-shaped tokens: at least 6 characters, one of them a digit. */
  ids: ReadonlySet<string>;
  /** Note paths, "sources/{source}/{run}/{file}", lower-cased. */
  files: ReadonlySet<string>;
}

export interface EpisodeNotes {
  episodeId: string;
  /** Note paths under sources/, oldest first, at most MATCHED_NOTES_CAP. */
  notes: string[];
}

const URL_IN_TEXT = /https?:\/\/[^\s<>"'`()[\]{}|\\^]+/gi;
const URL_TRAILING = /[.,;:!?*_~]+$/;
const ID_RUN = /[A-Za-z0-9._:@+=~-]+/g;
const ALNUM_RUN = /[A-Za-z0-9]+/g;
const SOURCES = "sources";
const REPLY_WORD = /[^\s"'`<>()[\]{}|*]+/g;
const REPLY_WORD_TRAILING = /[.,;:!?]+$/;

/** An id key (plan ruling ASK-2): at least 6 characters and at least one digit, so words never match. */
function isIdShaped(value: string): boolean {
  return value.length >= 6 && /[0-9]/.test(value);
}

/**
 * Lower-case host, no trailing slash; the URL parser also drops a default port and resolves dot segments. Null when it
 * does not parse, and null when it has a fragment: a Gmail link keeps its thread in the fragment, so the link without it
 * names every thread (red-team round 1, S1). The fragment's text still feeds the id tokens.
 */
function normaliseLink(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.hash !== "") return null;
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString().replace(/\/+$/, "");
}

function addLinks(text: string, links: Set<string>): void {
  for (const match of text.matchAll(URL_IN_TEXT)) {
    const link = normaliseLink(match[0].replace(URL_TRAILING, ""));
    if (link !== null) links.add(link);
  }
}

function addIds(text: string, ids: Set<string>): void {
  for (const match of text.matchAll(ID_RUN)) {
    const run = match[0].replace(/[.:]+$/, "");
    // Three grains: the whole run, its pieces between punctuation other than a hyphen ("msg-1a2b3c.md"), and its letter-digit runs.
    const pieces = [run, ...run.split(/[._:@+=~]+/), ...Array.from(run.matchAll(ALNUM_RUN), (part) => part[0])];
    for (const piece of pieces) if (isIdShaped(piece)) ids.add(piece);
  }
}

/** "sources/{a}/{b}/{c}" lower-cased from a path whose last "sources" segment has exactly 3 after it; null for any dot segment. */
function fileKey(rawPath: string): string | null {
  const segments = rawPath.trim().replace(/\\/g, "/").split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) return null;
  const lowered = segments.map((segment) => segment.toLowerCase());
  const at = lowered.lastIndexOf(SOURCES);
  if (at === -1 || lowered.length - at !== 4 || lowered.slice(at + 1).some((segment) => segment === "")) return null;
  return lowered.slice(at).join("/");
}

/** A step line's target: the text after the tool's name, when there is one. */
function stepTarget(step: string): string | null {
  const space = step.indexOf(" ");
  return space === -1 ? null : step.slice(space + 1);
}

export function evidenceKeys(episode: Pick<Episode, "steps" | "files_written" | "last_reply">): EvidenceKeys {
  const links = new Set<string>();
  const ids = new Set<string>();
  const files = new Set<string>();
  // A file path in Last reply is a key too (the defined term; red-team round 1, S2): each word, trailing punctuation trimmed.
  const replyWords = Array.from((episode.last_reply ?? "").matchAll(REPLY_WORD), (word) => word[0].replace(REPLY_WORD_TRAILING, ""));
  const paths = [...episode.steps.map(stepTarget), ...episode.files_written, ...replyWords];
  for (const text of [...episode.steps, ...episode.files_written, episode.last_reply ?? ""]) {
    addLinks(text, links);
    addIds(text, ids);
  }
  for (const target of paths) {
    const key = target === null ? null : fileKey(target);
    if (key !== null) files.add(key);
  }
  return { links, ids, files };
}

/** A note's evidence from its path and the fields parseRawNote read; null when the path is not a note path or there is no source id. */
export function noteEvidence(path: string, fields: Readonly<Record<string, string>>): NoteEvidence | null {
  if (!isTaskNotePath(path)) return null;
  const sourceId = fields[RAW_NOTE_FIELDS.sourceId];
  if (typeof sourceId !== "string" || sourceId === "") return null;
  const link = fields[RAW_NOTE_FIELDS.link];
  return { path, link: typeof link === "string" ? link : "", sourceId };
}

/** The start of the gather run that wrote the note, from the run id in its path (plan ruling ASK-3); NaN when absent. */
function runStart(notePath: string): number {
  const run = notePath.split("/")[2] ?? "";
  if (!RUN_ID_PATTERN.test(run)) return Number.NaN;
  const stamp = run.slice(0, 16);
  const iso = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`;
  return Date.parse(iso);
}

/** Ordinal comparison, so the order never depends on a locale. */
function byRunThenPath(a: string, b: string): number {
  const [runA, runB] = [a.split("/")[2], b.split("/")[2]];
  if (runA !== runB) return runA < runB ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

interface PreparedNote {
  path: string;
  lowered: string;
  start: number;
  link: string | null;
  id: string | null;
}

export function matchNotes(openEpisodes: readonly EvidenceEpisode[], notes: readonly NoteEvidence[]): EpisodeNotes[] {
  // The path guard: a note whose path is not a note path under sources/ never takes part, so it can never be returned.
  const valid = notes.filter((note) => isTaskNotePath(note.path));

  // A link shared by notes with different source ids names no one item (a Gmail link without its fragment), so it is no key (ASK-1).
  const idsByLink = new Map<string, Set<string>>();
  for (const note of valid) {
    const link = normaliseLink(note.link);
    if (link === null) continue;
    const ids = idsByLink.get(link) ?? new Set<string>();
    ids.add(note.sourceId);
    idsByLink.set(link, ids);
  }
  const prepared: PreparedNote[] = valid.map((note) => {
    const link = normaliseLink(note.link);
    return {
      path: note.path,
      lowered: note.path.toLowerCase(),
      start: runStart(note.path),
      link: link !== null && idsByLink.get(link)?.size === 1 ? link : null,
      id: isIdShaped(note.sourceId) ? note.sourceId : null,
    };
  });

  return openEpisodes
    .filter((episode) => episode.status === "open")
    .map((episode) => {
      const startedMs = Date.parse(episode.started);
      const since = startedMs - (((startedMs % 1000) + 1000) % 1000);
      const keys = evidenceKeys(episode);
      const matched = new Set<string>();
      for (const note of prepared) {
        if (!(note.start >= since)) continue;
        const shares =
          (note.link !== null && keys.links.has(note.link)) ||
          (note.id !== null && keys.ids.has(note.id)) ||
          keys.files.has(note.lowered);
        if (shares) matched.add(note.path);
      }
      return { episodeId: episode.id, notes: [...matched].sort(byRunThenPath).slice(0, MATCHED_NOTES_CAP) };
    });
}
