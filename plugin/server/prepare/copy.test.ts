// BT-5i/T-0262: copy-back of a prepare run's output into drafts/{task id}/ in the Zaki folder (TRU-4, FLD-2; critical
// path 2). A temporary Zaki folder whose task and kind-of-work page are written by their production writers, and a
// temporary run folder standing in for the one preparePrepareFolder makes. Synthetic content only; no network, no
// daemon, no model. Every expected sentence is typed out here, never built from the module under test.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DRAFT_FILE_NAME, MAX_DRAFT_FILES as TASK_MAX_DRAFT_FILES, type Task } from "../../shared/tasks";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { nodeWriteCheckFs, type WriteCheckFs } from "../permission-checks";
import { createPage, setStatus, setTrust } from "../task-types/store";
import { withTaskWriteLock } from "../tasks/lock";
import { moveTask, nodeTaskActionDeps } from "../tasks/moves";
import { nodeTaskStoreDeps, readTask, writeTask } from "../tasks/store";
import { nodeStartDeps, type StartDeps, startTask } from "../tasks/start";
import { createProject, nodeProjectStoreDeps } from "../projects/store";
import { createFakeWorkspaces } from "../testing/fake-paseo";
import { copyBack, type CopyBackDeps, type CopyBackInput, draftsNamed, keptAfterLevel, MAX_DRAFT_FILES } from "./copy";
import { PREPARE_OUTPUT_NAME } from "./request";

const posixIt = it.skipIf(process.platform === "win32");
const NOW = new Date("2026-12-15T11:00:00.000Z");
const SET_AT = new Date("2026-12-14T09:00:00.000Z");
const KEPT = "2026-12-14T10:00:00.000Z";
const TASK_ID = "t-00000000000a";
const SLUG = "kitchen-quote";
const OTHER_SLUG = "board-pack";
const RUN_ID = "20261215T100000Z-00000001";
const CAP = 256 * 1024;

const NOT_KEPT = "The prepare run's drafts were not kept: ";
const TASK_UNREAD = NOT_KEPT + "the task could not be read.";
const NOT_TODO = NOT_KEPT + "the task left To do while the run worked.";
const RETAGGED = NOT_KEPT + "the task's kind of work changed while the run worked.";
const PAGE_UNREAD = NOT_KEPT + "the kind of work's page could not be read.";
const OFF = NOT_KEPT + "the kind of work was turned off while the run worked.";
const NOT_FINISHED = NOT_KEPT + "the kind of work is no longer at finished work.";
const KEPT_BEFORE = NOT_KEPT + "the task was kept before the kind of work's level was set.";
const HAS_DRAFTS = NOT_KEPT + "the task already has drafts.";
const STARTED = NOT_KEPT + "the task was started while the run worked.";
const OUTPUT_UNREAD = NOT_KEPT + "the run's output folder could not be read.";
const NO_WHAT_I_DID = NOT_KEPT + "the run wrote no usable what-i-did.md.";
const DRAFTS_FOLDER_BAD = NOT_KEPT + "the drafts folder in the Zaki folder could not be used.";
const EXISTS = NOT_KEPT + "drafts for this task already exist.";
const UNWRITABLE = NOT_KEPT + "the drafts could not be written.";
const TASK_UNWRITTEN = NOT_KEPT + "the drafts were written, but the task could not be marked.";
const REFUSED = (why: string) => `zaki-paseo: prepare run for ${TASK_ID} refused an output file: ${why}`;

let root: string;
let zaki: string;
let run: string;
let logs: string[];
let waits: number[];

const at = (rel: string) => path.join(zaki, ...rel.split("/"));
const out = (name: string) => path.join(run, "output", name);
const draftsOf = (id = TASK_ID) => at(`drafts/${id}`);

function task(over: Partial<Task> = {}): Task {
  return {
    id: TASK_ID,
    title: "Quote the Lee kitchen",
    status: "todo",
    created: "2026-12-10T09:00:00.000Z",
    updated: "2026-12-14T10:00:00.000Z",
    due: null,
    sources: [{ note: "sources/gmail/20261210T090000Z-0000000a/item-0001.md", link: "https://mail.example.test/t/1", quote: "Can you quote the kitchen?", author: "Sam Lee" }],
    related: [],
    session: null,
    rejectReason: null,
    rejectNote: null,
    project: null,
    proposed_project: null,
    task_type: SLUG,
    kept: KEPT,
    brief: "Sam wants a quote for the kitchen.",
    nextStep: "Draft the quote.",
    ...over,
  };
}

