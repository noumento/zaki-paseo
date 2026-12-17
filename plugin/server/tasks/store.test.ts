// TSK-3, TSK-5 (BT-3/T-0087): the task store writes a task file only by a task id of the task id shape,
// directly in a real tasks/ folder, over nothing or a plain file with no other name; the list returns
// every task that parses and counts, never names or changes, every other entry. Synthetic folders only.
import { constants, promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import { serializeTask, type Task } from "../../shared/tasks";
import { tasksListRpc } from "../../shared/tasks-rpc";
import type { FolderResolution } from "../notes-read";
import { createFakeServer } from "../testing/fake-paseo";
import { createListTasksHandler, listTasks, nodeTaskStoreDeps, readTask, writeTask } from "./store";

const POSIX_ONLY = process.platform === "win32";

const BASE: Task = {
  id: "t-0123456789ab",
  title: "Send Sam the signed invoice",
  status: "triage",
  created: "2026-12-04T10:00:00.000Z",
  updated: "2026-12-04T10:00:00.000Z",
  due: { date: "2026-12-09", wording: "by next Wednesday" },
  sources: [{ note: "sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md", link: "https://mail.example.test/m/1", quote: "Could you send it?", author: "Sam Example" }],
  related: [],
  session: null,
  rejectReason: null,
  rejectNote: null,
  project: null,
  proposed_project: null,
  brief: "Sam asked for the signed invoice.",
  nextStep: "Reply with the PDF.",
};

const task = (id: string, extra: Partial<Task> = {}): Task => ({ ...BASE, id, ...extra });

let tmp: string;
let root: string;
let tasks: string;
let outside: string;

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0087-store-"));
  root = path.join(tmp, "Zaki");
  tasks = path.join(root, "tasks");
  outside = path.join(tmp, "outside");
  await fsp.mkdir(tasks, { recursive: true });
  await fsp.mkdir(outside);
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

/** Every entry under a folder with its kind and bytes (a link by its target, never followed). */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(rel: string) {
    for (const name of (await fsp.readdir(path.join(dir, rel))).sort()) {
      const relName = rel === "" ? name : `${rel}/${name}`;
      const full = path.join(dir, relName);
      const stats = await fsp.lstat(full);
      if (stats.isSymbolicLink()) out[relName] = `link:${await fsp.readlink(full)}`;
      else if (stats.isDirectory()) {
        out[relName] = "dir";
        await walk(relName);
      } else out[relName] = `file:${(await fsp.readFile(full)).toString("base64")}`;
    }
  }
  await walk("");
  return out;
}

async function isCaseInsensitive(dir: string): Promise<boolean> {
  await fsp.writeFile(path.join(dir, "case-probe"), "");
  try {
    await fsp.access(path.join(dir, "CASE-PROBE"));
    return true;
  } catch {
    return false;
  } finally {
    await fsp.rm(path.join(dir, "case-probe"));
  }
}

