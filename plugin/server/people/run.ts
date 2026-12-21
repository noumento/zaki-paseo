// One people-research pull end to end (BT-6c/T-0298: PPL-1, PPL-2, PPL-3; critical paths 2, 4 and 5). The calendar
// pull calls it with the meetings to prepare and waits for it before it prepares the briefs (T-0301). The plugin picks
// the people (select.ts), starts one session that is given only names and email domains (request.ts) in its own fresh
// folder (work-folder.ts), judges every request it makes (permission.ts), and writes the notes itself from the one file
// the session leaves (result.ts, notes.ts). A person counts as looked up only once the notes are kept, or when the
// search worked and found nothing; anything else marks them failed, and they are due again at the next pull. Nothing
// logged or recorded here names a person.
import { randomBytes as cryptoRandomBytes } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { CalendarEvent } from "../../shared/calendar";
import { agentUsageSchema, type AgentUsage, newRunId } from "../../shared/gather";
import type { ZakiSettings } from "../../shared/settings";
import type { EnvLike } from "../env-guard";
import { errorCode } from "../gather/notes";
import { allowResponse } from "../permission-checks";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { describe, driveSession, failed as failedEnding } from "../session-loop";
import { appDataFor, type DryRunFolderResult, prepareResearchFolder, type PrepareResearchFolderInput, researchRunFolderFor } from "../work-folder";
import { keepResearchNotes } from "./notes";
import { createResearchJudge, researchDenyResponse } from "./permission";
import { buildResearchRequest, researchResultFile } from "./request";
import { parseResearchResult, type PersonResult } from "./result";
import { readPersonPages, type ResearchPerson, selectPeople } from "./select";
import { type PeopleState, readPeopleState, writePeopleState } from "./store";

type Paseo = PluginHandlerContext["paseo"];
/** The part of the handler context's `paseo` a people-research run uses. */
export type PeopleResearchPaseo = { agents: Pick<Paseo["agents"], "create"> };

export const PEOPLE_RESEARCH_TIME_LIMIT_MS = 10 * 60 * 1000;
const TIMEOUT_REASON = "the people research took longer than 10 minutes and was stopped";
const NO_RESULT = "the session left no result file Zaki could read";
const NOTES_NOT_KEPT = "the research notes could not be saved";
const STATE_NOT_SAVED = "who was looked up could not be saved";
const NOT_STARTED = "The people research did not start: ";
const STATE_UNREADABLE = NOT_STARTED + "Zaki's record of who it looked up could not be read.";
const MAX_RESULT_BYTES = 256 * 1024;

export interface PeopleResearchInput {
  /** The resolved Zaki folder, already checked by the folder rules (SET-3). */
  zakiFolder: string;
  settings: ZakiSettings;
  /** The meetings to prepare (meetingsToPrepare). */
  meetings: readonly CalendarEvent[];
}

export type PeopleResearchOutcome =
  /** "brain-unreadable": the folder of person pages, or a page in it, could not be read, so who is barely known is not known. */
  | { outcome: "skipped"; reason: "off" | "nobody-to-look-up" | "brain-unreadable" | "already-running" }
  /** Refused before any session, with a fixed sentence. */
  | { outcome: "refused"; message: string }
  /** Everyone asked about is due again. */
  | { outcome: "failed"; runId: string; reason: string; usage: AgentUsage | null }
  | { outcome: "finished"; runId: string; lookedUp: number; failed: number; notes: number; usage: AgentUsage | null };

export interface PeopleResearchDeps {
  now(): Date;
  randomBytes(count: number): Uint8Array;
  env: EnvLike;
  /** appDataFor's answer for this machine. */
  appData: string;
  timeLimitMs: number;
  log(line: string): void;
  pause(ms: number): Promise<void>;
  /** prepareResearchFolder in the running plugin. */
  prepareFolder(input: PrepareResearchFolderInput): Promise<DryRunFolderResult>;
  fs: StoreFs;
}

export interface PeopleResearchRunner {
  /** Never rejects. Resolves when the session has ended and what it found is kept. */
  run(input: PeopleResearchInput, paseo: PeopleResearchPaseo): Promise<PeopleResearchOutcome>;
}

