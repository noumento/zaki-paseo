// Apply: what a learning run that succeeded found, written into his Zaki folder (BT-5g/T-0207: DRM-3, DRM-4, TTY-3,
// TTY-5). The run's session wrote only its result file; this is the only code that turns that file into his files.
//
// Order (the ticket's): (1) read the inputs and run T-0201's check; (2) the secret pass over every text field, a field
// holding a secret dropped and counted; (3) episode updates through the recorder's queue (recorder.updateLearned,
// T-0202), only for episodes the run's prompt named; (4) page texts through T-0203's replaceText, refused when a
// section or the whole page file would pass T-0203's caps; (5) proposals through T-0204's ingest; (6) every open
// episode past its close-by date (UTC) closes, with the fixed Outcome line when it has none; (7) only then the cursor.
// BT-5g/T-0214 (TTY-6): (5c) the head start's history episodes, only for the notes this run was handed, through
// head-start.ts's keep filter; then this setup's head start is marked done, even when nothing was kept (R6).
// BT-5h/T-0227 (LRN-9): a close in (3) carries the edit measure; (3b) writes the earlier-practice marks, through the
// same queue, on episodes the run was given (named, or cited on the type's page as stored before (4) writes a page).
// BT-5h/T-0228 (STY-1, STY-2): (4b) the style texts the check kept, each refused whole when it holds a secret, each
// line keeping only live ids, each section or people file written whole through T-0224's store; (4c) every run, a
// people file whose person page is gone is removed, but only on a definite not-found for that one page.
// BT-5i/T-0256 (INT-1): (4d) the questions the check kept and the answered ids, through the questions store.
// BT-5i/T-0257 (TRU-1): (4e) the trust proposals the check kept, through the trust cards store, which judges each again
// against the page read now (one step up, not dismissed, no card waiting) before it keeps a card.
//
// Fail closed first: when the forgotten chats, the episodes or the task types cannot be read, nothing is written.
// After that, a write that fails does not stop the rest (each write stands alone and is idempotent); apply finishes
// every step and refuses at the end, so the run is recorded failed and the cursor stays. A refusal whose cause is the
// data itself (an episode deleted or forgotten since, a page over a cap, a store's invalid) is a counted drop, never a
// failure, so a retry is not refused the same way every night. The answer and the log carry counts, fixed words and
// error codes only, never text from the result.
import { promises as fsp } from "node:fs";
import path from "node:path";
import { EPISODE_CAPS } from "../../shared/episodes";
import { isEpisodeId } from "../../shared/episode-id";
import { isStyleSectionText } from "../../shared/style";
import { RAW_NOTE_FIELDS } from "../../shared/gather";
import { SKILL_DRAFT_REFUSALS } from "../../shared/learned-skill";
import { addressKey, isAddressShape, type LearningAppliedCounts, type LearningAppliedDrop, LEARNING_APPLIED_COUNTS, LEARNING_APPLIED_DROPS } from "../../shared/learning-rpc";
import {
  addressProposalSchema,
  episodeUpdateSchema,
  historyEpisodeSchema,
  type LearningResult,
  pageTextSchema,
  CITATION_PATTERN,
  parseCitations,
  styleTextSchema,
  type TaskTypeProposal,
  type TrustProposal,
} from "../../shared/learning-result";
import type { BrainPageReadOutput } from "../../shared/brain-rpc";
import { isTaskNotePath } from "../../shared/tasks";
import { emptySections, MAX_TASK_TYPE_FILE_BYTES, serializeTaskTypePage, TASK_TYPE_CAPS, TASK_TYPE_SECTIONS, type TaskTypeSection, utf8Length } from "../../shared/task-types";
import type { EpisodeRecorder } from "../episodes/capture";
import { measureDraft } from "../episodes/verdict";
import { type DraftVerdict, draftVerdictSchema } from "../../shared/episodes";
import type { LearnedUpdate } from "../episodes/store";
import { redactText } from "../gather/redact";
import { errorCode, MAX_NOTE_BYTES, parseRawNote } from "../gather/notes";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { readBrainPageFile, resolveTypeFolder, type TypeFolderResolution } from "../brain/pages-read";
import { listPeopleFiles, removePeopleFile, replaceStyleSections, type StyleRefusal, writePeopleFile } from "../style/store";
import { applyQuestionResult, QUESTION_STORE_DROPS, type QuestionsApplied, type QuestionsDeps } from "../questions/store";
import type { QuestionEntry } from "../../shared/questions";
import { addTrustCards, nodeTrustCardsDeps, readLiveTrustEpisodes, TRUST_CARD_DROPS, type TrustCardsAdded, type TrustEpisodeFacts } from "../trust/cards";
import { ingestTaskTypeProposals, nodeTaskTypeProposalsDeps, TASK_TYPE_PROPOSAL_DROP_REASONS, type TaskTypeIngestResult } from "../task-types/proposals";
import { parseStyleCorrections, readCorrectionsText } from "../brain/correct";
import { nodeTaskTypeStoreDeps, readTaskType, replaceText, type TaskTypeText } from "../task-types/store";
import { type ActiveTaskType, isExactRealPath, readActiveTaskTypes } from "../tasks/ingest";
import { addressForms, checkLearningResult, LEARNING_DROP_REASONS } from "./check";
import { editMeasure } from "./edit-measure";
import { type HistoryDeps, HISTORY_DROPS, nodeHistoryDeps, ownText, writeHistoryEpisodes } from "./head-start";
import { type MeOffer, type MeRead, nodeMeDeps, offerAddresses, readMe } from "./me";
import type { LearningApplied, LearningApplyInput } from "./run";
import { type LastSuccess, type LearnedEpisodeRow, listLearnedEpisodes, readForgottenSessions, recordHeadStart, recordLastSuccess, runStartOf } from "./state";

