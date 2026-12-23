// BT-5c/T-0130 (UI-3, UI-4, UI-13): the one read behind Today and the Zaki sidebar row's pill. It reads the
// task files (the tasks.list reader), the open tool asks (the connectors.list answer, so Today shows exactly the
// asks the status page shows) and Paseo's session list (every page), and decides every set and every count
// here. It never creates, steers, approves or answers a session.
//
// A task session is a listed session whose "zaki-task" metadata names an in-progress task, and which that task
// file names as its session; both must agree. The shapes of a waiting, a questioning and a finished session are
// read from Paseo's own types (AgentPermissionRequestKind, AgentLifecycleStatus) and are not yet measured
// against a real list (T-0128).
//
// The counts are tallied from the per-task states, apart from the rows; before answering, the two are
// reconciled, and any disagreement is one refusal rather than a wrong number on the screen.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { type ConnectorAsk, connectorLabel, parseFullToolName, sourceIdFor } from "../../shared/connectors";
import { type ComeBack, comeBackOf, isTaskId, type Task } from "../../shared/tasks";
import { TODAY_REFUSALS, type TodayBack, type TodayReadOutput, type TodayRead, type TodayRefusalReason, type TodaySessionRow, type TodayState, type TodayTodoRow, todayReadRpc } from "../../shared/today-rpc";
import { createConnectorHandlers } from "../connectors/rpc";
import { type ConnectorsStoreDeps, nodeConnectorsDeps } from "../connectors/store";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { handedDrafts, TASK_METADATA_KEY } from "../tasks/start";
import { listTasks, nodeTaskStoreDeps, type TaskStoreDeps, taskRoot } from "../tasks/store";

type Paseo = PluginHandlerContext["paseo"];
/** The slice of the handler context's `paseo` this read uses. */
export type TodayAgents = { agents: Pick<Paseo["agents"], "list"> };
export type ListedAgent = Awaited<ReturnType<Paseo["agents"]["list"]>>["entries"][number]["agent"];

/** Sessions asked for per page of Paseo's list, and the most pages read before the read refuses. */
export const SESSION_PAGE_LIMIT = 200;
export const SESSION_PAGE_CAP = 10;

