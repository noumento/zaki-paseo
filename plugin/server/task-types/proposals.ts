// TTY-2 (BT-5g/T-0204): task type proposals as cards, his Accept, Rename then Accept, and Not a thing, as
// onboarding keeps its suggestions (server/onboarding/suggestions.ts). The learning run's checked proposals
// (T-0201's kept TaskTypeProposal[], handed in by T-0207 with the run id) are each checked again here and dropped
// alone, counted: the proposal schema and a heading, fence and HTML-block-opener check on the sentence, the secret pass,
// a card already stored, episodes all inside a set he skipped, a name an open card or a task type page already
// holds, and the card cap per run. The kept ones are appended as open cards to state/task-type-proposals.json;
// his Not a thing adds the card's sorted episodes to state/task-type-skips.json. Only the plugin writes either
// file, whole (a temporary file, then a rename), only as a plain file with one name in the Zaki folder's own
// state/ folder by real path, and never past the reader's cap. A file it cannot use refuses every call that
// needs it and is never rewritten. Every change to either file runs one at a time in this process.
//
// Accept is two-phase so a card makes at most one page: the card is marked "accepting" before the page is
// written, then "accepted". An accepting card is never listed, accepted or skipped again. The accepted loss
// (orchestrator's plan ruling R-C): a card is closed with no page when the process stops between the mark and
// the page, or when the store refuses and the card cannot be put back open. A lost card beats a second page.
//
// The cap (ruling R-A) counts every card stored with the run's id. Deferred residual: Learn now pressed several
// times in one night starts several runs, each with its own id, so each may add up to 3 cards; Learn now reads
// only episodes past the last successful run, so repeats are bounded.
import { createHash } from "node:crypto";
import path from "node:path";
import { HEADING_LINE, type TaskTypeProposal, taskTypeProposalSchema } from "../../shared/learning-result";
import {
  type OpenTaskTypeProposal,
  TASK_TYPE_PROPOSAL_REFUSALS,
  type TaskTypeProposalEntry,
  type TaskTypeProposalRefusalReason,
  TASK_TYPE_PROPOSALS_FILE,
  type TaskTypeProposalsAcceptOutput,
  taskTypeProposalsAcceptRpc,
  taskTypeProposalsFileSchema,
  type TaskTypeProposalsListOutput,
  taskTypeProposalsListRpc,
  type TaskTypeProposalsSkipOutput,
  taskTypeProposalsSkipRpc,
  type TaskTypeSkipEntry,
  TASK_TYPE_SKIPS_FILE,
  taskTypeSkipsFileSchema,
  TASK_TYPE_REFUSAL_MESSAGES,
  type TASK_TYPE_STORE_REFUSALS,
} from "../../shared/task-types-rpc";
import { redactText } from "../gather/redact";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { MAX_PROPOSAL_CARDS, MIN_PROPOSAL_EPISODES } from "../learning/check";
import { readLiveEpisodeIds } from "../learning/state";
import { isRefusal, nodeStoreFs, openStateDir, type RunsStoreDeps, type StoreFs, writeWhole } from "../runs-store";
import { taskRoot } from "../tasks/store";
import { createPage, listTaskTypes, type NewTaskType, type TASK_TYPE_REFUSALS } from "./store";

// The shared refusal list and the store's must name the same reasons (compile-time pin).
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const refusalsPinned: Same<(typeof TASK_TYPE_REFUSALS)[number], (typeof TASK_TYPE_STORE_REFUSALS)[number]> = true;
void refusalsPinned;

/** Either file larger than this is not read: it refuses, like a file that does not parse. */
export const MAX_TASK_TYPE_PROPOSALS_FILE_BYTES = 1024 * 1024;

export const TASK_TYPE_PROPOSAL_DROP_REASONS = ["invalid", "secret", "duplicate", "skipped-before", "name-taken", "over-card-cap"] as const;
export type TaskTypeProposalDropReason = (typeof TASK_TYPE_PROPOSAL_DROP_REASONS)[number];