describe("TSK-3: writeTask and readTask", () => {
  it("readTask reads back the task writeTask wrote, and tasks/ then holds only its file", async () => {
    expect(await writeTask(root, BASE)).toEqual({ ok: true });
    expect([await readTask(root, BASE.id), await fsp.readdir(tasks)]).toEqual([{ ok: true, task: BASE }, ["t-0123456789ab.md"]]);
  });

  it("writeTask replaces an existing task file whole when it is a plain file", async () => {
    await writeTask(root, BASE);
    const moved = task(BASE.id, { status: "todo", updated: "2026-12-04T12:00:00.000Z" });
    expect(await writeTask(root, moved)).toEqual({ ok: true });
    expect([await fsp.readFile(path.join(tasks, "t-0123456789ab.md"), "utf8"), await fsp.readdir(tasks)]).toEqual([serializeTask(moved), ["t-0123456789ab.md"]]);
  });

  it.each([["t-.."], ["t-0123456789ab/../x"], ["../t-0123456789ab"], ["t-0123456789AB"], ["T-0123456789ab"], ["t-0123456789a\\b"], ["t-0123456789abc"]])(
    "writeTask throws on the id %j and leaves the folder byte-identical",
    async (id) => {
      const before = await snapshot(tmp);
      await expect(writeTask(root, task(id))).rejects.toThrow();
      expect(await snapshot(tmp)).toEqual(before);
    },
  );

  it.skipIf(POSIX_ONLY)("writeTask refuses a tasks/ folder that is a link out of the Zaki folder and leaves both byte-identical (POSIX only)", async () => {
    await fsp.rm(tasks, { recursive: true });
    await fsp.symlink(outside, tasks);
    const before = await snapshot(tmp);
    expect(await writeTask(root, BASE)).toEqual({ ok: false, reason: "outside-zaki-folder" });
    expect(await snapshot(tmp)).toEqual(before);
  });

  it.skipIf(POSIX_ONLY)("writeTask refuses a target that is a link to a file outside and leaves both byte-identical (POSIX only)", async () => {
    await fsp.writeFile(path.join(outside, "victim.md"), "his file\n");
    await fsp.symlink(path.join(outside, "victim.md"), path.join(tasks, "t-0123456789ab.md"));
    const before = await snapshot(tmp);
    expect(await writeTask(root, BASE)).toEqual({ ok: false, reason: "not-a-plain-file" });
    expect(await snapshot(tmp)).toEqual(before);
  });

  it.skipIf(POSIX_ONLY)("writeTask refuses a target that is a dangling link and leaves the folder byte-identical (POSIX only)", async () => {
    await fsp.symlink(path.join(outside, "missing.md"), path.join(tasks, "t-0123456789ab.md"));
    const before = await snapshot(tmp);
    expect(await writeTask(root, BASE)).toEqual({ ok: false, reason: "not-a-plain-file" });
    expect(await snapshot(tmp)).toEqual(before);
  });

  it("writeTask refuses a target that has a second name outside the Zaki folder and leaves both byte-identical", async () => {
    await fsp.writeFile(path.join(outside, "victim.md"), "his file\n");
    await fsp.link(path.join(outside, "victim.md"), path.join(tasks, "t-0123456789ab.md"));
    const before = await snapshot(tmp);
    expect(await writeTask(root, BASE)).toEqual({ ok: false, reason: "not-a-plain-file" });
    expect(await snapshot(tmp)).toEqual(before);
  });

  it("writeTask refuses a target that is a folder and leaves it unchanged", async () => {
    await fsp.mkdir(path.join(tasks, "t-0123456789ab.md"));
    const before = await snapshot(tmp);
    expect(await writeTask(root, BASE)).toEqual({ ok: false, reason: "not-a-plain-file" });
    expect(await snapshot(tmp)).toEqual(before);
  });

  it("writeTask never changes a file whose name is a task id in upper case, whatever the disk's letter-case rule", async () => {
    const upper = path.join(tasks, "T-FFFFFFFFFFFF.md");
    await fsp.writeFile(upper, "his own file\n");
    const insensitive = await isCaseInsensitive(tasks);
    const result = await writeTask(root, task("t-ffffffffffff"));
    expect([result, await fsp.readFile(upper, "utf8")]).toEqual([
      insensitive ? { ok: false, reason: "not-a-plain-file" } : { ok: true },
      "his own file\n",
    ]);
  });

  it("writeTask refuses with not-found when tasks/ is missing and writes nothing", async () => {
    await fsp.rm(tasks, { recursive: true });
    const before = await snapshot(tmp);
    expect(await writeTask(root, BASE)).toEqual({ ok: false, reason: "not-found" });
    expect(await snapshot(tmp)).toEqual(before);
  });

  it("writeTask refuses a tasks/ that is a file and leaves it unchanged", async () => {
    await fsp.rm(tasks, { recursive: true });
    await fsp.writeFile(tasks, "not a folder\n");
    const before = await snapshot(tmp);
    expect(await writeTask(root, BASE)).toEqual({ ok: false, reason: "not-found" });
    expect(await snapshot(tmp)).toEqual(before);
  });

  it.each([["relative/Zaki"], ["//server/share/Zaki"]])("writeTask refuses the Zaki folder %j before any lookup", async (bad) => {
    expect(await writeTask(bad, BASE)).toEqual({ ok: false, reason: "outside-zaki-folder" });
  });

  it("readTask refuses as not-a-task a file whose id differs from its file name", async () => {
    await fsp.writeFile(path.join(tasks, "t-0123456789ab.md"), serializeTask(task("t-ffffffffffff")));
    expect(await readTask(root, "t-0123456789ab")).toEqual({ ok: false, reason: "not-a-task" });
  });

  it("readTask refuses as not-a-task a file that does not parse", async () => {
    await fsp.writeFile(path.join(tasks, "t-0123456789ab.md"), "just a note\n");
    expect(await readTask(root, "t-0123456789ab")).toEqual({ ok: false, reason: "not-a-task" });
  });

  it("readTask refuses as not-a-plain-file a task file with a second name", async () => {
    await fsp.writeFile(path.join(outside, "copy.md"), serializeTask(BASE));
    await fsp.link(path.join(outside, "copy.md"), path.join(tasks, "t-0123456789ab.md"));
    expect(await readTask(root, BASE.id)).toEqual({ ok: false, reason: "not-a-plain-file" });
  });

  it.skipIf(POSIX_ONLY)("readTask refuses a task file that is a link (POSIX only)", async () => {
    await fsp.writeFile(path.join(outside, "copy.md"), serializeTask(BASE));
    await fsp.symlink(path.join(outside, "copy.md"), path.join(tasks, "t-0123456789ab.md"));
    expect((await readTask(root, BASE.id)).ok).toBe(false);
  });

  it("readTask refuses a task file over the size cap as not-a-task", async () => {
    await fsp.writeFile(path.join(tasks, "t-0123456789ab.md"), serializeTask(BASE) + " ".repeat(64 * 1024));
    expect(await readTask(root, BASE.id)).toEqual({ ok: false, reason: "not-a-task" });
  });

  it("readTask never reads a task from a file whose name is the id in upper case, whatever the disk's letter-case rule", async () => {
    await fsp.writeFile(path.join(tasks, "T-FFFFFFFFFFFF.md"), serializeTask(task("t-ffffffffffff")));
    const insensitive = await isCaseInsensitive(tasks);
    expect(await readTask(root, "t-ffffffffffff")).toEqual({ ok: false, reason: insensitive ? "not-a-plain-file" : "not-found" });
  });

  it("readTask throws on an id of the wrong shape", async () => {
    await expect(readTask(root, "../t-0123456789ab")).rejects.toThrow();
  });
});

