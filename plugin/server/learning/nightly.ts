// The night's clock, "something new" and "he is working" (BT-5g/T-0208: DRM-1, TRD Part L global parameters and
// planning notes of 2026-12-13). Plain functions, so the scheduler and the learning runner share one definition each:
// - the learning hour is 03:00 local time, and a night's attempt may begin only while the local time is before 05:00,
//   which is also the end of the quiet wait (at most 2 hours; on the day clocks go back the hour 03:00 happens twice,
//   so that night's window is 3 hours of real time, an accepted residual);
// - a night is named by its local date;
// - something is new when an episode's last turn or His verdict is newer than the last successful run, an open
//   episode is past its close-by date, or the corrections file changed since that run (one predicate: the runner's
//   "nothing new" refusal and the scheduler's skip both call somethingNew);
// - he is working when a visible session (not background, not internal, not one of Zaki's own) is running or
//   starting, or an episode's last turn is under 30 minutes old.
// Local time comes from Intl, with no zone named in the running plugin (the system's), so tests name their zone.
import { PLUGIN_METADATA_KEY, withinBudget } from "../brain/hook";
import { READ_BUDGET_MS } from "../episodes/capture";
import { CATCH_UP_PAGE_CAP, CATCH_UP_PAGE_LIMIT, WORKING } from "../episodes/catch-up";

/** 03:00, the learning hour, in minutes after local midnight. */
export const LEARNING_START_MINUTES = 3 * 60;
/** 05:00: no night's run begins at or after it; the quiet wait ends there (2 hours). */
export const LEARNING_END_MINUTES = 5 * 60;
/** He is working while an episode's last turn is younger than this. */
export const QUIET_MS = 30 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface LocalDay {
  /** The local date, YYYY-MM-DD: the night's name. */
  date: string;
  /** Minutes after local midnight. */
  minutes: number;
}

const formats = new Map<string, Intl.DateTimeFormat>();
function formatFor(timeZone: string | undefined): Intl.DateTimeFormat {
  const key = timeZone ?? "";
  let format = formats.get(key);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    formats.set(key, format);
  }
  return format;
}

function parts(at: Date, timeZone: string | undefined): { y: number; m: number; d: number; h: number; min: number } {
  const out: Record<string, number> = {};
  for (const part of formatFor(timeZone).formatToParts(at)) if (part.type !== "literal") out[part.type] = Number(part.value);
  return { y: out.year, m: out.month, d: out.day, h: out.hour === 24 ? 0 : out.hour, min: out.minute };
}

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

/** The local date and minutes after local midnight of an instant. */
export function localDay(at: Date, timeZone?: string): LocalDay {
  const p = parts(at, timeZone);
  return { date: `${pad(p.y, 4)}-${pad(p.m)}-${pad(p.d)}`, minutes: p.h * 60 + p.min };
}

/** The zone's offset from UTC at an instant, in ms, to the minute. */
function offsetAt(at: number, timeZone: string | undefined): number {
  const p = parts(new Date(at), timeZone);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min) - Math.floor(at / 60000) * 60000;
}

/** The first instant at or after 03:00 local on the local date y-m-d (03:00 itself, or later when it does not exist). */
function learningHourOn(y: number, m: number, d: number, timeZone: string | undefined): Date {
  const wall = Date.UTC(y, m - 1, d, 3, 0);
  const date = localDay(new Date(wall), "UTC").date;
  let best: number | null = null;
  for (const probe of [wall - DAY_MS / 2, wall + DAY_MS / 2]) {
    const at = wall - offsetAt(probe, timeZone);
    const local = localDay(new Date(at), timeZone);
    if (local.date === date && local.minutes >= LEARNING_START_MINUTES && (best === null || at < best)) best = at;
  }
  // Every zone has one of the two offsets around the day; fall back to the wall time read as UTC.
  return new Date(best ?? wall);
}

/**
 * DRM-6, SCH-4: when the next learning night begins: tonight's 03:00 while tonight's window is still open and tonight
 * is not done (an instant already past means it is waiting now), else the next local date's 03:00.
 */
