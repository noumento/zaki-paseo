// BT-6c/T-0300 (MTG-2, MTG-3, MTG-5): one meeting's prep end to end against the typed Paseo fake and a temporary Zaki
// folder. Synthetic content only. Every expected sentence is typed out here, never built from the module under test.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eventFingerprint, meetingRefOf } from "../../shared/calendar";
import { zakiSettingsSchema } from "../../shared/settings";
import { readAsks, recordAsk } from "../connectors/store";
import { nodeStoreFs } from "../runs-store";
import { withTaskWriteLock } from "../tasks/lock";
import { TEMPLATES } from "../templates/registry";
import { createFakeAgents, type FakeAgentScript, fakePermissionRequest, waitResult } from "../testing/fake-paseo";
import { MEETING } from "./meeting.fixture";
import { createPrepDeps, createPrepRunner, PREP_GUARDRAIL_PATHS, type PrepRunnerDeps } from "./run";
import { briefFileStem, readStoredBrief } from "./store";

const START = new Date("2026-12-21T08:00:00.000Z");
const RUN = "20261221T080000Z-00000001";
const REF = meetingRefOf(MEETING);
const OTHER = { ...MEETING, id: "AAMkAD=_evt-2" };
const SETTINGS = zakiSettingsSchema.parse({ models: { prep: "claude/claude-opus-5-5" } });
const ALLOWED = "mcp__claude_ai_Mail__search";
const UNRULED = "mcp__claude_ai_Mail__read-item";
const USAGE = { inputTokens: 1200, cachedInputTokens: 0, outputTokens: 300, totalCostUsd: 0.12, contextWindowMaxTokens: 200_000, contextWindowUsedTokens: 1500 };

let root: string;
let zaki: string;
let work: string;
let clock: Date;
let ids: number;
let logs: string[];

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0300-run-"));
  zaki = path.join(root, "Zaki");
  work = path.join(root, "work", "prep-0123456789ab");
  await mkdir(path.join(zaki, "state"), { recursive: true });
  clock = new Date(START);
  ids = 0;
  logs = [];
  await connectors(["claude_ai_Mail"]);
});
afterEach(() => rm(root, { recursive: true, force: true }));

const connectors = (switchedOn: string[]) =>
  writeFile(path.join(zaki, "state", "connectors.json"), JSON.stringify({ schema: 1, switchedOn, rulings: [{ tool: ALLOWED, answer: "allow", at: START.toISOString() }] }));
const resultOf = (runId: string, over: Record<string, unknown> = {}) =>
  JSON.stringify({ status: "finished", run_id: runId, expected: "Bring the numbers.", about: "The Q4 budget.", whos_coming: "Ana Cole.", links: [], tasks: [], ...over });
const runFolder = (runId = RUN) => path.join(zaki, "prep-runs", runId);
const leaves = (over?: Record<string, unknown>, runId = RUN) => () => writeFile(path.join(runFolder(runId), "result.json"), resultOf(runId, over));

function harness(over: Partial<PrepRunnerDeps> = {}) {
  const agents = createFakeAgents();
  const runner = createPrepRunner({
    now: () => clock,
    randomBytes: (count) => Uint8Array.from({ length: count }, (_, i) => (i === count - 1 ? (ids += 1) : 0)),
    env: {},
    storeFs: nodeStoreFs,
    timeLimitMs: 10 * 60 * 1000,
    timeZone: "UTC",
    log: (line) => void logs.push(line),
    pause: async () => {},
    checkGuardrails: async () => null,
    prepareWorkFolder: async () => ({ ok: true, folder: work }),
    ...over,
  });
  const prepare = (event = MEETING) => runner.prepare({ zakiFolder: zaki, settings: SETTINGS, event }, agents.paseo);
  return { agents, runner, prepare };
}
/** Runs one prep whose session does what the script says. */
async function run(script: FakeAgentScript, over?: Partial<PrepRunnerDeps>) {
  const h = harness(over);
  h.agents.script(script);
  return { ...h, outcome: await h.prepare() };
}
const idle = waitResult("agent-1", "idle", { lastUsage: USAGE });
const asking = (...requests: ReturnType<typeof fakePermissionRequest>[]) => waitResult("agent-1", "permission", { pendingPermissions: requests });
const keepOne = () => run({ onCreate: leaves({ about: "First." }), wait: idle });
const settle = async (done: () => boolean) => { for (let i = 0; i < 400 && !done(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5)); };

