// One onboarding run end to end (BT-5/T-0114: ONB-6; the compile runner's pattern, compile/run.ts). One run
// at a time: a second start while one runs is refused with a sentence. Before the session the plugin checks
// that the permission settings file and the onboarding skill are byte-equal to their templates, reads the
// type list (ONB-1), builds the request and makes the run's own folder onboarding-runs/{run id}/. The plugin
// then answers the session's permission requests with the onboarding judge through the shared session
// loop; the first refusal ends the run as failed, apart from at most 3 soft refusals of decided connector tools and of reads
// other than of its own result file (BT-5b/T-0124 walk),
// and a connector tool with no ruling is recorded as an ask with the job onboarding (T-0122, ONB-11, SRC-8). A session that ends idle has succeeded only when it left result.json as a lone plain file within
// the size cap; its suggestions are then kept by server/onboarding/suggestions.ts (T-0115), and a result that
// cannot be kept ends the run failed. The latest run's ending is kept in memory for the status call. Nothing here reads what Claude remembers about the user (ONB-9).
import { randomBytes as cryptoRandomBytes } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import {
  ONBOARDING_RESULTS_FOLDER,
  onboardingInputSchema,
  onboardingStatusRpc,
  startOnboardingRpc,
  type OnboardingRun,
  type OnboardingStatusOutput,
  type StartOnboardingOutput,
} from "../../shared/onboarding-rpc";
import { newRunId, runIdSchema } from "../../shared/gather";
import type { ZakiSettings } from "../../shared/settings";
import { CONNECTORS_UNREADABLE } from "../../shared/connectors";
import { loadConnectors, recordAsk, type ConnectorsStoreDeps } from "../connectors/store";
import type { EnvLike } from "../env-guard";
import { resolveZakiFolder, type FolderCheck } from "../folder";
import { errorCode } from "../gather/notes";
import { checkTemplateGuardrails } from "../guardrails";
import { appDataFor, prepareWorkFolder, type WorkFolderResult } from "../work-folder";
import type { InstallFolder } from "../install-folder";
import { readTypeIds } from "../ontology/read";
import { allowResponse } from "../permission-checks";
import { nodeStoreFs } from "../runs-store";
import { describe, driveSession, failed, type AgentHandle, type Ending } from "../session-loop";
import { readZakiSettings, type ZakiSettingsHandle, type ZakiSettingsRead } from "../settings";
import { CLAUDE_SETTINGS_PATH } from "../templates/claude-settings";
import { ONBOARDING_SKILL_PATH } from "../templates/onboarding-skill";
import { onboardingDenyResponse, onboardingJudge, type OnboardingScope } from "./permission";
import { ingestOnboardingResult, type IngestResult } from "./suggestions";
import { buildOnboardingRequest, onboardingResultPath, type OnboardingRequestInput, type OnboardingRequestResult } from "./request";

type Paseo = PluginHandlerContext["paseo"];
/** The part of the handler context's `paseo` an onboarding run uses. */
export type OnboardingPaseo = { agents: Pick<Paseo["agents"], "create"> };

export interface OnboardingRunnerDeps {
  /** Reads the settings afresh (SET-2); called at the start of every run. */
  readSettings(): Promise<ZakiSettingsRead>;
  resolveFolder(settings: ZakiSettings): FolderCheck;
  buildRequest(input: OnboardingRequestInput): OnboardingRequestResult;
  now(): Date;
  randomBytes(count: number): Uint8Array;
  env: EnvLike;
  timeLimitMs: number;
  log(message: string): void;
  /** Why the folder's guardrail files do not allow a run, or null when they do. */
  checkGuardrails(zakiFolder: string): Promise<string | null>;
  /** SRC-12 (T-0126): makes and checks the working folder outside the Zaki folder the session starts in. */
  prepareWorkFolder(zakiFolder: string): Promise<WorkFolderResult>;
  /** The type ids the run must not suggest: the ontology reader's list (ONB-1), read at the run's start. */
  readTypes(zakiFolder: string): Promise<readonly string[]>;
  pause(ms: number): Promise<void>;
  /** ONB-7 (T-0115): keeps a succeeded run's suggestions; called only after a run ended succeeded. Never throws. */
  ingestResult(zakiFolder: string, runId: string): Promise<IngestResult>;
}

