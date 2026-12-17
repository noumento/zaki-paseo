// Resolves and checks the Zaki folder setting (SET-3). Nothing here writes.
import fs from "node:fs";
import path from "node:path";

export type PathApi = typeof path.posix;
export type Realpath = (p: string) => string;
/** A file's identity (device and inode), or null when nothing exists at the path. */
export type StatId = (p: string) => string | null;

export const nodeStatId: StatId = (p) => {
  try {
    const st = fs.statSync(p, { bigint: true });
    return `${st.dev}:${st.ino}`;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
};

export interface FolderEnv {
  home: string;
  /** The plugin's own install folder; the Zaki folder may not sit inside it. */
  pluginRoot: string;
  pathApi?: PathApi;
  realpath?: Realpath;
  statId?: StatId;
}

export type FolderCheck = { ok: true; folder: string } | { ok: false; message: string };

const SETTING = "The Zaki folder setting";

/** True when `child` is `parent` or anywhere below it. */
export function isInside(parent: string, child: string, pathApi: PathApi = path): boolean {
  const rel = pathApi.relative(parent, child);
  if (rel === "") return true;
  if (pathApi.isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith(".." + pathApi.sep);
}

/**
 * Resolves symlinks in the longest part of `p` that exists, keeping the rest,
 * so a folder that does not exist yet is checked where it would really be.
 */
export function resolveExisting(p: string, pathApi: PathApi = path, realpath: Realpath = fs.realpathSync.native): string {
  const tail: string[] = [];
  let current = p;
  for (;;) {
    try {
      return pathApi.join(realpath(current), ...tail);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const parent = pathApi.dirname(current);
      if ((code !== "ENOENT" && code !== "ENOTDIR") || parent === current) throw error;
      tail.unshift(pathApi.basename(current));
      current = parent;
    }
  }
}

export function resolveZakiFolder(setting: string, env: FolderEnv): FolderCheck {
  const pathApi = env.pathApi ?? path;
  const realpath = env.realpath ?? fs.realpathSync.native;
  const statId = env.statId ?? nodeStatId;
  const trimmed = setting.trim();
  const raw = trimmed === "" ? pathApi.join(env.home, "Zaki") : trimmed;
  if (!pathApi.isAbsolute(raw) || (pathApi === path.win32 && !/^([A-Za-z]:|\\\\)/.test(raw))) {
    return { ok: false, message: `${SETTING} must be a full path, such as ${pathApi.join(env.home, "Zaki")}.` };
  }
  let folder: string;
  let home: string;
  let pluginRoot: string;
  // Identity catches a second name for the same folder that text cannot (a macOS firmlink, a Windows share).
  let isHome: boolean;
  let inPlugin = false;
  try {
    folder = resolveExisting(pathApi.resolve(raw), pathApi, realpath);
    home = resolveExisting(pathApi.resolve(env.home), pathApi, realpath);
    pluginRoot = resolveExisting(pathApi.resolve(env.pluginRoot), pathApi, realpath);
    const homeId = statId(home);
    isHome = homeId !== null && statId(folder) === homeId;
    const pluginId = statId(pluginRoot);
    for (let p = folder; pluginId !== null; p = pathApi.dirname(p)) {
      if (statId(p) === pluginId) inPlugin = true;
      if (inPlugin || pathApi.dirname(p) === p) break;
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
    return { ok: false, message: `${SETTING} points to a folder that cannot be read (${code}).` };
  }
  if (folder === pathApi.parse(folder).root) {
    return { ok: false, message: `${SETTING} cannot be the top of a drive: choose a folder such as ${pathApi.join(home, "Zaki")}.` };
  }
  if (pathApi.relative(home, folder) === "" || isHome) {
    return { ok: false, message: `${SETTING} cannot be your home folder itself: choose a folder inside it, such as ${pathApi.join(home, "Zaki")}.` };
  }
  if (isInside(pluginRoot, folder, pathApi) || inPlugin) {
    return { ok: false, message: `${SETTING} cannot be inside the plugin's own folder (${pluginRoot}).` };
  }
  return { ok: true, folder };
}