describe("a prep that succeeds (MTG-2, MTG-3)", () => {
  it("keeps the checked brief with the start time and the fingerprint of the event it was given", async () => {
    const h = harness();
    h.agents.script({ onCreate: async () => { clock = new Date("2026-12-21T08:04:00.000Z"); await leaves()(); }, wait: idle });
    const outcome = await h.prepare();
    const stored = await readStoredBrief(zaki, REF);
    expect([outcome, stored.record, stored.brief?.about]).toEqual([
      { started: true, runId: RUN, status: "succeeded", reason: null, waitingForAnswer: false, usage: USAGE, durationMs: 240_000 },
      { schema: 1, meeting: REF, preparedAt: START.toISOString(), fingerprint: eventFingerprint(MEETING), failedAt: null },
      "The Q4 budget.",
    ]);
  });
  it("starts one background session in the work folder, its own run folder made first, naming only the tools she allowed", async () => {
    let there = false;
    const { agents } = await run({ onCreate: async () => { there = existsSync(runFolder()); await leaves()(); }, wait: idle });
    const created = agents.calls.flatMap((call) => (call.op === "create" ? [call.options] : []));
    const lines = (created[0]?.prompt ?? "").split("\n");
    expect([created.length, created[0]?.background, created[0]?.cwd, there, lines[3], lines[6]]).toEqual([1, true, work, true, "allowed_tools: " + ALLOWED, "web_notes: none"]);
  });
  it("names the web notes folder once there is one", async () => {
    await mkdir(path.join(zaki, "sources", "web"), { recursive: true });
    const { agents } = await run({ onCreate: leaves(), wait: idle });
    const [created] = agents.calls;
    expect(created?.op === "create" && (created.options.prompt ?? "").includes("\nweb_notes: " + path.join(zaki, "sources", "web") + "\n")).toBe(true);
  });
  it("logs one line of numbers, with nothing of the meeting in it", async () => {
    await run({ onCreate: leaves({ links: [{ label: "x", target: "javascript:alert(1)" }] }), wait: idle });
    expect(logs).toEqual([`zaki-paseo: prep run ${RUN} succeeded: 0 s, 1200 input, 300 output tokens, 0.12 USD, 1 links and 0 task drafts dropped`]);
  });
  it("runs on the brain alone when no connector is switched on", async () => {
    await connectors([]);
    expect((await run({ onCreate: leaves(), wait: idle })).outcome).toMatchObject({ started: true, status: "succeeded" });
  });
});

