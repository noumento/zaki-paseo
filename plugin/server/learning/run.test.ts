// BT-5g/T-0206: one learning run end to end against the typed Paseo fake and a temporary Zaki folder (DRM-2, DRM-6,
// SCH-2, AGT-4). Synthetic content only; no network, no daemon, no model. The fake session "writes" its result file
// when it is created. Every expected sentence is typed out here, never built from the module under test.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Episode } from "../../shared/episodes";
import { zakiSettingsSchema, type ZakiSettings } from "../../shared/settings";
import { renderEpisode } from "../episodes/format";
import { finishDryRunRecord, nodeStoreFs, startDryRunRecord } from "../runs-store";
import { createDryRunRunner } from "../skills/dry-run/run";
import { TEMPLATES } from "../templates/registry";
import { createFakeAgents, createFakeServer, fakePermissionRequest, waitResult, type FakeAgents, type FakeCreateOptions } from "../testing/fake-paseo";
import { buildLearningRequest, type LearningRequestInput } from "./request";
import { recordLastSuccess } from "./state";
import { newEpisode } from "../episodes/turn";
import { registerZakiSettings } from "../settings";
import {
  ALREADY_LEARNING,
  checkLearningGuardrails,
  LEARNING_OFF,
  learningSkipWords,
  NOTHING_TO_LEARN,
  createLearningDeps,
  createLearningRunner,
  LEARNING_GUARDRAIL_PATHS,
  LEARNING_TIME_LIMIT_MS,
  listEvidenceNotes,
  readLearningEpisodes,
  registerLearningRpcs,
  type LearningApplyInput,
  type LearningEpisode,
  type LearningRunner,
  type LearningRunnerDeps,
} from "./run";

const posixIt = it.skipIf(process.platform === "win32");
const START = new Date("2026-12-13T03:00:00.000Z");
const RUN_ID = "20261213T030000Z-00000001";
const OPUS = "claude/claude-opus-5-5";
const ALREADY = "A learning run is already going. Wait for it to finish before you start another.";
const USAGE = { inputTokens: 1200, cachedInputTokens: 100, outputTokens: 300, totalCostUsd: 0, contextWindowMaxTokens: 200000, contextWindowUsedTokens: 1500 };
const NOTE_PATH = "sources/gmail/20261210T090000Z-0000000a/item-0001.md";
const LINK = "https://mail.example.test/threads/quote-kitchen";

let root: string;
let zaki: string;
let work: string;
let clock: Date;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0206-run-"));
  zaki = path.join(root, "Zaki");
  work = path.join(root, "work", "learning-0123456789ab");
  await mkdir(path.join(zaki, "episodes"), { recursive: true });
  await mkdir(path.join(zaki, "know-how"), { recursive: true });
  await writeFile(path.join(zaki, "know-how", "corrections.md"), "# Corrections\n");
  await writeFile(path.join(zaki, "log.md"), "# Log\n");
  await mkdir(path.join(zaki, ...NOTE_PATH.split("/").slice(0, -1)), { recursive: true });
  await writeFile(path.join(zaki, ...NOTE_PATH.split("/")), `---\nsource_id: msg-000123\nlink: ${LINK}\nauthor: sam@example.com\n---\nSynthetic note.\n`);
  clock = new Date(START);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const at = (rel: string) => path.join(zaki, ...rel.split("/"));
const RESULT = () => at(`learning-runs/${RUN_ID}/result.json`);
const RECORD = () => at(`state/runs/${RUN_ID}.json`);
const record = () => JSON.parse(readFileSync(RECORD(), "utf8"));

const episode = (id: string, lastTurn: string, over: Partial<LearningEpisode> = {}): LearningEpisode => ({
  id,
  status: "open",
  started: "2026-12-09T10:00:00.000Z",
  last_turn: lastTurn,
  steps: [],
  files_written: [],
  last_reply: null,
  close_by: "2026-12-30",
  verdict: [],
  ...over,
});
const EPISODES: LearningEpisode[] = [
  episode("e-00000000000b", "2026-12-11T10:00:00.000Z", { last_reply: `I drafted the quote: ${LINK}` }),
  episode("e-00000000000a", "2026-12-10T10:00:00.000Z"),
  episode("e-00000000000c", "2026-12-09T12:00:00.000Z", { status: "closed" }),
];

const validResult = (runId = RUN_ID) =>
  JSON.stringify({ status: "finished", run_id: runId, episode_updates: [], task_type_proposals: [], page_texts: [], addresses: null, history_episodes: [] });

interface Harness {
  runner: LearningRunner;
  agents: FakeAgents;
  built: LearningRequestInput[];
  logs: string[];
  applied: LearningApplyInput[];
  settings: { current: ZakiSettings };
}

function harness(over: Partial<LearningRunnerDeps> = {}): Harness {
  const agents = createFakeAgents();
  const built: LearningRequestInput[] = [];
  const logs: string[] = [];
  const applied: LearningApplyInput[] = [];
  const settings = { current: zakiSettingsSchema.parse({ models: { gather: "claude/claude-haiku-5-5", compile: "claude/claude-sonnet-5-5", learning: OPUS } }) };
  const deps: LearningRunnerDeps = {
    readSettings: async () => ({ ok: true, settings: settings.current }),
    resolveFolder: () => ({ ok: true, folder: zaki }),
    buildRequest: (input) => {
      built.push(input);
      return buildLearningRequest(input);
    },
    now: () => clock,
    randomBytes: (count) => Uint8Array.from({ length: count }, (_, i) => (i === count - 1 ? 1 : 0)),
    env: {},
    storeFs: nodeStoreFs,
    timeLimitMs: LEARNING_TIME_LIMIT_MS,
    log: (line) => void logs.push(line),
    checkGuardrails: async () => null,
    prepareWorkFolder: async () => ({ ok: true, folder: work }),
    pause: async () => {},
    readEpisodes: async () => EPISODES,
    lastSuccess: async () => null,
    apply: async (input) => {
      applied.push(input);
      return { ok: true };
    },
    correctionsChangedAt: async () => null,
    readNight: async () => null,
    headStartNotes: async () => [],
    recordHeadStartTry: async () => {},
    timeZone: "UTC",
    skillDraftsDue: async () => ({ due: [], parents: new Map() }),
    dryRuns: { sweepStale: async () => [] },
    draftCard: async () => "card",
    readQuestions: async () => [],
    ...over,
  };
  return { runner: createLearningRunner(deps), agents, built, logs, applied, settings };
}

/** BT-5h/T-0229: a dry-run runner for the real deps' tests, which never start a dry run. */
const UNUSED_DRY_RUNS = { run: async () => ({ ok: false as const, record: null, message: "not used" }), sweepStale: async () => [] };

const createOptions = (agents: FakeAgents): FakeCreateOptions[] => agents.calls.flatMap((call) => (call.op === "create" ? [call.options] : []));
const writesResult = (text: string) => async () => {
  await writeFile(RESULT(), text);
};