/** Why an ingest kept nothing; each names the file or folder it could not use, so he has a remedy. */
export const TASK_TYPE_INGEST_REFUSALS = {
  "proposals-unreadable": "Zaki cannot read its task type proposals file (state/task-type-proposals.json), so no task type card was kept",
  "skips-unreadable": "Zaki cannot read its skipped task types file (state/task-type-skips.json), so no task type card was kept",
  "task-types-unreadable": "Zaki cannot read its task type pages (know-how/task-types), so no task type card was kept",
  full: "Zaki's task type proposals file (state/task-type-proposals.json) is full, so no task type card was kept.",
  unwritable: "Zaki could not save its task type proposals file (state/task-type-proposals.json), so no task type card was kept",
} as const;
export type TaskTypeIngestRefusalReason = keyof typeof TASK_TYPE_INGEST_REFUSALS;
export type TaskTypeIngestResult =
  | { ok: true; kept: number; dropped: Record<TaskTypeProposalDropReason, number> }
  | { ok: false; reason: TaskTypeIngestRefusalReason; message: string };

export interface TaskTypeProposalsDeps {
  fs: StoreFs;
  now: () => Date;
  /** T-0203's page writer; the only way a page is made here. */
  createPage: (root: string, input: NewTaskType) => ReturnType<typeof createPage>;
  listTaskTypes: (root: string) => ReturnType<typeof listTaskTypes>;
  /** T-0207 (N4): the episodes that exist and whose chat is not forgotten; null when they cannot be read. */
  liveEpisodes: (root: string) => Promise<ReadonlySet<string> | null>;
}
export const nodeTaskTypeProposalsDeps: TaskTypeProposalsDeps = {
  fs: nodeStoreFs,
  now: () => new Date(),
  createPage: (root, input) => createPage(root, input),
  listTaskTypes: (root) => listTaskTypes(root),
  liveEpisodes: (root) => readLiveEpisodeIds(root),
};

const storeOf = (zakiFolder: string, fs: StoreFs, now: () => Date): RunsStoreDeps => ({ zakiFolder, fs, now });

/** The Zaki folder's own state/ folder by real path, null when missing, false when it is anything else. */
export async function ownStateDir(zakiFolder: string, fs: StoreFs, create: boolean): Promise<string | null | false> {
  const dir = await openStateDir(storeOf(zakiFolder, fs, () => new Date()), null, create);
  if (isRefusal(dir)) return false;
  if (dir === null) return null;
  return path.relative(path.join(await fs.realpath(zakiFolder), "state"), await fs.realpath(dir)) === "" ? dir : false;
}

/**
 * The parsed value of one state file: a missing file (or state/ folder) is `empty`. A state/ folder that is not the
 * Zaki folder's own, a file that is not a plain file with one name, over the cap, or that does not parse is null.
 * Never throws.
 */
export async function readStateFile<T>(zakiFolder: string, fs: StoreFs, fileName: string, parse: (value: unknown) => T | null, empty: T): Promise<T | null> {
  try {
    const dir = await ownStateDir(zakiFolder, fs, false);
    if (dir === false) return null;
    if (dir === null) return empty;
    const file = path.join(dir, fileName);
    let stats: { isFile(): boolean; nlink: number };
    try {
      stats = await fs.lstat(file);
    } catch (error) {
      return (error as { code?: unknown }).code === "ENOENT" ? empty : null;
    }
    if (!stats.isFile() || stats.nlink !== 1) return null;
    const opened = await fs.readFileNoFollow(file, MAX_TASK_TYPE_PROPOSALS_FILE_BYTES + 1);
    if (!opened.isFile || opened.nlink !== 1 || opened.bytes.length > MAX_TASK_TYPE_PROPOSALS_FILE_BYTES) return null;
    return parse(JSON.parse(opened.bytes.toString("utf8")));
  } catch {
    return null;
  }
}

export async function readTaskTypeProposals(zakiFolder: string, fs: StoreFs): Promise<{ ok: true; proposals: TaskTypeProposalEntry[] } | { ok: false }> {
  const read = await readStateFile(zakiFolder, fs, TASK_TYPE_PROPOSALS_FILE, (value) => {
    const parsed = taskTypeProposalsFileSchema.safeParse(value);
    return parsed.success ? parsed.data.proposals : null;
  }, [] as TaskTypeProposalEntry[]);
  return read === null ? { ok: false } : { ok: true, proposals: read };
}

async function readSkips(zakiFolder: string, fs: StoreFs): Promise<TaskTypeSkipEntry[] | null> {
  return readStateFile(zakiFolder, fs, TASK_TYPE_SKIPS_FILE, (value) => {
    const parsed = taskTypeSkipsFileSchema.safeParse(value);
    return parsed.success ? parsed.data.skips : null;
  }, [] as TaskTypeSkipEntry[]);
}