describe("the tasks it suggests (MTG-4, BT-6c/T-0302)", () => {
  const TASKS = [{ title: "Prepare the Q4 numbers", brief: "Ana asked.", next_step: "Open the draft." }];
  const taskFiles = () => readdirSync(path.join(zaki, "tasks"));
  beforeEach(() => mkdir(path.join(zaki, "tasks")));

  it("a prep's suggestions are on her board while the meeting still counts as being prepared, once its brief is kept", async () => {
    let seen: unknown[] = [];
    const h = harness({
      log: (line) => {
        logs.push(line);
        if (line.includes(" tasks: ")) seen = [taskFiles(), h.runner.isPreparing(REF), existsSync(path.join(zaki, "state", "briefs", briefFileStem(REF) + ".md"))];
      },
    });
    h.agents.script({ onCreate: leaves({ tasks: TASKS }), wait: idle });
    await h.prepare();
    expect([seen, h.runner.isPreparing(REF), logs[0]]).toEqual([[["t-000000000002.md"], true, true], false, `zaki-paseo: prep run ${RUN} tasks: 1 created`]);
  });
  it("a prep's suggestions wait for whoever is changing a task, so neither writes over the other", async () => {
    let release = () => {};
    const held = withTaskWriteLock(() => new Promise<void>((resolve) => { release = resolve; }));
    const h = harness();
    h.agents.script({ onCreate: leaves({ tasks: TASKS }), wait: idle });
    const prep = h.prepare();
    await settle(() => existsSync(path.join(zaki, "state", "briefs", briefFileStem(REF) + ".md")));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const whileHeld = [existsSync(path.join(zaki, "state", "briefs", briefFileStem(REF) + ".md")), taskFiles()];
    release();
    await Promise.all([held, prep]);
    expect([whileHeld, taskFiles()]).toEqual([[true, []], ["t-000000000002.md"]]);
  });
  it("a prep's suggestions are due on her local date", async () => {
    const h = harness({ timeZone: "Asia/Tokyo" });
    h.agents.script({ onCreate: leaves({ tasks: TASKS }), wait: idle });
    await h.prepare({ ...MEETING, start: "2026-12-21T16:00:00.000Z", end: "2026-12-21T17:00:00.000Z" });
    expect(readFileSync(path.join(zaki, "tasks", "t-000000000002.md"), "utf8")).toContain('due: {"date":"2026-12-22",');
  });
  it("a second prep that words the same need differently suggests nothing more", async () => {
    await run({ onCreate: leaves({ tasks: TASKS }), wait: idle });
    const before = taskFiles();
    clock = new Date("2026-12-22T07:00:00.000Z");
    const again = "20261222T070000Z-00000003";
    const { outcome } = await run({ onCreate: leaves({ tasks: [{ ...TASKS[0], title: "Present the Q4 numbers" }] }, again), wait: idle });
    expect([outcome, taskFiles(), logs[2]]).toEqual([expect.objectContaining({ status: "succeeded", runId: again }), before, `zaki-paseo: prep run ${again} tasks: 1 skipped`]);
  });
  it("a prep with no draft still moves the due date of the meeting's suggestion", async () => {
    await run({ onCreate: leaves({ tasks: TASKS }), wait: idle });
    const h = harness();
    h.agents.script({ onCreate: leaves({}, "20261221T080000Z-00000003"), wait: idle });
    await h.prepare({ ...MEETING, start: "2026-12-21T15:00:00.000Z", end: "2026-12-21T16:00:00.000Z" });
    expect(readFileSync(path.join(zaki, "tasks", "t-000000000002.md"), "utf8")).toContain('due: {"date":"2026-12-21","wording":"the day of the meeting"}');
  });
  it("a prep whose brief cannot be saved suggests nothing", async () => {
    const broken = { ...nodeStoreFs, rename: async () => { throw Object.assign(new Error("disk"), { code: "ENOSPC" }); } };
    const { outcome } = await run({ onCreate: leaves({ tasks: TASKS }), wait: idle }, { storeFs: broken });
    expect([outcome, taskFiles()]).toEqual([expect.objectContaining({ status: "failed" }), []]);
  });
  it("suggestions that cannot be written are logged as a number, and the brief stands", async () => {
    await rm(path.join(zaki, "tasks"), { recursive: true });
    const { outcome } = await run({ onCreate: leaves({ tasks: TASKS }), wait: idle });
    expect([outcome, (await readStoredBrief(zaki, REF)).record?.failedAt, logs[0]]).toEqual([expect.objectContaining({ status: "succeeded", reason: null }), null, `zaki-paseo: prep run ${RUN} tasks: 1 failed`]);
  });
});

