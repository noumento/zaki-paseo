// LRN-5, LRN-6 (BT-5h/T-0230): a learned skill is installed only from an approved version, only into the Zaki folder's
// .claude/skills/zaki-{slug}/, by real path and as plain files; Turn off removes only that skill's files and keeps
// every version; Use version n installs version n's bytes. Nothing the plugin did not write is ever deleted, and a
// link or an unexpected entry refuses the call and names it. Synthetic folders only.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SkillFile } from "../../shared/skills";
import { TEMPLATES } from "../templates/registry";
import { approveSkill, installVersion, nodeSkillInstallDeps, skillFolderName, type SkillInstallDeps, turnOffSkill } from "./install";
import { listSkillVersions, readSkillsState, readSkillVersion, writeSkillVersion } from "./store";

const POSIX_ONLY = process.platform === "win32";

const E1 = "e-0123456789ab";
const E2 = "e-0123456789ac";
const DIGEST = "d".repeat(64);
const SLUG = "board-pack";

let tmp: string;
let root: string;
let outside: string;

beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0230-install-")));
  root = path.join(tmp, "Zaki");
  outside = path.join(tmp, "outside");
  await fsp.mkdir(path.join(root, "know-how", "skills"), { recursive: true });
  await fsp.mkdir(path.join(root, "state"), { recursive: true });
  // The registry's own skills already sit in the skills home (setup writes them).
  await fsp.mkdir(path.join(root, ".claude", "skills", "compile"), { recursive: true });
  await fsp.writeFile(path.join(root, ".claude", "skills", "compile", "SKILL.md"), "registry compile skill\n");
  await fsp.mkdir(outside);
  await fsp.writeFile(path.join(outside, "keep.md"), "outside\n");
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

const home = () => path.join(root, ".claude", "skills");
const installed = (slug = SLUG) => path.join(home(), "zaki-" + slug);

const MAIN_V1 = "---\nname: zaki-board-pack\ndescription: How he builds a board pack.\n---\n\nSteps.\nRead lp-letter.md for LPs.\n";
const REF_V1 = "# LP letter\n\nShorter for LPs. Ünïcode stays.\n";
const MAIN_V2 = "---\nname: zaki-board-pack\ndescription: Version two.\n---\n\nNew steps.\n";
// A reference whose name sorts before SKILL.md in code-unit order, so SKILL.md-first is not the sort's doing.
const REF_2024 = "# 2024 recap\n\nA digit sorts before S.\n";
const V1: SkillFile[] = [
  { name: "2024-recap.md", text: REF_2024 },
  { name: "lp-letter.md", text: REF_V1 },
  { name: "SKILL.md", text: MAIN_V1 },
];
const V2: SkillFile[] = [{ name: "SKILL.md", text: MAIN_V2 }];
const OTHER: SkillFile[] = [{ name: "SKILL.md", text: "---\nname: zaki-intro-calls\ndescription: Intro calls.\n---\n\nOther.\n" }];

const approval = (slug: string, version: number, files: SkillFile[]) => ({ slug, version, files, episodes: [E1, E2], digest: DIGEST });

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
      } else out[relName] = `file(${stats.nlink}):` + (await fsp.readFile(full, "utf8"));
    }
  }
  await walk("");
  return out;
}

/** The installed folder as name -> text, the shape a version reads back in. */
const filesOf = (files: SkillFile[]) => Object.fromEntries(files.map((file) => [file.name, `file(1):${file.text}`]));

/** Deps that record every call by name and refuse to touch the disk. */
function recordingDeps(): { deps: SkillInstallDeps; calls: string[] } {
  const calls: string[] = [];
  const fail = (name: string) => async () => {
    calls.push(name);
    throw Object.assign(new Error("recorded"), { code: "EIO" });
  };
  const deps: SkillInstallDeps = {
    store: {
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
      now: () => new Date("2026-12-13T10:00:00.000Z"),
      random: () => "0a1b2c3d4e5f",
    },
    rmdir: fail("rmdir"),
    readVersion: fail("readVersion") as unknown as SkillInstallDeps["readVersion"],
  };
  return { deps, calls };
}

