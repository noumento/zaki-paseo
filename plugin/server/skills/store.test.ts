// LRN-5, LRN-6, FLD-2 (BT-5h/T-0222): the skill store keeps every approved version at know-how/skills/{slug}/v{n}/,
// never rewrites one, writes and reads only by real path with no link, and keeps per-skill state in
// state/skills.json, which an unreadable copy of refuses every change and is never rewritten. Synthetic folders only.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_SKILL_FILE_BYTES, MAX_SKILL_FILES, type SkillFile, type SkillsState } from "../../shared/skills";
import {
  changeSkillsState,
  listSkillVersions,
  nodeSkillStoreDeps,
  readSkillsState,
  readSkillVersion,
  skillSectionsDigest,
  type SkillStoreDeps,
  writeSkillVersion,
} from "./store";

const POSIX_ONLY = process.platform === "win32";

const E1 = "e-0123456789ab";
const AT = "2026-12-13T10:00:00.000Z";

let tmp: string;
let root: string;
let outside: string;

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0222-skills-"));
  root = path.join(tmp, "Zaki");
  outside = path.join(tmp, "outside");
  await fsp.mkdir(path.join(root, "know-how"), { recursive: true });
  await fsp.mkdir(path.join(root, "state"), { recursive: true });
  await fsp.mkdir(outside);
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

const skillsDir = () => path.join(root, "know-how", "skills");
const slugDir = (slug: string) => path.join(skillsDir(), slug);
const versionDir = (slug: string, n: number) => path.join(slugDir(slug), "v" + n);
const stateFile = () => path.join(root, "state", "skills.json");

const MAIN_V1 = "---\nname: zaki-board-pack\ndescription: How he builds a board pack.\n---\n\nSteps.\r\nRead lp-letter.md for LPs.\n";
const REF_V1 = "# LP letter\n\nShorter for LPs. Ünïcode stays.\n";
const MAIN_V2 = "---\nname: zaki-board-pack\ndescription: Version two.\n---\n\nNew steps.\n";
const V1: SkillFile[] = [
  { name: "lp-letter.md", text: REF_V1 },
  { name: "SKILL.md", text: MAIN_V1 },
];
const V2: SkillFile[] = [{ name: "SKILL.md", text: MAIN_V2 }];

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
      } else out[relName] = "file:" + (await fsp.readFile(full, "utf8"));
    }
  }
  await walk("");
  return out;
}

/** Deps that record every file operation by name and refuse to touch the disk. */
function recordingDeps(): { deps: SkillStoreDeps; calls: string[] } {
  const calls: string[] = [];
  const fail = (name: string) => async () => {
    calls.push(name);
    throw Object.assign(new Error("recorded"), { code: "EIO" });
  };
  const deps: SkillStoreDeps = {
    fs: {
      mkdir: fail("mkdir"),
      writeFile: fail("writeFile"),
      unlink: fail("unlink"),
      realpath: fail("realpath"),
      lstat: fail("lstat"),
      rename: fail("rename"),
      appendFile: fail("appendFile"),
      readFile: fail("readFile"),
      readdir: fail("readdir"),
      readFileNoFollow: fail("readFileNoFollow"),
    },
    check: { realpath: fail("check.realpath"), lstat: fail("check.lstat") },
    open: fail("open"),
    now: () => new Date(AT),
    random: () => "0a1b2c3d4e5f",
  };
  return { deps, calls };
}

function stateWith(skills: SkillsState["skills"]): SkillsState {
  return { schema: 1, skills };
}

const OTHER_ENTRY: SkillsState["skills"][string] = { installed: 1, versions: [{ number: 1, approvedAt: AT, episodes: [E1], digest: "c".repeat(64) }], never: false, lastUsed: AT };

