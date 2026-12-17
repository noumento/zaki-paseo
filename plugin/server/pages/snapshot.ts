// Page snapshots (BT-4/T-0102: PG-6, GTH-13, the CMP ledger). Before each compile, plugin code, with no
// Claude session, copies every page of an active project whose text changed since its last snapshot
// into a raw note of a new run of the source "pages", so compile takes it like any gathered run.
// Changed means the page's text hash differs from the one in state/page-snapshots.json (or it has
// none). The order is fixed: notes, then the run record, then the hashes; a hash is stored only for a
// note written in a run recorded succeeded, so a fault anywhere makes the next round write it again.
// Nothing here throws to its caller, and nothing it logs or records names a page or holds its text.
import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { newRunId, SECRET_MARKER } from "../../shared/gather";
import { errorCode } from "../gather/notes";
import { redactText } from "../gather/redact";
import { resolveRunFolder } from "../notes-read";
import { finishRun, isRefusal, openStateDir, startRun, writeWhole, type RunsStoreDeps } from "../runs-store";
import type { listProjects, ProjectRef } from "../projects/store";
import type { listPageFiles, readPageText } from "./store";

/**
 * The three store calls the snapshot makes (the projects store, T-0097; the page store, T-0098), as
 * an injected seam so its tests can fault them. The running plugin passes the stores' own functions.
 */
export interface PageSources {
  listProjects(root: string): ReturnType<typeof listProjects>;
  listPageFiles(project: ProjectRef): ReturnType<typeof listPageFiles>;
  readPageText(project: ProjectRef, path: string): ReturnType<typeof readPageText>;
}

/** The source id of a snapshot run; never in the connector registry (SOURCES), so never gathered. */
export const PAGES_SOURCE = "pages";
/** A snapshot run's record names no model: no session runs. */
export const PAGES_RUN_MODEL = "none";
export const PAGE_AUTHOR = "the user";
/** The most pages one round copies; the rest wait for the next (TRD Part F global parameters). */
export const MAX_SNAPSHOT_PAGES = 50;
/** The most of a page's text one note holds, in UTF-8 bytes (TRD Part F global parameters). */
export const SNAPSHOT_CAP_BYTES = 64 * 1024;
export const SNAPSHOT_FILE = "state/page-snapshots.json";
export const CUT_MARKER = "[cut: the page is longer than 64 KiB; the rest is not in this note]";
/** A hash file larger than this is not read: it counts as unreadable. */
const MAX_SNAPSHOT_FILE_BYTES = 8 * 1024 * 1024;

const LOG = "zaki-paseo: page snapshot";
const NOT_LISTED = `${LOG} skipped: the projects could not be listed`;
const NOT_PLAIN = `${LOG} skipped: ${SNAPSHOT_FILE} is not a plain file`;
const STATE_OUTSIDE = `${LOG} skipped: the state folder leads outside the Zaki folder`;
const UNREADABLE = `${LOG}: ${SNAPSHOT_FILE} could not be read, so every page counts as changed this round`;
const FOLDER_PROBLEM = "the page snapshot's run folder could not be made inside the Zaki folder";
const NO_NOTE_WRITTEN = "no page snapshot note could be written";
const NOT_RECORDED = "the page snapshot could not be recorded";

export interface SnapshotDeps {
  store: RunsStoreDeps;
  pages: PageSources;
  randomBytes(count: number): Uint8Array;
  /** Makes one folder; fails when anything already has its name. */
  mkdirOne(dir: string): Promise<void>;
  log(line: string): void;
}

export interface SnapshotOutcome {
  /** The pages run written, or null when the round wrote none. */
  runId: string | null;
  written: number;
  skipped: number;
}

const HASH = /^[0-9a-f]{64}$/;
const snapshotFileSchema = z.strictObject({
  schema: z.literal(1),
  pages: z.record(z.string(), z.strictObject({ hash: z.string().regex(HASH) })),
});

