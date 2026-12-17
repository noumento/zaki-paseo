// BT-5e/T-0182 (PG-8, PG-10, PG-11, PG-9): live formatting, ticking a to-do and continuing a list, as plain
// functions of the editor state so the unit tier runs them in Node.
//
// Live formatting is decorations read from the markdown syntax tree: a line's marks are hidden, and its text
// styled, except on the lines a selection touches while the editor has focus, where the marks show muted.
// Decorations change no text. A hidden range never crosses a line break (a view plugin may not hide one).
//
// PG-10: the walk never enters an image, an autolink or raw HTML, so they stay their own text; a link is styled
// only when its target starts with a lower-case http:// or https://. The only widget is TickBox, a fixed span
// with no attribute taken from the page.
//
// PG-10, PG-12 (T-0183): a page link [[Name]] in page text is drawn like a link. A main-button press on a link's
// drawn text, on a line not showing its marks, hands the host (pageLinkHost) either the web address, by the same
// test that draws it, or the page link's name, and changes no text; the host decides what opens.
//
// PG-11, PG-9: ticking dispatches one change of the character between the brackets through the view, the same
// path as typing (the stray-break guard, undo history and the saver's change listener all see it). Enter at the
// end of a list item inserts the page's own line ending and the next item's marker; on an empty item it clears
// that line; anywhere else it is insertNewline. No other line is touched (no renumbering).
import { insertNewline } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { type EditorState, Facet, type Range, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { AS_TEXT_NODES, insideNotLinkText, type PageLinkSpan, pageLinkSpans } from "../shared/page-link-scan";
import type { PageTreeEntry } from "../shared/page-links";

export const CLASSES = {
  h1: "cm-zk-h1",
  h2: "cm-zk-h2",
  h3: "cm-zk-h3",
  strong: "cm-zk-strong",
  em: "cm-zk-em",
  code: "cm-zk-code",
  codeBlock: "cm-zk-codeblock",
  bullet: "cm-zk-bullet",
  number: "cm-zk-number",
  quote: "cm-zk-quote",
  hr: "cm-zk-hr",
  link: "cm-zk-link",
  pageLink: "cm-zk-pagelink",
  done: "cm-zk-done",
  raw: "cm-zk-raw",
  mark: "cm-zk-mark",
  tick: "cm-zk-tick",
} as const;

/** What pressing a link asks the host to open: a web address, or a page link's name (T-0183). */
export type LinkTarget = { kind: "web"; url: string } | { kind: "page"; name: string };

/** The editor's host for links: opens a pressed link, and lists the project's pages for the "[[" suggestions. */
export type PageLinkHost = {
  openLink(target: LinkTarget): void;
  tree(): Promise<readonly PageTreeEntry[] | null>;
  /** The open page's path under pages/, left out of the suggestions. */
  pagePath: string;
};

/** The host, given once by editorExtensions; null when none was given, and then no press opens anything. */
export const pageLinkHost = Facet.define<PageLinkHost, PageLinkHost | null>({ combine: (values) => values[0] ?? null });

/** Colours from Paseo's theme that live formatting draws with. */
export type LiveColors = { foreground: string; muted: string; raised: string; code: string; accent: string; onAccent: string; border: string };

type CreatesElements = { ownerDocument: { createElement(tag: string): { setAttribute(name: string, value: string): void } } };

/** The to-do box: one span with a fixed class, role and state. Its press is handled by tickHandler. */
export class TickBox extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }
  eq(other: TickBox): boolean {
    return other.checked === this.checked;
  }
  toDOM(view: EditorView): never {
    const box = (view.dom as unknown as CreatesElements).ownerDocument.createElement("span");
    box.setAttribute("class", CLASSES.tick);
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(this.checked));
    return box as never;
  }
  /** The editor's own handlers (tickHandler) see presses on the box. */
  ignoreEvent(): boolean {
    return false;
  }
}

const HIDDEN = Decoration.replace({});
const MUTED = Decoration.mark({ class: CLASSES.mark });
const lineClass = (name: string) => Decoration.line({ class: name });
const markClass = (name: string) => Decoration.mark({ class: name });
const HEADING: Record<string, string> = { ATXHeading1: CLASSES.h1, ATXHeading2: CLASSES.h2 };
/** Nodes whose text stays exactly as typed, with nothing inside them drawn (PG-10). */
// Shared with the page link rule (shared/page-link-scan.ts), so the editor and the server cannot drift apart (T-0185 red-team N1).
const AS_TEXT = AS_TEXT_NODES;
const WEB_LINK = /^https?:\/\//;
// One to four spaces after the marker: five or more make the item's text an indented code block (CommonMark).
const BOX = /^([ \t]{1,4})\[([ xX])\](?=[ \t]|$)/;

