// BT-5c/T-0147 (UI-21): runs.today lists the reads and brain updates that started on his local date, newest first,
// from the records alone, and writes nothing. Real temporary Zaki folders; synthetic records only, each parsed by
// its production schema before it is written, so no fixture holds a shape the stores cannot write.
import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compileRecordSchema } from "../shared/compile-rpc";
import { newRunId, runRecordSchema } from "../shared/gather";
import { nodeStoreFs, type StoreFs } from "./runs-store";
import { readRunsToday } from "./runs-today";

// While `guard.on`, every node:fs/promises call that can change a file throws and is recorded, and so does an open
// with any flag beyond read-only. The runs store and the compile ledger reach the disk only through this module.
const guard = vi.hoisted(() => ({ on: false, writes: [] as string[] }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const { constants } = await import("node:fs");
  const WRITE_FLAGS = constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC | constants.O_APPEND;
  const changing = ["writeFile", "appendFile", "mkdir", "rename", "unlink", "rm", "rmdir", "copyFile", "cp", "truncate", "utimes", "lutimes", "chmod", "lchmod", "chown", "lchown", "symlink", "link", "mkdtemp"] as const;
  const wrapped: Record<string, unknown> = {};
  for (const name of changing) {
    const original = (actual as unknown as Record<string, (...args: unknown[]) => unknown>)[name];
    if (typeof original !== "function") continue;
    wrapped[name] = (...args: unknown[]) => {
      if (guard.on) {
        guard.writes.push(name + " " + String(args[0]));
        return Promise.reject(new Error("a write during a read: " + name));
      }
      return original(...args);
    };
  }
  wrapped.open = (file: unknown, flags?: unknown, ...rest: unknown[]) => {
    const readOnly = flags === undefined || flags === "r" || (typeof flags === "number" && (flags & WRITE_FLAGS) === 0);
    if (guard.on && !readOnly) {
      guard.writes.push("open " + String(flags) + " " + String(file));
      return Promise.reject(new Error("an open for writing during a read"));
    }
    return (actual.open as (...args: unknown[]) => unknown)(file, flags, ...rest);
  };
  return { ...actual, ...wrapped, default: { ...actual, ...wrapped } };
});

const posixIt = it.skipIf(process.platform === "win32");

let root: string;
let zaki: string;
let runs: string;

beforeEach(async () => {
  guard.on = false;
  guard.writes = [];
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0147-runs-today-"));
  zaki = path.join(root, "Zaki");
  runs = path.join(zaki, "state", "runs");
  await mkdir(runs, { recursive: true });
});
afterEach(async () => {
  guard.on = false;
  await rm(root, { recursive: true, force: true });
});

let serial = 0;
/** A run id for this start time, unique within the test. */
function idAt(startedAt: string): string {
  serial += 1;
  return newRunId(new Date(startedAt), Uint8Array.of(0, 0, (serial >> 8) & 255, serial & 255));
}

type ReadEnd = { status: "running" } | { status: "succeeded"; items: number } | { status: "failed" | "timed_out"; reason: string };
async function putRead(source: string, startedAt: string, end: ReadEnd): Promise<void> {
  const runId = idAt(startedAt);
  const record = runRecordSchema.parse({
    runId,
    source,
    status: end.status,
    failureReason: end.status === "failed" || end.status === "timed_out" ? end.reason : null,
    startedAt,
    endedAt: end.status === "running" ? null : new Date(Date.parse(startedAt) + 60_000).toISOString(),
    notesValid: end.status === "succeeded" ? end.items : 0,
    notesInvalid: 0,
    model: "claude/haiku",
    usage: null,
  });
  await writeFile(path.join(runs, runId + ".json"), JSON.stringify(record, null, 2) + "\n");
}

