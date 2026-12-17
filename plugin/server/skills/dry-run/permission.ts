// Which permission requests a dry run session may have approved (BT-5h/T-0225: LRN-3; critical paths 1, 2 and 5; the
// learning judge's pattern, learning/permission.ts, and the find judge's run-folder scope, connectors/find-permission.ts).
// The session starts in its own run folder outside the Zaki folder (prepareDryRunFolder), so every read of the Zaki
// folder is asked and reaches this judge. It approves:
// - a Claude Read that NAMES one file the plugin listed (request.ts, dryRunListedFiles), under the Zaki folder as named
//   or by its real path, and whose real path EQUALS that listed file's under the Zaki folder's real path, and is a
//   plain file: a listed name that is a link pointing anywhere else, or sits in a linked folder, is refused by that
//   equality, and a link at an unlisted name is never read (RT1 N2);
// - a Claude Write (only) of output.md directly in this run's folder, its parent's real path equal to the real path the
//   plugin read when it made the folder, a lone plain file or missing; and a Read of that same file under the same
//   checks (the find judge's precedent: a session reads back what it wrote).
// Every other Read, and every Glob and Grep, is refused SOFTLY with one fixed text that names no path, and the session
// carries on, at most 3 times per run (the orchestrator's ruling Q3). Everything else (any other write, Edit, Bash,
// PowerShell, any connector or web tool, a request from another provider, any other request kind) is refused, and the
// run ends failed with a reason that names the tool, never the path.
//
// Reads inside the run folder are never asked (T-0114), so the draft's own files reach the session without this
// judge; the folder holds only the deny-only settings and the draft (work-folder.ts).
// Known residual (shared with compile, gather, onboarding and learning; deferred): a tool he allowed in his own
// Claude Code settings runs without asking, so it never reaches this judge.
import path from "node:path";
import { SOFT_LIMIT_REASON } from "../../connectors/judge";
import { isInside } from "../../folder";
import { errorCode } from "../../gather/notes";
import { SOFT_REFUSALS_PER_RUN } from "../../gather/permission";
import {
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
} from "../../permission-checks";
import { DRY_RUN_OUTPUT_FILE, isDryRunListedPath } from "./request";

/** What one dry run may do. */
export interface DryRunScope {
  /** The resolved Zaki folder (SET-3). */
  zakiFolder: string;
  /** The files it may read, relative to the Zaki folder, with forward slashes (dryRunListedFiles). */
  listed: readonly string[];
  /** Its run folder as the plugin named it, and the real path the plugin read when it made it (prepareDryRunFolder). */
  runFolder: string;
  realRunFolder: string;
}

const WRITE_TOOLS: readonly string[] = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
const READ_TOOLS: readonly string[] = ["Read", "Glob", "Grep"];
const KINDS: readonly string[] = ["tool", "plan", "question", "mode", "other"];
const STOPPED = "; the run was stopped";

/** The log line's reason for a soft refusal of a read. Fixed text: never the path, which the session chose. */
export const DRY_RUN_READ_SOFT_REASON = "the session asked to read or search something a dry run may not read, and only that request was refused";
/** What the session is told when a read is refused softly. */
export const DRY_RUN_READ_NOT_ALLOWED_MESSAGE = "Zaki does not allow reading that in a dry run. Read only the files listed under read_files, by full path. Carry on without it.";
const READ_SOFT: PermissionVerdict = { allow: false, reason: DRY_RUN_READ_SOFT_REASON, retry: DRY_RUN_READ_NOT_ALLOWED_MESSAGE };

const refuse = (reason: string): PermissionVerdict => ({ allow: false, reason: reason + STOPPED });
const ALLOW: PermissionVerdict = { allow: true };
const SCOPE_REFUSED = refuse("the dry run was given a scope Zaki does not allow, so it approves nothing");

// Each tool name below is one of WRITE_TOOLS or READ_TOOLS, so it is safe to show.
const writeRefused = (tool: string) => refuse(`the session asked to use ${tool} on a file that is not this run's output file, which a dry run is never allowed`);
// Only the system code is shown: an error's message names the path, which the session chose.
const checkFailed = (tool: string, error: unknown) => refuse(`the session asked to use ${tool} on a file Zaki could not check (${errorCode(error)})`);

/** Whether two real paths name the same file or folder. */
const samePath = (a: string, b: string) => path.relative(a, b) === "";

/** Whether either folder is the other or inside it. */
const overlaps = (a: string, b: string) => isInside(a, b) || isInside(b, a);

/**
 * A scope the plugin made: full folders, a run folder apart from the Zaki folder by text (RT1 S4), and listed paths of
 * an allowed shape. Anything else approves nothing.
 */
function isValidScope(scope: DryRunScope): boolean {
  return (
    path.isAbsolute(scope.zakiFolder) &&
    path.isAbsolute(scope.runFolder) &&
    path.isAbsolute(scope.realRunFolder) &&
    !overlaps(scope.zakiFolder, scope.runFolder) &&
    !overlaps(scope.zakiFolder, scope.realRunFolder) &&
    scope.listed.length > 0 &&
    scope.listed.every((rel) => isDryRunListedPath(rel))
  );
}

