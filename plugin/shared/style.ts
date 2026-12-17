// His style (BT-5h/T-0224: STY-1, FLD-2). know-how/style.md holds four sections in order: Base voice, Audiences,
// People and Channels. How he writes to one person is know-how/style/people/{slug}.md, whose slug is the name of
// that person's brain page (wiki/person/{slug}.md). Only the plugin writes either file; both read back whole or are
// refused. Every non-blank line of a learned section, and of a people file's text, ends with the ids it cites
// (DRM-3's citation shape). Whether a cited id exists is not checked here, nor by the store: that is the learning
// check's job (T-0228). The People section is not learned: the plugin builds it from the people files present, one
// line each, and a file is accepted only when that section is exactly the index its own slugs make.
// Imported by both halves: no Node and no React Native here.
import { BIDI_CONTROLS } from "./compile-result";
import { isPageName } from "./brain-names";
import { HEADING_LINE, HIDDEN_CHARACTERS, parseCitations } from "./learning-result";
import { utf8Length } from "./task-types";

/** The style file and the people files' folder, relative to the Zaki folder (FLD-2). */
export const STYLE_FILE = "know-how/style.md";
export const STYLE_PEOPLE_FOLDER = "know-how/style/people";

/** STY-1's sections, in the order the file holds them; the heading text without "## ". */
export const STYLE_SECTIONS = ["Base voice", "Audiences", "People", "Channels"] as const;
/** The sections a learning run writes. People is built by the plugin from the people files present. */
export const STYLE_LEARNED_SECTIONS = ["Base voice", "Audiences", "Channels"] as const;
export type StyleLearnedSection = (typeof STYLE_LEARNED_SECTIONS)[number];

/** Characters (code points) per section or people file text, bytes per file, people files in all. */
export const STYLE_CAPS = { section: 8000, fileBytes: 64 * 1024, people: 50 } as const;

export type StyleSections = Record<StyleLearnedSection, string>;
export interface StyleFile {
  sections: StyleSections;
  /** The slugs of the people files present, sorted, each once. */
  people: string[];
}
export interface PeopleFile {
  slug: string;
  text: string;
}

export type StyleFileError = "too_large" | "bad_body" | "invalid" | "not_canonical";

/** A people file's slug: a brain page name's stem (lower-case letters and digits joined by hyphens, at most 80). */
export function isStylePersonSlug(value: unknown): boolean {
  return typeof value === "string" && isPageName(value + ".md");
}

/** A control character other than the line feed, and the Unicode line and paragraph separators. */
const CONTROL_BUT_LF = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * BT-5h/T-0249 (STY-1, STY-4): a style line drawn from his correction on the Zaki screen ends with a space and
 * `[correction {date}]`, the date its entry in know-how/corrections.md starts with, and nothing else in the brackets.
 * It is not an id to parseCitations, so a page line citing a correction is still uncited. Whether the entry exists
 * and holds the line's words is the learning check's job, never the store's.
 */
const CORRECTION_CITATION = /^(.*\S) \[correction ([0-9]{4}-[0-9]{2}-[0-9]{2})\]$/;

/** The body and the date of a line citing a correction; null for any other line. */
export function parseCorrectionCitation(line: string): { body: string; date: string } | null {
  const match = CORRECTION_CITATION.exec(line);
  return match === null ? null : { body: match[1], date: match[2] };
}

/**
 * Section text: empty, or lines joined by line feeds, at most the cap in code points, with no blank line at either
 * end, no control, bidirectional or hidden character, no HTML comment opener, no heading line, and every non-blank
 * line ending with a citation (so a whitespace-only line or a setext underline, which cannot end with one, is refused).
 */
export function isStyleSectionText(text: string): boolean {
  if (text === "") return true;
  if ([...text].length > STYLE_CAPS.section) return false;
  if (CONTROL_BUT_LF.test(text) || BIDI_CONTROLS.test(text) || HIDDEN_CHARACTERS.test(text) || text.includes("<!--")) return false;
  const lines = text.split("\n");
  if (lines[0] === "" || lines[lines.length - 1] === "") return false;
  return lines.every((line) => line === "" || (!HEADING_LINE.test(line) && (parseCitations(line) !== null || parseCorrectionCitation(line) !== null)));
}

/** Every learned section empty. */
export function emptyStyleSections(): StyleSections {
  return { "Base voice": "", Audiences: "", Channels: "" };
}

/** The People index's line for one people file. */
export function peopleIndexLine(slug: string): string {
  return `- ${slug}: ${STYLE_PEOPLE_FOLDER}/${slug}.md (brain page wiki/person/${slug}.md)`;
}

/** The non-blank lines of a section's text: a correction names one of these whole (STY-4). */
export function styleLines(text: string): string[] {
  return text.split("\n").filter((line) => line !== "");
}

function checkPeople(people: readonly string[]): boolean {
  return people.length <= STYLE_CAPS.people && people.every((slug, i) => isStylePersonSlug(slug) && (i === 0 || people[i - 1] < slug));
}