describe("the judge is asked, and a question is recorded (MTG-2, SRC-8)", () => {
  it("an allowed tool and a brain read are approved and the prep goes on", async () => {
    await mkdir(path.join(zaki, "wiki", "person"), { recursive: true });
    const requests = [fakePermissionRequest(ALLOWED, { id: "a" }), fakePermissionRequest("Read", { id: "b", input: { file_path: path.join(zaki, "wiki", "person", "ana-cole.md") } })];
    const { agents, outcome } = await run({ onCreate: leaves(), wait: [asking(...requests), idle] });
    const answers = agents.calls.flatMap((call) => (call.op === "respondToPermission" ? [[call.requestId, call.response.behavior]] : []));
    expect([answers, outcome.started && outcome.status]).toEqual([[["a", "allow"], ["b", "allow"]], "succeeded"]);
  });
  it("her switches are read afresh for each request, so a tool she turns off during a prep is no longer approved (SRC-4)", async () => {
    const { outcome } = await run({ onAnswer: async () => connectors([]), wait: [asking(fakePermissionRequest(ALLOWED, { id: "a" })), asking(fakePermissionRequest(ALLOWED, { id: "b" }))] });
    expect(outcome).toMatchObject({ status: "failed", reason: `the session asked to use ${ALLOWED}, which a prep is never allowed; the run was stopped` });
  });
  const ITEM = { tool: UNRULED, server: "claude_ai_Mail", job: "prep", at: START.toISOString(), description: null };
  const answersOf = (agents: ReturnType<typeof createFakeAgents>) => agents.calls.flatMap((call) => (call.op === "respondToPermission" ? [call.response] : []));
  const NOT_YET = { behavior: "deny", message: "The user has not allowed that tool yet. Carry on without it and do not call it again.", interrupt: false };
  it("a tool nobody has ruled on is refused alone, its question is recorded before the answer, and the brief is kept", async () => {
    let askedAtAnswer = 0;
    const { agents, outcome } = await run({ onCreate: leaves(), onAnswer: async () => { askedAtAnswer = (await readAsks(zaki)).asks.length; }, wait: [asking(fakePermissionRequest(UNRULED)), idle] });
    expect([outcome, answersOf(agents), askedAtAnswer, (await readAsks(zaki)).asks, (await readStoredBrief(zaki, REF)).brief?.about]).toEqual([
      expect.objectContaining({ status: "succeeded", reason: null, waitingForAnswer: true }),
      [NOT_YET],
      1,
      [ITEM],
      "The Q4 budget.",
    ]);
  });
  it("four different tools nobody has ruled on leave four questions and a kept brief", async () => {
    const names = ["read-a", "read-b", "read-c", "read-d"].map((name) => "mcp__claude_ai_Mail__" + name);
    const { outcome } = await run({ onCreate: leaves(), wait: [...names.map((name) => asking(fakePermissionRequest(name))), idle] });
    expect([outcome, (await readAsks(zaki)).asks.map((one) => one.tool)]).toEqual([expect.objectContaining({ status: "succeeded", waitingForAnswer: true }), names]);
  });
  it("five questions are recorded and a sixth tool is refused without one, and the brief is kept (one of the five was open before)", async () => {
    const names = [1, 2, 3, 4, 5, 6].map((i) => "mcp__claude_ai_Mail__read-" + i);
    await recordAsk(zaki, { tool: names[0], job: "gather" }, { fs: nodeStoreFs, now: () => START });
    const { agents, outcome } = await run({ onCreate: leaves(), wait: [...names.map((name) => asking(fakePermissionRequest(name))), idle] });
    expect([outcome, answersOf(agents), (await readAsks(zaki)).asks.map((one) => one.tool)]).toEqual([
      expect.objectContaining({ status: "succeeded", waitingForAnswer: true }),
      names.map(() => NOT_YET),
      names.slice(0, 5),
    ]);
  });
  it("a question that cannot be recorded is logged, the tool is still refused alone, and the prep goes on", async () => {
    await writeFile(path.join(zaki, "state", "connector-asks.json"), "{");
    const { agents, outcome } = await run({ onCreate: leaves(), wait: [asking(fakePermissionRequest(UNRULED)), idle] });
    expect([outcome, answersOf(agents), logs[0]]).toEqual([
      expect.objectContaining({ status: "succeeded", waitingForAnswer: false }),
      [NOT_YET],
      `zaki-paseo: prep run ${RUN} question not recorded: asks-unreadable`,
    ]);
  });
  it("a request whose check throws ends the prep, and the tool is never approved", async () => {
    await writeFile(path.join(zaki, "state", "connector-asks.json"), "{");
    const log = (line: string) => { if (line.includes("question not recorded")) throw new Error("no log"); };
    const { agents, outcome } = await run({ onCreate: leaves(), wait: [asking(fakePermissionRequest(UNRULED)), idle] }, { log });
    expect([outcome, answersOf(agents).map((answer) => answer.behavior)]).toEqual([expect.objectContaining({ status: "failed", reason: "the request could not be checked: no log" }), ["deny"]]);
  });
  it("a prep whose only question was already open still says it waits for an answer", async () => {
    await recordAsk(zaki, { tool: UNRULED, job: "gather" }, { fs: nodeStoreFs, now: () => START });
    const { outcome } = await run({ onCreate: leaves(), wait: [asking(fakePermissionRequest(UNRULED)), idle] });
    expect([outcome, (await readAsks(zaki)).asks.length]).toEqual([expect.objectContaining({ status: "succeeded", waitingForAnswer: true }), 1]);
  });
  it("a prep that fails after a question says it waits for an answer too, and the question keeps the tool's description", async () => {
    const described = { ...fakePermissionRequest(UNRULED), description: "Reads one message" };
    const { outcome } = await run({ wait: [asking(described), asking(fakePermissionRequest("Bash"))] });
    expect([outcome, (await readAsks(zaki)).asks]).toEqual([expect.objectContaining({ status: "failed", waitingForAnswer: true }), [{ ...ITEM, description: "Reads one message" }]]);
  });
  it("a shell command ends the prep and is not a question", async () => {
    expect((await run({ wait: [asking(fakePermissionRequest("Bash"))] })).outcome).toMatchObject({
      status: "failed",
      waitingForAnswer: false,
      reason: "the session asked to use Bash, which a prep is never allowed; the run was stopped",
    });
  });
});

