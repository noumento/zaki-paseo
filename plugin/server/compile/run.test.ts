// BT-2/T-0057: one compile run end to end against the typed Paseo fake and a temporary Zaki folder
// (CMP-1, CMP-2, CMP-4, CMP-5, CMP-9, AGT-3, AGT-4, AGT-7, AGT-8, AGT-9). Synthetic notes and pages
// only. The fake session "writes" its pages when it is created or when an answer arrives.
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { zakiSettingsSchema, type ZakiSettings } from "../../shared/settings";
import type { RunRecord } from "../../shared/gather";
import { finishRun, listRuns, nodeStoreFs, startRun, type StoreFs } from "../runs-store";
import { createProject } from "../projects/store";
import { OTHER_SESSION_REASON, PERMISSION_REASON, STALE_ANSWER_PAUSE_MS } from "../session-loop";
import { TEMPLATES } from "../templates/registry";
import { COMPILE_SKILL_PATH } from "../templates/compile-skill";
import { DEFAULT_TYPES } from "../templates/ontology";
import { createFakeAgents, createFakeServer, fakePermissionRequest, waitResult, type FakeAgents, type FakeUsage } from "../testing/fake-paseo";
import { compileDenyResponse } from "./permission";
import { withTaskWriteLock } from "../tasks/lock";
import { buildCompileRequest, type CompileRequestInput } from "./request";
import { createPage, setStatus } from "../task-types/store";
import { listCompileRecords, readLedger, startCompileRecord, writeLedger } from "./ledger";
import type { BrainHealth } from "../../shared/brain-health";
import { readHealth, writeHealth } from "../brain/health";
import {
  checkCompileGuardrails,
  COMPILE_GUARDRAIL_PATHS,
  COMPILE_TIME_LIMIT_MS,
  createCompileDeps,
  COMPILE_TIMEOUT_REASON,
  createCompileRunner,
  NOTHING_TO_COMPILE,
  PROPOSALS_NOT_READABLE,
  registerCompileRpcs,
  type CompileRunner,
  type CompileRunnerDeps,
} from "./run";

const posixIt = it.skipIf(process.platform === "win32");
const TYPES = DEFAULT_TYPES.map((t) => t.id);
const START = new Date("2026-12-02T10:00:00.000Z");
const COMPILE_ID = "20261202T100000Z-00000001";
const G1 = "20261201T080000Z-0000000a";
const G2 = "20261201T090000Z-0000000b";
const G3 = "20261201T100000Z-0000000c";
const G_FAILED = "20261201T083000Z-0000000d";
const G_TIMED_OUT = "20261201T084500Z-0000000e";
const SONNET = "claude/claude-sonnet-5-5";
// The result file the compile skill writes last (T-0076); the runner makes its folder first.
const RESULT = `compile-runs/${COMPILE_ID}/result.json`;
const VALID_RESULT = JSON.stringify({ status: "finished", run_id: COMPILE_ID });
const SENTINEL = "ZAKI-RESULT-SENTINEL-41c9";

function row(day: number, text: string): string {
  const d = String(day).padStart(2, "0");
  return `- 2026-11-${d} [notion](../../sources/notion/202611${d}T090000Z-0a0b0c0d/note-${d}.md) ${text}`;
}
const R1 = row(10, "First meeting.");
const R2 = row(11, "Second meeting.");
const R3 = row(12, "Third meeting.");

function page(type: string, title: string, rows: string[]): string {
  return [
    "---", `type: ${type}`, `title: ${title}`, "---", "", `# ${title}`, "",
    "Works on engines, from 2026-11-10 (observed)", "",
    "## State", "", "- Active, from 2026-11-10 (observed)", "",
    "## Open threads", "", "- None, from 2026-11-10 (observed)", "",
    "## Timeline", "", ...rows, "",
  ].join("\n");
}

let root: string;
let zaki: string;
let clock: Date;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0057-run-"));
  zaki = path.join(root, "Zaki");
  for (const type of TYPES) await mkdir(path.join(zaki, "wiki", type), { recursive: true });
  clock = new Date(START);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const at = (rel: string) => path.join(zaki, ...rel.split("/"));
const put = (rel: string, text: string) => writeFile(at(rel), text);
const store = () => ({ zakiFolder: zaki, now: () => clock, fs: nodeStoreFs });

/** A gather run's record as the gather runner writes it, with its notes counted. */
async function gatherRecord(runId: string, status: RunRecord["status"]): Promise<void> {
  const failing = status === "failed" || status === "timed_out";
  const record: RunRecord = {
    runId,
    source: "notion",
    status,
    failureReason: failing ? "synthetic" : null,
    startedAt: "2026-12-01T08:00:00.000Z",
    endedAt: status === "running" ? null : "2026-12-01T08:10:00.000Z",
    notesValid: 2,
    notesInvalid: 0,
    model: "claude/claude-haiku-5-5",
    usage: null,
    ...(status === "capped" ? { cappedDates: ["2026-11-30"] } : {}),
  };
  await mkdir(at("state/runs"), { recursive: true });
  await writeFile(at(`state/runs/${runId}.json`), JSON.stringify(record));
}

interface Harness {
  runner: CompileRunner;
  agents: FakeAgents;
  built: CompileRequestInput[];
  logs: string[];
  pauses: number[];
  settings: { current: ZakiSettings };
}

function harness(over: Partial<CompileRunnerDeps> = {}): Harness {
  const agents = createFakeAgents();
  const built: CompileRequestInput[] = [];
  const logs: string[] = [];
  const pauses: number[] = [];
  const settings = { current: zakiSettingsSchema.parse({ models: { gather: "claude/claude-haiku-5-5", compile: SONNET } }) };
  const deps: CompileRunnerDeps = {
    readSettings: async () => ({ ok: true, settings: settings.current }),
    resolveFolder: () => ({ ok: true, folder: zaki }),
    buildRequest: (input) => {
      built.push(input);
      return buildCompileRequest(input);
    },
    now: () => clock,
    randomBytes: (count) => Uint8Array.from({ length: count }, (_, i) => (i === count - 1 ? 1 : 0)),
    env: {},
    storeFs: nodeStoreFs,
    timeLimitMs: COMPILE_TIME_LIMIT_MS,
    log: (line) => void logs.push(line),
    checkGuardrails: async () => null,
    pause: async (ms) => void pauses.push(ms),
    readTypes: async () => TYPES,
    readTaskTypes: async () => [],
    taskLock: (fn) => fn(),
    snapshotPages: async () => {},
    ...over,
  };
  return { runner: createCompileRunner(deps), agents, built, logs, pauses, settings };
}

async function startOk(h: Harness): Promise<string> {
  const result = await h.runner.startCompile({}, h.agents.paseo);
  if (!result.ok) throw new Error("expected the compile to start: " + result.message);
  return result.runId;
}

/** A session that writes `files`, then a valid result file last (T-0076), when it is created and ends idle. */
function sessionWriting(h: Harness, files: Record<string, string>, extra: Parameters<typeof waitResult>[2] = {}) {
  h.agents.script({
    onCreate: async () => {
      for (const [rel, text] of Object.entries(files)) await put(rel, text);
      await put(RESULT, VALID_RESULT);
    },
    wait: waitResult("agent-1", "idle", extra),
  });
}

async function compiled(h: Harness) {
  const runId = await startOk(h);
  await h.runner.settled();
  const records = await listCompileRecords(store());
  const record = records.find((r) => r.runId === runId);
  if (!record) throw new Error("no compile record");
  return record;
}

async function ledger(): Promise<string[]> {
  const read = await readLedger(store());
  if (!read.ok) throw new Error(read.message);
  return read.compiled;
}

