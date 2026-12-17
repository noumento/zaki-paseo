// STY-1, FLD-2 (BT-5h/T-0224): the style store is the only writer of know-how/style.md and
// know-how/style/people/{slug}.md. It writes a people file only for a slug naming an existing person page, rebuilds
// the People index from the people files present after every write, and refuses any link at know-how/,
// know-how/style/, know-how/style/people/ or the files themselves. Synthetic folders only.
import fs, { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyStyleSections, serializePeopleFile, serializeStyleFile, STYLE_CAPS, type StyleFile } from "../../shared/style";
import { listPeopleFiles, readPeopleFile, readStyle, removePeopleFile, replaceStyleSections, writePeopleFile } from "./store";

const POSIX_ONLY = process.platform === "win32";

/** Whether this machine's temp disk ignores letter case (the macOS default, Windows), probed once before the tests. */
const CASE_INSENSITIVE = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zaki-t0224-case-"));
  try {
    fs.writeFileSync(path.join(dir, "CaseProbe"), "");
    return fs.existsSync(path.join(dir, "caseprobe"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

const E1 = "e-0123456789ab";
const E2 = "e-00000000000b";
const ANA = `- Writes to her in Portuguese. [${E1}]`;
const JANE = `- First names, no greeting. [${E2}]`;
const BASE = `- Short replies. [${E1}]`;

let tmp: string;
let root: string;
let outside: string;

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0224-style-"));
  root = path.join(tmp, "Zaki");
  outside = path.join(tmp, "outside");
  await fsp.mkdir(path.join(root, "know-how", "style", "people"), { recursive: true });
  await fsp.mkdir(path.join(root, "wiki", "person"), { recursive: true });
  await fsp.mkdir(outside);
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

const at = (...parts: string[]) => path.join(root, ...parts);
const styleText = () => fsp.readFile(at("know-how", "style.md"), "utf8");
const personPage = (slug: string) => fsp.writeFile(at("wiki", "person", slug + ".md"), `---\ntype: person\ntitle: ${slug}\n---\n`);
const exists = (file: string) => fsp.lstat(file).then(() => true, () => false);

/** Every entry under a folder with its kind and bytes (a link by its target, never followed). */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(rel: string) {
    for (const name of (await fsp.readdir(path.join(dir, rel))).sort()) {
      const relName = rel === "" ? name : `${rel}/${name}`;
      const full = path.join(dir, relName);
      const stats = await fsp.lstat(full);
      if (stats.isSymbolicLink()) out[relName] = "link:" + (await fsp.readlink(full));
      else if (stats.isDirectory()) {
        out[relName + "/"] = "dir";
        await walk(relName);
      } else out[relName] = await fsp.readFile(full, "utf8");
    }
  }
  await walk("");
  return out;
}

describe("STY-1: people files are written only for an existing person page", () => {
  it("writePeopleFile for a slug with no person page is refused and nothing is written", async () => {
    await personPage("jane-doe");
    const before = await snapshot(root);
    const result = await writePeopleFile(root, "ana-lima", ANA);
    expect([result, await snapshot(root)]).toEqual([{ ok: false, reason: "no-person-page" }, before]);
  });

  it("a person page of another type does not count: a company page named ana-lima is refused", async () => {
    await fsp.mkdir(at("wiki", "company"), { recursive: true });
    await fsp.writeFile(at("wiki", "company", "ana-lima.md"), "---\ntype: company\ntitle: x\n---\n");
    expect(await writePeopleFile(root, "ana-lima", ANA)).toEqual({ ok: false, reason: "no-person-page" });
  });

  it("writePeopleFile with a person page writes the file and indexes it in a new style file", async () => {
    await personPage("ana-lima");
    const result = await writePeopleFile(root, "ana-lima", ANA);
    const expectedStyle: StyleFile = { sections: emptyStyleSections(), people: ["ana-lima"] };
    expect([
      result,
      await fsp.readFile(at("know-how", "style", "people", "ana-lima.md"), "utf8"),
      await styleText(),
    ]).toEqual([{ ok: true, style: expectedStyle }, serializePeopleFile({ slug: "ana-lima", text: ANA }), serializeStyleFile(expectedStyle)]);
  });

  it("writePeopleFile refuses a slug that is not a brain page name before any lookup", async () => {
    const slugs = ["../ana", "claude", "Ana-Lima", "ana/lima", ""];
    const results = [];
    for (const slug of slugs) results.push([await writePeopleFile(root, slug, ANA), await readPeopleFile(root, slug), await removePeopleFile(root, slug)]);
    expect(results).toEqual(slugs.map(() => [0, 1, 2].map(() => ({ ok: false, reason: "bad-shape" }))));
  });

  it("writePeopleFile refuses uncited text", async () => {
    await personPage("ana-lima");
    expect(await writePeopleFile(root, "ana-lima", "- No citation here.")).toEqual({ ok: false, reason: "invalid" });
  });

  it("a 51st people file is refused, and the 50th is written", async () => {
    const slugs = Array.from({ length: STYLE_CAPS.people + 1 }, (_, i) => `p-${String(i).padStart(2, "0")}`);
    for (const slug of slugs) await personPage(slug);
    const results: unknown[] = [];
    for (const slug of slugs) results.push((await writePeopleFile(root, slug, ANA)).ok);
    expect([results.filter((ok) => ok).length, results[STYLE_CAPS.people], await writePeopleFile(root, slugs[STYLE_CAPS.people], ANA)]).toEqual([
      STYLE_CAPS.people,
      false,
      { ok: false, reason: "too-many-people" },
    ]);
  });

  it("rewriting an existing people file at the cap is allowed", async () => {
    const slugs = Array.from({ length: STYLE_CAPS.people }, (_, i) => `p-${String(i).padStart(2, "0")}`);
    for (const slug of slugs) {
      await personPage(slug);
      await writePeopleFile(root, slug, ANA);
    }
    expect((await writePeopleFile(root, slugs[0], JANE)).ok).toBe(true);
  });
});

describe("STY-1: the People index lists exactly the people files present", () => {
  it("one added, then one removed: the index follows the files", async () => {
    await personPage("ana-lima");
    await personPage("jane-doe");
    await writePeopleFile(root, "jane-doe", JANE);
    await writePeopleFile(root, "ana-lima", ANA);
    const both = (await readStyle(root)).ok && ((await readStyle(root)) as { style: StyleFile }).style.people;
    const removed = await removePeopleFile(root, "jane-doe");
    expect([both, removed, await exists(at("know-how", "style", "people", "jane-doe.md")), await listPeopleFiles(root), await styleText()]).toEqual([
      ["ana-lima", "jane-doe"],
      { ok: true, removed: true, style: { sections: emptyStyleSections(), people: ["ana-lima"] } },
      false,
      { ok: true, slugs: ["ana-lima"], unparsed: 0 },
      serializeStyleFile({ sections: emptyStyleSections(), people: ["ana-lima"] }),
    ]);
  });

  it("a remove whose index write fails keeps the people file, so the index still names only files present", async () => {
    await personPage("ana-lima");
    await personPage("jane-doe");
    await writePeopleFile(root, "jane-doe", JANE);
    await writePeopleFile(root, "ana-lima", ANA);
    // A non-empty folder at the whole-file save's temporary name makes the index write fail.
    await fsp.mkdir(at("know-how", "style.md.tmp", "blocker"), { recursive: true });
    const removed = await removePeopleFile(root, "jane-doe");
    expect([removed.ok, await exists(at("know-how", "style", "people", "jane-doe.md")), await readStyle(root)]).toEqual([
      false,
      true,
      { ok: true, style: { sections: emptyStyleSections(), people: ["ana-lima", "jane-doe"] } },
    ]);
  });

  it("readStyle refuses a style file whose index names a people file deleted by hand, and the next write repairs it", async () => {
    await personPage("ana-lima");
    await personPage("jane-doe");
    await writePeopleFile(root, "jane-doe", JANE);
    await writePeopleFile(root, "ana-lima", ANA);
    await fsp.rm(at("know-how", "style", "people", "jane-doe.md"));
    const stale = await readStyle(root);
    await replaceStyleSections(root, { "Base voice": BASE });
    expect([stale, await readStyle(root)]).toEqual([
      { ok: false, reason: "index-out-of-date" },
      { ok: true, style: { sections: { ...emptyStyleSections(), "Base voice": BASE }, people: ["ana-lima"] } },
    ]);
  });

  it("readStyle refuses a style file whose index leaves out a people file present", async () => {
    await personPage("ana-lima");
    await writePeopleFile(root, "ana-lima", ANA);
    await fsp.writeFile(at("know-how", "style", "people", "jane-doe.md"), serializePeopleFile({ slug: "jane-doe", text: JANE }));
    expect(await readStyle(root)).toEqual({ ok: false, reason: "index-out-of-date" });
  });

  it("a stray entry in the people folder is counted, never indexed", async () => {
    await personPage("ana-lima");
    await fsp.writeFile(at("know-how", "style", "people", "notes.txt"), "x");
    await fsp.writeFile(at("know-how", "style", "people", "bad.md"), "not a people file");
    await writePeopleFile(root, "ana-lima", ANA);
    expect([((await readStyle(root)) as { style: StyleFile }).style.people, await listPeopleFiles(root)]).toEqual([["ana-lima"], { ok: true, slugs: ["ana-lima"], unparsed: 2 }]);
  });

  it("removePeopleFile of a file that is not there answers removed: false", async () => {
    expect(await removePeopleFile(root, "nobody")).toEqual({ ok: true, removed: false, style: { sections: emptyStyleSections(), people: [] } });
  });
});

describe("STY-1: the learned sections are replaced whole", () => {
  it("replaceStyleSections replaces the given sections, keeps the others, and rebuilds the index", async () => {
    await personPage("ana-lima");
    await writePeopleFile(root, "ana-lima", ANA);
    await replaceStyleSections(root, { "Base voice": BASE, Channels: `- Email: full sentences. [${E2}]` });
    const result = await replaceStyleSections(root, { Channels: "" });
    const expected: StyleFile = { sections: { "Base voice": BASE, Audiences: "", Channels: "" }, people: ["ana-lima"] };
    expect([result, await styleText()]).toEqual([{ ok: true, style: expected }, serializeStyleFile(expected)]);
  });

  it("replaceStyleSections refuses People, an unknown section and uncited text, and makes or writes nothing", async () => {
    await fsp.rm(at("know-how", "style"), { recursive: true });
    const before = await snapshot(root);
    const attempts = [{ People: "- x [" + E1 + "]" }, { Greetings: BASE }, { "Base voice": "- Uncited." }, { "Base voice": "## Heading [" + E1 + "]" }];
    const results = [];
    for (const sections of attempts) results.push(await replaceStyleSections(root, sections as never));
    expect([results, await snapshot(root)]).toEqual([attempts.map(() => ({ ok: false, reason: "invalid" })), before]);
  });

  it("a style file that does not read back whole is refused, never overwritten", async () => {
    await fsp.writeFile(at("know-how", "style.md"), "## Base voice\n\nhand edit\n");
    const before = await snapshot(root);
    await personPage("ana-lima");
    const results = [await replaceStyleSections(root, { "Base voice": BASE }), await writePeopleFile(root, "ana-lima", ANA), await readStyle(root)];
    expect([results, await fsp.readFile(at("know-how", "style.md"), "utf8"), await exists(at("know-how", "style", "people", "ana-lima.md"))]).toEqual([
      [
        { ok: false, reason: "not-a-style-file" },
        { ok: false, reason: "not-a-style-file" },
        { ok: false, reason: "not-a-style-file" },
      ],
      "## Base voice\n\nhand edit\n",
      false,
    ]);
    expect(before["know-how/style.md"]).toBe("## Base voice\n\nhand edit\n");
  });

  it("readStyle answers null when there is no style file, and reads one the store wrote", async () => {
    const none = await readStyle(root);
    await replaceStyleSections(root, { Audiences: `- LPs: formal. [${E1}]` });
    expect([none, await readStyle(root)]).toEqual([
      { ok: true, style: null },
      { ok: true, style: { sections: { "Base voice": "", Audiences: `- LPs: formal. [${E1}]`, Channels: "" }, people: [] } },
    ]);
  });

  it("readPeopleFile reads a people file the store wrote, and refuses one naming another person", async () => {
    await personPage("ana-lima");
    await writePeopleFile(root, "ana-lima", ANA);
    await fsp.writeFile(at("know-how", "style", "people", "jane-doe.md"), serializePeopleFile({ slug: "ana-lima", text: ANA }));
    expect([await readPeopleFile(root, "ana-lima"), await readPeopleFile(root, "jane-doe"), await readPeopleFile(root, "nobody")]).toEqual([
      { ok: true, file: { slug: "ana-lima", text: ANA } },
      { ok: false, reason: "not-a-style-file" },
      { ok: false, reason: "not-found" },
    ]);
  });
});

describe("FLD-2: no link anywhere in the style store's path", () => {
  it.skipIf(POSIX_ONLY)("a link planted at know-how/style is refused and nothing is written outside (POSIX only)", async () => {
    await personPage("ana-lima");
    await fsp.rm(at("know-how", "style"), { recursive: true });
    await fsp.mkdir(path.join(outside, "people"));
    await fsp.symlink(outside, at("know-how", "style"));
    const before = await snapshot(outside);
    const results = [await writePeopleFile(root, "ana-lima", ANA), await replaceStyleSections(root, { "Base voice": BASE }), await listPeopleFiles(root), await readStyle(root)];
    expect([results.map((r) => r.ok === false && (r as { reason: string }).reason), await snapshot(outside)]).toEqual([
      ["outside-zaki-folder", "outside-zaki-folder", "outside-zaki-folder", "outside-zaki-folder"],
      before,
    ]);
  });

  it.skipIf(POSIX_ONLY)("a link planted at know-how/style/people is refused and nothing is written outside (POSIX only)", async () => {
    await personPage("ana-lima");
    await fsp.rm(at("know-how", "style", "people"), { recursive: true });
    await fsp.symlink(outside, at("know-how", "style", "people"));
    const before = await snapshot(outside);
    const results = [await writePeopleFile(root, "ana-lima", ANA), await replaceStyleSections(root, { "Base voice": BASE }), await removePeopleFile(root, "ana-lima"), await readPeopleFile(root, "ana-lima")];
    expect([results.map((r) => r.ok === false && (r as { reason: string }).reason), await snapshot(outside), await exists(at("know-how", "style.md"))]).toEqual([
      ["outside-zaki-folder", "outside-zaki-folder", "outside-zaki-folder", "outside-zaki-folder"],
      before,
      false,
    ]);
  });

  it.skipIf(POSIX_ONLY)("a link planted at know-how is refused (POSIX only)", async () => {
    await fsp.rm(at("know-how"), { recursive: true });
    await fsp.mkdir(path.join(outside, "style", "people"), { recursive: true });
    await fsp.symlink(outside, at("know-how"));
    const before = await snapshot(outside);
    expect([await replaceStyleSections(root, { "Base voice": BASE }), await snapshot(outside)]).toEqual([{ ok: false, reason: "outside-zaki-folder" }, before]);
  });

  it.skipIf(POSIX_ONLY)("a link at know-how/style.md or at a people file is refused, its target untouched (POSIX only)", async () => {
    await personPage("ana-lima");
    const target = path.join(outside, "target.md");
    const empty = serializeStyleFile({ sections: emptyStyleSections(), people: [] });
    await fsp.writeFile(target, empty);
    await fsp.symlink(target, at("know-how", "style.md"));
    const styleLink = [await replaceStyleSections(root, { "Base voice": BASE }), await readStyle(root)];
    await fsp.rm(at("know-how", "style.md"));
    await fsp.writeFile(target, serializePeopleFile({ slug: "ana-lima", text: JANE }));
    await fsp.symlink(target, at("know-how", "style", "people", "ana-lima.md"));
    const peopleLink = [await writePeopleFile(root, "ana-lima", ANA), await readPeopleFile(root, "ana-lima"), await removePeopleFile(root, "ana-lima")];
    expect([[...styleLink, ...peopleLink].map((r) => r.ok === false && (r as { reason: string }).reason), await fsp.readFile(target, "utf8")]).toEqual([
      ["not-a-plain-file", "not-a-plain-file", "not-a-plain-file", "not-a-plain-file", "not-a-plain-file"],
      serializePeopleFile({ slug: "ana-lima", text: JANE }),
    ]);
  });

  it("a people file with a second name (hard link) is refused", async () => {
    await personPage("ana-lima");
    await writePeopleFile(root, "ana-lima", ANA);
    await fsp.link(at("know-how", "style", "people", "ana-lima.md"), path.join(outside, "twin.md"));
    expect([await readPeopleFile(root, "ana-lima"), await writePeopleFile(root, "ana-lima", JANE), await removePeopleFile(root, "ana-lima")]).toEqual([
      { ok: false, reason: "not-a-plain-file" },
      { ok: false, reason: "not-a-plain-file" },
      { ok: false, reason: "not-a-plain-file" },
    ]);
  });

  it.skipIf(!CASE_INSENSITIVE)("a letter-case twin is not the style file or a people file (only on a disk that ignores letter case)", async () => {
    await personPage("ana-lima");
    await fsp.writeFile(at("know-how", "Style.md"), serializeStyleFile({ sections: emptyStyleSections(), people: [] }));
    await fsp.writeFile(at("know-how", "style", "people", "Ana-Lima.md"), serializePeopleFile({ slug: "ana-lima", text: ANA }));
    const styleTwin = [await readStyle(root), await writePeopleFile(root, "ana-lima", ANA)];
    await fsp.rm(at("know-how", "Style.md"));
    const peopleTwin = [await readPeopleFile(root, "ana-lima"), await writePeopleFile(root, "ana-lima", ANA), await removePeopleFile(root, "ana-lima")];
    expect([[...styleTwin, ...peopleTwin].map((r) => r.ok === false && (r as { reason: string }).reason), await exists(at("know-how", "style", "people", "Ana-Lima.md"))]).toEqual([
      ["not-a-plain-file", "not-a-plain-file", "not-a-plain-file", "not-a-plain-file", "not-a-plain-file"],
      true,
    ]);
  });

  it("a style file or people file over 64 KiB is refused as too large by the store's capped read", async () => {
    const big = "x".repeat(STYLE_CAPS.fileBytes + 1);
    await fsp.writeFile(at("know-how", "style.md"), big);
    await fsp.writeFile(at("know-how", "style", "people", "ana-lima.md"), big);
    expect([await readStyle(root), await readPeopleFile(root, "ana-lima")]).toEqual([
      { ok: false, reason: "too-large" },
      { ok: false, reason: "too-large" },
    ]);
  });

  it("a file at know-how/style is refused, not replaced", async () => {
    await fsp.rm(at("know-how", "style"), { recursive: true });
    await fsp.writeFile(at("know-how", "style"), "planted");
    await personPage("ana-lima");
    expect([(await writePeopleFile(root, "ana-lima", ANA)).ok, await fsp.readFile(at("know-how", "style"), "utf8")]).toEqual([false, "planted"]);
  });
});
