// BT-5e/T-0185 (PG-12, PG-13): the page link rule the editor and the server share. Synthetic text only.
import { parser } from "@lezer/markdown";
import { describe, expect, it } from "vitest";
import { PAGE_LINK_TEXT_MAX } from "./page-links";
import { AS_TEXT_NODES, insideNotLinkText, NOT_PAGE_LINK_NODES, pageLinkNames, pageLinkSpans, writtenPageLinkNames } from "./page-link-scan";

describe("pageLinkNames finds the page links a page holds (PG-12, PG-13)", () => {
  it("pageLinkNames returns each prose page link in order when a page holds several", () => {
    expect(pageLinkNames("See [[Overview]] and [[Team A/Plan]].\n\n- [[notes]]\n> [[Quoted]]\n")).toEqual(["Overview", "Team A/Plan", "notes", "Quoted"]);
  });

  // One row per excluded node class, each beside a prose control on the same page that must still count.
  it.each([
    ["inline code", "`[[Hidden]]` [[Shown]]\n"],
    ["a fenced code block", "```\n[[Hidden]]\n```\n\n[[Shown]]\n"],
    ["an unclosed fence, which runs to the end", "[[Shown]]\n\n~~~\n[[Hidden]]\n"],
    ["an indented code block", "Text\n\n    [[Hidden]]\n\n[[Shown]]\n"],
    ["an HTML block", "<div>\n[[Hidden]]\n</div>\n\n[[Shown]]\n"],
    ["an HTML tag", '<a title="[[Hidden]]">x</a> [[Shown]]\n'],
    ["an HTML comment", "<!-- [[Hidden]] -->\n\n[[Shown]]\n"],
    ["an inline comment", "x <!-- [[Hidden]] --> [[Shown]]\n"],
    ["a processing instruction block", "<?php [[Hidden]] ?>\n\n[[Shown]]\n"],
    ["an inline processing instruction", "x <?p [[Hidden]] ?> [[Shown]]\n"],
    ["an image", "![[[Hidden]]](pic.png) [[Shown]]\n"],
    ["a link's address", "[text]([[Hidden]]) [[Shown]]\n"],
    ["an autolink", "<https://example.test/[[Hidden]]> [[Shown]]\n"],
    ["a fence's info string", "```[[Hidden]]\ncode\n```\n\n[[Shown]]\n"],
    ["emphasis inside an image's text", "![*[[Hidden]]*](pic.png) [[Shown]]\n"],
  ])("pageLinkNames leaves out a link inside %s and keeps the prose one", (_label, text) => {
    expect(pageLinkNames(text)).toEqual(["Shown"]);
  });

  it("pageLinkNames keeps a page link that is a web link's words, as the editor draws it", () => {
    expect(pageLinkNames("[[[Words]]](https://example.test)\n")).toEqual(["Words"]);
  });

  it("pageLinkNames counts a link after an HTML block on a page whose lines end in CR LF", () => {
    expect(pageLinkNames("<div>\r\n[[Hidden]]\r\n</div>\r\n\r\n[[Shown]]\r\n")).toEqual(["Shown"]);
  });

  it("pageLinkNames leaves out a link inside a fenced code block on a page whose lines end in CR LF", () => {
    expect(pageLinkNames("```\r\n[[Hidden]]\r\n```\r\n[[Shown]]\r\n")).toEqual(["Shown"]);
  });

  it("pageLinkNames reads a name up to the length cap and no longer", () => {
    const longest = "a".repeat(PAGE_LINK_TEXT_MAX);
    expect(pageLinkNames(`[[${longest}]] [[${longest}a]]\n`)).toEqual([longest]);
  });

  it("pageLinkNames reads no name holding a bracket or a line break", () => {
    expect(pageLinkNames("[[a[b]] [[c\nd]] [[]] [[ok]]\n")).toEqual(["ok"]);
  });

  it("pageLinkNames returns no name when a page holds no page link", () => {
    expect(pageLinkNames("# Title\n\nPlain [web](https://example.test) text.\n")).toEqual([]);
  });
});

describe("pageLinkSpans and insideNotLinkText read a tree they are given (PG-12)", () => {
  it("pageLinkSpans places each span by the offset when the text starts inside a tree", () => {
    const doc = "intro\n[[One]] `[[Two]]`";
    const tree = parser.parse(doc);
    expect(pageLinkSpans("[[One]] `[[Two]]`", 6, tree)).toEqual([{ from: 6, to: 13, name: "One" }]);
  });

  it("insideNotLinkText answers true inside inline code and false in prose", () => {
    const tree = parser.parse("a `[[x]]` b");
    expect([insideNotLinkText(tree, 3), insideNotLinkText(tree, 0), insideNotLinkText(tree, 10)]).toEqual([true, false, false]);
  });

  it("NOT_PAGE_LINK_NODES is exactly the thirteen node classes the editor leaves out", () => {
    expect([...NOT_PAGE_LINK_NODES].sort()).toEqual(
      ["Autolink", "CodeBlock", "CodeText", "Comment", "CommentBlock", "FencedCode", "HTMLBlock", "HTMLTag", "Image", "InlineCode", "ProcessingInstruction", "ProcessingInstructionBlock", "URL"],
    );
  });
});

describe("writtenPageLinkNames lists every written link before the syntax tree is asked (red-team round 1, S1)", () => {
  it("writtenPageLinkNames includes links inside code, so it holds every name pageLinkNames can answer", () => {
    const text = "`[[Code]]` [[Prose]]\n```\n[[Fenced]]\n```\n";
    expect([writtenPageLinkNames(text), pageLinkNames(text)]).toEqual([["Code", "Prose", "Fenced"], ["Prose"]]);
  });

  it("AS_TEXT_NODES, which the editor shows as text, are all left out of page links", () => {
    expect([[...AS_TEXT_NODES].every((n) => NOT_PAGE_LINK_NODES.has(n)), AS_TEXT_NODES.size]).toEqual([true, 8]);
  });
});
