// ONB-3, FLD-2, FLD-7 (BT-5/T-0111): the one writer of his custom types. addCustomType checks a type
// against ONB-2's rules (the shared module's helpers and parseOntologyFile, never a second copy) and the
// count with the types already in the file, checks that wiki/{id} is missing or a plain folder found by
// real path directly under the Zaki folder's own wiki/, and checks that setup could write the ontology
// page. Only then does it write: the folder, the ontology file (a temporary file, then a rename), then
// the page, through setup with a one-file registry so FLD-7's recorded-hash rule decides whether the
// page is replaced or the new text goes to ontology.md.zaki-new. A refusal names its reason and changes
// nothing. Adds run one at a time in this process, so two accepts cannot drop each other's type.
// T-0115's Accept calls this with a Zaki folder already checked by resolveZakiFolder.
import fsp from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  type CustomType,
  isOneLineText,
  isReservedTypeId,
  isTypeIdShape,
  MAX_CUSTOM_TYPES,
  ONTOLOGY_FILE,
  ontologyFileSchema,
  parseOntologyFile,
  TYPE_DESCRIPTION_MAX_CHARS,
  TYPE_HEADING_MAX_CHARS,
} from "../../shared/ontology";
import { errorCode } from "../gather/notes";
import { isRefusal, nodeStoreFs, openStateDir, type StoreFs, writeWhole } from "../runs-store";
import { nodeIo, runSetup, type SetupIo, setupStatus } from "../setup";
import { ontologyTemplate } from "../templates/registry";
import { DEFAULT_TYPE_IDS, readOntology } from "./read";

export type AddTypeRefusal =
  | "invalid-id"
  | "reserved-id"
  | "exists"
  | "bad-heading"
  | "bad-description"
  | "too-many"
  | "ontology-unreadable"
  | "folder-blocked"
  | "page-blocked";

export type AddTypeResult =
  /**
   * The ontology file holds the type. `page: "failed"` means ontology.md was not written; `message`
   * says so, and the next setup writes it from the file.
   */
  | { state: "added"; type: CustomType; types: CustomType[]; page: "written" | "unchanged" | "new-beside" }
  | { state: "added"; type: CustomType; types: CustomType[]; page: "failed"; message: string }
  | { state: "refused"; reason: AddTypeRefusal; message: string }
  /** The ontology file was not changed: the type was not added. */
  | { state: "failed"; message: string };

export type EntryKind = "file" | "folder" | "link" | "other";

/** The file operations the writer uses; tests replace them to report a link where none can be made. */
export interface OntologyWriterFs extends StoreFs {
  /** The entry's own kind, never following a link; throws ENOENT when nothing has the name. */
  lstatKind(target: string): Promise<EntryKind>;
  /** Makes one folder; fails when anything already has the name. */
  mkdirOne(dir: string): Promise<void>;
}

export const nodeOntologyWriterFs: OntologyWriterFs = {
  ...nodeStoreFs,
  lstatKind: async (target) => {
    const stats = await fsp.lstat(target);
    return stats.isSymbolicLink() ? "link" : stats.isDirectory() ? "folder" : stats.isFile() ? "file" : "other";
  },
  mkdirOne: async (dir) => {
    await fsp.mkdir(dir);
  },
};

export interface OntologyWriterDeps {
  fs?: OntologyWriterFs;
  io?: SetupIo;
}

const UNCHANGED = "Nothing was changed.";

/** The candidate as T-0115 hands it over; its fields are checked one by one below. */
const candidateSchema = z.strictObject({ id: z.string(), heading: z.string(), description: z.string() });

class Refused {
  constructor(
    readonly reason: AddTypeRefusal,
    readonly message: string,
  ) {}
}

function refused(reason: AddTypeRefusal, message: string): AddTypeResult {
  return { state: "refused", reason, message };
}