/** Every file under the Zaki folder with its bytes, so a test can say what a run changed. */
function snapshot(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(zaki, { recursive: true }) as string[]) {
    const full = path.join(zaki, entry);
    if (statSync(full).isFile()) out[entry.split(path.sep).join("/")] = readFileSync(full, "utf8");
  }
  return out;
}
/** The snapshot without what a run may add: its own record and its own result folder. */
const outsideRun = (files: Record<string, string>) =>
  Object.fromEntries(Object.entries(files).filter(([rel]) => rel !== `state/runs/${RUN_ID}.json` && !rel.startsWith(`learning-runs/${RUN_ID}/`)));

describe("startLearning starts one background session (DRM-2)", () => {
  it("startLearning creates one session with the request it built, after making the run folder and the running record", async () => {
    const h = harness();
    let atCreate: unknown[] = [];
    h.agents.script({ wait: "pending", onCreate: async () => void (atCreate = [existsSync(at(`learning-runs/${RUN_ID}`)), record().status]) });
    const started = await h.runner.startLearning({}, h.agents.paseo);
    const built = h.built.length === 1 ? buildLearningRequest(h.built[0]) : null;
    expect([started, atCreate, createOptions(h.agents), h.built.map((b) => [b.runId, b.zakiFolder, b.cwd])]).toEqual([
      { ok: true, runId: RUN_ID },
      [true, "running"],
      [built?.ok ? built.request : "NOT-BUILT"],
      [[RUN_ID, zaki, work]],
    ]);
  });

  it("the session is background, on the learning model, in the prepared work folder outside the Zaki folder, with the job's metadata", async () => {
    const h = harness();
    h.agents.script({ wait: "pending" });
    await h.runner.startLearning({}, h.agents.paseo);
    const [options] = createOptions(h.agents);
    expect([options.background, options.config.provider, options.cwd, path.relative(zaki, options.cwd).startsWith(".."), options.metadata]).toEqual([
      true,
      OPUS,
      work,
      true,
      { "zaki-paseo": { plugin: "zaki-paseo", job: "learning", runId: RUN_ID } },
    ]);
  });

  it("the running record names the run, the learning model and how many episodes the prompt names", async () => {
    const h = harness();
    h.agents.script({ wait: "pending" });
    await h.runner.startLearning({}, h.agents.paseo);
    expect(record()).toEqual({
      job: "learning",
      runId: RUN_ID,
      status: "running",
      failureReason: null,
      startedAt: START.toISOString(),
      endedAt: null,
      model: OPUS,
      usage: null,
      episodes: 2,
    });
  });

  it("the prompt names the open episodes oldest first with the notes matched to each, and leaves the closed one out", async () => {
    const h = harness();
    h.agents.script({ wait: "pending" });
    await h.runner.startLearning({}, h.agents.paseo);
    expect(h.built[0]?.episodes).toEqual([
      { id: "e-00000000000a", month: "2026-12", notes: [] },
      { id: "e-00000000000b", month: "2026-12", notes: [NOTE_PATH] },
    ]);
  });

  it("the episodes are selected with the cursor lastSuccess answers", async () => {
    const h = harness({ lastSuccess: async () => "2026-12-10T12:00:00.000Z" });
    h.agents.script({ wait: "pending" });
    await h.runner.startLearning({}, h.agents.paseo);
    expect(h.built[0]?.episodes.map((e) => e.id)).toEqual(["e-00000000000b", "e-00000000000a"]);
  });
});

describe("a second start while one runs is refused (SCH-2)", () => {
  it("two starts in the same tick: the second is refused and only one session is created", async () => {
    const h = harness();
    h.agents.script({ wait: "pending" });
    const [first, second] = await Promise.all([h.runner.startLearning({}, h.agents.paseo), h.runner.startLearning({}, h.agents.paseo)]);
    expect([first, second, h.agents.count("create")]).toEqual([{ ok: true, runId: RUN_ID }, { ok: false, message: ALREADY }, 1]);
  });

  it("a start while the first session is still waiting is refused, and a start after it ended is accepted", async () => {
    const h = harness();
    h.agents.script({ wait: "pending", onCreate: writesResult(validResult()) });
    await h.runner.startLearning({}, h.agents.paseo);
    await h.agents.waiting("agent-1");
    const during = await h.runner.startLearning({}, h.agents.paseo);
    h.agents.finish("agent-1", waitResult("agent-1", "idle"));
    await h.runner.settled();
    clock = new Date("2026-12-13T03:30:00.000Z");
    h.agents.script({ wait: "pending" });
    const after = await h.runner.startLearning({}, h.agents.paseo);
    expect([during, after.ok, h.agents.count("create")]).toEqual([{ ok: false, message: ALREADY }, true, 2]);
  });

  it("latestLearning says running while a run goes and not after it ended", async () => {
    const h = harness();
    h.agents.script({ wait: "pending", onCreate: writesResult(validResult()) });
    await h.runner.startLearning({}, h.agents.paseo);
    await h.agents.waiting("agent-1");
    const during = await h.runner.latestLearning({});
    h.agents.finish("agent-1", waitResult("agent-1", "idle"));
    await h.runner.settled();
    const after = await h.runner.latestLearning({});
    expect([during.ok && during.running, during.ok && during.record?.status, after.ok && after.running, after.ok && after.record?.status]).toEqual([
      true,
      "running",
      false,
      "succeeded",
    ]);
  });
});

describe("a run that succeeds (DRM-2, DRM-6)", () => {
  it("a session that left a valid result file ends succeeded with its usage, and apply is called once with the parsed result", async () => {
    const h = harness();
    h.agents.script({ wait: waitResult("agent-1", "idle", { lastUsage: USAGE }), onCreate: writesResult(validResult()) });
    await h.runner.startLearning({}, h.agents.paseo);
    await h.runner.settled();
    expect([record().status, record().failureReason, record().usage, record().endedAt, h.applied]).toEqual([
      "succeeded",
      null,
      USAGE,
      START.toISOString(),
      [{ zakiFolder: zaki, runId: RUN_ID, result: JSON.parse(validResult()), episodes: ["e-00000000000a", "e-00000000000b"], headStartNotes: [], skillDraftsDue: [], taskTypeParents: new Map() }],
    ]);
  });

  it("an apply that answers not ok ends the run failed with its reason", async () => {
    const h = harness({ apply: async () => ({ ok: false, reason: "the episodes could not be written" }) });
    h.agents.script({ wait: waitResult("agent-1", "idle", { lastUsage: USAGE }), onCreate: writesResult(validResult()) });
    await h.runner.startLearning({}, h.agents.paseo);
    await h.runner.settled();
    expect([record().status, record().failureReason, record().usage]).toEqual(["failed", "the episodes could not be written", USAGE]);
  });

  it("an apply that throws ends the run failed with a fixed reason and the system code only", async () => {
    const h = harness({ apply: async () => Promise.reject(Object.assign(new Error("secret path /x"), { code: "EACCES" })) });
    h.agents.script({ wait: waitResult("agent-1", "idle"), onCreate: writesResult(validResult()) });
    await h.runner.startLearning({}, h.agents.paseo);
    await h.runner.settled();
    expect([record().status, record().failureReason]).toEqual(["failed", "what the learning run found could not be applied (EACCES)"]);
  });
});

