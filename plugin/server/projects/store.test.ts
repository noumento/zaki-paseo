// PRJ-1, PRJ-2 (BT-4/T-0097): the project store creates, renames, archives and unarchives projects, writing
// a project file whole only directly in a project folder found by real path, as a plain file with no other
// name; a folder in projects/ with no valid project file is counted, never named or changed. Synthetic
// folders only, each test under its own temporary folder.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ProjectFile, serializeProjectFile } from "../../shared/projects";
import { projectsArchiveRpc, projectsCreateRpc, projectsRenameRpc, projectsUnarchiveRpc } from "../../shared/projects-rpc";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { FolderResolution } from "../notes-read";
import { createFakeServer } from "../testing/fake-paseo";
import {
  createArchiveProjectHandler,
  createCreateProjectHandler,
  createListProjectsHandler,
  createProject,
  findProject,
  listProjects,
  nodeProjectStoreDeps,
  type ProjectStoreDeps,
  readProject,
  renameProject,
  setProjectStatus,
} from "./store";

const POSIX_ONLY = process.platform === "win32";
const NOW = "2026-12-04T16:00:00.000Z";
const deps: ProjectStoreDeps = { ...nodeProjectStoreDeps, now: () => new Date(NOW) };

const file = (slug: string, extra: Partial<ProjectFile> = {}): ProjectFile => ({
  title: slug === "general" ? "General" : `Title of ${slug}`,
  slug,
  status: "active",
  created: "2026-12-01T10:00:00.000Z",
  updated: "2026-12-01T10:00:00.000Z",
  workspace: null,
  ...extra,
});

let tmp: string;
let root: string;
let projects: string;
let outside: string;

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0097-store-"));
  root = path.join(tmp, "Zaki");
  projects = path.join(root, "projects");
  outside = path.join(tmp, "outside");
  await fsp.mkdir(projects, { recursive: true });
  await fsp.mkdir(outside);
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

/** Every entry under a folder with its kind and bytes (a link by its target, never followed). */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(rel: string) {
    for (const name of (await fsp.readdir(path.join(dir, rel))).sort()) {
      const relName = rel === "" ? name : `${rel}/${name}`;
      const full = path.join(dir, relName);
      const stats = await fsp.lstat(full);
      if (stats.isSymbolicLink()) out[relName] = `link -> ${await fsp.readlink(full)}`;
      else if (stats.isDirectory()) {
        out[relName + "/"] = "dir";
        await walk(relName);
      } else out[relName] = (await fsp.readFile(full)).toString("utf8");
    }
  }
  await walk("");
  return out;
}

/** A project folder as create or setup leaves it. */
async function seed(slug: string, extra: Partial<ProjectFile> = {}): Promise<void> {
  await fsp.mkdir(path.join(projects, slug, "pages"), { recursive: true });
  await fsp.writeFile(path.join(projects, slug, "project.json"), serializeProjectFile(file(slug, extra)));
  await fsp.writeFile(path.join(projects, slug, "pages", "Overview.md"), `# ${file(slug, extra).title}\nHis own text.\n`);
}

/** A settings handle; the folder comes from resolveFolder, as in the task handler tests. */
function settingsHandle() {
  const server = createFakeServer();
  const handle = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, {});
  return handle;
}

const readFile = async (slug: string) => JSON.parse(await fsp.readFile(path.join(projects, slug, "project.json"), "utf8")) as ProjectFile;

