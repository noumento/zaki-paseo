// BT-4/T-0104: where a source link leads (PG-7; orchestrator ruling R2). Every answer is pinned by
// equality; every near-miss of the page shape is refused as "none", never passed on as a web address.
import { describe, expect, it } from "vitest";
import { OPEN_PAGE_LINE, sourceTarget } from "./source-target";

const NONE = { kind: "none" };

describe("page links (PG-7: opened through the page store, never as a web address)", () => {
  it("sourceTarget reads a page directly in pages/ as a page", () => {
    expect(sourceTarget("projects/general/pages/Overview.md")).toEqual({ kind: "page", slug: "general", path: "Overview.md" });
  });

  it("sourceTarget reads a page in folders as a page with its whole path", () => {
    expect(sourceTarget("projects/acme-deal/pages/Notes/2026/Call (Dot).md")).toEqual({
      kind: "page",
      slug: "acme-deal",
      path: "Notes/2026/Call (Dot).md",
    });
  });

  it.each([
    ["a parent-folder step", "projects/a/pages/../x.md"],
    ["an upper-case slug", "projects/A/pages/x.md"],
    ["a query string", "projects/a/pages/x.md?y=1"],
    ["a fragment", "projects/a/pages/x.md#top"],
    ["no page after pages/", "projects/a/pages/"],
    ["pages/ itself", "projects/a/pages"],
    ["a project file outside pages/", "projects/a/Overview.md"],
    ["an instruction file name", "projects/a/pages/CLAUDE.md"],
    ["a slug starting with a hyphen", "projects/-a/pages/x.md"],
    ["a page that is not markdown", "projects/a/pages/x.txt"],
    ["more than three folders", "projects/a/pages/f1/f2/f3/f4/x.md"],
    ["a leading separator", "/projects/a/pages/x.md"],
    ["backslash separators", "projects\\a\\pages\\x.md"],
    ["an empty folder name", "projects/a/pages//x.md"],
  ])("sourceTarget refuses a page-shaped link with %s", (_arm, link) => {
    expect(sourceTarget(link)).toEqual(NONE);
  });
});

describe("web links (TSK-5's link guard)", () => {
  it.each([
    ["https", "https://www.notion.so/abc"],
    ["http", "http://example.test/a"],
    ["https with a query string", "https://www.notion.so/abc?pvs=4&x=1"],
    ["upper-case scheme", "HTTPS://example.test/a"],
  ])("sourceTarget opens an %s link unchanged", (_arm, link) => {
    expect(sourceTarget(link)).toEqual({ kind: "web", url: link });
  });

  it.each([
    ["javascript", "javascript:alert(1)"],
    ["data", "data:text/html,<b>x</b>"],
    ["file", "file:///etc/passwd"],
    ["scheme-relative", "//example.test/a"],
    ["no host", "https:///a"],
    ["whitespace", "https://example.test/a b"],
    ["empty", ""],
    ["a bare note path", "sources/notion/20261203T100000Z-0a1b2c3d/meeting-notes.md"],
  ])("sourceTarget refuses a %s link", (_arm, link) => {
    expect(sourceTarget(link)).toEqual(NONE);
  });
});

describe("opening a page before the projects view exists (R2)", () => {
  it("OPEN_PAGE_LINE is the sentence the board shows for a page link", () => {
    expect(OPEN_PAGE_LINE).toBe("Open this page from the project's page list on the Zaki screen.");
  });
});
