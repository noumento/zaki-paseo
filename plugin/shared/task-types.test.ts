// TTY-1 (BT-5g/T-0203): the plugin makes a task type's slug from its name, and a page reads back whole or is refused.
import { describe, expect, it } from "vitest";
import {
  emptySections,
  isTaskTypeSlug,
  makeTaskTypeSlug,
  MAX_TASK_TYPE_FILE_BYTES,
  parseTaskTypeFile,
  RESERVED_TASK_TYPE_SLUGS,
  serializeTaskTypePage,
  TASK_TYPE_SECTIONS,
  type TaskTypePage,
  utf8Length,
} from "./task-types";

describe("TTY-1: a task type's name becomes its slug", () => {
  it.each([
    ["accents", "Café réunion à Zürich", "cafe-reunion-a-zurich"],
    ["spaces", "  Weekly   LP update  ", "weekly-lp-update"],
    ["a parent folder", "../x", "x"],
    ["CLAUDE", "CLAUDE", "claude-2"],
    [".claude", ".claude", "claude-2"],
    ["AGENTS", "Agents", "agents-2"],
    ["a Windows device name", "CON", "con-2"],
    ["a separator", "a/b\\c", "a-b-c"],
    ["digits", "Q3 board pack 2027", "q3-board-pack-2027"],
  ])("makeTaskTypeSlug turns a name with %s into its slug", (_, name, slug) => {
    expect(makeTaskTypeSlug(name, [])).toBe(slug);
  });

  it.each([[""], ["   "], ["\t\n"]])("makeTaskTypeSlug refuses %j, an empty name", (name) => {
    expect(makeTaskTypeSlug(name, [])).toBeNull();
  });

  // Orchestrator ruling on red-team rt1 SHOULD-4: a name with no usable letter or digit gets the base task-type.
  it.each([["Συνάντηση"], ["日本語"], ["!!!"], ["../"]])("makeTaskTypeSlug gives %j, a name with no usable letter or digit, the slug task-type", (name) => {
    expect(makeTaskTypeSlug(name, [])).toBe("task-type");
  });

  it("a second name with no usable letter or digit gets task-type-2, and a third task-type-3", () => {
    expect([makeTaskTypeSlug("日本語", ["task-type"]), makeTaskTypeSlug("Συνάντηση", ["task-type", "Task-Type-2"])]).toEqual(["task-type-2", "task-type-3"]);
  });

  it("makeTaskTypeSlug cuts a name over 60 characters at 60, never leaving a hyphen at the end", () => {
    const name = "a".repeat(59) + " b" + "c".repeat(20);
    expect(makeTaskTypeSlug(name, [])).toBe("a".repeat(59));
    expect(makeTaskTypeSlug("x".repeat(80), [])).toBe("x".repeat(60));
  });

  it("makeTaskTypeSlug gives a second name with the same slug -2, a third -3, and compares without letter case", () => {
    expect([
      makeTaskTypeSlug("Board pack", ["board-pack"]),
      makeTaskTypeSlug("Board pack", ["Board-Pack"]),
      makeTaskTypeSlug("Board pack", ["board-pack", "board-pack-2"]),
      makeTaskTypeSlug("Board pack", ["other"]),
    ]).toEqual(["board-pack-2", "board-pack-2", "board-pack-3", "board-pack"]);
  });

  it("makeTaskTypeSlug keeps a clashing 60-character slug within 60 with its suffix", () => {
    const slug = makeTaskTypeSlug("y".repeat(70), ["y".repeat(60)]);
    expect([slug, slug?.length]).toEqual(["y".repeat(58) + "-2", 60]);
  });

  it("every slug makeTaskTypeSlug answers passes isTaskTypeSlug", () => {
    const names = ["CLAUDE", "Café", "../x", "a".repeat(90), "LPT1", "x y z"];
    expect(names.map((name) => isTaskTypeSlug(makeTaskTypeSlug(name, [])))).toEqual(names.map(() => true));
  });

  it.each([["a/b"], ["a\\b"], [".."], ["../x"], ["x.md"], ["A"], ["claude"], ["agents"], ["nul"], ["com1"], ["-a"], ["a-"], ["a--b"], [""], ["a".repeat(61)], [7], [null]])(
    "isTaskTypeSlug refuses %j",
    (value) => {
      expect(isTaskTypeSlug(value)).toBe(false);
    },
  );

  it.each([["a"], ["board-pack"], ["claude-2"], ["q3"], ["a".repeat(60)]])("isTaskTypeSlug accepts %j", (value) => {
    expect(isTaskTypeSlug(value)).toBe(true);
  });

  it("the reserved slugs are the two instruction names and the Windows device names", () => {
    expect([...RESERVED_TASK_TYPE_SLUGS].sort()).toEqual(
      ["claude", "agents", "con", "prn", "aux", "nul", ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => [`com${n}`, `lpt${n}`])].sort(),
    );
  });
});