export class FileFull extends Error {}

/** Writes one state file whole. Parses first and refuses text over the reader's cap; throws and writes nothing either way. */
export async function writeStateFile(zakiFolder: string, fs: StoreFs, now: () => Date, fileName: string, text: string): Promise<void> {
  if (Buffer.byteLength(text, "utf8") > MAX_TASK_TYPE_PROPOSALS_FILE_BYTES) throw new FileFull("the file would be over its cap");
  const dir = await ownStateDir(zakiFolder, fs, true);
  if (dir === null || dir === false) throw Object.assign(new Error("the state folder is not the Zaki folder's own"), { code: "EOUTSIDE" });
  await writeWhole(storeOf(zakiFolder, fs, now), path.join(dir, fileName), text);
}

const writeProposals = (root: string, deps: TaskTypeProposalsDeps, proposals: readonly TaskTypeProposalEntry[]) =>
  writeStateFile(root, deps.fs, deps.now, TASK_TYPE_PROPOSALS_FILE, JSON.stringify(taskTypeProposalsFileSchema.parse({ schema: 1, proposals }), null, 2) + "\n");
const writeSkips = (root: string, deps: TaskTypeProposalsDeps, entries: readonly TaskTypeSkipEntry[]) =>
  writeStateFile(root, deps.fs, deps.now, TASK_TYPE_SKIPS_FILE, JSON.stringify(taskTypeSkipsFileSchema.parse({ schema: 1, skips: entries }), null, 2) + "\n");

let queue: Promise<unknown> = Promise.resolve();

/** Runs every change to the proposals and skips files one at a time in this process. */
function withProposalsLock<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

/** Code-unit order, never locale order. */
const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
const sortedSet = (ids: readonly string[]) => [...new Set(ids)].sort(cmp);
/** How names are compared (the orchestrator's ruling 2): trimmed and lower-cased. */
const nameKey = (name: string) => name.trim().toLowerCase();
/** A card's id: "tp-" and 16 hex of sha256 over the run id, the compared name and the sorted episodes. */
const cardIdOf = (runId: string, name: string, episodes: readonly string[]) =>
  "tp-" + createHash("sha256").update(JSON.stringify([runId, nameKey(name), sortedSet(episodes)])).digest("hex").slice(0, 16);

