// The learning run's record and its RPC contracts (BT-5g/T-0206: DRM-2, DRM-6, SCH-2). A learning run's record is
// a kind of its own in state/runs/{run id}.json: counts, fixed reasons and usage only, never text from the session
// or its result file (DRM-3). The server handler parses its input with these schemas before acting. Imported by the
// server and the client, so this module imports neither Node nor React Native.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { agentUsageSchema, runIdSchema } from "./gather";
import { SKILL_DRAFT_REFUSALS, type SkillDraftRefusal } from "./learned-skill";

/** The job name a learning record and a learning session's metadata carry. */
export const LEARNING_JOB = "learning";
/** The folder under the Zaki folder that holds one folder per learning run (Part L planning note, DRM-2). */
export const LEARNING_RESULTS_FOLDER = "learning-runs";
/** The one file a learning session may write, in its own run's folder. */
export const LEARNING_RESULT_FILE = "result.json";

export const learningStatusSchema = z.enum(["running", "succeeded", "failed", "timed_out"]);

const isoTime = z.string().datetime();

/** What apply wrote (BT-5g/T-0207, DRM-3): counts only, under fixed keys, so no text from a result can reach a record. */
export const LEARNING_APPLIED_COUNTS = [
  "episodesUpdated",
  "episodesClosed",
  "pastDueClosed",
  "pagesWritten",
  "cardsKept",
  "addressesProposed",
  "historyWritten",
  /** BT-5h/T-0227 (LRN-9 (2)): episodes closed with an edit measure stored. */
  "editMeasured",
  /** BT-5h/T-0227 (LRN-9 (3)): episodes marked earlier practice. */
  "earlierPracticeMarked",
  /** BT-5h/T-0228 (STY-1): learned sections of know-how/style.md replaced. */
  "styleSectionsWritten",
  /** BT-5h/T-0228 (STY-1): people files written. */
  "peopleFilesWritten",
  /** BT-5h/T-0228 (STY-1): people files removed because their person page is gone. */
  "peopleFilesRemoved",
  /** BT-5i/T-0256 (INT-1): questions kept in state/questions.json, and questions an interview answered, removed. */
  "questionsRaised",
  "questionsAnswered",
  /** BT-5i/T-0257 (TRU-1): trust-raise cards kept in state/trust-cards.json. */
  "trustCardsKept",
] as const;
/** BT-5h/T-0227: counts added after BT-5g. Each may be missing, so a record written before it still parses, read as zero. */
export const LEARNING_APPLIED_COUNTS_SINCE_BT5H: readonly (typeof LEARNING_APPLIED_COUNTS)[number][] = [
  "editMeasured",
  "earlierPracticeMarked",
  "styleSectionsWritten",
  "peopleFilesWritten",
  "peopleFilesRemoved",
  // BT-5i/T-0256.
  "questionsRaised",
  "questionsAnswered",
  // BT-5i/T-0257.
  "trustCardsKept",
];
/**
 * Why something the run returned was not written: T-0201's check reasons, then apply's own (a secret, an episode the
 * prompt did not name, a chat forgotten or an episode deleted since, a store refusal, a page over a size cap), then
 * T-0204's ingest reasons prefixed "card-".
 */
