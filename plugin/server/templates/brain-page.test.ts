// FLD-4: the brain page template the compile skill shows a session, pinned by equality and checked
// against the page literals the orchestrator agreed with T-0050 (the page parser) on 2026-12-02.
import { describe, expect, it } from "vitest";
import { isValidNoteFileName, RUN_ID_PATTERN } from "../../shared/gather";
import { DEFAULT_TYPES } from "./ontology";
import {
  CLAIM_LABELS,
  CONFLICT_MARKER,
  PAGE_EXAMPLE_PATH,
  PAGE_FRONTMATTER_KEYS,
  PAGE_NAME_RULE,
  PAGE_SECTIONS,
  PAGE_TEMPLATE,
} from "./brain-page";

const EXPECTED_TEMPLATE = `---
type: person
title: Lumi Testerling
aliases: [لومي تسترلينغ, Loomi Testerling]
emails: [lumi@example.com]
handles: []
tags: [investor]
status: active
updated: 2026-12-01
last_evidence: 2026-11-30
---

# Lumi Testerling

Managing Partner at Example Ventures, corrected 2026-12-01 (his correction)
Wants the Acme term sheet signed by 2026-12-15, asked 2026-11-30 (observed)

## State

- Managing Partner at [Example Ventures](../company/example-ventures.md), corrected 2026-12-01 (his correction)
- Wants the Acme term sheet signed by 2026-12-15, asked 2026-11-30 (observed)
- Likely to lead the follow-on round, from 2026-11-30 (inferred)
- [conflict] Based in Cairo, said 2026-11-30 (self-described); office in Dubai, from 2026-11-30 (observed)

## Open threads

- Send her the revised term sheet, asked 2026-11-30 (observed)

## Timeline

- 2026-11-12 [notion](../../sources/notion/20261112T091500Z-0a1b2c3d/2f1c03fd-217f-8000-a1b2-c3d4e5f60718.md) First meeting notes: introduced herself as a partner at Example Ventures.
- 2026-11-30 [notion](../../sources/notion/20261130T091500Z-4e5f6a7b/3a2d03fd-217f-8000-b1c2-d3e4f5a60719.md) Asked for the Acme term sheet by 2026-12-15; says she is based in Cairo, while the page lists her office as Dubai.
`;

const EXPECTED_PAGE_NAME_RULE =
  "A page name is lower-case letters and digits joined by single hyphens, at most 80 characters, then .md; it is never claude.md, claude.local.md or agents.md in any letter case, and never a Windows device name (con, prn, aux, nul, com1 to com9, lpt1 to lpt9) before the .md.";

// The ruled literals, restated here from the ruling rather than read from the module under test.
const RULED_KEYS = ["type", "title", "aliases", "emails", "handles", "tags", "status", "updated", "last_evidence"];
const RULED_SECTIONS = ["## State", "## Open threads", "## Timeline"];
const RULED_LABELS = ["(observed)", "(self-described)", "(inferred)", "(his correction)"];
const ROW = /^- (\d{4}-\d{2}-\d{2}) \[[^\]\n]+\]\(\.\.\/\.\.\/sources\/([a-z][a-z0-9-]*)\/([^/)]+)\/([^/)]+)\) \S.*$/;
const PAGE_NAME = /^[a-z0-9]+(-[a-z0-9]+)*\.md$/;

function frontmatterLines(page: string): string[] {
  const lines = page.split("\n");
  return lines.slice(1, lines.indexOf("---", 1));
}

function bodyAfterFrontmatter(page: string): string[] {
  const lines = page.split("\n");
  return lines.slice(lines.indexOf("---", 1) + 1);
}

function timelineRows(page: string): string[] {
  const lines = page.split("\n");
  return lines.slice(lines.indexOf("## Timeline") + 1).filter((line) => line.trim() !== "");
}

