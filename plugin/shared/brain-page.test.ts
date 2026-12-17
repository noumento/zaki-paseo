// BT-2/T-0050 — FLD-4, CMP-4, CMP-5, CMP-10, BRV-1, WIN-4: the brain page parser.
// Every invalid fixture is the valid page with exactly one line changed (or removed), so each
// test can fail only on the check it names. Strings are the set the orchestrator agreed with
// T-0055 (page template) on 2026-12-02.
import { describe, expect, it } from "vitest";
import { claimParts, MAX_BRAIN_PAGE_BYTES, parseBrainPage, utf8ByteLength, type ParsedBrainPage } from "./brain-page";

const ROW_1 =
  "- 2026-11-02 [notion](../../sources/notion/20261102T090000Z-1a2b3c4d/2f1c03fd-217f-8000-a1b2-c3d4e5f60718.md) Jane said she owns the Q1 budget.";
const ROW_2 =
  "- 2026-11-30 [notion](../../sources/notion/20261130T090000Z-0a0b0c0d/2f1c03fd-217f-8000-a1b2-c3d4e5f60719.md) Budget review moved to December.";

const VALID_LINES = [
  "---", // 1
  "type: person",
  "title: Jane Doe",
  "aliases: [JD, Janey]",
  "emails: [jane@example.com]",
  "handles: [@jane]",
  "tags: [client]",
  "status: active",
  "updated: 2026-11-30",
  "last_evidence: 2026-11-30", // 10
  "---",
  "# Jane Doe",
  "",
  "Jane Doe runs finance at [Acme](../company/acme.md). (observed)",
  "She prefers email to calls. (self-described)", // 15
  "",
  "## State",
  "",
  "- Owns the Q1 budget (observed)",
  "- [conflict] Start date differs between two notes: 2026-01-05 and 2026-01-12.", // 20
  "",
  "## Open threads",
  "",
  "- Waiting on the signed budget from [the budget project](../project/q1-budget.md). (inferred)",
  "- See [Acme](../company/acme.md) again, and [their site](https://acme.example).", // 25
  "",
  "## Timeline",
  "",
  ROW_1,
  ROW_2, // 30
];

const VALID = VALID_LINES.join("\n") + "\n";

/** The valid page with the one line equal to `from` replaced by `to` (null removes it). */
function edit(from: string, to: string | null): string {
  const hits = VALID_LINES.filter((line) => line === from).length;
  if (hits !== 1) throw new Error(`fixture anchor ${JSON.stringify(from)} matched ${hits} times`);
  const lines = VALID_LINES.flatMap((line) => (line === from ? (to === null ? [] : [to]) : [line]));
  return lines.join("\n") + "\n";
}

function failure(result: ParsedBrainPage): { code: string; line?: number } {
  if (result.ok) return { code: "ok" };
  return result.line === undefined ? { code: result.code } : { code: result.code, line: result.line };
}

const EXPECTED_PAGE = {
  frontmatter: {
    type: "person",
    title: "Jane Doe",
    aliases: "[JD, Janey]",
    emails: "[jane@example.com]",
    handles: "[@jane]",
    tags: "[client]",
    status: "active",
    updated: "2026-11-30",
    last_evidence: "2026-11-30",
  },
  summary: "Jane Doe runs finance at [Acme](../company/acme.md). (observed)\nShe prefers email to calls. (self-described)",
  firstSummaryLine: "Jane Doe runs finance at [Acme](../company/acme.md). (observed)",
  state: "- Owns the Q1 budget (observed)\n- [conflict] Start date differs between two notes: 2026-01-05 and 2026-01-12.",
  openThreads:
    "- Waiting on the signed budget from [the budget project](../project/q1-budget.md). (inferred)\n- See [Acme](../company/acme.md) again, and [their site](https://acme.example).",
  timeline: [
    {
      date: "2026-11-02",
      label: "notion",
      source: "../../sources/notion/20261102T090000Z-1a2b3c4d/2f1c03fd-217f-8000-a1b2-c3d4e5f60718.md",
      summary: "Jane said she owns the Q1 budget.",
      line: ROW_1,
    },
    {
      date: "2026-11-30",
      label: "notion",
      source: "../../sources/notion/20261130T090000Z-0a0b0c0d/2f1c03fd-217f-8000-a1b2-c3d4e5f60719.md",
      summary: "Budget review moved to December.",
      line: ROW_2,
    },
  ],
  links: [
    { type: "company", page: "acme.md" },
    { type: "project", page: "q1-budget.md" },
  ],
  conflicts: 1,
};

