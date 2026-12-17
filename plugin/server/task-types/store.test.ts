// TTY-1, TTY-4, FLD-2 (BT-5g/T-0203): the task type store writes, reads and lists a page only at
// know-how/task-types/{slug}.md, by real path inside the Zaki folder, as a plain file with no other name, whole.
// A slug from data is checked before any path is built. Synthetic folders only.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptySections, MAX_TASK_TYPE_FILE_BYTES, serializeTaskTypePage, type TaskTypePage, type TaskTypeSections } from "../../shared/task-types";
import { nodeApplyDeps } from "../learning/apply";
import { createPage, listTaskTypes, makeTopLevel, nodeTaskTypeStoreDeps, readTaskType, replaceText, setStatus, setTrust, type TaskTypeStoreDeps } from "./store";

const POSIX_ONLY = process.platform === "win32";

const T1 = new Date("2026-12-13T10:00:00.000Z");
const T2 = new Date("2026-12-14T11:00:00.000Z");
const T3 = new Date("2026-12-15T12:00:00.000Z");
const E1 = "e-0123456789ab";
const E2 = "e-00000000000b";

let tmp: string;
let root: string;
let outside: string;

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0203-task-types-"));
  root = path.join(tmp, "Zaki");
  outside = path.join(tmp, "outside");
  await fsp.mkdir(path.join(root, "know-how"), { recursive: true });
  await fsp.mkdir(outside);
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

const folder = () => path.join(root, "know-how", "task-types");
const pageFile = (slug: string) => path.join(folder(), slug + ".md");
const clock = (at: Date) => () => at;

/** A page as the plugin writes it, for planting. */
function page(slug: string, change: Partial<TaskTypePage> = {}): TaskTypePage {
  return { name: slug, slug, partOf: null, status: "active", trust: "suggest", episodes: [E1], updated: T1.toISOString(), sections: emptySections(), ...change };
}

async function plant(slug: string, text: string): Promise<void> {
  await fsp.mkdir(folder(), { recursive: true });
  await fsp.writeFile(pageFile(slug), text);
}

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
function recordingDeps(): { deps: TaskTypeStoreDeps; calls: string[] } {
  const calls: string[] = [];
  const fail = (name: string) => async () => {
    calls.push(name);
    throw Object.assign(new Error("recorded"), { code: "EIO" });
  };
  const deps: TaskTypeStoreDeps = {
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
  };
  return { deps, calls };
}

const SECTIONS: TaskTypeSections = { ...emptySections(), "Usual steps": "1. Gather [e-0123456789ab]", "His usual corrections": "Shorter. [e-00000000000b]" };

