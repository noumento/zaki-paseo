// BT-5c/T-0147 (UI-21): what Zaki did today. Reads the run records only, through the runs store's list (reads of
// a tool) and the compile ledger's list (brain updates); it never starts, finishes, changes or deletes a run, and
// writes nothing. "Today" is his local date, from the offset his device sends. The answer carries no run id, no
// failure reason and no path.
import { type RunsTodayEntry, type RunsTodayOutput, runsTodayRpc } from "../shared/runs-rpc";
import { listCompileRecords } from "./compile/ledger";
import type { ReadNoteHandlerDeps } from "./notes-read";
import { brainRoot } from "./brain/pages-read";
import { listRuns, nodeStoreFs, type StoreFs } from "./runs-store";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export interface RunsTodayRead {
  zakiFolder: string;
  now: Date;
  /** Minutes east of UTC in force at his local midnight today. */
  offsetMinutes: number;
  fs: StoreFs;
}

/** The UTC instant of his local midnight today: the UTC date of his wall clock, moved back by his offset. */
function localMidnight(now: Date, offsetMinutes: number): number {
  const wall = new Date(now.getTime() + offsetMinutes * MINUTE);
  return Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate()) - offsetMinutes * MINUTE;
}

/** UI-21: the reads and brain updates that started on his local date, newest first. */
export async function readRunsToday(read: RunsTodayRead): Promise<RunsTodayOutput> {
  // The store's own folder checks run with create=false: nothing is made, and no run is marked or finished.
  const store = { zakiFolder: read.zakiFolder, now: () => read.now, fs: read.fs };
  const start = localMidnight(read.now, read.offsetMinutes);
  const today = (startedAt: string) => {
    const at = Date.parse(startedAt);
    return at >= start && at < start + DAY;
  };
  try {
    const gathered = await listRuns(store);
    const updates = await listCompileRecords(store);
    const entries: RunsTodayEntry[] = [
      ...gathered.records.map((record): RunsTodayEntry => ({ kind: "read", source: record.source, status: record.status, startedAt: record.startedAt, items: record.notesValid })),
      ...updates.map((record): RunsTodayEntry => ({ kind: "update", status: record.status, startedAt: record.startedAt, pages: record.pagesWritten.length })),
    ].filter((entry) => today(entry.startedAt));
    entries.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    return { ok: true, entries, unreadable: gathered.problems.length };
  } catch {
    // A message here can name a folder; the screen gets the reason only.
    return { ok: false, reason: "unreadable" };
  }
}

export function createRunsTodayHandler(deps: ReadNoteHandlerDeps & { now?: () => Date; fs?: StoreFs }) {
  return async (input: unknown): Promise<RunsTodayOutput> => {
    // Parsed here whatever the caller's type says: the schema is the clearance boundary.
    const { offsetMinutes } = runsTodayRpc.input.parse(input);
    const root = await brainRoot(deps);
    if (!root.ok) return { ok: false, reason: "settings-invalid" };
    return readRunsToday({ zakiFolder: root.root, now: (deps.now ?? (() => new Date()))(), offsetMinutes, fs: deps.fs ?? nodeStoreFs });
  };
}