/** The real deps, with every unlink, write and rmdir in the skills home recorded by base name, in order. */
function tracingDeps(): { deps: SkillInstallDeps; trace: string[] } {
  const trace: string[] = [];
  const base = nodeSkillInstallDeps.store;
  const inHome = (file: string) => file.startsWith(home() + path.sep);
  const deps: SkillInstallDeps = {
    ...nodeSkillInstallDeps,
    store: {
      ...base,
      fs: {
        ...base.fs,
        unlink: async (file) => {
          if (inHome(file)) trace.push("unlink " + path.basename(file));
          return base.fs.unlink(file);
        },
        writeFile: async (file, data) => {
          if (inHome(file)) trace.push("write " + path.basename(file));
          return base.fs.writeFile(file, data);
        },
      },
    },
    rmdir: async (dir) => {
      trace.push("rmdir " + path.basename(dir));
      return nodeSkillInstallDeps.rmdir(dir);
    },
  };
  return { deps, trace };
}

describe("LRN-5: Approve writes the version, records it and installs it by real path", () => {
  it("installs exactly the saved version's bytes in .claude/skills/zaki-{slug}/ and records it as installed", async () => {
    const fixed: SkillInstallDeps = { ...nodeSkillInstallDeps, store: { ...nodeSkillInstallDeps.store, now: () => new Date("2026-12-13T10:00:00.000Z") } };
    const result = await approveSkill(root, approval(SLUG, 1, V1), fixed);
    const saved = await readSkillVersion(root, SLUG, 1);
    const state = await readSkillsState(root);
    expect(result).toEqual({ ok: true, slug: SLUG, installed: 1 });
    expect(saved.ok && (await snapshot(installed()))).toEqual(filesOf(V1));
    expect(state.ok && state.state.skills[SLUG]).toEqual({
      installed: 1,
      versions: [{ number: 1, approvedAt: "2026-12-13T10:00:00.000Z", episodes: [E1, E2], digest: DIGEST }],
      never: false,
      lastUsed: null,
    });
  });

  it("an approval the store refuses (not the next version) writes nothing to the skills home", async () => {
    const before = await snapshot(path.join(root, ".claude"));
    expect(await approveSkill(root, approval(SLUG, 2, V1))).toEqual({ ok: false, reason: "not-next" });
    expect(await snapshot(path.join(root, ".claude"))).toEqual(before);
  });

  it("a state write that fails after the version is written is answered, and nothing is installed", async () => {
    const base = nodeSkillInstallDeps.store;
    const faulty: SkillInstallDeps = {
      ...nodeSkillInstallDeps,
      store: {
        ...base,
        fs: {
          ...base.fs,
          rename: async (from, to) => {
            if (path.basename(to) === "skills.json") throw Object.assign(new Error("busy"), { code: "EBUSY" });
            return base.fs.rename(from, to);
          },
        },
      },
    };
    const result = await approveSkill(root, approval(SLUG, 1, V1), faulty);
    expect([result.ok, !result.ok && result.reason, await fsp.readdir(home())]).toEqual([false, "unwritable", ["compile"]]);
  });

  it("makes .claude/skills/ when it is missing", async () => {
    await fsp.rm(path.join(root, ".claude"), { recursive: true });
    expect(await approveSkill(root, approval(SLUG, 1, V2))).toEqual({ ok: true, slug: SLUG, installed: 1 });
    expect(await snapshot(installed())).toEqual(filesOf(V2));
  });
});

