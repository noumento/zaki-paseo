// BT-2/T-0076: the compile result file the session writes last, and the folder the plugin makes for
// it (CMP-2, AGT-4). Real temporary folders with synthetic content only. Each expected reason is
// typed out here, never built from the module, so a changed reason fails a test.
import { chmod, link, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compileResultFolder, compileResultPath, endingFromResult, makeResultFolder, MAX_RESULT_BYTES } from "./result";

const RUN_ID = "20261202T100000Z-00000001";
const OTHER_RUN_ID = "20261202T100000Z-00000002";
const SENTINEL = "ZAKI-RESULT-SENTINEL-7d1f";
const VALID = JSON.stringify({ status: "finished", run_id: RUN_ID });

/** Links and file modes behave differently on Windows; these arms run on macOS and Linux only. */
const posixIt = it.skipIf(process.platform === "win32");

const failed = (reason: string) => ({ status: "failed", reason });
const SUCCEEDED = { status: "succeeded", reason: null };

let root: string;
let zaki: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0076-result-"));
  zaki = path.join(root, "Zaki");
  await mkdir(zaki);
});
afterEach(async () => {
  await chmod(root, 0o700).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
});

const folder = () => path.join(zaki, "compile-runs", RUN_ID);
const file = () => path.join(folder(), "result.json");

async function writeResult(text: string): Promise<void> {
  await mkdir(folder(), { recursive: true });
  await writeFile(file(), text);
}

describe("the result file's place (CMP-2)", () => {
  it("compileResultFolder is compile-runs/{run id} inside the Zaki folder", () => {
    expect(compileResultFolder(zaki, RUN_ID)).toBe(path.join(zaki, "compile-runs", RUN_ID));
  });

  it("compileResultPath is result.json inside that folder", () => {
    expect(compileResultPath(zaki, RUN_ID)).toBe(path.join(zaki, "compile-runs", RUN_ID, "result.json"));
  });
});