describe("LRN-5: a version is written whole, read back byte for byte, and never rewritten", () => {
  it("writes v1 and v2, and reads both back byte for byte with SKILL.md first", async () => {
    const one = await writeSkillVersion(root, "board-pack", 1, V1);
    const two = await writeSkillVersion(root, "board-pack", 2, V2);
    expect([one, two]).toEqual([
      { ok: true, version: 1 },
      { ok: true, version: 2 },
    ]);
    expect([await readSkillVersion(root, "board-pack", 1), await readSkillVersion(root, "board-pack", 2)]).toEqual([
      { ok: true, files: [{ name: "SKILL.md", text: MAIN_V1 }, { name: "lp-letter.md", text: REF_V1 }] },
      { ok: true, files: [{ name: "SKILL.md", text: MAIN_V2 }] },
    ]);
    expect([await fsp.readFile(path.join(versionDir("board-pack", 1), "SKILL.md")), (await fsp.readdir(slugDir("board-pack"))).sort()]).toEqual([
      Buffer.from(MAIN_V1, "utf8"),
      ["v1", "v2"],
    ]);
  });

  it("a second write of v1 is refused as version-exists and v1's bytes are unchanged", async () => {
    await writeSkillVersion(root, "board-pack", 1, V1);
    const before = await snapshot(skillsDir());
    expect(await writeSkillVersion(root, "board-pack", 1, V2)).toEqual({ ok: false, reason: "version-exists" });
    expect(await snapshot(skillsDir())).toEqual(before);
  });

  it("a version that is not the highest plus one is refused as not-next, and nothing is made", async () => {
    await writeSkillVersion(root, "board-pack", 1, V1);
    const before = await snapshot(skillsDir());
    expect([await writeSkillVersion(root, "board-pack", 3, V2), await writeSkillVersion(root, "intro-calls", 2, V2)]).toEqual([
      { ok: false, reason: "not-next" },
      { ok: false, reason: "not-next" },
    ]);
    expect(await snapshot(skillsDir())).toEqual(before);
  });

  it("makes a missing know-how/ and skills/ folder itself", async () => {
    await fsp.rm(path.join(root, "know-how"), { recursive: true });
    expect([await writeSkillVersion(root, "board-pack", 1, V2), (await fsp.lstat(versionDir("board-pack", 1))).isDirectory()]).toEqual([{ ok: true, version: 1 }, true]);
  });

  it("two writes of the next version at the same moment: one lands, the other is refused", async () => {
    const results = await Promise.all([writeSkillVersion(root, "board-pack", 1, V1), writeSkillVersion(root, "board-pack", 1, V2)]);
    expect(results.map((r) => (r.ok ? "ok" : r.reason)).sort()).toEqual(["ok", "version-exists"]);
  });
});

