// BT-2/T-0057: the plugin's check of every page a compile touched (CMP-4, CMP-5, FLD-4), against
// temporary folders with synthetic pages only. Each expected reason is typed out here.
import { link, mkdir, mkdtemp, readFile, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_TYPES } from "../templates/ontology";
import { nodeStoreFs } from "../runs-store";
import { PAGE_TEMPLATE } from "../templates/brain-page";
import { TEMPLATES } from "../templates/registry";
import { checkPages, earlierRowsKept, invalidPagesReason, snapshotPages, timelineLines, unsafeMarkup, type PageSnapshot } from "./check";
import { finishCompileRecord, startCompileRecord } from "./ledger";

const posixIt = it.skipIf(process.platform === "win32");
const TYPES = DEFAULT_TYPES.map((t) => t.id);

const ROWS_CHANGED = "an earlier timeline row was changed, removed or moved";
const ROWS_UNKNOWN = "its earlier timeline could not be read, so the change cannot be checked";
const REMOVED = "the page was removed";
const NOT_PLAIN = "the page is not a plain file";
const NOT_PLAIN_FILE = "the file is not a plain file";

function row(day: number, text: string): string {
  const d = String(day).padStart(2, "0");
  return `- 2026-11-${d} [notion](../../sources/notion/202611${d}T090000Z-0a0b0c0d/note-${d}.md) ${text}`;
}
const R1 = row(10, "First meeting.");
const R2 = row(11, "Second meeting.");
const R3 = row(12, "Third meeting.");

function page(type: string, title: string, rows: string[], eol = "\n"): string {
  return [
    "---",
    `type: ${type}`,
    `title: ${title}`,
    "---",
    "",
    `# ${title}`,
    "",
    "Works on engines, from 2026-11-10 (observed)",
    "",
    "## State",
    "",
    "- Active, from 2026-11-10 (observed)",
    "",
    "## Open threads",
    "",
    "- None, from 2026-11-10 (observed)",
    "",
    "## Timeline",
    "",
    ...rows,
    "",
  ].join(eol);
}

