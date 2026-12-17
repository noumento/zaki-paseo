// BT-5/T-0114: one onboarding run end to end against the typed Paseo fake and a temporary Zaki folder
// (ONB-6). Synthetic content only. The fake session "writes" its result file when it is created or when an
// answer arrives. Every expected sentence is typed out here, never built from the module under test.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { zakiSettingsSchema, type ZakiSettings } from "../../shared/settings";
import { readAsks } from "../connectors/store";
import { CONNECTORS_UNREADABLE } from "../../shared/connectors";
import { readTypeIds } from "../ontology/read";
import { TEMPLATES } from "../templates/registry";
import { createFakeAgents, createFakeServer, fakePermissionRequest, waitResult, type FakeAgents, type FakeCreateOptions } from "../testing/fake-paseo";
import { onboardingDenyResponse } from "./permission";
import { ingestOnboardingResult } from "./suggestions";
import { buildOnboardingRequest, type OnboardingRequestInput } from "./request";
import { appDataFor, workFolderFor } from "../work-folder";
import { ONBOARDING_SKILL_PATH } from "../templates/onboarding-skill";
import {
  checkOnboardingGuardrails,
  createOnboardingDeps,
  createOnboardingRunner,
  ONBOARDING_GUARDRAIL_PATHS,
  ONBOARDING_TIME_LIMIT_MS,
  registerOnboardingRpcs,
  type OnboardingRunner,
  type OnboardingRunnerDeps,
} from "./run";

const posixIt = it.skipIf(process.platform === "win32");
const START = new Date("2026-12-05T10:00:00.000Z");
const RUN_ID = "20261205T100000Z-00000001";
const RUN_ID_2 = "20261205T100100Z-00000001";
const OPUS = "claude/claude-opus-5-5";
const TYPES = ["person", "company", "project", "meeting", "topic", "decision"];
const RESULT = `onboarding-runs/${RUN_ID}/result.json`;
const ALREADY = "An onboarding run is already going. Wait for it to finish before you start another.";
const NOTION_SEARCH = "mcp__claude_ai_Notion__notion-search";
const CLIENT = {
  id: "client",
  heading: "Clients",
  description: "A business he does paid work for.",
  reason: "Pages in every period track work for named businesses.",
  sources: [{ title: "Quote for the shop fit-out", url: "https://www.notion.so/2f1c03fd217f8000a1b2c3d4e5f60718" }],
};

let root: string;
let zaki: string;
/** SRC-12 (T-0126): the working folder the fake prepare answers, outside the Zaki folder. */
let work: string;
let clock: Date;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0114-run-"));
  zaki = path.join(root, "Zaki");
  work = path.join(root, "work", "onboarding-0123456789ab");
  await mkdir(zaki, { recursive: true });
  await writeFile(path.join(zaki, "ontology.md"), "# Types\n");
  // BT-5d/T-0177: Set up's record, so the folder is one set up before the upgrade (the SRC-5 seed's case).
  await mkdir(path.join(zaki, "state"));
  await writeFile(path.join(zaki, "state", "templates.json"), '{ "schema": 1, "files": {} }\n');
  clock = new Date(START);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const at = (rel: string) => path.join(zaki, ...rel.split("/"));
/** The stored suggestions as "id:status", or "<missing>" when there is no suggestions file. */
const storedIds = () =>
  existsSync(at("state/ontology-suggestions.json"))
    ? JSON.parse(readFileSync(at("state/ontology-suggestions.json"), "utf8")).suggestions.map((s: { id: string; status: string }) => `${s.id}:${s.status}`)
    : "<missing>";

interface Harness {
  runner: OnboardingRunner;
  agents: FakeAgents;
  built: OnboardingRequestInput[];
  logs: string[];
  settings: { current: ZakiSettings };
}

function harness(over: Partial<OnboardingRunnerDeps> = {}): Harness {
  const agents = createFakeAgents();
  const built: OnboardingRequestInput[] = [];
  const logs: string[] = [];
  const settings = { current: zakiSettingsSchema.parse({ models: { gather: "claude/claude-haiku-5-5", compile: OPUS } }) };
  const deps: OnboardingRunnerDeps = {
    readSettings: async () => ({ ok: true, settings: settings.current }),
    resolveFolder: () => ({ ok: true, folder: zaki }),
    buildRequest: (input) => {
      built.push(input);
      return buildOnboardingRequest(input);
    },
    now: () => clock,
    randomBytes: (count) => Uint8Array.from({ length: count }, (_, i) => (i === count - 1 ? 1 : 0)),
    env: {},
    timeLimitMs: ONBOARDING_TIME_LIMIT_MS,
    log: (line) => void logs.push(line),
    checkGuardrails: async () => null,
    prepareWorkFolder: async () => ({ ok: true, folder: work }),
    readTypes: async () => TYPES,
    pause: async () => {},
    ingestResult: (folder, runId) => ingestOnboardingResult(folder, runId, 256 * 1024),
    ...over,
  };
  return { runner: createOnboardingRunner(deps), agents, built, logs, settings };
}

