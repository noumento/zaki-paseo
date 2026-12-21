// Which permission requests a prep session may have approved (BT-6c/T-0300: MTG-2; SRC-6, SRC-7, SRC-8, SRC-10;
// critical paths 1, 2, 4 and 5). The session starts in a work folder outside the Zaki folder (SRC-12), so every read of
// the Zaki folder is asked and reaches this judge. It approves:
// - brain reads (isBrainRead): Read, Glob and Grep inside wiki/ or sources/web/, and Read of index.md, by real path;
// - connector tools (judgeConnectorTool): the ones she allowed, on every switched-on connector;
// - Write of this run's own result file, and a Read of it.
// The first two are separate rules on purpose: a session that reads outsiders' text holds both, which SRC-12 was
// written about, and either can be taken out alone. Any other read, and a connector tool she refused, is refused SOFTLY
// (at most 3 per run). A tool nobody has ruled on is refused softly too and carries a question for her; the first request
// for each, up to 5 tools, does not count toward the 3. (SRC-8 ends a gather there so that its cursor stays; a prep has no cursor, and
// one open question would stop every brief.) Everything else ends the run.
//
// Known residuals, shared with the learning run: Glob and Grep are judged by the folder they name, and a tool allowed in
// her own Claude Code settings may run without asking, so it may never reach this judge.
import path from "node:path";
import { runIdSchema } from "../../shared/gather";
import {
  classifyConnectorTool,
  type ConnectorAccess,
  SOFT_LIMIT_REASON,
  TOOL_NOT_ALLOWED_MESSAGE,
  TOOL_SOFT_REASON,
} from "../connectors/judge";
import { isInside } from "../folder";
import { errorCode } from "../gather/notes";
import { SOFT_REFUSALS_PER_RUN } from "../gather/permission";
import {
  isFullPath,
  isMissing,
  isNamedInside,
  isOwnFile,
  nodeWriteCheckFs,
  type PermissionRequest,
  type PermissionResponse,
  type PermissionVerdict,
  SHOWN_NAME,
  type WriteCheckFs,
} from "../permission-checks";
import { PREP_RESULT_FILE, PREP_RUNS_FOLDER, prepRunFolder } from "./result";

/** What one prep may do. */
export interface PrepScope {
  zakiFolder: string;
  /** This run's id: its session may Write result.json in prep-runs/{run id}. */
  runId: string;
  /** Her switches and rulings, read afresh at every decision (SRC-4). */
  access: ConnectorAccess;
}

const BRAIN_FOLDERS: readonly (readonly string[])[] = [["wiki"], ["sources", "web"]];
/** The most questions one prep may record, one per tool. A tool whose question was already open uses a place too. */
const QUESTIONS_PER_RUN = 5;
const BRAIN_INDEX = "index.md";
const READ_TOOLS: readonly string[] = ["Read", "Glob", "Grep"];
const WRITE_TOOLS: readonly string[] = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
const KINDS: readonly string[] = ["tool", "plan", "question", "mode", "other"];

const ALLOW: PermissionVerdict = { allow: true };
const refuse = (reason: string): PermissionVerdict => ({ allow: false, reason: reason + "; the run was stopped" });
/** Fixed text: never the path, which the session chose. */
const READ_SOFT: PermissionVerdict = {
  allow: false,
  reason: "the session asked to read or search something a prep may not read, and only that request was refused",
  retry: "Zaki does not allow reading that in a prep. Read only inside wiki/ and sources/web/, and index.md, by full path. Carry on without it.",
};
const TOOL_SOFT: PermissionVerdict = { allow: false, reason: TOOL_SOFT_REASON, retry: TOOL_NOT_ALLOWED_MESSAGE };

/** SRC-8 as ruled for a prep: only this request is refused. One text for every such tool, whether or not a question is recorded (run.ts). */
const UNRULED = {
  allow: false,
  reason: "the session asked for a tool nobody has ruled on, and only that request was refused",
  retry: "The user has not allowed that tool yet. Carry on without it and do not call it again.",
} as const;

/** Judges one permission request of a prep session (MTG-2). Never rejects: a check that cannot run refuses. */
export async function judgePrepPermission(request: PermissionRequest, scope: PrepScope, fs: WriteCheckFs = nodeWriteCheckFs): Promise<PermissionVerdict> {
  // The run id names the one folder the session may write in, so it must have a run id's shape.
  if (!runIdSchema.safeParse(scope.runId).success) return refuse("the prep was given a run id Zaki does not allow, so it approves nothing");
  if (request.kind !== "tool") {
    const kind = KINDS.includes(request.kind) ? `a ${request.kind} request` : "a request of a kind Zaki does not show";
    return refuse(`the session made ${kind}, which a prep never approves`);
  }
  const tool = request.name;
  if (request.provider === "claude" && WRITE_TOOLS.includes(tool)) return judgeWrite(tool, request.input?.file_path, scope, fs);
  if (request.provider === "claude" && READ_TOOLS.includes(tool)) {
    if (tool === "Read" && (await isResultFile(request.input?.file_path, scope, fs).catch(() => false))) return ALLOW;
    if (await isBrainRead(tool, request.input, scope, fs)) return ALLOW;
    return READ_SOFT;
  }
  const connector = await judgeConnectorTool(request, scope);
  if (connector !== null) return connector;
  return refuse(`the session asked to use ${SHOWN_NAME.test(tool) ? tool : "a tool whose name Zaki does not show"}, which a prep is never allowed`);
}

