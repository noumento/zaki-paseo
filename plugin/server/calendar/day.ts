// BT-6c/T-0296 (CAL-5, MTG-5, TSK-16): the one read behind Today's calendar. It takes one day of the stored calendars of
// the switched-on connectors, with each meeting's brief and the tasks linked to it. It reads only: it writes no file,
// starts no session, and lists Paseo's chats only when a linked task names one.
//
// The same meeting held by two connectors is listed twice, once per connector (the orchestrator's ruling, 2026-12-21).
import type { z } from "zod";
import {
  addDays,
  type BriefState,
  CALENDAR_REFUSALS,
  type CalendarDayOutput,
  calendarDayRpc,
  type CalendarEvent,
  type CalendarRow,
  DAY_RANGE,
  eventOnDay,
  meetingKey,
  meetingLinkOf,
  type MeetingRef,
  meetingRefOf,
  meetingsToPrepare,
  type meetingTaskRowSchema,
  oldestReadAt,
} from "../../shared/calendar";
import { connectorLabel, sourceIdFor } from "../../shared/connectors";
import type { Task } from "../../shared/tasks";
import { readConnectors } from "../connectors/store";
import type { StoredBrief } from "../meetings/store";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { listTasks, nodeTaskStoreDeps, taskRoot, type TaskStoreDeps } from "../tasks/store";
import { boundAgent, type ListedAgent, listAllSessions, localDate, type TodayAgents } from "../today/read";
import type { StoredCalendarRead } from "./store";

/** A meeting's brief as the store answers it; each part is null when it is missing or cannot be read. */
export type KeptBrief = Pick<StoredBrief, "record" | "brief">;

export interface DayDeps {
  now: () => Date;
  /** Her time zone; unset is the daemon's own, which on her machine is hers. */
  timeZone?: string;
  readStoredCalendar: (zakiFolder: string, connector: string) => Promise<StoredCalendarRead>;
  /** Whether a pull of the connector's calendar is under way. */
  isReading: (connector: string) => boolean;
  readStoredBrief: (zakiFolder: string, meeting: MeetingRef) => Promise<KeptBrief>;
  /** Whether a prep of the meeting is under way. */
  isPreparing: (meeting: MeetingRef) => boolean;
  tasks?: TaskStoreDeps;
  connectorsFs?: StoreFs;
}

/** MTG-5: what a card says about its brief. A brief counts only with its record, and a record only with a readable brief. */
export function briefStateOf({ record, brief }: KeptBrief, preparing: boolean): BriefState {
  const last = record === null || record.preparedAt === null || brief === null ? null : { preparedAt: record.preparedAt, brief };
  if (preparing) return { state: "preparing", last };
  if (record !== null && record.failedAt !== null) return { state: "failed", failedAt: record.failedAt, last };
  return last === null ? { state: "none" } : { state: "ready", ...last };
}

/** All-day events first, then by start, then by key: an all-day event's date is no instant, so it is never compared as one. */
function inDayOrder(a: CalendarEvent, b: CalendarEvent): number {
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
  const [keyA, keyB] = [keyOf(a), keyOf(b)];
  return Date.parse(a.start) - Date.parse(b.start) || (keyA < keyB ? -1 : keyA > keyB ? 1 : 0);
}
const keyOf = (event: CalendarEvent): string => meetingKey(meetingRefOf(event));

/** Her local date at an instant, worked out once per instant, because the week strip asks for each event's dates on every day of the range. */
function rememberedDates(timeZone: string | undefined): (at: Date) => string {
  const dates = new Map<number, string>();
  return (at) => {
    const date = dates.get(at.getTime()) ?? localDate(at, timeZone);
    dates.set(at.getTime(), date);
    return date;
  };
}

type TaskRow = z.output<typeof meetingTaskRowSchema>;

/**
 * TSK-16: the tasks of each meeting in `keys`, by the meeting's key. A task file that cannot be read is left out, as
 * the task list leaves it out. A task's chat is the one Today would open (boundAgent).
 */
