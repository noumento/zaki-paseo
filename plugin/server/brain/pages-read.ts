// BRV-2 (BT-2/T-0061): read one brain page for the Zaki screen. The type and page name come from the
// client, so they are data: the handler parses them with the contract's schema, the type must be in
// the type list, read afresh from the ontology reader on every call (ONB-1, BT-5/T-0110), and the name
// must pass the page-name rule before any path is built. The path is then
// built from the checked Zaki folder, its text must be inside that folder before any lookup (the
// Human's 2026-12-02 ruling), the type folder's real path must be exactly <real Zaki folder>/wiki/<type>,
// the page's real path must sit directly in it, and the file opened must be the regular file checked.
import { constants, promises as fsp } from "node:fs";
import path from "node:path";
import { isPageName, WIKI_FOLDER } from "../../shared/brain-names";
import { MAX_BRAIN_PAGE_BYTES } from "../../shared/brain-page";
import { BRAIN_REFUSALS, type BrainPageReadOutput, type BrainRefusal, brainPageReadRpc } from "../../shared/brain-rpc";
import { errorCode } from "../gather/notes";
import { isDirectChild, type ReadNoteHandlerDeps, readCapped, realpathOrNull } from "../notes-read";
import { isFullPath, isNamedInside } from "../permission-checks";
import { readZakiSettings } from "../settings";
import { readTypeIds } from "../ontology/read";

/** The file operations the reader uses; tests replace them to stand in for a change between steps. */
export interface BrainReadDeps {
  realpath: (p: string) => Promise<string>;
  lstat: (p: string) => Promise<{ isFile(): boolean; isDirectory(): boolean; dev: bigint; ino: bigint }>;
  open: (p: string, flags: number) => Promise<fsp.FileHandle>;
}

const nodeDeps: BrainReadDeps = {
  realpath: (p) => fsp.realpath(p),
  lstat: (p) => fsp.lstat(p, { bigint: true }),
  open: (p, flags) => fsp.open(p, flags),
};

// Read-only, never following a link in the last part, and never waiting on a pipe swapped in after
// the file check. O_NOFOLLOW and O_NONBLOCK do not exist on Windows; there the real-path and identity
// checks carry the guard.
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

const refuse = (reason: (typeof BRAIN_REFUSALS)[number]): BrainRefusal => ({ ok: false, reason });
const unreadable = (error: unknown): BrainRefusal => ({ ok: false, reason: "unreadable", code: errorCode(error) });

export type TypeFolderResolution = { ok: true; typeFolder: string } | BrainRefusal;

export interface ResolveTypeFolderInput {
  /** Absolute path of the Zaki folder, from setup's folder check. */
  root: string;
  type: string;
  deps?: Partial<BrainReadDeps>;
}

/**
 * The one containment guard for every reader of a type folder (the page list and the page read).
 * Refuses a type not in the type list (ONB-1), a Zaki folder whose text is not a full path or starts with two
 * separators (no lookup at all then), and a type folder whose real path is not exactly
 * <real Zaki folder>/wiki/<type> or that is not a folder. Lookup errors come back as their code only.
 */
export async function resolveTypeFolder(input: ResolveTypeFolderInput): Promise<TypeFolderResolution> {
  const { root, type } = input;
  const deps = { ...nodeDeps, ...input.deps };
  if (!(await readTypeIds(root)).includes(type)) return refuse("unknown-type");
  const expected = path.join(root, WIKI_FOLDER, type);
  // path.join turns a leading "//" into "/" on macOS and Linux, so the folder's own text is checked too.
  if (!isFullPath(root) || !isNamedInside(root, [root]) || !isNamedInside(expected, [root])) return refuse("outside-type-folder");
  try {
    const realRoot = await realpathOrNull(deps.realpath, root);
    const realType = await realpathOrNull(deps.realpath, expected);
    if (realRoot === null || realType === null) return refuse("not-found");
    // No link anywhere between the Zaki folder and the type folder.
    if (path.relative(path.join(realRoot, WIKI_FOLDER, type), realType) !== "") return refuse("outside-type-folder");
    if (!(await deps.lstat(realType)).isDirectory()) return refuse("not-found");
    return { ok: true, typeFolder: realType };
  } catch (error) {
    return unreadable(error);
  }
}

