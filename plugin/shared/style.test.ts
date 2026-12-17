// STY-1, DRM-3 (BT-5h/T-0224): the style file and the people files read back whole or are refused. A section
// holds no heading line, every non-blank line of a learned section cites its ids, and the People section is
// exactly the index the plugin builds from the people files present.
import { describe, expect, it } from "vitest";
import {
  emptyStyleSections,
  isStylePersonSlug,
  isStyleSectionText,
  parseCorrectionCitation,
  parsePeopleFile,
  parseStyleFile,
  peopleIndexLine,
  serializePeopleFile,
  serializeStyleFile,
  STYLE_CAPS,
  STYLE_SECTIONS,
  styleLines,
  type StyleFile,
} from "./style";

const E1 = "e-0123456789ab";
const E2 = "e-00000000000b";
const NOTE = "sources/gmail/20261201T090000Z-0000000a/his-reply.md";

const STYLE: StyleFile = {
  sections: {
    "Base voice": `- Short replies, two or three sentences. [${E1}]\n\n- Signs off with "Best, J". [${E1}, ${NOTE}]`,
    Audiences: `- LPs: formal, numbers first. [${E2}]`,
    Channels: "",
  },
  people: ["ana-lima", "jane-doe"],
};

const EXPECTED_STYLE_TEXT = [
  "## Base voice",
  "",
  `- Short replies, two or three sentences. [${E1}]`,
  "",
  `- Signs off with "Best, J". [${E1}, ${NOTE}]`,
  "",
  "## Audiences",
  "",
  `- LPs: formal, numbers first. [${E2}]`,
  "",
  "## People",
  "",
  "- ana-lima: know-how/style/people/ana-lima.md (brain page wiki/person/ana-lima.md)",
  "- jane-doe: know-how/style/people/jane-doe.md (brain page wiki/person/jane-doe.md)",
  "",
  "## Channels",
  "",
].join("\n");

const withSection = (heading: string, text: string) => serializeStyleFile(STYLE).replace(`## ${heading}\n`, `## ${heading}\n\n${text}\n`);

