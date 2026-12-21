// BT-6c/T-0300 (MTG-3, MTG-5): one brief file per meeting in the Zaki folder, the last good one kept over a failure.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Brief, briefRecordSchema, eventFingerprint, meetingRefOf } from "../../shared/calendar";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { MEETING } from "./meeting.fixture";
import { briefFileStem, readStoredBrief, recordFailure, writeBrief } from "./store";

const posixIt = it.skipIf(process.platform === "win32");
const FIRST = "2026-12-21T08:00:00.000Z";
const SECOND = "2026-12-21T11:00:00.000Z";
const FAILED = "2026-12-21T14:00:00.000Z";
const REF = meetingRefOf(MEETING);
const BRIEF: Brief = {
  expected: "- Bring the numbers (email from Ana Cole, 18 Dec)",
  about: "The Q4 budget.\n\n\\## not a heading",
  whosComing: "- [Ana Cole](<wiki/person/ana-cole.md>), finance",
  links: [
    { label: "Plan [v2]: draft", target: "https://docs.example.test/plan?a=1&b=(2)" },
    { label: "Notes", target: "projects/general/pages/My plan (v2).md" },
  ],
};
const TASKS = [{ title: "Bring the numbers", brief: "Ana asked.", nextStep: "Collect them.\nThen send." }];
const RECORD = { schema: 1, meeting: REF, preparedAt: FIRST, fingerprint: eventFingerprint(MEETING), failedAt: null };
const NONE = { record: null, brief: null, tasks: [] };

let root: string;
let zaki: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0300-store-"));
  zaki = path.join(root, "Zaki");
  await mkdir(zaki);
});
afterEach(() => rm(root, { recursive: true, force: true }));

const folder = () => path.join(zaki, "state", "briefs");
const files = () => (existsSync(folder()) ? readdirSync(folder()).sort() : []);
const briefFile = () => path.join(folder(), briefFileStem(REF) + ".md");
const keep = (preparedAt: string, over: Partial<Brief> = {}, fs?: StoreFs) => writeBrief(zaki, { event: MEETING, preparedAt, brief: { ...BRIEF, ...over }, tasks: TASKS }, fs);

describe("the file's name comes from a hash of the meeting's key (ticket ruling)", () => {
  it("is 32 lower-case hexadecimal characters, and differs for each part of the key", () => {
    const stems = [REF, { ...REF, event: "aamkad=_evt-1" }, { ...REF, connector: "gmail" }, { ...REF, occurrence: "2026-12-22" }].map(briefFileStem);
    expect([stems.every((stem) => /^[0-9a-f]{32}$/.test(stem)), new Set(stems).size]).toEqual([true, 4]);
  });
  it("two ids that differ only by letter case keep two briefs, on a disk that ignores case too", async () => {
    const lower = { ...MEETING, id: MEETING.id.toLowerCase() };
    await keep(FIRST);
    await writeBrief(zaki, { event: lower, preparedAt: SECOND, brief: { ...BRIEF, about: "Other." }, tasks: [] });
    const read = [await readStoredBrief(zaki, REF), await readStoredBrief(zaki, meetingRefOf(lower))];
    expect([new Set(files().map((name) => name.toLowerCase())).size, read.map((one) => one.brief?.about)]).toEqual([2, [BRIEF.about, "Other."]]);
  });
  it("an id made of path parts never leaves state/briefs", async () => {
    const hostile = { ...MEETING, id: "../../../evil" };
    await writeBrief(zaki, { event: hostile, preparedAt: FIRST, brief: BRIEF, tasks: [] });
    expect([readdirSync(root), files().length]).toEqual([["Zaki"], 1]);
  });
});

