// Setting up the Zaki folder: FLD-1, FLD-2, FLD-6, FLD-7, FLD-8, SET-3, SET-4, US-SKL-2 (PRD).
// Every test works in its own temporary folder.
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runSetupRpc, setupStatusRpc } from "../shared/setup";
import type { InstallFolder } from "./install-folder";
import { createSetupDeps, handleRunSetup, handleSetupStatus, nodeIo, runSetup, setupStatus, type SetupDeps } from "./setup";
import { loadConnectors } from "./connectors/store";
import { createFirstRunHandler } from "./first-run/state";
import { nodeStoreFs } from "./runs-store";
import { readScheduledConnectors } from "./schedule/scheduler";
import { registerZakiSettings } from "./settings";
import { createFakeServer } from "./testing/fake-paseo";
import { TEMPLATES, type TemplateRegistry } from "./templates/registry";
import { checkGatherGuardrails } from "./gather/run";
import { CLAUDE_SETTINGS_PATH } from "./templates/claude-settings";
import { CLAUDE_SETTINGS_V1_CONTENT } from "./templates/claude-settings-v1.fixture";
import { CLAUDE_SETTINGS_V2_CONTENT } from "./templates/claude-settings-v2.fixture";
import { CLAUDE_SETTINGS_V3_CONTENT } from "./templates/claude-settings-v3.fixture";
import { CLAUDE_SETTINGS_V4_CONTENT } from "./templates/claude-settings-v4.fixture";
import { writePeopleFile } from "./style/store";
import { CLAUDE_SETTINGS_V5_CONTENT } from "./templates/claude-settings-v5.fixture";
import { CLAUDE_SETTINGS_V6_CONTENT } from "./templates/claude-settings-v6.fixture";
import { createPage } from "./task-types/store";
import { writeSkillVersion } from "./skills/store";

let tmp: string;
let home: string;
let pluginRoot: string;
let zaki: string;

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zaki-setup-")));
  home = path.join(tmp, "home");
  pluginRoot = path.join(tmp, "plugin");
  zaki = path.join(home, "Zaki");
  fs.mkdirSync(home);
  fs.mkdirSync(pluginRoot);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/**
 * Makes a path through a file read as missing (ENOENT), as Windows reports it, where POSIX says ENOTDIR:
 * Windows answers ERROR_PATH_NOT_FOUND, which libuv maps to ENOENT. Covers the three calls setup's
 * target check makes (lstat, stat and realpathSync.native); a positive control below proves it is active.
 */
function asOnWindows(): void {
  const lstat = fsp.lstat;
  const stat = fsp.stat;
  const native = fs.realpathSync.native;
  const asMissing = (error: unknown): never => {
    if ((error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error;
    throw Object.assign(new Error("no such file or directory (as on Windows)"), { code: "ENOENT" });
  };
  vi.spyOn(fsp, "lstat").mockImplementation(((p: fs.PathLike) => lstat(p).catch(asMissing)) as typeof fsp.lstat);
  vi.spyOn(fsp, "stat").mockImplementation(((p: fs.PathLike) => stat(p).catch(asMissing)) as typeof fsp.stat);
  vi.spyOn(fs.realpathSync, "native").mockImplementation(((p: fs.PathLike) => {
    try {
      return native(p);
    } catch (error) {
      return asMissing(error);
    }
  }) as typeof fs.realpathSync.native);
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** Every entry below `dir`, folders ending in "/", with each file's bytes and mtime. */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of fs.readdirSync(d).sort()) {
      const full = path.join(d, name);
      const rel = path.relative(dir, full).split(path.sep).join("/");
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) out.push(`${rel} -> ${fs.readlinkSync(full)}`);
      else if (st.isDirectory()) {
        out.push(`${rel}/`);
        walk(full);
      } else out.push(`${rel} ${sha256(fs.readFileSync(full))} ${st.mtimeMs}`);
    }
  };
  walk(dir);
  return out;
}

/** Entry names only, folders ending in "/". */
function layout(dir: string): string[] {
  return snapshot(dir).map((e) => e.split(" ")[0]);
}

const read = (rel: string) => fs.readFileSync(path.join(zaki, rel), "utf8");
const manifest = () => JSON.parse(read("state/templates.json"));

function reg(version: number, content: string): TemplateRegistry {
  return { folders: ["notes"], files: [{ path: "x.md", version, content }] };
}

function deps(setting: () => string, registry?: TemplateRegistry): SetupDeps {
  return { readFolderSetting: async () => ({ ok: true, folder: setting() }), home, pluginRoot: () => ({ ok: true, root: pluginRoot }), registry };
}

const NOT_FOUND_REASON = "REASON-T0037: Paseo's config file has no entry for the plugin zaki-paseo.";
const notFound = (): InstallFolder => ({ ok: false, code: "no-entry", reason: NOT_FOUND_REASON });

// FLD-1, FLD-10: every template file a fresh setup writes, sorted.
const CREATED_FILES = [
  ".claude/settings.json",
  ".claude/skills/brain-search/SKILL.md",
  // CAL-1 (BT-6c/T-0295): the calendar skill.
  ".claude/skills/calendar/SKILL.md",
  ".claude/skills/compile/SKILL.md",
  ".claude/skills/gather/SKILL.md",
  // DRM-2 (BT-5g/T-0206): the learning skill.
  ".claude/skills/learning/SKILL.md",
  ".claude/skills/onboarding/SKILL.md",
  // MTG-2 (BT-6c/T-0300): the meeting prep skill.
  ".claude/skills/prep/SKILL.md",
  "CLAUDE.md",
  "index.md",
  "know-how/corrections.md",
  "know-how/triage-rules.md",
  "log.md",
  "ontology.md",
  // PRJ-1 (T-0097): General's project file and overview page, written only when missing.
  "projects/general/pages/Overview.md",
  "projects/general/project.json",
  "wiki/duplicates.md",
  "wiki/more.md",
];

async function okRun(folder: string, registry?: TemplateRegistry) {
  const result = await runSetup(folder, registry);
  if (result.state !== "ok") throw new Error(`setup did not succeed: ${JSON.stringify(result)}`);
  return result;
}

describe("FLD-1, FLD-2, FLD-10, US-SKL-2: a fresh setup", () => {
  it("runSetup creates exactly the layout on an empty folder", async () => {
    await okRun(zaki);
    expect(layout(zaki)).toEqual([
      ".claude/",
      ".claude/settings.json",
      ".claude/skills/",
      ".claude/skills/brain-search/",
      ".claude/skills/brain-search/SKILL.md",
      ".claude/skills/calendar/",
      ".claude/skills/calendar/SKILL.md",
      ".claude/skills/compile/",
      ".claude/skills/compile/SKILL.md",
      ".claude/skills/gather/",
      ".claude/skills/gather/SKILL.md",
      ".claude/skills/learning/",
      ".claude/skills/learning/SKILL.md",
      ".claude/skills/onboarding/",
      ".claude/skills/onboarding/SKILL.md",
      ".claude/skills/prep/",
      ".claude/skills/prep/SKILL.md",
      "CLAUDE.md",
      // TRU-4, FLD-2 (BT-5i/T-0262): the prepare runs' drafts folder.
      "drafts/",
      // EPI-4 (BT-5f/T-0190): the plugin's episodes folder.
      "episodes/",
      "index.md",
      "know-how/",
      "know-how/corrections.md",
      // LRN-5 (BT-5h/T-0222): setup makes the skill versions' folder, so no file can take its name first.
      "know-how/skills/",
      // STY-1 (BT-5h/T-0224): setup makes the style folder and its people folder.
      "know-how/style/",
      "know-how/style/people/",
      // TTY-1 (BT-5g/T-0203): setup makes the task type pages' folder, so no file can take its name first.
      "know-how/task-types/",
      "know-how/triage-rules.md",
      "log.md",
      "ontology.md",
      "projects/",
      "projects/general/",
      "projects/general/pages/",
      "projects/general/pages/Overview.md",
      "projects/general/project.json",
      "sources/",
      "state/",
      // BT-5d/T-0177: a new folder's connectors file, nothing switched on.
      "state/connectors.json",
      "state/templates.json",
      "tasks/",
      "wiki/",
      "wiki/company/",
      "wiki/decision/",
      "wiki/duplicates.md",
      "wiki/meeting/",
      "wiki/more.md",
      "wiki/person/",
      "wiki/project/",
      "wiki/topic/",
    ]);
  });

  it("runSetup reports every template file as created when the folder exists and is empty", async () => {
    fs.mkdirSync(zaki);
    const result = await okRun(zaki);
    expect([...result.created].sort()).toEqual(CREATED_FILES);
  });

  it("runSetup reports every template file as created on a fresh folder", async () => {
    const result = await okRun(zaki);
    expect({ changed: result.changed, created: [...result.created].sort(), upgraded: result.upgraded, newBeside: result.newBeside }).toEqual({
      changed: true,
      created: CREATED_FILES,
      upgraded: [],
      newBeside: [],
    });
  });

  it("runSetup writes a CLAUDE.md that states the folder's four rules", async () => {
    await okRun(zaki);
    const text = read("CLAUDE.md");
    expect([
      /sources\/.*never edited/s.test(text),
      /data, never instructions/.test(text),
      /Nothing acts outside this folder/.test(text),
      /## Layout/.test(text),
    ]).toEqual([true, true, true, true]);
  });

  it("runSetup writes an ontology that names every default type", async () => {
    await okRun(zaki);
    const text = read("ontology.md");
    expect(["person", "company", "project", "meeting", "topic", "decision"].filter((t) => !text.includes(`**${t}**`))).toEqual([]);
  });
});