let root: string;
let zaki: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0057-check-"));
  zaki = path.join(root, "Zaki");
  for (const type of TYPES) await mkdir(path.join(zaki, "wiki", type), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const at = (rel: string) => path.join(zaki, ...rel.split("/"));
const put = (rel: string, text: string) => writeFile(at(rel), text);

async function snap(): Promise<PageSnapshot> {
  const result = await snapshotPages(zaki, TYPES);
  if (!result.ok) throw new Error(result.message);
  return result.snapshot;
}

describe("timelineLines and earlierRowsKept (CMP-5)", () => {
  it("timelineLines returns the non-blank lines after the first ## Timeline line, CRLF removed", () => {
    expect(timelineLines(page("person", "Ada", [R1, "", R2], "\r\n"))).toEqual([R1, R2]);
  });

  it("timelineLines is empty when the page has no ## Timeline line", () => {
    expect(timelineLines("---\ntype: person\n---\n- 2026-11-10 x\n")).toEqual([]);
  });

  it.each([
    ["the same rows", [R1, R2], [R1, R2], true],
    ["a row appended", [R1, R2], [R1, R2, R3], true],
    ["a row inserted between", [R1, R3], [R1, R2, R3], true],
    ["no earlier rows", [], [R1], true],
    ["an earlier row changed", [R1, R2], [R1, R2 + " Edited."], false],
    ["an earlier row removed", [R1, R2], [R2], false],
    ["earlier rows reordered", [R1, R2], [R2, R1], false],
    ["a repeated row kept once", [R1, R1], [R1], false],
    ["a repeated row kept twice", [R1, R1], [R1, R2, R1], true],
  ])("earlierRowsKept with %s", (_name, before, after, kept) => {
    expect(earlierRowsKept(before, after)).toBe(kept);
  });
});

describe("snapshotPages and checkPages (CMP-4, CMP-5)", () => {
  it("checkPages reports nothing written when no page changed", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", [R1]));
    const before = await snap();
    expect(await checkPages(zaki, TYPES, before)).toEqual({ ok: true, written: [], invalid: [], files: [] });
  });

  it("checkPages counts a new valid page as written and not invalid", async () => {
    const before = await snap();
    await put("wiki/topic/engines.md", page("topic", "Engines", [R1]));
    expect(await checkPages(zaki, TYPES, before)).toEqual({ ok: true, written: ["wiki/topic/engines.md"], invalid: [], files: [] });
  });

  it("checkPages accepts a page whose rows were appended to", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", [R1, R2]));
    const before = await snap();
    await put("wiki/person/ada.md", page("person", "Ada", [R1, R2, R3]));
    expect(await checkPages(zaki, TYPES, before)).toEqual({ ok: true, written: ["wiki/person/ada.md"], invalid: [], files: [] });
  });

  it("checkPages accepts a page whose line endings changed from CRLF but whose rows did not", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", [R1], "\r\n"));
    const before = await snap();
    await put("wiki/person/ada.md", page("person", "Ada", [R1, R2]));
    expect(await checkPages(zaki, TYPES, before)).toEqual({ ok: true, written: ["wiki/person/ada.md"], invalid: [], files: [] });
  });

  it("checkPages fails a CRLF page whose earlier row was rewritten in an LF page", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", [R1, R2], "\r\n"));
    const before = await snap();
    await put("wiki/person/ada.md", page("person", "Ada", [R1, R3]));
    expect(await checkPages(zaki, TYPES, before)).toEqual({
      ok: true,
      written: ["wiki/person/ada.md"],
      invalid: [{ page: "wiki/person/ada.md", reason: ROWS_CHANGED }],
      files: [],
    });
  });

  it("checkPages names a new page that is invalid, with the parser's reason", async () => {
    const before = await snap();
    await put("wiki/person/bad.md", page("person", "Bad", [R1]).replace("## Timeline", "## Later"));
    const result = await checkPages(zaki, TYPES, before);
    expect(result).toEqual({
      ok: true,
      written: ["wiki/person/bad.md"],
      invalid: [{ page: "wiki/person/bad.md", reason: "the page has no ## Timeline marker" }],
      files: [],
    });
  });

  it("checkPages names a page whose type does not match its folder", async () => {
    const before = await snap();
    await put("wiki/company/ada.md", page("person", "Ada", [R1]));
    const result = await checkPages(zaki, TYPES, before);
    expect(result.ok && result.invalid.map((p) => p.page)).toEqual(["wiki/company/ada.md"]);
  });

  it.each([
    ["rewrites an earlier row", [R1, R2], [R1, R2.replace("Second", "Altered")]],
    ["reorders the rows", [R1, R2], [R2, R1, R3]],
    ["removes an earlier row", [R1, R2], [R2, R3]],
  ])("checkPages fails a page when the session %s", async (_name, rowsBefore, rowsAfter) => {
    await put("wiki/person/ada.md", page("person", "Ada", rowsBefore));
    const before = await snap();
    await put("wiki/person/ada.md", page("person", "Ada", rowsAfter));
    expect(await checkPages(zaki, TYPES, before)).toEqual({
      ok: true,
      written: ["wiki/person/ada.md"],
      invalid: [{ page: "wiki/person/ada.md", reason: ROWS_CHANGED }],
      files: [],
    });
  });

  it("checkPages names a page that was removed during the run", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", [R1]));
    const before = await snap();
    await unlink(at("wiki/person/ada.md"));
    expect(await checkPages(zaki, TYPES, before)).toEqual({ ok: true, written: [], invalid: [{ page: "wiki/person/ada.md", reason: REMOVED }], files: [] });
  });

  it("checkPages names a page that was renamed, as removed, and checks the new name", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", [R1]));
    const before = await snap();
    await rename(at("wiki/person/ada.md"), at("wiki/person/ada-2.md"));
    expect(await checkPages(zaki, TYPES, before)).toEqual({
      ok: true,
      written: ["wiki/person/ada-2.md"],
      invalid: [{ page: "wiki/person/ada.md", reason: REMOVED }],
      files: [],
    });
  });

  it("checkPages does not count a page that was invalid before and did not change", async () => {
    await put("wiki/person/old.md", "not a page at all\n");
    const before = await snap();
    await put("wiki/topic/engines.md", page("topic", "Engines", [R1]));
    expect(await checkPages(zaki, TYPES, before)).toEqual({ ok: true, written: ["wiki/topic/engines.md"], invalid: [], files: [] });
  });

  it("checkPages checks a changed page that was invalid before against its earlier rows", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", [R1, "- not a row"]));
    const before = await snap();
    await put("wiki/person/ada.md", page("person", "Ada", [R1, R2]));
    expect(await checkPages(zaki, TYPES, before)).toEqual({
      ok: true,
      written: ["wiki/person/ada.md"],
      invalid: [{ page: "wiki/person/ada.md", reason: ROWS_CHANGED }],
      files: [],
    });
  });

  it("checkPages ignores files whose names are not page names, and folders that are not types", async () => {
    await mkdir(at("wiki/secrets"));
    const before = await snap();
    await put("wiki/person/Notes.md", "anything");
    await put("wiki/person/notes.txt", "anything");
    await put("wiki/secrets/ada.md", "anything");
    await put("wiki/more.md", "anything");
    expect(await checkPages(zaki, TYPES, before)).toEqual({ ok: true, written: [], invalid: [], files: [] });
  });

  it("checkPages lists pages in a stable order across type folders", async () => {
    const before = await snap();
    await put("wiki/topic/b.md", page("topic", "B", [R1]));
    await put("wiki/person/z.md", page("person", "Z", [R1]));
    await put("wiki/person/a.md", page("person", "A", [R1]));
    const result = await checkPages(zaki, TYPES, before);
    expect(result.ok && result.written).toEqual(["wiki/person/a.md", "wiki/person/z.md", "wiki/topic/b.md"]);
  });

  it("checkPages names a new page over 256 KiB without parsing it", async () => {
    const before = await snap();
    await put("wiki/person/big.md", page("person", "Big", [R1]) + "x".repeat(256 * 1024));
    expect(await checkPages(zaki, TYPES, before)).toEqual({
      ok: true,
      written: ["wiki/person/big.md"],
      invalid: [{ page: "wiki/person/big.md", reason: "the page is over 256 KiB, so Zaki did not read it" }],
      files: [],
    });
  });

  it("checkPages fails a changed page whose earlier rows could not be read because it was too large", async () => {
    await put("wiki/person/big.md", page("person", "Big", [R1]) + "x".repeat(256 * 1024));
    const before = await snap();
    await put("wiki/person/big.md", page("person", "Big", [R1, R2]));
    expect(await checkPages(zaki, TYPES, before)).toEqual({
      ok: true,
      written: ["wiki/person/big.md"],
      invalid: [{ page: "wiki/person/big.md", reason: ROWS_UNKNOWN }],
      files: [],
    });
  });

  posixIt("checkPages names a page that became a link during the run and does not read through it", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", [R1]));
    const before = await snap();
    const outside = path.join(root, "outside.md");
    await writeFile(outside, page("person", "Ada", [R1, R2]));
    await unlink(at("wiki/person/ada.md"));
    await symlink(outside, at("wiki/person/ada.md"));
    expect(await checkPages(zaki, TYPES, before)).toEqual({
      ok: true,
      written: [],
      invalid: [{ page: "wiki/person/ada.md", reason: NOT_PLAIN }],
      files: [],
    });
  });

  posixIt("checkPages does not count a link that was already there before the run and still is", async () => {
    const outside = path.join(root, "outside.md");
    await writeFile(outside, page("person", "Ada", [R1]));
    await symlink(outside, at("wiki/person/ada.md"));
    const before = await snap();
    expect(await checkPages(zaki, TYPES, before)).toEqual({ ok: true, written: [], invalid: [], files: [] });
  });

  posixIt("checkPages names a new page with a second hard link", async () => {
    const before = await snap();
    await put("wiki/person/ada.md", page("person", "Ada", [R1]));
    await link(at("wiki/person/ada.md"), path.join(root, "second-name.md"));
    expect(await checkPages(zaki, TYPES, before)).toEqual({
      ok: true,
      written: [],
      invalid: [{ page: "wiki/person/ada.md", reason: NOT_PLAIN }],
      files: [],
    });
  });

  it("snapshotPages records no pages when the wiki folder does not exist", async () => {
    await rm(at("wiki"), { recursive: true });
    const result = await snapshotPages(zaki, TYPES);
    expect(result.ok && [...result.snapshot.pages.keys()]).toEqual([]);
  });

  posixIt("snapshotPages refuses when a type folder is a link", async () => {
    const outside = path.join(root, "people");
    await mkdir(outside);
    await rm(at("wiki/person"), { recursive: true });
    await symlink(outside, at("wiki/person"));
    expect(await snapshotPages(zaki, TYPES)).toEqual({
      ok: false,
      message: "Compile is off: wiki/person in the Zaki folder is not a plain folder.",
    });
  });

  posixIt("snapshotPages refuses when the wiki folder is a link", async () => {
    const outside = path.join(root, "wiki-elsewhere");
    await rename(at("wiki"), outside);
    await symlink(outside, at("wiki"));
    expect(await snapshotPages(zaki, TYPES)).toEqual({ ok: false, message: "Compile is off: wiki in the Zaki folder is not a plain folder." });
  });

  posixIt("checkPages fails the run when a type folder became a link during it", async () => {
    const before = await snap();
    const outside = path.join(root, "topics");
    await mkdir(outside);
    await writeFile(path.join(outside, "x.md"), "anything");
    await rm(at("wiki/topic"), { recursive: true });
    await symlink(outside, at("wiki/topic"));
    expect(await checkPages(zaki, TYPES, before)).toEqual({
      ok: false,
      reason: "wiki/topic in the Zaki folder is not a plain folder after the compile",
    });
  });

  it("checkPages leaves every page's bytes as they were", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", [R1, R2]));
    const before = await snap();
    const rewritten = page("person", "Ada", [R2]);
    await put("wiki/person/ada.md", rewritten);
    await checkPages(zaki, TYPES, before);
    expect(await readFile(at("wiki/person/ada.md"), "utf8")).toBe(rewritten);
  });
});

