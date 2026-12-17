// PG-2 (BT-4/T-0098): every page call resolves its target by real path inside the project's real pages/
// folder, compares letter case exactly, refuses a link, a second hard link, a name PG-1 refuses and a
// fourth folder level, and leaves the folder unchanged when it refuses. Delete moves the page into
// deleted-pages/ with the date added; no call unlinks a page. Real files in a unique temp folder.
import { createHash } from "node:crypto";
import { existsSync, promises as fsp, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import contribute from "../../index.server";
import {
  pagesCheckRpc,
  pagesCreateRpc,
  pagesDeleteRpc,
  pagesMkdirRpc,
  pagesMoveRpc,
  pagesReadRpc,
  pagesRenameRpc,
  pagesTreeRpc,
} from "../../shared/pages-rpc";
import { serializeProjectFile } from "../../shared/projects";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { FolderResolution } from "../notes-read";
import { createFakeServer } from "../testing/fake-paseo";
import { stubPaseoHome } from "../testing/paseo-home";
import type { ProjectRef } from "../projects/store";
import {
  checkPagePath,
  createPage,
  createPagesHandlers,
  deletePage,
  listPageFiles,
  listPageTree,
  makePageFolder,
  movePageEntry,
  type PageFsDeps,
  readPageText,
  renamePageEntry,
} from "./store";

const WINDOWS = process.platform === "win32";
/** Symbolic links need privileges on Windows: tests that make one are POSIX only, and say so in their name. */
const itPosix = WINDOWS ? it.skip : it;

const TODAY = new Date("2026-12-04T10:00:00Z");

let tmp: string;
let root: string;
let alpha: ProjectRef;
let beta: ProjectRef;
let pages: string;
let outside: string;

async function makeProject(slug: string, status: ProjectRef["status"]): Promise<ProjectRef> {
  const folder = path.join(root, "projects", slug);
  await fsp.mkdir(path.join(folder, "pages"), { recursive: true });
  await fsp.writeFile(path.join(folder, "project.json"), `{"slug":"${slug}"}\n`);
  // The projects store hands out the folder's checked real path (T-0097 contract): never the temp alias.
  return { slug, title: slug, status, folder: await fsp.realpath(folder) };
}

beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0098-")));
  root = path.join(tmp, "Zaki");
  outside = path.join(tmp, "outside");
  alpha = await makeProject("alpha", "active");
  beta = await makeProject("beta", "active");
  pages = path.join(alpha.folder, "pages");
  await fsp.mkdir(path.join(pages, "Drafts", "Old"), { recursive: true });
  await fsp.writeFile(path.join(pages, "Notes.md"), "# Notes\n");
  await fsp.writeFile(path.join(pages, "Drafts", "Plan.md"), "plan text\n");
  await fsp.writeFile(path.join(pages, "Drafts", "Old", "Older.md"), "older\n");
  await fsp.writeFile(path.join(beta.folder, "pages", "Beta.md"), "beta\n");
  await fsp.mkdir(path.join(root, "wiki", "person"), { recursive: true });
  await fsp.writeFile(path.join(root, "wiki", "person", "jane.md"), "jane\n");
  await fsp.mkdir(outside, { recursive: true });
  await fsp.writeFile(path.join(outside, "secret.md"), "SECRET\n");
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

/** Every entry under a folder, without following links: path, kind, size, content hash, link target, link count. */
async function snapshot(folder: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string) {
    for (const name of (await fsp.readdir(dir)).sort()) {
      const full = path.join(dir, name);
      const st = await fsp.lstat(full);
      const rel = path.relative(folder, full);
      if (st.isSymbolicLink()) out.push(`${rel} link ${await fsp.readlink(full)}`);
      else if (st.isDirectory()) {
        out.push(`${rel} dir`);
        await walk(full);
      } else {
        const hash = createHash("sha256").update(await fsp.readFile(full)).digest("hex");
        out.push(`${rel} file ${st.size} ${hash} ${st.nlink}`);
      }
    }
  }
  await walk(folder);
  return out;
}

/** Snapshots of the whole temp tree (both projects, wiki, outside), taken before and after a refused call. */
async function expectUnchanged<T>(act: () => Promise<T>): Promise<T> {
  const before = await snapshot(tmp);
  expect(before.length).toBeGreaterThan(5);
  const result = await act();
  expect(await snapshot(tmp)).toEqual(before);
  return result;
}

/** The contract's modified time: new Date(mtimeMs).toISOString(), from Node's own stat. */
const iso = (file: string) => new Date(statSync(file).mtimeMs).toISOString();