// BT-5f/T-0200 (TSK-6, EPI-3, WIN): a move saves the task while a chat of that task may be reading it; on Windows
// the rename over the open file is refused until the reader closes it. Real files, real waits.
describe("T-0200: writeTask through a rename Windows refuses while the task file is open", () => {
  const moved = task(BASE.id, { status: "todo", updated: "2026-12-04T12:00:00.000Z" });
  const file = () => path.join(tasks, "t-0123456789ab.md");
  const failure = (code: string) => Object.assign(new Error(`${code}: rename refused`), { code });

  /** Task store deps whose rename fails with `code` the first `times` calls, then renames for real. */
  function failingRename(code: string, times: number) {
    let renames = 0;
    const fs = {
      ...nodeTaskStoreDeps.fs,
      rename: async (from: string, to: string) => {
        renames += 1;
        if (renames <= times) throw failure(code);
        return nodeTaskStoreDeps.fs.rename(from, to);
      },
    };
    return { deps: { ...nodeTaskStoreDeps, fs }, renames: () => renames };
  }

  beforeEach(async () => {
    expect(await writeTask(root, BASE)).toEqual({ ok: true });
  });

  it("writeTask saves the task when the rename fails once with EPERM, and tasks/ then holds only its file", async () => {
    const { deps, renames } = failingRename("EPERM", 1);
    expect([await writeTask(root, moved, deps), renames(), await readTask(root, BASE.id), await fsp.readdir(tasks)]).toEqual([
      { ok: true },
      2,
      { ok: true, task: moved },
      ["t-0123456789ab.md"],
    ]);
  });

  it("writeTask answers unwritable with EBUSY after six renames and at least 775 ms, leaving the task unchanged and no temporary file", async () => {
    const before = await fsp.readFile(file());
    const { deps, renames } = failingRename("EBUSY", 100);
    const started = performance.now();
    const answer = await writeTask(root, moved, deps);
    // A timer may fire a little early, so the bound allows 5 ms.
    const waited = performance.now() - started >= 770;
    expect([answer, renames(), waited, (await fsp.readFile(file())).equals(before), await fsp.readdir(tasks)]).toEqual([
      { ok: false, reason: "unwritable", code: "EBUSY" },
      6,
      true,
      true,
      ["t-0123456789ab.md"],
    ]);
  });

  it("writeTask answers unwritable with EIO after one rename, leaving the task unchanged and no temporary file", async () => {
    const before = await fsp.readFile(file());
    const { deps, renames } = failingRename("EIO", 100);
    expect([await writeTask(root, moved, deps), renames(), (await fsp.readFile(file())).equals(before), await fsp.readdir(tasks)]).toEqual([
      { ok: false, reason: "unwritable", code: "EIO" },
      1,
      true,
      ["t-0123456789ab.md"],
    ]);
  });
});