/** rt1 N1: a code fence opener at the start of a line (up to three spaces, then ``` or ~~~). */
const FENCE_OPENER = /^ {0,3}(```|~~~)/;
/** rt1 N1: HTML openers whose block runs past a blank line, hiding what follows wherever the page is shown formatted. */
const HTML_BLOCK_OPENER = /<!--|<script|<pre|<style|<textarea|<\?|<!\[cdata\[/i;
/** The sentence becomes a line of the page's Examples section, so it must not open a heading, a fence or a raw HTML block. */
const sentenceFitsPage = (sentence: string) => !HEADING_LINE.test(sentence) && !FENCE_OPENER.test(sentence) && !HTML_BLOCK_OPENER.test(sentence);

/**
 * TTY-2 (T-0207 calls it with a run's checked proposals): keeps each proposal that passes every check as an open
 * card, appended in one whole write (none when nothing is kept). Refuses whole, writing nothing, when the proposals
 * file, the skips file or the task type pages cannot be read. Never throws.
 */
export function ingestTaskTypeProposals(
  zakiFolder: string,
  runId: string,
  proposals: readonly TaskTypeProposal[],
  deps: TaskTypeProposalsDeps = nodeTaskTypeProposalsDeps,
): Promise<TaskTypeIngestResult> {
  const refuse = (reason: TaskTypeIngestRefusalReason): TaskTypeIngestResult => ({ ok: false, reason, message: TASK_TYPE_INGEST_REFUSALS[reason] });
  return withProposalsLock(async (): Promise<TaskTypeIngestResult> => {
    const stored = await readTaskTypeProposals(zakiFolder, deps.fs);
    if (!stored.ok) return refuse("proposals-unreadable");
    const skipped = await readSkips(zakiFolder, deps.fs);
    if (skipped === null) return refuse("skips-unreadable");
    const types = await deps.listTaskTypes(zakiFolder);
    if (!types.ok) return refuse("task-types-unreadable");

    const dropped = Object.fromEntries(TASK_TYPE_PROPOSAL_DROP_REASONS.map((reason) => [reason, 0])) as Record<TaskTypeProposalDropReason, number>;
    const ids = new Set(stored.proposals.map((p) => p.id));
    const names = new Set([...stored.proposals.flatMap((p) => (p.status === "open" ? [nameKey(p.name)] : [])), ...types.taskTypes.map((t) => nameKey(t.name))]);
    let ofThisRun = stored.proposals.filter((p) => p.run_id === runId).length;
    const created = deps.now().toISOString();
    const kept: OpenTaskTypeProposal[] = [];
    for (const entry of proposals) {
      const parsed = taskTypeProposalSchema.safeParse(entry);
      const episodes = parsed.success ? sortedSet(parsed.data.episodes) : [];
      if (!parsed.success || episodes.length < MIN_PROPOSAL_EPISODES || !sentenceFitsPage(parsed.data.sentence)) {
        dropped.invalid += 1;
        continue;
      }
      const { name, sentence } = parsed.data;
      if (redactText(name).count > 0 || redactText(sentence).count > 0) {
        dropped.secret += 1;
        continue;
      }
      const id = cardIdOf(runId, name, episodes);
      if (ids.has(id)) {
        dropped.duplicate += 1;
        continue;
      }
      if (skipped.some((skip) => episodes.every((episode) => skip.episodes.includes(episode)))) {
        dropped["skipped-before"] += 1;
        continue;
      }
      if (names.has(nameKey(name))) {
        dropped["name-taken"] += 1;
        continue;
      }
      if (ofThisRun >= MAX_PROPOSAL_CARDS) {
        dropped["over-card-cap"] += 1;
        continue;
      }
      ids.add(id);
      names.add(nameKey(name));
      ofThisRun += 1;
      kept.push({ id, status: "open", run_id: runId, created, name, sentence, episodes });
    }
    if (kept.length > 0) {
      try {
        await writeProposals(zakiFolder, deps, [...stored.proposals, ...kept]);
      } catch (error) {
        return refuse(error instanceof FileFull ? "full" : "unwritable");
      }
    }
    return { ok: true, kept: kept.length, dropped };
  }).catch((): TaskTypeIngestResult => ({ ok: false, reason: "unwritable", message: TASK_TYPE_INGEST_REFUSALS.unwritable }));
}

const refuse = <R extends TaskTypeProposalRefusalReason>(reason: R) => ({ ok: false as const, reason, message: TASK_TYPE_PROPOSAL_REFUSALS[reason] });

/** The stored cards and the open one with this id, or the refusal to send. */
async function openCard(root: string, id: string, fs: StoreFs) {
  const read = await readTaskTypeProposals(root, fs);
  if (!read.ok) return { ok: false as const, refusal: refuse("proposals-unreadable") };
  const found = read.proposals.find((p): p is OpenTaskTypeProposal => p.id === id && p.status === "open");
  if (found === undefined) return { ok: false as const, refusal: refuse("proposal-not-open") };
  return { ok: true as const, proposals: read.proposals, card: found };
}

/** The cards with this one closed: only its id, status, run and time are kept. */
const withStatus = (proposals: readonly TaskTypeProposalEntry[], id: string, status: "accepting" | "accepted" | "skipped"): TaskTypeProposalEntry[] =>
  proposals.map((p) => (p.id === id ? { id: p.id, status, run_id: p.run_id, created: p.created } : p));

/**
 * TTY-2: Accept (with `name`, Rename then Accept) writes the card's page through the task type store: the name (his,
 * trimmed, or the card's), the card's episodes, and the sentence as one cited Examples line. The card is marked
 * accepting first and accepted after; a store refusal puts it back open exactly as it was.
 */
export function acceptTaskTypeProposal(root: string, id: string, name: string | undefined, deps: TaskTypeProposalsDeps = nodeTaskTypeProposalsDeps): Promise<TaskTypeProposalsAcceptOutput> {
  return withProposalsLock(async (): Promise<TaskTypeProposalsAcceptOutput> => {
    const found = await openCard(root, id, deps.fs);
    if (!found.ok) return found.refusal;
    const { card: stored, proposals } = found;
    // T-0207 (T-0204 red-team N4): the page cites only episodes that still exist and whose chat is not forgotten.
    // Fewer than two left closes the card with no skips entry (so the same episodes may be proposed again); a
    // list that cannot be read refuses and keeps the card open.
    const live = await deps.liveEpisodes(root);
    if (live === null) return refuse("episodes-unreadable");
    const card = { ...stored, episodes: stored.episodes.filter((episode) => live.has(episode)) };
    if (card.episodes.length < MIN_PROPOSAL_EPISODES) {
      try {
        await writeProposals(root, deps, withStatus(proposals, id, "skipped"));
      } catch {
        return refuse("unwritable");
      }
      return refuse("proposal-not-open");
    }
    const pageName = name === undefined ? card.name : name.trim();
    // rt1 S3 (ruling 2 applied at Accept): the final name must not be a task type page's or another open card's,
    // compared trimmed and lower-cased, or a Rename makes two task types of one name. Nothing is written on a clash.
    const types = await deps.listTaskTypes(root);
    if (!types.ok) return { ok: false, reason: "type-refused", refusal: types.reason, message: TASK_TYPE_REFUSAL_MESSAGES[types.reason], cardOpen: true };
    const taken = [...types.taskTypes.map((t) => t.name), ...proposals.flatMap((p) => (p.status === "open" && p.id !== id ? [p.name] : []))];
    if (taken.some((other) => nameKey(other) === nameKey(pageName))) return refuse("name-taken");
    try {
      await writeProposals(root, deps, withStatus(proposals, id, "accepting"));
    } catch {
      return refuse("unwritable");
    }
    const made = await deps.createPage(root, {
      name: pageName,
      partOf: null,
      episodes: card.episodes,
      sections: { Examples: `${card.sentence} [${card.episodes.join(", ")}]` },
    });
    if (!made.ok) {
      let cardOpen = true;
      try {
        await writeProposals(root, deps, proposals);
      } catch {
        cardOpen = false;
      }
      return { ok: false, reason: "type-refused", refusal: made.reason, message: TASK_TYPE_REFUSAL_MESSAGES[made.reason], cardOpen };
    }
    try {
      await writeProposals(root, deps, withStatus(proposals, id, "accepted"));
    } catch {
      // The page stands and the card stays accepting: closed, never a second page.
    }
    return { ok: true, slug: made.slug, name: made.page.name };
  });
}

/** TTY-2: Not a thing. The card's episodes go into the skips file first (once), then the card is closed. */
export function skipTaskTypeProposal(root: string, id: string, deps: TaskTypeProposalsDeps = nodeTaskTypeProposalsDeps): Promise<TaskTypeProposalsSkipOutput> {
  return withProposalsLock(async (): Promise<TaskTypeProposalsSkipOutput> => {
    const found = await openCard(root, id, deps.fs);
    if (!found.ok) return found.refusal;
    const entries = await readSkips(root, deps.fs);
    if (entries === null) return refuse("skips-unreadable");
    const { card } = found;
    const known = entries.some((skip) => skip.episodes.length === card.episodes.length && skip.episodes.every((episode, i) => episode === card.episodes[i]));
    try {
      if (!known) await writeSkips(root, deps, [...entries, { episodes: card.episodes, skipped: deps.now().toISOString(), card: card.id }]);
      await writeProposals(root, deps, withStatus(found.proposals, id, "skipped"));
    } catch {
      return refuse("unwritable");
    }
    return { ok: true };
  });
}

const settingsInvalid = { ok: false as const, reason: "settings-invalid" as const };

/** The three card calls. Each parses its input here whatever the caller's type says, before any file is read. */
export function createTaskTypeProposalHandlers(handlerDeps: ReadNoteHandlerDeps, deps: TaskTypeProposalsDeps = nodeTaskTypeProposalsDeps) {
  return {
    list: async (input: unknown): Promise<TaskTypeProposalsListOutput> => {
      taskTypeProposalsListRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return settingsInvalid;
      const read = await readTaskTypeProposals(root.root, deps.fs);
      return read.ok ? { ok: true, proposals: read.proposals.filter((p): p is OpenTaskTypeProposal => p.status === "open") } : refuse("proposals-unreadable");
    },
    accept: async (input: unknown): Promise<TaskTypeProposalsAcceptOutput> => {
      const { id, name } = taskTypeProposalsAcceptRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return settingsInvalid;
      return acceptTaskTypeProposal(root.root, id, name, deps);
    },
    skip: async (input: unknown): Promise<TaskTypeProposalsSkipOutput> => {
      const { id } = taskTypeProposalsSkipRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return settingsInvalid;
      return skipTaskTypeProposal(root.root, id, deps);
    },
  };
}
