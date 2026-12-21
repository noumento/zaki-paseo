// Gather run identity, raw-note naming and the run record (BT-1/T-0011: GTH-3, GTH-4, GTH-7).
// Imported by the server (runs store, note counter) and by the client (run status screen),
// so this module imports neither Node nor React Native.
import { z } from "zod";

/** A run id: the UTC start second, a dash, then 8 lowercase hex characters. */
export const RUN_ID_PATTERN = /^\d{8}T\d{6}Z-[0-9a-f]{8}$/;
export const runIdSchema = z.string().regex(RUN_ID_PATTERN);
export type RunId = z.infer<typeof runIdSchema>;

/** Formats a run id from a start time and exactly 4 random bytes (the caller supplies them);
 * any other byte count fails the run id schema and throws. */
export function newRunId(now: Date, random: Uint8Array): RunId {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, "") + "Z";
  const hex = Array.from(random, (b) => b.toString(16).padStart(2, "0")).join("");
  return runIdSchema.parse(stamp + "-" + hex);
}

/** A source id as declared in the source registry; it names a folder under sources/. */
export const SOURCE_ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
export const sourceIdSchema = z.string().regex(SOURCE_ID_PATTERN);

/** The file name a raw note must have to be counted valid and to be served by name. */
export const NOTE_FILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,123}\.md$/;