/** RT1 S4: the run folder's real path apart from the Zaki folder's real path. A check that cannot run is no. */
async function isApartByRealPath(scope: DryRunScope, fs: WriteCheckFs): Promise<boolean> {
  try {
    return !overlaps(await fs.realpath(scope.zakiFolder), scope.realRunFolder);
  } catch {
    return false;
  }
}

/** Judges one permission request of a dry run session (LRN-3). Never rejects: a check that cannot run refuses. */
export async function judgeDryRunPermission(request: PermissionRequest, scope: DryRunScope, fs: WriteCheckFs = nodeWriteCheckFs): Promise<PermissionVerdict> {
  if (!isValidScope(scope) || !(await isApartByRealPath(scope, fs))) return SCOPE_REFUSED;
  if (request.kind !== "tool") {
    const kind = KINDS.includes(request.kind) ? `a ${request.kind} request` : "a request of a kind Zaki does not show";
    return refuse(`the session made ${kind}, which a dry run never approves`);
  }
  const tool = request.name;
  if (request.provider === "claude" && WRITE_TOOLS.includes(tool)) {
    // Write only: the session creates its output file; Edit, MultiEdit and NotebookEdit are never approved.
    if (tool !== "Write") return writeRefused(tool);
    return judgeOutputFile(tool, request.input?.file_path, scope, fs);
  }
  if (request.provider === "claude" && READ_TOOLS.includes(tool)) {
    // Glob and Grep name a folder, never one listed file, so they are refused softly whatever they name.
    if (tool !== "Read") return READ_SOFT;
    if ((await judgeOutputFile(tool, request.input?.file_path, scope, fs)).allow) return ALLOW;
    return (await isListedRead(request.input?.file_path, scope, fs)) ? ALLOW : READ_SOFT;
  }
  const shown = SHOWN_NAME.test(tool) ? tool : "a tool whose name Zaki does not show";
  return refuse(`the session asked to use ${shown}, which a dry run is never allowed`);
}

/** Whether a Read names, by real path, exactly one of the listed files, and it is a plain file. Any doubt is no. */
async function isListedRead(target: unknown, scope: DryRunScope, fs: WriteCheckFs): Promise<boolean> {
  if (typeof target !== "string" || !isFullFilePath(target)) return false;
  try {
    const realRoot = await fs.realpath(scope.zakiFolder);
    // RT1 N2: the path named must itself be a listed path, under the Zaki folder as named or by its real path, so a link
    // (whose target can change between this check and the read) is never what is read. No lookup of a path the session
    // chose comes before this pure check.
    const named = (root: string) => scope.listed.some((rel) => samePath(path.join(root, ...rel.split("/")), target));
    if (!named(scope.zakiFolder) && !named(realRoot)) return false;
    const realTarget = await fs.realpath(target);
    if (!scope.listed.some((rel) => samePath(path.join(realRoot, ...rel.split("/")), realTarget))) return false;
    return (await fs.lstat(realTarget)).isFile();
  } catch {
    // A missing file or a check that cannot run: refused softly, like any read outside.
    return false;
  }
}

/** Whether a path is exactly this run's output file: a lone plain file, or missing, directly in its run folder by real path. */
async function judgeOutputFile(tool: string, filePath: unknown, scope: DryRunScope, fs: WriteCheckFs): Promise<PermissionVerdict> {
  if (typeof filePath !== "string" || !isFullFilePath(filePath)) return writeRefused(tool);
  if (path.basename(filePath) !== DRY_RUN_OUTPUT_FILE) return writeRefused(tool);
  // No lookup of a path the session chose until its text is inside the run folder (isNamedInside).
  if (!isNamedInside(filePath, [scope.runFolder, scope.realRunFolder])) return writeRefused(tool);
  try {
    let realParent: string;
    try {
      realParent = await fs.realpath(path.dirname(filePath));
    } catch (error) {
      // A folder that does not exist cannot be the run folder, which the plugin made.
      if (isMissing(error)) return writeRefused(tool);
      throw error;
    }
    // The parent's real path must EQUAL the run folder's, so a folder inside it or a linked folder is refused.
    if (!samePath(scope.realRunFolder, realParent)) return writeRefused(tool);
    return (await isLoneFileOrMissing(filePath, fs)) ? ALLOW : writeRefused(tool);
  } catch (error) {
    return checkFailed(tool, error);
  }
}

/**
 * The judge for one run: judgeDryRunPermission, with at most SOFT_REFUSALS_PER_RUN soft refusals that let the session
 * carry on; every later one stops the run with the limit reason.
 */
export function dryRunJudge(scope: DryRunScope, fs: WriteCheckFs = nodeWriteCheckFs): (request: PermissionRequest) => Promise<PermissionVerdict> {
  let softRefusals = 0;
  return async (request) => {
    const verdict = await judgeDryRunPermission(request, scope, fs);
    if (verdict.allow || !verdict.retry) return verdict;
    softRefusals += 1;
    return softRefusals > SOFT_REFUSALS_PER_RUN ? { allow: false, reason: SOFT_LIMIT_REASON } : verdict;
  };
}

/** A refusal that also stops the session's turn. */
export function dryRunDenyResponse(): PermissionResponse {
  return { behavior: "deny", message: "Zaki's dry run may only read the files it was given and write its one output file.", interrupt: true };
}