describe("LRN-5: a crash mid-write never leaves a version that reads as whole", () => {
  it("a write faulted at the second file leaves no v1, only a staging folder counted as unparsed, and the retry of v1 succeeds", async () => {
    let writes = 0;
    const faulting: SkillStoreDeps = {
      ...nodeSkillStoreDeps,
      fs: {
        ...nodeSkillStoreDeps.fs,
        writeFile: async (file, data) => {
          writes += 1;
          if (writes === 2) throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
          return nodeSkillStoreDeps.fs.writeFile(file, data);
        },
      },
      random: () => "0a1b2c3d4e5f",
    };
    const failed = await writeSkillVersion(root, "board-pack", 1, V1, faulting);
    const afterFail = [(await fsp.readdir(slugDir("board-pack"))).sort(), await listSkillVersions(root, "board-pack"), await readSkillVersion(root, "board-pack", 1)];
    const retried = await writeSkillVersion(root, "board-pack", 1, V1);
    expect([failed, afterFail, retried, await listSkillVersions(root, "board-pack")]).toEqual([
      { ok: false, reason: "unwritable", code: "ENOSPC" },
      [[".v1-0a1b2c3d4e5f.partial"], { ok: true, versions: [], unparsed: 1 }, { ok: false, reason: "not-found" }],
      { ok: true, version: 1 },
      { ok: true, versions: [1], unparsed: 1 },
    ]);
  });

  it("a v1 that appears while the files are being staged is never replaced: the write answers version-exists", async () => {
    const racing: SkillStoreDeps = {
      ...nodeSkillStoreDeps,
      fs: {
        ...nodeSkillStoreDeps.fs,
        writeFile: async (file, data) => {
          await fsp.mkdir(versionDir("board-pack", 1), { recursive: true });
          await fsp.writeFile(path.join(versionDir("board-pack", 1), "SKILL.md"), "the racer's\n");
          return nodeSkillStoreDeps.fs.writeFile(file, data);
        },
      },
    };
    expect([await writeSkillVersion(root, "board-pack", 1, V2, racing), await fsp.readFile(path.join(versionDir("board-pack", 1), "SKILL.md"), "utf8")]).toEqual([
      { ok: false, reason: "version-exists" },
      "the racer's\n",
    ]);
  });

  it("a staging folder left by an earlier write under the same name, with a file in it, is never used: the write answers unwritable", async () => {
    const staging = path.join(slugDir("board-pack"), ".v1-0a1b2c3d4e5f.partial");
    await fsp.mkdir(staging, { recursive: true });
    // A name the new version does not hold, so only the empty-folder check can refuse it.
    await fsp.writeFile(path.join(staging, "extra.md"), "left over\n");
    const deps: SkillStoreDeps = { ...nodeSkillStoreDeps, random: () => "0a1b2c3d4e5f" };
    expect([await writeSkillVersion(root, "board-pack", 1, V2, deps), (await fsp.readdir(slugDir("board-pack"))).sort()]).toEqual([
      { ok: false, reason: "unwritable" },
      [".v1-0a1b2c3d4e5f.partial"],
    ]);
  });

  it.skipIf(POSIX_ONLY)("a link planted at the staging folder's name is refused and nothing is written through it (POSIX only)", async () => {
    await fsp.mkdir(slugDir("board-pack"), { recursive: true });
    await fsp.symlink(outside, path.join(slugDir("board-pack"), ".v1-0a1b2c3d4e5f.partial"));
    const deps: SkillStoreDeps = { ...nodeSkillStoreDeps, random: () => "0a1b2c3d4e5f" };
    expect([await writeSkillVersion(root, "board-pack", 1, V2, deps), await fsp.readdir(outside)]).toEqual([{ ok: false, reason: "outside-zaki-folder" }, []]);
  });

  it("a rename that fails leaves no v1 and answers unwritable with the code", async () => {
    const deps: SkillStoreDeps = { ...nodeSkillStoreDeps, fs: { ...nodeSkillStoreDeps.fs, rename: async () => Promise.reject(Object.assign(new Error("io"), { code: "EIO" })) } };
    expect([await writeSkillVersion(root, "board-pack", 1, V1, deps), await listSkillVersions(root, "board-pack")]).toEqual([
      { ok: false, reason: "unwritable", code: "EIO" },
      { ok: true, versions: [], unparsed: 1 },
    ]);
  });
});

