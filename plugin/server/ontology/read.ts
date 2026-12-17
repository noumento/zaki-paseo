// ONB-1, ONB-2 (BT-5/T-0110): the one server reader of the brain's type list. It answers the default
// types followed by his custom types from state/ontology.json, in the file's order, and is read afresh
// on every call: no cache. No file (or no state/ folder) means the defaults only. A file it cannot use
// for any reason gives the defaults only, whole, never part of the list. The custom types widen where
// the compile may write, so the file must sit exactly at <real Zaki folder>/state/ontology.json: a
// state/ folder that is a link (even to a folder inside the Zaki folder, such as one under wiki/ a
// session can write), a file that is a link or has a second name, or a file over the cap is refused.
// Sessions may not write under state/ (FLD-9), so only the plugin can widen the list. Never throws.
import path from "node:path";
import { type CustomType, ONTOLOGY_FILE, type OntologyStatus, parseOntologyFile } from "../../shared/ontology";
import { errorCode } from "../gather/notes";
import { isFullPath, isNamedInside } from "../permission-checks";
import { isRefusal, nodeStoreFs, openStateDir, type StoreFs } from "../runs-store";
import { DEFAULT_TYPES } from "../templates/ontology";

/** The six default type ids, in order: every list the reader answers starts with them. */
export const DEFAULT_TYPE_IDS: readonly string[] = DEFAULT_TYPES.map((type) => type.id);
/** The most bytes of ontology file the reader reads; a longer file is refused. */
export const MAX_ONTOLOGY_FILE_BYTES = 64 * 1024;

export interface OntologyRead {
  status: OntologyStatus;
  /** The default ids, then the custom ids in the file's order. */
  ids: string[];
  /** The custom types; empty unless the status is valid. */
  custom: CustomType[];
}

const defaultsOnly = (status: OntologyStatus): OntologyRead => ({ status, ids: [...DEFAULT_TYPE_IDS], custom: [] });

/** Reads the type list from the Zaki folder's ontology file. Never throws. */
export async function readOntology(zakiFolder: string, fs: StoreFs = nodeStoreFs): Promise<OntologyRead> {
  // No lookup at all for a folder whose text is not a full path (as the brain reader does).
  if (!isFullPath(zakiFolder) || !isNamedInside(zakiFolder, [zakiFolder])) return defaultsOnly("unreadable");
  try {
    const dir = await openStateDir({ zakiFolder, now: () => new Date(), fs }, null, false);
    if (isRefusal(dir)) return defaultsOnly("unreadable");
    if (dir === null) return defaultsOnly("no-file");
    // state/ must be the Zaki folder's own state folder by real path, never a link to anywhere else.
    const realState = await fs.realpath(dir);
    if (path.relative(path.join(await fs.realpath(zakiFolder), "state"), realState) !== "") return defaultsOnly("unreadable");
    const file = path.join(realState, ONTOLOGY_FILE);
    let stats: { isFile(): boolean; nlink: number };
    try {
      stats = await fs.lstat(file);
    } catch (error) {
      return defaultsOnly(errorCode(error) === "ENOENT" ? "no-file" : "unreadable");
    }
    if (!stats.isFile() || stats.nlink !== 1) return defaultsOnly("unreadable");
    const opened = await fs.readFileNoFollow(file, MAX_ONTOLOGY_FILE_BYTES + 1);
    if (!opened.isFile || opened.nlink !== 1 || opened.bytes.length > MAX_ONTOLOGY_FILE_BYTES) return defaultsOnly("unreadable");
    const checked = parseOntologyFile(JSON.parse(opened.bytes.toString("utf8")), DEFAULT_TYPE_IDS);
    if (!checked.ok) return defaultsOnly("unreadable");
    return { status: "valid", ids: [...DEFAULT_TYPE_IDS, ...checked.types.map((type) => type.id)], custom: checked.types };
  } catch {
    return defaultsOnly("unreadable");
  }
}

/** The type ids only: what the compile runner, the brain readers and the session tools take. */
export async function readTypeIds(zakiFolder: string, fs: StoreFs = nodeStoreFs): Promise<readonly string[]> {
  return (await readOntology(zakiFolder, fs)).ids;
}