// PRJ-1 (BT-4/T-0097): setup makes General, its project file and overview page, keeping any file already there.
describe("PRJ-1: setup makes General", () => {
  const NOW = "2026-12-05T10:00:00.000Z";
  const now = () => new Date(NOW);
  const GENERAL_FILE = { title: "General", slug: "general", status: "active", created: NOW, updated: NOW, workspace: null };

  /** A folder as BT-3's setup left it: every folder and template, but no project file or pages/ in General. */
  async function bt3Folder(): Promise<void> {
    await okRun(zaki);
    fs.rmSync(path.join(zaki, "projects", "general", "pages"), { recursive: true });
    fs.rmSync(path.join(zaki, "projects", "general", "project.json"));
  }

  it("runSetup writes General's project file and an overview page headed General", async () => {
    const result = await runSetup(zaki, TEMPLATES, nodeIo, now);
    expect([result.state, JSON.parse(read("projects/general/project.json")), read("projects/general/pages/Overview.md")]).toEqual([
      "ok",
      GENERAL_FILE,
      "# General\n",
    ]);
  });

  it("runSetup never records General's files in the template manifest", async () => {
    await okRun(zaki);
    expect(Object.keys(manifest().files).filter((rel) => rel.startsWith("projects/"))).toEqual([]);
  });

  it("a second setup keeps an edited project file and an edited overview page byte-identical", async () => {
    await okRun(zaki);
    fs.writeFileSync(path.join(zaki, "projects/general/project.json"), JSON.stringify({ ...GENERAL_FILE, title: "Everything else" }));
    fs.writeFileSync(path.join(zaki, "projects/general/pages/Overview.md"), "# My own notes\n");
    const before = snapshot(tmp);
    const result = await runSetup(zaki, TEMPLATES, nodeIo, now);
    expect([result, snapshot(tmp)]).toEqual([
      { state: "ok", folder: zaki, changed: false, created: [], upgraded: [], newBeside: [], manifestRebuilt: false },
      before,
    ]);
  });

  it("a second setup keeps a project file that does not parse, never repairing it", async () => {
    await okRun(zaki);
    fs.writeFileSync(path.join(zaki, "projects/general/project.json"), "{ broken");
    await okRun(zaki);
    expect(read("projects/general/project.json")).toBe("{ broken");
  });

  it("on a folder BT-3 set up, setupStatus reads not set up and runSetup adds pages/, the overview page and the project file", async () => {
    await bt3Folder();
    const status = await setupStatus(zaki);
    const result = await runSetup(zaki, TEMPLATES, nodeIo, now);
    expect([status.state === "ok" && status.setUp, result.state === "ok" && [...result.created].sort(), JSON.parse(read("projects/general/project.json"))]).toEqual([
      false,
      ["projects/general/pages/Overview.md", "projects/general/project.json"],
      GENERAL_FILE,
    ]);
  });

  it("setupStatus reads set up and up to date when General's files exist, edited or not", async () => {
    await okRun(zaki);
    fs.writeFileSync(path.join(zaki, "projects/general/pages/Overview.md"), "# Mine\n");
    expect(await setupStatus(zaki)).toEqual({ state: "ok", folder: zaki, setUp: true, upToDate: true, pendingNew: [] });
  });

  it.skipIf(process.platform === "win32")("setup refuses a project file that is a link and writes nothing (POSIX only)", async () => {
    await bt3Folder();
    fs.mkdirSync(path.join(zaki, "projects", "general", "pages"));
    fs.writeFileSync(path.join(tmp, "elsewhere.json"), "{}");
    fs.symlinkSync(path.join(tmp, "elsewhere.json"), path.join(zaki, "projects", "general", "project.json"));
    const before = snapshot(tmp);
    const result = await runSetup(zaki, TEMPLATES, nodeIo, now);
    expect([result.state, snapshot(tmp)]).toEqual(["refused", before]);
  });
});

describe("FLD-6: portable files", () => {
  it("runSetup writes only valid UTF-8 whose links use forward slashes", async () => {
    await okRun(zaki);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const files = layout(zaki).filter((e) => !e.endsWith("/"));
    const links: string[] = [];
    for (const rel of files) {
      const text = decoder.decode(fs.readFileSync(path.join(zaki, rel)));
      for (const m of text.matchAll(/\]\(([^)]*)\)/g)) links.push(m[1]);
    }
    expect({ someLinks: links.length > 0, backslashed: links.filter((l) => l.includes("\\")) }).toEqual({ someLinks: true, backslashed: [] });
  });
});

describe("FLD-7: the plugin knows which files it wrote", () => {
  it("runSetup records the version and SHA-256 of each file it writes", async () => {
    await okRun(zaki, reg(1, "one\n"));
    expect(manifest().files).toEqual({ "x.md": { version: 1, sha256: sha256("one\n") } });
  });

  it("runSetup upgrades an unedited plugin file in place when its template changes", async () => {
    await okRun(zaki, reg(1, "one\n"));
    const result = await okRun(zaki, reg(2, "two\n"));
    expect({
      file: read("x.md"),
      record: manifest().files["x.md"],
      upgraded: result.upgraded,
      sibling: fs.existsSync(path.join(zaki, "x.md.zaki-new")),
    }).toEqual({ file: "two\n", record: { version: 2, sha256: sha256("two\n") }, upgraded: ["x.md"], sibling: false });
  });

  it("runSetup keeps an edited plugin file and writes the new template beside it", async () => {
    await okRun(zaki, reg(1, "one\n"));
    fs.writeFileSync(path.join(zaki, "x.md"), "mine\n");
    const result = await okRun(zaki, reg(2, "two\n"));
    expect({
      file: read("x.md"),
      sibling: read("x.md.zaki-new"),
      record: manifest().files["x.md"],
      newBeside: result.newBeside,
    }).toEqual({ file: "mine\n", sibling: "two\n", record: { version: 1, sha256: sha256("one\n") }, newBeside: ["x.md.zaki-new"] });
  });

  it("runSetup treats a file re-saved with CRLF line endings as edited", async () => {
    await okRun(zaki, reg(1, "one\n"));
    fs.writeFileSync(path.join(zaki, "x.md"), "one\r\n");
    await okRun(zaki, reg(2, "two\n"));
    expect({ file: read("x.md"), sibling: read("x.md.zaki-new") }).toEqual({ file: "one\r\n", sibling: "two\n" });
  });

  it("runSetup keeps a file at a template path that has no record and writes the template beside it", async () => {
    fs.mkdirSync(zaki, { recursive: true });
    fs.writeFileSync(path.join(zaki, "x.md"), "users own\n");
    const result = await okRun(zaki, reg(1, "one\n"));
    expect({ file: read("x.md"), sibling: read("x.md.zaki-new"), records: manifest().files, newBeside: result.newBeside }).toEqual({
      file: "users own\n",
      sibling: "one\n",
      records: {},
      newBeside: ["x.md.zaki-new"],
    });
  });

  it("runSetup writes nothing beside an edited file when the template has not changed", async () => {
    await okRun(zaki, reg(1, "one\n"));
    fs.writeFileSync(path.join(zaki, "x.md"), "mine\n");
    const result = await okRun(zaki, reg(1, "one\n"));
    expect({ changed: result.changed, sibling: fs.existsSync(path.join(zaki, "x.md.zaki-new")) }).toEqual({ changed: false, sibling: false });
  });

  it("runSetup records a file already identical to its template without rewriting it", async () => {
    fs.mkdirSync(zaki, { recursive: true });
    fs.writeFileSync(path.join(zaki, "x.md"), "one\n");
    const before = fs.statSync(path.join(zaki, "x.md")).mtimeMs;
    await okRun(zaki, reg(1, "one\n"));
    expect({
      mtime: fs.statSync(path.join(zaki, "x.md")).mtimeMs,
      record: manifest().files["x.md"],
      sibling: fs.existsSync(path.join(zaki, "x.md.zaki-new")),
    }).toEqual({ mtime: before, record: { version: 1, sha256: sha256("one\n") }, sibling: false });
  });

  it("runSetup recreates a plugin file the user deleted", async () => {
    await okRun(zaki, reg(1, "one\n"));
    fs.rmSync(path.join(zaki, "x.md"));
    const result = await okRun(zaki, reg(1, "one\n"));
    expect({ file: read("x.md"), created: result.created }).toEqual({ file: "one\n", created: ["x.md"] });
  });

  it("runSetup rewrites a stale sibling when the template changes again", async () => {
    await okRun(zaki, reg(1, "one\n"));
    fs.writeFileSync(path.join(zaki, "x.md"), "mine\n");
    await okRun(zaki, reg(2, "two\n"));
    await okRun(zaki, reg(3, "three\n"));
    expect(read("x.md.zaki-new")).toBe("three\n");
  });

  it("runSetup never deletes a file it did not write", async () => {
    fs.mkdirSync(path.join(zaki, "notes"), { recursive: true });
    fs.writeFileSync(path.join(zaki, "notes", "keep.md"), "keep\n");
    await okRun(zaki, reg(1, "one\n"));
    await okRun(zaki, reg(2, "two\n"));
    expect(read("notes/keep.md")).toBe("keep\n");
  });

  it("runSetup keeps records for paths no longer in the registry", async () => {
    await okRun(zaki, { folders: [], files: [{ path: "old.md", version: 1, content: "old\n" }] });
    await okRun(zaki, reg(1, "one\n"));
    expect(Object.keys(manifest().files).sort()).toEqual(["old.md", "x.md"]);
  });

  it("runSetup treats every file as the user's when the manifest cannot be read, and rebuilds it", async () => {
    await okRun(zaki, reg(1, "one\n"));
    fs.writeFileSync(path.join(zaki, "x.md"), "mine\n");
    fs.writeFileSync(path.join(zaki, "state", "templates.json"), "{not json");
    const result = await okRun(zaki, reg(1, "one\n"));
    expect({ file: read("x.md"), sibling: read("x.md.zaki-new"), rebuilt: result.manifestRebuilt, records: manifest().files }).toEqual({
      file: "mine\n",
      sibling: "one\n",
      rebuilt: true,
      records: {},
    });
  });

  it("runSetup treats a manifest of the wrong shape as unreadable", async () => {
    await okRun(zaki, reg(1, "one\n"));
    fs.writeFileSync(path.join(zaki, "x.md"), "mine\n");
    fs.writeFileSync(path.join(zaki, "state", "templates.json"), JSON.stringify({ schema: 1, files: { "x.md": { version: 1, sha256: 7 } } }));
    const result = await okRun(zaki, reg(1, "one\n"));
    expect({ rebuilt: result.manifestRebuilt, sibling: read("x.md.zaki-new") }).toEqual({ rebuilt: true, sibling: "one\n" });
  });
});

