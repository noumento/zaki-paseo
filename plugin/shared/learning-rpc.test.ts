// BT-5h/T-0226: the learning run record's applied register (Part M planning note: every new applied count or drop key
// is optional, so records written before BT-5h still parse). The old record below is typed out by hand in the shape
// BT-5g wrote, never built from the module under test. Synthetic values only.
import { describe, expect, it } from "vitest";
import { learningRecordSchema } from "./learning-rpc";

const BT5G_DROPPED = {
  malformed: 1,
  "no-citation": 0,
  "unknown-episode": 0,
  "forgotten-only": 0,
  "not-his-note": 0,
  "unknown-task-type": 0,
  "over-card-cap": 0,
  "second-tag": 0,
  "too-few-episodes": 0,
  "unknown-note": 0,
  secret: 0,
  "not-in-run": 0,
  forgotten: 0,
  gone: 0,
  "store-refused": 0,
  "too-large": 0,
  "page-refused": 0,
  "no-live-citation": 0,
  "address-refused": 0,
  "me-confirmed": 0,
  "me-pending": 0,
  "me-unreadable": 0,
  "me-proposal-unreadable": 0,
  "words-not-found": 0,
  "summary-quotes": 0,
  "history-exists": 0,
  "card-invalid": 0,
  "card-secret": 0,
  "card-duplicate": 0,
  "card-skipped-before": 0,
  "card-name-taken": 0,
  "card-over-card-cap": 0,
};
const RECORD = {
  job: "learning",
  runId: "20261213T030000Z-0000000a",
  status: "succeeded",
  failureReason: null,
  startedAt: "2026-12-13T03:00:00.000Z",
  endedAt: "2026-12-13T03:10:00.000Z",
  model: "claude/claude-opus-5-5",
  usage: null,
  episodes: 2,
  applied: { episodesUpdated: 2, episodesClosed: 1, pastDueClosed: 0, pagesWritten: 1, cardsKept: 0, addressesProposed: 0, historyWritten: 0, dropped: BT5G_DROPPED },
};
const NEW_KEYS = ["not-due", "skill-refused", "wrong-task-type"];

describe("the applied register's BT-5h drop keys are optional (Part M planning note)", () => {
  it("a record written before BT-5h, without the new drop keys, still parses and reads them as zero", () => {
    const parsed = learningRecordSchema.safeParse(RECORD);
    expect(parsed.success ? NEW_KEYS.map((key) => (parsed.data.applied?.dropped as Record<string, number>)[key]) : parsed.error.issues).toEqual([0, 0, 0]);
  });

  it("a record carrying the new drop keys keeps their counts, and refuses a count that is not a whole number at or above zero", () => {
    const withKeys = (value: unknown) => ({ ...RECORD, applied: { ...RECORD.applied, dropped: { ...BT5G_DROPPED, "not-due": 2, "skill-refused": 1, "wrong-task-type": value } } });
    const kept = learningRecordSchema.safeParse(withKeys(3));
    expect([
      kept.success ? NEW_KEYS.map((key) => (kept.data.applied?.dropped as Record<string, number>)[key]) : kept.error.issues,
      learningRecordSchema.safeParse(withKeys(-1)).success,
      learningRecordSchema.safeParse(withKeys(0.5)).success,
    ]).toEqual([[2, 1, 3], false, false]);
  });

  it("an old key is still required: a record missing one is refused (control)", () => {
    const { malformed: _, ...rest } = BT5G_DROPPED;
    expect(learningRecordSchema.safeParse({ ...RECORD, applied: { ...RECORD.applied, dropped: rest } }).success).toBe(false);
  });
});

describe("BT-5h/T-0227: the applied counts editMeasured and earlierPracticeMarked are optional", () => {
  const LATER = ["editMeasured", "earlierPracticeMarked"];

  it("a record written before T-0227, without the new counts, still parses and reads them as zero", () => {
    const parsed = learningRecordSchema.safeParse(RECORD);
    expect(parsed.success ? LATER.map((key) => (parsed.data.applied as Record<string, unknown> | undefined)?.[key]) : parsed.error.issues).toEqual([0, 0]);
  });

  it("a record carrying the new counts keeps them, and refuses one that is not a whole number at or above zero", () => {
    const withCounts = (value: unknown) => ({ ...RECORD, applied: { ...RECORD.applied, editMeasured: 2, earlierPracticeMarked: value } });
    const kept = learningRecordSchema.safeParse(withCounts(3));
    expect([
      kept.success ? LATER.map((key) => (kept.data.applied as Record<string, unknown> | undefined)?.[key]) : kept.error.issues,
      learningRecordSchema.safeParse(withCounts(-1)).success,
      learningRecordSchema.safeParse(withCounts(0.5)).success,
    ]).toEqual([[2, 3], false, false]);
  });

  it("an old count is still required: a record missing one is refused (control)", () => {
    const { historyWritten: _, ...rest } = RECORD.applied;
    expect(learningRecordSchema.safeParse({ ...RECORD, applied: rest }).success).toBe(false);
  });
});

