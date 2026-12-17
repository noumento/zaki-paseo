// BT-5h/T-0242: one dry run end to end against the typed Paseo fake, a temporary Zaki folder and a temporary app-data
// folder (LRN-3, LRN-8, AGT-4). Synthetic content only; no network, no daemon, no model. The fake session "writes" its
// output file when it is created. Every expected sentence is typed out here, never built from the module under test.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { link, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Episode } from "../../../shared/episodes";
import type { LearnedSkillFile } from "../../../shared/learned-skill";
import { zakiSettingsSchema } from "../../../shared/settings";
import { checkClaudeCredentials } from "../../env-guard";
import { renderEpisode } from "../../episodes/format";
import { newEpisode } from "../../episodes/turn";
import { DRY_RUN_RECORD_JOB, nodeStoreFs, sweepStaleDryRuns } from "../../runs-store";
import { createFakeAgents, fakePermissionRequest, waitResult, type FakeAgents, type FakeAgentScript, type FakeCreateOptions } from "../../testing/fake-paseo";
import { appDataFor, dryRunFolderFor, prepareDryRunFolder } from "../../work-folder";
import { buildDryRunRequest, DRY_RUN_JOB } from "./request";
import { createDryRunDeps, createDryRunRunner, DRY_RUN_TIME_LIMIT_MS, findDryRunEpisode, type DryRunInput, type DryRunRunner, type DryRunRunnerDeps } from "./run";

const posixIt = it.skipIf(process.platform === "win32");
const START = new Date("2026-12-13T22:00:00.000Z");
const RUN_ID = "20261213T220000Z-00000001";
const RUN_ID_2 = "20261213T220000Z-00000002";
const STALE = "20261212T010000Z-0000000f";
const OPUS = "claude/claude-opus-5-5";
const USAGE = { inputTokens: 1200, cachedInputTokens: 100, outputTokens: 300, totalCostUsd: 0, contextWindowMaxTokens: 200000, contextWindowUsedTokens: 1500 };
const EPISODE_ID = "e-00000000000a";
const EPISODE_REL = `episodes/2026-12/${EPISODE_ID}.md`;
const NOTE_REL = "sources/gmail/20261210T090000Z-0000000a/item-0001.md";
const PAGE_REL = "wiki/person/sam-lee.md";
/** A marker only the output holds, so a test can see whether output text reached the record or a log line. */
const SENTINEL = "SENTINEL-OUTPUT-7f3a";
const OUTPUT = `# Quote for the kitchen\n\n${SENTINEL} The draft quote, written by the dry run.\n`;
const FAILED = "The dry run did not finish; its record says why.";
const DRAFT: LearnedSkillFile[] = [
  { name: "SKILL.md", text: "---\nname: zaki-kitchen-quote\ndescription: Drafts a kitchen quote.\n---\n# Kitchen quote\n\nRead the episode.\n" },
  { name: "pricing.md", text: "# Pricing\n\nUse the price list.\n" },
];
const SETTINGS = zakiSettingsSchema.parse({ models: { gather: "claude/claude-haiku-5-5", compile: "claude/claude-sonnet-5-5", learning: OPUS } });

let root: string;
let zaki: string;
let appData: string;
let clock: Date;

const at = (rel: string) => path.join(zaki, ...rel.split("/"));
const runFolder = (runId = RUN_ID) => dryRunFolderFor(appData, runId);
const OUT = (runId = RUN_ID) => path.join(runFolder(runId), "output.md");
const RECORD = (runId = RUN_ID) => at(`state/runs/${runId}.json`);
const record = (runId = RUN_ID) => JSON.parse(readFileSync(RECORD(runId), "utf8"));

