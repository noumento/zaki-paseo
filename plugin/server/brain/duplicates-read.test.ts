// BT-2/T-0062: the possible duplicates, wiki/duplicates.md, read for the Zaki screen (BRV-3, CMP-6).
// The file name is fixed by the server, never taken from input; the read applies the brain page
// reader's checks. Each arm runs in its own temporary folder.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import contribute from "../../index.server";
import { brainDuplicatesReadRpc } from "../../shared/brain-rpc";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { FolderResolution } from "../notes-read";
import { createFakeServer } from "../testing/fake-paseo";
import { stubPaseoHome, type SyntheticPaseoHome } from "../testing/paseo-home";
import { createReadDuplicatesHandler } from "./duplicates-read";
import { readWikiFile } from "./session-tools";

const POSIX = process.platform !== "win32";
const DUPES = "- [Lumi Testerling](person/lumi-testerling.md) and [Lumi Testerling](person/lumi-testerling-2.md): same name DUPES-SENTINEL\n";
const MORE = "- [Grace Hopper](wiki/person/grace-hopper.md) OVERFLOW-SENTINEL\n";

let tmp: string;
let zaki: string;

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zaki-t0062-dupes-")));
  zaki = path.join(tmp, "Zaki");
  fs.mkdirSync(path.join(zaki, "wiki", "person"), { recursive: true });
  fs.writeFileSync(path.join(zaki, "wiki", "duplicates.md"), DUPES);
  fs.writeFileSync(path.join(zaki, "wiki", "more.md"), MORE);
  fs.writeFileSync(path.join(zaki, "CLAUDE.md"), "FORBIDDEN-CLAUDE\n");
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function handler(folder = zaki) {
  const server = createFakeServer();
  const handle = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: "/sentinel" });
  const resolveFolder = (): FolderResolution => ({ ok: true, folder });
  return createReadDuplicatesHandler({ settings: handle, resolveFolder });
}

describe("brain.duplicates.read reads wiki/duplicates.md only (BRV-3)", () => {
  it("the duplicates handler returns wiki/duplicates.md whole when it is a plain file in wiki/", async () => {
    await expect(handler()({})).resolves.toEqual({ ok: true, text: DUPES, truncated: false });
  });

  it("the duplicates handler refuses a missing wiki/duplicates.md as not-found", async () => {
    fs.rmSync(path.join(zaki, "wiki", "duplicates.md"));
    await expect(handler()({})).resolves.toEqual({ ok: false, reason: "not-found" });
  });

  it("the duplicates handler refuses a wiki/duplicates.md with a second hard link", async () => {
    fs.linkSync(path.join(zaki, "wiki", "duplicates.md"), path.join(tmp, "second-name.md"));
    await expect(handler()({})).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it.skipIf(!POSIX)("the duplicates handler refuses a wiki/duplicates.md that links to CLAUDE.md (POSIX-only)", async () => {
    fs.rmSync(path.join(zaki, "wiki", "duplicates.md"));
    fs.symlinkSync(path.join(zaki, "CLAUDE.md"), path.join(zaki, "wiki", "duplicates.md"));
    await expect(handler()({})).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it.skipIf(!POSIX)("the duplicates handler refuses a wiki folder that links outside the Zaki folder (POSIX-only)", async () => {
    fs.mkdirSync(path.join(tmp, "elsewhere"));
    fs.writeFileSync(path.join(tmp, "elsewhere", "duplicates.md"), "FORBIDDEN-OUTSIDE\n");
    fs.renameSync(path.join(zaki, "wiki"), path.join(tmp, "old-wiki"));
    fs.symlinkSync(path.join(tmp, "elsewhere"), path.join(zaki, "wiki"));
    await expect(handler()({})).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it("readWikiFile refuses a wiki/duplicates.md whose real path is outside wiki/", async () => {
    const realpath = async (p: string) => (p.endsWith("duplicates.md") ? path.join(tmp, "duplicates.md") : fs.realpathSync.native(p));
    await expect(readWikiFile({ root: zaki, file: "duplicates.md", deps: { realpath } })).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it("readWikiFile refuses a wiki/duplicates.md whose name on disk differs in letter case", async () => {
    const realpath = async (p: string) => (p.endsWith("duplicates.md") ? path.join(zaki, "wiki", "DUPLICATES.md") : fs.realpathSync.native(p));
    await expect(readWikiFile({ root: zaki, file: "duplicates.md", deps: { realpath } })).resolves.toEqual({ ok: false, reason: "not-found" });
  });

  it("readWikiFile refuses a name off its fixed list before any lookup", async () => {
    const looked: string[] = [];
    const realpath = async (p: string) => (looked.push(p), p);
    const result = await readWikiFile({ root: zaki, file: "../CLAUDE.md" as "duplicates.md", deps: { realpath } });
    expect([result, looked]).toEqual([{ ok: false, reason: "invalid-name" }, []]);
  });

  it("readWikiFile reads wiki/more.md and wiki/duplicates.md each as itself", async () => {
    const more = await readWikiFile({ root: zaki, file: "more.md" });
    const dupes = await readWikiFile({ root: zaki, file: "duplicates.md" });
    expect([more, dupes]).toEqual([
      { ok: true, text: MORE, truncated: false },
      { ok: true, text: DUPES, truncated: false },
    ]);
  });

  it.each([
    { label: "carries a file name", input: { file: "more.md" } },
    { label: "carries a path", input: { path: "/etc/hosts" } },
    { label: "is not an object", input: "duplicates.md" },
  ])("the duplicates handler throws when its input $label", async ({ input }) => {
    await expect(handler()(input)).rejects.toThrow();
  });

  it("the duplicates handler refuses as settings-invalid with no message when the folder cannot be resolved", async () => {
    const server = createFakeServer();
    const handle = server.registerSettings(zakiSettings);
    server.setSettingsValues(ZAKI_SETTINGS_ID, {});
    const h = createReadDuplicatesHandler({ settings: handle, resolveFolder: () => ({ ok: false, message: `The folder ${tmp} sentinel` }) });
    await expect(h({})).resolves.toEqual({ ok: false, reason: "settings-invalid" });
  });
});

describe("server registration of brain.duplicates.read", () => {
  let paseoHome: SyntheticPaseoHome;
  beforeEach(() => {
    paseoHome = stubPaseoHome();
  });
  afterEach(() => {
    paseoHome.restore();
  });

  it("contribute registers the brainDuplicatesReadRpc contract under brain.duplicates.read", () => {
    const server = createFakeServer();
    contribute(server);
    expect(server.handlers.get("brain.duplicates.read")?.contract).toBe(brainDuplicatesReadRpc);
  });

  it("the registered brain.duplicates.read handler reads the duplicates through setup's folder resolver", async () => {
    const server = createFakeServer();
    contribute(server);
    server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: zaki });
    const h = server.handlers.get("brain.duplicates.read")?.handler as (input: unknown) => Promise<unknown>;
    await expect(h({})).resolves.toEqual({ ok: true, text: DUPES, truncated: false });
  });
});