describe("parseBrainPage valid page (FLD-4, CMP-4, BRV-1, CMP-10, CMP-5)", () => {
  it("parseBrainPage returns the exact page object when the page is valid", () => {
    expect(parseBrainPage(VALID, "person")).toEqual({ ok: true, page: EXPECTED_PAGE });
  });

  it("parseBrainPage accepts a page with no H1 and only the required frontmatter keys", () => {
    const lines = VALID_LINES.filter((_l, i) => i < 3 || i >= 10).filter((l) => l !== "# Jane Doe");
    const result = parseBrainPage(lines.join("\n"), "person");
    expect(result.ok && result.page.frontmatter).toEqual({ type: "person", title: "Jane Doe" });
  });

  it("parseBrainPage strips quotes from a frontmatter value when it is quoted", () => {
    const result = parseBrainPage(edit("title: Jane Doe", 'title: "Jane Doe"'), "person");
    expect(result.ok && result.page.frontmatter.title).toBe("Jane Doe");
  });

  it("parseBrainPage keeps each timeline row's exact line text when rows are returned (CMP-5)", () => {
    const result = parseBrainPage(VALID, "person");
    expect(result.ok && result.page.timeline.map((r) => r.line)).toEqual([ROW_1, ROW_2]);
  });

  it("parseBrainPage counts no conflict when a line holds only a near-miss marker (CMP-10)", () => {
    const text = edit(
      "- [conflict] Start date differs between two notes: 2026-01-05 and 2026-01-12.",
      "- [conflicts] Start date differs between two notes.",
    );
    const result = parseBrainPage(text, "person");
    expect(result.ok && result.page.conflicts).toBe(0);
  });

  it("parseBrainPage counts every conflict line when the marker is in summary and open threads (CMP-10)", () => {
    const text = edit("She prefers email to calls. (self-described)", "She prefers email. [conflict] two notes disagree.")
      .replace("- See [Acme](../company/acme.md) again", "- [conflict] See [Acme](../company/acme.md) again");
    const result = parseBrainPage(text, "person");
    expect(result.ok && result.page.conflicts).toBe(3);
  });

  it("parseBrainPage ignores a link when its target is not a page name under a type folder", () => {
    const text = edit(
      "She prefers email to calls. (self-described)",
      "See [x](../company/Acme.md), [y](../company/a--b.md), [z](company/acme.md), [w](../../wiki/company/acme.md), [v](../../person/bob.md).",
    );
    const result = parseBrainPage(text, "person");
    expect(result.ok && result.page.links).toEqual(EXPECTED_PAGE.links);
  });
});

describe("parseBrainPage line endings (WIN-4)", () => {
  it("parseBrainPage returns the same result when the page uses CRLF line endings", () => {
    expect(parseBrainPage(VALID.replace(/\n/g, "\r\n"), "person")).toEqual(parseBrainPage(VALID, "person"));
  });

  it("parseBrainPage parses the CRLF page as valid when it uses CRLF line endings", () => {
    expect(failure(parseBrainPage(VALID.replace(/\n/g, "\r\n"), "person"))).toEqual({ code: "ok" });
  });

  it("parseBrainPage names the same reason when an invalid page uses CRLF line endings", () => {
    const text = edit(ROW_2, "- 2026-11-30 Budget review moved to December.").replace(/\n/g, "\r\n");
    expect(failure(parseBrainPage(text, "person"))).toEqual({ code: "row_no_link", line: 30 });
  });

  it("parseBrainPage accepts a leading byte-order mark when the page starts with one", () => {
    expect(failure(parseBrainPage("\uFEFF" + VALID, "person"))).toEqual({ code: "ok" });
  });
});