describe("PRJ-1: create", () => {
  it("createProject makes exactly the folder, the project file, pages/ and pages/Overview.md", async () => {
    await seed("general");
    const before = await snapshot(root);
    const result = await createProject(root, "Q3 Launch", deps);
    const after = await snapshot(root);
    const added = Object.keys(after).filter((key) => !(key in before));
    expect([result, added, Object.keys(before).every((key) => after[key] === before[key])]).toEqual([
      { ok: true, project: { title: "Q3 Launch", slug: "q3-launch", status: "active", created: NOW, updated: NOW, workspace: null } },
      ["projects/q3-launch/", "projects/q3-launch/pages/", "projects/q3-launch/pages/Overview.md", "projects/q3-launch/project.json"],
      true,
    ]);
    expect([await readFile("q3-launch"), after["projects/q3-launch/pages/Overview.md"]]).toEqual([
      { title: "Q3 Launch", slug: "q3-launch", status: "active", created: NOW, updated: NOW, workspace: null },
      "# Q3 Launch\n",
    ]);
  });

  it("createProject adds a suffix when a folder takes the slug in another letter case", async () => {
    await fsp.mkdir(path.join(projects, "Plan"));
    const result = await createProject(root, "plan", deps);
    expect(result.ok && result.project.slug).toBe("plan-2");
  });

  it("createProject gives a title with no usable letter the slug project", async () => {
    const result = await createProject(root, "مشروع جديد", deps);
    expect(result.ok && [result.project.slug, result.project.title]).toEqual(["project", "مشروع جديد"]);
  });

  it("createProject cleans the title to one line before writing it", async () => {
    const result = await createProject(root, "  Q3\n  launch ", deps);
    expect(result.ok && result.project.title).toBe("Q3 launch");
  });

  it.each([[""], ["   "], ["x".repeat(61)]])("createProject refuses the title %j and leaves the folder unchanged", async (title) => {
    const before = await snapshot(tmp);
    expect([await createProject(root, title, deps), await snapshot(tmp)]).toEqual([
      { ok: false, reason: "title-invalid", message: "A project title needs some text: one line of at most 60 characters." },
      before,
    ]);
  });

  it("two creates of one title through the handler at once make two projects with different slugs", async () => {
    const settings = settingsHandle();
    const handler = createCreateProjectHandler({ settings, resolveFolder: (): FolderResolution => ({ ok: true, folder: root }) }, deps);
    const results = await Promise.all([handler({ title: "Same" }), handler({ title: "Same" })]);
    expect(results.map((r) => r.ok && r.project.slug).sort()).toEqual(["same", "same-2"]);
  });

  it.skipIf(POSIX_ONLY)("createProject refuses when projects/ is a link out of the Zaki folder, writing nothing (POSIX only)", async () => {
    await fsp.rm(projects, { recursive: true });
    await fsp.symlink(outside, projects);
    const before = await snapshot(tmp);
    expect([await createProject(root, "Escape", deps), await snapshot(tmp)]).toEqual([{ ok: false, reason: "outside-zaki-folder" }, before]);
  });
});