describe("TTY-1: createPage writes a page only the plugin makes", () => {
  it("createPage writes know-how/task-types/{slug}.md as the serialized page, and readTaskType reads it back equal", async () => {
    const created = await createPage(root, { name: "Board pack", partOf: null, episodes: [E1, E2], sections: { "Usual steps": "1. Gather [e-0123456789ab]" } }, nodeTaskTypeStoreDeps, clock(T1));
    const expected: TaskTypePage = {
      name: "Board pack",
      slug: "board-pack",
      partOf: null,
      status: "active",
      trust: "suggest",
      episodes: [E1, E2],
      updated: T1.toISOString(),
      sections: { ...emptySections(), "Usual steps": "1. Gather [e-0123456789ab]" },
    };
    expect(created).toEqual({ ok: true, slug: "board-pack", page: expected });
    expect(await fsp.readFile(pageFile("board-pack"), "utf8")).toBe(serializeTaskTypePage(expected));
    expect(await readTaskType(root, "board-pack")).toEqual({ ok: true, page: expected });
  });

  it("createPage makes a missing know-how/ and task-types/ folder itself", async () => {
    await fsp.rm(path.join(root, "know-how"), { recursive: true });
    const created = await createPage(root, { name: "Intro calls", partOf: null, episodes: [] }, nodeTaskTypeStoreDeps, clock(T1));
    expect([created.ok, (await fsp.lstat(folder())).isDirectory(), (await fsp.readdir(folder())).sort()]).toEqual([true, true, ["intro-calls.md"]]);
  });

  it("two pages with names that give one slug are board-pack and board-pack-2, and a file in another letter case counts as taken", async () => {
    const first = await createPage(root, { name: "Board pack", partOf: null, episodes: [] });
    const second = await createPage(root, { name: "BOARD   PACK", partOf: null, episodes: [] });
    await fsp.writeFile(path.join(folder(), "Weekly-Update.md"), "not a page");
    const third = await createPage(root, { name: "weekly update", partOf: null, episodes: [] });
    expect([first.ok && first.slug, second.ok && second.slug, third.ok && third.slug]).toEqual(["board-pack", "board-pack-2", "weekly-update-2"]);
  });

  it("two creates of one name at the same moment take two slugs", async () => {
    const [a, b] = await Promise.all([createPage(root, { name: "Deal memo", partOf: null, episodes: [] }), createPage(root, { name: "Deal memo", partOf: null, episodes: [] })]);
    expect([a.ok && a.slug, b.ok && b.slug].sort()).toEqual(["deal-memo", "deal-memo-2"]);
  });

  it("createPage gives the name CLAUDE the page claude-2.md, never claude.md", async () => {
    const created = await createPage(root, { name: "CLAUDE", partOf: null, episodes: [] });
    expect([created.ok && created.slug, (await fsp.readdir(folder())).sort()]).toEqual(["claude-2", ["claude-2.md"]]);
  });

  it.each([
    ["an empty name", "", "name-unusable"],
    ["a name of spaces only", "   ", "name-unusable"],
    ["a name with a line break", "a\nb", "invalid"],
    ["a name over 80 characters", "n".repeat(81), "invalid"],
  ])("createPage refuses %s and makes nothing", async (_, name, reason) => {
    await fsp.rm(path.join(root, "know-how"), { recursive: true });
    const before = await snapshot(root);
    expect(await createPage(root, { name, partOf: null, episodes: [] })).toEqual({ ok: false, reason });
    expect(await snapshot(root)).toEqual(before);
  });

  it("createPage gives names with no usable letter or digit the slugs task-type and task-type-2, keeping each real name (rt1 SHOULD-4)", async () => {
    const greek = await createPage(root, { name: "Συνάντηση", partOf: null, episodes: [] });
    const japanese = await createPage(root, { name: "日本語", partOf: null, episodes: [] });
    expect([greek.ok && [greek.slug, greek.page.name], japanese.ok && [japanese.slug, japanese.page.name], (await readTaskType(root, "task-type-2")).ok]).toEqual([
      ["task-type", "Συνάντηση"],
      ["task-type-2", "日本語"],
      true,
    ]);
  });

  it("createPage refuses a section that would not read back, and writes nothing", async () => {
    const result = await createPage(root, { name: "Board pack", partOf: null, episodes: [], sections: { "Usual steps": "a\n## Examples\nb" } });
    expect([result, await fsp.readdir(folder()).catch(() => [])]).toEqual([{ ok: false, reason: "invalid" }, []]);
  });

  it("createPage takes a parent only when it is an existing page, and refuses a parent slug of another shape before any lookup", async () => {
    await plant("reporting", serializeTaskTypePage(page("reporting")));
    const missing = await createPage(root, { name: "Board pack", partOf: "planning", episodes: [] });
    const { deps, calls } = recordingDeps();
    const shaped = await createPage(root, { name: "Board pack", partOf: "../reporting", episodes: [] }, deps);
    const ok = await createPage(root, { name: "Board pack", partOf: "reporting", episodes: [] });
    expect([missing, shaped, calls, ok.ok && ok.page.partOf]).toEqual([{ ok: false, reason: "bad-parent" }, { ok: false, reason: "bad-shape" }, [], "reporting"]);
  });

  it("createPage refuses a Zaki folder that is not a full path", async () => {
    expect(await createPage("relative/Zaki", { name: "Board pack", partOf: null, episodes: [] })).toEqual({ ok: false, reason: "outside-zaki-folder" });
  });

  it("createPage answers unwritable with the code when the save fails, and leaves no page", async () => {
    const deps: TaskTypeStoreDeps = {
      ...nodeTaskTypeStoreDeps,
      fs: { ...nodeTaskTypeStoreDeps.fs, rename: async () => Promise.reject(Object.assign(new Error("io"), { code: "EIO" })) },
    };
    const result = await createPage(root, { name: "Board pack", partOf: null, episodes: [] }, deps);
    expect([result, await fsp.readdir(folder())]).toEqual([{ ok: false, reason: "unwritable", code: "EIO" }, []]);
  });
});

