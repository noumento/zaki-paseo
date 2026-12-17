// One prepare run end to end (BT-5i/T-0268: TRU-4, TRU-5, NFR-8 (PRD); critical paths 1, 2 and 5). T-0261 built the
// run folder (work-folder.ts, preparePrepareFolder), the request (request.ts) and the judge (permission.ts); this
// gathers the copies, makes the folder and drives the session. One run at a time per runner. It keeps no run record,
// no daily cap and no retry rule (T-0269 decides when a run starts). When the session ends idle it calls copy-back
// (copy.ts, T-0262), which reads the task and its kind of work afresh before any file lands in drafts/.
//
// The order inside a run, every refusal before any folder or session: a second run while one is in flight is refused
// before the first await; the task id's shape, before any path is built; the task, which must be in To do and have a
// kind of work; that kind of work's page, which must be on, at finished work, and carry a trust_set line, the time he
// set the level himself (a page at check-ins or finished work with none counts as never set: T-0253 rt1 S1); a task
// kept on or after that time, with no drafts yet (T-0262: a task with no kept time is never prepared); the style
// file when there is one; the skill version he installed, if any; then the raw notes the task names.
//
// The copies come only from the plugin's own readers, never from a path the task or a session chose:
// - input/task.md, input/task-type.md and input/style.md are the plugin's serialization of what its store read, which
//   is byte for byte the file it wrote (the page and the style file parse only in their canonical form).
// - Each distinct note the task names, in order, as input/notes/note-{k}.md, read through readRunNote, the same
//   containment-checked reader as notes.read, and cut to at most 256 KiB, never inside a character. A note from a
//   source he switched off is skipped, by the predicate notes.read uses (sourceSwitch); a note of his own pages
//   (sources/pages/) is the one source with no switch and is copied. A note whose switches cannot be read, or that cannot be read, is skipped. Each skip logs one
//   fixed line and the run goes on: refusing the run would refuse that task every day (the orchestrator's rulings).
// - The installed version of the kind of work's approved skill, under .claude/skills/zaki-{slug}/, where it loads as a
//   skill (the Human's choice, 2026-12-14); preparePrepareFolder refuses one checkDraftFiles refuses.
// A store that refuses the style file, the skills state or the installed version refuses the run.
//
// The session is judged by judgePreparePermission with this run's own folder, under a 20-minute limit. When it ends
// idle, copy-back decides the ending: succeeded when the drafts landed, else failed with its sentence.
//
// Known gap (the orchestrator's ruling, 2026-12-15): sourceSwitch reads his switches through loadConnectors, which
// writes the connectors file when the Zaki folder has none, as notes.read does. Set up writes that file first (T-0177).
import { randomBytes as cryptoRandomBytes } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { agentUsageSchema, newRunId, type AgentUsage } from "../../shared/gather";
import type { ZakiSettings } from "../../shared/settings";
import { serializeStyleFile } from "../../shared/style";
import { serializeTaskTypePage } from "../../shared/task-types";
import { isTaskId, PAGE_NOTES_SOURCE, serializeTask, taskTypeOf } from "../../shared/tasks";
import type { EnvLike } from "../env-guard";
import { errorCode } from "../gather/notes";
import { readRunNote, sourceSwitch } from "../notes-read";
import { allowResponse, nodeWriteCheckFs, type WriteCheckFs } from "../permission-checks";
import { describe, driveSession, failed, type Ending, type WaitResult } from "../session-loop";
import { readSkillsState, readSkillVersion } from "../skills/store";
import { readStyle } from "../style/store";
import { readTaskType } from "../task-types/store";
import { readTask } from "../tasks/store";
import { appDataFor, preparePrepareFolder, prepareRunFolderFor, type DryRunFolderResult, type PreparePrepareFolderInput } from "../work-folder";
import { type CopyBackInput, type CopyBackResult, copyBack, draftsNamed, keptAfterLevel } from "./copy";
import { judgePreparePermission, prepareDenyResponse } from "./permission";
import { buildPrepareRequest, PREPARE_INPUT_MAX_BYTES, type PrepareInputFile, type PrepareSkill } from "./request";