describe("parseBrainPage size limit", () => {
  // Padding is 3-byte characters inside the summary, so a check counting characters, not bytes,
  // lets the over-limit page through.
  function padded(totalBytes: number): string {
    const base = new TextEncoder().encode(VALID).length;
    const pad = totalBytes - base - 1; // one byte for the added line break
    const text = VALID.replace(
      "She prefers email to calls. (self-described)\n",
      "She prefers email to calls. (self-described)\n" + "\u20ac".repeat(Math.floor(pad / 3)) + "a".repeat(pad % 3) + "\n",
    );
    if (new TextEncoder().encode(text).length !== totalBytes) throw new Error("padding arithmetic is wrong");
    return text;
  }

  it("parseBrainPage accepts a page when it is exactly 256 KiB", () => {
    expect(failure(parseBrainPage(padded(MAX_BRAIN_PAGE_BYTES), "person"))).toEqual({ code: "ok" });
  });

  it("parseBrainPage refuses a page when it is one byte over 256 KiB", () => {
    expect(failure(parseBrainPage(padded(MAX_BRAIN_PAGE_BYTES + 1), "person"))).toEqual({ code: "too_large" });
  });

  it("parseBrainPage counts a surrogate pair as 4 bytes when it measures the page", () => {
    const base = new TextEncoder().encode(VALID).length;
    const pairs = Math.ceil((MAX_BRAIN_PAGE_BYTES - base) / 4) + 1;
    const text = VALID.replace("(self-described)", "(self-described) " + "\u{1F600}".repeat(pairs));
    expect(failure(parseBrainPage(text, "person"))).toEqual({ code: "too_large" });
  });

  // Red-team round 1 B1: a page of brackets just under the limit froze the link scan for 32 s.
  // The budget is ~15x what the bug cost at 1/10 the size; if this fails, do not raise the budget
  // or shrink the page: make the scan linear.
  const BRACKET_RUNS: Array<[string, string]> = [
    ["a run of [", "["],
    ["a run of [x](", "[x]("],
  ];
  it.each(BRACKET_RUNS)(
    "parseBrainPage reads a page within 2 s when its summary is %s just under 256 KiB",
    (_name, unit) => {
      const base = new TextEncoder().encode(VALID).length;
      const run = unit.repeat(Math.floor((MAX_BRAIN_PAGE_BYTES - base - 1) / unit.length));
      const text = VALID.replace("(self-described)\n", "(self-described)\n" + run + "\n");
      const started = performance.now();
      const result = parseBrainPage(text, "person");
      const elapsed = performance.now() - started;
      expect({ ok: result.ok, fast: elapsed < 2000 }).toEqual({ ok: true, fast: true });
    },
    120_000,
  );

  it("utf8ByteLength equals the UTF-8 encoder's length when the text mixes 1- to 4-byte characters", () => {
    const text = "aé€\u{1F600}\uD800b";
    expect(utf8ByteLength(text)).toBe(new TextEncoder().encode(text).length);
  });

  it("parseBrainPage states the limit as 256 KiB", () => {
    expect(MAX_BRAIN_PAGE_BYTES).toBe(262144);
  });
});