describe("traversal: a slug from data is refused before any path is built", () => {
  const BAD = ["a/b", "a\\b", "..", "../x", "../../etc/passwd", "x.md", "Board-Pack", "claude", "CLAUDE", "", "a".repeat(61)];

  it.each(BAD)("readTaskType, replaceText and setStatus refuse the slug %j with no file operation", async (slug) => {
    const { deps, calls } = recordingDeps();
    const results = [
      await readTaskType(root, slug, deps),
      await replaceText(root, slug, { sections: SECTIONS, episodes: [] }, deps),
      await setStatus(root, slug, "off", deps),
    ];
    expect([results, calls]).toEqual([[{ ok: false, reason: "bad-shape" }, { ok: false, reason: "bad-shape" }, { ok: false, reason: "bad-shape" }], []]);
  });

  it("setStatus refuses a status it does not know with no file operation", async () => {
    const { deps, calls } = recordingDeps();
    expect([await setStatus(root, "board-pack", "paused" as "off", deps), calls]).toEqual([{ ok: false, reason: "invalid" }, []]);
  });
});

describe("links: the folders and the page must be real, exactly where the store names them", () => {
  it.skipIf(POSIX_ONLY)("a linked task-types/ folder is refused by every call and nothing is written through it (POSIX only)", async () => {
    await fsp.writeFile(path.join(outside, "board-pack.md"), serializeTaskTypePage(page("board-pack")));
    await fsp.symlink(outside, folder());
    const before = await snapshot(outside);
    const results = [
      await readTaskType(root, "board-pack"),
      await listTaskTypes(root),
      await createPage(root, { name: "Board pack", partOf: null, episodes: [] }),
      await replaceText(root, "board-pack", { sections: SECTIONS, episodes: [] }),
      await setStatus(root, "board-pack", "off"),
    ];
    expect([results.map((r) => r.ok || r.reason), await snapshot(outside)]).toEqual([
      ["outside-zaki-folder", "outside-zaki-folder", "outside-zaki-folder", "outside-zaki-folder", "outside-zaki-folder"],
      before,
    ]);
  });

  it.skipIf(POSIX_ONLY)("a linked know-how/ folder is refused and nothing is written through it (POSIX only)", async () => {
    await fsp.rm(path.join(root, "know-how"), { recursive: true });
    await fsp.mkdir(path.join(outside, "task-types"));
    await fsp.writeFile(path.join(outside, "task-types", "board-pack.md"), serializeTaskTypePage(page("board-pack")));
    await fsp.symlink(outside, path.join(root, "know-how"));
    const before = await snapshot(outside);
    const results = [await readTaskType(root, "board-pack"), await createPage(root, { name: "Intro", partOf: null, episodes: [] }), await listTaskTypes(root)];
    expect([results.map((r) => r.ok || r.reason), await snapshot(outside)]).toEqual([["outside-zaki-folder", "outside-zaki-folder", "outside-zaki-folder"], before]);
  });

  it.skipIf(POSIX_ONLY)("a page that is a link is refused, read or written, and its target is never changed (POSIX only)", async () => {
    const target = path.join(outside, "board-pack.md");
    await fsp.writeFile(target, serializeTaskTypePage(page("board-pack")));
    await fsp.mkdir(folder(), { recursive: true });
    await fsp.symlink(target, pageFile("board-pack"));
    const before = await snapshot(outside);
    const results = [await readTaskType(root, "board-pack"), await setStatus(root, "board-pack", "off"), await replaceText(root, "board-pack", { sections: SECTIONS, episodes: [] })];
    expect([results.map((r) => r.ok || r.reason), await snapshot(outside)]).toEqual([["not-a-plain-file", "not-a-plain-file", "not-a-plain-file"], before]);
  });

  it.skipIf(POSIX_ONLY)("a page with a second name (a hard link) is refused, read or written (POSIX only)", async () => {
    await plant("board-pack", serializeTaskTypePage(page("board-pack")));
    await fsp.link(pageFile("board-pack"), path.join(outside, "second-name.md"));
    const before = await snapshot(outside);
    const results = [await readTaskType(root, "board-pack"), await setStatus(root, "board-pack", "off")];
    expect([results.map((r) => r.ok || r.reason), await snapshot(outside)]).toEqual([["not-a-plain-file", "not-a-plain-file"], before]);
  });

  it("a page saved under another letter case is never read as the slug's page", async () => {
    await plant("Board-Pack", serializeTaskTypePage(page("board-pack")));
    const caseless = await fsp
      .access(pageFile("board-pack"))
      .then(() => true)
      .catch(() => false);
    expect(await readTaskType(root, "board-pack")).toEqual({ ok: false, reason: caseless ? "not-a-plain-file" : "not-found" });
  });
});

