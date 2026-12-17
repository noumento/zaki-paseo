// UI-24 (BT-5c/T-0151): "Open folder" on the Brain tab and "Show in folder" on a brain page open the Zaki
// folder, or the folder holding one page, in his system's file browser. Nothing else can be opened this way.
//
// The client sends no path: a page comes as a type and a page name, parsed by the contract's schema here. The
// Zaki folder comes from the folder setting through setup's own check (brainRoot). A page goes through the
// brain reader's own checks (the type list, the page-name rule, the type folder's real path exactly
// <real Zaki folder>/wiki/<type>, the page's real path directly in it), and must be a regular file; what opens
// is the folder holding it that is shown. The system's own opener, by full path, is started through Paseo's process call with
// no shell:
// - On macOS, /usr/bin/open -R REVEALS one checked item in Finder (shows its folder with the item selected) and
//   never opens or launches it: for the Zaki folder the item is its wiki folder (a real folder directly inside
//   it), for a page the page file itself. The item is checked again right before the launch, so a folder or
//   file swapped in afterwards is only revealed. A shown folder whose name holds a dot is refused as well, as
//   defence in depth: such a folder can be a package such as X.app.
// - On Windows, <SystemRoot>\explorer.exe opens the folder itself, its one argument, checked to be a folder
//   again right before the launch.
import path from "node:path";
import { spawnProcess } from "@getpaseo/plugin/server";
import { isPageName, WIKI_FOLDER } from "../../shared/brain-names";
import { brainFolderOpenRpc, type BrainFolderOpenOutput, FOLDER_OPEN_REFUSALS } from "../../shared/brain-rpc";
import { errorCode } from "../gather/notes";
import { type ReadNoteHandlerDeps, realpathOrNull } from "../notes-read";
import { isFullPath, isNamedInside } from "../permission-checks";
import { brainRoot, type BrainReadDeps, resolvePage } from "./pages-read";
import { promises as fsp } from "node:fs";

/** Starts the opener and answers once it has started or failed to; its exit code is never read. */
export type Launch = (command: string, args: string[]) => Promise<"started" | "failed">;

export interface OpenBrainFolderDeps extends ReadNoteHandlerDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  launch?: Launch;
  fs?: Partial<Pick<BrainReadDeps, "realpath" | "lstat">>;
}

type Refusal = Extract<BrainFolderOpenOutput, { ok: false; reason: (typeof FOLDER_OPEN_REFUSALS)[number] }>;
const refuse = (reason: (typeof FOLDER_OPEN_REFUSALS)[number]): Refusal => ({ ok: false, reason });

const MAC_OPEN = "/usr/bin/open";
/** A drive letter, a separator, then the rest: the only SystemRoot shape trusted to name explorer.exe. */
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:\\/;

/** The system's own folder opener, by full path, or nothing on a system Zaki does not open folders on. */
export function openerFor(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): { ok: true; command: string } | { ok: false } {
  if (platform === "darwin") return { ok: true, command: MAC_OPEN };
  if (platform !== "win32") return { ok: false };
  const systemRoot = env.SystemRoot;
  if (typeof systemRoot !== "string" || !WINDOWS_DRIVE_PATH.test(systemRoot) || !isFullPath(systemRoot, path.win32)) return { ok: false };
  return { ok: true, command: path.win32.join(systemRoot, "explorer.exe") };
}

/** Paseo's process call, shell off and output ignored; success is the 'spawn' event. Explorer's exit code is 1 on success, so no exit code is read. */
export const paseoLaunch: Launch = (command, args) =>
  new Promise((resolve) => {
    try {
      const child = spawnProcess(command, args, { shell: false, stdio: "ignore", windowsHide: true });
      child.on("error", () => resolve("failed"));
      child.once("spawn", () => {
        child.unref();
        resolve("started");
      });
    } catch {
      resolve("failed");
    }
  });

const nodeFs: Pick<BrainReadDeps, "realpath" | "lstat"> = {
  realpath: (p) => fsp.realpath(p),
  lstat: (p) => fsp.lstat(p, { bigint: true }),
};

