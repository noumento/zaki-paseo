// BT-5i/T-0256 (INT-1, DRM-3): state/questions.json. Real temporary folders, synthetic ids and text only. Each row
// holds what the store must keep beside what it must drop, and reads the file back from disk.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type QuestionEntry, questionId, QUESTION_CAPS, QUESTIONS_FILE, type QuestionsFile, type StoredQuestion } from "../../shared/questions";
import { applyQuestionResult, markQuestionsAsked, MAX_QUESTIONS_FILE_BYTES, readQuestions } from "./store";

let tmp: string;
let zaki: string;

beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0256-questions-")));
  zaki = path.join(tmp, "Zaki");
  await fsp.mkdir(path.join(zaki, "state"), { recursive: true });
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

const NOW = new Date("2026-12-31T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
/** Episode ids e-000000000001 to e-000000000009 and so on. */
const ep = (n: number) => `e-${n.toString(16).padStart(12, "0")}`;
const EPISODES = Array.from({ length: 12 }, (_, i) => ep(i + 1));
const LIVE = new Set(EPISODES);
const deps = (more: Partial<{ live: ReadonlySet<string>; now: Date }> = {}) => ({ live: LIVE, now: NOW, ...more });

const file = () => path.join(zaki, "state", QUESTIONS_FILE);
const readBack = async (): Promise<QuestionsFile> => JSON.parse(await fsp.readFile(file(), "utf8"));
const writeRaw = (value: unknown) => fsp.writeFile(file(), JSON.stringify(value));

const entry = (episode: string, reason: QuestionEntry["reason"] = "disagree", text = `On ${episode} you sent the price first: is that how you always want it?`): QuestionEntry => ({
  episode,
  reason,
  task_type: null,
  text,
});
const stored = (episode: string, raised: string, more: Partial<StoredQuestion> = {}): StoredQuestion => ({ ...entry(episode), id: questionId(episode, "disagree"), raised, asked: null, ...more });
const ZERO = { "over-question-cap": 0, "question-repeat": 0, "unknown-question": 0 };

describe("applyQuestionResult keeps questions within the caps (INT-1)", () => {
  it("applyQuestionResult keeps a new question with the plugin's id, raised now, open, and its id in the ledger", async () => {
    const answer = await applyQuestionResult(zaki, { raise: [entry(ep(1), "newer-practice")], answered: [] }, deps());
    const id = questionId(ep(1), "newer-practice");
    expect([answer, await readBack()]).toEqual([
      { ok: true, raised: 1, answered: 0, dropped: ZERO },
      { schema: 1, questions: [{ ...entry(ep(1), "newer-practice"), id, raised: NOW.toISOString(), asked: null }], ledger: [id] },
    ]);
  });

  it("applyQuestionResult drops the 8th unanswered question and counts it, never an older one", async () => {
    const seven = EPISODES.slice(0, 7).map((e, i) => stored(e, ago((10 - i) * DAY), i === 0 ? { asked: { session: "s-1", at: ago(DAY) } } : {}));
    await writeRaw({ schema: 1, questions: seven, ledger: seven.map((q) => q.id) });
    const answer = await applyQuestionResult(zaki, { raise: [entry(ep(8))], answered: [] }, deps());
    expect([answer, (await readBack()).questions]).toEqual([{ ok: true, raised: 0, answered: 0, dropped: { ...ZERO, "over-question-cap": 1 } }, seven]);
  });

  it("applyQuestionResult keeps new questions up to 7 and drops the rest in result order", async () => {
    const five = EPISODES.slice(0, 5).map((e) => stored(e, ago(DAY)));
    await writeRaw({ schema: 1, questions: five, ledger: five.map((q) => q.id) });
    const answer = await applyQuestionResult(zaki, { raise: [entry(ep(6)), entry(ep(7)), entry(ep(8))], answered: [] }, deps());
    expect([answer, (await readBack()).questions.map((q) => q.episode)]).toEqual([
      { ok: true, raised: 2, answered: 0, dropped: { ...ZERO, "over-question-cap": 1 } },
      [...EPISODES.slice(0, 5), ep(6), ep(7)],
    ]);
  });

  it("applyQuestionResult counts a question gone at read as room: a 31-day-old one leaves, a new one is kept", async () => {
    const old = stored(ep(1), ago(31 * DAY));
    const six = EPISODES.slice(1, 7).map((e) => stored(e, ago(DAY)));
    await writeRaw({ schema: 1, questions: [old, ...six], ledger: [old.id, ...six.map((q) => q.id)] });
    const answer = await applyQuestionResult(zaki, { raise: [entry(ep(8))], answered: [] }, deps());
    expect([answer, (await readBack()).questions.map((q) => q.episode)]).toEqual([{ ok: true, raised: 1, answered: 0, dropped: ZERO }, [...EPISODES.slice(1, 7), ep(8)]]);
  });

  it("applyQuestionResult never raises the same episode and reason twice: one already in the ledger, answered since, is a repeat", async () => {
    const answeredId = questionId(ep(1), "disagree");
    await writeRaw({ schema: 1, questions: [], ledger: [answeredId] });
    const answer = await applyQuestionResult(zaki, { raise: [entry(ep(1)), entry(ep(1), "no-reason")], answered: [] }, deps());
    expect([answer, (await readBack()).questions.map((q) => q.id)]).toEqual([{ ok: true, raised: 1, answered: 0, dropped: { ...ZERO, "question-repeat": 1 } }, [questionId(ep(1), "no-reason")]]);
  });

  it("applyQuestionResult keeps one when the same episode and reason comes twice in one change", async () => {
    const answer = await applyQuestionResult(zaki, { raise: [entry(ep(1)), entry(ep(1), "disagree", "Another wording of it?")], answered: [] }, deps());
    expect([answer, (await readBack()).questions.map((q) => q.text)]).toEqual([{ ok: true, raised: 1, answered: 0, dropped: { ...ZERO, "question-repeat": 1 } }, [entry(ep(1)).text]]);
  });

  it("applyQuestionResult trims the oldest ledger id once the ledger is full", async () => {
    const ledger = Array.from({ length: QUESTION_CAPS.ledger }, (_, i) => questionId(ep(1000 + i), "disagree"));
    await writeRaw({ schema: 1, questions: [], ledger });
    await applyQuestionResult(zaki, { raise: [entry(ep(1))], answered: [] }, deps());
    const back = (await readBack()).ledger;
    expect([back.length, back[0], back.at(-1)]).toEqual([QUESTION_CAPS.ledger, ledger[1], questionId(ep(1), "disagree")]);
  });
});

describe("question_updates can only remove a question (INT-1)", () => {
  it("applyQuestionResult removes an answered question it holds and keeps its id in the ledger", async () => {
    const a = stored(ep(1), ago(DAY), { asked: { session: "s-1", at: ago(DAY) } });
    const b = stored(ep(2), ago(DAY));
    await writeRaw({ schema: 1, questions: [a, b], ledger: [a.id, b.id] });
    const answer = await applyQuestionResult(zaki, { raise: [], answered: [a.id] }, deps());
    expect([answer, await readBack()]).toEqual([{ ok: true, raised: 0, answered: 1, dropped: ZERO }, { schema: 1, questions: [b], ledger: [a.id, b.id] }]);
  });

  it("applyQuestionResult changes nothing for an id it does not hold, and counts it", async () => {
    const a = stored(ep(1), ago(DAY));
    await writeRaw({ schema: 1, questions: [a], ledger: [a.id] });
    const before = await fsp.readFile(file(), "utf8");
    const answer = await applyQuestionResult(zaki, { raise: [], answered: [questionId(ep(9), "disagree")] }, deps());
    expect([answer, await fsp.readFile(file(), "utf8")]).toEqual([{ ok: true, raised: 0, answered: 0, dropped: { ...ZERO, "unknown-question": 1 } }, before]);
  });

  it("an update never adds a question: an id the ledger holds but the file does not is unknown, and nothing is raised", async () => {
    const goneId = questionId(ep(3), "disagree");
    await writeRaw({ schema: 1, questions: [], ledger: [goneId] });
    const answer = await applyQuestionResult(zaki, { raise: [], answered: [goneId] }, deps());
    expect([answer, (await readBack()).questions]).toEqual([{ ok: true, raised: 0, answered: 0, dropped: { ...ZERO, "unknown-question": 1 } }, []]);
  });
});

describe("readQuestions drops what no longer stands (INT-1)", () => {
  it("readQuestions leaves out a 31-day-old question and keeps a 29-day-old one", async () => {
    const old = stored(ep(1), ago(31 * DAY));
    const recent = stored(ep(2), ago(29 * DAY));
    await writeRaw({ schema: 1, questions: [old, recent], ledger: [old.id, recent.id] });
    expect(await readQuestions(zaki, deps())).toEqual({ ok: true, questions: [recent] });
  });

  it("readQuestions leaves out a question whose episode was forgotten or removed since it was raised", async () => {
    const a = stored(ep(1), ago(DAY));
    const b = stored(ep(2), ago(DAY));
    await writeRaw({ schema: 1, questions: [a, b], ledger: [a.id, b.id] });
    expect(await readQuestions(zaki, deps({ live: new Set([ep(2)]) }))).toEqual({ ok: true, questions: [b] });
  });

  it("readQuestions answers no questions when there is no file", async () => {
    expect(await readQuestions(zaki, deps())).toEqual({ ok: true, questions: [] });
  });
});

describe("a questions file that cannot be read is never rewritten (INT-1, fail closed)", () => {
  const cases: [string, () => Promise<void>][] = [
    ["not JSON", () => fsp.writeFile(file(), "{ not json")],
    ["an eighth question", () => writeRaw({ schema: 1, questions: EPISODES.slice(0, 8).map((e) => stored(e, ago(DAY))), ledger: [] })],
    ["over the size cap", () => fsp.writeFile(file(), " ".repeat(MAX_QUESTIONS_FILE_BYTES + 1))],
  ];
  it.each(cases)("a file %s: readQuestions and applyQuestionResult answer ok false and the bytes stay", async (_name, arrange) => {
    await arrange();
    const before = await fsp.readFile(file());
    const answers = [await readQuestions(zaki, deps()), await applyQuestionResult(zaki, { raise: [entry(ep(9))], answered: [] }, deps())];
    expect([answers, (await fsp.readFile(file())).equals(before)]).toEqual([[{ ok: false }, { ok: false }], true]);
  });

  it("a linked questions file is refused and its target untouched (POSIX only: links)", async () => {
    if (process.platform === "win32") return;
    const target = path.join(tmp, "elsewhere.json");
    await fsp.writeFile(target, JSON.stringify({ schema: 1, questions: [], ledger: [] }));
    await fsp.symlink(target, file());
    const answer = await applyQuestionResult(zaki, { raise: [entry(ep(9))], answered: [] }, deps());
    expect([answer, JSON.parse(await fsp.readFile(target, "utf8"))]).toEqual([{ ok: false }, { schema: 1, questions: [], ledger: [] }]);
  });
});

describe("markQuestionsAsked marks only open questions (INT-2 for T-0259)", () => {
  it("markQuestionsAsked marks an open question with the session and time, and leaves an asked one and an unknown id alone", async () => {
    const open = stored(ep(1), ago(DAY));
    const asked = stored(ep(2), ago(DAY), { asked: { session: "s-old", at: ago(2 * DAY) } });
    const other = stored(ep(3), ago(DAY));
    await writeRaw({ schema: 1, questions: [open, asked, other], ledger: [open.id, asked.id, other.id] });
    const answer = await markQuestionsAsked(zaki, [open.id, asked.id, questionId(ep(9), "disagree")], "s-new", deps());
    expect([answer, (await readBack()).questions]).toEqual([{ ok: true, marked: 1 }, [{ ...open, asked: { session: "s-new", at: NOW.toISOString() } }, asked, other]]);
  });

  it("markQuestionsAsked answers ok false for a file it cannot read and leaves it", async () => {
    await fsp.writeFile(file(), "{ not json");
    expect([await markQuestionsAsked(zaki, [questionId(ep(1), "disagree")], "s-new", deps()), await fsp.readFile(file(), "utf8")]).toEqual([{ ok: false }, "{ not json"]);
  });
});
