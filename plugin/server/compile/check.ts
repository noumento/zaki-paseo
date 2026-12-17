// The plugin's check of every page a compile touched (BT-2/T-0057: CMP-4, CMP-5, FLD-4). Before the
// session starts the plugin records each page's bytes hash and timeline rows; after the session is
// archived it parses every page whose bytes changed, and checks that every earlier row is still
// there, unchanged and in order. It reads pages only: it never writes, rewrites or deletes one.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { isPageName, WIKI_FOLDER } from "../../shared/brain-names";
import { MAX_BRAIN_PAGE_BYTES, parseBrainPage, TIMELINE_MARKER } from "../../shared/brain-page";
import { MAX_PAGE_REASON_CHARS, type PageProblem } from "../../shared/compile-rpc";
import { errorCode } from "../gather/notes";
import { oneLine } from "../runs-store";
import { versionMarker } from "../templates/registry";

/** What a page in wiki/{type} was before the session: a plain file, or something else by that name. */
export type PageBefore = { kind: "page"; hash: string; rows: string[] | null } | { kind: "other" };

/** What one of COMPILE_FILES was before the session: its bytes hash, absent, or not a plain file. */
export type FileBefore = { kind: "file"; hash: string } | { kind: "absent" } | { kind: "other" };

export interface PageSnapshot {
  /** Keyed by the page's path relative to the Zaki folder, wiki/{type}/{page name}. */
  pages: ReadonlyMap<string, PageBefore>;
  /** Keyed by each of COMPILE_FILES (T-0174). */
  files: ReadonlyMap<string, FileBefore>;
}

export type SnapshotResult = { ok: true; snapshot: PageSnapshot } | { ok: false; message: string };

/** One of COMPILE_FILES that changed and holds a form a viewer would fetch, draw or run (T-0174). */
export interface FileProblem {
  file: string;
  reason: string;
}

export type PageCheck = { ok: true; written: string[]; invalid: PageProblem[]; files: FileProblem[] } | { ok: false; reason: string };

export const ROWS_CHANGED_REASON = "an earlier timeline row was changed, removed or moved";
export const ROWS_UNKNOWN_REASON = "its earlier timeline could not be read, so the change cannot be checked";
export const REMOVED_REASON = "the page was removed";
export const NOT_PLAIN_REASON = "the page is not a plain file";
export const TOO_LARGE_REASON = "the page is over 256 KiB, so Zaki did not read it";
export const IMAGE_REASON = "the page holds an image, which a Markdown viewer would fetch from the internet";
export const HTML_REASON = "the page holds HTML, which a Markdown viewer would draw";
export const LINK_REASON = "the page holds a link that is not a web address";

export const NOT_PLAIN_FILE_REASON = "the file is not a plain file";
export const FILE_TOO_LARGE_REASON = "the file is over 1 MiB, so Zaki did not read it";

// ---- BT-5d/T-0174 (CMP-4, FLD-4, PG-5): no image, raw HTML or non-web link on what compile writes. ----
// Paseo's own Markdown viewer fetches remote images, draws raw HTML and shows a link of any scheme (T-0096).
// The check refuses each form and never rewrites a page. It errs towards refusing: a form it cannot be sure
// a viewer shows as plain text is refused, inside backticks or a code block as anywhere else (the Human's
// pre-commit ruling, 2026-12-07). A bare email address is allowed (frontmatter holds them): a viewer may make it
// a mail link, which only opens his own mail program.

/** The other files compile writes, checked for the same forms when their bytes changed (T-0174). */
export const COMPILE_FILES: readonly string[] = ["index.md", "wiki/more.md", "wiki/duplicates.md"];
const MAX_COMPILE_FILE_BYTES = 1024 * 1024;