describe("TSK-5: listTasks", () => {
  // Expected order: due date first (B 12-05, A 12-09), then no due date by created (D 08:00, C 09:00, E 12:00).
  const A = task("t-00000000000a", { due: { date: "2026-12-09", wording: "Wednesday" }, created: "2026-12-04T10:00:00.000Z" });
  const B = task("t-00000000000b", { due: { date: "2026-12-05", wording: "Friday" }, created: "2026-12-04T11:00:00.000Z" });
  const C = task("t-00000000000c", { due: null, created: "2026-12-04T09:00:00.000Z" });
  const D = task("t-00000000000d", { due: null, created: "2026-12-04T08:00:00.000Z" });
  const E = task("t-00000000000e", { due: null, created: "2026-12-04T12:00:00.000Z", status: "rejected", rejectReason: "other", rejectNote: null });

  async function fixture(): Promise<number> {
    // Written in an order unlike the expected one, so the sort is what orders them.
    for (const t of [E, A, C, B, D]) await fsp.writeFile(path.join(tasks, `${t.id}.md`), serializeTask(t));
    await fsp.writeFile(path.join(tasks, "t-0000000000f1.md"), "---\nid: \"t-0000000000f1\"\n---\nbroken\n");
    await fsp.writeFile(path.join(tasks, "t-0000000000f2.md"), serializeTask(task("t-0000000000f3")));
    await fsp.writeFile(path.join(tasks, "notes.txt"), serializeTask(task("t-0000000000f4")));
    await fsp.writeFile(path.join(tasks, "T-0000000000F5.md"), serializeTask(task("t-0000000000f5")));
    await fsp.writeFile(path.join(tasks, ".DS_Store"), "x");
    await fsp.writeFile(path.join(tasks, "t-0000000000f6.md.tmp"), serializeTask(task("t-0000000000f6")));
    await fsp.mkdir(path.join(tasks, "t-0000000000f7.md"));
    await fsp.mkdir(path.join(tasks, "sub"));
    await fsp.writeFile(path.join(tasks, "sub", "t-0000000000f8.md"), serializeTask(task("t-0000000000f8")));
    await fsp.writeFile(path.join(outside, "hard.md"), serializeTask(task("t-0000000000f9")));
    await fsp.link(path.join(outside, "hard.md"), path.join(tasks, "t-0000000000f9.md"));
    // f1, f2, notes.txt, T-..F5, .DS_Store, the .tmp, the f7 folder, sub, the hard-linked f9.
    let others = 9;
    if (!POSIX_ONLY) {
      await fsp.writeFile(path.join(outside, "soft.md"), serializeTask(task("t-0000000000fa")));
      await fsp.symlink(path.join(outside, "soft.md"), path.join(tasks, "t-0000000000fa.md"));
      others += 1;
    }
    return others;
  }

  it("listTasks returns every valid task by due date then created, and counts every other entry without naming it", async () => {
    const others = await fixture();
    expect(await listTasks(root)).toEqual({ ok: true, tasks: [B, A, D, C, E], unparsed: others });
  });

  it("listTasks leaves every entry of tasks/ byte-identical, the unparsable ones included", async () => {
    await fixture();
    const before = await snapshot(tmp);
    await listTasks(root);
    expect(await snapshot(tmp)).toEqual(before);
  });

  it("listTasks returns an answer the list contract accepts", async () => {
    await fixture();
    expect(tasksListRpc.output.safeParse(await listTasks(root)).success).toBe(true);
  });

  // T-0087 red-team B1: opening a named pipe with no writer waits forever, and four such waits use up
  // Node's file threads for the whole daemon (measured with mkfifo before the fix). The source scan
  // forbids starting a process, even in a test, so these arms pin the two halves of the fix without a
  // pipe: an entry that is not a plain file is never opened, and every open asks not to block.
  const recordingOpen = () => {
    const calls: Array<{ file: string; flags: number }> = [];
    const open = (file: string, flags: number) => {
      calls.push({ file, flags });
      return fsp.open(file, flags);
    };
    return { calls, deps: { ...nodeTaskStoreDeps, open } };
  };

  it("readTask never opens an entry with a task file name that is not a plain file", async () => {
    await fsp.mkdir(path.join(tasks, "t-0123456789ab.md"));
    const { calls, deps } = recordingOpen();
    expect([await readTask(root, BASE.id, deps), calls]).toEqual([{ ok: false, reason: "not-a-plain-file" }, []]);
  });

  it("readTask opens a task file read-only, without following a link and without waiting, where the system offers each", async () => {
    await writeTask(root, BASE);
    const { calls, deps } = recordingOpen();
    await readTask(root, BASE.id, deps);
    const wanted = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    expect(calls.map((call) => call.flags)).toEqual([wanted]);
  });

  it.skipIf(POSIX_ONLY)("readTask refuses a task file swapped for a folder between its check and its open (POSIX only)", async () => {
    await writeTask(root, BASE);
    const swapThenOpen = async (file: string, flags: number) => {
      await fsp.rm(file);
      await fsp.mkdir(file);
      return fsp.open(file, flags);
    };
    expect(await readTask(root, BASE.id, { ...nodeTaskStoreDeps, open: swapThenOpen })).toEqual({ ok: false, reason: "not-a-plain-file" });
  });

  it("listTasks returns an empty list for an empty tasks/ folder", async () => {
    expect(await listTasks(root)).toEqual({ ok: true, tasks: [], unparsed: 0 });
  });

  it("listTasks refuses with not-found when tasks/ is missing", async () => {
    await fsp.rm(tasks, { recursive: true });
    expect(await listTasks(root)).toEqual({ ok: false, reason: "not-found" });
  });

  it.skipIf(POSIX_ONLY)("listTasks refuses a tasks/ folder that is a link out of the Zaki folder (POSIX only)", async () => {
    await fsp.writeFile(path.join(outside, "t-0123456789ab.md"), serializeTask(BASE));
    await fsp.rm(tasks, { recursive: true });
    await fsp.symlink(outside, tasks);
    expect(await listTasks(root)).toEqual({ ok: false, reason: "outside-zaki-folder" });
  });
});