export function createPeopleResearchRunner(deps: PeopleResearchDeps): PeopleResearchRunner {
  // Set before the first await of a run, so a second run in the same tick finds it.
  let inFlight = false;

  /** The session's result; null when it left none that is this run's own plain file. */
  async function readResult(folder: string, runId: string, count: number): Promise<PersonResult[] | null> {
    try {
      const read = await deps.fs.readFileNoFollow(researchResultFile(folder), MAX_RESULT_BYTES);
      if (!read.isFile || read.nlink !== 1 || read.bytes.length > MAX_RESULT_BYTES) return null;
      return parseResearchResult(read.bytes.toString("utf8"), runId, count);
    } catch {
      return null;
    }
  }

  async function begin(input: PeopleResearchInput, paseo: PeopleResearchPaseo): Promise<PeopleResearchOutcome> {
    const { zakiFolder, settings } = input;
    const state = await readPeopleState(zakiFolder, deps.fs);
    if (state === null) return { outcome: "refused", message: STATE_UNREADABLE };
    const brain = await readPersonPages(zakiFolder);
    if (!brain.ok) return { outcome: "skipped", reason: "brain-unreadable" };
    const { people, heldBack } = selectPeople({ meetings: input.meetings, brain: brain.value, state, now: deps.now() });
    if (heldBack > 0) deps.log(`zaki-paseo: people research left out ${heldBack} because a brain page about a person could not be read`);
    if (people.length === 0) return { outcome: "skipped", reason: heldBack > 0 ? "brain-unreadable" : "nobody-to-look-up" };

    const runId = newRunId(deps.now(), deps.randomBytes(4));
    // The request, and so every refusal it makes, comes before the folder is made.
    const built = buildResearchRequest({
      settings,
      runId,
      people: people.map(({ name, domain }) => ({ name, domain })),
      zakiFolder,
      cwd: researchRunFolderFor(deps.appData, runId),
      env: deps.env,
    });
    if (!built.ok) return { outcome: "refused", message: built.message };
    const prepared = await deps.prepareFolder({ zakiFolder, appData: deps.appData, runId, log: deps.log });
    if (!prepared.ok) return { outcome: "refused", message: prepared.message };

    let usage: AgentUsage | null = null;
    /** Writes what became of each person; false when it could not be written. */
    const record = async (results: readonly PersonResult[] | null): Promise<boolean> => {
      const at = deps.now().toISOString();
      const entries = people.map(({ email }, index): [string, PeopleState["people"][string]] => {
        const outcome = results?.[index].outcome ?? "failed";
        const before = state.people[email] ?? { lookedUpAt: null, failedAt: null, runId: null };
        // A failure keeps what an earlier look-up found.
        return [email, outcome === "failed" ? { ...before, failedAt: at } : { lookedUpAt: at, failedAt: null, runId: outcome === "found" ? runId : null }];
      });
      try {
        await writePeopleState(zakiFolder, { schema: 1, people: { ...state.people, ...Object.fromEntries(entries) }, lastRun: { runId, endedAt: at, usage } }, { fs: deps.fs, now: deps.now });
        return true;
      } catch (error) {
        deps.log(`zaki-paseo: people research ${runId}: ${STATE_NOT_SAVED} (${errorCode(error)})`);
        return false;
      }
    };
    const fail = async (reason: string): Promise<PeopleResearchOutcome> => {
      await record(null);
      return { outcome: "failed", runId, reason, usage };
    };

    let handle: Awaited<ReturnType<PeopleResearchPaseo["agents"]["create"]>>;
    try {
      handle = await paseo.agents.create(built.request);
    } catch (error) {
      return fail("the session could not be started: " + describe(error));
    }
    let results: PersonResult[] | null = null;
    const driven = await driveSession(handle, {
      runId,
      now: deps.now,
      timeLimitMs: deps.timeLimitMs,
      timeoutReason: TIMEOUT_REASON,
      pause: deps.pause,
      log: deps.log,
      judge: createResearchJudge({ runFolder: prepared.folder, realRunFolder: prepared.realFolder, people: people.length }),
      allowResponse,
      denyResponse: researchDenyResponse,
      onIdle: async () => {
        results = await readResult(prepared.realFolder, runId, people.length);
        return results === null ? failedEnding(NO_RESULT) : { status: "succeeded" as const, reason: null };
      },
    });
    const spent = agentUsageSchema.safeParse(driven.result?.final?.lastUsage);
    usage = spent.success ? spent.data : null;
    // Set only by a session that ended well. Read through a function: TypeScript cannot see that onIdle set it.
    const read = ((): PersonResult[] | null => results)();
    if (read === null) return fail(driven.ending.reason ?? NO_RESULT);

    const found = people.flatMap((person: ResearchPerson, index) => (read[index].outcome === "found" ? [{ person, findings: read[index].findings }] : []));
    if (found.length > 0 && !(await keepResearchNotes({ store: { zakiFolder, now: deps.now, fs: deps.fs }, runId, model: settings.models.prep, usage, found }))) return fail(NOTES_NOT_KEPT);
    if (!(await record(read))) return { outcome: "failed", runId, reason: STATE_NOT_SAVED, usage };
    const failed = read.filter((result) => result.outcome === "failed").length;
    return { outcome: "finished", runId, lookedUp: people.length - failed, failed, notes: found.reduce((sum, one) => sum + one.findings.length, 0), usage };
  }

  return {
    run: async (input, paseo) => {
      if (!input.settings.webLookup) return { outcome: "skipped", reason: "off" };
      if (inFlight) return { outcome: "skipped", reason: "already-running" };
      inFlight = true;
      try {
        return await begin(input, paseo);
      } catch (error) {
        return { outcome: "refused", message: NOT_STARTED + `something could not be checked (${errorCode(error)}).` };
      } finally {
        inFlight = false;
      }
    },
  };
}

/** The runner's dependencies in the running plugin. */
export function createPeopleResearchDeps(home: string): PeopleResearchDeps {
  return {
    now: () => new Date(),
    randomBytes: (count) => cryptoRandomBytes(count),
    env: process.env,
    appData: appDataFor(process.platform, home),
    timeLimitMs: PEOPLE_RESEARCH_TIME_LIMIT_MS,
    log: (line) => console.error(line),
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    prepareFolder: prepareResearchFolder,
    fs: nodeStoreFs,
  };
}