/** His local date, YYYY-MM-DD, in `timeZone` (the daemon's own zone when unset). */
export function localDate(now: Date, timeZone?: string): string {
  // en-CA writes dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** UI-3: a to-do task due today or earlier. Dates are fixed-width ISO text, so code-unit order is date order. */
export function isDueBy(task: Task, today: string): boolean {
  return task.status === "todo" && task.due !== null && task.due.date <= today;
}

/** UI-3: a session holding a question or a permission request (a question is a request of kind "question"). */
export function holdsRequest(agent: ListedAgent): boolean {
  return agent.pendingPermissions.length > 0 || agent.attentionReason === "permission";
}

/** UI-3: a session still working on its turn. Idle, error and closed have stopped. */
export function isWorking(agent: ListedAgent): boolean {
  return agent.status === "running" || agent.status === "initializing";
}

/** A done task whose last change fell on his local `today`. */
export function isDoneOn(task: Task, today: string, timeZone?: string): boolean {
  return task.status === "done" && localDate(new Date(task.updated), timeZone) === today;
}

export interface TodayInputs {
  tasks: readonly Task[];
  agents: readonly ListedAgent[];
  /** The open asks, as connectors.list answers them. */
  asks: readonly ConnectorAsk[];
  asksStatus: TodayRead["asks"];
  /** The switched-on connectors' server names, for source labels. */
  switchedOn: readonly string[];
  today: string;
  timeZone?: string;
}
export type Classified = { read: TodayRead; states: ReadonlyMap<string, TodayState | null> };

/** The listed session the task names, only when that session names the task back (the two-way bind). */
export function boundAgent(task: Task, sessions: ReadonlyMap<string, ListedAgent>): ListedAgent | undefined {
  const agent = task.session === null ? undefined : sessions.get(task.session);
  return agent !== undefined && agent.metadata?.[TASK_METADATA_KEY] === task.id ? agent : undefined;
}

/**
 * UI-33 (BT-6d/T-0313): whether a suggestion or a to-do task is coming back or back, by comeBackOf (TSK-19) on the
 * read's own today. The key counts on no other status: the status decides those (the orchestrator's ruling R3).
 */
function comeBackOn(task: Task, today: string): ComeBack {
  return task.status === "triage" || task.status === "todo" ? comeBackOf(task, today) : null;
}

/**
 * A task's state: the bound listed session decides an in-progress task; a to-do task is Ready for you when its drafts
 * key passes Start's own check (TRU-4, BT-5i/T-0263), even when it is due or back (the orchestrator's rulings,
 * 2026-12-15 and R2 of T-0313), Needs you when due or back (UI-33), and in no section while it is coming back.
 */
function stateOf(task: Task, sessions: ReadonlyMap<string, ListedAgent>, today: string): TodayState | null {
  if (task.status === "todo") {
    const comeBack = comeBackOn(task, today);
    if (comeBack?.state === "coming_back") return null;
    return handedDrafts(task) !== null ? "ready-for-you" : comeBack?.state === "back" || isDueBy(task, today) ? "needs-you" : null;
  }
  if (task.session === null) return null;
  const agent = boundAgent(task, sessions);
  // Not listed (archived, or gone from Paseo), or listed under another task: its chat has stopped.
  if (agent === undefined) return "ready-to-review";
  if (holdsRequest(agent)) return "needs-you";
  return isWorking(agent) ? "zaki-on-it" : "ready-to-review";
}

/**
 * UI-33: a back row's reason with its watch. comeBackOf answers no_reply only with a watch and reminder only
 * without one, so the last line is not reached; it is here so the type says so.
 */
function backOf(reason: "reply" | "no_reply" | "reminder", watch: string | null): TodayBack | undefined {
  if (reason === "reply") return { reason, watch };
  if (reason === "no_reply" && watch !== null) return { reason, watch };
  if (reason === "reminder" && watch === null) return { reason, watch };
  return undefined;
}

function sourceLabel(task: Task, switchedOn: readonly string[]): string {
  // The note is sources/{source id}/{run id}/{file}; the schema holds that shape. A task with no source has a meeting (TSK-16).
  const sourceId = task.sources.at(0)?.note.split("/")[1] ?? task.meeting?.connector ?? "";
  const server = switchedOn.find((name) => sourceIdFor(name) === sourceId);
  return server === undefined ? sourceId : connectorLabel(server);
}

function taskRow(task: Task, switchedOn: readonly string[]): Omit<TodayTodoRow, "kind"> {
  return {
    taskId: task.id,
    title: task.title,
    why: task.brief === "" ? null : task.brief.split("\n")[0],
    source: sourceLabel(task, switchedOn),
    created: task.created,
    // UI-27 (BT-6b/T-0290): the asked date only when the task has one.
    ...(task.asked === undefined ? {} : { asked: task.asked }),
    due: task.due === null ? null : task.due.date,
  };
}

/** UI-4 (T-0155): the suggestions' first-source labels, each once, most suggestions first, then A to Z. */
function suggestionSources(triage: readonly Task[], switchedOn: readonly string[]): string[] {
  const tallies = new Map<string, number>();
  for (const task of triage) {
    const label = sourceLabel(task, switchedOn);
    tallies.set(label, (tallies.get(label) ?? 0) + 1);
  }
  return [...tallies].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "en")).map(([label]) => label);
}

