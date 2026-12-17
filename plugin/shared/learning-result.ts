// The learning run's result file (BT-5g/T-0201: DRM-3, TTY-2, TTY-3, TTY-5, TTY-6). A learning session writes
// learning-runs/{run id}/result.json after reading episodes, notes and pages other people wrote, so every field
// is data. The envelope refuses the whole file (an unknown top-level field included); each list entry is then
// parsed alone by its schema and checked alone against what exists (server/learning/check.ts), never here.
// Every cap counts code points. Imported by server and client, so this module imports neither Node nor React Native.
import { z } from "zod";
import { BIDI_CONTROLS } from "./compile-result";
import { episodeIdSchema, isEpisodeId } from "./episode-id";
import { runIdSchema } from "./gather";
// style.ts imports this module too. Its values are read only inside refinements, at parse time, never while either
// module loads, so either may load first (pinned by learning-result-style-load.test.ts).
import { isStylePersonSlug, STYLE_CAPS, STYLE_LEARNED_SECTIONS, type StyleLearnedSection } from "./style";
import { isTaskNotePath } from "./tasks";
import { TASK_TYPE_TRUST_LEVELS } from "./task-types";

/** The plan ruling of 2026-12-13 (T-0201 Q5). Characters are code points. */
export const LEARNING_CAPS = {
  /** Characters of the whole file, judged before it is parsed. */
  fileChars: 2_000_000,
  /** Entries per list: episode updates (the run reads at most 25 episodes), raw proposals, page texts, history. */
  episodeUpdates: 25,
  proposals: 10,
  pages: 20,
  history: 200,
  summaryChars: 1500,
  outcomeChars: 1500,
  outcomeNotes: 10,
  nameChars: 60,
  sentenceChars: 300,
  proposalEpisodes: 25,
  slugChars: 60,
  pageChars: 20_000,
  pageLines: 400,
  lineChars: 1000,
  addresses: 20,
  addressChars: 200,
  addressNotes: 10,
  notePathChars: 300,
  /** BT-5h/T-0226 (plan ruling): skill drafts, style texts and earlier-practice marks per run. */
  skillDrafts: 3,
  styleTexts: 20,
  earlierPractice: 50,
  /** BT-5i/T-0256 (INT-1): questions and the ids of questions an interview answered, per run. */
  questions: 20,
  questionUpdates: 20,
  /** BT-5i/T-0257 (TRU-1): trust-raise proposals per run, and the episodes one may cite. */
  trustProposals: 10,
  trustEpisodes: 25,
} as const;

const codePoints = (value: string) => [...value].length;
/** Any C0 or C1 control, DEL, and the Unicode line and paragraph separators. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/** As CONTROL, but a line feed is allowed. */
const CONTROL_BUT_LF = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/;
/**
 * rt1 S2: characters that hide text from his eyes but not from a session: zero-width space, non-joiner and joiner
 * (U+200B-U+200D), word joiner and invisible operators (U+2060-U+2064), the byte order mark (U+FEFF), and the
 * Unicode tag characters (U+E0000-U+E007F).
 */
export const HIDDEN_CHARACTERS = /[\u200b-\u200d\u2060-\u2064\ufeff\u{E0000}-\u{E007F}]/u;
/** No bidirectional control and no hidden character. */
const visible = (value: string) => !BIDI_CONTROLS.test(value) && !HIDDEN_CHARACTERS.test(value);
/** rt1 S1: a markdown heading line: up to three spaces, then "#". */
export const HEADING_LINE = /^ {0,3}#/;
/** rt1 S1: a setext underline, which turns the line above it into a heading. */
export const SETEXT_LINE = /^ {0,3}(=+|-+)[ \t]*$/;
const noHeadingLines = (value: string) => value.split("\n").every((line) => !HEADING_LINE.test(line) && !SETEXT_LINE.test(line));

/** One line of 1 to `max` code points, trimmed, with no control and no bidirectional control. */
const oneLine = (max: number) =>
  z.string().refine((value) => value.length > 0 && codePoints(value) <= max && value === value.trim() && !CONTROL.test(value) && visible(value));

/** Lines of text, 1 to `max` code points, trimmed, no control but the line feed, no heading or setext underline line. */
const blockText = (max: number) =>
  z
    .string()
    .refine(
      (value) => value.length > 0 && codePoints(value) <= max && value === value.trim() && !CONTROL_BUT_LF.test(value) && visible(value) && noHeadingLines(value),
    );

/** A raw note's path relative to the Zaki folder: sources/{source id}/{run id}/{note file name}. */
const notePathSchema = z.string().max(LEARNING_CAPS.notePathChars).refine(isTaskNotePath);
/** A task type slug as the run names it: only capped here; it counts only when the check finds it active. */
const slugSchema = z.string().min(1).max(LEARNING_CAPS.slugChars).refine((value) => !CONTROL.test(value) && visible(value));

