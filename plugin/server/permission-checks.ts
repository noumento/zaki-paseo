// The checks every job's permission judge shares (BT-2/T-0056, moved from gather/permission.ts with
// no change in behaviour): the request and answer types, the shape of a full path, and the check
// that a file about to be written is missing or a plain file with no other name. Each job's own
// judge (gather: GTH-5; compile: CMP-3) decides what it approves (AGT-9).
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { isInside, type PathApi } from "./folder";

type Paseo = PluginHandlerContext["paseo"];
type AgentHandle = Awaited<ReturnType<Paseo["agents"]["create"]>>;
type Snapshot = NonNullable<Awaited<ReturnType<AgentHandle["waitForFinish"]>>["final"]>;
export type PermissionRequest = Snapshot["pendingPermissions"][number];
export type PermissionResponse = Parameters<AgentHandle["respondToPermission"]>[0]["response"];

/**
 * A judge's answer to one request. A refusal that carries `retry` (T-0079) refuses that one request and
 * lets the session carry on, sending it `retry` as fixed text; every other refusal ends the run. A
 * refusal is `allow: false` either way, so code that does not read `retry` still ends the run. A refusal that
 * carries `ask` (T-0122, SRC-8) is a connector tool with no ruling: it ends the run like any refusal without
 * `retry`, and the session loop hands the ask to its `onAsk` to record.
 */
export type PermissionVerdict =
  | { allow: true }
  | { allow: false; reason: string; retry?: string; ask?: { tool: string; description: string | null } };

/** A tool name is shown in a reason only in this form: the reason goes into the run record, the
 * one-line log row and the screen, so a line break or a long name is never copied there. */
export const SHOWN_NAME = /^[A-Za-z0-9_.:-]{1,200}$/;

/** The file operations the write check uses; tests replace them to fault one call. */
export interface WriteCheckFs {
  realpath(file: string): Promise<string>;
  lstat(file: string): Promise<{ isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; nlink: number }>;
}

export const nodeWriteCheckFs: WriteCheckFs = { realpath: (file) => realpath(file), lstat: (file) => lstat(file) };

export const isMissing = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code === "ENOENT";

/** A Windows path that names its drive or its network share (as server/folder.ts requires of the folder setting). */
const WINDOWS_FULL_PATH = /^([A-Za-z]:|\\\\)/;

/**
 * Whether a path is full with no "." or ".." part, split at either separator. Pure: no file is read.
 */
export function isFullPath(filePath: string, pathApi: PathApi = path): boolean {
  if (!pathApi.isAbsolute(filePath)) return false;
  // On Windows a rooted path with no drive ("\\Zaki\\..." or "/c/...") resolves against the current
  // drive, which differs between the daemon and the session; the folder setting refuses the same shape.
  if (pathApi === path.win32 && !WINDOWS_FULL_PATH.test(filePath)) return false;
  return !filePath.split(/[\\/]/).some((part) => part === "." || part === "..");
}

/**
 * Whether a path a session chose may be looked up at all (T-0056 round-2 Blocker): its text does not
 * start with two separators in any mix (a network share, or a device path such as \\?\ or \\.\), and
 * its text is inside one of the given folders (compared as the path API compares, so without regard
 * to letter case on Windows). Pure: no file is read. Every judge calls it before any file-system call
 * on the path, because resolving a path touches what it names, and on Windows a network-share path
 * makes the machine connect to that host and send the user's login.
 */
export function isNamedInside(target: string, folders: readonly string[], pathApi: PathApi = path): boolean {
  if (/^[\\/]{2}/.test(target)) return false;
  return folders.some((folder) => isInside(folder, target, pathApi));
}

/** A full path (isFullPath) that names a file: it does not end in a separator. */
export function isFullFilePath(filePath: string, pathApi: PathApi = path): boolean {
  // A trailing separator names a folder, never a file.
  if (/[\\/]$/.test(filePath)) return false;
  return isFullPath(filePath, pathApi);
}

/**
 * Whether the file about to be written is missing, or is a plain file with no other name. Never
 * follows a link; throws any error other than "missing" for the caller to report.
 */
export async function isLoneFileOrMissing(target: string, fs: WriteCheckFs): Promise<boolean> {
  try {
    const stats = await fs.lstat(target);
    // An existing target must be a plain file with no other name: a link of either kind points out.
    // lstat never follows a link, so a link of either target kind is not a file here.
    return stats.isFile() && stats.nlink === 1;
  } catch (error) {
    if (isMissing(error)) return true;
    throw error;
  }
}

/** A folder the plugin made: as the plugin named it, and by the real path the plugin read when it made it. */
export interface OwnFolder {
  folder: string;
  realFolder: string;
}

/**
 * Whether a path a session chose is exactly the file `name` directly in a folder the plugin made, and that file is
 * missing or a plain file with no other name. Throws any file error other than "missing" for the caller to report.
 */
export async function isOwnFile(target: unknown, name: string, own: OwnFolder, fs: WriteCheckFs = nodeWriteCheckFs): Promise<boolean> {
  if (typeof target !== "string" || !isFullFilePath(target)) return false;
  if (path.basename(target) !== name) return false;
  // No lookup of a path the session chose until its text is inside the folder (isNamedInside).
  if (!isNamedInside(target, [own.folder, own.realFolder])) return false;
  let realParent: string;
  try {
    realParent = await fs.realpath(path.dirname(target));
  } catch (error) {
    // A folder that does not exist cannot be the plugin's folder, which the plugin made.
    if (isMissing(error)) return false;
    throw error;
  }
  // The parent's real path must EQUAL the folder's, so a folder inside it or a linked folder is refused.
  if (path.relative(own.realFolder, realParent) !== "") return false;
  return isLoneFileOrMissing(target, fs);
}

/** A one-time allow: no permission update, so Claude's "always allow" suggestions never apply and
 * no settings file is written; no changed input, so Paseo passes the request's own input on. */
export function allowResponse(): PermissionResponse {
  return { behavior: "allow" };
}

/** A refusal of one request that does not stop the session's turn (T-0079): Claude Code gets the
 * message as that tool call's error and carries on. The message is the plugin's own fixed text. */
export function retryDenyResponse(message: string): PermissionResponse {
  return { behavior: "deny", message, interrupt: false };
}
