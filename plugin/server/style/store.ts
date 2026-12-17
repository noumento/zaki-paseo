// The style store (BT-5h/T-0224: STY-1, FLD-2). The plugin is the only writer of know-how/style.md and
// know-how/style/people/{slug}.md (sessions are denied edits there by the shared settings file, version 6, T-0222).
// know-how/, style/ and people/ must each be a real folder whose real path is exactly where the store named it (no
// link at any level); each file must be a plain file with no other name, its name in exactly that letter case, at
// most the cap, whose text reads back whole. A people file is written only when its slug names an existing person
// page, read through the brain page reader. After every write the People index is rebuilt from the people files
// present, so it never names a file that does not exist. The store checks the citations' SHAPE only: whether a cited
// id exists is the learning check's job (T-0228). Every write runs under one lock, one at a time.
import { constants, promises as fsp } from "node:fs";
import path from "node:path";
import {
  emptyStyleSections,
  isStylePersonSlug,
  isStyleSectionText,
  parsePeopleFile,
  parseStyleFile,
  type PeopleFile,
  serializePeopleFile,
  serializeStyleFile,
  STYLE_CAPS,
  STYLE_LEARNED_SECTIONS,
  type StyleFile,
  type StyleLearnedSection,
  type StyleSections,
} from "../../shared/style";
import { readBrainPageFile } from "../brain/pages-read";
import { errorCode } from "../gather/notes";
import { readCapped, realpathOrNull } from "../notes-read";
import { isFullPath, isLoneFileOrMissing, isNamedInside, type WriteCheckFs } from "../permission-checks";
import { writeWhole } from "../runs-store";
import { childFolder, isOwnName, nodeTaskTypeStoreDeps, type TaskTypeStoreDeps } from "../task-types/store";

const KNOW_HOW = "know-how";
const STYLE = "style";
const PEOPLE = "people";
const STYLE_FILE_NAME = "style.md";
const PAGE_SUFFIX = ".md";
const PERSON_TYPE = "person";

export const STYLE_REFUSALS = [
  "bad-shape",
  "invalid",
  "outside-zaki-folder",
  "not-found",
  "not-a-plain-file",
  "too-large",
  "not-a-style-file",
  "no-person-page",
  "too-many-people",
  "index-out-of-date",
  "unreadable",
  "unwritable",
] as const;

export interface StyleRefusal {
  ok: false;
  reason: (typeof STYLE_REFUSALS)[number];
  code?: string;
}

/** The file operations the store uses: the task type store's, so the same fakes fault one call. */
export type StyleStoreDeps = TaskTypeStoreDeps;
export const nodeStyleStoreDeps: StyleStoreDeps = nodeTaskTypeStoreDeps;

type StyleResult = { ok: true; style: StyleFile } | StyleRefusal;

// Read-only, never following a link in the last part, never waiting on a pipe (as the task type store reads).
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

const refuse = (reason: StyleRefusal["reason"]): StyleRefusal => ({ ok: false, reason });
const failed = (reason: "unreadable" | "unwritable", error: unknown): StyleRefusal => ({ ok: false, reason, code: errorCode(error) });

let queue: Promise<unknown> = Promise.resolve();

/** Runs every write of the style file and the people files one at a time in this process. */
function withStyleLock<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

/** The real know-how/, style/ and people/ folders; a level that does not exist is null, and so is every one below. */
type Folders = { ok: true; knowHow: string | null; people: string | null } | StyleRefusal;

/** childFolder refuses only a link ("outside-zaki-folder") or a non-folder ("not-found"); its reason is kept. */
const folderRefusal = (refusal: { reason: string }): StyleRefusal => refuse(refusal.reason === "outside-zaki-folder" ? "outside-zaki-folder" : "not-found");