type Node = { name: string; from: number; to: number; node: { parent: { name: string; parent: { name: string } | null } | null } };

/** The to-do box after a bullet item's marker: where it starts and whether it is ticked; null when there is none. */
function boxAfter(state: EditorState, mark: Node): { from: number; checked: boolean } | null {
  if (mark.node.parent?.parent?.name !== "BulletList") return null;
  const line = state.doc.lineAt(mark.from);
  const found = BOX.exec(state.sliceDoc(mark.to, line.to));
  if (found === null) return null;
  const from = mark.to + found[1].length;
  return { from, checked: found[2] !== " " };
}

/** The lines any selection range touches. */
function selectedLines(state: EditorState): Set<number> {
  const lines = new Set<number>();
  for (const range of state.selection.ranges) {
    const last = state.doc.lineAt(range.to).number;
    for (let n = state.doc.lineAt(range.from).number; n <= last; n += 1) lines.add(n);
  }
  return lines;
}

/** The live-formatting decorations of the given ranges (the whole page when none are given). */
export function liveDecorations(state: EditorState, options: { focused: boolean; ranges?: readonly { from: number; to: number }[] }): DecorationSet {
  const shown = options.focused ? selectedLines(state) : new Set<number>();
  const out: Range<Decoration>[] = [];
  const revealed = (pos: number) => shown.has(state.doc.lineAt(pos).number);
  /** Hides a mark, or mutes it on a shown line; a range crossing a line break stays text. */
  const hide = (from: number, to: number) => {
    if (from >= to || to > state.doc.lineAt(from).to) return;
    out.push((revealed(from) ? MUTED : HIDDEN).range(from, to));
  };
  const eachLine = (from: number, to: number, name: string, within: { from: number; to: number }) => {
    const first = state.doc.lineAt(Math.max(from, within.from)).number;
    const last = state.doc.lineAt(Math.min(to, within.to)).number;
    for (let n = first; n <= last; n += 1) out.push(lineClass(name).range(state.doc.line(n).from));
  };
  const spacesAfter = (pos: number) => {
    const line = state.doc.lineAt(pos);
    let end = pos;
    while (end < line.to && /[ \t]/.test(state.sliceDoc(end, end + 1))) end += 1;
    return end;
  };

  for (const within of options.ranges ?? [{ from: 0, to: state.doc.length }]) {
    syntaxTree(state).iterate({
      from: within.from,
      to: within.to,
      enter: (ref) => {
        const node = ref as unknown as Node;
        const parent = node.node.parent?.name ?? "";
        if (AS_TEXT.has(node.name)) return false;
        switch (node.name) {
          case "ATXHeading1":
          case "ATXHeading2":
          case "ATXHeading3":
          case "ATXHeading4":
          case "ATXHeading5":
          case "ATXHeading6":
            out.push(lineClass(HEADING[node.name] ?? CLASSES.h3).range(state.doc.lineAt(node.from).from));
            return;
          case "HeaderMark":
            if (parent.startsWith("ATXHeading")) hide(node.from, spacesAfter(node.to));
            return;
          case "StrongEmphasis":
            out.push(markClass(CLASSES.strong).range(node.from, node.to));
            return;
          case "Emphasis":
            out.push(markClass(CLASSES.em).range(node.from, node.to));
            return;
          case "EmphasisMark":
            hide(node.from, node.to);
            return;
          case "InlineCode":
            out.push(markClass(CLASSES.code).range(node.from, node.to));
            return;
          case "FencedCode":
          case "CodeBlock":
            eachLine(node.from, node.to, CLASSES.codeBlock, within);
            return;
          case "CodeMark":
          case "CodeInfo":
            hide(node.from, node.to);
            return;
          case "Blockquote":
            eachLine(node.from, node.to, CLASSES.quote, within);
            return;
          case "QuoteMark":
            // At most one space, and never past the line's end: a bare ">" line must not hide its line break.
            hide(node.from, Math.min(spacesAfter(node.to), node.to + 1));
            return;
          case "HorizontalRule":
            out.push(lineClass(CLASSES.hr).range(state.doc.lineAt(node.from).from));
            hide(node.from, node.to);
            return;
          case "ListMark": {
            if (node.node.parent?.parent?.name === "OrderedList") {
              out.push(markClass(CLASSES.number).range(node.from, node.to));
              return;
            }
            const box = boxAfter(state, node);
            if (box === null) {
              out.push((revealed(node.from) ? MUTED : markClass(CLASSES.bullet)).range(node.from, node.to));
              return;
            }
            hide(node.from, box.from);
            out.push((revealed(box.from) ? MUTED : Decoration.replace({ widget: new TickBox(box.checked) })).range(box.from, box.from + 3));
            const lineEnd = state.doc.lineAt(box.from).to;
            if (box.checked && lineEnd > box.from + 3) out.push(markClass(CLASSES.done).range(box.from + 3, lineEnd));
            return;
          }
          case "Link":
            linkDecorations(state, ref.node, hide, out);
            return false;
        }
      },
    });
  }
  const linkLines = new Set<number>();
  for (const within of options.ranges ?? [{ from: 0, to: state.doc.length }]) {
    for (let n = state.doc.lineAt(within.from).number; n <= state.doc.lineAt(within.to).number; n += 1) {
      if (linkLines.has(n)) continue;
      linkLines.add(n);
      for (const link of pageLinksOn(state, state.doc.line(n))) {
        hide(link.from, link.from + 2);
        out.push(markClass(CLASSES.pageLink).range(link.from + 2, link.to - 2));
        hide(link.to - 2, link.to);
      }
    }
  }
  for (const n of shown) {
    const line = state.doc.line(n);
    if ((options.ranges ?? [{ from: 0, to: state.doc.length }]).some((within) => line.to >= within.from && line.from <= within.to)) out.push(lineClass(CLASSES.raw).range(line.from));
  }
  return Decoration.set(out, true);
}