async function putTask(value: Task): Promise<void> {
  const written = await writeTask(zaki, value);
  if (!written.ok) throw new Error("fixture task not written: " + JSON.stringify(written));
}
async function putOut(name: string, content: string | Buffer): Promise<void> {
  await writeFile(out(name), content);
}
const taskBytes = () => readFileSync(at(`tasks/${TASK_ID}.md`), "utf8");
/** A folder's sorted names, a file's text or bytes, or null when missing, so a copy that made nothing fails on an assertion. */
const listed = (folder: string): string[] | null => (existsSync(folder) ? readdirSync(folder).sort() : null);
const textOf = (file: string): string | null => (existsSync(file) ? readFileSync(file, "utf8") : null);
const bytesOf = (file: string): Buffer | null => (existsSync(file) ? readFileSync(file) : null);

function deps(over: Partial<CopyBackDeps> = {}): CopyBackDeps {
  return { now: () => NOW, log: (line) => void logs.push(line), fs: nodeStoreFs, check: nodeWriteCheckFs, tasks: nodeTaskStoreDeps, wait: async (ms) => void waits.push(ms), ...over };
}
const input = (over: Partial<CopyBackInput> = {}): CopyBackInput => ({ zakiFolder: zaki, taskId: TASK_ID, slug: SLUG, runId: RUN_ID, realRunFolder: realpathSync.native(run), ...over });

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0262-copy-"));
  zaki = path.join(root, "Zaki");
  run = path.join(root, "run");
  logs = [];
  waits = [];
  await mkdir(at("tasks"), { recursive: true });
  await mkdir(at("drafts"), { recursive: true });
  await mkdir(path.join(run, "output"), { recursive: true });
  for (const name of ["Kitchen quote", "Board pack"]) {
    const page = await createPage(zaki, { name, partOf: null, episodes: [] }, undefined, () => SET_AT);
    if (!page.ok) throw new Error("fixture page not made");
  }
  const set = await setTrust(zaki, SLUG, "finished-work", undefined, () => SET_AT);
  if (!set.ok) throw new Error("fixture trust not set");
  await putTask(task());
  await putOut("what-i-did.md", "# What I did\n\nRead the brief and drafted the quote.\n");
  await putOut("quote.md", "# Quote\n\nKitchen: 12,000.\n");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("copyBack copies a run's output into drafts/{task id}/ (TRU-4, FLD-2)", () => {
  it("copyBack copies every allowed file byte for byte and records the names on the task when the run wrote what-i-did.md", async () => {
    const result = await copyBack(input(), deps());
    const read = await readTask(zaki, TASK_ID);
    expect([
      result,
      listed(draftsOf()),
      textOf(path.join(draftsOf(), "quote.md")),
      textOf(path.join(draftsOf(), "what-i-did.md")),
      read.ok && read.task.drafts,
      read.ok && read.task.updated,
      read.ok && read.task.status,
    ]).toEqual([
      { ok: true, files: ["quote.md", "what-i-did.md"], refused: 0, redacted: 0 },
      ["quote.md", "what-i-did.md"],
      "# Quote\n\nKitchen: 12,000.\n",
      "# What I did\n\nRead the brief and drafted the quote.\n",
      ["quote.md", "what-i-did.md"],
      NOW.toISOString(),
      "todo",
    ]);
  });

  it("copyBack leaves nothing but drafts/{task id}/ in drafts/ when it succeeds (the staging folder is renamed away)", async () => {
    await copyBack(input(), deps());
    expect(readdirSync(at("drafts"))).toEqual([TASK_ID]);
  });

  it("copyBack makes drafts/ when an older Zaki folder has none", async () => {
    await rm(at("drafts"), { recursive: true });
    const result = await copyBack(input(), deps());
    expect([result.ok, listed(draftsOf())]).toEqual([true, ["quote.md", "what-i-did.md"]]);
  });

  it("the task file's draft name shape is the copy-back shape PREPARE_OUTPUT_NAME", () => {
    expect([DRAFT_FILE_NAME.source, DRAFT_FILE_NAME.flags]).toEqual([PREPARE_OUTPUT_NAME.source, PREPARE_OUTPUT_NAME.flags]);
  });

  it("the task file's draft cap is copy-back's file cap, 10 (rt1 N4)", () => {
    expect([TASK_MAX_DRAFT_FILES, MAX_DRAFT_FILES]).toEqual([10, 10]);
  });
});

