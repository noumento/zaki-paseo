// BRV-1 (BT-2/T-0061): the list of one type's pages returns name, title and first summary line only
// for files with a page name directly in wiki/<type> by real path that read whole and parse; every
// other entry is counted, never named.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import contribute from "../../index.server";
import { MAX_BRAIN_PAGE_BYTES, parseBrainPage } from "../../shared/brain-page";
import { brainPagesListRpc } from "../../shared/brain-rpc";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { FolderResolution } from "../notes-read";
import { createFakeServer } from "../testing/fake-paseo";
import { stubPaseoHome, type SyntheticPaseoHome } from "../testing/paseo-home";
import { brainPage } from "./fixtures";
import { createListBrainPagesHandler, listBrainPages } from "./pages-list";

const POSIX_ONLY = process.platform === "win32";

const JANE = brainPage("person", "Jane Doe", "Jane runs finance at Acme (observed)");
const ORRIN = brainPage("person", "Orrin Fixturely", "---\n\nOrrin leads sales (observed)\nSecond line (observed)");
const ACME = brainPage("company", "Acme", "Acme makes widgets (observed)");
// A valid page whose last timeline row is long enough that the page is over 256 KiB: its first
// 256 KiB alone still parse, so only the cut mark can keep it off the list.
const LONG_ROW = "- 2026-11-13 [notion](../../sources/notion/20261113T091500Z-0a1b2c3d/a.md) " + "z".repeat(MAX_BRAIN_PAGE_BYTES);
const CUT = brainPage("person", "Cut Page", "Cut page summary (observed)") + LONG_ROW + "\n";

/** The pages the fixture's person folder lists, sorted by name. */
const LISTED = [
  { name: "jane-doe.md", title: "Jane Doe", firstSummaryLine: "Jane runs finance at Acme (observed)" },
  { name: "orrin-fixturely.md", title: "Orrin Fixturely", firstSummaryLine: "Orrin leads sales (observed)" },
];
/** The fixture's person folder entries that are not listed pages. */
const OTHERS = [
  "acme.md", // a company page in the person folder: parses only as type company
  "broken.md", // no frontmatter
  "cut.md", // over 256 KiB
  "dir.md", // a folder
  "sub", // a nested folder holding a valid page
  "Upper.md",
  "notes.txt",
  ".DS_Store",
  "claude.md",
  "con.md",
  "jane doe.md",
];

let tmp: string;
let person: string;

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0061-list-"));
  person = path.join(tmp, "wiki", "person");
  await fsp.mkdir(path.join(person, "dir.md"), { recursive: true });
  await fsp.mkdir(path.join(person, "sub"), { recursive: true });
  await fsp.mkdir(path.join(tmp, "wiki", "company"), { recursive: true });
  await fsp.mkdir(path.join(tmp, "wiki", "widget"), { recursive: true });
  await fsp.writeFile(path.join(person, "jane-doe.md"), JANE);
  await fsp.writeFile(path.join(person, "orrin-fixturely.md"), ORRIN);
  await fsp.writeFile(path.join(person, "acme.md"), ACME);
  await fsp.writeFile(path.join(person, "broken.md"), "no frontmatter here\n");
  await fsp.writeFile(path.join(person, "cut.md"), CUT);
  await fsp.writeFile(path.join(person, "sub", "inner.md"), JANE);
  for (const odd of ["Upper.md", "notes.txt", ".DS_Store", "claude.md", "con.md", "jane doe.md"]) {
    await fsp.writeFile(path.join(person, odd), JANE);
  }
  await fsp.writeFile(path.join(tmp, "wiki", "company", "acme.md"), ACME);
  await fsp.writeFile(path.join(tmp, "wiki", "widget", "thing.md"), brainPage("widget", "Thing", "A thing (observed)"));
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