describe("traversal: a slug, a version or a file name from data is refused before any path is built", () => {
  const BAD_SLUGS = ["a/b", "a\\b", "..", "../x", "Board-Pack", "claude", "", "a".repeat(61), "x.md"];

  it.each(BAD_SLUGS)("every call refuses the slug %j with no file operation", async (slug) => {
    const { deps, calls } = recordingDeps();
    const results = [
      await writeSkillVersion(root, slug, 1, V1, deps),
      await listSkillVersions(root, slug, deps),
      await readSkillVersion(root, slug, 1, deps),
    ];
    expect([results, calls]).toEqual([Array(3).fill({ ok: false, reason: "bad-shape" }), []]);
  });

  it.each([0, -1, 1.5, 10000, Number.NaN])("writing and reading refuse the version %j with no file operation", async (n) => {
    const { deps, calls } = recordingDeps();
    expect([await writeSkillVersion(root, "board-pack", n, V1, deps), await readSkillVersion(root, "board-pack", n, deps), calls]).toEqual([
      { ok: false, reason: "bad-shape" },
      { ok: false, reason: "bad-shape" },
      [],
    ]);
  });

  const BAD_FILES: Array<[string, SkillFile[]]> = [
    ["a reference name with a folder", [{ name: "SKILL.md", text: "x" }, { name: "../x.md", text: "x" }]],
    ["skill.md beside SKILL.md", [{ name: "SKILL.md", text: "x" }, { name: "skill.md", text: "x" }]],
    ["SKILL.MD as the main file", [{ name: "SKILL.MD", text: "x" }]],
    ["a .txt file", [{ name: "SKILL.md", text: "x" }, { name: "a.txt", text: "x" }]],
    ["CLAUDE.md", [{ name: "SKILL.md", text: "x" }, { name: "CLAUDE.md", text: "x" }]],
    ["claude.md", [{ name: "SKILL.md", text: "x" }, { name: "claude.md", text: "x" }]],
    [".claude.md", [{ name: "SKILL.md", text: "x" }, { name: ".claude.md", text: "x" }]],
    ["no SKILL.md", [{ name: "lp-letter.md", text: "x" }]],
    ["no file at all", []],
    ["one name twice", [{ name: "SKILL.md", text: "x" }, { name: "a.md", text: "x" }, { name: "a.md", text: "y" }]],
    ["text that does not survive UTF-8", [{ name: "SKILL.md", text: "x\uD800y" }]],
    ["one file too many", [{ name: "SKILL.md", text: "x" }, ...Array.from({ length: MAX_SKILL_FILES }, (_, i) => ({ name: `r${i}.md`, text: "x" }))]],
  ];

  it.each(BAD_FILES)("writing refuses %s as bad-shape with no file operation", async (_, files) => {
    const { deps, calls } = recordingDeps();
    expect([await writeSkillVersion(root, "board-pack", 1, files, deps), calls]).toEqual([{ ok: false, reason: "bad-shape" }, []]);
  });

  it("the most files allowed are written (control for the one-too-many row)", async () => {
    const files = [{ name: "SKILL.md", text: "x" }, ...Array.from({ length: MAX_SKILL_FILES - 1 }, (_, i) => ({ name: `r${i}.md`, text: "x" }))];
    expect(await writeSkillVersion(root, "board-pack", 1, files)).toEqual({ ok: true, version: 1 });
  });

  it("a file over the cap is refused as too-large with no file operation; one at the cap is written", async () => {
    const { deps, calls } = recordingDeps();
    const over = await writeSkillVersion(root, "board-pack", 1, [{ name: "SKILL.md", text: "é".repeat(MAX_SKILL_FILE_BYTES / 2) + "x" }], deps);
    const at = await writeSkillVersion(root, "board-pack", 1, [{ name: "SKILL.md", text: "é".repeat(MAX_SKILL_FILE_BYTES / 2) }]);
    expect([over, calls, at]).toEqual([{ ok: false, reason: "too-large" }, [], { ok: true, version: 1 }]);
  });

  it("a Zaki folder that is not a full path is refused by every call with no file operation", async () => {
    const { deps, calls } = recordingDeps();
    const results = [
      await writeSkillVersion("relative/Zaki", "board-pack", 1, V1, deps),
      await listSkillVersions("relative/Zaki", "board-pack", deps),
      await readSkillVersion("relative/Zaki", "board-pack", 1, deps),
      await readSkillsState("relative/Zaki", deps),
      await changeSkillsState("relative/Zaki", (s) => s, deps),
    ];
    expect([results, calls]).toEqual([Array(5).fill({ ok: false, reason: "outside-zaki-folder" }), []]);
  });
});