function settingsHandle(values: unknown) {
  const server = createFakeServer();
  const handle = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, values);
  return { server, handle };
}

describe("TSK-5: the tasks.list handler", () => {
  const resolvingTo = (folder: string) => (): FolderResolution => ({ ok: true, folder });

  it("the list handler lists the tasks of the folder it resolves", async () => {
    await writeTask(root, BASE);
    const handler = createListTasksHandler({ settings: settingsHandle({}).handle, resolveFolder: resolvingTo(root) });
    expect(await handler({})).toEqual({ ok: true, tasks: [BASE], unparsed: 0 });
  });

  it("the list handler refuses an input that fails its schema", async () => {
    const handler = createListTasksHandler({ settings: settingsHandle({}).handle, resolveFolder: resolvingTo(root) });
    await expect(handler({ extra: 1 })).rejects.toMatchObject({ name: "ZodError" });
  });

  it("the list handler refuses as settings-invalid with no message when the settings are invalid", async () => {
    const { server, handle } = settingsHandle({});
    server.setSettingsInvalid(ZAKI_SETTINGS_ID, "sentinel-broken");
    const handler = createListTasksHandler({ settings: handle, resolveFolder: resolvingTo(root) });
    expect(await handler({})).toEqual({ ok: false, reason: "settings-invalid" });
  });

  it("the list handler refuses as settings-invalid with no message when the folder cannot be resolved", async () => {
    const handler = createListTasksHandler({ settings: settingsHandle({}).handle, resolveFolder: () => ({ ok: false, message: `The folder ${root} sentinel` }) });
    expect(await handler({})).toEqual({ ok: false, reason: "settings-invalid" });
  });
});
