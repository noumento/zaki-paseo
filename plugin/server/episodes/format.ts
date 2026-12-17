// An episode as markdown, written and read back (BT-5f/T-0189: TRD Part K, EPI-3 and EPI-5).
//
// The file: a frontmatter with one key per line, each value written as JSON (as a task file: a value
// can never carry a line break or a second key), then the sections of EPISODE_SECTIONS in order. His
// words, a chat's trigger, a task's title and next step, and Claude's last reply are fenced blocks
// whose fence is longer than any backtick run inside (fenceFor), so text he or Claude wrote is quoted
// material and can never close its block, open a heading or add a key. Lists are "- " lines of single-
// line text. The parser reads the file in order and refuses anything it did not write: a file is a
// whole episode or a parse failure, never part of one.
//
// BT-5g/T-0202 (DRM-3, DRM-4): Summary and Outcome hold the learning run's text, each as LEARNED_LABEL and one fenced
// block like his words, so text the run wrote is quoted material marked as Zaki's, never his, and cannot open a
// section. A file BT-5f wrote has no Summary heading; it reads as an episode with no summary.
import {
  EPISODE_FRONTMATTER_KEYS,
  EPISODE_KEYS_ABSENT_AS_NULL,
  EPISODE_SECTIONS,
  episodeSchema,
  type DraftVerdict,
  type Episode,
} from "../../shared/episodes";
import { fenceFor } from "../brain/text";

export type EpisodeFileError =
  | "no_frontmatter"
  | "frontmatter_not_closed"
  | "frontmatter_line"
  | "unknown_key"
  | "repeated_key"
  | "bad_value"
  | "missing_key"
  | "bad_body"
  | "invalid";

export type ParsedEpisodeFile = { ok: true; episode: Episode } | { ok: false; code: EpisodeFileError };

const FIRST_MESSAGE_LABEL = "His first message:";
const TASK_LABEL = "The task:";
const NEXT_STEP_LABEL = "Next step at Start:";
const SOURCES_LABEL = "Sources:";
/** T-0214 (TTY-6): a history episode's Trigger, each label followed by one JSON line of frontmatter values. */
const SENT_LABEL = "The message he sent:";
const ANSWERED_LABEL = "The message it answered:";
const REPLY_LABEL = "Claude's words:";
const LEARNED_LABEL = "Zaki's words:";
/** The section a BT-5f file leaves out (it predates Part L). */
const OPTIONAL_SECTION = "Summary";
const VERDICT_LINE = /^(\S+) moved to (\S+)$/;

/** TRU-6 (BT-5i/T-0264): the draft verdict's line, worded by the plugin; "as it was" exactly when every word survived. */
export function draftVerdictLine(entry: DraftVerdict): string {
  return `${entry.at} sent the prepared draft ${entry.draft} ${entry.kept === 100 ? "as it was" : "edited"} (kept ${entry.kept}%)`;
}
/** The draft verdict's line as draftVerdictLine writes it: a figure with no leading zero, read back as a number. */
const DRAFT_VERDICT_LINE = /^(\S+) sent the prepared draft (\S+) (as it was|edited) \(kept (0|[1-9][0-9]{0,2})%\)$/;

const block = (text: string): string => {
  const fence = fenceFor(text);
  return `${fence}\n${text}\n${fence}`;
};
const learned = (text: string | null): string[] => (text === null ? [] : [LEARNED_LABEL, block(text)]);
const list = (items: readonly string[]): string[] => (items.length === 0 ? [] : [items.map((item) => `- ${item}`).join("\n")]);

/** The text of an episode file. Parses the episode first, so an invalid episode throws and nothing is written. */
export function renderEpisode(episode: Episode): string {
  const checked = episodeSchema.parse(episode);
  const head = EPISODE_FRONTMATTER_KEYS.map((key) => `${key}: ${JSON.stringify(checked[key])}`);
  const trigger = checked.trigger;
  const triggerParts =
    trigger === null
      ? []
      : trigger.kind === "message"
        ? [FIRST_MESSAGE_LABEL, block(trigger.text)]
        : trigger.kind === "sent"
          ? [SENT_LABEL, ...list([JSON.stringify(trigger.sent)]), ...(trigger.answered === null ? [] : [ANSWERED_LABEL, ...list([JSON.stringify(trigger.answered)])])]
          : [
            TASK_LABEL,
            block(trigger.title),
            NEXT_STEP_LABEL,
            block(trigger.nextStep),
            ...(trigger.sources.length === 0 ? [] : [SOURCES_LABEL, ...list(trigger.sources.map((source) => JSON.stringify(source)))]),
          ];
  const parts: Record<(typeof EPISODE_SECTIONS)[number], string[]> = {
    Trigger: triggerParts,
    "His words": checked.words.map(block),
    Steps: list(checked.steps),
    "Brain pages read": list(checked.brain_pages),
    "Files written": list(checked.files_written),
    "Last reply": checked.last_reply === null ? [] : [REPLY_LABEL, block(checked.last_reply)],
    // T-0264: the draft verdict, when there is one, is the section's last line.
    "His verdict": list([...checked.verdict.map((entry) => `${entry.at} moved to ${entry.to}`), ...(checked.draft_verdict === undefined ? [] : [draftVerdictLine(checked.draft_verdict)])]),
    Summary: learned(checked.summary),
    Outcome: learned(checked.outcome),
  };
  const body = EPISODE_SECTIONS.map((section) => `\n## ${section}\n` + parts[section].map((part) => `\n${part}\n`).join("")).join("");
  return `---\n${head.join("\n")}\n---\n${body}`;
}