type LinkNode = { from: number; to: number; firstChild: LinkChild | null };
type LinkChild = { name: string; from: number; to: number; nextSibling: LinkChild | null };

/**
 * A web link's parts: [label](target) whose target starts with a lower-case http:// or https://, on one line.
 * Null for any other link. One helper for drawing and for pressing, so a link is pressable only as drawn.
 */
function webLink(state: EditorState, link: unknown): { closeFrom: number; url: string } | null {
  const node = link as LinkNode;
  const children: LinkChild[] = [];
  for (let child = node.firstChild; child !== null; child = child.nextSibling) children.push(child);
  const close = children.find((child) => child.name === "LinkMark" && state.sliceDoc(child.from, child.to) === "]");
  const url = children.find((child) => child.name === "URL");
  if (close === undefined || url === undefined || state.sliceDoc(node.from, node.from + 1) !== "[") return null;
  const address = state.sliceDoc(url.from, url.to);
  if (!WEB_LINK.test(address)) return null;
  if (state.doc.lineAt(close.from).number !== state.doc.lineAt(node.to).number) return null;
  return { closeFrom: close.from, url: address };
}

/** A web link is drawn with its brackets and target hidden and its label styled. */
function linkDecorations(state: EditorState, link: unknown, hide: (from: number, to: number) => void, out: Range<Decoration>[]): void {
  const node = link as LinkNode;
  const parts = webLink(state, link);
  if (parts === null) return;
  hide(node.from, node.from + 1);
  if (parts.closeFrom > node.from + 1) out.push(markClass(CLASSES.link).range(node.from + 1, parts.closeFrom));
  hide(parts.closeFrom, node.to);
}

// A page link's name, and where "[[" is not a page link, are the rule shared with the server's "Linked from"
// (shared/page-link-scan.ts, T-0185); what a name names is page-links.ts's.
type TreeNode = { name: string; from: number; to: number; parent: TreeNode | null };

/** Whether pos sits in code, raw HTML, an image, an autolink or a link's address. */
export function notProse(state: EditorState, pos: number): boolean {
  return insideNotLinkText(syntaxTree(state), pos);
}

export type { PageLinkSpan };

/** The page links written on a line, leaving out any inside code, raw HTML, an image, an autolink or a link's address. */
export function pageLinksOn(state: EditorState, line: { from: number; text: string }): PageLinkSpan[] {
  return pageLinkSpans(line.text, line.from, syntaxTree(state));
}