describe("STY-1: the style file's format", () => {
  it("serializeStyleFile writes the four sections in order, the People index built from the slugs", () => {
    expect(serializeStyleFile(STYLE)).toBe(EXPECTED_STYLE_TEXT);
  });

  it("parseStyleFile reads the plugin's text back whole, byte for byte", () => {
    const parsed = parseStyleFile(EXPECTED_STYLE_TEXT);
    expect([parsed, parsed.ok && serializeStyleFile(parsed.style) === EXPECTED_STYLE_TEXT]).toEqual([{ ok: true, style: STYLE }, true]);
  });

  it("parseStyleFile reads a file with every section empty, and the sections are exactly the four", () => {
    const empty: StyleFile = { sections: emptyStyleSections(), people: [] };
    expect([STYLE_SECTIONS, serializeStyleFile(empty), parseStyleFile(serializeStyleFile(empty))]).toEqual([
      ["Base voice", "Audiences", "People", "Channels"],
      "## Base voice\n\n## Audiences\n\n## People\n\n## Channels\n",
      { ok: true, style: empty },
    ]);
  });

  it("parseStyleFile tolerates CRLF line endings", () => {
    expect(parseStyleFile(EXPECTED_STYLE_TEXT.replace(/\n/g, "\r\n"))).toEqual({ ok: true, style: STYLE });
  });

  it("parseStyleFile refuses a heading outside the four sections, of any level", () => {
    const offenders = ["## Other", "### Greetings", "# Title", "   ## Indented", "#hashtag at the start [" + E1 + "]"];
    expect(offenders.map((line) => parseStyleFile(withSection("Channels", line)).ok)).toEqual([false, false, false, false, false]);
  });

  it("parseStyleFile refuses a setext underline and an HTML comment opener in a section", () => {
    const offenders = [`- Line one [${E1}]\n===`, `- Line one [${E1}]\n---`, `- Hidden <!-- [${E1}]`];
    expect(offenders.map((text) => parseStyleFile(withSection("Channels", text)).ok)).toEqual([false, false, false]);
  });

  it("parseStyleFile allows a # inside a line, the control for the heading refusal", () => {
    expect(parseStyleFile(withSection("Channels", `- Tags chats with #deals. [${E1}]`)).ok).toBe(true);
  });

  it("parseStyleFile refuses a non-blank line with no citation, or with a malformed one", () => {
    const offenders = ["- Writes short emails.", "- Writes short emails. []", "- Writes short emails. [not-an-id]", `- Writes short emails.[${E1}]`, `- Writes short emails. [${E1}] trailing`];
    expect(offenders.map((line) => parseStyleFile(withSection("Channels", line)).ok)).toEqual([false, false, false, false, false]);
  });

  it("parseStyleFile refuses a whitespace-only line, a control and a hidden character", () => {
    const offenders = [`- A [${E1}]\n \n- B [${E1}]`, `- A\u0007 [${E1}]`, `- A\u200b [${E1}]`, `- A\u202e [${E1}]`];
    expect(offenders.map((text) => parseStyleFile(withSection("Channels", text)).ok)).toEqual([false, false, false, false]);
  });

  it("parseStyleFile refuses sections missing, out of order or repeated", () => {
    const swapped = EXPECTED_STYLE_TEXT.replace("## Base voice", "## TMP").replace("## Audiences", "## Base voice").replace("## TMP", "## Audiences");
    const missing = EXPECTED_STYLE_TEXT.replace("## Channels\n", "");
    const repeated = EXPECTED_STYLE_TEXT + "\n## Channels\n";
    expect([swapped, missing, repeated, "", "intro\n" + EXPECTED_STYLE_TEXT].map((text) => parseStyleFile(text).ok)).toEqual([false, false, false, false, false]);
  });

  it("parseStyleFile refuses a People section holding one extra cited sentence, by the canonical comparison", () => {
    const text = EXPECTED_STYLE_TEXT.replace("(brain page wiki/person/jane-doe.md)\n", `(brain page wiki/person/jane-doe.md)\n- Writes to Jane in Portuguese. [${E1}]\n`);
    expect(parseStyleFile(text)).toEqual({ ok: false, code: "not_canonical" });
  });

  it("parseStyleFile refuses a People index out of order, repeated, or naming another file", () => {
    const line = (slug: string) => peopleIndexLine(slug);
    const unsorted = EXPECTED_STYLE_TEXT.replace(`${line("ana-lima")}\n${line("jane-doe")}`, `${line("jane-doe")}\n${line("ana-lima")}`);
    const repeated = EXPECTED_STYLE_TEXT.replace(`${line("jane-doe")}\n`, `${line("jane-doe")}\n${line("jane-doe")}\n`);
    const other = EXPECTED_STYLE_TEXT.replace("know-how/style/people/jane-doe.md", "know-how/style/people/ana-lima.md");
    expect([unsorted, repeated, other].map((text) => parseStyleFile(text).ok)).toEqual([false, false, false]);
  });

  it("serializeStyleFile throws for an uncited line, a section over 8,000 characters, a bad slug or more than 50 people", () => {
    const citation = ` [${E1}]`;
    const tooLong = "a".repeat(STYLE_CAPS.section + 1 - citation.length) + citation;
    const people = Array.from({ length: STYLE_CAPS.people + 1 }, (_, i) => `p-${String(i).padStart(2, "0")}`);
    const attempts = [
      { ...STYLE, sections: { ...STYLE.sections, Channels: "- Uncited." } },
      { ...STYLE, sections: { ...STYLE.sections, Channels: tooLong } },
      { ...STYLE, people: ["claude"] },
      { ...STYLE, people },
      { ...STYLE, people: ["jane-doe", "ana-lima"] },
      { ...STYLE, sections: { ...STYLE.sections, Channels: `\n- Leading blank line. [${E1}]` } },
      { ...STYLE, sections: { ...STYLE.sections, Channels: `- Trailing blank line. [${E1}]\n` } },
    ];
    expect(attempts.map((file) => { try { serializeStyleFile(file); return "written"; } catch { return "thrown"; } })).toEqual(attempts.map(() => "thrown"));
  });

  it("a section of exactly 8,000 characters is written, the control for the cap", () => {
    const citation = ` [${E1}]`;
    const exact = "a".repeat(STYLE_CAPS.section - citation.length) + citation;
    expect(parseStyleFile(serializeStyleFile({ ...STYLE, sections: { ...STYLE.sections, Channels: exact } })).ok).toBe(true);
  });

  it("serializeStyleFile throws for a file over 64 KiB though each section is within its cap", () => {
    const wide = (n: number) => Array.from({ length: n }, () => `- ${"\u{1F600}".repeat(90)} [${E1}]`).join("\n");
    const file: StyleFile = { sections: { "Base voice": wide(70), Audiences: wide(70), Channels: wide(70) }, people: [] };
    expect(() => serializeStyleFile(file)).toThrow("size cap");
  });

  it("parseStyleFile refuses a file over 64 KiB", () => {
    expect(parseStyleFile(EXPECTED_STYLE_TEXT + "x".repeat(STYLE_CAPS.fileBytes))).toEqual({ ok: false, code: "too_large" });
  });

  it("styleLines gives the non-blank lines of a section, for a correction to equal one whole line", () => {
    expect(styleLines(STYLE.sections["Base voice"])).toEqual([`- Short replies, two or three sentences. [${E1}]`, `- Signs off with "Best, J". [${E1}, ${NOTE}]`]);
  });
});