describe("PG-2: listPageTree and listPageFiles", () => {
  it("listPageTree lists folders and pages with size and modified time when every entry passes", async () => {
    const result = await listPageTree(alpha);
    expect(result).toEqual({
      ok: true,
      entries: [
        { kind: "folder", path: "Drafts", modified: iso(path.join(pages, "Drafts")) },
        { kind: "page", path: "Notes.md", size: 8, modified: iso(path.join(pages, "Notes.md")) },
        { kind: "folder", path: "Drafts/Old", modified: iso(path.join(pages, "Drafts", "Old")) },
        { kind: "page", path: "Drafts/Plan.md", size: 10, modified: iso(path.join(pages, "Drafts", "Plan.md")) },
        { kind: "page", path: "Drafts/Old/Older.md", size: 6, modified: iso(path.join(pages, "Drafts", "Old", "Older.md")) },
      ],
      skipped: 0,
    });
  });

  it("listPageTree counts and never names a hard-linked page, a refused name, a non-page file and a fourth folder level", async () => {
    await fsp.link(path.join(outside, "secret.md"), path.join(pages, "Hard.md"));
    await fsp.writeFile(path.join(pages, "CLAUDE.md"), "x");
    await fsp.writeFile(path.join(pages, "image.png"), "x");
    await fsp.mkdir(path.join(pages, "Drafts", "Old", "Deep", "Deeper"), { recursive: true });
    await fsp.writeFile(path.join(pages, "Drafts", "Old", "Deep", "Inside.md"), "x");
    const result = await listPageTree(alpha);
    if (!result.ok) throw new Error(result.reason);
    const named = result.entries.map((entry) => entry.path);
    expect(named).toEqual(["Drafts", "Notes.md", "Drafts/Old", "Drafts/Plan.md", "Drafts/Old/Deep", "Drafts/Old/Older.md", "Drafts/Old/Deep/Inside.md"]);
    // Hard.md, CLAUDE.md, image.png and the fourth level Deeper.
    expect(result.skipped).toBe(4);
  });

  itPosix("listPageTree counts and never follows a link to a page or folder outside the project (POSIX only)", async () => {
    await fsp.symlink(path.join(outside, "secret.md"), path.join(pages, "Link.md"));
    await fsp.symlink(outside, path.join(pages, "LinkDir"));
    const result = await listPageTree(alpha);
    if (!result.ok) throw new Error(result.reason);
    expect(result.entries.map((entry) => entry.path)).not.toContain("Link.md");
    expect(result.entries.map((entry) => entry.path).some((p) => p.startsWith("LinkDir"))).toBe(false);
    expect(result.skipped).toBe(2);
  });

  it("listPageTree lists at most 500 entries and counts the rest", async () => {
    await fsp.rm(path.join(pages, "Drafts"), { recursive: true });
    for (let i = 0; i < 501; i++) await fsp.writeFile(path.join(pages, `P${String(i).padStart(3, "0")}.md`), "");
    const result = await listPageTree(alpha);
    if (!result.ok) throw new Error(result.reason);
    expect(result.entries).toHaveLength(500);
    // 502 pages (Notes.md and P000..P500), 500 listed.
    expect(result.skipped).toBe(2);
  });

  itPosix("listPageTree refuses a pages folder that is a link out of the project (POSIX only)", async () => {
    await fsp.rm(pages, { recursive: true });
    await fsp.symlink(outside, pages);
    expect(await listPageTree(alpha)).toEqual({ ok: false, reason: "outside-pages" });
  });

  it("listPageFiles lists only the pages, with '/'-separated paths relative to pages/", async () => {
    await fsp.writeFile(path.join(pages, "image.png"), "x");
    expect(await listPageFiles(alpha)).toEqual({
      ok: true,
      pages: [
        { path: "Notes.md", size: 8, modified: iso(path.join(pages, "Notes.md")) },
        { path: "Drafts/Plan.md", size: 10, modified: iso(path.join(pages, "Drafts", "Plan.md")) },
        { path: "Drafts/Old/Older.md", size: 6, modified: iso(path.join(pages, "Drafts", "Old", "Older.md")) },
      ],
      skipped: 1,
    });
  });
});

describe("PG-2: the modified time", () => {
  it("modified is new Date(mtimeMs).toISOString(), the sub-millisecond part dropped, in both listPageFiles and readPageText", async () => {
    // 0.7 ms past a whole millisecond: rounding would give .013Z, the contract's form gives .012Z.
    await fsp.utimes(path.join(pages, "Notes.md"), 1796400000.0127, 1796400000.0127);
    const mtimeMs = statSync(path.join(pages, "Notes.md")).mtimeMs;
    expect(mtimeMs % 1).toBeGreaterThan(0.5);
    const files = await listPageFiles(alpha);
    expect(files.ok && files.pages.find((page) => page.path === "Notes.md")?.modified).toBe("2026-12-04T16:00:00.012Z");
    expect(await readPageText(alpha, "Notes.md")).toEqual({ ok: true, text: "# Notes\n", modified: "2026-12-04T16:00:00.012Z" });
  });
});