type Paseo = PluginHandlerContext["paseo"];
/** The part of the handler context's `paseo` a prepare run uses. */
export type PreparePaseo = { agents: Pick<Paseo["agents"], "create"> };

/** The prepare run's time limit, as the dry run's and the learning run's. */
export const PREPARE_TIME_LIMIT_MS = 20 * 60 * 1000;
export const PREPARE_TIMEOUT_REASON = "the prepare run took longer than 20 minutes and was stopped";

export interface PrepareInput {
  /** The resolved Zaki folder, already checked by the folder rules (SET-3). */
  zakiFolder: string;
  settings: ZakiSettings;
  taskId: string;
}

/**
 * started false: refused before any folder or session, with a fixed sentence. started true: the run folder was made,
 * and the session's ending (a session that could not be created is a failed ending with no usage).
 */
export type PrepareOutcome =
  | { started: false; message: string }
  | { started: true; runId: string; runFolder: string; realRunFolder: string; ending: Ending; usage: AgentUsage | null; copied: CopyBackResult | null };

export interface PrepareRunnerDeps {
  now(): Date;
  randomBytes(count: number): Uint8Array;
  env: EnvLike;
  /** appDataFor's answer for this machine. */
  appData: string;
  timeLimitMs: number;
  log(line: string): void;
  pause(ms: number): Promise<void>;
  /** preparePrepareFolder in the running plugin. */
  prepareFolder(input: PreparePrepareFolderInput): Promise<DryRunFolderResult>;
  /** The file checks the judge uses; the real ones unless a test faults one. */
  judgeFs?: WriteCheckFs;
  /** copyBack in the running plugin (T-0262); called once, only when the session ended idle. */
  copyBack(input: CopyBackInput): Promise<CopyBackResult>;
}

export interface PrepareRunner {
  run(input: PrepareInput, paseo: PreparePaseo): Promise<PrepareOutcome>;
}

const NOT_STARTED = "The prepare run did not start: ";
const ALREADY = "A prepare run is already going. Wait for it to finish before you start another.";
const BAD_TASK_ID = NOT_STARTED + "the task id is not valid.";
const TASK_UNREAD = NOT_STARTED + "the task could not be read.";
const NOT_TODO = NOT_STARTED + "the task is not in To do.";
const UNTAGGED = NOT_STARTED + "the task has no kind of work.";
const PAGE_UNREAD = NOT_STARTED + "the kind of work's page could not be read.";
const OFF = NOT_STARTED + "the kind of work is turned off.";
const NOT_FINISHED = NOT_STARTED + "the kind of work is not at finished work.";
const NEVER_SET = NOT_STARTED + "he has not set the kind of work's level himself.";
const STYLE_UNREAD = NOT_STARTED + "the style file could not be read.";
const SKILLS_UNREAD = NOT_STARTED + "the skills could not be read.";
const SKILL_UNREAD = NOT_STARTED + "the approved skill could not be read.";
const KEPT_BEFORE = NOT_STARTED + "the task was kept before the kind of work's level was set.";
const HAS_DRAFTS = NOT_STARTED + "the task already has drafts.";
const COPY_THREW = "the drafts could not be copied back";

const TASK_FILE = "input/task.md";
const TASK_TYPE_FILE = "input/task-type.md";
const STYLE_FILE = "input/style.md";
const noteFile = (k: number) => `input/notes/note-${k}.md`;

const refused = (message: string): PrepareOutcome => ({ started: false, message });

/**
 * The longest start of a text whose UTF-8 is at most the cap, cut once on the bytes (rt1 S3: a cut re-measured per
 * character ran for seconds on a note that is not UTF-8). The cut backs off over continuation bytes to a character's
 * first byte, so no character is split.
 */
function withinCap(text: string): string {
  const encoded = Buffer.from(text, "utf8");
  if (encoded.length <= PREPARE_INPUT_MAX_BYTES) return text;
  let end = PREPARE_INPUT_MAX_BYTES;
  while (end > 0 && (encoded[end] & 0xc0) === 0x80) end -= 1;
  return encoded.subarray(0, end).toString("utf8");
}

function usageOf(result: WaitResult | null): AgentUsage | null {
  const parsed = agentUsageSchema.safeParse(result?.final?.lastUsage);
  return parsed.success ? parsed.data : null;
}

