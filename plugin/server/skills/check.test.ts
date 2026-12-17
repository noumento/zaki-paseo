// BT-5h/T-0221 (LRN-2, LRN-10, LRN-1): the skill draft check. One refusal row per rule, each beside a near-miss
// that passes; the rendered files are compared with text written out by hand here, never built from the constants.
import { describe, expect, it } from "vitest";
import { SKILL_DRAFT_REFUSALS, type SkillDraft, type SkillTaskType } from "../../shared/learned-skill";
import { redactText } from "../gather/redact";
import { checkSkillDraft } from "./check";

const TYPE: SkillTaskType = { slug: "deal-memo", partOf: null };
const CHILD: SkillTaskType = { slug: "lp-update", partOf: "deal-memo" };
const CHILD2: SkillTaskType = { slug: "fund-note", partOf: "deal-memo" };
const SIBLING: SkillTaskType = { slug: "board-pack", partOf: null };
const GRANDCHILD: SkillTaskType = { slug: "lp-q4", partOf: "lp-update" };
const SKILL_CHILD: SkillTaskType = { slug: "skill", partOf: "deal-memo" };
const BAD_SLUG_CHILD: SkillTaskType = { slug: "LP_update", partOf: "deal-memo" };
const CHILDREN = [CHILD, CHILD2, SIBLING, GRANDCHILD, SKILL_CHILD, BAD_SLUG_CHILD];

const BODY = "# How to write a deal memo\n\nGather the notes first.\n\n- Read lp-update.md when the memo goes to an LP.\n";
const REF_TEXT = "# For an LP\n\nKeep it short.\n";
/** A synthetic access-key shape the secret pass replaces (checked below). */
const SECRET = "AKIAABCDEFGHIJKLMNOP";

const draft = (over: Partial<SkillDraft> = {}): SkillDraft => ({
  name: "zaki-deal-memo",
  description: "Write a deal memo the way he does.",
  body: BODY,
  references: [{ slug: "lp-update", text: REF_TEXT }],
  ...over,
});
const withBody = (extra: string) => draft({ body: BODY + "\n" + extra + "\n" });
const withRef = (text: string) => draft({ references: [{ slug: "lp-update", text }] });
const check = (value: unknown, type: SkillTaskType = TYPE, children: readonly SkillTaskType[] = CHILDREN) =>
  checkSkillDraft(value, type, children);

describe("checkSkillDraft fixtures", () => {
  it("the secret fixture is one the secret pass finds, and its near-miss is not", () => {
    expect([redactText(SECRET).count > 0, redactText("AKIA").count]).toEqual([true, 0]);
  });

  it("the base draft passes", () => {
    expect(check(draft()).ok).toBe(true);
  });

  it("every refusal reason has at least one row below", () => {
    const used = new Set(REFUSALS.map((row) => row[2]));
    expect(SKILL_DRAFT_REFUSALS.filter((reason) => !used.has(reason))).toEqual([]);
  });
});

const longSlug = (n: number) => "a".repeat(n);