describe("PG-2: readPageText", () => {
  it("readPageText reads a page and its modified time", async () => {
    expect(await readPageText(alpha, "Drafts/Plan.md")).toEqual({ ok: true, text: "plan text\n", modified: iso(path.join(pages, "Drafts", "Plan.md")) });
  });

  it("readPageText refuses a name in another letter case as not-found, on any disk", async () => {
    expect(await readPageText(alpha, "notes.md")).toEqual({ ok: false, reason: "not-found" });
    expect(await readPageText(alpha, "drafts/Plan.md")).toEqual({ ok: false, reason: "not-found" });
  });

  it.each([["../project.json"], ["Drafts/../Notes.md"], ["A/B/C/D/Deep.md"], ["CLAUDE.md"], ["/Notes.md"], ["Notes"]])(
    "readPageText refuses the path %j as invalid-path",
    async (p) => {
      expect(await readPageText(alpha, p)).toEqual({ ok: false, reason: "invalid-path" });
    },
  );

  it("readPageText refuses a page with a second hard link as outside-pages", async () => {
    await fsp.link(path.join(outside, "secret.md"), path.join(pages, "Hard.md"));
    expect(await readPageText(alpha, "Hard.md")).toEqual({ ok: false, reason: "outside-pages" });
  });

  itPosix("readPageText refuses a page that is a link out of the project as outside-pages (POSIX only)", async () => {
    await fsp.symlink(path.join(outside, "secret.md"), path.join(pages, "Link.md"));
    expect(await readPageText(alpha, "Link.md")).toEqual({ ok: false, reason: "outside-pages" });
  });

  itPosix("readPageText refuses a page under a folder that is a link out of the project as outside-pages (POSIX only)", async () => {
    await fsp.symlink(outside, path.join(pages, "LinkDir"));
    expect(await readPageText(alpha, "LinkDir/secret.md")).toEqual({ ok: false, reason: "outside-pages" });
  });

  it("readPageText refuses a folder named like a page as not-a-page", async () => {
    await fsp.mkdir(path.join(pages, "Folder.md"));
    expect(await readPageText(alpha, "Folder.md")).toEqual({ ok: false, reason: "not-a-page" });
  });

  it("readPageText refuses a page over 1 MiB as too-large, and reads one of exactly 1 MiB", async () => {
    await fsp.writeFile(path.join(pages, "Big.md"), "a".repeat(1024 * 1024 + 1));
    await fsp.writeFile(path.join(pages, "Edge.md"), "a".repeat(1024 * 1024));
    expect(await readPageText(alpha, "Big.md")).toEqual({ ok: false, reason: "too-large" });
    const edge = await readPageText(alpha, "Edge.md");
    expect(edge.ok && edge.text.length).toBe(1024 * 1024);
  });

  it("readPageText refuses a page replaced by another file between its check and its open as outside-pages", async () => {
    const target = path.join(pages, "Notes.md");
    let swapped = false;
    const deps: Partial<PageFsDeps> = {
      lstat: async (p) => {
        const st = await fsp.lstat(p, { bigint: true });
        if (p === target && !swapped) {
          swapped = true;
          await fsp.writeFile(path.join(pages, "Swap.tmp"), "SWAPPED");
          await fsp.rename(path.join(pages, "Swap.tmp"), target);
        }
        return st;
      },
    };
    expect(await readPageText(alpha, "Notes.md", deps)).toEqual({ ok: false, reason: "outside-pages" });
  });
});

describe("PG-2: createPage", () => {
  it("createPage creates an empty page, and a page with given text inside a folder", async () => {
    expect(await createPage(alpha, "", "Empty.md", "")).toEqual({ ok: true, path: "Empty.md" });
    expect(await createPage(alpha, "Drafts/Old", "Idea (v2).md", "idea\n")).toEqual({ ok: true, path: "Drafts/Old/Idea (v2).md" });
    expect(readFileSync(path.join(pages, "Empty.md"), "utf8")).toBe("");
    expect(readFileSync(path.join(pages, "Drafts", "Old", "Idea (v2).md"), "utf8")).toBe("idea\n");
  });

  it("createPage refuses a name that exists in another letter case as exists, folder unchanged", async () => {
    expect(await expectUnchanged(() => createPage(alpha, "", "notes.md", "OVERWRITE"))).toEqual({ ok: false, reason: "exists" });
    expect(await expectUnchanged(() => createPage(alpha, "", "Notes.md", "OVERWRITE"))).toEqual({ ok: false, reason: "exists" });
    expect(await expectUnchanged(() => createPage(alpha, "drafts", "New.md", "x"))).toEqual({ ok: false, reason: "not-found" });
  });

  it.each([["CLAUDE.md"], ["claude.local.md"], [".claude"], ["nul.md"], ["COM1"], ["a/b.md"], ["Notes.txt"]])(
    "createPage refuses the name %j as invalid-name, folder unchanged",
    async (name) => {
      expect(await expectUnchanged(() => createPage(alpha, "", name, "x"))).toEqual({ ok: false, reason: "invalid-name" });
    },
  );

  it.each([[".."], ["Drafts/.."], ["../../beta/pages"], ["A/B/C/D"]])("createPage refuses the folder %j as invalid-path, folder unchanged", async (folder) => {
    expect(await expectUnchanged(() => createPage(alpha, folder, "New.md", "x"))).toEqual({ ok: false, reason: "invalid-path" });
  });

  it("createPage refuses text over 1 MiB in bytes as too-large, folder unchanged", async () => {
    // 600,000 characters, 1,200,000 bytes: under a character cap, over the byte cap.
    expect(await expectUnchanged(() => createPage(alpha, "", "Big.md", "é".repeat(600_000)))).toEqual({ ok: false, reason: "too-large" });
  });

  it("createPage refuses on an archived project as project-archived, folder unchanged", async () => {
    expect(await expectUnchanged(() => createPage({ ...alpha, status: "archived" }, "", "New.md", "x"))).toEqual({ ok: false, reason: "project-archived" });
  });

  itPosix("createPage refuses a folder that is a link out of the project as outside-pages, outside unchanged (POSIX only)", async () => {
    await fsp.symlink(outside, path.join(pages, "LinkDir"));
    expect(await expectUnchanged(() => createPage(alpha, "LinkDir", "New.md", "x"))).toEqual({ ok: false, reason: "outside-pages" });
  });

  itPosix("createPage refuses a name held by a dangling link as exists, folder unchanged (POSIX only)", async () => {
    await fsp.symlink(path.join(outside, "missing.md"), path.join(pages, "Dangling.md"));
    expect(await expectUnchanged(() => createPage(alpha, "", "Dangling.md", "x"))).toEqual({ ok: false, reason: "exists" });
  });
});

