// Brain health (BT-2/T-0060: CMP-10), worked out by plugin code after each compile; no session runs.
// A page is stale when its frontmatter's updated date is missing or older than its newest timeline
// row; an orphan when no other page, index.md or wiki/more.md links to it (links anywhere on a page,
// timeline rows included, as the orchestrator ruled on 2026-12-03); it has an open conflict on each
// line carrying the conflict marker where the page parser counts it. Pages are read only through the
// brain reader's checks (real path directly in wiki/{type}, no link, one name); anything else in a
// type folder, and any page that does not read whole or parse, is skipped and counted.
import { promises as fsp } from "node:fs";
import path from "node:path";
import { type BrainHealth, brainHealthSchema } from "../../shared/brain-health";
import { INDEX_FILE, INDEX_OVERFLOW_FILE, isPageName, WIKI_FOLDER } from "../../shared/brain-names";
import { CONFLICT_MARKER, MAX_BRAIN_PAGE_BYTES, parseBrainPage, TIMELINE_MARKER } from "../../shared/brain-page";
import { isBrainPagePath } from "../../shared/compile-rpc";
import { isRefusal, nodeStoreFs, openStateDir, writeWhole, type RunsStoreDeps, type StoreFs, type StoreRefusal } from "../runs-store";
import { readBrainPageFile, resolveTypeFolder } from "./pages-read";

/** The most pages one compile is handed to fix; the rest wait for a later compile. */
export const MAX_PAGES_TO_FIX = 20;
/** The most bytes of index.md or wiki/more.md read for links, and of state/health.json read back. */
const MAX_INDEX_BYTES = 1024 * 1024;
const HEALTH_FILE_NAME = "health.json";

// As the page parser's link scan: a label holds no bracket and a target no parenthesis, so the scan
// stays linear on a line of brackets.
const MARKDOWN_LINK = /\[[^[\]\n]*\]\(([^()\s]+)\)/g;

/**
 * The brain pages a file links to. `from` is the folder of the linking file relative to the Zaki
 * folder, with forward slashes. Only a relative link that resolves to wiki/{type}/{page name} counts.
 */
export function linkedPages(text: string, from: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(MARKDOWN_LINK)) {
    const target = match[1].split("#")[0].split("?")[0];
    // A scheme (https:, file:, C:), a rooted path or a backslash is never a relative brain link.
    if (target === "" || target.includes(":") || target.includes("\\") || target.startsWith("/")) continue;
    const resolved = path.posix.normalize(path.posix.join(from, target));
    if (isBrainPagePath(resolved)) found.add(resolved);
  }
  return [...found];
}

/** Each line number (from 1) carrying the conflict marker between the frontmatter and the timeline,
 * leaving out a first "# " title line, as the page parser counts conflicts. */