export const LEARNING_APPLIED_DROPS = [
  "malformed",
  "no-citation",
  "unknown-episode",
  "forgotten-only",
  "not-his-note",
  "unknown-task-type",
  "over-card-cap",
  "second-tag",
  "too-few-episodes",
  "unknown-note",
  "secret",
  "not-in-run",
  "forgotten",
  "gone",
  "store-refused",
  "too-large",
  /** rt1 S4: a page text refused whole (TTY-5, or no cited line left); its lines may be counted above too. */
  "page-refused",
  /** rt1 S1: a page line left with no live citation once dead ids are stripped. */
  "no-live-citation",
  /** T-0213 (TTY-6): a proposed address in a refused shape or holding a secret. */
  "address-refused",
  /**
   * T-0213: an address proposal while know-how/me.md exists, while one is still waiting, while me.md cannot be read
   * (rt1 N1), or while the proposal file cannot be read.
   */
  "me-confirmed",
  "me-pending",
  "me-unreadable",
  "me-proposal-unreadable",
  /** T-0214 (TTY-6): a history episode whose words are not in his note, or are also in the note it answered. */
  "words-not-found",
  /** T-0214 rt1 S1: a history episode whose summary copies the answered message or the text quoted in his note. */
  "summary-quotes",
  /** T-0214: a history episode for a sent note that already has one. */
  "history-exists",
  "card-invalid",
  "card-secret",
  "card-duplicate",
  "card-skipped-before",
  "card-name-taken",
  "card-over-card-cap",
  /** BT-5h/T-0226: the check's skill draft and earlier-practice reasons. */
  "not-due",
  "skill-refused",
  "wrong-task-type",
  /** BT-5h/T-0228 (STY-1): a people file for a slug with no person page. */
  "no-person-page",
  /**
   * BT-5i/T-0256 (INT-1): a new question while 7 are unanswered; a question whose episode and reason was raised
   * before; an answered id the questions file does not hold; a question or answered id while the file cannot be read.
   */
  "over-question-cap",
  "question-repeat",
  "unknown-question",
  "questions-unreadable",
  /**
   * BT-5i/T-0257 (TRU-1): a trust proposal whose level is not exactly one above the page's now; one he dismissed for the
   * same task type and level within 30 days; one for a task type whose card still waits at the page's level; any while
   * the cards file cannot be read.
   */
  "trust-not-one-step",
  "trust-dismissed",
  "trust-card-waiting",
  "trust-cards-unreadable",
] as const;
export type LearningAppliedDrop = (typeof LEARNING_APPLIED_DROPS)[number];
/**
 * BT-5h/T-0226 (Part M planning note): drop keys added after BT-5g. Each may be missing, so a record written before
 * it still parses, and is read as zero.
 */
export const LEARNING_APPLIED_DROPS_SINCE_BT5H: readonly LearningAppliedDrop[] = [
  "not-due",
  "skill-refused",
  "wrong-task-type",
  "no-person-page",
  // BT-5i/T-0256.
  "over-question-cap",
  "question-repeat",
  "unknown-question",
  "questions-unreadable",
  // BT-5i/T-0257.
  "trust-not-one-step",
  "trust-dismissed",
  "trust-card-waiting",
  "trust-cards-unreadable",
];
const count = z.number().int().nonnegative();
const laterCount = count.default(0);
export const learningAppliedSchema = z.strictObject({
  ...(Object.fromEntries(LEARNING_APPLIED_COUNTS.map((key) => [key, LEARNING_APPLIED_COUNTS_SINCE_BT5H.includes(key) ? laterCount : count])) as Record<(typeof LEARNING_APPLIED_COUNTS)[number], typeof count>),
  dropped: z.strictObject(
    Object.fromEntries(LEARNING_APPLIED_DROPS.map((key) => [key, LEARNING_APPLIED_DROPS_SINCE_BT5H.includes(key) ? laterCount : count])) as Record<LearningAppliedDrop, typeof count>,
  ),
  /**
   * BT-5h/T-0229 (T-0226 rt1 N2, LRN-2): the skill drafts refused by T-0221's check, by its fixed reason; counts only.
   * Missing in records written before it, and each reason missing reads as zero.
   */
  skillRefusals: z.strictObject(Object.fromEntries(SKILL_DRAFT_REFUSALS.map((key) => [key, laterCount])) as Record<SkillDraftRefusal, typeof laterCount>).optional(),
});
export type LearningAppliedCounts = z.infer<typeof learningAppliedSchema>;