describe("PG-2: renamePageEntry", () => {
  it("renamePageEntry renames a page and a folder in place", async () => {
    expect(await renamePageEntry(alpha, "Notes.md", "Meeting notes.md")).toEqual({ ok: true, path: "Meeting notes.md" });
    expect(await renamePageEntry(alpha, "Drafts", "Ideas")).toEqual({ ok: true, path: "Ideas" });
    expect(readFileSync(path.join(pages, "Meeting notes.md"), "utf8")).toBe("# Notes\n");
    expect(readFileSync(path.join(pages, "Ideas", "Plan.md"), "utf8")).toBe("plan text\n");
    expect(existsSync(path.join(pages, "Notes.md"))).toBe(false);
  });

  it("renamePageEntry changes only the letter case of a page's own name", async () => {
    expect(await renamePageEntry(alpha, "Notes.md", "notes.md")).toEqual({ ok: true, path: "notes.md" });
    expect(await fsp.readdir(pages)).toContain("notes.md");
    expect(await fsp.readdir(pages)).not.toContain("Notes.md");
  });

  it("renamePageEntry refuses a name another entry holds in any letter case as exists, folder unchanged", async () => {
    await fsp.writeFile(path.join(pages, "Other.md"), "other\n");
    expect(await expectUnchanged(() => renamePageEntry(alpha, "Other.md", "NOTES.md"))).toEqual({ ok: false, reason: "exists" });
    expect(await expectUnchanged(() => renamePageEntry(alpha, "Other.md", "Notes.md"))).toEqual({ ok: false, reason: "exists" });
  });

  it.each([["Notes.md", "Notes.txt"], ["Notes.md", "CLAUDE.md"], ["Notes.md", "AGENTS.md"], ["Drafts", ".claude"], ["Drafts", "CLAUDE.md"], ["Drafts", "Lpt1"]])(
    "renamePageEntry refuses renaming %j to %j as invalid-name, folder unchanged",
    async (from, to) => {
      expect(await expectUnchanged(() => renamePageEntry(alpha, from, to))).toEqual({ ok: false, reason: "invalid-name" });
    },
  );

  it("renamePageEntry refuses a page with a second hard link as outside-pages, folder unchanged", async () => {
    await fsp.link(path.join(outside, "secret.md"), path.join(pages, "Hard.md"));
    expect(await expectUnchanged(() => renamePageEntry(alpha, "Hard.md", "Soft.md"))).toEqual({ ok: false, reason: "outside-pages" });
  });

  itPosix("renamePageEntry refuses a page that is a link as outside-pages, folder unchanged (POSIX only)", async () => {
    await fsp.symlink(path.join(outside, "secret.md"), path.join(pages, "Link.md"));
    expect(await expectUnchanged(() => renamePageEntry(alpha, "Link.md", "Other.md"))).toEqual({ ok: false, reason: "outside-pages" });
  });

  it("renamePageEntry refuses a path in another letter case as not-found, folder unchanged", async () => {
    expect(await expectUnchanged(() => renamePageEntry(alpha, "notes.md", "Other.md"))).toEqual({ ok: false, reason: "not-found" });
  });
});

