// Which permission requests a gather session may have approved (BT-1/T-0040: GTH-5, AGT-4).
// A project allow rule does not stop Claude Code asking for a claude.ai connector tool in a Paseo
// session, so the plugin answers its own gather's asks. It approves a request only when it is a connector
// tool request that passes SRC-7 against his rulings in the store (T-0122: server/connectors/judge.ts; a tool
// with no ruling is an ask, a decided refusal is soft under the same cap), or (T-0042) a Claude Write of a note or the status file directly inside the
// run's own folder by real path, because Claude Code ignores project allow rules in a folder it has
// never trusted, or (T-0071) a Claude Edit or MultiEdit, or (T-0126, SRC-12: the session starts outside the Zaki
// folder, so its reads there are asked) a Claude Read, of such a file that already exists;
// everything else is refused, and the run ends failed, except a soft refusal: (T-0079) a Claude Write of a
// near-miss note name in the run folder, (T-0122) a connector tool he ruled never, a changing tool or another
// connector's tool, or (T-0126) any other Claude Read, Glob or Grep. A soft refusal is refused alone while the
// session carries on, 3 times per run in all.
import path from "node:path";
import { GATHER_ITEM_CAP } from "../../shared/gather";
import { GATHER_STATUS_FILE } from "../../shared/gather-status";
import {
  classifyConnectorTool,
  SOFT_LIMIT_REASON,
  TOOL_NOT_ALLOWED_MESSAGE,
  TOOL_SOFT_REASON,
  WAITING_FOR_ANSWER_REASON,
  type ConnectorAccess,
} from "../connectors/judge";
import { isInside, type PathApi } from "../folder";
import {
  allowResponse,
  isFullFilePath,
  isLoneFileOrMissing,
  isMissing,
  isNamedInside,
  nodeWriteCheckFs,
  SHOWN_NAME,
  type PermissionRequest,
  type PermissionResponse,
  type PermissionVerdict,
  type WriteCheckFs,
} from "../permission-checks";
import { errorCode } from "./notes";

// The shared checks moved to server/permission-checks.ts (T-0056); every name this module exported
// before is exported from here still.
export { allowResponse, nodeWriteCheckFs };
export type { PermissionRequest, PermissionResponse, PermissionVerdict, WriteCheckFs };

const KINDS: readonly string[] = ["tool", "plan", "question", "mode", "other"];

const STOPPED = "; the run was stopped";

/**
 * Judges a gather session's request that is not a Write, Edit or MultiEdit (SRC-7, SRC-8, SRC-10): a connector
 * tool by his rulings in the store, read afresh for this decision. Never rejects: load() never rejects.
 */
export async function judgePermission(access: ConnectorAccess, request: PermissionRequest): Promise<PermissionVerdict> {
  if (request.kind !== "tool") {
    const kind = KINDS.includes(request.kind) ? `a ${request.kind} request` : "a request of a kind Zaki does not show";
    return { allow: false, reason: `the session made ${kind}, which a gather never approves${STOPPED}` };
  }
  const verdict = classifyConnectorTool(request, await access.load(), access.own);
  if (verdict.kind === "approve") return { allow: true };
  if (verdict.kind === "soft") return { allow: false, reason: TOOL_SOFT_REASON, retry: TOOL_NOT_ALLOWED_MESSAGE };
  if (verdict.kind === "ask") {
    return { allow: false, reason: WAITING_FOR_ANSWER_REASON, ask: { tool: verdict.tool, description: verdict.description } };
  }
  const shown = SHOWN_NAME.test(request.name) ? request.name : "a tool whose name Zaki does not show";
  return { allow: false, reason: `the session asked to use ${shown}, which a gather is never allowed${STOPPED}` };
}

/** Where a gather session may write, for one run. */
export interface RunScope {
  zakiFolder: string;
  runFolder: string;
}

export const WRITE_REFUSED_REASON =
  "the session asked to write a file that is not a note or the status file directly inside its own run folder, which a gather is never allowed" +
  STOPPED;

/**
 * A note's file name as the gather skill writes it (GTH-16, BT-5b/T-0123): item-, four digits, .md, in lower
 * case. Only this shape is approved, and only numbered 1 to GATHER_ITEM_CAP: plain letters, digits and
 * hyphens would also admit a file Claude Code reads as instructions (CLAUDE.md, AGENTS.md), and a list of
 * allowed shapes cannot miss such a name where a list of refused names can (T-0042 amendment).
 */
const NOTE_NAME = /^item-(\d{4})\.md$/;

/** The note number of a name in the note shape, or null. */
function noteNumber(name: string): number | null {
  const match = NOTE_NAME.exec(name);
  return match === null ? null : Number(match[1]);
}