describe("copyBack refuses each output file it must not copy, counts it, and copies the rest (TRU-4)", () => {
  it.each([
    ["a name with a capital", "Quote2.md", "its name is not allowed"],
    ["a name with a space", "my quote.md", "its name is not allowed"],
    ["CLAUDE.md", "CLAUDE.md", "its name is not allowed"],
    ["claude.md, an instruction file in the name shape", "claude.md", "its name is not allowed"],
    ["agents.md, an instruction file in the name shape", "agents.md", "its name is not allowed"],
    ["a Windows device name", "con.md", "its name is not allowed"],
    ["a name that does not end in .md", "notes.txt", "its name is not allowed"],
    ["a name starting with a hyphen", "-x.md", "its name is not allowed"],
  ])("copyBack refuses %s and copies the others", async (_label, name, why) => {
    await putOut(name, "# Planted\n");
    const result = await copyBack(input(), deps());
    expect([result, listed(draftsOf()), logs.filter((line) => line.includes("refused an output file"))]).toEqual([
      { ok: true, files: ["quote.md", "what-i-did.md"], refused: 1, redacted: 0 },
      ["quote.md", "what-i-did.md"],
      [REFUSED(why)],
    ]);
  });

  it("copyBack refuses an entry named ../x.md and never reads the file that name reaches", async () => {
    await writeFile(path.join(run, "x.md"), "# Outside output\n");
    const planted: StoreFs = { ...nodeStoreFs, readdir: async (dir) => [...(await nodeStoreFs.readdir(dir)), ...(path.basename(dir) === "output" ? ["../x.md"] : [])] };
    const result = await copyBack(input(), deps({ fs: planted }));
    expect([result, listed(draftsOf())]).toEqual([{ ok: true, files: ["quote.md", "what-i-did.md"], refused: 1, redacted: 0 }, ["quote.md", "what-i-did.md"]]);
  });

  it("copyBack refuses a file one byte over 256 KiB and copies one of exactly 256 KiB", async () => {
    await putOut("big.md", "a".repeat(CAP + 1));
    await putOut("edge.md", "b".repeat(CAP));
    const result = await copyBack(input(), deps());
    expect([result, listed(draftsOf()), (bytesOf(path.join(draftsOf(), "edge.md"))?.length ?? null), logs.filter((line) => line.includes("refused"))]).toEqual([
      { ok: true, files: ["edge.md", "quote.md", "what-i-did.md"], refused: 1, redacted: 0 },
      ["edge.md", "quote.md", "what-i-did.md"],
      CAP,
      [REFUSED("big.md is over 256 KiB")],
    ]);
  });

  it("copyBack takes what-i-did.md and the first 9 other files by name, and refuses the 11th as past the cap", async () => {
    await rm(out("quote.md"));
    for (let k = 1; k <= 10; k++) await putOut(`part-${String(k).padStart(2, "0")}.md`, `# Part ${k}\n`);
    const result = await copyBack(input(), deps());
    const parts = Array.from({ length: 9 }, (_, i) => `part-${String(i + 1).padStart(2, "0")}.md`);
    expect([result, listed(draftsOf()), logs.filter((line) => line.includes("refused"))]).toEqual([
      { ok: true, files: [...parts, "what-i-did.md"], refused: 1, redacted: 0 },
      [...parts, "what-i-did.md"],
      [REFUSED("part-10.md is past the 10-file cap")],
    ]);
  });

  posixIt("copyBack refuses a link in output/ and never copies what it points at (POSIX only: making a link)", async () => {
    await writeFile(path.join(root, "secret.md"), "# His private file\n");
    await symlink(path.join(root, "secret.md"), out("linked.md"));
    const result = await copyBack(input(), deps());
    expect([result, listed(draftsOf()), logs.filter((line) => line.includes("refused"))]).toEqual([
      { ok: true, files: ["quote.md", "what-i-did.md"], refused: 1, redacted: 0 },
      ["quote.md", "what-i-did.md"],
      [REFUSED("linked.md is not a plain file")],
    ]);
  });

  posixIt("copyBack refuses a file with a second name (a hard link) (POSIX only: making a hard link)", async () => {
    await writeFile(path.join(root, "other.md"), "# Another name\n");
    await link(path.join(root, "other.md"), out("hard.md"));
    const result = await copyBack(input(), deps());
    expect([result, logs.filter((line) => line.includes("refused"))]).toEqual([{ ok: true, files: ["quote.md", "what-i-did.md"], refused: 1, redacted: 0 }, [REFUSED("hard.md is not a plain file")]]);
  });

  it("copyBack refuses a folder whose name has the output shape", async () => {
    await mkdir(out("sub.md"));
    const result = await copyBack(input(), deps());
    expect([result, logs.filter((line) => line.includes("refused"))]).toEqual([{ ok: true, files: ["quote.md", "what-i-did.md"], refused: 1, redacted: 0 }, [REFUSED("sub.md is not a plain file")]]);
  });

  it("copyBack refuses a file that is not UTF-8 text", async () => {
    await putOut("bytes.md", Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]));
    const result = await copyBack(input(), deps());
    expect([result, logs.filter((line) => line.includes("refused"))]).toEqual([{ ok: true, files: ["quote.md", "what-i-did.md"], refused: 1, redacted: 0 }, [REFUSED("bytes.md is not UTF-8 text")]]);
  });

  it("copyBack runs the secret pass over each file and copies the redacted text", async () => {
    await putOut("quote.md", "use ghp_Zq8Xw2Lm5Rt7Vb3Nk9Hd4Zq8Xw2Lm5Rt7Vb3Nk9H now\n");
    const result = await copyBack(input(), deps());
    expect([result, textOf(path.join(draftsOf(), "quote.md"))]).toEqual([
      { ok: true, files: ["quote.md", "what-i-did.md"], refused: 0, redacted: 1 },
      "use [secret removed] now\n",
    ]);
  });
});