function episode(over: Partial<Episode> = {}): Episode {
  const base = newEpisode({ id: EPISODE_ID, session: "agent-7", title: "Kitchen quote", kind: "chat", task: null, project: null, started: "2026-12-09T10:00:00.000Z", trigger: null });
  return { ...base, status: "closed", brain_pages: [PAGE_REL], outcome: `He sent the quote.\n\nNotes: ${NOTE_REL}`, ...over };
}
async function writeEpisode(value: Episode, month = "2026-12"): Promise<void> {
  await mkdir(at(`episodes/${month}`), { recursive: true });
  await writeFile(at(`episodes/${month}/${value.id}.md`), renderEpisode(value));
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0242-run-"));
  zaki = path.join(root, "Zaki");
  appData = path.join(root, "appdata");
  await mkdir(zaki, { recursive: true });
  await mkdir(appData, { recursive: true });
  await writeFile(path.join(zaki, "log.md"), "# Log\n");
  await mkdir(path.dirname(at(NOTE_REL)), { recursive: true });
  await writeFile(at(NOTE_REL), "---\nsource_id: msg-000123\nlink: https://mail.example.test/t/1\n---\nSynthetic note.\n");
  await mkdir(path.dirname(at(PAGE_REL)), { recursive: true });
  await writeFile(at(PAGE_REL), "# Sam Lee\n");
  await writeEpisode(episode());
  clock = new Date(START);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

interface Harness {
  runner: DryRunRunner;
  agents: FakeAgents;
  logs: string[];
}

function harness(over: Partial<DryRunRunnerDeps> = {}): Harness {
  const agents = createFakeAgents();
  const logs: string[] = [];
  let draws = 0;
  const deps: DryRunRunnerDeps = {
    now: () => clock,
    // Each run draws a new id: ...-00000001, then ...-00000002.
    randomBytes: (count) => {
      draws += 1;
      return Uint8Array.from({ length: count }, (_, i) => (i === count - 1 ? draws : 0));
    },
    env: {},
    storeFs: nodeStoreFs,
    appData,
    timeLimitMs: DRY_RUN_TIME_LIMIT_MS,
    log: (line) => void logs.push(line),
    pause: async () => {},
    findEpisode: findDryRunEpisode,
    prepareFolder: prepareDryRunFolder,
    ...over,
  };
  return { runner: createDryRunRunner(deps), agents, logs };
}

const input = (over: Partial<DryRunInput> = {}): DryRunInput => ({ zakiFolder: zaki, settings: SETTINGS, episodeId: EPISODE_ID, files: DRAFT, ...over });
const createOptions = (agents: FakeAgents): FakeCreateOptions[] => agents.calls.flatMap((call) => (call.op === "create" ? [call.options] : []));
const idle = (agentId = "agent-1") => waitResult(agentId, "idle", { lastUsage: USAGE, lastMessage: "Done: the output is perfect." });
/** A session that writes its output when it starts and then ends idle. */
const writes = (content: string | Buffer, runId = RUN_ID): FakeAgentScript => ({ wait: idle(), onCreate: async () => void (await writeFile(OUT(runId), content)) });

/** Every file under the Zaki folder with its bytes, so a test can say what a run changed. */
function snapshot(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(zaki, { recursive: true }) as string[]) {
    const full = path.join(zaki, entry);
    if (statSync(full).isFile()) out[entry.split(path.sep).join("/")] = readFileSync(full, "utf8");
  }
  return out;
}
const withoutRecord = (files: Record<string, string>, runId = RUN_ID) => Object.fromEntries(Object.entries(files).filter(([rel]) => rel !== `state/runs/${runId}.json`));

describe("the dry run's job name (LRN-3)", () => {
  it("the record's job name equals the session metadata's job name", () => {
    expect([DRY_RUN_RECORD_JOB, DRY_RUN_JOB]).toEqual(["skill-dry-run", "skill-dry-run"]);
  });
});

describe("run starts one background session (LRN-3)", () => {
  it("run creates one session with exactly the request built for this episode, in the run folder, after the running record", async () => {
    const h = harness();
    let atCreate: unknown[] = [];
    h.agents.script({ ...writes(OUTPUT), onCreate: async () => void ((atCreate = [record().status, existsSync(path.join(runFolder(), ".claude", "skills", "zaki-draft", "SKILL.md"))]), await writeFile(OUT(), OUTPUT)) });
    await h.runner.run(input(), h.agents.paseo);
    const expected = buildDryRunRequest({ settings: SETTINGS, runId: RUN_ID, zakiFolder: zaki, cwd: runFolder(), episodeId: EPISODE_ID, listed: [EPISODE_REL, NOTE_REL, PAGE_REL], env: {} });
    expect([atCreate, createOptions(h.agents)]).toEqual([["running", true], [expected.ok ? expected.request : "NOT-BUILT"]]);
  });

  it("the draft's rendered files are copied into the run folder byte for byte under their names", async () => {
    const h = harness();
    h.agents.script(writes(OUTPUT));
    await h.runner.run(input(), h.agents.paseo);
    const skill = path.join(runFolder(), ".claude", "skills", "zaki-draft");
    expect([readFileSync(path.join(skill, "SKILL.md"), "utf8"), readFileSync(path.join(skill, "pricing.md"), "utf8")]).toEqual([DRAFT[0].text, DRAFT[1].text]);
  });
});