describe("links: every folder and file must be real, exactly where the store names it", () => {
  it.skipIf(POSIX_ONLY)("a linked know-how/skills folder is refused by every call and nothing is written through it (POSIX only)", async () => {
    await fsp.symlink(outside, skillsDir());
    const results = [await writeSkillVersion(root, "board-pack", 1, V1), await listSkillVersions(root, "board-pack"), await readSkillVersion(root, "board-pack", 1)];
    expect([results, await fsp.readdir(outside)]).toEqual([Array(3).fill({ ok: false, reason: "outside-zaki-folder" }), []]);
  });

  it.skipIf(POSIX_ONLY)("a linked slug folder is refused by every call and nothing is written through it (POSIX only)", async () => {
    await fsp.mkdir(skillsDir());
    await fsp.symlink(outside, slugDir("board-pack"));
    const results = [await writeSkillVersion(root, "board-pack", 1, V1), await listSkillVersions(root, "board-pack"), await readSkillVersion(root, "board-pack", 1)];
    expect([results, await fsp.readdir(outside)]).toEqual([Array(3).fill({ ok: false, reason: "outside-zaki-folder" }), []]);
  });

  it.skipIf(POSIX_ONLY)("a linked know-how/ folder is refused and nothing is written through it (POSIX only)", async () => {
    await fsp.rm(path.join(root, "know-how"), { recursive: true });
    await fsp.symlink(outside, path.join(root, "know-how"));
    expect([await writeSkillVersion(root, "board-pack", 1, V1), await fsp.readdir(outside)]).toEqual([{ ok: false, reason: "outside-zaki-folder" }, []]);
  });

  it.skipIf(POSIX_ONLY)("a version folder that is a link is refused when read, and counts as existing so it is never written through (POSIX only)", async () => {
    await fsp.mkdir(path.join(outside, "v1"));
    await fsp.writeFile(path.join(outside, "v1", "SKILL.md"), "outsider's text\n");
    await fsp.mkdir(slugDir("board-pack"), { recursive: true });
    await fsp.symlink(path.join(outside, "v1"), versionDir("board-pack", 1));
    expect([await readSkillVersion(root, "board-pack", 1), await writeSkillVersion(root, "board-pack", 1, V1), await fsp.readFile(path.join(outside, "v1", "SKILL.md"), "utf8")]).toEqual([
      { ok: false, reason: "outside-zaki-folder" },
      { ok: false, reason: "version-exists" },
      "outsider's text\n",
    ]);
  });

  it.skipIf(POSIX_ONLY)("a file in a version that is a link, or that has a second name, refuses the version (POSIX only)", async () => {
    await writeSkillVersion(root, "board-pack", 1, V1);
    await writeSkillVersion(root, "board-pack", 2, V1);
    await fsp.writeFile(path.join(outside, "x.md"), "outsider\n");
    await fsp.rm(path.join(versionDir("board-pack", 1), "lp-letter.md"));
    await fsp.symlink(path.join(outside, "x.md"), path.join(versionDir("board-pack", 1), "lp-letter.md"));
    await fsp.link(path.join(versionDir("board-pack", 2), "SKILL.md"), path.join(outside, "second-name.md"));
    expect([await readSkillVersion(root, "board-pack", 1), await readSkillVersion(root, "board-pack", 2)]).toEqual([
      { ok: false, reason: "not-a-plain-file" },
      { ok: false, reason: "not-a-plain-file" },
    ]);
  });
});

