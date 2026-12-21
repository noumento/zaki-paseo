// One meeting's prep end to end (BT-6c/T-0300: MTG-2, MTG-3, MTG-5; the onboarding runner's pattern, onboarding/run.ts).
// Before the session the plugin checks the permission settings and the prep skill byte for byte, reads her switches and
// rulings, prepares the work folder and makes the run's own folder. The session's requests are answered by the prep
// judge through the shared session loop. When it ends, the result file is checked and the brief kept; whatever goes
// wrong, the last good brief stays and the failure is recorded beside it. A prep refused before a session exists is not
// recorded against the meeting: its cause is not the meeting. Which meetings to prepare, and how many at once, is the
// caller's (T-0301). That a meeting is being prepared is known in memory only, so a restart never leaves it stuck.
import { randomBytes as cryptoRandomBytes } from "node:crypto";
import { lstat } from "node:fs/promises";
import path from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { type CalendarEvent, meetingKey, type MeetingRef, meetingRefOf } from "../../shared/calendar";
import { CONNECTORS_UNREADABLE } from "../../shared/connectors";
import { type AgentUsage, agentUsageSchema, newRunId } from "../../shared/gather";
import type { ZakiSettings } from "../../shared/settings";
import { type ConnectorsStoreDeps, loadConnectors, recordAsk } from "../connectors/store";
import type { EnvLike } from "../env-guard";
import { errorCode } from "../gather/notes";
import { checkTemplateGuardrails } from "../guardrails";
import { allowResponse } from "../permission-checks";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { type AgentHandle, describe, driveSession, type Ending, failed } from "../session-loop";
import { CLAUDE_SETTINGS_PATH } from "../templates/claude-settings";
import { PREP_SKILL_PATH } from "../templates/prep-skill";
import { withTaskWriteLock } from "../tasks/lock";
import { appDataFor, prepareWorkFolder, type WorkFolderResult } from "../work-folder";
import { prepDenyResponse, prepJudge } from "./permission";
import { allowedTools, buildPrepRequest } from "./request";
import { makePrepRunFolder, type PrepResult, readPrepResult } from "./result";
import { briefFileStem, recordFailure, writeBrief } from "./store";
import { suggestMeetingTasks } from "./suggest";

/** The part of the handler context's `paseo` a prep uses. */
export type PrepPaseo = { agents: Pick<PluginHandlerContext["paseo"]["agents"], "create"> };

export const PREP_TIME_LIMIT_MS = 10 * 60 * 1000;
const PREP_TIMEOUT_REASON = "the prep took longer than 10 minutes and was stopped";
/** The files a prep's guarantees rest on: the permission rules and the prep skill. */
export const PREP_GUARDRAIL_PATHS: readonly string[] = [CLAUDE_SETTINGS_PATH, PREP_SKILL_PATH];

/** Why a prep was refused before its session existed. */
export type PrepRefusalCause = "guardrails" | "connectors" | "work-folder" | "request" | "run-folder" | "error";

export type PrepOutcome =
  | { started: false; reason: "already-preparing"; message: string }
  | { started: false; reason: "refused"; cause: PrepRefusalCause; message: string }
  | {
      started: true;
      runId: string;
      status: "succeeded" | "failed" | "timed_out";
      reason: string | null;
      /** The session asked for a tool nobody has ruled on, and the question is on her Zaki screen. Its brief may still be kept. */
      waitingForAnswer: boolean;
      /** For MTG-6; null when Paseo reported none. */
      usage: AgentUsage | null;
      durationMs: number;
    };

export interface PrepRunnerDeps {
  now(): Date;
  randomBytes(count: number): Uint8Array;
  env: EnvLike;
  /** The file operations the brief's store uses. */
  storeFs: StoreFs;
  timeLimitMs: number;
  /** Her time zone; the machine's when left out. */
  timeZone?: string;
  log(line: string): void;
  pause(ms: number): Promise<void>;
  /** Why the folder's guardrail files do not allow a prep, or null when they do. */
  checkGuardrails(zakiFolder: string): Promise<string | null>;
  /**
   * SRC-12: makes and checks the work folder, outside the Zaki folder, the session starts in. `part` names the meeting's
   * own folder: a session reads inside its folder without asking, so two preps never share one.
   */
  prepareWorkFolder(zakiFolder: string, part: string): Promise<WorkFolderResult>;
}

