// The brain page anatomy (FLD-4) the compile skill shows a session, as literals agreed between this
// template and the page parser (T-0050) by the orchestrator on 2026-12-02. PAGE_TEMPLATE is a
// synthetic example page; the parser's tests may use it as a fixture.

/** The page-name rule: the one sentence the compile judge's shared rule states (T-0057). */
export { PAGE_NAME_RULE } from "../../shared/brain-names";

export const PAGE_FRONTMATTER_KEYS: readonly string[] = [
  "type",
  "title",
  "aliases",
  "emails",
  "handles",
  "tags",
  "status",
  "updated",
  "last_evidence",
];

/** The level-2 headings of a page, each once and in this order; `## Timeline` is the timeline marker. */
export const PAGE_SECTIONS: readonly string[] = ["## State", "## Open threads", "## Timeline"];

/** Each claim line ends with one of these (FLD-4; `(his correction)` for CMP-8). */
export const CLAIM_LABELS: readonly string[] = ["(observed)", "(self-described)", "(inferred)", "(his correction)"];

/** Written on a line that holds two facts with no clear winner (CMP-10 counts these). */
export const CONFLICT_MARKER = "[conflict]";

export const PAGE_EXAMPLE_PATH = "wiki/person/lumi-testerling.md";

export const PAGE_TEMPLATE = `---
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
