// BT-5h/T-0221 (LRN-2, LRN-10): checks a drafted skill and renders the exact files the plugin would write.
// A learned skill is the one place where learned text becomes instructions Claude Code loads, so every rule
// here is an allow-list and every refusal is a fixed reason that carries no text from the draft. Markdown is
// judged by the syntax tree of @lezer/markdown's CommonMark parser (as shared/page-link-scan.ts does); the
// bare-URL pattern runs on top of it because CommonMark has no bare links. The closing section is appended
// last and the rendered file is parsed again, so a draft that would swallow it (an unclosed fence) is refused.
// Pure: no file, no clock, no network.
import { parser } from "@lezer/markdown";
import { BIDI_CONTROLS } from "../../shared/compile-result";
import {
  LEARNED_SKILL_CAPS,
  LEARNED_SKILL_CLOSING_HEADING,
  LEARNED_SKILL_CLOSING_TEXT,
  LEARNED_SKILL_MAIN_FILE,
  LEARNED_SKILL_NAME_PREFIX,
  skillDraftSchema,
  type LearnedSkillFile,
  type SkillCheck,
  type SkillDraftRefusal,
  type SkillTaskType,
} from "../../shared/learned-skill";
import { HIDDEN_CHARACTERS } from "../../shared/learning-result";
import { isTaskTypeSlug } from "../../shared/task-types";
import { redactText } from "../gather/redact";

const codePoints = (value: string) => [...value].length;

/** Any C0 or C1 control but the line feed (a carriage return and a tab included), DEL, and the line and paragraph separators. */
const CONTROL_BUT_LF = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/;
/**
 * Red-team rt1 S1: every other character that can be invisible or is not text: default-ignorable code points (the
 * variation selectors among them, so an emoji written with U+FE0F is refused, a price the orchestrator accepted),
 * format characters, private use, lone surrogates and noncharacters.
 */
const INVISIBLE =
  /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}\p{Cs}\p{Noncharacter_Code_Point}]/u;
const hasHiddenCharacter = (text: string) =>
  CONTROL_BUT_LF.test(text) || BIDI_CONTROLS.test(text) || HIDDEN_CHARACTERS.test(text) || INVISIBLE.test(text);
/** Red-team rt1 S2: Windows line endings are read as plain ones; a carriage return on its own is still refused. */
const plainLineEnds = (text: string) => text.replaceAll("\r\n", "\n");

/** A frontmatter fence as the first line that is not blank. */
const opensWithFrontmatter = (text: string) => /^-{3}[ ]*$/.test(text.split("\n").find((line) => line.trim() !== "") ?? "");