describe("STY-1: a people file's format", () => {
  const TEXT = `- Writes to her in Portuguese. [${E1}]\n\n- Opens with "Oi Ana". [${NOTE}]`;
  const EXPECTED = `---\npage: "wiki/person/ana-lima.md"\n---\n\n${TEXT}\n`;

  it("serializePeopleFile names the person's brain page, and parsePeopleFile reads it back byte for byte", () => {
    const written = serializePeopleFile({ slug: "ana-lima", text: TEXT });
    expect([written, parsePeopleFile(written)]).toEqual([EXPECTED, { ok: true, file: { slug: "ana-lima", text: TEXT } }]);
  });

  it("parsePeopleFile refuses an empty body, a heading, an uncited line and an extra frontmatter key", () => {
    const offenders = [
      `---\npage: "wiki/person/ana-lima.md"\n---\n\n`,
      EXPECTED.replace("- Opens", "## Opens"),
      EXPECTED.replace(` [${NOTE}]`, ""),
      EXPECTED.replace("---\n\n", "tools: \"Bash\"\n---\n\n"),
      EXPECTED.replace("wiki/person/", "wiki/company/"),
    ];
    expect(offenders.map((text) => parsePeopleFile(text).ok)).toEqual([false, false, false, false, false]);
  });

  it("serializePeopleFile throws for a slug that is not a brain page name", () => {
    const slugs = ["claude", "CLAUDE", "agents", "con", "../x", "Ana", "ana_lima", "a".repeat(81), ""];
    expect(slugs.map((slug) => { try { serializePeopleFile({ slug, text: TEXT }); return "written"; } catch { return "thrown"; } })).toEqual(slugs.map(() => "thrown"));
  });

  it("isStylePersonSlug takes a brain page name's stem and nothing else", () => {
    expect([isStylePersonSlug("ana-lima"), isStylePersonSlug("a".repeat(80)), isStylePersonSlug("claude"), isStylePersonSlug("ana-lima.md"), isStylePersonSlug(7)]).toEqual([true, true, false, false, false]);
  });
});

// BT-5h/T-0249 (STY-1, STY-4): a line drawn from his correction cites `[correction {date}]`. The shape widens the
// store's citation rule by that one token and nothing else; whether the entry exists is the learning check's job.
describe("STY-1: a style line may cite his correction by its date", () => {
  it("isStyleSectionText takes a line citing a correction and refuses each near-miss beside it", () => {
    const ok = "- He writes client updates as numbered steps [correction 2026-12-14]";
    expect([
      isStyleSectionText(ok),
      isStyleSectionText(`${ok}\n- He signs Sam. [${E1}]`),
      isStyleSectionText("- He writes bullets [correction 2026-12-14, e-0123456789ab]"),
      isStyleSectionText("- He writes bullets [correction 14-12-2026]"),
      isStyleSectionText("- He writes bullets [Correction 2026-12-14]"),
      isStyleSectionText("- He writes bullets [correction  2026-12-14]"),
      isStyleSectionText("[correction 2026-12-14]"),
      isStyleSectionText("- He writes bullets [correction 2026-12-14] "),
    ]).toEqual([true, true, false, false, false, false, false, false]);
  });

  it("parseCorrectionCitation answers the body and the date, and null for an id citation", () => {
    expect([parseCorrectionCitation("- He writes [x] bullets [correction 2026-12-14]"), parseCorrectionCitation(`- He signs Sam. [${E1}]`)]).toEqual([
      { body: "- He writes [x] bullets", date: "2026-12-14" },
      null,
    ]);
  });
});