/**
 * A valid page whose text is exactly MAX_TASK_TYPE_FILE_BYTES bytes: sections filled with "x" in order, at most
 * 8,000 each, the last one sized to the remainder. A filled section adds its length plus 2 (the blank line and
 * the line break) to the empty page.
 */
function pageAtCap(): TaskTypePage {
  const base: TaskTypePage = { ...FULL, sections: emptySections() };
  let remaining = MAX_TASK_TYPE_FILE_BYTES - utf8Length(serializeTaskTypePage(base));
  const sections = emptySections();
  for (const heading of TASK_TYPE_SECTIONS) {
    if (remaining < 3) break;
    const length = Math.min(8000, remaining - 2);
    sections[heading] = "x".repeat(length);
    remaining -= length + 2;
  }
  if (remaining !== 0) throw new Error(`pageAtCap: ${remaining} bytes left over`);
  return { ...base, sections };
}

const FULL: TaskTypePage = {
  name: "Board pack",
  slug: "board-pack",
  partOf: "reporting",
  status: "active",
  trust: "suggest",
  episodes: ["e-0123456789ab", "e-00000000000b"],
  updated: "2026-12-13T10:00:00.000Z",
  sections: {
    "When it starts": "A board date is set. [e-0123456789ab]",
    "When it is due": "",
    "What goes in": "- the KPIs\n- the cash plan\n\n### Notes\nquoted `code`",
    "Usual steps": "1. Gather\n2. Draft",
    "Judgement calls": "",
    "His usual corrections": "Shorter. [e-00000000000b]",
    "What good looks like": "Two pages.",
    "The deliverable": "A PDF.",
    Examples: "e-0123456789ab",
    "Expected and actual": "",
  },
};

const EXPECTED_TEXT =
  "---\n" +
  'name: "Board pack"\n' +
  'slug: "board-pack"\n' +
  'part_of: "reporting"\n' +
  'status: "active"\n' +
  'trust: "suggest"\n' +
  'episodes: ["e-0123456789ab","e-00000000000b"]\n' +
  'updated: "2026-12-13T10:00:00.000Z"\n' +
  "---\n\n" +
  "## When it starts\n\nA board date is set. [e-0123456789ab]\n\n" +
  "## When it is due\n\n" +
  "## What goes in\n\n- the KPIs\n- the cash plan\n\n### Notes\nquoted `code`\n\n" +
  "## Usual steps\n\n1. Gather\n2. Draft\n\n" +
  "## Judgement calls\n\n" +
  "## His usual corrections\n\nShorter. [e-00000000000b]\n\n" +
  "## What good looks like\n\nTwo pages.\n\n" +
  "## The deliverable\n\nA PDF.\n\n" +
  "## Examples\n\ne-0123456789ab\n\n" +
  "## Expected and actual\n";

