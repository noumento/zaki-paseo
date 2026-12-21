// BT-5b/T-0121 (TRD Part H: SRC-2, SRC-4, SRC-6, SRC-8, SRC-9): the shapes of connector names and tool
// names, the source id worked out from a server name, the changing-word backstop, and the two files the
// plugin keeps under state/: connectors.json (his switches and rulings) and connector-asks.json (the open
// asks). The security boundary is his allow rulings (SRC-7); the changing-word list only adds refusals on
// top of them. Imported by server and client, so this module imports neither Node nor React Native.
import { z } from "zod";
import { SOURCE_ID_PATTERN, WINDOWS_RESERVED_NAMES } from "./gather";

const SERVER_PREFIX = "claude_ai_";
const TOOL_PREFIX = "mcp__";
const TOOL_SEPARATOR = "__";

/** A connector's server name: claude_ai_ then 1 to 60 letters, digits and underscores (Global parameters). */
export const SERVER_NAME_PATTERN = /^claude_ai_[A-Za-z0-9_]{1,60}$/;
export const serverNameSchema = z.string().regex(SERVER_NAME_PATTERN);

/** A connector tool's short name: 1 to 64 letters, digits, underscores and hyphens (Global parameters). */
export const TOOL_SHORT_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const toolShortNameSchema = z.string().regex(TOOL_SHORT_NAME_PATTERN);

/**
 * Splits Claude Code's full form mcp__{server}__{tool} into a server in the server-name shape and a short
 * name in the short-name shape. Both shapes allow underscores, so a name can split more than one way at a
 * double underscore: such a name is refused (null), never guessed (T-0121 Q1).
 */
export function parseFullToolName(name: string): { server: string; tool: string } | null {
  if (!name.startsWith(TOOL_PREFIX)) return null;
  const rest = name.slice(TOOL_PREFIX.length);
  const splits: { server: string; tool: string }[] = [];
  for (let at = rest.indexOf(TOOL_SEPARATOR); at !== -1; at = rest.indexOf(TOOL_SEPARATOR, at + 1)) {
    const server = rest.slice(0, at);
    const tool = rest.slice(at + TOOL_SEPARATOR.length);
    if (SERVER_NAME_PATTERN.test(server) && TOOL_SHORT_NAME_PATTERN.test(tool)) splits.push({ server, tool });
  }
  return splits.length === 1 ? splits[0] : null;
}
export const fullToolNameSchema = z.string().refine((name) => parseFullToolName(name) !== null);

/** The source id of the web research notes (PPL-2). No connector may have it. */
export const WEB_SOURCE = "web";

/**
 * SRC-2: the part after claude_ai_, in lower case, each run of underscores turned into one hyphen. Null
 * unless it passes SOURCE_ID_PATTERN, does not end in a hyphen, and is neither pages (PG-6), web (PPL-2) nor a
 * Windows device name.
 */
export function sourceIdFor(server: string): string | null {
  if (!SERVER_NAME_PATTERN.test(server)) return null;
  const id = server.slice(SERVER_PREFIX.length).toLowerCase().replace(/_+/g, "-");
  if (!SOURCE_ID_PATTERN.test(id) || id.endsWith("-")) return null;
  if (id === "pages" || id === WEB_SOURCE || WINDOWS_RESERVED_NAMES.includes(id.toUpperCase())) return null;
  return id;
}

/**
 * SRC-9's connector label (BT-5b/T-0123, ruling Q6): the server name without claude_ai_, underscores shown as
 * spaces ("claude_ai_Claude_Docs" is "Claude Docs"). The one place this rule lives, for the server's messages
 * and the screen alike.
 */
export function connectorLabel(server: string): string {
  const rest = server.startsWith(SERVER_PREFIX) ? server.slice(SERVER_PREFIX.length) : server;
  return rest.replace(/_/g, " ");
}

/** SRC-2: every server that gives the same source id as another one in the list; all of them are refused. */
export function collidingServers(servers: readonly string[]): Set<string> {
  const byId = new Map<string, Set<string>>();
  for (const server of servers) {
    const id = sourceIdFor(server);
    if (id === null) continue;
    byId.set(id, (byId.get(id) ?? new Set()).add(server));
  }
  return new Set([...byId.values()].filter((names) => names.size > 1).flatMap((names) => [...names]));
}

/**
 * SRC-6: the changing words, the TRD's list then the six added by the Human's ruling of 2026-12-06 on
 * T-0120's results (SRC-6 note). A backstop on top of his allow rulings, never instead of them.
 */
export const CHANGING_WORDS: readonly string[] = [
  "send", "reply", "forward", "draft", "create", "add", "insert", "new", "update", "edit", "modify", "patch",
  "set", "rename", "move", "copy", "duplicate", "delete", "remove", "trash", "archive", "cancel", "accept",
  "decline", "respond", "rsvp", "comment", "post", "publish", "share", "invite", "upload", "write", "save",
  "mark", "label", "assign", "complete", "schedule", "book", "approve", "submit",
  "convert", "link", "restore", "spawn", "stop", "batch",
];

/** A short name's words: split at underscores, hyphens and each change from a lower-case to a capital letter. */
export function toolWords(shortName: string): string[] {
  return shortName
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .split(/[_-]+/)
    .filter((word) => word !== "")
    .map((word) => word.toLowerCase());
}

/** SRC-6: a tool whose short name holds a changing word as a whole word, in any letter case. */
export function isChangingTool(shortName: string): boolean {
  return toolWords(shortName).some((word) => CHANGING_WORDS.includes(word));
}

