// BT-5e/T-0185 (PG-12, PG-13): what counts as a page link, one rule for the editor and for the server's
// "Linked from". A page link is [[Name]]: 1 to PAGE_LINK_TEXT_MAX characters with no bracket or line break,
// left out when it starts inside code, raw HTML, an image, an autolink or a link's address, judged by the
// markdown syntax tree. The editor (client/page-live-format.ts) hands its own tree to pageLinkSpans; the server
// parses a page with the parser the editor's markdown language is built on (@lezer/markdown's CommonMark
// parser), after turning Windows line endings into plain ones, because that parser does not take a line holding
// only a carriage return as blank while the editor, which splits lines on the page's own ending, does (measured
// 2026-12-09: a link after an HTML block was swallowed into the block). What a name names is page-links.ts's.
// Imports neither Node nor React Native.
import { parser } from "@lezer/markdown";
import { PAGE_LINK_TEXT_MAX } from "./page-links";

/** A page link's text: "[[", 1 to the cap's characters with no bracket or line break, "]]". */
export const PAGE_LINK_PATTERN = new RegExp("\\[\\[([^[\\]\\r\\n]{1," + PAGE_LINK_TEXT_MAX + "})\\]\\]", "g");

/** Syntax nodes the editor shows as their own text (PG-10): images, autolinks and raw HTML; the editor's live formatting uses this set. */
export const AS_TEXT_NODES: ReadonlySet<string> = new Set([
  "Image",
  "Autolink",
  "HTMLTag",
  "HTMLBlock",
  "CommentBlock",
  "Comment",
  "ProcessingInstruction",
  "ProcessingInstructionBlock",
]);

/** Syntax nodes inside which "[[" is not a page link: those shown as text, code, and a link's address. */
export const NOT_PAGE_LINK_NODES: ReadonlySet<string> = new Set([
  ...AS_TEXT_NODES,
  "InlineCode",
  "FencedCode",
  "CodeBlock",
  "CodeText",
  "URL",
]);

/** The part of a Lezer syntax tree this rule reads (the editor's syntaxTree(state) and a parse both have it). */
export type SyntaxNodeLike = { name: string; parent: SyntaxNodeLike | null };
export type SyntaxTreeLike = { resolveInner(pos: number, side?: -1 | 0 | 1): SyntaxNodeLike };

/** Whether pos sits inside code, raw HTML, an image, an autolink or a link's address. */
export function insideNotLinkText(tree: SyntaxTreeLike, pos: number): boolean {
  for (let node: SyntaxNodeLike | null = tree.resolveInner(pos, 1); node !== null; node = node.parent) {
    if (NOT_PAGE_LINK_NODES.has(node.name)) return true;
  }
  return false;
}

/** A page link: from its "[[" to after its "]]" (positions offset by `offset`), and the name between. */
export type PageLinkSpan = { from: number; to: number; name: string };

/** The page links written in text whose first character is at `offset` in the tree. */
export function pageLinkSpans(text: string, offset: number, tree: SyntaxTreeLike): PageLinkSpan[] {
  const spans: PageLinkSpan[] = [];
  for (const match of text.matchAll(PAGE_LINK_PATTERN)) {
    const from = offset + (match.index ?? 0);
    if (insideNotLinkText(tree, from)) continue;
    spans.push({ from, to: from + match[0].length, name: match[1] });
  }
  return spans;
}

/**
 * Every "[[Name]]" written in the text, before the syntax tree is asked (so including those inside code): a superset
 * of pageLinkNames, cheap, for deciding whether a page needs parsing at all.
 */
export function writtenPageLinkNames(text: string): string[] {
  return Array.from(text.matchAll(PAGE_LINK_PATTERN), (match) => match[1]);
}

/** The names of the page links a page's text holds, in order, as the editor would draw them. */
export function pageLinkNames(text: string): string[] {
  if (!text.includes("[[")) return [];
  // A name never holds a line break, so the names are those of the page with its own ending, which the editor splits on.
  const plain = text.replaceAll("\r\n", "\n");
  return pageLinkSpans(plain, 0, parser.parse(plain)).map((span) => span.name);
}