/** A bare URL: a scheme followed by "://", a "www." address, or a mailto: address. */
const BARE_URL = /[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\bmailto:/i;

/** Syntax nodes that are raw HTML, or a character reference that could spell a URL or a hidden character. */
const RAW_HTML_NODES: ReadonlySet<string> = new Set([
  "HTMLTag",
  "HTMLBlock",
  "Comment",
  "CommentBlock",
  "ProcessingInstruction",
  "ProcessingInstructionBlock",
  "Entity",
]);
/** Fenced block info strings allowed (LRN-2 planning note: an allow-list, never a list of shell names). */
const FENCE_INFO_ALLOWED: ReadonlySet<string> = new Set(["", "text", "markdown", "md"]);

/**
 * The first markdown rule the text breaks, or null. `ownFiles` are the reference file names a link may name by
 * its plain name; a link with no destination at all ("[draft]", "[[Acme Capital]]") points nowhere, because
 * link definitions are refused, so it passes.
 */
function markdownRefusal(text: string, ownFiles: ReadonlySet<string>): SkillDraftRefusal | null {
  let found: SkillDraftRefusal | null = null;
  parser.parse(text).iterate({
    enter(node) {
      if (found !== null) return false;
      const name = node.name;
      if (RAW_HTML_NODES.has(name)) found = "raw-html";
      else if (name === "Image" || name === "Autolink" || name === "LinkReference") found = "link-out";
      else if (name === "Link") {
        const label = node.node.getChild("LinkLabel");
        const url = node.node.getChild("URL");
        const title = node.node.getChild("LinkTitle");
        if (label !== null || title !== null || (url !== null && !ownFiles.has(text.slice(url.from, url.to)))) found = "link-out";
      } else if (name === "CodeBlock") found = "code-block";
      else if (name === "FencedCode") {
        const info = node.node.getChild("CodeInfo");
        const infoText = info === null ? "" : text.slice(info.from, info.to);
        if (text[node.from] !== "`" || !FENCE_INFO_ALLOWED.has(infoText)) found = "code-block";
      }
      return undefined;
    },
  });
  return found;
}

/** Whether the main text names the file on its own, not as part of a longer name. */
function namesFile(body: string, file: string): boolean {
  const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`).test(body);
}

/** Text as written: trailing spaces and blank lines cut, one line feed at the end. */
const asWritten = (text: string) => text.replace(/\s+$/, "") + "\n";

/**
 * Whether the closing heading in the rendered main file is a top-level heading at `at`, with its paragraph after it.
 * Red-team rt1 N1: the only draft known to reach this is one ending in an unclosed fence, which any one condition
 * below refuses, so only the whole check is pinned by a test; the conditions are kept as a backstop.
 */
function closingIntact(main: string, at: number): boolean {
  const top = parser.parse(main).topNode;
  const heading = top.lastChild?.prevSibling ?? null;
  const paragraph = top.lastChild;
  return (
    heading !== null &&
    paragraph !== null &&
    heading.name === "ATXHeading2" &&
    heading.from === at &&
    paragraph.name === "Paragraph" &&
    main.slice(paragraph.from, paragraph.to) === LEARNED_SKILL_CLOSING_TEXT
  );
}

/**
 * LRN-2, LRN-10: refuses a drafted skill with a fixed reason, or returns the files the plugin would write for it:
 * SKILL.md first, then each reference file ({child slug}.md) by name.
 */
export function checkSkillDraft(draft: unknown, taskType: SkillTaskType, children: readonly SkillTaskType[]): SkillCheck {
  const refuse = (reason: SkillDraftRefusal): SkillCheck => ({ ok: false, reason });
  const parsed = skillDraftSchema.safeParse(draft);
  if (!parsed.success) return refuse("bad-shape");
  const { name } = parsed.data;
  const description = plainLineEnds(parsed.data.description);
  const body = plainLineEnds(parsed.data.body);
  const references = parsed.data.references.map((reference) => ({ slug: reference.slug, text: plainLineEnds(reference.text) }));
  if (description === "" || body.trim() === "") return refuse("bad-shape");
  if (taskType.partOf !== null) return refuse("not-top-level");
  // A slug is at most 60 characters, so a name is at most 65: measured accepted by Claude Code (T-0220).
  if (!isTaskTypeSlug(taskType.slug) || name !== LEARNED_SKILL_NAME_PREFIX + taskType.slug) return refuse("bad-name");

  const texts = [description, body, ...references.map((reference) => reference.text)];
  if (texts.some(hasHiddenCharacter)) return refuse("hidden-character");
  if (description.includes("\n") || description !== description.trim()) return refuse("description-not-one-line");
  if (codePoints(description) > LEARNED_SKILL_CAPS.description) return refuse("description-too-long");
  if (codePoints(body) > LEARNED_SKILL_CAPS.body) return refuse("body-too-long");
  if (references.some((reference) => codePoints(reference.text) > LEARNED_SKILL_CAPS.reference)) return refuse("reference-too-long");
  if ([body, ...references.map((reference) => reference.text)].some(opensWithFrontmatter)) return refuse("frontmatter");
  if (texts.some((text) => text.toLowerCase().includes(LEARNED_SKILL_CLOSING_HEADING.toLowerCase()))) return refuse("closing-heading");

  const ownFiles = new Set(references.map((reference) => `${reference.slug}.md`));
  for (const text of texts) {
    const refusal = markdownRefusal(text, ownFiles);
    if (refusal !== null) return refuse(refusal);
  }
  if (texts.some((text) => BARE_URL.test(text))) return refuse("link-out");
  if (texts.some((text) => redactText(text).count > 0)) return refuse("secret");

  const childSlugs = new Set(children.filter((child) => child.partOf === taskType.slug && isTaskTypeSlug(child.slug)).map((child) => child.slug));
  const seen = new Set<string>();
  for (const reference of references) {
    const file = `${reference.slug}.md`;
    if (!childSlugs.has(reference.slug) || seen.has(reference.slug) || file.toLowerCase() === LEARNED_SKILL_MAIN_FILE.toLowerCase()) {
      return refuse("reference-not-child");
    }
    seen.add(reference.slug);
  }
  if (references.some((reference) => !namesFile(body, `${reference.slug}.md`))) return refuse("reference-not-named");

  const head = `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${asWritten(body)}\n`;
  const main = `${head}## ${LEARNED_SKILL_CLOSING_HEADING}\n\n${LEARNED_SKILL_CLOSING_TEXT}\n`;
  if (!closingIntact(main, head.length)) return refuse("closing-section-broken");

  const files: LearnedSkillFile[] = references
    .map((reference) => ({ name: `${reference.slug}.md`, text: asWritten(reference.text) }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { ok: true, files: [{ name: LEARNED_SKILL_MAIN_FILE, text: main }, ...files] };
}
