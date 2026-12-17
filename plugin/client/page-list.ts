// BT-5e/T-0184 (PG-13, PG-2, PG-3): the page list beside the editor, as plain functions the unit tier runs in Node.
// The list is the project's own pages.tree (parsed by treeEntries), drawn with folders as the Projects tab builds
// them (buildPageTree), names as text only, and the open page marked by its exact path. New page picks the first
// free name of "Untitled", "Untitled 2", ... among the top-level entries of the tree (letter case folded as the server
// folds it), checks it with isPageName, and creates it through pages.create at the top of the project's pages folder
// with empty text; a create refused as taken tries the next free name once (ruling Q1). The page opens only by the
// path the server answered, and only when it is the name that was sent (Q3).
import { foldName, isPageName, PAGE_EXTENSION } from "../shared/page-names";
import type { PageTreeEntry } from "../shared/page-links";
import { pagesCreateRpc } from "../shared/pages-rpc";
import { unreachableLine } from "./failure-lines";
import { TAB_NOT_CONFIRMED_LINE, treeEntries } from "./page-preview";
import { buildPageTree, type PageNode, pageAnswerLine, pageShownName, type TreeEntry } from "./project-labels";
import { fixedColumnStyle, isNarrow } from "./ui/look";

export type ListRow = { kind: "folder"; path: string; name: string; depth: number } | { kind: "page"; path: string; name: string; depth: number; open: boolean };

/** The tree as rows, folders before their pages as in the Projects tab; only the page whose path IS openPath is marked. */
export function pageListRows(entries: readonly TreeEntry[], openPath: string): ListRow[] {
  const rows: ListRow[] = [];
  const walk = (nodes: readonly PageNode[], depth: number) => {
    for (const node of nodes) {
      if (node.kind === "folder") {
        rows.push({ kind: "folder", path: node.path, name: node.name, depth });
        walk(node.children, depth + 1);
      } else {
        rows.push({ kind: "page", path: node.path, name: pageShownName(node.name), depth, open: node.path === openPath });
      }
    }
  };
  walk(buildPageTree(entries), 0);
  return rows;
}

const UNTITLED = "Untitled";

/** The first of "Untitled.md", "Untitled 2.md", ... that no top-level entry of the tree, nor alsoTaken, already names. */
export function newPageName(entries: readonly PageTreeEntry[], alsoTaken: readonly string[] = []): string {
  // Only a top-level entry can take a name (ruling Q2): an entry inside a folder has a "/" in its path, which no
  // candidate name holds and the fold keeps, so it never matches one (the T-0184 sweep found a filter for it inert).
  const taken = new Set([...entries.map((entry) => entry.path), ...alsoTaken].map(foldName));
  // A finite set: one of the first (taken.size + 1) names is free, so the loop ends.
  for (let n = 1; ; n += 1) {
    const name = (n === 1 ? UNTITLED : UNTITLED + " " + n) + PAGE_EXTENSION;
    if (!taken.has(foldName(name))) return name;
  }
}

export type CreateInput = { slug: string; folder: string; name: string; text: string };
export type SendResult = { kind: "made"; path: string } | { kind: "taken"; line: string } | { kind: "refused"; line: string };

/** One create of an empty page at the top of the pages folder, after the name passes the check the call's schema runs. */
export async function sendCreate(create: (input: CreateInput) => Promise<unknown>, slug: string, name: string): Promise<SendResult> {
  if (!isPageName(name)) return { kind: "refused", line: pageAnswerLine({ ok: false, reason: "invalid-name" }) };
  let answer: unknown;
  try {
    answer = await create({ slug, folder: "", name, text: "" });
  } catch (error) {
    return { kind: "refused", line: unreachableLine(error) };
  }
  const parsed = pagesCreateRpc.output.safeParse(answer);
  if (!parsed.success) return { kind: "refused", line: TAB_NOT_CONFIRMED_LINE };
  if (parsed.data.ok) return { kind: "made", path: parsed.data.path };
  const line = pageAnswerLine(parsed.data);
  return parsed.data.reason === "exists" ? { kind: "taken", line } : { kind: "refused", line };
}

export type NewPageDeps = {
  create(input: CreateInput): Promise<unknown>;
  /** Opens a page of this project by PG-5's route (openTreePage). */
  open(path: string): Promise<{ ok: true } | { ok: false; line: string }>;
};

/** New page: create the first free Untitled page (one retry when taken), then open it by the answered path. */
export async function createUntitledPage(deps: NewPageDeps, slug: string, entries: readonly PageTreeEntry[]): Promise<{ ok: true; path: string } | { ok: false; line: string }> {
  let name = newPageName(entries);
  let sent = await sendCreate(deps.create, slug, name);
  if (sent.kind === "taken") {
    name = newPageName(entries, [name]);
    sent = await sendCreate(deps.create, slug, name);
  }
  if (sent.kind !== "made") return { ok: false, line: sent.line };
  if (sent.path !== name) return { ok: false, line: TAB_NOT_CONFIRMED_LINE };
  const opened = await deps.open(sent.path);
  return opened.ok ? { ok: true, path: sent.path } : opened;
}

export const LIST_FAILED_LINE = "Zaki could not list this project's pages.";
export type ListState = { kind: "rows"; entries: readonly TreeEntry[]; skipped: number } | { kind: "line"; line: string };

/** The list from a pages.tree answer, parsed by treeEntries; anything else is one fixed sentence and no rows. */
export function listFrom(answer: unknown): ListState {
  const entries = treeEntries(answer);
  if (entries === null) return { kind: "line", line: LIST_FAILED_LINE };
  // treeEntries parsed the whole answer by the call's own schema, so it carries its skipped count.
  return { kind: "rows", entries, skipped: (answer as { skipped: number }).skipped };
}

/**
 * The list's own box. In the react-native-web of Paseo's desktop app bundle (read 2026-12-09), a ScrollView's base style
 * has flexGrow 1 and flexShrink 1, and a style handed to it overrides only the keys it names (T-0184 walk: with a width
 * alone the list grew to half the tab). Beside the editor it is a fixed 210 px column by ui/look.ts's side-column rule
 * (fixedColumnStyle); above it, on a narrow window, it takes its own height up to 260 px and may still shrink.
 */
export function listColumnStyle(placement: "beside" | "behind-button", border: string) {
  return placement === "beside"
    ? { ...fixedColumnStyle(210), borderRightWidth: 1, borderColor: border, paddingRight: 8 }
    : { maxHeight: 260, flexGrow: 0, borderBottomWidth: 1, borderColor: border, paddingBottom: 8 };
}

/** PG-3's narrow window (under 720 px) puts the list behind a Pages button; before a width is measured, compact decides. */
export function pageListPlacement(width: number | null, compact: boolean): "beside" | "behind-button" {
  return isNarrow(width, compact) ? "behind-button" : "beside";
}