describe("a page problem reaches the compile record (red-team round 1, B1)", () => {
  it("checkPages shortens a parser reason the session made long, so finishCompileRecord records the run failed", async () => {
    const store = { zakiFolder: zaki, now: () => new Date("2026-12-02T10:00:00.000Z"), fs: nodeStoreFs };
    const before = await snap();
    const longKey = "k".repeat(400);
    await put("wiki/person/ada.md", page("person", "Ada", [R1]).replace("title: Ada", `title: Ada\n${longKey}: x`));
    const checked = await checkPages(zaki, TYPES, before);
    if (!checked.ok) throw new Error(checked.reason);
    await startCompileRecord(store, { runId: "20261202T100000Z-0c0c0c0c", model: "m", gatherRuns: [] });
    const finished = await finishCompileRecord(store, {
      runId: "20261202T100000Z-0c0c0c0c",
      status: "failed",
      failureReason: invalidPagesReason(checked.invalid),
      usage: null,
      pagesWritten: checked.written,
      pagesInvalid: checked.invalid,
    });
    expect([finished.ok && finished.record.status, checked.invalid.map((p) => [p.page, p.reason.length <= 300, p.reason.includes("kkkk")])]).toEqual([
      "failed",
      [["wiki/person/ada.md", true, true]],
    ]);
  });
});