type UpdateEnd = { status: "running" } | { status: "succeeded"; pages: string[] } | { status: "failed" | "timed_out"; reason: string };
async function putUpdate(startedAt: string, end: UpdateEnd): Promise<void> {
  const runId = idAt(startedAt);
  const record = compileRecordSchema.parse({
    job: "compile",
    runId,
    status: end.status,
    failureReason: end.status === "failed" || end.status === "timed_out" ? end.reason : null,
    startedAt,
    endedAt: end.status === "running" ? null : new Date(Date.parse(startedAt) + 60_000).toISOString(),
    model: "claude/sonnet",
    usage: null,
    gatherRuns: [],
    pagesWritten: end.status === "succeeded" ? end.pages : [],
    pagesInvalid: [],
  });
  await writeFile(path.join(runs, runId + ".json"), JSON.stringify(record, null, 2) + "\n");
}

/** 15:00 UTC on 7 Dec 2026 is 10:00 on his clock at UTC-5, so his today is 05:00 UTC on the 7th to 05:00 UTC on the 8th. */
const NOW = new Date("2026-12-07T15:00:00.000Z");
const UTC_MINUS_5 = -300;

const read = (fs: StoreFs = nodeStoreFs, offsetMinutes = UTC_MINUS_5) => readRunsToday({ zakiFolder: zaki, now: NOW, offsetMinutes, fs });

/** Every file under the folder, by relative path, with the sha256 of its bytes. */
async function snapshot(folder: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    out[path.relative(folder, file)] = createHash("sha256").update(await readFile(file)).digest("hex");
  }
  return out;
}