describe("brain page template (FLD-4)", () => {
  it("PAGE_TEMPLATE equals the pinned example page", () => {
    expect(PAGE_TEMPLATE).toBe(EXPECTED_TEMPLATE);
  });

  it("PAGE_NAME_RULE equals the sentence ruled with T-0056 word for word", () => {
    expect(PAGE_NAME_RULE).toBe(EXPECTED_PAGE_NAME_RULE);
  });

  it("the exported page literals equal the ruled literals", () => {
    expect({ keys: PAGE_FRONTMATTER_KEYS, sections: PAGE_SECTIONS, labels: CLAIM_LABELS, conflict: CONFLICT_MARKER }).toEqual({
      keys: RULED_KEYS,
      sections: RULED_SECTIONS,
      labels: RULED_LABELS,
      conflict: "[conflict]",
    });
  });

  it("PAGE_TEMPLATE opens frontmatter on line 1 with exactly the ruled keys in order, one line each", () => {
    expect(PAGE_TEMPLATE.split("\n")[0]).toBe("---");
    expect(frontmatterLines(PAGE_TEMPLATE).map((line) => line.slice(0, line.indexOf(": ")))).toEqual(RULED_KEYS);
  });

  it("PAGE_TEMPLATE's type equals the folder of its example path and that type is in the ontology", () => {
    const type = frontmatterLines(PAGE_TEMPLATE)[0].slice("type: ".length);
    expect([PAGE_EXAMPLE_PATH.split("/")[1], DEFAULT_TYPES.some((t) => t.id === type)]).toEqual([type, true]);
  });

  it("PAGE_TEMPLATE's dates are YYYY-MM-DD and its list keys are written [a, b]", () => {
    const fm = Object.fromEntries(frontmatterLines(PAGE_TEMPLATE).map((l) => [l.slice(0, l.indexOf(": ")), l.slice(l.indexOf(": ") + 2)]));
    expect([fm.updated, fm.last_evidence].every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))).toBe(true);
    expect(["aliases", "emails", "handles", "tags"].every((k) => /^\[.*\]$/.test(fm[k]))).toBe(true);
  });

  it("PAGE_TEMPLATE has every ruled section once, in order, and no other level-2 heading", () => {
    const headings = bodyAfterFrontmatter(PAGE_TEMPLATE).filter((line) => line.startsWith("## "));
    expect(headings).toEqual(RULED_SECTIONS);
  });

  it("PAGE_TEMPLATE has a non-empty summary between its title and ## State", () => {
    const body = bodyAfterFrontmatter(PAGE_TEMPLATE);
    const summary = body.slice(body.findIndex((l) => l.startsWith("# ")) + 1, body.indexOf("## State")).filter((l) => l.trim() !== "");
    expect(summary.length).toBeGreaterThan(0);
  });

  it("every PAGE_TEMPLATE timeline row matches the ruled row grammar with a real run id and note name", () => {
    const rows = timelineRows(PAGE_TEMPLATE);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const m = ROW.exec(row);
      expect(m && [RUN_ID_PATTERN.test(m[3]), isValidNoteFileName(m[4])]).toEqual([true, true]);
    }
  });

  it("PAGE_TEMPLATE ends every claim line in State and Open threads with a ruled label", () => {
    const lines = PAGE_TEMPLATE.split("\n");
    const claims = lines.slice(lines.indexOf("## State"), lines.indexOf("## Timeline")).filter((l) => l.startsWith("- "));
    expect(claims.length).toBeGreaterThan(0);
    expect(claims.filter((l) => !RULED_LABELS.some((label) => l.endsWith(label)))).toEqual([]);
  });

  it("PAGE_TEMPLATE ends every summary line with exactly one ruled label (S4)", () => {
    const body = bodyAfterFrontmatter(PAGE_TEMPLATE);
    const summary = body.slice(body.findIndex((l) => l.startsWith("# ")) + 1, body.indexOf("## State")).filter((l) => l.trim() !== "");
    expect(summary.length).toBeGreaterThan(0);
    expect(summary.filter((l) => !RULED_LABELS.some((label) => l.endsWith(label)))).toEqual([]);
    expect(summary.filter((l) => RULED_LABELS.filter((label) => l.includes(label)).length !== 1)).toEqual([]);
  });

  it("PAGE_TEMPLATE's conflict line pairs two facts of the same date, so neither is clearly newer (N1)", () => {
    const line = PAGE_TEMPLATE.split("\n").find((l) => l.startsWith("- [conflict] ")) ?? "";
    const dates = line.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
    expect([dates.length, new Set(dates).size]).toEqual([2, 1]);
  });

  it("PAGE_TEMPLATE shows every ruled label and the conflict marker", () => {
    expect([...RULED_LABELS, "[conflict]"].filter((s) => !PAGE_TEMPLATE.includes(s))).toEqual([]);
  });

  it("PAGE_TEMPLATE links other brain pages as ../{type}/{page name}.md", () => {
    const links = [...PAGE_TEMPLATE.matchAll(/\]\((\.\.\/[a-z]+\/[^)]+)\)/g)].map((m) => m[1]);
    expect(links).toEqual(["../company/example-ventures.md"]);
    expect(links.every((l) => PAGE_NAME.test(l.split("/")[2]))).toBe(true);
  });

  it("PAGE_EXAMPLE_PATH names a page under wiki/{type} whose file name follows the page-name rule", () => {
    const [root, , name] = PAGE_EXAMPLE_PATH.split("/");
    expect([root, PAGE_NAME.test(name), name.length - 3 <= 80]).toEqual(["wiki", true, true]);
  });

  it("PAGE_TEMPLATE uses LF line endings only", () => {
    expect([PAGE_TEMPLATE.includes("\r"), PAGE_TEMPLATE.endsWith("\n")]).toEqual([false, true]);
  });
});