describe("TTY-1: a page reads back whole or is refused", () => {
  it("readTaskType answers not-found for a page that does not exist, and for a folder that does not exist", async () => {
    const noFolder = await readTaskType(root, "board-pack");
    await fsp.mkdir(folder());
    expect([noFolder, await readTaskType(root, "board-pack")]).toEqual([
      { ok: false, reason: "not-found" },
      { ok: false, reason: "not-found" },
    ]);
  });

  it("readTaskType refuses a page whose frontmatter names another slug", async () => {
    await plant("board-pack", serializeTaskTypePage(page("deal-memo")));
    expect(await readTaskType(root, "board-pack")).toEqual({ ok: false, reason: "not-a-task-type" });
  });

  it("readTaskType refuses a page that does not parse", async () => {
    await plant("board-pack", serializeTaskTypePage(page("board-pack")).replace("## Examples\n", "## Example\n"));
    expect(await readTaskType(root, "board-pack")).toEqual({ ok: false, reason: "not-a-task-type" });
  });

  it("readTaskType reads a page of exactly the cap's bytes, and refuses one byte more", async () => {
    // Sections of "x", 8,000 at most each, the last sized so the page is exactly the cap (2 bytes of framing each).
    const sections = emptySections();
    let remaining = MAX_TASK_TYPE_FILE_BYTES - Buffer.byteLength(serializeTaskTypePage(page("board-pack")));
    for (const heading of Object.keys(sections) as (keyof TaskTypeSections)[]) {
      if (remaining < 3) break;
      const length = Math.min(8000, remaining - 2);
      sections[heading] = "x".repeat(length);
      remaining -= length + 2;
    }
    const atCap = page("board-pack", { sections });
    const text = serializeTaskTypePage(atCap);
    await plant("board-pack", text);
    const read = await readTaskType(root, "board-pack");
    await plant("board-pack", text.replace("## Examples\n\n", "## Examples\n\nx"));
    expect([remaining, Buffer.byteLength(text), read, await readTaskType(root, "board-pack")]).toEqual([
      0,
      MAX_TASK_TYPE_FILE_BYTES,
      { ok: true, page: atCap },
      { ok: false, reason: "too-large" },
    ]);
  });

  it("readTaskType refuses a folder where the page should be", async () => {
    await fsp.mkdir(pageFile("board-pack"), { recursive: true });
    expect(await readTaskType(root, "board-pack")).toEqual({ ok: false, reason: "not-a-plain-file" });
  });
});

describe("TTY-4: replaceText and setStatus keep what the plugin owns", () => {
  it("replaceText keeps status off, name, parent and trust, takes the new sections and episodes, and moves updated", async () => {
    await plant("reporting", serializeTaskTypePage(page("reporting")));
    const created = await createPage(root, { name: "Board pack", partOf: "reporting", episodes: [E1] }, nodeTaskTypeStoreDeps, clock(T1));
    const off = await setStatus(root, "board-pack", "off", nodeTaskTypeStoreDeps, clock(T2));
    const replaced = await replaceText(root, "board-pack", { sections: SECTIONS, episodes: [E2, E1] }, nodeTaskTypeStoreDeps, clock(T3));
    const expected: TaskTypePage = {
      name: "Board pack",
      slug: "board-pack",
      partOf: "reporting",
      status: "off",
      trust: "suggest",
      episodes: [E2, E1],
      updated: T3.toISOString(),
      sections: SECTIONS,
    };
    expect([created.ok, off.ok && off.page.status, replaced]).toEqual([true, "off", { ok: true, page: expected }]);
    expect(await fsp.readFile(pageFile("board-pack"), "utf8")).toBe(serializeTaskTypePage(expected));
  });

  it("replaceText keeps a trust level he set, not the default", async () => {
    await plant("board-pack", serializeTaskTypePage(page("board-pack", { trust: "check-ins", name: "Board pack" })));
    const replaced = await replaceText(root, "board-pack", { sections: SECTIONS, episodes: [E1] }, nodeTaskTypeStoreDeps, clock(T3));
    expect(replaced.ok && [replaced.page.trust, replaced.page.name]).toEqual(["check-ins", "Board pack"]);
  });

  it("setStatus turns a page off and on again, changing only status and updated", async () => {
    await plant("board-pack", serializeTaskTypePage(page("board-pack", { sections: SECTIONS })));
    const off = await setStatus(root, "board-pack", "off", nodeTaskTypeStoreDeps, clock(T2));
    const on = await setStatus(root, "board-pack", "active", nodeTaskTypeStoreDeps, clock(T3));
    expect([off, on]).toEqual([
      { ok: true, page: page("board-pack", { sections: SECTIONS, status: "off", updated: T2.toISOString() }) },
      { ok: true, page: page("board-pack", { sections: SECTIONS, status: "active", updated: T3.toISOString() }) },
    ]);
  });

  it.each([
    ["a page that does not exist", null, "not-found"],
    ["a page that does not parse", "garbage\n", "not-a-task-type"],
  ])("replaceText and setStatus refuse %s and change nothing", async (_, text, reason) => {
    await fsp.mkdir(folder(), { recursive: true });
    if (text !== null) await fsp.writeFile(pageFile("board-pack"), text);
    const before = await snapshot(root);
    const results = [await replaceText(root, "board-pack", { sections: SECTIONS, episodes: [] }), await setStatus(root, "board-pack", "off")];
    expect([results, await snapshot(root)]).toEqual([[{ ok: false, reason }, { ok: false, reason }], before]);
  });

  it("replaceText refuses new text that would not read back, and leaves the page as it was", async () => {
    const original = serializeTaskTypePage(page("board-pack"));
    await plant("board-pack", original);
    const bad = await replaceText(root, "board-pack", { sections: { ...SECTIONS, Examples: "x\n## Usual steps\ny" }, episodes: [] });
    const badEpisode = await replaceText(root, "board-pack", { sections: SECTIONS, episodes: ["../e"] });
    expect([bad, badEpisode, await fsp.readFile(pageFile("board-pack"), "utf8")]).toEqual([{ ok: false, reason: "invalid" }, { ok: false, reason: "invalid" }, original]);
  });
});

