// The compile's result file (BT-2/T-0076: CMP-2, AGT-4). Before the session the plugin makes a new
// folder compile-runs/{run id}/ for it; the compile skill writes result.json there last; when the
// session ends idle the plugin reads it strictly. A missing, linked, oversized or malformed file, or
// one naming another compile, fails the run, so the ledger is not advanced. Every reason is a fixed
// sentence or a system code: none of the file's text, and no path, reaches the record or the log.
import { lstat, mkdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { COMPILE_RESULT_FILE, COMPILE_RESULTS_FOLDER, compileResultSchema } from "../../shared/compile-result";
import { runIdSchema } from "../../shared/gather";
import { errorCode } from "../gather/notes";
import { failed, type Ending } from "../session-loop";

/** A result file larger than this is not read (TRD Part E global parameters: 256 KiB, T-0088). */
export const MAX_RESULT_BYTES = 256 * 1024;

/** A compile's idle ending: its verdict, and the result file's tasks and projects values when it has them (T-0088, T-0103). */
export type CompileEnding = Ending & { tasks?: unknown; projects?: unknown };

const NO_RESULT = "the session wrote no result file, so the compile did not finish";
const NOT_FILE = "the result file is not a plain file";
const TOO_LARGE = "the result file is too large to read";
const NOT_JSON = "the result file is not valid JSON";
const BAD_FORMAT = "the result file does not match the expected format";
const OTHER_RUN = "the result file names another compile";
const FOLDER_EXISTS = "the compile's result folder already exists";
const FOLDER_LINKED = "the compile's result folder is not a plain folder inside the Zaki folder";
const BAD_RUN_ID = "the compile's run id is not valid";

export function compileResultFolder(zakiFolder: string, runId: string): string {
  return path.join(zakiFolder, COMPILE_RESULTS_FOLDER, runId);
}

export function compileResultPath(zakiFolder: string, runId: string): string {
  return path.join(compileResultFolder(zakiFolder, runId), COMPILE_RESULT_FILE);
}

/**
 * Makes compile-runs/{run id} one level at a time; each level's real path must be exactly where the
 * plugin named it, so a linked level is refused before the next is made. The run's folder itself
 * must be new, so no file an earlier session left there is ever read. Returns why not, or null.
 */
export async function makeResultFolder(zakiFolder: string, runId: string): Promise<string | null> {
  if (!runIdSchema.safeParse(runId).success) return BAD_RUN_ID;
  const levels = [COMPILE_RESULTS_FOLDER, runId];
  try {
    const realRoot = await realpath(zakiFolder);
    for (let index = 0; index < levels.length; index++) {
      const current = path.join(zakiFolder, ...levels.slice(0, index + 1));
      try {
        await mkdir(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (index === levels.length - 1) return FOLDER_EXISTS;
      }
      const expected = path.join(realRoot, ...levels.slice(0, index + 1));
      if (path.relative(expected, await realpath(current)) !== "") return FOLDER_LINKED;
    }
  } catch (error) {
    return `the compile's result folder could not be made (${errorCode(error)})`;
  }
  return null;
}

/** The ending of a compile session that finished its turn, read from the result file it wrote last. */
export async function endingFromResult(zakiFolder: string, runId: string): Promise<CompileEnding> {
  const file = compileResultPath(zakiFolder, runId);
  let text: string;
  try {
    const stats = await lstat(file);
    // lstat never follows a link; a file with a second name is refused like a link.
    if (!stats.isFile() || stats.nlink !== 1) return failed(NOT_FILE);
    if (stats.size > MAX_RESULT_BYTES) return failed(TOO_LARGE);
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return failed(NO_RESULT);
    return failed(`the result file could not be read (${errorCode(error)})`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return failed(NOT_JSON);
  }
  const parsed = compileResultSchema.safeParse(value);
  if (!parsed.success) return failed(BAD_FORMAT);
  // Checked against the plugin's own run id, never the file's.
  if (parsed.data.run_id !== runId) return failed(OTHER_RUN);
  // The tasks value rides along unparsed; it never changes the verdict. The plugin parses and checks
  // it only once the compile is recorded succeeded (TSK-2).
  const ending: CompileEnding = { status: "succeeded", reason: null };
  if (parsed.data.tasks !== undefined) ending.tasks = parsed.data.tasks;
  if (parsed.data.projects !== undefined) ending.projects = parsed.data.projects;
  return ending;
}
