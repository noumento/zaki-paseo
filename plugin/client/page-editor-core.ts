// BT-5e/T-0181 (PG-9): the page editor's logic, with no page element in it, so the unit tier runs it in Node.
// The editor holds the file's text as read: its own line ending (EditorState.lineSeparator, measured by
// T-0180), its trailing newline or none, tabs and trailing spaces. Enter inserts that line ending and nothing
// else (orchestrator's Q3 ruling: no indent, the markdown keys off; T-0182 adds list continuation, PG-11, through
// continueList, which inserts the same line ending); pasted or dropped
// text takes the page's line ending, and any other change that would carry a different line break is refused
// (Q4), so a save can never write a page whose lines end in two ways. Measured in Node before this module:
// with the separator alone, an inserted bare LF stayed inside a CR LF line, and insertNewlineAndIndent moved
// the spaces of a line holding only spaces.
// BT-5e/T-0184 (PG-13, PG-9): Show markdown turns live formatting off and on through its own compartment.
import { copyLineDown, copyLineUp, defaultKeymap, history, historyKeymap, insertNewline } from "@codemirror/commands";
import { html } from "@codemirror/lang-html";
import { markdown } from "@codemirror/lang-markdown";
import { type Compartment, EditorState, type Extension, type StateEffect } from "@codemirror/state";
import { EditorView, type KeyBinding, keymap } from "@codemirror/view";
import type { PageTreeEntry } from "../shared/page-links";
import { pageCompletion } from "./page-blocks";
import { continueList, type LinkTarget, type LiveColors, liveFormatStyles, liveFormatting, pageLinkHost } from "./page-live-format";
import { lineEndingOf } from "./page-preview";

export type Ending = "\n" | "\r\n";

/** An editor state over the page's text with its own line ending; null when its lines end in mixed ways. */
export function pageState(text: string, extensions: Extension[] = []): EditorState | null {
  const ending = lineEndingOf(text);
  if (ending === "mixed") return null;
  return EditorState.create({ doc: text, extensions: [EditorState.lineSeparator.of(ending), ...extensions] });
}

/** The text a save would write: the lines joined by the page's own line ending. */
export function pageText(state: EditorState): string {
  return state.sliceDoc();
}

/** Text pasted or dropped into the page, its line breaks of any kind turned into the page's own. */
export function sameBreaks(text: string, ending: Ending): string {
  return text.split(/\r\n|\r|\n/).join(ending);
}

/**
 * Refuses any change whose inserted text holds a line break other than the page's own. The state splits
 * inserted text on its own separator only, so a CR or LF left inside an inserted line is a stray break.
 */
export const strayBreakGuard: Extension = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged) return tr;
  let stray = false;
  tr.changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
    for (const line of inserted.iterLines()) if (/[\r\n]/.test(line)) stray = true;
  });
  return stray ? [] : tr;
});

// Enter continues a list at the end of an item (PG-11, T-0182) and is otherwise insertNewline; Shift-Enter is always
// a plain line break. Both insert the page's own line ending.
const ENTER: KeyBinding = { key: "Enter", run: continueList, shift: insertNewline };
const hasEnter = (binding: KeyBinding) => /Enter/.test((binding.key ?? "") + (binding.mac ?? "") + (binding.win ?? "") + (binding.linux ?? ""));
// Copy line up and down build their text with LF whatever the page's ending, so the guard refuses them on a
// CR LF page and the key would do nothing (red-team round 1, N1): they are left out rather than kept silent.
const keep = (binding: KeyBinding) => !hasEnter(binding) && binding.run !== copyLineUp && binding.run !== copyLineDown;

/** The editor's keys: Enter continues a list or inserts the page's line ending, Shift-Enter the line ending only; the default and undo keys stay. */
export const PAGE_KEYS: readonly KeyBinding[] = [ENTER, ...defaultKeymap.filter(keep), ...historyKeymap.filter(keep)];

/**
 * The markdown language with nothing that types for him (red-team round 2, B1): its defaults close an HTML
 * tag when ">" or "</" is typed (lang-html's autoCloseTags), turn a pasted web address over a selection into
 * a link, and offer HTML tag completion. Each is switched off; the language only parses.
 */
export function markdownSupport(): ReturnType<typeof markdown> {
  return markdown({
    addKeymap: false,
    completeHTMLTags: false,
    pasteURLAsLink: false,
    htmlTagLanguage: html({ matchClosingTags: false, autoCloseTags: false }),
  });
}

/** Everything the editor state needs apart from the view's own wiring. */
export function pageExtensions(): Extension[] {
  return [history(), keymap.of(PAGE_KEYS), markdownSupport(), strayBreakGuard];
}

/** Read-only while the saver loads, works or cannot read the page. */
export function readOnlyExtension(readOnly: boolean): Extension {
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)];
}

/** The change that turns a mounted editor read-only or back, in the compartment editorExtensions put it in. */
export function readOnlyEffect(boxes: { readOnly: Compartment }, readOnly: boolean): StateEffect<unknown> {
  return boxes.readOnly.reconfigure(readOnlyExtension(readOnly));
}

/**
 * The saver's current text against the editor's: null when they are the same, else a fresh state over the
 * saver's text with its own line ending (null too when that text is mixed: the tab then shows the preview).
 * A fresh state starts with the cursor at the top and no undo history.
 */