/** The onboarding time limit: as compile's (T-0114 Q3; Part G sets none). */
export const ONBOARDING_TIME_LIMIT_MS = 20 * 60 * 1000;
export const ONBOARDING_TIMEOUT_REASON = "the onboarding run took longer than 20 minutes and was stopped";
export const ALREADY_RUNNING = "An onboarding run is already going. Wait for it to finish before you start another.";
/** The files an onboarding run's guarantees rest on: the permission rules and the onboarding skill. */
export const ONBOARDING_GUARDRAIL_PATHS = [CLAUDE_SETTINGS_PATH, ONBOARDING_SKILL_PATH] as const;
/** A result file larger than this is not taken as finished (the compile result's cap). */
export const MAX_ONBOARDING_RESULT_BYTES = 256 * 1024;

const NO_RESULT = "the session wrote no result file, so the onboarding did not finish";
const NOT_FILE = "the result file is not a plain file";
const TOO_LARGE = "the result file is too large to read";
const FOLDER_EXISTS = "the onboarding run's folder already exists";
const FOLDER_LINKED = "the onboarding run's folder is not a plain folder inside the Zaki folder";
const BAD_RUN_ID = "the onboarding run's id is not valid";

export function checkOnboardingGuardrails(zakiFolder: string): Promise<string | null> {
  return checkTemplateGuardrails(zakiFolder, ONBOARDING_GUARDRAIL_PATHS, { title: "Onboarding", name: "onboarding" });
}

/**
 * Makes onboarding-runs/{run id} one level at a time; each level's real path must be exactly where the plugin
 * named it, so a linked level is refused before the next is made. The run's folder itself must be new, so no
 * file an earlier session left there is ever taken as this run's. Returns why not, or null. (A copy of the
 * compile's makeResultFolder with onboarding wording.)
 */
export async function makeRunFolder(zakiFolder: string, runId: string): Promise<string | null> {
  if (!runIdSchema.safeParse(runId).success) return BAD_RUN_ID;
  const levels = [ONBOARDING_RESULTS_FOLDER, runId];
  try {
    const realRoot = await realpath(zakiFolder);
    for (let index = 0; index < levels.length; index++) {
      const current = path.join(zakiFolder, ...levels.slice(0, index + 1));
      try {
        await mkdir(current);
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
        if (index === levels.length - 1) return FOLDER_EXISTS;
      }
      const expected = path.join(realRoot, ...levels.slice(0, index + 1));
      if (path.relative(expected, await realpath(current)) !== "") return FOLDER_LINKED;
    }
  } catch (error) {
    return `the onboarding run's folder could not be made (${errorCode(error)})`;
  }
  return null;
}

/** The ending of a session that finished its turn: succeeded only when it left its result file. */
async function endingFromResultFile(zakiFolder: string, runId: string): Promise<Ending> {
  try {
    const stats = await lstat(onboardingResultPath(zakiFolder, runId));
    // lstat never follows a link; a file with a second name is refused like a link.
    if (!stats.isFile() || stats.nlink !== 1) return failed(NOT_FILE);
    if (stats.size > MAX_ONBOARDING_RESULT_BYTES) return failed(TOO_LARGE);
    return { status: "succeeded", reason: null };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return failed(NO_RESULT);
    return failed(`the result file could not be checked (${errorCode(error)})`);
  }
}

export interface OnboardingRunner {
  startOnboarding(input: unknown, paseo: OnboardingPaseo): Promise<StartOnboardingOutput>;
  onboardingStatus(input: unknown): Promise<OnboardingStatusOutput>;
  /** Resolves once the current run, if any, has ended. */
  settled(): Promise<void>;
}

