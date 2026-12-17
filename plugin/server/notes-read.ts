// GTH-10 (read-guard half), BT-1/T-0012: read one raw note of a run for display.
// The file name comes from the client, so it is data: it must match a strict
// pattern, and the note's real path must be a direct child of the run folder,
// whose real path must be a direct child of the source folder, whose real path
// must be exactly <real Zaki folder>/sources/<source id>.
import { constants, promises as fsp } from "node:fs";
import path from "node:path";
import { isValidNoteFileName } from "../shared/gather";
import type { NotesReadOutput } from "../shared/notes";
import { notesReadRpc } from "../shared/notes";
import { sourceIdFor } from "../shared/connectors";
import { loadConnectors } from "./connectors/store";
import { resolveZakiFolder } from "./folder";
import type { InstallFolder } from "./install-folder";
import { runFolderFor } from "./runs-store";
import { type ZakiSettingsHandle, readZakiSettings } from "./settings";

export const NOTE_READ_CAP_BYTES = 256 * 1024;

export type ReadNoteRefusal = "invalid-name" | "outside-run-folder" | "not-found" | "not-a-file";
export type ReadNoteResult =
  | { ok: true; text: string; truncated: boolean }
  | { ok: false; reason: ReadNoteRefusal };

export interface NoteReadDeps {
  realpath: (p: string) => Promise<string>;
  stat: (p: string) => Promise<{ isFile(): boolean }>;
}

export interface ReadRunNoteInput {
  /** Absolute path of the Zaki folder. */
  root: string;
  /** The source id; its folder is <root>/sources/<source>. */
  source: string;
  /** The run id; its folder is <root>/sources/<source>/<run id>. */
  runId: string;
  fileName: string;
  capBytes?: number;
  deps?: Partial<NoteReadDeps>;
}

/** True when `candidate` names an entry directly inside `folder`. */
export function isDirectChild(
  folder: string,
  candidate: string,
  pathApi: typeof path.posix = path,
): boolean {
  const rel = pathApi.relative(folder, candidate);
  return rel !== "" && rel !== ".." && !/[\\/]/.test(rel);
}

const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

