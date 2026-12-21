// Which permission requests a people-research session may have approved (BT-6c/T-0298: PPL-2; critical paths 2, 4 and
// 5): a plain web search, and a Write of its one result file, checked as the connector find's is. A search that is
// badly worded, in another mode or over the allowance is refused alone: nothing was sent, and the session can still
// write down what it has. So is a Read of its own result file: sessions check what they wrote, and ending the run there
// would throw away finished work. Everything else ends the run, any other Read included. Every reason is a fixed
// sentence, so no text the session chose reaches a record, the log or the screen.
import { judgeFindPermission } from "../connectors/find-permission";
import { nodeWriteCheckFs, type PermissionRequest, type PermissionResponse, type PermissionVerdict, type WriteCheckFs } from "../permission-checks";
import { isHost } from "./select";

export const SEARCHES_PER_PERSON = 3;
const QUERY_MAX = 200;
const SITES_MAX = 10;

export interface ResearchScope {
  /** The run folder, as the plugin named it and by the real path read when it was made. */
  runFolder: string;
  realRunFolder: string;
  /** How many people the session was asked about. */
  people: number;
}

const REFUSE: PermissionVerdict = {
  allow: false,
  reason: "the session asked for something other than a web search or writing its one result file, which people research never allows; the run was stopped",
};
const QUERY_REFUSED: PermissionVerdict = {
  allow: false,
  reason: "a web search was not one plain line of at most 200 characters",
  retry: "Zaki allows a search of one line, at most 200 characters, with no @ and no slash in it. Search again with only the person's name, the email domain and public words.",
};
const MODE_REFUSED: PermissionVerdict = {
  allow: false,
  reason: "a web search asked for a mode other than standard",
  retry: "Zaki allows only the standard search mode. Search again with mode standard.",
};
const READ_REFUSED: PermissionVerdict = {
  allow: false,
  reason: "the session asked to read back its result file",
  retry: "Zaki allows no reading. If the result file is written, finish now; if it is not, finish your searches first, then write it.",
};
const SPENT: PermissionVerdict = {
  allow: false,
  reason: "the session had used all its web searches",
  retry: "You have used every web search this run allows. Write the result file now with what you have.",
};

const SEARCH_KEYS: readonly string[] = ["query", "allowed_domains", "blocked_domains", "mode"];
const UNKNOWN_KEYS_MAX = 2;
/**
 * A key a later Claude Code may add to its search. It must not stop every run, and it must not carry text out: its name
 * and its value are both the session's words, so both are bounded. What still fits is less than a query may hold.
 */
function isHarmlessOption([key, value]: [string, unknown]): boolean {
  if (!/^[A-Za-z_]{1,30}$/.test(key)) return false;
  if (typeof value === "number") return Number.isInteger(value) && Math.abs(value) < 1_000_000;
  return typeof value === "boolean" || (typeof value === "string" && /^[a-z]{1,20}$/.test(value));
}
const isSiteList = (value: unknown) => value === undefined || (Array.isArray(value) && value.length <= SITES_MAX && value.every((site) => typeof site === "string" && isHost(site)));
/** Any control, hidden or line-ending character. */
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}]/u;

/** One run's judge: it counts the searches it allowed. Never rejects: a check that cannot run refuses. */
export function createResearchJudge(scope: ResearchScope, fs: WriteCheckFs = nodeWriteCheckFs): (request: PermissionRequest) => Promise<PermissionVerdict> {
  let left = scope.people * SEARCHES_PER_PERSON;
  return async (request) => {
    if (request.kind !== "tool" || request.provider !== "claude") return REFUSE;
    if (request.name === "Write") return (await judgeFindPermission(request, scope, fs)).allow ? { allow: true } : REFUSE;
    if (request.name === "Read") return (await judgeFindPermission(request, scope, fs)).allow ? READ_REFUSED : REFUSE;
    if (request.name !== "WebSearch") return REFUSE;
    const input: Record<string, unknown> = request.input ?? {};
    const query = input.query;
    const unknown = Object.entries(input).filter(([key]) => !SEARCH_KEYS.includes(key));
    if (typeof query !== "string" || unknown.length > UNKNOWN_KEYS_MAX || !unknown.every(isHarmlessOption)) return REFUSE;
    if (!isSiteList(input.allowed_domains) || !isSiteList(input.blocked_domains)) return REFUSE;
    // Claude Code 2.1.354 sent a mode with every recorded search; "extended" costs several times more.
    if (input.mode !== undefined && input.mode !== "standard") return MODE_REFUSED;
    // No @ and no slash of either kind: an address or a folder path is never part of a search.
    if (query.trim() === "" || query.length > QUERY_MAX || /[@/\\]/.test(query) || HIDDEN.test(query)) return QUERY_REFUSED;
    if (left === 0) return SPENT;
    left -= 1;
    return { allow: true };
  };
}

/** A refusal that also stops the session's turn. */
export function researchDenyResponse(): PermissionResponse {
  return { behavior: "deny", message: "Zaki's people research may only search the web and write its one result file.", interrupt: true };
}