/** The text of the style file. Throws, so nothing is written, for any text, slug list or size the format refuses. */
export function serializeStyleFile(file: StyleFile): string {
  for (const heading of STYLE_LEARNED_SECTIONS) {
    if (typeof file.sections[heading] !== "string" || !isStyleSectionText(file.sections[heading])) throw new Error(`The style file's ${heading} section is not written`);
  }
  if (!checkPeople(file.people)) throw new Error("The style file's People index is not written");
  const texts: Record<(typeof STYLE_SECTIONS)[number], string> = { ...file.sections, People: file.people.map(peopleIndexLine).join("\n") };
  const out = STYLE_SECTIONS.map((heading) => (texts[heading] === "" ? `## ${heading}\n` : `## ${heading}\n\n${texts[heading]}\n`)).join("\n");
  if (utf8Length(out) > STYLE_CAPS.fileBytes) throw new Error("A style file over the size cap is never written");
  return out;
}

const INDEX_LINE = /^- ([a-z0-9-]+): /;

/** Parses the style file strictly; tolerates CRLF line endings. Never throws. */
export function parseStyleFile(text: string): { ok: true; style: StyleFile } | { ok: false; code: StyleFileError } {
  if (utf8Length(text) > STYLE_CAPS.fileBytes) return { ok: false, code: "too_large" };
  const lf = text.replace(/\r\n/g, "\n");
  const sections = readSections(lf);
  if (sections === null) return { ok: false, code: "bad_body" };
  // The slugs the People section's index lines name, sorted and once each. A line of any other shape names none
  // and is not kept, so the canonical comparison below refuses the file (never skips the line).
  const slugs = styleLines(sections.People).flatMap((line) => INDEX_LINE.exec(line)?.[1] ?? []);
  const style: StyleFile = {
    sections: { "Base voice": sections["Base voice"], Audiences: sections.Audiences, Channels: sections.Channels },
    people: [...new Set(slugs)].sort(),
  };
  let canonical: string;
  try {
    canonical = serializeStyleFile(style);
  } catch {
    return { ok: false, code: "invalid" };
  }
  if (canonical !== lf) return { ok: false, code: "not_canonical" };
  return { ok: true, style };
}

/**
 * The four sections' texts, or null when the text is not exactly the four headings in order, each followed by
 * nothing or by a blank line, its text and a line break. A section's text never holds a heading line, so the next
 * heading is found by search.
 */
function readSections(text: string): Record<(typeof STYLE_SECTIONS)[number], string> | null {
  let at = 0;
  const out: Record<string, string> = {};
  for (let i = 0; i < STYLE_SECTIONS.length; i++) {
    const heading = `## ${STYLE_SECTIONS[i]}\n`;
    if (!text.startsWith(heading, at)) return null;
    at += heading.length;
    const next = i + 1 < STYLE_SECTIONS.length ? text.indexOf(`\n## ${STYLE_SECTIONS[i + 1]}\n`, at) : text.length;
    if (next < 0) return null;
    const segment = text.slice(at, next);
    if (segment === "") out[STYLE_SECTIONS[i]] = "";
    else if (segment.length >= 3 && segment.startsWith("\n") && segment.endsWith("\n")) out[STYLE_SECTIONS[i]] = segment.slice(1, -1);
    else return null;
    at = next + 1;
  }
  return out as Record<(typeof STYLE_SECTIONS)[number], string>;
}

const PEOPLE_HEAD = /^---\npage: "wiki\/person\/([a-z0-9-]+)\.md"\n---\n\n/;

/** The text of a people file: its brain page, then its text. Throws for a slug or text the format refuses. */
export function serializePeopleFile(file: PeopleFile): string {
  if (!isStylePersonSlug(file.slug)) throw new Error("A people file's slug is a brain page name");
  if (typeof file.text !== "string" || file.text === "" || !isStyleSectionText(file.text)) throw new Error("A people file's text is not written");
  const out = `---\npage: "wiki/person/${file.slug}.md"\n---\n\n${file.text}\n`;
  if (utf8Length(out) > STYLE_CAPS.fileBytes) throw new Error("A people file over the size cap is never written");
  return out;
}

/** Parses a people file strictly; tolerates CRLF line endings. Never throws. */
export function parsePeopleFile(text: string): { ok: true; file: PeopleFile } | { ok: false; code: StyleFileError } {
  if (utf8Length(text) > STYLE_CAPS.fileBytes) return { ok: false, code: "too_large" };
  const lf = text.replace(/\r\n/g, "\n");
  const head = PEOPLE_HEAD.exec(lf);
  if (head === null || !lf.endsWith("\n")) return { ok: false, code: "bad_body" };
  // The header is matched byte for byte and the text runs to the last line break, so serializing this file gives back
  // exactly lf: the checks serializePeopleFile makes are all that is left to refuse.
  const file: PeopleFile = { slug: head[1], text: lf.slice(head[0].length, -1) };
  try {
    serializePeopleFile(file);
  } catch {
    return { ok: false, code: "invalid" };
  }
  return { ok: true, file };
}