/** What happened after an episode, how it differs from what the chat produced, and the notes it rests on (DRM-4). */
export const episodeOutcomeSchema = z.strictObject({
  happened: blockText(LEARNING_CAPS.outcomeChars),
  difference: blockText(LEARNING_CAPS.outcomeChars),
  notes: z.array(notePathSchema).max(LEARNING_CAPS.outcomeNotes),
});

/** One episode's summary, task type tag (TTY-3), outcome and whether the run closes it. */
export const episodeUpdateSchema = z.strictObject({
  episode: episodeIdSchema,
  summary: blockText(LEARNING_CAPS.summaryChars),
  task_type: slugSchema.nullable(),
  outcome: episodeOutcomeSchema.nullable(),
  closed: z.boolean(),
});
export type EpisodeUpdate = z.output<typeof episodeUpdateSchema>;

/** A new task type the run noticed (TTY-2): a name, one sentence, the episodes behind it. */
export const taskTypeProposalSchema = z.strictObject({
  name: oneLine(LEARNING_CAPS.nameChars),
  sentence: oneLine(LEARNING_CAPS.sentenceChars),
  episodes: z.array(episodeIdSchema).min(1).max(LEARNING_CAPS.proposalEpisodes),
});
export type TaskTypeProposal = z.output<typeof taskTypeProposalSchema>;

/**
 * Lines joined by line feeds: at most the page caps, no control but the line feed, no bidirectional or hidden
 * character, no setext underline line, and no HTML comment opener, which would hide the lines after it (rt1 S1, S2).
 * Heading lines are judged by the check against the task type sections.
 */
const pageTextField = z.string().refine((text) => {
  if (text.length === 0 || codePoints(text) > LEARNING_CAPS.pageChars || CONTROL_BUT_LF.test(text) || !visible(text) || text.includes("<!--")) return false;
  const lines = text.split("\n");
  return lines.length <= LEARNING_CAPS.pageLines && lines.every((line) => codePoints(line) <= LEARNING_CAPS.lineChars && !SETEXT_LINE.test(line));
});

/** The full new text of an existing task type page (TTY-1), every line ending with the ids it cites. */
export const pageTextSchema = z.strictObject({ slug: slugSchema, text: pageTextField });
export type PageText = z.output<typeof pageTextSchema>;

/** His addresses and handles as the run proposes them, with the notes they rest on (TTY-6). */
export const addressProposalSchema = z.strictObject({
  addresses: z.array(oneLine(LEARNING_CAPS.addressChars)).min(1).max(LEARNING_CAPS.addresses),
  notes: z.array(notePathSchema).min(1).max(LEARNING_CAPS.addressNotes),
});
export type AddressProposal = z.output<typeof addressProposalSchema>;

/** T-0214 (TTY-6): his words in one history episode, capped as one of his messages in an episode (EPI-3). */
export const HISTORY_WORDS_CHARS = 2000;

/**
 * A history episode (TTY-6): the note of a message he sent, the note it answered or null, his own words copied from
 * his note (T-0214: the plugin keeps them only when they appear in his note and not in the note it answered), a
 * summary, a tag.
 */
export const historyEpisodeSchema = z.strictObject({
  note: notePathSchema,
  answers: notePathSchema.nullable(),
  words: blockText(HISTORY_WORDS_CHARS),
  summary: blockText(LEARNING_CAPS.summaryChars),
  task_type: slugSchema.nullable(),
});
export type HistoryEpisode = z.output<typeof historyEpisodeSchema>;

/**
 * BT-5h/T-0226 (LRN-1): a skill drafted for a task type the request named as due, with the episode ids it rests on.
 * The draft itself stays unparsed: T-0221's checkSkillDraft judges it whole and refuses it with a fixed reason.
 */
export const skillDraftEntrySchema = z.strictObject({
  task_type: slugSchema,
  episodes: z.array(episodeIdSchema).min(1).max(LEARNING_CAPS.proposalEpisodes),
  draft: z.unknown(),
});
export type SkillDraftEntry = z.output<typeof skillDraftEntrySchema>;

/** STY-1: the style section a people file's text belongs to; the plugin builds that section's index (T-0224). */
export const STYLE_PEOPLE_SECTION = "People";

/**
 * BT-5h/T-0226 (STY-1, STY-2): one learned style text, for T-0224's store: a learned section of know-how/style.md
 * (person null), or one person's file (section "People" and that person's slug). The text has the store's shape but
 * for citations: at most the section cap, no control but the line feed, nothing hidden, no "<!--", no heading line.
 * Red-team rt1 S1: a line without a citation is dropped and counted by the check (DRM-3), never the whole text, and
 * the check holds what it keeps to the store's own section rule.
 */
