// BRV-2 (BT-2/T-0061): a brain page is read only when its type is in the type list (ONB-1), its name passes
// the page-name rule, the type folder's real path is exactly <real Zaki folder>/wiki/<type>, the
// page's real path is directly in it, and the opened file is the regular file that was checked.
import { constants, existsSync, mkdtempSync, promises as fsp, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import contribute from "../../index.server";
import { brainPageReadRpc } from "../../shared/brain-rpc";
import { MAX_BRAIN_PAGE_BYTES } from "../../shared/brain-page";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { FolderResolution } from "../notes-read";
import { createFakeServer } from "../testing/fake-paseo";
import { stubPaseoHome, type SyntheticPaseoHome } from "../testing/paseo-home";
import { brainPage } from "./fixtures";
import { listBrainPages } from "./pages-list";
import { createReadBrainPageHandler, readBrainPageFile, resolveTypeFolder } from "./pages-read";

const POSIX_ONLY = process.platform === "win32";
const WINDOWS = process.platform === "win32";

/** Whether the temp folder's disk ignores letter case, measured now rather than assumed from the platform. */
function tempDiskIgnoresCase(): boolean {
  const probe = mkdtempSync(path.join(os.tmpdir(), "zaki-t0061-case-"));
  try {
    writeFileSync(path.join(probe, "Probe.md"), "");
    return existsSync(path.join(probe, "probe.md"));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}
const CASE_INSENSITIVE = tempDiskIgnoresCase();

const JANE = brainPage("person", "Jane Doe", "Jane runs finance at Acme (observed)");
const ACME = brainPage("company", "Acme", "Acme makes widgets (observed)");
const WIDGET = brainPage("widget", "Thing", "A thing (observed)");
const SECRET = brainPage("person", "Secret Person", "SECRET outside the Zaki folder (observed)");

let tmp: string;
let wiki: string;
let outside: string;

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0061-read-"));
  wiki = path.join(tmp, "wiki");
  outside = path.join(tmp, "..", path.basename(tmp) + "-outside");
  await fsp.mkdir(path.join(wiki, "person", "dir.md"), { recursive: true });
  await fsp.mkdir(path.join(wiki, "person", "sub"), { recursive: true });
  await fsp.mkdir(path.join(wiki, "company"), { recursive: true });
  await fsp.mkdir(path.join(wiki, "widget"), { recursive: true });
  await fsp.mkdir(path.join(outside, "project"), { recursive: true });
  await fsp.writeFile(path.join(wiki, "person", "jane-doe.md"), JANE);
  await fsp.writeFile(path.join(wiki, "person", "sub", "inner.md"), SECRET);
  await fsp.writeFile(path.join(wiki, "company", "acme.md"), ACME);
  await fsp.writeFile(path.join(wiki, "widget", "thing.md"), WIDGET);
  await fsp.writeFile(path.join(wiki, "topic"), "a file where a type folder should be\n");
  await fsp.writeFile(path.join(outside, "secret.md"), SECRET);
  await fsp.writeFile(path.join(outside, "project", "secret.md"), SECRET);
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
  await fsp.rm(outside, { recursive: true, force: true });
});

const read = (type: string, name: string, extra: Partial<Parameters<typeof readBrainPageFile>[0]> = {}) =>
  readBrainPageFile({ root: tmp, type, name, ...extra });

// ONB-1 (BT-5/T-0110): the type list is the ontology reader's, read afresh on every call. The default
// list itself is pinned in server/ontology/read.test.ts (DEFAULT_TYPE_IDS).
const WIDGET_TYPE = { id: "widget", heading: "Widgets", description: "A thing the business makes" };
const writeOntology = async (types: unknown[]) => {
  await fsp.mkdir(path.join(tmp, "state"), { recursive: true });
  await fsp.writeFile(path.join(tmp, "state", "ontology.json"), JSON.stringify({ schema: 1, types }));
};

