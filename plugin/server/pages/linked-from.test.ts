// BT-5e/T-0185 (PG-13, PG-12, PG-2): "Linked from" over real files in a unique temp folder, read through the
// page store's own tree and read functions, plus stand-in tree and read functions for the cap edges. Synthetic
// pages only.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Red-team round 1, S1: passthrough counters on the resolver and the parse, so a test can say how often each ran.
const spies = vi.hoisted(() => ({ resolve: 0, parse: 0 }));
vi.mock("../../shared/page-links", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/page-links")>();
  return { ...actual, resolvePageLink: (...args: Parameters<typeof actual.resolvePageLink>) => (spies.resolve++, actual.resolvePageLink(...args)) };
});
vi.mock("../../shared/page-link-scan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/page-link-scan")>();
  return { ...actual, pageLinkNames: (text: string) => (spies.parse++, actual.pageLinkNames(text)) };
});
import { LINK_SCAN_CAP_BYTES, PAGE_READ_CAP_BYTES, PAGE_TREE_CAP } from "../../shared/pages-rpc";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { FolderResolution } from "../notes-read";
import type { ProjectRef } from "../projects/store";
import { createFakeServer } from "../testing/fake-paseo";
import { findLinkedFrom, type FindLinkedFromInput } from "./linked-from";
import { createPagesHandlers, listPageTree, type PageFsDeps, type PageTreeEntry, readPageText } from "./store";

/** The Zaki settings as Paseo's typed fake registers them, and a folder check that answers the test's folder. */
function settings() {
  const server = createFakeServer();
  const handle = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, {});
  return handle;
}

/** The page handlers over the given projects, each lookup recorded in calls. */
function handlersFor(projects: ProjectRef[], calls: string[] = [], fs?: Partial<PageFsDeps>) {
  return createPagesHandlers({
    settings: settings(),
    resolveFolder: (): FolderResolution => (calls.push("resolve"), { ok: true, folder: root }),
    listProjects: async () => (calls.push("list"), { ok: true, projects, unreadable: 0 }),
    findProject: async (_root, slug) => {
      calls.push("find");
      const project = projects.find((p) => p.slug === slug);
      return project ? { ok: true, project } : { ok: false, reason: "not-found" };
    },
    fs,
  });
}

const WINDOWS = process.platform === "win32";
/** Symbolic and hard links need privileges on Windows: tests that make one are POSIX only, and say so in their name. */
const itPosix = WINDOWS ? it.skip : it;

let tmp: string;
let root: string;
let alpha: ProjectRef;
let beta: ProjectRef;
let outside: string;
let reads: string[];

async function makeProject(slug: string, status: ProjectRef["status"]): Promise<ProjectRef> {
  const folder = path.join(root, "projects", slug);
  await fsp.mkdir(path.join(folder, "pages"), { recursive: true });
  await fsp.writeFile(path.join(folder, "project.json"), `{"slug":"${slug}"}\n`);
  return { slug, title: slug, status, folder: await fsp.realpath(folder) };
}

/** Writes a page of a project, making its folders. */
async function put(project: ProjectRef, rel: string, text: string): Promise<void> {
  const file = path.join(project.folder, "pages", ...rel.split("/"));
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, text);
}

/** The scan over a project through the store's own functions, recording every page read. */
function scan(project: ProjectRef, target: string, caps?: FindLinkedFromInput["caps"]) {
  return findLinkedFrom({
    target,
    tree: () => listPageTree(project),
    read: (p) => {
      reads.push(p);
      return readPageText(project, p);
    },
    caps,
  });
}

beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0185-")));
  root = path.join(tmp, "Zaki");
  outside = path.join(tmp, "outside");
  await fsp.mkdir(outside, { recursive: true });
  alpha = await makeProject("alpha", "active");
  beta = await makeProject("beta", "active");
  reads = [];
  spies.resolve = 0;
  spies.parse = 0;
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