const IMAGE_OPENER = /!\[/;
// Any raw HTML: an open or closing tag, a comment, a declaration or processing instruction, and an
// autolink such as <javascript:x>.
const HTML_OPENER = /<[A-Za-z/!?]/;
const LINK_START = /\]\(\s*/g;
const WEB_ADDRESS_AT = /https?:\/\//iy;
// The characters of a relative destination such as ../person/ada.md: no scheme, entity or escape fits in it.
const RELATIVE_RUN_AT = /[A-Za-z0-9._~/#?=%+-]*/y;
const REFERENCE_DEFINITION = /\]:/;
const SCHEME_CHARACTER = /[A-Za-z0-9+.-]/;
const BARE_MAIL_SCHEME = /\b(?:mailto|xmpp):/i;
// What may stand right before "//" in a web address or a relative path: a letter, digit, colon or slash.
const BEFORE_DOUBLE_SLASH = /[A-Za-z0-9:/]/;

/**
 * Whether each inline link destination is a web address or a plain relative path. Each scan stops at the
 * first character a relative path may not hold, so the whole check stays linear in the page's length.
 */
function linksAreWeb(text: string): boolean {
  for (const match of text.matchAll(LINK_START)) {
    let at = (match.index ?? 0) + match[0].length;
    const pointed = text[at] === "<";
    if (pointed) at++;
    WEB_ADDRESS_AT.lastIndex = at;
    if (WEB_ADDRESS_AT.test(text)) continue;
    RELATIVE_RUN_AT.lastIndex = at;
    RELATIVE_RUN_AT.test(text);
    const stop = text[RELATIVE_RUN_AT.lastIndex];
    if (stop === undefined) continue;
    if (pointed ? stop !== ">" : !/[\s)]/.test(stop)) return false;
  }
  return true;
}

/** Whether every bare "scheme://" in the text is a web address (or has no scheme), and no bare mail scheme. */
function bareLinksAreWeb(text: string): boolean {
  for (let at = text.indexOf("://"); at !== -1; at = text.indexOf("://", at + 3)) {
    let start = at;
    while (start > 0 && SCHEME_CHARACTER.test(text[start - 1])) start--;
    const scheme = text.slice(start, at).toLowerCase();
    if (scheme !== "" && scheme !== "http" && scheme !== "https") return false;
  }
  return !BARE_MAIL_SCHEME.test(text);
}

/**
 * Whether no "//" starts an address: a link to "//host" or bare "//host" takes the scheme of the page the viewer
 * loaded, which may be a file share on Windows (red-team rounds 3 and 4, S1; orchestrator's pre-commit ruling).
 * This also covers a link's address, which follows "(", "<" or a space.
 */
function noSchemeRelativeAddress(text: string): boolean {
  for (let at = text.indexOf("//"); at !== -1; at = text.indexOf("//", at + 2)) {
    if (at === 0 || !BEFORE_DOUBLE_SLASH.test(text[at - 1])) return false;
  }
  return true;
}

// A viewer ends a line at CRLF, LF or a lone CR (red-team round 1, B1).
const LINE_BREAK = /\r\n|\r|\n/;

/**
 * The reason a text a compile wrote holds an image, raw HTML or a link that is not a web address, or null.
 * `earlierRows` are timeline rows the page held before the run: CMP-5 keeps the session from changing them, so
 * they are not judged again (Q2 ruling).
 */
export function unsafeMarkup(text: string, earlierRows: readonly string[] = []): string | null {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const earlier = earlierRowLines(lines, earlierRows);
  const judged = lines.filter((_line, i) => !earlier[i]).join("\n");
  if (IMAGE_OPENER.test(judged)) return IMAGE_REASON;
  if (HTML_OPENER.test(judged)) return HTML_REASON;
  if (!linksAreWeb(judged)) return LINK_REASON;
  if (REFERENCE_DEFINITION.test(judged)) return LINK_REASON;
  if (!bareLinksAreWeb(judged)) return LINK_REASON;
  if (!noSchemeRelativeAddress(judged)) return LINK_REASON;
  return null;
}

/** For each line, whether it is a timeline row the page held before the run, matched in order as CMP-5 matches. */
function earlierRowLines(lines: readonly string[], earlier: readonly string[]): boolean[] {
  const marker = lines.indexOf(TIMELINE_MARKER);
  let next = 0;
  return lines.map((line, i) => {
    if (marker === -1 || i <= marker || next >= earlier.length || line !== earlier[next]) return false;
    next++;
    return true;
  });
}

/**
 * The file's text without its first line when that line is exactly the version marker setup wrote for this
 * file (FLD-3): an HTML comment of fixed words that fetches and draws nothing (red-team round 1, B2).
 */
function withoutOwnMarker(rel: string, text: string): string {
  const body = text.replace(/^\uFEFF/, "");
  const lineEnd = body.search(LINE_BREAK);
  const first = lineEnd === -1 ? body : body.slice(0, lineEnd);
  const version = /^<!-- zaki-template: .+ v([1-9][0-9]{0,5}) -->$/.exec(first)?.[1];
  if (version === undefined || first !== versionMarker(rel, Number(version))) return text;
  return lineEnd === -1 ? "" : body.slice(lineEnd);
}

/** The non-blank lines after a page's first "## Timeline" line, as written (CMP-5). */
export function timelineLines(text: string): string[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const marker = lines.indexOf(TIMELINE_MARKER);
  if (marker === -1) return [];
  return lines.slice(marker + 1).filter((line) => line.trim() !== "");
}