/** A name in the note shape numbered 1 to the cap: the only note names approved. */
function isNoteName(name: string): boolean {
  const number = noteNumber(name);
  return number !== null && number >= 1 && number <= GATHER_ITEM_CAP;
}

/** A name in the note shape numbered past the cap (GTH-15 cap, ruling Q2): refused softly, telling the session to finish. */
function isOverCapName(name: string): boolean {
  const number = noteNumber(name);
  return number !== null && number > GATHER_ITEM_CAP;
}

/**
 * A near miss of a note's name (T-0079, reshaped by GTH-16): it starts with item- in any letter case, ends in
 * .md, and is neither an approved note name nor one past the cap. Never CLAUDE.md or AGENTS.md, which do not
 * start with item-. Such a Write is still refused; it only does not stop the run.
 */
function isNearMissName(name: string): boolean {
  return /^item-/i.test(name) && name.endsWith(".md") && !isNoteName(name) && !isOverCapName(name);
}

/** A tool request from the Claude provider for exactly Claude Code's Write tool. */
function isClaudeWrite(request: PermissionRequest): boolean {
  return request.kind === "tool" && request.provider === "claude" && request.name === "Write";
}

/** The tools that change a file already there (T-0071). MultiEdit is judged by its one file_path. */
const EDIT_TOOLS: readonly string[] = ["Edit", "MultiEdit"];

/** A tool request from the Claude provider for exactly Claude Code's Edit or MultiEdit tool. */
function isClaudeEdit(request: PermissionRequest): boolean {
  return request.kind === "tool" && request.provider === "claude" && EDIT_TOOLS.includes(request.name);
}

/** A tool request from the Claude provider for exactly Claude Code's Read tool (SRC-12, T-0126). */
function isClaudeRead(request: PermissionRequest): boolean {
  return request.kind === "tool" && request.provider === "claude" && request.name === "Read";
}

/** The Claude tools that search files (SRC-12, T-0126): never approved for a gather, refused softly. */
const SEARCH_TOOLS: readonly string[] = ["Glob", "Grep"];

/** A tool request from the Claude provider for exactly Claude Code's Glob or Grep tool. */
function isClaudeSearch(request: PermissionRequest): boolean {
  return request.kind === "tool" && request.provider === "claude" && SEARCH_TOOLS.includes(request.name);
}

/** What the session is told when a Read, Glob or Grep is refused (T-0126 walk). Fixed text: never the path. */
export const READ_NOT_ALLOWED_MESSAGE =
  "Zaki refused that request: a gather may read only its own notes and status file. Carry on with your instructions and the connector's tools.";

/** The log line's reason for a refused Read, Glob or Grep. Fixed text, never the path. */
export const READ_SOFT_REASON =
  "the session asked to read or search outside the existing notes and status file of its own run folder, and only that request was refused";

/** The reason a refused Read, Glob or Grep past the cap stops the run. Fixed text. */
export const READ_LIMIT_REASON =
  "the session asked again to read or search outside its own run folder after Zaki had refused 3 of its requests" + STOPPED;

const READ_SOFT: PermissionVerdict = { allow: false, reason: READ_SOFT_REASON, retry: READ_NOT_ALLOWED_MESSAGE };

/** The refusal of an Edit or MultiEdit; the tool is one of EDIT_TOOLS, so it is safe to show. */
export function editRefusedReason(tool: string): string {
  return `the session asked to use ${tool} on a file that is not an existing note or the status file directly inside its own run folder, which a gather is never allowed${STOPPED}`;
}

/** A file_path the write rule can approve by its text alone: full, and naming the status file or a note. */
function fileTarget(filePath: unknown, pathApi: PathApi): string | null {
  // Full, on Windows naming its drive or share, with no "." or ".." part and no trailing separator.
  if (typeof filePath !== "string" || !isFullFilePath(filePath, pathApi)) return null;
  const name = pathApi.basename(filePath);
  const allowed = name === GATHER_STATUS_FILE || isNoteName(name);
  return allowed ? filePath : null;
}

/**
 * The file a Claude Write request names, or null when the request is not one the write rule can
 * approve: a tool request from the Claude provider named exactly Write, whose input's file_path is a
 * full path with no "." or ".." part, naming the status file or a note item-0001.md to item-0060.md. Every
 * such name also passes the shared note-name rule the counter uses (never a Windows device name), which a
 * test checks. Pure: no file is read.
 */
export function writeTarget(request: PermissionRequest, pathApi: PathApi = path): string | null {
  if (!isClaudeWrite(request)) return null;
  return fileTarget(request.input?.file_path, pathApi);
}