describe("findLinkedFrom lists the pages that link to a page (PG-13, PG-12)", () => {
  it("findLinkedFrom lists a page linking by path and a page linking by its unique file name, by their tree paths", async () => {
    await put(alpha, "Notes/Overview.md", "# Overview\n");
    await put(alpha, "ByPath.md", "See [[Notes/Overview]].\n");
    await put(alpha, "Team/ByName.md", "See [[OVERVIEW]].\n");
    await put(alpha, "Unrelated.md", "See [[Team/ByName]] and [[Nowhere]].\n");
    expect(await scan(alpha, "Notes/Overview.md")).toEqual({ ok: true, paths: ["ByPath.md", "Team/ByName.md"], cut: false });
  });

  it("findLinkedFrom answers the paths in character order, not the tree's folder-by-folder order", async () => {
    await put(alpha, "Overview.md", "o\n");
    await put(alpha, "Zed.md", "[[Overview]]\n");
    await put(alpha, "A/Linker.md", "[[Overview]]\n");
    expect([await scan(alpha, "Overview.md"), reads]).toEqual([{ ok: true, paths: ["A/Linker.md", "Zed.md"], cut: false }, ["Zed.md", "A/Linker.md"]]);
  });

  it("findLinkedFrom never lists or reads the page itself when it links to itself", async () => {
    await put(alpha, "Overview.md", "Me: [[Overview]]\n");
    await put(alpha, "Other.md", "[[Overview]]\n");
    expect([await scan(alpha, "Overview.md"), reads]).toEqual([{ ok: true, paths: ["Other.md"], cut: false }, ["Other.md"]]);
  });

  it("findLinkedFrom counts a link naming two pages for neither, and a link by path for the one it names", async () => {
    await put(alpha, "A/Plan.md", "a\n");
    await put(alpha, "B/Plan.md", "b\n");
    await put(alpha, "Both.md", "[[Plan]]\n");
    await put(alpha, "ByPath.md", "[[A/Plan]]\n");
    expect([await scan(alpha, "A/Plan.md"), await scan(alpha, "B/Plan.md")]).toEqual([
      { ok: true, paths: ["ByPath.md"], cut: false },
      { ok: true, paths: [], cut: false },
    ]);
  });

  it("findLinkedFrom leaves out a link the editor does not draw, inside code, an address or raw HTML", async () => {
    await put(alpha, "Overview.md", "o\n");
    await put(alpha, "Code.md", "`[[Overview]]`\n\n```\n[[Overview]]\n```\n");
    await put(alpha, "Address.md", "[x]([[Overview]])\n\n<div>\n[[Overview]]\n</div>\n");
    await put(alpha, "Drawn.md", "Text [[Overview]]\n");
    expect(await scan(alpha, "Overview.md")).toEqual({ ok: true, paths: ["Drawn.md"], cut: false });
  });

  it("findLinkedFrom counts a link after an HTML block on a page whose lines end in CR LF", async () => {
    await put(alpha, "Overview.md", "o\n");
    await put(alpha, "Windows.md", "<div>\r\nbox\r\n</div>\r\n\r\n[[Overview]]\r\n");
    expect(await scan(alpha, "Overview.md")).toEqual({ ok: true, paths: ["Windows.md"], cut: false });
  });

  it("findLinkedFrom answers no page, not a refusal, for a target the tree lists only in another letter case or not at all", async () => {
    await put(alpha, "Overview.md", "o\n");
    await put(alpha, "Other.md", "[[Overview]] [[Missing]]\n");
    expect([await scan(alpha, "overview.md"), await scan(alpha, "Missing.md")]).toEqual([
      { ok: true, paths: [], cut: false },
      { ok: true, paths: [], cut: false },
    ]);
  });

  it("findLinkedFrom resolves a link only against the tree, so a page name the tree does not list names nothing", async () => {
    // The stand-in tree lists Overview.md and Linker.md only; a by-name compare would still count [[Ghost]] for Ghost.md.
    const entries: PageTreeEntry[] = [page("Linker.md", 20), page("Overview.md", 2)];
    const answer = await findLinkedFrom({
      target: "Ghost.md",
      tree: async () => ({ ok: true, entries, skipped: 0 }),
      read: async () => ({ ok: true, text: "[[Ghost]] [[Overview]]\n", modified: MODIFIED }),
    });
    expect(answer).toEqual({ ok: true, paths: [], cut: false });
  });

  it("findLinkedFrom returns the tree's refusal when the project's pages folder is missing", async () => {
    await fsp.rm(path.join(alpha.folder, "pages"), { recursive: true });
    expect(await scan(alpha, "Overview.md")).toEqual({ ok: false, reason: "not-found" });
  });

  it("findLinkedFrom answers unreadable with the system code, never a throw, when a read throws", async () => {
    const error = Object.assign(new Error("boom /secret/path"), { code: "EIO" });
    const answer = await findLinkedFrom({
      target: "Overview.md",
      tree: async () => ({ ok: true, entries: [page("Linker.md", 5), page("Overview.md", 1)], skipped: 0 }),
      read: async () => {
        throw error;
      },
    });
    expect(answer).toEqual({ ok: false, reason: "unreadable", code: "EIO" });
  });
});