async function styleFolders(root: string, create: boolean, deps: StyleStoreDeps): Promise<Folders> {
  // path.join turns a leading "//" into "/" on macOS and Linux, so the folder's own text is checked first.
  if (!isFullPath(root) || !isNamedInside(root, [root])) return refuse("outside-zaki-folder");
  const realRoot = await realpathOrNull(deps.fs.realpath, root);
  if (realRoot === null) return { ok: true, knowHow: null, people: null };
  const knowHow = await childFolder(realRoot, KNOW_HOW, create, deps);
  if (!knowHow.ok) return folderRefusal(knowHow);
  if (knowHow.folder === null) return { ok: true, knowHow: null, people: null };
  const style = await childFolder(knowHow.folder, STYLE, create, deps);
  if (!style.ok) return folderRefusal(style);
  if (style.folder === null) return { ok: true, knowHow: knowHow.folder, people: null };
  const people = await childFolder(style.folder, PEOPLE, create, deps);
  if (!people.ok) return folderRefusal(people);
  return { ok: true, knowHow: knowHow.folder, people: people.folder };
}

/** One file's text in a real folder: null when it does not exist; refused unless a plain file with no other name. */
async function readPlain(folder: string, fileName: string, deps: StyleStoreDeps): Promise<{ ok: true; text: string | null } | StyleRefusal> {
  const file = path.join(folder, fileName);
  try {
    if (!(await isOwnName(folder, fileName, deps))) return refuse("not-a-plain-file");
    let checked: Awaited<ReturnType<WriteCheckFs["lstat"]>>;
    try {
      checked = await deps.check.lstat(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, text: null };
      throw error;
    }
    if (!checked.isFile() || checked.nlink !== 1) return refuse("not-a-plain-file");
    let handle: fsp.FileHandle;
    try {
      handle = await deps.open(file, READ_FLAGS);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return { ok: true, text: null };
      // A link swapped in after the check: O_NOFOLLOW refuses to open it.
      if (code === "ELOOP") return refuse("not-a-plain-file");
      throw error;
    }
    try {
      // The file opened must still be a plain file with no other name.
      const opened = await handle.stat();
      if (!opened.isFile() || opened.nlink !== 1) return refuse("not-a-plain-file");
      const read = await readCapped(handle, STYLE_CAPS.fileBytes);
      if (read.truncated) return refuse("too-large");
      return { ok: true, text: read.text };
    } finally {
      await handle.close();
    }
  } catch (error) {
    return failed("unreadable", error);
  }
}

/** Writes text whole at a name in a real folder, over nothing or a plain file with no other name. */
async function writePlain(root: string, folder: string, fileName: string, text: string, deps: StyleStoreDeps): Promise<{ ok: true } | StyleRefusal> {
  const target = path.join(folder, fileName);
  try {
    if (!(await isOwnName(folder, fileName, deps))) return refuse("not-a-plain-file");
    if (!(await isLoneFileOrMissing(target, deps.check))) return refuse("not-a-plain-file");
  } catch (error) {
    return failed("unwritable", error);
  }
  try {
    await writeWhole({ zakiFolder: root, now: () => new Date(), fs: deps.fs }, target, text);
    return { ok: true };
  } catch (error) {
    return failed("unwritable", error);
  }
}

/** The style file in the real know-how folder: null when there is none; refused when it does not read back whole. */
async function readStyleIn(knowHow: string, deps: StyleStoreDeps): Promise<{ ok: true; style: StyleFile | null } | StyleRefusal> {
  const read = await readPlain(knowHow, STYLE_FILE_NAME, deps);
  if (!read.ok) return read;
  if (read.text === null) return { ok: true, style: null };
  const parsed = parseStyleFile(read.text);
  return parsed.ok ? { ok: true, style: parsed.style } : refuse("not-a-style-file");
}

/** One people file in the real people folder, which must name its own slug. */
async function readPeopleIn(people: string, slug: string, deps: StyleStoreDeps): Promise<{ ok: true; file: PeopleFile | null } | StyleRefusal> {
  const read = await readPlain(people, slug + PAGE_SUFFIX, deps);
  if (!read.ok) return read;
  if (read.text === null) return { ok: true, file: null };
  const parsed = parsePeopleFile(read.text);
  return parsed.ok && parsed.file.slug === slug ? { ok: true, file: parsed.file } : refuse("not-a-style-file");
}

/** Code-unit order, never locale order. */
const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