describe("runs.today reads today's records (UI-21)", () => {
  it("readRunsToday returns only the records that started on his local date at UTC-5, newest first, when records straddle both of his midnights", async () => {
    await putUpdate("2026-12-06T20:00:00.000Z", { status: "succeeded", pages: ["wiki/person/old.md"] }); // 15:00 yesterday
    await putRead("gmail", "2026-12-07T04:59:00.000Z", { status: "succeeded", items: 7 }); // 23:59 yesterday
    await putRead("gmail", "2026-12-07T05:00:00.000Z", { status: "succeeded", items: 3 }); // 00:00 today
    await putUpdate("2026-12-07T12:30:00.000Z", { status: "succeeded", pages: ["wiki/person/nell.md", "wiki/company/pexample.md"] });
    await putRead("notion", "2026-12-07T14:00:00.000Z", { status: "failed", reason: "the connector refused" });
    await putRead("gmail", "2026-12-08T05:00:00.000Z", { status: "succeeded", items: 9 }); // 00:00 tomorrow
    const today = {
      ok: true,
      entries: [
        { kind: "read", source: "notion", status: "failed", startedAt: "2026-12-07T14:00:00.000Z", items: 0 },
        { kind: "update", status: "succeeded", startedAt: "2026-12-07T12:30:00.000Z", pages: 2 },
        { kind: "read", source: "gmail", status: "succeeded", startedAt: "2026-12-07T05:00:00.000Z", items: 3 },
      ],
      unreadable: 0,
    };
    // 03:00 UTC on the 8th is still 22:00 on the 7th on his clock: his date, not the UTC date, decides.
    const late = await readRunsToday({ zakiFolder: zaki, now: new Date("2026-12-08T03:00:00.000Z"), offsetMinutes: UTC_MINUS_5, fs: nodeStoreFs });
    expect([await read(), late]).toEqual([today, today]);
  });

  it("readRunsToday gives each entry its own record's kind, status and count, with no run id, reason or path, and counts files that are not a record", async () => {
    await putRead("gmail", "2026-12-07T09:00:00.000Z", { status: "succeeded", items: 23 });
    await putRead("notion", "2026-12-07T10:00:00.000Z", { status: "failed", reason: "C:\\Users\\Jo\\Zaki\\sources\\notion\\x.md could not be read" });
    await putUpdate("2026-12-07T11:00:00.000Z", { status: "timed_out", reason: "the session took too long" });
    await putUpdate("2026-12-07T12:00:00.000Z", { status: "succeeded", pages: ["wiki/person/a.md", "wiki/person/b.md", "wiki/topic/c.md"] });
    await putRead("calendar", "2026-12-07T14:30:00.000Z", { status: "running" });
    await writeFile(path.join(runs, "notes.txt"), "not a record\n");
    await writeFile(path.join(runs, "20261207T130000Z-0badc0de.json"), "{");
    expect(await read()).toEqual({
      ok: true,
      entries: [
        { kind: "read", source: "calendar", status: "running", startedAt: "2026-12-07T14:30:00.000Z", items: 0 },
        { kind: "update", status: "succeeded", startedAt: "2026-12-07T12:00:00.000Z", pages: 3 },
        { kind: "update", status: "timed_out", startedAt: "2026-12-07T11:00:00.000Z", pages: 0 },
        { kind: "read", source: "notion", status: "failed", startedAt: "2026-12-07T10:00:00.000Z", items: 0 },
        { kind: "read", source: "gmail", status: "succeeded", startedAt: "2026-12-07T09:00:00.000Z", items: 23 },
      ],
      unreadable: 2,
    });
  });

  it("readRunsToday changes no byte in the Zaki folder and asks the disk for no write when a read and an update are still marked running", async () => {
    await putRead("gmail", "2026-12-07T09:00:00.000Z", { status: "running" });
    await putUpdate("2026-12-07T10:00:00.000Z", { status: "running" });
    await putRead("notion", "2026-12-07T08:00:00.000Z", { status: "succeeded", items: 2 });
    await writeFile(path.join(zaki, "log.md"), "- 20261207T080000Z-00000001 notion succeeded\n");
    await writeFile(path.join(runs, "20261207T070000Z-0badc0de.json.tmp"), "{}");
    const before = await snapshot(zaki);
    const calls: string[] = [];
    const recording: StoreFs = {
      ...nodeStoreFs,
      mkdir: async (dir, options) => {
        calls.push("mkdir " + dir);
        return nodeStoreFs.mkdir(dir, options);
      },
      writeFile: async (file, data) => {
        calls.push("writeFile " + file);
        return nodeStoreFs.writeFile(file, data);
      },
      unlink: async (file) => {
        calls.push("unlink " + file);
        return nodeStoreFs.unlink(file);
      },
      rename: async (from, to) => {
        calls.push("rename " + from);
        return nodeStoreFs.rename(from, to);
      },
      appendFile: async (file, data) => {
        calls.push("appendFile " + file);
        return nodeStoreFs.appendFile(file, data);
      },
    };
    guard.on = true;
    const answer = await read(recording);
    guard.on = false;
    expect({ ok: answer.ok, writes: guard.writes, calls, after: await snapshot(zaki) }).toEqual({ ok: true, writes: [], calls: [], after: before });
  });

  it("the write guard refuses and records a write and an open for appending while it is on (a control for the test above)", async () => {
    const { writeFile: guardedWrite, open: guardedOpen } = await import("node:fs/promises");
    guard.on = true;
    await expect(guardedWrite(path.join(root, "x.txt"), "x")).rejects.toThrow("a write during a read");
    await expect(guardedOpen(path.join(root, "y.txt"), fsConstants.O_WRONLY | fsConstants.O_CREAT)).rejects.toThrow("an open for writing");
    await expect(nodeStoreFs.appendFile(path.join(root, "z.txt"), "z")).rejects.toThrow("a write during a read");
    guard.on = false;
    expect(guard.writes.map((line) => line.split(" ")[0])).toEqual(["writeFile", "open", "appendFile"]);
  });

  posixIt("readRunsToday answers unreadable, with no path, when state/ resolves outside the Zaki folder (POSIX-only: a symbolic link)", async () => {
    await rm(path.join(zaki, "state"), { recursive: true });
    const outside = path.join(root, "elsewhere");
    await mkdir(path.join(outside, "runs"), { recursive: true });
    await symlink(outside, path.join(zaki, "state"));
    await putRead("gmail", "2026-12-07T09:00:00.000Z", { status: "succeeded", items: 1 });
    expect(await read()).toEqual({ ok: false, reason: "unreadable" });
  });
});