/** UI-3: every set, every count and every chip state, from the three inputs. Pure. */
export function classifyToday(inputs: TodayInputs): Classified {
  const sessions = new Map<string, ListedAgent>();
  for (const agent of inputs.agents) {
    const taskId = agent.metadata?.[TASK_METADATA_KEY];
    if (typeof taskId === "string" && isTaskId(taskId)) sessions.set(agent.id, agent);
  }
  const states = new Map<string, TodayState | null>();
  for (const task of inputs.tasks) {
    if (task.status === "todo" || task.status === "in_progress") states.set(task.id, stateOf(task, sessions, inputs.today));
  }

  const needsYou: TodayRead["needsYou"]["rows"] = [];
  const zakiOnIt: TodaySessionRow[] = [];
  const readyToReview: TodayRead["readyToReview"]["rows"] = [];
  for (const task of inputs.tasks) {
    const state = states.get(task.id);
    if (state === undefined || state === null) continue;
    const row = taskRow(task, inputs.switchedOn);
    if (task.status === "todo") {
      // UI-33: a back task's row says why it is back; a row of any other task has no back field.
      const comeBack = comeBackOn(task, inputs.today);
      const back = comeBack?.state === "back" ? backOf(comeBack.reason, task.come_back?.watch ?? null) : undefined;
      (state === "ready-for-you" ? readyToReview : needsYou).push({ kind: "todo", ...row, ...(back === undefined ? {} : { back }) });
      continue;
    }
    // The chat to open: only a session bound both ways; otherwise none, so Open chat never lands in another chat.
    const sessionRow: TodaySessionRow = { kind: "session", ...row, agentId: boundAgent(task, sessions)?.id ?? null };
    if (state === "needs-you") needsYou.push(sessionRow);
    else if (state === "zaki-on-it") zakiOnIt.push(sessionRow);
    else readyToReview.push(sessionRow);
  }
  for (const ask of inputs.asks) {
    needsYou.push({ kind: "ask", ask, connector: connectorLabel(ask.server), tool: parseFullToolName(ask.tool)?.tool ?? ask.tool });
  }

  // The counts, tallied from the states and the asks, never from the rows.
  const tally = (wanted: TodayState) => [...states.values()].filter((state) => state === wanted).length;
  // UI-33: a suggestion still coming back is out of the suggestions; the coming-back list holds it and every to-do task coming back.
  const comingBack = inputs.tasks.filter((task) => comeBackOn(task, inputs.today)?.state === "coming_back").map((task) => task.id);
  const triage = inputs.tasks.filter((task) => task.status === "triage" && !comingBack.includes(task.id));
  const suggestions = triage.map((task) => task.id);
  const doneToday = inputs.tasks.filter((task) => isDoneOn(task, inputs.today, inputs.timeZone)).map((task) => task.id);
  const read: TodayRead = {
    ok: true,
    today: inputs.today,
    needsYou: { count: tally("needs-you") + inputs.asks.length, rows: needsYou },
    zakiOnIt: { count: tally("zaki-on-it"), rows: zakiOnIt },
    readyToReview: { count: tally("ready-to-review") + tally("ready-for-you"), rows: readyToReview },
    suggestions: { count: triage.length, ids: suggestions, sources: suggestionSources(triage, inputs.switchedOn) },
    doneToday: { count: inputs.tasks.filter((task) => isDoneOn(task, inputs.today, inputs.timeZone)).length, ids: doneToday },
    comingBack: { count: inputs.tasks.filter((task) => comeBackOn(task, inputs.today)?.state === "coming_back").length, ids: comingBack },
    asks: inputs.asksStatus,
    taskStates: [...states].map(([id, state]) => ({ id, state })),
  };
  return { read, states };
}

/** The section each state's row sits in; Ready for you shares Ready to review (TRU-4). */
const STATE_SECTIONS: Readonly<Record<TodayState, "needsYou" | "zakiOnIt" | "readyToReview">> = {
  "needs-you": "needsYou",
  "zaki-on-it": "zakiOnIt",
  "ready-to-review": "readyToReview",
  "ready-for-you": "readyToReview",
};

/**
 * UI-3: whether every count equals its list, every task row sits in the section its state names, no task is
 * in two rows, and the chip states sent are the states the rows were placed by. UI-33: a task coming back is
 * listed once and is in no section and not a suggestion.
 */