export function syncedState(current: EditorState, truth: string, extensions: () => Extension[]): EditorState | null {
  if (pageText(current) === truth) return null;
  return pageState(truth, extensions());
}

/**
 * Every change the editor makes goes to the saver as the editor's whole text, but only when the change was
 * made on the text the saver holds now. When the saver has already taken a newer text (a change made
 * elsewhere, not yet shown), the keystroke was made on the old text: it is not sent, and the editor takes
 * the saver's text instead (onStale), so the other program's change is never written over unseen
 * (red-team round 1, S2).
 */
export function changeListener(current: () => string, onChange: (text: string) => void, onStale: () => void): Extension {
  return EditorView.updateListener.of((update) => {
    if (!update.docChanged) return;
    if (pageText(update.startState) === current()) onChange(pageText(update.state));
    else onStale();
  });
}

/** Colours from Paseo's theme (page-tab.tsx): the editor's own, plus those live formatting draws with. */
export type EditorColors = LiveColors & { surface: string };

/** The editor's look (T-0182: the approved mock-up's page column, no box border, no placeholder). */
export function themeSpec(colors: EditorColors): Record<string, Record<string, string>> {
  return {
    "&": { color: colors.foreground, backgroundColor: colors.surface, height: "100%", fontSize: "15.5px" },
    ".cm-scroller": { overflow: "auto", fontFamily: "inherit", lineHeight: "1.6" },
    ".cm-content": { caretColor: colors.accent, padding: "24px 20px", maxWidth: "700px", margin: "0 auto" },
    ".cm-cursor": { borderLeftColor: colors.accent },
    "&.cm-focused": { outline: "none" },
    // T-0183: the "/" menu and the "[[" suggestions, in the theme's colours rather than the library's own.
    ".cm-tooltip": { backgroundColor: colors.raised, color: colors.foreground, border: "1px solid " + colors.border, borderRadius: "8px" },
    ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: colors.code, color: colors.foreground },
    ".cm-completionDetail": { color: colors.muted, fontStyle: "normal", marginLeft: "8px" },
    ...liveFormatStyles(colors),
  };
}

export function themeFor(colors: EditorColors): Extension {
  return EditorView.theme(themeSpec(colors));
}

export type EditorWiring = {
  readOnly: boolean;
  /** Show markdown (T-0184, PG-13): live formatting off, the text as typed. */
  showMarkdown: boolean;
  colors: EditorColors;
  label: string;
  /** The open page's path under pages/ (T-0183: left out of the "[[" suggestions). */
  pagePath: string;
  /** The saver's text now. */
  current(): string;
  onChange(text: string): void;
  onStale(): void;
  onBlur(): void;
  /** Opens a pressed link (T-0183, PG-10, PG-12); the editor changes nothing for it. */
  openLink(target: LinkTarget): void;
  /** The project's pages from pages.tree, or null when they could not be listed (T-0183, PG-12). */
  tree(): Promise<readonly PageTreeEntry[] | null>;
};

/** The compartments a mounted editor switches without a change to the text. */
export type EditorBoxes = { readOnly: Compartment; theme: Compartment; format: Compartment };

/** Show markdown's look (T-0184, the approved mock-up's plain file): the text in a monospace font. */
export const MARKDOWN_LOOK: Record<string, Record<string, string>> = {
  ".cm-content": { fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace", fontSize: "14px" },
};

/**
 * Show markdown (T-0184, PG-13, PG-9): off, live formatting draws the page; on, it is out of the configuration, so
 * no mark is hidden, no to-do box is drawn and no press ticks a box or opens a link (both are its mousedown). A
 * reconfiguration changes no text. Live formatting's styles stay in the theme and draw nothing without its classes.
 */
export function formatExtension(showMarkdown: boolean): Extension {
  return showMarkdown ? EditorView.theme(MARKDOWN_LOOK) : liveFormatting;
}

/** The change that turns Show markdown on or off in a mounted editor, in the compartment editorExtensions put it in. */
export function formatEffect(boxes: { format: Compartment }, showMarkdown: boolean): StateEffect<unknown> {
  return boxes.format.reconfigure(formatExtension(showMarkdown));
}

/** The editor's whole configuration; the same list builds the first state and every state synced from the saver. */
export function editorExtensions(wiring: EditorWiring, boxes: EditorBoxes): Extension[] {
  return [
    ...pageExtensions(),
    boxes.readOnly.of(readOnlyExtension(wiring.readOnly)),
    boxes.theme.of(themeFor(wiring.colors)),
    EditorView.lineWrapping,
    boxes.format.of(formatExtension(wiring.showMarkdown)),
    pageCompletion,
    pageLinkHost.of({ openLink: (target) => wiring.openLink(target), tree: () => wiring.tree(), pagePath: wiring.pagePath }),
    EditorView.contentAttributes.of({ "aria-label": wiring.label, spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
    EditorView.clipboardInputFilter.of((text, state) => sameBreaks(text, state.lineBreak === "\r\n" ? "\r\n" : "\n")),
    changeListener(wiring.current, wiring.onChange, wiring.onStale),
    EditorView.domEventHandlers({
      blur: () => {
        wiring.onBlur();
        return false;
      },
    }),
  ];
}

/** The node behind the View, only when it is a page element (nodeType 1, the route T-0180 measured). */
export function mountTarget(node: unknown): object | null {
  if (typeof node !== "object" || node === null) return null;
  return (node as { nodeType?: unknown }).nodeType === 1 ? node : null;
}