/** The link whose drawn text is at pos, on a line that is not showing its marks; null anywhere else. */
export function linkAt(state: EditorState, pos: number, focused: boolean): LinkTarget | null {
  if (pos < 0 || pos > state.doc.length) return null;
  const line = state.doc.lineAt(pos);
  if (focused && selectedLines(state).has(line.number)) return null;
  let link: { from: number; node: unknown } | null = null;
  for (let node: TreeNode | null = syntaxTree(state).resolveInner(pos, 1) as unknown as TreeNode; node !== null; node = node.parent) {
    if (AS_TEXT.has(node.name)) return null;
    if (node.name === "Link" && link === null) link = { from: node.from, node };
  }
  if (link !== null) {
    const parts = webLink(state, link.node);
    if (parts !== null && pos > link.from && pos < parts.closeFrom) return { kind: "web", url: parts.url };
  }
  const page = pageLinksOn(state, line).find((span) => pos >= span.from + 2 && pos < span.to - 2);
  return page === undefined ? null : { kind: "page", name: page.name };
}

export type LinkView = { state: EditorState; hasFocus: boolean; posAtDOM(node: never): number };

/** A main-button press on a link's drawn text asks the host to open it and changes nothing; any other press is the editor's. */
export function linkHandler(event: unknown, view: LinkView): boolean {
  const press = event as { target?: unknown; button?: number; preventDefault?(): void };
  if (press.button !== 0) return false;
  const host = view.state.facet(pageLinkHost);
  const element = linkElement(press.target);
  if (host === null || element === null) return false;
  const target = linkAt(view.state, view.posAtDOM(element as never), view.hasFocus);
  if (target === null) return false;
  press.preventDefault?.();
  host.openLink(target);
  return true;
}

type Element = { getAttribute?(name: string): string | null; parentNode?: unknown };

/** The pressed element, or one of its three nearest parents, that carries a link's class; null when none does. */
function linkElement(target: unknown): Element | null {
  let node = target;
  for (let depth = 0; depth < 4 && typeof node === "object" && node !== null; depth += 1) {
    const element = node as Element;
    const classes = (element.getAttribute?.("class") ?? "").split(/\s+/);
    if (classes.includes(CLASSES.link) || classes.includes(CLASSES.pageLink)) return element;
    node = element.parentNode;
  }
  return null;
}

/** The one-character change that ticks or unticks the to-do box starting at pos; null when there is none or the page is read-only. */
export function tickChange(state: EditorState, pos: number): TransactionSpec | null {
  if (state.readOnly || pos < 0 || pos > state.doc.length) return null;
  const line = state.doc.lineAt(pos);
  let found: { from: number; checked: boolean } | null = null;
  syntaxTree(state).iterate({
    from: line.from,
    to: line.to,
    enter: (ref) => {
      if (ref.name !== "ListMark") return;
      const box = boxAfter(state, ref as unknown as Node);
      if (box !== null && box.from === pos) found = box;
    },
  });
  const box = found as { from: number; checked: boolean } | null;
  if (box === null) return null;
  return { changes: { from: box.from + 1, to: box.from + 2, insert: box.checked ? " " : "x" }, userEvent: "input.tick" };
}

export type TickView = { state: EditorState; posAtDOM(node: never): number; dispatch(spec: TransactionSpec): void };

const isTickBox = (target: unknown) =>
  typeof target === "object" && target !== null && (target as { getAttribute?(name: string): string | null }).getAttribute?.("class") === CLASSES.tick;

/** A main-button press on a to-do box ticks it; the press never moves the cursor. Any other press is the editor's. */
export function tickHandler(event: unknown, view: TickView): boolean {
  const press = event as { target?: unknown; button?: number; preventDefault?(): void };
  if (press.button !== 0 || !isTickBox(press.target)) return false;
  const spec = tickChange(view.state, view.posAtDOM(press.target as never));
  if (spec !== null) view.dispatch(spec);
  press.preventDefault?.();
  return true;
}

const ITEM = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+|$)/;

/** What Enter does at the end of a list item; null when Enter is a plain line break here. */
function listEnter(state: EditorState): TransactionSpec | null {
  // The editor allows one selection range (allowMultipleSelections is unset), so main is the selection.
  if (!state.selection.main.empty) return null;
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  if (head !== line.to) return null;
  const item = ITEM.exec(line.text);
  if (item === null) return null;
  const [whole, indent, bullet, number, delimiter, spacing] = item;
  const markFrom = line.from + indent.length;
  const mark = syntaxTree(state).resolveInner(markFrom, 1);
  const markLength = bullet !== undefined ? 1 : number.length + 1;
  if (mark.name !== "ListMark" || mark.from !== markFrom || mark.to !== markFrom + markLength) return null;
  let rest = line.text.slice(whole.length);
  let box = "";
  const todo = bullet !== undefined ? /^\[[ xX]\]([ \t]+|$)/.exec(rest) : null;
  if (todo !== null) {
    box = "[ ]" + todo[1];
    rest = rest.slice(todo[0].length);
  }
  if (rest.trim() === "") return { changes: { from: line.from, to: line.to, insert: "" }, selection: { anchor: line.from } };
  const next = bullet ?? String(Number(number) + 1) + delimiter;
  if (next.length > 10) return null;
  return state.replaceSelection(state.lineBreak + indent + next + spacing + box);
}