describe("a dry run that ends well (LRN-3, LRN-8, AGT-4)", () => {
  it("run returns the output and a succeeded record with the usage, the episode and the output's size", async () => {
    const h = harness();
    h.agents.script(writes(OUTPUT));
    const outcome = await h.runner.run(input(), h.agents.paseo);
    const expected = {
      job: "skill-dry-run",
      runId: RUN_ID,
      status: "succeeded",
      failureReason: null,
      startedAt: START.toISOString(),
      endedAt: START.toISOString(),
      model: OPUS,
      usage: USAGE,
      episodeId: EPISODE_ID,
      outputBytes: Buffer.byteLength(OUTPUT, "utf8"),
    };
    expect([outcome, record()]).toEqual([{ ok: true, record: expected, output: OUTPUT }, expected]);
  });

  it("the output's text reaches neither the record nor any log line, and the session is archived once", async () => {
    const h = harness();
    h.agents.script(writes(OUTPUT));
    await h.runner.run(input(), h.agents.paseo);
    expect([readFileSync(RECORD(), "utf8").includes(SENTINEL), h.logs.some((line) => line.includes(SENTINEL)), h.agents.count("archive")]).toEqual([false, false, 1]);
  });

  it("an output of exactly 64 KiB is read", async () => {
    const h = harness();
    const text = "a".repeat(64 * 1024);
    h.agents.script(writes(text));
    const outcome = await h.runner.run(input(), h.agents.paseo);
    expect([outcome.ok, record().outputBytes]).toEqual([true, 64 * 1024]);
  });

  it("a succeeded run changes nothing in the Zaki folder but its own record", async () => {
    const before = snapshot();
    const h = harness();
    h.agents.script(writes(OUTPUT));
    await h.runner.run(input(), h.agents.paseo);
    const after = snapshot();
    expect([withoutRecord(after), `state/runs/${RUN_ID}.json` in after]).toEqual([before, true]);
  });
});

describe("the output is read only from a plain file directly in the run folder (LRN-3, AGT-4)", () => {
  const failsWith = async (script: FakeAgentScript, reason: string) => {
    const before = snapshot();
    const h = harness();
    h.agents.script(script);
    const outcome = await h.runner.run(input(), h.agents.paseo);
    const r = record();
    expect([outcome.ok, outcome.ok ? "" : outcome.message, r.status, r.failureReason, r.outputBytes, r.usage, withoutRecord(snapshot())]).toEqual([false, FAILED, "failed", reason, null, USAGE, before]);
    if (!outcome.ok) expect(outcome.record).toEqual(r);
  };

  it("no output file gives a failed record", async () => {
    await failsWith({ wait: idle() }, "the session wrote no output file, so the dry run did not finish");
  });

  it("an empty output file gives a failed record", async () => {
    await failsWith(writes(""), "the output file is empty");
  });

  it("an output one byte over 64 KiB gives a failed record", async () => {
    await failsWith(writes("a".repeat(64 * 1024 + 1)), "the output file is too large to read");
  });

  it("an output that is not valid UTF-8 gives a failed record", async () => {
    await failsWith(writes(Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a])), "the output file is not valid text");
  });

  it("an output with a second name (a hard link) gives a failed record", async () => {
    const elsewhere = path.join(root, "elsewhere.md");
    await writeFile(elsewhere, OUTPUT);
    await failsWith({ wait: idle(), onCreate: async () => void (await link(elsewhere, OUT())) }, "the output file is not a plain file");
  });

  posixIt("an output that is a link gives a failed record (POSIX: symlinks)", async () => {
    const elsewhere = path.join(root, "elsewhere.md");
    await writeFile(elsewhere, OUTPUT);
    await failsWith({ wait: idle(), onCreate: async () => void (await symlink(elsewhere, OUT())) }, "the output file is not a plain file");
  });

  it("an output that is a folder gives a failed record", async () => {
    await failsWith({ wait: idle(), onCreate: async () => void (await mkdir(OUT())) }, "the output file is not a plain file");
  });

  posixIt("a run folder swapped for a link during the session gives a failed record (POSIX: symlinks)", async () => {
    const moved = path.join(root, "moved-run");
    await failsWith(
      {
        wait: idle(),
        onCreate: async () => {
          await rename(runFolder(), moved);
          await symlink(moved, runFolder());
          await writeFile(path.join(moved, "output.md"), OUTPUT);
        },
      },
      "the output file is not directly in the dry run's folder",
    );
  });
});

