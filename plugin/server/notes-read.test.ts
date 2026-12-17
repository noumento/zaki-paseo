// GTH-10 (read-guard half), BT-1/T-0012: a note is read only when its file name
// matches the strict pattern, its real path is a direct child of the run folder,
// the run folder's real path is a direct child of the source folder, and the
// source folder's real path is exactly <real Zaki folder>/sources/<source id>.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import contribute from "../index.server";
import { isValidNoteFileName } from "../shared/gather";
import { notesReadRpc } from "../shared/notes";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../shared/settings";
import {
  type FolderResolution,
  NOTE_READ_CAP_BYTES,
  NO_PLUGIN_ROOT_FOR_READ,
  createReadNoteHandler,
  noteFolderResolver,
  isDirectChild,
  readRunNote,
  resolveRunFolder,
} from "./notes-read";
import { createFakeServer } from "./testing/fake-paseo";
import { stubPaseoHome, type SyntheticPaseoHome } from "./testing/paseo-home";

const POSIX_ONLY = process.platform === "win32";
// The source id of the seeded connector (SRC-5): with no connectors file, the settings' list seeds it.
const SOURCE = "notion";
const RUN_ID_A = "20261201T120000Z-0000000a";
const RUN_ID_B = "20261201T130000Z-0000000b";
const RUN_ID_MISSING = "20261201T140000Z-0000000c";
const RUN_ID_LINKED = "20261201T150000Z-0000000d";

let tmp: string;
let within: string;
let runA: string;
let runB: string;
let outside: string;

// A realpath that leaves one file name unresolved: stands in for a symlink
// swapped in after the containment check (the time-of-check race).
function realpathExceptBasename(name: string) {
  return async (p: string) => (path.basename(p) === name ? p : fsp.realpath(p));
}

const lyingStat = async () => ({ isFile: () => true });

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0012-"));
  within = path.join(tmp, "sources", SOURCE);
  runA = path.join(within, RUN_ID_A);
  runB = path.join(within, RUN_ID_B);
  outside = path.join(tmp, "outside");
  await fsp.mkdir(runA, { recursive: true });
  await fsp.mkdir(runB, { recursive: true });
  await fsp.mkdir(outside, { recursive: true });
  // BT-5d/T-0177: Set up's record, so the folder is one set up before the upgrade (the SRC-5 seed's case).
  await fsp.mkdir(path.join(tmp, "state"));
  await fsp.writeFile(path.join(tmp, "state", "templates.json"), '{ "schema": 1, "files": {} }\n');
  await fsp.mkdir(path.join(runA, "dir.md"));
  await fsp.writeFile(path.join(runA, "good.md"), "note A body\n");
  await fsp.writeFile(path.join(runA, "cap16.md"), "0123456789abcdef");
  await fsp.writeFile(path.join(runA, "cap26.md"), "0123456789abcdefghijklmnop");
  await fsp.writeFile(path.join(runA, "big.md"), "x".repeat(NOTE_READ_CAP_BYTES + 1));
  await fsp.writeFile(path.join(runB, "other-run.md"), "note B body\n");
  await fsp.writeFile(path.join(within, "loose.md"), "loose in the source folder\n");
  await fsp.writeFile(path.join(outside, "secret.md"), "SECRET\n");
  await fsp.writeFile(path.join(outside, "good.md"), "SECRET good\n");
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

const ACCEPTED_NAMES = [
  "a.md",
  "2026-12-01_msg-1.2.md",
  "a..md",
  "a".repeat(124) + ".md",
  "console.md",
  "com10.md",
  "CON-notes.md",
];

const REFUSED_NAMES = [
  "../x.md",
  "..\\x.md",
  "sub/x.md",
  "sub\\x.md",
  "/etc/x.md",
  "C:\\x.md",
  "C:x.md",
  "%2e%2e%2fx.md",
  "..%2fx.md",
  "go\0od.md",
  "good.md\0.txt",
  "good.txt",
  "good",
  "good.MD",
  "good.md.txt",
  "good.md ",
  ".hidden.md",
  "-x.md",
  "_x.md",
  ".md",
  "",
  "a b.md",
  "a:stream.md",
  "a".repeat(125) + ".md",
  "CON.md",
  "nul.md",
  "Com1.notes.md",
  "lpt9.md",
  "AUX.md",
  "prn.md",
];