describe("copyBack copies nothing when the run's output cannot stand (TRU-4)", () => {
  it.each([
    ["what-i-did.md is missing", async () => rm(out("what-i-did.md"))],
    ["what-i-did.md is over 256 KiB", async () => putOut("what-i-did.md", "a".repeat(CAP + 1))],
    ["output/ is empty", async () => {
      await rm(out("what-i-did.md"));
      await rm(out("quote.md"));
    }],
  ])("copyBack copies nothing and leaves the task as it was when %s", async (_label, arrange) => {
    await arrange();
    const before = taskBytes();
    const result = await copyBack(input(), deps());
    expect([result.ok, !result.ok && result.reason, existsSync(draftsOf()), readdirSync(at("drafts")), taskBytes() === before]).toEqual([false, NO_WHAT_I_DID, false, [], true]);
  });

  it("copyBack copies nothing when output/ is missing", async () => {
    await rm(path.join(run, "output"), { recursive: true });
    const result = await copyBack(input(), deps());
    expect([result, existsSync(draftsOf())]).toEqual([{ ok: false, reason: OUTPUT_UNREAD, refused: 0 }, false]);
  });

  posixIt("copyBack copies nothing when output/ is a link to another folder (POSIX only: making a link)", async () => {
    await rm(path.join(run, "output"), { recursive: true });
    await mkdir(path.join(root, "elsewhere"));
    await writeFile(path.join(root, "elsewhere", "what-i-did.md"), "# Elsewhere\n");
    await symlink(path.join(root, "elsewhere"), path.join(run, "output"));
    const result = await copyBack(input(), deps());
    expect([result, existsSync(draftsOf())]).toEqual([{ ok: false, reason: OUTPUT_UNREAD, refused: 0 }, false]);
  });
});