describe("the run folder is checked by real path before and after the output is read (AGT-4)", () => {
  /** A store whose answer for the run folder's real path is elsewhere only before, or only after, the output is read. */
  const swapped = (when: "before" | "after"): Partial<DryRunRunnerDeps> => {
    let read = false;
    return {
      storeFs: {
        ...nodeStoreFs,
        readFileNoFollow: async (file, max) => {
          read = true;
          return nodeStoreFs.readFileNoFollow(file, max);
        },
        realpath: async (file) => {
          if (file !== runFolder() || read !== (when === "after")) return nodeStoreFs.realpath(file);
          return path.join(root, "elsewhere");
        },
      },
    };
  };

  it.each<"before" | "after">(["before", "after"])("a run folder whose real path is elsewhere %s the output is read gives a failed record", async (when) => {
    const h = harness(swapped(when));
    h.agents.script(writes(OUTPUT));
    const outcome = await h.runner.run(input(), h.agents.paseo);
    expect([outcome.ok, record().failureReason]).toEqual([false, "the output file is not directly in the dry run's folder"]);
  });
});

describe("a dry run whose record another writer ended (LRN-3)", () => {
  it("returns no output when its record was ended before the session finished", async () => {
    const h = harness();
    h.agents.script({ wait: "pending", onCreate: async () => void (await writeFile(OUT(), OUTPUT)) });
    const running = h.runner.run(input(), h.agents.paseo);
    await h.agents.waiting("agent-1");
    // A bare sweep with no skip (what T-0229 must never do) ends the live record.
    await sweepStaleDryRuns({ zakiFolder: zaki, now: () => clock, fs: nodeStoreFs }, null);
    h.agents.finish("agent-1", idle());
    const outcome = await running;
    expect([outcome.ok, outcome.ok ? "" : outcome.message, record().status, record().failureReason]).toEqual([false, FAILED, "failed", "interrupted"]);
  });
});