describe("PRJ-2: rename, archive and unarchive", () => {
  beforeEach(async () => {
    await seed("general");
    await seed("q3-launch");
  });

  it("renameProject changes the title and updated only, and the folder keeps its slug", async () => {
    const before = await snapshot(root);
    const result = await renameProject(root, "q3-launch", "Q3 Launch (EU)", deps);
    const after = await snapshot(root);
    const changed = Object.keys(after).filter((key) => after[key] !== before[key]);
    expect([result.ok, changed, Object.keys(after).length === Object.keys(before).length, await readFile("q3-launch")]).toEqual([
      true,
      ["projects/q3-launch/project.json"],
      true,
      { ...file("q3-launch"), title: "Q3 Launch (EU)", updated: NOW },
    ]);
  });

  it("setProjectStatus archives a project, changing only its status and updated", async () => {
    const before = await snapshot(root);
    const result = await setProjectStatus(root, "q3-launch", "archived", deps);
    const after = await snapshot(root);
    expect([result.ok, Object.keys(after).filter((key) => after[key] !== before[key]), await readFile("q3-launch")]).toEqual([
      true,
      ["projects/q3-launch/project.json"],
      { ...file("q3-launch"), status: "archived", updated: NOW },
    ]);
  });

  it("setProjectStatus unarchives an archived project, changing only its status and updated", async () => {
    await seed("old", { status: "archived" });
    const result = await setProjectStatus(root, "old", "active", deps);
    expect([result.ok, await readFile("old")]).toEqual([true, { ...file("old"), status: "active", updated: NOW }]);
  });

  it("setProjectStatus to the status a project already has writes nothing", async () => {
    const before = await snapshot(root);
    const result = await setProjectStatus(root, "q3-launch", "active", deps);
    expect([result, await snapshot(root)]).toEqual([{ ok: true, project: file("q3-launch") }, before]);
  });

  it("setProjectStatus refuses to archive General and leaves the folder unchanged", async () => {
    const before = await snapshot(tmp);
    expect([await setProjectStatus(root, "general", "archived", deps), await snapshot(tmp)]).toEqual([
      { ok: false, reason: "general-cannot-archive", message: "General cannot be archived: it is where tasks with no project are worked on." },
      before,
    ]);
  });

  it("the archive handler refuses General through the entry (control: it archives another project)", async () => {
    const settings = settingsHandle();
    // T-0099: the handler takes the workspace follow-ups; none is recorded here, so they report updated.
    const followUps = { rename: async () => ({ updated: true }), archive: async () => ({ updated: true }) };
    const handler = createArchiveProjectHandler({ settings, resolveFolder: (): FolderResolution => ({ ok: true, folder: root }) }, followUps, deps);
    expect([(await handler({ slug: "general" }, { paseo: {} })).ok, (await handler({ slug: "q3-launch" }, { paseo: {} })).ok]).toEqual([false, true]);
  });

  type Op = [string, () => Promise<{ ok: boolean }>];
  const ops = (slug: string): Op[] => [
    ["rename", () => renameProject(root, slug, "New", deps)],
    ["archive", () => setProjectStatus(root, slug, "archived", deps)],
  ];

  it.each(["rename", "archive"])("%s refuses an unknown slug as not-found, leaving the folder unchanged", async (name) => {
    const op = ops("nope").find(([n]) => n === name)![1];
    const before = await snapshot(tmp);
    expect([await op(), await snapshot(tmp)]).toEqual([{ ok: false, reason: "not-found" }, before]);
  });

  it.each(["rename", "archive"])("%s refuses a project whose file does not parse, and never repairs it", async (name) => {
    await fsp.writeFile(path.join(projects, "q3-launch", "project.json"), "{ broken");
    const op = ops("q3-launch").find(([n]) => n === name)![1];
    const before = await snapshot(tmp);
    expect([await op(), await snapshot(tmp)]).toEqual([{ ok: false, reason: "not-a-project" }, before]);
  });

  it.each(["rename", "archive"])("%s refuses a project file that names another slug", async (name) => {
    await fsp.writeFile(path.join(projects, "q3-launch", "project.json"), serializeProjectFile(file("general")));
    const op = ops("q3-launch").find(([n]) => n === name)![1];
    const before = await snapshot(tmp);
    expect([await op(), await snapshot(tmp)]).toEqual([{ ok: false, reason: "not-a-project" }, before]);
  });

  it.skipIf(POSIX_ONLY).each(["rename", "archive"])("%s refuses a project folder that is a link out of the Zaki folder (POSIX only)", async (name) => {
    await fsp.mkdir(path.join(outside, "evil"));
    await fsp.writeFile(path.join(outside, "evil", "project.json"), serializeProjectFile(file("evil")));
    await fsp.symlink(path.join(outside, "evil"), path.join(projects, "evil"));
    const op = ops("evil").find(([n]) => n === name)![1];
    const before = await snapshot(tmp);
    expect([await op(), await snapshot(tmp)]).toEqual([{ ok: false, reason: "outside-zaki-folder" }, before]);
  });

  it.skipIf(POSIX_ONLY).each(["rename", "archive"])("%s refuses a project file that is a link (POSIX only)", async (name) => {
    await fsp.writeFile(path.join(outside, "project.json"), serializeProjectFile(file("q3-launch")));
    await fsp.rm(path.join(projects, "q3-launch", "project.json"));
    await fsp.symlink(path.join(outside, "project.json"), path.join(projects, "q3-launch", "project.json"));
    const op = ops("q3-launch").find(([n]) => n === name)![1];
    const before = await snapshot(tmp);
    expect([await op(), await snapshot(tmp)]).toEqual([{ ok: false, reason: "not-a-plain-file" }, before]);
  });

  it.each(["rename", "archive"])("%s refuses a project file with a second name", async (name) => {
    await fsp.link(path.join(projects, "q3-launch", "project.json"), path.join(outside, "second-name.json"));
    const op = ops("q3-launch").find(([n]) => n === name)![1];
    const before = await snapshot(tmp);
    expect([await op(), await snapshot(tmp)]).toEqual([{ ok: false, reason: "not-a-plain-file" }, before]);
  });

  it("renameProject refuses an invalid title and leaves the folder unchanged", async () => {
    const before = await snapshot(tmp);
    expect([(await renameProject(root, "q3-launch", "\n", deps)).ok, await snapshot(tmp)]).toEqual([false, before]);
  });
});