describe("findLinkedFrom reads only what the project's tree lists, through the store's checks (PG-2)", () => {
  itPosix("findLinkedFrom never reads or lists a page that is a symbolic link to a file outside the project (POSIX only)", async () => {
    await put(alpha, "Overview.md", "o\n");
    await fsp.writeFile(path.join(outside, "Linker.md"), "[[Overview]]\n");
    await fsp.symlink(path.join(outside, "Linker.md"), path.join(alpha.folder, "pages", "Linker.md"));
    expect([await scan(alpha, "Overview.md"), reads]).toEqual([{ ok: true, paths: [], cut: false }, []]);
  });

  itPosix("findLinkedFrom never reads or lists a page that is a second hard link (POSIX only)", async () => {
    await put(alpha, "Overview.md", "o\n");
    await fsp.writeFile(path.join(outside, "Linker.md"), "[[Overview]]\n");
    await fsp.link(path.join(outside, "Linker.md"), path.join(alpha.folder, "pages", "Linker.md"));
    expect([await scan(alpha, "Overview.md"), reads]).toEqual([{ ok: true, paths: [], cut: false }, []]);
  });

  it("the linkedFrom handler never opens a page of another project that links by a matching name", async () => {
    await put(alpha, "Overview.md", "o\n");
    await put(alpha, "Mine.md", "[[Overview]]\n");
    await put(beta, "Overview.md", "o\n");
    await put(beta, "Theirs.md", "[[Overview]]\n");
    const opened: string[] = [];
    const handlers = handlersFor([alpha, beta], [], {
      open: async (p, flags) => {
        opened.push(p);
        return fsp.open(p, flags);
      },
    });
    const answer = await handlers.linkedFrom({ slug: "alpha", path: "Overview.md" });
    expect([answer, opened.some((p) => p.includes(path.join("projects", "beta"))), opened.length]).toEqual([{ ok: true, paths: ["Mine.md"], cut: false }, false, 1]);
  });

  it("the linkedFrom handler reads an archived project's pages, as PG-2's note allows", async () => {
    const archived = await makeProject("old", "archived");
    await put(archived, "Overview.md", "o\n");
    await put(archived, "Linker.md", "[[Overview]]\n");
    const handlers = handlersFor([archived]);
    expect(await handlers.linkedFrom({ slug: "old", path: "Overview.md" })).toEqual({ ok: true, paths: ["Linker.md"], cut: false });
  });

  it.each([[{ slug: "alpha", path: "../beta/pages/Overview.md" }], [{ slug: "alpha", path: "/etc/x.md" }], [{ slug: "alpha", path: "CLAUDE.md" }], [{ slug: "../beta", path: "Overview.md" }], [{ slug: "alpha", path: "Overview.md", extra: 1 }]])(
    "the linkedFrom handler refuses %o before any lookup",
    async (input) => {
      const calls: string[] = [];
      const handlers = handlersFor([alpha], calls, {
        realpath: async (p) => (calls.push("realpath"), fsp.realpath(p)),
        open: async (p, f) => (calls.push("open"), fsp.open(p, f)),
      });
      await expect(handlers.linkedFrom(input)).rejects.toMatchObject({ name: "ZodError" });
      expect(calls).toEqual([]);
    },
  );
});

