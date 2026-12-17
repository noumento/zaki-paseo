// BT-5b/T-0122 (TRD Part H: SRC-7, SRC-8, SRC-10, ONB-11): the one rule both background jobs that may call a
// connector (gather and onboarding) apply to a connector tool request. The switches and rulings are the store's
// (state/connectors.json, read afresh by the caller at each decision through loadConnectors). A request is
// approved only when it is a Claude tool request whose full name splits one way into a switched-on connector and
// a short name, the run may use that connector, its ruling for exactly that name is allow, and it is not a
// changing tool. A tool ruled never, a changing tool or another connector's tool in a gather is a soft refusal
// (SRC-10); a tool with no ruling is an ask (SRC-8); every other request is a hard refusal. This guards only
// the requests Claude Code sends; it claims nothing about what Claude Code does without asking.
import { cleanAskDescription, isChangingTool, parseFullToolName } from "../../shared/connectors";
import type { ConnectorsView } from "./store";
import type { PermissionRequest } from "../permission-checks";

/** What one connector tool request is, under SRC-7, SRC-8 and SRC-10. */
export type ConnectorToolClass =
  | { kind: "approve" }
  | { kind: "soft" }
  | { kind: "ask"; tool: string; description: string | null }
  | { kind: "hard" };

/** What a job's judge needs to decide a connector tool: the run's own connector, and the store read afresh. */
export interface ConnectorAccess {
  /** A gather's own server name; null for onboarding, which may use every switched-on connector. */
  own: string | null;
  /** The switches and rulings, read afresh at every decision (SRC-4). Never rejects. */
  load(): Promise<ConnectorsView>;
}

/** SRC-10: the fixed text a session gets with a soft refusal. */
export const TOOL_NOT_ALLOWED_MESSAGE = "Zaki does not allow this tool for this job. Carry on with the tools you have.";
/** SRC-8: the fixed reason a run waiting for his answer ends with; it names no tool. */
export const WAITING_FOR_ANSWER_REASON = "Waiting for your answer on the Zaki screen";
/** The log line's reason for a soft refusal of a tool. Fixed text, never the tool's name. */
export const TOOL_SOFT_REASON = "the session asked for a tool Zaki does not allow for this job, and only that request was refused";
/** The reason a run ends with when a tool's soft refusal comes after the limit (SRC-10). */
export const SOFT_LIMIT_REASON = "The session kept reaching for tools Zaki does not allow for this job, so the run was stopped.";

/** SRC-8: an ask's description, from the request's title and description only, cleaned and cut. */
export function askDescriptionOf(request: PermissionRequest): string | null {
  const parts = [request.title, request.description].filter((part): part is string => typeof part === "string" && part !== "");
  return cleanAskDescription(parts.join(": "));
}

/** SRC-7, SRC-8, SRC-10: classifies one request against the store's view. Pure. */
export function classifyConnectorTool(request: PermissionRequest, view: ConnectorsView, own: string | null): ConnectorToolClass {
  if (request.kind !== "tool" || request.provider !== "claude") return { kind: "hard" };
  const name = parseFullToolName(request.name);
  if (name === null) return { kind: "hard" };
  // An unreadable store switches every connector off (SRC-4): nothing is approved and nothing is asked.
  if (view.status !== "valid" || !view.switchedOn.includes(name.server)) return { kind: "hard" };
  // A gather may use only its own connector; onboarding (own null) every switched-on one.
  if (own !== null && name.server !== own) return { kind: "soft" };
  // Before the ruling, so a changing tool is never approved and never becomes an ask (SRC-6).
  if (isChangingTool(name.tool)) return { kind: "soft" };
  const ruling = view.rulings.find((entry) => entry.tool === request.name);
  if (ruling === undefined) return { kind: "ask", tool: request.name, description: askDescriptionOf(request) };
  return ruling.answer === "allow" ? { kind: "approve" } : { kind: "soft" };
}