describe("TTY-4: listTaskTypes", () => {
  it("listTaskTypes answers every page in slug order and counts, never names, every other entry", async () => {
    await plant("deal-memo", serializeTaskTypePage(page("deal-memo", { status: "off" })));
    await plant("board-pack", serializeTaskTypePage(page("board-pack", { partOf: "deal-memo" })));
    await fsp.writeFile(path.join(folder(), "notes.txt"), "x");
    await fsp.writeFile(path.join(folder(), "CLAUDE.md"), serializeTaskTypePage(page("claude-2")));
    await fsp.writeFile(path.join(folder(), "broken.md"), "garbage");
    await fsp.writeFile(path.join(folder(), "named-wrong.md"), serializeTaskTypePage(page("board-pack")));
    await fsp.mkdir(path.join(folder(), "sub.md"));
    const listed = await listTaskTypes(root);
    expect(listed).toEqual({
      ok: true,
      taskTypes: [
        { slug: "board-pack", name: "board-pack", partOf: "deal-memo", status: "active", trust: "suggest", updated: T1.toISOString() },
        { slug: "deal-memo", name: "deal-memo", partOf: null, status: "off", trust: "suggest", updated: T1.toISOString() },
      ],
      unparsed: 5,
    });
  });

  it.skipIf(POSIX_ONLY)("listTaskTypes counts a page that is a link, and never reads its target (POSIX only)", async () => {
    await fsp.writeFile(path.join(outside, "x.md"), serializeTaskTypePage(page("linked")));
    await plant("board-pack", serializeTaskTypePage(page("board-pack")));
    await fsp.symlink(path.join(outside, "x.md"), pageFile("linked"));
    const listed = await listTaskTypes(root);
    expect(listed.ok && [listed.taskTypes.map((t) => t.slug), listed.unparsed]).toEqual([["board-pack"], 1]);
  });

  it("listTaskTypes answers an empty list when the folder does not exist yet", async () => {
    expect(await listTaskTypes(root)).toEqual({ ok: true, taskTypes: [], unparsed: 0 });
  });
});