export function reconciles(read: TodayRead, states: ReadonlyMap<string, TodayState | null>): boolean {
  if (read.suggestions.count !== read.suggestions.ids.length || read.doneToday.count !== read.doneToday.ids.length) return false;
  if (read.comingBack.count !== read.comingBack.ids.length) return false;
  const comingBack = new Set(read.comingBack.ids);
  if (comingBack.size !== read.comingBack.ids.length || read.suggestions.ids.some((id) => comingBack.has(id))) return false;
  const seen = new Set<string>();
  for (const key of ["needsYou", "zakiOnIt", "readyToReview"] as const) {
    const section = read[key];
    if (section.count !== section.rows.length) return false;
    for (const row of section.rows) {
      if (row.kind === "ask") continue;
      const state = states.get(row.taskId);
      if (seen.has(row.taskId) || comingBack.has(row.taskId) || state === undefined || state === null || STATE_SECTIONS[state] !== key) return false;
      // A Ready for you task is in To do, so its row is a todo row; a finished chat's is a session row.
      if (key === "readyToReview" && (row.kind === "todo") !== (state === "ready-for-you")) return false;
      seen.add(row.taskId);
    }
  }
  // Every task with a state has a row; each chip entry's state equals the map's.
  const placed = [...states.values()].filter((state) => state !== null).length;
  if (placed !== seen.size || read.taskStates.length !== states.size) return false;
  return read.taskStates.every((entry) => states.has(entry.id) && states.get(entry.id) === entry.state);
}

/** Every page of Paseo's session list, or null when a page fails or the list runs past the page cap. */
export async function listAllSessions(paseo: TodayAgents): Promise<ListedAgent[] | null> {
  const agents: ListedAgent[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < SESSION_PAGE_CAP; page += 1) {
    let listed: Awaited<ReturnType<TodayAgents["agents"]["list"]>>;
    try {
      listed = await paseo.agents.list({ page: cursor === undefined ? { limit: SESSION_PAGE_LIMIT } : { limit: SESSION_PAGE_LIMIT, cursor } });
    } catch {
      return null;
    }
    agents.push(...listed.entries.map((entry) => entry.agent));
    if (!listed.pageInfo.hasMore) return agents;
    // More pages with no way to ask for the next: the list cannot be read whole.
    if (listed.pageInfo.nextCursor === null) return null;
    cursor = listed.pageInfo.nextCursor;
  }
  return null;
}

export interface TodayDeps {
  now: () => Date;
  /** His time zone; unset is the daemon's own, which on his machine is his. */
  timeZone?: string;
  tasks?: TaskStoreDeps;
  connectors?: ConnectorsStoreDeps;
  /** The classifier; tests replace it to hand the guard an answer that does not reconcile. */
  classify?: typeof classifyToday;
}
export const nodeTodayDeps: TodayDeps = { now: () => new Date() };

const refuse = (reason: TodayRefusalReason): TodayReadOutput => ({ ok: false, reason, message: TODAY_REFUSALS[reason] }) as TodayReadOutput;

/** The today.read handler. Its input is parsed here whatever the caller's type says. */
export function createTodayHandler(handlerDeps: ReadNoteHandlerDeps, deps: TodayDeps = nodeTodayDeps) {
  const connectorCalls = createConnectorHandlers(handlerDeps, deps.connectors ?? nodeConnectorsDeps);
  return async (input: unknown, context: { paseo: TodayAgents }): Promise<TodayReadOutput> => {
    todayReadRpc.input.parse(input);
    const root = await taskRoot(handlerDeps);
    if (!root.ok) return refuse("settings-invalid");
    const listed = await listTasks(root.root, deps.tasks ?? nodeTaskStoreDeps);
    if (!listed.ok) return refuse("tasks-unreadable");
    const connectors = await connectorCalls.list({});
    if (!connectors.ok) return refuse("settings-invalid");
    const agents = await listAllSessions(context.paseo);
    if (agents === null) return refuse("sessions-unavailable");
    // connectors.list answers no open ask when either file cannot be read; say which one.
    const unreadable = connectors.connectors.message ?? connectors.asks.message;
    const { read, states } = (deps.classify ?? classifyToday)({
      tasks: listed.tasks,
      agents,
      asks: connectors.asks.open,
      asksStatus: unreadable === null ? { status: "valid", message: null } : { status: "unreadable", message: unreadable },
      switchedOn: connectors.connectors.switchedOn,
      today: localDate(deps.now(), deps.timeZone),
      timeZone: deps.timeZone,
    });
    return reconciles(read, states) ? read : refuse("inconsistent");
  };
}