/** DRM-4 planning note: the Outcome of an episode closed with no evidence. */
export const NOTHING_LATER = "Nothing later was found.";
/**
 * BT-5h/T-0227 (the T-0223 red-team's S4): gather keeps only the first 2,000 characters of a message's text in its note
 * (gather-skill.ts), while a Last reply holds up to 4,000, so a long draft sent unchanged would score about 0.5. When his
 * own text in the note (ownText of the text after its frontmatter) holds this many code points or more, the cut may
 * have fallen inside it, and no measure is stored (rt1 S1: a quoted thread below his text does not count). The 100
 * below 2,000 is a chosen margin for a session that counts characters loosely, not a measured one.
 */
export const EDIT_MEASURE_NOTE_MAX_CODE_POINTS = 1900;
export const INPUTS_UNREADABLE = "the learning run's inputs could not be read, so nothing was applied";
const WRITE_FAILED = "some of what the learning run found could not be written";

export interface ApplyDeps {
  /** The recorder's queue entry (T-0202 rt1 S1): never the bare store function. */
  updateLearned: EpisodeRecorder["updateLearned"];
  replaceText(root: string, slug: string, text: TaskTypeText): ReturnType<typeof replaceText>;
  readTaskType(root: string, slug: string): ReturnType<typeof readTaskType>;
  ingest(root: string, runId: string, proposals: readonly TaskTypeProposal[]): Promise<TaskTypeIngestResult>;
  readActiveTaskTypes(root: string): Promise<ActiveTaskType[] | null>;
  listEpisodes(root: string): Promise<LearnedEpisodeRow[] | null>;
  readForgotten(root: string): Promise<Set<string> | null>;
  /** A cited note's author (null when it has none); undefined when the note is not a plain file of his folder. */
  noteAuthor(root: string, notePath: string): Promise<string | null | undefined>;
  recordLastSuccess(root: string, run: LastSuccess): Promise<void>;
  /** T-0213: know-how/me.md, his addresses (DRM-5). */
  readMe(root: string): Promise<MeRead>;
  /** T-0213: hands the run's checked address proposal to his card (TTY-6). */
  offerAddresses(root: string, runId: string, proposal: { addresses: readonly string[]; notes: readonly string[] }): Promise<MeOffer>;
  /** T-0214 (TTY-6): the history episodes' reads and writes. */
  history: HistoryDeps;
  /** T-0214: marks this setup's head start done (state/learning.json). */
  recordHeadStart(root: string, runId: string): Promise<void>;
  /** BT-5h/T-0228 (STY-1): T-0224's style store, and the brain reader's answers about person pages. */
  style: StyleDeps;
  /** BT-5h/T-0249 (STY-1, STY-4): know-how/corrections.md's text, "" when there is none; null when it cannot be read. */
  readCorrections(root: string): Promise<string | null>;
  /** BT-5i/T-0256 (INT-1): the questions store's one change per run; raises when the file cannot be written. */
  applyQuestions(root: string, change: { raise: readonly QuestionEntry[]; answered: readonly string[] }, deps: QuestionsDeps): Promise<QuestionsApplied>;
  /** BT-5i/T-0257 (TRU-1): the trust cards store's one change per run; raises when the file cannot be written. */
  addTrustCards(root: string, proposals: readonly TrustProposal[]): Promise<TrustCardsAdded>;
  /** BT-5i/T-0257 rt1 S1, S2: the live episodes as their files store them (measure, start); null when they cannot be read. */
  readTrustEpisodes(root: string): Promise<Map<string, TrustEpisodeFacts> | null>;
  /** BT-5i/T-0264 (TRU-6): his review of the task's prepared draft against the note he sent; null when none. */
  measureDraft(root: string, taskId: string, sentBody: string, at: string): Promise<DraftVerdict | null>;
  now(): Date;
  log(line: string): void;
}

/** BT-5h/T-0228: the style writes and the person page reads apply makes. */
export interface StyleDeps {
  replaceSections(root: string, sections: Parameters<typeof replaceStyleSections>[1]): ReturnType<typeof replaceStyleSections>;
  writePeople(root: string, slug: string, text: string): ReturnType<typeof writePeopleFile>;
  removePeople(root: string, slug: string): ReturnType<typeof removePeopleFile>;
  listPeople(root: string): ReturnType<typeof listPeopleFiles>;
  /** The real wiki/person folder, through the brain reader's one containment guard. */
  personFolder(root: string): Promise<TypeFolderResolution>;
  /** One person page, read through the brain page reader (nothing of its text is kept). */
  personPage(root: string, slug: string): Promise<BrainPageReadOutput>;
  /**
   * rt1 B1: whether nothing stands at the page's name in the real person folder: no entry equal to it in any letter
   * case, and an lstat of the exact path (a link not followed) answering ENOENT. Never throws.
   */
  pageAbsent(typeFolder: string, slug: string): Promise<"absent" | "present" | "unreadable">;
}

/** The brain's person type: a people file names wiki/person/{slug}.md (STY-1, T-0224). */
const PERSON_TYPE = "person";

