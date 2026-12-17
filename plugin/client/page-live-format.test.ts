// BT-5e/T-0182 (PG-8, PG-10, PG-11, PG-9): live formatting, ticking and list continuation, run on CodeMirror's
// state in Node (no page element). A decoration's kind is read from what it IS (a point or a range, a widget, a
// class), never from a label the module writes on it.
import { undo } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, type Transaction, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { type EditorWiring, editorExtensions, pageExtensions, pageState, pageText, themeSpec } from "./page-editor-core";
import {
  continueList,
  type LinkTarget,
  linkAt,
  linkHandler,
  liveDecorations,
  liveFormatStyles,
  liveFormatting,
  needsRebuild,
  pageLinkHost,
  pageLinksOn,
  TickBox,
  tickChange,
  tickHandler,
} from "./page-live-format";
import { Compartment } from "@codemirror/state";
import { pageLinkNames } from "../shared/page-link-scan";

type Target = { state: EditorState; dispatch: (tr: Transaction) => void };

const open = (text: string, selection?: EditorSelection) => {
  const state = pageState(text, pageExtensions());
  if (state === null) throw new Error("test fixture is mixed");
  expect(syntaxTree(state).length, "the fixture is fully parsed").toBe(state.doc.length);
  return selection === undefined ? state : state.update({ selection }).state;
};
const cursor = (pos: number) => EditorSelection.create([EditorSelection.cursor(pos)]);
const span = (from: number, to: number) => EditorSelection.create([EditorSelection.range(from, to)]);

/** Every decoration as [from, to, kind], kind read from the decoration itself, sorted. */
function kinds(state: EditorState, focused = true): Array<[number, number, string]> {
  const out: Array<[number, number, string]> = [];
  liveDecorations(state, { focused }).between(0, state.doc.length, (from, to, value) => {
    const spec = value.spec as { class?: string; widget?: unknown };
    let kind: string;
    if (!value.point) kind = "mark:" + spec.class;
    else if (spec.widget instanceof TickBox) kind = "tick:" + spec.widget.checked;
    else if (spec.widget !== undefined) kind = "OTHER WIDGET";
    else if (spec.class !== undefined) kind = "line:" + spec.class;
    else kind = "hide";
    out.push([from, to, kind]);
  });
  return out.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2].localeCompare(b[2]));
}
/** The decorations that start on line 1 of a fixture whose cursor sits on its last line, "other". */
const firstLine = (text: string, focused = true) => {
  const state = open(text + "\nother", cursor(text.length + 6));
  const end = state.doc.line(state.doc.lines - 1).to;
  return kinds(state, focused).filter(([from]) => from <= end);
};
const RAW = "line:cm-zk-raw";
const MARK = "mark:cm-zk-mark";

describe("live formatting hides a construct's marks on a line the cursor is not on (PG-8)", () => {
  it.each([
    ["heading 1", "# Title", [[0, 0, "line:cm-zk-h1"], [0, 2, "hide"]]],
    ["heading 2", "## Sub", [[0, 0, "line:cm-zk-h2"], [0, 3, "hide"]]],
    ["heading 3", "### Small", [[0, 0, "line:cm-zk-h3"], [0, 4, "hide"]]],
    ["bold", "a **b** c", [[2, 4, "hide"], [2, 7, "mark:cm-zk-strong"], [5, 7, "hide"]]],
    ["italic", "a *b* c", [[2, 3, "hide"], [2, 5, "mark:cm-zk-em"], [4, 5, "hide"]]],
    ["inline code", "a `b` c", [[2, 3, "hide"], [2, 5, "mark:cm-zk-code"], [4, 5, "hide"]]],
    [
      "a code block",
      "```js\ncode\n```",
      [[0, 0, "line:cm-zk-codeblock"], [0, 3, "hide"], [3, 5, "hide"], [6, 6, "line:cm-zk-codeblock"], [11, 11, "line:cm-zk-codeblock"], [11, 14, "hide"]],
    ],
    ["a bullet", "- item", [[0, 1, "mark:cm-zk-bullet"]]],
    ["an item whose text is indented code, with no box", "-     [ ] code", [[0, 0, "line:cm-zk-codeblock"], [0, 1, "mark:cm-zk-bullet"]]],
    ["a numbered item, whose number stays", "1. one", [[0, 2, "mark:cm-zk-number"]]],
    ["an open to-do", "- [ ] task", [[0, 2, "hide"], [2, 5, "tick:false"]]],
    ["a done to-do", "- [x] done", [[0, 2, "hide"], [2, 5, "tick:true"], [5, 10, "mark:cm-zk-done"]]],
    ["a quote", "> quote", [[0, 0, "line:cm-zk-quote"], [0, 2, "hide"]]],
    ["a divider", "---", [[0, 0, "line:cm-zk-hr"], [0, 3, "hide"]]],
    ["an https link", "[ok](https://a.b)", [[0, 1, "hide"], [1, 3, "mark:cm-zk-link"], [3, 17, "hide"]]],
    ["an http link with a title", '[ok](http://a.b "t")', [[0, 1, "hide"], [1, 3, "mark:cm-zk-link"], [3, 20, "hide"]]],
  ])("%s", (_name, text, expected) => {
    expect(firstLine(text)).toEqual(expected);
  });
});