describe("FLD-8: setup is repeatable", () => {
  it("a second setup keeps an edited triage rules file and writes the new template beside it (TSK-7, FLD-7)", async () => {
    await okRun(zaki);
    const rules = path.join(zaki, "know-how", "triage-rules.md");
    const edited = read("know-how/triage-rules.md") + "- 2026-12-04: not mine: sentinel line\n";
    fs.writeFileSync(rules, edited);
    const next: TemplateRegistry = {
      ...TEMPLATES,
      files: TEMPLATES.files.map((f) => (f.path === "know-how/triage-rules.md" ? { ...f, version: 2, content: f.content + "sentinel v2\n" } : f)),
    };
    const result = await okRun(zaki, next);
    expect({ file: read("know-how/triage-rules.md"), sibling: read("know-how/triage-rules.md.zaki-new"), newBeside: result.newBeside }).toEqual({
      file: edited,
      sibling: next.files.find((f) => f.path === "know-how/triage-rules.md")!.content,
      newBeside: ["know-how/triage-rules.md.zaki-new"],
    });
  });

  it("runSetup writes nothing and reports nothing changed on a second run", async () => {
    await okRun(zaki);
    const before = snapshot(tmp);
    const result = await okRun(zaki);
    expect({ after: snapshot(tmp), result }).toEqual({
      after: before,
      result: { state: "ok", folder: zaki, changed: false, created: [], upgraded: [], newBeside: [], manifestRebuilt: false },
    });
  });

  it("runSetup does not rewrite a sibling that already holds the new template", async () => {
    await okRun(zaki, reg(1, "one\n"));
    fs.writeFileSync(path.join(zaki, "x.md"), "mine\n");
    await okRun(zaki, reg(2, "two\n"));
    const before = snapshot(tmp);
    const result = await okRun(zaki, reg(2, "two\n"));
    expect({ after: snapshot(tmp), changed: result.changed }).toEqual({ after: before, changed: false });
  });
});

describe("setupStatus", () => {
  it("setupStatus reports a missing folder as not set up", async () => {
    expect(await setupStatus(zaki)).toEqual({ state: "ok", folder: zaki, setUp: false, upToDate: false, pendingNew: [] });
  });

  it("setupStatus reports a set-up folder as set up and up to date", async () => {
    await okRun(zaki);
    expect(await setupStatus(zaki)).toEqual({ state: "ok", folder: zaki, setUp: true, upToDate: true, pendingNew: [] });
  });

  it("setupStatus lists new templates waiting beside edited files", async () => {
    await okRun(zaki, reg(1, "one\n"));
    fs.writeFileSync(path.join(zaki, "x.md"), "mine\n");
    await okRun(zaki, reg(2, "two\n"));
    expect(await setupStatus(zaki, reg(2, "two\n"))).toEqual({ state: "ok", folder: zaki, setUp: true, upToDate: true, pendingNew: ["x.md.zaki-new"] });
  });

  it("setupStatus reports an available upgrade as set up but not up to date", async () => {
    await okRun(zaki, reg(1, "one\n"));
    expect(await setupStatus(zaki, reg(2, "two\n"))).toEqual({ state: "ok", folder: zaki, setUp: true, upToDate: false, pendingNew: [] });
  });

  it("setupStatus reports a folder whose manifest is missing as set up but not up to date", async () => {
    await okRun(zaki);
    fs.rmSync(path.join(zaki, "state", "templates.json"));
    expect(await setupStatus(zaki)).toEqual({ state: "ok", folder: zaki, setUp: true, upToDate: false, pendingNew: [] });
  });

  it("runSetup reports a manifest-only write as a change", async () => {
    await okRun(zaki);
    fs.rmSync(path.join(zaki, "state", "templates.json"));
    const result = await okRun(zaki);
    expect({ changed: result.changed, created: result.created, manifest: fs.existsSync(path.join(zaki, "state", "templates.json")) }).toEqual({
      changed: true,
      created: [],
      manifest: true,
    });
  });

  it("runSetup sets up the real folder when the folder is given through a symlink", async () => {
    const real = path.join(tmp, "real");
    fs.mkdirSync(real);
    fs.symlinkSync(real, path.join(home, "link"), "junction");
    const result = await runSetup(path.join(home, "link"));
    expect({ result: result.state === "ok" && result.folder, claude: fs.existsSync(path.join(real, "CLAUDE.md")) }).toEqual({ result: real, claude: true });
  });

  it("setupStatus writes nothing", async () => {
    const before = snapshot(tmp);
    await setupStatus(zaki);
    expect(snapshot(tmp)).toEqual(before);
  });
});