describe("parseBrainPage frontmatter checks (FLD-4, CMP-4)", () => {
  it("parseBrainPage names no_frontmatter when the first line is not ---", () => {
    expect(failure(parseBrainPage(VALID_LINES.slice(1).join("\n"), "person"))).toEqual({ code: "no_frontmatter" });
  });

  it("parseBrainPage names frontmatter_not_closed when the closing --- is missing", () => {
    const text = VALID_LINES.filter((_l, i) => i !== 10).join("\n");
    expect(failure(parseBrainPage(text, "person"))).toEqual({ code: "frontmatter_not_closed" });
  });

  it("parseBrainPage names frontmatter_line when a frontmatter line is not key: value", () => {
    expect(failure(parseBrainPage(edit("status: active", "  - active"), "person"))).toEqual({
      code: "frontmatter_line",
      line: 8,
    });
  });

  it("parseBrainPage accepts a blank line inside the frontmatter", () => {
    expect(failure(parseBrainPage(edit("status: active", ""), "person"))).toEqual({ code: "ok" });
  });

  it("parseBrainPage names row_no_date when a row has two spaces before its date", () => {
    expect(failure(parseBrainPage(edit(ROW_2, ROW_2.replace("- ", "-  ")), "person"))).toEqual({
      code: "row_no_date",
      line: 30,
    });
  });

  it("parseBrainPage names frontmatter_line when a frontmatter line is a comment", () => {
    expect(failure(parseBrainPage(edit("status: active", "# active"), "person"))).toEqual({
      code: "frontmatter_line",
      line: 8,
    });
  });

  it("parseBrainPage names unknown_key when the frontmatter has a key outside FLD-4", () => {
    expect(failure(parseBrainPage(edit("status: active", "owner: me"), "person"))).toEqual({
      code: "unknown_key",
      line: 8,
    });
  });

  it("parseBrainPage names repeated_key when a frontmatter key appears twice", () => {
    expect(failure(parseBrainPage(edit("status: active", "title: Other"), "person"))).toEqual({
      code: "repeated_key",
      line: 8,
    });
  });

  it("parseBrainPage names type_missing when the frontmatter has no type", () => {
    expect(failure(parseBrainPage(edit("type: person", null), "person"))).toEqual({ code: "type_missing" });
  });

  it("parseBrainPage names type_missing when the type is empty", () => {
    expect(failure(parseBrainPage(edit("type: person", "type:"), "person"))).toEqual({ code: "type_missing" });
  });

  it("parseBrainPage names type_mismatch when the type is not its folder", () => {
    expect(failure(parseBrainPage(VALID, "company"))).toEqual({ code: "type_mismatch" });
  });

  it("parseBrainPage names type_mismatch when the type differs from its folder only by case", () => {
    expect(failure(parseBrainPage(edit("type: person", "type: Person"), "person"))).toEqual({ code: "type_mismatch" });
  });

  it("parseBrainPage names title_missing when the frontmatter has no title", () => {
    expect(failure(parseBrainPage(edit("title: Jane Doe", null), "person"))).toEqual({ code: "title_missing" });
  });

  it("parseBrainPage names title_missing when the title is only quotes", () => {
    expect(failure(parseBrainPage(edit("title: Jane Doe", 'title: ""'), "person"))).toEqual({ code: "title_missing" });
  });

  it("parseBrainPage names bad_date when updated is not a calendar date", () => {
    expect(failure(parseBrainPage(edit("updated: 2026-11-30", "updated: 2026-02-30"), "person"))).toEqual({
      code: "bad_date",
      line: 9,
    });
  });

  it("parseBrainPage names bad_date when last_evidence is not in YYYY-MM-DD form", () => {
    expect(failure(parseBrainPage(edit("last_evidence: 2026-11-30", "last_evidence: 30/11/2026"), "person"))).toEqual({
      code: "bad_date",
      line: 10,
    });
  });
});