describe("note file names (T-0011's predicate over this reader's arm table)", () => {
  it.each(ACCEPTED_NAMES)("isValidNoteFileName accepts %j when it is a legitimate note name", (name) => {
    expect(isValidNoteFileName(name)).toBe(true);
  });

  it.each(REFUSED_NAMES)("isValidNoteFileName refuses %j when it is not a strict note name", (name) => {
    expect(isValidNoteFileName(name)).toBe(false);
  });

  it.each(ACCEPTED_NAMES)("readRunNote passes %j on to the folder (not-found) when the predicate accepts it", async (fileName) => {
    await expect(readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_A, fileName })).resolves.toEqual({
      ok: false,
      reason: "not-found",
    });
  });

  it.each(REFUSED_NAMES)("readRunNote refuses %j as invalid-name when the predicate refuses it", async (fileName) => {
    await expect(readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_A, fileName })).resolves.toEqual({
      ok: false,
      reason: "invalid-name",
    });
  });
});

describe("isDirectChild", () => {
  it.each([
    { label: "posix", api: path.posix, folder: "/z/run", candidate: "/z/run/x.md", expected: true },
    { label: "posix", api: path.posix, folder: "/z/run", candidate: "/z/run/..md", expected: true },
    { label: "posix", api: path.posix, folder: "/z/run", candidate: "/z/run", expected: false },
    { label: "posix", api: path.posix, folder: "/z/run", candidate: "/z", expected: false },
    { label: "posix", api: path.posix, folder: "/z/run", candidate: "/z/run/sub/x.md", expected: false },
    { label: "posix", api: path.posix, folder: "/z/run", candidate: "/z/other/x.md", expected: false },
    { label: "win32", api: path.win32, folder: "C:\\Zaki\\run", candidate: "C:\\Zaki\\run\\x.md", expected: true },
    { label: "win32", api: path.win32, folder: "C:\\Zaki\\run", candidate: "c:\\zaki\\RUN\\x.md", expected: true },
    { label: "win32", api: path.win32, folder: "C:\\Zaki\\run", candidate: "C:\\Zaki\\run\\..\\x.md", expected: false },
    { label: "win32", api: path.win32, folder: "C:\\Zaki\\run", candidate: "C:\\Zaki", expected: false },
    { label: "win32", api: path.win32, folder: "C:\\Zaki\\run", candidate: "C:\\Zaki\\run", expected: false },
    { label: "win32", api: path.win32, folder: "C:\\Zaki\\run", candidate: "D:\\x.md", expected: false },
    { label: "win32", api: path.win32, folder: "C:\\Zaki\\run", candidate: "C:\\Zaki\\run\\sub\\x.md", expected: false },
    { label: "win32", api: path.win32, folder: "C:\\Zaki\\run", candidate: "C:\\Zaki\\run/sub/x.md", expected: false },
  ])(
    "isDirectChild ($label) returns $expected when $candidate is judged against $folder",
    ({ api, folder, candidate, expected }) => {
      expect(isDirectChild(folder, candidate, api)).toBe(expected);
    },
  );
});