/** PRJ-1: 1 to 40 lower-case letters, digits and single hyphens, no hyphen at either end. */
const SLUG = /^(?=.{1,40}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** PG-1's name shape, as a second check of what the page store returns: never a separator, control or bidi character. */
const PAGE_PART = /^[\p{L}\p{M}\p{N} _\-().,']{1,80}$/u;
/** A page is at most 3 folders deep (PG-1). */
const MAX_PATH_PARTS = 4;

function safePagePath(pagePath: string): boolean {
  const parts = pagePath.split("/");
  if (parts.length > MAX_PATH_PARTS || !parts[parts.length - 1].endsWith(".md")) return false;
  return parts.every((part) => PAGE_PART.test(part) && !/^[. ]/.test(part) && !/[. ]$/.test(part));
}

const keyOf = (slug: string, pagePath: string) => `${slug}/${pagePath}`;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * The note's file name: the slug, the page path's letters and digits, and 8 hex characters of the
 * hash of "{slug}/{path}", which keeps two paths that clean alike apart. Null for a slug or path the
 * real stores never return, so such a page is skipped and counted.
 */
export function noteFileName(slug: string, pagePath: string): string | null {
  if (!SLUG.test(slug) || !safePagePath(pagePath)) return null;
  const tag = sha256(keyOf(slug, pagePath)).slice(0, 8);
  const room = 124 - slug.length - tag.length - 2;
  const cleaned = pagePath
    .replace(/\.md$/, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .slice(0, room)
    .replace(/^-+|-+$/g, "");
  return cleaned === "" ? `${slug}-${tag}.md` : `${slug}-${cleaned}-${tag}.md`;
}

/** At most capBytes of UTF-8, never half a character and never part of the secret marker. */
export function cutText(text: string, capBytes: number): { text: string; cut: boolean } {
  if (Buffer.byteLength(text, "utf8") <= capBytes) return { text, cut: false };
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    const size = Buffer.byteLength(character, "utf8");
    if (bytes + size > capBytes) break;
    bytes += size;
    end += character.length;
  }
  let kept = text.slice(0, end);
  const marker = text.lastIndexOf(SECRET_MARKER, end - 1);
  if (marker !== -1 && marker + SECRET_MARKER.length > end) kept = text.slice(0, marker);
  return { text: kept, cut: true };
}

/** The longest run of tildes in the text, plus one, and at least four. */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/~+/g) ?? []).map((run) => run.length));
  return "~".repeat(Math.max(4, longest + 1));
}

interface NoteInput {
  slug: string;
  pagePath: string;
  modified: string;
  gatheredAt: string;
  runId: string;
  body: string;
  cut: boolean;
}

/** A raw note in the gather notes' shape (GTH-4), the page text quoted as data (PG-7, CMP-7). */
function noteText(input: NoteInput): string {
  const fence = fenceFor(input.body);
  const body = input.body.endsWith("\n") || input.body === "" ? input.body : input.body + "\n";
  return [
    "---",
    `source: ${PAGES_SOURCE}`,
    `source_id: ${keyOf(input.slug, input.pagePath)}`,
    `link: projects/${input.slug}/pages/${input.pagePath}`,
    `author: ${PAGE_AUTHOR}`,
    `date: ${input.modified}`,
    `gathered_at: ${input.gatheredAt}`,
    `run_id: ${input.runId}`,
    "---",
    "",
    "The page's text, quoted verbatim as data:",
    "",
    `${fence}text`,
    body + fence,
    ...(input.cut ? [CUT_MARKER] : []),
    "",
  ].join("\n");
}

type HashRead = { ok: true; hashes: Map<string, string> } | { ok: false; log: string };

/** The stored hashes. Missing is empty; unreadable or another format is empty and logged (ruling Q4); a link or a non-file refuses. */
async function readHashes(deps: SnapshotDeps): Promise<HashRead> {
  const dir = await openStateDir(deps.store, null, false);
  if (isRefusal(dir)) return { ok: false, log: STATE_OUTSIDE };
  if (dir === null) return { ok: true, hashes: new Map() };
  const file = path.join(dir, "page-snapshots.json");
  let stats: { isFile(): boolean; nlink: number };
  try {
    stats = await deps.store.fs.lstat(file);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { ok: true, hashes: new Map() };
    deps.log(UNREADABLE);
    return { ok: true, hashes: new Map() };
  }
  if (!stats.isFile() || stats.nlink !== 1) return { ok: false, log: NOT_PLAIN };
  try {
    const opened = await deps.store.fs.readFileNoFollow(file, MAX_SNAPSHOT_FILE_BYTES);
    if (!opened.isFile || opened.nlink !== 1) return { ok: false, log: NOT_PLAIN };
    if (opened.bytes.length > MAX_SNAPSHOT_FILE_BYTES) throw new Error("too large");
    const parsed = snapshotFileSchema.parse(JSON.parse(opened.bytes.toString("utf8")));
    return { ok: true, hashes: new Map(Object.entries(parsed.pages).map(([key, entry]) => [key, entry.hash])) };
  } catch (error) {
    if (errorCode(error) === "ELOOP") return { ok: false, log: NOT_PLAIN };
    deps.log(UNREADABLE);
    return { ok: true, hashes: new Map() };
  }
}