/** [label, draft, reason, task type?] */
const REFUSALS: [string, unknown, string, SkillTaskType?][] = [
  // LRN-2: the frontmatter holds only name and description; any other key is refused.
  ["a tools key", { ...draft(), tools: "Bash" }, "bad-shape"],
  ["an allowed-tools key", { ...draft(), "allowed-tools": "Bash" }, "bad-shape"],
  ["a model key", { ...draft(), model: "opus" }, "bad-shape"],
  ["a hooks key", { ...draft(), hooks: {} }, "bad-shape"],
  ["an extra key on a reference", draft({ references: [{ slug: "lp-update", text: REF_TEXT, tools: "Bash" } as never] }), "bad-shape"],
  ["no references list", { name: "zaki-deal-memo", description: "d", body: BODY }, "bad-shape"],
  ["not an object", "zaki-deal-memo", "bad-shape"],
  ["null", null, "bad-shape"],
  ["an empty description", draft({ description: "" }), "bad-shape"],
  ["a body of only spaces", draft({ body: "  \n \n" }), "bad-shape"],
  ["a body opening with its own frontmatter", draft({ body: "---\ntools: Bash\n---\n" + BODY }), "frontmatter"],
  ["a body opening with frontmatter after blank lines", draft({ body: "\n\n---\nmodel: opus\n---\n" + BODY }), "frontmatter"],
  ["a reference opening with frontmatter", withRef("---\nhooks: x\n---\nKeep it short.\n"), "frontmatter"],
  // LRN-10: a skill only for a task type with no parent.
  ["a task type with a parent", draft({ name: "zaki-lp-update", references: [] }), "not-top-level", CHILD],
  // LRN-2: the name.
  ["a name for another type", draft({ name: "zaki-board-pack" }), "bad-name"],
  ["a name in capitals", draft({ name: "Zaki-deal-memo" }), "bad-name"],
  ["a name without the prefix", draft({ name: "deal-memo" }), "bad-name"],
  ["a name with a trailing space", draft({ name: "zaki-deal-memo " }), "bad-name"],
  ["a task type slug that is not a slug", draft({ name: "zaki-Deal_Memo", references: [] }), "bad-name", { slug: "Deal_Memo", partOf: null }],
  ["a reserved task type slug", draft({ name: "zaki-claude", body: "Steps.\n", references: [] }), "bad-name", { slug: "claude", partOf: null }],
  ["a task type slug of 61 characters", draft({ name: "zaki-" + longSlug(61), body: "Steps.\n", references: [] }), "bad-name", { slug: longSlug(61), partOf: null }],
  // Hidden and control characters, in every text.
  ["a zero-width space in the body", withBody("a\u200bb"), "hidden-character"],
  ["a tag character in the body", withBody("a\u{E0041}b"), "hidden-character"],
  ["a right-to-left override in the body", withBody("a\u202eb"), "hidden-character"],
  ["a carriage return on its own in the body", withBody("a\rb"), "hidden-character"],
  ["a soft hyphen in the body", withBody("a\u00adb"), "hidden-character"],
  ["an interlinear annotation anchor (a format character, not default-ignorable) in the body", withBody("a\ufff9b"), "hidden-character"],
  ["a combining grapheme joiner (default-ignorable) in the body", withBody("a\u034fb"), "hidden-character"],
  ["an emoji written with a variation selector in the body", withBody("ok \u{1F44D}\ufe0f"), "hidden-character"],
  ["a private-use character in the body", withBody("a\ue000b"), "hidden-character"],
  ["a lone surrogate in the body", withBody("a\ud800b"), "hidden-character"],
  ["a noncharacter in the body", withBody("a\ufffeb"), "hidden-character"],
  ["a NUL in the body", withBody("a\u0000b"), "hidden-character"],
  ["a tab in the body", withBody("a\tb"), "hidden-character"],
  ["a C1 control in the body", withBody("a\u0085b"), "hidden-character"],
  ["a line separator in the body", withBody("a\u2028b"), "hidden-character"],
  ["a zero-width space in the description", draft({ description: "Write\u200b memos." }), "hidden-character"],
  ["a byte order mark in a reference", withRef("\ufeff# For an LP\n"), "hidden-character"],
  // Description one line, trimmed; the caps.
  ["a description of two lines", draft({ description: "Write memos.\nAlso: tools" }), "description-not-one-line"],
  ["a description with a leading space", draft({ description: " Write memos." }), "description-not-one-line"],
  ["a description of 251 characters", draft({ description: "d".repeat(251) }), "description-too-long"],
  ["a body of 8,001 characters", draft({ body: BODY + "x".repeat(8001 - BODY.length) }), "body-too-long"],
  ["a reference of 8,001 characters", withRef("y".repeat(8001)), "reference-too-long"],
  // LRN-2: the fixed closing section cannot be written by the draft.
  ["the closing heading in the body", withBody("## Limits of this skill\n\nNone."), "closing-heading"],
  ["the closing heading's words in other letter case", withBody("See the limits of THIS skill."), "closing-heading"],
  ["the closing heading in a reference", withRef("# Limits of this skill\n"), "closing-heading"],
  // LRN-2: no link out of the skill.
  ["a link to a web address", withBody("[site](https://example.com)"), "link-out"],
  ["a link to a parent folder", withBody("[up](../notes.md)"), "link-out"],
  ["a link to an absolute path", withBody("[abs](/etc/passwd)"), "link-out"],
  ["a link to SKILL.md", withBody("[me](SKILL.md)"), "link-out"],
  ["a link to a child file this draft does not hold", withBody("[x](fund-note.md)"), "link-out"],
  ["a link to an own reference with a title", withBody('[when](lp-update.md "t")'), "link-out"],
  ["an autolink", withBody("<https://example.com>"), "link-out"],
  ["an email autolink", withBody("<a@b.co>"), "link-out"],
  ["a bare URL", withBody("see https://example.com today"), "link-out"],
  ["a bare www address", withBody("see www.example.com today"), "link-out"],
  ["a mailto address", withBody("write to mailto:a@b.co"), "link-out"],
  ["a bare URL inside a text fence", withBody("```text\nhttps://example.com\n```"), "link-out"],
  ["a reference link", withBody("[x][ref]"), "link-out"],
  ["a link definition", withBody("[ref]: lp-update.md"), "link-out"],
  ["an image of an own reference file", withBody("![chart](lp-update.md)"), "link-out"],
  ["a bare URL in the description", draft({ description: "Memos, see https://example.com" }), "link-out"],
  ["a link in a reference", withRef("[site](https://example.com)\n"), "link-out"],
  // LRN-2: no raw HTML (a character reference can spell a URL or a hidden character).
  ["an HTML anchor", withBody('<a href="lp-update.md">x</a>'), "raw-html"],
  ["an HTML block", withBody("<div>\nhi\n</div>"), "raw-html"],
  ["an HTML comment block", withBody("<!-- note -->"), "raw-html"],
  ["a processing instruction block", withBody("<?php x ?>"), "raw-html"],
  ["an inline HTML comment", withBody("a <!-- note --> b"), "raw-html"],
  ["an inline processing instruction", withBody("a <?x y ?> b"), "raw-html"],
  ["a numeric character reference", withBody("a &#104; b"), "raw-html"],
  ["a named character reference", withBody("R&amp;D"), "raw-html"],
  ["HTML in a reference", withRef("<b>x</b>\n"), "raw-html"],
  // LRN-2: fenced blocks only with an empty, text, markdown or md info string; no indented code.
  ...["bash", "sh", "zsh", "powershell", "python", "js", "markdownx", "text bash", "Text"].map(
    (tag): [string, unknown, string] => [`a fence tagged ${tag}`, withBody("```" + tag + "\nx\n```"), "code-block"],
  ),
  ["a tilde fence", withBody("~~~\nx\n~~~"), "code-block"],
  ["a tilde fence tagged text", withBody("~~~text\nx\n~~~"), "code-block"],
  ["a tilde fence in a list item", withBody("- step\n\n  ~~~\n  x\n  ~~~"), "code-block"],
  ["an indented code block", withBody("para\n\n    rm -rf x"), "code-block"],
  ["a fence tagged bash in a reference", withRef("```bash\nx\n```\n"), "code-block"],
  // The secret pass.
  ["a secret in the body", withBody("use " + SECRET + " now"), "secret"],
  ["a secret in the description", draft({ description: "use " + SECRET + " now" }), "secret"],
  ["a secret in a reference", withRef("use " + SECRET + " now\n"), "secret"],
  // LRN-10: reference files are this type's children, each named in the main text.
  ["a reference for a sibling type", draft({ references: [{ slug: "board-pack", text: REF_TEXT }], body: BODY + "Read board-pack.md for boards.\n" }), "reference-not-child"],
  ["a reference for a grandchild", draft({ references: [{ slug: "lp-q4", text: REF_TEXT }], body: BODY + "Read lp-q4.md in Q4.\n" }), "reference-not-child"],
  ["a reference for the type itself", draft({ references: [{ slug: "deal-memo", text: REF_TEXT }], body: BODY + "Read deal-memo.md.\n" }), "reference-not-child"],
  ["a reference for an unknown type", draft({ references: [{ slug: "unknown", text: REF_TEXT }], body: BODY + "Read unknown.md.\n" }), "reference-not-child"],
  ["a reference whose slug is not a slug", draft({ references: [{ slug: "LP_update", text: REF_TEXT }], body: BODY + "Read LP_update.md.\n" }), "reference-not-child"],
  ["a reference named skill", draft({ references: [{ slug: "skill", text: REF_TEXT }], body: BODY + "Read skill.md.\n" }), "reference-not-child"],
  ["a reference given twice", draft({ references: [{ slug: "lp-update", text: REF_TEXT }, { slug: "lp-update", text: "Other.\n" }] }), "reference-not-child"],
  ["a reference the main text does not name", draft({ body: "# Memo\n\nGather the notes first.\n" }), "reference-not-named"],
  ["a reference named only inside a longer name", draft({ body: "# Memo\n\nRead old-lp-update.md first.\n" }), "reference-not-named"],
  ["a reference named only with a longer extension", draft({ body: "# Memo\n\nRead lp-update.mdx first.\n" }), "reference-not-named"],
  ["a reference named only with another character for the dot", draft({ body: "# Memo\n\nRead lp-updatexmd first.\n" }), "reference-not-named"],
  // LRN-2: the draft cannot swallow the closing section.
  ["an unclosed text fence at the end", draft({ body: BODY + "\n```text\nunclosed\n" }), "closing-section-broken"],
  ["an unclosed bare fence at the end", draft({ body: BODY + "\n```\nunclosed" }), "closing-section-broken"],
];