describe("readRunNote", () => {
  it("readRunNote reads the note when the name is valid and the file is inside the run folder", async () => {
    await expect(readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_A, fileName: "good.md" })).resolves.toEqual({
      ok: true,
      text: "note A body\n",
      truncated: false,
    });
  });

  it.each([
    "../../../outside/secret.md",
    "..\\..\\..\\outside\\secret.md",
    "/etc/hosts.md",
    "C:\\Windows\\x.md",
    "%2e%2e%2f%2e%2e%2f%2e%2e%2foutside%2fsecret.md",
    "..%2f..%2f..%2foutside%2fsecret.md",
    "good.md\0",
    "go\0od.md",
    "good.txt",
    "good",
  ])("readRunNote refuses %j as invalid-name when the name fails the pattern", async (fileName) => {
    await expect(readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_A, fileName })).resolves.toEqual({
      ok: false,
      reason: "invalid-name",
    });
  });

  it("readRunNote refuses a note that exists only under another run's folder as not-found", async () => {
    await expect(
      readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_A, fileName: "other-run.md" }),
    ).resolves.toEqual({ ok: false, reason: "not-found" });
  });

  it("readRunNote reads the other run's note when that run's folder is given (control)", async () => {
    await expect(
      readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_B, fileName: "other-run.md" }),
    ).resolves.toEqual({ ok: true, text: "note B body\n", truncated: false });
  });

  it("readRunNote refuses as not-found when the run folder does not exist", async () => {
    await expect(
      readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_MISSING, fileName: "good.md" }),
    ).resolves.toEqual({ ok: false, reason: "not-found" });
  });

  it("readRunNote refuses as not-found when the source folder does not exist", async () => {
    await expect(
      readRunNote({ root: tmp, source: "gone", runId: RUN_ID_A, fileName: "good.md" }),
    ).resolves.toEqual({ ok: false, reason: "not-found" });
  });

  it("readRunNote refuses as not-found when the Zaki folder does not exist", async () => {
    await expect(
      readRunNote({ root: path.join(tmp, "no-zaki"), source: SOURCE, runId: RUN_ID_A, fileName: "good.md" }),
    ).resolves.toEqual({ ok: false, reason: "not-found" });
  });

  // A run id cannot name the source folder itself or a nested folder: the run id schema refuses
  // them before any path is built (successor of the run-folder-equals-source and nested arms).
  it.each(["..", "", ".", RUN_ID_A + "/dir.md", "../" + RUN_ID_A, RUN_ID_A.toUpperCase()])(
    "readRunNote throws before reading when the run id is %j",
    async (runId) => {
      await expect(readRunNote({ root: tmp, source: SOURCE, runId, fileName: "loose.md" })).rejects.toThrow();
    },
  );

  it("readRunNote refuses as not-a-file when the name is a directory", async () => {
    await expect(readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_A, fileName: "dir.md" })).resolves.toEqual({
      ok: false,
      reason: "not-a-file",
    });
  });

  it.each([
    { label: "Zaki folder path is relative", root: "relative/zaki", source: SOURCE },
    { label: "source id climbs out", root: "/abs/zaki", source: "../outside" },
    { label: "source id is empty", root: "/abs/zaki", source: "" },
  ])("readRunNote throws when the $label", async ({ root, source }) => {
    await expect(readRunNote({ root, source, runId: RUN_ID_A, fileName: "good.md" })).rejects.toThrow();
  });

  it.each([
    { file: "cap16.md", text: "0123456789abcdef", truncated: false },
    { file: "cap26.md", text: "0123456789abcdef", truncated: true },
  ])(
    "readRunNote returns $text with truncated $truncated when $file is read with a 16-byte cap",
    async ({ file, text, truncated }) => {
      await expect(
        readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_A, fileName: file, capBytes: 16 }),
      ).resolves.toEqual({ ok: true, text, truncated });
    },
  );

  it("readRunNote cuts a note one byte over the default cap to exactly the cap", async () => {
    await expect(readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_A, fileName: "big.md" })).resolves.toEqual({
      ok: true,
      text: "x".repeat(NOTE_READ_CAP_BYTES),
      truncated: true,
    });
  });

  it.skipIf(POSIX_ONLY)(
    "readRunNote refuses a symlink leaving the run folder as outside-run-folder (POSIX only)",
    async () => {
      await fsp.symlink(path.join(outside, "secret.md"), path.join(runA, "escape.md"));
      await expect(
        readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_A, fileName: "escape.md" }),
      ).resolves.toEqual({ ok: false, reason: "outside-run-folder" });
    },
  );

  it.skipIf(POSIX_ONLY)(
    "readRunNote refuses a symlink to a sibling run's note as outside-run-folder (POSIX only)",
    async () => {
      await fsp.symlink(path.join(runB, "other-run.md"), path.join(runA, "sibling.md"));
      await expect(
        readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_A, fileName: "sibling.md" }),
      ).resolves.toEqual({ ok: false, reason: "outside-run-folder" });
    },
  );

  it.skipIf(POSIX_ONLY)(
    "readRunNote refuses a run folder that is a symlink to a folder outside the source folder (POSIX only)",
    async () => {
      await fsp.symlink(outside, path.join(within, RUN_ID_LINKED));
      await expect(
        readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_LINKED, fileName: "good.md" }),
      ).resolves.toEqual({ ok: false, reason: "outside-run-folder" });
    },
  );

  it.skipIf(POSIX_ONLY)(
    "readRunNote refuses a run folder that is a symlink to another Zaki folder's run as outside-run-folder (POSIX only)",
    async () => {
      const otherRun = path.join(tmp, "other-zaki", "sources", SOURCE, RUN_ID_LINKED);
      await fsp.mkdir(otherRun, { recursive: true });
      await fsp.writeFile(path.join(otherRun, "good.md"), "other Zaki folder\n");
      await fsp.symlink(otherRun, path.join(within, RUN_ID_LINKED));
      await expect(
        readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_LINKED, fileName: "good.md" }),
      ).resolves.toEqual({ ok: false, reason: "outside-run-folder" });
    },
  );

  it.skipIf(POSIX_ONLY)(
    "readRunNote refuses a source folder that is a symlink to a folder outside the Zaki folder (POSIX only)",
    async () => {
      await fsp.mkdir(path.join(tmp, "zaki2", "sources"), { recursive: true });
      await fsp.symlink(within, path.join(tmp, "zaki2", "sources", SOURCE));
      await expect(
        readRunNote({
          root: path.join(tmp, "zaki2"),
          source: SOURCE,
          runId: RUN_ID_A,
          fileName: "good.md",
        }),
      ).resolves.toEqual({ ok: false, reason: "outside-run-folder" });
    },
  );

  it.skipIf(POSIX_ONLY)(
    "readRunNote refuses a sources folder that is a symlink to a folder outside the Zaki folder (POSIX only)",
    async () => {
      await fsp.mkdir(path.join(tmp, "zaki3"));
      await fsp.symlink(path.join(tmp, "sources"), path.join(tmp, "zaki3", "sources"));
      await expect(
        readRunNote({
          root: path.join(tmp, "zaki3"),
          source: SOURCE,
          runId: RUN_ID_A,
          fileName: "good.md",
        }),
      ).resolves.toEqual({ ok: false, reason: "outside-run-folder" });
    },
  );

  it.skipIf(POSIX_ONLY)(
    "readRunNote reads the note when the Zaki folder is reached through a symlinked parent (POSIX only)",
    async () => {
      await fsp.symlink(tmp, path.join(outside, "zlink"));
      await expect(
        readRunNote({
          root: path.join(outside, "zlink"),
          source: SOURCE,
          runId: RUN_ID_A,
          fileName: "good.md",
        }),
      ).resolves.toEqual({ ok: true, text: "note A body\n", truncated: false });
    },
  );

  it.skipIf(POSIX_ONLY)(
    "readRunNote refuses as outside-run-folder when a symlink is swapped in after the path check (POSIX only)",
    async () => {
      await fsp.symlink(path.join(outside, "secret.md"), path.join(runA, "swapped.md"));
      await expect(
        readRunNote({
          root: tmp,
          source: SOURCE,
          runId: RUN_ID_A,
          fileName: "swapped.md",
          deps: { realpath: realpathExceptBasename("swapped.md") },
        }),
      ).resolves.toEqual({ ok: false, reason: "outside-run-folder" });
    },
  );

  it.skipIf(POSIX_ONLY)(
    "readRunNote refuses as not-a-file when a directory is swapped in after the stat check (POSIX only)",
    async () => {
      await expect(
        readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_A, fileName: "dir.md", deps: { stat: lyingStat } }),
      ).resolves.toEqual({ ok: false, reason: "not-a-file" });
    },
  );
});

