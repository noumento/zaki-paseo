// What follows a calendar pull that succeeded (BT-6c/T-0301: MTG-1; critical path 5): the people research, awaited, then
// one prep for each meeting that is due (due.ts). One loop serves every connector, so however many pulls end at once,
// AT_ONCE preps run at most and none of a meeting twice.
//
// - A pull that ends while the loop runs replaces its connector's events. Preps under way finish; what starts next is
//   chosen again, from the new events.
// - The limit of PREPS_PER_PULL is shared by pulls that overlapped: those that had started when the first of them ended.
// - A Refresh owes each of its meetings a prep. The debt ends only when a prep of the meeting starts, so a later scheduled
//   pull inherits what a Refresh could not get to.
// - All of this is known in memory only. After a restart the next pull starts afresh from the briefs that are kept.
//
// The log gets run ids, counts and fixed words: never a meeting, a person or the words of an error.
import { type CalendarEvent, meetingKey, type MeetingRef, meetingRefOf, meetingsToPrepare } from "../../shared/calendar";
import { sourceIdFor } from "../../shared/connectors";
import type { AgentUsage } from "../../shared/gather";
import type { ZakiSettings } from "../../shared/settings";
import type { AfterPull, CalendarPaseo } from "../calendar/run";
import { loadConnectors } from "../connectors/store";
import type { ReadNoteHandlerDeps } from "../notes-read";
import type { PeopleResearchOutcome, PeopleResearchRunner } from "../people/run";
import { nodeStoreFs } from "../runs-store";
import { readZakiSettings } from "../settings";
import { localDate } from "../today/read";
import { type DueReason, prepReason } from "./due";
import type { PrepOutcome, PrepRunner } from "./run";
import { readStoredBrief, type StoredBrief } from "./store";

/** MTG-1: the most preps one pull leads to. */
export const PREPS_PER_PULL = 8;
/** How many preps run at once (the orchestrator's ruling, 2026-12-21). */
const AT_ONCE = 2;

/** What she has set now: the folder, the settings, and the source ids of the switched-on connectors. */
export interface Current {
  zakiFolder: string;
  settings: ZakiSettings;
  connectors: readonly string[];
}

export interface AfterPullDeps {
  now(): Date;
  /** Her time zone; the computer's when left out. */
  timeZone?: string;
  log(line: string): void;
  /** Read afresh before the research and before each prep; null when it cannot be read, and then nothing starts. */
  readCurrent(): Promise<Current | null>;
  research: PeopleResearchRunner;
  preps: Pick<PrepRunner, "prepare">;
  readBrief(zakiFolder: string, meeting: MeetingRef): Promise<Pick<StoredBrief, "record">>;
}

export interface MeetingPreparer {
  /** The calendar runner's hook. Resolves when nothing is left to do. */
  afterPull: AfterPull;
  /** Starts nothing more; what runs is left to end. */
  stop(): void;
}

/** One connector's latest pull that succeeded. */
interface Pulled {
  runId: string;
  zakiFolder: string;
  events: readonly CalendarEvent[];
  researched: boolean;
  /** Meetings tried since this pull: one try each, whatever came of it. */
  tried: Set<string>;
  owed: Set<string>;
}
interface Due {
  key: string;
  event: CalendarEvent;
  reason: DueReason;
  from: Pulled;
}
interface Choice {
  current: Current;
  toPrepare: number;
  due: Due[];
}

const keyOf = (event: CalendarEvent): string => meetingKey(meetingRefOf(event));
const costOf = (usage: AgentUsage | null): string =>
  usage === null ? "usage not known" : `${usage.inputTokens} input, ${usage.outputTokens} output tokens, ${usage.totalCostUsd} USD`;