/** The slugs of every people file that reads whole, sorted, and a count of every other entry, never named. */
async function listIn(people: string | null, deps: StyleStoreDeps): Promise<{ slugs: string[]; unparsed: number; entries: string[] }> {
  if (people === null) return { slugs: [], unparsed: 0, entries: [] };
  const entries = await deps.fs.readdir(people);
  const slugs: string[] = [];
  let unparsed = 0;
  for (const name of entries) {
    const slug = name.endsWith(PAGE_SUFFIX) ? name.slice(0, -PAGE_SUFFIX.length) : "";
    const read = isStylePersonSlug(slug) ? await readPeopleIn(people, slug, deps) : null;
    if (read === null || !read.ok || read.file === null) {
      unparsed += 1;
      continue;
    }
    slugs.push(slug);
  }
  slugs.sort(cmp);
  return { slugs, unparsed, entries };
}

/**
 * Writes the style file: the learned sections given, and the People index from the people files present, leaving out
 * `leaving` (a file about to be deleted, so the index never names it once the delete is done).
 */
async function writeStyleIn(root: string, knowHow: string, people: string | null, sections: StyleSections, deps: StyleStoreDeps, leaving?: string): Promise<StyleResult> {
  let style: StyleFile;
  let text: string;
  try {
    style = { sections, people: (await listIn(people, deps)).slugs.filter((slug) => slug !== leaving) };
  } catch (error) {
    return failed("unreadable", error);
  }
  try {
    text = serializeStyleFile(style);
  } catch {
    return refuse("invalid");
  }
  const written = await writePlain(root, knowHow, STYLE_FILE_NAME, text, deps);
  return written.ok ? { ok: true, style } : written;
}

/** Resolves the folders (made when `create`) and reads the style file, under the lock; then runs `work`. */
async function withStyle<T>(
  root: string,
  create: boolean,
  deps: StyleStoreDeps,
  work: (found: { knowHow: string; people: string | null; current: StyleSections }) => Promise<T | StyleRefusal>,
): Promise<T | StyleRefusal> {
  return withStyleLock(async (): Promise<T | StyleRefusal> => {
    let folders: Folders;
    try {
      folders = await styleFolders(root, create, deps);
    } catch (error) {
      return failed(create ? "unwritable" : "unreadable", error);
    }
    if (!folders.ok) return folders;
    if (folders.knowHow === null) return refuse("not-found");
    const current = await readStyleIn(folders.knowHow, deps);
    if (!current.ok) return current;
    return work({ knowHow: folders.knowHow, people: folders.people, current: current.style?.sections ?? emptyStyleSections() });
  });
}

/** STY-1 (T-0228 calls it): replaces each given learned section whole, keeps the others, rebuilds the People index. */
export async function replaceStyleSections(
  root: string,
  sections: Partial<Record<StyleLearnedSection, string>>,
  deps: StyleStoreDeps = nodeStyleStoreDeps,
): Promise<StyleResult> {
  const keys = Object.keys(sections);
  const learned = STYLE_LEARNED_SECTIONS as readonly string[];
  if (!keys.every((key) => learned.includes(key) && typeof sections[key as StyleLearnedSection] === "string" && isStyleSectionText(sections[key as StyleLearnedSection] as string))) {
    return refuse("invalid");
  }
  return withStyle(root, true, deps, ({ knowHow, people, current }) => writeStyleIn(root, knowHow, people, { ...current, ...sections }, deps));
}

/**
 * STY-1 (T-0228 calls it): writes one person's file whole, only when the slug names an existing person page and,
 * for a new file, fewer than the cap are present; then rebuilds the People index (making the style file if needed).
 */
export async function writePeopleFile(root: string, slug: string, text: string, deps: StyleStoreDeps = nodeStyleStoreDeps): Promise<StyleResult> {
  if (!isStylePersonSlug(slug)) return refuse("bad-shape");
  let body: string;
  try {
    body = serializePeopleFile({ slug, text });
  } catch {
    return refuse("invalid");
  }
  return withStyle(root, true, deps, async ({ knowHow, people, current }) => {
    const page = await readBrainPageFile({ root, type: PERSON_TYPE, name: slug + PAGE_SUFFIX, capBytes: 0 });
    if (!page.ok) return page.reason === "unreadable" ? { ok: false, reason: "unreadable", code: page.code } : refuse("no-person-page");
    if (people === null) return refuse("not-found");
    const fileName = slug + PAGE_SUFFIX;
    let entries: string[];
    try {
      entries = await deps.fs.readdir(people);
    } catch (error) {
      return failed("unreadable", error);
    }
    // Every entry that could be a people file counts against the cap, whether or not it reads whole.
    const pages = entries.filter((name) => name.toLowerCase().endsWith(PAGE_SUFFIX));
    if (!pages.includes(fileName) && pages.length >= STYLE_CAPS.people) return refuse("too-many-people");
    const written = await writePlain(root, people, fileName, body, deps);
    if (!written.ok) return written;
    return writeStyleIn(root, knowHow, people, current, deps);
  });
}