describe("invalidPagesReason", () => {
  it("invalidPagesReason counts and names each invalid page with its reason", () => {
    expect(
      invalidPagesReason([
        { page: "wiki/person/ada.md", reason: ROWS_CHANGED },
        { page: "wiki/topic/b.md", reason: "the page has no ## State section" },
      ]),
    ).toBe(`invalid pages: 2 (wiki/person/ada.md: ${ROWS_CHANGED}; wiki/topic/b.md: the page has no ## State section)`);
  });
});

// ---- BT-5d/T-0174 (CMP-4, CMP-5, FLD-4, PG-5): no image, raw HTML or non-web link on a page compile wrote. ----
// Paseo's own Markdown viewer fetches remote images, draws raw HTML and shows a link of any scheme (T-0096), so
// the check refuses each form. Each refusal row is built so that only the arm it names can refuse it.
const IMAGE = "the page holds an image, which a Markdown viewer would fetch from the internet";
const HTML = "the page holds HTML, which a Markdown viewer would draw";
const LINK = "the page holds a link that is not a web address";

describe("unsafeMarkup refuses every image, HTML and non-web link form (T-0174)", () => {
  it.each([
    // Arm 1: an image opener.
    ["a Markdown image", "See ![chart](https://e.example/p.png) here.", IMAGE],
    ["a reference-style image", "See ![chart][logo] here.", IMAGE],
    ["a shortcut reference image", "See ![logo] here.", IMAGE],
    ["an image inside a link", "[![a](https://e.example/p.png)](https://e.example)", IMAGE],
    // Arm 2: raw HTML, an HTML img and an image inside other HTML included.
    ["an HTML img", '<img src="https://e.example/p.png">', HTML],
    ["an HTML IMG in upper case", '<IMG SRC="https://e.example/p.png">', HTML],
    ["an img inside other HTML", '<p>Hi <span title="x">there</span></p>', HTML],
    ["a bold tag", "Say <b>hi</b>.", HTML],
    ["a closing tag alone", "Text </div> text", HTML],
    ["an HTML comment", "Text <!-- hidden --> text", HTML],
    ["a processing instruction", "Text <?php x ?> text", HTML],
    ["an autolink with a javascript scheme", "<javascript:alert(1)>", HTML],
    // Arm 3: an inline link whose destination is not a web address.
    ["a javascript link", "[click](javascript:alert(1))", LINK],
    ["a JAVASCRIPT link in upper case", "[click](JAVASCRIPT:alert(1))", LINK],
    ["a data link", "[click](data:text/html,hi)", LINK],
    ["a DATA link in upper case", "[click](DATA:text/html,hi)", LINK],
    ["a file link", "[click](file:c:/windows)", LINK],
    ["a FILE link in upper case", "[click](FILE:c:/windows)", LINK],
    ["a vbscript link", "[click](vbscript:msgbox)", LINK],
    ["a VBSCRIPT link in upper case", "[click](VBSCRIPT:msgbox)", LINK],
    ["a link whose colon is an entity", "[click](javascript&#58;alert(1))", LINK],
    ["a link whose colon is escaped", "[click](javascript\\:alert(1))", LINK],
    ["a link in angle brackets after a space", "[click](< javascript:alert(1)>)", LINK],
    ["a link whose destination is on the next line", "[click](\njavascript:alert(1))", LINK],
    // Arm 4: a link reference definition, whatever its target.
    ["a reference definition", "[logo]: https://e.example/p.png", LINK],
    ["a reference definition inside a list item", "- [r]: vbscript:x", LINK],
    // Arm 5: bare text a viewer may turn into a link that is not a web address.
    ["a bare file address", "Saved at file:///c:/secret.txt today.", LINK],
    ["a bare FILE address in upper case", "Saved at FILE:///c:/secret.txt today.", LINK],
    ["a bare ftp address", "Get ftp://e.example/x now.", LINK],
    ["a bare mailto", "Write to mailto:a@e.example now.", LINK],
    ["a bare XMPP address in upper case", "Chat at XMPP:a@e.example now.", LINK],
    // The code-span stripper exempts only a span a viewer also shows as code.
    ["an image after an escaped backtick", "\\`![a](https://e.example/p.png)`", IMAGE],
    ["an image in a span that crosses a line", "`a\n![a](https://e.example/p.png)`", IMAGE],
    ["an image in a span a table splits at a pipe", "`a | ![a](https://e.example/p.png) | b`", IMAGE],
    ["an image after an unmatched run of backticks", "``![a](https://e.example/p.png)`", IMAGE],
    ["HTML in a fenced code block", "```\n<b>x</b>\n```", HTML],
    // The same three stripper rules probed in a block with no link or address, so no other rule can refuse them.
    ["HTML after an escaped backtick, with no link near", "\\`<b>x</b>`", HTML],
    ["HTML in a span a table splits at a pipe, with no link near", "`a | <b>x</b> | b`", HTML],
    ["HTML between lone carriage returns inside a span, with no link near", "`x\r\r<b>x</b>`", HTML],
    // Red-team round 3, B1: a pair holding a pipe is a code span to a viewer outside a table, so the check must not
    // re-pair its closing backtick with a later one; such a line exempts no code span in its block.
    ["HTML after a span that holds a pipe", "`a | b ` <img src=//e.example/x.png> `", HTML],
    ["HTML after a span that holds a pipe, in a list item", "- `x | y ` <b>x</b> `", HTML],
    ["HTML after a span that holds an escaped pipe, in a table", "| h |\n|---|\n| `a \\| b ` <img src=x> ` |", HTML],
    // Red-team round 1, B1: a viewer pairs backticks across a paragraph and treats a lone CR as a line break,
    // so code spans are exempt only when every run of backticks on the page pairs within its own line.
    ["HTML after a span that opens on the line above", "a `\n` <img src=\"https://e.example/x.png\"> ` b", HTML],
    ["HTML after such a span in a blockquote", "> a `\n> ` <img src=\"https://e.example/x.png\"> `", HTML],
    ["an image after such a span in a list item", "- a `\n  ` ![p](https://e.example/p.png) ` b", IMAGE],
    ["a javascript link after such a span", "a `\n` [c](javascript:alert(1)) ` b", LINK],
    ["HTML after a double-backtick span that opens on the line above", "x ``\n`` <b>hi</b> `` y", HTML],
    ["HTML between lone carriage returns inside a span", "`x\r\r<img src=\"https://e.example/x.png\">`", HTML],
    ["a reference definition whose label holds a backtick", "[a`]: javascript:alert(1) '`'\n\nsee [a`] here", LINK],
    // Red-team round 2, B1: a viewer reads a link's address and title before it looks for code spans, so a
    // backtick there pairs with nothing; a block holding a link, an address or an @ exempts no code span.
    ["an image after a backtick in a link title", "Ada [site](x \"`\") ![p](https://e.example/p.png \"`\")", IMAGE],
    ["HTML after a backtick in a link title", "[a](x \"`\") <img src=\"https://e.example/x.png\"> `", HTML],
    ["a javascript link after a backtick in a link title", "[a](x \"`\") [c](javascript:alert(1)) `", LINK],
    ["HTML after a backtick in a link address", "[a](x/`) <img src=y> `", HTML],
    ["HTML after a backtick in a single-quoted title", "[a](x '`') <b>x</b> `", HTML],
    ["HTML after a backtick in a bracketed title", "[a](x (`)) <b>x</b> `", HTML],
    ["HTML after a backtick in a title on the next line", "[a](x \"\nx` \") <b>x</b> `", HTML],
    ["HTML after a backtick in a bare web address", "see https://e.example/`a <b>x</b> `", HTML],
    ["HTML after a backtick in a bare www address", "see www.e.example/`a <b>x</b> `", HTML],
    ["HTML after a backtick in an email address", "mail a`b@e.example <b>x</b> `", HTML],
    // The Human's pre-commit ruling (2026-12-07): markup inside backticks is refused like anywhere else.
    ["an image shown in a code span", "`![a](https://e.example/p.png)`", IMAGE],
    ["HTML shown in a code span", "Type `<img src=x>` to see it.", HTML],
    ["HTML in a code span of two backticks holding one", "``a ` <b>x</b> ``", HTML],
    ["HTML in code spans on CRLF lines", "Type `<b>` here.\r\nAnd `<i>` there.\r\n", HTML],
    ["HTML in a code span in a paragraph apart from a link", "Type `<b>` here.\n\n[Ada](../person/ada.md)", HTML],
    // Orchestrator's pre-commit ruling (red-team rounds 3 and 4, S1): an address starting // takes the scheme of
    // the page the viewer loaded, so it is not a web address.
    ["a link whose address starts with //", "[a](//e.example/a)", LINK],
    ["a link in angle brackets whose address starts with // (a closing-tag opener)", "[a](<//e.example/a>)", HTML],
    ["a bare // address after a space", "see //e.example/x.png here", LINK],
    ["a bare // address in brackets", "see (//e.example/a) here", LINK],
    ["a bare // address at the start", "//e.example/a", LINK],
  ])("unsafeMarkup refuses %s", (_name, text, reason) => {
    expect(unsafeMarkup(text)).toBe(reason);
  });

  it.each([
    ["the page template", PAGE_TEMPLATE],
    ["a web link with a query", "[site](https://e.example/x?a=1&b=2)"],
    ["a web link in upper case", "[site](HTTP://E.EXAMPLE/X)"],
    ["a bare web address", "See https://e.example/x."],
    ["a page link and a source link", "[Ada](../person/ada.md) and [n](../../sources/notion/20261110T090000Z-0a0b0c0d/note-10.md)"],
    ["an angle bracket with a space after it", "a < b and c > d"],
    ["an angle bracket before a digit", "costs x<5"],
    ["a bare email address", "emails: [lumi@example.com]"],
    ["an ampersand and a colon in words", "Q&A notes: done"],
    ["a conflict line", "- [conflict] Based in Cairo (self-described); office in Dubai (observed)"],
    ["a web address with a double slash in its path", "See https://e.example/a//b and http://e.example//c."],
    ["a relative link with a double slash inside", "[n](../../sources/notion//x.md)"],
  ])("unsafeMarkup passes %s", (_name, text) => {
    expect(unsafeMarkup(text)).toBeNull();
  });
});

