// BT-6c/T-0297 (UI-29): when the calendar asks for a day, and which answer it shows. One timer at a time, set only once
// the newest request has ended, so no request starts on top of another by the clock. An answer is shown only when it is
// the newest and for the day on screen.
import { type CalendarDay, type CalendarDayOutput, type CalendarRefreshOutput, DAY_RANGE } from "../shared/calendar";
import { unreachableLine } from "./failure-lines";
import { latestRequestGate } from "./run-labels";

/** While something is being read or prepared, and otherwise: a prep starts only after its read has ended. */
export const CALENDAR_POLL_MS = { busy: 3_000, quiet: 60_000 } as const;

export interface CalendarState {
  /** Days from today of the day on screen. */
  offset: number;
  /** The newest answer for that day; null while it is awaited or was refused. */
  day: CalendarDay | null;
  /** Why there is no day: the refusal's sentence, or that Zaki could not be reached. */
  line: string | null;
  /** Kept from the last good answer, so the week strip stays while another day loads. */
  today: string | null;
  meetingDays: readonly string[];
  /** A Refresh is being asked for. */
  refreshing: boolean;
  /** What the last Refresh was refused for. */
  refreshLines: readonly string[];
}
export const CALENDAR_START: CalendarState = { offset: 0, day: null, line: null, today: null, meetingDays: [], refreshing: false, refreshLines: [] };

export const inRange = (offset: number): boolean => offset >= -DAY_RANGE.back && offset <= DAY_RANGE.ahead;

/** How long until the next look. */
export function pollDelay(day: CalendarDay | null): number {
  const busy = day !== null && (day.reading || day.events.some((row) => row.brief.state === "preparing"));
  return busy ? CALENDAR_POLL_MS.busy : CALENDAR_POLL_MS.quiet;
}

/** The sentences a Refresh answered with, exactly as sent, each once; none when every pull started or was joined. */
export function refreshLines(answer: CalendarRefreshOutput): string[] {
  if (!answer.ok) return [answer.message];
  return [...new Set(answer.pulls.flatMap((pull) => (pull.outcome === "refused" ? [pull.message] : [])))];
}

export interface CalendarReader {
  move(offset: number): void;
  read(): void;
  refresh(): void;
  dispose(): void;
}

export function createCalendarReader(calls: { day(offset: number): Promise<CalendarDayOutput>; refresh(): Promise<CalendarRefreshOutput> }, show: (state: CalendarState) => void): CalendarReader {
  let state = CALENDAR_START;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  // A look that fails keeps the pace of the last good answer, or of a Refresh since, so work under way is still followed.
  let delay = pollDelay(null);
  const gate = latestRequestGate();
  const put = (change: Partial<CalendarState>) => {
    if (disposed) return;
    state = { ...state, ...change };
    show(state);
  };
  function read() {
    if (disposed) return;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const token = gate.next();
    const land = (change: Partial<CalendarState>) => {
      if (disposed || !gate.isLatest(token)) return;
      put(change);
      if (state.day !== null) delay = pollDelay(state.day);
      timer = setTimeout(read, delay);
    };
    calls.day(state.offset).then(
      (answer) => land(answer.ok ? { day: answer, line: null, today: answer.today, meetingDays: answer.meetingDays } : { day: null, line: answer.message }),
      (error) => land({ day: null, line: unreachableLine(error) }),
    );
  }
  return {
    read,
    move(offset) {
      if (!inRange(offset) || offset === state.offset) return;
      put({ offset, day: null, line: null, refreshLines: [] });
      read();
    },
    refresh() {
      if (disposed || state.refreshing) return;
      put({ refreshing: true, refreshLines: [] });
      const ended = (lines: string[]) => {
        put({ refreshing: false, refreshLines: lines });
        read();
      };
      calls.refresh().then(
        (answer) => {
          if (answer.ok && answer.pulls.some((pull) => pull.outcome !== "refused")) delay = CALENDAR_POLL_MS.busy;
          ended(refreshLines(answer));
        },
        (error) => ended([unreachableLine(error)]),
      );
    },
    dispose() {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
    },
  };
}