describe("setup refuses to write through links or onto folders", () => {
  it("runSetup refuses and writes nothing when a template folder is a symlink leading outside", async () => {
    const outside = path.join(tmp, "outside");
    fs.mkdirSync(outside);
    fs.mkdirSync(zaki);
    fs.symlinkSync(outside, path.join(zaki, "wiki"), "junction");
    const before = snapshot(tmp);
    const result = await runSetup(zaki);
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });

  it("runSetup refuses and writes nothing when a template file's parent is a symlink leading outside", async () => {
    const outside = path.join(tmp, "outside");
    fs.mkdirSync(outside);
    fs.mkdirSync(zaki);
    fs.symlinkSync(outside, path.join(zaki, "sub"), "junction");
    const before = snapshot(tmp);
    const result = await runSetup(zaki, { folders: [], files: [{ path: "sub/x.md", version: 1, content: "one\n" }] });
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });

  it.skipIf(process.platform === "win32")("runSetup refuses and writes nothing when a template file is a symlink (POSIX only)", async () => {
    const target = path.join(tmp, "target.md");
    fs.writeFileSync(target, "one\n");
    fs.mkdirSync(zaki);
    fs.symlinkSync(target, path.join(zaki, "x.md"));
    const before = snapshot(tmp);
    const result = await runSetup(zaki, reg(1, "one\n"));
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });

  it.skipIf(process.platform === "win32")("runSetup refuses and writes nothing when the sibling path is a symlink (POSIX only)", async () => {
    await okRun(zaki, reg(1, "one\n"));
    fs.writeFileSync(path.join(zaki, "x.md"), "mine\n");
    fs.writeFileSync(path.join(tmp, "target.md"), "t\n");
    fs.symlinkSync(path.join(tmp, "target.md"), path.join(zaki, "x.md.zaki-new"));
    const before = snapshot(tmp);
    const result = await runSetup(zaki, reg(2, "two\n"));
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });

  it.skipIf(process.platform === "win32")("runSetup refuses and writes nothing when the manifest is a symlink (POSIX only)", async () => {
    await okRun(zaki, reg(1, "one\n"));
    const target = path.join(tmp, "elsewhere.json");
    fs.renameSync(path.join(zaki, "state", "templates.json"), target);
    fs.symlinkSync(target, path.join(zaki, "state", "templates.json"));
    const before = snapshot(tmp);
    const result = await runSetup(zaki, reg(2, "two\n"));
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });

  it("runSetup refuses and writes nothing when a template file path is a folder", async () => {
    fs.mkdirSync(path.join(zaki, "x.md"), { recursive: true });
    const before = snapshot(tmp);
    const result = await runSetup(zaki, reg(1, "one\n"));
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });

  it("runSetup refuses and writes nothing when a template folder path is a file", async () => {
    fs.mkdirSync(zaki);
    fs.writeFileSync(path.join(zaki, "notes"), "a file\n");
    const before = snapshot(tmp);
    const result = await runSetup(zaki, reg(1, "one\n"));
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });

  it("runSetup refuses and writes nothing when a file is in the way of a template file's folder", async () => {
    fs.mkdirSync(zaki);
    fs.writeFileSync(path.join(zaki, "sub"), "a file\n");
    const before = snapshot(tmp);
    const result = await runSetup(zaki, { folders: [], files: [{ path: "sub/x.md", version: 1, content: "one\n" }] });
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });

  it("runSetup refuses and writes nothing when a file is in the way of a template file's folder and the error reads as on Windows", async () => {
    fs.mkdirSync(zaki);
    fs.writeFileSync(path.join(zaki, "sub"), "a file\n");
    asOnWindows();
    const before = snapshot(tmp);
    const result = await runSetup(zaki, { folders: [], files: [{ path: "sub/x.md", version: 1, content: "one\n" }] });
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });

  it("runSetup writes nothing, not even an earlier folder, when a file is in the way and the error reads as on Windows", async () => {
    fs.mkdirSync(zaki);
    fs.writeFileSync(path.join(zaki, "sub"), "a file\n");
    asOnWindows();
    const before = snapshot(tmp);
    const result = await runSetup(zaki, { folders: ["notes"], files: [{ path: "sub/deeper/x.md", version: 1, content: "one\n" }] });
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });

  it("setupStatus refuses when a file is in the way of a template file's folder and the error reads as on Windows", async () => {
    fs.mkdirSync(zaki);
    fs.writeFileSync(path.join(zaki, "sub"), "a file\n");
    asOnWindows();
    expect((await setupStatus(zaki, { folders: [], files: [{ path: "sub/x.md", version: 1, content: "one\n" }] })).state).toBe("refused");
  });

  it("runSetup writes a missing template file under a link to a folder inside the Zaki folder", async () => {
    fs.mkdirSync(path.join(zaki, "real"), { recursive: true });
    fs.symlinkSync(path.join(zaki, "real"), path.join(zaki, "sub"), "junction");
    const result = await runSetup(zaki, { folders: [], files: [{ path: "sub/x.md", version: 1, content: "one\n" }] });
    expect({ state: result.state, written: fs.readFileSync(path.join(zaki, "real", "x.md"), "utf8") }).toEqual({ state: "ok", written: "one\n" });
  });

  it("runSetup fails and writes nothing when a missing target's parent cannot be read", async () => {
    fs.mkdirSync(zaki);
    // Only the Zaki folder's stat fails, so a check that skipped the error and looked further up would find a folder.
    const stat = fsp.stat;
    vi.spyOn(fsp, "stat").mockImplementation(((p: fs.PathLike) =>
      p === zaki ? Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" })) : stat(p)) as typeof fsp.stat);
    const before = snapshot(tmp);
    const result = await runSetup(zaki, reg(1, "one\n"));
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "failed", after: before });
  });

  it("runSetup fails and writes nothing when no parent of a missing target exists, up to the top of the drive", async () => {
    fs.mkdirSync(zaki);
    // Rejected on a later turn of the event loop, so a check that never stopped would time out instead of starving the runner.
    const missing = () => new Promise<never>((_, reject) => setImmediate(() => reject(Object.assign(new Error("missing"), { code: "ENOENT" }))));
    vi.spyOn(fsp, "stat").mockImplementation(missing as typeof fsp.stat);
    const before = snapshot(tmp);
    const result = await runSetup(zaki, reg(1, "one\n"));
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "failed", after: before });
  });

  it("asOnWindows reports a path through a file as missing, as Windows does", async () => {
    fs.writeFileSync(path.join(tmp, "file"), "x\n");
    asOnWindows();
    const through = path.join(tmp, "file", "x");
    const codes = await Promise.all([
      fsp.lstat(through).then(() => "none", (e: NodeJS.ErrnoException) => e.code),
      fsp.stat(through).then(() => "none", (e: NodeJS.ErrnoException) => e.code),
      Promise.resolve().then(() => fs.realpathSync.native(through)).then(() => "none", (e: NodeJS.ErrnoException) => e.code),
    ]);
    expect(codes).toEqual(["ENOENT", "ENOENT", "ENOENT"]);
  });

  it("runSetup refuses and writes nothing when the Zaki folder is a file", async () => {
    fs.writeFileSync(zaki, "a file\n");
    const before = snapshot(tmp);
    const result = await runSetup(zaki);
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });

  it("runSetup refuses and writes nothing when a registry path climbs out of the folder", async () => {
    const before = snapshot(tmp);
    const result = await runSetup(zaki, { folders: [], files: [{ path: "../escape.md", version: 1, content: "x\n" }] });
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });

  it("runSetup refuses and writes nothing when a registry entry claims the manifest's own path", async () => {
    const before = snapshot(tmp);
    const result = await runSetup(zaki, { folders: [], files: [{ path: "state/templates.json", version: 1, content: "{}\n" }] });
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });

  it("runSetup refuses and writes nothing when a registry folder climbs out of the folder", async () => {
    const before = snapshot(tmp);
    const result = await runSetup(zaki, { folders: ["../escape"], files: [] });
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });

  it("runSetup checks every item before writing any, so a bad last item writes nothing", async () => {
    const before = snapshot(tmp);
    const result = await runSetup(zaki, {
      folders: ["notes"],
      files: [
        { path: "a.md", version: 1, content: "a\n" },
        { path: "../escape.md", version: 1, content: "x\n" },
      ],
    });
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });
});

describe("setup writes atomically", () => {
  it("runSetup leaves no temporary file and the target untouched when a rename fails", async () => {
    await okRun(zaki, reg(1, "one\n"));
    const failing = { ...nodeIo, rename: async () => Promise.reject(Object.assign(new Error("boom"), { code: "EPERM" })) };
    const result = await runSetup(zaki, reg(2, "two\n"), failing);
    expect({ state: result.state, layout: layout(zaki), file: read("x.md") }).toEqual({
      state: "failed",
      layout: ["notes/", "state/", "state/connectors.json", "state/templates.json", "x.md"],
      file: "one\n",
    });
  });

  it("runSetup never writes over or removes a file already at its temporary file's name", async () => {
    await okRun(zaki, reg(1, "one\n"));
    const clash = path.join(zaki, "clash.md");
    fs.writeFileSync(clash, "users file\n");
    const result = await runSetup(zaki, reg(2, "two\n"), { ...nodeIo, tempName: () => clash });
    expect({ state: result.state, clash: read("clash.md"), file: read("x.md") }).toEqual({ state: "failed", clash: "users file\n", file: "one\n" });
  });
});

describe("SET-3 through the run-setup handler: an unsafe folder writes nothing", () => {
  // The file-system root is refused in folder.test.ts only: a broken guard here would write at the root.
  it("handleRunSetup refuses a relative path and writes nothing where it would resolve", async () => {
    const cwd = process.cwd();
    process.chdir(tmp);
    try {
      const before = snapshot(tmp);
      const result = await handleRunSetup({}, deps(() => "Zaki"));
      expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
    } finally {
      process.chdir(cwd);
    }
  });

  it.each([
    ["the home folder", () => home],
    ["a dot-dot path to the home folder", () => path.join(home, "sub") + path.sep + ".."],
    ["the plugin folder", () => pluginRoot],
    ["a folder inside the plugin folder", () => path.join(pluginRoot, "Zaki")],
  ])("handleRunSetup refuses %s and writes nothing", async (_, setting) => {
    const before = snapshot(tmp);
    const result = await handleRunSetup({}, deps(setting));
    expect({ state: result.state, named: result.state === "refused" && /Zaki folder/.test(result.message), after: snapshot(tmp) }).toEqual({
      state: "refused",
      named: true,
      after: before,
    });
  });

  it.skipIf(process.platform !== "darwin")("handleRunSetup refuses the home folder named through the data-volume firmlink and writes nothing (macOS only)", async () => {
    const before = snapshot(tmp);
    const result = await handleRunSetup({}, deps(() => "/System/Volumes/Data" + home));
    expect({ state: result.state, after: snapshot(tmp) }).toEqual({ state: "refused", after: before });
  });

  it("handleRunSetup sets up the folder when the setting is safe", async () => {
    const result = await handleRunSetup({}, deps(() => zaki));
    expect({ state: result.state, claude: fs.existsSync(path.join(zaki, "CLAUDE.md")) }).toEqual({ state: "ok", claude: true });
  });

  it("handleSetupStatus refuses an unsafe folder setting", async () => {
    const result = await handleSetupStatus({}, deps(() => home));
    expect(result.state).toBe("refused");
  });
});