/** Whether every earlier row is still present, unchanged and in order among the new rows. */
export function earlierRowsKept(before: readonly string[], after: readonly string[]): boolean {
  let next = 0;
  for (const row of after) {
    if (next < before.length && row === before[next]) next++;
  }
  return next === before.length;
}

/** A page as it is now: its kind, and for a plain file its hash and size. */
type PageNow = { kind: "page"; hash: string; size: number } | { kind: "other" };

function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

async function pageNow(file: string): Promise<PageNow> {
  // lstat never follows a link: a link, or a file with a second name, is not a plain page.
  const stats = await lstat(file);
  if (!stats.isFile() || stats.nlink !== 1) return { kind: "other" };
  return { kind: "page", hash: await hashFile(file), size: stats.size };
}

/** Whether two real paths name the same folder. */
const samePath = (a: string, b: string) => path.relative(a, b) === "";

type FolderList = { ok: true; names: Map<string, string[]> } | { ok: false; folder: string; why: "not_plain" | string };

/**
 * Lists the page-named entries of each wiki/{type} folder. A missing folder has no pages; a folder
 * that is a link or resolves anywhere but its own place in the Zaki folder is refused.
 */
async function listPageNames(zakiFolder: string, types: readonly string[]): Promise<FolderList> {
  const names = new Map<string, string[]>();
  const realRoot = await realpath(zakiFolder);
  const folders = [WIKI_FOLDER, ...types.map((type) => `${WIKI_FOLDER}/${type}`)];
  for (const rel of folders) {
    const dir = path.join(zakiFolder, ...rel.split("/"));
    try {
      const stats = await lstat(dir);
      // lstat never follows a link, so a linked folder is not a directory here; the real-path check
      // also covers a folder reached some other way (a Windows junction).
      if (!stats.isDirectory()) return { ok: false, folder: rel, why: "not_plain" };
      if (!samePath(path.join(realRoot, ...rel.split("/")), await realpath(dir))) return { ok: false, folder: rel, why: "not_plain" };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        if (rel === WIKI_FOLDER) return { ok: true, names };
        continue;
      }
      return { ok: false, folder: rel, why: errorCode(error) };
    }
    if (rel === WIKI_FOLDER) continue;
    try {
      names.set(rel, (await readdir(dir)).filter(isPageName).sort());
    } catch (error) {
      return { ok: false, folder: rel, why: errorCode(error) };
    }
  }
  return { ok: true, names };
}

async function fileBefore(file: string): Promise<FileBefore> {
  try {
    const now = await pageNow(file);
    return now.kind === "page" ? { kind: "file", hash: now.hash } : now;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    throw error;
  }
}