describe("a run that fails changes nothing outside its record and never applies (DRM-2, AGT-4)", () => {
  const cases: [string, () => Parameters<FakeAgents["script"]>[0], string, string][] = [
    ["an error", () => ({ wait: waitResult("agent-1", "error", { error: "the model is overloaded", lastUsage: USAGE }) }), "failed", "the session ended with an error: the model is overloaded"],
    [
      "a usage limit",
      () => ({ wait: waitResult("agent-1", "error", { error: "Claude usage limit reached", lastUsage: USAGE }), onCreate: writesResult(validResult()) }),
      "failed",
      "the session ended with an error: Claude usage limit reached",
    ],
    [
      "a refused tool",
      () => ({
        wait: waitResult("agent-1", "permission", { pendingPermissions: [fakePermissionRequest("Bash", { input: { command: "ls" } })] }),
        onCreate: writesResult(validResult()),
      }),
      "failed",
      "the session asked to use Bash, which a learning run is never allowed; the run was stopped",
    ],
    [
      "a write outside its result file",
      () => ({
        wait: waitResult("agent-1", "permission", { pendingPermissions: [fakePermissionRequest("Write", { input: { file_path: path.join(zaki, "know-how", "task-types", "x.md"), content: "x" } })] }),
      }),
      "failed",
      "the session asked to use Write on a file that is not this run's result file, which a learning run is never allowed; the run was stopped",
    ],
    ["a permission status with no request", () => ({ wait: waitResult("agent-1", "permission") }), "failed", "the session asked for permission but Paseo showed no request to answer"],
    ["no result file", () => ({ wait: waitResult("agent-1", "idle", { lastUsage: USAGE }) }), "failed", "the session wrote no result file, so the learning run did not finish"],
    ["a result that is not JSON", () => ({ wait: waitResult("agent-1", "idle"), onCreate: writesResult("{not json") }), "failed", "the result file is not a valid learning result"],
    ["a result naming another run", () => ({ wait: waitResult("agent-1", "idle"), onCreate: writesResult(validResult("20261213T030000Z-00000002")) }), "failed", "the result file is not a valid learning result"],
    ["a timeout", () => ({ wait: waitResult("agent-1", "timeout"), onCreate: writesResult(validResult()) }), "timed_out", "the learning run took longer than 20 minutes and was stopped"],
    ["lost contact", () => ({ wait: new Error("socket closed"), onCreate: writesResult(validResult()) }), "failed", "lost contact with the session: socket closed"],
  ];

  it.each(cases)("a run ending in %s leaves a failed record, never calls apply, and leaves every other file byte-equal", async (_, script, status, reason) => {
    const h = harness();
    const before = snapshot();
    h.agents.script(script());
    await h.runner.startLearning({}, h.agents.paseo);
    await h.runner.settled();
    expect([record().status, record().failureReason, h.applied.length, outsideRun(snapshot())]).toEqual([status, reason, 0, before]);
  });

  posixIt("a result file that is a link is not read, and the run fails (POSIX-only: links)", async () => {
    const h = harness();
    await writeFile(path.join(root, "planted.json"), validResult());
    h.agents.script({ wait: waitResult("agent-1", "idle"), onCreate: async () => void (await symlink(path.join(root, "planted.json"), RESULT())) });
    await h.runner.startLearning({}, h.agents.paseo);
    await h.runner.settled();
    expect([record().status, record().failureReason, h.applied.length]).toEqual(["failed", "the result file is not a plain file", 0]);
  });

  it("a session that cannot be created leaves a failed record and never applies", async () => {
    const h = harness();
    h.agents.script({ createThrows: new Error("daemon gone") });
    const started = await h.runner.startLearning({}, h.agents.paseo);
    expect([started, record().status, record().failureReason, h.applied.length]).toEqual([
      { ok: false, message: "The learning run did not start: the session could not be started: daemon gone" },
      "failed",
      "the session could not be started: daemon gone",
      0,
    ]);
  });
});

describe("startLearning refuses before anything is written", () => {
  it.each([
    ["Learn from my work is off", (h: Harness) => void (h.settings.current = { ...h.settings.current, learnFromWork: false }), {}, "Learning is off: switch on Learn from my work in Settings first."],
    ["the guardrail files do not allow a run", () => {}, { checkGuardrails: async () => "Learning is off: the skill is not the file Zaki wrote." }, "Learning is off: the skill is not the file Zaki wrote."],
    ["no episode is open", () => {}, { readEpisodes: async () => [EPISODES[2]] }, "Nothing new to learn from since Zaki last learned."],
    ["the work folder cannot be made", () => {}, { prepareWorkFolder: async () => ({ ok: false as const, message: "Learning did not start: the work folder is a link." }) }, "Learning did not start: the work folder is a link."],
    ["an API key is set", () => {}, { env: { ANTHROPIC_API_KEY: "sk-synthetic" } }, null],
  ] as [string, (h: Harness) => void, Partial<LearningRunnerDeps>, string | null][])("startLearning refuses when %s, makes no session, no record and no run folder", async (_, arrange, over, message) => {
    const h = harness(over);
    arrange(h);
    h.agents.script({ wait: "pending" });
    const before = snapshot();
    const started = await h.runner.startLearning({}, h.agents.paseo);
    expect([started.ok, message === null || (!started.ok && started.message === message), h.agents.count("create"), snapshot()]).toEqual([false, true, 0, before]);
  });

  it("startLearning refuses an input that fails its schema before anything runs", async () => {
    const h = harness();
    await expect(h.runner.startLearning({ force: true }, h.agents.paseo)).rejects.toThrow();
    expect(h.agents.count("create")).toBe(0);
  });
});

describe("a run left running by an earlier process is swept", () => {
  const leftOver = "20261212T030000Z-00000009";
  const running = {
    job: "learning",
    runId: leftOver,
    status: "running",
    failureReason: null,
    startedAt: "2026-12-12T03:00:00.000Z",
    endedAt: null,
    model: OPUS,
    usage: null,
    episodes: 4,
  };

  it("the first latestLearning records it failed, interrupted, and the next does not write it again", async () => {
    await mkdir(at("state/runs"), { recursive: true });
    await writeFile(at(`state/runs/${leftOver}.json`), JSON.stringify(running));
    const h = harness();
    const first = await h.runner.latestLearning({});
    const bytes = readFileSync(at(`state/runs/${leftOver}.json`), "utf8");
    clock = new Date("2026-12-13T04:00:00.000Z");
    await h.runner.latestLearning({});
    expect([first.ok && first.record, readFileSync(at(`state/runs/${leftOver}.json`), "utf8") === bytes]).toEqual([
      { ...running, status: "failed", failureReason: "interrupted", endedAt: START.toISOString() },
      true,
    ]);
  });

  it("startLearning sweeps before its own run starts, so its own record is never swept", async () => {
    await mkdir(at("state/runs"), { recursive: true });
    await writeFile(at(`state/runs/${leftOver}.json`), JSON.stringify(running));
    const h = harness();
    h.agents.script({ wait: "pending" });
    await h.runner.startLearning({}, h.agents.paseo);
    await h.runner.latestLearning({});
    expect([JSON.parse(readFileSync(at(`state/runs/${leftOver}.json`), "utf8")).status, record().status]).toEqual(["failed", "running"]);
  });
});

