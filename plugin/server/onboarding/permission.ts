// Which permission requests an onboarding session may have approved (BT-5/T-0114: ONB-6, ONB-9; the compile
// judge's pattern, compile/permission.ts). Claude Code ignores project allow rules in a folder it has never
// trusted, so the plugin answers its own onboarding's asks: a connector tool request that passes SRC-7 against
// his rulings in the store for any switched-on connector (T-0122, ONB-11: server/connectors/judge.ts; a tool
// with no ruling is an ask that ends the run waiting for his answer, a decided refusal is soft, at most 3 per
// run), and Write (only) of result.json directly
// in this run's own onboarding-runs/{run id} folder by real path, and a Read of that same file under the same checks
// (a session reading back what it wrote, BT-5b/T-0124 walk 2026-12-06). Since BT-5b/T-0126 (SRC-12) the session
// starts in a working folder outside the Zaki folder, so any other Read, Glob or Grep of a file outside that folder is
// asked; each is refused SOFTLY with one fixed text that names no path, the session carries on, and it counts toward
// the run's soft refusals (the walk of 2026-12-06: a gather read a missing ~/.claude skill file, and a hard refusal
// ended the run). Everything else that reaches it is refused, and the run ends failed with a reason that names the
// tool, never the path. Nothing here admits a read of what Claude remembers about the user (ONB-9): only a tool he
// allowed is approved.
import path from "node:path";
import { ONBOARDING_RESULT_FILE, ONBOARDING_RESULTS_FOLDER } from "../../shared/onboarding-rpc";
import { runIdSchema } from "../../shared/gather";
import {
  classifyConnectorTool,
  SOFT_LIMIT_REASON,
  TOOL_NOT_ALLOWED_MESSAGE,
  TOOL_SOFT_REASON,
  WAITING_FOR_ANSWER_REASON,
  type ConnectorAccess,
} from "../connectors/judge";
import { SOFT_REFUSALS_PER_RUN } from "../gather/permission";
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

/** What one onboarding run may do. */
export interface OnboardingScope {
  zakiFolder: string;
  /** This run's id: its session may Write result.json in onboarding-runs/{run id}. */
  runId: string;
  /** His switches and rulings, read afresh at every decision (SRC-4); own is null: every switched-on connector. */
  access: ConnectorAccess;
}

const WRITE_TOOLS: readonly string[] = ["Write", "Edit", "MultiEdit"];
/** Claude's read tools: a Read of the run's own result file is approved, every other use is a soft refusal. */
const READ_TOOLS: readonly string[] = ["Read", "Glob", "Grep"];
/** The log line's reason for a soft refusal of a read. Fixed text: never the path, which the session chose. */
export const READ_SOFT_REASON = "the session asked to read a file an onboarding run may not read, and only that request was refused";
/** What the session is told when a read is refused softly. */
export const READ_NOT_ALLOWED_MESSAGE = "Zaki does not allow reading that file in an onboarding run. Everything you need is in your skill and your prompt; carry on without it.";
const READ_SOFT: PermissionVerdict = { allow: false, reason: READ_SOFT_REASON, retry: READ_NOT_ALLOWED_MESSAGE };
const KINDS: readonly string[] = ["tool", "plan", "question", "mode", "other"];
const STOPPED = "; the run was stopped";

const refuse = (reason: string): PermissionVerdict => ({ allow: false, reason: reason + STOPPED });
const ALLOW: PermissionVerdict = { allow: true };

// Each tool name below is one of WRITE_TOOLS, so it is safe to show.
const writeRefused = (tool: string) =>
  refuse(`the session asked to use ${tool} on a file that is not this run's result file, which an onboarding run is never allowed`);
// Only the system code is shown: an error's message names the path, which the session chose.
const checkFailed = (tool: string, error: unknown) =>
  refuse(`the session asked to use ${tool} on a file Zaki could not check (${errorCode(error)})`);

/** Whether two real paths name the same folder. */
const samePath = (a: string, b: string) => path.relative(a, b) === "";

/**
 * Judges one permission request of an onboarding session (ONB-6). Never rejects: a check that cannot run
 * refuses.
 */
