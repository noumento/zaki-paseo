// Sets up the Zaki folder from the template registry (FLD-1..3, FLD-6..8, SET-3, SET-4).
// Planning reads only; every target is checked before the first write, so an
// unsafe item means nothing is written at all. Setup never deletes a file.
import { createHash, randomBytes } from "node:crypto";
import type { Stats } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { RpcOutput } from "@getpaseo/plugin";
import { z } from "zod";
import { CONNECTORS_FILE } from "../shared/connectors";
import { runSetupRpc, setupStatusRpc } from "../shared/setup";
import { type ConnectorsStoreDeps, nodeConnectorsDeps, writeNewFolderConnectors } from "./connectors/store";
import { isInside, resolveExisting, resolveZakiFolder } from "./folder";
import type { InstallFolder } from "./install-folder";
import { readZakiSettings, type ZakiSettingsHandle } from "./settings";
import { readOntology } from "./ontology/read";
import { assertTemplatePath, MANIFEST_PATH, NEW_SUFFIX, ONTOLOGY_PAGE_PATH, ontologyTemplate, TEMPLATES, type TemplateRegistry } from "./templates/registry";

export type RunResult = RpcOutput<typeof runSetupRpc>;
export type StatusResult = RpcOutput<typeof setupStatusRpc>;

/** The file operations tests replace to fault a write. */
export interface SetupIo {
  rename: (from: string, to: string) => Promise<void>;
  /** A fresh name for the temporary file written beside `target`. */
  tempName: (target: string) => string;
  /** The connectors store a new folder's connectors file is written through (BT-5d/T-0177); the real one when unset. */
  connectors?: ConnectorsStoreDeps;
}

