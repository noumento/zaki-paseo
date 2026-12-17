// Which permission requests a compile session may have approved (BT-2/T-0056: CMP-3, AGT-9).
// Claude Code ignores project allow rules in a folder it has never trusted, so the plugin answers its
// own compile's asks: Write, Edit or MultiEdit of a brain page directly in a type folder, of the
// index, of the index overflow or of the duplicates list, each by real path; Write (only) of
// result.json in this compile's own compile-runs/{run id} folder (T-0076); Read, Glob or Grep of
// something whose real path is inside the Zaki folder. Everything else is refused, and the run ends
// failed with a reason that names the tool, never the path. Wiring this into a run is T-0057, which
// also refuses a request from another session and every request pending beside a refused one.
import path from "node:path";
import { DUPLICATES_FILE, INDEX_FILE, INDEX_OVERFLOW_FILE, isPageName, WIKI_FOLDER } from "../../shared/brain-names";
import { COMPILE_RESULT_FILE, COMPILE_RESULTS_FOLDER } from "../../shared/compile-result";
import { runIdSchema } from "../../shared/gather";
import { isInside } from "../folder";
import { errorCode } from "../gather/notes";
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

/** What a compile may write, for one run. */
export interface CompileScope {
  zakiFolder: string;
  /** The type ids the compile may write in: the ontology reader's list (ONB-1), read at the compile's start. */
  types: readonly string[];
  /** This compile's run id: its session may Write result.json in compile-runs/{run id} (T-0076). */
  runId: string;
}

const WRITE_TOOLS: readonly string[] = ["Write", "Edit", "MultiEdit"];
const READ_TOOLS: readonly string[] = ["Read", "Glob", "Grep"];
const KINDS: readonly string[] = ["tool", "plan", "question", "mode", "other"];
const STOPPED = "; the run was stopped";

const refuse = (reason: string): PermissionVerdict => ({ allow: false, reason: reason + STOPPED });
const ALLOW: PermissionVerdict = { allow: true };

// Each tool name below is one of WRITE_TOOLS or READ_TOOLS, so it is safe to show.
const writeRefused = (tool: string) =>
  refuse(`the session asked to use ${tool} on a file that is not a brain page, the index, wiki/more.md or wiki/duplicates.md, which a compile is never allowed`);
const readRefused = (tool: string) =>
  refuse(`the session asked to use ${tool} on something that is not inside the Zaki folder, which a compile is never allowed`);
// Only the system code is shown: an error's message names the path, which the session chose.
const checkFailed = (tool: string, error: unknown) =>
  refuse(`the session asked to use ${tool} on a file Zaki could not check (${errorCode(error)})`);

/** Whether two real paths name the same folder. */
const samePath = (a: string, b: string) => path.relative(a, b) === "";

/**
 * The characters a Glob pattern or Grep glob may hold (an allow-list, T-0056 S2): letters, digits,
 * ".", "_", "*", "?", "/" and "-". Braces, brackets, "~", "\" and ":" are refused, so no expansion,
 * home folder, drive or Windows separator can carry a ".." part or a full path past the checks below.
 */
const PATTERN_CHARACTERS = /^[A-Za-z0-9._*?/-]+$/;

/** A Glob pattern or Grep glob that stays below the folder it names. */
function isLocalPattern(pattern: unknown): boolean {
  if (typeof pattern !== "string" || !PATTERN_CHARACTERS.test(pattern)) return false;
  // A leading separator is a full path; a ".." part climbs out of the folder.
  if (pattern.startsWith("/")) return false;
  return !pattern.split("/").includes("..");
}

/**
 * Judges one permission request of a compile session (CMP-3). Never rejects: a check that cannot
 * run refuses.
 */
