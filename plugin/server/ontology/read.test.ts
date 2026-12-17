// ONB-1, ONB-2 (BT-5/T-0110): the one server reader of the type list. Real temporary folders with
// synthetic content only. No file gives the defaults; a valid file gives the defaults then his custom
// types in the file's order; anything else gives the defaults only, whole. The reader reads afresh on
// every call. The compile judge, given the reader's answer, may write in a custom type's folder only
// while the file holds that type. A registry pin keeps every production consumer on the reader.
import { link, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { judgeCompilePermission } from "../compile/permission";
import { fakePermissionRequest } from "../testing/fake-paseo";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { DEFAULT_TYPE_IDS, MAX_ONTOLOGY_FILE_BYTES, readOntology, readTypeIds } from "./read";

const DEFAULTS = ["person", "company", "project", "meeting", "topic", "decision"];
const DEAL = { id: "deal", heading: "Deals", description: "A sale he is working on, with its buyer and stage" };
const VENDOR = { id: "vendor", heading: "Vendors", description: "A supplier the business buys from" };
const RUN_ID = "20261205T100000Z-00000001";
const ALLOW = { allow: true };
const WRITE_REFUSED = {
  allow: false,
  reason:
    "the session asked to use Write on a file that is not a brain page, the index, wiki/more.md or wiki/duplicates.md, which a compile is never allowed; the run was stopped",
};

/** Links need privileges on Windows; these arms run on macOS and Linux only. */
const posixIt = it.skipIf(process.platform === "win32");

let root: string;
let zaki: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0110-ontology-"));
  zaki = path.join(root, "Zaki");
  for (const type of [...DEFAULTS, "deal"]) await mkdir(path.join(zaki, "wiki", type), { recursive: true });
  await mkdir(path.join(zaki, "state"), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const ontologyPath = () => path.join(zaki, "state", "ontology.json");
const writeOntology = (value: unknown) => writeFile(ontologyPath(), JSON.stringify(value));
const DEFAULTS_ONLY = (status: string) => ({ status, ids: DEFAULTS, custom: [] });

describe("readOntology (ONB-1)", () => {
  it("DEFAULT_TYPE_IDS is the six default types in order", () => {
    expect(DEFAULT_TYPE_IDS).toEqual(DEFAULTS);
  });

  it("readOntology answers the defaults with status no-file when there is no ontology file", async () => {
    expect(await readOntology(zaki)).toEqual(DEFAULTS_ONLY("no-file"));
  });

  it("readOntology answers the defaults with status no-file when there is no state folder", async () => {
    await rm(path.join(zaki, "state"), { recursive: true });
    expect(await readOntology(zaki)).toEqual(DEFAULTS_ONLY("no-file"));
  });

  it("readOntology answers the defaults then the custom types in the file's order when the file is valid", async () => {
    await writeOntology({ schema: 1, types: [VENDOR, DEAL] });
    expect(await readOntology(zaki)).toEqual({ status: "valid", ids: [...DEFAULTS, "vendor", "deal"], custom: [VENDOR, DEAL] });
  });

  it("readOntology sees a changed file on the next call", async () => {
    await writeOntology({ schema: 1, types: [DEAL] });
    const first = await readTypeIds(zaki);
    await writeOntology({ schema: 1, types: [DEAL, VENDOR] });
    const second = await readTypeIds(zaki);
    await rm(ontologyPath());
    const third = await readTypeIds(zaki);
    expect([first, second, third]).toEqual([[...DEFAULTS, "deal"], [...DEFAULTS, "deal", "vendor"], DEFAULTS]);
  });
});

describe("readOntology gives the defaults only, whole, for a file it cannot use (ONB-2)", () => {
  it.each([
    ["text that is not JSON", "{ not json"],
    ["an empty file", ""],
    ["one good entry and one bad entry", JSON.stringify({ schema: 1, types: [DEAL, { ...VENDOR, id: "Vendor" }] })],
    ["a custom id equal to a default", JSON.stringify({ schema: 1, types: [DEAL, { ...VENDOR, id: "person" }] })],
    ["a seventh type", JSON.stringify({ schema: 1, types: ["aa", "bb", "cc", "dd", "ee", "ff", "gg"].map((id) => ({ ...DEAL, id })) })],
  ])("readOntology answers the defaults with status unreadable for %s", async (_label, text) => {
    await writeFile(ontologyPath(), text);
    expect(await readOntology(zaki)).toEqual(DEFAULTS_ONLY("unreadable"));
  });

  it("readOntology answers the defaults with status unreadable for a valid file over the size cap", async () => {
    const valid = JSON.stringify({ schema: 1, types: [DEAL] });
    await writeFile(ontologyPath(), valid + " ".repeat(MAX_ONTOLOGY_FILE_BYTES + 1 - valid.length));
    expect(await readOntology(zaki)).toEqual(DEFAULTS_ONLY("unreadable"));
  });

  it("readOntology reads a valid file of exactly the size cap", async () => {
    const valid = JSON.stringify({ schema: 1, types: [DEAL] });
    await writeFile(ontologyPath(), valid + " ".repeat(MAX_ONTOLOGY_FILE_BYTES - valid.length));
    expect((await readOntology(zaki)).status).toBe("valid");
  });

  it("readOntology answers the defaults with status unreadable when the file's name holds a folder", async () => {
    await mkdir(ontologyPath());
    expect(await readOntology(zaki)).toEqual(DEFAULTS_ONLY("unreadable"));
  });

  it("readOntology answers the defaults with status unreadable for a Zaki folder that is not a full path", async () => {
    expect(await readOntology("Zaki")).toEqual(DEFAULTS_ONLY("unreadable"));
  });

  posixIt("readOntology answers the defaults with status unreadable for a Zaki folder written with two leading separators (POSIX only)", async () => {
    // path.join turns "//" into "/" on macOS and Linux, so only the folder's own text can refuse it.
    await writeOntology({ schema: 1, types: [DEAL] });
    expect(await readOntology("/" + zaki)).toEqual(DEFAULTS_ONLY("unreadable"));
  });

  posixIt("readOntology answers the defaults with status unreadable when the file is a link to a valid file (POSIX only)", async () => {
    const elsewhere = path.join(zaki, "wiki", "deal", "ontology.json");
    await writeFile(elsewhere, JSON.stringify({ schema: 1, types: [DEAL] }));
    await symlink(elsewhere, ontologyPath());
    expect(await readOntology(zaki)).toEqual(DEFAULTS_ONLY("unreadable"));
  });

  // Windows has no O_NOFOLLOW, so there the lstat before the open is the reader's only link guard (T-0110 RT S1).
  it("readOntology answers the defaults with status unreadable when lstat reports the file as a link (the Windows twin)", async () => {
    await writeOntology({ schema: 1, types: [DEAL] });
    const linkFs: StoreFs = {
      ...nodeStoreFs,
      lstat: async (file) => (path.basename(file) === "ontology.json" ? { isFile: () => false, nlink: 1 } : nodeStoreFs.lstat(file)),
    };
    expect([await readOntology(zaki, linkFs), (await readOntology(zaki)).status]).toEqual([DEFAULTS_ONLY("unreadable"), "valid"]);
  });

  posixIt("readOntology answers the defaults with status unreadable when the file has a second name (POSIX only)", async () => {
    await writeOntology({ schema: 1, types: [DEAL] });
    await link(ontologyPath(), path.join(zaki, "wiki", "deal", "copy.json"));
    expect(await readOntology(zaki)).toEqual(DEFAULTS_ONLY("unreadable"));
  });

  posixIt("readOntology answers the defaults with status unreadable when state is a link to a folder inside the Zaki folder (POSIX only)", async () => {
    // wiki/ is a folder a session may write: a state/ that leads there must never widen the list.
    await rm(path.join(zaki, "state"), { recursive: true });
    const sessionWritable = path.join(zaki, "wiki", "deal");
    await writeFile(path.join(sessionWritable, "ontology.json"), JSON.stringify({ schema: 1, types: [DEAL] }));
    await symlink(sessionWritable, path.join(zaki, "state"));
    expect(await readOntology(zaki)).toEqual(DEFAULTS_ONLY("unreadable"));
  });

  posixIt("readOntology answers the defaults with status unreadable when state is a link to a folder outside the Zaki folder (POSIX only)", async () => {
    await rm(path.join(zaki, "state"), { recursive: true });
    const outside = path.join(root, "outside-state");
    await mkdir(outside);
    await writeFile(path.join(outside, "ontology.json"), JSON.stringify({ schema: 1, types: [DEAL] }));
    await symlink(outside, path.join(zaki, "state"));
    expect(await readOntology(zaki)).toEqual(DEFAULTS_ONLY("unreadable"));
  });

  posixIt("readOntology reads the file when the Zaki folder itself is reached through a link (POSIX only)", async () => {
    // The control for the arm above: only a link at state/ is refused, not a linked Zaki folder path.
    await writeOntology({ schema: 1, types: [DEAL] });
    const linked = path.join(root, "linked-zaki");
    await symlink(zaki, linked);
    expect((await readOntology(linked)).ids).toEqual([...DEFAULTS, "deal"]);
  });
});

describe("the compile judge given the reader's answer (ONB-1)", () => {
  async function judgeDealWrite(): Promise<unknown> {
    await mkdir(path.join(zaki, "compile-runs", RUN_ID), { recursive: true });
    const types = await readTypeIds(zaki);
    const request = fakePermissionRequest("Write", { kind: "tool", input: { file_path: path.join(zaki, "wiki", "deal", "acme.md"), content: "x" } });
    return judgeCompilePermission(request, { zakiFolder: zaki, types, runId: RUN_ID });
  }

  it("judgeCompilePermission approves a write to wiki/deal/acme.md when the ontology file holds deal", async () => {
    await writeOntology({ schema: 1, types: [DEAL] });
    expect(await judgeDealWrite()).toEqual(ALLOW);
  });

  it("judgeCompilePermission refuses a write to wiki/deal/acme.md when there is no ontology file", async () => {
    expect(await judgeDealWrite()).toEqual(WRITE_REFUSED);
  });

  it("judgeCompilePermission refuses a write to wiki/deal/acme.md when the ontology file holds deal beside an invalid entry", async () => {
    await writeOntology({ schema: 1, types: [DEAL, { ...VENDOR, id: "con" }] });
    expect(await judgeDealWrite()).toEqual(WRITE_REFUSED);
  });
});

// The registry pin: every production consumer of the type list takes the reader's answer. A file that
// names DEFAULT_TYPES directly keeps the built-in list whatever the ontology file says.
const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Whether source text names the identifier (not a longer one that starts with it). */
function namesIdentifier(text: string, identifier: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9_$])${identifier}(?![A-Za-z0-9_$])`).test(text);
}

/** Every production source file of the plugin (no tests, no node_modules), as paths relative to plugin/. */
async function productionFiles(dir = PLUGIN_DIR): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await productionFiles(full)));
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(path.relative(PLUGIN_DIR, full).split(path.sep).join("/"));
  }
  return out.sort();
}

async function filesNaming(identifier: string): Promise<string[]> {
  const found: string[] = [];
  for (const file of await productionFiles()) {
    if (namesIdentifier(await readFile(path.join(PLUGIN_DIR, ...file.split("/")), "utf8"), identifier)) found.push(file);
  }
  return found;
}

describe("no production consumer takes the built-in type list directly (ONB-1)", () => {
  it("namesIdentifier finds an import of DEFAULT_TYPES and not a longer name that starts with it", () => {
    expect([
      namesIdentifier('import { DEFAULT_TYPES } from "../templates/ontology";', "DEFAULT_TYPES"),
      namesIdentifier("const x = DEFAULT_TYPES.map(f);", "DEFAULT_TYPES"),
      namesIdentifier("const DEFAULT_TYPES_X = 1; MY_DEFAULT_TYPES;", "DEFAULT_TYPES"),
      namesIdentifier("export const DEFAULT_TYPE_IDS = [];", "DEFAULT_TYPES"),
    ]).toEqual([true, true, false, false]);
  });

  it("the scan reads the plugin's production files from both halves and the shared code", async () => {
    const files = await productionFiles();
    expect(["index.server.ts", "index.client.tsx", "shared/ontology.ts", "server/compile/run.ts", "client/brain-view.tsx"].every((f) => files.includes(f))).toBe(true);
    expect(files.some((f) => f.endsWith(".test.ts"))).toBe(false);
  });

  it("only the definition and the reader name DEFAULT_TYPES", async () => {
    expect(await filesNaming("DEFAULT_TYPES")).toEqual([
      "server/ontology/read.ts", // the reader
      "server/templates/ontology.ts", // where the list is defined
    ]);
  });

  it("no production file names BRAIN_TYPES, the brain reader's old copy of the list", async () => {
    expect(await filesNaming("BRAIN_TYPES")).toEqual([]);
  });

  it("the BRAIN_TYPES scan finds a name the plugin does use (its positive control)", async () => {
    expect(await filesNaming("DEFAULT_TYPE_HEADINGS")).toEqual(["server/brain/types-list.ts", "shared/ontology.ts"]);
  });

  // ONB-5 (BT-5/T-0113): the brain view takes its types from brain.types.list, never its own copy.
  it("no production file names BRAIN_VIEW_TYPES, the client's old copy of the list", async () => {
    expect(await filesNaming("BRAIN_VIEW_TYPES")).toEqual([]);
  });
});