describe("a brief written and read back (MTG-3)", () => {
  it("gives back the brief, the drafts, the time and the event's fingerprint", async () => {
    await keep(FIRST);
    const read = await readStoredBrief(zaki, REF);
    expect([read, briefRecordSchema.safeParse(read.record).success]).toEqual([{ record: RECORD, brief: BRIEF, tasks: TASKS }, true]);
  });
  it("is plain markdown a person can read, with the four parts in order, what is expected first", async () => {
    await keep(FIRST);
    const text = readFileSync(briefFile(), "utf8");
    expect(text.slice(text.indexOf("\n---\n") + 5)).toBe(
      [
        "",
        "## What's expected of you",
        "",
        BRIEF.expected,
        "",
        "## What it's about",
        "",
        BRIEF.about,
        "",
        "## Who's coming",
        "",
        BRIEF.whosComing,
        "",
        "## Useful links",
        "",
        "- [Plan \\[v2\\]: draft](<https://docs.example.test/plan?a=1&b=(2)>)",
        "- [Notes](<projects/general/pages/My plan (v2).md>)",
        "",
      ].join("\n"),
    );
  });
  it("a brief with no link and no draft reads back as one", async () => {
    await writeBrief(zaki, { event: MEETING, preparedAt: FIRST, brief: { ...BRIEF, links: [] }, tasks: [] });
    const read = await readStoredBrief(zaki, REF);
    expect([read.brief?.links, read.tasks]).toEqual([[], []]);
  });
  it("a hostile title cannot end the file's header early", async () => {
    await writeBrief(zaki, { event: { ...MEETING, title: "x --- prepared_at: 2030-01-01T00:00:00.000Z" }, preparedAt: FIRST, brief: BRIEF, tasks: [] });
    expect((await readStoredBrief(zaki, REF)).record?.preparedAt).toBe(FIRST);
  });
  it("a file saved with CRLF line ends still reads", async () => {
    await keep(FIRST);
    await writeFile(briefFile(), readFileSync(briefFile(), "utf8").replace(/\n/g, "\r\n"));
    expect((await readStoredBrief(zaki, REF)).brief).toEqual(BRIEF);
  });
  it("a later success replaces the brief in the one file", async () => {
    await keep(FIRST);
    await keep(SECOND, { about: "New." });
    const read = await readStoredBrief(zaki, REF);
    expect([read.record?.preparedAt, read.brief?.about, files().length]).toEqual([SECOND, "New.", 1]);
  });
});

describe("a failed prep keeps the last good brief (MTG-3, MTG-5)", () => {
  it("records the failure, leaves the brief's file byte for byte, and keeps its time and fingerprint", async () => {
    await keep(FIRST);
    const before = readFileSync(briefFile());
    await recordFailure(zaki, REF, FAILED);
    expect([await readStoredBrief(zaki, REF), readFileSync(briefFile()).equals(before)]).toEqual([{ record: { ...RECORD, failedAt: FAILED }, brief: BRIEF, tasks: TASKS }, true]);
  });
  it("a failure before any brief is recorded with no brief", async () => {
    await recordFailure(zaki, REF, FAILED);
    expect(await readStoredBrief(zaki, REF)).toEqual({ ...NONE, record: { schema: 1, meeting: REF, preparedAt: null, fingerprint: null, failedAt: FAILED } });
  });
  it.each([["after a brief", true], ["before any brief", false]])("the next success clears a failure recorded %s", async (_, first) => {
    if (first) await keep(FIRST);
    await recordFailure(zaki, REF, FAILED);
    await keep(SECOND);
    expect((await readStoredBrief(zaki, REF)).record).toEqual({ ...RECORD, preparedAt: SECOND });
  });
  it("a failure after a cleared one is recorded against the newer brief", async () => {
    await keep(FIRST);
    await recordFailure(zaki, REF, FAILED);
    await keep(SECOND);
    await recordFailure(zaki, REF, "2026-12-21T17:00:00.000Z");
    expect((await readStoredBrief(zaki, REF)).record).toEqual({ ...RECORD, preparedAt: SECOND, failedAt: "2026-12-21T17:00:00.000Z" });
  });
});