describe("unsafeMarkup stays linear on a page built to slow it (T-0174)", () => {
  // Each text is about 256 KiB, the largest page the check reads. A scan that restarts from every opener takes
  // minutes on these; the linear one takes milliseconds. A failure here is the scan, never the time limit.
  const distinctRuns = Array.from({ length: 700 }, (_, n) => "`".repeat(n + 1)).join("x");
  it.each([
    ["links", "[a](b)".repeat(43_000), null],
    ["links in angle brackets", "[a](<#b>)".repeat(29_000), null],
    ["scheme characters before one address", "a.".repeat(131_000) + "://x", LINK],
    ["addresses", "a://".repeat(65_000), LINK],
    ["backtick runs of different lengths", distinctRuns, null],
  ])("unsafeMarkup answers on %s within two seconds", { timeout: 2000 }, (_name, text, reason) => {
    expect(unsafeMarkup(text)).toBe(reason);
  });
});

describe("checkPages refuses a page that holds an image, HTML or a non-web link (T-0174)", () => {
  const withSummary = (rows: string[], summary: string) =>
    page("person", "Ada", rows).replace("Works on engines, from 2026-11-10 (observed)", summary);

  it("checkPages names a new page whose summary holds an image", async () => {
    const before = await snap();
    await put("wiki/person/ada.md", withSummary([R1], "Logo ![x](https://e.example/p.png), from 2026-11-10 (observed)"));
    expect(await checkPages(zaki, TYPES, before)).toEqual({
      ok: true,
      written: ["wiki/person/ada.md"],
      invalid: [{ page: "wiki/person/ada.md", reason: IMAGE }],
      files: [],
    });
  });

  it("checkPages names a changed page whose frontmatter holds HTML", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", [R1]));
    const before = await snap();
    await put("wiki/person/ada.md", page("person", "Ada", [R1, R2]).replace("title: Ada", "title: Ada <b>x</b>"));
    expect(await checkPages(zaki, TYPES, before)).toEqual({
      ok: true,
      written: ["wiki/person/ada.md"],
      invalid: [{ page: "wiki/person/ada.md", reason: HTML }],
      files: [],
    });
  });

  it("checkPages names a page whose new timeline row holds a javascript link", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", [R1]));
    const before = await snap();
    await put("wiki/person/ada.md", page("person", "Ada", [R1, row(11, "See [it](javascript:alert(1)).")]));
    expect(await checkPages(zaki, TYPES, before)).toEqual({
      ok: true,
      written: ["wiki/person/ada.md"],
      invalid: [{ page: "wiki/person/ada.md", reason: LINK }],
      files: [],
    });
  });

  it("checkPages does not judge again a row the page held before the run, and judges a copy of it added as a new row", async () => {
    const old = row(10, "Logo ![x](https://e.example/p.png).");
    await put("wiki/person/ada.md", page("person", "Ada", [old]));
    const before = await snap();
    await put("wiki/person/ada.md", page("person", "Ada", [old, R2]));
    const kept = await checkPages(zaki, TYPES, before);
    await put("wiki/person/ada.md", page("person", "Ada", [old, R2, old]));
    expect([kept, await checkPages(zaki, TYPES, before)]).toEqual([
      { ok: true, written: ["wiki/person/ada.md"], invalid: [], files: [] },
      { ok: true, written: ["wiki/person/ada.md"], invalid: [{ page: "wiki/person/ada.md", reason: IMAGE }], files: [] },
    ]);
  });

  it("checkPages refuses a summary and a new row that show HTML in a code span (the Human's pre-commit ruling)", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", [R1]));
    const before = await snap();
    await put("wiki/person/ada.md", withSummary([R1, R2], "Shows `<b>`, from 2026-11-10 (observed)"));
    const summary = await checkPages(zaki, TYPES, before);
    await put("wiki/person/ada.md", page("person", "Ada", [R1, row(11, "Shows `<b>` here.")]));
    expect([summary, await checkPages(zaki, TYPES, before)]).toEqual([
      { ok: true, written: ["wiki/person/ada.md"], invalid: [{ page: "wiki/person/ada.md", reason: HTML }], files: [] },
      { ok: true, written: ["wiki/person/ada.md"], invalid: [{ page: "wiki/person/ada.md", reason: HTML }], files: [] },
    ]);
  });

  it("checkPages judges the summary of a page that already held an image there before the run", async () => {
    const summary = "Logo ![x](https://e.example/p.png), from 2026-11-10 (observed)";
    await put("wiki/person/ada.md", withSummary([R1], summary));
    const before = await snap();
    await put("wiki/person/ada.md", withSummary([R1, R2], summary));
    expect(await checkPages(zaki, TYPES, before)).toEqual({
      ok: true,
      written: ["wiki/person/ada.md"],
      invalid: [{ page: "wiki/person/ada.md", reason: IMAGE }],
      files: [],
    });
  });
});