type Gathered = { ok: true; slug: string; inputs: PrepareInputFile[]; skill: PrepareSkill | null } | { ok: false; message: string };

export function createPrepareRunner(deps: PrepareRunnerDeps): PrepareRunner {
  // Set before the first await of a run, so a second run in the same tick finds it.
  let inFlight = false;
  // A log line that cannot be written never changes how a run ends.
  const log = (line: string) => {
    try {
      deps.log(line);
    } catch {
      // Nothing to do.
    }
  };

  /** The notes the task names, each distinct one once, in order; a skipped one logs one fixed line. */
  async function gatherNotes(input: PrepareInput, notes: readonly string[]): Promise<PrepareInputFile[]> {
    const copies: PrepareInputFile[] = [];
    const seen = new Set<string>();
    for (const [index, note] of notes.entries()) {
      if (seen.has(note)) continue;
      seen.add(note);
      const skip = (why: string) => log(`zaki-paseo: prepare run for ${input.taskId} skipped source ${index + 1}'s note: ${why}`);
      // The task's schema holds each note to sources/{source id}/{run id}/{note file name} (isTaskNotePath).
      const [, source, runId, fileName] = note.split("/");
      if (source !== PAGE_NOTES_SOURCE) {
        const on = await sourceSwitch(input.zakiFolder, input.settings.sources, source);
        if (on === "connectors-unreadable") {
          skip("its source's switch could not be checked");
          continue;
        }
        if (on !== "on") {
          skip("its source is switched off");
          continue;
        }
      }
      let read: Awaited<ReturnType<typeof readRunNote>>;
      try {
        read = await readRunNote({ root: input.zakiFolder, source, runId, fileName, capBytes: PREPARE_INPUT_MAX_BYTES });
      } catch {
        read = { ok: false, reason: "not-found" };
      }
      if (!read.ok) {
        skip("it could not be read");
        continue;
      }
      copies.push({ path: noteFile(copies.length + 1), content: withinCap(read.text) });
    }
    return copies;
  }

  /** Every check and every copy, before anything is made. */
  async function gather(input: PrepareInput): Promise<Gathered> {
    const fail = (message: string): Gathered => ({ ok: false, message });
    const task = await readTask(input.zakiFolder, input.taskId);
    if (!task.ok) return fail(TASK_UNREAD);
    if (task.task.status !== "todo") return fail(NOT_TODO);
    const slug = taskTypeOf(task.task);
    if (slug === null) return fail(UNTAGGED);
    const page = await readTaskType(input.zakiFolder, slug);
    if (!page.ok) return fail(PAGE_UNREAD);
    if (page.page.status !== "active") return fail(OFF);
    if (page.page.trust !== "finished-work") return fail(NOT_FINISHED);
    // TRU-1, T-0253 rt1 S1: only a level he set carries trust_set.
    if (page.page.trustSet === undefined) return fail(NEVER_SET);
    // TRU-4 (T-0262): only a task kept on or after he set the level, and only once.
    if (!keptAfterLevel(task.task, page.page)) return fail(KEPT_BEFORE);
    if (task.task.drafts !== undefined) return fail(HAS_DRAFTS);
    // rt1 S1: drafts/{task id} with no drafts key (a copy-back whose task write failed) would refuse the copy anyway.
    if (await draftsNamed(input.zakiFolder, input.taskId)) return fail(HAS_DRAFTS);
    const style = await readStyle(input.zakiFolder);
    if (!style.ok) return fail(STYLE_UNREAD);
    const state = await readSkillsState(input.zakiFolder);
    if (!state.ok) return fail(SKILLS_UNREAD);
    const installed = Object.hasOwn(state.state.skills, slug) ? state.state.skills[slug].installed : null;
    let skill: PrepareSkill | null = null;
    if (installed !== null) {
      const version = await readSkillVersion(input.zakiFolder, slug, installed);
      if (!version.ok) return fail(SKILL_UNREAD);
      skill = { slug, files: version.files.map((file) => ({ path: file.name, content: file.text })) };
    }
    const inputs: PrepareInputFile[] = [
      { path: TASK_FILE, content: serializeTask(task.task) },
      { path: TASK_TYPE_FILE, content: serializeTaskTypePage(page.page) },
      ...(style.style === null ? [] : [{ path: STYLE_FILE, content: serializeStyleFile(style.style) }]),
      ...(await gatherNotes(
        input,
        task.task.sources.map((found) => found.note),
      )),
    ];
    return { ok: true, slug, inputs, skill };
  }

  async function begin(input: PrepareInput, paseo: PreparePaseo): Promise<PrepareOutcome> {
    // Before any path is built from it.
    if (!isTaskId(input.taskId)) return refused(BAD_TASK_ID);
    const gathered = await gather(input);
    if (!gathered.ok) return refused(gathered.message);
    const runId = newRunId(deps.now(), deps.randomBytes(4));
    // rt1 S1: the request, and so every refusal it makes (an API key included), comes before the folder is made, so a
    // refused run leaves no copy of his files behind. Its folder is the one preparePrepareFolder makes for this run id.
    const built = buildPrepareRequest({
      settings: input.settings,
      runId,
      taskId: input.taskId,
      zakiFolder: input.zakiFolder,
      cwd: prepareRunFolderFor(deps.appData, runId),
      inputs: gathered.inputs.map((file) => file.path),
      skillSlug: gathered.skill?.slug ?? null,
      env: deps.env,
    });
    if (!built.ok) return refused(built.message);
    const prepared = await deps.prepareFolder({ zakiFolder: input.zakiFolder, appData: deps.appData, runId, inputs: gathered.inputs, skill: gathered.skill, log });
    if (!prepared.ok) return refused(prepared.message);
    let copied: CopyBackResult | null = null;
    const ran = (ending: Ending, usage: AgentUsage | null): PrepareOutcome => ({ started: true, runId, runFolder: prepared.folder, realRunFolder: prepared.realFolder, ending, usage, copied });
    let handle: Awaited<ReturnType<PreparePaseo["agents"]["create"]>>;
    try {
      handle = await paseo.agents.create(built.request);
    } catch (error) {
      return ran(failed("the session could not be started: " + describe(error)), null);
    }
    const scope = { zakiFolder: input.zakiFolder, runFolder: prepared.folder, realRunFolder: prepared.realFolder };
    const outcome = await driveSession(handle, {
      runId,
      now: deps.now,
      timeLimitMs: deps.timeLimitMs,
      timeoutReason: PREPARE_TIMEOUT_REASON,
      pause: deps.pause,
      log,
      // The judge never rejects: a check that cannot run refuses.
      judge: (request) => judgePreparePermission(request, scope, deps.judgeFs ?? nodeWriteCheckFs),
      allowResponse,
      denyResponse: prepareDenyResponse,
      // T-0262: copy-back reads the task and its page afresh, under the task write lock, before any file lands.
      onIdle: async (): Promise<Ending> => {
        try {
          copied = await deps.copyBack({ zakiFolder: input.zakiFolder, taskId: input.taskId, slug: gathered.slug, runId, realRunFolder: prepared.realFolder });
        } catch {
          return failed(COPY_THREW);
        }
        return copied.ok ? { status: "succeeded", reason: null } : failed(copied.reason);
      },
    });
    return ran(outcome.ending, usageOf(outcome.result));
  }

  async function run(input: PrepareInput, paseo: PreparePaseo): Promise<PrepareOutcome> {
    if (inFlight) return refused(ALREADY);
    inFlight = true;
    try {
      return await begin(input, paseo);
    } catch (error) {
      return refused(NOT_STARTED + `something could not be checked (${errorCode(error)}).`);
    } finally {
      inFlight = false;
    }
  }

  return { run };
}

/** The runner's dependencies in the running plugin: each run's own folder under this machine's app-data folder. */
export function createPrepareDeps(home: string): PrepareRunnerDeps {
  return {
    now: () => new Date(),
    randomBytes: (count) => cryptoRandomBytes(count),
    env: process.env,
    appData: appDataFor(process.platform, home),
    timeLimitMs: PREPARE_TIME_LIMIT_MS,
    log: (line) => console.error(line),
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    prepareFolder: preparePrepareFolder,
    copyBack: (input) => copyBack(input),
  };
}