export async function judgeOnboardingPermission(
  request: PermissionRequest,
  scope: OnboardingScope,
  fs: WriteCheckFs = nodeWriteCheckFs,
): Promise<PermissionVerdict> {
  // The run id names the one folder the session may write in, so it must have a run id's shape.
  if (!runIdSchema.safeParse(scope.runId).success) {
    return refuse("the onboarding run was given a run id Zaki does not allow, so it approves nothing");
  }
  if (request.kind !== "tool") {
    const kind = KINDS.includes(request.kind) ? `a ${request.kind} request` : "a request of a kind Zaki does not show";
    return refuse(`the session made ${kind}, which an onboarding run never approves`);
  }
  const tool = request.name;
  if (request.provider === "claude" && WRITE_TOOLS.includes(tool)) return judgeWrite(tool, request.input?.file_path, scope, fs);
  if (request.provider === "claude" && READ_TOOLS.includes(tool)) {
    // A Read of its own result file is approved under its Write's checks; any other read is refused softly.
    if (tool === "Read" && (await judgeResultFile(tool, request.input?.file_path, scope, fs)).allow) return ALLOW;
    return READ_SOFT;
  }
  const verdict = classifyConnectorTool(request, await scope.access.load(), null);
  if (verdict.kind === "approve") return ALLOW;
  if (verdict.kind === "soft") return { allow: false, reason: TOOL_SOFT_REASON, retry: TOOL_NOT_ALLOWED_MESSAGE };
  if (verdict.kind === "ask") {
    return { allow: false, reason: WAITING_FOR_ANSWER_REASON, ask: { tool: verdict.tool, description: verdict.description } };
  }
  const shown = SHOWN_NAME.test(tool) ? tool : "a tool whose name Zaki does not show";
  return refuse(`the session asked to use ${shown}, which an onboarding run is never allowed`);
}

async function judgeWrite(tool: string, filePath: unknown, scope: OnboardingScope, fs: WriteCheckFs): Promise<PermissionVerdict> {
  // Write only: the session creates its result file once; Edit and MultiEdit are never approved.
  if (tool !== "Write") return writeRefused(tool);
  return judgeResultFile(tool, filePath, scope, fs);
}

/** Whether a path is exactly this run's result file: a lone plain file, or missing, in its own run folder by real path. */
async function judgeResultFile(tool: string, filePath: unknown, scope: OnboardingScope, fs: WriteCheckFs): Promise<PermissionVerdict> {
  if (typeof filePath !== "string" || !isFullFilePath(filePath)) return writeRefused(tool);
  if (path.basename(filePath) !== ONBOARDING_RESULT_FILE) return writeRefused(tool);
  try {
    const realRoot = await fs.realpath(scope.zakiFolder);
    // No lookup of a path the session chose until its text is inside the Zaki folder (isNamedInside).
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
    if (!samePath(path.join(realRoot, ONBOARDING_RESULTS_FOLDER, scope.runId), realParent)) return writeRefused(tool);
    return (await isLoneFileOrMissing(filePath, fs)) ? ALLOW : writeRefused(tool);
  } catch (error) {
    return checkFailed(tool, error);
  }
}

/**
 * The judge for one run (ONB-11, SRC-10): judgeOnboardingPermission, with at most SOFT_REFUSALS_PER_RUN soft
 * refusals that let the session carry on; every later one stops the run with the limit reason.
 */
export function onboardingJudge(scope: OnboardingScope, fs: WriteCheckFs = nodeWriteCheckFs): (request: PermissionRequest) => Promise<PermissionVerdict> {
  let softRefusals = 0;
  return async (request) => {
    const verdict = await judgeOnboardingPermission(request, scope, fs);
    if (verdict.allow || !verdict.retry) return verdict;
    softRefusals += 1;
    return softRefusals > SOFT_REFUSALS_PER_RUN ? { allow: false, reason: SOFT_LIMIT_REASON } : verdict;
  };
}

/** A refusal that also stops the session's turn. */
export function onboardingDenyResponse(): PermissionResponse {
  return {
    behavior: "deny",
    message: "Zaki's onboarding may only use the connector tools you allowed, write its one result file and read it back.",
    interrupt: true,
  };
}