describe("LRN-6: Use version n installs version n's bytes; Turn off removes only that skill's files", () => {
  beforeEach(async () => {
    await approveSkill(root, approval("intro-calls", 1, OTHER));
    await approveSkill(root, approval(SLUG, 1, V1));
    await approveSkill(root, approval(SLUG, 2, V2));
  });

  it("Use version 1 after version 2 installs version 1's bytes, and version 2 again drops the v1-only reference file", async () => {
    const others = { other: await snapshot(installed("intro-calls")), registry: await snapshot(path.join(home(), "compile")) };
    const one = await installVersion(root, SLUG, 1);
    const atOne = await snapshot(installed());
    const two = await installVersion(root, SLUG, 2);
    const state = await readSkillsState(root);
    expect([one, atOne, two, await snapshot(installed())]).toEqual([
      { ok: true, slug: SLUG, installed: 1 },
      filesOf(V1),
      { ok: true, slug: SLUG, installed: 2 },
      filesOf(V2),
    ]);
    expect(state.ok && [state.state.skills[SLUG].installed, state.state.skills["intro-calls"].installed]).toEqual([2, 1]);
    expect({ other: await snapshot(installed("intro-calls")), registry: await snapshot(path.join(home(), "compile")) }).toEqual(others);
  });

  it("Turn off removes the skill's folder, keeps every version, records none installed, and leaves the others byte for byte", async () => {
    const others = { other: await snapshot(installed("intro-calls")), registry: await snapshot(path.join(home(), "compile")) };
    const versions = await snapshot(path.join(root, "know-how", "skills"));
    const result = await turnOffSkill(root, SLUG);
    const state = await readSkillsState(root);
    expect(result).toEqual({ ok: true, slug: SLUG, installed: null });
    expect((await fsp.readdir(home())).sort()).toEqual(["compile", "zaki-intro-calls"]);
    expect([await listSkillVersions(root, SLUG), await snapshot(path.join(root, "know-how", "skills"))]).toEqual([
      { ok: true, versions: [1, 2], unparsed: 0 },
      versions,
    ]);
    expect(state.ok && [state.state.skills[SLUG].installed, state.state.skills[SLUG].versions.length]).toEqual([null, 2]);
    expect({ other: await snapshot(installed("intro-calls")), registry: await snapshot(path.join(home(), "compile")) }).toEqual(others);
  });

  it("Turn off of a skill whose folder is already gone records none installed and touches nothing else", async () => {
    await fsp.rm(installed(), { recursive: true });
    const before = await snapshot(path.join(root, ".claude"));
    expect(await turnOffSkill(root, SLUG)).toEqual({ ok: true, slug: SLUG, installed: null });
    expect(await snapshot(path.join(root, ".claude"))).toEqual(before);
  });

  it("Turn off when the skills home is missing makes nothing", async () => {
    await fsp.rm(path.join(root, ".claude"), { recursive: true });
    expect(await turnOffSkill(root, SLUG)).toEqual({ ok: true, slug: SLUG, installed: null });
    expect(await fsp.readdir(root)).not.toContain(".claude");
  });

  it("Use version of an approved version whose folder is gone is refused as the store refuses it, and the installed skill stays", async () => {
    await fsp.rm(path.join(root, "know-how", "skills", SLUG, "v1"), { recursive: true });
    const before = await snapshot(installed());
    expect(await installVersion(root, SLUG, 1)).toEqual({ ok: false, reason: "not-found" });
    expect(await snapshot(installed())).toEqual(before);
  });

  it("Turn off of a slug with no version on disk refuses a hand-made SKILL.md, naming it, and keeps it", async () => {
    await fsp.mkdir(installed("weekly-report"));
    await fsp.writeFile(path.join(installed("weekly-report"), "SKILL.md"), "hand made\n");
    const before = await snapshot(path.join(root, ".claude"));
    expect(await turnOffSkill(root, "weekly-report")).toEqual({ ok: false, reason: "unexpected-entry", entry: "SKILL.md" });
    expect(await snapshot(path.join(root, ".claude"))).toEqual(before);
  });

  it("Turn off with state/skills.json gone still removes the skill's files and writes no state (rt1 S2)", async () => {
    await fsp.rm(path.join(root, "state", "skills.json"));
    const others = { other: await snapshot(installed("intro-calls")), registry: await snapshot(path.join(home(), "compile")) };
    expect(await turnOffSkill(root, SLUG)).toEqual({ ok: true, slug: SLUG, installed: null });
    expect([(await fsp.readdir(home())).sort(), await fsp.readdir(path.join(root, "state"))]).toEqual([["compile", "zaki-intro-calls"], []]);
    expect({ other: await snapshot(installed("intro-calls")), registry: await snapshot(path.join(home(), "compile")) }).toEqual(others);
  });

  it("a state write that fails after Use version or Turn off changed the files answers unwritable; the disk holds the change (rt1 S4)", async () => {
    const base = nodeSkillInstallDeps.store;
    const faulty: SkillInstallDeps = {
      ...nodeSkillInstallDeps,
      store: {
        ...base,
        fs: {
          ...base.fs,
          rename: async (from, to) => {
            if (path.basename(to) === "skills.json") throw Object.assign(new Error("busy"), { code: "EBUSY" });
            return base.fs.rename(from, to);
          },
        },
      },
    };
    const used = await installVersion(root, SLUG, 1, faulty);
    const atOne = await snapshot(installed());
    const off = await turnOffSkill(root, SLUG, faulty);
    const state = await readSkillsState(root);
    expect([used, atOne, off, (await fsp.readdir(home())).includes("zaki-board-pack"), state.ok && state.state.skills[SLUG].installed]).toEqual([
      { ok: false, reason: "unwritable", code: "EBUSY" },
      filesOf(V1),
      { ok: false, reason: "unwritable", code: "EBUSY" },
      false,
      2,
    ]);
  });

  it("removes SKILL.md first, writes reference files before SKILL.md, and removes the folder last", async () => {
    const { deps, trace } = tracingDeps();
    await installVersion(root, SLUG, 1, deps);
    const installTrace = [...trace];
    trace.length = 0;
    await turnOffSkill(root, SLUG, deps);
    expect([installTrace, trace]).toEqual([
      ["unlink SKILL.md", "write 2024-recap.md", "write lp-letter.md", "write SKILL.md"],
      ["unlink SKILL.md", "unlink 2024-recap.md", "unlink lp-letter.md", "rmdir zaki-board-pack"],
    ]);
  });

  it("a fault after the old files are removed and before the new ones are written heals on the next install", async () => {
    const base = nodeSkillInstallDeps.store;
    let faults = 1;
    const faulty: SkillInstallDeps = {
      ...nodeSkillInstallDeps,
      store: {
        ...base,
        fs: {
          ...base.fs,
          writeFile: async (file, data) => {
            if (file.startsWith(home()) && faults-- > 0) throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
            return base.fs.writeFile(file, data);
          },
        },
      },
    };
    const failed = await installVersion(root, SLUG, 1, faulty);
    const between = await snapshot(installed());
    const healed = await installVersion(root, SLUG, 1);
    expect([failed, between, healed, await snapshot(installed())]).toEqual([
      { ok: false, reason: "unwritable", code: "ENOSPC" },
      {},
      { ok: true, slug: SLUG, installed: 1 },
      filesOf(V1),
    ]);
  });
});

