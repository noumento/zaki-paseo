// PG-1 (BT-4/T-0098): a page or folder name is checked against an allow-list of shapes, and the names
// Claude Code loads as instructions and the names Windows reserves are refused in any letter case.
import { describe, expect, it } from "vitest";
import { foldName, isPageEntryPath, isPageFolderName, isPageFolderPath, isPageName, isPagePath, PAGE_NAME_MAX } from "./page-names";

const LONGEST_PAGE = "a".repeat(PAGE_NAME_MAX - 3) + ".md";
const TOO_LONG_PAGE = "a".repeat(PAGE_NAME_MAX - 2) + ".md";

describe("PG-1: isPageName", () => {
  it.each([
    ["Notes.md"],
    ["ملاحظات الاجتماع.md"],
    ["Plan (v2), Bob's draft_1-final.md"],
    ["Claude notes.md"],
    ["Agents of change.md"],
    ["Café.md"],
    ["नमस्ते.md"],
    ["a.b.md"],
    ["١٢٣.md"],
    [LONGEST_PAGE],
  ])("isPageName accepts %j when every rule holds", (name) => {
    expect(isPageName(name)).toBe(true);
  });

  it.each([
    ["CLAUDE.md"],
    ["claude.md"],
    ["Claude.Local.md"],
    ["CLAUDE.local.md"],
    ["agents.md"],
    ["AGENTS.md"],
    ["AGENTſ.md"],
    ["agentſ.md"],
    [".claude"],
    [".hidden.md"],
    [" lead.md"],
    ["notes.md."],
    ["notes.md "],
    ["nul.md"],
    ["NUL.md"],
    ["com1.md"],
    ["COM1"],
    ["con.txt.md"],
    ["Lpt9.md"],
    ["aux .md"],
    [TOO_LONG_PAGE],
    ["a/b.md"],
    ["a\\b.md"],
    ["x:y.md"],
    ["what?.md"],
    ["star*.md"],
    ["tab\t.md"],
    ["line\nbreak.md"],
    ["notes.txt"],
    ["notes.MD"],
    ["notes"],
    [".md"],
    [""],
    [".."],
  ])("isPageName refuses %j", (name) => {
    expect(isPageName(name)).toBe(false);
  });

  it("isPageName counts characters, not UTF-16 units, so an 80-character name of letters outside the BMP is accepted", () => {
    const name = "𐐀".repeat(PAGE_NAME_MAX - 3) + ".md";
    expect(isPageName(name)).toBe(true);
  });
});

describe("PG-1: foldName", () => {
  it.each([["aſ.md", "AS.md"], ["ς.md", "σ.md"], ["Notes.md", "NOTES.MD"], ["e\u0301.md", "\u00e9.md"]])(
    "foldName takes %j and %j as one name, as a disk that ignores letter case does",
    (a, b) => {
      expect(foldName(a)).toBe(foldName(b));
    },
  );

  it("foldName keeps two different names apart", () => {
    expect(foldName("as.md")).not.toBe(foldName("at.md"));
  });
});

describe("PG-1: isPageFolderName", () => {
  it.each([["Drafts"], ["Meeting notes (2026)"], ["مشروع"], ["a.b"], ["Claude stuff"]])(
    "isPageFolderName accepts %j",
    (name) => {
      expect(isPageFolderName(name)).toBe(true);
    },
  );

  it.each([
    [".claude"],
    [".CLAUDE"],
    ["CLAUDE.md"],
    ["agents.md"],
    ["COM1"],
    ["prn"],
    ["Aux.notes"],
    ["folder."],
    ["folder "],
    [" folder"],
    ["."],
    [".."],
    [""],
    ["a/b"],
    ["a".repeat(PAGE_NAME_MAX + 1)],
  ])("isPageFolderName refuses %j", (name) => {
    expect(isPageFolderName(name)).toBe(false);
  });
});

describe("PG-1: page and folder paths", () => {
  it.each([["Notes.md"], ["A/Notes.md"], ["A/B/C/Notes.md"]])("isPagePath accepts %j, at most 3 folders deep", (p) => {
    expect(isPagePath(p)).toBe(true);
  });

  it.each([["A/B/C/D/Notes.md"], ["../Notes.md"], ["A/../Notes.md"], ["A//Notes.md"], ["/Notes.md"], ["A/Notes.md/"], ["A\\Notes.md"], ["A/.claude/Notes.md"], ["CLAUDE.md/Notes.md"], ["A/CLAUDE.md"], ["A"]])(
    "isPagePath refuses %j",
    (p) => {
      expect(isPagePath(p)).toBe(false);
    },
  );

  it.each([[""], ["A"], ["A/B/C"]])("isPageFolderPath accepts %j (the empty path is the pages folder itself)", (p) => {
    expect(isPageFolderPath(p)).toBe(true);
  });

  it.each([["A/B/C/D"], ["A/"], ["/A"], [".."], ["A/../B"], ["COM1"]])("isPageFolderPath refuses %j", (p) => {
    expect(isPageFolderPath(p)).toBe(false);
  });

  it.each([["A"], ["A/B/C"], ["A/B/C/Notes.md"], ["Notes.md"]])("isPageEntryPath accepts %j, a page or a folder", (p) => {
    expect(isPageEntryPath(p)).toBe(true);
  });

  it.each([[""], ["A/B/C/D/E"], ["A/B/C/D"], ["A/.."], ["A/nul"]])("isPageEntryPath refuses %j", (p) => {
    expect(isPageEntryPath(p)).toBe(false);
  });
});