describe("resolveRunFolder", () => {
  it("resolveRunFolder returns the run folder's real path when the run folder is contained", async () => {
    await expect(resolveRunFolder({ root: tmp, source: SOURCE, runId: RUN_ID_A })).resolves.toEqual({
      ok: true,
      runFolder: await fsp.realpath(runA),
    });
  });

  it("readRunNote resolves the Zaki, source, run and note paths through its injected realpath", async () => {
    const calls: string[] = [];
    const recordingRealpath = async (p: string) => {
      calls.push(p);
      return fsp.realpath(p);
    };
    await readRunNote({ root: tmp, source: SOURCE, runId: RUN_ID_A, fileName: "good.md", deps: { realpath: recordingRealpath } });
    expect(calls).toEqual([tmp, within, runA, path.join(await fsp.realpath(runA), "good.md")]);
  });

  it("resolveRunFolder refuses as not-found when the run folder does not exist", async () => {
    await expect(resolveRunFolder({ root: tmp, source: SOURCE, runId: RUN_ID_MISSING })).resolves.toEqual({
      ok: false,
      reason: "not-found",
    });
  });
});

describe("notesReadRpc input schema", () => {
  it("notesReadRpc accepts a source, a run id and a note name when each matches its pattern", () => {
    expect(notesReadRpc.input.safeParse({ source: SOURCE, runId: RUN_ID_A, fileName: "good.md" }).success).toBe(true);
  });

  it.each([
    { label: "run id climbs out", input: { source: SOURCE, runId: "../" + RUN_ID_A, fileName: "good.md" } },
    { label: "run id has upper-case hex", input: { source: SOURCE, runId: "20261201T120000Z-0000000A", fileName: "good.md" } },
    { label: "source climbs out", input: { source: "../gmail", runId: RUN_ID_A, fileName: "good.md" } },
    { label: "source is upper-case", input: { source: "Gmail", runId: RUN_ID_A, fileName: "good.md" } },
    { label: "file name climbs out", input: { source: SOURCE, runId: RUN_ID_A, fileName: "../good.md" } },
    { label: "file name is a device name", input: { source: SOURCE, runId: RUN_ID_A, fileName: "CON.md" } },
    { label: "file name is not a string", input: { source: SOURCE, runId: RUN_ID_A, fileName: 7 } },
    { label: "an extra key is present", input: { source: SOURCE, runId: RUN_ID_A, fileName: "good.md", path: "/etc" } },
    { label: "the file name is missing", input: { source: SOURCE, runId: RUN_ID_A } },
  ])("notesReadRpc refuses the input when the $label", ({ input }) => {
    expect(notesReadRpc.input.safeParse(input).success).toBe(false);
  });
});

