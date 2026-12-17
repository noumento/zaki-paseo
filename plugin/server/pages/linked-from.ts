// BT-5e/T-0185 (PG-13, PG-12, PG-2): "Linked from", the pages of one project that hold a page link resolving to
// one page. Read-only. It is handed the page store's own tree and read functions for the project (listPageTree
// and readPageText: real path inside the project's real pages folder, no link, no second hard link, read cap), so
// it lists and reads nothing else. The target path from the client is only ever COMPARED with tree entries' paths,
// never joined into a path; a link's name is resolved by resolvePageLink (T-0183) against the same tree, unchanged,
// and counts only when the entry it answers is the target, by the entry's own path. The page itself is never read.
// Link scan cap (TRD Part J): at most the tree cap's number of pages and 8 MiB of page text are read; past either,
// and whenever a listed page could not be read or the tree itself was full, the answer says it was cut (ruling Q1:
// a page the scan could not read is never left out silently).
import { pageLinkNames, writtenPageLinkNames } from "../../shared/page-link-scan";
import { resolvePageLink } from "../../shared/page-links";
import { foldName, PAGE_EXTENSION } from "../../shared/page-names";
import { LINK_SCAN_CAP_BYTES, PAGE_READ_CAP_BYTES, PAGE_TREE_CAP } from "../../shared/pages-rpc";
import { errorCode } from "../gather/notes";
import type { PageStoreRefusal, PageTreeEntry } from "./store";

export type LinkScanCaps = { pages: number; bytes: number };

export type LinkedFromAnswer = { ok: true; paths: string[]; cut: boolean } | PageStoreRefusal;

export interface FindLinkedFromInput {
  /** The page's path under the project's pages folder, as the client sent it (schema-checked by the handler). */
  target: string;
  /** The store's tree of the same project. */
  tree: () => Promise<{ ok: true; entries: PageTreeEntry[]; skipped: number } | PageStoreRefusal>;
  /** The store's read of one page of the same project, by a tree entry's own path. */
  read: (path: string) => Promise<{ ok: true; text: string; modified: string } | PageStoreRefusal>;
  /** The link scan cap; tests pass smaller ones. */
  caps?: Partial<LinkScanCaps>;
}

/** The pages that link to the target, by path, and whether the answer was cut. Never throws. */
export async function findLinkedFrom(input: FindLinkedFromInput): Promise<LinkedFromAnswer> {
  const caps: LinkScanCaps = { pages: PAGE_TREE_CAP, bytes: LINK_SCAN_CAP_BYTES, ...input.caps };
  try {
    const tree = await input.tree();
    if (!tree.ok) return tree;
    // A full tree may have dropped pages past its cap; they were never listed, so they could not be read.
    let cut = tree.entries.length >= PAGE_TREE_CAP && tree.skipped > 0;
    const paths: string[] = [];
    const couldName = couldNameTarget(input.target);
    let read = 0;
    let bytes = 0;
    for (const entry of tree.entries) {
      if (entry.kind !== "page" || entry.path === input.target) continue;
      // The store refuses a page over the read cap, never cuts it: it is not read, and the answer says so.
      if (entry.size > PAGE_READ_CAP_BYTES) {
        cut = true;
        continue;
      }
      // Both caps are checked before the read, by the size the tree listed.
      if (read >= caps.pages || bytes + entry.size > caps.bytes) {
        cut = true;
        break;
      }
      const page = await input.read(entry.path);
      read++;
      if (!page.ok) {
        cut = true;
        continue;
      }
      bytes += Buffer.byteLength(page.text, "utf8");
      // A page that grew since the tree was listed is dropped once it passes the cap.
      if (bytes > caps.bytes) {
        cut = true;
        break;
      }
      // Only a name that could name the page is worth the parse and the resolver (red-team round 1, S1: a page dense
      // with other links took seconds); every written link is a candidate before the syntax tree drops any.
      if (!writtenPageLinkNames(page.text).some(couldName)) continue;
      const names = new Set(pageLinkNames(page.text).filter(couldName));
      if ([...names].some((name) => linksTo(name, tree.entries, input.target))) paths.push(entry.path);
    }
    paths.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return { ok: true, paths, cut };
  } catch (error) {
    return { ok: false, reason: "unreadable", code: errorCode(error) };
  }
}

/**
 * Whether a link's name could resolve to the target at all: resolvePageLink answers an entry only when the name with
 * ".md", folded, equals the entry's folded path, or its folded file name, so any other name can never answer the
 * target. The resolver still decides every name this keeps.
 */
function couldNameTarget(target: string): (name: string) => boolean {
  const byPath = foldName(target);
  const byFile = foldName(target.slice(target.lastIndexOf("/") + 1));
  return (name) => {
    const folded = foldName(name + PAGE_EXTENSION);
    return folded === byPath || folded === byFile;
  };
}

/** Whether a link's name resolves (PG-12, unchanged resolver, the same tree) to the page whose own path is target. */
function linksTo(name: string, entries: readonly PageTreeEntry[], target: string): boolean {
  const answer = resolvePageLink(name, entries);
  return answer.kind === "one" && answer.page.path === target;
}
