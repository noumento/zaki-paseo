// BT-5e/T-0183 (PG-11, PG-12, PG-9): the "/" menu and the "[[" suggestions, run as completion sources on
// CodeMirror's state in Node. A pick is applied through a view stand-in whose dispatch runs the editor's own
// configuration (the stray-break guard included), as a press or Enter in the mounted editor does.
import { closeCompletion, type Completion, CompletionContext, type CompletionResult, completionStatus, startCompletion } from "@codemirror/autocomplete";
import { undo } from "@codemirror/commands";
import { EditorSelection, type EditorState, type TransactionSpec } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import type { PageTreeEntry } from "../shared/page-links";
import { BLOCKS, linkQueryAt, pageCompletion, pageSuggestions, slashAt, slashMenu } from "./page-blocks";
import { pageExtensions, pageState, pageText } from "./page-editor-core";
import { type LinkTarget, pageLinkHost } from "./page-live-format";

type Host = { trees: number; tree: PageTreeEntry[] | null; pagePath: string };

/** A state over text with the cursor at its end (or at pos), the editor's own extensions, the completion and a link host. */
function setup(text: string, pos?: number, host: Host | null = null) {
  const extensions = [...pageExtensions(), pageCompletion];
  if (host !== null) {
    extensions.push(
      pageLinkHost.of({
        openLink: (_target: LinkTarget) => undefined,
        tree: async () => {
          host.trees += 1;
          return host.tree;
        },
        pagePath: host.pagePath,
      }),
    );
  }
  const start = pageState(text, extensions);
  if (start === null) throw new Error("fixture is mixed");
  return start.update({ selection: EditorSelection.cursor(pos ?? start.doc.length) }).state;
}

/** A view stand-in: dispatch applies the spec through the state's own configuration. */
function viewOf(state: EditorState) {
  const view = {
    state,
    sent: 0,
    dispatch(spec: TransactionSpec) {
      view.sent += 1;
      view.state = view.state.update(spec).state;
    },
  };
  return view;
}

const labels = (result: CompletionResult | null) => (result === null ? null : result.options.map((option) => option.label));

/** Runs a completion's apply as the completion does on a pick, and returns the view. */
function pick(state: EditorState, result: CompletionResult | null, label: string) {
  if (result === null) throw new Error("no completion result");
  const option = result.options.find((candidate) => candidate.label === label) as Completion;
  const view = viewOf(state);
  (option.apply as (view: unknown, completion: Completion, from: number, to: number) => void)(view, option, result.from, result.to ?? state.selection.main.head);
  return view;
}

const menu = (state: EditorState) => slashMenu(new CompletionContext(state, state.selection.main.head, false)) as CompletionResult | null;

const ALL = ["Heading", "Subheading", "To-do", "Bullet list", "Numbered list", "Quote", "Divider", "Link to a page"];

describe('typing "/" on an empty line opens the block menu (PG-11)', () => {
  it("the menu lists exactly PG-11's eight blocks, in order", () => {
    expect([BLOCKS.map((block) => block.label), labels(menu(setup("/")))]).toEqual([ALL, ALL]);
  });

  it.each([
    ["an empty first line", "/", 1, 0],
    ["an empty line after text", "a\n/", 3, 2],
    ["an empty line of a CR LF page (a line break is one position)", "a\r\n/\r\nb", 3, 2],
    ["an indented empty line", "  /", 3, 2],
  ])("slashAt finds the slash on %s", (_name, text, cursorAt, from) => {
    const state = setup(text, cursorAt);
    expect(slashAt(state, state.selection.main.head)).toEqual({ from, query: "" });
  });

  it.each([
    ["after text on the line", "a/"],
    ["after a space and text", "a /"],
    ["in a web address", "https://a.b/"],
    ["a second slash", "//"],
    ["inside a fenced code block", "```\n/"],
    ["a filter longer than thirty characters", "/" + "a".repeat(31)],
    ["a filter with a bracket", "/a[b"],
  ])("the menu does not open %s", (_name, text) => {
    expect(menu(setup(text))).toBeNull();
  });

  it("the menu does not open when text follows the cursor on the line", () => {
    expect(menu(setup("/x", 1))).toBeNull();
  });

  it("the menu does not open on a line of text with a slash typed at its start (control: same slash, line not empty)", () => {
    expect([menu(setup("/abc def", 8)), labels(menu(setup("/", 1)))?.length]).toEqual([null, 8]);
  });
});