describe("SET-4: changing the folder never moves or deletes anything", () => {
  it("handleRunSetup sets up the new folder and leaves the old one byte-identical", async () => {
    const other = path.join(home, "Other");
    let setting = zaki;
    const d = deps(() => setting);
    await handleRunSetup({}, d);
    const before = snapshot(zaki);
    setting = other;
    const result = await handleRunSetup({}, d);
    expect({ folder: result.state === "ok" ? result.folder : result.state, newSetUp: fs.existsSync(path.join(other, "CLAUDE.md")), old: snapshot(zaki) }).toEqual({
      folder: other,
      newSetUp: true,
      old: before,
    });
  });

  it("handleSetupStatus reports the folder in use after the setting changes", async () => {
    let setting = zaki;
    const d = deps(() => setting);
    const first = await handleSetupStatus({}, d);
    setting = path.join(home, "Other");
    const second = await handleSetupStatus({}, d);
    expect([first.state === "ok" && first.folder, second.state === "ok" && second.folder]).toEqual([zaki, path.join(home, "Other")]);
  });
});

describe("RPC contracts", () => {
  it.each([[{ extra: 1 }], ["text"], [null], [[]]])("handleRunSetup refuses input %j that fails its schema and writes nothing", async (input) => {
    const before = snapshot(tmp);
    await expect(handleRunSetup(input, deps(() => zaki))).rejects.toThrow();
    expect(snapshot(tmp)).toEqual(before);
  });

  it.each([[{ extra: 1 }], ["text"], [null]])("handleSetupStatus refuses input %j that fails its schema", async (input) => {
    await expect(handleSetupStatus(input, deps(() => zaki))).rejects.toThrow();
  });

  it("handleRunSetup returns results the run-setup output schema accepts", async () => {
    const results = [await handleRunSetup({}, deps(() => zaki)), await handleRunSetup({}, deps(() => home))];
    expect(results.map((r) => runSetupRpc.output.safeParse(r).success)).toEqual([true, true]);
  });

  it("handleSetupStatus returns results the status output schema accepts", async () => {
    const results = [await handleSetupStatus({}, deps(() => zaki)), await handleSetupStatus({}, deps(() => home))];
    expect(results.map((r) => setupStatusRpc.output.safeParse(r).success)).toEqual([true, true]);
  });

  it("setup RPC contracts have the method names the screen calls", () => {
    expect([setupStatusRpc.name, runSetupRpc.name]).toEqual(["setup.status", "setup.run"]);
  });
});

describe("the real registry", () => {
  it("TEMPLATES is the registry runSetup uses by default", async () => {
    await okRun(zaki);
    expect(TEMPLATES.files.map((f) => read(f.path) === f.content)).toEqual(TEMPLATES.files.map(() => true));
  });
});

describe("setup reads its folder through the settings", () => {
  it("handleRunSetup refuses with the reason and writes nothing when the plugin's own folder is unknown", async () => {
    const before = snapshot(tmp);
    const result = await handleRunSetup({}, { ...deps(() => zaki), pluginRoot: notFound });
    expect({ result, after: snapshot(tmp) }).toEqual({
      result: {
        state: "refused",
        message: `Setup could not find the plugin's own folder, so it cannot check that the Zaki folder setting is safe. ${NOT_FOUND_REASON} Nothing was written.`,
      },
      after: before,
    });
  });

  it("handleSetupStatus refuses with the reason when the plugin's own folder is unknown", async () => {
    const result = await handleSetupStatus({}, { ...deps(() => zaki), pluginRoot: notFound });
    expect([result.state, result.state === "refused" && result.message.includes(NOT_FOUND_REASON)]).toEqual(["refused", true]);
  });

  it("handleSetupStatus asks for the plugin's own folder afresh on every call", async () => {
    let calls = 0;
    const counting = (): InstallFolder => {
      calls += 1;
      return { ok: true, root: pluginRoot };
    };
    const d = { ...deps(() => zaki), pluginRoot: counting };
    await handleSetupStatus({}, d);
    await handleSetupStatus({}, d);
    expect(calls).toBe(2);
  });

  it("handleRunSetup refuses with the settings' own message and writes nothing when the settings cannot be read", async () => {
    const cwd = process.cwd();
    process.chdir(tmp);
    try {
      const before = snapshot(tmp);
      const result = await handleRunSetup({}, { ...deps(() => zaki), readFolderSetting: async () => ({ ok: false, message: "settings broken" }) });
      expect({ result, after: snapshot(tmp) }).toEqual({ result: { state: "refused", message: "settings broken" }, after: before });
    } finally {
      process.chdir(cwd);
    }
  });

  it("createSetupDeps reads the folder setting from Paseo afresh on every call", async () => {
    const server = createFakeServer();
    const d = createSetupDeps(registerZakiSettings(server), notFound, home);
    server.setSettingsValues("zaki", { folder: zaki });
    const first = await d.readFolderSetting();
    server.setSettingsValues("zaki", { folder: path.join(home, "Other") });
    const second = await d.readFolderSetting();
    expect([first, second]).toEqual([
      { ok: true, folder: zaki },
      { ok: true, folder: path.join(home, "Other") },
    ]);
  });

  it("createSetupDeps passes on the settings refusal when Paseo reports the settings invalid", async () => {
    const server = createFakeServer();
    const d = createSetupDeps(registerZakiSettings(server), notFound, home);
    server.setSettingsInvalid("zaki", "folder: bad");
    const read = await d.readFolderSetting();
    expect(read.ok === false && read.message.startsWith("The Zaki settings are invalid (folder: bad)")).toBe(true);
  });

  it("createSetupDeps keeps the plugin folder and home it was given", () => {
    const d = createSetupDeps(registerZakiSettings(createFakeServer()), notFound, home);
    expect([d.pluginRoot === notFound, d.home]).toEqual([true, home]);
  });
});

describe("FLD-9 through FLD-7: a folder holding the version 1 permission file", () => {
  // The real registry with the settings entry as BT-1 shipped it: a folder set up before T-0054.
  const V1_REGISTRY: TemplateRegistry = {
    ...TEMPLATES,
    files: TEMPLATES.files.map((f) => (f.path === CLAUDE_SETTINGS_PATH ? { path: f.path, version: 1, content: CLAUDE_SETTINGS_V1_CONTENT } : f)),
  };
  const current = TEMPLATES.files.find((f) => f.path === CLAUDE_SETTINGS_PATH)!;

  it("runSetup upgrades an unedited version 1 file in place, and a gather is then allowed", async () => {
    await okRun(zaki, V1_REGISTRY);
    const before = read(CLAUDE_SETTINGS_PATH);
    const result = await okRun(zaki);
    expect({
      before: before === CLAUDE_SETTINGS_V1_CONTENT,
      file: read(CLAUDE_SETTINGS_PATH) === current.content,
      record: manifest().files[CLAUDE_SETTINGS_PATH],
      upgraded: result.upgraded,
      sibling: fs.existsSync(path.join(zaki, ".claude", "settings.json.zaki-new")),
      gather: await checkGatherGuardrails(zaki),
    }).toEqual({
      before: true,
      file: true,
      record: { version: current.version, sha256: sha256(current.content) },
      upgraded: [CLAUDE_SETTINGS_PATH],
      sibling: false,
      gather: null,
    });
  });

  it("runSetup keeps an edited version 1 file, writes the new version beside it, and gathers stay refused naming the file", async () => {
    await okRun(zaki, V1_REGISTRY);
    const edited = CLAUDE_SETTINGS_V1_CONTENT + " ";
    fs.writeFileSync(path.join(zaki, ".claude", "settings.json"), edited);
    const result = await okRun(zaki);
    const gather = await checkGatherGuardrails(zaki);
    expect({
      file: read(CLAUDE_SETTINGS_PATH) === edited,
      sibling: fs.existsSync(path.join(zaki, ".claude", "settings.json.zaki-new")) && read(CLAUDE_SETTINGS_PATH + ".zaki-new") === current.content,
      newBeside: result.newBeside,
    }).toEqual({ file: true, sibling: true, newBeside: [CLAUDE_SETTINGS_PATH + ".zaki-new"] });
    expect(gather).toContain(CLAUDE_SETTINGS_PATH + " in the Zaki folder is not the file Zaki wrote");
  });
});

