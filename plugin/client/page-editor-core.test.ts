// BT-5e/T-0181 (PG-9, PG-8): the page editor keeps every byte he did not change. Runs CodeMirror's state in
// Node (no page element): the round trip, one inserted character, Enter, undo, paste and stray line breaks,
// the sync from the saver, the mount check, and source pins on the two React files no unit test renders.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { acceptCompletion, autocompletion, CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { copyLineDown, copyLineUp, insertNewline, insertNewlineAndIndent, undo } from "@codemirror/commands";
import { autoCloseTags } from "@codemirror/lang-html";
import { deleteMarkupBackward, insertNewlineContinueMarkup, markdown, pasteURLAsLink } from "@codemirror/lang-markdown";
import { Compartment, EditorSelection, EditorState, type Extension, StateField, type Transaction } from "@codemirror/state";
import { EditorView, keymap, ViewPlugin } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import {
  changeListener,
  editorExtensions,
  type EditorWiring,
  markdownSupport,
  mountTarget,
  PAGE_KEYS,
  pageExtensions,
  pageState,
  pageText,
  formatEffect,
  formatExtension,
  MARKDOWN_LOOK,
  readOnlyEffect,
  readOnlyExtension,
  sameBreaks,
  strayBreakGuard,
  syncedState,
  themeSpec,
} from "./page-editor-core";
import { COMPLETION_CONFIG, pageCompletion, pageSuggestions, slashMenu } from "./page-blocks";
import { continueList, type LinkTarget, liveFormatting, pageLinkHost } from "./page-live-format";

const FILES: Array<[string, string]> = [
  ["LF with a trailing newline", "# Title\n\nSome **bold** text.\n- [ ] a to-do\n"],
  ["CR LF with a trailing newline", "# Title\r\n\r\nSome **bold** text.\r\n- [x] done\r\n"],
  ["LF with no trailing newline", "# Title\nlast line"],
  ["CR LF with no trailing newline", "# Title\r\nlast line"],
  ["trailing spaces and tabs", "a line   \n\tindented\t\n  \n"],
  ["a line of only spaces, CR LF", "  \r\n\t\r\nend\r\n"],
  ["emoji, Arabic and CJK", "👋🏽 مرحبا 你好\r\n第二行\r\n"],
  ["a byte-order mark", "﻿# Title\r\nbody\r\n"],
  ["a U+2028 inside a line", "one still one\nnext\n"],
  ["one line, no break", "just this"],
  ["empty", ""],
];

type Target = { state: EditorState; dispatch: (tr: Transaction) => void };
/** Runs a state command the way a key press would, and returns the state it produced (or the same state). */
function press(state: EditorState, command: (target: Target) => boolean): EditorState {
  let next = state;
  command({ state, dispatch: (tr) => void (next = tr.state) });
  return next;
}
const open = (text: string) => {
  const state = pageState(text, pageExtensions());
  if (state === null) throw new Error("test fixture is mixed");
  return state;
};
const at = (state: EditorState, pos: number) => state.update({ selection: EditorSelection.cursor(pos) }).state;
const enterKey = () => {
  const run = PAGE_KEYS.find((binding) => binding.key === "Enter")?.run;
  expect(typeof run, "PAGE_KEYS has an Enter binding").toBe("function");
  return run as unknown as (target: Target) => boolean;
};

describe("the editor gives back the file exactly (PG-9)", () => {
  it.each(FILES)("pageText gives back the exact file when %s is opened and not edited", (_name, text) => {
    expect(pageText(open(text))).toBe(text);
  });

  it.each(FILES)("one inserted character changes only that character when %s is edited", (_name, text) => {
    const state = open(text);
    const middle = Math.floor(state.doc.length / 2);
    const offset = state.sliceDoc(0, middle).length;
    const edited = state.update({ changes: { from: middle, insert: "x" } }).state;
    expect(pageText(edited)).toBe(text.slice(0, offset) + "x" + text.slice(offset));
  });

  it("pageState keeps the CR LF separator, so a CR LF page has as many lines as it has CR LF", () => {
    const state = open("a\r\nb\r\nc");
    expect([state.doc.lines, state.lineBreak]).toEqual([3, "\r\n"]);
  });

  it("pageState refuses a text whose lines end in mixed ways", () => {
    expect([pageState("a\r\nb\nc"), pageState("a\rb")]).toEqual([null, null]);
  });

  it("undo after an edit gives back the exact original bytes of a CR LF page", () => {
    const text = "  \r\nb\r\n";
    const typed = press(at(open(text), 4), enterKey());
    expect([pageText(typed) !== text, pageText(press(typed, undo))]).toEqual([true, text]);
  });
});