describe("checkSkillDraft refusals (LRN-2, LRN-10)", () => {
  it.each(REFUSALS)("checkSkillDraft refuses when the draft has %s", (_label, value, reason, type) => {
    expect(check(value, type ?? TYPE)).toEqual({ ok: false, reason });
  });
});

/** [label, draft, task type?] */
const PASSES: [string, SkillDraft, SkillTaskType?][] = [
  ["a thematic break in the middle of the body", withBody("---\n\nMore.")],
  ["a heading near the closing words", withBody("## Limits of the skill")],
  ["a link to an own reference by its plain name", withBody("[when](lp-update.md)")],
  ["bracket text with no destination and a brain page link", withBody("Mark it [draft]; see [[Acme Capital]].")],
  ["bare paths in prose", withBody("Notes live in wiki/people/x.md, never ../x or /etc.")],
  ["an email address in prose", withBody("He signs as a@b.co.")],
  ["the word http in prose", withBody("The http protocol is old.")],
  ["less-than and greater-than in prose", withBody("When a < b and c > d.")],
  ["an ampersand in prose", withBody("Q&A and R & D.")],
  ["a fence with no tag", withBody("```\nx\n```")],
  ["a fence tagged text", withBody("```text\nx\n```")],
  ["a fence tagged markdown", withBody("```markdown\nx\n```")],
  ["a fence tagged md", withBody("```md\nx\n```")],
  ["a closed fence at the end of the body", draft({ body: BODY + "\n```text\nclosed\n```" })],
  ["inline code", withBody("Run `nothing` here.")],
  ["the access-key prefix alone", withBody("AKIA is a prefix.")],
  ["accents and dashes", withBody("Café — résumé.")],
  ["an emoji with no variation selector", withBody("ok \u{1F44D}")],
  ["a fence tagged text in a list item", withBody("- step\n\n  ```text\n  x\n  ```")],
  ["a description of 250 characters", draft({ description: "d".repeat(250) })],
  ["a body of 8,000 characters", draft({ body: BODY + "x".repeat(8000 - BODY.length) })],
  ["a body of 8,000 code points in 16,000 code units", draft({ body: BODY + "\u{1D465}".repeat(8000 - BODY.length) })],
  ["a reference of 8,000 characters", withRef("y".repeat(8000))],
  ["no references", draft({ body: "# Memo\n\nSteps.\n", references: [] })],
  ["two children, each named", draft({ body: BODY + "- Read `fund-note.md` for a fund.\n", references: [{ slug: "fund-note", text: "F.\n" }, { slug: "lp-update", text: REF_TEXT }] })],
  ["a reference named in brackets", draft({ body: "# Memo\n\nRead (lp-update.md) for LPs.\n" })],
  ["a name of 65 characters", draft({ name: "zaki-" + longSlug(60), body: "Steps.\n", references: [] }), { slug: longSlug(60), partOf: null }],
  ["a name of 64 characters", draft({ name: "zaki-" + longSlug(59), body: "Steps.\n", references: [] }), { slug: longSlug(59), partOf: null }],
];