/** A settings handle for the deps factory; the tests that need values use the fake server's. */
function handle() {
  return createFakeServer().registerSettings({ id: "zaki", scope: "host" as const, version: 1, schema: zakiSettingsSchema });
}

const createOptions = (agents: FakeAgents): FakeCreateOptions[] =>
  agents.calls.flatMap((call) => (call.op === "create" ? [call.options] : []));

async function writeTemplates(rels: readonly string[]) {
  for (const rel of rels) {
    const entry = TEMPLATES.files.find((f) => f.path === rel);
    await mkdir(path.dirname(at(rel)), { recursive: true });
    await writeFile(at(rel), entry?.content ?? "MISSING-TEMPLATE");
  }
}

describe("startOnboarding starts one background session (ONB-6)", () => {
  it("startOnboarding creates one session with the request it built, after making the run folder", async () => {
    const h = harness();
    let folderAtCreate = false;
    h.agents.script({ onCreate: async () => void (folderAtCreate = existsSync(at(`onboarding-runs/${RUN_ID}`))) });
    const started = await h.runner.startOnboarding({}, h.agents.paseo);
    const built = h.built.length === 1 ? buildOnboardingRequest(h.built[0]) : null;
    expect([started, folderAtCreate, createOptions(h.agents), h.built.map((b) => [b.runId, b.zakiFolder, b.existingTypes, b.now])]).toEqual([
      { ok: true, runId: RUN_ID },
      true,
      [built?.ok ? built.request : "NOT-BUILT"],
      [[RUN_ID, zaki, TYPES, START]],
    ]);
  });

  it("the session it creates is background, on the compile model, in the prepared working folder, and names the onboarding skill", async () => {
    const h = harness();
    h.agents.script({});
    await h.runner.startOnboarding({}, h.agents.paseo);
    const [options] = createOptions(h.agents);
    expect([options.background, options.config.provider, options.cwd, (options.prompt ?? "").split("\n")[0]]).toEqual([
      true,
      OPUS,
      // SRC-12 (T-0126): the folder the prepare answered, never the Zaki folder.
      work,
      "Run the Zaki onboarding skill (.claude/skills/onboarding/SKILL.md) with these values.",
    ]);
  });

  it("onboardingStatus says a run is going while its session runs", async () => {
    const h = harness();
    h.agents.script({});
    await h.runner.startOnboarding({}, h.agents.paseo);
    expect(await h.runner.onboardingStatus({})).toEqual({ ok: true, running: true, last: { runId: RUN_ID, status: "running", reason: null, suggestions: null } });
  });

  it("onboardingStatus says nothing has run when no onboarding has started", async () => {
    expect(await harness().runner.onboardingStatus({})).toEqual({ ok: true, running: false, last: null });
  });

  it("startOnboarding refuses a second start while one runs, with a sentence, and creates no second session", async () => {
    const h = harness();
    h.agents.script({});
    await h.runner.startOnboarding({}, h.agents.paseo);
    expect([await h.runner.startOnboarding({}, h.agents.paseo), h.agents.count("create")]).toEqual([{ ok: false, message: ALREADY }, 1]);
  });

  it("startOnboarding refuses a second start made in the same moment as the first", async () => {
    const h = harness();
    h.agents.script({});
    h.agents.script({});
    const [first, second] = await Promise.all([h.runner.startOnboarding({}, h.agents.paseo), h.runner.startOnboarding({}, h.agents.paseo)]);
    expect([first.ok, second, h.agents.count("create")]).toEqual([true, { ok: false, message: ALREADY }, 1]);
  });

  it("startOnboarding accepts a new start once the last run has ended", async () => {
    const h = harness();
    h.agents.script({ wait: waitResult("agent-1", "idle") });
    await h.runner.startOnboarding({}, h.agents.paseo);
    await h.runner.settled();
    clock = new Date("2026-12-05T10:01:00.000Z");
    h.agents.script({});
    expect([await h.runner.startOnboarding({}, h.agents.paseo), h.agents.count("create")]).toEqual([{ ok: true, runId: RUN_ID_2 }, 2]);
  });

  it("startOnboarding rejects an input that is not empty and starts nothing", async () => {
    const h = harness();
    h.agents.script({});
    await expect(h.runner.startOnboarding({ folder: "/x" }, h.agents.paseo)).rejects.toThrow();
    expect(h.agents.count("create")).toBe(0);
  });
});

