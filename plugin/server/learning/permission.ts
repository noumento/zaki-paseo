// Which permission requests a learning session may have approved (BT-5g/T-0206: DRM-2; critical paths 1, 2 and 5;
// the onboarding judge's pattern, onboarding/permission.ts, and the compile judge's read checks,
// compile/permission.ts). The session starts in a work folder outside the Zaki folder (SRC-12), so every read of
// the Zaki folder is asked and reaches this judge. It approves:
// - Read, Glob and Grep whose target's real path is inside episodes/, know-how/, wiki/, tasks/ or sources/, or is
//   ontology.md or index.md, under the Zaki folder's real path (a link pointing out is refused by its real path);
// - Write (only) of result.json directly in this run's own learning-runs/{run id} folder by real path, a lone plain
//   file or missing, and a Read of that same file under the same checks (the onboarding precedent).
// Every other read or search is refused SOFTLY with one fixed text that names no path, and the session carries on,
// at most 3 times per run. Everything else (any other write, Edit, Bash, any connector or web tool, any other
// request kind) is refused, and the run ends failed with a reason that names the tool, never the path.
//
// Known residual (deferred candidate): Glob and Grep are judged by the folder they name. Claude Code then walks
// that folder itself, and this judge does not see each file it opens; a link placed INSIDE an allowed folder could
// be followed by that walk. The same holds for the compile's read rule.
// Known residual (deferred candidate, shared with compile, gather and onboarding): a tool he allowed in his own
// Claude Code settings runs without asking, so it never reaches this judge.
import path from "node:path";
import { runIdSchema } from "../../shared/gather";
import { LEARNING_RESULT_FILE, LEARNING_RESULTS_FOLDER } from "../../shared/learning-rpc";
import { SOFT_LIMIT_REASON } from "../connectors/judge";
import { isInside } from "../folder";
import { errorCode } from "../gather/notes";
import { SOFT_REFUSALS_PER_RUN } from "../gather/permission";
import {
  isFullFilePath,
  isFullPath,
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

/** What one learning run may do. */
export interface LearningScope {
  zakiFolder: string;
  /** This run's id: its session may Write result.json in learning-runs/{run id}. */
  runId: string;
}

/** DRM-2: the folders a learning run may read in, and the two files at the Zaki folder's top. */
export const LEARNING_READ_FOLDERS: readonly string[] = ["episodes", "know-how", "wiki", "tasks", "sources"];
export const LEARNING_READ_FILES: readonly string[] = ["ontology.md", "index.md"];

const WRITE_TOOLS: readonly string[] = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
const READ_TOOLS: readonly string[] = ["Read", "Glob", "Grep"];
const KINDS: readonly string[] = ["tool", "plan", "question", "mode", "other"];
const STOPPED = "; the run was stopped";

/** The log line's reason for a soft refusal of a read. Fixed text: never the path, which the session chose. */
export const LEARNING_READ_SOFT_REASON = "the session asked to read or search something a learning run may not read, and only that request was refused";
/** What the session is told when a read is refused softly. */
export const LEARNING_READ_NOT_ALLOWED_MESSAGE =
  "Zaki does not allow reading that in a learning run. Read only inside episodes/, know-how/, wiki/, tasks/ and sources/, and ontology.md and index.md, by full path. Carry on without it.";
const READ_SOFT: PermissionVerdict = { allow: false, reason: LEARNING_READ_SOFT_REASON, retry: LEARNING_READ_NOT_ALLOWED_MESSAGE };

const refuse = (reason: string): PermissionVerdict => ({ allow: false, reason: reason + STOPPED });
const ALLOW: PermissionVerdict = { allow: true };

// Each tool name below is one of WRITE_TOOLS or READ_TOOLS, so it is safe to show.
const writeRefused = (tool: string) =>
  refuse(`the session asked to use ${tool} on a file that is not this run's result file, which a learning run is never allowed`);
// Only the system code is shown: an error's message names the path, which the session chose.
const checkFailed = (tool: string, error: unknown) => refuse(`the session asked to use ${tool} on a file Zaki could not check (${errorCode(error)})`);

/** Whether two real paths name the same file or folder. */
const samePath = (a: string, b: string) => path.relative(a, b) === "";

/**
 * The characters a Glob pattern or Grep glob may hold (an allow-list, as compile's): letters, digits, ".", "_", "*",
 * "?", "/" and "-". Braces, brackets, "~", "\" and ":" are refused, so no expansion, home folder, drive or Windows
 * separator can carry a ".." part or a full path past the checks below.
 */
const PATTERN_CHARACTERS = /^[A-Za-z0-9._*?/-]+$/;

/** A Glob pattern or Grep glob that stays below the folder it names. */
function isLocalPattern(pattern: unknown): boolean {
  if (typeof pattern !== "string" || !PATTERN_CHARACTERS.test(pattern)) return false;
  if (pattern.startsWith("/")) return false;
  return !pattern.split("/").includes("..");
}

/** Judges one permission request of a learning session (DRM-2). Never rejects: a check that cannot run refuses. */
export async function judgeLearningPermission(
  request: PermissionRequest,
  scope: LearningScope,
  fs: WriteCheckFs = nodeWriteCheckFs,
): Promise<PermissionVerdict> {
  // The run id names the one folder the session may write in, so it must have a run id's shape.
  if (!runIdSchema.safeParse(scope.runId).success) return refuse("the learning run was given a run id Zaki does not allow, so it approves nothing");
  if (request.kind !== "tool") {
    const kind = KINDS.includes(request.kind) ? `a ${request.kind} request` : "a request of a kind Zaki does not show";
    return refuse(`the session made ${kind}, which a learning run never approves`);
  }
  const tool = request.name;
  if (request.provider === "claude" && WRITE_TOOLS.includes(tool)) {
    // Write only: the session creates its result file once; Edit, MultiEdit and NotebookEdit are never approved.
    if (tool !== "Write") return writeRefused(tool);
    return judgeResultFile(tool, request.input?.file_path, scope, fs);
  }
  if (request.provider === "claude" && READ_TOOLS.includes(tool)) {
    if (tool === "Read" && (await judgeResultFile(tool, request.input?.file_path, scope, fs)).allow) return ALLOW;
    return (await isAllowedRead(tool, request.input, scope, fs)) ? ALLOW : READ_SOFT;
  }
  const shown = SHOWN_NAME.test(tool) ? tool : "a tool whose name Zaki does not show";
  return refuse(`the session asked to use ${shown}, which a learning run is never allowed`);
}

/**
 * Whether a Read, Glob or Grep names, by real path, something inside an allowed folder or one of the allowed files.
 * Read names a file; Glob and Grep name a folder (required here) and a pattern below it. Grep's pattern is a
 * regular expression, never a path, so only its glob is a file pattern. Any doubt, or a check that cannot run, is no.
 */
async function isAllowedRead(tool: string, input: PermissionRequest["input"], scope: LearningScope, fs: WriteCheckFs): Promise<boolean> {
  const target = tool === "Read" ? input?.file_path : input?.path;
  if (typeof target !== "string" || !isFullPath(target)) return false;
  if (tool === "Glob" && !isLocalPattern(input?.pattern)) return false;
  if (tool === "Grep" && typeof input?.pattern !== "string") return false;
  if (tool === "Grep" && input?.glob !== undefined && !isLocalPattern(input.glob)) return false;
  try {
    const realRoot = await fs.realpath(scope.zakiFolder);
    // No lookup of a path the session chose until its text is inside the Zaki folder (isNamedInside).
    if (!isNamedInside(target, [scope.zakiFolder, realRoot])) return false;
    const realTarget = await fs.realpath(target);
    return (
      LEARNING_READ_FOLDERS.some((folder) => isInside(path.join(realRoot, folder), realTarget)) ||
      LEARNING_READ_FILES.some((file) => samePath(path.join(realRoot, file), realTarget))
    );
  } catch {
    // A missing file or a check that cannot run: refused softly, like any read outside.
    return false;
  }
}

/** Whether a path is exactly this run's result file: a lone plain file, or missing, in its own run folder by real path. */
async function judgeResultFile(tool: string, filePath: unknown, scope: LearningScope, fs: WriteCheckFs): Promise<PermissionVerdict> {
  if (typeof filePath !== "string" || !isFullFilePath(filePath)) return writeRefused(tool);
  if (path.basename(filePath) !== LEARNING_RESULT_FILE) return writeRefused(tool);
  try {
    const realRoot = await fs.realpath(scope.zakiFolder);
    if (!isNamedInside(filePath, [scope.zakiFolder, realRoot])) return writeRefused(tool);
    let realParent: string;
    try {
      realParent = await fs.realpath(path.dirname(filePath));
    } catch (error) {
      // A folder that does not exist cannot be the run folder, which the plugin made.
      if (isMissing(error)) return writeRefused(tool);
      throw error;
    }
    // The parent's real path must EQUAL this run's folder under the real root, so a linked folder is refused.
    if (!samePath(path.join(realRoot, LEARNING_RESULTS_FOLDER, scope.runId), realParent)) return writeRefused(tool);
    return (await isLoneFileOrMissing(filePath, fs)) ? ALLOW : writeRefused(tool);
  } catch (error) {
    return checkFailed(tool, error);
  }
}

/**
 * The judge for one run: judgeLearningPermission, with at most SOFT_REFUSALS_PER_RUN soft refusals that let the
 * session carry on; every later one stops the run with the limit reason.
 */
export function learningJudge(scope: LearningScope, fs: WriteCheckFs = nodeWriteCheckFs): (request: PermissionRequest) => Promise<PermissionVerdict> {
  let softRefusals = 0;
  return async (request) => {
    const verdict = await judgeLearningPermission(request, scope, fs);
    if (verdict.allow || !verdict.retry) return verdict;
    softRefusals += 1;
    return softRefusals > SOFT_REFUSALS_PER_RUN ? { allow: false, reason: SOFT_LIMIT_REASON } : verdict;
  };
}

/** A refusal that also stops the session's turn. */
export function learningDenyResponse(): PermissionResponse {
  return {
    behavior: "deny",
    message: "Zaki's learning run may only read its allowed folders and write its one result file.",
    interrupt: true,
  };
}
