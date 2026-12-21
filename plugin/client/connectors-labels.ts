// BT-5b/T-0125 (SRC-2, SRC-3, SRC-4, SRC-8, SRC-9): what the Zaki screen says about his connectors, and the
// exact request each button sends. Plain functions, so tests reach them. Every request is built here from
// the value it answers (a card from its own ask, a switch from its own server, a change from its own
// ruling), never from a position in a list; the view passes it to the call unchanged. Text a session or an
// outsider wrote never reaches this module's output except as a plain string the view puts in <Text>.
import {
  type ConnectorsFindStartOutput,
  type ConnectorsFindStatusOutput,
  type ConnectorsListOutput,
  type ConnectorsRuleOutput,
  type ConnectorsSwitchOutput,
  FOUND_UNREADABLE,
} from "../shared/connectors-rpc";
import { type AskJob, ASK_JOBS, askJobs, type ConnectorAsk, connectorLabel, holdsGathers, parseFullToolName, sourceIdFor } from "../shared/connectors";
import { gatherSourceInputSchema } from "../shared/gather-rpc";
import { startRefusalLine } from "./failure-lines";
import { ago, type Offset } from "./ui/time";

export type ConnectorsList = ConnectorsListOutput;
export type FindStatus = ConnectorsFindStatusOutput;

export const CONNECTORS_HEADING = "Your connectors";
export const FIND_LABEL = "Find my connectors";
export const FINDING_LABEL = "Finding your connectors...";
export const CARDS_HEADING = "Waiting for your answer";
export const ANSWERS_HEADING = "Your answers";
export const ALLOW_LABEL = "Allow always";
export const NEVER_LABEL = "Don't allow";
/** BT-5c/T-0145 (UI-20): how an answer reads under its tool. */
export const ALLOWED_WORD = "Allowed";
export const NOT_ALLOWED_WORD = "Not allowed";
export const SWITCH_ON_LABEL = "Switch on";
export const SWITCH_OFF_LABEL = "Switch off";
export const CHECKING_LINE = "Checking your tools...";
export const SETTINGS_INVALID_LINE = "The Zaki settings could not be read, so your tools are not shown.";
export const FIND_NONE_LINE = "Press Find my connectors to list the connectors your Claude account offers.";

// BT-5d/T-0169 (UI-2): the kinds-of-page job by what it does on screen.
const JOB_DOING: Record<Exclude<AskJob, "gather">, string> = { onboarding: "suggesting kinds of page", calendar: "reading your calendar", prep: "preparing a meeting" };

export interface RuleRequest {
  tool: string;
  answer: "allow" | "never";
}
export interface SwitchRequest {
  server: string;
  on: boolean;
}

/** A connector as he reads it: the server name without claude_ai_, underscores shown as spaces (SRC-9); the
 * one label the server's run reasons use too (shared connectorLabel, BT-5b/T-0123). */
export function displayName(server: string): string {
  return connectorLabel(server);
}

/** A connector tool's short name, the part after its server (SRC-9). */
export function toolShortName(tool: string): string {
  return parseFullToolName(tool)?.tool ?? tool;
}

/** "A", "A and B", "A, B and C". */
export function names(items: readonly string[]): string {
  return items.length < 2 ? items.join("") : items.slice(0, -1).join(", ") + " and " + items[items.length - 1];
}

/** What Zaki was doing when it met the tool, naming every job in ASK_JOBS order; a gather alone needs no words (T-0307). */
function askingWords(ask: ConnectorAsk): string {
  const jobs = ASK_JOBS.filter((job) => askJobs(ask).includes(job));
  if (jobs.length === 1 && jobs[0] === "gather") return "Zaki";
  return "Zaki, while " + names(jobs.map((job) => (job === "gather" ? "reading " + displayName(ask.server) : JOB_DOING[job]))) + ",";
}

/** SRC-9: "{Zaki and what it was doing} wants to use {Connector}'s {tool}". */
export function cardSentence(ask: ConnectorAsk): string {
  return askingWords(ask) + " wants to use " + displayName(ask.server) + "'s " + toolShortName(ask.tool);
}