describe("listEvidenceNotes reads the notes gathered since a moment, never their text", () => {
  it("it gives each note's path, link and source id, and leaves out runs that started before", async () => {
    await mkdir(at("sources/gmail/20261201T090000Z-0000000b"), { recursive: true });
    await writeFile(at("sources/gmail/20261201T090000Z-0000000b/item-0001.md"), "---\nsource_id: msg-000999\n---\nOld.\n");
    const notes = await listEvidenceNotes(zaki, Date.parse("2026-12-05T00:00:00.000Z"), nodeStoreFs, () => {});
    expect(notes).toEqual([{ path: NOTE_PATH, link: LINK, sourceId: "msg-000123" }]);
  });

  it("it skips a file that is not a note name and a note without frontmatter, and counts what it skipped", async () => {
    const logs: string[] = [];
    await writeFile(at("sources/gmail/20261210T090000Z-0000000a/notes.txt"), "x");
    await writeFile(at("sources/gmail/20261210T090000Z-0000000a/item-0002.md"), "no frontmatter");
    const notes = await listEvidenceNotes(zaki, 0, nodeStoreFs, (line) => void logs.push(line));
    expect([notes.map((n) => n.path), logs]).toEqual([[NOTE_PATH], ["zaki-paseo: learning evidence skipped 1 note that could not be read"]]);
  });

  posixIt("it never reads a note that is a link, nor a run folder that is a link (POSIX-only: links)", async () => {
    await writeFile(path.join(root, "outside.md"), "---\nsource_id: msg-000777\nlink: https://x.test/a\n---\n");
    await symlink(path.join(root, "outside.md"), at("sources/gmail/20261210T090000Z-0000000a/item-0003.md"));
    await mkdir(path.join(root, "elsewhere"), { recursive: true });
    await writeFile(path.join(root, "elsewhere", "item-0001.md"), "---\nsource_id: msg-000888\n---\n");
    await symlink(path.join(root, "elsewhere"), at("sources/gmail/20261211T090000Z-0000000c"));
    const notes = await listEvidenceNotes(zaki, 0, nodeStoreFs, () => {});
    expect(notes.map((n) => n.sourceId)).toEqual(["msg-000123"]);
  });

  it("it answers no notes when there is no sources folder", async () => {
    await rm(at("sources"), { recursive: true });
    expect(await listEvidenceNotes(zaki, 0, nodeStoreFs, () => {})).toEqual([]);
  });
});

describe("readLearningEpisodes", () => {
  it("it reads every episode that parses, with the fields the run uses, and skips one that does not parse", async () => {
    const full = {
      id: "e-0123456789ab",
      session: "agent-1",
      title: "Quote",
      kind: "chat",
      task: null,
      project: null,
      started: "2026-12-10T10:00:00.000Z",
      last_turn: "2026-12-10T11:00:00.000Z",
      close_by: "2026-12-24",
      status: "open",
      task_type: null,
      skill_used: null,
      edit_measure: null,
      earlier_practice: null,
      turns: ["turn-1"],
      trigger: null,
      words: ["make a quote"],
      steps: ["Write /w/quote.md"],
      brain_pages: [],
      files_written: ["/w/quote.md"],
      last_reply: "Done.",
      verdict: [{ to: "done", at: "2026-12-11T09:00:00.000Z" }],
      summary: null,
      outcome: null,
    } satisfies Episode;
    await mkdir(at("episodes/2026-12"), { recursive: true });
    await writeFile(at("episodes/2026-12/e-0123456789ab.md"), renderEpisode(full));
    await writeFile(at("episodes/2026-12/e-ffffffffffff.md"), "not an episode");
    expect(await readLearningEpisodes(zaki)).toEqual([
      {
        id: "e-0123456789ab",
        status: "open",
        started: "2026-12-10T10:00:00.000Z",
        last_turn: "2026-12-10T11:00:00.000Z",
        steps: ["Write /w/quote.md"],
        files_written: ["/w/quote.md"],
        last_reply: "Done.",
        close_by: "2026-12-24",
        verdict: [{ to: "done", at: "2026-12-11T09:00:00.000Z" }],
      },
    ]);
  });
});

describe("the learning guardrail (the skill byte-equal before a run)", () => {
  async function writeTemplates() {
    for (const rel of LEARNING_GUARDRAIL_PATHS) {
      const entry = TEMPLATES.files.find((f) => f.path === rel);
      await mkdir(path.dirname(at(rel)), { recursive: true });
      await writeFile(at(rel), entry?.content ?? "MISSING-TEMPLATE");
    }
  }

  it("LEARNING_GUARDRAIL_PATHS are the permission settings and the learning skill", () => {
    expect(LEARNING_GUARDRAIL_PATHS).toEqual([".claude/settings.json", ".claude/skills/learning/SKILL.md"]);
  });

  it("checkLearningGuardrails allows a run when both files are the templates and refuses when the skill differs by one byte", async () => {
    await writeTemplates();
    const allowed = await checkLearningGuardrails(zaki);
    await writeFile(at(".claude/skills/learning/SKILL.md"), readFileSync(at(".claude/skills/learning/SKILL.md"), "utf8") + " ");
    expect([allowed, await checkLearningGuardrails(zaki)]).toEqual([
      null,
      "Learning is off: .claude/skills/learning/SKILL.md in the Zaki folder is not the file Zaki wrote, and it holds the learning run's safety rules. Replace it with .claude/skills/learning/SKILL.md.zaki-new, or delete it and run setup again.",
    ]);
  });

  it("a run whose guardrail refuses starts no session (the runner asks the guardrail before anything else)", async () => {
    const guard = vi.fn(async () => "Learning is off: x");
    const h = harness({ checkGuardrails: guard });
    h.agents.script({ wait: "pending" });
    await h.runner.startLearning({}, h.agents.paseo);
    expect([guard.mock.calls, h.agents.count("create")]).toEqual([[[zaki]], 0]);
  });
});

describe("registerLearningRpcs", () => {
  it("it registers Learn now and the latest learning read", () => {
    const server = createFakeServer();
    registerLearningRpcs(server, harness().runner);
    expect([...server.handlers.keys()]).toEqual(["learning.start", "learning.latest-run"]);
  });
});