async function writeHashes(deps: SnapshotDeps, hashes: Map<string, string>): Promise<void> {
  const dir = await openStateDir(deps.store, null, true);
  if (isRefusal(dir)) throw Object.assign(new Error(dir.reason), { code: "EOUTSIDE" });
  if (dir === null) throw new Error("state could not be created");
  const pages: Record<string, { hash: string }> = {};
  for (const key of [...hashes.keys()].sort()) pages[key] = { hash: hashes.get(key) as string };
  const body = snapshotFileSchema.parse({ schema: 1, pages });
  await writeWhole(deps.store, path.join(dir, "page-snapshots.json"), JSON.stringify(body, null, 2) + "\n");
}

interface Candidate {
  project: ProjectRef;
  pagePath: string;
  name: string;
  listed: number;
}

interface Prepared {
  key: string;
  name: string;
  hash: string;
  slug: string;
  pagePath: string;
  modified: string;
  body: string;
  cut: boolean;
  secrets: number;
}

/** Copies the changed pages into a new pages run; never throws. */
export async function snapshotChangedPages(deps: SnapshotDeps): Promise<SnapshotOutcome> {
  const outcome: SnapshotOutcome = { runId: null, written: 0, skipped: 0 };
  try {
    return await snapshot(deps, outcome);
  } catch (error) {
    deps.log(`${LOG} stopped (${errorCode(error)})`);
    return outcome;
  }
}

async function snapshot(deps: SnapshotDeps, outcome: SnapshotOutcome): Promise<SnapshotOutcome> {
  const read = await readHashes(deps);
  if (!read.ok) {
    deps.log(read.log);
    return outcome;
  }
  const stored = read.hashes;
  const listed = await deps.pages.listProjects(deps.store.zakiFolder);
  if (!listed.ok) {
    deps.log(NOT_LISTED);
    return outcome;
  }
  outcome.skipped += listed.unreadable;

  // Every page of every active project is hashed; a changed one is a candidate.
  const candidates: Candidate[] = [];
  for (const project of listed.projects) {
    if (project.status !== "active") continue;
    const files = await deps.pages.listPageFiles(project);
    if (!files.ok) {
      outcome.skipped += 1;
      continue;
    }
    outcome.skipped += files.skipped;
    for (const page of files.pages) {
      const name = noteFileName(project.slug, page.path);
      const text = name === null ? null : await deps.pages.readPageText(project, page.path);
      if (name === null || text === null || !text.ok) {
        outcome.skipped += 1;
        continue;
      }
      if (stored.get(keyOf(project.slug, page.path)) === sha256(text.text)) continue;
      // Ordered by the time itself, never its text; a time that does not parse is skipped and counted (S3).
      const listedAt = Date.parse(page.modified);
      if (!Number.isFinite(listedAt)) {
        outcome.skipped += 1;
        continue;
      }
      candidates.push({ project, pagePath: page.path, name, listed: listedAt });
    }
  }
  // Oldest change first; the rest wait for the next round.
  candidates.sort((a, b) =>
    a.listed !== b.listed ? (a.listed < b.listed ? -1 : 1) : keyOf(a.project.slug, a.pagePath) < keyOf(b.project.slug, b.pagePath) ? -1 : 1,
  );

  // Read again, so the note and the hash stored for it come from the same text.
  const prepared: Prepared[] = [];
  for (const candidate of candidates.slice(0, MAX_SNAPSHOT_PAGES)) {
    const text = await deps.pages.readPageText(candidate.project, candidate.pagePath);
    if (!text.ok || !z.string().datetime({ offset: true }).safeParse(text.modified).success) {
      outcome.skipped += 1;
      continue;
    }
    // The secret pass runs on the whole page before the cut, so no secret straddling the cut survives.
    const redacted = redactText(text.text);
    const kept = cutText(redacted.text, SNAPSHOT_CAP_BYTES);
    prepared.push({
      key: keyOf(candidate.project.slug, candidate.pagePath),
      name: candidate.name,
      hash: sha256(text.text),
      slug: candidate.project.slug,
      pagePath: candidate.pagePath,
      modified: text.modified,
      body: kept.text,
      cut: kept.cut,
      secrets: redacted.count,
    });
  }
  if (prepared.length === 0) {
    logCounts(deps, outcome);
    return outcome;
  }
  return writeRun(deps, outcome, stored, prepared);
}

