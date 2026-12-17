// BT-5i/T-0256 (INT-1, LRN-9 (3)): the question format and the read-time drop. Synthetic values only.
import { describe, expect, it } from "vitest";
import { currentQuestions, questionEntrySchema, questionId, questionIdSchema, QUESTION_REASONS, questionsFileSchema, type StoredQuestion, storedQuestionSchema } from "./questions";

const LIVE = "e-00000000000a";
const LIVE_2 = "e-00000000000b";
const DEAD = "e-00000000000f";
const NOW = new Date("2026-12-31T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

const stored = (episode: string, raised: string, more: Partial<StoredQuestion> = {}): StoredQuestion => ({
  id: questionId(episode, "disagree"),
  episode,
  reason: "disagree",
  task_type: null,
  text: `On ${episode} you sent the quote first: is that how you always want it?`,
  raised,
  asked: null,
  ...more,
});

describe("a question rests on its reason and its episode (INT-1, LRN-9 (3))", () => {
  it("QUESTION_REASONS are exactly the five INT-1 and LRN-9 (3) name, in order", () => {
    expect(QUESTION_REASONS).toEqual(["disagree", "no-reason", "new-type", "missing-middle", "newer-practice"]);
  });

  it("questionEntrySchema accepts each of the five reasons and refuses a sixth", () => {
    const entry = (reason: string) => ({ episode: LIVE, reason, task_type: "quote-follow-up", text: "Is that how you always want it?" });
    expect([...QUESTION_REASONS, "curious"].map((reason) => questionEntrySchema.safeParse(entry(reason)).success)).toEqual([true, true, true, true, true, false]);
  });

  it("questionEntrySchema refuses each bad field beside a good control", () => {
    const good = { episode: LIVE, reason: "newer-practice", task_type: null, text: "Is that how you always want it?" };
    const rows = [
      good,
      { ...good, episode: "e-short" },
      { ...good, task_type: "Not A Slug" },
      { ...good, task_type: "claude" },
      { ...good, text: "" },
      { ...good, text: " padded" },
      { ...good, text: "two\nlines" },
      { ...good, text: "a\u0007bell" },
      { ...good, text: "hidden\u200bspace" },
      { ...good, text: "bidi\u202eturn" },
      { ...good, text: "x".repeat(401) },
      { ...good, text: "x".repeat(400) },
      { ...good, extra: true },
    ];
    expect(rows.map((row) => questionEntrySchema.safeParse(row).success)).toEqual([true, false, false, false, false, false, false, false, false, false, false, true, false]);
  });

  it("questionId is q-{episode}-{reason} and the id schema accepts only that shape", () => {
    expect([questionId(LIVE, "missing-middle"), ...["q-e-00000000000a-missing-middle", "q-e-00000000000a-curious", "q-e-0000000000-disagree", "e-00000000000a"].map((id) => questionIdSchema.safeParse(id).success)]).toEqual([
      "q-e-00000000000a-missing-middle",
      true,
      false,
      false,
      false,
    ]);
  });

  it("storedQuestionSchema refuses a question whose id is not its own episode and reason", () => {
    const own = stored(LIVE, ago(DAY));
    expect([storedQuestionSchema.safeParse(own).success, storedQuestionSchema.safeParse({ ...own, id: questionId(LIVE_2, "disagree") }).success]).toEqual([true, false]);
  });

  it("questionsFileSchema refuses an eighth question and a repeated one, and accepts seven", () => {
    const seven = ["a", "b", "c", "d", "e", "1", "2"].map((c) => stored(`e-00000000000${c}`, ago(DAY)));
    const file = (questions: StoredQuestion[]) => ({ schema: 1, questions, ledger: [] });
    expect([seven, [...seven, stored("e-000000000003", ago(DAY))], [seven[0], seven[0]]].map((q) => questionsFileSchema.safeParse(file(q)).success)).toEqual([true, false, false]);
  });
});

describe("currentQuestions drops what no longer stands (INT-1)", () => {
  it("currentQuestions drops a question raised over 30 days ago and keeps one raised 29 days ago", () => {
    const old = stored(LIVE, ago(30 * DAY + 1000));
    const recent = stored(LIVE_2, ago(29 * DAY));
    expect(currentQuestions([old, recent], new Set([LIVE, LIVE_2]), NOW)).toEqual([recent]);
  });

  it("currentQuestions drops a question whose episode is not live and keeps its live sibling", () => {
    const dead = stored(DEAD, ago(DAY));
    const live = stored(LIVE, ago(DAY));
    expect(currentQuestions([dead, live], new Set([LIVE]), NOW)).toEqual([live]);
  });

  it("currentQuestions drops an asked question past 30 days too", () => {
    const asked = stored(LIVE, ago(31 * DAY), { asked: { session: "s-1", at: ago(20 * DAY) } });
    const open = stored(LIVE_2, ago(DAY));
    expect(currentQuestions([asked, open], new Set([LIVE, LIVE_2]), NOW)).toEqual([open]);
  });
});