export interface AskCard {
  /** The ask's own full tool name. */
  key: string;
  sentence: string;
  allow: RuleRequest;
  never: RuleRequest;
}

/** The connectors part of a list answer, only when that file was readable. */
function readableConnectors(list: ConnectorsList | null) {
  return list !== null && list.ok && list.connectors.status === "valid" ? list.connectors : null;
}
/** The open asks, only when the asks file was readable (the server sends none otherwise). */
function readableAsks(list: ConnectorsList | null) {
  return list !== null && list.ok && list.asks.status === "valid" ? list.asks : null;
}

/**
 * SRC-9: one card per open ask the server listed; none while the asks file cannot be read. A card shows
 * the tool's name only (the Human's SRC-9 ruling of 2026-12-06), so an ask's description is never shown.
 */
export function askCards(list: ConnectorsList | null): AskCard[] {
  const asks = readableAsks(list);
  if (asks === null) return [];
  return asks.open.map((ask) => ({
    key: ask.tool,
    sentence: cardSentence(ask),
    allow: { tool: ask.tool, answer: "allow" },
    never: { tool: ask.tool, answer: "never" },
  }));
}

/** The lines above the switches: loading, the settings refusal, and each file's fixed sentence. */
export function connectorsLines(list: ConnectorsList | null): string[] {
  if (list === null) return [CHECKING_LINE];
  if (!list.ok) return [SETTINGS_INVALID_LINE];
  const lines: string[] = [];
  if (list.connectors.message !== null) lines.push(list.connectors.message);
  if (list.asks.message !== null) lines.push(list.asks.message);
  return lines;
}

export interface ConnectorRow {
  key: string;
  line: string;
  /** Null when the row offers no switch (a found connector Zaki cannot use). */
  request: SwitchRequest | null;
  label: string | null;
}

function switchRow(server: string, on: boolean, note: string): ConnectorRow {
  return {
    key: server,
    line: displayName(server) + (on ? ": on" : ": off") + note,
    request: { server, on: !on },
    label: on ? SWITCH_OFF_LABEL : SWITCH_ON_LABEL,
  };
}

/** SRC-3: the found connectors, then any switched-on one the find did not list; none while the connectors file cannot be read. */
export function connectorRows(list: ConnectorsList | null, find: FindStatus | null): ConnectorRow[] {
  const connectors = readableConnectors(list);
  if (connectors === null) return [];
  const on = connectors.switchedOn;
  const kept = find !== null && find.ok && find.found.status === "valid" ? find.found.servers : null;
  const rows: ConnectorRow[] = (kept ?? []).map((entry) =>
    entry.refused !== null
      ? { key: entry.server, line: displayName(entry.server) + ": " + entry.refused.message, request: null, label: null }
      : switchRow(entry.server, on.includes(entry.server), ""),
  );
  const listed = new Set((kept ?? []).map((entry) => entry.server));
  // Without a kept list, nothing says whether a find listed it, so neither sentence is said.
  const note = kept === null ? "" : ". The last find did not list it, so its gathers may fail.";
  for (const server of on) if (!listed.has(server)) rows.push(switchRow(server, true, note));
  return rows;
}

export interface RulingRow {
  key: string;
  line: string;
  /** Null while the asks file cannot be read: the server refuses every answer then. */
  request: RuleRequest | null;
  label: string | null;
}
export interface RulingGroup {
  key: string;
  name: string;
  rows: RulingRow[];
}

/** SRC-9: every ruling under its connector, each with the request that turns it the other way. */
export function rulingGroups(list: ConnectorsList | null): RulingGroup[] {
  const connectors = readableConnectors(list);
  if (connectors === null) return [];
  const answerable = readableAsks(list) !== null;
  const groups = new Map<string, RulingGroup>();
  for (const ruling of connectors.rulings) {
    const server = parseFullToolName(ruling.tool)?.server ?? ruling.tool;
    const group = groups.get(server) ?? { key: server, name: displayName(server), rows: [] };
    groups.set(server, group);
    const other = ruling.answer === "allow" ? "never" : "allow";
    group.rows.push({
      key: ruling.tool,
      line: toolShortName(ruling.tool) + ": " + (ruling.answer === "allow" ? ALLOWED_WORD : NOT_ALLOWED_WORD),
      request: answerable ? { tool: ruling.tool, answer: other } : null,
      label: answerable ? "Change to " + (other === "allow" ? ALLOW_LABEL : NEVER_LABEL) : null,
    });
  }
  return [...groups.values()];
}