function settingsHandle(values: unknown) {
  const server = createFakeServer();
  const handle = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, values);
  return { server, handle };
}

function resolvingTo(folder: string) {
  const calls: string[] = [];
  const resolveFolder = (setting: string): FolderResolution => {
    calls.push(setting);
    return { ok: true, folder };
  };
  return { calls, resolveFolder };
}

describe("createReadNoteHandler", () => {
  it("the read-note handler reads the note when the source is switched on and the input is valid", async () => {
    const { handle } = settingsHandle({ sources: [SOURCE] });
    const handler = createReadNoteHandler({ settings: handle, resolveFolder: resolvingTo(tmp).resolveFolder });
    await expect(handler({ source: SOURCE, runId: RUN_ID_A, fileName: "good.md" })).resolves.toEqual({
      ok: true,
      text: "note A body\n",
      truncated: false,
    });
  });

  it("the read-note handler passes the folder setting it read to the folder resolver", async () => {
    const { handle } = settingsHandle({ folder: "/sentinel/zaki-setting", sources: [SOURCE] });
    const resolver = resolvingTo(tmp);
    await createReadNoteHandler({ settings: handle, resolveFolder: resolver.resolveFolder })({
      source: SOURCE,
      runId: RUN_ID_A,
      fileName: "good.md",
    });
    expect(resolver.calls).toEqual(["/sentinel/zaki-setting"]);
  });

  it("the read-note handler refuses a valid name under another run's id as not-found", async () => {
    const { handle } = settingsHandle({ sources: [SOURCE] });
    const handler = createReadNoteHandler({ settings: handle, resolveFolder: resolvingTo(tmp).resolveFolder });
    await expect(handler({ source: SOURCE, runId: RUN_ID_A, fileName: "other-run.md" })).resolves.toEqual({
      ok: false,
      reason: "not-found",
    });
  });

  it("the read-note handler refuses as source-off when the source is not switched on in settings", async () => {
    const { handle } = settingsHandle({ sources: [] });
    const handler = createReadNoteHandler({ settings: handle, resolveFolder: resolvingTo(tmp).resolveFolder });
    await expect(handler({ source: SOURCE, runId: RUN_ID_A, fileName: "good.md" })).resolves.toEqual({
      ok: false,
      reason: "source-off",
    });
  });

  it("the read-note handler refuses as source-off when the source is not one the settings know", async () => {
    await fsp.mkdir(path.join(tmp, "sources", "not-a-source", RUN_ID_A), { recursive: true });
    await fsp.writeFile(path.join(tmp, "sources", "not-a-source", RUN_ID_A, "good.md"), "unregistered source note\n");
    const { handle } = settingsHandle({ sources: [SOURCE] });
    const handler = createReadNoteHandler({ settings: handle, resolveFolder: resolvingTo(tmp).resolveFolder });
    await expect(handler({ source: "not-a-source", runId: RUN_ID_A, fileName: "good.md" })).resolves.toEqual({
      ok: false,
      reason: "source-off",
    });
  });

  // BT-5b/T-0123 (SRC-4): the settings' list only seeds a missing connectors file; his switches are read afresh.
  it("the read-note handler reads his switches afresh on every call", async () => {
    const { handle } = settingsHandle({ sources: [SOURCE] });
    const handler = createReadNoteHandler({ settings: handle, resolveFolder: resolvingTo(tmp).resolveFolder });
    const first = await handler({ source: SOURCE, runId: RUN_ID_A, fileName: "good.md" });
    await fsp.mkdir(path.join(tmp, "state"), { recursive: true });
    await fsp.writeFile(path.join(tmp, "state", "connectors.json"), JSON.stringify({ schema: 1, switchedOn: [], rulings: [] }));
    expect([first.ok, await handler({ source: SOURCE, runId: RUN_ID_A, fileName: "good.md" })]).toEqual([true, { ok: false, reason: "source-off" }]);
  });

  it("the read-note handler refuses as connectors-unreadable when the connectors file cannot be read", async () => {
    await fsp.mkdir(path.join(tmp, "state"), { recursive: true });
    await fsp.writeFile(path.join(tmp, "state", "connectors.json"), "{not json");
    const { handle } = settingsHandle({ sources: [SOURCE] });
    const handler = createReadNoteHandler({ settings: handle, resolveFolder: resolvingTo(tmp).resolveFolder });
    await expect(handler({ source: SOURCE, runId: RUN_ID_A, fileName: "good.md" })).resolves.toEqual({ ok: false, reason: "connectors-unreadable" });
  });

  it("the read-note handler reads a note of a connector the store has switched on that the settings do not list", async () => {
    await fsp.mkdir(path.join(tmp, "state"), { recursive: true });
    await fsp.writeFile(path.join(tmp, "state", "connectors.json"), JSON.stringify({ schema: 1, switchedOn: ["claude_ai_Beta"], rulings: [] }));
    await fsp.mkdir(path.join(tmp, "sources", "beta", RUN_ID_A), { recursive: true });
    await fsp.writeFile(path.join(tmp, "sources", "beta", RUN_ID_A, "item-0001.md"), "beta note\n");
    const { handle } = settingsHandle({ sources: [SOURCE] });
    const handler = createReadNoteHandler({ settings: handle, resolveFolder: resolvingTo(tmp).resolveFolder });
    await expect(handler({ source: "beta", runId: RUN_ID_A, fileName: "item-0001.md" })).resolves.toEqual({ ok: true, text: "beta note\n", truncated: false });
  });

  it("the read-note handler refuses as settings-invalid with the reader's message when the settings are invalid", async () => {
    const { server, handle } = settingsHandle({ sources: [SOURCE] });
    server.setSettingsInvalid(ZAKI_SETTINGS_ID, "sentinel-broken");
    const handler = createReadNoteHandler({ settings: handle, resolveFolder: resolvingTo(tmp).resolveFolder });
    await expect(handler({ source: SOURCE, runId: RUN_ID_A, fileName: "good.md" })).resolves.toEqual({
      ok: false,
      reason: "settings-invalid",
      message: "The Zaki settings are invalid (sentinel-broken). Open Zaki's settings and save them again.",
    });
  });

  it("the read-note handler refuses as settings-invalid with the resolver's message when the folder cannot be resolved", async () => {
    const { handle } = settingsHandle({ sources: [SOURCE] });
    const handler = createReadNoteHandler({
      settings: handle,
      resolveFolder: () => ({ ok: false, message: "sentinel folder message" }),
    });
    await expect(handler({ source: SOURCE, runId: RUN_ID_A, fileName: "good.md" })).resolves.toEqual({
      ok: false,
      reason: "settings-invalid",
      message: "sentinel folder message",
    });
  });

  it.each([
    { label: "run id climbs out", input: { source: SOURCE, runId: "../" + RUN_ID_A, fileName: "good.md" } },
    { label: "file name climbs out", input: { source: SOURCE, runId: RUN_ID_A, fileName: "../../../outside/secret.md" } },
    { label: "source climbs out", input: { source: "..", runId: RUN_ID_A, fileName: "good.md" } },
    { label: "input has an extra key", input: { source: SOURCE, runId: RUN_ID_A, fileName: "good.md", root: "/" } },
  ])("the read-note handler throws before reading when the $label", async ({ input }) => {
    const { handle } = settingsHandle({ sources: [SOURCE] });
    const resolver = resolvingTo(tmp);
    await expect(createReadNoteHandler({ settings: handle, resolveFolder: resolver.resolveFolder })(input)).rejects.toThrow();
    expect(resolver.calls).toEqual([]);
  });
});

