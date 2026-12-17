// Which permission requests a find-connectors session may have approved (BT-5b/T-0124: SRC-3). The session's
// only job is to write one result file, so the plugin approves two kinds of request: a Claude Write of result.json
// directly in this find's own run folder, by real path, where no file with a second name or a link stands, and a
// Claude Read of that same file under the same checks (the walk of 2026-12-06: a session read back the file it had
// written, and the refusal failed the find). Every other request that reaches this judge is refused, a connector
// tool included, and the first refusal ends the run. Refusal reasons are fixed sentences that name no tool and
// no path, so no text the session chose reaches the run record, the screen or the log. The scope names only the
// run folder, never the Zaki folder, so the run folder can move (T-0126) without changing this judge.
import path from "node:path";
import { errorCode } from "../gather/notes";
import {
  isFullFilePath,
  isLoneFileOrMissing,
  isMissing,
  isNamedInside,
  nodeWriteCheckFs,
  type PermissionRequest,
  type PermissionResponse,
  type PermissionVerdict,
  type WriteCheckFs,
} from "../permission-checks";

/** The one file a find session may write, in its own run folder. */
export const FIND_RESULT_FILE = "result.json";

/** What one find may write: its run folder, as the plugin named it and by the real path the plugin read when it made it. */
export interface FindScope {
  runFolder: string;
  realRunFolder: string;
}

export const FIND_REFUSED =
  "the session asked for something other than writing or reading back its one result file, which a connector find never allows; the run was stopped";
export const findCheckFailed = (error: unknown) =>
  `the session asked to write or read a file Zaki could not check (${errorCode(error)}); the run was stopped`;

/** The two tools a find session may use on its result file, and on nothing else. */
const RESULT_FILE_TOOLS: readonly string[] = ["Write", "Read"];

const REFUSE: PermissionVerdict = { allow: false, reason: FIND_REFUSED };
const ALLOW: PermissionVerdict = { allow: true };

/** Judges one permission request of a find session. Never rejects: a check that cannot run refuses. */
export async function judgeFindPermission(request: PermissionRequest, scope: FindScope, fs: WriteCheckFs = nodeWriteCheckFs): Promise<PermissionVerdict> {
  if (request.kind !== "tool" || request.provider !== "claude" || !RESULT_FILE_TOOLS.includes(request.name)) return REFUSE;
  const filePath: unknown = request.input?.file_path;
  if (typeof filePath !== "string" || !isFullFilePath(filePath)) return REFUSE;
  if (path.basename(filePath) !== FIND_RESULT_FILE) return REFUSE;
  // No lookup of a path the session chose until its text is inside the run folder (isNamedInside).
  if (!isNamedInside(filePath, [scope.runFolder, scope.realRunFolder])) return REFUSE;
  try {
    let realParent: string;
    try {
      realParent = await fs.realpath(path.dirname(filePath));
    } catch (error) {
      // A folder that does not exist cannot be the run folder, which the plugin made.
      if (isMissing(error)) return REFUSE;
      throw error;
    }
    // The parent's real path must EQUAL the run folder's, so a folder inside it or a linked folder is refused.
    if (path.relative(scope.realRunFolder, realParent) !== "") return REFUSE;
    return (await isLoneFileOrMissing(filePath, fs)) ? ALLOW : REFUSE;
  } catch (error) {
    return { allow: false, reason: findCheckFailed(error) };
  }
}

/** A refusal that also stops the session's turn. */
export function findDenyResponse(): PermissionResponse {
  return { behavior: "deny", message: "Zaki's connector find may only write its one result file and read it back.", interrupt: true };
}