describe("live formatting shows the marks of the line the cursor is on (PG-8)", () => {
  it.each([
    ["heading 1", "# Title", 3, [[0, 0, "line:cm-zk-h1"], [0, 0, RAW], [0, 2, MARK]]],
    ["bold", "a **b** c", 0, [[0, 0, RAW], [2, 4, MARK], [2, 7, "mark:cm-zk-strong"], [5, 7, MARK]]],
    ["italic", "a *b* c", 0, [[0, 0, RAW], [2, 3, MARK], [2, 5, "mark:cm-zk-em"], [4, 5, MARK]]],
    ["inline code", "a `b` c", 0, [[0, 0, RAW], [2, 3, MARK], [2, 5, "mark:cm-zk-code"], [4, 5, MARK]]],
    ["a bullet", "- item", 6, [[0, 0, RAW], [0, 1, MARK]]],
    ["a numbered item", "1. one", 6, [[0, 0, RAW], [0, 2, "mark:cm-zk-number"]]],
    ["an open to-do", "- [ ] task", 10, [[0, 0, RAW], [0, 2, MARK], [2, 5, MARK]]],
    ["a done to-do", "- [x] done", 10, [[0, 0, RAW], [0, 2, MARK], [2, 5, MARK], [5, 10, "mark:cm-zk-done"]]],
    ["a quote", "> quote", 7, [[0, 0, "line:cm-zk-quote"], [0, 0, RAW], [0, 2, MARK]]],
    ["a divider", "---", 3, [[0, 0, "line:cm-zk-hr"], [0, 0, RAW], [0, 3, MARK]]],
    ["an https link", "[ok](https://a.b)", 0, [[0, 0, RAW], [0, 1, MARK], [1, 3, "mark:cm-zk-link"], [3, 17, MARK]]],
  ])("%s", (_name, text, at, expected) => {
    expect(kinds(open(text, cursor(at)))).toEqual(expected);
  });

  it("only the line of a code block the cursor is on shows its fence", () => {
    expect(kinds(open("```js\ncode\n```", cursor(2)))).toEqual([
      [0, 0, "line:cm-zk-codeblock"],
      [0, 0, RAW],
      [0, 3, MARK],
      [3, 5, MARK],
      [6, 6, "line:cm-zk-codeblock"],
      [11, 11, "line:cm-zk-codeblock"],
      [11, 14, "hide"],
    ]);
  });

  it("a selection across two lines shows both, and the third line stays formatted", () => {
    expect(kinds(open("# A\n# B\n# C", span(1, 5)))).toEqual([
      [0, 0, "line:cm-zk-h1"],
      [0, 0, RAW],
      [0, 2, MARK],
      [4, 4, "line:cm-zk-h1"],
      [4, 4, RAW],
      [4, 6, MARK],
      [8, 8, "line:cm-zk-h1"],
      [8, 10, "hide"],
    ]);
  });

  it("no line shows its marks while the editor does not have focus", () => {
    expect(kinds(open("# A\n# B", cursor(1)), false)).toEqual([
      [0, 0, "line:cm-zk-h1"],
      [0, 2, "hide"],
      [4, 4, "line:cm-zk-h1"],
      [4, 6, "hide"],
    ]);
  });

  it("a bare quote line hides only its own mark, never its line break (red-team round 1, S1)", () => {
    expect(kinds(open("> a\n>\n> b", cursor(0)), false)).toEqual([
      [0, 0, "line:cm-zk-quote"],
      [0, 2, "hide"],
      [4, 4, "line:cm-zk-quote"],
      [4, 5, "hide"],
      [6, 6, "line:cm-zk-quote"],
      [6, 8, "hide"],
    ]);
  });

  it("a setext heading stays as typed: its underline is not hidden (red-team round 1, N1)", () => {
    expect(firstLine("Title\n===")).toEqual([]);
  });

  it("liveDecorations reads only the ranges it is given", () => {
    const state = open("# A\n# B\n# C", cursor(0));
    const out: number[] = [];
    liveDecorations(state, { focused: false, ranges: [{ from: 4, to: 7 }] }).between(0, state.doc.length, (from) => void out.push(from));
    expect(out).toEqual([4, 4]);
  });
});