async function logLines(): Promise<string[]> {
  try {
    return (await readFile(at("log.md"), "utf8")).split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

describe("a compile that succeeds (CMP-1, CMP-2, CMP-9, AGT-3, AGT-8)", () => {
  beforeEach(async () => {
    await gatherRecord(G2, "succeeded");
    await gatherRecord(G1, "succeeded");
    await gatherRecord(G_FAILED, "failed");
    await gatherRecord(G_TIMED_OUT, "timed_out");
    await gatherRecord(G3, "succeeded");
    await writeLedger(store(), [G3]);
  });

  it("startCompile hands the session only the succeeded runs not yet compiled, oldest first, and never a failed run's folder", async () => {
    const h = harness();
    sessionWriting(h, { "wiki/person/ada.md": page("person", "Ada", [R1]) });
    await compiled(h);
    const create = h.agents.calls[0];
    const expected = buildCompileRequest({
      settings: h.settings.current,
      runId: COMPILE_ID,
      zakiFolder: zaki,
      gatherRuns: [{ source: "notion", runId: G1 }, { source: "notion", runId: G2 }],
      pagesToFix: [],
      types: TYPES,
      taskTypes: [],
      env: {},
      now: clock,
    });
    expect(create.op === "create" && expected.ok && create.options).toEqual(expected.ok && expected.request);
    const prompt = create.op === "create" ? String(create.options.prompt) : "";
    expect([prompt.includes(G_FAILED), prompt.includes(G_TIMED_OUT), prompt.includes(G3)]).toEqual([false, false, false]);
    expect(create.op === "create" && [create.options.background, create.options.config.provider, create.options.cwd]).toEqual([true, SONNET, zaki]);
  });

  it("startCompile records the compile, logs one line and adds exactly the handed runs to the ledger", async () => {
    const h = harness();
    sessionWriting(h, { "wiki/person/ada.md": page("person", "Ada", [R1]) }, { lastUsage: { inputTokens: 900, outputTokens: 80, totalCostUsd: 0.04 } as FakeUsage });
    const record = await compiled(h);
    expect(record).toEqual({
      job: "compile",
      runId: COMPILE_ID,
      status: "succeeded",
      failureReason: null,
      startedAt: START.toISOString(),
      endedAt: START.toISOString(),
      model: SONNET,
      usage: { inputTokens: 900, outputTokens: 80, totalCostUsd: 0.04 },
      gatherRuns: [G1, G2],
      pagesWritten: ["wiki/person/ada.md"],
      pagesInvalid: [],
      // T-0088: a succeeded compile always carries its task counts; this one's result file had no tasks.
      tasks: { created: 0, merged: 0, dropped: 0 },
    });
    expect(await logLines()).toEqual([`- ${COMPILE_ID} compile succeeded ${START.toISOString()} pages 1 written, 0 invalid`]);
    expect(await ledger()).toEqual([G3, G1, G2]);
    expect([h.agents.count("create"), h.agents.count("archive")]).toEqual([1, 1]);
  });

  it("startCompile passes the compile model and the default types to the request builder", async () => {
    const h = harness();
    sessionWriting(h, {});
    await compiled(h);
    expect([h.built[0].settings.models.compile, h.built[0].types, h.built[0].pagesToFix]).toEqual([SONNET, TYPES, []]);
  });
});

describe("each compile takes the type list read at its start (ONB-1, BT-5/T-0110)", () => {
  beforeEach(async () => {
    await gatherRecord(G1, "succeeded");
    await mkdir(at("wiki/deal"), { recursive: true });
  });

  const DEAL_PAGE = { "wiki/deal/acme.md": page("deal", "Acme", [R1]) };

  it("startCompile reads the type list once per compile, and a second compile sees a changed list", async () => {
    const lists = [TYPES, [...TYPES, "deal"]];
    const asked: string[] = [];
    const h = harness({ readTypes: async (folder) => (asked.push(folder), lists[asked.length - 1]) });
    sessionWriting(h, {});
    await compiled(h);
    await gatherRecord(G2, "succeeded");
    // A minute later, so the second compile gets its own run id and result folder.
    clock = new Date(START.getTime() + 60_000);
    sessionWriting(h, {});
    await compiled(h);
    expect([asked, h.built.map((b) => b.types)]).toEqual([[zaki, zaki], lists]);
  });

  // BT-6b/T-0287 (CMP-11): the request's date comes from the runner's own injected clock, read by identity.
  it("startCompile hands the request the runner's own clock, so the prompt's today comes from the injected clock", async () => {
    // beforeEach makes the clock a fresh Date object, so only the runner's own now() can hand over this object.
    const sentinel = clock;
    const h = harness();
    sessionWriting(h, {});
    await compiled(h);
    expect([h.built.length, h.built[0]?.now === sentinel, h.built[0]?.timeZone]).toEqual([1, true, undefined]);
  });

  // BT-5g/T-0211 (TTY-3): the prompt lists the task types this compile read at its start, from its own folder.
  it("startCompile hands the active task types it read from the Zaki folder to the request, and the session's prompt lists them", async () => {
    const asked: string[] = [];
    const h = harness({ readTaskTypes: async (folder) => (asked.push(folder), [{ slug: "lease-paperwork", name: "Lease paperwork" }]) });
    sessionWriting(h, {});
    await compiled(h);
    const create = h.agents.calls[0];
    const last = create.op === "create" ? String(create.options.prompt).split("\n").at(-1) : "";
    expect([asked, h.built.map((b) => b.taskTypes), last]).toEqual([
      [zaki],
      [[{ slug: "lease-paperwork", name: "Lease paperwork" }]],
      'task_types: [{"slug":"lease-paperwork","name":"Lease paperwork"}]',
    ]);
  });

  // BT-5/T-0118: the session is told the list this compile read, the list its judge holds.
  const typesLineOf = (h: Harness) => {
    const create = h.agents.calls[0];
    return create.op === "create" ? String(create.options.prompt).split("\n").filter((line) => line.startsWith("page_types: ")) : [];
  };

  it("a compile whose type list holds deal tells its session page_types with deal, and one given the defaults does not", async () => {
    const withDeal = harness({ readTypes: async () => [...TYPES, "deal"] });
    sessionWriting(withDeal, {});
    await compiled(withDeal);
    await gatherRecord(G2, "succeeded");
    clock = new Date(START.getTime() + 60_000);
    const defaults = harness();
    sessionWriting(defaults, {});
    await compiled(defaults);
    expect([typesLineOf(withDeal), typesLineOf(defaults)]).toEqual([
      ["page_types: person, company, project, meeting, topic, decision, deal"],
      ["page_types: person, company, project, meeting, topic, decision"],
    ]);
  });

  it("a compile whose type list holds deal records the deal page its session wrote", async () => {
    const h = harness({ readTypes: async () => [...TYPES, "deal"] });
    sessionWriting(h, DEAL_PAGE);
    const record = await compiled(h);
    expect([record.status, record.pagesWritten, record.pagesInvalid]).toEqual(["succeeded", ["wiki/deal/acme.md"], []]);
  });

  it("a deal page already there before the compile, and left alone by its session, is not recorded as written", async () => {
    await put("wiki/deal/old.md", page("deal", "Old", [R1]));
    const h = harness({ readTypes: async () => [...TYPES, "deal"] });
    sessionWriting(h, {});
    const record = await compiled(h);
    expect([record.status, record.pagesWritten]).toEqual(["succeeded", []]);
  });

  it("a compile given only the default types does not record a deal page as written (the control)", async () => {
    const h = harness();
    sessionWriting(h, DEAL_PAGE);
    const record = await compiled(h);
    expect(record.pagesWritten).toEqual([]);
  });

  // Health and the brain readers read the ontology file themselves, so these arms also write it.
  const withDealFile = async () => {
    await mkdir(at("state"), { recursive: true });
    await put("state/ontology.json", JSON.stringify({ schema: 1, types: [{ id: "deal", heading: "Deals", description: "A sale" }] }));
    return harness({ readTypes: async () => [...TYPES, "deal"] });
  };

  it("the compile judge approves a Write of a deal page when the compile's list holds deal", async () => {
    const h = await withDealFile();
    const request = fakePermissionRequest("Write", { id: "w1", input: { file_path: at("wiki/deal/acme.md"), content: "x" } });
    h.agents.script({
      wait: [waitResult("agent-1", "permission", { pendingPermissions: [request] }), waitResult("agent-1", "idle")],
      onAnswer: async () => {
        await put("wiki/deal/acme.md", page("deal", "Acme", [R1]));
        await put(RESULT, VALID_RESULT);
      },
    });
    const record = await compiled(h);
    const answers = h.agents.calls.filter((c) => c.op === "respondToPermission");
    expect([answers.map((c) => c.op === "respondToPermission" && c.response), record.status]).toEqual([[{ behavior: "allow" }], "succeeded"]);
  });

  it("brain health after a compile counts a deal page when the compile's list holds deal", async () => {
    const h = await withDealFile();
    sessionWriting(h, DEAL_PAGE);
    await compiled(h);
    expect((await readHealth(zaki))?.orphans).toEqual(["wiki/deal/acme.md"]);
  });

  it("startCompile hands a stale deal page to fix when the compile's list holds deal", async () => {
    await writeHealth(store(), { computedAt: START.toISOString(), stale: ["wiki/deal/acme.md"], orphans: [], conflicts: [], skipped: 0 });
    const h = await withDealFile();
    sessionWriting(h, {});
    await compiled(h);
    expect(h.built[0].pagesToFix).toEqual(["wiki/deal/acme.md"]);
  });

  it("a task draft related to a deal page is ingested when the compile's list holds deal", async () => {
    const note = `sources/notion/${G1}/page-1.md`;
    await mkdir(at(`sources/notion/${G1}`), { recursive: true });
    await mkdir(at("tasks"));
    // TSK-13 (BT-6b/T-0289): a note with no readable date starts no new task.
    await put(note, ["---", "source: notion", "source_id: p1", "link: https://notion.example.test/p/1", "author: Sam Example", "date: 2026-12-02T09:00:00Z", "---", "", "Text.", ""].join("\n"));
    const draft = {
      title: "Send the Acme quote",
      sources: [{ note, link: "https://notion.example.test/p/1", quote: "Send the quote." }],
      brief: "Brief.",
      next_step: "Send it.",
      related: [{ type: "deal", page: "acme.md" }],
    };
    const h = await withDealFile();
    h.agents.script({
      onCreate: async () => {
        await put("wiki/deal/acme.md", page("deal", "Acme", [R1]));
        await put(RESULT, JSON.stringify({ status: "finished", run_id: COMPILE_ID, tasks: [draft] }));
      },
      wait: waitResult("agent-1", "idle"),
    });
    const record = await compiled(h);
    expect([record.status, record.tasks]).toEqual(["succeeded", { created: 1, merged: 0, dropped: 0 }]);
  });
});

describe("a compile that does not succeed leaves the ledger as it was (CMP-2, AGT-4)", () => {
  beforeEach(async () => {
    await gatherRecord(G1, "succeeded");
    await writeLedger(store(), [G3]);
  });

  it("an invalid page fails the run, names the page, and leaves the ledger (CMP-4)", async () => {
    const h = harness();
    sessionWriting(h, { "wiki/person/bad.md": "no frontmatter\n", "wiki/topic/good.md": page("topic", "Good", [R1]) });
    const record = await compiled(h);
    expect([record.status, record.failureReason, record.pagesWritten, record.pagesInvalid]).toEqual([
      "failed",
      "invalid pages: 1 (wiki/person/bad.md: the page does not start with a --- frontmatter line)",
      ["wiki/person/bad.md", "wiki/topic/good.md"],
      [{ page: "wiki/person/bad.md", reason: "the page does not start with a --- frontmatter line" }],
    ]);
    expect(await ledger()).toEqual([G3]);
  });

  it("an index.md that gained an image fails the run, names the file, and leaves the ledger (T-0174)", async () => {
    const h = harness();
    sessionWriting(h, { "index.md": "- ![x](https://e.example/p.png)\n", "wiki/topic/good.md": page("topic", "Good", [R1]) });
    const record = await compiled(h);
    expect([record.status, record.failureReason, record.pagesWritten, record.pagesInvalid]).toEqual([
      "failed",
      "invalid files: 1 (index.md: the page holds an image, which a Markdown viewer would fetch from the internet)",
      ["wiki/topic/good.md"],
      [],
    ]);
    expect(await ledger()).toEqual([G3]);
  });

  it.each([
    ["rewrites an earlier row", [R1, R2], [R1, R2.replace("Second", "Altered")]],
    ["reorders the rows", [R1, R2], [R2, R1]],
  ])("a session that %s fails the run naming the page (CMP-5)", async (_name, before, after) => {
    await put("wiki/person/ada.md", page("person", "Ada", before));
    const h = harness();
    sessionWriting(h, { "wiki/person/ada.md": page("person", "Ada", after) });
    const record = await compiled(h);
    expect([record.status, record.pagesInvalid]).toEqual([
      "failed",
      [{ page: "wiki/person/ada.md", reason: "an earlier timeline row was changed, removed or moved" }],
    ]);
    expect(await ledger()).toEqual([G3]);
  });

  it("a session that appends rows to an existing page succeeds (CMP-5)", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", [R1]));
    const h = harness();
    sessionWriting(h, { "wiki/person/ada.md": page("person", "Ada", [R1, R2, R3]) });
    const record = await compiled(h);
    expect([record.status, record.pagesWritten]).toEqual(["succeeded", ["wiki/person/ada.md"]]);
    expect(await ledger()).toEqual([G3, G1]);
  });

  it("a session that ends in an error fails the run and leaves the ledger", async () => {
    const h = harness();
    h.agents.script({ wait: waitResult("agent-1", "error", { error: "boom" }) });
    const record = await compiled(h);
    expect([record.status, record.failureReason]).toEqual(["failed", "the session ended with an error: boom"]);
    expect(await ledger()).toEqual([G3]);
  });

  it("a session that times out is interrupted, archived, recorded timed out, and leaves the ledger (AGT-7)", async () => {
    const h = harness();
    h.agents.script({ wait: waitResult("agent-1", "timeout") });
    const record = await compiled(h);
    expect([record.status, record.failureReason]).toEqual(["timed_out", COMPILE_TIMEOUT_REASON]);
    expect([h.agents.count("reload"), h.agents.count("archive")]).toEqual([1, 1]);
    expect(await ledger()).toEqual([G3]);
  });

  it("a session whose waiting fails is interrupted and archived, and the run fails", async () => {
    const h = harness();
    h.agents.script({ wait: new Error("socket closed") });
    const record = await compiled(h);
    expect([record.status, record.failureReason, h.agents.count("archive")]).toEqual(["failed", "lost contact with the session: socket closed", 1]);
    expect(await ledger()).toEqual([G3]);
  });

  posixIt("a log.md that is a link fails the run and leaves the ledger, though the pages were valid", async () => {
    const elsewhere = path.join(root, "elsewhere.md");
    await writeFile(elsewhere, "");
    await symlink(elsewhere, at("log.md"));
    const h = harness();
    sessionWriting(h, { "wiki/person/ada.md": page("person", "Ada", [R1]) });
    const record = await compiled(h);
    expect([record.status, record.failureReason]).toEqual(["failed", "log.md not written: not a regular file"]);
    expect(await ledger()).toEqual([G3]);
  });

  posixIt("a type folder the session turned into a link fails the run and leaves the ledger, though no page was invalid", async () => {
    await mkdir(path.join(root, "topics"));
    const h = harness();
    h.agents.script({
      onCreate: async () => {
        await rm(at("wiki/topic"), { recursive: true });
        await symlink(path.join(root, "topics"), at("wiki/topic"));
        await put(RESULT, VALID_RESULT);
      },
      wait: waitResult("agent-1", "idle"),
    });
    const record = await compiled(h);
    expect([record.status, record.failureReason]).toEqual(["failed", "wiki/topic in the Zaki folder is not a plain folder after the compile"]);
    expect(await ledger()).toEqual([G3]);
  });

  it("a ledger that cannot be written fails the run and is left as it was", async () => {
    const faulty: StoreFs = {
      ...nodeStoreFs,
      rename: async (from, to) => {
        if (to.endsWith("compile.json")) throw Object.assign(new Error("EACCES: denied " + to), { code: "EACCES" });
        return nodeStoreFs.rename(from, to);
      },
    };
    const h = harness({ storeFs: faulty });
    sessionWriting(h, { "wiki/person/ada.md": page("person", "Ada", [R1]) });
    const runId = await startOk(h);
    await h.runner.settled();
    const record = (await listCompileRecords(store())).find((r) => r.runId === runId);
    expect([record?.status, record?.failureReason]).toEqual(["failed", "the ledger could not be written (EACCES)"]);
    expect(await ledger()).toEqual([G3]);
  });
});

describe("permission requests in a compile (AGT-9, CMP-3, the T-0056 notes)", () => {
  beforeEach(async () => {
    await gatherRecord(G1, "succeeded");
  });

  it("an approved Write of a page is answered once with a bare allow, and the run goes on", async () => {
    const h = harness();
    const request = fakePermissionRequest("Write", { id: "w1", input: { file_path: at("wiki/person/ada.md"), content: "x" } });
    h.agents.script({
      wait: [waitResult("agent-1", "permission", { pendingPermissions: [request] }), waitResult("agent-1", "idle")],
      onAnswer: async () => {
        await put("wiki/person/ada.md", page("person", "Ada", [R1]));
        await put(RESULT, VALID_RESULT);
      },
    });
    const record = await compiled(h);
    const answers = h.agents.calls.filter((c) => c.op === "respondToPermission");
    expect(answers).toEqual([{ op: "respondToPermission", agentId: "agent-1", requestId: "w1", response: { behavior: "allow" } }]);
    expect([record.status, record.pagesWritten]).toEqual(["succeeded", ["wiki/person/ada.md"]]);
  });

  it("a refused request is refused together with every request pending beside it, and the run fails", async () => {
    const h = harness();
    const good = fakePermissionRequest("Write", { id: "w1", input: { file_path: at("wiki/person/ada.md"), content: "x" } });
    const bad = fakePermissionRequest("Bash", { id: "b1", input: { command: "rm -rf ~" } });
    // One scripted wait: a mutant that approves would wait again and fail on the fake, never loop.
    h.agents.script({ wait: [waitResult("agent-1", "permission", { pendingPermissions: [good, bad] })] });
    const record = await compiled(h);
    const answers = h.agents.calls.filter((c) => c.op === "respondToPermission");
    expect(answers).toEqual([
      { op: "respondToPermission", agentId: "agent-1", requestId: "w1", response: compileDenyResponse() },
      { op: "respondToPermission", agentId: "agent-1", requestId: "b1", response: compileDenyResponse() },
    ]);
    expect([record.status, record.failureReason]).toEqual(["failed", "the session asked to use Bash, which a compile is never allowed; the run was stopped"]);
  });

  it("a request from another session ends the run before anything is judged or answered", async () => {
    const h = harness();
    const request = fakePermissionRequest("Write", { id: "w1", input: { file_path: at("wiki/person/ada.md"), content: "x" } });
    h.agents.script({ wait: [waitResult("agent-1", "permission", { pendingPermissions: [request], snapshotId: "agent-other" })] });
    const record = await compiled(h);
    expect([record.status, record.failureReason, h.agents.count("respondToPermission")]).toEqual(["failed", OTHER_SESSION_REASON, 0]);
  });

  it("a permission status with no request to answer ends the run failed", async () => {
    const h = harness();
    h.agents.script({ wait: [waitResult("agent-1", "permission")] });
    const record = await compiled(h);
    expect([record.status, record.failureReason]).toEqual(["failed", PERMISSION_REASON]);
  });

  it("a request already answered is not answered again; the runner pauses and waits", async () => {
    const h = harness();
    const request = fakePermissionRequest("Write", { id: "w1", input: { file_path: at("wiki/person/ada.md"), content: "x" } });
    h.agents.script({
      wait: [
        waitResult("agent-1", "permission", { pendingPermissions: [request] }),
        waitResult("agent-1", "permission", { pendingPermissions: [request] }),
        waitResult("agent-1", "idle"),
      ],
    });
    await compiled(h);
    expect([h.agents.count("respondToPermission"), h.pauses]).toEqual([1, [STALE_ANSWER_PAUSE_MS]]);
  });
});

describe("the time limit covers the whole compile (AGT-7)", () => {
  beforeEach(async () => {
    await gatherRecord(G1, "succeeded");
  });

  it("a wait after an approval gets only the time left", async () => {
    const h = harness();
    const request = fakePermissionRequest("Write", { id: "w1", input: { file_path: at("wiki/person/ada.md"), content: "x" } });
    h.agents.script({
      wait: [waitResult("agent-1", "permission", { pendingPermissions: [request] }), waitResult("agent-1", "idle")],
      onAnswer: async () => {
        clock = new Date(START.getTime() + 5 * 60 * 1000);
      },
    });
    await compiled(h);
    const waits = h.agents.calls.flatMap((c) => (c.op === "waitForFinish" ? [c.timeoutMs] : []));
    expect(waits).toEqual([COMPILE_TIME_LIMIT_MS, COMPILE_TIME_LIMIT_MS - 5 * 60 * 1000]);
  });

  it("no time left after an approval ends the run timed out without a wait of no limit", async () => {
    const h = harness();
    const request = fakePermissionRequest("Write", { id: "w1", input: { file_path: at("wiki/person/ada.md"), content: "x" } });
    h.agents.script({
      wait: [waitResult("agent-1", "permission", { pendingPermissions: [request] })],
      onAnswer: async () => {
        clock = new Date(START.getTime() + COMPILE_TIME_LIMIT_MS);
      },
    });
    const record = await compiled(h);
    expect([record.status, h.agents.count("waitForFinish"), h.agents.count("reload")]).toEqual(["timed_out", 1, 1]);
  });
});

describe("a capped gather run is compiled (GTH-12, T-0052 broker step)", () => {
  it("startCompile hands a capped run and adds it to the ledger, and never hands a failed run beside it", async () => {
    await gatherRecord(G1, "capped");
    await gatherRecord(G_FAILED, "failed");
    const h = harness();
    sessionWriting(h, { "wiki/person/ada.md": page("person", "Ada", [R1]) });
    const record = await compiled(h);
    const create = h.agents.calls[0];
    const prompt = create.op === "create" ? String(create.options.prompt) : "";
    expect([record.status, record.gatherRuns, prompt.includes(G1), prompt.includes(G_FAILED), await ledger()]).toEqual([
      "succeeded",
      [G1],
      true,
      false,
      [G1],
    ]);
  });
});

describe("the result file decides whether an idle compile succeeded (CMP-2, AGT-4, T-0076)", () => {
  beforeEach(async () => {
    await gatherRecord(G1, "succeeded");
    await writeLedger(store(), [G3]);
  });

  /** A session that writes a valid page, then runs `last` in place of a valid result file, and ends idle. */
  function sessionEnding(h: Harness, last: () => Promise<void>) {
    h.agents.script({
      onCreate: async () => {
        await put("wiki/person/ada.md", page("person", "Ada", [R1]));
        await last();
      },
      wait: waitResult("agent-1", "idle"),
    });
  }

  it("the runner makes this compile's result folder, empty, before the session is created", async () => {
    const h = harness();
    let seen: string[] | null = null;
    h.agents.script({
      onCreate: async () => {
        seen = await readdir(at(`compile-runs/${COMPILE_ID}`));
        await put(RESULT, VALID_RESULT);
      },
      wait: waitResult("agent-1", "idle"),
    });
    const record = await compiled(h);
    expect([seen, record.status]).toEqual([[], "succeeded"]);
  });

  it("a valid result file and valid pages succeed and add exactly the handed runs to the ledger", async () => {
    const h = harness();
    sessionEnding(h, () => put(RESULT, VALID_RESULT));
    const record = await compiled(h);
    expect([record.status, record.failureReason, await ledger()]).toEqual(["succeeded", null, [G3, G1]]);
  });

  it("an idle session that wrote no result file fails the run and leaves the ledger, though its pages were valid", async () => {
    const h = harness();
    sessionEnding(h, async () => {});
    const record = await compiled(h);
    expect([record.status, record.failureReason, record.pagesWritten]).toEqual([
      "failed",
      "the session wrote no result file, so the compile did not finish",
      ["wiki/person/ada.md"],
    ]);
    expect(await ledger()).toEqual([G3]);
    expect(await logLines()).toEqual([`- ${COMPILE_ID} compile failed ${START.toISOString()} pages 1 written, 0 invalid: the session wrote no result file, so the compile did not finish`]);
  });

  it("an idle session that wrote nothing at all fails the run and leaves the ledger", async () => {
    const h = harness();
    h.agents.script({ wait: waitResult("agent-1", "idle") });
    const record = await compiled(h);
    expect([record.status, record.failureReason, await ledger()]).toEqual(["failed", "the session wrote no result file, so the compile did not finish", [G3]]);
  });

  it.each([
    ["is not JSON", () => put(RESULT, `done ${SENTINEL}`), "the result file is not valid JSON"],
    ["carries a key the plugin does not read", () => put(RESULT, JSON.stringify({ status: "finished", run_id: COMPILE_ID, message: SENTINEL })), "the result file does not match the expected format"],
    ["carries another status", () => put(RESULT, JSON.stringify({ status: SENTINEL, run_id: COMPILE_ID })), "the result file does not match the expected format"],
    ["names another compile", () => put(RESULT, JSON.stringify({ status: "finished", run_id: "20261202T100000Z-000000ff" })), "the result file names another compile"],
    // T-0088 raised the read cap from 4 KiB to 256 KiB.
    ["is too large", () => put(RESULT, VALID_RESULT + " ".repeat(256 * 1024) + SENTINEL), "the result file is too large to read"],
    ["is a folder", () => mkdir(at(RESULT)), "the result file is not a plain file"],
  ])("a result file that %s fails the run, leaves the ledger, and none of its text is recorded or logged", async (_name, last, reason) => {
    const h = harness();
    sessionEnding(h, last);
    const record = await compiled(h);
    expect([record.status, record.failureReason, await ledger()]).toEqual(["failed", reason, [G3]]);
    const written = [JSON.stringify(await listCompileRecords(store())), (await logLines()).join("\n"), h.logs.join("\n")];
    expect(written.map((text) => text.includes(SENTINEL))).toEqual([false, false, false]);
  });

  posixIt("a result file that is a link to a valid file fails the run and leaves the ledger", async () => {
    const elsewhere = path.join(root, "elsewhere.json");
    await writeFile(elsewhere, VALID_RESULT);
    const h = harness();
    sessionEnding(h, () => symlink(elsewhere, at(RESULT)));
    const record = await compiled(h);
    expect([record.status, record.failureReason, await ledger()]).toEqual(["failed", "the result file is not a plain file", [G3]]);
  });

  it("a valid result file in another compile's folder does not count for this compile", async () => {
    const h = harness();
    sessionEnding(h, async () => {
      await mkdir(at("compile-runs/20261202T100000Z-000000ff"));
      await put("compile-runs/20261202T100000Z-000000ff/result.json", JSON.stringify({ status: "finished", run_id: COMPILE_ID }));
    });
    const record = await compiled(h);
    expect([record.status, record.failureReason, await ledger()]).toEqual(["failed", "the session wrote no result file, so the compile did not finish", [G3]]);
  });

  it("a valid result file never overrides a failed page check (CMP-4)", async () => {
    const h = harness();
    h.agents.script({
      onCreate: async () => {
        await put("wiki/person/bad.md", "no frontmatter\n");
        await put(RESULT, VALID_RESULT);
      },
      wait: waitResult("agent-1", "idle"),
    });
    const record = await compiled(h);
    expect([record.status, record.failureReason, await ledger()]).toEqual([
      "failed",
      "invalid pages: 1 (wiki/person/bad.md: the page does not start with a --- frontmatter line)",
      [G3],
    ]);
  });

  it("the session's Write of its result file is approved through the compile judge, and the run succeeds", async () => {
    const h = harness();
    const request = fakePermissionRequest("Write", { id: "r1", input: { file_path: at(RESULT), content: VALID_RESULT } });
    h.agents.script({
      wait: [waitResult("agent-1", "permission", { pendingPermissions: [request] }), waitResult("agent-1", "idle")],
      onAnswer: () => put(RESULT, VALID_RESULT),
    });
    const record = await compiled(h);
    const answers = h.agents.calls.filter((c) => c.op === "respondToPermission");
    expect(answers).toEqual([{ op: "respondToPermission", agentId: "agent-1", requestId: "r1", response: { behavior: "allow" } }]);
    expect([record.status, await ledger()]).toEqual(["succeeded", [G3, G1]]);
  });

  it("startCompile refuses, starts no session and writes no record when this compile's result folder already exists", async () => {
    await mkdir(at(`compile-runs/${COMPILE_ID}`), { recursive: true });
    await put(RESULT, VALID_RESULT);
    const h = harness();
    expect(await h.runner.startCompile({}, h.agents.paseo)).toEqual({
      ok: false,
      message: "The compile did not start: the compile's result folder already exists",
    });
    expect([h.agents.count("create"), await listCompileRecords(store()), await ledger()]).toEqual([0, [], [G3]]);
  });
});

// BT-3/T-0088 (TSK-2, AGT-4 T-0076 note): a succeeded compile's task drafts become task files, and only
// then; their text reaches the task files and nothing else.
describe("a compile's task drafts (TSK-2, T-0088)", () => {
  const MARKER = "ZAKI-DRAFT-MARKER-88e1";
  const NOTE = (n: number) => `sources/notion/${G1}/page-${n}.md`;
  const draft = (n: number, text = `Action ${n}`) => ({
    title: text,
    sources: [{ note: NOTE(n), link: `https://notion.example.test/p/${n}`, quote: `${text} quoted.` }],
    brief: `${text} brief.`,
    next_step: `${text} next.`,
  });
  const resultWith = (tasks: unknown) => JSON.stringify({ status: "finished", run_id: COMPILE_ID, tasks });

  beforeEach(async () => {
    await gatherRecord(G1, "succeeded");
    await mkdir(at(`sources/notion/${G1}`), { recursive: true });
    await mkdir(at("tasks"));
    for (const n of [1, 2]) {
      await put(NOTE(n), ["---", "source: notion", `source_id: p${n}`, `link: https://notion.example.test/p/${n}`, "author: Sam Example", "date: 2026-12-02T09:00:00Z", "---", "", "Text.", ""].join("\n"));
    }
  });

  /** A session that writes a valid page (or `pageText`), then `result` as its result file, and ends idle. */
  function sessionWithResult(h: Harness, result: string, pageText = page("person", "Ada", [R1])) {
    h.agents.script({
      onCreate: async () => {
        await put("wiki/person/ada.md", pageText);
        await put(RESULT, result);
      },
      wait: waitResult("agent-1", "idle"),
    });
  }
  const taskFiles = () => readdir(at("tasks"));

  it("a succeeded compile writes its valid drafts as task files and records the counts", async () => {
    const h = harness();
    sessionWithResult(h, resultWith([draft(1), { ...draft(2), sources: [{ ...draft(2).sources[0], link: "javascript:alert(1)" }] }]));
    const record = await compiled(h);
    expect([record.status, record.tasks, await taskFiles()]).toEqual(["succeeded", { created: 1, merged: 0, dropped: 1 }, ["t-000000000001.md"]]);
  });

  it("a compile whose page check fails writes no task file and records no counts (TSK-2)", async () => {
    const h = harness();
    sessionWithResult(h, resultWith([draft(1)]), "not a page");
    const record = await compiled(h);
    expect([record.status, record.tasks, await taskFiles()]).toEqual(["failed", undefined, []]);
  });

  it("a compile that times out writes no task file, though its result file holds drafts", async () => {
    const h = harness({ timeLimitMs: 1000 });
    h.agents.script({ onCreate: () => put(RESULT, resultWith([draft(1)])), wait: waitResult("agent-1", "timeout") });
    const record = await compiled(h);
    expect([record.status, await taskFiles()]).toEqual(["timed_out", []]);
  });

  posixIt("a compile whose record cannot say succeeded writes no task file (log.md is a link)", async () => {
    const elsewhere = path.join(root, "elsewhere.md");
    await writeFile(elsewhere, "");
    await symlink(elsewhere, at("log.md"));
    const h = harness();
    sessionWithResult(h, resultWith([draft(1)]));
    const record = await compiled(h);
    expect([record.status, await taskFiles()]).toEqual(["failed", []]);
  });

  it("a tasks list that fails its parse keeps the compile succeeded and is counted dropped", async () => {
    const h = harness();
    sessionWithResult(h, resultWith(Array.from({ length: 31 }, () => draft(1))));
    const record = await compiled(h);
    expect([record.status, record.tasks, await ledger(), await taskFiles()]).toEqual(["succeeded", { created: 0, merged: 0, dropped: 31 }, [G1], []]);
  });

  it("the drafts are ingested inside the task write lock, once, and only after the record says succeeded", async () => {
    const seen: string[] = [];
    const h = harness({
      taskLock: async (fn) => {
        const records = await listCompileRecords(store());
        seen.push(records[0]?.status ?? "none");
        return fn();
      },
    });
    sessionWithResult(h, resultWith([draft(1)]));
    await compiled(h);
    // The first hold is before the session, for the proposals file (T-0103 S1), when no record exists yet.
    expect([seen, await taskFiles()]).toEqual([["none", "succeeded"], ["t-000000000001.md"]]);
  });

  it("an ingest that throws is logged by a fixed sentence, and the compile stays succeeded", async () => {
    // The lock lets the pre-session proposals-file hold through (T-0103 S1) and throws on the ingest's.
    const holds = [(fn: () => Promise<unknown>) => fn(), () => Promise.reject(new Error(MARKER))];
    const h = harness({ taskLock: ((fn: () => Promise<unknown>) => holds.shift()!(fn)) as CompileRunnerDeps["taskLock"] });
    sessionWithResult(h, resultWith([draft(1)]));
    const record = await compiled(h);
    expect([record.status, h.logs]).toEqual(["succeeded", [`zaki-paseo: compile ${COMPILE_ID} tasks not ingested (error)`]]);
  });

  it("no draft text reaches the run record, log.md, the plugin's log or the compile status (TSK-2)", async () => {
    const h = harness();
    const kept = draft(1, `Kept ${MARKER}`);
    const dropped = { ...draft(2, `Dropped ${MARKER}`), related: [{ type: "person", page: "nobody.md" }] };
    const unknown = { ...draft(2), [MARKER]: MARKER };
    sessionWithResult(h, resultWith([kept, dropped, unknown, MARKER]));
    const record = await compiled(h);
    const stateFiles = (await readdir(at("state"), { recursive: true })).map(String);
    const stateText = (await Promise.all(stateFiles.map((f) => readFile(at(`state/${f}`), "utf8").catch(() => "")))).join("\n");
    const status = JSON.stringify(await h.runner.latestCompile({}));
    const taskText = (await Promise.all((await taskFiles()).map((f) => readFile(at(`tasks/${f}`), "utf8")))).join("\n");
    expect([record.tasks, stateFiles.some((f) => f.endsWith(`${COMPILE_ID}.json`)), taskText.includes(MARKER)]).toEqual([{ created: 1, merged: 0, dropped: 3 }, true, true]);
    expect([stateText.includes(MARKER), (await logLines()).join("\n").includes(MARKER), h.logs.join("\n").includes(MARKER), status.includes(MARKER)]).toEqual([false, false, false, false]);
  });
});

// BT-4/T-0103 (PRJ-6): a succeeded compile's project proposals reach the ingest beside its drafts.
describe("a compile's project proposals (PRJ-6, T-0103)", () => {
  const NOTE = (n: number) => `sources/notion/${G1}/page-${n}.md`;
  const LINK = (n: number) => `https://notion.example.test/p/${n}`;

  beforeEach(async () => {
    await gatherRecord(G1, "succeeded");
    await mkdir(at(`sources/notion/${G1}`), { recursive: true });
    await mkdir(at("tasks"));
    await mkdir(at("projects/general/pages"), { recursive: true });
    await put(
      "projects/general/project.json",
      JSON.stringify({ title: "General", slug: "general", status: "active", created: "2026-12-01T00:00:00.000Z", updated: "2026-12-01T00:00:00.000Z", workspace: null }),
    );
    for (const n of [1, 2]) {
      await put(NOTE(n), ["---", "source: notion", `source_id: p${n}`, `link: ${LINK(n)}`, "author: Sam Example", "date: 2026-12-02T09:00:00Z", "---", "", "Text.", ""].join("\n"));
    }
  });

  it("a succeeded compile stores its proposals, gives a draft the proposal it names and records the proposal counts", async () => {
    const h = harness();
    const result = JSON.stringify({
      status: "finished",
      run_id: COMPILE_ID,
      tasks: [{ title: "Book movers", sources: [{ note: NOTE(1), link: LINK(1), quote: "Book movers." }], brief: "", next_step: "Call them.", project: "Flat move" }],
      projects: [
        { title: "Flat move", reason: "Two notes are about the move.", sources: [{ note: NOTE(1), link: LINK(1) }, { note: NOTE(2), link: LINK(2) }] },
        { title: "general", reason: "Taken.", sources: [{ note: NOTE(1), link: LINK(1) }] },
      ],
    });
    h.agents.script({
      onCreate: async () => {
        await put("wiki/person/ada.md", page("person", "Ada", [R1]));
        await put(RESULT, result);
      },
      wait: waitResult("agent-1", "idle"),
    });
    const record = await compiled(h);
    const file = JSON.parse(await readFile(at("state/project-proposals.json"), "utf8"));
    const task = await readFile(at(`tasks/${(await readdir(at("tasks")))[0]}`), "utf8");
    expect([record.status, record.tasks, record.proposals, file.proposals.map((p: { title: string }) => p.title)]).toEqual([
      "succeeded",
      { created: 1, merged: 0, dropped: 0 },
      { kept: 1, dropped: 1 },
      ["Flat move"],
    ]);
    expect(task.includes(`proposed_project: "${file.proposals[0].id}"`)).toBe(true);
  });

  // Red-team round 1, S4: proposals are kept only from a compile recorded succeeded.
  it("a compile that fails on an invalid page keeps none of its proposals and records no proposal counts", async () => {
    const h = harness();
    const result = JSON.stringify({
      status: "finished",
      run_id: COMPILE_ID,
      projects: [{ title: "Flat move", reason: "Two notes are about the move.", sources: [{ note: NOTE(1), link: LINK(1) }] }],
    });
    h.agents.script({
      onCreate: async () => {
        await put("wiki/person/bad.md", "no frontmatter\n");
        await put(RESULT, result);
      },
      wait: waitResult("agent-1", "idle"),
    });
    const record = await compiled(h);
    const file = JSON.parse(await readFile(at("state/project-proposals.json"), "utf8"));
    expect([record.status, record.proposals, file.proposals]).toEqual(["failed", undefined, []]);
  });
});

// BT-4/T-0103 red-team round 1, S1 (raised to a Blocker): the skill tells the session to read the
// proposals file, and the compile judge refuses a Read of a missing file and fails the run (permission.ts
// checkFailed, pinned in permission.test.ts). So the plugin makes an empty proposals file before the
// session when there is none, and never changes one that is there.
describe("the proposals file exists before the session reads it (PRJ-6, T-0103 S1)", () => {
  const PROPOSALS = "state/project-proposals.json";

  beforeEach(async () => {
    await gatherRecord(G1, "succeeded");
  });

  it("a compile on a folder with no proposals file makes an empty one before the session starts", async () => {
    const h = harness();
    let seenAtCreate = "";
    h.agents.script({
      onCreate: async () => {
        seenAtCreate = await readFile(at(PROPOSALS), "utf8").catch(() => "missing");
        await put(RESULT, VALID_RESULT);
      },
      wait: waitResult("agent-1", "idle"),
    });
    await compiled(h);
    expect(seenAtCreate).toBe('{\n  "schema": 1,\n  "proposals": []\n}\n');
  });

  it("a proposals file already there is left byte-identical, even one that does not parse", async () => {
    await mkdir(at("state"), { recursive: true });
    await put(PROPOSALS, "{ his own edit");
    const h = harness();
    h.agents.script({ onCreate: () => put(RESULT, VALID_RESULT), wait: waitResult("agent-1", "idle") });
    const record = await compiled(h);
    expect([record.status, await readFile(at(PROPOSALS), "utf8")]).toEqual(["succeeded", "{ his own edit"]);
  });

  it("a compile refuses, starts no session and writes no record when the proposals file's name holds a folder", async () => {
    await mkdir(at(PROPOSALS), { recursive: true });
    const h = harness();
    expect(await h.runner.startCompile({}, h.agents.paseo)).toEqual({ ok: false, message: PROPOSALS_NOT_READABLE });
    expect([h.agents.count("create"), await listCompileRecords(store())]).toEqual([0, []]);
  });

  posixIt("a compile refuses when the proposals file is a link, and leaves the link and its target as they were (POSIX only)", async () => {
    await mkdir(at("state"), { recursive: true });
    const outside = path.join(root, "outside.json");
    await writeFile(outside, "x");
    await symlink(outside, at(PROPOSALS));
    const h = harness();
    expect(await h.runner.startCompile({}, h.agents.paseo)).toEqual({ ok: false, message: PROPOSALS_NOT_READABLE });
    expect([h.agents.count("create"), await readFile(outside, "utf8")]).toEqual([0, "x"]);
  });

  it("the refusal is a fixed sentence naming the file, never a full path", () => {
    expect(PROPOSALS_NOT_READABLE).toBe(
      "The compile did not start: the suggestions file state/project-proposals.json in the Zaki folder is not a plain file, so the compile session could not read it.",
    );
  });

  it("a compile refused by its guardrail check makes no proposals file", async () => {
    const h = harness({ checkGuardrails: async () => "GUARDRAIL-SENTINEL" });
    expect(await h.runner.startCompile({}, h.agents.paseo)).toEqual({ ok: false, message: "GUARDRAIL-SENTINEL" });
    await expect(readFile(at(PROPOSALS), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("nothing to compile makes no proposals file", async () => {
    await writeLedger(store(), [G1]);
    const h = harness();
    expect(await h.runner.startCompile({}, h.agents.paseo)).toEqual({ ok: false, message: NOTHING_TO_COMPILE });
    await expect(readFile(at(PROPOSALS), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("refusals before any session (CMP-1, CMP-2)", () => {
  it("startCompile refuses and starts nothing when no gathered notes are waiting", async () => {
    await gatherRecord(G1, "failed");
    await gatherRecord(G2, "timed_out");
    await gatherRecord(G3, "succeeded");
    await writeLedger(store(), [G3]);
    const h = harness();
    expect(await h.runner.startCompile({}, h.agents.paseo)).toEqual({ ok: false, message: NOTHING_TO_COMPILE });
    expect([h.agents.count("create"), await listCompileRecords(store())]).toEqual([0, []]);
  });

  it("startCompile refuses naming the ledger when the ledger cannot be read", async () => {
    await gatherRecord(G1, "succeeded");
    await writeFile(at("state/compile.json"), "{not json");
    const h = harness();
    expect(await h.runner.startCompile({}, h.agents.paseo)).toEqual({
      ok: false,
      message: "Compile is off: state/compile.json in the Zaki folder is not valid JSON. Fix it; Zaki compiles nothing until it can read it.",
    });
    expect(h.agents.count("create")).toBe(0);
  });

  it("startCompile refuses with the guardrail's reason and starts nothing", async () => {
    await gatherRecord(G1, "succeeded");
    const h = harness({ checkGuardrails: async () => "GUARDRAIL-SENTINEL" });
    expect(await h.runner.startCompile({}, h.agents.paseo)).toEqual({ ok: false, message: "GUARDRAIL-SENTINEL" });
    expect(h.agents.count("create")).toBe(0);
  });

  it("startCompile refuses with the request builder's message and writes no record", async () => {
    await gatherRecord(G1, "succeeded");
    const h = harness({ env: { ANTHROPIC_API_KEY: "sk-synthetic" } });
    const result = await h.runner.startCompile({}, h.agents.paseo);
    expect([result.ok, !result.ok && result.message.includes("ANTHROPIC_API_KEY"), h.agents.count("create")]).toEqual([false, true, 0]);
    expect(await listCompileRecords(store())).toEqual([]);
  });

  posixIt("startCompile refuses when a type folder is a link, before any session", async () => {
    await gatherRecord(G1, "succeeded");
    await rm(at("wiki/person"), { recursive: true });
    await mkdir(path.join(root, "people"));
    await symlink(path.join(root, "people"), at("wiki/person"));
    const h = harness();
    expect(await h.runner.startCompile({}, h.agents.paseo)).toEqual({
      ok: false,
      message: "Compile is off: wiki/person in the Zaki folder is not a plain folder.",
    });
    expect(h.agents.count("create")).toBe(0);
  });

  it("startCompile records the compile failed and refuses when the session cannot be created", async () => {
    await gatherRecord(G1, "succeeded");
    const h = harness();
    h.agents.script({ createThrows: new Error("no provider") });
    const result = await h.runner.startCompile({}, h.agents.paseo);
    const records = await listCompileRecords(store());
    expect([result, records.map((r) => [r.status, r.failureReason])]).toEqual([
      { ok: false, message: "The compile did not start: the session could not be started: no provider" },
      [["failed", "the session could not be started: no provider"]],
    ]);
  });

  it("startCompile refuses with the settings' message when the settings are invalid", async () => {
    const h = harness({ readSettings: async () => ({ ok: false, message: "SETTINGS-SENTINEL" }) });
    expect(await h.runner.startCompile({}, h.agents.paseo)).toEqual({ ok: false, message: "SETTINGS-SENTINEL" });
  });

  it("startCompile refuses an input that fails its schema", async () => {
    const h = harness();
    await expect(h.runner.startCompile({ runFolders: ["sources"] }, h.agents.paseo)).rejects.toMatchObject({ name: "ZodError" });
  });
});

describe("page snapshots before each compile (PG-6, BT-4/T-0102)", () => {
  const PAGES_RUN = "20261202T095959Z-000000aa";
  const PAGE_NOTE = "---\nsource: pages\nsource_id: alpha/Plan.md\nlink: projects/alpha/pages/Plan.md\n---\n\nHello\n";

  /** What the snapshot leaves when a page changed: a succeeded pages run, written by the real run store. */
  async function pagesRun(): Promise<void> {
    await startRun(store(), { runId: PAGES_RUN, source: "pages", model: "none" });
    await mkdir(at(`sources/pages/${PAGES_RUN}`), { recursive: true });
    await put(`sources/pages/${PAGES_RUN}/alpha-Plan-00000000.md`, PAGE_NOTE);
    await finishRun(store(), { runId: PAGES_RUN, status: "succeeded", failureReason: null, usage: null });
  }

  it("startCompile snapshots the pages before it lists the waiting runs, so the pages run is handed to the same compile", async () => {
    await gatherRecord(G1, "succeeded");
    const folders: string[] = [];
    const h = harness({ snapshotPages: async (folder) => {
      folders.push(folder);
      await pagesRun();
    } });
    sessionWriting(h, {});
    await compiled(h);
    expect([folders, h.built[0]?.gatherRuns]).toEqual([[zaki], [{ source: "notion", runId: G1 }, { source: "pages", runId: PAGES_RUN }]]);
  });

  it("startCompile starts a compile with no gather runs when the snapshot made a pages run", async () => {
    const h = harness({ snapshotPages: pagesRun });
    sessionWriting(h, {});
    await compiled(h);
    expect([h.agents.count("create"), h.built[0]?.gatherRuns]).toEqual([1, [{ source: "pages", runId: PAGES_RUN }]]);
  });

  it("startCompile still compiles the waiting runs when the snapshot throws, and logs only the error's code", async () => {
    await gatherRecord(G1, "succeeded");
    const h = harness({ snapshotPages: async () => {
      throw Object.assign(new Error("SNAPSHOT-SENTINEL"), { code: "EACCES" });
    } });
    sessionWriting(h, {});
    await compiled(h);
    expect([h.built[0]?.gatherRuns, h.logs.filter((line) => line.includes("snapshot")), h.logs.join("\n").includes("SNAPSHOT-SENTINEL")]).toEqual([
      [{ source: "notion", runId: G1 }],
      ["zaki-paseo: page snapshot stopped (EACCES)"],
      false,
    ]);
  });

  it("startCompile takes no snapshot when the guardrails refuse the compile", async () => {
    let calls = 0;
    const h = harness({ checkGuardrails: async () => "GUARDRAIL-SENTINEL", snapshotPages: async () => void (calls += 1) });
    await h.runner.startCompile({}, h.agents.paseo);
    expect(calls).toBe(0);
  });
});

describe("one compile at a time", () => {
  it("a second start while a compile runs returns that compile and creates no second session", async () => {
    await gatherRecord(G1, "succeeded");
    const h = harness();
    h.agents.script({ wait: "pending", onCreate: () => put(RESULT, VALID_RESULT) });
    const [first, second] = await Promise.all([h.runner.startCompile({}, h.agents.paseo), h.runner.startCompile({}, h.agents.paseo)]);
    expect([first, second]).toEqual([
      { ok: true, runId: COMPILE_ID, alreadyRunning: false },
      { ok: true, runId: COMPILE_ID, alreadyRunning: true },
    ]);
    expect(h.agents.count("create")).toBe(1);
    expect(await h.runner.latestCompile({})).toMatchObject({ ok: true, running: true, record: { runId: COMPILE_ID, status: "running" } });
    await h.agents.waiting("agent-1");
    h.agents.finish("agent-1", waitResult("agent-1", "idle"));
    await h.runner.settled();
    expect(await h.runner.latestCompile({})).toMatchObject({ ok: true, running: false, record: { status: "succeeded" } });
  });
});

describe("a compile left running by an earlier process (red-team round 1, S2)", () => {
  it("the first start records it failed as interrupted before starting a new one", async () => {
    await startCompileRecord(store(), { runId: "20261201T230000Z-000000ff", model: SONNET, gatherRuns: [G1] });
    await gatherRecord(G1, "succeeded");
    const h = harness();
    sessionWriting(h, {});
    await compiled(h);
    const old = (await listCompileRecords(store())).find((r) => r.runId === "20261201T230000Z-000000ff");
    expect([old?.status, old?.failureReason]).toEqual(["failed", "interrupted"]);
  });

  it("latestCompile also sweeps it first", async () => {
    await startCompileRecord(store(), { runId: "20261201T230000Z-000000ff", model: SONNET, gatherRuns: [G1] });
    const h = harness();
    expect(await h.runner.latestCompile({})).toMatchObject({ ok: true, running: false, record: { status: "failed", failureReason: "interrupted" } });
  });
});

describe("the compile guardrails", () => {
  it("checkCompileGuardrails refuses a compile skill the user edited", async () => {
    for (const rel of [".claude/settings.json", COMPILE_SKILL_PATH]) {
      const entry = TEMPLATES.files.find((f) => f.path === rel);
      await mkdir(path.dirname(at(rel)), { recursive: true });
      await writeFile(at(rel), entry?.content ?? "");
    }
    expect(await checkCompileGuardrails(zaki)).toBeNull();
    await writeFile(at(COMPILE_SKILL_PATH), "edited");
    expect(await checkCompileGuardrails(zaki)).toBe(
      `Compile is off: ${COMPILE_SKILL_PATH} in the Zaki folder is not the file Zaki wrote, and it holds the compile's safety rules. Replace it with ${COMPILE_SKILL_PATH}.zaki-new, or delete it and run setup again.`,
    );
  });
});

describe("brain health after a compile and into the next one (CMP-1, CMP-10, BT-2/T-0060)", () => {
  beforeEach(async () => {
    await gatherRecord(G1, "succeeded");
  });

  const ADA = "wiki/person/ada.md";
  const BOB = "wiki/person/bob.md";
  const healthOf = (over: Partial<BrainHealth>): BrainHealth => ({
    computedAt: START.toISOString(), stale: [], orphans: [], conflicts: [], skipped: 0, ...over,
  });
  const promptOf = (h: Harness) => {
    const create = h.agents.calls[0];
    return create.op === "create" ? String(create.options.prompt).split("\n")[3] : "";
  };

  it("a compile that succeeds writes state/health.json from the pages as the session left them", async () => {
    const h = harness();
    // No updated date and nothing links to it: stale and an orphan.
    sessionWriting(h, { [ADA]: page("person", "Ada", [R1]) });
    expect((await compiled(h)).status).toBe("succeeded");
    expect(await readHealth(zaki)).toEqual(healthOf({ stale: [ADA], orphans: [ADA] }));
  });

  it("a compile that fails after writing pages still writes state/health.json", async () => {
    const h = harness();
    sessionWriting(h, { "wiki/person/bad.md": "no frontmatter\n", [ADA]: page("person", "Ada", [R1]) });
    expect((await compiled(h)).status).toBe("failed");
    expect(await readHealth(zaki)).toEqual(healthOf({ stale: [ADA], orphans: [ADA], skipped: 1 }));
  });

  it("a health file that cannot be written is logged and never changes the compile's record", async () => {
    await mkdir(at("state/health.json/inside"), { recursive: true });
    const h = harness();
    sessionWriting(h, { [ADA]: page("person", "Ada", [R1]) });
    const record = await compiled(h);
    expect([record.status, record.failureReason]).toEqual(["succeeded", null]);
    expect(h.logs.filter((line) => line.startsWith(`zaki-paseo: compile ${COMPILE_ID} brain health not saved`)).length).toBe(1);
  });

  it("startCompile hands the session exactly the stale and orphan pages in state/health.json", async () => {
    await writeHealth(store(), healthOf({ stale: [ADA], orphans: [BOB, ADA], conflicts: [{ page: "wiki/topic/engines.md", line: 9 }], skipped: 2 }));
    const h = harness();
    sessionWriting(h, {});
    await compiled(h);
    expect([h.built[0].pagesToFix, h.built[0].morePagesToFix]).toEqual([[ADA, BOB], 0]);
    expect(promptOf(h)).toBe(`pages_to_fix: ${ADA}, ${BOB}`);
  });

  it("startCompile hands at most 20 pages to fix and says how many more wait", async () => {
    const stale = Array.from({ length: 23 }, (_, i) => `wiki/person/p${i}.md`);
    await writeHealth(store(), healthOf({ stale }));
    const h = harness();
    sessionWriting(h, {});
    await compiled(h);
    expect([h.built[0].pagesToFix, h.built[0].morePagesToFix]).toEqual([stale.slice(0, 20), 3]);
  });

  it("startCompile still starts, with no pages to fix, when state/health.json is not valid", async () => {
    await mkdir(at("state"), { recursive: true });
    await put("state/health.json", JSON.stringify({ stale: ["../CLAUDE.md"] }));
    const h = harness();
    sessionWriting(h, {});
    expect((await compiled(h)).status).toBe("succeeded");
    expect(promptOf(h)).toBe("pages_to_fix: none");
  });
});

describe("registerCompileRpcs", () => {
  it("registers exactly compile.start and compile.latest-run", () => {
    const names: string[] = [];
    registerCompileRpcs({ handle: ((contract: { name: string }) => void names.push(contract.name)) as never }, harness().runner);
    expect(names).toEqual(["compile.start", "compile.latest-run"]);
  });
});


describe("createCompileDeps (the running plugin's wiring; red-team round B1)", () => {
  function handle() {
    const server = createFakeServer();
    const settings = server.registerSettings({ id: "zaki", scope: "host" as const, version: 1, schema: zakiSettingsSchema });
    server.setSettingsValues("zaki", {});
    return settings;
  }

  it("uses the real request builder, the 20-minute limit and the daemon's environment", () => {
    const deps = createCompileDeps(handle(), () => ({ ok: true, root }), root);
    expect([deps.buildRequest, deps.timeLimitMs, deps.env]).toEqual([buildCompileRequest, 1200000, process.env]);
    expect([deps.buildRequest === buildCompileRequest, deps.env === process.env]).toEqual([true, true]);
  });

  it("reads the type list from the Zaki folder's ontology file, the defaults when there is none (ONB-1, BT-5/T-0110)", async () => {
    const deps = createCompileDeps(handle(), () => ({ ok: true, root }), root);
    const none = await deps.readTypes(zaki);
    await mkdir(at("state"), { recursive: true });
    await put("state/ontology.json", JSON.stringify({ schema: 1, types: [{ id: "deal", heading: "Deals", description: "A sale" }] }));
    expect([none, await deps.readTypes(zaki)]).toEqual([TYPES, [...TYPES, "deal"]]);
  });

  it("wires the active task types of the Zaki folder, and none when know-how/task-types cannot be listed (TTY-3)", async () => {
    const deps = createCompileDeps(handle(), () => ({ ok: true, root }), root);
    const none = await deps.readTaskTypes(zaki);
    for (const name of ["Lease paperwork", "Board pack"]) await createPage(zaki, { name, partOf: null, episodes: [] });
    await setStatus(zaki, "board-pack", "off");
    const listed = await deps.readTaskTypes(zaki);
    await rm(at("know-how/task-types"), { recursive: true });
    await put("know-how/task-types", "a file where the folder was\n");
    expect([none, listed, await deps.readTaskTypes(zaki)]).toEqual([[], [{ slug: "lease-paperwork", name: "Lease paperwork" }], []]);
  });

  // BT-3/T-0088 part 2: a compile's ingest of task drafts runs under the same process-wide lock as every
  // other task change (T-0089), so it never interleaves with the Human's moves.
  it("wires a page snapshot that writes nothing and never throws on a folder with no projects (PG-6, T-0102)", async () => {
    const deps = createCompileDeps(handle(), () => ({ ok: true, root }), root);
    await deps.snapshotPages(zaki);
    expect([await readdir(zaki).then((names) => names.sort())]).toEqual([["wiki"]]);
  });

  it("wires the real projects and page stores, so a page of an active project becomes a note of a succeeded pages run (PG-6, T-0102 part 2)", async () => {
    await mkdir(at("projects"), { recursive: true });
    const created = await createProject(zaki, "Alpha");
    const deps = createCompileDeps(handle(), () => ({ ok: true, root }), root);
    await deps.snapshotPages(zaki);
    const pages = (await listRuns(store())).records.filter((record) => record.source === "pages");
    const notes = pages.length === 1 ? await readdir(at(`sources/pages/${pages[0].runId}`)) : [];
    const text = notes.length === 1 ? await readFile(at(`sources/pages/${pages[0].runId}/${notes[0]}`), "utf8") : "";
    expect([created.ok, pages.map((record) => [record.status, record.notesValid]), text.includes("link: projects/alpha/pages/Overview.md\n")]).toEqual([
      true,
      [["succeeded", 1]],
      true,
    ]);
  });

  it("ingests task drafts under the process-wide task write lock (T-0088, T-0089)", () => {
    const deps = createCompileDeps(handle(), () => ({ ok: true, root }), root);
    expect(deps.taskLock === withTaskWriteLock).toBe(true);
  });

  it("checks the permission file and the compile skill, so an empty folder is refused", async () => {
    const deps = createCompileDeps(handle(), () => ({ ok: true, root }), root);
    expect([[...COMPILE_GUARDRAIL_PATHS], await deps.checkGuardrails(zaki)]).toEqual([
      [".claude/settings.json", ".claude/skills/compile/SKILL.md"],
      "Set up the Zaki folder first: .claude/settings.json is missing.",
    ]);
  });

  // Red-team round B2: the folder rules and the fresh settings read, as the gather's wiring tests pin them.
  it("resolves the folder setting through the folder rules, refusing a folder that holds the plugin", () => {
    const deps = createCompileDeps(handle(), () => ({ ok: true, root: path.join(root, "plugin") }), root);
    expect([
      deps.resolveFolder(zakiSettingsSchema.parse({ folder: zaki })),
      deps.resolveFolder(zakiSettingsSchema.parse({ folder: root })).ok,
    ]).toEqual([{ ok: true, folder: realpathSync.native(zaki) }, false]);
  });

  it("refuses the folder with the reason when the plugin's own folder is unknown", () => {
    const reason = "REASON-T0057: Paseo's config file has no entry for the plugin zaki-paseo.";
    const deps = createCompileDeps(handle(), () => ({ ok: false, code: "no-entry", reason }), root);
    expect(deps.resolveFolder(zakiSettingsSchema.parse({ folder: zaki }))).toEqual({
      ok: false,
      message: `Zaki could not find the plugin's own folder, so it cannot check that the Zaki folder setting is safe. ${reason}`,
    });
  });

  it("asks for the plugin's own folder afresh on every folder check", () => {
    const plugins = [path.join(root, "plugin-a"), path.join(root, "plugin-b")];
    let calls = 0;
    const deps = createCompileDeps(handle(), () => ({ ok: true, root: plugins[calls++ % 2] }), root);
    const inA = zakiSettingsSchema.parse({ folder: path.join(plugins[0], "Zaki") });
    expect([deps.resolveFolder(inA).ok, deps.resolveFolder(inA).ok]).toEqual([false, true]);
  });

  it("reads the settings afresh on every call (SET-2)", async () => {
    const server = createFakeServer();
    const settings = server.registerSettings({ id: "zaki", scope: "host" as const, version: 1, schema: zakiSettingsSchema });
    const deps = createCompileDeps(settings, () => ({ ok: true, root }), root);
    server.setSettingsValues("zaki", { models: { compile: "claude/claude-haiku-5-5" } });
    const first = await deps.readSettings();
    server.setSettingsValues("zaki", { models: { compile: SONNET } });
    const second = await deps.readSettings();
    expect([first.ok && first.settings.models.compile, second.ok && second.settings.models.compile]).toEqual(["claude/claude-haiku-5-5", SONNET]);
  });
});