describe("typing filters the menu (PG-11)", () => {
  it.each([
    ["/sub", ["Subheading"]],
    ["/head", ["Heading", "Subheading"]],
    ["/LIST", ["Bullet list", "Numbered list"]],
    ["/link to", ["Link to a page"]],
    ["/to-do", ["To-do"]],
  ])("%s shows %j", (text, expected) => {
    expect(labels(menu(setup(text)))).toEqual(expected);
  });

  it("a filter no block matches shows no menu", () => {
    expect(menu(setup("/zzz"))).toBeNull();
  });

  it("the menu's result starts after the slash and does not let the library filter it again", () => {
    const result = menu(setup("a\n/sub"));
    expect([result?.from, result?.to, result?.filter]).toEqual([3, 6, false]);
  });
});

describe("picking a block replaces the slash and what follows it with that block's markdown (PG-11, PG-9)", () => {
  it.each([
    ["Heading", "# "],
    ["Subheading", "## "],
    ["To-do", "- [ ] "],
    ["Bullet list", "- "],
    ["Numbered list", "1. "],
    ["Quote", "> "],
    ["Link to a page", "[["],
  ])("%s on an LF page", (label, line) => {
    const state = setup("top\n\n/");
    const view = pick(state, menu(state), label);
    expect([pageText(view.state), view.state.selection.main.head]).toEqual(["top\n\n" + line, 5 + line.length]);
  });

  it.each([
    ["Heading", "/hea", "# "],
    ["To-do", "/to", "- [ ] "],
    ["Numbered list", "/num", "1. "],
  ])("%s on a CR LF page replaces the typed filter and keeps every other byte", (label, filter, line) => {
    const state = setup("top\r\n\r\n" + filter + "\r\nend", 5 + filter.length);
    const view = pick(state, menu(state), label);
    expect(pageText(view.state)).toBe("top\r\n\r\n" + line + "\r\nend");
  });

  it.each([
    ["the first line", "/", "---\n", 4],
    ["a line after an empty line", "a\n\n/", "a\n\n---\n", 7],
    ["a line under text, which must not turn into a heading", "a\n/", "a\n\n---\n", 7],
    ["a CR LF line under text", "a\r\n/", "a\r\n\r\n---\r\n", 7],
    ["a CR LF line after an empty line", "a\r\n\r\n/", "a\r\n\r\n---\r\n", 7],
  ])("Divider on %s adds the page's own line endings", (_name, text, expected, head) => {
    const state = setup(text);
    const view = pick(state, menu(state), "Divider");
    expect([pageText(view.state), view.state.selection.main.head]).toEqual([expected, head]);
  });

  it("each pick is one change the editor's configuration accepts, and undo gives back the exact bytes", () => {
    const outcomes = ALL.map((label) => {
      const state = setup("x\r\n/");
      const view = pick(state, menu(state), label);
      let back = view.state;
      undo({ state: view.state, dispatch: (tr) => void (back = tr.state) });
      return [view.sent >= 1, pageText(view.state) !== "x\r\n/", pageText(back)];
    });
    expect(outcomes).toEqual(ALL.map(() => [true, true, "x\r\n/"]));
  });

  it("picking Link to a page starts the page suggestions", () => {
    const state = setup("/");
    const view = pick(state, menu(state), "Link to a page");
    expect([pageText(view.state), completionStatus(view.state)]).toEqual(["[[", "pending"]);
  });

  // Red-team round 1, S1: the menu is open over the typed "/" itself, and Escape's binding is pinned by identity.
  it("Escape closes the menu opened over a typed slash and leaves the slash as typed", () => {
    const view = viewOf(setup("a\r\n/"));
    startCompletion(view as never);
    const open = completionStatus(view.state);
    const closed = closeCompletion(view as never);
    expect([open, closed, completionStatus(view.state), pageText(view.state)]).toEqual(["pending", true, null, "a\r\n/"]);
  });

  it("the first Escape binding of the editor's keys is the completion's closeCompletion", () => {
    const escape = setup("/").facet(keymap).flat().filter((binding) => binding.key === "Escape");
    expect(escape[0]?.run).toBe(closeCompletion);
  });
});

