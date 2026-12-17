// SET-3 (BT-1/T-0037): the plugin's own install folder, read from this plugin's entry in Paseo's
// config file. Paseo runs the server half as a bundle evaluated from memory, so the code itself
// cannot say where it was installed. Mirrors Paseo 0.18.2: its home is PASEO_HOME or ~/.paseo,
// its config is <home>/config.json, and a plugin entry is exactly { source: "directory", path,
// enabled? }. Anything else refuses. A refusal names the file and the plugin id, never what the
// file holds (Paseo's config can hold API keys). Nothing here writes.
import fs from "node:fs";
import path from "node:path";
import type { PathApi } from "./folder";

/** This plugin's id, as its paseo-plugin.json and Paseo's config file name it. */
export const PLUGIN_ID = "zaki-paseo";

export type InstallFolderRefusal =
  | "paseo-home"
  | "config-unreadable"
  | "config-not-json"
  | "no-entry"
  | "entry-shape"
  | "entry-path"
  | "manifest";

export type InstallFolder = { ok: true; root: string } | { ok: false; code: InstallFolderRefusal; reason: string };

export interface InstallFolderEnv {
  /** The plugin process's environment, read on every call. */
  env: Record<string, string | undefined>;
  home: string;
  pathApi?: PathApi;
  readFile?: (p: string) => string;
}

const ENTRY_KEYS = new Set(["source", "path", "enabled"]);

const nodeReadFile = (p: string): string => fs.readFileSync(p, "utf8");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Absolute, and on Windows also starting with a drive letter or a \\ share. */
function isFullPath(p: string, pathApi: PathApi): boolean {
  return pathApi.isAbsolute(p) && (pathApi !== path.win32 || /^([A-Za-z]:|\\\\)/.test(p));
}

function errorCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : "unknown error";
}

function refuse(code: InstallFolderRefusal, reason: string): InstallFolder {
  return { ok: false, code, reason };
}

/** The entry for this plugin; undefined when there is none. */
function ownEntry(config: unknown): unknown {
  if (!isRecord(config) || !isRecord(config.plugins)) return undefined;
  return config.plugins[PLUGIN_ID];
}

function isDirectoryEntry(entry: unknown): entry is { source: "directory"; path: string; enabled?: true } {
  return (
    isRecord(entry) &&
    Object.keys(entry).every((key) => ENTRY_KEYS.has(key)) &&
    entry.source === "directory" &&
    typeof entry.path === "string" &&
    entry.path.length > 0 &&
    (entry.enabled === undefined || entry.enabled === true)
  );
}

export function readInstallFolder(e: InstallFolderEnv): InstallFolder {
  const pathApi = e.pathApi ?? path;
  const readFile = e.readFile ?? nodeReadFile;

  const raw = e.env.PASEO_HOME;
  let paseoHome: string;
  if (raw === undefined) {
    paseoHome = pathApi.join(e.home, ".paseo");
  } else {
    const expanded = raw === "~" ? e.home : raw.startsWith("~/") ? pathApi.join(e.home, raw.slice(2)) : raw;
    if (!isFullPath(expanded, pathApi)) {
      return refuse("paseo-home", "Paseo's home folder setting, PASEO_HOME, is not a full path, so Zaki cannot find Paseo's config file.");
    }
    paseoHome = pathApi.resolve(expanded);
  }

  const configFile = pathApi.join(paseoHome, "config.json");
  let text: string;
  try {
    text = readFile(configFile);
  } catch (error) {
    return refuse("config-unreadable", `Zaki could not read Paseo's config file (${configFile}): ${errorCode(error)}.`);
  }
  let config: unknown;
  try {
    config = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return refuse("config-not-json", `Paseo's config file (${configFile}) is not valid JSON.`);
  }

  const entry = ownEntry(config);
  if (entry === undefined) {
    return refuse("no-entry", `Paseo's config file (${configFile}) has no entry for the plugin ${PLUGIN_ID}.`);
  }
  if (!isDirectoryEntry(entry)) {
    return refuse("entry-shape", `The ${PLUGIN_ID} entry in Paseo's config file (${configFile}) is not an enabled folder install Zaki recognises.`);
  }
  const root = entry.path;
  if (!isFullPath(root, pathApi) || pathApi.resolve(root) !== root) {
    return refuse("entry-path", `The ${PLUGIN_ID} entry in Paseo's config file (${configFile}) does not hold a full, plain folder path.`);
  }

  let manifest: unknown;
  try {
    manifest = JSON.parse(readFile(pathApi.join(root, "paseo-plugin.json")));
  } catch {
    manifest = undefined;
  }
  if (!isRecord(manifest) || manifest.id !== PLUGIN_ID) {
    return refuse(
      "manifest",
      `The folder named by the ${PLUGIN_ID} entry in Paseo's config file (${configFile}) does not hold this plugin's paseo-plugin.json.`,
    );
  }
  return { ok: true, root };
}
