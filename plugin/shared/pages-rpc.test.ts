// BT-5e/T-0185 (PG-13, PG-2): the "Linked from" call's contract. The handler parses its input with this schema
// before anything is read, so every shape refused here never reaches the page store.
import { describe, expect, it } from "vitest";
import { LINK_SCAN_CAP_BYTES, PAGE_TREE_CAP, pagesLinkedFromRpc } from "./pages-rpc";

const parses = (input: unknown) => pagesLinkedFromRpc.input.safeParse(input).success;

describe("pages.linked-from's input names one page of one project (PG-13, PG-2)", () => {
  it("pagesLinkedFromRpc accepts a slug and a page path at the top or inside folders", () => {
    expect([parses({ slug: "general", path: "Overview.md" }), parses({ slug: "general", path: "Team A/Plan.md" })]).toEqual([true, true]);
  });

  it.each([
    ["a climb out of the folder", "../other/pages/Secret.md"],
    ["a climb inside the path", "Team A/../../Secret.md"],
    ["an absolute path", "/etc/passwd.md"],
    ["a Windows path", "C:\\Users\\x.md"],
    ["a backslash separator", "Team A\\Plan.md"],
    ["an instruction file", "CLAUDE.md"],
    ["a name with no .md", "Overview"],
    ["a folder four deep", "a/b/c/d/Page.md"],
    ["an empty path", ""],
  ])("pagesLinkedFromRpc refuses %s as the page path", (_label, path) => {
    expect(parses({ slug: "general", path })).toBe(false);
  });

  it.each([[{ slug: "../general", path: "Overview.md" }], [{ slug: "general", path: "Overview.md", folder: "x" }], [{ path: "Overview.md" }]])(
    "pagesLinkedFromRpc refuses the input %o",
    (input) => {
      expect(parses(input)).toBe(false);
    },
  );
});

describe("pages.linked-from's answer carries page paths only (PG-13)", () => {
  const answers = (output: unknown) => pagesLinkedFromRpc.output.safeParse(output).success;

  it("pagesLinkedFromRpc's answer holds page paths and the cut flag, or a refusal", () => {
    expect([answers({ ok: true, paths: ["A.md", "Team A/B.md"], cut: true }), answers({ ok: false, reason: "project-not-found" })]).toEqual([true, true]);
  });

  it("pagesLinkedFromRpc's answer refuses a path that is not a page path, or more paths than the tree cap", () => {
    const tooMany = Array.from({ length: PAGE_TREE_CAP + 1 }, (_, n) => `P${n}.md`);
    expect([answers({ ok: true, paths: ["../x.md"], cut: false }), answers({ ok: true, paths: tooMany, cut: false }), answers({ ok: true, paths: [] })]).toEqual([false, false, false]);
  });

  it("LINK_SCAN_CAP_BYTES is the TRD's 8 MiB", () => {
    expect(LINK_SCAN_CAP_BYTES).toBe(8 * 1024 * 1024);
  });
});