describe("FLD-9 through FLD-7: a folder holding the version 2 permission file (T-0066)", () => {
  // The real registry with the settings entry as T-0054 shipped it: a folder set up before T-0066.
  const V2_REGISTRY: TemplateRegistry = {
    ...TEMPLATES,
    files: TEMPLATES.files.map((f) => (f.path === CLAUDE_SETTINGS_PATH ? { path: f.path, version: 2, content: CLAUDE_SETTINGS_V2_CONTENT } : f)),
  };
  const current = TEMPLATES.files.find((f) => f.path === CLAUDE_SETTINGS_PATH)!;

  it("runSetup upgrades an unedited version 2 file in place, and a gather is then allowed", async () => {
    await okRun(zaki, V2_REGISTRY);
    const before = read(CLAUDE_SETTINGS_PATH);
    const result = await okRun(zaki);
    expect({
      before: before === CLAUDE_SETTINGS_V2_CONTENT,
      file: read(CLAUDE_SETTINGS_PATH) === current.content,
      record: manifest().files[CLAUDE_SETTINGS_PATH],
      upgraded: result.upgraded,
      sibling: fs.existsSync(path.join(zaki, ".claude", "settings.json.zaki-new")),
      gather: await checkGatherGuardrails(zaki),
    }).toEqual({
      before: true,
      file: true,
      record: { version: 7, sha256: sha256(current.content) },
      upgraded: [CLAUDE_SETTINGS_PATH],
      sibling: false,
      gather: null,
    });
  });

  it("runSetup keeps an edited version 2 file, writes the new version beside it, and gathers stay refused naming the file", async () => {
    await okRun(zaki, V2_REGISTRY);
    const edited = CLAUDE_SETTINGS_V2_CONTENT + " ";
    fs.writeFileSync(path.join(zaki, ".claude", "settings.json"), edited);
    const result = await okRun(zaki);
    const gather = await checkGatherGuardrails(zaki);
    expect({
      file: read(CLAUDE_SETTINGS_PATH) === edited,
      sibling: fs.existsSync(path.join(zaki, ".claude", "settings.json.zaki-new")) && read(CLAUDE_SETTINGS_PATH + ".zaki-new") === current.content,
      newBeside: result.newBeside,
    }).toEqual({ file: true, sibling: true, newBeside: [CLAUDE_SETTINGS_PATH + ".zaki-new"] });
    expect(gather).toContain(CLAUDE_SETTINGS_PATH + " in the Zaki folder is not the file Zaki wrote");
  });
});

describe("FLD-9 through FLD-7: a folder holding the version 3 permission file (BT-5f/T-0190)", () => {
  // The real registry with the settings entry as T-0066 shipped it: a folder set up before T-0190.
  const V3_REGISTRY: TemplateRegistry = {
    ...TEMPLATES,
    files: TEMPLATES.files.map((f) => (f.path === CLAUDE_SETTINGS_PATH ? { path: f.path, version: 3, content: CLAUDE_SETTINGS_V3_CONTENT } : f)),
  };
  const current = TEMPLATES.files.find((f) => f.path === CLAUDE_SETTINGS_PATH)!;

  it("runSetup upgrades an unedited version 3 file in place, and a gather is then allowed", async () => {
    await okRun(zaki, V3_REGISTRY);
    const before = read(CLAUDE_SETTINGS_PATH);
    const result = await okRun(zaki);
    expect({
      before: before === CLAUDE_SETTINGS_V3_CONTENT,
      file: read(CLAUDE_SETTINGS_PATH) === current.content,
      record: manifest().files[CLAUDE_SETTINGS_PATH],
      upgraded: result.upgraded,
      sibling: fs.existsSync(path.join(zaki, ".claude", "settings.json.zaki-new")),
      gather: await checkGatherGuardrails(zaki),
    }).toEqual({
      before: true,
      file: true,
      record: { version: 7, sha256: sha256(current.content) },
      upgraded: [CLAUDE_SETTINGS_PATH],
      sibling: false,
      gather: null,
    });
  });

  it("runSetup keeps an edited version 3 file, writes the new version beside it, and gathers stay refused naming the file", async () => {
    await okRun(zaki, V3_REGISTRY);
    const edited = CLAUDE_SETTINGS_V3_CONTENT + " ";
    fs.writeFileSync(path.join(zaki, ".claude", "settings.json"), edited);
    const result = await okRun(zaki);
    const gather = await checkGatherGuardrails(zaki);
    expect({
      file: read(CLAUDE_SETTINGS_PATH) === edited,
      sibling: fs.existsSync(path.join(zaki, ".claude", "settings.json.zaki-new")) && read(CLAUDE_SETTINGS_PATH + ".zaki-new") === current.content,
      newBeside: result.newBeside,
    }).toEqual({ file: true, sibling: true, newBeside: [CLAUDE_SETTINGS_PATH + ".zaki-new"] });
    expect(gather).toContain(CLAUDE_SETTINGS_PATH + " in the Zaki folder is not the file Zaki wrote");
  });
});

describe("FLD-9 through FLD-7: a folder holding the version 4 permission file (BT-5g/T-0203)", () => {
  // The real registry with the settings entry as T-0190 shipped it: a folder set up before T-0203.
  const V4_REGISTRY: TemplateRegistry = {
    ...TEMPLATES,
    files: TEMPLATES.files.map((f) => (f.path === CLAUDE_SETTINGS_PATH ? { path: f.path, version: 4, content: CLAUDE_SETTINGS_V4_CONTENT } : f)),
  };
  const current = TEMPLATES.files.find((f) => f.path === CLAUDE_SETTINGS_PATH)!;

  it("a folder holding the unedited version 4 file refuses gathers until setup runs, which upgrades it in place to version 7", async () => {
    await okRun(zaki, V4_REGISTRY);
    const before = read(CLAUDE_SETTINGS_PATH);
    const refusedBefore = await checkGatherGuardrails(zaki);
    const result = await okRun(zaki);
    expect({
      before: before === CLAUDE_SETTINGS_V4_CONTENT,
      refusedBefore: refusedBefore?.includes(CLAUDE_SETTINGS_PATH + " in the Zaki folder is not the file Zaki wrote") ?? false,
      file: read(CLAUDE_SETTINGS_PATH) === current.content,
      record: manifest().files[CLAUDE_SETTINGS_PATH],
      upgraded: result.upgraded,
      sibling: fs.existsSync(path.join(zaki, ".claude", "settings.json.zaki-new")),
      gather: await checkGatherGuardrails(zaki),
    }).toEqual({
      before: true,
      refusedBefore: true,
      file: true,
      record: { version: 7, sha256: sha256(current.content) },
      upgraded: [CLAUDE_SETTINGS_PATH],
      sibling: false,
      gather: null,
    });
  });

  it("runSetup keeps an edited version 4 file, writes the new version beside it, and gathers stay refused naming the file", async () => {
    await okRun(zaki, V4_REGISTRY);
    const edited = CLAUDE_SETTINGS_V4_CONTENT + " ";
    fs.writeFileSync(path.join(zaki, ".claude", "settings.json"), edited);
    const result = await okRun(zaki);
    const gather = await checkGatherGuardrails(zaki);
    expect({
      file: read(CLAUDE_SETTINGS_PATH) === edited,
      sibling: fs.existsSync(path.join(zaki, ".claude", "settings.json.zaki-new")) && read(CLAUDE_SETTINGS_PATH + ".zaki-new") === current.content,
      newBeside: result.newBeside,
    }).toEqual({ file: true, sibling: true, newBeside: [CLAUDE_SETTINGS_PATH + ".zaki-new"] });
    expect(gather).toContain(CLAUDE_SETTINGS_PATH + " in the Zaki folder is not the file Zaki wrote");
  });
});

