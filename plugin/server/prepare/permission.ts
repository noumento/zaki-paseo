// Which permission requests a prepare run session may have approved (BT-5i/T-0261: TRU-4, TRU-5, NFR-8 (PRD); critical
// paths 1, 2 and 5; the dry-run judge's pattern, skills/dry-run/permission.ts). The session starts in its own fresh run
// folder outside the Zaki folder (preparePrepareFolder), holding the copies the plugin made, and its folder's settings
// deny every MCP tool. It approves only:
// - a Claude Read of a plain file whose path is named inside the run folder (as named or by its real path) and whose
//   real path is inside the run folder's real path, so a link inside the folder that points out is refused;
// - a Claude Write or Edit of a file directly in output/, its name of the output shape (request.ts, isPrepareOutputName),
//   its parent's real path EQUAL to the real path of output/ in the run folder the plugin made, a lone plain file or
//   missing; so nothing under .claude/ or input/, and nothing through a link, is ever written.
// Every other request is refused and ends the run, with a reason that names the tool, never the path: any other read,
// every Glob and Grep (Claude Code never asks for one inside its own folder, T-0114, so an asked one reaches outside),
// MultiEdit, NotebookEdit, Bash, PowerShell, web tools, every connector tool, a request from another provider, and any
// request kind other than a tool.
import path from "node:path";
import { isInside } from "../folder";
import { errorCode } from "../gather/notes";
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
} from "../permission-checks";
import { isPrepareOutputName, PREPARE_OUTPUT_FOLDER } from "./request";

/** What one prepare run may do. */
export interface PrepareScope {
  /** The resolved Zaki folder (SET-3). */
  zakiFolder: string;
  /** Its run folder as the plugin named it, and the real path the plugin read when it made it (preparePrepareFolder). */
  runFolder: string;
  realRunFolder: string;
}

const WRITE_TOOLS: readonly string[] = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
const READ_TOOLS: readonly string[] = ["Read", "Glob", "Grep"];
const KINDS: readonly string[] = ["tool", "plan", "question", "mode", "other"];
const STOPPED = "; the run was stopped";

const refuse = (reason: string): PermissionVerdict => ({ allow: false, reason: reason + STOPPED });
const ALLOW: PermissionVerdict = { allow: true };
const SCOPE_REFUSED = refuse("the prepare run was given a scope Zaki does not allow, so it approves nothing");

// Each tool name below is one of WRITE_TOOLS or READ_TOOLS, so it is safe to show.
const writeRefused = (tool: string) =>
  refuse(`the session asked to use ${tool} on a file that is not a markdown file directly in this run's output folder, which a prepare run is never allowed`);
const readRefused = (tool: string) => refuse(`the session asked to use ${tool} on something outside this run's folder, which a prepare run is never allowed`);
// Only the system code is shown: an error's message names the path, which the session chose.
const checkFailed = (tool: string, error: unknown) => refuse(`the session asked to use ${tool} on a file Zaki could not check (${errorCode(error)})`);

/** Whether two real paths name the same file or folder. */
const samePath = (a: string, b: string) => path.relative(a, b) === "";

/** Whether either folder is the other or inside it. */
const overlaps = (a: string, b: string) => isInside(a, b) || isInside(b, a);

/** A scope the plugin made: full folders, the run folder apart from the Zaki folder by text. Anything else approves nothing. */
function isValidScope(scope: PrepareScope): boolean {
  return (
    path.isAbsolute(scope.zakiFolder) &&
    path.isAbsolute(scope.runFolder) &&
    path.isAbsolute(scope.realRunFolder) &&
    !overlaps(scope.zakiFolder, scope.runFolder) &&
    !overlaps(scope.zakiFolder, scope.realRunFolder)
  );
}