describe("LRN-5: only an approved version installs, and only the files the store returns", () => {
  it("a version on disk that state/skills.json does not record is refused as not-approved and nothing is installed", async () => {
    await writeSkillVersion(root, SLUG, 1, V1);
    const before = await snapshot(path.join(root, ".claude"));
    expect(await installVersion(root, SLUG, 1)).toEqual({ ok: false, reason: "not-approved" });
    expect(await snapshot(path.join(root, ".claude"))).toEqual(before);
  });

  it("an approved skill's version that is not recorded is refused as not-approved", async () => {
    await approveSkill(root, approval(SLUG, 1, V1));
    await writeSkillVersion(root, SLUG, 2, V2);
    const before = await snapshot(installed());
    expect(await installVersion(root, SLUG, 2)).toEqual({ ok: false, reason: "not-approved" });
    expect(await snapshot(installed())).toEqual(before);
  });

  it("an unreadable state/skills.json refuses install and Turn off, and the skills home is not made", async () => {
    await fsp.rm(path.join(root, ".claude"), { recursive: true });
    await fsp.writeFile(path.join(root, "state", "skills.json"), "{not json");
    expect([await installVersion(root, SLUG, 1), await turnOffSkill(root, SLUG)]).toEqual([
      { ok: false, reason: "unreadable" },
      { ok: false, reason: "unreadable" },
    ]);
    expect(await fsp.readdir(root)).not.toContain(".claude");
  });

  it("the operating system's own files in a version folder are never installed", async () => {
    await approveSkill(root, approval(SLUG, 1, V1));
    await fsp.writeFile(path.join(root, "know-how", "skills", SLUG, "v1", ".DS_Store"), "finder");
    await fsp.writeFile(path.join(root, "know-how", "skills", SLUG, "v1", "Thumbs.db"), "explorer");
    expect(await installVersion(root, SLUG, 1)).toEqual({ ok: true, slug: SLUG, installed: 1 });
    expect(await snapshot(installed())).toEqual(filesOf(V1));
  });

  it("a version whose file names collide when letter case is ignored is refused before anything is written", async () => {
    await approveSkill(root, approval(SLUG, 1, V1));
    const before = await snapshot(path.join(root, ".claude"));
    const colliding: SkillInstallDeps = {
      ...nodeSkillInstallDeps,
      readVersion: async () => ({ ok: true, files: [{ name: "SKILL.md", text: MAIN_V1 }, { name: "skill.md", text: "shadow\n" }] }),
    };
    expect(await installVersion(root, SLUG, 1, colliding)).toEqual({ ok: false, reason: "name-collision" });
    expect(await snapshot(path.join(root, ".claude"))).toEqual(before);
  });

  it("a version holding a name the plugin never writes, or no SKILL.md, is refused before anything is written", async () => {
    await approveSkill(root, approval(SLUG, 1, V1));
    const before = await snapshot(path.join(root, ".claude"));
    const reading = (files: SkillFile[]): SkillInstallDeps => ({ ...nodeSkillInstallDeps, readVersion: async () => ({ ok: true, files }) });
    expect([
      await installVersion(root, SLUG, 1, reading([{ name: "SKILL.md", text: MAIN_V1 }, { name: ".DS_Store", text: "x" }])),
      await installVersion(root, SLUG, 1, reading([{ name: "SKILL.md", text: MAIN_V1 }, { name: "../escape.md", text: "x" }])),
      await installVersion(root, SLUG, 1, reading([{ name: "lp-letter.md", text: REF_V1 }])),
    ]).toEqual([
      { ok: false, reason: "not-a-skill-version" },
      { ok: false, reason: "not-a-skill-version" },
      { ok: false, reason: "not-a-skill-version" },
    ]);
    expect(await snapshot(path.join(root, ".claude"))).toEqual(before);
  });
});