// BT-5g/T-0207: the two seams filled: the cursor read and the real apply, with its counts in the record.
describe("T-0207: the cursor and apply in the running plugin", () => {
  const SENTINEL = "SENTINEL-T0207-run";
  const recorderSpy = () => {
    const calls: unknown[] = [];
    return { calls, recorder: { updateLearned: async (...args: unknown[]) => (calls.push(args), "queue-full" as const) } };
  };
  const learningDeps = (recorder: ReturnType<typeof recorderSpy>["recorder"]) => {
    const server = createFakeServer();
    return createLearningDeps(registerZakiSettings(server), () => ({ ok: false, reason: "not used" }) as never, root, recorder, UNUSED_DRY_RUNS);
  };

  it("the running plugin's lastSuccess reads the start recorded in state/learning.json, and null before any", async () => {
    const deps = learningDeps(recorderSpy().recorder);
    const before = await deps.lastSuccess(zaki);
    await recordLastSuccess(zaki, { runId: RUN_ID, startedAt: START.toISOString() });
    expect([before, await deps.lastSuccess(zaki)]).toEqual([null, START.toISOString()]);
  });

  it("the running plugin's apply writes episodes through the recorder it was handed", async () => {
    await writeFile(path.join(zaki, "episodes", "x"), "");
    const spy = recorderSpy();
    const ep = newEpisode({ id: "e-00000000000a", session: "sess-a", title: "Synthetic", kind: "chat", task: null, project: null, started: "2026-12-09T10:00:00.000Z", trigger: null });
    await mkdir(path.join(zaki, "episodes", "2026-12"), { recursive: true });
    await writeFile(path.join(zaki, "episodes", "2026-12", "e-00000000000a.md"), renderEpisode(ep));
    const result = { ...JSON.parse(validResult()), episode_updates: [{ episode: "e-00000000000a", summary: "He planned.", task_type: null, outcome: null, closed: false }] };
    const answer = await learningDeps(spy.recorder).apply({ zakiFolder: zaki, runId: RUN_ID, result, episodes: ["e-00000000000a"], headStartNotes: [] });
    expect([answer.ok, spy.calls.length > 0, (spy.calls[0] as unknown[])?.[2]]).toEqual([false, true, { summary: "He planned." }]);
  });

  it("apply's counts reach the record, and no text of the result reaches the record, the log or the latest-run answer", async () => {
    const spy = recorderSpy();
    const real = learningDeps(spy.recorder);
    const h = harness({ apply: real.apply });
    const result = {
      ...JSON.parse(validResult()),
      episode_updates: [{ episode: "e-00000000000a", summary: SENTINEL, task_type: "sentinel-t0207", outcome: null, closed: false }],
      task_type_proposals: [{ name: SENTINEL, sentence: `${SENTINEL}.`, episodes: ["e-00000000000a", "e-00000000000b"] }],
      page_texts: [{ slug: "sentinel-t0207", text: `## Examples\n\n${SENTINEL} [e-00000000000a]` }],
    };
    h.agents.script({ wait: waitResult("agent-1", "idle", { lastUsage: USAGE }), onCreate: writesResult(JSON.stringify(result)) });
    await h.runner.startLearning({}, h.agents.paseo);
    await h.runner.settled();
    const latest = await h.runner.latestLearning({});
    expect([record().status, record().applied?.dropped["unknown-episode"], record().applied?.dropped["too-few-episodes"], record().applied?.dropped["unknown-task-type"]]).toEqual(["succeeded", 1, 1, 1]);
    expect([readFileSync(RECORD(), "utf8").includes(SENTINEL), JSON.stringify(latest).includes(SENTINEL), h.logs.some((line) => line.includes(SENTINEL))]).toEqual([false, false, false]);
  });
});

// BT-5g/T-0208 (DRM-1, DRM-6, SCH-2): one "something new" predicate for Learn now and the scheduler, the precheck the
// scheduler asks, the next learning time, and Learn now's skips logged with fixed words (T-0206 rt1 N2).
describe("T-0208: something new, the precheck, the next time and the skip words", () => {
  const AFTER_ALL = "2026-12-12T00:00:00.000Z";
  const NOTHING = "Nothing new to learn from since Zaki last learned.";

  it.each([
    ["nothing changed since the last success", {}, false],
    ["an open episode is past its close-by date", { readEpisodes: async () => [episode("e-00000000000a", "2026-12-10T10:00:00.000Z", { close_by: "2026-12-12" })] }, true],
    ["a His verdict came after the last success", { readEpisodes: async () => [episode("e-00000000000a", "2026-12-10T10:00:00.000Z", { verdict: [{ to: "done", at: "2026-12-12T09:00:00.000Z" }] })] }, true],
    ["the corrections file changed after the last success", { correctionsChangedAt: async () => "2026-12-12T08:00:00.000Z" }, true],
    // rt1 S2, ruling (a): news on a closed episode only, with no open episode, is no run (a run reads open episodes only).
    [
      "only a closed episode has news (a verdict and the corrections file), and no episode is open",
      { readEpisodes: async () => [episode("e-00000000000c", "2026-12-09T12:00:00.000Z", { status: "closed", verdict: [{ to: "done", at: "2026-12-12T09:00:00.000Z" }] })], correctionsChangedAt: async () => "2026-12-12T08:00:00.000Z" },
      false,
    ],
  ] as [string, Partial<LearningRunnerDeps>, boolean][])("Learn now starts a session only when something is new: %s", async (_label, over, starts) => {
    const h = harness({ lastSuccess: async () => AFTER_ALL, ...over });
    h.agents.script({ wait: "pending" });
    const before = h.agents.count("create");
    const started = await h.runner.startLearning({}, h.agents.paseo);
    expect([started.ok, started.ok ? null : started.message, h.agents.count("create") - before]).toEqual([starts, starts ? null : NOTHING, starts ? 1 : 0]);
  });

  it("precheck answers ok when a run could start, and never creates a session", async () => {
    const h = harness();
    expect([await h.runner.precheck(), h.agents.count("create")]).toEqual([{ ok: true }, 0]);
  });
  it("precheck gives Learn now's own refusal when learning is off", async () => {
    const h = harness();
    h.settings.current = { ...h.settings.current, learnFromWork: false };
    expect(await h.runner.precheck()).toEqual({ ok: false, message: "Learning is off: switch on Learn from my work in Settings first." });
  });
  it("precheck answers nothing new when only a closed episode has news and none is open, so the scheduler skips the night (rt1 S2 (a))", async () => {
    const h = harness({ lastSuccess: async () => AFTER_ALL, readEpisodes: async () => [episode("e-00000000000c", "2026-12-09T12:00:00.000Z", { status: "closed", verdict: [{ to: "done", at: "2026-12-12T09:00:00.000Z" }] })] });
    expect([await h.runner.precheck(), h.agents.count("create")]).toEqual([{ ok: false, message: NOTHING }, 0]);
  });
  it("precheck gives Learn now's own refusal when nothing is new", async () => {
    const h = harness({ lastSuccess: async () => AFTER_ALL });
    expect(await h.runner.precheck()).toEqual({ ok: false, message: NOTHING });
  });
  it("precheck says a run is going while one runs (SCH-2)", async () => {
    const h = harness();
    h.agents.script({ wait: "pending" });
    await h.runner.startLearning({}, h.agents.paseo);
    expect(await h.runner.precheck()).toEqual({ ok: false, message: ALREADY });
  });

  it.each([
    ["no night is recorded", async () => null, "2026-12-13T03:00:00.000Z"],
    ["tonight is already decided", async () => "2026-12-13", "2026-12-14T03:00:00.000Z"],
  ] as [string, () => Promise<string | null>, string][])("latestLearning names the next learning time when %s", async (_label, readNight, expected) => {
    const answer = await harness({ readNight }).runner.latestLearning({});
    expect(answer.ok && answer.nextAt).toBe(expected);
  });
  it("latestLearning names no next time when Learn from my work is off", async () => {
    const h = harness();
    h.settings.current = { ...h.settings.current, learnFromWork: false };
    const answer = await h.runner.latestLearning({});
    expect([answer.ok, answer.ok && answer.nextAt]).toEqual([true, null]);
  });
  it("latestLearning refuses when the learning state cannot be read", async () => {
    const answer = await harness({ readNight: async () => { throw new Error("Zaki cannot read its learning state (state/learning.json in the Zaki folder)"); } }).runner.latestLearning({});
    expect(answer.ok).toBe(false);
  });

  it.each([
    [LEARNING_OFF, "learning off"],
    [ALREADY_LEARNING, "already running"],
    [NOTHING_TO_LEARN, "nothing new"],
    ["Learning did not start: the work folder is a link.", "not started"],
  ])("learningSkipWords gives the fixed words for %s", (message, words) => {
    expect(learningSkipWords(message)).toBe(words);
  });
  it("the shared sentences are the ones Learn now answers with", () => {
    expect([LEARNING_OFF, ALREADY_LEARNING, NOTHING_TO_LEARN]).toEqual(["Learning is off: switch on Learn from my work in Settings first.", ALREADY, NOTHING]);
  });

  it("a Learn now that is skipped is logged with fixed words through the registered handler", async () => {
    const server = createFakeServer();
    const h = harness({ lastSuccess: async () => AFTER_ALL });
    registerLearningRpcs(server, h.runner, (line) => void h.logs.push(line));
    const handler = server.handlers.get("learning.start")?.handler as (input: unknown, context: unknown) => Promise<unknown>;
    const answer = await handler({}, { paseo: h.agents.paseo });
    expect([answer, h.logs.filter((line) => line.startsWith("zaki-paseo: learn now"))]).toEqual([{ ok: false, message: NOTHING }, ["zaki-paseo: learn now skipped: nothing new"]]);
  });
});