const MODIFIED = "2026-12-09T00:00:00.000Z";
const page = (p: string, size: number): PageTreeEntry => ({ kind: "page", path: p, size, modified: MODIFIED });

describe("findLinkedFrom stays within the link scan cap and says when it was cut (PG-13, TRD Part J)", () => {
  it("findLinkedFrom stops at the page count cap and answers cut with the pages read so far", async () => {
    await put(alpha, "Overview.md", "o\n");
    for (const n of [1, 2, 3, 4]) await put(alpha, `L${n}.md`, "[[Overview]]\n");
    expect([await scan(alpha, "Overview.md", { pages: 2 }), reads]).toEqual([{ ok: true, paths: ["L1.md", "L2.md"], cut: true }, ["L1.md", "L2.md"]]);
  });

  it("findLinkedFrom reads every page and answers not cut when the pages fit the count cap exactly", async () => {
    await put(alpha, "Overview.md", "o\n");
    for (const n of [1, 2]) await put(alpha, `L${n}.md`, "[[Overview]]\n");
    expect(await scan(alpha, "Overview.md", { pages: 2 })).toEqual({ ok: true, paths: ["L1.md", "L2.md"], cut: false });
  });

  it("findLinkedFrom stops before a read that would pass the byte cap and answers cut with the pages read so far", async () => {
    await put(alpha, "Overview.md", "o\n");
    const text = "[[Overview]]" + "x".repeat(88) + "\n"; // 101 bytes
    for (const n of [1, 2, 3]) await put(alpha, `L${n}.md`, text);
    expect([await scan(alpha, "Overview.md", { bytes: 250 }), reads]).toEqual([{ ok: true, paths: ["L1.md", "L2.md"], cut: true }, ["L1.md", "L2.md"]]);
  });

  it("findLinkedFrom reads pages whose bytes meet the byte cap exactly and answers not cut", async () => {
    await put(alpha, "Overview.md", "o\n");
    const text = "[[Overview]]" + "x".repeat(88) + "\n";
    for (const n of [1, 2]) await put(alpha, `L${n}.md`, text);
    expect(await scan(alpha, "Overview.md", { bytes: 202 })).toEqual({ ok: true, paths: ["L1.md", "L2.md"], cut: false });
  });

  it("findLinkedFrom drops a page that grew past the byte cap between the tree and the read, and answers cut", async () => {
    const answer = await findLinkedFrom({
      target: "Overview.md",
      tree: async () => ({ ok: true, entries: [page("A.md", 20), page("B.md", 20), page("C.md", 20), page("Overview.md", 1)], skipped: 0 }),
      read: async (p) => ({ ok: true, text: p === "B.md" ? "[[Overview]]" + "x".repeat(200) : "[[Overview]]\n", modified: MODIFIED }),
      caps: { bytes: 100 },
    });
    expect(answer).toEqual({ ok: true, paths: ["A.md"], cut: true });
  });

  it("findLinkedFrom stops at the TRD's 8 MiB of page text when pages hold more", async () => {
    await put(alpha, "Overview.md", "o\n");
    const text = "[[Overview]]\n" + "x".repeat(1_000_000);
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) await put(alpha, `L${n}.md`, text);
    const answer = await scan(alpha, "Overview.md");
    expect([answer, reads.length, 8 * Buffer.byteLength(text) <= LINK_SCAN_CAP_BYTES, 9 * Buffer.byteLength(text) > LINK_SCAN_CAP_BYTES]).toEqual([
      { ok: true, paths: ["L1.md", "L2.md", "L3.md", "L4.md", "L5.md", "L6.md", "L7.md", "L8.md"], cut: true },
      8,
      true,
      true,
    ]);
  });

  it("findLinkedFrom answers cut when the project holds more entries than the tree cap lists", async () => {
    await put(alpha, "A0.md", "[[Overview]]\n");
    for (let n = 1; n <= PAGE_TREE_CAP; n++) await put(alpha, `P${String(n).padStart(3, "0")}.md`, "");
    await put(alpha, "Overview.md", "o\n");
    const answer = await scan(alpha, "A0.md");
    expect(answer).toEqual({ ok: true, paths: [], cut: true });
  });

  it("findLinkedFrom answers not cut when the tree holds exactly the cap's entries and skipped none", async () => {
    const entries = Array.from({ length: PAGE_TREE_CAP }, (_, n) => page(`P${n}.md`, 0));
    const answer = await findLinkedFrom({
      target: "P0.md",
      tree: async () => ({ ok: true, entries, skipped: 0 }),
      read: async () => ({ ok: true, text: "", modified: MODIFIED }),
    });
    expect(answer).toEqual({ ok: true, paths: [], cut: false });
  });

  it("findLinkedFrom answers not cut when the tree skipped an entry but was not full", async () => {
    const answer = await findLinkedFrom({
      target: "Overview.md",
      tree: async () => ({ ok: true, entries: [page("A.md", 13), page("Overview.md", 1)], skipped: 3 }),
      read: async () => ({ ok: true, text: "[[Overview]]\n", modified: MODIFIED }),
    });
    expect(answer).toEqual({ ok: true, paths: ["A.md"], cut: false });
  });

  it("findLinkedFrom marks the answer cut, never reads it, and goes on when a page is over the read cap", async () => {
    await put(alpha, "Overview.md", "o\n");
    await put(alpha, "Big.md", "[[Overview]]\n" + "x".repeat(PAGE_READ_CAP_BYTES));
    await put(alpha, "Small.md", "[[Overview]]\n");
    expect([await scan(alpha, "Overview.md"), reads]).toEqual([{ ok: true, paths: ["Small.md"], cut: true }, ["Small.md"]]);
  });

  it("findLinkedFrom marks the answer cut and goes on when the store refuses a listed page", async () => {
    const answer = await findLinkedFrom({
      target: "Overview.md",
      tree: async () => ({ ok: true, entries: [page("A.md", 13), page("B.md", 13), page("Overview.md", 1)], skipped: 0 }),
      read: async (p) => (p === "A.md" ? { ok: false, reason: "outside-pages" } : { ok: true, text: "[[Overview]]\n", modified: MODIFIED }),
    });
    expect(answer).toEqual({ ok: true, paths: ["B.md"], cut: true });
  });
});