export async function realpathOrNull(
  realpath: NoteReadDeps["realpath"],
  p: string,
): Promise<string | null> {
  try {
    return await realpath(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export type RunFolderResolution =
  | { ok: true; runFolder: string }
  | { ok: false; reason: "outside-run-folder" | "not-found" };

export interface ResolveRunFolderInput {
  /** Absolute path of the Zaki folder. */
  root: string;
  source: string;
  runId: string;
  deps?: Partial<Pick<NoteReadDeps, "realpath">>;
}

/**
 * The one containment guard for every reader of a run folder (notes.read here, a note listing in
 * BT-1/T-0007). Resolves <root>/sources/<source>/<run id> to its real path, refusing unless the
 * source folder's real path is exactly <real root>/sources/<source> and the run folder's real path
 * is a direct child of it. It checks the run FOLDER only: a file inside it is served only through
 * readRunNote, which checks the file. Throws when root is not absolute or an id fails its schema.
 */
export async function resolveRunFolder(input: ResolveRunFolderInput): Promise<RunFolderResolution> {
  const { root, source, runId } = input;
  const realpath = input.deps?.realpath ?? fsp.realpath;
  const runFolder = runFolderFor(root, source, runId);

  const realRoot = await realpathOrNull(realpath, root);
  const realWithin = await realpathOrNull(realpath, path.join(root, "sources", source));
  const realFolder = await realpathOrNull(realpath, runFolder);
  if (realRoot === null || realWithin === null || realFolder === null) return { ok: false, reason: "not-found" };
  // No link between the Zaki folder and the source folder: sources/ and sources/<id> are real folders.
  if (path.relative(path.join(realRoot, "sources", source), realWithin) !== "") {
    return { ok: false, reason: "outside-run-folder" };
  }
  if (!isDirectChild(realWithin, realFolder)) return { ok: false, reason: "outside-run-folder" };
  return { ok: true, runFolder: realFolder };
}

/**
 * Reads at most `capBytes` bytes of an open file, counting bytes as they are read (never reading the
 * whole file then slicing). Reads one byte past the cap so a longer file is known to be cut.
 */
export async function readCapped(
  handle: fsp.FileHandle,
  capBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  const buffer = Buffer.alloc(capBytes + 1);
  let filled = 0;
  while (filled < buffer.length) {
    const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return { text: buffer.subarray(0, Math.min(filled, capBytes)).toString("utf8"), truncated: filled > capBytes };
}

export async function readRunNote(input: ReadRunNoteInput): Promise<ReadNoteResult> {
  const { root, source, runId, fileName } = input;
  const capBytes = input.capBytes ?? NOTE_READ_CAP_BYTES;
  const realpath = input.deps?.realpath ?? fsp.realpath;
  const stat = input.deps?.stat ?? fsp.stat;

  if (!isValidNoteFileName(fileName)) return { ok: false, reason: "invalid-name" };
  const folder = await resolveRunFolder({ root, source, runId, deps: { realpath } });
  if (!folder.ok) return folder;
  const realFolder = folder.runFolder;

  const realTarget = await realpathOrNull(realpath, path.join(realFolder, fileName));
  if (realTarget === null) return { ok: false, reason: "not-found" };
  if (!isDirectChild(realFolder, realTarget)) return { ok: false, reason: "outside-run-folder" };

  if (!(await stat(realTarget)).isFile()) return { ok: false, reason: "not-a-file" };

  let handle: fsp.FileHandle;
  try {
    handle = await fsp.open(realTarget, constants.O_RDONLY | NOFOLLOW);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ELOOP") {
      return { ok: false, reason: "outside-run-folder" };
    }
    throw err;
  }
  try {
    if (!(await handle.stat()).isFile()) return { ok: false, reason: "not-a-file" };
    return { ok: true, ...(await readCapped(handle, capBytes)) };
  } finally {
    await handle.close();
  }
}

export type FolderResolution = { ok: true; folder: string } | { ok: false; message: string };

export interface ReadNoteHandlerDeps {
  settings: ZakiSettingsHandle;
  /** Turns the folder setting into the absolute Zaki folder, or says why it cannot. */
  resolveFolder: (setting: string) => FolderResolution | Promise<FolderResolution>;
}

export const NO_PLUGIN_ROOT_FOR_READ = "Zaki could not find the plugin's own folder, so it cannot check the Zaki folder setting.";

/** The folder resolver for reads: setup's own check (SET-3), refusing when the plugin's folder is unknown. */
export function noteFolderResolver(env: { home: string; pluginRoot: () => InstallFolder }) {
  return (setting: string): FolderResolution => {
    const root = env.pluginRoot();
    return root.ok
      ? resolveZakiFolder(setting, { home: env.home, pluginRoot: root.root })
      : { ok: false, message: `${NO_PLUGIN_ROOT_FOR_READ} ${root.reason} No note was read.` };
  };
}

/**
 * BT-5b/T-0123 (SRC-1, SRC-4): whether a source's notes may be shown, from his switches in the connectors store
 * (the settings' list only seeds a missing file, SRC-5): on when a switched-on connector gives that source id.
 */
export async function sourceSwitch(zakiFolder: string, settingsSources: readonly string[], source: string): Promise<"on" | "source-off" | "connectors-unreadable"> {
  const store = await loadConnectors(zakiFolder, settingsSources);
  if (store.status !== "valid") return "connectors-unreadable";
  return store.switchedOn.some((server) => sourceIdFor(server) === source) ? "on" : "source-off";
}

export function createReadNoteHandler(deps: ReadNoteHandlerDeps) {
  return async (input: unknown): Promise<NotesReadOutput> => {
    // Parsed here whatever the caller's type says: the schema is the clearance boundary.
    const { source, runId, fileName } = notesReadRpc.input.parse(input);
    const read = await readZakiSettings(deps.settings);
    if (!read.ok) return { ok: false, reason: "settings-invalid", message: read.message };
    const resolved = await deps.resolveFolder(read.settings.folder);
    if (!resolved.ok) return { ok: false, reason: "settings-invalid", message: resolved.message };
    const on = await sourceSwitch(resolved.folder, read.settings.sources, source);
    if (on !== "on") return { ok: false, reason: on };
    return readRunNote({ root: resolved.folder, source, runId, fileName });
  };
}