describe("startOnboarding refuses before any session (ONB-6)", () => {
  it("startOnboarding refuses with the working folder's sentence, starts nothing and makes no run folder when the prepare refuses (SRC-12)", async () => {
    const prepared: string[] = [];
    const h = harness({ prepareWorkFolder: async (folder) => (prepared.push(folder), { ok: false, message: "WORK-SENTINEL" }) });
    h.agents.script({});
    expect([await h.runner.startOnboarding({}, h.agents.paseo), h.agents.count("create"), existsSync(at("onboarding-runs")), prepared]).toEqual([
      { ok: false, message: "WORK-SENTINEL" },
      0,
      false,
      [zaki],
    ]);
  });

  it("startOnboarding refuses with the guardrail's reason and starts nothing", async () => {
    const h = harness({ checkGuardrails: async () => "GUARDRAIL-SENTINEL" });
    h.agents.script({});
    expect([await h.runner.startOnboarding({}, h.agents.paseo), h.agents.count("create"), existsSync(at("onboarding-runs"))]).toEqual([
      { ok: false, message: "GUARDRAIL-SENTINEL" },
      0,
      false,
    ]);
  });

  it("startOnboarding refuses when no connector is switched on and starts nothing", async () => {
    const h = harness();
    h.settings.current = { ...h.settings.current, sources: [] };
    h.agents.script({});
    expect([await h.runner.startOnboarding({}, h.agents.paseo), h.agents.count("create")]).toEqual([
      { ok: false, message: "Switch on a tool in How Zaki keeps up first: Zaki suggests kinds of page only from tools that are switched on." },
      0,
    ]);
  });

  // BT-5b/T-0123 (ONB-11, SRC-4): the connectors in the prompt are his switches from the store.
  it("startOnboarding hands the request builder exactly the store's switched-on connectors, not a switched-off one", async () => {
    await mkdir(at("state"), { recursive: true });
    await writeFile(at("state/connectors.json"), JSON.stringify({ schema: 1, switchedOn: ["claude_ai_Beta"], rulings: [] }));
    const h = harness();
    h.agents.script({});
    await h.runner.startOnboarding({}, h.agents.paseo);
    expect(h.built.map((b) => b.connectors)).toEqual([["claude_ai_Beta"]]);
  });

  it("startOnboarding refuses with the store's sentence when the connectors file cannot be read, and starts nothing", async () => {
    await mkdir(at("state"), { recursive: true });
    await writeFile(at("state/connectors.json"), "{not json");
    const h = harness();
    h.agents.script({});
    expect([await h.runner.startOnboarding({}, h.agents.paseo), h.agents.count("create"), h.built.length]).toEqual([
      { ok: false, message: CONNECTORS_UNREADABLE },
      0,
      0,
    ]);
  });

  it("startOnboarding refuses when this run's folder already exists, and creates no session", async () => {
    await mkdir(at(`onboarding-runs/${RUN_ID}`), { recursive: true });
    const h = harness();
    h.agents.script({});
    expect([await h.runner.startOnboarding({}, h.agents.paseo), h.agents.count("create")]).toEqual([
      { ok: false, message: "The onboarding did not start: the onboarding run's folder already exists" },
      0,
    ]);
  });

  posixIt("startOnboarding refuses when onboarding-runs is a link out of the Zaki folder (POSIX only)", async () => {
    await mkdir(path.join(root, "elsewhere"));
    await symlink(path.join(root, "elsewhere"), at("onboarding-runs"));
    const h = harness();
    h.agents.script({});
    expect([await h.runner.startOnboarding({}, h.agents.paseo), h.agents.count("create")]).toEqual([
      { ok: false, message: "The onboarding did not start: the onboarding run's folder is not a plain folder inside the Zaki folder" },
      0,
    ]);
  });

  it("startOnboarding reports a session Paseo would not create, and the next start is accepted", async () => {
    const h = harness();
    h.agents.script({ createThrows: new Error("CREATE-SENTINEL") });
    const first = await h.runner.startOnboarding({}, h.agents.paseo);
    const status = await h.runner.onboardingStatus({});
    clock = new Date("2026-12-05T10:01:00.000Z");
    h.agents.script({});
    const second = await h.runner.startOnboarding({}, h.agents.paseo);
    expect([first, status, second.ok]).toEqual([
      { ok: false, message: "The onboarding did not start: the session could not be started: CREATE-SENTINEL" },
      { ok: true, running: false, last: { runId: RUN_ID, status: "failed", reason: "the session could not be started: CREATE-SENTINEL", suggestions: null } },
      true,
    ]);
  });
});