/** The record of one learning run (DRM-2, DRM-6). */
export const learningRecordSchema = z
  .strictObject({
    job: z.literal(LEARNING_JOB),
    runId: runIdSchema,
    status: learningStatusSchema,
    failureReason: z.string().min(1).nullable(),
    startedAt: isoTime,
    endedAt: isoTime.nullable(),
    model: z.string().min(1),
    /** DRM-6: what the run cost, from the session's last usage; null when none was reported. */
    usage: agentUsageSchema.nullable(),
    /** How many episodes the prompt named. A count only. */
    episodes: z.number().int().nonnegative(),
    /** T-0207: what apply wrote and dropped, as counts; absent when apply never ran (records from before it too). */
    applied: learningAppliedSchema.optional(),
  })
  .superRefine((record, ctx) => {
    const running = record.status === "running";
    const failing = record.status === "failed" || record.status === "timed_out";
    if (running !== (record.endedAt === null)) {
      ctx.addIssue({ code: "custom", path: ["endedAt"], message: "only a running record has no end time" });
    }
    if (failing !== (record.failureReason !== null)) {
      ctx.addIssue({ code: "custom", path: ["failureReason"], message: "only a failed or timed-out record has a reason" });
    }
  });
export type LearningRecord = z.infer<typeof learningRecordSchema>;

export const learnInputSchema = z.strictObject({});

const refusal = z.strictObject({ ok: z.literal(false), message: z.string().min(1) });

export const startLearningOutputSchema = z.discriminatedUnion("ok", [z.strictObject({ ok: z.literal(true), runId: runIdSchema }), refusal]);
export type StartLearningOutput = z.output<typeof startLearningOutputSchema>;

export const latestLearningOutputSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    record: learningRecordSchema.nullable(),
    running: z.boolean(),
    /** T-0208 (DRM-6): when the next nightly learning begins (an instant already past: waiting now); null when Learn from my work is off. */
    nextAt: isoTime.nullable(),
  }),
  refusal,
]);
export type LatestLearningOutput = z.output<typeof latestLearningOutputSchema>;

/** Learn now (Part L planning note): starts a run by hand, skipping the hour and the quiet wait. */
export const startLearningRpc = defineRpc({
  name: "learning.start",
  input: learnInputSchema,
  output: startLearningOutputSchema,
});

/** The latest learning record and whether a run is going (DRM-6's status line reads it). */
export const latestLearningRpc = defineRpc({
  name: "learning.latest-run",
  input: learnInputSchema,
  output: latestLearningOutputSchema,
});

// BT-5g/T-0208: Learn now's three refusals that are skips (DRM-1), here so the status page can tell them apart by
// equality and say its own sentence; the runner (server/learning/run.ts) answers with them.
export const ALREADY_LEARNING = "A learning run is already going. Wait for it to finish before you start another.";
export const LEARNING_OFF = "Learning is off: switch on Learn from my work in Settings first.";
export const NOTHING_TO_LEARN = "Nothing new to learn from since Zaki last learned.";

// ---- His addresses (BT-5g/T-0213: TTY-6, DRM-5) ----
// know-how/me.md holds the addresses and handles that are him, one per line, written only by the plugin (sessions are
// denied edits to it). The learning run's guess waits in state/me-proposal.json until he confirms it on a card.

/** His addresses file, under the Zaki folder. */
export const ME_FILE = "know-how/me.md";
/** The waiting proposal, under the Zaki folder's state/ folder. */
export const ME_PROPOSAL_FILE = "me-proposal.json";
/** At most this many lines in me.md. */
export const ME_MAX_LINES = 20;
const ME_EMAIL_CHARS = 254;
const ME_PHONE_CHARS = 30;