describe("a brief that cannot be trusted reads as none (rulings R2)", () => {
  it("reads as none when nothing was ever written", async () => {
    expect(await readStoredBrief(zaki, REF)).toEqual(NONE);
  });
  it.each([
    ["a heading added", (text: string) => text.replace("The Q4 budget.", "# The Q4 budget.")],
    ["an image added", (text: string) => text.replace("The Q4 budget.", "![x](https://evil.example.test/p.png)")],
    ["a javascript: link in the list", (text: string) => text.replace("https://docs.example.test/plan", "javascript:alert(1)")],
    ["a changed fingerprint shape", (text: string) => text.replace("fingerprint: v1-", "fingerprint: v2-")],
    ["another meeting's key", (text: string) => text.replace(MEETING.id, "AAMkAD=_evt-2")],
    ["a draft of another shape", (text: string) => text.replace('"nextStep"', '"other"')],
    ["a part missing", (text: string) => text.replace("## Who's coming", "Who's coming")],
  ])("reads as none with %s", async (_, change) => {
    await keep(FIRST);
    const text = readFileSync(briefFile(), "utf8");
    await writeFile(briefFile(), change(text));
    expect([change(text) === text, await readStoredBrief(zaki, REF)]).toEqual([false, NONE]);
  });
  it("reads as none when the file has a second name", async () => {
    await keep(FIRST);
    await link(briefFile(), path.join(root, "second.md"));
    expect(await readStoredBrief(zaki, REF)).toEqual(NONE);
  });
  it("a deleted brief reads as none, whatever the failure record says of it", async () => {
    await keep(FIRST);
    await recordFailure(zaki, REF, FAILED);
    await rm(briefFile());
    expect(await readStoredBrief(zaki, REF)).toEqual({ ...NONE, record: { ...RECORD, preparedAt: null, fingerprint: null, failedAt: FAILED } });
  });
  it("a failure record that names another meeting is ignored", async () => {
    await recordFailure(zaki, REF, FAILED);
    const file = path.join(folder(), briefFileStem(REF) + ".json");
    await writeFile(file, readFileSync(file, "utf8").replace(MEETING.id, "AAMkAD=_evt-2"));
    expect(await readStoredBrief(zaki, REF)).toEqual(NONE);
  });
  it("reads at most 256 KiB, and a file that is longer reads as none", async () => {
    await keep(FIRST);
    const asked: number[] = [];
    // The same good bytes, followed by a surplus only the size check can see.
    const longer: StoreFs = {
      ...nodeStoreFs,
      readFileNoFollow: async (file, max) => {
        asked.push(max);
        const read = await nodeStoreFs.readFileNoFollow(file, max);
        return { ...read, bytes: Object.assign(Buffer.alloc(max + 1), { toString: () => read.bytes.toString("utf8") }) };
      },
    };
    expect([await readStoredBrief(zaki, REF, longer), asked]).toEqual([NONE, [256 * 1024]]);
  });
  it("a damaged failure record is ignored and the brief stands", async () => {
    await keep(FIRST);
    await recordFailure(zaki, REF, FAILED);
    await writeFile(path.join(folder(), briefFileStem(REF) + ".json"), "{");
    expect(await readStoredBrief(zaki, REF)).toEqual({ record: RECORD, brief: BRIEF, tasks: TASKS });
  });
});

describe("a write that fails part way (critical path 2)", () => {
  const fault = (code: string) => Object.assign(new Error("STUBBED " + code), { code });
  it.each(["mkdir", "realpath", "writeFile", "rename"] as const)("keeps the last good brief whole when %s fails, and the next write lands", async (step) => {
    await keep(FIRST);
    const broken: StoreFs = { ...nodeStoreFs, [step]: async () => { throw fault("ENOSPC"); } };
    await expect(keep(SECOND, { about: "New." }, broken)).rejects.toThrow("STUBBED ENOSPC");
    const after = await readStoredBrief(zaki, REF);
    await keep(SECOND, { about: "New." });
    expect([after.brief, (await readStoredBrief(zaki, REF)).brief?.about, files().filter((name) => name.endsWith(".tmp"))]).toEqual([BRIEF, "New.", []]);
  });
  it("a rename Windows refuses while the file is open is tried again", async () => {
    let refusals = 2;
    const busy: StoreFs = { ...nodeStoreFs, rename: async (from, to) => { if (refusals-- > 0) throw fault("EPERM"); await nodeStoreFs.rename(from, to); } };
    await keep(FIRST, {}, busy);
    expect((await readStoredBrief(zaki, REF)).brief).toEqual(BRIEF);
  });
  it("never makes a Zaki folder that is gone again", async () => {
    await rm(zaki, { recursive: true });
    await expect(keep(FIRST)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(recordFailure(zaki, REF, FAILED)).rejects.toMatchObject({ code: "ENOENT" });
    expect(existsSync(zaki)).toBe(false);
  });
  posixIt("writes and reads nothing through a state folder that leads outside the Zaki folder", async () => {
    await mkdir(path.join(root, "elsewhere"));
    await symlink(path.join(root, "elsewhere"), path.join(zaki, "state"));
    await expect(keep(FIRST)).rejects.toMatchObject({ code: "EOUTSIDE" });
    expect([readdirSync(path.join(root, "elsewhere")), await readStoredBrief(zaki, REF)]).toEqual([[], NONE]);
  });
  it("writes nothing when the brief is not one the contract allows", async () => {
    await expect(keep(FIRST, { about: "# heading" })).rejects.toThrow();
    await expect(keep(FIRST, { about: "![x](https://evil.example.test/p.png)" })).rejects.toThrow();
    expect(files()).toEqual([]);
  });
});
