// ONB-3, FLD-2, FLD-7 (BT-5/T-0111): the one writer that adds a custom type. Real temporary folders
// with synthetic content only. An add makes wiki/{id}/, appends the type to state/ontology.json and
// writes ontology.md from the reader's list, through setup's FLD-7 rule: a page the plugin wrote is
// replaced, a hand-edited page is kept and the new text goes to ontology.md.zaki-new. A refusal names
// its reason and changes nothing in the Zaki folder.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nodeIo, runSetup, setupStatus } from "../setup";
import { TEMPLATES } from "../templates/registry";
import { addCustomType, nodeOntologyWriterFs, type OntologyWriterFs } from "./write";

/** Links need privileges on Windows; these arms run on macOS and Linux only. */
const posixIt = it.skipIf(process.platform === "win32");

const DEAL = { id: "deal", heading: "Deals", description: "A sale he is working on, with its buyer and stage" };
const VENDOR = { id: "vendor", heading: "Vendors", description: "A supplier the business buys from" };
const DEAL_ROW = "- `Deals` (`deal`): `A sale he is working on, with its buyer and stage`. Pages live in `wiki/deal/`.";
const VENDOR_ROW = "- `Vendors` (`vendor`): `A supplier the business buys from`. Pages live in `wiki/vendor/`.";

const PAGE_TOP = "# Ontology\n\nThe kinds of things this brain keeps one page for.\n\n";
const DEFAULT_ROWS = [
  "- **person**: someone the user works with or hears from. Pages live in `wiki/person/`.",
  "- **company**: an organisation: a firm, a fund, a portfolio company, a supplier. Pages live in `wiki/company/`.",
  "- **project**: a piece of work with a goal, people and a timeline. Pages live in `wiki/project/`.",
  "- **meeting**: a meeting or call that took place or is planned. Pages live in `wiki/meeting/`.",
  "- **topic**: a subject that comes up across sources. Pages live in `wiki/topic/`.",
  "- **decision**: a choice that was made, with who made it and why. Pages live in `wiki/decision/`.",
];
/** ontology.md as the plugin writes it (version 2) for these custom rows: an independent literal. */
const page = (rows: string[]) => `<!-- zaki-template: ontology.md v2 -->\n${PAGE_TOP}${[...DEFAULT_ROWS, ...rows].join("\n")}\n`;
/** ontology.md as BT-1..BT-4 setup wrote it (template version 1). */
const V1_PAGE = `<!-- zaki-template: ontology.md v1 -->\n${PAGE_TOP}${DEFAULT_ROWS.join("\n")}\n`;

let tmp: string;
let zaki: string;

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zaki-t0111-write-")));
  zaki = path.join(tmp, "Zaki");
  fs.mkdirSync(zaki);
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const at = (rel: string) => path.join(zaki, ...rel.split("/"));
/** A file's text, or "<missing>", so a file the subject failed to write fails an assertion rather than the read. */
const read = (rel: string) => (fs.existsSync(at(rel)) ? fs.readFileSync(at(rel), "utf8") : "<missing>");
const ontologyJson = () => (fs.existsSync(at("state/ontology.json")) ? JSON.parse(read("state/ontology.json")) : "<missing>");
const isFolder = (rel: string) => fs.existsSync(at(rel)) && fs.lstatSync(at(rel)).isDirectory();

/** Every entry below the temporary root, folders ending in "/", with each file's bytes and mtime. */
function snapshot(): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of fs.readdirSync(d).sort()) {
      const full = path.join(d, name);
      const rel = path.relative(tmp, full).split(path.sep).join("/");
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) out.push(`${rel} -> ${fs.readlinkSync(full)}`);
      else if (st.isDirectory()) {
        out.push(`${rel}/`);
        walk(full);
      } else out.push(`${rel} ${sha256(fs.readFileSync(full))} ${st.mtimeMs}`);
    }
  };
  walk(tmp);
  return out;
}

async function setUp(): Promise<void> {
  const result = await runSetup(zaki);
  if (result.state !== "ok") throw new Error(`setup did not succeed: ${JSON.stringify(result)}`);
}

/** Writes the ontology file directly, in the reader's contract shape, and makes each type's folder. */
function writeTypes(types: { id: string; heading: string; description: string }[]): void {
  fs.writeFileSync(at("state/ontology.json"), JSON.stringify({ schema: 1, types }, null, 2) + "\n");
  for (const type of types) fs.mkdirSync(at(`wiki/${type.id}`), { recursive: true });
}

const sixTypes = () =>
  ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"].map((id) => ({ id, heading: id.toUpperCase(), description: `The ${id} things` }));