const page = (path: string): PageTreeEntry => ({ kind: "page", path });
const TREE: PageTreeEntry[] = [
  { kind: "folder", path: "Diligence notes" },
  page("here.md"),
  page("Financials.md"),
  page("Diligence notes/Financials.md"),
  page("Alpha/Meetings.md"),
  page("Beta/Meetings.md"),
  page("plan.md"),
  page("Plan.md"),
  page("Kickoff call.md"),
];
const host = (tree: PageTreeEntry[] | null = TREE): Host => ({ trees: 0, tree, pagePath: "here.md" });
const suggest = (state: EditorState) => pageSuggestions(new CompletionContext(state, state.selection.main.head, false)) as Promise<CompletionResult | null>;

describe('typing "[[" suggests the project\'s pages (PG-12)', () => {
  it("the suggestions are the tree's pages but the open one, each under its path without .md, from one tree call", async () => {
    const h = host();
    const state = setup("see [[", undefined, h);
    expect([labels(await suggest(state)), h.trees]).toEqual([["Financials", "Diligence notes/Financials", "Alpha/Meetings", "Beta/Meetings", "Kickoff call"], 1]);
  });

  it("two pages that differ only in letter case are not offered: no name names either alone", async () => {
    const state = setup("[[pla", undefined, host());
    expect(labels(await suggest(state))).toEqual([]);
  });

  it("typing filters the suggestions, ignoring letter case", async () => {
    const state = setup("[[FIN", undefined, host());
    expect(labels(await suggest(state))).toEqual(["Financials", "Diligence notes/Financials"]);
  });

  it("filtering again at the same [[ asks the tree once", async () => {
    const h = host();
    const first = setup("[[F", undefined, h);
    const typed = first.update({ changes: { from: 3, insert: "i" }, selection: EditorSelection.cursor(4) }).state;
    await suggest(first);
    const second = await suggest(typed);
    expect([h.trees, labels(second)]).toEqual([1, ["Financials", "Diligence notes/Financials"]]);
  });

  it.each([
    ["no [[ before the cursor", "[Fin"],
    ["a closed link before the cursor", "[[a]] b"],
    ["inside a fenced code block", "```\n[["],
    ["inside inline code", "`[[a` b", 4],
  ])("no suggestions with %s", async (_name, text, cursorAt?: number) => {
    const h = host();
    expect([await suggest(setup(text, cursorAt, h)), h.trees]).toEqual([null, 0]);
  });

  it("no suggestions when the tree could not be read, and the next keystroke asks again", async () => {
    const h = host(null);
    const first = setup("[[K", undefined, h);
    const firstResult = await suggest(first);
    h.tree = TREE;
    const typed = first.update({ changes: { from: 3, insert: "i" }, selection: EditorSelection.cursor(4) }).state;
    expect([firstResult, labels(await suggest(typed)), h.trees]).toEqual([null, ["Kickoff call"], 2]);
  });

  it("no suggestions when the editor was given no host", async () => {
    expect(await suggest(setup("[["))).toBeNull();
  });

  it("linkQueryAt gives where the name starts and what was typed of it", () => {
    const state = setup("a [[Fin");
    expect(linkQueryAt(state, 7)).toEqual({ from: 4, query: "Fin" });
  });
});

describe("picking a page inserts the shortest name that names it alone (PG-12, PG-9)", () => {
  it.each([
    ["a page whose file name only it has", "Kickoff call", "see [[Kickoff call]]"],
    ["a page whose file name another page shares", "Diligence notes/Financials", "see [[Diligence notes/Financials]]"],
    ["a top-level page whose path is its file name", "Financials", "see [[Financials]]"],
    ["a page in a folder whose file name is shared", "Beta/Meetings", "see [[Beta/Meetings]]"],
  ])("%s", async (_name, label, expected) => {
    const state = setup("see [[", undefined, host());
    const view = pick(state, await suggest(state), label);
    expect([pageText(view.state), view.state.selection.main.head]).toEqual([expected, expected.length]);
  });

  it("picking over a typed filter replaces it, and a closing ]] already there is not doubled", async () => {
    const state = setup("[[kick]] x", 6, host());
    const view = pick(state, await suggest(state), "Kickoff call");
    expect(pageText(view.state)).toBe("[[Kickoff call]] x");
  });

  it("picking on a CR LF page keeps every other byte", async () => {
    const state = setup("a\r\n[[\r\nb", 4, host());
    const view = pick(state, await suggest(state), "Kickoff call");
    expect(pageText(view.state)).toBe("a\r\n[[Kickoff call]]\r\nb");
  });
});
