// BT-5e/T-0183 (PG-12): which page a page link names. A page link is [[Name]] in a page; Name is the page's
// path under the project's pages/ folder without ".md", or its file name alone when exactly one page of the
// project has that name. Names compare ignoring letter case. The answer is always an entry of the tree the
// caller passed (pages.tree of the same project), so a link can never reach a page that call did not list,
// and the caller opens the page by that entry's own path, never by what was typed (T-0180: a disk that ignores
// case opened Other.md for other.md, and the page check then refused it). Used by the editor (T-0183) and by
// the server's "Linked from" (T-0185), so this module imports neither Node nor React Native.

import { foldName, isPagePath, PAGE_EXTENSION } from "./page-names";

/** The most characters between "[[" and "]]" the editor reads as a page link's name; four PG-1 names and their separators fit inside it. */
export const PAGE_LINK_TEXT_MAX = 400;

/** What pages.tree lists: only "page" entries are ever answered. */
export type PageTreeEntry = { kind: "page" | "folder"; path: string };

export type PageLinkAnswer<E extends PageTreeEntry> = { kind: "one"; page: E } | { kind: "none" } | { kind: "many" };

const NONE = { kind: "none" } as const;
const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * The page a link's name names among the tree's entries: one, none, or more than one. The name with ".md"
 * must be a page path PG-1 allows (an allow-list of shapes: no "..", no absolute or Windows path, no
 * instruction file, 1 to 80 characters a part), or it names nothing. A page whose path it is wins; only when
 * no path matches does a name with no folder name a page by its file name alone.
 */
export function resolvePageLink<E extends PageTreeEntry>(name: string, entries: readonly E[]): PageLinkAnswer<E> {
  const asPath = name + PAGE_EXTENSION;
  if (!isPagePath(asPath)) return NONE;
  const wanted = foldName(asPath);
  const pages = entries.filter((entry) => entry.kind === "page" && isPagePath(entry.path));
  const byPath = pages.filter((entry) => foldName(entry.path) === wanted);
  const found = byPath.length > 0 || name.includes("/") ? byPath : pages.filter((entry) => foldName(fileName(entry.path)) === wanted);
  if (found.length === 0) return NONE;
  return found.length === 1 ? { kind: "one", page: found[0] } : { kind: "many" };
}

/** The shortest name that names this page alone and resolves back to it; null when no name does. */
export function shortestLinkName(page: PageTreeEntry, entries: readonly PageTreeEntry[]): string | null {
  const stem = page.path.slice(0, -PAGE_EXTENSION.length);
  for (const name of [fileName(stem), stem]) {
    const answer = resolvePageLink(name, entries);
    if (answer.kind === "one" && answer.page === page) return name;
  }
  return null;
}