export function createOnboardingRunner(deps: OnboardingRunnerDeps): OnboardingRunner {
  // The run in flight, registered before the first await of a start, so a second start in the same tick finds it.
  let inFlight: Promise<void> | null = null;
  let last: OnboardingRun | null = null;

  const end = (runId: string, ending: Ending) => {
    last = { runId, status: ending.status, reason: ending.reason, suggestions: null };
  };

  /** A succeeded run's result is read only now; the run stays in flight until its suggestions are kept. */
  async function keepSuggestions(runId: string, ending: Ending, zakiFolder: string) {
    if (ending.status !== "succeeded") return end(runId, ending);
    const kept = await deps.ingestResult(zakiFolder, runId);
    if (!kept.ok) return end(runId, failed(kept.reason));
    last = { runId, status: "succeeded", reason: null, suggestions: { kept: kept.kept, dropped: kept.dropped } };
  }

  async function runToEnd(handle: AgentHandle, scope: OnboardingScope, connectors: ConnectorsStoreDeps) {
    // One judge per run, so the cap on soft refusals counts this run only (SRC-10).
    const judge = onboardingJudge(scope);
    const outcome = await driveSession(handle, {
      runId: scope.runId,
      now: deps.now,
      timeLimitMs: deps.timeLimitMs,
      timeoutReason: ONBOARDING_TIMEOUT_REASON,
      pause: deps.pause,
      log: deps.log,
      judge: async (request) => {
        try {
          return await judge(request);
        } catch (error) {
          return { allow: false, reason: "the request could not be checked: " + describe(error) };
        }
      },
      allowResponse,
      denyResponse: onboardingDenyResponse,
      onIdle: () => endingFromResultFile(scope.zakiFolder, scope.runId),
      // SRC-8: a fault is logged, and the run still ends waiting for his answer.
      onAsk: async (ask) => {
        const recorded = await recordAsk(scope.zakiFolder, { tool: ask.tool, job: "onboarding", description: ask.description }, connectors);
        if (!recorded.ok) deps.log(`zaki-paseo: onboarding run ${scope.runId} ask not recorded: ${recorded.reason}`);
      },
    });
    await keepSuggestions(scope.runId, outcome.ending, scope.zakiFolder);
  }

  /** Everything up to the session's creation; on success the run continues detached. */
  async function begin(paseo: OnboardingPaseo, detach: (done: Promise<void>) => void): Promise<StartOnboardingOutput> {
    const refuse = (message: string): StartOnboardingOutput => ({ ok: false, message });
    const read = await deps.readSettings();
    if (!read.ok) return refuse(read.message);
    const settings = read.settings;
    const where = deps.resolveFolder(settings);
    if (!where.ok) return refuse(where.message);
    const folder = where.folder;
    const guardrail = await deps.checkGuardrails(folder);
    if (guardrail !== null) return refuse(guardrail);
    // ONB-1: the type list, read afresh for this run only.
    const existingTypes = await deps.readTypes(folder);
    // ONB-11, SRC-4: the connectors the prompt names are his switches, read afresh for this run; a file it cannot
    // use switches everything off, so the run is refused.
    const connectors: ConnectorsStoreDeps = { fs: nodeStoreFs, now: deps.now };
    const store = await loadConnectors(folder, settings.sources, connectors);
    if (store.status !== "valid") return refuse(CONNECTORS_UNREADABLE);
    // SRC-12 (T-0126): before the run folder or a session exists, so a refused folder leaves nothing behind.
    const work = await deps.prepareWorkFolder(folder);
    if (!work.ok) return refuse(work.message);
    const runId = newRunId(deps.now(), deps.randomBytes(4));
    const built = deps.buildRequest({ settings, runId, zakiFolder: folder, cwd: work.folder, existingTypes, connectors: store.switchedOn, now: deps.now(), env: deps.env });
    if (!built.ok) return refuse(built.message);
    // The folder the session writes its result file in, new for this run.
    const folderProblem = await makeRunFolder(folder, runId);
    if (folderProblem !== null) return refuse("The onboarding did not start: " + folderProblem);
    // ONB-11, SRC-4: his switches and rulings, read afresh at every decision; the settings' source list only
    // seeds a missing connectors file (SRC-5).
    const scope: OnboardingScope = { zakiFolder: folder, runId, access: { own: null, load: () => loadConnectors(folder, settings.sources, connectors) } };
    let handle: AgentHandle;
    try {
      handle = await paseo.agents.create(built.request);
    } catch (error) {
      const reason = "the session could not be started: " + describe(error);
      end(runId, failed(reason));
      return refuse("The onboarding did not start: " + reason);
    }
    last = { runId, status: "running", reason: null, suggestions: null };
    detach(runToEnd(handle, scope, connectors));
    return { ok: true, runId };
  }

  async function startOnboarding(input: unknown, paseo: OnboardingPaseo): Promise<StartOnboardingOutput> {
    onboardingInputSchema.parse(input);
    if (inFlight) return { ok: false, message: ALREADY_RUNNING };
    let release: () => void = () => {};
    const entry = new Promise<void>((resolve) => (release = resolve));
    inFlight = entry;
    let detached = false;
    const clear = () => {
      if (inFlight === entry) inFlight = null;
      release();
    };
    return begin(paseo, (done) => {
      detached = true;
      void done
        .catch((error) => deps.log("zaki-paseo: onboarding run stopped: " + describe(error)))
        .finally(clear);
    })
      .catch((error): StartOnboardingOutput => ({ ok: false, message: "The onboarding did not start: " + describe(error) }))
      .finally(() => {
        if (!detached) clear();
      });
  }

  async function onboardingStatus(input: unknown): Promise<OnboardingStatusOutput> {
    onboardingInputSchema.parse(input);
    return { ok: true, running: inFlight !== null, last };
  }

  return {
    startOnboarding,
    onboardingStatus,
    settled: async () => {
      await inFlight;
    },
  };
}