/** SRC-8: the sentence on a panel whose connector has an open ask that holds its gathers; null otherwise. */
export function waitingLine(server: string, list: ConnectorsList | null): string | null {
  const asks = readableAsks(list);
  if (asks === null || !asks.open.some((ask) => ask.server === server && holdsGathers(ask))) return null;
  return "Waiting for your answer above. Until you answer, Zaki won't read " + displayName(server) + " on its schedule. Read now still works.";
}

export type GatherPanel =
  | { kind: "panel"; key: string; source: (typeof gatherSourceInputSchema)["_output"]["source"]; name: string; waiting: string | null }
  | { kind: "refused"; key: string; line: string };

/**
 * The source panels: one per switched-on connector, in the file's order; none while the file cannot be
 * read. Each source id goes through the gather call's own input schema: that types the source as the
 * contract's input without a cast, and a source id the contract refuses gets a sentence instead of a
 * panel, so the screen never sends what the call would refuse, and refuses again if the contract narrows.
 * The connectors-file reader refuses every server whose source id fails the source-id rule, so no
 * connector the server lists reaches the sentence today.
 */
export function gatherPanels(list: ConnectorsList | null): GatherPanel[] {
  const connectors = readableConnectors(list);
  if (connectors === null) return [];
  return connectors.switchedOn.map((server): GatherPanel => {
    const name = displayName(server);
    const parsed = gatherSourceInputSchema.safeParse({ source: sourceIdFor(server) });
    if (!parsed.success) return { kind: "refused", key: server, line: "Zaki cannot read " + name + " yet." };
    return { kind: "panel", key: server, source: parsed.data.source, name, waiting: waitingLine(server, list) };
  });
}

/** Source id to display name, for the schedule lines. */
export function sourceNames(list: ConnectorsList | null): Record<string, string> {
  const connectors = readableConnectors(list);
  const names: Record<string, string> = {};
  for (const server of connectors?.switchedOn ?? []) {
    const id = sourceIdFor(server);
    if (id !== null) names[id] = displayName(server);
  }
  return names;
}

export interface FindButton {
  label: string;
  disabled: boolean;
}

export function findButton(find: FindStatus | null, pending: boolean): FindButton {
  const running = find !== null && find.ok && find.running;
  return running || pending ? { label: FINDING_LABEL, disabled: true } : { label: FIND_LABEL, disabled: false };
}

/** What the screen says about the list of found connectors and the latest find. */
export function findLines(find: FindStatus | null, now: Date, offset: Offset): string[] {
  if (find === null) return [CHECKING_LINE];
  if (!find.ok) return [SETTINGS_INVALID_LINE];
  const lines: string[] = [];
  const kept = find.found;
  if (kept.status === "none") lines.push(FIND_NONE_LINE);
  else if (kept.status === "unreadable") lines.push(kept.message ?? FOUND_UNREADABLE);
  else if (kept.foundAt !== null) lines.push("Zaki last found your connectors " + ago(kept.foundAt, now, offset) + ".");
  const last = find.last;
  if (last !== null && last.status === "failed") lines.push("The last find failed: " + last.reason);
  if (last !== null && last.status === "timed_out") lines.push("The last find took too long: " + last.reason);
  return lines;
}

export function findStartLine(result: ConnectorsFindStartOutput): string | null {
  // T-0168 rt1 B1: a refusal carrying the server's own reason is said in fixed plain words.
  return result.ok ? null : startRefusalLine(result.message);
}

export function switchResultLine(result: ConnectorsSwitchOutput): string | null {
  if (result.ok) return null;
  return "message" in result ? result.message : SETTINGS_INVALID_LINE;
}

export function ruleResultLine(result: ConnectorsRuleOutput): string | null {
  if (result.ok) return null;
  return "message" in result ? result.message : SETTINGS_INVALID_LINE;
}