export function nextLearningAt(now: Date, nightDone: string | null, timeZone?: string): Date {
  const today = localDay(now, timeZone);
  const [y, m, d] = today.date.split("-").map(Number);
  if (today.minutes < LEARNING_END_MINUTES && nightDone !== today.date) return learningHourOn(y, m, d, timeZone);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return learningHourOn(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), timeZone);
}

/** What "something new" reads from an episode. */
export interface NewnessEpisode {
  status: string;
  last_turn: string;
  /** YYYY-MM-DD. */
  close_by: string;
  verdict: readonly { at: string }[];
}

/**
 * DRM-1: whether there is something to learn since the last successful run (`since`, null when none is recorded):
 * an episode's last turn or a His verdict newer than it, an open episode past its close-by date (today's UTC date
 * after it, as apply closes them), or the corrections file modified after it.
 */
export function somethingNew(episodes: readonly NewnessEpisode[], since: string | null, correctionsChangedAt: string | null, now: Date): boolean {
  const cursor = since === null ? Number.NEGATIVE_INFINITY : Date.parse(since);
  const today = now.toISOString().slice(0, 10);
  const newer = (iso: string) => Date.parse(iso) > cursor;
  if (correctionsChangedAt !== null && newer(correctionsChangedAt)) return true;
  return episodes.some(
    (episode) => newer(episode.last_turn) || episode.verdict.some((entry) => newer(entry.at)) || (episode.status === "open" && today > episode.close_by),
  );
}

/** The quiet wait's second sign: an episode's last turn under 30 minutes old. */
export function recentTurn(episodes: readonly { last_turn: string }[], now: Date): boolean {
  return episodes.some((episode) => now.getTime() - Date.parse(episode.last_turn) < QUIET_MS);
}

type Row = Readonly<Record<string, unknown>>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);

/** A listed session that is his (visible, not internal, not Zaki's own) and is running or starting. */
export function isVisibleWorking(agent: unknown): boolean {
  if (!isRow(agent)) return false;
  if (agent.background === true || agent.internal === true) return false;
  const metadata = agent.metadata === undefined || agent.metadata === null ? {} : agent.metadata;
  if (!isRow(metadata) || Object.hasOwn(metadata, PLUGIN_METADATA_KEY)) return false;
  return (typeof agent.status === "string" && WORKING.has(agent.status)) || (agent.activeTurn !== undefined && agent.activeTurn !== null);
}

export interface WorkingRead {
  working: boolean;
  /** The list stopped at the page cap: only the rows listed were judged. */
  cut: boolean;
}

/**
 * Paseo's session list (archived chats left out), page by page up to the cap, as catch-up reads it. Null when the list
 * cannot be read (the caller counts that as working). A list cut at the cap is judged on the rows it listed.
 */
export async function readWorkingSessions(paseo: unknown, options: { pageCap?: number; readBudgetMs?: number } = {}): Promise<WorkingRead | null> {
  const agents = isRow(paseo) ? paseo.agents : undefined;
  const list = isRow(agents) ? agents.list : undefined;
  if (typeof list !== "function") return null;
  const pageCap = options.pageCap ?? CATCH_UP_PAGE_CAP;
  const budget = options.readBudgetMs ?? READ_BUDGET_MS;
  let cursor: string | undefined;
  for (let page = 0; page < pageCap; page += 1) {
    let listed: unknown;
    try {
      const request = (list as (input: unknown) => Promise<unknown>).call(agents, {
        filter: { includeArchived: false },
        sort: [{ key: "updated_at", direction: "desc" }],
        page: cursor === undefined ? { limit: CATCH_UP_PAGE_LIMIT } : { limit: CATCH_UP_PAGE_LIMIT, cursor },
      });
      listed = await withinBudget(request, budget);
    } catch {
      return null;
    }
    if (!isRow(listed) || !Array.isArray(listed.entries) || !isRow(listed.pageInfo)) return null;
    const entries: readonly unknown[] = listed.entries;
    if (entries.some((entry) => isRow(entry) && isVisibleWorking(entry.agent))) return { working: true, cut: false };
    if (listed.pageInfo.hasMore !== true) return { working: false, cut: false };
    const next = listed.pageInfo.nextCursor;
    if (typeof next !== "string" || next === "") return { working: false, cut: true };
    cursor = next;
  }
  return { working: false, cut: true };
}