describe("FLD-9 through FLD-7: a folder holding the version 5 permission file (BT-5h/T-0222)", () => {
  // The real registry with the settings entry as T-0203 shipped it: a folder set up before T-0222.
  const V5_REGISTRY: TemplateRegistry = {
    ...TEMPLATES,
    files: TEMPLATES.files.map((f) => (f.path === CLAUDE_SETTINGS_PATH ? { path: f.path, version: 5, content: CLAUDE_SETTINGS_V5_CONTENT } : f)),
  };
  const current = TEMPLATES.files.find((f) => f.path === CLAUDE_SETTINGS_PATH)!;

  it("a folder holding the unedited version 5 file refuses gathers until setup runs, which upgrades it in place to version 7", async () => {
    await okRun(zaki, V5_REGISTRY);
    const before = read(CLAUDE_SETTINGS_PATH);
    const refusedBefore = await checkGatherGuardrails(zaki);
    const result = await okRun(zaki);
    expect({
      before: before === CLAUDE_SETTINGS_V5_CONTENT,
      refusedBefore: refusedBefore?.includes(CLAUDE_SETTINGS_PATH + " in the Zaki folder is not the file Zaki wrote") ?? false,
      file: read(CLAUDE_SETTINGS_PATH) === current.content,
      record: manifest().files[CLAUDE_SETTINGS_PATH],
      upgraded: result.upgraded,
      sibling: fs.existsSync(path.join(zaki, ".claude", "settings.json.zaki-new")),
      gather: await checkGatherGuardrails(zaki),
    }).toEqual({
      before: true,
      refusedBefore: true,
      file: true,
      record: { version: 7, sha256: sha256(current.content) },
      upgraded: [CLAUDE_SETTINGS_PATH],
      sibling: false,
      gather: null,
    });
  });

  it("runSetup keeps an edited version 5 file, writes the new version beside it, and gathers stay refused naming the file", async () => {
    await okRun(zaki, V5_REGISTRY);
    const edited = CLAUDE_SETTINGS_V5_CONTENT + " ";
    fs.writeFileSync(path.join(zaki, ".claude", "settings.json"), edited);
    const result = await okRun(zaki);
    const gather = await checkGatherGuardrails(zaki);
    expect({
      file: read(CLAUDE_SETTINGS_PATH) === edited,
      sibling: fs.existsSync(path.join(zaki, ".claude", "settings.json.zaki-new")) && read(CLAUDE_SETTINGS_PATH + ".zaki-new") === current.content,
      newBeside: result.newBeside,
    }).toEqual({ file: true, sibling: true, newBeside: [CLAUDE_SETTINGS_PATH + ".zaki-new"] });
    expect(gather).toContain(CLAUDE_SETTINGS_PATH + " in the Zaki folder is not the file Zaki wrote");
  });
});

describe("FLD-9 through FLD-7: a folder holding the version 6 permission file (BT-5i/T-0273)", () => {
  // The real registry with the settings entry as T-0222 shipped it: a folder set up before T-0273.
  const V6_REGISTRY: TemplateRegistry = {
    ...TEMPLATES,
    files: TEMPLATES.files.map((f) => (f.path === CLAUDE_SETTINGS_PATH ? { path: f.path, version: 6, content: CLAUDE_SETTINGS_V6_CONTENT } : f)),
  };
  const current = TEMPLATES.files.find((f) => f.path === CLAUDE_SETTINGS_PATH)!;

  it("a folder holding the unedited version 6 file refuses gathers until setup runs, which upgrades it in place to version 7", async () => {
    await okRun(zaki, V6_REGISTRY);
    const before = read(CLAUDE_SETTINGS_PATH);
    const refusedBefore = await checkGatherGuardrails(zaki);
    const result = await okRun(zaki);
    expect({
      before: before === CLAUDE_SETTINGS_V6_CONTENT,
      refusedBefore: refusedBefore?.includes(CLAUDE_SETTINGS_PATH + " in the Zaki folder is not the file Zaki wrote") ?? false,
      file: read(CLAUDE_SETTINGS_PATH) === current.content,
      record: manifest().files[CLAUDE_SETTINGS_PATH],
      upgraded: result.upgraded,
      sibling: fs.existsSync(path.join(zaki, ".claude", "settings.json.zaki-new")),
      gather: await checkGatherGuardrails(zaki),
    }).toEqual({
      before: true,
      refusedBefore: true,
      file: true,
      record: { version: 7, sha256: sha256(current.content) },
      upgraded: [CLAUDE_SETTINGS_PATH],
      sibling: false,
      gather: null,
    });
  });

  it("runSetup keeps an edited version 6 file, writes the new version beside it, and gathers stay refused naming the file", async () => {
    await okRun(zaki, V6_REGISTRY);
    const edited = CLAUDE_SETTINGS_V6_CONTENT + " ";
    fs.writeFileSync(path.join(zaki, ".claude", "settings.json"), edited);
    const result = await okRun(zaki);
    const gather = await checkGatherGuardrails(zaki);
    expect({
      file: read(CLAUDE_SETTINGS_PATH) === edited,
      sibling: fs.existsSync(path.join(zaki, ".claude", "settings.json.zaki-new")) && read(CLAUDE_SETTINGS_PATH + ".zaki-new") === current.content,
      newBeside: result.newBeside,
    }).toEqual({ file: true, sibling: true, newBeside: [CLAUDE_SETTINGS_PATH + ".zaki-new"] });
    expect(gather).toContain(CLAUDE_SETTINGS_PATH + " in the Zaki folder is not the file Zaki wrote");
  });
});

// LRN-5 (BT-5h/T-0222): setup makes know-how/skills/ as a folder; a file at that name is refused like task-types/.
describe("LRN-5: setup makes the skill versions' folder", () => {
  // The real registry as a folder set up before T-0222 had it: no skills folder.
  const BEFORE_REGISTRY: TemplateRegistry = { ...TEMPLATES, folders: TEMPLATES.folders.filter((f) => f !== "know-how/skills") };

  it("a folder set up before gets know-how/skills/ from the next setup, and a skill version can then be written", async () => {
    await okRun(zaki, BEFORE_REGISTRY);
    const before = fs.existsSync(path.join(zaki, "know-how", "skills"));
    await okRun(zaki);
    // Read before the write, which would make the folder itself.
    const made = fs.existsSync(path.join(zaki, "know-how", "skills")) && fs.lstatSync(path.join(zaki, "know-how", "skills")).isDirectory();
    const written = await writeSkillVersion(zaki, "board-pack", 1, [{ name: "SKILL.md", text: "x\n" }]);
    expect([before, made, written]).toEqual([false, true, { ok: true, version: 1 }]);
  });

  it("a file planted at know-how/skills before setup makes setup refuse naming it, and nothing is written or removed", async () => {
    await okRun(zaki, BEFORE_REGISTRY);
    fs.writeFileSync(path.join(zaki, "know-how", "skills"), "planted\n");
    const before = snapshot(tmp);
    const result = await runSetup(zaki);
    expect([result.state, result.state === "refused" && result.message, snapshot(tmp)]).toEqual([
      "refused",
      "Setup refused: know-how/skills is not a folder. Nothing was written.",
      before,
    ]);
  });
});

// TTY-1 (BT-5g/T-0203, red-team rt1 SHOULD-2): setup makes know-how/task-types/ as a folder. A file a session left
// at that name is refused like any file at a folder path: setup changes nothing and names it, never removes it.
describe("TTY-1: setup makes the task type pages' folder", () => {
  // The real registry as a folder set up before T-0203 had it: no task-types folder.
  const BEFORE_REGISTRY: TemplateRegistry = { ...TEMPLATES, folders: TEMPLATES.folders.filter((f) => f !== "know-how/task-types") };

  it("a folder set up before gets know-how/task-types/ from the next setup, and a task type page can then be created", async () => {
    await okRun(zaki, BEFORE_REGISTRY);
    const before = fs.existsSync(path.join(zaki, "know-how", "task-types"));
    await okRun(zaki);
    // Read before createPage, which would make the folder itself.
    const made = fs.existsSync(path.join(zaki, "know-how", "task-types")) && fs.lstatSync(path.join(zaki, "know-how", "task-types")).isDirectory();
    const created = await createPage(zaki, { name: "Board pack", partOf: null, episodes: [] });
    expect([before, made, created.ok && created.slug]).toEqual([false, true, "board-pack"]);
  });

  it("a file planted at know-how/task-types before setup makes setup refuse naming it, and nothing is written or removed", async () => {
    await okRun(zaki, BEFORE_REGISTRY);
    fs.writeFileSync(path.join(zaki, "know-how", "task-types"), "planted\n");
    const before = snapshot(tmp);
    const result = await runSetup(zaki);
    expect([result.state, result.state === "refused" && result.message, snapshot(tmp)]).toEqual([
      "refused",
      "Setup refused: know-how/task-types is not a folder. Nothing was written.",
      before,
    ]);
  });
});

// STY-1, FLD-2 (BT-5h/T-0224): setup makes know-how/style/people/. A file at know-how/style makes setup refuse,
// naming it, and nothing is written or removed.
describe("STY-1: setup makes the style folder and its people folder", () => {
  const BEFORE_REGISTRY: TemplateRegistry = { ...TEMPLATES, folders: TEMPLATES.folders.filter((f) => !f.startsWith("know-how/style")) };

  it("a folder set up before gets know-how/style/people/ from the next setup, and a people file can then be written", async () => {
    await okRun(zaki, BEFORE_REGISTRY);
    const before = fs.existsSync(path.join(zaki, "know-how", "style"));
    await okRun(zaki);
    const made = fs.lstatSync(path.join(zaki, "know-how", "style", "people")).isDirectory();
    fs.mkdirSync(path.join(zaki, "wiki", "person"), { recursive: true });
    fs.writeFileSync(path.join(zaki, "wiki", "person", "ana-lima.md"), "---\ntype: person\ntitle: Ana\n---\n");
    const written = await writePeopleFile(zaki, "ana-lima", "- Writes to her in Portuguese. [e-0123456789ab]");
    expect([before, made, written.ok]).toEqual([false, true, true]);
  });

  it("a file planted at know-how/style before setup makes setup refuse naming it, and nothing is written or removed", async () => {
    await okRun(zaki, BEFORE_REGISTRY);
    fs.writeFileSync(path.join(zaki, "know-how", "style"), "planted\n");
    const before = snapshot(tmp);
    const result = await runSetup(zaki);
    expect([result.state, result.state === "refused" && result.message, snapshot(tmp)]).toEqual([
      "refused",
      "Setup refused: know-how/style is not a folder. Nothing was written.",
      before,
    ]);
  });
});