// BT-5b/T-0122: onboarding's connector tools follow his rulings for every switched-on connector (ONB-11, SRC-7,
// SRC-8, SRC-10), through the shared session loop.
describe("an onboarding run's connector tools (ONB-11)", () => {
  const AT = "2026-12-05T09:00:00.000Z";
  const BETA_ALLOWED = "mcp__claude_ai_Beta__list-things";
  const NEVER = "mcp__claude_ai_Notion__read-items";
  const UNRULED = "mcp__claude_ai_Beta__notion-search";
  const RETRY = { behavior: "deny", message: "Zaki does not allow this tool for this job. Carry on with the tools you have.", interrupt: false };

  beforeEach(async () => {
    await mkdir(at("state"), { recursive: true });
    const rulings = [
      { tool: NOTION_SEARCH, answer: "allow", at: AT },
      { tool: BETA_ALLOWED, answer: "allow", at: AT },
      { tool: NEVER, answer: "never", at: AT },
    ];
    await writeFile(at("state/connectors.json"), JSON.stringify({ schema: 1, switchedOn: ["claude_ai_Notion", "claude_ai_Beta"], rulings }));
  });

  const lastOf = (status: Awaited<ReturnType<OnboardingRunner["onboardingStatus"]>>) => (status.ok ? status.last : null);
  const answersOf = (h: Harness) => h.agents.calls.flatMap((call) => (call.op === "respondToPermission" ? [[call.requestId, call.response]] : []));
  const asking = (...requests: ReturnType<typeof fakePermissionRequest>[]) => waitResult("agent-1", "permission", { pendingPermissions: requests });

  it("approves an allowed tool of each switched-on connector and the run succeeds", async () => {
    const h = harness();
    const requests = [NOTION_SEARCH, BETA_ALLOWED].map((name, index) => fakePermissionRequest(name, { id: `p-${index}` }));
    h.agents.script({
      wait: [asking(requests[0]), asking(requests[1]), waitResult("agent-1", "idle")],
      onAnswer: async () => writeFile(at(RESULT), '{"status":"finished","run_id":"' + RUN_ID + '","suggestions":[]}'),
    });
    await h.runner.startOnboarding({}, h.agents.paseo);
    await h.runner.settled();
    expect([answersOf(h), lastOf(await h.runner.onboardingStatus({}))?.status]).toEqual([
      [["p-0", { behavior: "allow" }], ["p-1", { behavior: "allow" }]],
      "succeeded",
    ]);
  });

  it("records an ask that names the job onboarding and ends the run waiting for his answer (SRC-8)", async () => {
    const h = harness();
    h.agents.script({ wait: [asking(fakePermissionRequest(UNRULED, { id: "p-ask" }))] });
    await h.runner.startOnboarding({}, h.agents.paseo);
    await h.runner.settled();
    expect([lastOf(await h.runner.onboardingStatus({})), answersOf(h), await readAsks(zaki)]).toEqual([
      { runId: RUN_ID, status: "failed", reason: "Waiting for your answer on the Zaki screen", suggestions: null },
      [["p-ask", onboardingDenyResponse()]],
      { status: "valid", asks: [{ tool: UNRULED, server: "claude_ai_Beta", job: "onboarding", at: START.toISOString(), description: null }] },
    ]);
  });

  it("reads his rulings afresh at every decision, so a tool approved once is refused when he rules it never before the next request (SRC-4)", async () => {
    const h = harness();
    const requests = [0, 1].map((index) => fakePermissionRequest(NOTION_SEARCH, { id: `p-${index}` }));
    const ruledNever = { schema: 1, switchedOn: ["claude_ai_Notion", "claude_ai_Beta"], rulings: [{ tool: NOTION_SEARCH, answer: "never", at: AT }] };
    h.agents.script({
      wait: [asking(requests[0]), asking(requests[1]), waitResult("agent-1", "idle")],
      onAnswer: async (requestId) => {
        if (requestId === "p-0") await writeFile(at("state/connectors.json"), JSON.stringify(ruledNever));
      },
    });
    await h.runner.startOnboarding({}, h.agents.paseo);
    await h.runner.settled();
    expect(answersOf(h)).toEqual([["p-0", { behavior: "allow" }], ["p-1", RETRY]]);
  });

  it("records the request's title and description in its ask with control characters removed (SRC-8)", async () => {
    const h = harness();
    const request = { ...fakePermissionRequest(UNRULED, { id: "p-ask" }), title: "Se\u0007arch", description: "pages\r\n" };
    h.agents.script({ wait: [asking(request)] });
    await h.runner.startOnboarding({}, h.agents.paseo);
    await h.runner.settled();
    expect(await readAsks(zaki)).toEqual({
      status: "valid",
      asks: [{ tool: UNRULED, server: "claude_ai_Beta", job: "onboarding", at: START.toISOString(), description: "Search: pages" }],
    });
  });

  it("refuses a never tool three times on its own and stops the run on the fourth (SRC-10)", async () => {
    const h = harness();
    const requests = [0, 1, 2, 3].map((index) => fakePermissionRequest(NEVER, { id: `p-${index}` }));
    h.agents.script({ wait: requests.map((request) => asking(request)) });
    await h.runner.startOnboarding({}, h.agents.paseo);
    await h.runner.settled();
    expect([answersOf(h), lastOf(await h.runner.onboardingStatus({}))?.reason]).toEqual([
      [["p-0", RETRY], ["p-1", RETRY], ["p-2", RETRY], ["p-3", onboardingDenyResponse()]],
      "The session kept reaching for tools Zaki does not allow for this job, so the run was stopped.",
    ]);
  });
});