async function linkedTasks(root: string, keys: ReadonlySet<string>, deps: DayDeps, paseo: TodayAgents): Promise<Map<string, TaskRow[]> | "tasks-unreadable" | "sessions-unavailable"> {
  if (keys.size === 0) return new Map();
  const listed = await listTasks(root, deps.tasks ?? nodeTaskStoreDeps);
  if (!listed.ok) return "tasks-unreadable";
  const linked = listed.tasks.flatMap((task: Task) => {
    const key = task.meeting === undefined ? null : meetingKey(task.meeting);
    return key !== null && keys.has(key) ? [{ key, task }] : [];
  });
  const chats = new Map<string, ListedAgent>();
  if (linked.some(({ task }) => task.session !== null)) {
    const agents = await listAllSessions(paseo);
    if (agents === null) return "sessions-unavailable";
    for (const agent of agents) chats.set(agent.id, agent);
  }
  const rows = new Map<string, TaskRow[]>();
  for (const { key, task } of linked) {
    const row = { taskId: task.id, title: task.title, status: task.status, agentId: boundAgent(task, chats)?.id ?? null };
    rows.set(key, [...(rows.get(key) ?? []), row]);
  }
  return rows;
}

const refuse = (reason: Extract<CalendarDayOutput, { ok: false }>["reason"]): CalendarDayOutput => ({ ok: false, reason, message: CALENDAR_REFUSALS[reason] }) as CalendarDayOutput;

/** The calendar.day handler. Its input is parsed here whatever the caller's type says. */
export function createCalendarDayHandler(handlerDeps: ReadNoteHandlerDeps, deps: DayDeps) {
  return async (input: unknown, context: { paseo: TodayAgents }): Promise<CalendarDayOutput> => {
    const { offset } = calendarDayRpc.input.parse(input);
    const folder = await taskRoot(handlerDeps);
    if (!folder.ok) return refuse("settings-invalid");
    const root = folder.root;
    // readConnectors, not loadConnectors: that one writes the file when it is missing.
    const connectors = await readConnectors(root, deps.connectorsFs ?? nodeStoreFs);
    if (connectors.status === "unreadable") return refuse("connectors-unreadable");

    const calendars: CalendarRow[] = [];
    const events: CalendarEvent[] = [];
    for (const server of connectors.switchedOn) {
      const connector = sourceIdFor(server);
      if (connector === null) continue;
      // Asked before the file is read: a pull that ends in between shows as still reading, never as an old read.
      const reading = deps.isReading(connector);
      const stored = await deps.readStoredCalendar(root, connector);
      if (stored.status === "unreadable") return refuse("calendar-unreadable");
      const calendar = stored.status === "valid" ? stored.value : null;
      const lastPull = calendar?.lastPull?.status ?? null;
      calendars.push({ connector, label: connectorLabel(server), readAt: calendar?.readAt ?? null, reading, lastPull });
      // A connector found to have no calendar shows none of the events it had before (the orchestrator's ruling, 2026-12-21).
      if (calendar !== null && lastPull !== "no_calendar") events.push(...calendar.events);
    }

    const dateOf = rememberedDates(deps.timeZone);
    const today = dateOf(deps.now());
    const date = addDays(today, offset);
    const range = Array.from({ length: DAY_RANGE.back + DAY_RANGE.ahead + 1 }, (_, i) => addDays(today, i - DAY_RANGE.back));
    const meetings = events.filter((event) => !event.allDay && !event.cancelled);
    const toPrepare = new Set(meetingsToPrepare(events, { today, dateOf }).map(keyOf));
    const ofDay = events.filter((event) => eventOnDay(event, date, dateOf)).sort(inDayOrder);

    // Asked before the tasks and briefs are read: a prep that ends in between shows as still preparing.
    const preparing = new Set(ofDay.filter((event) => deps.isPreparing(meetingRefOf(event))).map(keyOf));
    const tasks = await linkedTasks(root, new Set(ofDay.map(keyOf)), deps, context.paseo);
    if (typeof tasks === "string") return refuse(tasks);
    const rows = await Promise.all(
      ofDay.map(async (event) => {
        const kept = await deps.readStoredBrief(root, meetingRefOf(event));
        const key = keyOf(event);
        return { event, meeting: meetingLinkOf(event, dateOf), toPrepare: toPrepare.has(key), brief: briefStateOf(kept, preparing.has(key)), tasks: tasks.get(key) ?? [] };
      }),
    );
    return {
      ok: true,
      today,
      date,
      calendars,
      readAt: oldestReadAt(calendars),
      reading: calendars.some((row) => row.reading),
      meetingDays: range.filter((one) => meetings.some((event) => eventOnDay(event, one, dateOf))),
      events: rows,
    };
  };
}