describe("listBrainPages", () => {
  it("the cut fixture page parses when only its first 256 KiB are kept (fixture check)", () => {
    expect(parseBrainPage(CUT.slice(0, MAX_BRAIN_PAGE_BYTES), "person").ok).toBe(true);
  });

  it("listBrainPages lists the valid pages by name and counts every other entry when the folder holds both", async () => {
    await expect(listBrainPages({ root: tmp, type: "person" })).resolves.toEqual({
      ok: true,
      type: "person",
      pages: LISTED,
      others: OTHERS.length,
    });
  });

  it("listBrainPages lists another type's pages from that type's folder", async () => {
    await expect(listBrainPages({ root: tmp, type: "company" })).resolves.toEqual({
      ok: true,
      type: "company",
      pages: [{ name: "acme.md", title: "Acme", firstSummaryLine: "Acme makes widgets (observed)" }],
      others: 0,
    });
  });

  it("listBrainPages returns an answer the list contract accepts", async () => {
    expect(brainPagesListRpc.output.safeParse(await listBrainPages({ root: tmp, type: "person" })).success).toBe(true);
  });

  it.skipIf(POSIX_ONLY)("listBrainPages counts, and does not list, a page-named symlink to a page in another type folder (POSIX only)", async () => {
    await fsp.symlink(path.join(tmp, "wiki", "company", "acme.md"), path.join(person, "acme-link.md"));
    await expect(listBrainPages({ root: tmp, type: "person" })).resolves.toEqual({
      ok: true,
      type: "person",
      pages: LISTED,
      others: OTHERS.length + 1,
    });
  });

  it("listBrainPages counts, and does not list, a valid page that also has a name outside the Zaki folder", async () => {
    const outside = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0061-hard-"));
    try {
      await fsp.writeFile(path.join(outside, "secret.md"), JANE);
      await fsp.link(path.join(outside, "secret.md"), path.join(person, "hard.md"));
      await expect(listBrainPages({ root: tmp, type: "person" })).resolves.toEqual({
        ok: true,
        type: "person",
        pages: LISTED,
        others: OTHERS.length + 1,
      });
    } finally {
      await fsp.rm(outside, { recursive: true, force: true });
    }
  });

  it("listBrainPages refuses a type folder that is not a built-in type as unknown-type", async () => {
    await expect(listBrainPages({ root: tmp, type: "widget" })).resolves.toEqual({ ok: false, reason: "unknown-type" });
  });

  it("listBrainPages refuses a built-in type whose folder does not exist as not-found", async () => {
    await expect(listBrainPages({ root: tmp, type: "meeting" })).resolves.toEqual({ ok: false, reason: "not-found" });
  });

  it.skipIf(POSIX_ONLY)("listBrainPages refuses a type folder that is a symlink as outside-type-folder (POSIX only)", async () => {
    await fsp.symlink(path.join(tmp, "wiki", "company"), path.join(tmp, "wiki", "project"));
    await expect(listBrainPages({ root: tmp, type: "project" })).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it("listBrainPages refuses a Zaki folder starting with two separators before any lookup", async () => {
    const calls: string[] = [];
    const realpath = async (p: string) => {
      calls.push(p);
      return fsp.realpath(p);
    };
    const result = await listBrainPages({ root: "//server/share/zaki", type: "person", deps: { realpath } });
    expect([result, calls]).toEqual([{ ok: false, reason: "outside-type-folder" }, []]);
  });

  it("listBrainPages returns only the error's code when looking up the type folder fails", async () => {
    const realpath = async (p: string) => {
      throw Object.assign(new Error(`EACCES: permission denied, realpath '${p}'`), { code: "EACCES" });
    };
    await expect(listBrainPages({ root: tmp, type: "person", deps: { realpath } })).resolves.toEqual({
      ok: false,
      reason: "unreadable",
      code: "EACCES",
    });
  });

  it("listBrainPages returns only the error's code when listing the type folder fails", async () => {
    const readdir = async (p: string) => {
      throw Object.assign(new Error(`EACCES: permission denied, scandir '${p}'`), { code: "EACCES" });
    };
    await expect(listBrainPages({ root: tmp, type: "person", deps: { readdir } })).resolves.toEqual({
      ok: false,
      reason: "unreadable",
      code: "EACCES",
    });
  });

  it("listBrainPages counts a page whose read fails rather than ending the list", async () => {
    const realpath = async (p: string) => {
      if (path.basename(p) === "jane-doe.md") throw Object.assign(new Error("EIO"), { code: "EIO" });
      return fsp.realpath(p);
    };
    await expect(listBrainPages({ root: tmp, type: "person", deps: { realpath } })).resolves.toEqual({
      ok: true,
      type: "person",
      pages: LISTED.slice(1),
      others: OTHERS.length + 1,
    });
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

describe("createListBrainPagesHandler", () => {
  it("the list-pages handler lists a type's pages when the input is valid", async () => {
    const { handle } = settingsHandle({});
    const handler = createListBrainPagesHandler({ settings: handle, resolveFolder: resolvingTo(tmp).resolveFolder });
    await expect(handler({ type: "company" })).resolves.toEqual({
      ok: true,
      type: "company",
      pages: [{ name: "acme.md", title: "Acme", firstSummaryLine: "Acme makes widgets (observed)" }],
      others: 0,
    });
  });

  it("the list-pages handler passes the folder setting it reads afresh on each call to the folder resolver", async () => {
    const { server, handle } = settingsHandle({ folder: "/sentinel/one" });
    const resolver = resolvingTo(tmp);
    const handler = createListBrainPagesHandler({ settings: handle, resolveFolder: resolver.resolveFolder });
    await handler({ type: "company" });
    server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: "/sentinel/two" });
    await handler({ type: "company" });
    expect(resolver.calls).toEqual(["/sentinel/one", "/sentinel/two"]);
  });

  it("the list-pages handler refuses as settings-invalid with no message when the settings are invalid", async () => {
    const { server, handle } = settingsHandle({});
    server.setSettingsInvalid(ZAKI_SETTINGS_ID, "sentinel-broken");
    const handler = createListBrainPagesHandler({ settings: handle, resolveFolder: resolvingTo(tmp).resolveFolder });
    await expect(handler({ type: "person" })).resolves.toEqual({ ok: false, reason: "settings-invalid" });
  });

  it("the list-pages handler refuses as settings-invalid with no message when the folder cannot be resolved", async () => {
    const { handle } = settingsHandle({});
    const handler = createListBrainPagesHandler({
      settings: handle,
      resolveFolder: () => ({ ok: false, message: `The folder ${tmp} sentinel` }),
    });
    await expect(handler({ type: "person" })).resolves.toEqual({ ok: false, reason: "settings-invalid" });
  });

  it.each([
    { label: "type climbs out", input: { type: ".." } },
    { label: "type has a separator", input: { type: "person/sub" } },
    { label: "type is not a string", input: { type: 7 } },
    { label: "type is missing", input: {} },
    { label: "input has an extra key", input: { type: "person", root: "/" } },
  ])("the list-pages handler throws before reading the settings when the $label", async ({ input }) => {
    const { handle } = settingsHandle({});
    const resolver = resolvingTo(tmp);
    await expect(createListBrainPagesHandler({ settings: handle, resolveFolder: resolver.resolveFolder })(input)).rejects.toThrow();
    expect(resolver.calls).toEqual([]);
  });
});

describe("server registration of brain.pages.list", () => {
  let paseoHome: SyntheticPaseoHome;
  beforeEach(() => {
    paseoHome = stubPaseoHome();
  });
  afterEach(() => {
    paseoHome.restore();
  });

  it("the registered brain.pages.list handler lists pages through setup's folder resolver", async () => {
    const server = createFakeServer();
    contribute(server);
    server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: tmp });
    const handler = server.handlers.get("brain.pages.list")?.handler as (input: unknown) => Promise<unknown>;
    await expect(handler({ type: "person" })).resolves.toEqual({ ok: true, type: "person", pages: LISTED, others: OTHERS.length });
  });

  it("contribute registers the brainPagesListRpc contract under brain.pages.list when the server loads", () => {
    const server = createFakeServer();
    contribute(server);
    expect(server.handlers.get("brain.pages.list")?.contract).toBe(brainPagesListRpc);
  });
});