describe("parseBrainPage section checks (FLD-4, CMP-4)", () => {
  it("parseBrainPage names summary_missing when no text comes before State", () => {
    const text = edit("Jane Doe runs finance at [Acme](../company/acme.md). (observed)", null);
    expect(failure(parseBrainPage(text.replace("She prefers email to calls. (self-described)\n", ""), "person"))).toEqual({
      code: "summary_missing",
    });
  });

  it("parseBrainPage names state_missing when the State heading is absent", () => {
    expect(failure(parseBrainPage(edit("## State", null), "person"))).toEqual({ code: "state_missing" });
  });

  it("parseBrainPage names open_threads_missing when the Open threads heading is absent", () => {
    expect(failure(parseBrainPage(edit("## Open threads", null), "person"))).toEqual({ code: "open_threads_missing" });
  });

  it("parseBrainPage names timeline_marker_missing when the timeline marker is absent", () => {
    expect(failure(parseBrainPage(edit("## Timeline", null), "person"))).toEqual({ code: "timeline_marker_missing" });
  });

  it("parseBrainPage names unexpected_heading when the sections are out of order", () => {
    const text = VALID.replace("## State", "## TMP").replace("## Open threads", "## State").replace("## TMP", "## Open threads");
    expect(failure(parseBrainPage(text, "person"))).toEqual({ code: "unexpected_heading", line: 17 });
  });

  it("parseBrainPage names unexpected_heading when a section heading repeats", () => {
    expect(failure(parseBrainPage(edit("- Owns the Q1 budget (observed)", "## State"), "person"))).toEqual({
      code: "unexpected_heading",
      line: 19,
    });
  });

  it("parseBrainPage names unexpected_heading when another level-2 heading appears", () => {
    expect(failure(parseBrainPage(edit("- Owns the Q1 budget (observed)", "## Notes"), "person"))).toEqual({
      code: "unexpected_heading",
      line: 19,
    });
  });

  it("parseBrainPage names unexpected_heading when a heading is indented or misspaced", () => {
    expect(failure(parseBrainPage(edit("- Owns the Q1 budget (observed)", "  ## Open  threads"), "person"))).toEqual({
      code: "unexpected_heading",
      line: 19,
    });
  });

  it("parseBrainPage names unexpected_heading when a line underlines the one above it", () => {
    expect(failure(parseBrainPage(edit("She prefers email to calls. (self-described)", "---"), "person"))).toEqual({
      code: "unexpected_heading",
      line: 15,
    });
  });

  it("parseBrainPage allows a level-3 heading inside a section", () => {
    expect(failure(parseBrainPage(edit("- Owns the Q1 budget (observed)", "### Money"), "person"))).toEqual({ code: "ok" });
  });
});