const ME_EMAIL = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const ME_HANDLE = /^@[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ME_PHONE = /^\+?[0-9][0-9 .()-]*[0-9]$/;
const ME_PHONE_DOUBLED = /([ .-])\1/;

/**
 * The allow-list of what may be one of his addresses: an email address, an @handle or a phone number (7 to 15
 * digits), ASCII only, nothing around it. Everything else is refused, never cleaned up.
 */
export function isAddressShape(value: string): boolean {
  if (ME_EMAIL.test(value)) return value.length <= ME_EMAIL_CHARS;
  if (ME_HANDLE.test(value)) return true;
  if (!ME_PHONE.test(value) || ME_PHONE_DOUBLED.test(value) || value.length > ME_PHONE_CHARS) return false;
  const digits = value.replace(/[^0-9]/g, "").length;
  return digits >= 7 && digits <= 15;
}

/** How two addresses are compared: trimmed and lower-cased, as the learning check compares a note's author. */
export const addressKey = (value: string) => value.trim().toLowerCase();

export const ME_PROPOSAL_STATUSES = ["open", "later", "confirmed"] as const;
const meAddressesSchema = z.array(z.string().refine(isAddressShape)).min(1).max(ME_MAX_LINES);
export const meProposalFileSchema = z.strictObject({
  schema: z.literal(1),
  status: z.enum(ME_PROPOSAL_STATUSES),
  run_id: runIdSchema,
  created: isoTime,
  addresses: meAddressesSchema,
  notes: z.array(z.string().max(300)).max(10),
});
export type MeProposalFile = z.infer<typeof meProposalFileSchema>;

/** Why an address call refused; each has one fixed sentence, never text from a file or the call. */
export const ME_REFUSALS = {
  "settings-invalid": "The Zaki settings or folder need attention: How Zaki keeps up says what to press.",
  "me-unreadable": "Zaki cannot read your addresses file (know-how/me.md). Fix or delete it, then try again.",
  "proposal-unreadable": "Zaki cannot read its suggested addresses (state/me-proposal.json).",
  "no-proposal": "There are no suggested addresses to confirm.",
  "already-confirmed": "Your addresses are already confirmed. Change them on How Zaki keeps up.",
  "not-confirmed": "Your addresses are not confirmed yet.",
  "bad-shape": "That is not an email address, an @handle or a phone number.",
  empty: "Keep at least one address, or choose Not now.",
  "too-many": "Zaki keeps at most 20 addresses.",
  duplicate: "That address is already in the list.",
  "not-found": "That address is no longer in the list.",
  "last-line": "Zaki keeps at least one address. Add another before you remove this one.",
  unwritable: "Zaki could not save your addresses.",
} as const;
export type MeRefusalReason = keyof typeof ME_REFUSALS;
const meRefusal = z.strictObject({
  ok: z.literal(false),
  reason: z.enum(Object.keys(ME_REFUSALS) as [MeRefusalReason, ...MeRefusalReason[]]),
  message: z.string().min(1),
  /** For bad-shape and duplicate: the position of the first refused line in the call, never its text. */
  index: z.number().int().nonnegative().optional(),
});
export type MeRefusal = z.output<typeof meRefusal>;

const meInputLine = z.string().max(400);
export const meReadOutputSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    /** The lines of me.md; null when there is no me.md. */
    confirmed: z.array(z.string()).nullable(),
    /** The waiting proposal, open or later; null when there is none. */
    proposal: z.strictObject({ status: z.enum(["open", "later"]), addresses: z.array(z.string()) }).nullable(),
  }),
  meRefusal,
]);
export type MeReadOutput = z.output<typeof meReadOutputSchema>;
export const meWriteOutputSchema = z.discriminatedUnion("ok", [z.strictObject({ ok: z.literal(true) }), meRefusal]);
export type MeWriteOutput = z.output<typeof meWriteOutputSchema>;

/** His addresses and the waiting proposal. */
export const meReadRpc = defineRpc({ name: "learning.me.read", input: z.strictObject({}), output: meReadOutputSchema });
/** Confirm on the card: writes me.md with exactly these lines, only when there is no me.md. */
export const meConfirmRpc = defineRpc({ name: "learning.me.confirm", input: z.strictObject({ addresses: z.array(meInputLine).max(100) }), output: meWriteOutputSchema });
/** Not now on the card: the proposal waits, and Today stops showing it. */
export const meLaterRpc = defineRpc({ name: "learning.me.later", input: z.strictObject({}), output: meWriteOutputSchema });
/** Adds one line to me.md (making it when there is none). */
export const meAddRpc = defineRpc({ name: "learning.me.add", input: z.strictObject({ address: meInputLine }), output: meWriteOutputSchema });
/** Removes one line from me.md. */
export const meRemoveRpc = defineRpc({ name: "learning.me.remove", input: z.strictObject({ address: meInputLine }), output: meWriteOutputSchema });
