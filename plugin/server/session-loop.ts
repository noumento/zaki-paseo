// One background session from creation to its archive (BT-2/T-0057, taken from the gather runner's
// loop of BT-1/T-0006 and T-0040: AGT-4, AGT-7, AGT-8, AGT-9). One deadline covers the whole run;
// a wait after an approval gets only the time left. Every permission request a wait shows is judged
// by the job's own rule before any is answered: if all pass, each is approved once; if any fails,
// every new one is refused and the run ends failed, unless every refusal carries a retry message
// (T-0079), when each is refused alone, the others are approved, and the session carries on. A refusal that
// carries an ask (T-0122, SRC-8) ends the run like any other: every new request is refused, each ask is handed
// to the job's onAsk to record, and the run ends with the ask's reason unless another refusal beside it gives
// its own. A request from another session ends the run
// before anything is judged. The session is archived exactly once, whatever happened. Recording the
// ending is the caller's.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { retryDenyResponse, type PermissionRequest, type PermissionResponse, type PermissionVerdict } from "./permission-checks";

type Paseo = PluginHandlerContext["paseo"];
export type AgentHandle = Awaited<ReturnType<Paseo["agents"]["create"]>>;
export type WaitResult = Awaited<ReturnType<AgentHandle["waitForFinish"]>>;

export interface Ending {
  status: "succeeded" | "failed" | "timed_out";
  reason: string | null;
}

export const PERMISSION_REASON = "the session asked for permission but Paseo showed no request to answer";
export const OTHER_SESSION_REASON = "Paseo reported a permission request for a session that is not this run's";
/** How long to pause when Paseo still shows a request the plugin has already answered. */
export const STALE_ANSWER_PAUSE_MS = 250;

/** A job's own idle ending (I) may carry more than Ending: a gather can end capped. */
export interface SessionLoopOptions<I = Ending> {
  runId: string;
  now(): Date;
  /** The whole run's time limit (AGT-7). */
  timeLimitMs: number;
  timeoutReason: string;
  pause(ms: number): Promise<void>;
  log(message: string): void;
  /** The job's own rule for one request (AGT-9). Never rejects: a check that cannot run refuses. */
  judge(request: PermissionRequest): Promise<PermissionVerdict>;
  allowResponse(): PermissionResponse;
  denyResponse(): PermissionResponse;
  /** The ending of a session that finished its turn, read from what it wrote (AGT-4). */
  onIdle(): Promise<I>;
  /**
   * Records one ask (T-0122, SRC-8) of a verdict that carries one. Optional: a job that never produces an ask
   * omits it. A rejection is logged and does not change the run's ending.
   */
  onAsk?(ask: { tool: string; description: string | null }): Promise<void>;
}

export interface SessionOutcome<I = Ending> {
  ending: I | Ending;
  /** The last wait's result, for its usage; null when no wait returned. */
  result: WaitResult | null;
}

export const failed = (reason: string): Ending => ({ status: "failed", reason });

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Waits for the session, answers its requests, and archives it once. Never rejects. */
export async function driveSession<I = Ending>(handle: AgentHandle, options: SessionLoopOptions<I>): Promise<SessionOutcome<I>> {
  async function interrupt() {
    try {
      await handle.reload();
    } catch (error) {
      options.log(`zaki-paseo: run ${options.runId} session not interrupted: ${describe(error)}`);
    }
  }

  /** Returns null when the run should wait again. */
  async function answerPermissions(result: WaitResult, answered: Set<string>): Promise<Ending | null> {
    const final = result.final;
    if (final === null || final.id !== handle.id) return failed(OTHER_SESSION_REASON);
    if (final.pendingPermissions.length === 0) return failed(PERMISSION_REASON);
    const fresh = final.pendingPermissions.filter((request) => !answered.has(request.id));
    if (fresh.length === 0) {
      // The answer is sent without waiting for Paseo to apply it, so a wait can still see it.
      await options.pause(STALE_ANSWER_PAUSE_MS);
      return null;
    }
    const verdicts = [];
    for (const request of fresh) verdicts.push(await options.judge(request));
    // A refusal with no retry message ends the run, with every request beside it refused. An ask is such a
    // refusal; a refusal beside it that is not an ask gives the run's reason (T-0122, Q3).
    const refusals = verdicts.flatMap((verdict) => (!verdict.allow && !verdict.retry ? [verdict] : []));
    if (refusals.length > 0) {
      for (const verdict of refusals) {
        if (verdict.ask === undefined) continue;
        try {
          await options.onAsk?.(verdict.ask);
        } catch (error) {
          options.log(`zaki-paseo: run ${options.runId} ask not recorded: ${describe(error)}`);
        }
      }
      for (const request of fresh) {
        await handle.respondToPermission({ requestId: request.id, response: options.denyResponse() });
      }
      return failed((refusals.find((verdict) => verdict.ask === undefined) ?? refusals[0]).reason);
    }
    for (const [index, request] of fresh.entries()) {
      const verdict = verdicts[index];
      if (verdict.allow) {
        await handle.respondToPermission({ requestId: request.id, response: options.allowResponse() });
      } else {
        // Only that request is refused (T-0079); the reason and message are the judge's fixed text.
        await handle.respondToPermission({ requestId: request.id, response: retryDenyResponse(verdict.retry ?? "") });
        options.log(`zaki-paseo: run ${options.runId} refused one request and the session carried on: ${verdict.reason}`);
      }
      answered.add(request.id);
    }
    return null;
  }

  async function endingOf(result: WaitResult): Promise<I | Ending> {
    switch (result.status) {
      case "idle":
        return options.onIdle();
      case "error":
        return failed("the session ended with an error: " + (result.error ?? "no error given"));
      case "timeout":
        await interrupt();
        return { status: "timed_out", reason: options.timeoutReason };
      default:
        return failed("the session ended in an unknown state: " + String((result as WaitResult).status));
    }
  }

  let ending: I | Ending | null = null;
  let result: WaitResult | null = null;
  // One deadline for the whole run (AGT-7): a wait after an approval gets only the time left.
  const deadline = options.now().getTime() + options.timeLimitMs;
  const answered = new Set<string>();
  try {
    while (ending === null) {
      const remaining = deadline - options.now().getTime();
      if (remaining <= 0) {
        // Paseo reads a wait limit of 0 or less as no limit at all, so it is never sent.
        await interrupt();
        ending = { status: "timed_out", reason: options.timeoutReason };
        break;
      }
      result = await handle.waitForFinish(remaining);
      ending = result.status === "permission" ? await answerPermissions(result, answered) : await endingOf(result);
    }
  } catch (error) {
    await interrupt();
    ending = failed("lost contact with the session: " + describe(error));
  }
  try {
    await handle.archive();
  } catch (error) {
    options.log(`zaki-paseo: run ${options.runId} session not archived: ${describe(error)}`);
  }
  return { ending, result };
}