export const nodeIo: SetupIo = {
  rename: (a, b) => fsp.rename(a, b),
  tempName: (target) => path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(6).toString("hex")}.zaki-tmp`),
};

export type FolderSettingRead = { ok: true; folder: string } | { ok: false; message: string };

export interface SetupDeps {
  /** Called on every request, so a changed setting applies at once (SET-2). */
  readFolderSetting: () => Promise<FolderSettingRead>;
  home: string;
  /** The plugin's install folder, read on every request (T-0037), or why it could not be found. */
  pluginRoot: () => InstallFolder;
  registry?: TemplateRegistry;
  io?: SetupIo;
}

/** Setup's dependencies in the running plugin: the folder setting read fresh from Paseo on every call. */
export function createSetupDeps(settings: ZakiSettingsHandle, pluginRoot: () => InstallFolder, home: string): SetupDeps {
  return {
    readFolderSetting: async () => {
      const read = await readZakiSettings(settings);
      return read.ok ? { ok: true, folder: read.settings.folder } : read;
    },
    home,
    pluginRoot,
  };
}

const NO_PLUGIN_ROOT = "Setup could not find the plugin's own folder, so it cannot check that the Zaki folder setting is safe.";

async function checkedFolder(deps: SetupDeps): Promise<{ ok: true; folder: string } | { ok: false; message: string }> {
  const setting = await deps.readFolderSetting();
  if (!setting.ok) return setting;
  const root = deps.pluginRoot();
  if (!root.ok) return { ok: false, message: `${NO_PLUGIN_ROOT} ${root.reason} Nothing was written.` };
  return resolveZakiFolder(setting.folder, { home: deps.home, pluginRoot: root.root });
}

const record = z.object({ version: z.number().int().nonnegative(), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
const manifestSchema = z.object({ schema: z.literal(1), files: z.record(z.string(), record) }).strict();
type FileRecord = z.infer<typeof record>;

class Refusal extends Error {}

type Action =
  | { kind: "mkdir"; rel: string }
  | { kind: "write"; rel: string; bytes: Buffer; report: "created" | "upgraded" | "newBeside" };

interface Plan {
  folder: string;
  actions: Action[];
  manifestText: string | null;
  rebuilt: boolean;
  pendingNew: string[];
  /** No setup record yet: a folder Set up has not set up before (BT-5d/T-0177). */
  newFolder: boolean;
}

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

function abs(folder: string, rel: string): string {
  return rel === "" ? folder : path.join(folder, ...rel.split("/"));
}

async function lstatOrNull(p: string): Promise<Stats | null> {
  try {
    return await fsp.lstat(p);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * True when the nearest parent of a missing `target` that exists is a folder.
 * Windows reports a path through a file as missing (ENOENT) where POSIX says
 * ENOTDIR, so a missing target is only missing when this holds. Any other
 * error from stat is raised: ENOTDIR becomes the caller's refusal, the rest
 * make setup fail with nothing written.
 */
async function nearestParentIsFolder(target: string): Promise<boolean> {
  for (let p = path.dirname(target); ; p = path.dirname(p)) {
    try {
      return (await fsp.stat(p)).isDirectory();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || path.dirname(p) === p) throw error;
    }
  }
}

/**
 * Checks one target before anything is written: it must stay inside the
 * folder after symlinks are resolved, and be absent or of the expected kind
 * (never a symlink).
 */
async function checkTarget(folder: string, rel: string, kind: "file" | "dir"): Promise<Stats | null> {
  const target = abs(folder, rel);
  let st: Stats | null;
  try {
    if (!isInside(folder, resolveExisting(target))) {
      throw new Refusal(`Setup refused: ${rel} leads outside the Zaki folder through a link. Nothing was written.`);
    }
    st = await lstatOrNull(target);
    if (st === null && !(await nearestParentIsFolder(target))) {
      throw new Refusal(`Setup refused: a file is in the way of ${rel || "the Zaki folder"}. Nothing was written.`);
    }
  } catch (error) {
    if (error instanceof Refusal) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOTDIR") throw new Refusal(`Setup refused: a file is in the way of ${rel}. Nothing was written.`);
    throw error;
  }
  if (st && !(kind === "file" ? st.isFile() : st.isDirectory())) {
    const want = kind === "file" ? "a file" : "a folder";
    throw new Refusal(`Setup refused: ${rel || "the Zaki folder"} is not ${want}. Nothing was written.`);
  }
  return st;
}

async function readManifest(folder: string): Promise<{ records: Record<string, FileRecord>; text: string | null; rebuilt: boolean }> {
  const st = await checkTarget(folder, MANIFEST_PATH, "file");
  if (!st) return { records: {}, text: null, rebuilt: false };
  const text = await fsp.readFile(abs(folder, MANIFEST_PATH), "utf8");
  try {
    return { records: { ...manifestSchema.parse(JSON.parse(text)).files }, text, rebuilt: false };
  } catch {
    return { records: {}, text, rebuilt: true };
  }
}

function manifestText(records: Record<string, FileRecord>): string {
  const files = Object.fromEntries(Object.keys(records).sort().map((k) => [k, records[k]]));
  return JSON.stringify({ schema: 1, files }, null, 2) + "\n";
}

async function planSetup(zakiFolder: string, registry: TemplateRegistry, now: () => Date): Promise<Plan> {
  const folder = resolveExisting(path.resolve(zakiFolder));
  const actions: Action[] = [];
  const pendingNew: string[] = [];
  const seeds = registry.seeds ?? [];
  for (const p of [...registry.folders, ...registry.files.map((f) => f.path), ...seeds.map((s) => s.path)]) {
    try {
      assertTemplatePath(p);
    } catch (error) {
      throw new Refusal(`Setup refused: ${(error as Error).message}. Nothing was written.`);
    }
  }
  await checkTarget(folder, "", "dir");
  for (const rel of registry.folders) {
    if (!(await checkTarget(folder, rel, "dir"))) actions.push({ kind: "mkdir", rel });
  }
  const manifest = await readManifest(folder);
  const records = { ...manifest.records };
  for (const entry of registry.files) {
    const template = Buffer.from(entry.content, "utf8");
    const templateHash = sha256(template);
    const next = { version: entry.version, sha256: templateHash };
    const st = await checkTarget(folder, entry.path, "file");
    if (!st) {
      actions.push({ kind: "write", rel: entry.path, bytes: template, report: "created" });
      records[entry.path] = next;
      continue;
    }
    const current = sha256(await fsp.readFile(abs(folder, entry.path)));
    const known = manifest.records[entry.path];
    if (current === templateHash) {
      records[entry.path] = next;
    } else if (known && known.sha256 === current) {
      actions.push({ kind: "write", rel: entry.path, bytes: template, report: "upgraded" });
      records[entry.path] = next;
    } else if (!(known && known.sha256 === templateHash)) {
      const sibling = entry.path + NEW_SUFFIX;
      const sst = await checkTarget(folder, sibling, "file");
      if (!sst || sha256(await fsp.readFile(abs(folder, sibling))) !== templateHash) {
        actions.push({ kind: "write", rel: sibling, bytes: template, report: "newBeside" });
      }
    }
    const sibling = entry.path + NEW_SUFFIX;
    if (await checkTarget(folder, sibling, "file")) pendingNew.push(sibling);
  }
  // PRJ-1: a seed is written only when missing, never recorded in the manifest, upgraded or rewritten.
  for (const seed of seeds) {
    if (!(await checkTarget(folder, seed.path, "file"))) {
      actions.push({ kind: "write", rel: seed.path, bytes: Buffer.from(seed.content(now()), "utf8"), report: "created" });
    }
  }
  const text = manifestText(records);
  return { folder, actions, manifestText: text === manifest.text ? null : text, rebuilt: manifest.rebuilt, pendingNew, newFolder: manifest.text === null };
}

/** Writes through a temporary file this call created, then renames it over the target. */
async function writeAtomically(target: string, bytes: Buffer, io: SetupIo): Promise<void> {
  const dir = path.dirname(target);
  await fsp.mkdir(dir, { recursive: true });
  const temp = io.tempName(target);
  const handle = await fsp.open(temp, "wx");
  try {
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
    await io.rename(temp, target);
  } catch (error) {
    await fsp.rm(temp, { force: true });
    throw error;
  }
}

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? "unknown error";
}

/**
 * ONB-1, ONB-3 (BT-5/T-0111): the registry for this folder. The ontology page and the custom type
 * folders follow the ontology file, read through the one reader: a file it cannot use gives the
 * default types only, so the page then lists the defaults only.
 */
export async function registryFor(zakiFolder: string): Promise<TemplateRegistry> {
  const { custom } = await readOntology(path.resolve(zakiFolder));
  return {
    ...TEMPLATES,
    folders: [...TEMPLATES.folders, ...custom.map((type) => `wiki/${type.id}`)],
    files: TEMPLATES.files.map((entry) => (entry.path === ONTOLOGY_PAGE_PATH ? ontologyTemplate(custom) : entry)),
  };
}

/** With no registry given (the running plugin), setup uses the folder's own registry (registryFor). */
export async function runSetup(
  zakiFolder: string,
  registry?: TemplateRegistry,
  io: SetupIo = nodeIo,
  now: () => Date = () => new Date(),
): Promise<RunResult> {
  let plan: Plan;
  try {
    plan = await planSetup(zakiFolder, registry ?? (await registryFor(zakiFolder)), now);
  } catch (error) {
    if (error instanceof Refusal) return { state: "refused", message: error.message };
    return { state: "failed", folder: zakiFolder, message: `Setup could not read the Zaki folder (${errorCode(error)}). Nothing was written.` };
  }
  const result = { created: [] as string[], upgraded: [] as string[], newBeside: [] as string[] };
  let current = "";
  try {
    for (const action of plan.actions) {
      if (action.kind === "mkdir") {
        current = action.rel;
        await fsp.mkdir(abs(plan.folder, action.rel), { recursive: true });
      }
    }
    // BT-5d/T-0177 (SRC-5 note): a folder Set up has not set up before starts with nothing switched on. Written
    // before any file and before the record, so a folder with a record always has its connectors file.
    if (plan.newFolder) {
      current = `state/${CONNECTORS_FILE}`;
      // The store writes only inside an existing Zaki folder; the plan checked that this one is a folder or absent.
      await fsp.mkdir(plan.folder, { recursive: true });
      await writeNewFolderConnectors(plan.folder, io.connectors ?? { ...nodeConnectorsDeps, now });
    }
    for (const action of plan.actions) {
      if (action.kind === "write") {
        current = action.rel;
        await writeAtomically(abs(plan.folder, action.rel), action.bytes, io);
        result[action.report].push(action.rel);
      }
    }
    if (plan.manifestText !== null) {
      current = MANIFEST_PATH;
      await writeAtomically(abs(plan.folder, MANIFEST_PATH), Buffer.from(plan.manifestText, "utf8"), io);
    }
  } catch (error) {
    return { state: "failed", folder: plan.folder, message: `Setup stopped while writing ${current} (${errorCode(error)}). Run it again to finish.` };
  }
  const changed = plan.actions.length > 0 || plan.manifestText !== null;
  return { state: "ok", folder: plan.folder, changed, ...result, manifestRebuilt: plan.rebuilt };
}

export async function setupStatus(zakiFolder: string, registry?: TemplateRegistry): Promise<StatusResult> {
  let plan: Plan;
  try {
    plan = await planSetup(zakiFolder, registry ?? (await registryFor(zakiFolder)), () => new Date());
  } catch (error) {
    if (error instanceof Refusal) return { state: "refused", message: error.message };
    return { state: "failed", folder: zakiFolder, message: `The Zaki folder could not be read (${errorCode(error)}).` };
  }
  const setUp = !plan.actions.some((a) => a.kind === "mkdir" || a.report === "created");
  const upToDate = plan.actions.length === 0 && plan.manifestText === null;
  return { state: "ok", folder: plan.folder, setUp, upToDate, pendingNew: plan.pendingNew };
}

export async function handleRunSetup(input: unknown, deps: SetupDeps): Promise<RunResult> {
  runSetupRpc.input.parse(input);
  const check = await checkedFolder(deps);
  if (!check.ok) return { state: "refused", message: check.message };
  return runSetup(check.folder, deps.registry, deps.io);
}

export async function handleSetupStatus(input: unknown, deps: SetupDeps): Promise<StatusResult> {
  setupStatusRpc.input.parse(input);
  const check = await checkedFolder(deps);
  if (!check.ok) return { state: "refused", message: check.message };
  return setupStatus(check.folder, deps.registry);
}