function conflictLines(text: string): number[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const close = lines.indexOf("---", 1);
  const timeline = lines.indexOf(TIMELINE_MARKER, close + 1);
  if (close === -1 || timeline === -1) return [];
  const first = lines.findIndex((line, i) => i > close && line.trim() !== "");
  const found: number[] = [];
  for (let i = close + 1; i < timeline; i++) {
    if (i === first && /^# /.test(lines[i])) continue;
    if (lines[i].includes(CONFLICT_MARKER)) found.push(i + 1);
  }
  return found;
}

/** A plain file at `rel` whose real path is exactly its place in the real Zaki folder, or null. */
async function readPlainFile(root: string, rel: string, fs: StoreFs): Promise<string | null> {
  try {
    const parts = rel.split("/");
    const file = path.join(root, ...parts);
    const real = await fs.realpath(file);
    if (path.relative(path.join(await fs.realpath(root), ...parts), real) !== "") return null;
    const stats = await fs.lstat(file);
    if (!stats.isFile() || stats.nlink !== 1) return null;
    const read = await fs.readFileNoFollow(file, MAX_INDEX_BYTES);
    if (!read.isFile || read.nlink !== 1) return null;
    return read.bytes.subarray(0, MAX_INDEX_BYTES).toString("utf8");
  } catch {
    return null;
  }
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Works out the brain's health from the pages in wiki/{type} for each of `types`. Reads only. */
export async function computeHealth(zakiFolder: string, types: readonly string[], now: Date): Promise<BrainHealth> {
  const stale: string[] = [];
  const conflicts: { page: string; line: number }[] = [];
  const pages: string[] = [];
  const linked = new Set<string>();
  let skipped = 0;

  for (const type of types) {
    const folder = await resolveTypeFolder({ root: zakiFolder, type });
    if (!folder.ok) continue;
    let names: string[];
    try {
      names = (await fsp.readdir(folder.typeFolder)).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const rel = `${WIKI_FOLDER}/${type}/${name}`;
      if (!isPageName(name)) {
        skipped++;
        continue;
      }
      const read = await readBrainPageFile({ root: zakiFolder, type, name });
      if (!read.ok || read.truncated) {
        skipped++;
        continue;
      }
      // Links on every line count, even from a page that does not parse.
      for (const target of linkedPages(read.text, `${WIKI_FOLDER}/${type}`)) if (target !== rel) linked.add(target);
      const parsed = parseBrainPage(read.text, type);
      if (!parsed.ok) {
        skipped++;
        continue;
      }
      pages.push(rel);
      const { frontmatter, timeline } = parsed.page;
      const newest = timeline.reduce((max, row) => (row.date > max ? row.date : max), "");
      if (frontmatter.updated === undefined || frontmatter.updated < newest) stale.push(rel);
      for (const line of conflictLines(read.text)) conflicts.push({ page: rel, line });
    }
  }

  const index = await readPlainFile(zakiFolder, INDEX_FILE, nodeStoreFs);
  if (index !== null) for (const target of linkedPages(index, "")) linked.add(target);
  const overflow = await readPlainFile(zakiFolder, `${WIKI_FOLDER}/${INDEX_OVERFLOW_FILE}`, nodeStoreFs);
  if (overflow !== null) for (const target of linkedPages(overflow, WIKI_FOLDER)) linked.add(target);

  return brainHealthSchema.parse({
    computedAt: now.toISOString(),
    stale: stale.sort(byText),
    orphans: pages.filter((page) => !linked.has(page)).sort(byText),
    conflicts: conflicts.sort((a, b) => byText(a.page, b.page) || a.line - b.line),
    skipped,
  });
}

/** Writes state/health.json whole (temporary file, then rename) inside the checked state folder. */
export async function writeHealth(store: RunsStoreDeps, health: BrainHealth): Promise<{ ok: true } | StoreRefusal> {
  const body = brainHealthSchema.parse(health);
  const dir = await openStateDir(store, null, true);
  if (isRefusal(dir)) return dir;
  if (dir === null) throw new Error("state could not be created");
  await writeWhole(store, path.join(dir, HEALTH_FILE_NAME), JSON.stringify(body, null, 2) + "\n");
  return { ok: true };
}

/** The saved health, or null when state/health.json is missing, not a plain file or not valid. */
export async function readHealth(zakiFolder: string, fs: StoreFs = nodeStoreFs): Promise<BrainHealth | null> {
  try {
    const dir = await openStateDir({ zakiFolder, now: () => new Date(), fs }, null, false);
    if (dir === null || isRefusal(dir)) return null;
    const file = path.join(dir, HEALTH_FILE_NAME);
    const stats = await fs.lstat(file);
    if (!stats.isFile() || stats.nlink !== 1) return null;
    const read = await fs.readFileNoFollow(file, MAX_INDEX_BYTES);
    if (!read.isFile || read.nlink !== 1 || read.bytes.length > MAX_INDEX_BYTES) return null;
    const parsed = brainHealthSchema.safeParse(JSON.parse(read.bytes.toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * The pages the next compile is handed (CMP-1): the stale pages, then the orphans, each once, only
 * in a type the compile may write in, at most MAX_PAGES_TO_FIX; `more` counts the ones left out.
 */
export function pagesToFixFrom(health: BrainHealth | null, types: readonly string[]): { pages: string[]; more: number } {
  if (health === null) return { pages: [], more: 0 };
  const all = new Set<string>();
  for (const page of [...health.stale, ...health.orphans]) {
    if (isBrainPagePath(page) && types.includes(page.split("/")[1])) all.add(page);
  }
  const pages = [...all];
  return { pages: pages.slice(0, MAX_PAGES_TO_FIX), more: Math.max(0, pages.length - MAX_PAGES_TO_FIX) };
}