/** The connector rule: a verdict for a tool of a switched-on connector, or null for anything else. */
async function judgeConnectorTool(request: PermissionRequest, scope: PrepScope): Promise<PermissionVerdict | null> {
  const verdict = classifyConnectorTool(request, await scope.access.load(), null);
  if (verdict.kind === "approve") return ALLOW;
  if (verdict.kind === "soft") return TOOL_SOFT;
  if (verdict.kind === "ask") return { ...UNRULED, ask: { tool: verdict.tool, description: verdict.description } };
  return null;
}

/**
 * The characters a Glob pattern or a Grep glob may hold, as the learning run's: with no brace, bracket, "~", "\" or ":",
 * nothing can carry a ".." part or a full path past the check below.
 */
const PATTERN_CHARACTERS = /^[A-Za-z0-9._*?/-]+$/;
const isLocalPattern = (pattern: unknown) => typeof pattern === "string" && PATTERN_CHARACTERS.test(pattern) && !pattern.startsWith("/") && !pattern.split("/").includes("..");

/**
 * The brain rule: whether a Read, Glob or Grep names, by real path, something inside wiki/ or sources/web/, or a Read
 * names index.md. A Read of a file that is not there is approved when its folder is one of these: it reads nothing, and
 * a wrong guess at a page's name must not use up the run's soft refusals. Any doubt is no.
 */
async function isBrainRead(tool: string, input: PermissionRequest["input"], scope: PrepScope, fs: WriteCheckFs): Promise<boolean> {
  const target = tool === "Read" ? input?.file_path : input?.path;
  if (typeof target !== "string" || !isFullPath(target)) return false;
  if (tool === "Glob" && !isLocalPattern(input?.pattern)) return false;
  // Grep's pattern is a regular expression, never a path; its glob is a file pattern.
  if (tool === "Grep" && (typeof input?.pattern !== "string" || (input.glob !== undefined && !isLocalPattern(input.glob)))) return false;
  try {
    const realRoot = await fs.realpath(scope.zakiFolder);
    // No lookup of a path the session chose until its text is inside the Zaki folder (isNamedInside).
    if (!isNamedInside(target, [scope.zakiFolder, realRoot])) return false;
    const inBrain = (real: string) => BRAIN_FOLDERS.some((folder) => isInside(path.join(realRoot, ...folder), real));
    let real: string;
    try {
      real = await fs.realpath(target);
    } catch (error) {
      if (tool !== "Read" || !isMissing(error)) return false;
      // A link that points nowhere is there by lstat, and is refused.
      const absent = await fs.lstat(target).then(() => false, isMissing);
      return absent && inBrain(await fs.realpath(path.dirname(target)));
    }
    return inBrain(real) || (tool === "Read" && path.relative(path.join(realRoot, BRAIN_INDEX), real) === "");
  } catch {
    return false;
  }
}

async function judgeWrite(tool: string, filePath: unknown, scope: PrepScope, fs: WriteCheckFs): Promise<PermissionVerdict> {
  try {
    // Write only: the session creates its result file once; Edit, MultiEdit and NotebookEdit are never approved.
    if (tool === "Write" && (await isResultFile(filePath, scope, fs))) return ALLOW;
  } catch (error) {
    // Only the system code: an error's message names the path, which the session chose.
    return refuse(`the session asked to use ${tool} on a file Zaki could not check (${errorCode(error)})`);
  }
  return refuse(`the session asked to use ${tool} on a file that is not this run's result file, which a prep is never allowed`);
}

/** Whether a path is exactly this run's result file, by the shared check. Rejects when the check cannot run. */
async function isResultFile(filePath: unknown, scope: PrepScope, fs: WriteCheckFs): Promise<boolean> {
  // From the Zaki folder's real path down by name, so a run folder that is a link is refused.
  const realFolder = path.join(await fs.realpath(scope.zakiFolder), PREP_RUNS_FOLDER, scope.runId);
  return isOwnFile(filePath, PREP_RESULT_FILE, { folder: prepRunFolder(scope.zakiFolder, scope.runId), realFolder }, fs);
}

/**
 * The judge for one run: at most SOFT_REFUSALS_PER_RUN soft refusals let the session carry on; the next ends it (SRC-10).
 * The first request for each tool nobody has ruled on is not counted, for QUESTIONS_PER_RUN tools; a later tool is
 * counted and carries no question, which bounds the questions hostile text can raise in one prep.
 */
export function prepJudge(scope: PrepScope, fs: WriteCheckFs = nodeWriteCheckFs): (request: PermissionRequest) => Promise<PermissionVerdict> {
  let softRefusals = 0;
  const asked = new Set<string>();
  return async (request) => {
    const verdict = await judgePrepPermission(request, scope, fs);
    if (verdict.allow || !verdict.retry) return verdict;
    const { ask, ...unasked } = verdict;
    const known = ask !== undefined && asked.has(ask.tool);
    if (ask !== undefined && !known && asked.size < QUESTIONS_PER_RUN) {
      asked.add(ask.tool);
      return verdict;
    }
    softRefusals += 1;
    if (softRefusals > SOFT_REFUSALS_PER_RUN) return { allow: false, reason: SOFT_LIMIT_REASON };
    return known ? verdict : unasked;
  };
}

/** A refusal that also stops the session's turn. */
export function prepDenyResponse(): PermissionResponse {
  return { behavior: "deny", message: "Zaki's prep may only read the brain, use the connector tools you allowed and write its one result file.", interrupt: true };
}