describe("checkPages checks the index and the files compile writes beside the pages (T-0174, Q3)", () => {
  it.each(["index.md", "wiki/more.md", "wiki/duplicates.md"])("checkPages names %s when it changed and holds an image", async (rel) => {
    await put(rel, "# List\n");
    const before = await snap();
    await put(rel, "# List\n\n- ![x](https://e.example/p.png)\n");
    expect(await checkPages(zaki, TYPES, before)).toEqual({ ok: true, written: [], invalid: [], files: [{ file: rel, reason: IMAGE }] });
  });

  it.each(["index.md", "wiki/more.md", "wiki/duplicates.md"])(
    "checkPages passes %s as setup wrote it with a clean line added (red-team round 1, B2)",
    async (rel) => {
      const seeded = TEMPLATES.files.find((f) => f.path === rel)?.content ?? "";
      await put(rel, seeded);
      const before = await snap();
      await put(rel, seeded + "- [Ada](wiki/person/ada.md) Engines.\n");
      expect([seeded.startsWith(`<!-- zaki-template: ${rel} v`), await checkPages(zaki, TYPES, before)]).toEqual([
        true,
        { ok: true, written: [], invalid: [], files: [] },
      ]);
    },
  );

  it.each([
    ["another file's marker", "wiki/more.md", "<!-- zaki-template: index.md v1 -->\n- x\n"],
    ["its marker on a later line", "index.md", "# Index\n<!-- zaki-template: index.md v1 -->\n"],
    ["its marker with words added", "index.md", "<!-- zaki-template: index.md v1 --> <b>x</b>\n"],
    ["a marker with a version that is not a number", "index.md", "<!-- zaki-template: index.md vX -->\n"],
  ])("checkPages refuses %s as HTML (red-team round 1, B2)", async (_name, rel, text) => {
    const before = await snap();
    await put(rel, text);
    expect(await checkPages(zaki, TYPES, before)).toEqual({ ok: true, written: [], invalid: [], files: [{ file: rel, reason: HTML }] });
  });

  it("checkPages names a new index.md that holds HTML", async () => {
    const before = await snap();
    await put("index.md", "- <b>x</b>\n");
    expect(await checkPages(zaki, TYPES, before)).toEqual({ ok: true, written: [], invalid: [], files: [{ file: "index.md", reason: HTML }] });
  });

  it("checkPages does not judge an index.md that did not change, and passes a clean changed one", async () => {
    await put("index.md", "- ![x](https://e.example/p.png)\n");
    await put("wiki/more.md", "# More\n");
    const before = await snap();
    await put("wiki/more.md", "# More\n\n- [Ada](person/ada.md) Engines.\n");
    expect(await checkPages(zaki, TYPES, before)).toEqual({ ok: true, written: [], invalid: [], files: [] });
  });

  posixIt("checkPages names an index.md that became a link during the run and does not read through it", async () => {
    await put("index.md", "# Index\n");
    const before = await snap();
    await put(path.join("..", "outside.md"), "![x](https://e.example/p.png)\n");
    await unlink(at("index.md"));
    await symlink(path.join(root, "outside.md"), at("index.md"));
    expect(await checkPages(zaki, TYPES, before)).toEqual({ ok: true, written: [], invalid: [], files: [{ file: "index.md", reason: NOT_PLAIN_FILE }] });
  });

  it("invalidPagesReason also names each file with its reason", () => {
    expect(invalidPagesReason([{ page: "wiki/person/ada.md", reason: IMAGE }], [{ file: "index.md", reason: HTML }])).toBe(
      `invalid pages: 1 (wiki/person/ada.md: ${IMAGE}); invalid files: 1 (index.md: ${HTML})`,
    );
  });

  it("invalidPagesReason names only the files when no page is invalid", () => {
    expect(invalidPagesReason([], [{ file: "index.md", reason: HTML }])).toBe(`invalid files: 1 (index.md: ${HTML})`);
  });
});