describe("LRN-5: a version reads back only when it holds exactly what the plugin writes", () => {
  it.each([
    ["a stray file of another shape", "notes.txt", "x"],
    ["a file named in another letter case", "Lp-Letter.md", "x"],
  ])("a version holding %s is refused as not-a-skill-version", async (_, name, text) => {
    await writeSkillVersion(root, "board-pack", 1, V2);
    await fsp.writeFile(path.join(versionDir("board-pack", 1), name), text);
    expect(await readSkillVersion(root, "board-pack", 1)).toEqual({ ok: false, reason: "not-a-skill-version" });
  });

  it("a version holding one file more than a version may is refused as not-a-skill-version", async () => {
    await writeSkillVersion(root, "board-pack", 1, [{ name: "SKILL.md", text: "x" }, ...Array.from({ length: MAX_SKILL_FILES - 1 }, (_, i) => ({ name: `r${i}.md`, text: "x" }))]);
    const whole = await readSkillVersion(root, "board-pack", 1);
    await fsp.writeFile(path.join(versionDir("board-pack", 1), "extra.md"), "x");
    expect([whole.ok && whole.files.length, await readSkillVersion(root, "board-pack", 1)]).toEqual([MAX_SKILL_FILES, { ok: false, reason: "not-a-skill-version" }]);
  });

  it("a file swapped for a link after the check (the open refuses with ELOOP) is refused as not-a-plain-file", async () => {
    await writeSkillVersion(root, "board-pack", 1, V2);
    const deps: SkillStoreDeps = { ...nodeSkillStoreDeps, open: async () => Promise.reject(Object.assign(new Error("loop"), { code: "ELOOP" })) };
    expect(await readSkillVersion(root, "board-pack", 1, deps)).toEqual({ ok: false, reason: "not-a-plain-file" });
  });

  it("a file swapped after the check for one with a second name is refused as not-a-plain-file", async () => {
    await writeSkillVersion(root, "board-pack", 1, V2);
    await fsp.writeFile(path.join(outside, "two.md"), "two names\n");
    await fsp.link(path.join(outside, "two.md"), path.join(outside, "second.md"));
    const deps: SkillStoreDeps = { ...nodeSkillStoreDeps, open: (_file, flags) => fsp.open(path.join(outside, "two.md"), flags) };
    expect(await readSkillVersion(root, "board-pack", 1, deps)).toEqual({ ok: false, reason: "not-a-plain-file" });
  });

  it("reference files read back in name order whatever order the folder lists them in", async () => {
    await writeSkillVersion(root, "board-pack", 1, [{ name: "b.md", text: "b" }, { name: "SKILL.md", text: "m" }, { name: "a.md", text: "a" }, { name: "c.md", text: "c" }]);
    const deps: SkillStoreDeps = { ...nodeSkillStoreDeps, fs: { ...nodeSkillStoreDeps.fs, readdir: async () => ["c.md", "SKILL.md", "a.md", "b.md"] } };
    const read = await readSkillVersion(root, "board-pack", 1, deps);
    expect(read.ok && read.files.map((file) => file.name)).toEqual(["SKILL.md", "a.md", "b.md", "c.md"]);
  });

  // rt1 S2: Finder and Explorer write these into a folder he opens; read and list skip exactly these names.
  it.each([".DS_Store", "desktop.ini", "Thumbs.db", "DESKTOP.INI"])("a version holding the system file %s reads back without it, and the slug lists it as nothing", async (name) => {
    await writeSkillVersion(root, "board-pack", 1, V2);
    await fsp.writeFile(path.join(versionDir("board-pack", 1), name), "system\n");
    await fsp.writeFile(path.join(slugDir("board-pack"), name), "system\n");
    expect([await readSkillVersion(root, "board-pack", 1), await listSkillVersions(root, "board-pack")]).toEqual([
      { ok: true, files: [{ name: "SKILL.md", text: MAIN_V2 }] },
      { ok: true, versions: [1], unparsed: 0 },
    ]);
  });

  it("a stray name near a system file is still refused (control for the system-file rows)", async () => {
    await writeSkillVersion(root, "board-pack", 1, V2);
    await fsp.writeFile(path.join(versionDir("board-pack", 1), ".DS_Store.md"), "x");
    expect(await readSkillVersion(root, "board-pack", 1)).toEqual({ ok: false, reason: "not-a-skill-version" });
  });

  it("a version with no SKILL.md is refused as not-a-skill-version", async () => {
    await writeSkillVersion(root, "board-pack", 1, V1);
    await fsp.rm(path.join(versionDir("board-pack", 1), "SKILL.md"));
    expect(await readSkillVersion(root, "board-pack", 1)).toEqual({ ok: false, reason: "not-a-skill-version" });
  });

  it("a folder inside a version is refused as not-a-plain-file", async () => {
    await writeSkillVersion(root, "board-pack", 1, V2);
    await fsp.mkdir(path.join(versionDir("board-pack", 1), "a.md"));
    expect(await readSkillVersion(root, "board-pack", 1)).toEqual({ ok: false, reason: "not-a-plain-file" });
  });

  it("a file grown past the cap is refused as too-large", async () => {
    await writeSkillVersion(root, "board-pack", 1, V2);
    await fsp.writeFile(path.join(versionDir("board-pack", 1), "SKILL.md"), "x".repeat(MAX_SKILL_FILE_BYTES + 1));
    // (the refusal is a small object, so a failing diff here stays small)
    expect(await readSkillVersion(root, "board-pack", 1)).toEqual({ ok: false, reason: "too-large" });
  });

  it("a missing version, slug folder or skills folder reads as not-found", async () => {
    const noSkills = await readSkillVersion(root, "board-pack", 1);
    await writeSkillVersion(root, "board-pack", 1, V2);
    expect([noSkills, await readSkillVersion(root, "board-pack", 2), await readSkillVersion(root, "intro-calls", 1)]).toEqual(Array(3).fill({ ok: false, reason: "not-found" }));
  });

  it("a file at the version's name is refused, never read as a version", async () => {
    await fsp.mkdir(slugDir("board-pack"), { recursive: true });
    await fsp.writeFile(versionDir("board-pack", 1), "a file\n");
    expect([await readSkillVersion(root, "board-pack", 1), await writeSkillVersion(root, "board-pack", 1, V2)]).toEqual([
      { ok: false, reason: "not-found" },
      { ok: false, reason: "version-exists" },
    ]);
  });
});