describe("copyBack reads the task and its kind of work afresh before any file lands (TRU-4, T-0268 rt1 N4)", () => {
  it.each([
    ["the task moved to Done", async () => putTask(task({ status: "done" })), NOT_TODO],
    ["the task moved back to Triage", async () => putTask(task({ status: "triage", kept: undefined })), NOT_TODO],
    ["the task was deleted", async () => rm(at(`tasks/${TASK_ID}.md`)), TASK_UNREAD],
    ["the task was tagged with another kind of work", async () => putTask(task({ task_type: OTHER_SLUG })), RETAGGED],
    ["the task lost its kind of work", async () => putTask(task({ task_type: undefined })), RETAGGED],
    ["the task already has drafts", async () => putTask(task({ drafts: ["old.md"] })), HAS_DRAFTS],
    // T-0269 rt1 S2 (the Human's ruling "Skip started tasks"): a task he started is never handed drafts.
    ["the task has a started time", async () => putTask(task({ started: NOW.toISOString() })), STARTED],
    ["the task holds a session", async () => putTask(task({ session: "agent-1" })), STARTED],
    ["the task has no kept time", async () => putTask(task({ kept: undefined })), KEPT_BEFORE],
    ["the level was lowered to check-ins", async () => void (await setTrust(zaki, SLUG, "check-ins", undefined, () => NOW)), NOT_FINISHED],
    ["the level was set again after the task was kept", async () => {
      await setTrust(zaki, SLUG, "suggest", undefined, () => NOW);
      await setTrust(zaki, SLUG, "finished-work", undefined, () => NOW);
    }, KEPT_BEFORE],
    ["the kind of work was turned off", async () => void (await setStatus(zaki, SLUG, "off", undefined, () => NOW)), OFF],
    ["the kind of work's page was deleted", async () => rm(at(`know-how/task-types/${SLUG}.md`)), PAGE_UNREAD],
  ])("copyBack copies nothing and writes no task when %s", async (_label, arrange, reason) => {
    await arrange();
    const before = existsSync(at(`tasks/${TASK_ID}.md`)) ? taskBytes() : null;
    const result = await copyBack(input(), deps());
    expect([result, existsSync(draftsOf()), readdirSync(at("drafts")), existsSync(at(`tasks/${TASK_ID}.md`)) ? taskBytes() : null]).toEqual([
      { ok: false, reason, refused: 0 },
      false,
      [],
      before,
    ]);
  });

  // T-0269 rt1 S2: he presses Start while the run works, then moves the task back to To do; the task is in To do again
  // with no session, and only its started time says he started it.
  it("copyBack copies nothing when the task was started and moved back to To do while the run worked", async () => {
    await mkdir(at("projects"), { recursive: true });
    expect((await createProject(zaki, "General", nodeProjectStoreDeps)).ok).toBe(true);
    const ws = createFakeWorkspaces();
    ws.agents.script({});
    const startDeps: StartDeps = { ...nodeStartDeps, env: {}, now: () => NOW };
    const started = await startTask(zaki, TASK_ID, ws.paseo, startDeps);
    const moved = await moveTask(zaki, TASK_ID, "todo", { ...nodeTaskActionDeps, now: () => NOW });
    const read = await readTask(zaki, TASK_ID);
    const result = await copyBack(input(), deps());
    expect([started.ok, moved.ok, read.ok && [read.task.status, read.task.session], result, existsSync(draftsOf())]).toEqual([
      true,
      true,
      ["todo", null],
      { ok: false, reason: STARTED, refused: 0 },
      false,
    ]);
  });

  it("copyBack copies the drafts of a task never started that was moved to Done and back to To do (control)", async () => {
    const done = await moveTask(zaki, TASK_ID, "done", { ...nodeTaskActionDeps, now: () => NOW });
    const back = await moveTask(zaki, TASK_ID, "todo", { ...nodeTaskActionDeps, now: () => NOW });
    const result = await copyBack(input(), deps());
    expect([done.ok, back.ok, result.ok, listed(draftsOf())]).toEqual([true, true, true, ["quote.md", "what-i-did.md"]]);
  });

  it("copyBack waits for the task write lock, so a move queued before it is seen", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const held = withTaskWriteLock(async () => {
      await gate;
      return moveTask(zaki, TASK_ID, "done", { ...nodeTaskActionDeps, now: () => NOW });
    });
    const copying = copyBack(input(), deps());
    release();
    const [moved, result] = await Promise.all([held, copying]);
    expect([moved.ok, result, existsSync(draftsOf())]).toEqual([true, { ok: false, reason: NOT_TODO, refused: 0 }, false]);
  });
});