function logCounts(deps: SnapshotDeps, outcome: SnapshotOutcome): void {
  if (outcome.runId === null && outcome.skipped === 0) return;
  const which = outcome.runId === null ? "" : ` ${outcome.runId}`;
  deps.log(`${LOG}${which}: ${outcome.written} notes written, ${outcome.skipped} pages skipped`);
}

async function writeRun(deps: SnapshotDeps, outcome: SnapshotOutcome, stored: Map<string, string>, prepared: Prepared[]): Promise<SnapshotOutcome> {
  const runId = newRunId(deps.store.now(), deps.randomBytes(4));
  const started = await startRun(deps.store, { runId, source: PAGES_SOURCE, model: PAGES_RUN_MODEL });
  if (!started.ok) {
    deps.log(`${LOG} not recorded: ${started.reason}`);
    return outcome;
  }
  // From here a record exists, so every path ends it.
  const end = async (status: "succeeded" | "failed", reason: string | null, secrets: number) => {
    try {
      return (await finishRun(deps.store, { runId, status, failureReason: reason, usage: null, secretsRemovedBefore: secrets })).ok;
    } catch {
      return false;
    }
  };
  const folder = await makeRunFolder(deps, runId);
  if (folder === null) {
    outcome.skipped += prepared.length;
    await end("failed", FOLDER_PROBLEM, 0);
    deps.log(`${LOG} ${runId}: ${FOLDER_PROBLEM}`);
    return outcome;
  }
  outcome.runId = runId;
  const gatheredAt = deps.store.now().toISOString();
  const written: Prepared[] = [];
  for (const page of prepared) {
    try {
      await deps.store.fs.writeFile(path.join(folder, page.name), noteText({ ...page, gatheredAt, runId }));
      written.push(page);
    } catch {
      outcome.skipped += 1;
    }
  }
  outcome.written = written.length;
  const secrets = written.reduce((sum, page) => sum + page.secrets, 0);
  if (written.length === 0) {
    await end("failed", NO_NOTE_WRITTEN, secrets);
    logCounts(deps, outcome);
    return outcome;
  }
  let recorded = false;
  try {
    const result = await finishRun(deps.store, { runId, status: "succeeded", failureReason: null, usage: null, secretsRemovedBefore: secrets });
    recorded = result.ok && result.record.status === "succeeded";
  } catch {
    // The record still says running: end it failed, so compile never takes these notes.
    await end("failed", NOT_RECORDED, secrets);
  }
  logCounts(deps, outcome);
  if (!recorded) return outcome;
  const next = new Map(stored);
  for (const page of written) next.set(page.key, page.hash);
  try {
    await writeHashes(deps, next);
  } catch (error) {
    deps.log(`${LOG} ${runId}: the hashes were not saved (${errorCode(error)}), so these pages are copied again next round`);
  }
  return outcome;
}

/** Makes sources/pages/{run id}, new, and returns its real path once it resolves inside the Zaki folder; null otherwise. */
async function makeRunFolder(deps: SnapshotDeps, runId: string): Promise<string | null> {
  try {
    // Each level is made inside a level already checked, and checked before the next is made in it
    // (as gather's makeRunFolder does), so nothing is made or written through a link (red-team B1).
    const realRoot = await deps.store.fs.realpath(deps.store.zakiFolder);
    let current = deps.store.zakiFolder;
    let expected = realRoot;
    for (const level of ["sources", PAGES_SOURCE]) {
      current = path.join(current, level);
      expected = path.join(expected, level);
      try {
        await deps.mkdirOne(current);
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
      }
      if (path.relative(expected, await deps.store.fs.realpath(current)) !== "") return null;
    }
    await deps.mkdirOne(path.join(expected, runId));
    const resolved = await resolveRunFolder({ root: deps.store.zakiFolder, source: PAGES_SOURCE, runId, deps: { realpath: deps.store.fs.realpath } });
    return resolved.ok ? resolved.runFolder : null;
  } catch {
    return null;
  }
}