describe("the brain reader's type list (ONB-1)", () => {
  it("readBrainPageFile reads a page of a custom type when the ontology file holds that type", async () => {
    await writeOntology([WIDGET_TYPE]);
    await expect(read("widget", "thing.md")).resolves.toEqual({ ok: true, text: WIDGET, truncated: false });
  });

  it("readBrainPageFile refuses a custom type's page when the ontology file holds it beside an invalid entry", async () => {
    await writeOntology([WIDGET_TYPE, { ...WIDGET_TYPE, id: "more" }]);
    await expect(read("widget", "thing.md")).resolves.toEqual({ ok: false, reason: "unknown-type" });
  });

  it("readBrainPageFile sees the ontology file change between two calls", async () => {
    const before = await read("widget", "thing.md");
    await writeOntology([WIDGET_TYPE]);
    const during = await read("widget", "thing.md");
    await fsp.rm(path.join(tmp, "state", "ontology.json"));
    const after = await read("widget", "thing.md");
    expect([before.ok, during.ok, after.ok]).toEqual([false, true, false]);
  });

  it("listBrainPages names a custom type's page when the ontology file holds that type", async () => {
    await writeOntology([WIDGET_TYPE]);
    await expect(listBrainPages({ root: tmp, type: "widget" })).resolves.toEqual({
      ok: true,
      type: "widget",
      pages: [{ name: "thing.md", title: "Thing", firstSummaryLine: "A thing (observed)" }],
      others: 0,
    });
  });

  it("listBrainPages refuses a custom type when there is no ontology file", async () => {
    await expect(listBrainPages({ root: tmp, type: "widget" })).resolves.toEqual({ ok: false, reason: "unknown-type" });
  });

  it("resolveTypeFolder serves a default type when the ontology file cannot be used", async () => {
    await fsp.mkdir(path.join(tmp, "state"), { recursive: true });
    await fsp.writeFile(path.join(tmp, "state", "ontology.json"), "{ not json");
    await expect(resolveTypeFolder({ root: tmp, type: "person" })).resolves.toEqual({ ok: true, typeFolder: await fsp.realpath(path.join(wiki, "person")) });
  });
});