describe("copyBack writes drafts/{task id}/ only where it may (FLD-2)", () => {
  it("copyBack refuses and leaves everything as it was when drafts/{task id} already exists", async () => {
    await mkdir(draftsOf());
    await writeFile(path.join(draftsOf(), "mine.md"), "# His own\n");
    const before = taskBytes();
    const result = await copyBack(input(), deps());
    expect([result, listed(at("drafts")), listed(draftsOf()), taskBytes() === before]).toEqual([{ ok: false, reason: EXISTS, refused: 0 }, [TASK_ID], ["mine.md"], true]);
  });

  it("copyBack refuses and never renames over drafts/{task id} when it appears while the drafts are written", async () => {
    let made = false;
    const racing: StoreFs = {
      ...nodeStoreFs,
      writeFile: async (file, data) => {
        if (!made) {
          made = true;
          await mkdir(draftsOf());
        }
        return nodeStoreFs.writeFile(file, data);
      },
    };
    const result = await copyBack(input(), deps({ fs: racing }));
    expect([result, listed(draftsOf())]).toEqual([{ ok: false, reason: EXISTS, refused: 0 }, []]);
  });

  it("copyBack refuses when its staging folder already holds a file, and writes no draft", async () => {
    await mkdir(at(`drafts/.${TASK_ID}-${RUN_ID}.partial`));
    await writeFile(at(`drafts/.${TASK_ID}-${RUN_ID}.partial/planted.md`), "# Planted\n");
    const result = await copyBack(input(), deps());
    expect([result, listed(draftsOf()), listed(at(`drafts/.${TASK_ID}-${RUN_ID}.partial`))]).toEqual([{ ok: false, reason: UNWRITABLE, refused: 0 }, null, ["planted.md"]]);
  });

  posixIt("copyBack refuses when drafts/ is a link to another folder, and writes nothing there (POSIX only: making a link)", async () => {
    await rm(at("drafts"), { recursive: true });
    await mkdir(path.join(root, "elsewhere"));
    await symlink(path.join(root, "elsewhere"), at("drafts"));
    const result = await copyBack(input(), deps());
    expect([result, readdirSync(path.join(root, "elsewhere"))]).toEqual([{ ok: false, reason: DRAFTS_FOLDER_BAD, refused: 0 }, []]);
  });

  it("copyBack refuses when drafts is a file", async () => {
    await rm(at("drafts"), { recursive: true });
    await writeFile(at("drafts"), "not a folder");
    const result = await copyBack(input(), deps());
    expect(result).toEqual({ ok: false, reason: DRAFTS_FOLDER_BAD, refused: 0 });
  });

  // rt1 S2: on Windows a scanner holding a just-written file refuses the rename for a moment (T-0200's codes and waits).
  it("copyBack retries the drafts folder's rename after a busy refusal and lands the drafts", async () => {
    let refusals = 1;
    const busyOnce: StoreFs = {
      ...nodeStoreFs,
      rename: async (from, to) => {
        if (refusals-- > 0) throw Object.assign(new Error("busy"), { code: "EPERM" });
        return nodeStoreFs.rename(from, to);
      },
    };
    const result = await copyBack(input(), deps({ fs: busyOnce }));
    expect([result.ok, listed(draftsOf()), waits]).toEqual([true, ["quote.md", "what-i-did.md"], [25]]);
  });

  it("copyBack answers unwritable after the last retry when the rename stays refused, and marks no task", async () => {
    const busy: StoreFs = { ...nodeStoreFs, rename: async () => Promise.reject(Object.assign(new Error("busy"), { code: "EPERM" })) };
    const before = taskBytes();
    const result = await copyBack(input(), deps({ fs: busy }));
    expect([result, listed(draftsOf()), waits, taskBytes() === before]).toEqual([{ ok: false, reason: UNWRITABLE, refused: 0 }, null, [25, 50, 100, 200, 400], true]);
  });

  it("copyBack does not retry a rename refused for a reason that does not clear", async () => {
    const gone: StoreFs = { ...nodeStoreFs, rename: async () => Promise.reject(Object.assign(new Error("gone"), { code: "ENOENT" })) };
    const result = await copyBack(input(), deps({ fs: gone }));
    expect([result, waits]).toEqual([{ ok: false, reason: UNWRITABLE, refused: 0 }, []]);
  });

  it("copyBack answers unwritable and marks no task when a draft file cannot be written", async () => {
    const failing: StoreFs = { ...nodeStoreFs, writeFile: async () => Promise.reject(Object.assign(new Error("disk full"), { code: "ENOSPC" })) };
    const before = taskBytes();
    const result = await copyBack(input(), deps({ fs: failing }));
    expect([result, existsSync(draftsOf()), taskBytes() === before]).toEqual([{ ok: false, reason: UNWRITABLE, refused: 0 }, false, true]);
  });

  it("copyBack answers that the task could not be marked when the task write fails after the drafts landed", async () => {
    const failingTasks = { ...nodeTaskStoreDeps, fs: { ...nodeTaskStoreDeps.fs, rename: async () => Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" })) } };
    const before = taskBytes();
    const result = await copyBack(input(), deps({ tasks: failingTasks }));
    expect([result, listed(draftsOf()), taskBytes() === before]).toEqual([{ ok: false, reason: TASK_UNWRITTEN, refused: 0 }, ["quote.md", "what-i-did.md"], true]);
  });

  it("copyBack refuses a task id or run id of the wrong shape before any path is built", async () => {
    const results = [await copyBack(input({ taskId: "../t-00000000000a" }), deps()), await copyBack(input({ runId: "../x" }), deps())];
    expect([results, readdirSync(at("drafts"))]).toEqual([[{ ok: false, reason: TASK_UNREAD, refused: 0 }, { ok: false, reason: UNWRITABLE, refused: 0 }], []]);
  });
});

describe("draftsNamed answers not-there only when drafts/ is absent or a real folder (TRU-4, FLD-2; T-0271)", () => {
  // A file system that answers as Windows does: a name under a plain file is ENOENT there (POSIX says ENOTDIR).
  type Entry = "file" | "folder" | "link" | "denied";
  const ROOT = path.join(os.tmpdir(), "zaki-t0271-fake");
  const fakeCheck = (entries: Record<string, Entry>): WriteCheckFs => ({
    realpath: async (file) => file,
    lstat: async (file) => {
      const entry = entries[path.relative(ROOT, file)];
      if (entry === undefined) throw Object.assign(new Error("not found"), { code: "ENOENT" });
      if (entry === "denied") throw Object.assign(new Error("denied"), { code: "EACCES" });
      return { isFile: () => entry === "file", isDirectory: () => entry === "folder", isSymbolicLink: () => entry === "link", nlink: 1 };
    },
  });
  const named = (entries: Record<string, Entry>) => draftsNamed(ROOT, TASK_ID, fakeCheck(entries));

  it("draftsNamed raises when drafts is a plain file and the file system answers ENOENT for drafts/{id}, as Windows does", async () => {
    await expect(named({ drafts: "file" })).rejects.toThrow();
  });

  it("draftsNamed raises when drafts is a link and drafts/{id} answers ENOENT", async () => {
    await expect(named({ drafts: "link" })).rejects.toThrow();
  });

  it("draftsNamed raises when drafts/ cannot be read for a reason other than not found", async () => {
    await expect(named({ drafts: "denied" })).rejects.toThrow();
  });

  it("draftsNamed raises when drafts/ is a folder and drafts/{id} cannot be read for a reason other than not found (rt1 S1)", async () => {
    await expect(named({ drafts: "folder", [path.join("drafts", TASK_ID)]: "denied" })).rejects.toThrow();
  });

  it("draftsNamed answers false when drafts/ is absent (control)", async () => {
    await expect(named({})).resolves.toBe(false);
  });

  it("draftsNamed answers false when drafts/ is a folder with no drafts/{id} (control)", async () => {
    await expect(named({ drafts: "folder" })).resolves.toBe(false);
  });

  it("draftsNamed answers true when anything is named drafts/{id} (control)", async () => {
    await expect(named({ drafts: "folder", [path.join("drafts", TASK_ID)]: "file" })).resolves.toBe(true);
  });
});

describe("keptAfterLevel (TRU-4: a task kept on or after the level was set)", () => {
  it.each([
    ["kept after the level was set", "2026-12-14T10:00:00.000Z", "2026-12-14T09:00:00.000Z", true],
    ["kept at the very moment the level was set", "2026-12-14T09:00:00.000Z", "2026-12-14T09:00:00.000Z", true],
    ["kept a millisecond before the level was set", "2026-12-14T08:59:59.999Z", "2026-12-14T09:00:00.000Z", false],
    ["never kept", undefined, "2026-12-14T09:00:00.000Z", false],
    ["a level he never set", "2026-12-14T10:00:00.000Z", undefined, false],
  ])("keptAfterLevel answers for a task %s", (_label, kept, trustSet, expected) => {
    expect(keptAfterLevel({ kept }, { trustSet })).toBe(expected);
  });
});
