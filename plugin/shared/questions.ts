// Questions the learning run raises about his work (BT-5i/T-0256: INT-1, DRM-3, LRN-9 (3)). A learning run writes a
// question into its result file; the plugin keeps it in state/questions.json (server/questions/store.ts) only when
// its episode is live, and within Part N's caps: at most 7 unanswered (open or asked), each dropped 30 days after it
// was raised or as soon as its episode is forgotten, removed or missing. The same episode and reason is never raised
// twice: the file's ledger keeps the id of every question ever kept. Imported by server and client, so this module
// imports neither Node nor React Native.
import { z } from "zod";
import { BIDI_CONTROLS } from "./compile-result";
import { episodeIdSchema } from "./episode-id";
import { PASEO_ID_PATTERN } from "./episodes";
import { HIDDEN_CHARACTERS } from "./learning-result";
import { isTaskTypeSlug } from "./task-types";

/**
 * INT-1, LRN-9 (3): why a question is raised. Two episodes of one task type disagree; a judgement call has no reason
 * the run can find; a new task type needs confirming; the missing middle (an outcome differs from the chat's result
 * with no step between them); newer practice contradicts a line of the task type page.
 */
export const QUESTION_REASONS = ["disagree", "no-reason", "new-type", "missing-middle", "newer-practice"] as const;
export type QuestionReason = (typeof QUESTION_REASONS)[number];

/**
 * Part N's global parameters (open, maxAgeDays) and the plan's caps. Characters are code points. The result file's
 * list caps are LEARNING_CAPS.questions and LEARNING_CAPS.questionUpdates (learning-result.ts, which this imports).
 */
export const QUESTION_CAPS = {
  /** Unanswered questions (open and asked) kept at once; a new one past it is dropped, never an older one. */
  open: 7,
  /** Days after it was raised that an unanswered question is dropped. */
  maxAgeDays: 30,
  textChars: 400,
  /** Ids remembered so a question is never raised twice; past it the oldest id goes. */
  ledger: 2000,
} as const;

/** The file in state/ (INT-1). */
export const QUESTIONS_FILE = "questions.json";

const codePoints = (value: string) => [...value].length;
/** Any C0 or C1 control, DEL, and the Unicode line and paragraph separators. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** A question's text: one line of 1 to 400 code points, trimmed, no control, bidirectional or hidden character. */
export const questionTextSchema = z
  .string()
  .refine((value) => value.length > 0 && codePoints(value) <= QUESTION_CAPS.textChars && value === value.trim() && !CONTROL.test(value) && !BIDI_CONTROLS.test(value) && !HIDDEN_CHARACTERS.test(value));

const reasonSchema = z.enum(QUESTION_REASONS);
const taskTypeSchema = z.string().refine(isTaskTypeSlug).nullable();

/** The plugin's id for a question: q-{episode id}-{reason}. The pair is raised once only, so the id is unique. */
export function questionId(episode: string, reason: QuestionReason): string {
  return `q-${episode}-${reason}`;
}
export const QUESTION_ID_PATTERN = new RegExp(`^q-e-[0-9a-f]{12}-(${QUESTION_REASONS.join("|")})$`);
export const questionIdSchema = z.string().regex(QUESTION_ID_PATTERN);

/** One question as a learning result carries it: the episode it rests on, its reason, its task type or none, its text. */
export const questionEntrySchema = z.strictObject({
  episode: episodeIdSchema,
  reason: reasonSchema,
  task_type: taskTypeSchema,
  text: questionTextSchema,
});
export type QuestionEntry = z.output<typeof questionEntrySchema>;

/** One entry of question_updates: the id of a question an interview answered. It can only remove that question. */
export const questionUpdateSchema = questionIdSchema;

/** One kept question. `asked` is null while it is open; T-0259 marks it asked with the interview's session id. */
export const storedQuestionSchema = z
  .strictObject({
    id: questionIdSchema,
    episode: episodeIdSchema,
    reason: reasonSchema,
    task_type: taskTypeSchema,
    text: questionTextSchema,
    raised: z.iso.datetime(),
    asked: z.strictObject({ session: z.string().regex(PASEO_ID_PATTERN), at: z.iso.datetime() }).nullable(),
  })
  .refine((question) => question.id === questionId(question.episode, question.reason));
export type StoredQuestion = z.output<typeof storedQuestionSchema>;

/** state/questions.json: the unanswered questions, and the ledger of every id ever kept, oldest first. */
export const questionsFileSchema = z
  .strictObject({
    schema: z.literal(1),
    questions: z.array(storedQuestionSchema).max(QUESTION_CAPS.open),
    ledger: z.array(questionIdSchema).max(QUESTION_CAPS.ledger),
  })
  .refine((file) => new Set(file.questions.map((question) => question.id)).size === file.questions.length);
export type QuestionsFile = z.output<typeof questionsFileSchema>;

export const EMPTY_QUESTIONS_FILE: QuestionsFile = { schema: 1, questions: [], ledger: [] };

const MAX_AGE_MS = QUESTION_CAPS.maxAgeDays * 24 * 60 * 60 * 1000;

/**
 * INT-1: the questions still standing at `now`: each whose episode is live (exists and its chat is not forgotten)
 * and that was raised no more than 30 days ago. A raised time that does not parse is not standing.
 */
export function currentQuestions(questions: readonly StoredQuestion[], liveEpisodes: ReadonlySet<string>, now: Date): StoredQuestion[] {
  const oldest = now.getTime() - MAX_AGE_MS;
  // A raised time that does not parse is NaN, which is never at or after the oldest time kept.
  return questions.filter((question) => liveEpisodes.has(question.episode) && Date.parse(question.raised) >= oldest);
}