// BT-2/T-0065: a --- or === line is a heading underline only directly under a paragraph line
// (CommonMark). After a heading or a bullet item it is a divider (---) or plain text (===).
describe("parseBrainPage dividers (FLD-4, CMP-4)", () => {
  const OWNS = "- Owns the Q1 budget (observed)";
  const CONFLICT = "- [conflict] Start date differs between two notes: 2026-01-05 and 2026-01-12.";
  const SUMMARY_1 = "Jane Doe runs finance at [Acme](../company/acme.md). (observed)";

  /** The valid page with `added` inserted straight after the one line equal to `anchor`. */
  function insertAfter(anchor: string, ...added: string[]): string {
    const hits = VALID_LINES.filter((line) => line === anchor).length;
    if (hits !== 1) throw new Error(`fixture anchor ${JSON.stringify(anchor)} matched ${hits} times`);
    const lines = VALID_LINES.flatMap((line) => (line === anchor ? [line, ...added] : [line]));
    return lines.join("\n") + "\n";
  }

  it("parseBrainPage keeps a divider in State when it follows the State heading", () => {
    expect(parseBrainPage(insertAfter("## State", "---"), "person")).toEqual({
      ok: true,
      page: { ...EXPECTED_PAGE, state: "---\n\n" + EXPECTED_PAGE.state },
    });
  });

  it("parseBrainPage keeps a divider in State when it follows a level-3 heading", () => {
    expect(parseBrainPage(insertAfter(CONFLICT, "### Money", "---"), "person")).toEqual({
      ok: true,
      page: { ...EXPECTED_PAGE, state: EXPECTED_PAGE.state + "\n### Money\n---" },
    });
  });

  it("parseBrainPage keeps a divider in State when it follows a - list item", () => {
    expect(parseBrainPage(insertAfter(OWNS, "---"), "person")).toEqual({
      ok: true,
      page: { ...EXPECTED_PAGE, state: `${OWNS}\n---\n${CONFLICT}` },
    });
  });

  it.each(["* Has a deputy", "+ Has a deputy"])(
    "parseBrainPage keeps a divider in State when it follows the list item %s",
    (item) => {
      expect(parseBrainPage(insertAfter(OWNS, item, "---"), "person")).toEqual({
        ok: true,
        page: { ...EXPECTED_PAGE, state: `${OWNS}\n${item}\n---\n${CONFLICT}` },
      });
    },
  );

  it("parseBrainPage keeps a divider in State when it follows a blank line", () => {
    expect(parseBrainPage(insertAfter(CONFLICT, "", "---"), "person")).toEqual({
      ok: true,
      page: { ...EXPECTED_PAGE, state: EXPECTED_PAGE.state + "\n\n---" },
    });
  });

  it("parseBrainPage keeps a === line in State when it follows a list item", () => {
    expect(parseBrainPage(insertAfter(OWNS, "==="), "person")).toEqual({
      ok: true,
      page: { ...EXPECTED_PAGE, state: `${OWNS}\n===\n${CONFLICT}` },
    });
  });

  it("parseBrainPage names unexpected_heading when a === line is under a summary paragraph line", () => {
    expect(failure(parseBrainPage(insertAfter("She prefers email to calls. (self-described)", "==="), "person"))).toEqual({
      code: "unexpected_heading",
      line: 16,
    });
  });

  it("parseBrainPage names unexpected_heading when a --- line is under a paragraph line in State", () => {
    expect(failure(parseBrainPage(insertAfter(CONFLICT, "", "Some plain text.", "---"), "person"))).toEqual({
      code: "unexpected_heading",
      line: 23,
    });
  });

  it.each(["#tag", "-item"])(
    "parseBrainPage names unexpected_heading when a --- line is under the paragraph line %s",
    (paragraph) => {
      expect(failure(parseBrainPage(insertAfter(CONFLICT, "", paragraph, "---"), "person"))).toEqual({
        code: "unexpected_heading",
        line: 23,
      });
    },
  );

  // Indented 4 spaces under a paragraph line, these continue the paragraph, so --- makes a heading.
  it.each(["    - item", "    # item"])(
    "parseBrainPage names unexpected_heading when a --- line is under %s continuing a paragraph",
    (indented) => {
      expect(
        failure(parseBrainPage(insertAfter(CONFLICT, "", "Some plain text.", indented, "---"), "person")),
      ).toEqual({ code: "unexpected_heading", line: 24 });
    },
  );

  // Indented to the item's text, an underline turns the item's text into a heading inside the item
  // (red-team round 1, Should 1); "- - -" and "* * *" are dividers, not items (Nit 1).
  it.each<[string, string]>([
    ["- x", "  ---"],
    ["* x", "   ==="],
    ["- - -", "---"],
    ["* * *", "---"],
  ])("parseBrainPage names unexpected_heading when %s is followed by %s", (above, underline) => {
    expect(failure(parseBrainPage(insertAfter(CONFLICT, "", above, underline), "person"))).toEqual({
      code: "unexpected_heading",
      line: 23,
    });
  });

  it("parseBrainPage names timeline_line_unrecognised when a divider follows a timeline row", () => {
    expect(failure(parseBrainPage(insertAfter(ROW_1, "---"), "person"))).toEqual({
      code: "timeline_line_unrecognised",
      line: 30,
    });
  });

  it.each(["---", "***", "___", "- - -", " * * *", "-\t-\t-"])(
    "parseBrainPage skips the divider %s when it reads the first summary line",
    (divider) => {
      expect(parseBrainPage(insertAfter("# Jane Doe", divider), "person")).toEqual({
        ok: true,
        page: { ...EXPECTED_PAGE, summary: divider + "\n\n" + EXPECTED_PAGE.summary, firstSummaryLine: SUMMARY_1 },
      });
    },
  );

  it("parseBrainPage names summary_missing when the summary holds only dividers and blank lines", () => {
    const text = edit(SUMMARY_1, "***").replace("She prefers email to calls. (self-described)\n", "___\n\n---\n");
    expect(failure(parseBrainPage(text, "person"))).toEqual({ code: "summary_missing" });
  });

  // Same budget and remedy as the bracket runs above: if this fails, make the pattern linear.
  const LONG = MAX_BRAIN_PAGE_BYTES - utf8ByteLength(VALID) - 16;
  const LONG_LINES: Array<[string, string[], string]> = [
    ["a summary line of '- ' then x", ["", "- ".repeat(LONG / 2) + "x"], "ok"],
    ["a line of - then tabs above a ---", ["", "-" + "\t".repeat(LONG), "---"], "unexpected_heading"],
  ];
  it.each(LONG_LINES)(
    "parseBrainPage reads a page within 2 s when it holds %s just under 256 KiB",
    (_name, added, code) => {
      const text = insertAfter("She prefers email to calls. (self-described)", ...added);
      const started = performance.now();
      const result = parseBrainPage(text, "person");
      const elapsed = performance.now() - started;
      expect({ code: failure(result).code, fast: elapsed < 2000 }).toEqual({ code, fast: true });
    },
    120_000,
  );

  it.each(["---x Jane runs finance.", "--", "**"])(
    "parseBrainPage reads %s as the first summary line when it is not a divider",
    (first) => {
      const result = parseBrainPage(edit(SUMMARY_1, first), "person");
      expect(result.ok && result.page.firstSummaryLine).toBe(first);
    },
  );
});