// BT-5g/T-0214 (TTY-6): the first run after he confirms his addresses starts for the head start even with no open
// episode and nothing new, and carries the picked notes to the request and to apply. Without a confirmed me.md the
// running plugin picks nothing, so nothing starts.
describe("T-0214: a pending head start starts a run", () => {
  const CLOSED_ONLY = async () => [episode("e-00000000000c", "2026-12-09T12:00:00.000Z", { status: "closed" })];
  const NOTHING = "Nothing new to learn from since Zaki last learned.";

  it("with no open episode and nothing new, a pending head start starts one run whose request and apply carry the notes", async () => {
    const h = harness({ readEpisodes: CLOSED_ONLY, lastSuccess: async () => "2026-12-12T00:00:00.000Z", headStartNotes: async () => [NOTE_PATH] });
    h.agents.script({ wait: waitResult("agent-1", "idle"), onCreate: writesResult(validResult()) });
    const started = await h.runner.startLearning({}, h.agents.paseo);
    await h.runner.settled();
    expect([started, h.built.map((b) => [b.episodes, b.headStartNotes]), h.applied.map((a) => [a.episodes, a.headStartNotes]), record().episodes]).toEqual([
      { ok: true, runId: RUN_ID },
      [[[], [NOTE_PATH]]],
      [[[], [NOTE_PATH]]],
      0,
    ]);
  });

  it("with no head start pending, the same folder has nothing to learn (control)", async () => {
    const h = harness({ readEpisodes: CLOSED_ONLY, lastSuccess: async () => "2026-12-12T00:00:00.000Z" });
    expect([await h.runner.startLearning({}, h.agents.paseo), await h.runner.precheck(), h.agents.count("create")]).toEqual([
      { ok: false, message: NOTHING },
      { ok: false, message: NOTHING },
      0,
    ]);
  });

  it("with open episodes too, the head start rides along with them", async () => {
    const h = harness({ headStartNotes: async () => [NOTE_PATH] });
    h.agents.script({ wait: "pending" });
    await h.runner.startLearning({}, h.agents.paseo);
    expect(h.built.map((b) => [b.episodes.map((e) => e.id), b.headStartNotes])).toEqual([[["e-00000000000a", "e-00000000000b"], [NOTE_PATH]]]);
  });

  it("the running plugin picks nothing without a confirmed me.md, so the scheduler's precheck has nothing to learn; once confirmed it does", async () => {
    const server = createFakeServer();
    const real = createLearningDeps(registerZakiSettings(server), () => ({ ok: false, reason: "not used" }) as never, root, { updateLearned: async () => "queue-full" as const }, UNUSED_DRY_RUNS);
    const sent = "sources/gmail/" + "20261212T090000Z-0000000c" + "/item-0001.md";
    await mkdir(at(sent).split(path.sep).slice(0, -1).join(path.sep), { recursive: true });
    await writeFile(at(sent), `---\nsource_id: msg-000900\nauthor: sam@example.com\ndate: ${new Date(Date.now() - 24 * 3600_000).toISOString()}\n---\nI will send it today.\n`);
    const h = harness({ readEpisodes: CLOSED_ONLY, lastSuccess: async () => "2026-12-12T00:00:00.000Z", headStartNotes: real.headStartNotes });
    const withoutMe = [await real.headStartNotes(zaki), await h.runner.precheck()];
    await writeFile(at("know-how/me.md"), "sam@example.com\n");
    expect([...withoutMe, await real.headStartNotes(zaki), await h.runner.precheck()]).toEqual([[], { ok: false, message: NOTHING }, [sent], { ok: true }]);
  });
});