export interface PrepRunner {
  /** Prepares one meeting and resolves when its prep has ended. Never rejects. */
  prepare(input: { zakiFolder: string; settings: ZakiSettings; event: CalendarEvent }, paseo: PrepPaseo): Promise<PrepOutcome>;
  isPreparing(meeting: MeetingRef): boolean;
}

export function createPrepRunner(deps: PrepRunnerDeps): PrepRunner {
  const preparing = new Set<string>();
  /** The log line holds the run's id, where there is one, and the cause alone. */
  function refused(cause: PrepRefusalCause, message: string, runId?: string): PrepOutcome {
    deps.log(`zaki-paseo: prep ${runId === undefined ? "" : `run ${runId} `}refused: ${cause}`);
    return { started: false, reason: "refused", cause, message };
  }

  async function prepareOne(input: Parameters<PrepRunner["prepare"]>[0], paseo: PrepPaseo): Promise<PrepOutcome> {
    const { zakiFolder, settings, event } = input;
    // The brief is as fresh as the moment its session began to read.
    const startedAt = deps.now();
    const guardrail = await deps.checkGuardrails(zakiFolder);
    if (guardrail !== null) return refused("guardrails", guardrail);
    const connectors: ConnectorsStoreDeps = { fs: nodeStoreFs, now: deps.now };
    const load = () => loadConnectors(zakiFolder, settings.sources, connectors);
    const view = await load();
    // With no connector switched on the prep still runs, on the brain alone.
    if (view.status !== "valid") return refused("connectors", CONNECTORS_UNREADABLE);
    const work = await deps.prepareWorkFolder(zakiFolder, briefFileStem(meetingRefOf(event)));
    if (!work.ok) return refused("work-folder", work.message);
    const runId = newRunId(startedAt, deps.randomBytes(4));
    const webNotes = await lstat(path.join(zakiFolder, "sources", "web")).then((stats) => stats.isDirectory(), () => false);
    const built = buildPrepRequest({ settings, event, runId, zakiFolder, cwd: work.folder, tools: allowedTools(view), webNotes, now: startedAt, timeZone: deps.timeZone, env: deps.env });
    if (!built.ok) return refused("request", built.message, runId);
    const folderProblem = await makePrepRunFolder(zakiFolder, runId);
    if (folderProblem !== null) return refused("run-folder", "The meeting prep did not start: " + folderProblem, runId);

    let ending: Ending;
    let result: PrepResult | null = null;
    let usage: AgentUsage | null = null;
    let waitingForAnswer = false;
    let handle: AgentHandle | null = null;
    try {
      handle = await paseo.agents.create(built.request);
      ending = failed("");
    } catch (error) {
      ending = failed("the session could not be started: " + describe(error));
    }
    if (handle !== null) {
      const recordQuestion = async (ask: { tool: string; description: string | null }) => {
        const recorded = await recordAsk(zakiFolder, { tool: ask.tool, job: "prep", description: ask.description }, connectors);
        if (recorded.ok) waitingForAnswer = true;
        else deps.log(`zaki-paseo: prep run ${runId} question not recorded: ${recorded.reason}`);
      };
      // One judge per run, so the limit on soft refusals counts this run only (SRC-10).
      const judge = prepJudge({ zakiFolder, runId, access: { own: null, load } });
      const outcome = await driveSession(handle, {
        runId,
        now: deps.now,
        timeLimitMs: deps.timeLimitMs,
        timeoutReason: PREP_TIMEOUT_REASON,
        pause: deps.pause,
        log: deps.log,
        judge: async (request) => {
          try {
            const verdict = await judge(request);
            // The question is recorded before the session is told of it. One that cannot be recorded changes nothing else.
            if (!verdict.allow && verdict.ask !== undefined) await recordQuestion(verdict.ask);
            return verdict;
          } catch (error) {
            return { allow: false, reason: "the request could not be checked: " + describe(error) };
          }
        },
        allowResponse,
        denyResponse: prepDenyResponse,
        onIdle: async (): Promise<Ending> => {
          result = await readPrepResult(zakiFolder, runId);
          return result.ok ? { status: "succeeded", reason: null } : failed(result.reason);
        },
      });
      ending = outcome.ending;
      usage = agentUsageSchema.safeParse(outcome.result?.final?.lastUsage).data ?? null;
    }

    const kept = result as PrepResult | null;
    if (ending.status === "succeeded" && kept?.ok) {
      try {
        await writeBrief(zakiFolder, { event, preparedAt: startedAt.toISOString(), brief: kept.brief, tasks: kept.tasks }, deps.storeFs);
      } catch (error) {
        ending = failed(`the brief could not be saved (${errorCode(error)})`);
      }
    }
    if (ending.status === "succeeded" && kept?.ok) {
      // MTG-4: while the meeting still counts as being prepared, so its brief never shows without its suggestions. It never
      // rejects, and a task that could not be written changes nothing about the brief.
      const suggested = await suggestMeetingTasks({ zakiFolder, event, drafts: kept.tasks }, { lock: withTaskWriteLock, now: deps.now, randomBytes: deps.randomBytes, timeZone: deps.timeZone });
      const numbers = Object.entries(suggested).filter(([, count]) => count > 0);
      if (numbers.length > 0) deps.log(`zaki-paseo: prep run ${runId} tasks: ${numbers.map(([what, count]) => `${count} ${what}`).join(", ")}`);
    }
    const endedAt = deps.now();
    if (ending.status !== "succeeded") {
      try {
        await recordFailure(zakiFolder, meetingRefOf(event), endedAt.toISOString(), deps.storeFs);
      } catch (error) {
        deps.log(`zaki-paseo: prep run ${runId} failure not recorded (${errorCode(error)})`);
      }
    }
    const durationMs = endedAt.getTime() - startedAt.getTime();
    // Numbers only: nothing of the meeting or the brief goes to the log (MTG-6 reads these).
    const cost = usage === null ? "usage not known" : `${usage.inputTokens} input, ${usage.outputTokens} output tokens, ${usage.totalCostUsd} USD`;
    const dropped = kept?.ok ? `, ${kept.dropped.links} links and ${kept.dropped.tasks} task drafts dropped` : "";
    deps.log(`zaki-paseo: prep run ${runId} ${ending.status}: ${Math.round(durationMs / 1000)} s, ${cost}${dropped}`);
    return { started: true, runId, status: ending.status, reason: ending.reason, waitingForAnswer, usage, durationMs };
  }

  return {
    async prepare(input, paseo) {
      const key = meetingKey(meetingRefOf(input.event));
      if (preparing.has(key)) return { started: false, reason: "already-preparing", message: "Zaki is already preparing this meeting." };
      // Before the first await, so a second prep in the same tick finds it.
      preparing.add(key);
      try {
        return await prepareOne(input, paseo);
      } catch (error) {
        return refused("error", "The meeting prep did not start: " + describe(error));
      } finally {
        preparing.delete(key);
      }
    },
    isPreparing: (meeting) => preparing.has(meetingKey(meeting)),
  };
}

/** The runner's dependencies in the running plugin. */
export function createPrepDeps(home: string): PrepRunnerDeps {
  const log = (line: string) => console.error(line);
  return {
    now: () => new Date(),
    randomBytes: (count) => cryptoRandomBytes(count),
    env: process.env,
    storeFs: nodeStoreFs,
    timeLimitMs: PREP_TIME_LIMIT_MS,
    log,
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    checkGuardrails: (zakiFolder) => checkTemplateGuardrails(zakiFolder, PREP_GUARDRAIL_PATHS, { title: "Meeting prep", name: "meeting prep" }),
    prepareWorkFolder: (zakiFolder, part) => prepareWorkFolder({ zakiFolder, appData: appDataFor(process.platform, home), job: "prep", part, title: "Meeting prep", log }),
  };
}