describe("Enter inserts the page's own line ending and nothing else (PG-9, Q3)", () => {
  it("Enter on a CR LF page inserts exactly CR LF", () => {
    expect(pageText(press(at(open("ab\r\ncd"), 1), enterKey()))).toBe("a\r\nb\r\ncd");
  });

  it("Enter on an LF page inserts exactly LF", () => {
    expect(pageText(press(at(open("ab\ncd"), 1), enterKey()))).toBe("a\nb\ncd");
  });

  it("Enter at the end of a line of only spaces keeps his spaces where they are", () => {
    expect(pageText(press(at(open("  \r\nb"), 2), enterKey()))).toBe("  \r\n\r\nb");
  });

  // T-0182 replaced "Enter in a list item does not continue the list or indent" (T-0181's Q3 ruling), which PG-11 reverses.
  it("Enter at the end of a list item continues it with the same indent and marker", () => {
    expect(pageText(press(at(open("  - item"), 8), enterKey()))).toBe("  - item\n  - ");
  });

  it("insertNewlineAndIndent would have moved his spaces, so it is not what Enter runs (control)", () => {
    expect(pageText(press(at(open("  \r\nb"), 2), insertNewlineAndIndent))).not.toBe("  \r\n\r\nb");
  });

  it("PAGE_KEYS binds Enter to continueList and Shift-Enter to insertNewline and binds no other Enter key", () => {
    const enter = PAGE_KEYS.filter((binding) => (binding.key ?? "").includes("Enter") || (binding.mac ?? "").includes("Enter"));
    expect(enter.map((binding) => [binding.key, binding.run, binding.shift])).toEqual([["Enter", continueList, insertNewline]]);
  });

  it("the editor's key bindings hold no other Enter and none of the markdown list keys", () => {
    const bindings = open("x").facet(keymap).flat();
    const enter = bindings.filter((binding) => /Enter/.test((binding.key ?? "") + (binding.mac ?? "") + (binding.win ?? "")));
    const markdownKeys = bindings.filter((binding) => binding.run === insertNewlineContinueMarkup || binding.run === deleteMarkupBackward);
    expect([bindings.length > 20, enter.map((binding) => binding.run), markdownKeys]).toEqual([true, [continueList], []]);
  });
});

describe("paste and stray line breaks keep one line ending (PG-9, Q4)", () => {
  it.each([
    ["a\nb", "\r\n", "a\r\nb"],
    ["a\r\nb", "\r\n", "a\r\nb"],
    ["a\rb", "\r\n", "a\r\nb"],
    ["a\r\nb\nc\rd", "\n", "a\nb\nc\nd"],
    ["a\r\n\r\nb", "\n", "a\n\nb"],
    ["no break", "\n", "no break"],
  ] as const)("sameBreaks turns %j into the page's %j", (text, ending, expected) => {
    expect(sameBreaks(text, ending)).toBe(expected);
  });

  it.each([
    ["a bare LF into a CR LF page", "a\r\nb", "x\ny"],
    ["a lone CR into a CR LF page", "a\r\nb", "x\ry"],
    ["a CR LF into an LF page", "a\nb", "x\r\ny"],
    ["a lone CR into an LF page", "a\nb", "x\ry"],
  ])("a change inserting %s is refused and the page is unchanged", (_name, text, insert) => {
    const state = open(text);
    expect(pageText(state.update({ changes: { from: 1, insert } }).state)).toBe(text);
  });

  it.each([
    ["CR LF into a CR LF page", "a\r\nb", "x\r\ny", "ax\r\ny\r\nb"],
    ["LF into an LF page", "a\nb", "x\ny", "ax\ny\nb"],
    ["text with no break", "a\r\nb", "xy", "axy\r\nb"],
  ])("a change inserting %s goes through (control)", (_name, text, insert, expected) => {
    expect(pageText(open(text).update({ changes: { from: 1, insert } }).state)).toBe(expected);
  });

  it("the stray-break guard is what refuses: without it a bare LF lands inside a CR LF line (control)", () => {
    const bare = EditorState.create({ doc: "a\r\nb", extensions: [EditorState.lineSeparator.of("\r\n")] });
    const guarded = EditorState.create({ doc: "a\r\nb", extensions: [EditorState.lineSeparator.of("\r\n"), strayBreakGuard] });
    const insert = { changes: { from: 1, insert: "x\ny" } };
    expect([bare.update(insert).state.sliceDoc(), guarded.update(insert).state.sliceDoc()]).toEqual(["ax\ny\r\nb", "a\r\nb"]);
  });
});

describe("the editor follows the saver when the page changes elsewhere (PG-4, PG-9)", () => {
  it("syncedState does nothing when the editor already holds the saver's text", () => {
    let built = 0;
    const extensions = () => {
      built += 1;
      return pageExtensions();
    };
    expect([syncedState(open("a\r\nb"), "a\r\nb", extensions), built]).toEqual([null, 0]);
  });

  it("syncedState gives a state over the saver's text with that text's own line ending", () => {
    const next = syncedState(open("a\r\nb"), "a\nb\nc", () => [EditorState.tabSize.of(7)]);
    expect([next && pageText(next), next?.lineBreak, next?.tabSize]).toEqual(["a\nb\nc", "\n", 7]);
  });

  it("syncedState gives no editor state for a saver text whose lines end in mixed ways", () => {
    expect(syncedState(open("a\r\nb"), "a\r\nb\nc", pageExtensions)).toBeNull();
  });
});

