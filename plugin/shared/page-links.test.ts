// BT-5e/T-0183 (PG-12): the page-link resolver and the shortest-name chooser, as plain functions.
import { describe, expect, it } from "vitest";
import { PAGE_LINK_TEXT_MAX, type PageTreeEntry, resolvePageLink, shortestLinkName } from "./page-links";

const page = (path: string): PageTreeEntry => ({ kind: "page", path });
const folder = (path: string): PageTreeEntry => ({ kind: "folder", path });

// A tree with a shared file name in two folders, a page and a folder that differ only in case, and a top-level
// page whose name another page also has inside a folder.
const PLAN = page("plan.md");
const TOP_FIN = page("Financials.md");
const DIL_FIN = page("Diligence notes/Financials.md");
const A_MEET = page("Alpha/Meetings.md");
const B_MEET = page("Beta/Meetings.md");
const DEEP = page("Alpha/Calls/2026/Kickoff call.md");
const OTHER = page("other.md");
const TREE: PageTreeEntry[] = [folder("Alpha"), folder("Alpha/Calls"), folder("Alpha/Calls/2026"), folder("Beta"), folder("Diligence notes"), PLAN, TOP_FIN, DIL_FIN, A_MEET, B_MEET, DEEP, OTHER];

describe("resolvePageLink names one page, none, or more than one (PG-12)", () => {
  it("resolvePageLink answers the tree's own entry for a page's path without .md", () => {
    const answer = resolvePageLink("Diligence notes/Financials", TREE);
    expect(answer.kind === "one" && answer.page === DIL_FIN).toBe(true);
  });

  it("resolvePageLink answers a page by its file name alone when exactly one page has it", () => {
    const answer = resolvePageLink("Kickoff call", TREE);
    expect(answer.kind === "one" && answer.page === DEEP).toBe(true);
  });

  it("resolvePageLink answers more than one when two pages in different folders share the file name", () => {
    expect(resolvePageLink("Meetings", TREE)).toEqual({ kind: "many" });
  });

  it("resolvePageLink prefers the page whose path the name is over pages that only share its file name", () => {
    const answer = resolvePageLink("Financials", TREE);
    expect(answer.kind === "one" && answer.page === TOP_FIN).toBe(true);
  });

  it("resolvePageLink answers none for a well-formed name no page of the tree has (the tree-only rule)", () => {
    expect([resolvePageLink("Budget", TREE), resolvePageLink("Alpha/Budget", TREE), resolvePageLink("plan", [])]).toEqual([{ kind: "none" }, { kind: "none" }, { kind: "none" }]);
  });

  it("resolvePageLink never answers a folder, even one whose path the name is", () => {
    expect([resolvePageLink("Alpha", TREE), resolvePageLink("Alpha", [folder("Alpha"), page("Alpha.md")]).kind]).toEqual([{ kind: "none" }, "one"]);
  });

  it.each([
    ["upper case", "PLAN", PLAN],
    ["mixed case path", "diligence NOTES/financials", DIL_FIN],
    ["upper-case file name alone", "KICKOFF CALL", DEEP],
    ["the typed case differs from the tree's", "Other", OTHER],
  ])("resolvePageLink compares ignoring letter case: %s", (_arm, name, expected) => {
    const answer = resolvePageLink(name, TREE);
    expect(answer.kind === "one" ? answer.page : answer).toBe(expected);
  });

  it("resolvePageLink folds the long s as a disk that ignores case does", () => {
    const tree = [page("status.md")];
    const answer = resolvePageLink("ſtatus", tree);
    expect(answer.kind === "one" && answer.page === tree[0]).toBe(true);
  });

  it("resolvePageLink answers more than one when two pages differ only in letter case", () => {
    expect(resolvePageLink("plan", [page("plan.md"), page("Plan.md")])).toEqual({ kind: "many" });
  });

  it("resolvePageLink returns the entry by identity, never a copy built from the typed name", () => {
    const answer = resolvePageLink("OTHER", TREE);
    expect(answer.kind === "one" ? [answer.page === OTHER, answer.page.path] : null).toEqual([true, "other.md"]);
  });

  it("resolvePageLink answers none for a parent-step name even when the tree hands that very entry", () => {
    expect([resolvePageLink("../x", [page("../x.md")]), resolvePageLink("CLAUDE", [page("CLAUDE.md")])]).toEqual([{ kind: "none" }, { kind: "none" }]);
  });

  it("resolvePageLink skips a tree entry whose path is not a page path, even when its name matches", () => {
    expect(resolvePageLink("x", [page("../x.md"), page("x.txt")])).toEqual({ kind: "none" });
  });
});