/**
 * Deletes one person's file (only the plugin does). The index without it is written FIRST and the file deleted after,
 * so a failure leaves at worst a file the index does not name, never an index naming a file that is gone (rt1 B1).
 * Answers removed: false when there is none.
 */
export async function removePeopleFile(
  root: string,
  slug: string,
  deps: StyleStoreDeps = nodeStyleStoreDeps,
): Promise<{ ok: true; removed: boolean; style: StyleFile } | StyleRefusal> {
  if (!isStylePersonSlug(slug)) return refuse("bad-shape");
  return withStyle(root, false, deps, async ({ knowHow, people, current }) => {
    if (people !== null) {
      const fileName = slug + PAGE_SUFFIX;
      const file = path.join(people, fileName);
      try {
        if (!(await isOwnName(people, fileName, deps))) return refuse("not-a-plain-file");
        let checked: Awaited<ReturnType<WriteCheckFs["lstat"]>> | null = null;
        try {
          checked = await deps.check.lstat(file);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        if (checked !== null && (!checked.isFile() || checked.nlink !== 1)) return refuse("not-a-plain-file");
        if (checked !== null) {
          const indexed = await writeStyleIn(root, knowHow, people, current, deps, slug);
          if (!indexed.ok) return indexed;
          await deps.fs.unlink(file);
          return { ok: true, removed: true, style: indexed.style };
        }
      } catch (error) {
        return failed("unwritable", error);
      }
    }
    const style = await writeStyleIn(root, knowHow, people, current, deps);
    return style.ok ? { ok: true, removed: false, style: style.style } : style;
  });
}

/**
 * STY-1 (T-0233, T-0234): the style file read whole, or null when there is none yet. Refused as index-out-of-date
 * when its People index is not exactly the people files present (a file added or deleted outside the store), so a
 * reader is never pointed at a file that does not exist (rt1 B1); the store's next write rebuilds the index.
 */
export async function readStyle(root: string, deps: StyleStoreDeps = nodeStyleStoreDeps): Promise<{ ok: true; style: StyleFile | null } | StyleRefusal> {
  try {
    const folders = await styleFolders(root, false, deps);
    if (!folders.ok) return folders;
    if (folders.knowHow === null) return { ok: true, style: null };
    const read = await readStyleIn(folders.knowHow, deps);
    if (!read.ok || read.style === null) return read;
    const present = (await listIn(folders.people, deps)).slugs;
    if (present.join("\n") !== read.style.people.join("\n")) return refuse("index-out-of-date");
    return read;
  } catch (error) {
    return failed("unreadable", error);
  }
}

/** STY-1 (T-0234): one person's file read whole. */
export async function readPeopleFile(root: string, slug: string, deps: StyleStoreDeps = nodeStyleStoreDeps): Promise<{ ok: true; file: PeopleFile } | StyleRefusal> {
  if (!isStylePersonSlug(slug)) return refuse("bad-shape");
  try {
    const folders = await styleFolders(root, false, deps);
    if (!folders.ok) return folders;
    if (folders.people === null) return refuse("not-found");
    const read = await readPeopleIn(folders.people, slug, deps);
    if (!read.ok) return read;
    return read.file === null ? refuse("not-found") : { ok: true, file: read.file };
  } catch (error) {
    return failed("unreadable", error);
  }
}

/** Every people file that reads whole, in slug order, and a count of every other entry, never named. */
export async function listPeopleFiles(root: string, deps: StyleStoreDeps = nodeStyleStoreDeps): Promise<{ ok: true; slugs: string[]; unparsed: number } | StyleRefusal> {
  try {
    const folders = await styleFolders(root, false, deps);
    if (!folders.ok) return folders;
    const { slugs, unparsed } = await listIn(folders.people, deps);
    return { ok: true, slugs, unparsed };
  } catch (error) {
    return failed("unreadable", error);
  }
}