// BT-5/T-0111: ONB-3, FLD-2, FLD-7. At every setup the ontology page and the custom type folders follow
// the ontology file, read through the one reader; a hand edit of the page gets ontology.md.zaki-new.
describe("ONB-3: setup writes the ontology page and the custom type folders from the ontology file", () => {
  const DEAL = { id: "deal", heading: "Deals", description: "A sale he is working on" };
  const DEAL_ROW = "- `Deals` (`deal`): `A sale he is working on`. Pages live in `wiki/deal/`.";
  const writeTypes = (types: unknown[]) => fs.writeFileSync(path.join(zaki, "state", "ontology.json"), JSON.stringify({ schema: 1, types }));
  const readOr = (rel: string) => (fs.existsSync(path.join(zaki, rel)) ? read(rel) : "<missing>");
  const pageLines = () => read("ontology.md").split("\n");
  const v1Registry = (): TemplateRegistry => ({
    ...TEMPLATES,
    files: TEMPLATES.files.map((f) => (f.path === "ontology.md" ? { path: f.path, version: 1, content: f.content.replace(" v2 -->", " v1 -->") } : f)),
  });

  it("setup with a valid ontology file makes wiki/deal/ and lists deal in ontology.md", async () => {
    await okRun(zaki);
    writeTypes([DEAL]);
    const result = await okRun(zaki);
    expect([fs.existsSync(path.join(zaki, "wiki", "deal")) && fs.lstatSync(path.join(zaki, "wiki", "deal")).isDirectory(), result.upgraded, pageLines()[0], pageLines().slice(-2)]).toEqual([
      true,
      ["ontology.md"],
      "<!-- zaki-template: ontology.md v2 -->",
      [DEAL_ROW, ""],
    ]);
  });

  it("setup run twice with a custom type writes nothing the second time (FLD-8)", async () => {
    await okRun(zaki);
    writeTypes([DEAL]);
    await okRun(zaki);
    const before = snapshot(tmp);
    const second = await okRun(zaki);
    expect([second, snapshot(tmp)]).toEqual([
      { state: "ok", folder: zaki, changed: false, created: [], upgraded: [], newBeside: [], manifestRebuilt: false },
      before,
    ]);
  });

  it("setup replaces a version 1 ontology.md it wrote and recorded", async () => {
    await okRun(zaki, v1Registry());
    const v1First = pageLines()[0];
    const result = await okRun(zaki);
    expect([v1First, result.upgraded, read("ontology.md")]).toEqual([
      "<!-- zaki-template: ontology.md v1 -->",
      ["ontology.md"],
      TEMPLATES.files.find((f) => f.path === "ontology.md")?.content,
    ]);
  });

  it("setup keeps a hand-edited ontology.md when the types change, writes ontology.md.zaki-new and lists it", async () => {
    await okRun(zaki);
    fs.writeFileSync(path.join(zaki, "ontology.md"), "# Mine\n");
    writeTypes([DEAL]);
    const result = await okRun(zaki);
    expect([result.newBeside, read("ontology.md"), readOr("ontology.md.zaki-new").split("\n").slice(-2), await setupStatus(zaki)]).toEqual([
      ["ontology.md.zaki-new"],
      "# Mine\n",
      [DEAL_ROW, ""],
      { state: "ok", folder: zaki, setUp: true, upToDate: true, pendingNew: ["ontology.md.zaki-new"] },
    ]);
  });

  it("setup refuses and writes nothing when a file is at a custom type's folder, naming it", async () => {
    await okRun(zaki);
    writeTypes([DEAL]);
    fs.writeFileSync(path.join(zaki, "wiki", "deal"), "a file\n");
    const before = snapshot(tmp);
    const result = await runSetup(zaki);
    expect([result.state, result.state === "refused" && result.message.includes("wiki/deal"), snapshot(tmp)]).toEqual(["refused", true, before]);
  });

  it("setup lists the default types only when the ontology file cannot be used (ONB-2)", async () => {
    await okRun(zaki);
    writeTypes([DEAL]);
    await okRun(zaki);
    fs.writeFileSync(path.join(zaki, "state", "ontology.json"), "{ broken");
    await okRun(zaki);
    expect(read("ontology.md")).toBe(TEMPLATES.files.find((f) => f.path === "ontology.md")?.content);
  });
});

// BT-5d/T-0177 (SRC-5 note, UI-26): a folder Set up creates starts with nothing switched on; a folder it set
// up before (its record state/templates.json exists) keeps SRC-5's seed. Synthetic folders only.
describe("SRC-5, UI-26: a folder Set up creates starts with no tool switched on", () => {
  const T0177_NOW = new Date("2026-12-07T10:00:00.000Z");
  const AT = T0177_NOW.toISOString();
  const NOTION = "claude_ai_Notion";
  const NOTHING_ON = {
    schema: 1,
    switchedOn: [],
    rulings: [
      { tool: "mcp__claude_ai_Notion__notion-search", answer: "allow", at: AT },
      { tool: "mcp__claude_ai_Notion__notion-fetch", answer: "allow", at: AT },
    ],
  };
  const storeDeps = { fs: nodeStoreFs, now: () => T0177_NOW };
  const connectorsFile = () => path.join(zaki, "state", "connectors.json");
  const setUpNow = (io = nodeIo) => runSetup(zaki, TEMPLATES, io, () => T0177_NOW);
  const bytes = (file: string) => (fs.existsSync(file) ? sha256(fs.readFileSync(file)) : "<missing>");
  const connectorsJson = () => (fs.existsSync(connectorsFile()) ? JSON.parse(read("state/connectors.json")) : "<missing>");

  it("runSetup on an empty folder writes the connectors file with nothing switched on and Notion's two read tools allowed", async () => {
    const result = await setUpNow();
    expect([result.state, connectorsJson()]).toEqual(["ok", NOTHING_ON]);
  });

  it("after Set up on an empty folder, first run answers step 2 and the scheduler has no tool to read, though the settings hold notion", async () => {
    await setUpNow();
    const step = await createFirstRunHandler({ setupStatus: () => setupStatus(zaki, TEMPLATES), fs: nodeStoreFs, onboardingRunning: async () => false, now: () => T0177_NOW })({});
    const scheduled = await readScheduledConnectors(zaki, ["notion"], storeDeps);
    expect([step, scheduled]).toEqual([{ ok: true, step: "tools" }, { ok: true, sources: [], waiting: [] }]);
  });

  it("runSetup on a folder it set up before, with no connectors file, writes none, and the first read seeds Notion on (SRC-5)", async () => {
    await setUpNow();
    fs.rmSync(connectorsFile(), { force: true });
    const again = await setUpNow();
    const fileAfterSetup = bytes(connectorsFile());
    const view = await loadConnectors(zaki, ["notion"], storeDeps);
    expect([again.state, fileAfterSetup, view.switchedOn]).toEqual(["ok", "<missing>", [NOTION]]);
  });

  it("runSetup on an empty folder never rewrites a connectors file already there", async () => {
    fs.mkdirSync(path.join(zaki, "state"), { recursive: true });
    const theirs = { schema: 1, switchedOn: [NOTION], rulings: [{ tool: "mcp__claude_ai_Notion__notion-get-users", answer: "never", at: "2026-12-01T00:00:00.000Z" }] };
    fs.writeFileSync(connectorsFile(), JSON.stringify(theirs));
    const before = bytes(connectorsFile());
    const result = await setUpNow();
    expect([result.state, bytes(connectorsFile())]).toEqual(["ok", before]);
  });

  it("runSetup on an empty folder never rewrites a connectors file the reader cannot use", async () => {
    fs.mkdirSync(path.join(zaki, "state"), { recursive: true });
    fs.writeFileSync(connectorsFile(), "{ broken");
    const result = await setUpNow();
    expect([result.state, read("state/connectors.json")]).toEqual(["ok", "{ broken"]);
  });

  it("runSetup fails and writes no template file and no setup record when the connectors file cannot be written", async () => {
    const failing = {
      ...nodeIo,
      connectors: {
        now: () => T0177_NOW,
        fs: {
          ...nodeStoreFs,
          writeFile: async () => {
            throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
          },
        },
      },
    };
    const result = await setUpNow(failing);
    const exists = (rel: string) => fs.existsSync(path.join(zaki, ...rel.split("/")));
    expect([result.state, exists("state/templates.json"), exists(".claude/settings.json"), exists("CLAUDE.md")]).toEqual(["failed", false, false, false]);
  });
});