describe("LRN-6: listing keeps every version", () => {
  it("lists versions in number order, counts every other entry, and never lists another slug's", async () => {
    for (let n = 1; n <= 10; n += 1) await writeSkillVersion(root, "board-pack", n, V2);
    await writeSkillVersion(root, "intro-calls", 1, V2);
    await fsp.writeFile(path.join(slugDir("board-pack"), "notes.txt"), "x");
    await fsp.mkdir(path.join(slugDir("board-pack"), "v01"));
    // A file with a version's name is not a version.
    await fsp.writeFile(path.join(slugDir("board-pack"), "v11"), "x");
    expect([await listSkillVersions(root, "board-pack"), await listSkillVersions(root, "intro-calls")]).toEqual([
      { ok: true, versions: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], unparsed: 3 },
      { ok: true, versions: [1], unparsed: 0 },
    ]);
  });

  it("a slug with no folder, or no skills folder at all, lists no versions", async () => {
    const none = await listSkillVersions(root, "board-pack");
    await writeSkillVersion(root, "intro-calls", 1, V2);
    expect([none, await listSkillVersions(root, "board-pack")]).toEqual([
      { ok: true, versions: [], unparsed: 0 },
      { ok: true, versions: [], unparsed: 0 },
    ]);
  });

  it("the next version follows the highest one on disk, not the count (v1 and v3 present: next is 4)", async () => {
    await writeSkillVersion(root, "board-pack", 1, V2);
    await fsp.mkdir(versionDir("board-pack", 3));
    await fsp.writeFile(path.join(versionDir("board-pack", 3), "SKILL.md"), MAIN_V2);
    expect([await writeSkillVersion(root, "board-pack", 2, V2), await writeSkillVersion(root, "board-pack", 4, V2)]).toEqual([
      { ok: false, reason: "not-next" },
      { ok: true, version: 4 },
    ]);
  });
});