export const nodeStyleDeps: StyleDeps = {
  replaceSections: (root, sections) => replaceStyleSections(root, sections),
  writePeople: (root, slug, text) => writePeopleFile(root, slug, text),
  removePeople: (root, slug) => removePeopleFile(root, slug),
  listPeople: (root) => listPeopleFiles(root),
  personFolder: (root) => resolveTypeFolder({ root, type: PERSON_TYPE }),
  personPage: (root, slug) => readBrainPageFile({ root, type: PERSON_TYPE, name: `${slug}.md`, capBytes: 0 }),
  pageAbsent: async (typeFolder, slug) => {
    const name = `${slug}.md`;
    try {
      if ((await fsp.readdir(typeFolder)).some((entry) => entry.toLowerCase() === name.toLowerCase())) return "present";
    } catch {
      return "unreadable";
    }
    try {
      await fsp.lstat(path.join(typeFolder, name));
      return "present";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unreadable";
    }
  },
};

/** Every count at zero. */
export function emptyCounts(): LearningAppliedCounts {
  const counts = Object.fromEntries(LEARNING_APPLIED_COUNTS.map((key) => [key, 0])) as Omit<LearningAppliedCounts, "dropped" | "skillRefusals">;
  return {
    ...counts,
    dropped: Object.fromEntries(LEARNING_APPLIED_DROPS.map((key) => [key, 0])) as LearningAppliedCounts["dropped"],
    skillRefusals: Object.fromEntries(SKILL_DRAFT_REFUSALS.map((key) => [key, 0])) as NonNullable<LearningAppliedCounts["skillRefusals"]>,
  };
}

/** A raw note's author, read only at a note path, inside the real Zaki folder, from a plain file with one name. */
export async function readNoteAuthor(root: string, notePath: string, fs: StoreFs = nodeStoreFs): Promise<string | null | undefined> {
  if (!isTaskNotePath(notePath)) return undefined;
  const parts = notePath.split("/");
  try {
    const folder = path.join(root, ...parts.slice(0, 3));
    if (!isExactRealPath(await fs.realpath(root), parts.slice(0, 3), await fs.realpath(folder))) return undefined;
    const read = await fs.readFileNoFollow(path.join(folder, parts[3]), MAX_NOTE_BYTES);
    if (!read.isFile || read.nlink !== 1 || read.bytes.length > MAX_NOTE_BYTES) return undefined;
    const parsed = parseRawNote(read.bytes.toString("utf8"));
    if (!parsed.ok) return undefined;
    const author = parsed.fields[RAW_NOTE_FIELDS.author];
    return typeof author === "string" && author.trim() !== "" ? author : null;
  } catch {
    return undefined;
  }
}

/**
 * LRN-9 (2), T-0227 (lifted for BT-5h/T-0229's card, unchanged in behaviour): the body of the first of `notes`, in
 * order, that reads through the history note reader, whose author on that same read is his, and that he sent at or
 * after the episode `started`; null when none. A note that cannot be read, or has no date that parses, is passed over.
 */
export async function findHisSentNote(
  root: string,
  notes: readonly string[],
  started: string,
  isHisAuthor: (author: string | null | undefined) => boolean,
  readNote: HistoryDeps["readNote"],
): Promise<string | null> {
  return (await findHisSent(root, notes, started, isHisAuthor, readNote))?.body ?? null;
}

/** T-0264: findHisSentNote's note, with its date as an ISO-8601 instant (the draft verdict's time). */
export async function findHisSent(
  root: string,
  notes: readonly string[],
  started: string,
  isHisAuthor: (author: string | null | undefined) => boolean,
  readNote: HistoryDeps["readNote"],
): Promise<{ body: string; sent: string } | null> {
  const startedMs = Date.parse(started);
  for (const note of notes) {
    let read: Awaited<ReturnType<HistoryDeps["readNote"]>>;
    try {
      read = await readNote(root, note);
    } catch {
      continue;
    }
    if (read === undefined || !isHisAuthor(read.fields[RAW_NOTE_FIELDS.author])) continue;
    const sent = Date.parse(read.fields[RAW_NOTE_FIELDS.date] ?? "");
    // A date that does not parse is NaN, which is never at or after the start.
    if (!(sent >= startedMs)) continue;
    return { body: read.body, sent: new Date(sent).toISOString() };
  }
  return null;
}

/** The running plugin's dependencies: the recorder's own queue entry, the real stores, one clock. */
export function nodeApplyDeps(recorder: Pick<EpisodeRecorder, "updateLearned">, log: (line: string) => void, now: () => Date = () => new Date()): ApplyDeps {
  return {
    updateLearned: recorder.updateLearned,
    replaceText: (root, slug, text) => replaceText(root, slug, text, nodeTaskTypeStoreDeps, now),
    readTaskType: (root, slug) => readTaskType(root, slug),
    ingest: (root, runId, proposals) => ingestTaskTypeProposals(root, runId, proposals, { ...nodeTaskTypeProposalsDeps, now }),
    readActiveTaskTypes: (root) => readActiveTaskTypes(root),
    listEpisodes: (root) => listLearnedEpisodes(root),
    readForgotten: (root) => readForgottenSessions(root),
    noteAuthor: (root, notePath) => readNoteAuthor(root, notePath),
    recordLastSuccess: (root, run) => recordLastSuccess(root, run, { fs: nodeStoreFs, now }),
    readMe: (root) => readMe(root),
    offerAddresses: (root, runId, proposal) => offerAddresses(root, runId, proposal, { ...nodeMeDeps, now }),
    history: nodeHistoryDeps,
    recordHeadStart: (root, runId) => recordHeadStart(root, runId, { fs: nodeStoreFs, now }),
    style: nodeStyleDeps,
    readCorrections: (root) => readCorrectionsText(root),
    applyQuestions: (root, change, questionsDeps) => applyQuestionResult(root, change, questionsDeps),
    addTrustCards: (root, proposals) => addTrustCards(root, proposals, { ...nodeTrustCardsDeps, now }),
    readTrustEpisodes: (root) => readLiveTrustEpisodes(root),
    measureDraft: (root, taskId, sentBody, at) => measureDraft(root, taskId, sentBody, at),
    now,
    log,
  };
}