describe("a page cannot make the editor fetch, load or run anything (PG-10)", () => {
  it.each([
    ["an image", "![img](https://x/i.png)"],
    ["a link inside an image's text", "![a [b](https://x) c](https://y)"],
    ["an img tag", '<img src="https://x/i.png">'],
    ["an inline script tag", "a <script>alert(1)</script> b"],
    ["an autolink", "<https://auto.example>"],
    ["a javascript: link", "[a](javascript:alert(1))"],
    ["a javascript: link carrying a web address", "[a](javascript:go(https://x))"],
    ["a file: link", "[a](file:///etc/passwd)"],
    ["an upper-case HTTP:// link", "[a](HTTP://x)"],
    ["a data: link", "[a](data:text/html,x)"],
    ["a scheme-relative link", "[a](//x.example)"],
    ["an https: link with no slashes", "[a](https:x)"],
    ["a reference link", "[a][ref]\n\n[ref]: https://x"],
  ])("%s stays its own text, with no decoration at all", (_name, text) => {
    expect(firstLine(text)).toEqual([]);
  });

  it.each([
    ["a script block", "<script>\nalert(1)\n</script>"],
    ["an html block holding a link", "<div>\n[a](https://x)\n</div>"],
    ["an html comment", "<!--\n[a](https://x)\n-->"],
  ])("%s stays its own text on every line", (_name, text) => {
    expect(firstLine(text)).toEqual([]);
  });

  it("a link whose hidden part would cross a line is left whole as text", () => {
    expect(firstLine("[a](\nhttps://x)")).toEqual([]);
  });

  it("the to-do box is the only widget in a page holding every construct and every refused one", () => {
    const text = "# T\n- [ ] a\n- [x] b\n![i](https://x/i.png)\n<img src=x>\n<https://a.b>\n[l](https://a.b)\n> q\n---\n`c`\n";
    const widgets: unknown[] = [];
    liveDecorations(open(text, cursor(0)), { focused: false }).between(0, text.length, (_f, _t, value) => {
      if (value.spec.widget !== undefined) widgets.push(value.spec.widget);
    });
    expect([widgets.length, widgets.every((widget) => widget instanceof TickBox)]).toEqual([2, true]);
  });

  it("TickBox draws one span with a fixed class, role and state, and sets nothing else", () => {
    const made: Array<{ tag: string; attributes: Record<string, string>; properties: string[] }> = [];
    const document = {
      createElement(tag: string) {
        const record = { tag, attributes: {} as Record<string, string>, properties: [] as string[] };
        made.push(record);
        const element = {
          setAttribute: (name: string, value: string) => void (record.attributes[name] = value),
        };
        return new Proxy(element, {
          set(target, property, value) {
            record.properties.push(String(property));
            return Reflect.set(target, property, value);
          },
        });
      },
    };
    const view = { dom: { ownerDocument: document } };
    new TickBox(true).toDOM(view as never);
    new TickBox(false).toDOM(view as never);
    expect(made).toEqual([
      { tag: "span", attributes: { class: "cm-zk-tick", role: "checkbox", "aria-checked": "true" }, properties: [] },
      { tag: "span", attributes: { class: "cm-zk-tick", role: "checkbox", "aria-checked": "false" }, properties: [] },
    ]);
  });

  const COLORS = { foreground: "#000001", muted: "#000002", surface: "#000003", raised: "#000004", code: "#000005", accent: "#000006", onAccent: "#000007", border: "#000008" };
  const LOADS = /url\(|@import|expression\(|image-set\(|src:/i;

  it("the editor's styles load nothing (matcher control: each loading form is caught)", () => {
    const offenders = ["background: url(x)", "@import 'x'", "width: expression(1)", "background: image-set('x' 1x)", "src: local(x)"];
    expect([offenders.filter((text) => !LOADS.test(text)), LOADS.test(JSON.stringify(themeSpec(COLORS)))]).toEqual([[], false]);
  });

  it("every colour in the editor's styles comes from the theme, and every theme colour is used", () => {
    const css = JSON.stringify(themeSpec(COLORS));
    const literals = [...new Set(css.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g) ?? [])].sort();
    expect(literals).toEqual(Object.values(COLORS).sort());
  });

  it("liveFormatStyles styles every class live formatting draws", () => {
    const keys = Object.keys(liveFormatStyles(COLORS)).join(" ");
    const missing = ["h1", "h2", "h3", "strong", "em", "code", "codeblock", "bullet", "number", "quote", "hr", "link", "done", "raw", "mark", "tick"].filter(
      (name) => !keys.includes(".cm-zk-" + name),
    );
    expect(missing).toEqual([]);
  });
});

/** Applies a transaction spec the way the view would, and returns the new text. */
const applied = (state: EditorState, spec: TransactionSpec | null) => (spec === null ? null : pageText(state.update(spec).state));

describe("ticking a to-do changes only the character between the brackets (PG-11, PG-9)", () => {
  it.each([
    ["an open to-do", "- [ ] a", 2, "- [x] a"],
    ["a done to-do", "- [x] a", 2, "- [ ] a"],
    ["an upper-case X", "- [X] a", 2, "- [ ] a"],
    ["a star item", "* [ ] a", 2, "* [x] a"],
    ["a plus item", "+ [ ] a", 2, "+ [x] a"],
    ["a nested item", "- a\n  - [ ] b", 8, "- a\n  - [x] b"],
    ["an item in a quote", "> - [ ] q", 4, "> - [x] q"],
    ["an empty to-do", "- [ ]", 2, "- [x]"],
    ["a CR LF page", "a\r\n- [ ] b\r\nc\r\n", 4, "a\r\n- [x] b\r\nc\r\n"],
  ])("tickChange ticks %s and leaves every other byte", (_name, text, pos, expected) => {
    expect(applied(open(text), tickChange(open(text), pos))).toBe(expected);
  });

  it.each([
    ["the list marker", "- [ ] a", 0],
    ["the middle of the box", "- [ ] a", 3],
    ["a box inside a code block", "```\n- [ ] a\n```", 6],
    ["a numbered item", "1. [ ] x", 3],
    ["a box with no space after it", "- [ ]x", 2],
    ["brackets in a paragraph", "text [ ] a", 5],
    ["no list marker", "-[ ] a", 1],
    ["brackets in an item's indented code (red-team round 1, N2)", "-     [ ] code", 6],
  ])("tickChange refuses %s", (_name, text, pos) => {
    expect(tickChange(open(text), pos)).toBeNull();
  });

  it("tickChange refuses on a read-only page", () => {
    const state = pageState("- [ ] a", [...pageExtensions(), EditorState.readOnly.of(true)]);
    expect([state && tickChange(state, 2), state && tickChange(pageState("- [ ] a", pageExtensions()) as EditorState, 2) !== null]).toEqual([null, true]);
  });
});

const BOX = { getAttribute: (name: string) => (name === "class" ? "cm-zk-tick" : null) };
const PLAIN = { getAttribute: (name: string) => (name === "class" ? "cm-line" : null) };

function tickView(text: string, readOnly = false, boxAt = 0) {
  const calls = { changes: [] as string[], dispatched: 0, prevented: 0 };
  const wiring: EditorWiring = {
    readOnly,
    showMarkdown: false,
    colors: { foreground: "#111", muted: "#666", surface: "#fff", raised: "#fafafa", code: "#eee", accent: "#00f", onAccent: "#fff", border: "#ccc" },
    label: "Edit plan.md",
    pagePath: "plan.md",
    current: () => text,
    onChange: (next) => void calls.changes.push(next),
    onStale: () => undefined,
    onBlur: () => undefined,
    openLink: () => undefined,
    tree: async () => null,
  };
  const start = pageState(text, editorExtensions(wiring, { readOnly: new Compartment(), theme: new Compartment(), format: new Compartment() }));
  if (start === null) throw new Error("fixture is mixed");
  const view = {
    state: start,
    posAtDOM: () => boxAt,
    dispatch(spec: TransactionSpec) {
      calls.dispatched += 1;
      const tr = view.state.update(spec);
      for (const listener of tr.state.facet(EditorView.updateListener)) listener({ docChanged: tr.docChanged, startState: view.state, state: tr.state } as never);
      view.state = tr.state;
    },
  };
  const event = (target: unknown, button = 0) => ({ target, button, preventDefault: () => void (calls.prevented += 1) });
  return { view, calls, event, start };
}

describe("a press on the box ticks it through the editor's own path (PG-11, PG-9)", () => {
  it("tickHandler dispatches one change through the editor's configuration, and the saver gets the whole text", () => {
    const { view, calls, event } = tickView("a\r\n- [ ] b", false, 4);
    expect([tickHandler(event(BOX), view as never), calls.dispatched, calls.changes, calls.prevented]).toEqual([true, 1, ["a\r\n- [x] b"], 1]);
  });

  it("undo after a tick gives back the exact bytes", () => {
    const { view, event } = tickView("a\r\n- [ ] b", false, 4);
    tickHandler(event(BOX), view as never);
    let back = view.state;
    undo({ state: view.state, dispatch: (tr) => void (back = tr.state) });
    expect(pageText(back)).toBe("a\r\n- [ ] b");
  });

  it("tickHandler leaves a press anywhere but the box to the editor", () => {
    const { view, calls, event } = tickView("- [ ] b", false, 2);
    expect([tickHandler(event(PLAIN), view as never), tickHandler(event(null), view as never), calls.dispatched, calls.prevented]).toEqual([false, false, 0, 0]);
  });

  it("tickHandler ignores a press with any button but the main one", () => {
    const { view, calls, event } = tickView("- [ ] b", false, 2);
    expect([tickHandler(event(BOX, 2), view as never), calls.dispatched]).toEqual([false, 0]);
  });

  it("tickHandler changes nothing on a read-only page but still keeps the press from moving the cursor", () => {
    const { view, calls, event } = tickView("- [ ] b", true, 2);
    expect([tickHandler(event(BOX), view as never), calls.dispatched, calls.changes, calls.prevented]).toEqual([true, 0, [], 1]);
  });
});

describe("the mounted editor's press handler is tickHandler (PG-11)", () => {
  it("liveFormatting's only press handler is mousedown, and it ticks the box through the view", () => {
    const handlers = (liveFormatting as unknown as { domEventHandlers: Record<string, { call?: unknown }> }).domEventHandlers;
    const mousedown = handlers.mousedown as unknown as (this: unknown, event: unknown, view: unknown) => boolean;
    const { view, calls, event } = tickView("- [ ] b", false, 2);
    expect([Object.keys(handlers), mousedown.call({}, event(BOX), view), calls.changes]).toEqual([["mousedown"], true, ["- [x] b"]]);
  });
});

describe("moving the cursor writes nothing (PG-9)", () => {
  it("selection changes over a page holding every construct send no change to the saver", () => {
    const text = "# T\r\n- [ ] a\r\n> q\r\n[l](https://a.b)\r\n";
    const { view, calls } = tickView(text);
    for (let pos = 0; pos <= view.state.doc.length; pos += 1) view.dispatch({ selection: cursor(pos) });
    view.dispatch({ selection: span(0, view.state.doc.length) });
    expect([calls.changes, pageText(view.state)]).toEqual([[], text]);
  });
});

describe("the view rebuilds its decorations whenever what they read changes (PG-8)", () => {
  const base = open("# A");
  const typed = base.update({ changes: { from: 3, insert: "b" } }).state;
  const quiet = { docChanged: false, selectionSet: false, viewportChanged: false, focusChanged: false, startState: base, state: base };
  it.each([
    ["the text changes", { ...quiet, docChanged: true, state: typed }, true],
    ["the selection moves", { ...quiet, selectionSet: true }, true],
    ["the viewport scrolls", { ...quiet, viewportChanged: true }, true],
    ["focus changes", { ...quiet, focusChanged: true }, true],
    ["the parse tree grows", { ...quiet, state: base.update({}).state, startState: open("# A") }, true],
    ["nothing it reads changes", quiet, false],
  ])("needsRebuild answers correctly when %s", (_name, update, expected) => {
    expect(needsRebuild(update as never)).toBe(expected);
  });
});

/** Runs a state command the way a key press would, and returns the state it produced (or the same state). */
function press(state: EditorState, command: (target: Target) => boolean): EditorState {
  let next = state;
  command({ state, dispatch: (tr) => void (next = tr.state) });
  return next;
}
const enterAt = (text: string, selection: EditorSelection) => pageText(press(open(text, selection), continueList as never));

describe("Enter at the end of a list item starts the next one (PG-11, PG-9)", () => {
  it.each([
    ["a dash item", "- item", 6, "- item\n- "],
    ["a star item", "* item", 6, "* item\n* "],
    ["a plus item", "+ item", 6, "+ item\n+ "],
    ["an indented item", "  - item", 8, "  - item\n  - "],
    ["an item spaced by a tab", "-\titem", 6, "-\titem\n-\t"],
    ["an open to-do", "- [ ] task", 10, "- [ ] task\n- [ ] "],
    ["a done to-do, whose next one is open", "- [x] done", 10, "- [x] done\n- [ ] "],
    ["a numbered item, leaving the next number alone", "1. one\n2. two", 6, "1. one\n2. \n2. two"],
    ["a numbered item with a parenthesis", "9) nine", 7, "9) nine\n10) "],
    ["a numbered item with wide spacing", "1.  wide", 8, "1.  wide\n2.  "],
    ["an item of a CR LF page", "- a\r\nb", 3, "- a\r\n- \r\nb"],
    ["a numbered item of a CR LF page", "1. a\r\n2. b", 4, "1. a\r\n2. \r\n2. b"],
  ])("%s", (_name, text, at, expected) => {
    expect(enterAt(text, cursor(at))).toBe(expected);
  });
});

describe("Enter on an empty item ends the list (PG-11, PG-9)", () => {
  it.each([
    ["an empty dash item", "- ", 2, ""],
    ["an empty to-do", "- [ ] ", 6, ""],
    ["an empty done to-do with no space", "- [x]", 5, ""],
    ["an empty indented item after a blank line", "a\n\n  - ", 7, "a\n\n"],
    ["an empty numbered item", "1. a\n2. ", 8, "1. a\n"],
    ["an empty item between two others", "- a\n- \n- c", 6, "- a\n\n- c"],
    ["an empty item of a CR LF page", "- a\r\n- \r\n- c", 6, "- a\r\n\r\n- c"],
  ])("%s is cleared and no line is added", (_name, text, at, expected) => {
    expect(enterAt(text, cursor(at))).toBe(expected);
  });
});

describe("Enter anywhere else is a plain line break (PG-11, PG-9)", () => {
  it.each([
    ["the middle of an item", "- item", cursor(3), "- i\ntem"],
    ["a list-looking line inside a code block", "```\n- x\n```", cursor(7), "```\n- x\n\n```"],
    ["an item inside a quote", "> - q", cursor(5), "> - q\n"],
    ["a dash with no space", "-x", cursor(2), "-x\n"],
    ["a line of only spaces", "  \r\nb", cursor(2), "  \r\n\r\nb"],
    ["a ten-digit number", "999999999. x", cursor(12), "999999999. x\n"],
    ["a selection inside an item", "- item", span(2, 6), "- \n"],
  ])("%s", (_name, text, selection, expected) => {
    expect(enterAt(text, selection)).toBe(expected);
  });

  it("continueList does nothing on a read-only page", () => {
    const state = pageState("- a", [...pageExtensions(), EditorState.readOnly.of(true)]);
    let sent = 0;
    const ran = state && (continueList as unknown as (target: Target) => boolean)({ state: state.update({ selection: cursor(3) }).state, dispatch: () => void (sent += 1) });
    expect([ran, sent]).toEqual([false, 0]);
  });
});

// BT-5e/T-0183 (PG-10, PG-12): page links drawn as links, and pressing a link's drawn text.
const LINK_TEXT = "mark:cm-zk-pagelink";

describe("a page link is drawn as a link only where it is page text (PG-12, PG-10)", () => {
  it.each([
    ["a page link", "see [[Plan]]", [[4, 6, "hide"], [6, 10, LINK_TEXT], [10, 12, "hide"]]],
    ["a page link with a folder", "[[Notes/Plan]]", [[0, 2, "hide"], [2, 12, LINK_TEXT], [12, 14, "hide"]]],
    ["two page links", "[[a]] [[b]]", [[0, 2, "hide"], [2, 3, LINK_TEXT], [3, 5, "hide"], [6, 8, "hide"], [8, 9, LINK_TEXT], [9, 11, "hide"]]],
  ])("%s", (_name, text, expected) => {
    expect(firstLine(text)).toEqual(expected);
  });

  it("a page link on the line the cursor is on shows its brackets muted", () => {
    const state = open("see [[Plan]]", cursor(0));
    expect(kinds(state)).toEqual([[0, 0, RAW], [4, 6, MARK], [6, 10, LINK_TEXT], [10, 12, MARK]]);
  });

  it.each([
    ["inside inline code", "`[[Plan]]`"],
    ["inside a fenced code block", "```\n[[Plan]]\n```"],
    ["inside an indented code block", "    [[Plan]]"],
    ["inside an image's text", "![[[Plan]]](x.png)"],
    ["inside raw HTML", '<a title="[[Plan]]">x</a>'],
    ["inside an HTML block", "<div>\n[[Plan]]\n</div>"],
    ["inside an autolink", "<https://a.b/[[Plan]]>"],
    ["inside a web link's address", "[x](https://a.b/?q=[[Plan]])"],
    ["across two lines", "[[Pl\nan]]"],
    ["with an empty name", "[[]]"],
    ["past the link text cap", "[[" + "a".repeat(401) + "]]"],
  ])("no page link is drawn %s", (_name, text) => {
    const state = open(text + "\nother", cursor(text.length + 6));
    expect(kinds(state).filter(([, , kind]) => kind === LINK_TEXT)).toEqual([]);
  });

  it("the cap itself is drawn: a 400-character name is a page link (control)", () => {
    const text = "[[" + "a".repeat(400) + "]]";
    const state = open(text + "\nother", cursor(text.length + 6));
    expect(kinds(state).filter(([, , kind]) => kind === LINK_TEXT)).toEqual([[2, 402, LINK_TEXT]]);
  });

  it("pageLinksOn names each page link of a line with its span", () => {
    const state = open("a [[One]] b [[Two/x]]");
    expect(pageLinksOn(state, state.doc.line(1))).toEqual([
      { from: 2, to: 9, name: "One" },
      { from: 12, to: 21, name: "Two/x" },
    ]);
  });
});

describe("linkAt says which link a press on drawn text opens (PG-10, PG-12)", () => {
  /** The target at pos of the first line, with the cursor on a second line and the editor focused. */
  const at = (text: string, pos: number, focused = true) => linkAt(open(text + "\nother", cursor(text.length + 6)), pos, focused);

  it("linkAt gives a web link's address on its label", () => {
    expect([at("[ok](https://a.b/c)", 1), at("[ok](http://a.b)", 2)]).toEqual([
      { kind: "web", url: "https://a.b/c" },
      { kind: "web", url: "http://a.b" },
    ]);
  });

  it("linkAt gives a page link's name on its name", () => {
    expect([at("see [[Plan]]", 6), at("see [[Plan]]", 9)]).toEqual([
      { kind: "page", name: "Plan" },
      { kind: "page", name: "Plan" },
    ]);
  });

  it.each([
    ["a javascript: target", "[ok](javascript:alert(1))", 1],
    ["a file: target", "[ok](file:///etc/passwd)", 1],
    ["a data: target", "[ok](data:text/html,x)", 1],
    ["an upper-case HTTP:// target", "[ok](HTTP://a.b)", 1],
    ["a mixed-case Https:// target", "[ok](Https://a.b)", 1],
    ["a bare www. target", "[ok](www.a.b)", 1],
    ["a relative target", "[ok](plan.md)", 1],
    ["an image", "![ok](https://a.b/x.png)", 2],
    ["a web link inside an image's text", "![[ok](https://a.b)](x.png)", 3],
    ["an autolink", "<https://a.b>", 3],
    ["raw HTML", '<a href="https://a.b">ok</a>', 15],
    ["a reference link", "[ok][r]\n\n[r]: https://a.b", 1],
    ["the link's opening bracket", "[ok](https://a.b)", 0],
    ["the link's address", "[ok](https://a.b)", 8],
    ["text beside the link", "x [ok](https://a.b)", 0],
    ["a page link's brackets", "see [[Plan]]", 4],
    ["text beside a page link", "see [[Plan]]", 1],
    ["a page link inside code", "`[[Plan]]`", 4],
  ])("linkAt gives nothing for %s", (_name, text, pos) => {
    expect(at(text, pos)).toBeNull();
  });

  it("linkAt gives nothing on the line the cursor is on while the editor has focus, where the marks show", () => {
    const state = open("[ok](https://a.b) [[Plan]]", cursor(0));
    expect([linkAt(state, 1, true), linkAt(state, 21, true), linkAt(state, 1, false), linkAt(state, 21, false)]).toEqual([
      null,
      null,
      { kind: "web", url: "https://a.b" },
      { kind: "page", name: "Plan" },
    ]);
  });
});

/** A view stand-in over the editor's configuration with a recording link host; the pressed element is given. */
function linkView(text: string, pos: number, focused = false, withHost = true) {
  const calls = { opened: [] as LinkTarget[], dispatched: 0, prevented: 0, changes: [] as string[] };
  const host = { openLink: (target: LinkTarget) => void calls.opened.push(target), tree: async () => null, pagePath: "here.md" };
  const start = pageState(text, [...pageExtensions(), ...(withHost ? [pageLinkHost.of(host)] : [])]);
  if (start === null) throw new Error("fixture is mixed");
  const view = {
    state: start.update({ selection: cursor(start.doc.length) }).state,
    hasFocus: focused,
    posAtDOM: () => pos,
    dispatch: () => void (calls.dispatched += 1),
  };
  const element = (className: string | null, parent: unknown = null) => ({ getAttribute: (name: string) => (name === "class" ? className : null), parentNode: parent });
  const event = (target: unknown, button = 0) => ({ target, button, preventDefault: () => void (calls.prevented += 1) });
  return { view, calls, event, element };
}

describe("pressing a link's drawn text opens it and changes nothing (PG-10, PG-12, PG-9)", () => {
  it("linkHandler hands a web link to the host, keeps the press from moving the cursor, and dispatches no change", () => {
    const { view, calls, event, element } = linkView("[ok](https://a.b)\nlast", 1);
    const before = view.state.doc.toString();
    expect([linkHandler(event(element("cm-zk-link")), view as never), calls.opened, calls.prevented, calls.dispatched, view.state.doc.toString() === before]).toEqual([
      true,
      [{ kind: "web", url: "https://a.b" }],
      1,
      0,
      true,
    ]);
  });

  it("linkHandler hands a page link's name to the host", () => {
    const { view, calls, event, element } = linkView("see [[Plan]]\nlast", 6);
    expect([linkHandler(event(element("cm-zk-pagelink")), view as never), calls.opened, calls.dispatched]).toEqual([true, [{ kind: "page", name: "Plan" }], 0]);
  });

  it("linkHandler finds the link from a styled element inside its text (bold in a link)", () => {
    const { view, calls, event, element } = linkView("[**ok**](https://a.b)\nlast", 3);
    const inner = element(null, element("cm-zk-strong cm-zk-link"));
    expect([linkHandler(event(inner), view as never), calls.opened]).toEqual([true, [{ kind: "web", url: "https://a.b" }]]);
  });

  it.each([
    ["plain text", () => "cm-line", 0],
    ["no element", () => null, 0],
  ])("linkHandler leaves a press on %s to the editor", (_name, cls, button) => {
    const { view, calls, event, element } = linkView("[ok](https://a.b)\nlast", 1);
    const target = cls() === null ? null : element(cls());
    expect([linkHandler(event(target, button), view as never), calls.opened, calls.prevented]).toEqual([false, [], 0]);
  });

  it("linkHandler leaves a press with any button but the main one to the editor", () => {
    const { view, calls, event, element } = linkView("[ok](https://a.b)\nlast", 1);
    expect([linkHandler(event(element("cm-zk-link"), 2), view as never), calls.opened]).toEqual([false, []]);
  });

  it("linkHandler leaves a press on a link-classed element whose link is not a web link to the editor", () => {
    const { view, calls, event, element } = linkView("[ok](javascript:x)\nlast", 1);
    expect([linkHandler(event(element("cm-zk-link")), view as never), calls.opened, calls.prevented]).toEqual([false, [], 0]);
  });

  it("linkHandler leaves a press on the line he is editing to the editor, so the cursor goes there", () => {
    const { view, calls, event, element } = linkView("last\n[ok](https://a.b)", 6, true);
    expect([linkHandler(event(element("cm-zk-link")), view as never), calls.opened]).toEqual([false, []]);
  });

  it("linkHandler opens nothing when the editor was given no host", () => {
    const { view, calls, event, element } = linkView("[ok](https://a.b)\nlast", 1, false, false);
    expect([linkHandler(event(element("cm-zk-link")), view as never), calls.opened]).toEqual([false, []]);
  });

  it("liveFormatting's mousedown opens a pressed link and still ticks a pressed box", () => {
    const handlers = (liveFormatting as unknown as { domEventHandlers: Record<string, unknown> }).domEventHandlers;
    const mousedown = handlers.mousedown as (this: unknown, event: unknown, view: unknown) => boolean;
    const { view, calls, event, element } = linkView("[ok](https://a.b)\nlast", 1);
    expect([Object.keys(handlers), mousedown.call({}, event(element("cm-zk-link")), view), calls.opened]).toEqual([["mousedown"], true, [{ kind: "web", url: "https://a.b" }]]);
  });
});

// BT-5e/T-0185 (PG-12, PG-13): the server's "Linked from" finds page links by pageLinkNames (shared/page-link-scan.ts),
// parsing the page itself; it must name exactly the links the editor draws. One row per syntax node class the rule
// leaves out (each row also proves its text holds that class in the editor's own tree), plus prose controls.
describe("pageLinkNames names exactly the page links the editor finds (PG-12, PG-13)", () => {
  /** Every page link the editor finds, line by line, over a fully parsed state with the page's own line ending. */
  const editorNames = (text: string) => {
    const state = open(text);
    const names: string[] = [];
    for (let n = 1; n <= state.doc.lines; n++) for (const span of pageLinksOn(state, state.doc.line(n))) names.push(span.name);
    return names;
  };
  const holds = (text: string, node: string) => {
    let found = false;
    syntaxTree(open(text)).iterate({ enter: (n) => void (n.name === node && (found = true)) });
    return found;
  };

  it.each([
    ["InlineCode", "`[[Hidden]]` [[Shown]]\n"],
    ["CodeText", "~~~\n[[Hidden]]\n~~~\n\n[[Shown]]\n"],
    ["FencedCode", "```\n[[Hidden]]\n```\n\n[[Shown]]\n"],
    ["CodeBlock", "Text\n\n    [[Hidden]]\n\n[[Shown]]\n"],
    ["HTMLBlock", "<div>\n[[Hidden]]\n</div>\n\n[[Shown]]\n"],
    ["HTMLTag", '<a title="[[Hidden]]">x</a> [[Shown]]\n'],
    ["CommentBlock", "<!-- [[Hidden]] -->\n\n[[Shown]]\n"],
    ["Comment", "x <!-- [[Hidden]] --> [[Shown]]\n"],
    ["ProcessingInstructionBlock", "<?php [[Hidden]] ?>\n\n[[Shown]]\n"],
    ["ProcessingInstruction", "x <?p [[Hidden]] ?> [[Shown]]\n"],
    ["Image", "![[[Hidden]]](pic.png) [[Shown]]\n"],
    ["URL", "[text]([[Hidden]]) [[Shown]]\n"],
    ["Autolink", "<https://example.test/[[Hidden]]> [[Shown]]\n"],
    ["FencedCode", "```[[Hidden]]\ncode\n```\n\n[[Shown]]\n"],
    ["Emphasis", "![*[[Hidden]]*](pic.png) [[Shown]]\n"],
  ])("pageLinkNames agrees with the editor on a page holding %s", (node, text) => {
    expect([holds(text, node), pageLinkNames(text), editorNames(text)]).toEqual([true, ["Shown"], ["Shown"]]);
  });

  it.each([
    ["prose links of every kind of line", "# [[Head]]\n\nText [[One]] and [[Two/x]].\n\n- [[Item]]\n- [ ] [[Todo]]\n> [[Quote]]\n"],
    ["a page link as a web link's words", "[[[Words]]](https://example.test)\n"],
    ["a CR LF page with a link after an HTML block", "<div>\r\nbox\r\n</div>\r\n\r\n[[After]]\r\n"],
    ["a CR LF page with a fenced code block", "```\r\n[[Hidden]]\r\n```\r\n[[After]]\r\n"],
    ["names at and past the length cap", "[[" + "a".repeat(400) + "]] [[" + "a".repeat(401) + "]]\n"],
  ])("pageLinkNames agrees with the editor on %s", (_label, text) => {
    const names = editorNames(text);
    expect([names.length > 0, pageLinkNames(text)]).toEqual([true, names]);
  });
});
