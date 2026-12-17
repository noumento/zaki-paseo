// BT-5e/T-0183 (PG-11, PG-12, PG-9): the "/" menu that adds a block and the "[[" suggestions that link a page,
// as CodeMirror completion sources run in Node by the unit tier.
//
// Only these two sources are ever asked (COMPLETION_CONFIG.override): the HTML, JavaScript and CSS completion
// sources that the markdown language carries for embedded code are never consulted, so nothing else can offer
// text to type (T-0181 round 3, N1). A pick is one change dispatched through the view, the same path as typing:
// the stray-break guard, undo history and the saver's change listener all see it, and every line break it
// inserts is the page's own (PG-9). Labels and details are rendered by the library as text nodes.
import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
  startCompletion,
} from "@codemirror/autocomplete";
import { EditorSelection, type EditorState, type Extension, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { PAGE_LINK_TEXT_MAX, type PageTreeEntry, shortestLinkName } from "../shared/page-links";
import { notProse, type PageLinkHost, pageLinkHost } from "./page-live-format";

export type Block = { label: string; detail: string; insert: string };

const DIVIDER = "Divider";
const LINK = "Link to a page";

/** PG-11's blocks, in its order, with the approved mock-up's hints. */
export const BLOCKS: readonly Block[] = [
  { label: "Heading", detail: "Big section title", insert: "# " },
  { label: "Subheading", detail: "Smaller title", insert: "## " },
  { label: "To-do", detail: "A box you can tick", insert: "- [ ] " },
  { label: "Bullet list", detail: "A simple list", insert: "- " },
  { label: "Numbered list", detail: "A list that counts", insert: "1. " },
  { label: "Quote", detail: "Set a line apart", insert: "> " },
  { label: DIVIDER, detail: "A line across the page", insert: "---" },
  { label: LINK, detail: "Another page in this project", insert: "[[" },
];

// The line before the cursor: optional indent, "/", then up to 30 letters, digits, spaces or hyphens.
const SLASH_LINE = /^([ \t]*)\/([\p{L}\p{N} -]{0,30})$/u;

/** Where a "/" typed on an otherwise empty line starts, and what was typed after it; null anywhere else. */
export function slashAt(state: EditorState, pos: number): { from: number; query: string } | null {
  const line = state.doc.lineAt(pos);
  if (pos !== line.to) return null;
  const found = SLASH_LINE.exec(state.sliceDoc(line.from, pos));
  if (found === null) return null;
  const from = line.from + found[1].length;
  if (notProse(state, from)) return null;
  return { from, query: found[2] };
}

/**
 * The change that replaces the "/" at slash, and what follows it up to `to`, with the block's markdown. A
 * divider ends its own line, and starts one first when the line above holds text, which would otherwise read
 * the "---" as underlining it into a heading.
 */
export function blockChange(state: EditorState, slash: number, to: number, block: Block): TransactionSpec {
  let insert = block.insert;
  if (block.label === DIVIDER) {
    const line = state.doc.lineAt(slash);
    const above = line.number > 1 ? state.doc.line(line.number - 1).text : "";
    insert = (above.trim() !== "" ? state.lineBreak : "") + insert + state.lineBreak;
  }
  const text = state.toText(insert);
  return { changes: { from: slash, to, insert: text }, selection: EditorSelection.cursor(slash + text.length), scrollIntoView: true, userEvent: "input.complete" };
}

type Apply = (view: EditorView, completion: Completion, from: number, to: number) => void;

const applyBlock =
  (block: Block): Apply =>
  (view, _completion, from, to) => {
    view.dispatch(blockChange(view.state, from - 1, to, block));
    if (block.label === LINK) startCompletion(view);
  };

/** The "/" menu: PG-11's blocks whose label holds what was typed after the "/", ignoring letter case. */
export const slashMenu: CompletionSource = (context: CompletionContext): CompletionResult | null => {
  const slash = slashAt(context.state, context.pos);
  if (slash === null) return null;
  const query = slash.query.toLowerCase();
  const blocks = BLOCKS.filter((block) => block.label.toLowerCase().includes(query));
  if (blocks.length === 0) return null;
  return {
    from: slash.from + 1,
    to: context.pos,
    filter: false,
    options: blocks.map((block) => ({ label: block.label, detail: block.detail, apply: applyBlock(block) })),
  };
};

const LINK_QUERY = new RegExp("\\[\\[([^[\\]\\r\\n]{0," + PAGE_LINK_TEXT_MAX + "})$");

/** Where the name after a typed "[[" starts, and what was typed of it; null anywhere else. */
export function linkQueryAt(state: EditorState, pos: number): { from: number; query: string } | null {
  const line = state.doc.lineAt(pos);
  const found = LINK_QUERY.exec(state.sliceDoc(line.from, pos));
  if (found === null) return null;
  const open = line.from + (found.index ?? 0);
  if (notProse(state, open)) return null;
  return { from: open + 2, query: found[1] };
}

/** The change that puts a page's name and "]]" after "[[", over what was typed of the name and a "]]" already there. */
export function linkChange(state: EditorState, from: number, to: number, name: string): TransactionSpec {
  const end = state.sliceDoc(to, to + 2) === "]]" ? to + 2 : to;
  const insert = name + "]]";
  return { changes: { from, to: end, insert }, selection: EditorSelection.cursor(from + insert.length), scrollIntoView: true, userEvent: "input.complete" };
}

// One tree call per "[[": filtering again at the same "[[" reuses the answer.
const trees = new WeakMap<PageLinkHost, { from: number; entries: Promise<readonly PageTreeEntry[] | null> }>();

const stem = (path: string) => path.slice(0, -".md".length);

/** The "[[" suggestions: the project's pages but the open one, by pages.tree, each picked as its shortest name. */
export const pageSuggestions: CompletionSource = async (context: CompletionContext): Promise<CompletionResult | null> => {
  const query = linkQueryAt(context.state, context.pos);
  const host = context.state.facet(pageLinkHost);
  if (query === null || host === null) return null;
  let cached = trees.get(host);
  if (cached === undefined || cached.from !== query.from) {
    cached = { from: query.from, entries: host.tree().catch(() => null) };
    trees.set(host, cached);
  }
  const entries = await cached.entries;
  // A tree that could not be listed is asked again next time rather than remembered (red-team round 1, N1).
  if (entries === null) {
    if (trees.get(host) === cached) trees.delete(host);
    return null;
  }
  const typed = query.query.toLowerCase();
  const options: Completion[] = [];
  for (const entry of entries) {
    if (entry.kind !== "page" || entry.path === host.pagePath || !stem(entry.path).toLowerCase().includes(typed)) continue;
    const name = shortestLinkName(entry, entries);
    if (name === null) continue;
    const apply: Apply = (view, _completion, from, to) => view.dispatch(linkChange(view.state, from, to, name));
    options.push({ label: stem(entry.path), apply });
  }
  return { from: query.from, to: context.pos, filter: false, options };
};

/** The completion's configuration: only the two sources above are ever asked. */
export const COMPLETION_CONFIG = { override: [slashMenu, pageSuggestions], icons: false };

export const pageCompletion: Extension = autocompletion(COMPLETION_CONFIG);