/** The reason a candidate fails ONB-2 on its own, or null. */
function candidateRefusal(candidate: unknown): Refused | null {
  const parsed = candidateSchema.safeParse(candidate);
  if (!parsed.success || !isTypeIdShape(parsed.data.id)) {
    return new Refused("invalid-id", `A type's id must be 2 to 30 lower-case letters, digits and single hyphens, starting with a letter. ${UNCHANGED}`);
  }
  const { id, heading, description } = parsed.data;
  if (isReservedTypeId(id)) return new Refused("reserved-id", `"${id}" is a name Zaki keeps for itself, so it cannot be a type. ${UNCHANGED}`);
  if (!isOneLineText(heading, TYPE_HEADING_MAX_CHARS)) {
    return new Refused("bad-heading", `A type's heading must be one line of at most ${TYPE_HEADING_MAX_CHARS} characters. ${UNCHANGED}`);
  }
  if (!isOneLineText(description, TYPE_DESCRIPTION_MAX_CHARS)) {
    return new Refused("bad-description", `A type's description must be one line of at most ${TYPE_DESCRIPTION_MAX_CHARS} characters. ${UNCHANGED}`);
  }
  return null;
}

async function kindOrMissing(fs: OntologyWriterFs, target: string): Promise<EntryKind | "missing"> {
  try {
    return await fs.lstatKind(target);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return "missing";
    if (errorCode(error) === "ENOTDIR") return "other";
    throw error;
  }
}

/**
 * wiki/{id} must be missing, or a plain folder (never a link) whose real path is directly under the
 * Zaki folder's own wiki/, itself a plain folder at <real Zaki folder>/wiki.
 */
async function typeFolderState(fs: OntologyWriterFs, zakiFolder: string, id: string): Promise<"missing" | "folder" | "blocked"> {
  const wiki = path.join(await fs.realpath(zakiFolder), "wiki");
  if ((await kindOrMissing(fs, wiki)) !== "folder") return "blocked";
  if (path.relative(wiki, await fs.realpath(wiki)) !== "") return "blocked";
  const target = path.join(wiki, id);
  const kind = await kindOrMissing(fs, target);
  if (kind === "missing") return "missing";
  if (kind !== "folder") return "blocked";
  return path.relative(wiki, path.dirname(await fs.realpath(target))) === "" ? "folder" : "blocked";
}

const folderBlocked = (id: string) =>
  new Refused("folder-blocked", `wiki/${id} in the Zaki folder is a file or a link, not a plain folder, so the type was not added. ${UNCHANGED}`);

/**
 * state/ must be the Zaki folder's own state folder by real path (the reader's own rule). Checked again
 * as it is made, just before the write: the reader already refused a state/ that is not its own.
 */
async function stateDirIsOwn(fs: OntologyWriterFs, zakiFolder: string): Promise<string | null | false> {
  const dir = await openStateDir({ zakiFolder, now: () => new Date(), fs }, null, true);
  if (isRefusal(dir)) return false;
  if (dir === null) return null;
  return path.relative(path.join(await fs.realpath(zakiFolder), "state"), await fs.realpath(dir)) === "" ? dir : false;
}

/** Every check before the first write. Returns the full new list of custom types. */
async function checkAdd(zakiFolder: string, candidate: unknown, fs: OntologyWriterFs): Promise<{ type: CustomType; types: CustomType[]; folder: "missing" | "folder" } | Refused> {
  const bad = candidateRefusal(candidate);
  if (bad) return bad;
  const type = candidateSchema.parse(candidate);
  const current = await readOntology(zakiFolder, fs);
  if (current.status === "unreadable") {
    return new Refused(
      "ontology-unreadable",
      `Zaki could not read your list of types (state/${ONTOLOGY_FILE}), so it added nothing rather than lose the types already there. ${UNCHANGED}`,
    );
  }
  if (current.ids.some((id) => id.toLowerCase() === type.id.toLowerCase())) {
    return new Refused("exists", `There is already a type called "${type.id}". ${UNCHANGED}`);
  }
  if (current.custom.length >= MAX_CUSTOM_TYPES) {
    return new Refused("too-many", `Zaki keeps at most ${MAX_CUSTOM_TYPES} types of your own, and you have ${current.custom.length}. ${UNCHANGED}`);
  }
  const types = [...current.custom, type];
  // The whole new file against every ONB-2 rule: the reader must accept what is written.
  if (!parseOntologyFile({ schema: 1, types }, DEFAULT_TYPE_IDS).ok) {
    return new Refused("invalid-id", `The type does not meet Zaki's rules for a type. ${UNCHANGED}`);
  }
  const folder = await typeFolderState(fs, zakiFolder, type.id);
  if (folder === "blocked") return folderBlocked(type.id);
  const page = await setupStatus(zakiFolder, { folders: [], files: [ontologyTemplate(types)] });
  if (page.state !== "ok") return new Refused("page-blocked", `${page.message} The type was not added. ${UNCHANGED}`);
  return { type, types, folder };
}