export function createMeetingPreparer(deps: AfterPullDeps): MeetingPreparer {
  /** By connector. An entry outlives its round only for what a Refresh is still owed. */
  const pulled = new Map<string, Pulled>();
  /** The connectors whose pulls this round serves. */
  const served = new Set<string>();
  const running = new Map<string, Promise<void>>();
  let budget = { openedAt: Number.NEGATIVE_INFINITY, left: 0 };
  let paseo: CalendarPaseo;
  let round: Promise<void> | null = null;
  /** Set when a pull or a prep ended; cleared when the loop looks. */
  let news = false;
  let wake = () => {};
  let stopped = false;

  const dateOf = (at: Date) => localDate(at, deps.timeZone);
  const say = (line: string) => deps.log("zaki-paseo: meetings: " + line);
  const current = () => deps.readCurrent().catch(() => null);
  const usable = (now: Current) => [...served].flatMap((connector) => {
    const one = pulled.get(connector);
    return one !== undefined && one.zakiFolder === now.zakiFolder && now.connectors.includes(connector) ? [one] : [];
  });

  async function research(): Promise<void> {
    const fresh = [...served].flatMap((connector) => pulled.get(connector) ?? []).filter((one) => !one.researched);
    for (const one of fresh) one.researched = true;
    const now = await current();
    if (now === null || stopped) return;
    const events = usable(now).filter((one) => fresh.includes(one)).flatMap((one) => one.events);
    const meetings = meetingsToPrepare(events, { today: dateOf(deps.now()), dateOf }).filter((event) => Date.parse(event.end) > deps.now().getTime());
    if (meetings.length === 0) return;
    const outcome = await deps.research.run({ zakiFolder: now.zakiFolder, settings: now.settings, meetings }, paseo).catch(() => null);
    say("people research " + researchLine(outcome));
  }

  /** The meetings that may start now, in the order they should: those only refreshed after the rest, each part by start. */
  async function choose(): Promise<Choice | null> {
    const now = await current();
    if (now === null) return null;
    const from = new Map(usable(now).flatMap((one) => one.events.map((event): [string, Pulled] => [keyOf(event), one])));
    const events = meetingsToPrepare(usable(now).flatMap((one) => one.events), { today: dateOf(deps.now()), dateOf });
    const due: Due[] = [];
    for (const event of events) {
      const key = keyOf(event);
      const one = from.get(key);
      if (one === undefined || one.tried.has(key) || running.has(key)) continue;
      const { record } = await deps.readBrief(now.zakiFolder, meetingRefOf(event));
      const reason = prepReason(event, record, { now: deps.now(), dateOf, owed: one.owed.has(key) });
      if (reason !== "ended" && reason !== "current") due.push({ key, event, reason, from: one });
    }
    return { current: now, toPrepare: events.length, due: [...due.filter((one) => one.reason !== "refresh"), ...due.filter((one) => one.reason === "refresh")] };
  }

  function start({ key, event, reason, from }: Due, now: Current, tally: Tally): void {
    const mine = budget;
    mine.left -= 1;
    from.tried.add(key);
    const owed = from.owed.delete(key);
    const prep = deps.preps
      .prepare({ zakiFolder: now.zakiFolder, settings: now.settings, event }, paseo)
      .catch((): PrepOutcome => ({ started: false, reason: "refused", cause: "error", message: "" }))
      .then((outcome) => {
        running.delete(key);
        news = true;
        if (outcome.started) return tally.start(reason);
        // It cost no session, so its place goes to another, and a Refresh still owes it.
        mine.left += 1;
        const latest = pulled.get(event.connector);
        if (owed && latest?.zakiFolder === from.zakiFolder) latest.owed.add(key);
        tally.refuse(outcome.reason === "refused" ? outcome.cause : outcome.reason);
      });
    running.set(key, prep);
  }

  /** Runs until nothing is due and nothing runs. The last look at `news` and the end are one step, so no pull is lost. */
  async function work(): Promise<void> {
    const tally = createTally();
    let last: Choice | null = null;
    try {
      while (!stopped) {
        news = false;
        for (const connector of served) tally.pull(pulled.get(connector)?.runId ?? "");
        if ([...served].some((connector) => pulled.get(connector)?.researched === false)) {
          await research();
          continue;
        }
        if (running.size < AT_ONCE) {
          last = await choose();
          // A pull or a prep ended while the briefs were read, or stop was called: look again.
          if (news || stopped) continue;
          if (last !== null && last.due.length > 0 && budget.left > 0) {
            start(last.due[0], last.current, tally);
            continue;
          }
        }
        if (running.size === 0) {
          say(tally.line(last?.toPrepare ?? null, last?.due.length ?? 0));
          return;
        }
        const pullEnded = new Promise<void>((resolve) => (wake = resolve));
        await Promise.race([pullEnded, ...running.values()]);
      }
    } finally {
      served.clear();
      round = null;
    }
  }

  return {
    async afterPull(finished, from) {
      const { connector, zakiFolder, events, pull } = finished;
      const now = deps.now();
      // One opened later than now, by a clock that was set back since, does not count.
      if (Date.parse(pull.startedAt) > budget.openedAt || budget.openedAt > now.getTime()) budget = { openedAt: now.getTime(), left: PREPS_PER_PULL };
      const before = pulled.get(connector);
      const wanted = meetingsToPrepare(events, { today: dateOf(now), dateOf }).map(keyOf);
      const owed = wanted.filter((key) => pull.startedBy === "refresh" || (before?.zakiFolder === zakiFolder && before.owed.has(key)));
      pulled.set(connector, { runId: pull.runId, zakiFolder, events, researched: false, tried: new Set(), owed: new Set(owed) });
      served.add(connector);
      paseo = from;
      news = true;
      wake();
      round ??= work();
      await round;
    },
    stop() {
      stopped = true;
      wake();
    },
  };
}