// LRN-10 (BT-5h/T-0246): Make this a kind of work of its own. Only the part_of and updated lines change; a page that is
// already top-level is refused under the write lock; a slug from data is refused before any path is built.
describe("LRN-10: makeTopLevel makes a child task type a top-level one", () => {
  const ODD = "  -  Pull  the numbers\t[e-0123456789ab]";
  const CHILD_SECTIONS: TaskTypeSections = { ...emptySections(), "Usual steps": ODD + "\n1. Gather [e-0123456789ab]" };

  it("makeTopLevel changes only the part_of and updated lines, byte for byte, and keeps a line of odd spacing", async () => {
    const child = page("board-pack", { name: "Board pack", partOf: "reporting", status: "off", trust: "check-ins", sections: CHILD_SECTIONS });
    await plant("reporting", serializeTaskTypePage(page("reporting")));
    await plant("board-pack", serializeTaskTypePage(child));
    const before = (await fsp.readFile(pageFile("board-pack"), "utf8")).split("\n");
    const parentBefore = await fsp.readFile(pageFile("reporting"), "utf8");
    const made = await makeTopLevel(root, "board-pack", nodeTaskTypeStoreDeps, clock(T2));
    const after = (await fsp.readFile(pageFile("board-pack"), "utf8")).split("\n");
    const changed = before.flatMap((line, i) => (line === after[i] ? [] : [[line, after[i]]]));
    expect([made, before.length === after.length, changed, after.includes(ODD), await fsp.readFile(pageFile("reporting"), "utf8")]).toEqual([
      { ok: true, page: { ...child, partOf: null, updated: T2.toISOString() } },
      true,
      [
        ['part_of: "reporting"', "part_of: null"],
        [`updated: "${T1.toISOString()}"`, `updated: "${T2.toISOString()}"`],
      ],
      true,
      parentBefore,
    ]);
  });

  it("makeTopLevel refuses a page that is already top-level as not-a-child and writes nothing", async () => {
    await plant("reporting", serializeTaskTypePage(page("reporting", { sections: CHILD_SECTIONS })));
    const before = await snapshot(root);
    expect([await makeTopLevel(root, "reporting", nodeTaskTypeStoreDeps, clock(T2)), await snapshot(root)]).toEqual([{ ok: false, reason: "not-a-child" }, before]);
  });

  it("two presses at once make the page top-level once; the second, judged under the lock, is refused as not-a-child", async () => {
    await plant("board-pack", serializeTaskTypePage(page("board-pack", { partOf: "reporting" })));
    const results = await Promise.all([makeTopLevel(root, "board-pack", nodeTaskTypeStoreDeps, clock(T2)), makeTopLevel(root, "board-pack", nodeTaskTypeStoreDeps, clock(T3))]);
    expect([results.map((r) => r.ok || r.reason), await fsp.readFile(pageFile("board-pack"), "utf8")]).toEqual([
      [true, "not-a-child"],
      serializeTaskTypePage(page("board-pack", { partOf: null, updated: T2.toISOString() })),
    ]);
  });

  const BAD = ["a/b", "a\\b", "..", "../x", "../../etc/passwd", "x.md", "Board-Pack", "claude", "CLAUDE", "", "a".repeat(61)];

  it.each(BAD)("makeTopLevel refuses the slug %j with no file operation", async (slug) => {
    const { deps, calls } = recordingDeps();
    expect([await makeTopLevel(root, slug, deps), calls]).toEqual([{ ok: false, reason: "bad-shape" }, []]);
  });

  it("the recording deps see the file operations of a good slug (positive control for the slug test)", async () => {
    const { deps, calls } = recordingDeps();
    const made = await makeTopLevel(root, "board-pack", deps);
    expect([made.ok || made.reason, calls.length > 0]).toEqual(["unreadable", true]);
  });

  it.each([
    ["a page that does not exist", null, "not-found"],
    ["a page that does not parse", "garbage\n", "not-a-task-type"],
  ])("makeTopLevel refuses %s and changes nothing", async (_, text, reason) => {
    await fsp.mkdir(folder(), { recursive: true });
    if (text !== null) await fsp.writeFile(pageFile("board-pack"), text);
    const before = await snapshot(root);
    expect([await makeTopLevel(root, "board-pack"), await snapshot(root)]).toEqual([{ ok: false, reason }, before]);
  });

  it.skipIf(POSIX_ONLY)("makeTopLevel refuses a page that is a link and never changes its target (POSIX only)", async () => {
    const target = path.join(outside, "board-pack.md");
    await fsp.writeFile(target, serializeTaskTypePage(page("board-pack", { partOf: "reporting" })));
    await fsp.mkdir(folder(), { recursive: true });
    await fsp.symlink(target, pageFile("board-pack"));
    const before = await snapshot(outside);
    expect([await makeTopLevel(root, "board-pack"), await snapshot(outside)]).toEqual([{ ok: false, reason: "not-a-plain-file" }, before]);
  });
});

// TRU-1, TRU-2, TTY-1 (BT-5i/T-0253): his trust level for a kind of work is set only by setTrust, which writes the
// trust line and trust_set (when he last set it) and nothing else. Every other writer keeps both as they are on disk.
// PRE_TICKET is a page as the plugin wrote it before T-0253, typed out by hand so no serializer derives it.
const PRE_TICKET =
  "---\n" +
  'name: "Board pack"\n' +
  'slug: "board-pack"\n' +
  "part_of: null\n" +
  'status: "active"\n' +
  'trust: "suggest"\n' +
  'episodes: ["e-0123456789ab"]\n' +
  'updated: "2026-12-13T10:00:00.000Z"\n' +
  "---\n\n" +
  "## When it starts\n\n" +
  "## When it is due\n\n" +
  "## What goes in\n\n" +
  "## Usual steps\n\n1. Gather [e-0123456789ab]\n\n" +
  "## Judgement calls\n\n" +
  "## His usual corrections\n\n" +
  "## What good looks like\n\n" +
  "## The deliverable\n\n" +
  "## Examples\n\n" +
  "## Expected and actual\n";