describe("an onboarding run's ending (ONB-6)", () => {
  async function ended(h: Harness) {
    await h.runner.startOnboarding({}, h.agents.paseo);
    await h.runner.settled();
    return h.runner.onboardingStatus({});
  }

  it("a refused request ends the run as failed: refused, archived, and the reason recorded", async () => {
    const h = harness();
    const bash = fakePermissionRequest("Bash", { id: "p-bash", input: { command: "rm -rf ~" } });
    h.agents.script({ wait: [waitResult("agent-1", "permission", { pendingPermissions: [bash] })] });
    const status = await ended(h);
    const answers = h.agents.calls.flatMap((call) => (call.op === "respondToPermission" ? [[call.requestId, call.response]] : []));
    expect([status, answers, h.agents.count("archive")]).toEqual([
      {
        ok: true,
        running: false,
        last: { runId: RUN_ID, status: "failed", reason: "the session asked to use Bash, which an onboarding run is never allowed; the run was stopped", suggestions: null },
      },
      [["p-bash", onboardingDenyResponse()]],
      1,
    ]);
  });

  it("a refused Write of ontology.md ends the run as failed and is not approved", async () => {
    const h = harness();
    const write = fakePermissionRequest("Write", { id: "p-write", input: { file_path: at("ontology.md"), content: "x" } });
    h.agents.script({ wait: [waitResult("agent-1", "permission", { pendingPermissions: [write] })] });
    const status = await ended(h);
    expect(status).toEqual({
      ok: true,
      running: false,
      last: {
        runId: RUN_ID,
        status: "failed",
        reason: "the session asked to use Write on a file that is not this run's result file, which an onboarding run is never allowed; the run was stopped",
        suggestions: null,
      },
    });
  });

  it("an approved search, then the result file, then idle ends the run succeeded", async () => {
    const h = harness();
    const search = fakePermissionRequest(NOTION_SEARCH, { id: "p-search", input: { query: "x" } });
    h.agents.script({
      wait: [waitResult("agent-1", "permission", { pendingPermissions: [search] }), waitResult("agent-1", "idle")],
      onAnswer: async () => writeFile(at(RESULT), '{"status":"finished","run_id":"' + RUN_ID + '","suggestions":[]}'),
    });
    const status = await ended(h);
    const answers = h.agents.calls.flatMap((call) => (call.op === "respondToPermission" ? [call.response] : []));
    expect([status, answers]).toEqual([{ ok: true, running: false, last: { runId: RUN_ID, status: "succeeded", reason: null, suggestions: { kept: 0, dropped: 0 } } }, [{ behavior: "allow" }]]);
  });

  it("a session that ends idle without a result file ends the run as failed", async () => {
    const h = harness();
    h.agents.script({ wait: waitResult("agent-1", "idle") });
    expect(await ended(h)).toEqual({
      ok: true,
      running: false,
      last: { runId: RUN_ID, status: "failed", reason: "the session wrote no result file, so the onboarding did not finish", suggestions: null },
    });
  });

  it("a finished run keeps its valid suggestions as open and records how many it kept and dropped (ONB-7)", async () => {
    const h = harness();
    const result = { status: "finished", run_id: RUN_ID, suggestions: [CLIENT, { ...CLIENT, id: "Bad" }, { ...CLIENT, id: "vendor", heading: "Vendors" }] };
    h.agents.script({ wait: waitResult("agent-1", "idle"), onCreate: async () => writeFile(at(RESULT), JSON.stringify(result)) });
    const status = await ended(h);
    expect([status, storedIds()]).toEqual([
      { ok: true, running: false, last: { runId: RUN_ID, status: "succeeded", reason: null, suggestions: { kept: 2, dropped: 1 } } },
      ["client:open", "vendor:open"],
    ]);
  });

  it("a finished run whose result names another run ends failed with a fixed sentence and keeps nothing (ONB-7)", async () => {
    const h = harness();
    const result = { status: "finished", run_id: RUN_ID_2, suggestions: [CLIENT] };
    h.agents.script({ wait: waitResult("agent-1", "idle"), onCreate: async () => writeFile(at(RESULT), JSON.stringify(result)) });
    expect([await ended(h), storedIds()]).toEqual([
      {
        ok: true,
        running: false,
        last: { runId: RUN_ID, status: "failed", reason: "the result file is not in the shape Zaki expects, so no suggestion was kept", suggestions: null },
      },
      "<missing>",
    ]);
  });

  it("a finished run ends failed with a fixed sentence when the suggestions file cannot be read, and leaves it as it was (ONB-7)", async () => {
    const h = harness();
    await mkdir(at("state"), { recursive: true });
    await writeFile(at("state/ontology-suggestions.json"), "{ skipped ids live here");
    h.agents.script({ wait: waitResult("agent-1", "idle"), onCreate: async () => writeFile(at(RESULT), JSON.stringify({ status: "finished", run_id: RUN_ID, suggestions: [CLIENT] })) });
    expect([await ended(h), readFileSync(at("state/ontology-suggestions.json"), "utf8")]).toEqual([
      {
        ok: true,
        running: false,
        last: { runId: RUN_ID, status: "failed", reason: "Zaki cannot read its suggestions file (state/ontology-suggestions.json), so no suggestion was kept", suggestions: null },
      },
      "{ skipped ids live here",
    ]);
  });

  it("a finished run ends failed with a fixed sentence when the suggestions file cannot be saved (ONB-7)", async () => {
    const h = harness({ ingestResult: async () => ({ ok: false, reason: "Zaki could not save the suggestions file, so no suggestion was kept" }) });
    h.agents.script({ wait: waitResult("agent-1", "idle"), onCreate: async () => writeFile(at(RESULT), JSON.stringify({ status: "finished", run_id: RUN_ID, suggestions: [] })) });
    expect(await ended(h)).toEqual({
      ok: true,
      running: false,
      last: { runId: RUN_ID, status: "failed", reason: "Zaki could not save the suggestions file, so no suggestion was kept", suggestions: null },
    });
  });

  it("a run that ends without a result file keeps no suggestion and never reads a result (ONB-7)", async () => {
    let ingests = 0;
    const h = harness({
      ingestResult: async () => {
        ingests++;
        return { ok: true, kept: 0, dropped: 0 };
      },
    });
    h.agents.script({ wait: waitResult("agent-1", "idle") });
    const status = await ended(h);
    expect([status.ok && status.last?.status, ingests, storedIds()]).toEqual(["failed", 0, "<missing>"]);
  });

  it("a second start is refused while a finished run's result is still being kept", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const h = harness({
      ingestResult: async () => {
        await gate;
        return { ok: true, kept: 0, dropped: 0 };
      },
    });
    h.agents.script({ wait: waitResult("agent-1", "idle"), onCreate: async () => writeFile(at(RESULT), JSON.stringify({ status: "finished", run_id: RUN_ID, suggestions: [] })) });
    await h.runner.startOnboarding({}, h.agents.paseo);
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    const second = await h.runner.startOnboarding({}, h.agents.paseo);
    release();
    await h.runner.settled();
    expect(second).toEqual({ ok: false, message: ALREADY });
  });

  it("a result file that is a folder ends the run as failed", async () => {
    const h = harness();
    h.agents.script({ wait: waitResult("agent-1", "idle"), onCreate: async () => void (await mkdir(at(RESULT))) });
    expect(await ended(h)).toEqual({ ok: true, running: false, last: { runId: RUN_ID, status: "failed", reason: "the result file is not a plain file", suggestions: null } });
  });

  posixIt("a result file that is a link ends the run as failed (POSIX only)", async () => {
    const h = harness();
    h.agents.script({ wait: waitResult("agent-1", "idle"), onCreate: async () => symlink(at("ontology.md"), at(RESULT)) });
    expect(await ended(h)).toEqual({ ok: true, running: false, last: { runId: RUN_ID, status: "failed", reason: "the result file is not a plain file", suggestions: null } });
  });

  it("a result file with a second name ends the run as failed", async () => {
    const h = harness();
    h.agents.script({
      wait: waitResult("agent-1", "idle"),
      onCreate: async () => {
        // The run's start already made state/ when it read the connectors store (ONB-11).
        await mkdir(at("state"), { recursive: true });
        await writeFile(at("state/planted.json"), "{}");
        await link(at("state/planted.json"), at(RESULT));
      },
    });
    expect(await ended(h)).toEqual({ ok: true, running: false, last: { runId: RUN_ID, status: "failed", reason: "the result file is not a plain file", suggestions: null } });
  });

  it("the session's Write of its own result file is approved through the real wiring, and the run succeeds", async () => {
    const h = harness();
    const write = fakePermissionRequest("Write", { id: "p-write", input: { file_path: at(RESULT), content: "{}" } });
    h.agents.script({
      wait: [waitResult("agent-1", "permission", { pendingPermissions: [write] }), waitResult("agent-1", "idle")],
      onAnswer: async (requestId) => {
        if (requestId === "p-write") await writeFile(at(RESULT), '{"status":"finished","run_id":"' + RUN_ID + '","suggestions":[]}');
      },
    });
    const status = await ended(h);
    const answers = h.agents.calls.flatMap((call) => (call.op === "respondToPermission" ? [[call.requestId, call.response]] : []));
    expect([status, answers]).toEqual([
      { ok: true, running: false, last: { runId: RUN_ID, status: "succeeded", reason: null, suggestions: { kept: 0, dropped: 0 } } },
      [["p-write", { behavior: "allow" }]],
    ]);
  });

  it("a result file over 256 KiB ends the run as failed", async () => {
    const h = harness();
    h.agents.script({ wait: waitResult("agent-1", "idle"), onCreate: async () => writeFile(at(RESULT), "x".repeat(256 * 1024 + 1)) });
    expect(await ended(h)).toEqual({ ok: true, running: false, last: { runId: RUN_ID, status: "failed", reason: "the result file is too large to read", suggestions: null } });
  });

  it("a session that runs out of time ends the run as timed out", async () => {
    const h = harness();
    h.agents.script({ wait: waitResult("agent-1", "timeout") });
    expect(await ended(h)).toEqual({
      ok: true,
      running: false,
      last: { runId: RUN_ID, status: "timed_out", reason: "the onboarding run took longer than 20 minutes and was stopped", suggestions: null },
    });
  });
});