describe("TTY-1: a task type page's text", () => {
  it("TASK_TYPE_SECTIONS holds TTY-1's ten sections in order", () => {
    expect(TASK_TYPE_SECTIONS).toEqual([
      "When it starts",
      "When it is due",
      "What goes in",
      "Usual steps",
      "Judgement calls",
      "His usual corrections",
      "What good looks like",
      "The deliverable",
      "Examples",
      "Expected and actual",
    ]);
  });

  it("serializeTaskTypePage writes the frontmatter keys in order as JSON values, then the ten sections", () => {
    expect(serializeTaskTypePage(FULL)).toBe(EXPECTED_TEXT);
  });

  it("parseTaskTypeFile reads every field and every section back exactly", () => {
    expect(parseTaskTypeFile(EXPECTED_TEXT)).toEqual({ ok: true, page: FULL });
  });

  it("a page with every section empty and no parent round-trips", () => {
    const page: TaskTypePage = { ...FULL, partOf: null, status: "off", trust: "check-ins", episodes: [], sections: emptySections() };
    expect(parseTaskTypeFile(serializeTaskTypePage(page))).toEqual({ ok: true, page });
  });

  it("parseTaskTypeFile tolerates CRLF line endings", () => {
    expect(parseTaskTypeFile(EXPECTED_TEXT.replace(/\n/g, "\r\n"))).toEqual({ ok: true, page: FULL });
  });

  it.each([
    ["no frontmatter", EXPECTED_TEXT.slice(4), "no_frontmatter"],
    ["an unclosed frontmatter", EXPECTED_TEXT.replace("\n---\n\n## When", "\n\n## When"), "frontmatter_not_closed"],
    ["an unknown key", EXPECTED_TEXT.replace('trust: "suggest"\n', 'trust: "suggest"\nowner: "x"\n'), "unknown_key"],
    ["a repeated key", EXPECTED_TEXT.replace('trust: "suggest"\n', 'trust: "suggest"\ntrust: "suggest"\n'), "repeated_key"],
    ["a missing key", EXPECTED_TEXT.replace('trust: "suggest"\n', ""), "missing_key"],
    ["a value that is not JSON", EXPECTED_TEXT.replace('trust: "suggest"', "trust: suggest"), "bad_value"],
    ["an unknown status", EXPECTED_TEXT.replace('status: "active"', 'status: "paused"'), "invalid"],
    ["a slug with a separator", EXPECTED_TEXT.replace('slug: "board-pack"', 'slug: "../board-pack"'), "invalid"],
    ["a parent that is itself", EXPECTED_TEXT.replace('part_of: "reporting"', 'part_of: "board-pack"'), "invalid"],
    ["a missing section", EXPECTED_TEXT.replace("## Judgement calls\n\n", ""), "bad_body"],
    ["two sections swapped", EXPECTED_TEXT.replace("## When it is due\n\n## What goes in", "## What goes in\n\n## When it is due"), "bad_body"],
    ["an extra section", EXPECTED_TEXT + "\n## Extra\n", "bad_body"],
    ["no blank line after the frontmatter", EXPECTED_TEXT.replace("---\n\n## When it starts", "---\n## When it starts"), "bad_body"],
    ["JSON spaced unlike the plugin writes it", EXPECTED_TEXT.replace('["e-0123456789ab","e-00000000000b"]', '["e-0123456789ab", "e-00000000000b"]'), "not_canonical"],
  ])("parseTaskTypeFile refuses a page with %s", (_, text, code) => {
    expect(parseTaskTypeFile(text)).toEqual({ ok: false, code });
  });

  it.each([
    ["a heading line", "first\n## Usual steps\nsecond"],
    ["a bare heading mark", "first\n##\nsecond"],
    ["a leading line break", "\nfirst"],
    ["a trailing line break", "first\n"],
    ["a carriage return", "first\rsecond"],
  ])("serializeTaskTypePage refuses a section holding %s", (_, text) => {
    expect(() => serializeTaskTypePage({ ...FULL, sections: { ...FULL.sections, "Usual steps": text } })).toThrow();
  });

  it.each([
    ["an empty name", { name: "" }],
    ["a name with a line break", { name: "a\nb" }],
    ["a name over 80 characters", { name: "n".repeat(81) }],
    ["a repeated episode", { episodes: ["e-0123456789ab", "e-0123456789ab"] }],
    ["an episode id of another shape", { episodes: ["../e"] }],
    ["a reserved slug", { slug: "claude" }],
  ])("serializeTaskTypePage refuses a page with %s", (_, change) => {
    expect(() => serializeTaskTypePage({ ...FULL, ...change } as TaskTypePage)).toThrow();
  });

  it("a page of exactly the cap's bytes is written and read back, and one byte more is refused both ways", () => {
    const atCap = pageAtCap();
    const text = serializeTaskTypePage(atCap);
    const over: TaskTypePage = { ...atCap, sections: { ...atCap.sections, Examples: atCap.sections.Examples + "x" } };
    const overText = text.replace("## Examples\n\n", "## Examples\n\nx");
    expect([utf8Length(text), parseTaskTypeFile(text), utf8Length(overText), parseTaskTypeFile(overText)]).toEqual([
      MAX_TASK_TYPE_FILE_BYTES,
      { ok: true, page: atCap },
      MAX_TASK_TYPE_FILE_BYTES + 1,
      { ok: false, code: "too_large" },
    ]);
    expect(() => serializeTaskTypePage(over)).toThrow();
  });

  it("utf8Length counts bytes as UTF-8 does", () => {
    expect([utf8Length("a"), utf8Length("é"), utf8Length("€"), utf8Length("😀")]).toEqual([1, 2, 3, 4]);
  });
});