/** The counts of one round, for its one log line: T-0304 reads the reasons. */
type Tally = ReturnType<typeof createTally>;
function createTally() {
  const pulls = new Set<string>();
  const started: Record<DueReason, number> = { "no-brief-today": 0, changed: 0, failed: 0, refresh: 0 };
  const refused = new Map<string, number>();
  const sum = (counts: Iterable<number>) => [...counts].reduce((total, count) => total + count, 0);
  return {
    pull: (runId: string) => void pulls.add(runId),
    start: (reason: DueReason) => void (started[reason] += 1),
    refuse: (cause: string) => void refused.set(cause, (refused.get(cause) ?? 0) + 1),
    line(toPrepare: number | null, left: number): string {
      const head = `after pull ${[...pulls].join(", ")}: `;
      const causes = refused.size === 0 ? "" : ` (${[...refused].map(([cause, count]) => `${cause} ${count}`).join(", ")})`;
      return (
        head +
        (toPrepare === null ? "the settings or the tool switches could not be read, " : `${toPrepare} to prepare, `) +
        `${sum(Object.values(started))} started (${started["no-brief-today"]} no brief from today, ${started.changed} changed, ${started.failed} failed, ${started.refresh} refresh), ` +
        `${sum(refused.values())} refused${causes}, ${left} over the limit`
      );
    },
  };
}

function researchLine(outcome: PeopleResearchOutcome | null): string {
  switch (outcome?.outcome) {
    case undefined:
      return "stopped by an error";
    case "skipped":
      return `skipped: ${outcome.reason}`;
    case "refused":
      return "refused";
    case "failed":
      return `${outcome.runId} failed: ${costOf(outcome.usage)}`;
    case "finished":
      return `${outcome.runId} finished: ${outcome.lookedUp} looked up, ${outcome.failed} failed, ${outcome.notes} notes, ${costOf(outcome.usage)}`;
  }
}

/** The preparer's dependencies in the running plugin. The prep runner is the one the day view asks what is being prepared. */
export function createAfterPullDeps(handlerDeps: ReadNoteHandlerDeps, research: PeopleResearchRunner, preps: Pick<PrepRunner, "prepare">): AfterPullDeps {
  return {
    now: () => new Date(),
    log: (line) => console.error(line),
    readCurrent: async () => {
      const read = await readZakiSettings(handlerDeps.settings);
      if (!read.ok) return null;
      const where = await handlerDeps.resolveFolder(read.settings.folder);
      if (!where.ok) return null;
      const view = await loadConnectors(where.folder, read.settings.sources, { fs: nodeStoreFs, now: () => new Date() });
      if (view.status !== "valid") return null;
      return { zakiFolder: where.folder, settings: read.settings, connectors: view.switchedOn.flatMap((server) => sourceIdFor(server) ?? []) };
    },
    research,
    preps,
    readBrief: (zakiFolder, meeting) => readStoredBrief(zakiFolder, meeting),
  };
}