describe("PG-2: a change never lands on a name the disk already holds (red-team B1)", () => {
  /** Hides one name from a folder listing: the disk holds it, the text comparison never sees it. */
  const hiding = (name: string): Partial<PageFsDeps> => ({ readdir: async (p) => (await fsp.readdir(p)).filter((n) => n !== name) });

  it("renamePageEntry refuses a name differing from an existing one only by the long s, folder unchanged", async () => {
    await fsp.writeFile(path.join(pages, "as.md"), "VICTIM");
    await fsp.writeFile(path.join(pages, "b.md"), "mover");
    expect(await expectUnchanged(() => renamePageEntry(alpha, "b.md", "aſ.md"))).toEqual({ ok: false, reason: "exists" });
  });

  it("movePageEntry refuses a name differing from one in the destination only by final sigma, folder unchanged", async () => {
    await fsp.writeFile(path.join(pages, "Drafts", "σ.md"), "VICTIM");
    await fsp.writeFile(path.join(pages, "ς.md"), "mover");
    expect(await expectUnchanged(() => movePageEntry(alpha, "ς.md", "Drafts"))).toEqual({ ok: false, reason: "exists" });
  });

  it("renamePageEntry refuses a name the listing does not show but the disk holds, folder unchanged", async () => {
    await fsp.writeFile(path.join(pages, "Other.md"), "other\n");
    expect(await expectUnchanged(() => renamePageEntry(alpha, "Other.md", "Notes.md", hiding("Notes.md")))).toEqual({ ok: false, reason: "exists" });
  });

  it("movePageEntry refuses a name the destination's listing does not show but the disk holds, folder unchanged", async () => {
    await fsp.writeFile(path.join(pages, "Drafts", "Notes.md"), "VICTIM");
    expect(await expectUnchanged(() => movePageEntry(alpha, "Notes.md", "Drafts", hiding("Notes.md")))).toEqual({ ok: false, reason: "exists" });
  });

  it("deletePage passes over a deleted name the listing does not show but the disk holds, keeping that earlier page", async () => {
    await fsp.mkdir(path.join(alpha.folder, "deleted-pages"));
    await fsp.writeFile(path.join(alpha.folder, "deleted-pages", "Notes (deleted 2026-12-04).md"), "EARLIER");
    expect(await deletePage(alpha, "Notes.md", TODAY, hiding("Notes (deleted 2026-12-04).md"))).toEqual({ ok: true, deletedAs: "Notes (deleted 2026-12-04) 2.md" });
    expect(readFileSync(path.join(alpha.folder, "deleted-pages", "Notes (deleted 2026-12-04).md"), "utf8")).toBe("EARLIER");
  });
});

describe("PG-2: movePageEntry", () => {
  it("movePageEntry moves a page into a folder and a folder into another folder of the same project", async () => {
    await fsp.mkdir(path.join(pages, "Archive"));
    expect(await movePageEntry(alpha, "Notes.md", "Drafts")).toEqual({ ok: true, path: "Drafts/Notes.md" });
    expect(await movePageEntry(alpha, "Drafts/Old", "Archive")).toEqual({ ok: true, path: "Archive/Old" });
    expect(readFileSync(path.join(pages, "Drafts", "Notes.md"), "utf8")).toBe("# Notes\n");
    expect(readFileSync(path.join(pages, "Archive", "Old", "Older.md"), "utf8")).toBe("older\n");
  });

  it("movePageEntry moves a page back to the pages folder itself", async () => {
    expect(await movePageEntry(alpha, "Drafts/Plan.md", "")).toEqual({ ok: true, path: "Plan.md" });
  });

  it.each([["../../beta/pages"], ["../deleted-pages"], [".."]])(
    "movePageEntry refuses a destination %j outside this project's pages folder as invalid-path, both projects unchanged",
    async (folder) => {
      expect(await expectUnchanged(() => movePageEntry(alpha, "Notes.md", folder))).toEqual({ ok: false, reason: "invalid-path" });
    },
  );

  it("movePageEntry refuses a folder move that would put a folder a fourth level deep as too-deep, folder unchanged", async () => {
    await fsp.mkdir(path.join(pages, "A", "B"), { recursive: true });
    // Drafts holds Old, so Drafts under A/B would make A/B/Drafts/Old: four folders.
    expect(await expectUnchanged(() => movePageEntry(alpha, "Drafts", "A/B"))).toEqual({ ok: false, reason: "too-deep" });
  });

  it("movePageEntry refuses moving a folder into itself as invalid-path, folder unchanged", async () => {
    expect(await expectUnchanged(() => movePageEntry(alpha, "Drafts", "Drafts/Old"))).toEqual({ ok: false, reason: "invalid-path" });
  });

  it("movePageEntry refuses a name the destination holds in any letter case as exists, folder unchanged", async () => {
    await fsp.writeFile(path.join(pages, "Drafts", "NOTES.md"), "other\n");
    expect(await expectUnchanged(() => movePageEntry(alpha, "Notes.md", "Drafts"))).toEqual({ ok: false, reason: "exists" });
  });

  itPosix("movePageEntry refuses a destination folder that is a link out of the project as outside-pages, outside unchanged (POSIX only)", async () => {
    await fsp.symlink(outside, path.join(pages, "LinkDir"));
    expect(await expectUnchanged(() => movePageEntry(alpha, "Notes.md", "LinkDir"))).toEqual({ ok: false, reason: "outside-pages" });
  });

  it("movePageEntry refuses on an archived project as project-archived, folder unchanged", async () => {
    expect(await expectUnchanged(() => movePageEntry({ ...alpha, status: "archived" }, "Notes.md", "Drafts"))).toEqual({ ok: false, reason: "project-archived" });
  });
});