describe("read-only and the mount check (PG-8)", () => {
  it("readOnlyExtension makes the state read-only and the view not editable, and back", () => {
    const facets = (readOnly: boolean) => {
      const state = EditorState.create({ extensions: [readOnlyExtension(readOnly)] });
      return [state.readOnly, state.facet(EditorView.editable)];
    };
    expect([facets(true), facets(false)]).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  it("mountTarget takes a page element and refuses anything else", () => {
    const element = { nodeType: 1 };
    expect([mountTarget(element) === element, mountTarget(null), mountTarget(undefined), mountTarget({ nodeType: 3 }), mountTarget({}), mountTarget({ nodeType: "1" }), mountTarget("div")]).toEqual([
      true,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});

describe("no key the editor binds is silently refused on a CR LF page (red-team round 1, N1)", () => {
  it("PAGE_KEYS leaves out copy line up and down, which build their text with LF", () => {
    expect(PAGE_KEYS.filter((binding) => binding.run === copyLineUp || binding.run === copyLineDown)).toEqual([]);
  });

  it("every key that dispatches over a multi-line CR LF selection changes the page, the selection or the state", () => {
    const state = open("ab\r\ncd\r\n  ef\r\ngh").update({ selection: EditorSelection.range(1, 11) }).state;
    const refused: string[] = [];
    let changed = 0;
    for (const binding of PAGE_KEYS) {
      for (const run of [binding.run, binding.shift]) {
        if (run === undefined) continue;
        let sent: Transaction | null = null;
        // Commands that need a real view (cursor moves by screen position) throw here; none of them edits text.
        try {
          (run as unknown as (target: Target) => boolean)({ state, dispatch: (next) => void (sent = next) });
        } catch {
          continue;
        }
        const tr = sent as Transaction | null;
        if (tr === null) continue;
        if (tr.docChanged) changed += 1;
        else if (tr.state.selection.eq(state.selection) && tr.effects.length === 0) refused.push(String(binding.key ?? binding.mac));
      }
    }
    expect([changed > 5, refused]).toEqual([true, []]);
  });
});

const COLORS = { foreground: "#111", muted: "#666", surface: "#fff", raised: "#fafafa", code: "#eee", accent: "#00f", onAccent: "#fff", border: "#ccc" };
function wired(overrides: Partial<EditorWiring> = {}) {
  const calls = { changes: [] as string[], stale: 0, blur: 0, opened: [] as LinkTarget[], trees: 0 };
  const wiring: EditorWiring = {
    readOnly: false,
    showMarkdown: false,
    colors: COLORS,
    label: "Edit plan.md",
    pagePath: "Notes/plan.md",
    current: () => "a\r\nb",
    onChange: (text) => void calls.changes.push(text),
    onStale: () => void (calls.stale += 1),
    onBlur: () => void (calls.blur += 1),
    openLink: (target) => void calls.opened.push(target),
    tree: async () => {
      calls.trees += 1;
      return [{ kind: "page", path: "Notes/plan.md" }];
    },
    ...overrides,
  };
  return { wiring, calls, boxes: { readOnly: new Compartment(), theme: new Compartment(), format: new Compartment() } };
}
/** Hands an editor update to every update listener in the state, as the view does after a change. */
function update(state: EditorState, changes: { from: number; insert: string }) {
  const tr = state.update({ changes });
  for (const listener of tr.state.facet(EditorView.updateListener)) listener({ docChanged: tr.docChanged, startState: state, state: tr.state } as never);
  return tr.state;
}

describe("the editor's whole configuration (editorExtensions, red-team round 1, B1)", () => {
  it("editorExtensions carries the stray-break guard: a bare LF into a CR LF page is refused", () => {
    const { wiring, boxes } = wired();
    const state = pageState("a\r\nb", editorExtensions(wiring, boxes));
    expect(state && pageText(state.update({ changes: { from: 1, insert: "x\ny" } }).state)).toBe("a\r\nb");
  });

  // T-0183: the completion's own Enter (acceptCompletion) sits before continueList; it picks only while a menu is
  // open and otherwise declines, so Enter falls through to continueList.
  it("editorExtensions carries the page keys, so Enter on a CR LF page inserts CR LF", () => {
    const { wiring, boxes } = wired();
    const state = pageState("ab\r\ncd", editorExtensions(wiring, boxes));
    const enter = state?.facet(keymap).flat().filter((binding) => binding.key === "Enter") ?? [];
    const declines = state !== null && acceptCompletion({ state, dispatch: () => undefined } as never);
    expect([enter.map((binding) => binding.run), declines, state && pageText(press(at(state, 1), enterKey()))]).toEqual([[acceptCompletion, continueList], false, "a\r\nb\r\ncd"]);
  });

  it("editorExtensions carries undo history", () => {
    const { wiring, boxes } = wired();
    const state = pageState("a\r\nb", editorExtensions(wiring, boxes));
    const typed = state && state.update({ changes: { from: 1, insert: "x" } }).state;
    expect(typed && pageText(press(typed, undo))).toBe("a\r\nb");
  });

  it("editorExtensions is read-only exactly when the wiring says so", () => {
    const ro = (readOnly: boolean) => {
      const { wiring, boxes } = wired({ readOnly });
      const state = pageState("a", editorExtensions(wiring, boxes));
      return [state?.readOnly, state?.facet(EditorView.editable)];
    };
    expect([ro(true), ro(false)]).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  it("editorExtensions labels the editor and turns spellcheck, autocorrect and capitals off", () => {
    const { wiring, boxes } = wired();
    const state = pageState("a", editorExtensions(wiring, boxes));
    const attrs: Record<string, string> = Object.assign({}, ...(state?.facet(EditorView.contentAttributes) ?? []).filter((value) => typeof value === "object"));
    const { "aria-label": label, spellcheck, autocorrect, autocapitalize } = attrs;
    expect({ "aria-label": label, spellcheck, autocorrect, autocapitalize }).toEqual({
      "aria-label": "Edit plan.md",
      spellcheck: "false",
      autocorrect: "off",
      autocapitalize: "off",
    });
  });

  it("editorExtensions converts pasted text to the page's own line ending", () => {
    const { wiring, boxes } = wired();
    const crlf = pageState("a\r\nb", editorExtensions(wiring, boxes));
    const lf = pageState("a\nb", editorExtensions(wiring, boxes));
    const paste = (state: EditorState | null) => state && state.facet(EditorView.clipboardInputFilter).reduce((text, filter) => filter(text, state), "x\ny\r\nz\rw");
    expect([paste(crlf), paste(lf)]).toEqual(["x\r\ny\r\nz\r\nw", "x\ny\nz\nw"]);
  });

  it("editorExtensions sends every change made on the saver's text to the saver as the whole text", () => {
    const { wiring, boxes, calls } = wired();
    const state = pageState("a\r\nb", editorExtensions(wiring, boxes));
    if (state === null) throw new Error("fixture is mixed");
    update(state, { from: 1, insert: "x" });
    expect([calls.changes, calls.stale]).toEqual([["ax\r\nb"], 0]);
  });
});

/** Every extension inside an extension tree: arrays, language supports, precedence and compartment wrappers. */
function flatten(extension: unknown, seen = new Set<unknown>()): unknown[] {
  if (seen.has(extension)) return [];
  seen.add(extension);
  if (Array.isArray(extension)) return extension.flatMap((item) => flatten(item, seen));
  if (typeof extension !== "object" || extension === null) return [extension];
  // A compartment's instance answers its own extension getter with itself, so its contents are read through inner first (T-0184).
  const inner = (extension as { inner?: unknown }).inner ?? (extension as { extension?: unknown }).extension;
  return inner === undefined ? [extension] : [extension, ...flatten(inner, seen)];
}

describe("nothing in the editor types for him (red-team round 2, B1)", () => {
  it("the editor's configuration has no input handler, while the markdown defaults bring lang-html's autoCloseTags (control)", () => {
    const { wiring, boxes } = wired();
    const ours = pageState("<div", editorExtensions(wiring, boxes));
    const defaults = EditorState.create({ doc: "<div", extensions: [markdown({ addKeymap: false })] });
    expect([ours?.facet(EditorView.inputHandler).length, defaults.facet(EditorView.inputHandler).length, flatten(markdown({ addKeymap: false })).includes(autoCloseTags)]).toEqual([0, 1, true]);
  });

  it("markdownSupport leaves out paste-as-link, which the markdown defaults include (control)", () => {
    expect([flatten(markdownSupport()).includes(pasteURLAsLink), flatten(markdown({ addKeymap: false })).includes(pasteURLAsLink)]).toEqual([false, true]);
  });

  it("markdownSupport offers no HTML tag completion, which the markdown defaults offer (control)", () => {
    const ours = EditorState.create({ doc: "<d", extensions: [markdownSupport()] });
    const defaults = EditorState.create({ doc: "<d", extensions: [markdown({ addKeymap: false })] });
    expect([ours.languageDataAt("autocomplete", 2).length, defaults.languageDataAt("autocomplete", 2).length > 0]).toEqual([0, true]);
  });
});

/**
 * The DOM event names every view plugin in a state's configuration handles. CodeMirror keeps view plugins in
 * an unexported facet, so this reads the state's internal configuration; the versions are pinned, and a
 * shape change fails the control below rather than passing.
 */
function domHandlerNames(state: EditorState): string[] {
  const facets = (state as unknown as { config: { facets: Record<string, Array<{ value?: unknown }>> } }).config.facets;
  const names = Object.values(facets)
    .flat()
    .flatMap((provider) => {
      const plugin = (provider.value as { plugin?: { domEventHandlers?: object; domEventObservers?: object } } | undefined)?.plugin;
      return plugin === undefined ? [] : [...Object.keys(plugin.domEventHandlers ?? {}), ...Object.keys(plugin.domEventObservers ?? {})];
    });
  return [...new Set(names)].sort();
}

describe("everything in the editor's setup that can change his text is listed by equality (red-team round 3, S1)", () => {
  // T-0183 moved this listing by two names and no count: the completion's compositionstart and compositionend
  // observers (they change no text); keydown now also carries the completion's keys and its commit-character
  // handler (inert: no option sets commit characters, pinned below); mousedown now also opens a pressed link
  // (it dispatches no change, pinned in page-live-format.test.ts); and the tooltip's scroll observer, which only
  // re-measures where the menu sits.
  it("editorExtensions registers exactly the stray-break guard, one paste filter and the beforeinput, keydown, focus, blur, composition, tooltip scroll and to-do-or-link mousedown handlers", () => {
    const { wiring, boxes } = wired();
    const state = pageState("a\r\nb", editorExtensions(wiring, boxes));
    if (state === null) throw new Error("fixture is mixed");
    const guard = EditorState.create({ extensions: strayBreakGuard }).facet(EditorState.transactionFilter);
    expect({
      transactionFilter: state.facet(EditorState.transactionFilter).length,
      guardIsTheFilter: state.facet(EditorState.transactionFilter)[0] === guard[0],
      changeFilter: state.facet(EditorState.changeFilter).length,
      transactionExtender: state.facet(EditorState.transactionExtender).length,
      inputHandler: state.facet(EditorView.inputHandler).length,
      clipboardInputFilter: state.facet(EditorView.clipboardInputFilter).length,
      clipboardOutputFilter: state.facet(EditorView.clipboardOutputFilter).length,
      domHandlers: domHandlerNames(state),
    }).toEqual({
      transactionFilter: 1,
      guardIsTheFilter: true,
      changeFilter: 0,
      transactionExtender: 0,
      inputHandler: 0,
      clipboardInputFilter: 1,
      clipboardOutputFilter: 0,
      domHandlers: ["beforeinput", "blur", "compositionend", "compositionstart", "focus", "keydown", "mousedown", "scroll"],
    });
  });

  // T-0184 moves this listing by one name and no count: with Show markdown on, live formatting is out of the
  // configuration, so its mousedown (the to-do tick and the link press) is gone and nothing else changes.
  it("with Show markdown on, the listing is the same but for live formatting's mousedown, which is gone (T-0184, PG-13)", () => {
    const { wiring, boxes } = wired({ showMarkdown: true });
    const state = pageState("a\r\nb", editorExtensions(wiring, boxes));
    if (state === null) throw new Error("fixture is mixed");
    expect({
      transactionFilter: state.facet(EditorState.transactionFilter).length,
      changeFilter: state.facet(EditorState.changeFilter).length,
      transactionExtender: state.facet(EditorState.transactionExtender).length,
      inputHandler: state.facet(EditorView.inputHandler).length,
      clipboardInputFilter: state.facet(EditorView.clipboardInputFilter).length,
      clipboardOutputFilter: state.facet(EditorView.clipboardOutputFilter).length,
      domHandlers: domHandlerNames(state),
    }).toEqual({
      transactionFilter: 1,
      changeFilter: 0,
      transactionExtender: 0,
      inputHandler: 0,
      clipboardInputFilter: 1,
      clipboardOutputFilter: 0,
      domHandlers: ["beforeinput", "blur", "compositionend", "compositionstart", "focus", "keydown", "scroll"],
    });
  });

  it("editorExtensions installs live formatting once (T-0182)", () => {
    const { wiring, boxes } = wired();
    expect(flatten(editorExtensions(wiring, boxes)).filter((extension) => extension === liveFormatting).length).toBe(1);
  });

  it("editorExtensions installs the completion once, configured once, asking exactly the two Zaki sources (T-0183, T-0181 round 3, N1)", () => {
    const { wiring, boxes } = wired();
    const ours = flatten(editorExtensions(wiring, boxes));
    const configs = ours.filter((extension) => (extension as { value?: { override?: unknown } }).value?.override !== undefined);
    expect([
      flatten(pageCompletion).every((part) => ours.includes(part)),
      configs.length,
      (configs[0] as { value?: unknown } | undefined)?.value === COMPLETION_CONFIG,
      COMPLETION_CONFIG.override.length,
      COMPLETION_CONFIG.override[0] === slashMenu,
      COMPLETION_CONFIG.override[1] === pageSuggestions,
    ]).toEqual([true, 1, true, 2, true, true]);
  });

  it("the language still carries completion sources inside an embedded script, which the override never asks (control)", () => {
    const { wiring, boxes } = wired();
    const state = pageState("<script>\nlet x = 1\n</script>\n", editorExtensions(wiring, boxes));
    if (state === null) throw new Error("fixture is mixed");
    expect(state.languageDataAt("autocomplete", 12).length).toBeGreaterThan(0);
  });

  it("no menu or suggestion option carries commit characters, so the completion's keydown commit handler stays inert", async () => {
    const { wiring, boxes } = wired({ tree: async () => [{ kind: "page", path: "Notes/plan.md" }, { kind: "page", path: "other.md" }] });
    const state = pageState("/", editorExtensions(wiring, boxes));
    const links = pageState("[[", editorExtensions(wiring, boxes));
    if (state === null || links === null) throw new Error("fixture is mixed");
    const result = slashMenu(new CompletionContext(state, 1, false)) as CompletionResult;
    const suggested = (await pageSuggestions(new CompletionContext(links, 2, false))) as CompletionResult;
    const carrying = [...result.options, ...suggested.options].filter((option) => option.commitCharacters !== undefined);
    expect([result.commitCharacters, suggested.commitCharacters, result.options.length, suggested.options.length, carrying]).toEqual([undefined, undefined, 8, 1, []]);
  });

  it("editorExtensions gives live formatting and the suggestions the wiring's link host", async () => {
    const { wiring, boxes, calls } = wired();
    const state = pageState("a", editorExtensions(wiring, boxes));
    const host = state?.facet(pageLinkHost);
    host?.openLink({ kind: "page", name: "x" });
    const tree = await host?.tree();
    expect([host?.pagePath, calls.opened, calls.trees, tree]).toEqual(["Notes/plan.md", [{ kind: "page", name: "x" }], 1, [{ kind: "page", path: "Notes/plan.md" }]]);
  });

  it("the markdown defaults register a paste handler and an input handler, so the listing sees them (control)", () => {
    const defaults = EditorState.create({ extensions: [markdown()] });
    expect([domHandlerNames(defaults).includes("paste"), defaults.facet(EditorView.inputHandler).length]).toEqual([true, 1]);
  });
});

describe("the editor's look (T-0182, the approved mock-up)", () => {
  it("themeSpec draws the editor with the theme's text and surface, the page's font size and no box border", () => {
    expect(themeSpec(COLORS)["&"]).toEqual({ color: "#111", backgroundColor: "#fff", height: "100%", fontSize: "15.5px" });
  });

  it("themeSpec draws the block menu and the suggestions in the theme's colours (T-0183)", () => {
    const spec = themeSpec(COLORS);
    expect([spec[".cm-tooltip"], spec[".cm-tooltip-autocomplete ul li[aria-selected]"], spec[".cm-completionDetail"]]).toEqual([
      { backgroundColor: COLORS.raised, color: COLORS.foreground, border: "1px solid " + COLORS.border, borderRadius: "8px" },
      { backgroundColor: COLORS.code, color: COLORS.foreground },
      { color: COLORS.muted, fontStyle: "normal", marginLeft: "8px" },
    ]);
  });
});

describe("the mounted editor turns read-only and back (red-team round 2, S1)", () => {
  it("readOnlyEffect on the configuration's own compartments makes an editable editor read-only and back", () => {
    const { wiring, boxes } = wired({ readOnly: false });
    const state = pageState("a", editorExtensions(wiring, boxes));
    const locked = state?.update({ effects: readOnlyEffect(boxes, true) }).state;
    const unlocked = locked?.update({ effects: readOnlyEffect(boxes, false) }).state;
    expect([
      [state?.readOnly, state?.facet(EditorView.editable)],
      [locked?.readOnly, locked?.facet(EditorView.editable)],
      [unlocked?.readOnly, unlocked?.facet(EditorView.editable)],
    ]).toEqual([
      [false, true],
      [true, false],
      [false, true],
    ]);
  });
});

/** Applies effects as the view would, handing the update to every update listener; returns the new state and whether the text changed. */
function reconfigured(state: EditorState, effects: ReturnType<typeof formatEffect>) {
  const tr = state.update({ effects });
  for (const listener of tr.state.facet(EditorView.updateListener)) listener({ docChanged: tr.docChanged, startState: state, state: tr.state } as never);
  return { state: tr.state, changed: tr.docChanged };
}
const hasLiveFormatting = (state: EditorState) => domHandlerNames(state).includes("mousedown");

describe("Show markdown turns live formatting off and on in the same editor and changes no byte (T-0184, PG-13, PG-9)", () => {
  it.each([
    ["CR LF", "# Title\r\n- [ ] a to-do\r\nsee [[Plan]] and [x](https://example.com)\r\n"],
    ["LF, no trailing newline", "# Title\n- [x] done\ttab  "],
  ])("turning it on and off again on a %s page keeps the text identical and sends the saver nothing", (_name, text) => {
    const { wiring, boxes, calls } = wired({ current: () => text });
    const start = pageState(text, editorExtensions(wiring, boxes));
    if (start === null) throw new Error("fixture is mixed");
    const on = reconfigured(start, formatEffect(boxes, true));
    const off = reconfigured(on.state, formatEffect(boxes, false));
    expect([hasLiveFormatting(start), hasLiveFormatting(on.state), hasLiveFormatting(off.state), on.changed, off.changed, pageText(off.state) === text, calls.changes, calls.stale]).toEqual([
      true,
      false,
      true,
      false,
      false,
      true,
      [],
      0,
    ]);
  });

  it("editing stays allowed while Show markdown is on: a typed character reaches the saver", () => {
    const { wiring, boxes, calls } = wired({ showMarkdown: true, current: () => "a\r\nb" });
    const state = pageState("a\r\nb", editorExtensions(wiring, boxes));
    if (state === null) throw new Error("fixture is mixed");
    update(state, { from: 1, insert: "x" });
    expect([state.readOnly, state.facet(EditorView.editable), calls.changes]).toEqual([false, true, ["ax\r\nb"]]);
  });

  it("the wiring's showMarkdown decides whether live formatting is in a fresh configuration, as a resync from the saver builds it", () => {
    const off = wired({ showMarkdown: false });
    const on = wired({ showMarkdown: true });
    const count = (extensions: unknown) => flatten(extensions).filter((extension) => extension === liveFormatting).length;
    expect([count(editorExtensions(off.wiring, off.boxes)), count(editorExtensions(on.wiring, on.boxes))]).toEqual([1, 0]);
  });

  it("formatExtension is live formatting when off, and the markdown look with no live formatting when on", () => {
    const flat = flatten(formatExtension(true));
    const css = (extension: Extension) =>
      EditorState.create({ extensions: extension })
        .facet(EditorView.styleModule)
        .map((module) => module.getRules())
        .join("\n");
    expect([
      formatExtension(false) === liveFormatting,
      flat.includes(liveFormatting),
      MARKDOWN_LOOK[".cm-content"]?.fontFamily.includes("monospace"),
      css(formatExtension(true)).includes("monospace"),
      css(formatExtension(false)).includes("monospace"),
    ]).toEqual([true, false, true, true, false]);
  });

  it("the \"/\" menu and the \"[[\" suggestions stay while Show markdown is on", () => {
    const { wiring, boxes } = wired({ showMarkdown: true });
    expect(flatten(pageCompletion).every((part) => flatten(editorExtensions(wiring, boxes)).includes(part))).toBe(true);
  });
});

describe("a keystroke made on an older text than the saver's is not sent (red-team round 1, S2)", () => {
  it("changeListener sends the editor's text when the change was made on the saver's text", () => {
    const sent: string[] = [];
    let stale = 0;
    const state = EditorState.create({ doc: "abc", extensions: [changeListener(() => "abc", (text) => void sent.push(text), () => void (stale += 1))] });
    update(state, { from: 3, insert: "d" });
    expect([sent, stale]).toEqual([["abcd"], 0]);
  });

  it("changeListener sends nothing and asks for the saver's text when the saver already holds another text", () => {
    const sent: string[] = [];
    let stale = 0;
    const state = EditorState.create({ doc: "abc", extensions: [changeListener(() => "from elsewhere", (text) => void sent.push(text), () => void (stale += 1))] });
    update(state, { from: 3, insert: "d" });
    expect([sent, stale]).toEqual([[], 1]);
  });

  it("changeListener ignores an update that changed no text", () => {
    const sent: string[] = [];
    let stale = 0;
    const state = EditorState.create({ doc: "abc", extensions: [changeListener(() => "other", (text) => void sent.push(text), () => void (stale += 1))] });
    for (const listener of state.facet(EditorView.updateListener)) listener({ docChanged: false, startState: state, state } as never);
    expect([sent, stale]).toEqual([[], 0]);
  });
});

// SOURCE PINS: the page tab and the editor module are React Native screens no unit test renders.
describe("the page tab's wiring (source pins, PG-8)", () => {
  const HERE = dirname(fileURLToPath(import.meta.url));
  const trimmed = (file: string) =>
    readFileSync(join(HERE, file), "utf8")
      .split("\n")
      .map((line) => line.trim());
  const once = (lines: string[], line: string) => lines.filter((candidate) => candidate === line).length;

  it("page-tab.tsx has no text box, side preview width or toggle, and wires the editor block from editorBlock", () => {
    const tab = readFileSync(join(HERE, "page-tab.tsx"), "utf8");
    const lines = trimmed("page-tab.tsx");
    expect([
      /\bTextInput\b/.test(tab),
      tab.includes("WIDE_MIN_WIDTH"),
      tab.includes("showPreview"),
      once(lines, "const block = editorBlock(state.status, state.text, unavailable);"),
      once(lines, '{block.kind === "editor" ? ('),
      once(lines, ') : block.kind === "read-only" ? ('),
      once(lines, "<Text style={styles.muted}>{block.line}</Text>"),
      once(lines, "<Markdown>{pageMarkdown(state.text)}</Markdown>"),
      once(lines, "text={state.text}"),
      once(lines, "readOnly={!editable || state.busy}"),
      once(lines, "onChange={(text) => saver.current?.edit(text)}"),
      once(lines, "onBlur={() => saver.current?.blur()}"),
      once(lines, "onUnavailable={() => setUnavailable(true)}"),
      once(lines, 'current={() => saver.current?.state().text ?? ""}'),
    ]).toEqual([false, false, false, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it("page-tab.tsx hands the editor every colour it draws with from Paseo's theme, and page-editor.tsx re-themes on each (T-0182)", () => {
    const tab = trimmed("page-tab.tsx");
    const editor = trimmed("page-editor.tsx");
    expect([
      once(
        tab,
        "colors={{ foreground: props.theme.colors.foreground, muted: props.theme.colors.foregroundMuted, surface: props.theme.colors.surface0, raised: props.theme.colors.surface1, code: props.theme.colors.surface2, accent: props.theme.colors.accent, onAccent: props.theme.colors.accentForeground, border: props.theme.colors.border }}",
      ),
      once(editor, "const { foreground, muted, surface, raised, code, accent, onAccent, border } = props.colors;"),
      once(editor, "viewRef.current?.dispatch({ effects: boxes.current.theme.reconfigure(themeFor({ foreground, muted, surface, raised, code, accent, onAccent, border })) });"),
      once(editor, "}, [foreground, muted, surface, raised, code, accent, onAccent, border]);"),
    ]).toEqual([1, 1, 1, 1]);
  });

  it("page-tab.tsx hands the editor the page's path, the link opener and the project's tree, and opens links only through openWebLink and openPageLink (T-0183)", () => {
    const tab = readFileSync(join(HERE, "page-tab.tsx"), "utf8");
    const lines = trimmed("page-tab.tsx");
    expect([
      once(lines, "pagePath={page.path}"),
      once(lines, "openLink={openLink}"),
      once(lines, "tree={() => listPages({ slug: page.slug }).then(treeEntries, () => null)}"),
      once(lines, "void openWebLink(target.url, openExternal).then(setLinkLine);"),
      once(lines, "openPageLink(deps, page.slug, target.name).then("),
      once(lines, "workspaceLayout: props.workspaceLayout,"),
      once(lines, "{linkLine !== null ? <Text style={styles.muted}>{linkLine}</Text> : null}"),
      (tab.match(/openExternal\(/g) ?? []).length,
      (tab.match(/\.open\(/g) ?? []).length,
    ]).toEqual([1, 1, 1, 1, 1, 1, 1, 0, 0]);
  });

  it("page-editor.tsx mounts only into a checked node on web, with editorExtensions, and syncs from the saver's live text", () => {
    const text = readFileSync(join(HERE, "page-editor.tsx"), "utf8");
    const lines = trimmed("page-editor.tsx");
    expect([
      once(lines, 'const node = Platform.OS === "web" ? mountTarget(host.current) : null;'),
      once(lines, "if (node === null) {"),
      once(lines, "latest.current.onUnavailable();"),
      once(lines, "const state = pageState(latest.current.current(), extensions());"),
      once(lines, "const view = new EditorView({ parent: node as never, state });"),
      once(lines, "editorExtensions("),
      once(lines, "readOnly: latest.current.readOnly,"),
      once(lines, "current: () => latest.current.current(),"),
      once(lines, "onChange: (text) => latest.current.onChange(text),"),
      once(lines, "onStale: () => void Promise.resolve().then(syncRef.current),"),
      once(lines, "onBlur: () => latest.current.onBlur(),"),
      once(lines, "pagePath: latest.current.pagePath,"),
      once(lines, "openLink: (target) => latest.current.openLink(target),"),
      once(lines, "tree: () => latest.current.tree(),"),
      once(lines, "const next = syncedState(view.state, latest.current.current(), extensions);"),
      once(lines, "if (next !== null) view.setState(next);"),
      once(lines, "useEffect(() => syncRef.current(), [props.text]);"),
      once(lines, "}, [props.readOnly]);"),
      once(lines, "viewRef.current?.dispatch({ effects: readOnlyEffect(boxes.current, props.readOnly) });"),
      once(lines, "latest.current = props;"),
      // T-0184: Show markdown, read by every configuration the editor builds and switched in the mounted one.
      once(lines, "showMarkdown: latest.current.showMarkdown,"),
      once(lines, "viewRef.current?.dispatch({ effects: formatEffect(boxes.current, props.showMarkdown) });"),
      once(lines, "}, [props.showMarkdown]);"),
      once(lines, "const boxes = useRef({ readOnly: new Compartment(), theme: new Compartment(), format: new Compartment() });"),
      (text.match(/new EditorView\(/g) ?? []).length,
      (text.match(/\.dispatch\(/g) ?? []).length,
    ]).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 3]);
  });
});