// BT-5g/T-0214 rt1 S2: a head start that keeps failing does not re-run every night. Each run handed head-start notes
// counts one try in state/learning.json before its session exists; after three tries without the done mark the picker
// lists nothing. A run that succeeds still marks it done (R6).
describe("T-0214 rt1 S2: head-start tries", () => {
  const CLOSED_ONLY = async () => [episode("e-00000000000c", "2026-12-09T12:00:00.000Z", { status: "closed" })];
  const NOTHING = "Nothing new to learn from since Zaki last learned.";
  const runIdAt = (d: Date) => d.toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z-00000001";
  const learningState = () => JSON.parse(readFileSync(at("state/learning.json"), "utf8"));

  it("counts the try before the session is created, and a run with no head start counts none", async () => {
    const events: string[] = [];
    const h = harness({ headStartNotes: async () => [NOTE_PATH], recordHeadStartTry: async () => void events.push("try") });
    h.agents.script({ wait: "pending", onCreate: async () => void events.push("create") });
    await h.runner.startLearning({}, h.agents.paseo);
    clock = new Date(clock.getTime() + 3600_000);
    const plain: string[] = [];
    const p = harness({ recordHeadStartTry: async () => void plain.push("try") });
    p.agents.script({ wait: "pending", onCreate: async () => void plain.push("create") });
    await p.runner.startLearning({}, p.agents.paseo);
    expect([events, plain]).toEqual([["try", "create"], ["create"]]);
  });

  it("does not start a head-start run whose try cannot be counted", async () => {
    const h = harness({ headStartNotes: async () => [NOTE_PATH], recordHeadStartTry: async () => Promise.reject(Object.assign(new Error("disk"), { code: "EIO" })) });
    h.agents.script({ wait: "pending" });
    const started = await h.runner.startLearning({}, h.agents.paseo);
    expect([started.ok, started.ok ? "" : started.message.startsWith("The learning run did not start: "), h.agents.count("create")]).toEqual([false, true, 0]);
  });

  const realSetup = async () => {
    const server = createFakeServer();
    const real = createLearningDeps(registerZakiSettings(server), () => ({ ok: false, reason: "not used" }) as never, root, { updateLearned: async () => "queue-full" as const }, UNUSED_DRY_RUNS);
    const sent = "sources/gmail/" + "20261212T090000Z-0000000c" + "/item-0001.md";
    await mkdir(at(sent).split(path.sep).slice(0, -1).join(path.sep), { recursive: true });
    await writeFile(at(sent), `---\nsource_id: msg-000900\nauthor: sam@example.com\ndate: ${new Date(Date.now() - 24 * 3600_000).toISOString()}\n---\nI will send it today.\n`);
    await writeFile(at("know-how/me.md"), "sam@example.com\n");
    return { real, sent };
  };
  const oneRun = async (h: Harness, result: string) => {
    const runId = runIdAt(clock);
    h.agents.script({ wait: waitResult("agent-1", "idle"), onCreate: async () => void (await writeFile(at(`learning-runs/${runId}/result.json`), result)) });
    const started = await h.runner.startLearning({}, h.agents.paseo);
    await h.runner.settled();
    clock = new Date(clock.getTime() + 3600_000);
    return started.ok;
  };

  it("three failed head-start runs, then a fourth start lists no notes and has nothing to learn", async () => {
    const { real, sent } = await realSetup();
    const h = harness({ readEpisodes: CLOSED_ONLY, lastSuccess: async () => "2026-12-12T00:00:00.000Z", headStartNotes: real.headStartNotes, recordHeadStartTry: real.recordHeadStartTry });
    const starts = [await oneRun(h, "not json"), await oneRun(h, "not json"), await oneRun(h, "not json")];
    const fourth = await h.runner.startLearning({}, h.agents.paseo);
    expect([starts, h.built.map((b) => b.headStartNotes), learningState().headStartTries, await real.headStartNotes(zaki), fourth, h.agents.count("create")]).toEqual([
      [true, true, true],
      [[sent], [sent], [sent]],
      3,
      [],
      { ok: false, message: NOTHING },
      3,
    ]);
  });

  it("a head-start run that succeeds on the second try marks the head start done (R6), and nothing is left to learn", async () => {
    const { real, sent } = await realSetup();
    const h = harness({ readEpisodes: CLOSED_ONLY, lastSuccess: async () => "2026-12-12T00:00:00.000Z", headStartNotes: real.headStartNotes, recordHeadStartTry: real.recordHeadStartTry, apply: real.apply });
    const first = await oneRun(h, "not json");
    const secondId = runIdAt(clock);
    const second = await oneRun(h, validResult(secondId));
    const state = learningState();
    expect([first, second, h.built.map((b) => b.headStartNotes), state.headStartTries, state.headStart?.runId, await h.runner.precheck()]).toEqual([
      true,
      true,
      [[sent], [sent]],
      2,
      secondId,
      { ok: false, message: NOTHING },
    ]);
  });
});

