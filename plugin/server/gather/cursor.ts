// A source's saved position and the window of its next gather (BT-2/T-0051: SCH-3, SCH-8, SCH-9).
// The cursor file state/cursors/{source id}.json is written only by the plugin, only after a run
// ended succeeded or capped: with the window end the plugin chose before the session started, or, after a run
// that took the most items one run takes, with a position worked out from the notes it counted (nextCursor).
import path from "node:path";
import { z } from "zod";
import { runIdSchema, sourceIdSchema } from "../../shared/gather";
import { isRefusal, openStateDir, writeWhole, type RunsStoreDeps, type StoreRefusal } from "../runs-store";
import { errorCode } from "./notes";

const HOUR_MS = 60 * 60 * 1000;

/** Re-read before each cursor, so an item edited at the edge of a window is not missed (SCH-3). */
export const CURSOR_OVERLAP_MS = HOUR_MS;
/** The longest span one gather reads (SCH-9). */
export const MAX_GATHER_WINDOW_MS = 24 * HOUR_MS;
/** How far back a source's first gather starts (SCH-9). */
export const FIRST_GATHER_LOOKBACK_MS = 30 * 24 * HOUR_MS;

export const CURSOR_SCHEMA_VERSION = 1;

export const cursorFileSchema = z.strictObject({
  schema: z.literal(CURSOR_SCHEMA_VERSION),
  source: sourceIdSchema,
  cursor: z.string().datetime(),
  runId: runIdSchema,
});

export interface GatherWindow {
  start: Date;
  end: Date;
}

/** The cursor file's path relative to the Zaki folder, with forward slashes, as messages name it. */
export function cursorFileName(source: string): string {
  return "state/cursors/" + sourceIdSchema.parse(source) + ".json";
}

/**
 * The next window (SCH-9): from the cursor minus the overlap, or from now minus the first-gather
 * look-back when there is no cursor, to the earlier of now and the start plus the longest window.
 * A cursor later than now is used as now (the SCH-9 note of 2026-12-02).
 */
export function gatherWindow(cursor: Date | null, now: Date): GatherWindow {
  const nowMs = now.getTime();
  const startMs = cursor === null ? nowMs - FIRST_GATHER_LOOKBACK_MS : Math.min(cursor.getTime(), nowMs) - CURSOR_OVERLAP_MS;
  return { start: new Date(startMs), end: new Date(Math.min(nowMs, startMs + MAX_GATHER_WINDOW_MS)) };
}

/** What a run that ended succeeded or capped tells the cursor (GTH-15 cap, BT-5b/T-0123). */
export interface RunForCursor {
  /** The window the plugin chose before the session started. */
  window: GatherWindow;
  /** The cursor read before the run, or null on a first gather. */
  previous: Date | null;
  /** How many valid notes the plugin counted in the run folder. */
  validNotes: number;
  /** The latest note date inside the window, or null when no note's date parses inside it. */
  latestNoteTime: Date | null;
}

/**
 * Where the cursor moves after a run recorded succeeded or capped. A run that wrote the most notes one run
 * takes (cap) resumes from its latest note's time inside the window, because the gather takes items oldest
 * first. Red-team round 1, B1: the position saved is that time plus the overlap, at most the window's end, so
 * the next window starts at the latest note and does not take this run's notes again. It resumes only when
 * the latest note is after this window's start and the position is after the previous cursor, so every run
 * moves forward and the cursor never moves back. Otherwise the window's end. `stalled` says a full run could
 * not move forward from its notes (the runner records it capped, so the loss is shown).
 */
export function nextCursor(run: RunForCursor, cap: number): { cursor: Date; resumed: boolean; stalled: boolean } {
  const toEnd = { cursor: run.window.end, resumed: false, stalled: false };
  if (run.validNotes < cap) return toEnd;
  const latest = run.latestNoteTime;
  const end = run.window.end.getTime();
  if (latest === null || !(latest.getTime() > run.window.start.getTime()) || latest.getTime() > end) return { ...toEnd, stalled: true };
  const position = Math.min(latest.getTime() + CURSOR_OVERLAP_MS, end);
  if (run.previous !== null && !(position > run.previous.getTime())) return { ...toEnd, stalled: true };
  return { cursor: new Date(position), resumed: true, stalled: false };
}

export type CursorRead = { ok: true; cursor: Date | null } | { ok: false; message: string };

/** Reads the source's cursor; a missing file is a first gather, any other problem refuses (SCH-8). */
export async function readCursor(store: RunsStoreDeps, source: string): Promise<CursorRead> {
  const name = cursorFileName(source);
  // Never the file's text: a reason shows only what is wrong with it.
  const refuse = (why: string): CursorRead => ({
    ok: false,
    message: `Gather is off: ${name} in the Zaki folder ${why}. Fix it, or delete it to gather the last 30 days again.`,
  });
  let text: string;
  try {
    const dir = await openStateDir(store, "cursors", false);
    if (isRefusal(dir)) return refuse("is in a state folder that leads outside the Zaki folder");
    if (dir === null) return { ok: true, cursor: null };
    const file = path.join(dir, sourceIdSchema.parse(source) + ".json");
    const stats = await store.fs.lstat(file);
    if (!stats.isFile()) return refuse("is not a plain file");
    text = await store.fs.readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, cursor: null };
    return refuse(`could not be read (${errorCode(error)})`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return refuse("is not valid JSON");
  }
  const parsed = cursorFileSchema.safeParse(value);
  if (!parsed.success) return refuse("does not match the cursor format");
  if (parsed.data.source !== source) return refuse("names another source");
  return { ok: true, cursor: new Date(parsed.data.cursor) };
}

/** Writes the source's cursor whole (temporary file, then rename) inside the checked state folder. */
export async function writeCursor(
  store: RunsStoreDeps,
  source: string,
  cursor: Date,
  runId: string,
): Promise<{ ok: true } | StoreRefusal> {
  const body = cursorFileSchema.parse({ schema: CURSOR_SCHEMA_VERSION, source, cursor: cursor.toISOString(), runId });
  const dir = await openStateDir(store, "cursors", true);
  if (isRefusal(dir)) return dir;
  if (dir === null) throw new Error("state/cursors could not be created");
  await writeWhole(store, path.join(dir, body.source + ".json"), JSON.stringify(body, null, 2) + "\n");
  return { ok: true };
}