const withTrust = (level: string, at: Date) => PRE_TICKET.replace('trust: "suggest"\n', `trust: "${level}"\ntrust_set: "${at.toISOString()}"\n`);

describe("TRU-1: setTrust writes only the trust level and when he set it", () => {
  it("a page written before trust_set existed reads as suggest with no trustSet (TRU-2, TTY-1)", async () => {
    await plant("board-pack", PRE_TICKET);
    const read = await readTaskType(root, "board-pack");
    expect([read.ok, read.ok && read.page.trust, read.ok && "trustSet" in read.page]).toEqual([true, "suggest", false]);
  });

  it("the first set changes the trust line and adds trust_set; every other byte of the page stays", async () => {
    await plant("board-pack", PRE_TICKET);
    const set = await setTrust(root, "board-pack", "finished-work", nodeTaskTypeStoreDeps, clock(T2));
    expect([set.ok && set.page.trust, set.ok && set.page.trustSet, await fsp.readFile(pageFile("board-pack"), "utf8")]).toEqual([
      "finished-work",
      T2.toISOString(),
      withTrust("finished-work", T2),
    ]);
  });

  it("a later set replaces the trust line and trust_set, and nothing else", async () => {
    await plant("board-pack", PRE_TICKET);
    await setTrust(root, "board-pack", "finished-work", nodeTaskTypeStoreDeps, clock(T2));
    const set = await setTrust(root, "board-pack", "check-ins", nodeTaskTypeStoreDeps, clock(T3));
    expect([set.ok, await fsp.readFile(pageFile("board-pack"), "utf8")]).toEqual([true, withTrust("check-ins", T3)]);
  });

  it("setting the level the page already has writes nothing and keeps trust_set where it was", async () => {
    await plant("board-pack", withTrust("finished-work", T2));
    const same = await setTrust(root, "board-pack", "finished-work", nodeTaskTypeStoreDeps, clock(T3));
    expect([same.ok && same.page.trustSet, await fsp.readFile(pageFile("board-pack"), "utf8")]).toEqual([T2.toISOString(), withTrust("finished-work", T2)]);
  });

  it("setting suggest on a page never set writes nothing, so no trust_set line appears", async () => {
    await plant("board-pack", PRE_TICKET);
    const same = await setTrust(root, "board-pack", "suggest", nodeTaskTypeStoreDeps, clock(T3));
    expect([same.ok, await fsp.readFile(pageFile("board-pack"), "utf8")]).toEqual([true, PRE_TICKET]);
  });

  it.each(["a/b", "..", "../x", "Board-Pack", "claude", "", "a".repeat(61)])("setTrust refuses the slug %j with no file operation", async (slug) => {
    const { deps, calls } = recordingDeps();
    expect([await setTrust(root, slug, "finished-work", deps), calls]).toEqual([{ ok: false, reason: "bad-shape" }, []]);
  });

  it.each(["autonomous", "", "Suggest", "finished work"])("setTrust refuses the level %j with no file operation", async (level) => {
    const { deps, calls } = recordingDeps();
    expect([await setTrust(root, "board-pack", level as "suggest", deps), calls]).toEqual([{ ok: false, reason: "invalid" }, []]);
  });

  it.each([
    ["a page that does not exist", null, "not-found"],
    ["a page that does not parse", "garbage\n", "not-a-task-type"],
  ])("setTrust refuses %s and changes nothing", async (_, text, reason) => {
    await fsp.mkdir(folder(), { recursive: true });
    if (text !== null) await fsp.writeFile(pageFile("board-pack"), text);
    const before = await snapshot(root);
    expect([await setTrust(root, "board-pack", "finished-work"), await snapshot(root)]).toEqual([{ ok: false, reason }, before]);
  });

  it("setTrust answers unwritable when the save fails, and the page stays as it was", async () => {
    await plant("board-pack", PRE_TICKET);
    const deps: TaskTypeStoreDeps = {
      ...nodeTaskTypeStoreDeps,
      fs: { ...nodeTaskTypeStoreDeps.fs, rename: async () => Promise.reject(Object.assign(new Error("io"), { code: "EIO" })) },
    };
    expect([await setTrust(root, "board-pack", "finished-work", deps), await fsp.readFile(pageFile("board-pack"), "utf8")]).toEqual([
      { ok: false, reason: "unwritable", code: "EIO" },
      PRE_TICKET,
    ]);
  });

  it.skipIf(POSIX_ONLY)("setTrust refuses a page that is a link and never changes its target (POSIX only)", async () => {
    const target = path.join(outside, "board-pack.md");
    await fsp.writeFile(target, PRE_TICKET);
    await fsp.mkdir(folder(), { recursive: true });
    await fsp.symlink(target, pageFile("board-pack"));
    const before = await snapshot(outside);
    expect([await setTrust(root, "board-pack", "finished-work"), await snapshot(outside)]).toEqual([{ ok: false, reason: "not-a-plain-file" }, before]);
  });
});