describe("addCustomType adds a type (ONB-3)", () => {
  it("adding deal makes wiki/deal/, writes it to the ontology file and lists it in ontology.md", async () => {
    await setUp();
    const result = await addCustomType(zaki, DEAL);
    expect([result, isFolder("wiki/deal"), ontologyJson(), read("ontology.md")]).toEqual([
      { state: "added", type: DEAL, types: [DEAL], page: "written" },
      true,
      { schema: 1, types: [DEAL] },
      page([DEAL_ROW]),
    ]);
  });

  it("a second add keeps the first type and lists both in the order he accepted them", async () => {
    await setUp();
    await addCustomType(zaki, DEAL);
    const result = await addCustomType(zaki, VENDOR);
    expect([result, ontologyJson(), read("ontology.md")]).toEqual([
      { state: "added", type: VENDOR, types: [DEAL, VENDOR], page: "written" },
      { schema: 1, types: [DEAL, VENDOR] },
      page([DEAL_ROW, VENDOR_ROW]),
    ]);
  });

  it("the add records the page it wrote in state/templates.json (FLD-7)", async () => {
    await setUp();
    await addCustomType(zaki, DEAL);
    expect(JSON.parse(read("state/templates.json")).files["ontology.md"]).toEqual({ version: 2, sha256: sha256(page([DEAL_ROW])) });
  });

  it("an add keeps a plain folder already at wiki/deal and everything in it", async () => {
    await setUp();
    fs.mkdirSync(at("wiki/deal"));
    fs.writeFileSync(at("wiki/deal/Acme.md"), "# Acme\n");
    const result = await addCustomType(zaki, DEAL);
    expect([result.state, read("wiki/deal/Acme.md"), ontologyJson()]).toEqual(["added", "# Acme\n", { schema: 1, types: [DEAL] }]);
  });

  it("the sixth type is added when five exist", async () => {
    await setUp();
    writeTypes(sixTypes().slice(0, 5));
    const result = await addCustomType(zaki, DEAL);
    expect([result.state, ontologyJson().types?.length]).toEqual(["added", 6]);
  });

  it("two adds at once both land, in the order they were called", async () => {
    await setUp();
    const results = await Promise.all([addCustomType(zaki, DEAL), addCustomType(zaki, VENDOR)]);
    expect([results.map((r) => r.state), ontologyJson(), read("ontology.md")]).toEqual([
      ["added", "added"],
      { schema: 1, types: [DEAL, VENDOR] },
      page([DEAL_ROW, VENDOR_ROW]),
    ]);
  });
});

describe("addCustomType writes ontology.md by FLD-7's rule (ONB-3, FLD-7)", () => {
  it("replaces a version 1 ontology.md that setup wrote and recorded", async () => {
    const v1 = { ...TEMPLATES, files: TEMPLATES.files.map((f) => (f.path === "ontology.md" ? { path: f.path, version: 1, content: V1_PAGE } : f)) };
    const first = await runSetup(zaki, v1);
    const result = await addCustomType(zaki, DEAL);
    expect([first.state, result, read("ontology.md")]).toEqual(["ok", { state: "added", type: DEAL, types: [DEAL], page: "written" }, page([DEAL_ROW])]);
  });

  it("keeps a hand-edited ontology.md, writes ontology.md.zaki-new and setup lists it", async () => {
    await setUp();
    fs.writeFileSync(at("ontology.md"), "# My own types\n");
    const result = await addCustomType(zaki, DEAL);
    expect([result, read("ontology.md"), read("ontology.md.zaki-new"), await setupStatus(zaki)]).toEqual([
      { state: "added", type: DEAL, types: [DEAL], page: "new-beside" },
      "# My own types\n",
      page([DEAL_ROW]),
      { state: "ok", folder: zaki, setUp: true, upToDate: true, pendingNew: ["ontology.md.zaki-new"] },
    ]);
  });

  // T-0111 RT1 S1: once the ontology file holds the type the answer is "added", never "failed", so a
  // caller never offers a retry that would answer "exists".
  it("a page write that fails after the ontology file is saved answers added with page failed, and the next setup writes the page", async () => {
    await setUp();
    const pageBefore = read("ontology.md");
    const failing = { ...nodeIo, rename: async () => Promise.reject(Object.assign(new Error("no"), { code: "EIO" })) };
    const result = await addCustomType(zaki, DEAL, { io: failing });
    const afterAdd = [ontologyJson(), read("ontology.md") === pageBefore];
    const rerun = await runSetup(zaki);
    expect([result.state, result.state === "added" && result.page, result.state === "added" && result.types, afterAdd, rerun.state, read("ontology.md")]).toEqual([
      "added",
      "failed",
      [DEAL],
      [{ schema: 1, types: [DEAL] }, true],
      "ok",
      page([DEAL_ROW]),
    ]);
  });

  it("the page-failed answer's message says the type was added and the next setup writes the page", async () => {
    await setUp();
    const failing = { ...nodeIo, rename: async () => Promise.reject(Object.assign(new Error("no"), { code: "EIO" })) };
    const result = await addCustomType(zaki, DEAL, { io: failing });
    expect(result.state === "added" && result.page === "failed" && result.message).toBe(
      "Zaki added the type but could not write ontology.md: Setup stopped while writing ontology.md (EIO). Run it again to finish. The next setup writes it.",
    );
  });

  it("an ontology file that reads back wrong after it is saved answers added with page failed, leaving the page alone", async () => {
    await setUp();
    const pageBefore = read("ontology.md");
    let saved = false;
    const garbling: OntologyWriterFs = {
      ...nodeOntologyWriterFs,
      rename: async (from, to) => {
        await nodeOntologyWriterFs.rename(from, to);
        saved = true;
      },
      readFileNoFollow: async (file, maxBytes) =>
        saved && path.basename(file) === "ontology.json" ? { isFile: true, nlink: 1, bytes: Buffer.from("{") } : nodeOntologyWriterFs.readFileNoFollow(file, maxBytes),
    };
    const result = await addCustomType(zaki, DEAL, { fs: garbling });
    expect([saved, result, ontologyJson(), read("ontology.md") === pageBefore]).toEqual([
      true,
      {
        state: "added",
        type: DEAL,
        types: [DEAL],
        page: "failed",
        message: "Zaki added the type but could not write ontology.md: it could not read the list of types back. The next setup writes it.",
      },
      { schema: 1, types: [DEAL] },
      true,
    ]);
  });
});