/** The problem with one of COMPILE_FILES after the session, or null when it is absent, unchanged or clean. */
async function judgeFile(file: string, rel: string, before: FileBefore | undefined): Promise<string | null> {
  let now: PageNow;
  try {
    now = await pageNow(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (now.kind === "other") return before?.kind === "other" ? null : NOT_PLAIN_FILE_REASON;
  if (before?.kind === "file" && before.hash === now.hash) return null;
  if (now.size > MAX_COMPILE_FILE_BYTES) return FILE_TOO_LARGE_REASON;
  return unsafeMarkup(withoutOwnMarker(rel, await readFile(file, "utf8")));
}

/** Records each page's bytes hash and timeline rows before the session starts. */
export async function snapshotPages(zakiFolder: string, types: readonly string[]): Promise<SnapshotResult> {
  const pages = new Map<string, PageBefore>();
  const files = new Map<string, FileBefore>();
  let current = WIKI_FOLDER;
  try {
    const listed = await listPageNames(zakiFolder, types);
    if (!listed.ok) {
      return {
        ok: false,
        message:
          listed.why === "not_plain"
            ? `Compile is off: ${listed.folder} in the Zaki folder is not a plain folder.`
            : `Compile is off: Zaki could not read ${listed.folder} in the Zaki folder (${listed.why}).`,
      };
    }
    for (const [folder, names] of listed.names) {
      for (const name of names) {
        current = `${folder}/${name}`;
        const file = path.join(zakiFolder, ...current.split("/"));
        const now = await pageNow(file);
        if (now.kind === "other") {
          pages.set(current, now);
          continue;
        }
        // A page too large to be valid keeps no rows: if it changes, its earlier rows cannot be checked.
        const rows = now.size <= MAX_BRAIN_PAGE_BYTES ? timelineLines(await readFile(file, "utf8")) : null;
        pages.set(current, { kind: "page", hash: now.hash, rows });
      }
    }
    for (const rel of COMPILE_FILES) {
      current = rel;
      files.set(rel, await fileBefore(path.join(zakiFolder, ...rel.split("/"))));
    }
  } catch (error) {
    return { ok: false, message: `Compile is off: Zaki could not read ${current} in the Zaki folder (${errorCode(error)}).` };
  }
  return { ok: true, snapshot: { pages, files } };
}

/** The problem with one page that changed, or null when it is valid and kept its earlier rows. */
async function judgeChanged(file: string, type: string, now: { size: number }, before: PageBefore | undefined): Promise<string | null> {
  if (now.size > MAX_BRAIN_PAGE_BYTES) return TOO_LARGE_REASON;
  const text = await readFile(file, "utf8");
  const parsed = parseBrainPage(text, type);
  if (!parsed.ok) return parsed.reason;
  if (before === undefined) return unsafeMarkup(text);
  if (before.kind !== "page" || before.rows === null) return ROWS_UNKNOWN_REASON;
  const after = parsed.page.timeline.map((row) => row.line);
  if (!earlierRowsKept(before.rows, after)) return ROWS_CHANGED_REASON;
  // Rows the page held before the run are not judged again: CMP-5 keeps the session from changing them.
  return unsafeMarkup(text, before.rows);
}

/** Parses every page whose bytes changed since the snapshot and checks its earlier rows. */
export async function checkPages(zakiFolder: string, types: readonly string[], before: PageSnapshot): Promise<PageCheck> {
  const written: string[] = [];
  const invalid: PageProblem[] = [];
  let listed: FolderList;
  try {
    listed = await listPageNames(zakiFolder, types);
  } catch (error) {
    return { ok: false, reason: `Zaki could not read the wiki folder after the compile (${errorCode(error)})` };
  }
  if (!listed.ok) {
    return {
      ok: false,
      reason:
        listed.why === "not_plain"
          ? `${listed.folder} in the Zaki folder is not a plain folder after the compile`
          : `Zaki could not read ${listed.folder} after the compile (${listed.why})`,
    };
  }
  const seen = new Set<string>();
  for (const [folder, names] of listed.names) {
    const type = folder.slice(WIKI_FOLDER.length + 1);
    for (const name of names) {
      const rel = `${folder}/${name}`;
      seen.add(rel);
      const file = path.join(zakiFolder, ...rel.split("/"));
      const old = before.pages.get(rel);
      let problem: string | null;
      try {
        const now = await pageNow(file);
        if (now.kind === "other") {
          // Something that was already not a plain page and still is not was not written by this run.
          if (old?.kind !== "other") invalid.push({ page: rel, reason: NOT_PLAIN_REASON });
          continue;
        }
        if (old?.kind === "page" && old.hash === now.hash) continue;
        written.push(rel);
        problem = await judgeChanged(file, type, now, old);
      } catch (error) {
        problem = `the page could not be read (${errorCode(error)})`;
      }
      // A parser reason can quote text the session wrote (an unknown key), so it is cut to what the
      // record keeps; an uncut one would fail the record's own check and leave the run unrecorded.
      if (problem !== null) invalid.push({ page: rel, reason: oneLine(problem, MAX_PAGE_REASON_CHARS) });
    }
  }
  for (const rel of before.pages.keys()) {
    if (!seen.has(rel)) invalid.push({ page: rel, reason: REMOVED_REASON });
  }
  invalid.sort((a, b) => (a.page < b.page ? -1 : a.page > b.page ? 1 : 0));
  const files: FileProblem[] = [];
  for (const rel of COMPILE_FILES) {
    let problem: string | null;
    try {
      problem = await judgeFile(path.join(zakiFolder, ...rel.split("/")), rel, before.files.get(rel));
    } catch (error) {
      problem = `the file could not be read (${errorCode(error)})`;
    }
    if (problem !== null) files.push({ file: rel, reason: problem });
  }
  return { ok: true, written, invalid, files };
}

/** The run's failure reason for invalid pages and files, naming each page or file and why. */
export function invalidPagesReason(invalid: readonly PageProblem[], files: readonly FileProblem[] = []): string {
  const parts: string[] = [];
  if (invalid.length > 0 || files.length === 0) {
    parts.push(`invalid pages: ${invalid.length} (${invalid.map((p) => `${p.page}: ${p.reason}`).join("; ")})`);
  }
  if (files.length > 0) parts.push(`invalid files: ${files.length} (${files.map((f) => `${f.file}: ${f.reason}`).join("; ")})`);
  return parts.join("; ");
}