describe("the onboarding guardrails (ONB-6)", () => {
  it("checkOnboardingGuardrails passes the files setup wrote and refuses an edited onboarding skill", async () => {
    await writeTemplates([".claude/settings.json", ".claude/skills/onboarding/SKILL.md"]);
    const before = await checkOnboardingGuardrails(zaki);
    await writeFile(at(".claude/skills/onboarding/SKILL.md"), "edited");
    expect([before, await checkOnboardingGuardrails(zaki)]).toEqual([
      null,
      "Onboarding is off: .claude/skills/onboarding/SKILL.md in the Zaki folder is not the file Zaki wrote, and it holds the onboarding's safety rules. Replace it with .claude/skills/onboarding/SKILL.md.zaki-new, or delete it and run setup again.",
    ]);
  });

  it("checkOnboardingGuardrails refuses an edited permission settings file", async () => {
    await writeTemplates([".claude/settings.json", ".claude/skills/onboarding/SKILL.md"]);
    await writeFile(at(".claude/settings.json"), "{}\n");
    expect(await checkOnboardingGuardrails(zaki)).toBe(
      "Onboarding is off: .claude/settings.json in the Zaki folder is not the file Zaki wrote, and it holds the onboarding's safety rules. Replace it with .claude/settings.json.zaki-new, or delete it and run setup again.",
    );
  });

  it("a start through the real guardrail check is refused when the onboarding skill was edited, and creates no session", async () => {
    await writeTemplates([".claude/settings.json", ".claude/skills/onboarding/SKILL.md"]);
    await writeFile(at(".claude/skills/onboarding/SKILL.md"), "edited");
    const h = harness({ checkGuardrails: checkOnboardingGuardrails });
    h.agents.script({});
    expect([await h.runner.startOnboarding({}, h.agents.paseo), h.agents.count("create")]).toEqual([
      {
        ok: false,
        message:
          "Onboarding is off: .claude/skills/onboarding/SKILL.md in the Zaki folder is not the file Zaki wrote, and it holds the onboarding's safety rules. Replace it with .claude/skills/onboarding/SKILL.md.zaki-new, or delete it and run setup again.",
      },
      0,
    ]);
  });
});