/**
 * The file a Claude Edit or MultiEdit request names, or null when the request is not one the edit
 * rule can approve (T-0071): the same file_path shape and names as writeTarget. Only file_path is
 * read; the text an edit carries (old_string, new_string, edits) is never interpreted. Pure.
 */
export function editTarget(request: PermissionRequest, pathApi: PathApi = path): string | null {
  if (!isClaudeEdit(request)) return null;
  return fileTarget(request.input?.file_path, pathApi);
}

/** The soft refusal a Claude Write earns when its path is full and its file name is a near miss of a note's
 * name (T-0079) or a note past the cap (T-0123), or null. Pure: no file is read. */
function softWriteTarget(request: PermissionRequest, pathApi: PathApi = path): { filePath: string; verdict: PermissionVerdict } | null {
  if (!isClaudeWrite(request)) return null;
  const filePath = request.input?.file_path;
  if (typeof filePath !== "string" || !isFullFilePath(filePath, pathApi)) return null;
  const name = pathApi.basename(filePath);
  if (isOverCapName(name)) return { filePath, verdict: { allow: false, reason: OVER_CAP_REASON, retry: OVER_CAP_MESSAGE } };
  if (isNearMissName(name)) return { filePath, verdict: { allow: false, reason: NEAR_MISS_REASON, retry: NEAR_MISS_MESSAGE } };
  return null;
}

/** Whether the file an Edit names exists as a plain file with no other name. Never follows a link;
 * throws any error other than "missing" for the caller to report. */
async function isExistingLoneFile(target: string, fs: WriteCheckFs): Promise<boolean> {
  try {
    const stats = await fs.lstat(target);
    return stats.isFile() && stats.nlink === 1;
  } catch (error) {
    // An Edit changes a file already there; a missing one is not a file this run wrote.
    if (isMissing(error)) return false;
    throw error;
  }
}

/** Whether the file a Write or Edit names sits directly in the run folder by real path. Throws on a file
 * error the caller reports; never follows a link at the target. */
async function insideRunFolder(target: string, scope: RunScope, fs: WriteCheckFs, mustExist = false): Promise<boolean> {
  const realRoot = await fs.realpath(scope.zakiFolder);
  const runStats = await fs.lstat(scope.runFolder);
  // lstat never follows a link, so a linked run folder is not a directory here.
  if (!runStats.isDirectory()) return false;
  const realRun = await fs.realpath(scope.runFolder);
  if (!isInside(realRoot, realRun)) return false;
  // No lookup of a path the session chose until its text is inside the run folder (T-0056): resolving
  // a path touches what it names, and on Windows a network-share path sends the user's login.
  if (!isNamedInside(target, [scope.runFolder, realRun])) return false;
  let realParent: string;
  try {
    realParent = await fs.realpath(path.dirname(target));
  } catch (error) {
    // A folder that does not exist cannot be the run folder, which does.
    if (isMissing(error)) return false;
    throw error;
  }
  // Equal, not merely inside: a subfolder of the run folder is refused.
  if (path.relative(realRun, realParent) !== "") return false;
  return mustExist ? isExistingLoneFile(target, fs) : isLoneFileOrMissing(target, fs);
}

/**
 * Judges one permission request of a gather session (GTH-5). A Claude Write request is approved
 * only for a note or the status file directly inside this run's own folder (T-0042), and a Claude
 * Edit or MultiEdit request under the same checks only when that file already exists (T-0071), and a
 * Claude Read under the Edit's checks, every other Read and every Glob and Grep refused with a retry
 * message (T-0126); every other request goes to the read-tool rule (T-0040). A Write of a near-miss note
 * name that passes the same run-folder checks is refused with a retry message, so the session can carry
 * on (T-0079).
 * Never rejects: a check that cannot run refuses.
 */
export async function judgeGatherPermission(
  access: ConnectorAccess,
  request: PermissionRequest,
  scope: RunScope,
  fs: WriteCheckFs = nodeWriteCheckFs,
): Promise<PermissionVerdict> {
  if (isClaudeEdit(request)) return judgeEdit(request, scope, fs);
  if (isClaudeRead(request)) return judgeRead(request, scope, fs);
  if (isClaudeSearch(request)) return READ_SOFT;
  if (!isClaudeWrite(request)) return judgePermission(access, request);
  const target = writeTarget(request);
  const soft = target === null ? softWriteTarget(request) : null;
  const checked = target ?? soft?.filePath ?? null;
  if (checked === null) return { allow: false, reason: WRITE_REFUSED_REASON };
  try {
    // The same run-folder checks as an approved write, before a near miss or a note past the cap is refused softly.
    if (!(await insideRunFolder(checked, scope, fs))) return { allow: false, reason: WRITE_REFUSED_REASON };
    return soft === null ? { allow: true } : soft.verdict;
  } catch (error) {
    // Only the system code is shown: an error's message names the path, which the session chose.
    return { allow: false, reason: `the session asked to write a file Zaki could not check (${errorCode(error)})${STOPPED}` };
  }
}