/** Enter: continues or ends a list at the end of an item (PG-11), else inserts the page's own line ending. */
export const continueList: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const spec = listEnter(state);
  if (spec === null) return insertNewline({ state, dispatch });
  dispatch(state.update(spec, { scrollIntoView: true, userEvent: "input" }));
  return true;
};

/** The styles of every class live formatting draws, in the theme's colours only. */
export function liveFormatStyles(colors: LiveColors): Record<string, Record<string, string>> {
  const mono = "ui-monospace, 'SF Mono', Menlo, Consolas, monospace";
  return {
    ".cm-zk-h1": { fontSize: "30px", fontWeight: "700", lineHeight: "1.25", letterSpacing: "-0.015em", paddingTop: "6px", paddingBottom: "10px" },
    ".cm-zk-h2": { fontSize: "19px", fontWeight: "650", lineHeight: "1.35", paddingTop: "14px", paddingBottom: "2px" },
    ".cm-zk-h3": { fontSize: "16.5px", fontWeight: "650" },
    ".cm-zk-strong": { fontWeight: "700" },
    ".cm-zk-em": { fontStyle: "italic" },
    ".cm-zk-code": { fontFamily: mono, fontSize: "0.9em", backgroundColor: colors.code, borderRadius: "4px", padding: "0 3px" },
    ".cm-zk-codeblock": { fontFamily: mono, fontSize: "13.5px", backgroundColor: colors.raised },
    ".cm-zk-bullet": { color: "transparent", position: "relative" },
    ".cm-zk-bullet::after": {
      content: '""',
      position: "absolute",
      left: "50%",
      top: "50%",
      width: "5px",
      height: "5px",
      borderRadius: "50%",
      backgroundColor: colors.foreground,
      transform: "translate(-50%, -50%)",
    },
    ".cm-zk-number": { color: colors.muted },
    ".cm-zk-quote": { borderLeft: "3px solid " + colors.border, paddingLeft: "14px", color: colors.muted, fontStyle: "italic" },
    ".cm-zk-hr": { backgroundImage: "linear-gradient(" + colors.border + ", " + colors.border + ")", backgroundRepeat: "no-repeat", backgroundPosition: "center", backgroundSize: "100% 1px" },
    ".cm-zk-link": { color: colors.accent, textDecoration: "underline", textUnderlineOffset: "3px", cursor: "pointer" },
    ".cm-zk-pagelink": { color: colors.accent, textDecoration: "underline", textUnderlineOffset: "3px", cursor: "pointer" },
    ".cm-zk-done": { textDecoration: "line-through", color: colors.muted },
    ".cm-zk-raw": { backgroundColor: colors.raised },
    ".cm-zk-mark": { color: colors.muted },
    ".cm-zk-tick": {
      display: "inline-block",
      boxSizing: "border-box",
      width: "16px",
      height: "16px",
      verticalAlign: "-3px",
      border: "1.5px solid " + colors.muted,
      borderRadius: "4px",
      cursor: "pointer",
      textAlign: "center",
      lineHeight: "13px",
      fontSize: "12px",
    },
    '.cm-zk-tick[aria-checked="true"]': { backgroundColor: colors.accent, borderColor: colors.accent, color: colors.onAccent },
    '.cm-zk-tick[aria-checked="true"]::after': { content: '"\\2713"' },
  };
}

/** Whether a view update changed anything the decorations read: the text, the selection, what is on screen, focus or the parse. */
export function needsRebuild(update: Pick<ViewUpdate, "docChanged" | "selectionSet" | "viewportChanged" | "focusChanged" | "startState" | "state">): boolean {
  return update.docChanged || update.selectionSet || update.viewportChanged || update.focusChanged || syntaxTree(update.startState) !== syntaxTree(update.state);
}

const build = (view: EditorView) => liveDecorations(view.state, { focused: view.hasFocus, ranges: view.visibleRanges });

/** Live formatting in a mounted editor: the decorations of what is on screen, and the to-do press. */
export const liveFormatting = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(update: ViewUpdate) {
      if (needsRebuild(update)) this.decorations = build(update.view);
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    eventHandlers: { mousedown: (event, view) => tickHandler(event, view as unknown as TickView) || linkHandler(event, view as unknown as LinkView) },
  },
);
