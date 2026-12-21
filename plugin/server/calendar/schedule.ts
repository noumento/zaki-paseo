// When a calendar pull is due (BT-6c/T-0295: CAL-3, SET-6, SRC-8). The scheduler's minute tick runs one step at a time. A
// switched-on connector is due one calendar interval after its last pull started, whatever that pull's ending, and at once
// when it has none. The step starts nothing for a connector that is being read, is marked no calendar (only a Refresh lifts
// that), or has a question from a calendar pull waiting for her answer; other jobs' questions do not hold it (ruling Q1).
// Changing the interval starts nothing by itself: a pull that is due when the change is seen waits one new interval from the
// change, which is remembered in memory only (ruling Q2). A pull already overdue but held by a question waits it too.
import type { ZakiSettings } from "../../shared/settings";
import { askJobs, CONNECTORS_UNREADABLE, openAsks, sourceIdFor } from "../../shared/connectors";
import { type ConnectorsStoreDeps, loadConnectors, readAsks } from "../connectors/store";
import type { FolderCheck } from "../folder";
import type { CalendarPaseo, CalendarRunner } from "./run";
import { readStoredCalendar } from "./store";

const HOUR_MS = 60 * 60 * 1000;

/** Logs a line for a key once while it stays the same; null clears the key. */
export type NoteLine = (key: string, line: string | null) => void;

export interface CalendarStepDeps {
  resolveFolder(settings: ZakiSettings): FolderCheck;
  runner: Pick<CalendarRunner, "startPull" | "isReading" | "lastStarted">;
  store: ConnectorsStoreDeps;
}

export interface CalendarStep {
  /** Starts the pulls that are due. `live` answers whether the scheduler still runs, asked just before each start. */
  step(settings: ZakiSettings, paseo: CalendarPaseo, live: () => boolean, note: NoteLine): Promise<void>;
}

export function createCalendarStep(deps: CalendarStepDeps): CalendarStep {
  let interval: number | null = null;
  let changedAt = Number.NEGATIVE_INFINITY;

  /** Whether the connector's next pull is due at `now`. */
  async function isDue(zakiFolder: string, connector: string, intervalMs: number, now: number): Promise<boolean> {
    const stored = await readStoredCalendar(zakiFolder, connector, deps.store.fs);
    const last = stored.status === "valid" ? stored.value.lastPull : null;
    if (last?.status === "no_calendar") return false;
    // The runner's own memory counts too, so a pull that could not be stored is not started again every minute. A start
    // later than now, from a clock that was set back, does not count.
    const starts = [last === null ? null : Date.parse(last.startedAt), deps.runner.lastStarted(connector)].filter((at) => at !== null && at <= now) as number[];
    if (starts.length === 0) return true;
    const due = Math.max(...starts) + intervalMs;
    return now >= (due <= changedAt ? changedAt + intervalMs : due);
  }

  async function step(settings: ZakiSettings, paseo: CalendarPaseo, live: () => boolean, note: NoteLine): Promise<void> {
    const now = deps.store.now().getTime();
    const intervalMs = settings.calendarIntervalHours * HOUR_MS;
    if (interval !== null && interval !== intervalMs) changedAt = now;
    interval = intervalMs;

    const where = deps.resolveFolder(settings);
    if (!where.ok) return note("calendar", "no calendar pull: " + where.message);
    const view = await loadConnectors(where.folder, settings.sources, deps.store);
    if (view.status !== "valid") return note("calendar", "no calendar pull: " + CONNECTORS_UNREADABLE);
    note("calendar", null);
    const asks = await readAsks(where.folder, deps.store.fs);
    const asked = new Set(openAsks(asks.asks, view.rulings).flatMap((ask) => (askJobs(ask).includes("calendar") ? [ask.server] : [])));

    for (const server of view.switchedOn) {
      const connector = sourceIdFor(server);
      if (connector === null) continue;
      const key = "calendar " + connector;
      if (deps.runner.isReading(connector) || !(await isDue(where.folder, connector, intervalMs, now))) {
        note(key, null);
        continue;
      }
      // An asks file that cannot be read counts as a question for every connector, as it does for the gathers.
      if (asks.status !== "valid" || asked.has(server)) {
        note(key, `${key} skipped: a question about one of its tools is waiting for your answer on the Zaki screen`);
        continue;
      }
      if (!live()) return;
      const started = await deps.runner.startPull(connector, "schedule", paseo);
      note(key, started.outcome === "refused" ? `${key} not started: ${started.message}` : null);
    }
  }

  return { step };
}