describe("addCustomType refuses and changes nothing (ONB-3, ONB-2)", () => {
  it.each([
    ["invalid-id", { ...DEAL, id: "Deal" }],
    ["invalid-id", { ...DEAL, id: "d" }],
    ["invalid-id", "deal"],
    ["invalid-id", { ...DEAL, extra: true }],
    ["reserved-id", { ...DEAL, id: "claude" }],
    ["reserved-id", { ...DEAL, id: "con" }],
    ["exists", { ...DEAL, id: "person" }],
    ["exists", { ...VENDOR, id: "vendor" }],
    ["bad-heading", { ...DEAL, heading: "Deals\nand more" }],
    ["bad-heading", { ...DEAL, heading: " " }],
    ["bad-description", { ...DEAL, description: "x".repeat(201) }],
  ])("refuses with %s for %j", async (reason, candidate) => {
    await setUp();
    writeTypes([VENDOR]);
    const before = snapshot();
    const result = await addCustomType(zaki, candidate);
    expect([result.state, result.state === "refused" && result.reason, snapshot()]).toEqual(["refused", reason, before]);
  });

  it("refuses a seventh type with too-many", async () => {
    await setUp();
    writeTypes(sixTypes());
    const before = snapshot();
    const result = await addCustomType(zaki, DEAL);
    expect([result.state === "refused" && result.reason, snapshot()]).toEqual(["too-many", before]);
  });

  it("refuses with ontology-unreadable when the ontology file does not parse, keeping it", async () => {
    await setUp();
    fs.writeFileSync(at("state/ontology.json"), "{ broken");
    const before = snapshot();
    const result = await addCustomType(zaki, DEAL);
    expect([result.state === "refused" && result.reason, snapshot()]).toEqual(["ontology-unreadable", before]);
  });

  it("refuses with folder-blocked when a file is at wiki/deal", async () => {
    await setUp();
    fs.writeFileSync(at("wiki/deal"), "a file\n");
    const before = snapshot();
    const result = await addCustomType(zaki, DEAL);
    expect([result.state === "refused" && result.reason, snapshot()]).toEqual(["folder-blocked", before]);
  });

  posixIt("refuses with folder-blocked when wiki/deal is a link to a folder inside wiki (POSIX only)", async () => {
    await setUp();
    fs.symlinkSync(at("wiki/topic"), at("wiki/deal"));
    const before = snapshot();
    const result = await addCustomType(zaki, DEAL);
    expect([result.state === "refused" && result.reason, snapshot()]).toEqual(["folder-blocked", before]);
  });

  posixIt("refuses with folder-blocked when wiki is a link to a folder inside the Zaki folder (POSIX only)", async () => {
    await setUp();
    fs.renameSync(at("wiki"), at("projects/wiki"));
    fs.symlinkSync(at("projects/wiki"), at("wiki"));
    const before = snapshot();
    const result = await addCustomType(zaki, DEAL);
    expect([result.state === "refused" && result.reason, snapshot()]).toEqual(["folder-blocked", before]);
  });

  posixIt("refuses with page-blocked when ontology.md is a link, making no folder (POSIX only)", async () => {
    await setUp();
    fs.renameSync(at("ontology.md"), at("know-how/ontology.md"));
    fs.symlinkSync(at("know-how/ontology.md"), at("ontology.md"));
    const before = snapshot();
    const result = await addCustomType(zaki, DEAL);
    expect([result.state === "refused" && result.reason, snapshot()]).toEqual(["page-blocked", before]);
  });
});