describe("LRN-6: state/skills.json has one writer and an unreadable copy is never rewritten", () => {
  it("a missing file reads as the empty state, and a change writes schema 1", async () => {
    const read = await readSkillsState(root);
    const changed = await changeSkillsState(root, (s) => ({ ...s, skills: { ...s.skills, "board-pack": OTHER_ENTRY } }));
    expect([read, changed, JSON.parse(await fsp.readFile(stateFile(), "utf8"))]).toEqual([
      { ok: true, state: stateWith({}) },
      { ok: true, state: stateWith({ "board-pack": OTHER_ENTRY }) },
      stateWith({ "board-pack": OTHER_ENTRY }),
    ]);
  });

  it("changing one slug keeps another slug's entry byte for byte (OTHER row)", async () => {
    await changeSkillsState(root, () => stateWith({ "other-kind": OTHER_ENTRY }));
    await changeSkillsState(root, (s) => ({ ...s, skills: { ...s.skills, "board-pack": { installed: null, versions: [], never: true, lastUsed: null } } }));
    const read = await readSkillsState(root);
    expect(read.ok && read.state.skills["other-kind"]).toEqual(OTHER_ENTRY);
    expect(read.ok && Object.keys(read.state.skills).sort()).toEqual(["board-pack", "other-kind"]);
  });

  it.each([
    ["text that is not JSON", "{not json"],
    ["schema 2", JSON.stringify({ schema: 2, skills: {} })],
    ["an entry of the wrong shape", JSON.stringify({ schema: 1, skills: { "board-pack": { installed: 5, versions: [], never: false, lastUsed: null } } })],
    ["a file over 1 MiB", JSON.stringify({ schema: 1, skills: {} }) + " ".repeat(1024 * 1024)],
  ])("%s refuses reading, changing and writing a version, and its bytes are unchanged", async (_, text) => {
    await fsp.writeFile(stateFile(), text);
    const results = [
      await readSkillsState(root),
      await changeSkillsState(root, () => stateWith({})),
      await writeSkillVersion(root, "board-pack", 1, V2),
    ];
    // The bytes are compared as a boolean: a failing diff of a 1 MiB string would not finish.
    expect([results, (await fsp.readFile(stateFile(), "utf8")) === text, await fsp.readdir(path.join(root, "know-how"))]).toEqual([
      Array(3).fill({ ok: false, reason: "unreadable" }),
      true,
      [],
    ]);
  });

  it("a folder at state/skills.json refuses every call", async () => {
    await fsp.mkdir(stateFile());
    expect([await readSkillsState(root), await changeSkillsState(root, () => stateWith({}))]).toEqual(Array(2).fill({ ok: false, reason: "unreadable" }));
  });

  it.skipIf(POSIX_ONLY)("a state/skills.json that is a link refuses every call and its target is unchanged (POSIX only)", async () => {
    await fsp.writeFile(path.join(outside, "s.json"), JSON.stringify(stateWith({})));
    await fsp.symlink(path.join(outside, "s.json"), stateFile());
    expect([await readSkillsState(root), await changeSkillsState(root, () => stateWith({ "board-pack": OTHER_ENTRY })), await fsp.readFile(path.join(outside, "s.json"), "utf8")]).toEqual([
      { ok: false, reason: "unreadable" },
      { ok: false, reason: "unreadable" },
      JSON.stringify(stateWith({})),
    ]);
  });

  it("a change that makes an invalid state is refused as invalid and nothing is written", async () => {
    await changeSkillsState(root, () => stateWith({ "other-kind": OTHER_ENTRY }));
    const before = await fsp.readFile(stateFile(), "utf8");
    const result = await changeSkillsState(root, (s) => ({ ...s, skills: { ...s.skills, "other-kind": { ...OTHER_ENTRY, installed: 2 } } }));
    expect([result, await fsp.readFile(stateFile(), "utf8")]).toEqual([{ ok: false, reason: "invalid" }, before]);
  });

  it("a change that would take the file past 1 MiB is refused as too-large and the file is unchanged", async () => {
    await changeSkillsState(root, () => stateWith({ "other-kind": OTHER_ENTRY }));
    const before = await fsp.readFile(stateFile(), "utf8");
    const episodes = Array.from({ length: 60000 }, (_, i) => "e-" + i.toString(16).padStart(12, "0"));
    const big = { ...OTHER_ENTRY, versions: [{ ...OTHER_ENTRY.versions[0], episodes }] };
    const result = await changeSkillsState(root, (s) => ({ ...s, skills: { ...s.skills, "board-pack": big } }));
    expect([result, (await fsp.readFile(stateFile(), "utf8")) === before]).toEqual([{ ok: false, reason: "too-large" }, true]);
  });

  it("a change that throws is refused as invalid and nothing is written (rt1 N3)", async () => {
    await changeSkillsState(root, () => stateWith({ "other-kind": OTHER_ENTRY }));
    const before = await fsp.readFile(stateFile(), "utf8");
    const result = await changeSkillsState(root, () => {
      throw new Error("the caller's change failed");
    });
    expect([result, await fsp.readFile(stateFile(), "utf8")]).toEqual([{ ok: false, reason: "invalid" }, before]);
  });

  it("two changes at the same moment both land", async () => {
    await Promise.all([
      changeSkillsState(root, (s) => ({ ...s, skills: { ...s.skills, "board-pack": OTHER_ENTRY } })),
      changeSkillsState(root, (s) => ({ ...s, skills: { ...s.skills, "intro-calls": OTHER_ENTRY } })),
    ]);
    const read = await readSkillsState(root);
    expect(read.ok && Object.keys(read.state.skills).sort()).toEqual(["board-pack", "intro-calls"]);
  });
});

describe("LRN-5: the digest of Judgement calls and His usual corrections at approval", () => {
  // Computed by shasum over the exact JSON text '["Ask before sending. [e-0123456789ab]","Shorter, no greeting.\nNo bullet points."]'.
  it("skillSectionsDigest is the SHA-256 of the two sections as a JSON pair", () => {
    expect(skillSectionsDigest("Ask before sending. [e-0123456789ab]", "Shorter, no greeting.\nNo bullet points.")).toBe(
      "cc3f232ed9722f67257696c7a2d28e910333ff8b4e1c588d948fc08007e7c462",
    );
  });

  it("text moved from one section to the other, or the sections swapped, changes the digest", () => {
    const digests = [skillSectionsDigest("ab", ""), skillSectionsDigest("a", "b"), skillSectionsDigest("", "ab"), skillSectionsDigest("b", "a")];
    expect(new Set(digests).size).toBe(4);
  });
});