describe("a dry run that ends badly leaves a failed record and nothing else in the Zaki folder (AGT-4)", () => {
  it.each<[string, () => FakeAgentScript, string, string]>([
    ["the session ends with an error", () => ({ wait: waitResult("agent-1", "error", { error: "boom", lastUsage: USAGE }), onCreate: async () => void (await writeFile(OUT(), OUTPUT)) }), "failed", "the session ended with an error: boom"],
    ["the session times out", () => ({ wait: waitResult("agent-1", "timeout", { lastUsage: USAGE }), onCreate: async () => void (await writeFile(OUT(), OUTPUT)) }), "timed_out", "the dry run took longer than 20 minutes and was stopped"],
    [
      "the session asks for a tool the judge refuses (Bash)",
      () => ({
        wait: [waitResult("agent-1", "permission", { lastUsage: USAGE, pendingPermissions: [fakePermissionRequest("Bash", { input: { command: "ls" } })] }), idle()],
        onCreate: async () => void (await writeFile(OUT(), OUTPUT)),
      }),
      "failed",
      "the session asked to use Bash, which a dry run is never allowed; the run was stopped",
    ],
  ])("%s", async (_name, script, status, reason) => {
    const before = snapshot();
    const h = harness();
    h.agents.script(script());
    const outcome = await h.runner.run(input(), h.agents.paseo);
    const r = record();
    expect([outcome.ok, outcome.ok ? "" : outcome.message, r.status, r.failureReason, r.outputBytes, r.usage, withoutRecord(snapshot()), h.agents.count("archive")]).toEqual([
      false,
      FAILED,
      status,
      reason,
      null,
      USAGE,
      before,
      1,
    ]);
  });

  it("a refused tool is answered with a deny that stops the turn", async () => {
    const h = harness();
    h.agents.script({ wait: [waitResult("agent-1", "permission", { pendingPermissions: [fakePermissionRequest("Bash", { id: "p-1", input: { command: "ls" } })] })] });
    await h.runner.run(input(), h.agents.paseo);
    const answers = h.agents.calls.flatMap((call) => (call.op === "respondToPermission" ? [[call.requestId, call.response]] : []));
    expect(answers).toEqual([["p-1", { behavior: "deny", message: "Zaki's dry run may only read the files it was given and write its one output file.", interrupt: true }]]);
  });

  it("a session that cannot be started leaves a failed record with no usage", async () => {
    const before = snapshot();
    const h = harness();
    h.agents.script({ createThrows: new Error("Provider 'claude' is not available.") });
    const outcome = await h.runner.run(input(), h.agents.paseo);
    const r = record();
    expect([outcome.ok, r.status, r.failureReason, r.usage, withoutRecord(snapshot())]).toEqual([
      false,
      "failed",
      "the session could not be started: Provider 'claude' is not available.",
      null,
      before,
    ]);
  });
});

describe("a dry run refused before anything is written (LRN-3)", () => {
  const LEARNING_RUNNING = JSON.stringify({
    job: "learning",
    runId: "20261213T030000Z-00000001",
    status: "running",
    failureReason: null,
    startedAt: "2026-12-13T03:00:00.000Z",
    endedAt: null,
    model: OPUS,
    usage: null,
    episodes: 2,
  });
  // env-guard's own sentence (not the module under test), checked to name the variable.
  const credentials = checkClaudeCredentials({ ANTHROPIC_API_KEY: "sk-test" });
  const API_KEY_REFUSAL = credentials.ok ? "UNREACHABLE" : credentials.message;
  const otherDeps = { prepareFolder: async () => ({ ok: false as const, message: "The dry run did not start: its work folder could not be made." }) };

  it.each<[string, () => Promise<void>, Partial<DryRunInput>, Partial<DryRunRunnerDeps>, string]>([
    [
      "a learning record says running",
      async () => {
        await mkdir(at("state/runs"), { recursive: true });
        await writeFile(at("state/runs/20261213T030000Z-00000001.json"), LEARNING_RUNNING);
      },
      {},
      {},
      "The dry run did not start: a learning run is going.",
    ],
    ["the draft holds a CLAUDE.md", async () => {}, { files: [...DRAFT, { name: "CLAUDE.md", text: "# Rules\n" }] }, {}, "The draft skill's files are not valid."],
    ["the draft has no SKILL.md", async () => {}, { files: [DRAFT[1]] }, {}, "The draft skill's files are not valid."],
    ["the episode is still open", async () => writeEpisode(episode({ status: "open" })), {}, {}, "The dry run did not start: the episode is still open."],
    ["the episode has no outcome", async () => writeEpisode(episode({ outcome: null })), {}, {}, "The dry run did not start: the episode has no outcome yet."],
    ["the episode does not exist", async () => {}, { episodeId: "e-0000000000ff" }, {}, "The dry run did not start: the episode was not found."],
    ["the episode id is not an id", async () => {}, { episodeId: "../state" }, {}, "The dry run did not start: the episode id is not valid."],
    ["the episode file does not parse", async () => writeFile(at(EPISODE_REL), "not an episode\n"), {}, {}, "The dry run did not start: the episode was not found."],
    ["the work folder is refused", async () => {}, {}, otherDeps, "The dry run did not start: its work folder could not be made."],
    [
      "the environment holds an API key",
      async () => {},
      {},
      { env: { ANTHROPIC_API_KEY: "sk-test" } },
      API_KEY_REFUSAL,
    ],
  ])("%s refuses with no session, no record and an unchanged Zaki folder", async (_name, arrange, over, depsOver, message) => {
    await arrange();
    const before = snapshot();
    const h = harness(depsOver);
    h.agents.script(writes(OUTPUT));
    const outcome = await h.runner.run(input(over), h.agents.paseo);
    expect([outcome.ok, outcome.ok ? "OK" : outcome.message, outcome.ok ? "" : outcome.record, h.agents.count("create"), snapshot()]).toEqual([false, message, null, 0, before]);
  });

  it("a run whose id already has a record in state/runs is refused with no session and that file unchanged", async () => {
    await mkdir(at("state/runs"), { recursive: true });
    await writeFile(RECORD(), "not a record\n");
    const before = snapshot();
    const h = harness();
    h.agents.script(writes(OUTPUT));
    const outcome = await h.runner.run(input(), h.agents.paseo);
    expect([outcome, h.agents.count("create"), snapshot()]).toEqual([{ ok: false, record: null, message: "The dry run could not be recorded: the run already has a record" }, 0, before]);
  });

  it("a refusal before the work folder makes no run folder under app data", async () => {
    const h = harness();
    h.agents.script(writes(OUTPUT));
    await h.runner.run(input({ episodeId: "e-0000000000ff" }), h.agents.paseo);
    expect(existsSync(path.join(appData, "zaki-paseo", "dry-runs"))).toBe(false);
  });

  it("a second run while one runs is refused at once, and a run after the first ends starts", async () => {
    const h = harness();
    h.agents.script({ wait: "pending", onCreate: async () => void (await writeFile(OUT(), OUTPUT)) });
    const first = h.runner.run(input(), h.agents.paseo);
    const second = await h.runner.run(input(), h.agents.paseo);
    await h.agents.waiting("agent-1");
    h.agents.finish("agent-1", idle());
    const firstOutcome = await first;
    h.agents.script(writes(OUTPUT, RUN_ID_2));
    const third = await h.runner.run(input(), h.agents.paseo);
    expect([second, firstOutcome.ok, third.ok, h.agents.count("create")]).toEqual([
      { ok: false, record: null, message: "A dry run is already going. Wait for it to finish before you start another." },
      true,
      true,
      2,
    ]);
  });
});