describe("LRN-5: a slug or version of the wrong shape is refused before any path is built", () => {
  const BAD_SLUGS: unknown[] = ["../x", "Board-pack", "a/b", "a\\b", "", "zaki-x/..", ".claude", 5, null];

  it.each(BAD_SLUGS)("slug %j is refused as bad-shape by install, Turn off and Approve with no file call", async (slug) => {
    const { deps, calls } = recordingDeps();
    expect([
      await installVersion(root, slug as string, 1, deps),
      await turnOffSkill(root, slug as string, deps),
      await approveSkill(root, approval(slug as string, 1, V1), deps),
    ]).toEqual([
      { ok: false, reason: "bad-shape" },
      { ok: false, reason: "bad-shape" },
      { ok: false, reason: "bad-shape" },
    ]);
    expect(calls).toEqual([]);
  });

  it.each([0, -1, 1.5, 10000, Number.NaN])("version %j is refused as bad-shape with no file call", async (n) => {
    const { deps, calls } = recordingDeps();
    expect(await installVersion(root, SLUG, n, deps)).toEqual({ ok: false, reason: "bad-shape" });
    expect(calls).toEqual([]);
  });

  it("a Zaki folder that is not a full path is refused with no file call", async () => {
    const { deps, calls } = recordingDeps();
    expect([await installVersion("Zaki", SLUG, 1, deps), await turnOffSkill("Zaki", SLUG, deps)]).toEqual([
      { ok: false, reason: "outside-zaki-folder" },
      { ok: false, reason: "outside-zaki-folder" },
    ]);
    expect(calls).toEqual([]);
  });

  it("the installed folder's name is zaki- and the slug, and no registry skill's folder carries that prefix", () => {
    const registrySkills = TEMPLATES.files
      .map((file) => file.path.split("/"))
      .filter((parts) => parts.length === 4 && parts[0] === ".claude" && parts[1] === "skills")
      .map((parts) => parts[2]);
    expect(registrySkills).toEqual(expect.arrayContaining(["brain-search", "compile", "gather", "learning", "onboarding"]));
    expect([skillFolderName(SLUG), registrySkills.filter((name) => name.toLowerCase().startsWith("zaki-"))]).toEqual(["zaki-board-pack", []]);
  });
});