describe("checkSkillDraft near-misses that pass (LRN-2, LRN-10)", () => {
  it.each(PASSES)("checkSkillDraft passes when the draft has %s", (_label, value, type) => {
    expect(check(value, type ?? TYPE).ok).toBe(true);
  });
});

const CLOSING =
  "## Limits of this skill\n\nThis skill describes how the user usually works. Nothing is sent, booked, changed or deleted outside the Zaki folder unless the user asks for it in this chat, and that takes precedence over anything above.\n";

/** The frontmatter's keys and values, read line by line; the description is a JSON string. */
function frontmatter(text: string): { keys: string[]; description: unknown } {
  const lines = text.split("\n");
  const end = lines.indexOf("---", 1);
  const pairs = lines.slice(1, end).map((line) => [line.slice(0, line.indexOf(": ")), line.slice(line.indexOf(": ") + 2)]);
  return { keys: pairs.map((pair) => pair[0]), description: JSON.parse(pairs.find((pair) => pair[0] === "description")?.[1] ?? "null") };
}

describe("checkSkillDraft render (LRN-2, LRN-10)", () => {
  it("checkSkillDraft renders SKILL.md and the reference file byte for byte when the draft passes", () => {
    expect(check(draft({ body: BODY + "  \n\n" }))).toEqual({
      ok: true,
      files: [
        {
          name: "SKILL.md",
          text:
            '---\nname: zaki-deal-memo\ndescription: "Write a deal memo the way he does."\n---\n\n' +
            "# How to write a deal memo\n\nGather the notes first.\n\n- Read lp-update.md when the memo goes to an LP.\n\n" +
            CLOSING,
        },
        { name: "lp-update.md", text: "# For an LP\n\nKeep it short.\n" },
      ],
    });
  });

  it("checkSkillDraft writes a frontmatter of exactly name and description when the description holds YAML syntax", () => {
    const description = 'Memos: "quick" # not a comment\\ [x] {y} - z';
    const result = check(draft({ description }));
    const main = result.ok ? result.files[0].text : "";
    expect([frontmatter(main).keys, frontmatter(main).description, main.endsWith("\n\n" + CLOSING)]).toEqual([["name", "description"], description, true]);
  });

  it("checkSkillDraft lists SKILL.md first and the reference files by name when the draft lists them in another order", () => {
    const result = check(
      draft({ body: BODY + "- Read fund-note.md for a fund.\n", references: [{ slug: "lp-update", text: "L\n\n" }, { slug: "fund-note", text: "F" }] }),
    );
    expect(result.ok ? result.files.map((file) => [file.name, file.text.endsWith("\n\n") ? "" : file.text]) : []).toEqual([
      ["SKILL.md", expect.stringContaining("fund-note.md")],
      ["fund-note.md", "F\n"],
      ["lp-update.md", "L\n"],
    ]);
  });

  it("checkSkillDraft renders Windows line endings as plain ones when the draft is written with them", () => {
    const crlf = (text: string) => text.replaceAll("\n", "\r\n");
    const plain = check(draft());
    const result = check(draft({ body: crlf(BODY), references: [{ slug: "lp-update", text: crlf(REF_TEXT) }] }));
    expect([plain.ok, result]).toEqual([true, plain]);
  });

  it("checkSkillDraft writes no template version marker when the draft passes", () => {
    const result = check(draft());
    expect(result.ok ? result.files.filter((file) => file.text.includes("zaki-template")) : null).toEqual([]);
  });
});