describe("a dry run left running by a stopped process is swept (LRN-3)", () => {
  const staleRecord = (runId: string) =>
    JSON.stringify({
      job: "skill-dry-run",
      runId,
      status: "running",
      failureReason: null,
      startedAt: "2026-12-12T01:00:00.000Z",
      endedAt: null,
      model: OPUS,
      usage: null,
      episodeId: EPISODE_ID,
      outputBytes: null,
    });

  it("sweepStale marks a stale running dry-run record failed: interrupted", async () => {
    await mkdir(at("state/runs"), { recursive: true });
    await writeFile(RECORD(STALE), staleRecord(STALE));
    const h = harness();
    const swept = await h.runner.sweepStale(zaki);
    const r = record(STALE);
    expect([swept, r.status, r.failureReason, r.endedAt]).toEqual([[STALE], "failed", "interrupted", START.toISOString()]);
  });

  it("sweepStale leaves the run in flight in this process running, and marks a stale one beside it", async () => {
    await mkdir(at("state/runs"), { recursive: true });
    await writeFile(RECORD(STALE), staleRecord(STALE));
    const h = harness();
    h.agents.script({ wait: "pending", onCreate: async () => void (await writeFile(OUT(), OUTPUT)) });
    // The run's own start sweeps first; the stale record is written again after it, so the sweep below sees it.
    const running = h.runner.run(input(), h.agents.paseo);
    await h.agents.waiting("agent-1");
    await writeFile(RECORD(STALE), staleRecord(STALE));
    const swept = await h.runner.sweepStale(zaki);
    const during = [record().status, record(STALE).status];
    h.agents.finish("agent-1", idle());
    const outcome = await running;
    expect([swept, during, outcome.ok]).toEqual([[STALE], ["running", "failed"], true]);
  });

  it("run sweeps a stale dry-run record before it starts", async () => {
    await mkdir(at("state/runs"), { recursive: true });
    await writeFile(RECORD(STALE), staleRecord(STALE));
    const h = harness();
    h.agents.script(writes(OUTPUT));
    await h.runner.run(input(), h.agents.paseo);
    expect([record(STALE).status, record(STALE).failureReason]).toEqual(["failed", "interrupted"]);
  });
});