// BT-5h/T-0229 (LRN-1, LRN-3; T-0242's ruling): the due list worked out once, the reverse guard through the daemon's
// ONE dry-run runner, and the card step only after the learning record is finished.
describe("skill drafts in a learning run (T-0229)", () => {
  const DRY_RUN_ID = "20261212T020000Z-000000aa";
  const GOING = "The learning run did not start: a skill dry run is going.";
  const dryStore = () => ({ zakiFolder: zaki, now: () => clock, fs: nodeStoreFs });
  const plantDryRun = async (status: "running" | "succeeded") => {
    const started = await startDryRunRecord(dryStore(), { runId: DRY_RUN_ID, model: OPUS, episodeId: "e-0000000000a1" });
    if (!started.ok) throw new Error(started.reason);
    if (status === "succeeded") await finishDryRunRecord(dryStore(), DRY_RUN_ID, { status: "succeeded", reason: null, usage: null, outputBytes: 3 });
  };
  const sharedRunner = () =>
    createDryRunRunner({
      now: () => clock,
      randomBytes: (count) => new Uint8Array(count),
      env: {},
      storeFs: nodeStoreFs,
      appData: path.join(root, "app-data"),
      timeLimitMs: 1000,
      log: () => {},
      pause: async () => {},
      findEpisode: async () => ({ ok: false, message: "not used" }),
      prepareFolder: async () => ({ ok: false, message: "not used" }),
    });
  const DUE_A = [{ slug: "deal-memo", episodes: ["e-0000000000a1", "e-0000000000a2", "e-0000000000a3"] }];
  const DUE_B = [{ slug: "board-pack", episodes: ["e-0000000000b1", "e-0000000000b2", "e-0000000000b3"] }];
  const KEPT = { task_type: "deal-memo", episodes: ["e-0000000000a1"], files: [{ name: "SKILL.md", text: "x" }] };

  it("a running dry-run record refuses Learn now and the scheduler's precheck, before any session; a finished one does not", async () => {
    await plantDryRun("running");
    const h = harness();
    h.agents.script({ wait: "pending" });
    const refused = [await h.runner.precheck(), await h.runner.startLearning({}, h.agents.paseo), createOptions(h.agents).length, existsSync(RECORD())];
    expect(refused).toEqual([{ ok: false, message: GOING }, { ok: false, message: GOING }, 0, false]);
  });

  it("a finished dry-run record does not stop a learning run (control)", async () => {
    await plantDryRun("succeeded");
    const h = harness();
    h.agents.script({ wait: "pending" });
    expect(await h.runner.startLearning({}, h.agents.paseo)).toEqual({ ok: true, runId: RUN_ID });
  });

  it("a dry-run record a stopped process left running does not stop a learning run: the shared runner's own sweep marks it first", async () => {
    await plantDryRun("running");
    const runner = sharedRunner();
    const swept: string[] = [];
    const h = harness({ dryRuns: { sweepStale: async (folder) => (swept.push(folder), runner.sweepStale(folder)) } });
    h.agents.script({ wait: "pending" });
    const started = await h.runner.startLearning({}, h.agents.paseo);
    const dry = JSON.parse(readFileSync(at(`state/runs/${DRY_RUN_ID}.json`), "utf8"));
    expect([started, swept, dry.status, dry.failureReason]).toEqual([{ ok: true, runId: RUN_ID }, [zaki], "failed", "interrupted"]);
  });

  // rt1 S-5: dry-run records that cannot be read are an uncertain state, so the run does not start.
  it("dry-run records that cannot be read refuse Learn now and the precheck with a fixed line, before any session", async () => {
    const h = harness({ dryRuns: { sweepStale: async () => Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" })) } });
    h.agents.script({ wait: "pending" });
    const message = "The learning run did not start: the dry run records could not be read (EACCES)";
    expect([await h.runner.precheck(), await h.runner.startLearning({}, h.agents.paseo), createOptions(h.agents).length, existsSync(RECORD())]).toEqual([
      { ok: false, message },
      { ok: false, message },
      0,
      false,
    ]);
  });

  it("the learning runner never sweeps dry-run records itself, only through the shared runner (T-0242's ruling)", () => {
    const source = readFileSync(path.join(__dirname, "run.ts"), "utf8");
    const control = readFileSync(path.join(__dirname, "..", "skills", "dry-run", "run.ts"), "utf8");
    expect([source.includes("sweepStaleDryRuns"), control.includes("sweepStaleDryRuns"), source.includes("deps.dryRuns.sweepStale(folder)")]).toEqual([false, true, true]);
  });

  it("S2: the due list is worked out once; the request prints it and apply is handed that very value", async () => {
    const answers = [DUE_A, DUE_B];
    const asked: string[] = [];
    const parents = new Map([["deal-memo", null]]);
    const h = harness({ skillDraftsDue: async (folder) => (asked.push(folder), { due: answers.shift() ?? [], parents }) });
    h.agents.script({ wait: waitResult("agent-1", "idle", { lastUsage: USAGE }), onCreate: writesResult(validResult()) });
    await h.runner.startLearning({}, h.agents.paseo);
    await h.runner.settled();
    const built = buildLearningRequest(h.built[0]);
    const prompt = built.ok ? JSON.stringify(built.request) : "";
    expect([asked, h.built[0].skillDraftsDue, h.applied[0].skillDraftsDue === h.built[0].skillDraftsDue, h.applied[0].taskTypeParents === parents, prompt.includes("- deal-memo episodes: e-0000000000a1, e-0000000000a2, e-0000000000a3")]).toEqual([
      [zaki],
      DUE_A,
      true,
      true,
      true,
    ]);
  });

  it("the card step runs once, only after the learning record is finished, with the kept draft and its printed due entry", async () => {
    const seen: unknown[] = [];
    const h = harness({
      skillDraftsDue: async () => ({ due: DUE_A, parents: new Map() }),
      apply: async () => ({ ok: true, drafts: [KEPT] }),
      draftCard: async (input) => void seen.push([record().status, input.zakiFolder, input.draft, input.due, input.settings.models.learning, input.paseo === h.agents.paseo]),
    });
    h.agents.script({ wait: waitResult("agent-1", "idle", { lastUsage: USAGE }), onCreate: writesResult(validResult()) });
    await h.runner.startLearning({}, h.agents.paseo);
    await h.runner.settled();
    expect(seen).toEqual([["succeeded", zaki, KEPT, DUE_A[0], OPUS, true]]);
  });

  // rt1 N-3: the card step is after the record is finished, so its failure is a log line, never a failed run.
  it("a card step that throws is logged with its code and the learning run stays succeeded", async () => {
    const h = harness({
      skillDraftsDue: async () => ({ due: DUE_A, parents: new Map() }),
      apply: async () => ({ ok: true, drafts: [KEPT] }),
      draftCard: async () => Promise.reject(Object.assign(new Error("disk"), { code: "EIO" })),
    });
    h.agents.script({ wait: waitResult("agent-1", "idle", { lastUsage: USAGE }), onCreate: writesResult(validResult()) });
    await h.runner.startLearning({}, h.agents.paseo);
    await h.runner.settled();
    expect([record().status, h.logs.filter((line) => line.includes("skill card"))]).toEqual(["succeeded", [`zaki-paseo: learning run ${RUN_ID} kept no skill card (EIO)`]]);
  });

  it.each([
    ["apply kept no draft", { apply: async () => ({ ok: true as const }) }],
    ["apply answered not ok", { apply: async () => ({ ok: false as const, reason: "some of it could not be written", drafts: [KEPT] }) }],
    ["the draft's type is not on the printed list", { apply: async () => ({ ok: true as const, drafts: [{ ...KEPT, task_type: "board-pack" }] }) }],
  ])("no card step when %s", async (_label, over) => {
    let called = 0;
    const h = harness({ skillDraftsDue: async () => ({ due: DUE_A, parents: new Map() }), draftCard: async () => void (called += 1), ...over });
    h.agents.script({ wait: waitResult("agent-1", "idle", { lastUsage: USAGE }), onCreate: writesResult(validResult()) });
    await h.runner.startLearning({}, h.agents.paseo);
    await h.runner.settled();
    expect(called).toBe(0);
  });
});

// BT-5i/T-0256 (INT-1): the open and asked questions reach the request, read from state/questions.json.
describe("T-0256: the request is handed the questions the store reads (INT-1)", () => {
  const QUESTION = {
    id: "q-e-00000000000a-disagree",
    episode: "e-00000000000a",
    reason: "disagree" as const,
    task_type: null,
    text: "On the Monday report you sent it before the call: is that how you always want it?",
    raised: "2026-12-10T09:00:00.000Z",
    asked: null,
  };

  it("startLearning hands buildRequest exactly what readQuestions answered for this folder", async () => {
    const asked: string[] = [];
    const h = harness({ readQuestions: async (folder) => (asked.push(folder), [QUESTION]) });
    h.agents.script({ wait: "pending" });
    await h.runner.startLearning({}, h.agents.paseo);
    expect([asked, h.built.map((b) => b.questions)]).toEqual([[zaki], [[QUESTION]]]);
  });

  it("the running plugin's readQuestions reads the store, and lists none when the file cannot be read", async () => {
    const real = createLearningDeps(registerZakiSettings(createFakeServer()), () => ({ ok: false, reason: "not used" }) as never, root, { updateLearned: async () => "queue-full" as const }, UNUSED_DRY_RUNS);
    await mkdir(at("episodes/2026-12"), { recursive: true });
    await writeFile(at("episodes/2026-12/e-00000000000a.md"), renderEpisode(newEpisode({ id: "e-00000000000a", session: "sess-a", title: "Synthetic chat", kind: "chat", task: null, project: null, started: "2026-12-10T08:00:00.000Z", trigger: null })));
    await mkdir(at("state"), { recursive: true });
    await writeFile(at("state/questions.json"), JSON.stringify({ schema: 1, questions: [{ ...QUESTION, raised: new Date(Date.now() - 24 * 3600_000).toISOString() }], ledger: [QUESTION.id] }));
    const listed = (await real.readQuestions(zaki)).map((q) => q.id);
    await writeFile(at("state/questions.json"), "{ not json");
    expect([listed, await real.readQuestions(zaki)]).toEqual([[QUESTION.id], []]);
  });
});
