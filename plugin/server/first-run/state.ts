// BT-5c/T-0139 (UI-14): first-run.step, the step he is on, answered from the Zaki folder's state alone, with no
// stored flag of its own, so leaving and coming back lands on the same step. Read-only: it writes nothing and
// creates nothing. Each fact is read only when the step depends on it, in this order:
//   1. the folder check (setup.status): refused or failed refuses with its sentence;
//   2. any tool ever read: any cursor file in state/cursors that readCursor accepts (checked BEFORE "set up" and the
//      switches, so a folder that was read never goes back to step 1 or 2: a file setup would add again after a
//      plugin update is the status page's business, not first run's; red-team rt1 B1);
//   3. not read: not set up is "set-up"; else the connectors file as it is on disk (never seeded here): none
//      switched on is "tools", else "reading";
//   4. read: "kinds" while no Suggest kinds of page run has finished (BT-5d/T-0170: its folder holds a result file
//      the runner takes and the suggestions step can use; a bare run folder is a run that failed, timed out or was
//      cut off by a restart), one is going, or a suggestion is open; else "done".
// A fact it needs that cannot be read refuses with a fixed sentence, never "done".
import path from "node:path";
import { RUN_ID_PATTERN, SOURCE_ID_PATTERN } from "../../shared/gather";
import { FIRST_RUN_REFUSALS, type FirstRunRefusalReason, type FirstRunStepOutput, firstRunStepRpc } from "../../shared/first-run-rpc";
import { checkOnboardingResult } from "../../shared/onboarding-result";
import { ONBOARDING_RESULT_FILE, ONBOARDING_RESULTS_FOLDER } from "../../shared/onboarding-rpc";
import { readConnectors } from "../connectors/store";
import { readCursor } from "../gather/cursor";
import { MAX_ONBOARDING_RESULT_BYTES } from "../onboarding/run";
import { readSuggestions } from "../onboarding/suggestions";
import { isRefusal, openStateDir, type RunsStoreDeps, type StoreFs } from "../runs-store";
import type { StatusResult } from "../setup";

export interface FirstRunDeps {
  /** The folder check, as setup.status answers it. */
  setupStatus: () => Promise<StatusResult>;
  fs: StoreFs;
  /** Whether a Suggest kinds of page run is going in this plugin process. */
  onboardingRunning: () => Promise<boolean>;
  now: () => Date;
}

const refuse = (reason: FirstRunRefusalReason): FirstRunStepOutput => ({ ok: false, reason, message: FIRST_RUN_REFUSALS[reason] } as FirstRunStepOutput);

/** True when a cursor file readCursor accepts exists; null when none does but one was refused (or the folder cannot be used). */
async function anyToolRead(store: RunsStoreDeps): Promise<boolean | null> {
  let names: string[];
  try {
    const dir = await openStateDir(store, "cursors", false);
    if (isRefusal(dir)) return null;
    if (dir === null) return false;
    names = await store.fs.readdir(dir);
  } catch {
    return null;
  }
  let refused = false;
  for (const name of [...names].sort()) {
    // Only a {source id}.json name is a cursor file; anything else (a leftover .json.tmp included) records no read.
    const source = name.endsWith(".json") ? name.slice(0, -".json".length) : "";
    if (!SOURCE_ID_PATTERN.test(source)) continue;
    const cursor = await readCursor(store, source);
    if (cursor.ok && cursor.cursor !== null) return true;
    if (!cursor.ok) refused = true;
  }
  return refused ? null : false;
}

/**
 * BT-5d/T-0170: whether one run's result file is one the runner takes as finished and the suggestions step can
 * use: a plain file with one name, in the run's own folder by real path, within the cap, in the result shape
 * with this run's id. Anything else, an unreadable file included, is a run that did not finish.
 */
async function runFinished(realFolder: string, folder: string, runId: string, fs: StoreFs): Promise<boolean> {
  try {
    const file = path.join(folder, runId, ONBOARDING_RESULT_FILE);
    if (path.relative(path.join(realFolder, runId), await fs.realpath(path.join(folder, runId))) !== "") return false;
    const stats = await fs.lstat(file);
    if (!stats.isFile() || stats.nlink !== 1) return false;
    const opened = await fs.readFileNoFollow(file, MAX_ONBOARDING_RESULT_BYTES + 1);
    if (!opened.isFile || opened.nlink !== 1 || opened.bytes.length > MAX_ONBOARDING_RESULT_BYTES) return false;
    return checkOnboardingResult(opened.bytes.toString("utf8"), runId, []).ok;
  } catch {
    return false;
  }
}

/** True when a run in onboarding-runs finished (runFinished); null when it is not the Zaki folder's own folder. */
async function anyKindsRunFinished(zakiFolder: string, fs: StoreFs): Promise<boolean | null> {
  const folder = path.join(zakiFolder, ONBOARDING_RESULTS_FOLDER);
  let realFolder: string;
  let names: string[];
  try {
    let real: string;
    try {
      real = await fs.realpath(folder);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
    // Exactly where the plugin names it, through no link (as makeRunFolder requires).
    realFolder = path.join(await fs.realpath(zakiFolder), ONBOARDING_RESULTS_FOLDER);
    if (path.relative(realFolder, real) !== "") return null;
    names = await fs.readdir(folder);
  } catch {
    return null;
  }
  for (const name of [...names].sort()) {
    if (RUN_ID_PATTERN.test(name) && (await runFinished(realFolder, folder, name, fs))) return true;
  }
  return false;
}

export async function firstRunStep(deps: FirstRunDeps): Promise<FirstRunStepOutput> {
  const setup = await deps.setupStatus();
  if (setup.state !== "ok") return { ok: false, reason: "folder", message: setup.message };
  const zakiFolder = setup.folder;
  const read = await anyToolRead({ zakiFolder, fs: deps.fs, now: deps.now });
  if (read === null) return refuse("reads-unreadable");
  if (!read) {
    if (!setup.setUp) return { ok: true, step: "set-up" };
    const connectors = await readConnectors(zakiFolder, deps.fs);
    if (connectors.status === "unreadable") return refuse("tools-unreadable");
    return { ok: true, step: connectors.switchedOn.length === 0 ? "tools" : "reading" };
  }
  const ran = await anyKindsRunFinished(zakiFolder, deps.fs);
  if (ran === null) return refuse("kinds-unreadable");
  if (!ran || (await deps.onboardingRunning())) return { ok: true, step: "kinds" };
  const suggestions = await readSuggestions(zakiFolder, deps.fs);
  if (!suggestions.ok) return refuse("suggestions-unreadable");
  return { ok: true, step: suggestions.suggestions.some((entry) => entry.status === "open") ? "kinds" : "done" };
}

export function createFirstRunHandler(deps: FirstRunDeps) {
  return async (input: unknown): Promise<FirstRunStepOutput> => {
    // Parsed here whatever the caller's type says: the schema is the clearance boundary.
    firstRunStepRpc.input.parse(input);
    return firstRunStep(deps);
  };
}