describe("TRU-1: nothing but setTrust changes a level", () => {
  it("a new page is suggest with no trust_set (TRU-2)", async () => {
    const created = await createPage(root, { name: "Board pack", partOf: null, episodes: [E1] }, nodeTaskTypeStoreDeps, clock(T1));
    expect([created.ok && created.page.trust, created.ok && "trustSet" in created.page, (await fsp.readFile(pageFile("board-pack"), "utf8")).includes("trust_set")]).toEqual([
      "suggest",
      false,
      false,
    ]);
  });

  it("the learning run's apply of new page text keeps finished work and when he set it", async () => {
    await plant("board-pack", withTrust("finished-work", T2));
    const apply = nodeApplyDeps({ updateLearned: async () => undefined as never }, () => undefined, clock(T3));
    const written = await apply.replaceText(root, "board-pack", { sections: SECTIONS, episodes: [E2] });
    const text = await fsp.readFile(pageFile("board-pack"), "utf8");
    expect([written.ok, text.includes(`\ntrust: "finished-work"\ntrust_set: "${T2.toISOString()}"\n`), text.includes(`\nupdated: "${T3.toISOString()}"\n`)]).toEqual([true, true, true]);
  });

  it("replaceText, setStatus and makeTopLevel each keep the trust and trust_set lines byte for byte", async () => {
    await plant("reporting", serializeTaskTypePage(page("reporting")));
    await plant("board-pack", withTrust("check-ins", T2).replace("part_of: null", 'part_of: "reporting"'));
    const lines = `\ntrust: "check-ins"\ntrust_set: "${T2.toISOString()}"\n`;
    const after: boolean[] = [];
    for (const write of [
      () => replaceText(root, "board-pack", { sections: SECTIONS, episodes: [E1] }, nodeTaskTypeStoreDeps, clock(T3)),
      () => setStatus(root, "board-pack", "off", nodeTaskTypeStoreDeps, clock(T3)),
      () => setStatus(root, "board-pack", "active", nodeTaskTypeStoreDeps, clock(T3)),
      () => makeTopLevel(root, "board-pack", nodeTaskTypeStoreDeps, clock(T3)),
    ]) {
      const written = await write();
      after.push(written.ok && (await fsp.readFile(pageFile("board-pack"), "utf8")).includes(lines));
    }
    expect(after).toEqual([true, true, true, true]);
  });
});

// BT-5i/T-0257 (TRU-1): a proposal card's Accept passes the level its card showed as `expect`; the store judges it on the
// page read under its own lock, so a level he changed meanwhile is never overwritten. Without `expect`, as above.
describe("TRU-1: setTrust with an expected level", () => {
  it("writes the new level when the page is still at the expected level", async () => {
    await plant("board-pack", withTrust("check-ins", T2));
    const set = await setTrust(root, "board-pack", "finished-work", nodeTaskTypeStoreDeps, clock(T3), "check-ins");
    expect([set.ok, await fsp.readFile(pageFile("board-pack"), "utf8")]).toEqual([true, withTrust("finished-work", T3)]);
  });

  it("refuses level-moved and leaves every byte when the page is at another level", async () => {
    await plant("board-pack", withTrust("suggest", T2));
    const set = await setTrust(root, "board-pack", "finished-work", nodeTaskTypeStoreDeps, clock(T3), "check-ins");
    expect([set, await fsp.readFile(pageFile("board-pack"), "utf8")]).toEqual([{ ok: false, reason: "level-moved" }, withTrust("suggest", T2)]);
  });

  it("without an expected level writes whatever level the page had (his own control)", async () => {
    await plant("board-pack", withTrust("suggest", T2));
    const set = await setTrust(root, "board-pack", "finished-work", nodeTaskTypeStoreDeps, clock(T3));
    expect([set.ok, await fsp.readFile(pageFile("board-pack"), "utf8")]).toEqual([true, withTrust("finished-work", T3)]);
  });
});