const hasSecret = (text: string) => redactText(text).count > 0;

/** Every note path the result cites, from entries that parse; the check reads their authors from this map. */
function citedNotes(result: LearningResult): string[] {
  const notes = new Set<string>();
  for (const entry of result.episode_updates) {
    const parsed = episodeUpdateSchema.safeParse(entry);
    if (parsed.success) for (const note of parsed.data.outcome?.notes ?? []) notes.add(note);
  }
  for (const entry of result.page_texts) {
    const parsed = pageTextSchema.safeParse(entry);
    if (parsed.success) for (const line of parsed.data.text.split("\n")) for (const id of parseCitations(line) ?? []) if (isTaskNotePath(id)) notes.add(id);
  }
  // T-0228 (the T-0226 gap): a style line citing his note is kept only when its author is read here.
  for (const entry of result.style_texts ?? []) {
    const parsed = styleTextSchema.safeParse(entry);
    if (parsed.success) for (const line of parsed.data.text.split("\n")) for (const id of parseCitations(line) ?? []) if (isTaskNotePath(id)) notes.add(id);
  }
  const addresses = addressProposalSchema.safeParse(result.addresses);
  if (addresses.success) for (const note of addresses.data.notes) notes.add(note);
  for (const entry of result.history_episodes) {
    const parsed = historyEpisodeSchema.safeParse(entry);
    if (parsed.success) for (const note of [parsed.data.note, parsed.data.answers]) if (note !== null) notes.add(note);
  }
  return [...notes];
}

/** DRM-4's outcome as an episode keeps it: fixed labels around the run's two texts and its note paths. */
function outcomeText(outcome: { happened: string; difference: string; notes: readonly string[] }): string {
  return `What happened: ${outcome.happened}\n\nDifference from the chat: ${outcome.difference}\n\nNotes: ${outcome.notes.length === 0 ? "none" : outcome.notes.join(", ")}`;
}

/** A checked page text as TTY-1 sections and the episodes its lines cite; null when a line stands before any heading or a heading repeats. */
function toSections(text: string): TaskTypeText | null {
  const sections = emptySections();
  const bodies = new Map<TaskTypeSection, string[]>();
  let current: TaskTypeSection | null = null;
  for (const line of text.split("\n")) {
    const heading = TASK_TYPE_SECTIONS.find((section) => line === `## ${section}`);
    if (heading !== undefined) {
      if (bodies.has(heading)) return null;
      bodies.set(heading, []);
      current = heading;
    } else if (current === null) {
      if (line.trim() !== "") return null;
    } else {
      bodies.get(current)?.push(line);
    }
  }
  const episodes = new Set<string>();
  for (const [heading, lines] of bodies) {
    while (lines.length > 0 && lines[0].trim() === "") lines.shift();
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
    sections[heading] = lines.join("\n");
    for (const line of lines) for (const id of parseCitations(line) ?? []) if (isEpisodeId(id)) episodes.add(id);
  }
  return { sections, episodes: [...episodes] };
}