describe("findLinkedFrom spends work only on links that could name the page (red-team round 1, S1)", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => `[[Note ${i}]]`).join(" ");

  it("findLinkedFrom neither parses nor resolves a page whose written links cannot name the page", async () => {
    await put(alpha, "Notes/Overview.md", "o\n");
    await put(alpha, "Dense.md", many(2000) + " [[Overview copy]] [[Notes/Overview/x]]\n");
    expect([await scan(alpha, "Notes/Overview.md"), spies]).toEqual([{ ok: true, paths: [], cut: false }, { resolve: 0, parse: 0 }]);
  });

  it("findLinkedFrom resolves each name that could name the page once per page, however often it is written", async () => {
    // [[Plan]] and [[PLAN]] name two pages (none), written 30 times each before the one link that names A/Plan.md.
    await put(alpha, "A/Plan.md", "a\n");
    await put(alpha, "B/Plan.md", "b\n");
    await put(alpha, "Dense.md", many(2000) + " " + "[[Plan]] [[PLAN]] ".repeat(30) + "[[A/Plan]]\n");
    expect([await scan(alpha, "A/Plan.md"), spies]).toEqual([{ ok: true, paths: ["Dense.md"], cut: false }, { resolve: 3, parse: 1 }]);
  });

  it("findLinkedFrom parses a page whose only link to the page is inside code, and does not count it", async () => {
    await put(alpha, "Overview.md", "o\n");
    await put(alpha, "Code.md", "`[[Overview]]`\n");
    expect([await scan(alpha, "Overview.md"), spies]).toEqual([{ ok: true, paths: [], cut: false }, { resolve: 0, parse: 1 }]);
  });
});