export interface ReadBrainPageFileInput extends ResolveTypeFolderInput {
  name: string;
  capBytes?: number;
}

/** Where a page name resolves, re-checked after the open: the real type folder and the page's real path. */
export async function resolvePage(input: ReadBrainPageFileInput, deps: BrainReadDeps) {
  const folder = await resolveTypeFolder({ root: input.root, type: input.type, deps });
  if (!folder.ok) return folder;
  const realPage = await realpathOrNull(deps.realpath, path.join(folder.typeFolder, input.name));
  if (realPage === null) return refuse("not-found");
  if (!isDirectChild(folder.typeFolder, realPage)) return refuse("outside-type-folder");
  // On a disk that ignores letter case (Windows, the macOS default) "Upper.md" would answer for "upper.md":
  // the file's name on disk must be the page name asked for, byte for byte.
  if (path.basename(realPage) !== input.name) return refuse("not-found");
  return { ok: true as const, realPage };
}

/** Reads one page, at most capBytes (256 KiB) of it, marking a longer page as cut. Never throws. */
export async function readBrainPageFile(input: ReadBrainPageFileInput): Promise<BrainPageReadOutput> {
  const deps = { ...nodeDeps, ...input.deps };
  const capBytes = input.capBytes ?? MAX_BRAIN_PAGE_BYTES;
  if (!isPageName(input.name)) return refuse("invalid-name");
  try {
    const page = await resolvePage(input, deps);
    if (!page.ok) return page;
    const checked = await deps.lstat(page.realPage);
    if (!checked.isFile()) return refuse("not-a-file");

    let handle: fsp.FileHandle;
    try {
      handle = await deps.open(page.realPage, OPEN_FLAGS);
    } catch (error) {
      // A link swapped in after the checks: O_NOFOLLOW refuses to open it.
      if ((error as NodeJS.ErrnoException).code === "ELOOP") return refuse("outside-type-folder");
      throw error;
    }
    try {
      const opened = await handle.stat({ bigint: true });
      if (!opened.isFile()) return refuse("not-a-file");
      // The file opened must be the one checked: a page replaced between the check and the open is refused.
      if (opened.dev !== checked.dev || opened.ino !== checked.ino) return refuse("outside-type-folder");
      // A hard link has its own real path inside the folder while its file may also live outside it: a
      // page must have no other name (as the compile judge requires of a file it lets a session write).
      if (opened.nlink !== 1n) return refuse("outside-type-folder");
      // Node cannot open relative to a checked folder, so the folder and page are checked again after the open.
      if (!(await resolvePage(input, deps)).ok) return refuse("outside-type-folder");
      return { ok: true, ...(await readCapped(handle, capBytes)) };
    } finally {
      await handle.close();
    }
  } catch (error) {
    return unreadable(error);
  }
}

/** The Zaki folder for a brain read: settings read fresh, the folder by setup's check; never a message. */
export async function brainRoot(deps: ReadNoteHandlerDeps): Promise<{ ok: true; root: string } | BrainRefusal> {
  const read = await readZakiSettings(deps.settings);
  if (!read.ok) return refuse("settings-invalid");
  const resolved = await deps.resolveFolder(read.settings.folder);
  // Setup's folder messages name folders, and a brain error never sends a path to the screen (T-0061 Q2).
  if (!resolved.ok) return refuse("settings-invalid");
  return { ok: true, root: resolved.folder };
}

export function createReadBrainPageHandler(deps: ReadNoteHandlerDeps) {
  return async (input: unknown): Promise<BrainPageReadOutput> => {
    // Parsed here whatever the caller's type says: the schema is the clearance boundary.
    const { type, name } = brainPageReadRpc.input.parse(input);
    const root = await brainRoot(deps);
    if (!root.ok) return root;
    return readBrainPageFile({ root: root.root, type, name });
  };
}