describe("readBrainPageFile", () => {
  it("readBrainPageFile reads a page whose name passes the rule when it sits directly in its type folder", async () => {
    await expect(read("person", "jane-doe.md")).resolves.toEqual({ ok: true, text: JANE, truncated: false });
  });

  it("readBrainPageFile reads a page of another built-in type from that type's folder", async () => {
    await expect(read("company", "acme.md")).resolves.toEqual({ ok: true, text: ACME, truncated: false });
  });

  it("readBrainPageFile refuses a page of a type folder that is not a built-in type as unknown-type", async () => {
    await expect(read("widget", "thing.md")).resolves.toEqual({ ok: false, reason: "unknown-type" });
  });

  it.each(["..", ".", "", "Person", "person/..", "wiki", "../person"])(
    "readBrainPageFile refuses the type %j as unknown-type",
    async (type) => {
      await expect(read(type, "jane-doe.md")).resolves.toEqual({ ok: false, reason: "unknown-type" });
    },
  );

  it.each(["CLAUDE.md", "claude.md", "agents.md", "con.md", "Jane-Doe.md", "jane doe.md", "../company/acme.md", "sub/inner.md", "..", "jane-doe.md/", "jane-doe"])(
    "readBrainPageFile refuses the name %j as invalid-name",
    async (name) => {
      await expect(read("person", name)).resolves.toEqual({ ok: false, reason: "invalid-name" });
    },
  );

  it("readBrainPageFile refuses a page that does not exist as not-found", async () => {
    await expect(read("person", "nobody.md")).resolves.toEqual({ ok: false, reason: "not-found" });
  });

  it("readBrainPageFile refuses a page that is a hard link to a file outside the Zaki folder as outside-type-folder", async () => {
    await fsp.link(path.join(outside, "secret.md"), path.join(wiki, "person", "hard.md"));
    await expect(read("person", "hard.md")).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it("readBrainPageFile reads a page with no other name beside a hard-linked one (control)", async () => {
    await fsp.link(path.join(outside, "secret.md"), path.join(wiki, "person", "hard.md"));
    await expect(read("person", "jane-doe.md")).resolves.toEqual({ ok: true, text: JANE, truncated: false });
  });

  it.runIf(CASE_INSENSITIVE)("readBrainPageFile refuses a name that differs in letter case from the file on disk as not-found (case-insensitive disk only)", async () => {
    await fsp.writeFile(path.join(wiki, "person", "Upper.md"), JANE);
    await expect(read("person", "upper.md")).resolves.toEqual({ ok: false, reason: "not-found" });
  });

  it.runIf(WINDOWS)("readBrainPageFile refuses a type folder that is a junction to a folder outside as outside-type-folder (Windows only)", async () => {
    await fsp.symlink(path.join(outside, "project"), path.join(wiki, "project"), "junction");
    await expect(read("project", "secret.md")).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it.runIf(WINDOWS)("readBrainPageFile refuses a page-named junction to a folder outside as outside-type-folder (Windows only)", async () => {
    await fsp.symlink(path.join(outside, "project"), path.join(wiki, "person", "junction.md"), "junction");
    await expect(read("person", "junction.md")).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it("readBrainPageFile refuses a page of a built-in type whose folder does not exist as not-found", async () => {
    await expect(read("meeting", "jane-doe.md")).resolves.toEqual({ ok: false, reason: "not-found" });
  });

  it("readBrainPageFile refuses a page of a built-in type whose folder is a file as not-found", async () => {
    await expect(read("topic", "jane-doe.md")).resolves.toEqual({ ok: false, reason: "not-found" });
  });

  it("readBrainPageFile refuses a page-named folder as not-a-file", async () => {
    await expect(read("person", "dir.md")).resolves.toEqual({ ok: false, reason: "not-a-file" });
  });

  it.skipIf(POSIX_ONLY)("readBrainPageFile refuses a page-named socket as not-a-file (POSIX only)", async () => {
    const socket = net.createServer();
    await new Promise<void>((resolve) => socket.listen(path.join(wiki, "person", "sock.md"), resolve));
    try {
      await expect(read("person", "sock.md")).resolves.toEqual({ ok: false, reason: "not-a-file" });
    } finally {
      await new Promise((resolve) => socket.close(resolve));
    }
  });

  it.skipIf(POSIX_ONLY)("readBrainPageFile refuses a type folder that is a symlink to a folder outside as outside-type-folder (POSIX only)", async () => {
    await fsp.symlink(path.join(outside, "project"), path.join(wiki, "project"));
    await expect(read("project", "secret.md")).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it.skipIf(POSIX_ONLY)("readBrainPageFile refuses a type folder that is a symlink to another type folder inside as outside-type-folder (POSIX only)", async () => {
    await fsp.symlink(path.join(wiki, "company"), path.join(wiki, "project"));
    await fsp.writeFile(path.join(wiki, "company", "secret.md"), SECRET);
    await expect(read("project", "secret.md")).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it.skipIf(POSIX_ONLY)("readBrainPageFile refuses a wiki folder that is a symlink as outside-type-folder (POSIX only)", async () => {
    const other = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0061-linked-"));
    try {
      await fsp.symlink(wiki, path.join(other, "wiki"));
      await expect(readBrainPageFile({ root: other, type: "person", name: "jane-doe.md" })).resolves.toEqual({
        ok: false,
        reason: "outside-type-folder",
      });
    } finally {
      await fsp.rm(other, { recursive: true, force: true });
    }
  });

  it.skipIf(POSIX_ONLY)("readBrainPageFile reads a page when the Zaki folder itself is reached through a symlink (POSIX only)", async () => {
    const other = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0061-alias-"));
    try {
      await fsp.symlink(tmp, path.join(other, "zaki"));
      await expect(readBrainPageFile({ root: path.join(other, "zaki"), type: "person", name: "jane-doe.md" })).resolves.toEqual({
        ok: true,
        text: JANE,
        truncated: false,
      });
    } finally {
      await fsp.rm(other, { recursive: true, force: true });
    }
  });

  it.skipIf(POSIX_ONLY)("readBrainPageFile refuses a page that is a symlink to a page in a sibling type folder as outside-type-folder (POSIX only)", async () => {
    await fsp.symlink(path.join(wiki, "company", "acme.md"), path.join(wiki, "person", "acme.md"));
    await expect(read("person", "acme.md")).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it.skipIf(POSIX_ONLY)("readBrainPageFile refuses a page that is a symlink to a file outside the Zaki folder as outside-type-folder (POSIX only)", async () => {
    await fsp.symlink(path.join(outside, "secret.md"), path.join(wiki, "person", "secret.md"));
    await expect(read("person", "secret.md")).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it.skipIf(POSIX_ONLY)("readBrainPageFile refuses a page that is a symlink to a page in a nested folder as outside-type-folder (POSIX only)", async () => {
    await fsp.symlink(path.join(wiki, "person", "sub", "inner.md"), path.join(wiki, "person", "inner.md"));
    await expect(read("person", "inner.md")).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it.skipIf(POSIX_ONLY)("readBrainPageFile refuses a type folder swapped for a symlink after a first read as outside-type-folder (POSIX only)", async () => {
    await expect(read("person", "jane-doe.md")).resolves.toEqual({ ok: true, text: JANE, truncated: false });
    await fsp.mkdir(path.join(outside, "person"));
    await fsp.writeFile(path.join(outside, "person", "jane-doe.md"), SECRET);
    await fsp.rename(path.join(wiki, "person"), path.join(tmp, "person-moved"));
    await fsp.symlink(path.join(outside, "person"), path.join(wiki, "person"));
    await expect(read("person", "jane-doe.md")).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it.skipIf(POSIX_ONLY)("readBrainPageFile refuses a symlink swapped in after the real-path check, without following it, as outside-type-folder (POSIX only)", async () => {
    await fsp.symlink(path.join(outside, "secret.md"), path.join(wiki, "person", "swapped.md"));
    // realpath and lstat both report the link's path as a plain file, as if the link arrived after them.
    const realpath = async (p: string) => (path.basename(p) === "swapped.md" ? p : fsp.realpath(p));
    const lstat = async (p: string) => fsp.stat(p, { bigint: true });
    await expect(read("person", "swapped.md", { deps: { realpath, lstat } })).resolves.toEqual({
      ok: false,
      reason: "outside-type-folder",
    });
  });

  it.skipIf(POSIX_ONLY)("readBrainPageFile refuses as not-a-file when a folder is swapped in after the file check (POSIX only)", async () => {
    const lstat = async (p: string) => {
      const real = await fsp.lstat(p, { bigint: true });
      if (path.basename(p) !== "dir.md") return real;
      return { isFile: () => true, isDirectory: () => false, dev: real.dev, ino: real.ino };
    };
    await expect(read("person", "dir.md", { deps: { lstat } })).resolves.toEqual({ ok: false, reason: "not-a-file" });
  });

  it("readBrainPageFile refuses as outside-type-folder when the opened file is not the file that was checked", async () => {
    // The checked identity is another file's, as if the page were replaced between the check and the open.
    const lstat = async (p: string) =>
      path.basename(p) === "jane-doe.md" ? fsp.lstat(path.join(wiki, "company", "acme.md"), { bigint: true }) : fsp.lstat(p, { bigint: true });
    await expect(read("person", "jane-doe.md", { deps: { lstat } })).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it("readBrainPageFile refuses as outside-type-folder when the checked file has the opened file's inode on another device", async () => {
    const lstat = async (p: string) => {
      const real = await fsp.lstat(p, { bigint: true });
      if (path.basename(p) !== "jane-doe.md") return real;
      return { isFile: () => true, isDirectory: () => false, dev: real.dev + 1n, ino: real.ino };
    };
    await expect(read("person", "jane-doe.md", { deps: { lstat } })).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it("readBrainPageFile reads the page when the injected lstat reports the opened file's own identity (control)", async () => {
    const lstat = async (p: string) => fsp.lstat(p, { bigint: true });
    await expect(read("person", "jane-doe.md", { deps: { lstat } })).resolves.toEqual({ ok: true, text: JANE, truncated: false });
  });

  it.skipIf(POSIX_ONLY)("readBrainPageFile refuses as outside-type-folder when the type folder is swapped for a symlink after the open (POSIX only)", async () => {
    await fsp.mkdir(path.join(outside, "person"));
    await fsp.writeFile(path.join(outside, "person", "jane-doe.md"), SECRET);
    const open = async (p: string, flags: number) => {
      const handle = await fsp.open(p, flags);
      await fsp.rename(path.join(wiki, "person"), path.join(tmp, "person-moved"));
      await fsp.symlink(path.join(outside, "person"), path.join(wiki, "person"));
      return handle;
    };
    await expect(read("person", "jane-doe.md", { deps: { open } })).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it.skipIf(POSIX_ONLY)("readBrainPageFile refuses as outside-type-folder when the page is swapped for another file after the open (POSIX only)", async () => {
    const open = async (p: string, flags: number) => {
      const handle = await fsp.open(p, flags);
      await fsp.rename(path.join(wiki, "person", "jane-doe.md"), path.join(wiki, "person", "old.md"));
      await fsp.symlink(path.join(outside, "secret.md"), path.join(wiki, "person", "jane-doe.md"));
      return handle;
    };
    await expect(read("person", "jane-doe.md", { deps: { open } })).resolves.toEqual({ ok: false, reason: "outside-type-folder" });
  });

  it("readBrainPageFile opens the page read-only, without following a link and without blocking", async () => {
    const flags: number[] = [];
    const open = async (p: string, f: number) => {
      flags.push(f);
      return fsp.open(p, f);
    };
    await read("person", "jane-doe.md", { deps: { open } });
    expect(flags).toEqual([constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)]);
  });

  it("readBrainPageFile cuts a page one byte over 256 KiB to exactly 256 KiB and marks it cut", async () => {
    await fsp.writeFile(path.join(wiki, "person", "big.md"), "x".repeat(MAX_BRAIN_PAGE_BYTES + 1));
    await expect(read("person", "big.md")).resolves.toEqual({ ok: true, text: "x".repeat(MAX_BRAIN_PAGE_BYTES), truncated: true });
  });

  it("readBrainPageFile serves a page of exactly 256 KiB whole and unmarked", async () => {
    await fsp.writeFile(path.join(wiki, "person", "full.md"), "y".repeat(MAX_BRAIN_PAGE_BYTES));
    await expect(read("person", "full.md")).resolves.toEqual({ ok: true, text: "y".repeat(MAX_BRAIN_PAGE_BYTES), truncated: false });
  });

  it("readBrainPageFile cuts at the cap it is given and marks the page cut", async () => {
    await expect(read("person", "jane-doe.md", { capBytes: 16 })).resolves.toEqual({ ok: true, text: JANE.slice(0, 16), truncated: true });
  });

  it("readBrainPageFile looks up only the Zaki folder, the type folder and the page, each through its injected realpath", async () => {
    const calls: string[] = [];
    const realpath = async (p: string) => {
      calls.push(p);
      return fsp.realpath(p);
    };
    await read("person", "jane-doe.md", { deps: { realpath } });
    const realPerson = await fsp.realpath(path.join(wiki, "person"));
    const page = path.join(realPerson, "jane-doe.md");
    const firstPass = [tmp, path.join(tmp, "wiki", "person"), page];
    expect(calls).toEqual([...firstPass, ...firstPass]);
  });

  it.each(["//server/share/zaki", "\\\\server\\share\\zaki", "relative/zaki", "/zaki/../etc"])(
    "readBrainPageFile refuses the Zaki folder %j as outside-type-folder before any lookup",
    async (root) => {
      const calls: string[] = [];
      const realpath = async (p: string) => {
        calls.push(p);
        return fsp.realpath(p);
      };
      const result = await readBrainPageFile({ root, type: "person", name: "jane-doe.md", deps: { realpath } });
      expect([result, calls]).toEqual([{ ok: false, reason: "outside-type-folder" }, []]);
    },
  );

  it("readBrainPageFile returns only the error's code, never its message, when a lookup fails", async () => {
    const realpath = async (p: string) => {
      throw Object.assign(new Error(`EACCES: permission denied, realpath '${p}'`), { code: "EACCES" });
    };
    await expect(read("person", "jane-doe.md", { deps: { realpath } })).resolves.toEqual({ ok: false, reason: "unreadable", code: "EACCES" });
  });

  it("readBrainPageFile returns only the error's code, never its message, when the page's own lookup fails", async () => {
    const realpath = async (p: string) => {
      if (path.basename(p) === "jane-doe.md") throw Object.assign(new Error(`EIO: i/o error, realpath '${p}'`), { code: "EIO" });
      return fsp.realpath(p);
    };
    await expect(read("person", "jane-doe.md", { deps: { realpath } })).resolves.toEqual({ ok: false, reason: "unreadable", code: "EIO" });
  });

  it("readBrainPageFile returns the code error when a failing lookup's code is not a system code", async () => {
    const realpath = async () => {
      throw Object.assign(new Error("boom"), { code: "/etc/passwd" });
    };
    await expect(read("person", "jane-doe.md", { deps: { realpath } })).resolves.toEqual({ ok: false, reason: "unreadable", code: "error" });
  });
});

describe("resolveTypeFolder", () => {
  it("resolveTypeFolder returns the type folder's real path when it is a real folder at wiki/<type>", async () => {
    await expect(resolveTypeFolder({ root: tmp, type: "person" })).resolves.toEqual({
      ok: true,
      typeFolder: await fsp.realpath(path.join(wiki, "person")),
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

describe("createReadBrainPageHandler", () => {
  it("the read-page handler reads a page when the input is valid", async () => {
    const { handle } = settingsHandle({});
    const handler = createReadBrainPageHandler({ settings: handle, resolveFolder: resolvingTo(tmp).resolveFolder });
    await expect(handler({ type: "person", name: "jane-doe.md" })).resolves.toEqual({ ok: true, text: JANE, truncated: false });
  });

  it("the read-page handler refuses a type of the right shape that is not built in as unknown-type", async () => {
    const { handle } = settingsHandle({});
    const handler = createReadBrainPageHandler({ settings: handle, resolveFolder: resolvingTo(tmp).resolveFolder });
    await expect(handler({ type: "widget", name: "thing.md" })).resolves.toEqual({ ok: false, reason: "unknown-type" });
  });

  it("the read-page handler passes the folder setting it reads afresh on each call to the folder resolver", async () => {
    const { server, handle } = settingsHandle({ folder: "/sentinel/one" });
    const resolver = resolvingTo(tmp);
    const handler = createReadBrainPageHandler({ settings: handle, resolveFolder: resolver.resolveFolder });
    await handler({ type: "person", name: "jane-doe.md" });
    server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: "/sentinel/two" });
    await handler({ type: "person", name: "jane-doe.md" });
    expect(resolver.calls).toEqual(["/sentinel/one", "/sentinel/two"]);
  });

  it("the read-page handler refuses as settings-invalid with no message when the settings are invalid", async () => {
    const { server, handle } = settingsHandle({});
    server.setSettingsInvalid(ZAKI_SETTINGS_ID, "sentinel-broken");
    const handler = createReadBrainPageHandler({ settings: handle, resolveFolder: resolvingTo(tmp).resolveFolder });
    await expect(handler({ type: "person", name: "jane-doe.md" })).resolves.toEqual({ ok: false, reason: "settings-invalid" });
  });

  it("the read-page handler refuses as settings-invalid with no message when the folder cannot be resolved", async () => {
    const { handle } = settingsHandle({});
    const handler = createReadBrainPageHandler({
      settings: handle,
      resolveFolder: () => ({ ok: false, message: `The folder ${tmp} sentinel` }),
    });
    await expect(handler({ type: "person", name: "jane-doe.md" })).resolves.toEqual({ ok: false, reason: "settings-invalid" });
  });

  it.each([
    { label: "type climbs out", input: { type: "..", name: "jane-doe.md" } },
    { label: "type has a separator", input: { type: "person/sub", name: "inner.md" } },
    { label: "type is upper-case", input: { type: "Person", name: "jane-doe.md" } },
    { label: "name climbs out", input: { type: "person", name: "../company/acme.md" } },
    { label: "name is an instruction file", input: { type: "person", name: "CLAUDE.md" } },
    { label: "name is a device name", input: { type: "person", name: "con.md" } },
    { label: "name is not a string", input: { type: "person", name: 7 } },
    { label: "name is missing", input: { type: "person" } },
    { label: "input has an extra key", input: { type: "person", name: "jane-doe.md", root: "/" } },
  ])("the read-page handler throws before reading the settings when the $label", async ({ input }) => {
    const { handle } = settingsHandle({});
    const resolver = resolvingTo(tmp);
    await expect(createReadBrainPageHandler({ settings: handle, resolveFolder: resolver.resolveFolder })(input)).rejects.toThrow();
    expect(resolver.calls).toEqual([]);
  });
});

describe("server registration of brain.page.read", () => {
  let paseoHome: SyntheticPaseoHome;
  beforeEach(() => {
    paseoHome = stubPaseoHome();
  });
  afterEach(() => {
    paseoHome.restore();
  });

  it("the registered brain.page.read handler reads a page through setup's folder resolver", async () => {
    const server = createFakeServer();
    contribute(server);
    server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: tmp });
    const handler = server.handlers.get("brain.page.read")?.handler as (input: unknown) => Promise<unknown>;
    await expect(handler({ type: "person", name: "jane-doe.md" })).resolves.toEqual({ ok: true, text: JANE, truncated: false });
  });

  it("the registered brain.page.read handler refuses a relative folder setting with no message", async () => {
    const server = createFakeServer();
    contribute(server);
    server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: "relative-zaki" });
    const handler = server.handlers.get("brain.page.read")?.handler as (input: unknown) => Promise<unknown>;
    await expect(handler({ type: "person", name: "jane-doe.md" })).resolves.toEqual({ ok: false, reason: "settings-invalid" });
  });

  it("contribute registers the brainPageReadRpc contract under brain.page.read when the server loads", () => {
    const server = createFakeServer();
    contribute(server);
    expect(server.handlers.get("brain.page.read")?.contract).toBe(brainPageReadRpc);
  });
});