describe("a sweep and a run in the same runner never race (LRN-3, the orchestrator's ruling (a); RT1 B1)", () => {
  it("a sweep already listing records when a run starts does not mark that run, which ends succeeded", async () => {
    // The sweep's first listing of state/runs is held until the run's session is waiting, or 1 s passes.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held = false;
    const h = harness({
      storeFs: {
        ...nodeStoreFs,
        readdir: async (dir) => {
          if (!held && dir === at("state/runs")) {
            held = true;
            await gate;
          }
          return nodeStoreFs.readdir(dir);
        },
      },
    });
    await mkdir(at("state/runs"), { recursive: true });
    h.agents.script({ wait: "pending", onCreate: async () => void (await writeFile(OUT(), OUTPUT)) });
    const sweeping = h.runner.sweepStale(zaki);
    const running = h.runner.run(input(), h.agents.paseo);
    await Promise.race([h.agents.waiting("agent-1"), new Promise((resolve) => setTimeout(resolve, 1000))]);
    release();
    const swept = await sweeping;
    await h.agents.waiting("agent-1");
    const during = record().status;
    h.agents.finish("agent-1", idle());
    const outcome = await running;
    expect([swept, during, outcome.ok, record().status]).toEqual([[], "running", true, "succeeded"]);
  });

  it("a sweep that starts after a run's own checks but before its record does not mark that run, which ends succeeded", async () => {
    // The run is held after its folder is made; the sweep's listing of state/runs is held until the session waits, or 1 s.
    let prepared: () => void = () => {};
    const madeFolder = new Promise<void>((resolve) => (prepared = resolve));
    let proceed: () => void = () => {};
    const goOn = new Promise<void>((resolve) => (proceed = resolve));
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let armed = false;
    const h = harness({
      prepareFolder: async (folderInput) => {
        const made = await prepareDryRunFolder(folderInput);
        prepared();
        await goOn;
        return made;
      },
      storeFs: {
        ...nodeStoreFs,
        readdir: async (dir) => {
          if (armed && dir === at("state/runs")) {
            armed = false;
            await gate;
          }
          return nodeStoreFs.readdir(dir);
        },
      },
    });
    await mkdir(at("state/runs"), { recursive: true });
    h.agents.script({ wait: "pending", onCreate: async () => void (await writeFile(OUT(), OUTPUT)) });
    const running = h.runner.run(input(), h.agents.paseo);
    await madeFolder;
    armed = true;
    const sweeping = h.runner.sweepStale(zaki);
    proceed();
    await Promise.race([h.agents.waiting("agent-1"), new Promise((resolve) => setTimeout(resolve, 1000))]);
    release();
    const swept = await sweeping;
    await h.agents.waiting("agent-1");
    h.agents.finish("agent-1", idle());
    const outcome = await running;
    expect([swept, outcome.ok, record().status]).toEqual([[], true, "succeeded"]);
  });

  it("a record whose ending could not be written stays running, and the next sweep marks it interrupted (RT1 S3)", async () => {
    // Every rename of the run's record fails after the running record is in place.
    let started = false;
    const h = harness({
      storeFs: {
        ...nodeStoreFs,
        rename: async (from, to) => {
          if (to === RECORD() && started) throw Object.assign(new Error("denied"), { code: "EIO" });
          await nodeStoreFs.rename(from, to);
          if (to === RECORD()) started = true;
        },
      },
    });
    h.agents.script(writes(OUTPUT));
    const outcome = await h.runner.run(input(), h.agents.paseo);
    const left = [record().status, existsSync(RECORD() + ".tmp")];
    started = false;
    const swept = await h.runner.sweepStale(zaki);
    expect([outcome, left, swept, record().failureReason]).toEqual([
      { ok: false, record: null, message: "The dry run's ending could not be recorded." },
      ["running", false],
      [RUN_ID],
      "interrupted",
    ]);
  });

  it("a log that throws does not change how a run whose ending could not be written is reported (RT1 N4)", async () => {
    let started = false;
    const h = harness({
      log: () => {
        throw new Error("log down");
      },
      storeFs: {
        ...nodeStoreFs,
        rename: async (from, to) => {
          if (to === RECORD() && started) throw Object.assign(new Error("denied"), { code: "EIO" });
          await nodeStoreFs.rename(from, to);
          if (to === RECORD()) started = true;
        },
      },
    });
    h.agents.script(writes(OUTPUT));
    expect(await h.runner.run(input(), h.agents.paseo)).toEqual({ ok: false, record: null, message: "The dry run's ending could not be recorded." });
  });

  it("a second sweep reports nothing once the stale record is marked (RT1 S1)", async () => {
    await mkdir(at("state/runs"), { recursive: true });
    await writeFile(RECORD(STALE), JSON.stringify({ job: "skill-dry-run", runId: STALE, status: "running", failureReason: null, startedAt: "2026-12-12T01:00:00.000Z", endedAt: null, model: OPUS, usage: null, episodeId: EPISODE_ID, outputBytes: null }));
    const h = harness();
    expect([await h.runner.sweepStale(zaki), await h.runner.sweepStale(zaki)]).toEqual([[STALE], []]);
  });
});