describe("parseBrainPage timeline checks (FLD-4, CMP-4)", () => {
  it("parseBrainPage names timeline_empty when the marker has no rows", () => {
    const text = edit(ROW_1, null).replace(ROW_2 + "\n", "");
    expect(failure(parseBrainPage(text, "person"))).toEqual({ code: "timeline_empty" });
  });

  it("parseBrainPage names timeline_line_unrecognised when a line after the marker is not a row", () => {
    expect(failure(parseBrainPage(edit(ROW_2, "Budget review moved to December."), "person"))).toEqual({
      code: "timeline_line_unrecognised",
      line: 30,
    });
  });

  it("parseBrainPage names timeline_line_unrecognised when a heading follows the marker", () => {
    expect(failure(parseBrainPage(edit(ROW_2, "## Timeline"), "person"))).toEqual({
      code: "timeline_line_unrecognised",
      line: 30,
    });
  });

  it("parseBrainPage names row_no_date when a row has no date", () => {
    expect(failure(parseBrainPage(edit(ROW_2, ROW_2.replace("2026-11-30 ", "")), "person"))).toEqual({
      code: "row_no_date",
      line: 30,
    });
  });

  it("parseBrainPage names row_bad_date when a row's date is not on the calendar", () => {
    expect(failure(parseBrainPage(edit(ROW_2, ROW_2.replace("2026-11-30", "2026-13-01")), "person"))).toEqual({
      code: "row_bad_date",
      line: 30,
    });
  });

  it("parseBrainPage names row_no_link when a row has no source link", () => {
    expect(failure(parseBrainPage(edit(ROW_2, "- 2026-11-30 Budget review moved to December."), "person"))).toEqual({
      code: "row_no_link",
      line: 30,
    });
  });

  it("parseBrainPage names row_no_summary when a row has no summary", () => {
    const text = edit(ROW_2, ROW_2.replace(" Budget review moved to December.", "  "));
    expect(failure(parseBrainPage(text, "person"))).toEqual({ code: "row_no_summary", line: 30 });
  });

  const GOOD_TARGET = "../../sources/notion/20261130T090000Z-0a0b0c0d/2f1c03fd-217f-8000-a1b2-c3d4e5f60719.md";
  const NOT_UNDER_SOURCES: Array<[string, string]> = [
    ["absolute", "/sources/notion/20261130T090000Z-0a0b0c0d/a.md"],
    ["one level up only", "../sources/notion/20261130T090000Z-0a0b0c0d/a.md"],
    ["dot-dot after sources", "../../sources/notion/../20261130T090000Z-0a0b0c0d/a.md"],
    ["dot segment", "../../sources/./notion/20261130T090000Z-0a0b0c0d/a.md"],
    ["backslash", "..\\..\\sources\\notion\\20261130T090000Z-0a0b0c0d\\a.md"],
    ["web link", "https://example.com/sources/notion/20261130T090000Z-0a0b0c0d/a.md"],
    ["drive letter", "C:/zaki/sources/notion/20261130T090000Z-0a0b0c0d/a.md"],
    ["wiki page", "../../wiki/person/jane-doe.md"],
    ["bad run id", "../../sources/notion/2026-11-30/a.md"],
    ["bad source id", "../../sources/Notion/20261130T090000Z-0a0b0c0d/a.md"],
    ["not markdown", "../../sources/notion/20261130T090000Z-0a0b0c0d/a.txt"],
    ["reserved name", "../../sources/notion/20261130T090000Z-0a0b0c0d/CON.md"],
    ["too deep", "../../sources/notion/20261130T090000Z-0a0b0c0d/a.md/b.md"],
    ["too shallow", "../../sources/notion/a.md"],
    ["percent-encoded dot-dot", "../../sources/notion/%2e%2e/a.md"],
  ];

  it("parseBrainPage covers every link shape in the not-under-sources table", () => {
    expect(NOT_UNDER_SOURCES).toHaveLength(15);
  });

  it.each(NOT_UNDER_SOURCES)("parseBrainPage names row_link_not_source when the link is %s", (_name, target) => {
    expect(failure(parseBrainPage(edit(ROW_2, ROW_2.replace(GOOD_TARGET, target)), "person"))).toEqual({
      code: "row_link_not_source",
      line: 30,
    });
  });
});