describe("PG-2: makePageFolder", () => {
  it("makePageFolder makes a folder at the first and third level", async () => {
    expect(await makePageFolder(alpha, "", "Ideas")).toEqual({ ok: true, path: "Ideas" });
    expect(await makePageFolder(alpha, "Drafts/Old", "Third")).toEqual({ ok: true, path: "Drafts/Old/Third" });
    expect(statSync(path.join(pages, "Drafts", "Old", "Third")).isDirectory()).toBe(true);
  });

  it("makePageFolder refuses a fourth folder level as too-deep, folder unchanged", async () => {
    await fsp.mkdir(path.join(pages, "Drafts", "Old", "Third"));
    expect(await expectUnchanged(() => makePageFolder(alpha, "Drafts/Old/Third", "Fourth"))).toEqual({ ok: false, reason: "too-deep" });
  });

  it("makePageFolder refuses a name that exists in another letter case as exists, folder unchanged", async () => {
    expect(await expectUnchanged(() => makePageFolder(alpha, "", "drafts"))).toEqual({ ok: false, reason: "exists" });
  });

  it.each([[".claude"], ["CLAUDE.md"], ["con"], ["a/b"], ["Trailing."]])("makePageFolder refuses the name %j as invalid-name, folder unchanged", async (name) => {
    expect(await expectUnchanged(() => makePageFolder(alpha, "", name))).toEqual({ ok: false, reason: "invalid-name" });
  });
});

