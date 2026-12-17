// state/questions.json, the questions the learning run raised (BT-5i/T-0256: INT-1, DRM-3, LRN-9 (3)).
// Read and written through the connector store's state-file helpers: a plain file with one name in the Zaki folder's
// own state/ folder, at most 256 KiB, written whole. Every change runs one at a time per folder in this process and
// reads the file again inside its turn. A file that cannot be read answers ok: false and is never rewritten.
// Every read drops what is no longer standing (shared/questions.ts currentQuestions); a write persists that drop.
import { type ConnectorsStoreDeps, readStateFile, writeStateFile } from "../connectors/store";
import { readLiveEpisodeIds } from "../learning/state";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { currentQuestions, EMPTY_QUESTIONS_FILE, type QuestionEntry, questionId, QUESTION_CAPS, QUESTIONS_FILE, type QuestionsFile, questionsFileSchema, type StoredQuestion } from "../../shared/questions";

export const MAX_QUESTIONS_FILE_BYTES = 256 * 1024;

/** What a read or a change needs besides the folder: the live episode ids, the clock, the file system. */
export interface QuestionsDeps {
  /** The ids of the episodes that exist and whose chat is not forgotten. */
  live: ReadonlySet<string>;
  now: Date;
  fs?: StoreFs;
}

export type QuestionsRead = { ok: true; questions: StoredQuestion[] } | { ok: false };

/** The store's counted drops (INT-1). */
export const QUESTION_STORE_DROPS = ["over-question-cap", "question-repeat", "unknown-question"] as const;
export type QuestionStoreDrop = (typeof QUESTION_STORE_DROPS)[number];

export type QuestionsApplied = { ok: true; raised: number; answered: number; dropped: Record<QuestionStoreDrop, number> } | { ok: false };

/** The whole file as read, or null when it cannot be read; the empty file when there is none. */
async function readFile(zakiFolder: string, fs: StoreFs): Promise<QuestionsFile | null> {
  const read = await readStateFile(zakiFolder, QUESTIONS_FILE, MAX_QUESTIONS_FILE_BYTES, questionsFileSchema, fs);
  if (read.status === "no-file") return EMPTY_QUESTIONS_FILE;
  return read.status === "valid" ? read.value : null;
}

const writers = new Map<string, Promise<void>>();
/** One change at a time per folder in this process; each waits for the one before it. */
function oneWriter<T>(zakiFolder: string, work: () => Promise<T>): Promise<T> {
  const before = writers.get(zakiFolder) ?? Promise.resolve();
  const mine = before.then(work, work);
  const settled = mine.then(
    () => {},
    () => {},
  );
  writers.set(zakiFolder, settled);
  void settled.then(() => {
    if (writers.get(zakiFolder) === settled) writers.delete(zakiFolder);
  });
  return mine;
}

const writeFile = (zakiFolder: string, file: QuestionsFile, deps: ConnectorsStoreDeps) =>
  writeStateFile(zakiFolder, QUESTIONS_FILE, MAX_QUESTIONS_FILE_BYTES, questionsFileSchema, file, deps);

/** INT-1: every unanswered question still standing (open: asked is null; asked: carried by an interview). */
export async function readQuestions(zakiFolder: string, deps: QuestionsDeps): Promise<QuestionsRead> {
  const file = await readFile(zakiFolder, deps.fs ?? nodeStoreFs);
  if (file === null) return { ok: false };
  return { ok: true, questions: currentQuestions(file.questions, deps.live, deps.now) };
}

/** As readQuestions, reading the live episode ids itself; ok: false when they cannot be read. For T-0259 and the request. */
export async function readOpenQuestions(zakiFolder: string, now: Date = new Date(), fs: StoreFs = nodeStoreFs): Promise<QuestionsRead> {
  const live = await readLiveEpisodeIds(zakiFolder, { fs });
  if (live === null) return { ok: false };
  return readQuestions(zakiFolder, { live, now, fs });
}

/**
 * INT-2 (T-0259): marks the named questions asked in `session`; only a question that is open now is marked, and an
 * id the file does not hold changes nothing. Raises when the file cannot be written.
 */
export function markQuestionsAsked(zakiFolder: string, ids: readonly string[], session: string, deps: QuestionsDeps): Promise<{ ok: true; marked: number } | { ok: false }> {
  return oneWriter(zakiFolder, async () => {
    const fs = deps.fs ?? nodeStoreFs;
    const file = await readFile(zakiFolder, fs);
    if (file === null) return { ok: false as const };
    const at = deps.now.toISOString();
    let marked = 0;
    const questions = currentQuestions(file.questions, deps.live, deps.now).map((question) => {
      if (question.asked !== null || !ids.includes(question.id)) return question;
      marked += 1;
      return { ...question, asked: { session, at } };
    });
    if (marked > 0) await writeFile(zakiFolder, { ...file, questions }, { fs, now: () => deps.now });
    return { ok: true as const, marked };
  });
}

/**
 * INT-1, DRM-3: a learning run's checked questions and answered ids. Answered first: a question the file holds is
 * removed, an unknown id changes nothing and is counted. Then each new question in order: one whose id the ledger
 * holds is a repeat; one past 7 unanswered is dropped, never an older one; else kept, raised now, its id added to the
 * ledger (the oldest id leaves past its cap). Raises when the file cannot be written.
 */
export function applyQuestionResult(zakiFolder: string, change: { raise: readonly QuestionEntry[]; answered: readonly string[] }, deps: QuestionsDeps): Promise<QuestionsApplied> {
  return oneWriter(zakiFolder, async (): Promise<QuestionsApplied> => {
    const fs = deps.fs ?? nodeStoreFs;
    const file = await readFile(zakiFolder, fs);
    if (file === null) return { ok: false };
    const dropped: Record<QuestionStoreDrop, number> = { "over-question-cap": 0, "question-repeat": 0, "unknown-question": 0 };
    let questions = currentQuestions(file.questions, deps.live, deps.now);
    let answered = 0;
    for (const id of change.answered) {
      const before = questions.length;
      questions = questions.filter((question) => question.id !== id);
      if (questions.length < before) answered += 1;
      else dropped["unknown-question"] += 1;
    }
    const ledger = [...file.ledger];
    let raised = 0;
    for (const entry of change.raise) {
      const id = questionId(entry.episode, entry.reason);
      if (ledger.includes(id)) {
        dropped["question-repeat"] += 1;
        continue;
      }
      if (questions.length >= QUESTION_CAPS.open) {
        dropped["over-question-cap"] += 1;
        continue;
      }
      questions.push({ id, episode: entry.episode, reason: entry.reason, task_type: entry.task_type, text: entry.text, raised: deps.now.toISOString(), asked: null });
      ledger.push(id);
      raised += 1;
    }
    // An unknown id alone writes nothing, so the file stays byte for byte.
    if (raised > 0 || answered > 0) {
      await writeFile(zakiFolder, { schema: 1, questions, ledger: ledger.slice(-QUESTION_CAPS.ledger) }, { fs, now: () => deps.now });
    }
    return { ok: true, raised, answered, dropped };
  });
}
