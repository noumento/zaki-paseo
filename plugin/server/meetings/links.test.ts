// BT-6c/T-0300 (MTG-3): the links of a brief and the text around them. The oracle for "no link survives" is a real
// markdown parser, not this module's own check.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { GFM, parser } from "@lezer/markdown";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { escapeText, isSafeText, keptTarget, linkTargetsIn, safeText, targetExists, unescapeText } from "./links";

const markdown = parser.configure(GFM);
/** The nodes a markdown reader would act on, with their text. */
function active(text: string): string[] {
  const found: string[] = [];
  markdown.parse(text).iterate({
    enter: (node) => {
      if (["Link", "Image", "Autolink", "URL", "HTMLTag", "HTMLBlock", "LinkReference", "ATXHeading1", "FencedCode", "InlineCode"].includes(node.name)) {
        found.push(node.name + " " + text.slice(node.from, node.to));
      }
    },
  });
  return found;
}
const GOOD = "https://docs.example.test/plan";
const usable = new Set([GOOD, "wiki/person/ana-cole.md"]);

describe("safeText leaves only the links it was told are usable (MTG-3)", () => {
  it.each([
    ["a javascript: link", "see [plan](javascript:alert(1)) now"],
    ["a javascript: link in angle brackets", "see [plan](<javascript:alert(1)>)"],
    ["a data: link", "[x](data:text/html,hi)"],
    ["an http link that was not found usable", "[x](https://other.example.test/)"],
    ["a link with a title", `[x](${GOOD} "title")`],
    ["an image", "![x](https://evil.example.test/p.png)"],
    ["an image of a usable address", `![x](${GOOD})`],
    ["a reference link", "[x][a]\n\n[a]: javascript:alert(1)"],
    ["a shortcut reference", "[a]\n\n[a]: https://evil.example.test/"],
    ["an angle autolink", "<javascript:alert(1)>"],
    ["an email autolink", "<ana@example.test>"],
    ["a bare email", "write to ana@example.test today"],
    ["raw HTML", '<a href="javascript:alert(1)">x</a> <img src=x>'],
    ["a bracket already escaped", "\\[x](javascript:alert(1))"],
    ["a bracket escaped twice", "\\\\[x](javascript:alert(1))"],
    ["a code span and a fence", "`a`\n```\nx"],
    ["a heading", "# About"],
    ["an indented heading", "  # About"],
    ["a heading in a quote", "> # About"],
    ["a code block in a list item", "- ~~~\n  x"],
  ])("a markdown reader finds nothing to act on when the text holds %s", (_, text) => {
    // The control: the same reader finds something in the text as given, or its bracket sits behind an escape.
    expect([active(text).length > 0 || text.startsWith("\\[")]).toEqual([true]);
    const safe = safeText(text, usable);
    expect([active(safe).filter((found) => !/^(Link \[x\]\(<https:\/\/docs|URL https?:\/\/|URL <https:\/\/docs)/.test(found)), isSafeText(safe)]).toEqual([[], true]);
  });

  it("an image of a usable address becomes a plain link and never an image", () => {
    expect(safeText(`![x](${GOOD})`, usable)).toBe(`\\![x](<${GOOD}>)`);
  });

  it("a usable web link and brain page link are kept, in the one written form", () => {
    expect(safeText(`[plan](${GOOD}) and [Ana](<wiki/person/ana-cole.md>)`, usable)).toBe(`[plan](<${GOOD}>) and [Ana](<wiki/person/ana-cole.md>)`);
  });

  it("ordinary text is left as it is when it holds no link syntax", () => {
    const text = "**Owner:** Ana, 10:05 on 21 Dec\n- numbers for Q4: draft (see https://docs.example.test/plan)\n> quoted";
    expect([safeText(text, usable), isSafeText(text)]).toEqual([text, true]);
  });

  it("a line that starts with # or ~~~ is escaped so it opens nothing", () => {
    expect(safeText("one\n## Useful links\n~~~\nC# is fine", usable)).toBe("one\n\\## Useful links\n\\~~~\nC# is fine");
  });

  it("every text made of link characters comes out safe, by this check and by a markdown reader", () => {
    const pieces = ["[", "]", "(", ")", "<", ">", "!", "\\", "`", ":", "@", "#", "~~~", "\n", " ", "a", "javascript:", GOOD, "[x](" + GOOD + ")", "https://evil.example.test"];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const bad: string[] = [];
    for (let i = 0; i < 4000; i += 1) {
      const text = Array.from({ length: 1 + Math.floor(next() * 9) }, () => pieces[Math.floor(next() * pieces.length)]).join("");
      const safe = safeText(text, usable);
      const acted = active(safe).filter((found) => !/^(Link |URL <?https:\/\/|Autolink <https:\/\/docs)/.test(found) || /^Link (?!\[x\]\(<https:\/\/docs)/.test(found));
      if (!isSafeText(safe) || acted.length > 0) bad.push(text);
    }
    expect(bad).toEqual([]);
  });
});

describe("isSafeText refuses stored text this module would not write (MTG-3)", () => {
  it.each([
    ["a javascript: link", "[x](<javascript:alert(1)>)"],
    ["a link in the plain form", `[x](${GOOD})`],
    ["an image", `![x](<${GOOD}>)`],
    ["raw HTML", "<b>"],
    ["a scheme", "javascript:alert"],
    ["an email", "ana@example.test"],
    ["a heading", "ok\n# x"],
    ["a lone backslash", "a \\ b"],
  ])("isSafeText answers no for %s", (_, text) => {
    expect(isSafeText(text)).toBe(false);
  });
});

describe("escapeText and unescapeText", () => {
  it("unescapeText gives back what escapeText was given", () => {
    const label = "Q4 [draft] <b> \\ `x` ana@example.test ftp:x !";
    expect([unescapeText(escapeText(label)), escapeText(label) === label]).toEqual([label, false]);
  });
});

describe("keptTarget (MTG-3)", () => {
  it.each([
    [GOOD, GOOD],
    ["https://a.example.test/x<y>\\z", "https://a.example.test/x%3Cy%3E%5Cz"],
    ["wiki/person/ana-cole.md", "wiki/person/ana-cole.md"],
    ["projects/general/pages/My plan (v2).md", "projects/general/pages/My plan (v2).md"],
    ["https://bank.example.test&#64;evil.example.test/", "https://bank.example.test%26#64;evil.example.test/"],
    ["https://bank.example.test&commat;evil.example.test/", "https://bank.example.test%26commat;evil.example.test/"],
    ["https://bank.example.test/?a&num;&#X40;b", "https://bank.example.test/?a%26num;%26#X40;b"],
    ["https://a.example.test/?a=1&b=2;c", "https://a.example.test/?a=1&b=2;c"],
    ["projects/general/pages/Q&amp;A.md", null],
    ["javascript:alert(1)", null],
    ["ftp://a.example.test/", null],
    ["file:///etc/passwd", null],
    ["wiki/person/../../state/connectors.json", null],
    ["wiki/person/%2e%2e/x.md", null],
    ["wiki\\person\\ana-cole.md", null],
    ["wiki/person/Ana-Cole.md", null],
    ["wiki/person/claude.md", null],
    ["projects/general/pages/../project.json", null],
    ["/wiki/person/ana-cole.md", null],
    ["tasks/t-1.md", null],
  ])("keptTarget of %s is %s", (given, kept) => {
    expect(keptTarget(given)).toBe(kept);
  });
});

// BT-6c/T-0308 (MTG-3): an address copied from HTML carries "&amp;" for "&"; the brief keeps the address it stands for.
describe("keptTarget turns the HTML form of an ampersand back into one (BT-6c/T-0308: MTG-3)", () => {
  it.each([
    ["https://docs.example.test/a?x=1&amp;y=2", "https://docs.example.test/a?x=1&y=2"],
    ["https://docs.example.test/a?x=1&AMP;y=2&Amp;z=3", "https://docs.example.test/a?x=1&y=2&z=3"],
    // One pass only: "&amp;amp;" stands for the text "&amp;", whose "&" is then escaped like any reference.
    ["https://docs.example.test/a?x=&amp;amp;", "https://docs.example.test/a?x=%26amp;"],
    // Decoding never leaves a character reference a reader would turn into "@" and so change the host.
    ["https://bank.example.test&amp;#64;evil.example.test/", "https://bank.example.test%26#64;evil.example.test/"],
    // A page's path is not a web address and is not decoded.
    ["projects/general/pages/Q&amp;A.md", null],
  ])("keptTarget of %s is %s", (given, kept) => {
    expect(keptTarget(given)).toBe(kept);
  });

  it("a link written with &amp; is stored with the decoded address, and the stored text reads back as safe", () => {
    const text = "See [the plan](https://docs.example.test/a?x=1&amp;y=2) first.";
    const stored = safeText(text, new Set(linkTargetsIn(text)));
    expect([stored, isSafeText(stored)]).toEqual(["See [the plan](<https://docs.example.test/a?x=1&y=2>) first.", true]);
  });
});

describe("linkTargetsIn", () => {
  it("lists each target once, as it would be kept, and leaves out the ones no brief may hold", () => {
    expect(linkTargetsIn(`[a](${GOOD}) [b](<${GOOD}>) [c](javascript:x) [d](wiki/person/ana-cole.md)`)).toEqual([GOOD, "wiki/person/ana-cole.md"]);
  });
});

describe("targetExists (MTG-3)", () => {
  let root: string;
  let zaki: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0300-links-"));
    zaki = path.join(root, "Zaki");
    await mkdir(path.join(zaki, "wiki", "person"), { recursive: true });
    await writeFile(path.join(zaki, "wiki", "person", "ana-cole.md"), "# Ana\n");
    await mkdir(path.join(zaki, "projects", "general", "pages", "Plans"), { recursive: true });
    const at = "2026-12-01T00:00:00.000Z";
    await writeFile(
      path.join(zaki, "projects", "general", "project.json"),
      JSON.stringify({ title: "General", slug: "general", status: "active", created: at, updated: at, workspace: null }, null, 2) + "\n",
    );
    await writeFile(path.join(zaki, "projects", "general", "pages", "Plans", "Q4.md"), "x\n");
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it.each([
    [GOOD, true],
    ["wiki/person/ana-cole.md", true],
    ["wiki/person/nobody.md", false],
    ["wiki/company/ana-cole.md", false],
    ["projects/general/pages/Plans/Q4.md", true],
    ["projects/general/pages/Plans/q4.md", false],
    ["projects/general/pages/Q4.md", false],
    ["projects/other/pages/Plans/Q4.md", false],
  ])("targetExists of %s is %s", async (target, exists) => {
    expect(await targetExists(zaki, target)).toBe(exists);
  });
});