describe("PG-2: deletePage", () => {
  it("deletePage moves the page into deleted-pages/ with the date added, the same file and text, nothing unlinked", async () => {
    const before = statSync(path.join(pages, "Drafts", "Plan.md")).ino;
    expect(await deletePage(alpha, "Drafts/Plan.md", TODAY)).toEqual({ ok: true, deletedAs: "Plan (deleted 2026-12-04).md" });
    const moved = path.join(alpha.folder, "deleted-pages", "Plan (deleted 2026-12-04).md");
    expect(readFileSync(moved, "utf8")).toBe("plan text\n");
    // The same file, renamed: a copy and an unlink would give a new file number.
    expect(statSync(moved).ino).toBe(before);
    expect(existsSync(path.join(pages, "Drafts", "Plan.md"))).toBe(false);
  });

  it("deletePage adds a number when deleted-pages/ already holds that name on that date", async () => {
    await deletePage(alpha, "Notes.md", TODAY);
    await fsp.writeFile(path.join(pages, "Notes.md"), "second\n");
    expect(await deletePage(alpha, "Notes.md", TODAY)).toEqual({ ok: true, deletedAs: "Notes (deleted 2026-12-04) 2.md" });
    expect(readFileSync(path.join(alpha.folder, "deleted-pages", "Notes (deleted 2026-12-04).md"), "utf8")).toBe("# Notes\n");
    expect(readFileSync(path.join(alpha.folder, "deleted-pages", "Notes (deleted 2026-12-04) 2.md"), "utf8")).toBe("second\n");
  });

  it("deletePage refuses a page with a second hard link as outside-pages, folder unchanged", async () => {
    await fsp.link(path.join(outside, "secret.md"), path.join(pages, "Hard.md"));
    expect(await expectUnchanged(() => deletePage(alpha, "Hard.md", TODAY))).toEqual({ ok: false, reason: "outside-pages" });
  });

  it("deletePage refuses a folder as invalid-path, folder unchanged", async () => {
    expect(await expectUnchanged(() => deletePage(alpha, "Drafts", TODAY))).toEqual({ ok: false, reason: "invalid-path" });
  });

  it("deletePage refuses on an archived project as project-archived, folder unchanged", async () => {
    expect(await expectUnchanged(() => deletePage({ ...alpha, status: "archived" }, "Notes.md", TODAY))).toEqual({ ok: false, reason: "project-archived" });
  });

  itPosix("deletePage refuses when deleted-pages/ is a link out of the project, as outside-pages, outside unchanged (POSIX only)", async () => {
    await fsp.symlink(outside, path.join(alpha.folder, "deleted-pages"));
    expect(await expectUnchanged(() => deletePage(alpha, "Notes.md", TODAY))).toEqual({ ok: false, reason: "outside-pages" });
  });

  itPosix("deletePage refuses a page that is a link as outside-pages, folder unchanged (POSIX only)", async () => {
    await fsp.symlink(path.join(outside, "secret.md"), path.join(pages, "Link.md"));
    expect(await expectUnchanged(() => deletePage(alpha, "Link.md", TODAY))).toEqual({ ok: false, reason: "outside-pages" });
  });

  it("the page store never calls a file-removing function (source scan with a positive control)", () => {
    const source = readFileSync(path.join(__dirname, "store.ts"), "utf8");
    // Positive control: the same scan finds the rename the store does use.
    expect(/\brename\s*\(/.test(source)).toBe(true);
    expect(source.match(/\b(?:unlink|unlinkSync|rm|rmSync|rmdir|rmdirSync|truncate|ftruncate)\s*\(/g)).toBeNull();
  });
});

describe("PG-2: checkPagePath", () => {
  const archived = (): ProjectRef => ({ ...beta, status: "archived" });

  it("checkPagePath answers the project and page for a page of an active project, by real path", async () => {
    expect(await checkPagePath([alpha, beta], path.join(pages, "Drafts", "Plan.md"))).toEqual({ ok: true, page: { slug: "alpha", path: "Drafts/Plan.md" } });
    expect(await checkPagePath([alpha, beta], path.join(beta.folder, "pages", "Beta.md"))).toEqual({ ok: true, page: { slug: "beta", path: "Beta.md" } });
  });

  it.each([
    ["a brain page in wiki/", () => path.join(root, "wiki", "person", "jane.md")],
    ["a project file", () => path.join(alpha.folder, "project.json")],
    ["a page path with ..", () => path.join(pages, "Drafts") + path.sep + ".." + path.sep + "Notes.md"],
    ["a page in another letter case", () => path.join(pages, "notes.md")],
    ["a missing page", () => path.join(pages, "Missing.md")],
    ["a folder", () => path.join(pages, "Drafts")],
    ["a relative path", () => "Notes.md"],
    ["a file outside every project", () => path.join(outside, "secret.md")],
  ])("checkPagePath answers no for %s", async (_label, target) => {
    expect(await checkPagePath([alpha, beta], target())).toEqual({ ok: true, page: null });
  });

  it("checkPagePath answers no for a page of an archived project", async () => {
    expect(await checkPagePath([alpha, archived()], path.join(beta.folder, "pages", "Beta.md"))).toEqual({ ok: true, page: null });
  });

  it("checkPagePath answers no for a page with a second hard link", async () => {
    await fsp.link(path.join(outside, "secret.md"), path.join(pages, "Hard.md"));
    expect(await checkPagePath([alpha], path.join(pages, "Hard.md"))).toEqual({ ok: true, page: null });
  });

  itPosix("checkPagePath answers no for a link into a page (POSIX only)", async () => {
    await fsp.symlink(path.join(pages, "Notes.md"), path.join(pages, "Alias.md"));
    expect(await checkPagePath([alpha], path.join(pages, "Alias.md"))).toEqual({ ok: true, page: null });
  });

  it.each([["//server/share/pages/Notes.md"], ["\\\\server\\share\\Notes.md"]])(
    "checkPagePath answers no for the network path %j without looking anything up",
    async (target) => {
      const lookups: string[] = [];
      const deps: Partial<PageFsDeps> = {
        realpath: async (p) => {
          lookups.push(p);
          return fsp.realpath(p);
        },
        lstat: async (p) => {
          lookups.push(p);
          return fsp.lstat(p, { bigint: true });
        },
      };
      expect(await checkPagePath([alpha], target, deps)).toEqual({ ok: true, page: null });
      expect(lookups).toEqual([]);
    },
  );

  it("checkPagePath's lookup counter sees a lookup for a real page (control for the network-path test)", async () => {
    const lookups: string[] = [];
    const deps: Partial<PageFsDeps> = {
      realpath: async (p) => {
        lookups.push(p);
        return fsp.realpath(p);
      },
    };
    await checkPagePath([alpha], path.join(pages, "Notes.md"), deps);
    expect(lookups.length).toBeGreaterThan(0);
  });
});

describe("PG-2: the page handlers", () => {
  const resolvingTo = (folder: string) => (): FolderResolution => ({ ok: true, folder });
  function settings() {
    const server = createFakeServer();
    const handle = server.registerSettings(zakiSettings);
    server.setSettingsValues(ZAKI_SETTINGS_ID, {});
    return handle;
  }
  function handlers(projects: ProjectRef[] = [alpha, beta]) {
    return createPagesHandlers({
      settings: settings(),
      resolveFolder: resolvingTo(root),
      listProjects: async (r) => {
        expect(r).toBe(root);
        return { ok: true, projects, unreadable: 0 };
      },
      findProject: async (r, slug) => {
        expect(r).toBe(root);
        const project = projects.find((p) => p.slug === slug);
        return project ? { ok: true, project } : { ok: false, reason: "not-found" };
      },
      now: () => TODAY,
    });
  }

  it("each handler reaches its operation through the project the store finds by slug", async () => {
    const h = handlers();
    expect(await h.read({ slug: "beta", path: "Beta.md" })).toMatchObject({ ok: true, text: "beta\n" });
    expect(await h.create({ slug: "alpha", folder: "", name: "New.md" })).toEqual({ ok: true, path: "New.md" });
    expect(readFileSync(path.join(pages, "New.md"), "utf8")).toBe("");
    expect(await h.rename({ slug: "alpha", path: "New.md", name: "Renamed.md" })).toEqual({ ok: true, path: "Renamed.md" });
    expect(await h.mkdir({ slug: "alpha", folder: "", name: "Box" })).toEqual({ ok: true, path: "Box" });
    expect(await h.move({ slug: "alpha", path: "Renamed.md", folder: "Box" })).toEqual({ ok: true, path: "Box/Renamed.md" });
    expect(await h.delete({ slug: "alpha", path: "Box/Renamed.md" })).toEqual({ ok: true, deletedAs: "Renamed (deleted 2026-12-04).md" });
    expect(await h.tree({ slug: "beta" })).toMatchObject({ ok: true, entries: [{ kind: "page", path: "Beta.md" }], skipped: 0 });
    expect(await h.check({ path: path.join(pages, "Notes.md") })).toEqual({ ok: true, page: { slug: "alpha", path: "Notes.md" } });
  });

  it("a handler answers project-not-found when the projects store refuses the slug, and touches nothing", async () => {
    const h = handlers();
    expect(await expectUnchanged(() => h.create({ slug: "gamma", folder: "", name: "New.md" }))).toEqual({ ok: false, reason: "project-not-found" });
  });

  it("the check handler answers no for a page of an archived project the store lists", async () => {
    const h = handlers([alpha, { ...beta, status: "archived" }]);
    expect(await h.check({ path: path.join(beta.folder, "pages", "Beta.md") })).toEqual({ ok: true, page: null });
  });

  it.each([
    ["tree", { slug: "Alpha" }],
    ["read", { slug: "alpha", path: "../project.json" }],
    ["create", { slug: "alpha", folder: "", name: "CLAUDE.md" }],
    ["create", { slug: "alpha", folder: "", name: "New.md", extra: 1 }],
    ["rename", { slug: "alpha", path: "Notes.md", name: "a/b.md" }],
    ["move", { slug: "alpha", path: "Notes.md", folder: "../../beta/pages" }],
    ["mkdir", { slug: "alpha", folder: "", name: ".claude" }],
    ["delete", { slug: "alpha", path: "Drafts" }],
    ["check", { path: 7 }],
  ] as const)("the %s handler refuses an input that fails its schema, folder unchanged", async (name, input) => {
    const h = handlers();
    await expectUnchanged(() => expect(h[name](input)).rejects.toMatchObject({ name: "ZodError" }));
  });

  it("a handler answers settings-invalid with no message when the folder cannot be resolved", async () => {
    const h = createPagesHandlers({
      settings: settings(),
      resolveFolder: () => ({ ok: false, message: `The folder ${root} sentinel` }),
      listProjects: async () => ({ ok: true, projects: [alpha], unreadable: 0 }),
      findProject: async () => ({ ok: true, project: alpha }),
    });
    expect(await h.tree({ slug: "alpha" })).toEqual({ ok: false, reason: "settings-invalid" });
  });

  it("contribute registers each page contract under its name, finding projects through the real projects store", async () => {
    // The entry finds the plugin's own folder in Paseo's config: a synthetic Paseo home, never the real
    // ~/.paseo (absent on CI, where the folder check then refuses as settings-invalid).
    const paseoHome = stubPaseoHome();
    try {
      await registeredTreeFindsBeta();
    } finally {
      paseoHome.restore();
    }
  });

  async function registeredTreeFindsBeta() {
    const server = createFakeServer();
    contribute(server);
    const contracts = [pagesTreeRpc, pagesReadRpc, pagesCreateRpc, pagesRenameRpc, pagesMoveRpc, pagesMkdirRpc, pagesDeleteRpc, pagesCheckRpc];
    for (const contract of contracts) expect(server.handlers.get(contract.name)?.contract).toBe(contract);
    server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: root });
    const tree = server.handlers.get("pages.tree")?.handler as (input: unknown) => Promise<unknown>;
    // beforeEach's project.json is not a valid project file, so the real store refuses alpha (control) ...
    expect(await tree({ slug: "beta" })).toEqual({ ok: false, reason: "project-not-found" });
    // ... and finds it once the file is one the projects store writes.
    const time = "2026-12-04T10:00:00.000Z";
    await fsp.writeFile(
      path.join(beta.folder, "project.json"),
      serializeProjectFile({ title: "Beta", slug: "beta", status: "active", created: time, updated: time, workspace: null }),
    );
    expect(await tree({ slug: "beta" })).toMatchObject({ ok: true, entries: [{ kind: "page", path: "Beta.md" }], skipped: 0 });
  }
});