describe("createOnboardingDeps and registerOnboardingRpcs (ONB-6)", () => {
  it("checks the permission file and the onboarding skill, so an empty folder is refused", async () => {
    await rm(zaki, { recursive: true });
    await mkdir(zaki);
    const deps = createOnboardingDeps(handle(), () => ({ ok: true, root }), root);
    expect([[...ONBOARDING_GUARDRAIL_PATHS], await deps.checkGuardrails(zaki)]).toEqual([
      [".claude/settings.json", ".claude/skills/onboarding/SKILL.md"],
      "Set up the Zaki folder first: .claude/settings.json is missing.",
    ]);
  });

  it("prepares the real working folder outside the Zaki folder, holding the onboarding skill, under the home's app-data folder (SRC-12)", async () => {
    const deps = createOnboardingDeps(handle(), () => ({ ok: true, root }), root);
    const folder = workFolderFor(appDataFor(process.platform, root), "onboarding");
    expect(await deps.prepareWorkFolder(zaki)).toEqual({ ok: true, folder });
    expect([path.relative(zaki, folder).startsWith(".."), existsSync(path.join(folder, ...ONBOARDING_SKILL_PATH.split("/")))]).toEqual([true, true]);
  });

  it("uses the real request builder, the ontology reader and a 20-minute limit", () => {
    const deps = createOnboardingDeps(handle(), () => ({ ok: true, root }), root);
    expect([deps.buildRequest === buildOnboardingRequest, deps.readTypes === readTypeIds, deps.timeLimitMs]).toEqual([true, true, 20 * 60 * 1000]);
  });

  it("keeps a finished run's suggestions through the real suggestions store (ONB-7)", async () => {
    const deps = createOnboardingDeps(handle(), () => ({ ok: true, root }), root);
    await mkdir(at(`onboarding-runs/${RUN_ID}`), { recursive: true });
    await writeFile(at(RESULT), JSON.stringify({ status: "finished", run_id: RUN_ID, suggestions: [CLIENT] }));
    expect([await deps.ingestResult(zaki, RUN_ID), JSON.parse(readFileSync(at("state/ontology-suggestions.json"), "utf8")).suggestions.map((s: { id: string }) => s.id)]).toEqual([
      { ok: true, kept: 1, dropped: 0 },
      ["client"],
    ]);
  });

  it("resolves the folder setting through the folder rules, refusing a folder that holds the plugin", () => {
    const deps = createOnboardingDeps(handle(), () => ({ ok: true, root: path.join(root, "plugin") }), root);
    expect([
      deps.resolveFolder(zakiSettingsSchema.parse({ folder: zaki })),
      deps.resolveFolder(zakiSettingsSchema.parse({ folder: root })).ok,
    ]).toEqual([{ ok: true, folder: realpathSync.native(zaki) }, false]);
  });

  it("reads the settings afresh on every call (SET-2)", async () => {
    const server = createFakeServer();
    const settings = server.registerSettings({ id: "zaki", scope: "host" as const, version: 1, schema: zakiSettingsSchema });
    const deps = createOnboardingDeps(settings, () => ({ ok: true, root }), root);
    server.setSettingsValues("zaki", { models: { compile: "claude/claude-haiku-5-5" } });
    const first = await deps.readSettings();
    server.setSettingsValues("zaki", { models: { compile: OPUS } });
    const second = await deps.readSettings();
    expect([first.ok && first.settings.models.compile, second.ok && second.settings.models.compile]).toEqual(["claude/claude-haiku-5-5", OPUS]);
  });

  it("registerOnboardingRpcs registers the start and status calls, in that order", () => {
    const server = createFakeServer();
    registerOnboardingRpcs(server, harness().runner);
    expect([...server.handlers.keys()]).toEqual(["onboarding.start", "onboarding.status"]);
  });

  it("the registered start call hands the handler's own paseo to the runner", async () => {
    const server = createFakeServer();
    const h = harness();
    registerOnboardingRpcs(server, h.runner);
    h.agents.script({});
    const entry = server.handlers.get("onboarding.start");
    const call = entry?.handler as unknown as (input: unknown, context: unknown) => Promise<unknown>;
    expect([await call({}, { paseo: h.agents.paseo }), h.agents.count("create")]).toEqual([{ ok: true, runId: RUN_ID }, 1]);
  });
});