describe("a prep that fails keeps the last good brief (MTG-3, MTG-5)", () => {
  const LATER_RUN = "20261221T110000Z-00000002";
  const cases: [string, FakeAgentScript, string, string][] = [
    ["writes no result file", { wait: idle }, "failed", "the session wrote no result file, so the prep did not finish"],
    ["writes a brief with a part missing", { onCreate: leaves({ about: undefined }, LATER_RUN), wait: idle }, "failed", "the result file does not match the expected format"],
    ["ends with an error", { wait: waitResult("agent-1", "error", { error: "boom" }) }, "failed", "the session ended with an error: boom"],
    ["takes too long", { wait: waitResult("agent-1", "timeout") }, "timed_out", "the prep took longer than 10 minutes and was stopped"],
    ["cannot be started", { createThrows: new Error("no provider") }, "failed", "the session could not be started: no provider"],
  ];
  it.each(cases)("a session that %s records the failure and changes no brief", async (_, script, status, reason) => {
    await keepOne();
    const before = await readStoredBrief(zaki, REF);
    clock = new Date("2026-12-21T11:00:00.000Z");
    const { outcome } = await run(script);
    expect([outcome, await readStoredBrief(zaki, REF)]).toEqual([
      expect.objectContaining({ started: true, runId: LATER_RUN, status, reason }),
      { ...before, record: { ...before.record, failedAt: clock.toISOString() } },
    ]);
  });
  it("a brief that cannot be saved ends the prep failed, and nothing is thrown", async () => {
    const broken = { ...nodeStoreFs, rename: async () => { throw Object.assign(new Error("disk"), { code: "ENOSPC" }); } };
    const { outcome } = await run({ onCreate: leaves(), wait: idle }, { storeFs: broken });
    expect([outcome, await readStoredBrief(zaki, REF)]).toEqual([
      expect.objectContaining({ status: "failed", reason: "the brief could not be saved (ENOSPC)" }),
      { record: null, brief: null, tasks: [] },
    ]);
  });
});