/**
 * What to show: the folder Windows opens, and the item macOS reveals in it (shown selected) with the kind
 * that item must still have at the launch.
 */
type Target = { ok: true; folder: string; item: string; itemKind: "folder" | "file" } | Exclude<BrainFolderOpenOutput, { ok: true }>;

/** An lstat that answers null for a path that is not there (a missing entry, or a parent that is a file). */
async function lstatOrNull(fs: Pick<BrainReadDeps, "lstat">, p: string) {
  try {
    return await fs.lstat(p);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/**
 * The Zaki folder itself: a full path not naming a network share, its real path, and a folder. On macOS the
 * item revealed is its wiki folder, which must be a real folder (not a link) directly inside it.
 */
async function zakiFolder(root: string, fs: Pick<BrainReadDeps, "realpath" | "lstat">, platform: NodeJS.Platform): Promise<Target> {
  // Checked before any lookup: resolving a network-share path on Windows connects to that host.
  if (!isFullPath(root) || !isNamedInside(root, [root])) return refuse("outside-type-folder");
  const real = await realpathOrNull(fs.realpath, root);
  if (real === null || !(await fs.lstat(real)).isDirectory()) return refuse("not-found");
  if (platform !== "darwin") return { ok: true, folder: real, item: real, itemKind: "folder" };
  const wiki = path.join(real, WIKI_FOLDER);
  const stats = await lstatOrNull(fs, wiki);
  if (stats === null) return refuse("not-found");
  // lstat does not follow a link: a wiki that is a link is not a folder here.
  if (!stats.isDirectory()) return refuse(stats.isFile() ? "not-found" : "outside-type-folder");
  return { ok: true, folder: real, item: wiki, itemKind: "folder" };
}

/** The real type folder holding a page that passed the brain reader's checks and is a regular file. */
async function pageFolder(root: string, type: string, name: string, fs: Pick<BrainReadDeps, "realpath" | "lstat">): Promise<Target> {
  if (!isPageName(name)) return refuse("invalid-name");
  const page = await resolvePage({ root, type, name, deps: fs }, { ...fs, open: () => Promise.reject(new Error("no file is opened")) });
  if (!page.ok) return page;
  if (!(await fs.lstat(page.realPage)).isFile()) return refuse("not-a-file");
  // resolvePage checked the page is directly in the real type folder, so its parent is that folder.
  const folder = path.dirname(page.realPage);
  return { ok: true, folder, item: page.realPage, itemKind: "file" };
}

export function createOpenBrainFolderHandler(deps: OpenBrainFolderDeps) {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const launch = deps.launch ?? paseoLaunch;
  const fs = { ...nodeFs, ...deps.fs };
  return async (input: unknown): Promise<BrainFolderOpenOutput> => {
    // Parsed here whatever the caller's type says: the schema is the clearance boundary.
    const request = brainFolderOpenRpc.input.parse(input);
    const opener = openerFor(platform, env);
    if (!opener.ok) return refuse("unsupported-system");
    const root = await brainRoot(deps);
    if (!root.ok) return refuse("settings-invalid");
    try {
      const target = request.target === "brain" ? await zakiFolder(root.root, fs, platform) : await pageFolder(root.root, request.type, request.name, fs);
      if (!target.ok) return target;
      const reveal = platform === "darwin";
      if (reveal && path.basename(target.folder).includes(".")) return refuse("unsupported-folder");
      // Checked again last: on Windows a folder swapped for a file would be opened by its default program; on
      // macOS -R only reveals, and the item must still be what was checked.
      const shown = reveal ? target.item : target.folder;
      const kind = reveal ? target.itemKind : "folder";
      const now = await lstatOrNull(fs, shown);
      if (now === null || !(kind === "file" ? now.isFile() : now.isDirectory())) return refuse("not-found");
      const args = reveal ? ["-R", target.item] : [target.folder];
      return (await launch(opener.command, args)) === "started" ? { ok: true } : refuse("not-opened");
    } catch (error) {
      return { ok: false, reason: "unreadable", code: errorCode(error) };
    }
  };
}