describe("addCustomType's link checks without links on disk (the Windows twins)", () => {
  /** A file system whose lstat reports a link at `linkAt`, and which records every write it is asked for. */
  function fakeFs(linkAt: string): { fs: OntologyWriterFs; writes: string[] } {
    const writes: string[] = [];
    const record = (name: string) => async (...args: unknown[]) => {
      writes.push(`${name} ${String(args[0])}`);
    };
    return {
      writes,
      fs: {
        ...nodeOntologyWriterFs,
        lstatKind: async (target) => (path.relative(fs.realpathSync.native(zaki), target) === linkAt ? "link" : nodeOntologyWriterFs.lstatKind(target)),
        mkdirOne: record("mkdirOne"),
        mkdir: record("mkdir"),
        writeFile: record("writeFile"),
        rename: record("rename"),
        unlink: record("unlink"),
        appendFile: record("appendFile"),
      },
    };
  }

  it("refuses with folder-blocked when lstat reports wiki/deal as a link, writing nothing", async () => {
    await setUp();
    const fake = fakeFs(path.join("wiki", "deal"));
    const before = snapshot();
    const result = await addCustomType(zaki, DEAL, { fs: fake.fs });
    expect([result.state === "refused" && result.reason, fake.writes, snapshot()]).toEqual(["folder-blocked", [], before]);
  });

  /** The real file system, but realpath answers `elsewhere` for the entry at `rel` (a reparse point lstat calls a folder). */
  function realpathElsewhere(rel: string, elsewhere: string): OntologyWriterFs {
    return {
      ...nodeOntologyWriterFs,
      realpath: async (target) => (path.relative(fs.realpathSync.native(zaki), target) === rel ? elsewhere : nodeOntologyWriterFs.realpath(target)),
    };
  }

  it("refuses with folder-blocked when wiki is a folder by lstat but its real path is elsewhere", async () => {
    await setUp();
    const before = snapshot();
    const result = await addCustomType(zaki, DEAL, { fs: realpathElsewhere("wiki", path.join(tmp, "elsewhere")) });
    expect([result.state === "refused" && result.reason, snapshot()]).toEqual(["folder-blocked", before]);
  });

  it("refuses with folder-blocked when wiki/deal is a folder by lstat but its real path is elsewhere", async () => {
    await setUp();
    fs.mkdirSync(at("wiki/deal"));
    const before = snapshot();
    const result = await addCustomType(zaki, DEAL, { fs: realpathElsewhere(path.join("wiki", "deal"), path.join(tmp, "elsewhere", "deal")) });
    expect([result.state === "refused" && result.reason, snapshot()]).toEqual(["folder-blocked", before]);
  });

  it("refuses with folder-blocked when a link takes wiki/deal between the check and the mkdir", async () => {
    await setUp();
    let raced = false;
    const racing: OntologyWriterFs = {
      ...nodeOntologyWriterFs,
      mkdirOne: async () => {
        raced = true;
        throw Object.assign(new Error("exists"), { code: "EEXIST" });
      },
      lstatKind: async (target) => (raced && path.basename(target) === "deal" ? "link" : nodeOntologyWriterFs.lstatKind(target)),
    };
    const before = snapshot();
    const result = await addCustomType(zaki, DEAL, { fs: racing });
    expect([raced, result.state === "refused" && result.reason, snapshot()]).toEqual([true, "folder-blocked", before]);
  });

  it("writes no ontology file when state/ stops being the Zaki folder's own after the folder is made", async () => {
    await setUp();
    let made = false;
    const swapping: OntologyWriterFs = {
      ...nodeOntologyWriterFs,
      mkdirOne: async (dir) => {
        made = true;
        await nodeOntologyWriterFs.mkdirOne(dir);
      },
      // A folder inside the Zaki folder, so only the writer's own real-path check (not the store's inside check) refuses it.
      realpath: async (target) =>
        made && path.basename(target) === "state" ? path.join(fs.realpathSync.native(zaki), "wiki", "topic") : nodeOntologyWriterFs.realpath(target),
    };
    const result = await addCustomType(zaki, DEAL, { fs: swapping });
    expect([made, result.state, ontologyJson(), read("ontology.md")]).toEqual([true, "failed", "<missing>", page([])]);
  });

  it("refuses with folder-blocked when lstat reports wiki as a link, writing nothing", async () => {
    await setUp();
    const fake = fakeFs("wiki");
    const before = snapshot();
    const result = await addCustomType(zaki, DEAL, { fs: fake.fs });
    expect([result.state === "refused" && result.reason, fake.writes, snapshot()]).toEqual(["folder-blocked", [], before]);
  });
});