describe("BT-5h/T-0228: the style counts and the no-person-page drop are optional", () => {
  const LATER = ["styleSectionsWritten", "peopleFilesWritten", "peopleFilesRemoved"];

  it("a record written before T-0228, without the style counts or the drop, still parses and reads them as zero", () => {
    const parsed = learningRecordSchema.safeParse(RECORD);
    expect(
      parsed.success ? [...LATER.map((key) => (parsed.data.applied as Record<string, unknown> | undefined)?.[key]), (parsed.data.applied?.dropped as Record<string, unknown> | undefined)?.["no-person-page"]] : parsed.error.issues,
    ).toEqual([0, 0, 0, 0]);
  });

  it("a record carrying them keeps them, and refuses one that is not a whole number at or above zero", () => {
    const withCounts = (value: unknown) => ({
      ...RECORD,
      applied: { ...RECORD.applied, styleSectionsWritten: 2, peopleFilesWritten: 1, peopleFilesRemoved: value, dropped: { ...RECORD.applied.dropped, "no-person-page": 4 } },
    });
    const kept = learningRecordSchema.safeParse(withCounts(3));
    expect([
      kept.success ? [...LATER.map((key) => (kept.data.applied as Record<string, unknown> | undefined)?.[key]), (kept.data.applied?.dropped as Record<string, unknown> | undefined)?.["no-person-page"]] : kept.error.issues,
      learningRecordSchema.safeParse(withCounts(-1)).success,
      learningRecordSchema.safeParse(withCounts(0.5)).success,
    ]).toEqual([[2, 1, 3, 4], false, false]);
  });
});

describe("BT-5i/T-0256: the question counts and drops are optional (INT-1)", () => {
  const COUNTS = ["questionsRaised", "questionsAnswered"];
  const DROPS = ["over-question-cap", "question-repeat", "unknown-question", "questions-unreadable"];
  const read = (parsed: ReturnType<typeof learningRecordSchema.safeParse>) =>
    parsed.success
      ? [...COUNTS.map((key) => (parsed.data.applied as Record<string, unknown> | undefined)?.[key]), ...DROPS.map((key) => (parsed.data.applied?.dropped as Record<string, unknown> | undefined)?.[key])]
      : parsed.error.issues;

  it("a record written before T-0256 still parses and reads each question count and drop as zero", () => {
    expect(read(learningRecordSchema.safeParse(RECORD))).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("a record carrying them keeps them, and refuses a negative one", () => {
    const withCounts = (value: number) => ({
      ...RECORD,
      applied: { ...RECORD.applied, questionsRaised: 2, questionsAnswered: value, dropped: { ...RECORD.applied.dropped, "over-question-cap": 1, "question-repeat": 2, "unknown-question": 3, "questions-unreadable": 4 } },
    });
    expect([read(learningRecordSchema.safeParse(withCounts(5))), learningRecordSchema.safeParse(withCounts(-1)).success]).toEqual([[2, 5, 1, 2, 3, 4], false]);
  });
});

describe("BT-5i/T-0257: the trust card count and drops are optional (TRU-1)", () => {
  const DROPS = ["trust-not-one-step", "trust-dismissed", "trust-card-waiting", "trust-cards-unreadable"];
  const read = (parsed: ReturnType<typeof learningRecordSchema.safeParse>) =>
    parsed.success ? [(parsed.data.applied as Record<string, unknown> | undefined)?.trustCardsKept, ...DROPS.map((key) => (parsed.data.applied?.dropped as Record<string, unknown> | undefined)?.[key])] : parsed.error.issues;

  it("a record written before T-0257 still parses and reads the trust count and each drop as zero", () => {
    expect(read(learningRecordSchema.safeParse(RECORD))).toEqual([0, 0, 0, 0, 0]);
  });

  it("a record carrying them keeps them, and refuses a negative one", () => {
    const withCounts = (value: number) => ({
      ...RECORD,
      applied: { ...RECORD.applied, trustCardsKept: value, dropped: { ...RECORD.applied.dropped, "trust-not-one-step": 1, "trust-dismissed": 2, "trust-card-waiting": 3, "trust-cards-unreadable": 4 } },
    });
    expect([read(learningRecordSchema.safeParse(withCounts(5))), learningRecordSchema.safeParse(withCounts(-1)).success]).toEqual([[5, 1, 2, 3, 4], false]);
  });
});

describe("BT-5h/T-0229 (T-0226 rt1 N2): the per-reason counts of refused skill drafts are optional", () => {
  it("a record written before T-0229, without skillRefusals, still parses and has none", () => {
    const parsed = learningRecordSchema.safeParse(RECORD);
    expect(parsed.success ? (parsed.data.applied as Record<string, unknown> | undefined)?.skillRefusals : parsed.error.issues).toBeUndefined();
  });

  it("a record carrying some reasons keeps them, reads a missing reason as zero, and refuses an unknown reason or a negative count", () => {
    const withRefusals = (refusals: Record<string, unknown>) => ({ ...RECORD, applied: { ...RECORD.applied, skillRefusals: refusals } });
    const kept = learningRecordSchema.safeParse(withRefusals({ "bad-shape": 2 }));
    const refusals = kept.success ? (kept.data.applied?.skillRefusals as Record<string, number>) : {};
    expect([
      [refusals["bad-shape"], refusals["code-block"]],
      learningRecordSchema.safeParse(withRefusals({ "made-up": 1 })).success,
      learningRecordSchema.safeParse(withRefusals({ "bad-shape": -1 })).success,
    ]).toEqual([[2, 0], false, false]);
  });
});