// TRU-1, TTY-1 (BT-5i/T-0253): trust_set, the time he last set the trust level, is a frontmatter line right after
// trust. A page he never set (every page written before T-0253) has no such line and still reads back whole.
const SET_AT = "2026-12-14T11:00:00.000Z";
const TEXT_WITH_TRUST_SET = EXPECTED_TEXT.replace('trust: "suggest"\n', `trust: "finished-work"\ntrust_set: "${SET_AT}"\n`);

describe("TRU-1, TTY-1: the trust_set line", () => {
  it("parseTaskTypeFile reads a page written before trust_set existed, with no trustSet", () => {
    const parsed = parseTaskTypeFile(EXPECTED_TEXT);
    expect([parsed.ok, parsed.ok && "trustSet" in parsed.page, parsed.ok && parsed.page.trust]).toEqual([true, false, "suggest"]);
  });

  it("serializeTaskTypePage writes trust_set right after trust when the page has one", () => {
    expect(serializeTaskTypePage({ ...FULL, trust: "finished-work", trustSet: SET_AT })).toBe(TEXT_WITH_TRUST_SET);
  });

  it("parseTaskTypeFile reads trust_set back exactly", () => {
    expect(parseTaskTypeFile(TEXT_WITH_TRUST_SET)).toEqual({ ok: true, page: { ...FULL, trust: "finished-work", trustSet: SET_AT } });
  });

  it.each([
    ["a null trust_set", TEXT_WITH_TRUST_SET.replace(`trust_set: "${SET_AT}"`, "trust_set: null"), "invalid"],
    ["a trust_set that is not a time", TEXT_WITH_TRUST_SET.replace(`trust_set: "${SET_AT}"`, 'trust_set: "yesterday"'), "invalid"],
    ["a repeated trust_set", TEXT_WITH_TRUST_SET.replace(`trust_set: "${SET_AT}"\n`, `trust_set: "${SET_AT}"\ntrust_set: "${SET_AT}"\n`), "repeated_key"],
    ["trust_set after episodes", EXPECTED_TEXT.replace('trust: "suggest"\n', 'trust: "finished-work"\n').replace("\nupdated:", `\ntrust_set: "${SET_AT}"\nupdated:`), "not_canonical"],
  ])("parseTaskTypeFile refuses a page with %s", (_, text, code) => {
    expect(parseTaskTypeFile(text)).toEqual({ ok: false, code });
  });
});