export async function judgeCompilePermission(
  request: PermissionRequest,
  scope: CompileScope,
  fs: WriteCheckFs = nodeWriteCheckFs,
): Promise<PermissionVerdict> {
  // A type names a folder under wiki/, so each must have a page name's shape (no separator, no "..").
  if (!scope.types.every((type) => isPageName(type + ".md"))) {
    return refuse("the compile was given a page type Zaki does not allow, so it approves nothing");
  }
  if (request.kind !== "tool") {
    const kind = KINDS.includes(request.kind) ? `a ${request.kind} request` : "a request of a kind Zaki does not show";
    return refuse(`the session made ${kind}, which a compile never approves`);
  }
  const tool = request.name;
  if (request.provider === "claude" && WRITE_TOOLS.includes(tool)) return judgeWrite(tool, request.input?.file_path, scope, fs);
  if (request.provider === "claude" && READ_TOOLS.includes(tool)) return judgeRead(tool, request.input, scope, fs);
  const shown = SHOWN_NAME.test(tool) ? tool : "a tool whose name Zaki does not show";
  return refuse(`the session asked to use ${shown}, which a compile is never allowed`);
}

async function judgeWrite(tool: string, filePath: unknown, scope: CompileScope, fs: WriteCheckFs): Promise<PermissionVerdict> {
  if (typeof filePath !== "string" || !isFullFilePath(filePath)) return writeRefused(tool);
  try {
    const realRoot = await fs.realpath(scope.zakiFolder);
    // No lookup of a path the session chose until its text is inside the Zaki folder (isNamedInside).
    if (!isNamedInside(filePath, [scope.zakiFolder, realRoot])) return writeRefused(tool);
    let realParent: string;
    try {
      realParent = await fs.realpath(path.dirname(filePath));
    } catch (error) {
      // A folder that does not exist cannot be a brain folder.
      if (isMissing(error)) return writeRefused(tool);
      throw error;
    }
    // The parent's real path is compared with the folder's expected text, so a linked folder is refused.
    const name = path.basename(filePath);
    const wiki = path.join(realRoot, WIKI_FOLDER);
    const brainFile =
      (samePath(realRoot, realParent) && name === INDEX_FILE) ||
      (samePath(wiki, realParent) && (name === INDEX_OVERFLOW_FILE || name === DUPLICATES_FILE)) ||
      (isPageName(name) && scope.types.some((type) => samePath(path.join(wiki, type), realParent))) ||
      // The result file: Write only, this compile's own folder only (T-0076).
      (tool === "Write" &&
        name === COMPILE_RESULT_FILE &&
        runIdSchema.safeParse(scope.runId).success &&
        samePath(path.join(realRoot, COMPILE_RESULTS_FOLDER, scope.runId), realParent));
    if (!brainFile) return writeRefused(tool);
    return (await isLoneFileOrMissing(filePath, fs)) ? ALLOW : writeRefused(tool);
  } catch (error) {
    return checkFailed(tool, error);
  }
}

async function judgeRead(
  tool: string,
  input: PermissionRequest["input"],
  scope: CompileScope,
  fs: WriteCheckFs,
): Promise<PermissionVerdict> {
  // Read names a file; Glob and Grep name a folder (required here) and a pattern below it. Grep's
  // pattern is a regular expression, never a path, so only its glob is a file pattern.
  const target = tool === "Read" ? input?.file_path : input?.path;
  if (typeof target !== "string" || !isFullPath(target)) return readRefused(tool);
  if (tool === "Glob" && !isLocalPattern(input?.pattern)) return readRefused(tool);
  if (tool === "Grep" && typeof input?.pattern !== "string") return readRefused(tool);
  if (tool === "Grep" && input?.glob !== undefined && !isLocalPattern(input.glob)) return readRefused(tool);
  try {
    const realRoot = await fs.realpath(scope.zakiFolder);
    // No lookup of a path the session chose until its text is inside the Zaki folder (isNamedInside).
    if (!isNamedInside(target, [scope.zakiFolder, realRoot])) return readRefused(tool);
    const realTarget = await fs.realpath(target);
    return isInside(realRoot, realTarget) ? ALLOW : readRefused(tool);
  } catch (error) {
    return checkFailed(tool, error);
  }
}

/** A refusal that also stops the session's turn. */
export function compileDenyResponse(): PermissionResponse {
  return {
    behavior: "deny",
    message: "Zaki's compile may only read inside the Zaki folder and write brain pages, the index, wiki/more.md and wiki/duplicates.md.",
    interrupt: true,
  };
}