describe("a prep that is refused before a session starts", () => {
  const cases: [string, Partial<PrepRunnerDeps>, string, string][] = [
    ["the folder's safety files are not Zaki's", { checkGuardrails: async () => "Meeting prep is off." }, "guardrails", "Meeting prep is off."],
    ["the work folder cannot be made", { prepareWorkFolder: async () => ({ ok: false, message: "No work folder." }) }, "work-folder", "No work folder."],
    ["a check throws", { checkGuardrails: async () => { throw new Error("gone"); } }, "error", "The meeting prep did not start: gone"],
  ];
  it.each(cases)("when %s, says why, starts nothing and records nothing against the meeting", async (_, over, cause, message) => {
    const h = harness(over);
    const outcome = await h.prepare();
    expect([outcome, h.agents.calls, await readStoredBrief(zaki, REF), h.runner.isPreparing(REF), logs]).toEqual([
      { started: false, reason: "refused", cause, message },
      [],
      { record: null, brief: null, tasks: [] },
      false,
      [`zaki-paseo: prep refused: ${cause}`],
    ]);
  });
  it("when the connectors file cannot be read, or an API key is set, starts nothing", async () => {
    const key = harness({ env: { ANTHROPIC_API_KEY: "sk-test-value" } });
    const withKey = await key.prepare();
    await writeFile(path.join(zaki, "state", "connectors.json"), "{");
    const broken = harness();
    const unreadable = await broken.prepare();
    expect([withKey, unreadable, logs]).toEqual([
      expect.objectContaining({ reason: "refused", cause: "request" }),
      expect.objectContaining({ reason: "refused", cause: "connectors" }),
      [`zaki-paseo: prep run ${RUN} refused: request`, "zaki-paseo: prep refused: connectors"],
    ]);
    expect([withKey.started, unreadable.started, key.agents.calls, broken.agents.calls, JSON.stringify(withKey).includes("sk-test-value")]).toEqual([false, false, [], [], false]);
  });
});

describe("a run folder that is already there", () => {
  it("refuses the prep, says so, and logs the run and the cause alone", async () => {
    await mkdir(runFolder(), { recursive: true });
    const h = harness();
    expect([await h.prepare(), h.agents.calls, logs]).toEqual([
      { started: false, reason: "refused", cause: "run-folder", message: "The meeting prep did not start: the prep's folder already exists" },
      [],
      [`zaki-paseo: prep run ${RUN} refused: run-folder`],
    ]);
  });
});

