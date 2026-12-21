// Which permission requests one calendar pull may have approved (BT-6c/T-0295: CAL-1, SRC-6, SRC-7, SRC-8, SRC-10):
// - a Write, an Edit or a Read of exactly the pull's own events file, directly in its work folder by real path (isOwnFile);
// - a connector tool the shared rule approves (connectors/judge.ts): on this pull's own connector, ruled Allow, not a
//   changing tool. A tool with no ruling is an ask and ends the run.
// A connector tool she did not allow, and a Read, Glob or Grep of anything else, is refused alone and the session carries on,
// at most SOFT_REFUSALS times in one run; every other request ends the run. Reasons are fixed text, a tool name in
// SHOWN_NAME's shape or a system code, so no text a session chose reaches the log. This judges only the requests Claude
// Code sends; a tool she allowed that changes something under a harmless name would run.
import { classifyConnectorTool, SOFT_LIMIT_REASON, TOOL_NOT_ALLOWED_MESSAGE, TOOL_SOFT_REASON, WAITING_FOR_ANSWER_REASON, type ConnectorAccess } from "../connectors/judge";
import { errorCode } from "../gather/notes";
import { isOwnFile, nodeWriteCheckFs, SHOWN_NAME, type OwnFolder, type PermissionRequest, type PermissionResponse, type PermissionVerdict, type WriteCheckFs } from "../permission-checks";

/** The pull's work folder and the name of the one file it may write there. */
export interface CalendarScope extends OwnFolder {
  eventsFile: string;
}

export interface CalendarJudge {
  /** Judges one request. Never rejects: a check that cannot run refuses. */
  judge(request: PermissionRequest): Promise<PermissionVerdict>;
  /** How many connector tool requests were approved, so an empty calendar nobody read is told from one that is empty. */
  approvedTools(): number;
}

/** SRC-10: how many requests one run may have refused alone before the next ends it. */
const SOFT_REFUSALS = 3;
const STOPPED = "; the run was stopped";

export const CALENDAR_FILE_REFUSED = "the session asked to change a file that is not its own events file, which a calendar pull is never allowed" + STOPPED;
export const CALENDAR_READ_SOFT = "the session asked to read or search outside its own events file, and only that request was refused";
export const CALENDAR_READ_LIMIT = `the session asked again to read or search outside its own events file after Zaki had refused ${SOFT_REFUSALS} of its requests${STOPPED}`;
export const CALENDAR_READ_MESSAGE = "Zaki refused that request: this job may read only its own events file. Carry on with your instructions and the connector's tools.";

const refuse = (reason: string): PermissionVerdict => ({ allow: false, reason });

export function calendarJudge(access: ConnectorAccess, scope: CalendarScope, fs: WriteCheckFs = nodeWriteCheckFs): CalendarJudge {
  let approved = 0;
  let refused = 0;

  const soft = (reason: string, retry: string, limit: string): PermissionVerdict => {
    refused += 1;
    return refused > SOFT_REFUSALS ? refuse(limit) : { allow: false, reason, retry };
  };

  async function decide(request: PermissionRequest): Promise<PermissionVerdict> {
    if (request.kind !== "tool") return refuse("the session made a request that is not for a tool, which a calendar pull never approves" + STOPPED);
    if (request.provider === "claude") {
      const reads = request.name === "Read";
      if (reads || request.name === "Write" || request.name === "Edit") {
        if (await isOwnFile(request.input?.file_path, scope.eventsFile, scope, fs)) return { allow: true };
        return reads ? soft(CALENDAR_READ_SOFT, CALENDAR_READ_MESSAGE, CALENDAR_READ_LIMIT) : refuse(CALENDAR_FILE_REFUSED);
      }
      if (request.name === "Glob" || request.name === "Grep") return soft(CALENDAR_READ_SOFT, CALENDAR_READ_MESSAGE, CALENDAR_READ_LIMIT);
    }
    const tool = classifyConnectorTool(request, await access.load(), access.own);
    if (tool.kind === "approve") {
      approved += 1;
      return { allow: true };
    }
    if (tool.kind === "soft") return soft(TOOL_SOFT_REASON, TOOL_NOT_ALLOWED_MESSAGE, SOFT_LIMIT_REASON);
    if (tool.kind === "ask") return { allow: false, reason: WAITING_FOR_ANSWER_REASON, ask: { tool: tool.tool, description: tool.description } };
    const shown = SHOWN_NAME.test(request.name) ? request.name : "a tool whose name Zaki does not show";
    return refuse(`the session asked to use ${shown}, which a calendar pull is never allowed${STOPPED}`);
  }

  return {
    judge: (request) => decide(request).catch((error) => refuse(`a request could not be checked (${errorCode(error)})${STOPPED}`)),
    approvedTools: () => approved,
  };
}

/** A refusal that also stops the session's turn. */
export function calendarDenyResponse(): PermissionResponse {
  return { behavior: "deny", message: "Zaki's calendar pull may use only the connector tools you allowed and write its one events file.", interrupt: true };
}