describe("makeResultFolder makes a new, plain folder for one compile (CMP-2)", () => {
  it("makeResultFolder makes compile-runs/{run id} as a plain folder when neither exists", async () => {
    expect(await makeResultFolder(zaki, RUN_ID)).toBeNull();
    expect((await stat(folder())).isDirectory()).toBe(true);
  });

  it("makeResultFolder keeps an earlier compile's folder and makes this one beside it", async () => {
    await mkdir(path.join(zaki, "compile-runs", OTHER_RUN_ID), { recursive: true });
    expect(await makeResultFolder(zaki, RUN_ID)).toBeNull();
    expect((await readdir(path.join(zaki, "compile-runs"))).sort()).toEqual([RUN_ID, OTHER_RUN_ID]);
  });

  it("makeResultFolder refuses when this compile's folder already exists, so no old file is ever read", async () => {
    await writeResult(VALID);
    expect(await makeResultFolder(zaki, RUN_ID)).toBe("the compile's result folder already exists");
  });

  it("makeResultFolder refuses a run id that is not a run id and makes nothing", async () => {
    expect(await makeResultFolder(zaki, "../escape")).toBe("the compile's run id is not valid");
    expect(await readdir(zaki)).toEqual([]);
  });

  posixIt("makeResultFolder refuses a compile-runs that is a link out of the folder and makes nothing there", async () => {
    const outside = path.join(root, "outside");
    await mkdir(outside);
    await symlink(outside, path.join(zaki, "compile-runs"));
    expect(await makeResultFolder(zaki, RUN_ID)).toBe("the compile's result folder is not a plain folder inside the Zaki folder");
    expect(await readdir(outside)).toEqual([]);
  });

  posixIt("makeResultFolder refuses a compile-runs that is a link to another folder inside the Zaki folder", async () => {
    await mkdir(path.join(zaki, "wiki", "person"), { recursive: true });
    await symlink(path.join(zaki, "wiki", "person"), path.join(zaki, "compile-runs"));
    expect(await makeResultFolder(zaki, RUN_ID)).toBe("the compile's result folder is not a plain folder inside the Zaki folder");
    expect(await readdir(path.join(zaki, "wiki", "person"))).toEqual([]);
  });

  it("makeResultFolder refuses naming only the system code when compile-runs is a file", async () => {
    await writeFile(path.join(zaki, "compile-runs"), SENTINEL);
    const reason = await makeResultFolder(zaki, RUN_ID);
    expect(reason).toMatch(/^the compile's result folder could not be made \((ENOTDIR|ENOENT|EEXIST)\)$/);
  });
});

describe("endingFromResult reads the result file strictly (CMP-2, AGT-4)", () => {
  it("endingFromResult succeeds when the file holds finished and this compile's run id", async () => {
    await writeResult(VALID);
    expect(await endingFromResult(zaki, RUN_ID)).toEqual(SUCCEEDED);
  });

  it("endingFromResult succeeds with a trailing line break and spaces around the values", async () => {
    await writeResult(`{ "status": "finished", "run_id": "${RUN_ID}" }\r\n`);
    expect(await endingFromResult(zaki, RUN_ID)).toEqual(SUCCEEDED);
  });

  it("endingFromResult fails when the session wrote no result file", async () => {
    await mkdir(folder(), { recursive: true });
    expect(await endingFromResult(zaki, RUN_ID)).toEqual(failed("the session wrote no result file, so the compile did not finish"));
  });

  it("endingFromResult fails when the result folder is gone too", async () => {
    expect(await endingFromResult(zaki, RUN_ID)).toEqual(failed("the session wrote no result file, so the compile did not finish"));
  });

  it("endingFromResult fails when the file names another compile's run id, checked against the plugin's id", async () => {
    await writeResult(JSON.stringify({ status: "finished", run_id: OTHER_RUN_ID }));
    expect(await endingFromResult(zaki, RUN_ID)).toEqual(failed("the result file names another compile"));
  });

  it("endingFromResult reads only this compile's folder, never another compile's valid file", async () => {
    await mkdir(path.join(zaki, "compile-runs", OTHER_RUN_ID), { recursive: true });
    await writeFile(path.join(zaki, "compile-runs", OTHER_RUN_ID, "result.json"), JSON.stringify({ status: "finished", run_id: OTHER_RUN_ID }));
    expect(await endingFromResult(zaki, RUN_ID)).toEqual(failed("the session wrote no result file, so the compile did not finish"));
  });

  it.each([
    ["is not JSON", `finished ${SENTINEL}`, "the result file is not valid JSON"],
    ["is empty", "", "the result file is not valid JSON"],
    ["starts with a byte-order mark", "﻿" + VALID, "the result file is not valid JSON"],
    ["carries an extra key", JSON.stringify({ status: "finished", run_id: RUN_ID, message: SENTINEL }), "the result file does not match the expected format"],
    ["carries another status", JSON.stringify({ status: SENTINEL, run_id: RUN_ID }), "the result file does not match the expected format"],
    ["carries a run id that is not a run id", JSON.stringify({ status: "finished", run_id: SENTINEL }), "the result file does not match the expected format"],
    ["is a list", JSON.stringify([{ status: "finished", run_id: RUN_ID }]), "the result file does not match the expected format"],
  ])("endingFromResult fails, without the file's text in the reason, when the file %s", async (_name, text, reason) => {
    await writeResult(text);
    expect(await endingFromResult(zaki, RUN_ID)).toEqual(failed(reason));
  });

  it("endingFromResult reads a valid file of exactly the size limit", async () => {
    await writeResult(VALID + " ".repeat(MAX_RESULT_BYTES - VALID.length));
    expect([MAX_RESULT_BYTES, await endingFromResult(zaki, RUN_ID)]).toEqual([256 * 1024, SUCCEEDED]);
  });

  it("endingFromResult fails a valid file one byte over the size limit", async () => {
    await writeResult(VALID + " ".repeat(MAX_RESULT_BYTES - VALID.length + 1));
    expect(await endingFromResult(zaki, RUN_ID)).toEqual(failed("the result file is too large to read"));
  });

  // BT-3/T-0088 (TSK-2, AGT-4 T-0076 note): the tasks list rides on the ending, unparsed; it never
  // decides the verdict, which rests on the status and the run id alone.
  it("endingFromResult carries the tasks value of a valid file, unchanged", async () => {
    const tasks = [{ title: SENTINEL }, "anything"];
    await writeResult(JSON.stringify({ status: "finished", run_id: RUN_ID, tasks }));
    expect(await endingFromResult(zaki, RUN_ID)).toStrictEqual({ status: "succeeded", reason: null, tasks });
  });

  it("endingFromResult succeeds with a tasks value that is no list at all", async () => {
    await writeResult(JSON.stringify({ status: "finished", run_id: RUN_ID, tasks: SENTINEL }));
    expect(await endingFromResult(zaki, RUN_ID)).toStrictEqual({ status: "succeeded", reason: null, tasks: SENTINEL });
  });

  it("endingFromResult carries no tasks key when the file has none", async () => {
    await writeResult(VALID);
    expect(await endingFromResult(zaki, RUN_ID)).toStrictEqual({ status: "succeeded", reason: null });
  });

  it("endingFromResult never succeeds on a tasks list when the run id names another compile", async () => {
    await writeResult(JSON.stringify({ status: "finished", run_id: OTHER_RUN_ID, tasks: [] }));
    expect(await endingFromResult(zaki, RUN_ID)).toStrictEqual(failed("the result file names another compile"));
  });

  it("endingFromResult reads a file of 30 drafts, larger than the old 4 KiB limit", async () => {
    const draft = { title: "t".repeat(120), sources: [{ note: "sources/gmail/20261201T080000Z-0000000a/msg-1.md", link: "https://x.test/1", quote: "q".repeat(300) }], brief: "b".repeat(600), next_step: "n".repeat(1000) };
    const text = JSON.stringify({ status: "finished", run_id: RUN_ID, tasks: Array.from({ length: 30 }, () => draft) });
    await writeResult(text);
    const ending = await endingFromResult(zaki, RUN_ID);
    expect([text.length > 4096, ending.status]).toEqual([true, "succeeded"]);
  });

  it("endingFromResult fails when result.json is a folder", async () => {
    await mkdir(file(), { recursive: true });
    expect(await endingFromResult(zaki, RUN_ID)).toEqual(failed("the result file is not a plain file"));
  });

  posixIt("endingFromResult fails when result.json is a link to a valid file", async () => {
    const elsewhere = path.join(root, "elsewhere.json");
    await writeFile(elsewhere, VALID);
    await mkdir(folder(), { recursive: true });
    await symlink(elsewhere, file());
    expect(await endingFromResult(zaki, RUN_ID)).toEqual(failed("the result file is not a plain file"));
  });

  it("endingFromResult fails when result.json is a valid file with a second name", async () => {
    const elsewhere = path.join(root, "elsewhere.json");
    await writeFile(elsewhere, VALID);
    await mkdir(folder(), { recursive: true });
    await link(elsewhere, file());
    expect(await endingFromResult(zaki, RUN_ID)).toEqual(failed("the result file is not a plain file"));
  });

  posixIt("endingFromResult fails naming only the system code when the file cannot be read", async () => {
    await writeResult(VALID);
    await chmod(file(), 0o000);
    const ending = await endingFromResult(zaki, RUN_ID);
    await chmod(file(), 0o600);
    expect(ending).toEqual(failed("the result file could not be read (EACCES)"));
  });
});