const FRONTMATTER_LINE = /^([a-z_]+): (.*)$/;
const FENCE_LINE = /^`{3,}$/;

type Part = { kind: "block"; text: string } | { kind: "list"; items: string[] } | { kind: "label"; text: string };

/** The part starting at line `at`, and the line after it; null when no part starts there. */
function readPart(lines: readonly string[], at: number): { part: Part; next: number } | null {
  const line = lines[at];
  if (line === undefined || line === "") return null;
  if (FENCE_LINE.test(line)) {
    const close = lines.indexOf(line, at + 1);
    if (close < 0) return null;
    const text = lines.slice(at + 1, close).join("\n");
    // Only the fence the writer would choose: a longer one would let text hold a shorter fence line.
    if (fenceFor(text) !== line) return null;
    return { part: { kind: "block", text }, next: close + 1 };
  }
  if (line.startsWith("- ")) {
    let next = at;
    while (lines[next]?.startsWith("- ")) next++;
    return { part: { kind: "list", items: lines.slice(at, next).map((item) => item.slice(2)) }, next };
  }
  return { part: { kind: "label", text: line }, next: at + 1 };
}

/** Each section's parts, in order; null when the body is not the shape renderEpisode writes. */
function readSections(body: string): Part[][] | null {
  const lines = body.split("\n");
  const sections: Part[][] = [];
  let at = 0;
  for (let index = 0; index < EPISODE_SECTIONS.length; index++) {
    const heading = `## ${EPISODE_SECTIONS[index]}`;
    // A BT-5f file has no Summary heading: the section reads as empty.
    if (EPISODE_SECTIONS[index] === OPTIONAL_SECTION && lines[at + 1] !== heading) {
      sections.push([]);
      continue;
    }
    if (lines[at] !== "" || lines[at + 1] !== heading) return null;
    at += 2;
    // The headings that may come next: the next section's, and the one after it when the next may be left out.
    const nextHeadings = EPISODE_SECTIONS.slice(index + 1, EPISODE_SECTIONS[index + 1] === OPTIONAL_SECTION ? index + 3 : index + 2).map((section) => `## ${section}`);
    const parts: Part[] = [];
    // A part follows a blank line; a blank line before a next heading, or the file's end, ends the section.
    while (lines[at] === "" && at + 1 < lines.length && !nextHeadings.includes(lines[at + 1])) {
      const read = readPart(lines, at + 1);
      if (read === null) return null;
      parts.push(read.part);
      at = read.next;
    }
    sections.push(parts);
  }
  // The file ends with the Outcome heading's line break.
  return at === lines.length - 1 && lines[at] === "" ? sections : null;
}

const isLabel = (part: Part | undefined, text: string): boolean => part?.kind === "label" && part.text === text;
const blockText = (part: Part | undefined): string | null => (part?.kind === "block" ? part.text : null);

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/** A learned section's text: null when empty, undefined when it is not the label and one block. */
function learnedText(parts: readonly Part[]): string | null | undefined {
  if (parts.length === 0) return null;
  if (parts.length !== 2 || !isLabel(parts[0], LEARNED_LABEL)) return undefined;
  return blockText(parts[1]) ?? undefined;
}

/** One list section's lines: none, or one list. */
function listItems(parts: readonly Part[]): string[] | null {
  if (parts.length === 0) return [];
  return parts.length === 1 && parts[0].kind === "list" ? parts[0].items : null;
}