describe("noteFolderResolver", () => {
  it("noteFolderResolver refuses with its own message and the reason when the plugin's folder is unknown", () => {
    const reason = "REASON-T0037: Paseo's config file has no entry for the plugin zaki-paseo.";
    expect(noteFolderResolver({ home: os.homedir(), pluginRoot: () => ({ ok: false, code: "no-entry", reason }) })(tmp)).toEqual({
      ok: false,
      message: `${NO_PLUGIN_ROOT_FOR_READ} ${reason} No note was read.`,
    });
  });

  it("noteFolderResolver asks for the plugin's own folder afresh on every call", () => {
    let calls = 0;
    const resolve = noteFolderResolver({ home: path.join(tmp, "home"), pluginRoot: () => ({ ok: true, root: calls++ === 0 ? path.join(tmp, "plugin") : tmp }) });
    expect([resolve(tmp).ok, resolve(tmp).ok]).toEqual([true, false]);
  });

  it("noteFolderResolver returns setup's resolved folder when the setting is a usable folder", async () => {
    expect(noteFolderResolver({ home: path.join(tmp, "home"), pluginRoot: () => ({ ok: true, root: path.join(tmp, "plugin") }) })(tmp)).toEqual({
      ok: true,
      folder: await fsp.realpath(tmp),
    });
  });

  it("noteFolderResolver refuses the home folder itself with setup's message", () => {
    const result = noteFolderResolver({ home: tmp, pluginRoot: () => ({ ok: true, root: path.join(tmp, "plugin") }) })(tmp);
    expect(result.ok === false && result.message.startsWith("The Zaki folder setting cannot be your home folder")).toBe(true);
  });
});