// BT-5c/T-0149 (UI-22): a claim line's date and provenance suffix become a chip; a malformed one shows as written.
describe("claimParts reads a claim line's suffix (UI-22)", () => {
  it.each([
    ["Wants the term sheet signed by 2026-12-15, asked 2026-11-30 (observed)", [{ text: "Wants the term sheet signed by 2026-12-15", kind: "observed", date: "2026-11-30" }]],
    ["Likely to lead the round, 2026-12-03 (inferred)", [{ text: "Likely to lead the round", kind: "inferred", date: "2026-12-03" }]],
    ["Managing Partner, corrected 2026-12-01 (his correction)", [{ text: "Managing Partner", kind: "his correction", date: "2026-12-01" }]],
    ["Based in Cairo, said 2026-11-30 (self-described)", [{ text: "Based in Cairo", kind: "self-described", date: "2026-11-30" }]],
    ["Joined the board, 2026-10-21", [{ text: "Joined the board", kind: null, date: "2026-10-21" }]],
    ["Jane runs finance at Acme (observed)", [{ text: "Jane runs finance at Acme", kind: "observed", date: null }]],
    ["Plain words with no suffix", [{ text: "Plain words with no suffix", kind: null, date: null }]],
    [
      "[conflict] Based in Cairo, said 2026-11-30 (self-described); office in Dubai, from 2026-11-30 (observed)",
      [
        { text: "[conflict] Based in Cairo", kind: "self-described", date: "2026-11-30" },
        { text: "office in Dubai", kind: "observed", date: "2026-11-30" },
      ],
    ],
    ["Rent; deposit paid, 2026-11-02 (observed)", [{ text: "Rent; deposit paid", kind: "observed", date: "2026-11-02" }]],
  ] as const)("claimParts for %s", (line, parts) => {
    expect(claimParts(line)).toEqual(parts);
  });

  it.each([
    "Signed the lease, 2026-13-45 (observed)",
    "Signed the lease, 2026-02-30",
    "Signed the lease, 2026-11-30 (guessed)",
    "Signed the lease, 2026-11-30 (observed",
    "Signed the lease (Observed)",
    "[conflict] Based in Cairo, said 2026-13-45 (self-described); office in Dubai, from 2026-11-30 (observed)",
    "[conflict] Based in Cairo (guessed); office in Dubai, from 2026-11-30 (observed)",
  ])("claimParts shows the malformed line %s unchanged with no kind and no date", (line) => {
    expect(claimParts(line)).toEqual([{ text: line, kind: null, date: null }]);
  });
});