describe("one prep at a time for one meeting (MTG-1)", () => {
  it("a second prep of the same meeting starts nothing, and two meetings are prepared side by side", async () => {
    const h = harness();
    h.agents.script({ onCreate: leaves({ about: "One." }, RUN), wait: "pending" });
    h.agents.script({ onCreate: leaves({ about: "Two." }, "20261221T080000Z-00000002"), wait: "pending" });
    const first = h.prepare();
    const again = await h.prepare();
    const during = [h.runner.isPreparing(REF), h.runner.isPreparing(meetingRefOf(OTHER))];
    await settle(() => h.agents.count("waitForFinish") === 1);
    const second = h.prepare(OTHER);
    await settle(() => h.agents.count("waitForFinish") === 2);
    h.agents.finish("agent-1", waitResult("agent-1", "idle"));
    h.agents.finish("agent-2", waitResult("agent-2", "idle"));
    await Promise.all([first, second]);
    const briefs = [await readStoredBrief(zaki, REF), await readStoredBrief(zaki, meetingRefOf(OTHER))];
    expect([again, during, h.agents.count("create"), briefs.map((one) => one.brief?.about), h.runner.isPreparing(REF)]).toEqual([
      { started: false, reason: "already-preparing", message: "Zaki is already preparing this meeting." },
      [true, false],
      2,
      ["One.", "Two."],
      false,
    ]);
  });
  it("each meeting's session starts in a folder of its own, named from a hash and never from the event's id", async () => {
    const parts: string[] = [];
    const h = harness({ prepareWorkFolder: async (_, part) => { parts.push(part); return { ok: false, message: "stop" }; } });
    await h.prepare();
    await h.prepare(OTHER);
    expect([parts, parts.every((part) => /^[a-z0-9-]{1,64}$/.test(part)), parts[0] === parts[1]]).toEqual([[briefFileStem(REF), briefFileStem(meetingRefOf(OTHER))], true, false]);
  });
  it("a meeting can be prepared again after a prep that failed", async () => {
    const h = harness();
    h.agents.script({ createThrows: new Error("x") });
    h.agents.script({ onCreate: leaves({}, "20261221T080000Z-00000002"), wait: idle });
    await h.prepare();
    expect(await h.prepare()).toMatchObject({ started: true, status: "succeeded" });
  });
});

describe("the running plugin's dependencies", () => {
  it("check the permission rules and the prep skill byte for byte before a session (AGT-9)", async () => {
    const deps = createPrepDeps(root);
    for (const rel of [".claude/settings.json", ".claude/skills/prep/SKILL.md"]) {
      await mkdir(path.dirname(path.join(zaki, ...rel.split("/"))), { recursive: true });
      await writeFile(path.join(zaki, ...rel.split("/")), TEMPLATES.files.find((file) => file.path === rel)?.content ?? "MISSING");
    }
    const clean = await deps.checkGuardrails(zaki);
    await writeFile(path.join(zaki, ".claude", "skills", "prep", "SKILL.md"), "changed");
    expect([PREP_GUARDRAIL_PATHS, clean, (await deps.checkGuardrails(zaki))?.startsWith("Meeting prep is off: .claude/skills/prep/SKILL.md")]).toEqual([
      [".claude/settings.json", ".claude/skills/prep/SKILL.md"],
      null,
      true,
    ]);
  });
  it("stop a prep after ten minutes and start it outside the Zaki folder", async () => {
    const deps = createPrepDeps(root);
    const made = await deps.prepareWorkFolder(zaki, briefFileStem(REF));
    expect([deps.timeLimitMs, made.ok && path.relative(root, made.folder).startsWith("Zaki"), made.ok && readdirSync(path.join(made.folder, ".claude", "skills")), made.ok && readFileSync(path.join(made.folder, ".claude", "skills", "prep", "SKILL.md"), "utf8")]).toEqual([
      600_000,
      false,
      ["prep"],
      TEMPLATES.files.find((file) => file.path === ".claude/skills/prep/SKILL.md")?.content,
    ]);
  });
  it("give each meeting a work folder of its own, and the same meeting the same one again (SRC-12)", async () => {
    const deps = createPrepDeps(root);
    const folderOf = async (meeting: typeof REF) => {
      const made = await deps.prepareWorkFolder(zaki, briefFileStem(meeting));
      return made.ok ? made.folder : made.message;
    };
    const [one, two, again] = [await folderOf(REF), await folderOf(meetingRefOf(OTHER)), await folderOf(REF)];
    expect([path.basename(one).startsWith(`prep-${briefFileStem(REF)}-`), path.basename(two).startsWith(`prep-${briefFileStem(meetingRefOf(OTHER))}-`), one === two, again === one]).toEqual([true, true, false, true]);
  });
});