describe("resolvePageLink answers none for a name that is not a page name (PG-12, PG-1)", () => {
  // Each offender has a tree entry it would reach if the guard folded it into a match.
  const EVIL_TREE: PageTreeEntry[] = [page("x.md"), page("CLAUDE notes.md"), page("a/x.md"), ...TREE];
  it.each([
    ["a parent step", "../x"],
    ["another project's page", "../../other-project/pages/x"],
    ["an absolute path", "/x"],
    ["a macOS absolute path", "/Users/u/Zaki/projects/q3/pages/x"],
    ["a Windows path with backslashes and a drive letter", "C:\\Users\\u\\Zaki\\projects\\q3\\pages\\x"],
    ["a Windows drive letter with slashes", "C:/x"],
    ["backslash folders", "a\\x"],
    ["Claude Code's instruction file", "CLAUDE"],
    ["the instruction file in lower case", "claude"],
    ["the agents file", "AGENTS"],
    ["a settings folder", ".claude/x"],
    ["an empty name", ""],
    ["a name with .md already", "x.md"],
    ["a single name over 80 characters", "x".repeat(81)],
    ["a trailing slash", "a/"],
    ["a doubled slash", "a//x"],
    ["a current-folder step", "./x"],
    ["a line break", "x\nx"],
    ["a name with a pipe", "x|label"],
    ["a name deeper than three folders", "a/b/c/d/x"],
  ])("%s", (_arm, name) => {
    expect(resolvePageLink(name, EVIL_TREE)).toEqual({ kind: "none" });
  });

  it("a folder path longer than 80 characters resolves when every part is a page name (control)", () => {
    const long = page("F".repeat(70) + "/" + "G".repeat(70) + ".md");
    const answer = resolvePageLink("F".repeat(70) + "/" + "G".repeat(70), [long]);
    expect([answer.kind === "one" && answer.page === long, PAGE_LINK_TEXT_MAX]).toEqual([true, 400]);
  });

  it("the plain name x resolves to x.md in the same tree (control for the offenders)", () => {
    const tree = [page("x.md")];
    const answer = resolvePageLink("x", tree);
    expect(answer.kind === "one" && answer.page === tree[0]).toBe(true);
  });
});

describe("shortestLinkName inserts a name that names that page alone (PG-12)", () => {
  it("shortestLinkName gives the file name alone when no other page shares it", () => {
    expect([shortestLinkName(DEEP, TREE), shortestLinkName(PLAN, TREE)]).toEqual(["Kickoff call", "plan"]);
  });

  it("shortestLinkName gives the full path when the file name is shared", () => {
    expect([shortestLinkName(A_MEET, TREE), shortestLinkName(DIL_FIN, TREE), shortestLinkName(TOP_FIN, TREE)]).toEqual(["Alpha/Meetings", "Diligence notes/Financials", "Financials"]);
  });

  it("shortestLinkName round-trips for every page of a tree with shared names", () => {
    const pages = TREE.filter((entry) => entry.kind === "page");
    const back = pages.map((entry) => {
      const name = shortestLinkName(entry, TREE);
      const answer = name === null ? null : resolvePageLink(name, TREE);
      return answer !== null && answer.kind === "one" && answer.page === entry;
    });
    expect([pages.length, back]).toEqual([7, Array(7).fill(true)]);
  });

  it("shortestLinkName gives none when two pages differ only in case, since no name names one alone", () => {
    const tree = [page("plan.md"), page("Plan.md")];
    expect([shortestLinkName(tree[0], tree), shortestLinkName(tree[1], tree)]).toEqual([null, null]);
  });

  it("shortestLinkName gives none for a page the tree does not list", () => {
    expect(shortestLinkName(page("elsewhere.md"), TREE)).toBeNull();
  });
});