const NO_PLUGIN_ROOT = "Zaki could not find the plugin's own folder, so it cannot check that the Zaki folder setting is safe.";

/** The runner's dependencies in the running plugin: settings read fresh, the real folder rules. */
export function createOnboardingDeps(settings: ZakiSettingsHandle, pluginRoot: () => InstallFolder, home: string): OnboardingRunnerDeps {
  return {
    readSettings: () => readZakiSettings(settings),
    resolveFolder: (current) => {
      const root = pluginRoot();
      return root.ok
        ? resolveZakiFolder(current.folder, { home, pluginRoot: root.root })
        : { ok: false, message: `${NO_PLUGIN_ROOT} ${root.reason}` };
    },
    buildRequest: buildOnboardingRequest,
    now: () => new Date(),
    randomBytes: (count) => cryptoRandomBytes(count),
    env: process.env,
    timeLimitMs: ONBOARDING_TIME_LIMIT_MS,
    log: (line) => console.error(line),
    checkGuardrails: checkOnboardingGuardrails,
    prepareWorkFolder: (folder) =>
      prepareWorkFolder({ zakiFolder: folder, appData: appDataFor(process.platform, home), job: "onboarding", title: "Onboarding", log: (line) => console.error(line) }),
    readTypes: readTypeIds,
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    ingestResult: (zakiFolder, runId) => ingestOnboardingResult(zakiFolder, runId, MAX_ONBOARDING_RESULT_BYTES),
  };
}

/** Registers the onboarding start and status calls; the handler's own `paseo` starts the session. */
export function registerOnboardingRpcs(server: Pick<PluginServerContext, "handle">, runner: OnboardingRunner): void {
  server.handle(startOnboardingRpc, (input, context) => runner.startOnboarding(input, context.paseo));
  server.handle(onboardingStatusRpc, (input) => runner.onboardingStatus(input));
}