async function add(zakiFolder: string, candidate: unknown, fs: OntologyWriterFs, io: SetupIo): Promise<AddTypeResult> {
  let checked: Awaited<ReturnType<typeof checkAdd>>;
  try {
    checked = await checkAdd(zakiFolder, candidate, fs);
  } catch (error) {
    return { state: "failed", message: `Zaki could not check the Zaki folder (${errorCode(error)}). ${UNCHANGED}` };
  }
  if (checked instanceof Refused) return refused(checked.reason, checked.message);
  const { type, types } = checked;
  try {
    if (checked.folder === "missing") {
      const wikiFolder = path.join(await fs.realpath(zakiFolder), "wiki", type.id);
      try {
        await fs.mkdirOne(wikiFolder);
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
        // Something took the name since the check: only a plain folder directly under wiki/ will do.
        if ((await typeFolderState(fs, zakiFolder, type.id)) !== "folder") {
          const blocked = folderBlocked(type.id);
          return refused(blocked.reason, blocked.message);
        }
      }
    }
  } catch (error) {
    return { state: "failed", message: `Zaki could not make wiki/${type.id} (${errorCode(error)}). ${UNCHANGED}` };
  }
  try {
    const state = await stateDirIsOwn(fs, zakiFolder);
    if (state === null || state === false) throw Object.assign(new Error("state folder"), { code: "state folder not its own" });
    const text = JSON.stringify(ontologyFileSchema.parse({ schema: 1, types }), null, 2) + "\n";
    await writeWhole({ zakiFolder, now: () => new Date(), fs }, path.join(state, ONTOLOGY_FILE), text);
  } catch (error) {
    return { state: "failed", message: `Zaki made wiki/${type.id} but could not save the type (${errorCode(error)}). The type was not added.` };
  }
  // From here the ontology file holds the type, so every answer is "added"; only the page can fail.
  const pageFailed = (why: string): AddTypeResult => ({
    state: "added",
    type,
    types,
    page: "failed",
    message: `Zaki added the type but could not write ontology.md: ${why} The next setup writes it.`,
  });
  // The page is written from the reader's list, read back from the file just written.
  const written = await readOntology(zakiFolder, fs);
  if (written.status !== "valid" || JSON.stringify(written.custom) !== JSON.stringify(types)) {
    return pageFailed("it could not read the list of types back.");
  }
  const page = await runSetup(zakiFolder, { folders: [], files: [ontologyTemplate(written.custom)] }, io);
  if (page.state !== "ok") return pageFailed(page.message);
  const pageState = page.newBeside.length > 0 ? "new-beside" : page.created.length + page.upgraded.length > 0 ? "written" : "unchanged";
  return { state: "added", type, types: written.custom, page: pageState };
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Adds one custom type (ONB-3, ONB-8's Accept). `zakiFolder` must already be checked by
 * resolveZakiFolder. Never throws.
 */
export function addCustomType(zakiFolder: string, candidate: unknown, deps: OntologyWriterDeps = {}): Promise<AddTypeResult> {
  const run = queue
    .then(() => add(zakiFolder, candidate, deps.fs ?? nodeOntologyWriterFs, deps.io ?? nodeIo))
    .catch((error: unknown): AddTypeResult => ({ state: "failed", message: `Zaki could not add the type (${errorCode(error)}). Run setup to finish.` }));
  queue = run.catch(() => undefined);
  return run;
}
