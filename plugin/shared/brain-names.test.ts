// BT-2/T-0056: the page-name rule (CMP-3). The rule is an allow-list of one shape, with named
// exclusions for the instruction files Claude Code loads and the Windows device names, each of which
// the shape would otherwise admit. Every refused row carries one defect; every approved row is a
// near-miss of a refused one.
import { describe, expect, it } from "vitest";
import { WINDOWS_RESERVED_NAMES } from "./gather";
import {
  DUPLICATES_FILE,
  EXCLUDED_PAGE_NAMES,
  INDEX_FILE,
  INDEX_OVERFLOW_FILE,
  isPageName,
  PAGE_NAME_RULE,
  WIKI_FOLDER,
} from "./brain-names";

const APPROVED: readonly string[] = [
  "a.md",
  "0.md",
  "ada-lovelace.md",
  "acme-2024-q3.md",
  "claude-md.md",
  "agents2.md",
  "claudes.md",
  "con1.md",
  "console.md",
  "lpt10.md",
  "x".repeat(80) + ".md",
  "a-" + "b".repeat(78) + ".md",
];

const REFUSED: readonly [string, string][] = [
  ["an empty name", ""],
  ["only the extension", ".md"],
  ["no extension", "ada"],
  ["an upper-case letter", "Ada.md"],
  ["an upper-case extension", "ada.MD"],
  ["a double hyphen", "ada--lovelace.md"],
  ["a leading hyphen", "-ada.md"],
  ["a trailing hyphen", "ada-.md"],
  ["a second dot", "ada.lovelace.md"],
  ["a doubled extension", "ada.md.md"],
  ["an underscore", "ada_lovelace.md"],
  ["a space", "ada lovelace.md"],
  ["a trailing space", "ada.md "],
  ["a trailing line break", "ada.md\n"],
  ["a separator", "wiki/ada.md"],
  ["a backslash", "wiki\\ada.md"],
  ["a non-ASCII letter", "adé.md"],
  ["another extension", "ada.txt"],
  ["81 characters before the extension", "x".repeat(81) + ".md"],
];

describe("isPageName approves the page-name shape (CMP-3)", () => {
  for (const name of APPROVED) {
    it(`isPageName approves ${JSON.stringify(name.length > 30 ? name.slice(0, 10) + "…(" + name.length + ")" : name)}`, () => {
      expect(isPageName(name)).toBe(true);
    });
  }
});

describe("isPageName refuses every other name (CMP-3)", () => {
  for (const [why, name] of REFUSED) {
    it(`isPageName refuses a name with ${why}`, () => {
      expect(isPageName(name)).toBe(false);
    });
  }

  for (const excluded of ["claude.md", "agents.md"]) {
    it(`isPageName refuses ${excluded}, which the shape alone would admit`, () => {
      expect(PAGE_NAME_PATTERN_ADMITS(excluded)).toBe(true);
      expect(isPageName(excluded)).toBe(false);
    });
  }

  for (const name of ["CLAUDE.md", "Claude.md", "AGENTS.md", "Agents.md", "claude.local.md", "CLAUDE.local.md"]) {
    it(`isPageName refuses the instruction file name ${name} in another letter case`, () => {
      expect(isPageName(name)).toBe(false);
    });
  }

  it("isPageName refuses every Windows device name before .md when the shape alone admits it", () => {
    const names = WINDOWS_RESERVED_NAMES.map((device) => device.toLowerCase() + ".md");
    expect(names.length).toBe(22);
    expect(names.filter((name) => PAGE_NAME_PATTERN_ADMITS(name))).toEqual(names);
    expect(names.filter((name) => isPageName(name))).toEqual([]);
  });
});

describe("the brain's fixed names (CMP-3, IDX-4)", () => {
  it("the fixed brain file names are the index, the overflow and the duplicates list", () => {
    expect([WIKI_FOLDER, INDEX_FILE, INDEX_OVERFLOW_FILE, DUPLICATES_FILE]).toEqual(["wiki", "index.md", "more.md", "duplicates.md"]);
  });

  it("the excluded names are exactly the three instruction file names", () => {
    expect(EXCLUDED_PAGE_NAMES).toEqual(["claude.md", "claude.local.md", "agents.md"]);
  });

  it("PAGE_NAME_RULE states the rule in the words the compile skill repeats", () => {
    expect(PAGE_NAME_RULE).toBe(
      "A page name is lower-case letters and digits joined by single hyphens, at most 80 characters, then .md; it is never claude.md, claude.local.md or agents.md in any letter case, and never a Windows device name (con, prn, aux, nul, com1 to com9, lpt1 to lpt9) before the .md.",
    );
  });
});

/** The shape alone, written here independently of the module, so an exclusion test shows the shape
 * really admits the name it says the exclusion refuses. */
function PAGE_NAME_PATTERN_ADMITS(name: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(name);
}