/** An Edit or MultiEdit (T-0071): the Write checks, and the file must already exist. */
async function judgeEdit(request: PermissionRequest, scope: RunScope, fs: WriteCheckFs): Promise<PermissionVerdict> {
  const tool = request.name;
  const target = editTarget(request);
  if (target === null) return { allow: false, reason: editRefusedReason(tool) };
  try {
    return (await insideRunFolder(target, scope, fs, true)) ? { allow: true } : { allow: false, reason: editRefusedReason(tool) };
  } catch (error) {
    // Only the system code is shown: an error's message names the path, which the session chose.
    return { allow: false, reason: `the session asked to use ${tool} on a file Zaki could not check (${errorCode(error)})${STOPPED}` };
  }
}

/**
 * A Read (SRC-12, T-0126): the session starts outside the Zaki folder, so each Read of the Zaki folder is asked.
 * Approved under exactly an Edit's checks (Claude Code asks for a Read of a file before an Edit of it); every
 * other Read is refused softly, since the file is never read either way (the walk of 2026-12-06: a gather that
 * looked for a missing skill file in the home folder ended). A check that cannot run still ends the run.
 */
async function judgeRead(request: PermissionRequest, scope: RunScope, fs: WriteCheckFs): Promise<PermissionVerdict> {
  const target = fileTarget(request.input?.file_path, path);
  if (target === null) return READ_SOFT;
  try {
    return (await insideRunFolder(target, scope, fs, true)) ? { allow: true } : READ_SOFT;
  } catch (error) {
    // Only the system code is shown: an error's message names the path, which the session chose.
    return { allow: false, reason: `the session asked to read a file Zaki could not check (${errorCode(error)})${STOPPED}` };
  }
}

/** How many misspelled note names one run may have refused before a fourth stops it (T-0079). */
export const SOFT_REFUSALS_PER_RUN = 3;

/** What the session is told when a note's file name is a near miss (T-0079). Fixed text: the name the
 * session asked for is never echoed back. */
export const NEAR_MISS_MESSAGE =
  "Zaki did not write this file. A note's file name must be item- followed by four digits, then .md, such as item-0001.md. Write the note again under that name.";

/** GTH-15 cap (T-0123): what the session is told when it writes a note past the items one run takes. Fixed text. */
export const OVER_CAP_MESSAGE = `Zaki takes at most ${GATHER_ITEM_CAP} items in one run. Write the status file now.`;

/** The log line's reason for a note past the cap. Fixed text, never the name. */
export const OVER_CAP_REASON = `the session asked to write a note past the ${GATHER_ITEM_CAP} items one run takes, and only that file was refused`;

/** The log line's reason for a near-miss refusal. Fixed text, never the name. */
export const NEAR_MISS_REASON = "the session asked to write a note whose file name is not in the item-0001.md shape, and only that file was refused";

/** The judge for one run (T-0079, T-0122, T-0126): judgeGatherPermission, with at most SOFT_REFUSALS_PER_RUN
 * soft refusals (near-miss note names, decided tool refusals and refused reads together) that let the session carry on;
 * every later one stops the run. */
export function gatherJudge(
  access: ConnectorAccess,
  scope: RunScope,
  fs: WriteCheckFs = nodeWriteCheckFs,
): (request: PermissionRequest) => Promise<PermissionVerdict> {
  let softRefusals = 0;
  return async (request) => {
    const verdict = await judgeGatherPermission(access, request, scope, fs);
    if (verdict.allow || !verdict.retry) return verdict;
    softRefusals += 1;
    // Text in a page cannot keep a session looping: past the cap a near miss stops the run as before, a refused
    // read with the read limit reason (T-0126), and a tool refusal with the limit reason (SRC-10). All three
    // kinds share the one count.
    if (softRefusals <= SOFT_REFUSALS_PER_RUN) return verdict;
    const writeSoft = verdict.reason === NEAR_MISS_REASON || verdict.reason === OVER_CAP_REASON;
    if (writeSoft) return { allow: false, reason: WRITE_REFUSED_REASON };
    return { allow: false, reason: verdict.reason === READ_SOFT_REASON ? READ_LIMIT_REASON : SOFT_LIMIT_REASON };
  };
}

/** A refusal that also stops the session's turn. */
export function denyResponse(): PermissionResponse {
  return {
    behavior: "deny",
    message: "Zaki's gather may use only the connector tools you allowed for it and write its notes and status file directly in its own run folder.",
    interrupt: true,
  };
}