/** The run folder's real path apart from the Zaki folder's real path. A check that cannot run is no. */
async function isApartByRealPath(scope: PrepareScope, fs: WriteCheckFs): Promise<boolean> {
  try {
    return !overlaps(await fs.realpath(scope.zakiFolder), scope.realRunFolder);
  } catch {
    return false;
  }
}

/** Judges one permission request of a prepare run session (TRU-4). Never rejects: a check that cannot run refuses. */
export async function judgePreparePermission(request: PermissionRequest, scope: PrepareScope, fs: WriteCheckFs = nodeWriteCheckFs): Promise<PermissionVerdict> {
  if (!isValidScope(scope) || !(await isApartByRealPath(scope, fs))) return SCOPE_REFUSED;
  if (request.kind !== "tool") {
    const kind = KINDS.includes(request.kind) ? `a ${request.kind} request` : "a request of a kind Zaki does not show";
    return refuse(`the session made ${kind}, which a prepare run never approves`);
  }
  const tool = request.name;
  if (request.provider === "claude" && WRITE_TOOLS.includes(tool)) {
    // Write and Edit only, on its own output files; MultiEdit and NotebookEdit are never approved.
    if (tool !== "Write" && tool !== "Edit") return writeRefused(tool);
    return judgeOutputFile(tool, request.input?.file_path, scope, fs);
  }
  if (request.provider === "claude" && READ_TOOLS.includes(tool)) {
    if (tool !== "Read") return readRefused(tool);
    return (await isReadInside(request.input?.file_path, scope, fs)) ? ALLOW : readRefused(tool);
  }
  const shown = SHOWN_NAME.test(tool) ? tool : "a tool whose name Zaki does not show";
  return refuse(`the session asked to use ${shown}, which a prepare run is never allowed`);
}

/** Whether a Read names a plain file inside the run folder, by its text and by its real path. Any doubt is no. */
async function isReadInside(target: unknown, scope: PrepareScope, fs: WriteCheckFs): Promise<boolean> {
  if (typeof target !== "string" || !isFullFilePath(target)) return false;
  // No lookup of a path the session chose until its text is inside the run folder (isNamedInside).
  if (!isNamedInside(target, [scope.runFolder, scope.realRunFolder])) return false;
  try {
    const realTarget = await fs.realpath(target);
    if (!isInside(scope.realRunFolder, realTarget)) return false;
    // A plain file: the run folder itself, or a folder inside it, is not a file to read.
    return (await fs.lstat(realTarget)).isFile();
  } catch {
    // A missing file or a check that cannot run.
    return false;
  }
}

/** Whether a path is a file the run may write: directly in output/ by real path, of the output shape, lone or missing. */
async function judgeOutputFile(tool: string, filePath: unknown, scope: PrepareScope, fs: WriteCheckFs): Promise<PermissionVerdict> {
  if (typeof filePath !== "string" || !isFullFilePath(filePath)) return writeRefused(tool);
  if (!isPrepareOutputName(path.basename(filePath))) return writeRefused(tool);
  if (!isNamedInside(filePath, [scope.runFolder, scope.realRunFolder])) return writeRefused(tool);
  try {
    let realParent: string;
    try {
      realParent = await fs.realpath(path.dirname(filePath));
    } catch (error) {
      // A folder that does not exist cannot be output/, which the plugin made.
      if (isMissing(error)) return writeRefused(tool);
      throw error;
    }
    // The parent's real path must EQUAL output/'s in the run folder, so a folder inside it or a linked folder is refused.
    if (!samePath(path.join(scope.realRunFolder, PREPARE_OUTPUT_FOLDER), realParent)) return writeRefused(tool);
    return (await isLoneFileOrMissing(filePath, fs)) ? ALLOW : writeRefused(tool);
  } catch (error) {
    return checkFailed(tool, error);
  }
}

/** A refusal that also stops the session's turn. */
export function prepareDenyResponse(): PermissionResponse {
  return { behavior: "deny", message: "Zaki's prepare run may only read its own folder and write markdown files in its output folder.", interrupt: true };
}