/** DRM-3, DRM-4, TTY-3, TTY-5: writes what the check kept, closes past-due episodes, then moves the cursor. */
export async function applyLearning(input: LearningApplyInput, deps: ApplyDeps): Promise<LearningApplied> {
  const { zakiFolder: root, runId, result } = input;
  const forgotten = await deps.readForgotten(root);
  const rows = forgotten === null ? null : await deps.listEpisodes(root);
  const active = rows === null ? null : await deps.readActiveTaskTypes(root);
  if (forgotten === null || rows === null || active === null) {
    deps.log(`zaki-paseo: learning run ${runId} applied nothing: its inputs could not be read`);
    return { ok: false, reason: INPUTS_UNREADABLE };
  }
  // DRM-5, TTY-6 (T-0213): only the addresses he confirmed in know-how/me.md are him. A me.md that cannot be read
  // counts as none (the orchestrator's R6): fewer notes count as his, and the run is not failed every night for it.
  const me = await deps.readMe(root);
  if (me.state === "unreadable") deps.log(`zaki-paseo: learning run ${runId} counted no note as his: know-how/me.md cannot be read`);
  const hisAddresses = me.state === "present" ? me.addresses : [];
  const his = new Set(hisAddresses.map(addressKey));
  const noteAuthors = new Map<string, string | null>();
  for (const note of citedNotes(result)) {
    const author = await deps.noteAuthor(root, note);
    if (author !== undefined) noteAuthors.set(note, author);
  }
  // BT-5h/T-0249 (STY-1, STY-4): a style line citing his correction is checked against the corrections file as read
  // now, and only when the run wrote a style text. Unreadable keeps every text citing a correction out (the old one stays).
  const correctionsText = (result.style_texts ?? []).length === 0 ? "" : await deps.readCorrections(root);
  const trustEpisodes = (result.trust_proposals ?? []).length === 0 ? null : await deps.readTrustEpisodes(root);
  if (correctionsText === null) deps.log(`zaki-paseo: learning run ${runId} wrote no style text citing a correction: the corrections file cannot be read`);
  const check = checkLearningResult(result, {
    episodes: new Map(rows.map((row) => [row.id, row.session])),
    forgottenSessions: forgotten,
    noteAuthors,
    hisAddresses: new Set(hisAddresses),
    activeTaskTypes: new Set(active.map((type) => type.slug)),
    taskTypeSections: TASK_TYPE_SECTIONS,
    // BT-5h/T-0229 (T-0226 rt1 S2): the due list the request printed, carried here as that same value, never worked
    // out again; with the active task types' parents read when it was. None given keeps no skill draft.
    skillDraftsDue: input.skillDraftsDue ?? [],
    taskTypeParents: input.taskTypeParents ?? new Map(),
    // T-0227: each episode's tag as stored before this run writes anything, so a tag this run gives never counts.
    episodeTaskTypes: new Map(rows.map((row) => [row.id, row.taskType])),
    styleCorrections: correctionsText === null ? null : parseStyleCorrections(correctionsText),
    // BT-5i/T-0257 (TRU-1; rt1 S1, S2): each live episode's status, earlier-practice mark, stored edit measure and start,
    // as stored before this run writes anything. Read only when the run proposed a raise; unreadable keeps none.
    episodeStatuses: trustEpisodes === null ? undefined : new Map([...trustEpisodes].map(([id, e]) => [id, { status: e.status, earlierPractice: e.earlierPractice !== null, editMeasure: e.editMeasure, started: e.started }])),
  });

  const applied = emptyCounts();
  for (const reason of LEARNING_DROP_REASONS) applied.dropped[reason] += check.dropped[reason];
  // BT-5h/T-0229 (T-0226 rt1 N2, LRN-2 "logged and counted"): each refused draft under T-0221's fixed reason.
  applied.skillRefusals = { ...check.skillRefusals };
  // rt1 S4: a page refused whole is counted once as a page, whatever its lines counted.
  applied.dropped["page-refused"] += check.refusedPages.length;
  const drop = (reason: LearningAppliedDrop) => {
    applied.dropped[reason] += 1;
  };
  const failures: string[] = [];

  /** One episode write; true when it landed. A data-caused refusal is a drop, anything else a failure. */
  const writeEpisode = async (row: LearnedEpisodeRow, change: LearnedUpdate): Promise<boolean> => {
    let answer: Awaited<ReturnType<ApplyDeps["updateLearned"]>>;
    try {
      answer = await deps.updateLearned(root, { month: row.month, id: row.id }, change);
    } catch (error) {
      failures.push(errorCode(error));
      return false;
    }
    if (answer === "queue-full") failures.push("queue-full");
    else if (answer.ok) return true;
    else if (answer.reason === "refused") drop("forgotten");
    else if (answer.reason === "not-found") drop("gone");
    else if (answer.reason === "too-large") drop("too-large");
    else if (answer.reason === "invalid" || answer.reason === "not-an-episode" || answer.reason === "bad-shape") drop("store-refused");
    else failures.push(answer.reason);
    return false;
  };

  // T-0227 (the orchestrator's Q6 ruling): a mark may land on an episode the run named, or one its task type's page
  // cites as stored NOW, before step (4) writes any page, so a run cannot widen this by citing ids in its own page text.
  // A page that cannot be read adds nothing.
  const pageCited = new Map<string, Set<string>>();
  for (const slug of new Set(check.kept.earlierPractice.map((mark) => mark.task_type))) {
    let cited = new Set<string>();
    try {
      const page = await deps.readTaskType(root, slug);
      if (page.ok) cited = new Set(page.page.episodes);
    } catch {
      cited = new Set();
    }
    pageCited.set(slug, cited);
  }

  // (3) Episode updates: only episodes the prompt named; a field with a secret is dropped; a null tag leaves the tag.
  const byId = new Map(rows.map((row) => [row.id, row]));
  // rt1 S2: the episodes whose raw update carried an outcome, so a dropped outcome is told from one never given.
  const gaveOutcome = new Set<string>();
  for (const entry of result.episode_updates) {
    const parsed = episodeUpdateSchema.safeParse(entry);
    if (parsed.success && parsed.data.outcome !== null) gaveOutcome.add(parsed.data.episode);
  }
  // R7 (T-0213): a note a page line may still cite is one of his, by the check's own comparison of its author.
  const isHisAuthor = (author: string | null | undefined) => author !== undefined && author !== null && addressForms(author).some((form) => his.has(form));
  const isHisNote = (id: string) => isHisAuthor(noteAuthors.get(id));
  // rt1 S1: the episodes a page line may still cite: present, and not of a forgotten chat.
  const liveIds = new Set(rows.filter((row) => row.session === null || !forgotten.has(row.session)).map((row) => row.id));
  /**
   * A text's lines with each cited line keeping only its live ids (rt1 S1, R7; T-0228's cited-id check): an episode
   * that exists and whose chat is not forgotten, or a note of his. A cited line left with none is dropped and counted;
   * a line with no citation passes as it is (a heading or a blank line).
   */
  const keepLiveCitations = (text: string): string[] => {
    const kept: string[] = [];
    for (const line of text.split("\n")) {
      const ids = parseCitations(line);
      const match = CITATION_PATTERN.exec(line);
      if (ids === null || match === null) {
        kept.push(line);
        continue;
      }
      const live = ids.filter((id) => (isEpisodeId(id) ? liveIds.has(id) : isHisNote(id)));
      if (live.length === 0) drop("no-live-citation");
      else kept.push(`${match[1]} [${live.join(", ")}]`);
    }
    return kept;
  };
  const named = new Set(input.episodes);
  /**
   * LRN-9 (2), T-0227: the note an episode this run closes is measured against: the first note of his its outcome cites
   * (the orchestrator's Q2) that he sent at or after the episode started (rt1 S2), read through the history reader at a
   * checked note path, its author checked again on that same read (rt1 N1). A note that cannot be read, or has no date
   * that parses, is passed over. Null when the episode was already closed (Q4), cites no such note, or his own text in
   * it may have been cut (S4, judged on ownText's result: rt1 S1). T-0264: the draft verdict reads the same note.
   */
  const sentNoteOf = async (row: LearnedEpisodeRow, notes: readonly string[]): Promise<{ body: string; sent: string } | null> => {
    if (row.status !== "open") return null;
    const found = await findHisSent(root, notes.filter(isHisNote), row.started, isHisAuthor, (r, note) => deps.history.readNote(r, note));
    if (found === null) return null;
    if ([...ownText(found.body)].length >= EDIT_MEASURE_NOTE_MAX_CODE_POINTS) return null;
    return found;
  };
  for (const update of check.kept.episodeUpdates) {
    const row = byId.get(update.episode);
    if (!named.has(update.episode) || row === undefined) {
      drop("not-in-run");
      continue;
    }
    const change: { summary?: string; taskType?: string; outcome?: string; close?: true; editMeasure?: number; draftVerdict?: DraftVerdict } = {};
    if (hasSecret(update.summary)) drop("secret");
    else change.summary = update.summary;
    if (update.task_type !== null) change.taskType = update.task_type;
    if (update.outcome !== null) {
      const text = outcomeText(update.outcome);
      if (hasSecret(update.outcome.happened) || hasSecret(update.outcome.difference)) drop("secret");
      else if ([...text].length > EPISODE_CAPS.outcomeChars) drop("too-large");
      else change.outcome = text;
    }
    // rt1 S2: a close whose outcome was dropped stays open, so no false "nothing later" line is written.
    if (update.closed && !(gaveOutcome.has(update.episode) && change.outcome === undefined)) {
      change.close = true;
      if (change.outcome === undefined && !row.hasOutcome) change.outcome = NOTHING_LATER;
      // LRN-9 (2), T-0227: the measure goes in the same write as the close it belongs to.
      // T-0264 (TRU-6): his review of the task's prepared draft, against the same note, in the same write.
      const sent = update.outcome === null ? null : await sentNoteOf(row, update.outcome.notes);
      if (sent !== null) {
        const measure = row.lastReply === null ? null : editMeasure(row.lastReply, sent.body);
        if (measure !== null) change.editMeasure = measure;
        const draft = row.task === null ? null : await deps.measureDraft(root, row.task, sent.body, sent.sent).catch(() => null);
        // rt1 S1: a verdict the store would refuse (a note dated past the year 9999) is left out, so the close still lands.
        if (draft !== null && draftVerdictSchema.safeParse(draft).success) change.draftVerdict = draft;
      }
    }
    if (Object.keys(change).length === 0) continue;
    if (await writeEpisode(row, change)) {
      applied.episodesUpdated += 1;
      if (change.close === true) applied.episodesClosed += 1;
      if (change.editMeasure !== undefined) applied.editMeasured += 1;
    }
  }

  // (3b) LRN-9 (3), T-0227: the check kept each mark only for a live episode whose stored tag is the named active type.
  // It is written as today's UTC date, only on an episode the run was given; the store keeps a date already there.
  const markedOn = deps.now().toISOString().slice(0, 10);
  for (const mark of check.kept.earlierPractice) {
    const row = byId.get(mark.episode);
    const given = named.has(mark.episode) || (pageCited.get(mark.task_type)?.has(mark.episode) ?? false);
    if (!given || row === undefined) {
      drop("not-in-run");
      continue;
    }
    // rt1 N3: an episode already marked keeps its first date; it is not rewritten or counted again.
    if (row.earlierPractice !== null) continue;
    if (await writeEpisode(row, { earlierPractice: markedOn })) applied.earlierPracticeMarked += 1;
  }

  // (4) Page texts: whole or not at all, within one section's cap, the episodes cap and the page file's cap.
  for (const page of check.kept.pages) {
    if (hasSecret(page.text)) {
      drop("secret");
      continue;
    }
    const text = toSections(keepLiveCitations(page.text).join("\n"));
    if (text === null) {
      drop("malformed");
      continue;
    }
    if (TASK_TYPE_SECTIONS.some((section) => text.sections[section].length > TASK_TYPE_CAPS.section) || text.episodes.length > TASK_TYPE_CAPS.episodes) {
      drop("too-large");
      continue;
    }
    try {
      const current = await deps.readTaskType(root, page.slug);
      if (!current.ok) {
        if (current.reason === "not-found") drop("gone");
        else if (current.reason === "not-a-task-type" || current.reason === "bad-shape") drop("store-refused");
        else failures.push(current.reason);
        continue;
      }
      const whole = { ...current.page, sections: text.sections, episodes: [...text.episodes], updated: deps.now().toISOString() };
      let fits = true;
      try {
        fits = utf8Length(serializeTaskTypePage(whole)) <= MAX_TASK_TYPE_FILE_BYTES;
      } catch {
        fits = false;
      }
      if (!fits) {
        drop("too-large");
        continue;
      }
      const written = await deps.replaceText(root, page.slug, text);
      if (written.ok) applied.pagesWritten += 1;
      else if (written.reason === "not-found") drop("gone");
      else if (written.reason === "too-large") drop("too-large");
      else if (written.reason === "invalid" || written.reason === "not-a-task-type" || written.reason === "bad-shape") drop("store-refused");
      else failures.push(written.reason);
    } catch (error) {
      failures.push(errorCode(error));
    }
  }

  /** A style store refusal: one the data causes is a counted drop (DRM-3 note (6)); any other fails the run. */
  const styleRefused = (refusal: StyleRefusal) => {
    if (refusal.reason === "invalid" || refusal.reason === "bad-shape" || refusal.reason === "not-a-style-file") drop("store-refused");
    else if (refusal.reason === "too-large" || refusal.reason === "too-many-people") drop("too-large");
    else if (refusal.reason === "no-person-page") drop("no-person-page");
    else failures.push(refusal.reason);
  };

  // (4b) STY-1, STY-2: each style text the check kept, written whole or not at all; a refusal costs only its own text.
  for (const style of check.kept.styleTexts) {
    // DRM-3, GTH-13 (T-0226 N4): a text holding a secret is refused whole, and the old section or file stays. rt1 N4:
    // the person slug is not passed through it: it must equal an existing person page's name, so it discloses nothing.
    if (hasSecret(style.text)) {
      drop("secret");
      continue;
    }
    const lines = keepLiveCitations(style.text);
    while (lines.length > 0 && lines[0] === "") lines.shift();
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    // Nothing cited left: never written, so a section is never blanked; each line was counted above. rt1 N2: no input
    // reaches this today (the check keeps a line only with a live id, by the same rule and the same note authors).
    if (lines.length === 0) continue;
    const text = lines.join("\n");
    // The store's own section rule, before the store is asked (a backstop: every line left is cited).
    if (!isStyleSectionText(text)) {
      drop("malformed");
      continue;
    }
    try {
      if (style.person === null) {
        const written = await deps.style.replaceSections(root, { [style.section]: text });
        if (written.ok) applied.styleSectionsWritten += 1;
        else styleRefused(written);
      } else {
        const written = await deps.style.writePeople(root, style.person, text);
        if (written.ok) applied.peopleFilesWritten += 1;
        else styleRefused(written);
      }
    } catch (error) {
      failures.push(errorCode(error));
    }
  }

  // (4c) T-0224 N5: every run, a people file whose person page is gone is removed (the store writes the People index
  // without it first). Only a definite answer for that one page counts as gone: the page reader says not-found, the
  // real wiki/person folder is still there, no entry in it is the page's name in any letter case, and nothing stands at
  // that exact name, not even a link (rt1 B1). Anything else keeps the file. rt1 S1: a page or folder that cannot be
  // read keeps the file and is logged by a fixed line, but does not fail the run, because that is fixed folder state
  // every nightly retry would meet again. The log names no person and no path.
  const keptLine = (why: string) => deps.log(`zaki-paseo: learning run ${runId} kept ${why}`);
  try {
    const listed = await deps.style.listPeople(root);
    if (!listed.ok) styleRefused(listed);
    // rt1 N1: with no people file there is nothing to check, so nothing is read or logged.
    else if (listed.slugs.length > 0) {
      const folder = await deps.style.personFolder(root);
      if (!folder.ok) keptLine(`every people file: the person pages folder cannot be ${folder.reason === "unreadable" ? "read" : "found"}`);
      else {
        for (const slug of listed.slugs) {
          // Each person stands alone: a throw for one never stops the others.
          try {
            const page = await deps.style.personPage(root, slug);
            if (page.ok) continue;
            if (page.reason === "unreadable") {
              keptLine("a people file: its person page cannot be read");
              continue;
            }
            if (page.reason !== "not-found") continue;
            // The page reader also answers not-found for a folder gone since: the folder is asked again first.
            const again = await deps.style.personFolder(root);
            if (!again.ok) {
              keptLine(`every people file: the person pages folder cannot be ${again.reason === "unreadable" ? "read" : "found"}`);
              break;
            }
            const absent = await deps.style.pageAbsent(again.typeFolder, slug);
            if (absent !== "absent") {
              keptLine(absent === "present" ? "a people file: a file stands at its person page's name" : "a people file: its person page cannot be read");
              continue;
            }
            const removed = await deps.style.removePeople(root, slug);
            if (!removed.ok) styleRefused(removed);
            else if (removed.removed) applied.peopleFilesRemoved += 1;
          } catch (error) {
            failures.push(errorCode(error));
          }
        }
      }
    }
  } catch (error) {
    failures.push(errorCode(error));
  }

  // (4d) INT-1, DRM-3 (BT-5i/T-0256): the questions the check kept on a live episode, each holding a secret dropped and
  // counted (never written masked), and the answered ids, in one change through the questions store, which applies the
  // caps. A file that cannot be read keeps its bytes and costs only the questions, counted, with one fixed line: it is
  // folder state every nightly retry would meet again, so it does not fail the run. A thrown write is a failure.
  const raise = check.kept.questions.filter((question) => {
    if (!hasSecret(question.text)) return true;
    drop("secret");
    return false;
  });
  if (raise.length > 0 || check.kept.questionUpdates.length > 0) {
    try {
      const changed = await deps.applyQuestions(root, { raise, answered: check.kept.questionUpdates }, { live: liveIds, now: deps.now() });
      if (!changed.ok) {
        applied.dropped["questions-unreadable"] += raise.length + check.kept.questionUpdates.length;
        deps.log(`zaki-paseo: learning run ${runId} kept no question: the questions file cannot be read`);
      } else {
        applied.questionsRaised += changed.raised;
        applied.questionsAnswered += changed.answered;
        for (const reason of QUESTION_STORE_DROPS) applied.dropped[reason] += changed.dropped[reason];
      }
    } catch (error) {
      failures.push(errorCode(error));
    }
  }

  // (4e) TRU-1 (BT-5i/T-0257): the trust proposals the check kept, judged again by the cards store against each page
  // as it is now. A cards file that cannot be read keeps its bytes and costs only the proposals, counted, with one fixed
  // line: folder state every nightly retry would meet again, so it does not fail the run. A thrown write is a failure.
  if (check.kept.trustProposals.length > 0) {
    try {
      const added = await deps.addTrustCards(root, check.kept.trustProposals);
      if (!added.ok) {
        applied.dropped["trust-cards-unreadable"] += check.kept.trustProposals.length;
        deps.log(`zaki-paseo: learning run ${runId} kept no trust card: the trust cards file cannot be read`);
      } else {
        applied.trustCardsKept += added.kept;
        for (const reason of TRUST_CARD_DROPS) applied.dropped[reason] += added.dropped[reason];
      }
    } catch (error) {
      failures.push(errorCode(error));
    }
  }

  // (5) Proposals: only through T-0204's ingest, which drops a taken name, a repeat and a secret, and caps the cards.
  if (check.kept.proposals.length > 0) {
    try {
      const ingested = await deps.ingest(root, runId, check.kept.proposals);
      if (ingested.ok) {
        applied.cardsKept += ingested.kept;
        for (const reason of TASK_TYPE_PROPOSAL_DROP_REASONS) applied.dropped[`card-${reason}`] += ingested.dropped[reason];
      } else {
        failures.push(ingested.reason);
      }
    } catch (error) {
      failures.push(errorCode(error));
    }
  }

  // (5b) TTY-6 (T-0213): his addresses as the run proposes them, each in an allowed shape and holding no secret, wait
  // for his card. A me.md in any state, or a proposal already waiting, keeps them out; a disk error fails the run.
  if (check.kept.addresses !== null) {
    const addresses = check.kept.addresses.addresses.filter((address) => {
      const ok = isAddressShape(address) && !hasSecret(address);
      if (!ok) drop("address-refused");
      return ok;
    });
    if (addresses.length > 0) {
      const offered = await deps.offerAddresses(root, runId, { addresses, notes: check.kept.addresses.notes });
      if (!offered.ok) failures.push(offered.code);
      else if (offered.outcome === "stored") applied.addressesProposed += 1;
      else if (offered.outcome === "confirmed") drop("me-confirmed");
      else if (offered.outcome === "pending") drop("me-pending");
      else if (offered.outcome === "me-unreadable") drop("me-unreadable");
      else drop("me-proposal-unreadable");
    }
  }

  // (5c) TTY-6 (T-0214): the head start's history episodes. A run handed no head-start note keeps none of them; a run
  // that was handed some marks this setup's head start done once its history writes all landed, kept or not (R6).
  if (input.headStartNotes.length === 0) {
    applied.dropped["not-in-run"] += check.kept.history.length;
  } else {
    let history: Awaited<ReturnType<typeof writeHistoryEpisodes>> | null = null;
    try {
      history = await writeHistoryEpisodes(root, check.kept.history, input.headStartNotes, deps.history);
    } catch (error) {
      failures.push(errorCode(error));
    }
    if (history !== null) {
      applied.historyWritten += history.written;
      for (const reason of HISTORY_DROPS) applied.dropped[reason] += history.dropped[reason];
      failures.push(...history.failures);
      if (history.failures.length === 0) {
        try {
          await deps.recordHeadStart(root, runId);
        } catch (error) {
          failures.push(errorCode(error));
        }
      }
    }
  }

  // (6) DRM-4: every open episode past its close-by date (a UTC date; one due today stays open) closes now.
  const today = deps.now().toISOString().slice(0, 10);
  const fresh = await deps.listEpisodes(root);
  if (fresh === null) failures.push("episodes-unreadable");
  else {
    for (const row of fresh) {
      if (row.status !== "open" || !(row.closeBy < today)) continue;
      if (await writeEpisode(row, row.hasOutcome ? { close: true } : { close: true, outcome: NOTHING_LATER })) applied.pastDueClosed += 1;
    }
  }

  // (7) The cursor moves only after every step wrote what it had to.
  if (failures.length === 0) {
    const startedAt = runStartOf(runId);
    if (startedAt === null) failures.push("bad-run-id");
    else {
      try {
        await deps.recordLastSuccess(root, { runId, startedAt });
      } catch (error) {
        failures.push(errorCode(error));
      }
    }
  }

  const summary = [
    ...LEARNING_APPLIED_COUNTS.map((key) => `${key}=${applied[key]}`),
    ...LEARNING_APPLIED_DROPS.filter((key) => applied.dropped[key] > 0).map((key) => `dropped.${key}=${applied.dropped[key]}`),
    ...SKILL_DRAFT_REFUSALS.filter((key) => check.skillRefusals[key] > 0).map((key) => `skill-refused.${key}=${check.skillRefusals[key]}`),
  ];
  deps.log(`zaki-paseo: learning run ${runId} applied ${summary.join(" ")}${failures.length > 0 ? ` failed=${failures.join(",")}` : ""}`);
  // BT-5h/T-0229: the kept drafts go back to the runner, which tries one in a dry run after the record is finished.
  const drafts = check.kept.skillDrafts.length === 0 ? {} : { drafts: check.kept.skillDrafts };
  return failures.length === 0 ? { ok: true, applied, ...drafts } : { ok: false, reason: `${WRITE_FAILED} (${failures[0]})`, applied, ...drafts };
}