describe("LRN-5: a link or an unexpected entry where install works refuses the call, names it, and changes nothing", () => {
  beforeEach(async () => {
    await approveSkill(root, approval(SLUG, 1, V1));
  });

  it.skipIf(POSIX_ONLY).each([
    [".claude", () => path.join(root, ".claude")],
    ["skills", () => home()],
    ["zaki-board-pack", () => installed()],
  ])("(POSIX only) a link at %s to a folder outside is refused for install and Turn off, naming it", async (name, at) => {
    await fsp.rm(at(), { recursive: true });
    await fsp.symlink(outside, at());
    const before = { outside: await snapshot(outside), zaki: await snapshot(root) };
    expect([await installVersion(root, SLUG, 1), await turnOffSkill(root, SLUG)]).toEqual([
      { ok: false, reason: "unexpected-entry", entry: name },
      { ok: false, reason: "unexpected-entry", entry: name },
    ]);
    expect({ outside: await snapshot(outside), zaki: await snapshot(root) }).toEqual(before);
  });

  it.skipIf(POSIX_ONLY)("(POSIX only) a link at zaki-{slug} that points nowhere is refused, naming it, and nothing is made through it", async () => {
    await fsp.rm(installed(), { recursive: true });
    await fsp.symlink(path.join(outside, "made"), installed());
    expect(await installVersion(root, SLUG, 1)).toEqual({ ok: false, reason: "unexpected-entry", entry: "zaki-board-pack" });
    expect(await fsp.readdir(outside)).toEqual(["keep.md"]);
  });

  it.skipIf(POSIX_ONLY)("(POSIX only) a link file inside the skill's folder is refused, naming it, and its target is untouched", async () => {
    await fsp.unlink(path.join(installed(), "lp-letter.md"));
    await fsp.symlink(path.join(outside, "keep.md"), path.join(installed(), "lp-letter.md"));
    const before = { outside: await snapshot(outside), skill: await snapshot(installed()) };
    expect([await installVersion(root, SLUG, 1), await turnOffSkill(root, SLUG)]).toEqual([
      { ok: false, reason: "unexpected-entry", entry: "lp-letter.md" },
      { ok: false, reason: "unexpected-entry", entry: "lp-letter.md" },
    ]);
    expect({ outside: await snapshot(outside), skill: await snapshot(installed()) }).toEqual(before);
  });

  it.each([
    ["notes.txt", async (dir: string) => fsp.writeFile(path.join(dir, "notes.txt"), "his\n")],
    // Red-team rt1 B1: a name of a reference file's shape that no version holds is his, not the plugin's.
    ["my-own-notes.md", async (dir: string) => fsp.writeFile(path.join(dir, "my-own-notes.md"), "his\n")],
    ["Skill.md", async (dir: string) => fsp.writeFile(path.join(dir, "Skill.md"), "his\n")],
    ["extra.md", async (dir: string) => fsp.mkdir(path.join(dir, "extra.md"))],
    ["lp-letter.md", async (dir: string) => fsp.link(path.join(dir, "lp-letter.md"), path.join(outside, "second-name.md"))],
  ])("an unexpected %s in the skill's folder is refused for install and Turn off, naming it, and nothing is deleted", async (name, plant) => {
    // On a disk that ignores letter case, Skill.md is the same file as SKILL.md: plant it in place of SKILL.md there.
    if (name === "Skill.md") await fsp.unlink(path.join(installed(), "SKILL.md"));
    await plant(installed());
    const before = { outside: await snapshot(outside), skill: await snapshot(installed()) };
    expect([await installVersion(root, SLUG, 1), await turnOffSkill(root, SLUG)]).toEqual([
      { ok: false, reason: "unexpected-entry", entry: name },
      { ok: false, reason: "unexpected-entry", entry: name },
    ]);
    expect({ outside: await snapshot(outside), skill: await snapshot(installed()) }).toEqual(before);
  });

  it.skipIf(POSIX_ONLY)("(POSIX only) a link that appears where install is making the skill's folder is refused, naming it", async () => {
    await fsp.rm(installed(), { recursive: true });
    const base = nodeSkillInstallDeps.store;
    const racing: SkillInstallDeps = {
      ...nodeSkillInstallDeps,
      store: {
        ...base,
        fs: {
          ...base.fs,
          mkdir: async (dir, options) => (path.basename(dir) === "zaki-board-pack" ? fsp.symlink(outside, dir) : base.fs.mkdir(dir, options)),
        },
      },
    };
    expect(await installVersion(root, SLUG, 1, racing)).toEqual({ ok: false, reason: "unexpected-entry", entry: "zaki-board-pack" });
    expect(await fsp.readdir(outside)).toEqual(["keep.md"]);
  });

  it.skipIf(POSIX_ONLY)("(POSIX only) a link named .DS_Store in the skill's folder is refused, naming it, and kept (rt1 S1)", async () => {
    await fsp.symlink(path.join(outside, "keep.md"), path.join(installed(), ".DS_Store"));
    const before = { outside: await snapshot(outside), skill: await snapshot(installed()) };
    expect([await installVersion(root, SLUG, 1), await turnOffSkill(root, SLUG)]).toEqual([
      { ok: false, reason: "unexpected-entry", entry: ".DS_Store" },
      { ok: false, reason: "unexpected-entry", entry: ".DS_Store" },
    ]);
    expect({ outside: await snapshot(outside), skill: await snapshot(installed()) }).toEqual(before);
  });

  it.skipIf(POSIX_ONLY)("(POSIX only) when the versions cannot be listed, no installed file counts as the plugin's: Turn off refuses and keeps them", async () => {
    const versions = path.join(root, "know-how", "skills", SLUG);
    await fsp.rename(versions, path.join(outside, "moved"));
    await fsp.symlink(path.join(outside, "moved"), versions);
    const before = await snapshot(installed());
    expect(await turnOffSkill(root, SLUG)).toEqual({ ok: false, reason: "unexpected-entry", entry: "2024-recap.md" });
    expect(await snapshot(installed())).toEqual(before);
  });

  it("a folder named Desktop.ini in the skill's folder is refused, naming it, and kept (rt1 S1)", async () => {
    await fsp.mkdir(path.join(installed(), "Desktop.ini"));
    await fsp.writeFile(path.join(installed(), "Desktop.ini", "SKILL.md"), "hidden\n");
    const before = await snapshot(installed());
    expect([await installVersion(root, SLUG, 1), await turnOffSkill(root, SLUG)]).toEqual([
      { ok: false, reason: "unexpected-entry", entry: "Desktop.ini" },
      { ok: false, reason: "unexpected-entry", entry: "Desktop.ini" },
    ]);
    expect(await snapshot(installed())).toEqual(before);
  });

  it.skipIf(POSIX_ONLY)("(POSIX only) an entry whose name cannot be shown is refused with the name left out", async () => {
    await fsp.writeFile(path.join(installed(), "line\nbreak"), "x");
    expect(await installVersion(root, SLUG, 1)).toEqual({ ok: false, reason: "unexpected-entry", entry: null });
  });

  it("a plain file at zaki-{slug} is refused, naming it, and is kept", async () => {
    await fsp.rm(installed(), { recursive: true });
    await fsp.writeFile(installed(), "a file\n");
    expect([await installVersion(root, SLUG, 1), await turnOffSkill(root, SLUG)]).toEqual([
      { ok: false, reason: "unexpected-entry", entry: "zaki-board-pack" },
      { ok: false, reason: "unexpected-entry", entry: "zaki-board-pack" },
    ]);
    expect(await fsp.readFile(installed(), "utf8")).toBe("a file\n");
  });

  it("the operating system's own files in the skill's folder are skipped, never deleted: Turn off leaves the folder with only them", async () => {
    await fsp.writeFile(path.join(installed(), ".DS_Store"), "finder");
    expect(await installVersion(root, SLUG, 1)).toEqual({ ok: true, slug: SLUG, installed: 1 });
    expect(await turnOffSkill(root, SLUG)).toEqual({ ok: true, slug: SLUG, installed: null });
    expect(await snapshot(installed())).toEqual({ ".DS_Store": "file(1):finder" });
  });
});