export const styleTextSchema = z
  .strictObject({
    section: z.string().refine((value) => value === STYLE_PEOPLE_SECTION || (STYLE_LEARNED_SECTIONS as readonly string[]).includes(value)),
    person: z.string().nullable(),
    text: z
      .string()
      .refine(
        (value) =>
          value !== "" &&
          codePoints(value) <= STYLE_CAPS.section &&
          !CONTROL_BUT_LF.test(value) &&
          visible(value) &&
          !value.includes("<!--") &&
          value.split("\n").every((line) => !HEADING_LINE.test(line)),
      ),
  })
  .refine((entry) => (entry.section === STYLE_PEOPLE_SECTION) === (entry.person !== null) && (entry.person === null || isStylePersonSlug(entry.person)));
export type StyleText = { section: StyleLearnedSection | typeof STYLE_PEOPLE_SECTION; person: string | null; text: string };

/** BT-5h/T-0226 (LRN-9 (3)): an episode whose practice is now earlier practice for this task type. */
export const earlierPracticeSchema = z.strictObject({ episode: episodeIdSchema, task_type: slugSchema });
export type EarlierPracticeMark = z.output<typeof earlierPracticeSchema>;

/**
 * BT-5i/T-0257 (TRU-1, TRU-6): the run proposes raising a task type's trust level to `level`, resting on these episodes.
 * It carries no number: how much he changed in each episode is read from the episode's stored edit measure (LRN-9 (2)),
 * so an entry with any other key is malformed. Suggest is never proposed (it is the lowest level).
 */
export const trustProposalSchema = z.strictObject({
  task_type: slugSchema,
  level: z.enum(TASK_TYPE_TRUST_LEVELS.filter((level) => level !== "suggest") as ["check-ins", "finished-work"]),
  episodes: z.array(episodeIdSchema).min(1).max(LEARNING_CAPS.trustEpisodes),
});
export type TrustProposal = z.output<typeof trustProposalSchema>;

/**
 * The envelope. No other key is allowed: an unknown top-level field refuses the whole file (T-0201 plan ruling).
 * The lists stay unparsed here; the check parses and drops each entry alone. BT-5h/T-0226: the three newer lists
 * are optional, so a result written by learning skill version 2 still parses; the check reads a missing one as empty.
 */
export const learningResultSchema = z.strictObject({
  status: z.literal("finished"),
  run_id: runIdSchema,
  episode_updates: z.array(z.unknown()).max(LEARNING_CAPS.episodeUpdates),
  task_type_proposals: z.array(z.unknown()).max(LEARNING_CAPS.proposals),
  page_texts: z.array(z.unknown()).max(LEARNING_CAPS.pages),
  addresses: z.union([z.null(), z.record(z.string(), z.unknown())]),
  history_episodes: z.array(z.unknown()).max(LEARNING_CAPS.history),
  skill_drafts: z.array(z.unknown()).max(LEARNING_CAPS.skillDrafts).optional(),
  style_texts: z.array(z.unknown()).max(LEARNING_CAPS.styleTexts).optional(),
  earlier_practice: z.array(z.unknown()).max(LEARNING_CAPS.earlierPractice).optional(),
  /** BT-5i/T-0256 (INT-1): parsed per entry by shared/questions.ts's schemas in the check; optional, as the three above. */
  questions: z.array(z.unknown()).max(LEARNING_CAPS.questions).optional(),
  question_updates: z.array(z.unknown()).max(LEARNING_CAPS.questionUpdates).optional(),
  /** BT-5i/T-0257 (TRU-1): parsed per entry by trustProposalSchema in the check; optional, as the lists above. */
  trust_proposals: z.array(z.unknown()).max(LEARNING_CAPS.trustProposals).optional(),
});
export type LearningResult = z.output<typeof learningResultSchema>;
export type LearningParse = { ok: true; result: LearningResult } | { ok: false };

/** A cited line ends with a space and one bracketed group of ids separated by commas (T-0201 Q4). */
export const CITATION_PATTERN = /^(.*\S) \[([^[\]]+)\]$/;

/**
 * The ids a line cites: each episode id or note path of its trailing group, once each, in order. Null when the
 * line has no trailing group, or any token in it is neither an episode id nor a note path.
 */
export function parseCitations(line: string): string[] | null {
  const match = CITATION_PATTERN.exec(line);
  if (match === null) return null;
  const tokens = match[2].split(",").map((token) => token.trim());
  if (!tokens.every((token) => isEpisodeId(token) || isTaskNotePath(token))) return null;
  return [...new Set(tokens)];
}

/**
 * DRM-3: reads a result file's text. Longer than the file cap, not JSON, or not exactly the envelope with this
 * run's id refuses the whole file.
 */
export function parseLearningResult(text: string, runId: string): LearningParse {
  if (text.length > LEARNING_CAPS.fileChars) return { ok: false };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  const parsed = learningResultSchema.safeParse(value);
  if (!parsed.success || parsed.data.run_id !== runId) return { ok: false };
  return { ok: true, result: parsed.data };
}