/** Windows device names, refused whatever the case and extension (judged before the first dot). */
export const WINDOWS_RESERVED_NAMES: readonly string[] = [
  "CON", "PRN", "AUX", "NUL",
  "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
  "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

export function isValidNoteFileName(name: string): boolean {
  if (!NOTE_FILE_NAME_PATTERN.test(name)) return false;
  const stem = name.split(".")[0].toUpperCase();
  return !WINDOWS_RESERVED_NAMES.includes(stem);
}

/** The frontmatter keys of a raw note (GTH-4); the gather skill template writes exactly these. */
export const RAW_NOTE_FIELDS = {
  source: "source",
  sourceId: "source_id",
  kind: "kind",
  link: "link",
  author: "author",
  date: "date",
  gatheredAt: "gathered_at",
  runId: "run_id",
} as const;

/**
 * GTH-15 (the Human's ruling "Cap items per run", 2026-12-06; number fixed by BT-5b/T-0123): the most items
 * one gather takes. T-0120 measured about 5 to 5.5 s per item against the gather's 15-minute limit, so 60
 * items take about 330 s and leave the rest for listing a busy window. The gather judge approves note
 * names item-0001.md to item-0060.md only, and a run that wrote this many notes resumes from its latest one.
 */
export const GATHER_ITEM_CAP = 60;

/** What replaces a secret in a raw note, written by the gather skill and by the plugin (GTH-13). */
export const SECRET_MARKER = "[secret removed]";

export const runStatusSchema = z.enum(["running", "succeeded", "failed", "timed_out", "capped"]);
export type RunStatus = z.infer<typeof runStatusSchema>;

const tokenCount = z.number().finite().nonnegative().optional();

/**
 * Token usage as Paseo reports it for a session: the shape of `AgentUsage`
 * (@getpaseo/protocol agent-types), reached as `final.lastUsage` on the result of
 * `waitForFinish`. Unknown keys are stripped so a newer Paseo field never fails a write.
 */
export const agentUsageSchema = z.object({
  inputTokens: tokenCount,
  cachedInputTokens: tokenCount,
  outputTokens: tokenCount,
  totalCostUsd: tokenCount,
  contextWindowMaxTokens: tokenCount,
  contextWindowUsedTokens: tokenCount,
});
export type AgentUsage = z.infer<typeof agentUsageSchema>;

const isoTime = z.string().datetime();

/** The most capped dates a status file or a run record may name (GTH-12). */
export const MAX_CAPPED_DATES = 10;

/** A whole date that exists in the calendar, written year-month-day as toISOString writes it (GTH-12). */
export const cappedDateSchema = z
  .string()
  .refine((date) => {
    const time = Date.parse(date + "T00:00:00.000Z");
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date;
  }, "not a calendar date");

/** A list of capped dates, each once, at most MAX_CAPPED_DATES. */
export const cappedDateListSchema = z
  .array(cappedDateSchema)
  .max(MAX_CAPPED_DATES)
  .refine((dates) => new Set(dates).size === dates.length, "a capped date is listed twice");

/** A run record's capped dates: at least one. */
export const cappedDatesSchema = cappedDateListSchema.refine((dates) => dates.length > 0, "no capped date");

/**
 * What the log line and the Zaki screen say about a capped run's dates (GTH-12). Cause-neutral (BT-5b/T-0123): a
 * record is capped both when a search hit its result limit and when a full run could not move past its notes,
 * and the record cannot tell the two apart, so the sentence names neither cause.
 */
export function cappedDatesSentence(sourceName: string, dates: readonly string[]): string {
  return `Some items from ${sourceName} changed on ${dates.join(", ")} may be missing`;
}
const noteCount = z.number().int().nonnegative();

/** The only two reasons a gather may skip a page and still succeed (GTH-14). */
export const SKIP_REASONS = ["too_large", "no_access"] as const;
export const skipReasonSchema = z.enum(SKIP_REASONS);

/** The longest page title a run record keeps (GTH-14). */
export const MAX_SKIPPED_TITLE_CHARS = 200;
/** What a run record keeps when a skipped page's title is empty once cleaned. */
export const UNTITLED_PAGE = "untitled page";

/** Control characters (C0, DEL, C1), line and paragraph separators, and bidirectional overrides and isolates. */
const UNSAFE_TITLE_CHARACTERS = /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/gu;

/** Deletes control characters, line breaks and bidirectional overrides from a title (GTH-14). */
export function stripTitleControls(raw: string): string {
  return raw.replace(UNSAFE_TITLE_CHARACTERS, "");
}

/**
 * Collapses spaces, trims and keeps at most MAX_SKIPPED_TITLE_CHARS, never half a character pair and
 * never part of SECRET_MARKER: a cut inside the marker cuts before it. Empty gives UNTITLED_PAGE.
 */
export function finishSkippedTitle(text: string): string {
  const spaced = text.replace(/\s+/g, " ").trim();
  let title = "";
  for (const character of spaced) {
    if (title.length + character.length > MAX_SKIPPED_TITLE_CHARS) break;
    title += character;
  }
  if (title.length < spaced.length) {
    const marker = spaced.lastIndexOf(SECRET_MARKER, title.length - 1);
    if (marker !== -1 && marker + SECRET_MARKER.length > title.length) title = title.slice(0, marker);
  }
  title = title.trimEnd();
  return title === "" ? UNTITLED_PAGE : title;
}

/**
 * A skipped page's title as a run record keeps it, for a title with no secret check: an outsider
 * wrote it, so control characters go first (GTH-14). The server runs the secret check between the
 * two steps. Shown as plain text only.
 */
export function cleanSkippedTitle(raw: string): string {
  return finishSkippedTitle(stripTitleControls(raw));
}

/** A skipped page on a run record: a title the cleaner leaves unchanged, and one of the two reasons. */
export const skippedPageSchema = z.strictObject({
  title: z
    .string()
    .min(1)
    .max(MAX_SKIPPED_TITLE_CHARS)
    .refine((title) => cleanSkippedTitle(title) === title, "a skipped page's title is not clean"),
  reason: skipReasonSchema,
});
export type SkippedPage = z.infer<typeof skippedPageSchema>;

/** The skipped pages a run record names; a record written before T-0044 names none. */
export function skippedPagesOf(record: { skippedPages?: SkippedPage[] }): SkippedPage[] {
  return record.skippedPages ?? [];
}

/** The span one gather reads, both ends chosen by the plugin before the session starts (SCH-9). */
export const gatherWindowSchema = z.strictObject({ start: isoTime, end: isoTime });
export type GatherWindowRecord = z.infer<typeof gatherWindowSchema>;

/**
 * GTH-20: the shape a note's kind must have to be kept: 1 to 30 characters (code points), letters of any
 * script, digits 0-9, spaces and hyphens, starting with a letter or digit. A session that read outsider
 * text writes the kind, so anything else counts as OTHER_KIND and is never stored or shown.
 */
export const NOTE_KIND_PATTERN = /^[\p{L}0-9][\p{L}0-9 -]{0,29}$/u;
/** GTH-20: the most kinds one run record keeps; the rest are added to OTHER_KIND. */
export const MAX_NOTE_KINDS = 8;
/** GTH-20: the bucket for a missing kind, a kind that fails the shape, and the kinds past MAX_NOTE_KINDS. */
export const OTHER_KIND = "other";

/** A kind the run record may keep: the shape, and not OTHER_KIND in any case. */
export function isKeptNoteKind(kind: string): boolean {
  return NOTE_KIND_PATTERN.test(kind) && kind.toLowerCase() !== OTHER_KIND;
}

/** The kinds' order: count descending, then code-unit order (never locale order, which differs by machine). */
function byCountThenKind(a: { kind: string; count: number }, b: { kind: string; count: number }): number {
  if (a.count !== b.count) return b.count - a.count;
  return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
}

/** GTH-20: a run's valid notes counted by kind; kinds largest first, ties in code-unit order, then OTHER_KIND. */
export const noteKindCountsSchema = z.strictObject({
  kinds: z
    .array(z.strictObject({ kind: z.string().refine(isKeptNoteKind, "a kind that fails the allow-list"), count: z.number().int().positive() }))
    .max(MAX_NOTE_KINDS)
    .refine((kinds) => new Set(kinds.map((entry) => entry.kind)).size === kinds.length, "a kind is listed twice")
    .refine((kinds) => kinds.every((entry, i) => i === 0 || byCountThenKind(kinds[i - 1], entry) < 0), "kinds out of order"),
  other: noteCount,
});
export type NoteKindCounts = z.infer<typeof noteKindCountsSchema>;

/** GTH-20: counts the kinds of a run's valid notes (undefined for a note with no kind line). */
export function countNoteKinds(kinds: readonly (string | undefined)[]): NoteKindCounts {
  const tally = new Map<string, number>();
  let other = 0;
  for (const kind of kinds) {
    if (kind !== undefined && isKeptNoteKind(kind)) tally.set(kind, (tally.get(kind) ?? 0) + 1);
    else other += 1;
  }
  const sorted = Array.from(tally, ([kind, count]) => ({ kind, count })).sort(byCountThenKind);
  for (const entry of sorted.slice(MAX_NOTE_KINDS)) other += entry.count;
  return { kinds: sorted.slice(0, MAX_NOTE_KINDS), other };
}

/** The record of one run, stored as state/runs/{run id}.json (GTH-7). */
export const runRecordSchema = z.object({
  runId: runIdSchema,
  source: sourceIdSchema,
  status: runStatusSchema,
  failureReason: z.string().min(1).nullable(),
  startedAt: isoTime,
  endedAt: isoTime.nullable(),
  notesValid: noteCount,
  notesInvalid: noteCount,
  model: z.string().min(1),
  usage: agentUsageSchema.nullable(),
  /** Absent in the records BT-1 wrote, before windows (T-0051). */
  window: gatherWindowSchema.optional(),
  /** How many secrets the plugin replaced in the run's notes (GTH-13); absent in records before T-0053. */
  secretsRemoved: noteCount.optional(),
  /** The capped dates of a capped run, all chosen by the plugin (GTH-12); only a capped record has them. */
  cappedDates: cappedDatesSchema.optional(),
  /** Pages the session skipped for size or access (GTH-14); absent when none, and in records before T-0044. */
  skippedPages: z.array(skippedPageSchema).optional(),
  /** The run's valid notes counted by kind (GTH-20); absent in records before T-0293. */
  kindCounts: noteKindCountsSchema.optional(),
}).superRefine((record, ctx) => {
  const running = record.status === "running";
  const failing = record.status === "failed" || record.status === "timed_out";
  if (running !== (record.endedAt === null)) {
    ctx.addIssue({ code: "custom", path: ["endedAt"], message: "only a running record has no end time" });
  }
  if (failing !== (record.failureReason !== null)) {
    ctx.addIssue({ code: "custom", path: ["failureReason"], message: "only a failed or timed-out record has a reason" });
  }
  if (record.window !== undefined && !(Date.parse(record.window.start) < Date.parse(record.window.end))) {
    ctx.addIssue({ code: "custom", path: ["window"], message: "a window starts before it ends" });
  }
  if ((record.status === "succeeded" || record.status === "capped") && record.notesInvalid !== 0) {
    ctx.addIssue({ code: "custom", path: ["notesInvalid"], message: "a succeeded or capped run has no invalid note" });
  }
  if ((record.status === "capped") !== (record.cappedDates !== undefined)) {
    ctx.addIssue({ code: "custom", path: ["cappedDates"], message: "only a capped record names capped dates" });
  }
  if (running && record.kindCounts !== undefined) {
    ctx.addIssue({ code: "custom", path: ["kindCounts"], message: "a running record counts no kinds" });
  }
  if (record.kindCounts !== undefined && record.kindCounts.kinds.reduce((sum, entry) => sum + entry.count, record.kindCounts.other) !== record.notesValid) {
    ctx.addIssue({ code: "custom", path: ["kindCounts"], message: "the kind counts do not add up to the valid notes" });
  }
  if (running && record.skippedPages !== undefined) {
    ctx.addIssue({ code: "custom", path: ["skippedPages"], message: "a running record names no skipped page" });
  }
});
export type RunRecord = z.infer<typeof runRecordSchema>;