function readTrigger(parts: readonly Part[]): unknown | null | undefined {
  if (parts.length === 0) return null;
  if (parts.length === 2 && isLabel(parts[0], FIRST_MESSAGE_LABEL)) {
    const text = blockText(parts[1]);
    return text === null ? undefined : { kind: "message", text };
  }
  if ((parts.length === 2 || parts.length === 4) && isLabel(parts[0], SENT_LABEL)) {
    const one = (part: Part): unknown | undefined => {
      if (part.kind !== "list" || part.items.length !== 1) return undefined;
      const parsed = parseJson(part.items[0]);
      return parsed.ok ? parsed.value : undefined;
    };
    const sent = one(parts[1]);
    if (sent === undefined) return undefined;
    if (parts.length === 2) return { kind: "sent", sent, answered: null };
    if (!isLabel(parts[2], ANSWERED_LABEL)) return undefined;
    const answered = one(parts[3]);
    // The writer leaves the label out when there is no answered note, so a written null is not its shape.
    return answered === undefined || answered === null ? undefined : { kind: "sent", sent, answered };
  }
  if ((parts.length === 4 || parts.length === 6) && isLabel(parts[0], TASK_LABEL) && isLabel(parts[2], NEXT_STEP_LABEL)) {
    const title = blockText(parts[1]);
    const nextStep = blockText(parts[3]);
    if (title === null || nextStep === null) return undefined;
    const sources: unknown[] = [];
    if (parts.length === 6) {
      const items = isLabel(parts[4], SOURCES_LABEL) && parts[5].kind === "list" ? parts[5].items : null;
      if (items === null) return undefined;
      for (const item of items) {
        const parsed = parseJson(item);
        if (!parsed.ok) return undefined;
        sources.push(parsed.value);
      }
    }
    return { kind: "task", title, nextStep, sources };
  }
  return undefined;
}

/** Parses an episode file's text strictly; tolerates CR LF line endings. Never throws. */
export function parseEpisodeFile(text: string): ParsedEpisodeFile {
  const lf = text.replace(/\r\n/g, "\n");
  if (!lf.startsWith("---\n")) return { ok: false, code: "no_frontmatter" };
  const closing = lf.indexOf("\n---\n", 3);
  if (closing < 0) return { ok: false, code: "frontmatter_not_closed" };
  const values = new Map<string, unknown>();
  for (const line of lf.slice(4, closing).split("\n")) {
    const match = FRONTMATTER_LINE.exec(line);
    if (!match) return { ok: false, code: "frontmatter_line" };
    const [, key, raw] = match;
    if (!(EPISODE_FRONTMATTER_KEYS as readonly string[]).includes(key)) return { ok: false, code: "unknown_key" };
    if (values.has(key)) return { ok: false, code: "repeated_key" };
    const parsed = parseJson(raw);
    if (!parsed.ok) return { ok: false, code: "bad_value" };
    values.set(key, parsed.value);
  }
  for (const key of EPISODE_KEYS_ABSENT_AS_NULL) if (!values.has(key)) values.set(key, null);
  if (EPISODE_FRONTMATTER_KEYS.some((key) => !values.has(key))) return { ok: false, code: "missing_key" };

  const sections = readSections(lf.slice(closing + "\n---\n".length));
  if (sections === null) return { ok: false, code: "bad_body" };
  const [triggerParts, wordParts, stepParts, pageParts, fileParts, replyParts, verdictParts, summaryParts, outcomeParts] = sections;

  const trigger = readTrigger(triggerParts);
  const words = wordParts.map(blockText);
  const steps = listItems(stepParts);
  const brainPages = listItems(pageParts);
  const filesWritten = listItems(fileParts);
  const verdictLines = listItems(verdictParts);
  const lastReply = replyParts.length === 0 ? null : replyParts.length === 2 && isLabel(replyParts[0], REPLY_LABEL) ? blockText(replyParts[1]) : undefined;
  // T-0264: only the last line may be the draft verdict, and its wording must agree with its figure.
  const draftMatch = verdictLines === null || verdictLines.length === 0 ? null : DRAFT_VERDICT_LINE.exec(verdictLines[verdictLines.length - 1]);
  const draftAgrees = draftMatch === null || (draftMatch[3] === "as it was") === (draftMatch[4] === "100");
  const verdict = verdictLines?.slice(0, draftMatch === null ? undefined : -1).map((line) => VERDICT_LINE.exec(line)) ?? null;
  const summary = learnedText(summaryParts);
  const outcome = learnedText(outcomeParts);
  if (
    trigger === undefined ||
    words.some((word) => word === null) ||
    steps === null ||
    brainPages === null ||
    filesWritten === null ||
    lastReply === undefined ||
    (lastReply === null && replyParts.length > 0) ||
    verdict === null ||
    verdict.some((match) => match === null) ||
    !draftAgrees ||
    summary === undefined ||
    outcome === undefined
  ) {
    return { ok: false, code: "bad_body" };
  }

  const parsed = episodeSchema.safeParse({
    ...Object.fromEntries(values),
    trigger,
    words,
    steps,
    brain_pages: brainPages,
    files_written: filesWritten,
    last_reply: lastReply,
    verdict: verdict.map((match) => ({ at: match?.[1], to: match?.[2] })),
    ...(draftMatch === null ? {} : { draft_verdict: { at: draftMatch[1], draft: draftMatch[2], kept: Number(draftMatch[4]) } }),
    summary,
    outcome,
  });
  return parsed.success ? { ok: true, episode: parsed.data } : { ok: false, code: "invalid" };
}