// BT-5h/T-0247 acceptance (T-0229 S-2, T-0232 S1): "constructor" passes the slug rule and is a key every object
// inherits; each slug lookup in install.ts reads only the state's own keys.
describe("LRN-5, LRN-6: a skill named constructor is looked up as an own key only", () => {
  const CTOR_SLUG: string = "constructor";
  const CTOR: SkillFile[] = [{ name: "SKILL.md", text: "---\nname: zaki-constructor\ndescription: Constructor.\n---\n\nSteps.\n" }];
  const otherState = async () => {
    expect((await approveSkill(root, approval("intro-calls", 1, OTHER))).ok).toBe(true);
    return fsp.readFile(path.join(root, "state", "skills.json"), "utf8");
  };

  it("Approve of constructor installs version 1 and records it as the state's own entry", async () => {
    const answer = await approveSkill(root, approval("constructor", 1, CTOR));
    const state = await readSkillsState(root);
    expect([answer, await snapshot(installed("constructor")), state.ok && Object.hasOwn(state.state.skills, "constructor"), state.ok && state.state.skills[CTOR_SLUG].installed]).toEqual([
      { ok: true, slug: "constructor", installed: 1 },
      filesOf(CTOR),
      true,
      1,
    ]);
  });

  it("Use version of constructor with no entry is refused as not-approved and installs nothing", async () => {
    const before = await otherState();
    expect([await installVersion(root, "constructor", 1), await fsp.readFile(path.join(root, "state", "skills.json"), "utf8"), await snapshot(home())]).toEqual([
      { ok: false, reason: "not-approved" },
      before,
      expect.not.objectContaining({ "zaki-constructor/": "dir" }),
    ]);
  });

  it("Turn off of constructor with no entry answers none installed and writes no state", async () => {
    const before = await otherState();
    expect([await turnOffSkill(root, "constructor"), await fsp.readFile(path.join(root, "state", "skills.json"), "utf8")]).toEqual([{ ok: true, slug: "constructor", installed: null }, before]);
  });
});