describe("server registration of notes.read", () => {
  let paseoHome: SyntheticPaseoHome;
  beforeEach(() => {
    paseoHome = stubPaseoHome();
  });
  afterEach(() => {
    paseoHome.restore();
  });

  it("the registered notes.read handler reads a note through setup's folder resolver", async () => {
    const server = createFakeServer();
    contribute(server);
    server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: tmp, sources: [SOURCE] });
    const handler = server.handlers.get("notes.read")?.handler as (input: unknown) => Promise<unknown>;
    await expect(handler({ source: SOURCE, runId: RUN_ID_A, fileName: "good.md" })).resolves.toEqual({
      ok: true,
      text: "note A body\n",
      truncated: false,
    });
  });

  it("the registered notes.read handler refuses a relative folder setting with setup's message", async () => {
    const server = createFakeServer();
    contribute(server);
    server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: "relative-zaki", sources: [SOURCE] });
    const handler = server.handlers.get("notes.read")?.handler as (input: unknown) => Promise<{ message?: string }>;
    const result = await handler({ source: SOURCE, runId: RUN_ID_A, fileName: "good.md" });
    expect(result.message?.startsWith("The Zaki folder setting must be a full path")).toBe(true);
  });

  // The full registry is pinned by equality in settings.test.ts; this pins the contract object.
  it("contribute registers the notesReadRpc contract under notes.read when the server loads", () => {
    const server = createFakeServer();
    contribute(server);
    expect(server.handlers.get("notes.read")?.contract).toBe(notesReadRpc);
  });
});