describe("the dry run's limits and seams (RT1 S2, N1)", () => {
  it("the time limit is 20 minutes", () => {
    expect(DRY_RUN_TIME_LIMIT_MS).toBe(1_200_000);
  });

  it("an episode whose start names no month is refused before anything is made", async () => {
    const h = harness({ findEpisode: async () => ({ ok: true, episode: { id: EPISODE_ID, status: "closed", started: "not a date", brain_pages: [], outcome: "Done." } }) });
    h.agents.script(writes(OUTPUT));
    const outcome = await h.runner.run(input(), h.agents.paseo);
    expect([outcome, h.agents.count("create")]).toEqual([{ ok: false, record: null, message: "The dry run did not start: the episode's files could not be listed." }, 0]);
  });
});

describe("findDryRunEpisode reads one episode by id from the store (LRN-3)", () => {
  it("findDryRunEpisode answers the episode's status, start, brain pages and outcome", async () => {
    const found = await findDryRunEpisode(zaki, EPISODE_ID);
    expect(found).toEqual({ ok: true, episode: { id: EPISODE_ID, status: "closed", started: "2026-12-09T10:00:00.000Z", brain_pages: [PAGE_REL], outcome: `He sent the quote.\n\nNotes: ${NOTE_REL}` } });
  });

  it("findDryRunEpisode refuses an id held by two files in different months", async () => {
    await writeEpisode(episode({ started: "2026-11-09T10:00:00.000Z", last_turn: "2026-11-09T10:00:00.000Z" }), "2026-11");
    expect(await findDryRunEpisode(zaki, EPISODE_ID)).toEqual({ ok: false, message: "The dry run did not start: the episode was found twice." });
  });
});

// BT-5i/T-0261 (the orchestrator's acceptance, T-0266 rt1 S1; TRU-5, LRN-3): the running plugin's dry-run dependencies,
// driven through the real factory index.server.ts calls, make a folder whose settings deny every MCP tool. A factory that
// wired another folder maker, or another app-data folder, fails here.
describe("createDryRunDeps, the running plugin's wiring (TRU-5, LRN-3)", () => {
  it("createDryRunDeps prepares each run in its own dry-run folder under the home's app-data folder, with the mcp__* deny exactly once", async () => {
    const home = path.join(root, "home");
    const deps = createDryRunDeps(home);
    const files = DRAFT.map((file) => ({ path: file.name, content: file.text }));
    const made = await deps.prepareFolder({ zakiFolder: zaki, appData: deps.appData, runId: RUN_ID, files, log: () => undefined });
    const folder = dryRunFolderFor(appDataFor(process.platform, home), RUN_ID);
    const settings = JSON.parse(readFileSync(path.join(folder, ".claude", "settings.json"), "utf8")) as { permissions: { deny: string[] } };
    expect([deps.appData, made.ok && made.folder, settings.permissions.deny.filter((rule) => rule === "mcp__*").length]).toEqual([appDataFor(process.platform, home), folder, 1]);
  });
});