describe("PRJ-2: list, find and read", () => {
  it("listProjects returns active and archived projects by lower-cased title and counts, never names, every folder without a valid file", async () => {
    await seed("general");
    await seed("zeta", { title: "alpha" });
    await seed("old", { status: "archived", title: "Beta" });
    await fsp.mkdir(path.join(projects, "broken-secret-name"));
    await fsp.writeFile(path.join(projects, "broken-secret-name", "project.json"), "{");
    await fsp.mkdir(path.join(projects, "Not A Slug"));
    await fsp.mkdir(path.join(projects, "empty-folder"));
    await fsp.writeFile(path.join(projects, ".DS_Store"), "stray plain file");
    const result = await listProjects(root, deps);
    const real = await fsp.realpath(projects);
    expect(result).toEqual({
      ok: true,
      projects: [
        { slug: "zeta", title: "alpha", status: "active", folder: path.join(real, "zeta") },
        { slug: "old", title: "Beta", status: "archived", folder: path.join(real, "old") },
        { slug: "general", title: "General", status: "active", folder: path.join(real, "general") },
      ],
      unreadable: 3,
    });
  });

  it("the list handler's output names no folder without a valid file (control: it names a valid one)", async () => {
    await seed("general");
    await fsp.mkdir(path.join(projects, "broken-secret-name"));
    const settings = settingsHandle();
    const out = JSON.stringify(await createListProjectsHandler({ settings, resolveFolder: (): FolderResolution => ({ ok: true, folder: root }) }, deps)({}));
    expect([out.includes("broken-secret-name"), out.includes('"slug":"general"'), out.includes(tmp)]).toEqual([false, true, false]);
  });

  it.skipIf(POSIX_ONLY)("listProjects counts a project folder that is a link, and never reads through it (POSIX only)", async () => {
    await fsp.mkdir(path.join(outside, "evil"));
    await fsp.writeFile(path.join(outside, "evil", "project.json"), serializeProjectFile(file("evil")));
    await fsp.symlink(path.join(outside, "evil"), path.join(projects, "evil"));
    expect(await listProjects(root, deps)).toEqual({ ok: true, projects: [], unreadable: 1 });
  });

  it("findProject returns the project with its folder's real path", async () => {
    await seed("old", { status: "archived" });
    expect(await findProject(root, "old", deps)).toEqual({
      ok: true,
      project: { slug: "old", title: "Title of old", status: "archived", folder: path.join(await fsp.realpath(projects), "old") },
    });
  });

  it("readProject returns the whole project file and the folder", async () => {
    await seed("q3-launch", { workspace: "ws_1" });
    expect(await readProject(root, "q3-launch", deps)).toEqual({
      ok: true,
      project: file("q3-launch", { workspace: "ws_1" }),
      folder: path.join(await fsp.realpath(projects), "q3-launch"),
    });
  });

  it("findProject refuses a folder whose name differs from the slug only in letter case", async () => {
    await fsp.mkdir(path.join(projects, "Plan"));
    await fsp.writeFile(path.join(projects, "Plan", "project.json"), serializeProjectFile(file("plan")));
    expect((await findProject(root, "plan", deps)).ok).toBe(false);
  });

  it("findProject refuses when projects/ is missing", async () => {
    await fsp.rm(projects, { recursive: true });
    expect(await findProject(root, "general", deps)).toEqual({ ok: false, reason: "not-found" });
  });
});

describe("adversarial: a slug of the wrong shape is refused before any file-system lookup", () => {
  const BAD = ["..", "../general", "a/b", "a\\b", "General", "abc-", "-abc", "a--b", "", "x".repeat(41), "C:", "general\u0000"];

  /** Deps whose every file-system call is recorded. */
  function recording(): { deps: ProjectStoreDeps; calls: string[] } {
    const calls: string[] = [];
    const wrap = <T extends object>(name: string, target: T): T =>
      new Proxy(target, {
        get(obj, key) {
          const value = Reflect.get(obj, key);
          return typeof value === "function"
            ? (...args: unknown[]) => {
                calls.push(`${name}.${String(key)}`);
                return value.apply(obj, args);
              }
            : value;
        },
      });
    return {
      calls,
      deps: {
        ...deps,
        fs: wrap("fs", deps.fs),
        check: wrap("check", deps.check),
        open: (...args) => {
          calls.push("open");
          return deps.open(...args);
        },
        mkdir: (dir) => {
          calls.push("mkdir");
          return deps.mkdir(dir);
        },
      },
    };
  }

  it.each(BAD.map((slug) => [slug]))("findProject refuses %j as bad-slug with no file-system call", async (slug) => {
    const { deps: rec, calls } = recording();
    expect([await findProject(root, slug, rec), calls]).toEqual([{ ok: false, reason: "bad-slug" }, []]);
  });

  it("findProject on a good slug does make file-system calls (control for the recorder)", async () => {
    await seed("general");
    const { deps: rec, calls } = recording();
    expect([(await findProject(root, "general", rec)).ok, calls.length > 0]).toEqual([true, true]);
  });

  it.each(BAD.map((slug) => [slug]))("the rename, archive and unarchive inputs refuse the slug %j", (slug) => {
    expect([
      projectsRenameRpc.input.safeParse({ slug, title: "x" }).success,
      projectsArchiveRpc.input.safeParse({ slug }).success,
      projectsUnarchiveRpc.input.safeParse({ slug }).success,
    ]).toEqual([false, false, false]);
  });

  it("the create input is strict: a slug chosen by the caller is refused", () => {
    expect([projectsCreateRpc.input.safeParse({ title: "x" }).success, projectsCreateRpc.input.safeParse({ title: "x", slug: "general" }).success]).toEqual([true, false]);
  });

  it.each(BAD.map((slug) => [slug]))("renameProject and setProjectStatus refuse %j as bad-slug with no file-system call", async (slug) => {
    const { deps: rec, calls } = recording();
    expect([await renameProject(root, slug, "New", rec), await setProjectStatus(root, slug, "archived", rec), calls]).toEqual([
      { ok: false, reason: "bad-slug" },
      { ok: false, reason: "bad-slug" },
      [],
    ]);
  });
});