/** An ask's description: at most this many characters, plain text (Global parameters). */
export const ASK_DESCRIPTION_MAX_CHARS = 300;
/** Control characters (C0, DEL, C1), line and paragraph separators, bidirectional controls. */
const UNSAFE_CHARACTERS = /[\p{Cc}\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const askDescriptionSchema = z
  .string()
  .min(1)
  .max(ASK_DESCRIPTION_MAX_CHARS)
  .refine((text) => text.replace(UNSAFE_CHARACTERS, "") === text);

/** SRC-8: a request's title or description as an ask keeps it: control characters removed, cut to the cap, null when empty. */
export function cleanAskDescription(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  let kept = "";
  for (const character of raw.replace(UNSAFE_CHARACTERS, "")) {
    if (kept.length + character.length > ASK_DESCRIPTION_MAX_CHARS) break;
    kept += character;
  }
  return kept === "" ? null : kept;
}

export const RULING_ANSWERS = ["allow", "never"] as const;
export const rulingSchema = z.strictObject({ tool: fullToolNameSchema, answer: z.enum(RULING_ANSWERS), at: z.iso.datetime() });
export type Ruling = z.infer<typeof rulingSchema>;

export const ASK_JOBS = ["gather", "onboarding", "calendar", "prep"] as const;
export type AskJob = (typeof ASK_JOBS)[number];
/**
 * One question: `job` is the job that raised it first, `alsoJobs` every later one, written only when there is one
 * (BT-6c/T-0307). A plugin from before that ticket refuses a file that holds `alsoJobs`.
 */
export const connectorAskSchema = z
  .strictObject({
    tool: fullToolNameSchema,
    server: serverNameSchema,
    job: z.enum(ASK_JOBS),
    alsoJobs: z.array(z.enum(ASK_JOBS)).min(1).optional(),
    at: z.iso.datetime(),
    description: askDescriptionSchema.nullable(),
  })
  .refine((ask) => !hasDuplicate(askJobs(ask)));
export type ConnectorAsk = z.infer<typeof connectorAskSchema>;

/** SRC-8: every job that raised the question, the first one first. */
export function askJobs(ask: { job: AskJob; alsoJobs?: AskJob[] }): AskJob[] {
  return [ask.job, ...(ask.alsoJobs ?? [])];
}

/**
 * SRC-8: whether an open question holds its connector's gathers, for the scheduler and the screen alike: a gather or
 * an onboarding raised it. One that only a calendar pull or a meeting prep raised does not (BT-6c/T-0295, ruling Q1).
 */
export function holdsGathers(ask: ConnectorAsk): boolean {
  return askJobs(ask).some((job) => job === "gather" || job === "onboarding");
}

const hasDuplicate = (values: readonly string[]) => new Set(values).size !== values.length;
const shortName = (tool: string) => parseFullToolName(tool)?.tool ?? "";

/**
 * SRC-4: state/connectors.json. Any entry that fails a shape refuses the whole file. So does what the
 * plugin never writes: a server twice, two servers giving one source id, a server whose source id is
 * refused, a tool ruled twice, and an allow ruling for a changing tool (T-0121 Q2).
 */
export const connectorsFileSchema = z
  .strictObject({ schema: z.literal(1), switchedOn: z.array(serverNameSchema), rulings: z.array(rulingSchema) })
  .refine((file) => !hasDuplicate(file.switchedOn))
  .refine((file) => file.switchedOn.every((server) => sourceIdFor(server) !== null))
  .refine((file) => collidingServers(file.switchedOn).size === 0)
  .refine((file) => !hasDuplicate(file.rulings.map((r) => r.tool)))
  .refine((file) => file.rulings.every((r) => r.answer !== "allow" || !isChangingTool(shortName(r.tool))));
export type ConnectorsFile = z.infer<typeof connectorsFileSchema>;

/** SRC-8: state/connector-asks.json. One ask per tool, under the tool's own server, never for a changing tool. */
export const connectorAsksFileSchema = z
  .strictObject({ schema: z.literal(1), asks: z.array(connectorAskSchema) })
  .refine((file) => !hasDuplicate(file.asks.map((ask) => ask.tool)))
  .refine((file) => file.asks.every((ask) => parseFullToolName(ask.tool)?.server === ask.server))
  .refine((file) => file.asks.every((ask) => !isChangingTool(shortName(ask.tool))));
export type ConnectorAsksFile = z.infer<typeof connectorAsksFileSchema>;

/**
 * The open asks: those whose tool has no ruling. An ask left behind after its ruling was written (a fault
 * between the two writes, SRC-9) is not open, for the screen, the judges and the scheduler alike.
 */
export function openAsks(asks: readonly ConnectorAsk[], rulings: readonly Ruling[]): ConnectorAsk[] {
  const ruled = new Set(rulings.map((r) => r.tool));
  return asks.filter((ask) => !ruled.has(ask.tool));
}

/** The two files, in the Zaki folder's state/ folder (TRD Part H defined terms). */
export const CONNECTORS_FILE = "connectors.json";
export const ASKS_FILE = "connector-asks.json";

/** SRC-4: the fixed sentence the screen shows when the connectors file cannot be used. */
export const CONNECTORS_UNREADABLE =
  "Zaki cannot read the file where it keeps your tool switches and your answers. Until it is fixed, Zaki reads none of your tools.";
/** The fixed sentence the screen shows when the asks file cannot be used. */
export const ASKS_UNREADABLE =
  "Zaki cannot read the file where it keeps the questions waiting for your answer. Until it is fixed, you cannot answer them.";
