// ONB-7, ONB-8 (BT-5/T-0115): the suggestions an onboarding run leaves, and his accept or skip of each, as
// BT-4's project proposals do (server/projects/proposals.ts). When a run ends succeeded, the runner hands
// its result file here: it is read again as a lone plain file in the run's own folder, its outer shape is
// checked whole, and each suggestion is checked alone (shared/onboarding-result.ts), then by the secret
// pass, and dropped alone. An id that is already a type, or that the suggestions file holds in any status
// (open, skipped or accepted), is dropped. The kept ones are appended as open to
// state/ontology-suggestions.json, which only the plugin writes, whole (a temporary file, then a rename).
// That file is read only as a plain file with one name in the Zaki folder's own state/ folder by real
// path; a file it cannot use refuses every call and is never rewritten, so the skipped ids it holds are
// never lost. A skipped or accepted suggestion keeps only its id, status, run and time, and a write that
// would take the file past the reader's cap is refused (the run then ends failed, saying the file is full),
// so the plugin never writes a file it would refuse to read. Accept hands only the id and his (or the suggestion's) heading and description to the
// custom-type writer (server/ontology/write.ts) and marks the suggestion accepted only after the writer
// added the type; reasons and sources never leave this file. Every write here runs one at a time.
import path from "node:path";
import { ONBOARDING_RESULTS_FOLDER } from "../../shared/onboarding-rpc";
import {
  checkOnboardingResult,
  type OpenSuggestion,
  type SuggestionEntry,
  type SuggestionDraft,
  SUGGESTION_REFUSALS,
  type SuggestionRefusalReason,
  type SuggestionsAcceptOutput,
  suggestionsAcceptRpc,
  SUGGESTIONS_FILE,
  suggestionsFileSchema,
  type SuggestionsListOutput,
  suggestionsListRpc,
  type SuggestionsSkipOutput,
  suggestionsSkipRpc,
} from "../../shared/onboarding-result";
import type { ADD_TYPE_REFUSALS } from "../../shared/ontology";
import { redactText } from "../gather/redact";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { readOntology } from "../ontology/read";
import { addCustomType, type AddTypeRefusal, type AddTypeResult } from "../ontology/write";
import { isRefusal, nodeStoreFs, openStateDir, type RunsStoreDeps, type StoreFs, writeWhole } from "../runs-store";
import { taskRoot } from "../tasks/store";
import { onboardingResultPath } from "./request";

// The shared refusal list and the writer's refusal type must name the same reasons (compile-time pin).
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const refusalsPinned: Same<AddTypeRefusal, (typeof ADD_TYPE_REFUSALS)[number]> = true;
void refusalsPinned;

/** A suggestions file larger than this is not read: it refuses, like a file that does not parse. */
export const MAX_SUGGESTIONS_FILE_BYTES = 1024 * 1024;
/** The run's ending reasons when its result could not be kept (T-0115 Q3); the run is recorded failed. */
export const RESULT_NOT_USABLE = "the result file is not in the shape Zaki expects, so no suggestion was kept";
export const SUGGESTIONS_UNREADABLE = "Zaki cannot read its suggestions file (state/ontology-suggestions.json), so no suggestion was kept";
export const SUGGESTIONS_UNSAVED = "Zaki could not save the suggestions file, so no suggestion was kept";
/** The run's ending reason when keeping its suggestions would take the file past its cap (rt1 B1). */
export const SUGGESTIONS_FULL =
  "Zaki's suggestions file is full, so no suggestion was kept. Accept or skip the suggestions waiting, then shape your brain again.";

export interface SuggestionsDeps {
  fs: StoreFs;
  now: () => Date;
  /** The custom-type writer (T-0111); the Zaki folder handed to it is already checked by resolveZakiFolder. */
  addType: (zakiFolder: string, candidate: unknown) => Promise<AddTypeResult>;
}
export const nodeSuggestionsDeps: SuggestionsDeps = { fs: nodeStoreFs, now: () => new Date(), addType: (root, candidate) => addCustomType(root, candidate) };

export type SuggestionsRead = { ok: true; suggestions: SuggestionEntry[] } | { ok: false };
export type IngestResult = { ok: true; kept: number; dropped: number } | { ok: false; reason: string };

const storeOf = (zakiFolder: string, fs: StoreFs, now: () => Date): RunsStoreDeps => ({ zakiFolder, fs, now });

/** The Zaki folder's own state/ folder by real path, null when missing, false when it is anything else. */
async function ownStateDir(zakiFolder: string, fs: StoreFs, create: boolean): Promise<string | null | false> {
  const dir = await openStateDir(storeOf(zakiFolder, fs, () => new Date()), null, create);
  if (isRefusal(dir)) return false;
  if (dir === null) return null;
  return path.relative(path.join(await fs.realpath(zakiFolder), "state"), await fs.realpath(dir)) === "" ? dir : false;
}

/**
 * Reads every stored suggestion. A missing file (or state/ folder) is none. A state/ folder that is not the
 * Zaki folder's own, a file that is not a plain file with one name, a file over the cap, or one that does
 * not parse refuses. Never throws.
 */
export async function readSuggestions(zakiFolder: string, fs: StoreFs): Promise<SuggestionsRead> {
  try {
    const dir = await ownStateDir(zakiFolder, fs, false);
    if (dir === false) return { ok: false };
    if (dir === null) return { ok: true, suggestions: [] };
    const file = path.join(dir, SUGGESTIONS_FILE);
    let stats: { isFile(): boolean; nlink: number };
    try {
      stats = await fs.lstat(file);
    } catch (error) {
      return (error as { code?: unknown }).code === "ENOENT" ? { ok: true, suggestions: [] } : { ok: false };
    }
    if (!stats.isFile() || stats.nlink !== 1) return { ok: false };
    const opened = await fs.readFileNoFollow(file, MAX_SUGGESTIONS_FILE_BYTES + 1);
    if (!opened.isFile || opened.nlink !== 1 || opened.bytes.length > MAX_SUGGESTIONS_FILE_BYTES) return { ok: false };
    const parsed = suggestionsFileSchema.safeParse(JSON.parse(opened.bytes.toString("utf8")));
    return parsed.success ? { ok: true, suggestions: parsed.data.suggestions } : { ok: false };
  } catch {
    return { ok: false };
  }
}

class SuggestionsFull extends Error {}

/**
 * Writes every suggestion, whole, into the Zaki folder's own state/ folder. Parses first, and refuses text
 * over the reader's cap (SuggestionsFull), so the plugin never writes a file it would then refuse to read:
 * throws and writes nothing either way.
 */
async function writeSuggestions(zakiFolder: string, fs: StoreFs, now: () => Date, suggestions: readonly SuggestionEntry[]): Promise<void> {
  const text = JSON.stringify(suggestionsFileSchema.parse({ schema: 1, suggestions }), null, 2) + "\n";
  if (Buffer.byteLength(text, "utf8") > MAX_SUGGESTIONS_FILE_BYTES) throw new SuggestionsFull("the suggestions file would be over its cap");
  const dir = await ownStateDir(zakiFolder, fs, true);
  if (dir === null || dir === false) throw Object.assign(new Error("the state folder is not the Zaki folder's own"), { code: "EOUTSIDE" });
  await writeWhole(storeOf(zakiFolder, fs, now), path.join(dir, SUGGESTIONS_FILE), text);
}

let queue: Promise<unknown> = Promise.resolve();

/** Runs every change to the suggestions file one at a time in this process. */
function withSuggestionsLock<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * The result file's text, read only as a plain file with one name, within the cap, in the run's own folder
 * at <real Zaki folder>/onboarding-runs/{run id} by real path; null for anything else.
 */
async function readResultText(zakiFolder: string, runId: string, maxBytes: number, fs: StoreFs): Promise<string | null> {
  try {
    const file = onboardingResultPath(zakiFolder, runId);
    const expected = path.join(await fs.realpath(zakiFolder), ONBOARDING_RESULTS_FOLDER, runId);
    if (path.relative(expected, await fs.realpath(path.dirname(file))) !== "") return null;
    const stats = await fs.lstat(file);
    if (!stats.isFile() || stats.nlink !== 1) return null;
    const opened = await fs.readFileNoFollow(file, maxBytes + 1);
    if (!opened.isFile || opened.nlink !== 1 || opened.bytes.length > maxBytes) return null;
    return opened.bytes.toString("utf8");
  } catch {
    return null;
  }
}

/** Whether the secret pass (GTH-13) finds anything in any text field of a suggestion. */
function holdsSecret(suggestion: SuggestionDraft): boolean {
  const texts = [suggestion.heading, suggestion.description, suggestion.reason, ...suggestion.sources.flatMap((source) => [source.title, source.url])];
  return texts.some((text) => redactText(text).count > 0);
}

/**
 * ONB-7: keeps the valid suggestions of a run that ended succeeded, appended as open to the suggestions
 * file in one whole write (none when nothing is kept). Answers the counts, or the fixed reason the run is
 * recorded failed with. Never throws.
 */
export function ingestOnboardingResult(zakiFolder: string, runId: string, maxBytes: number, deps: SuggestionsDeps = nodeSuggestionsDeps): Promise<IngestResult> {
  return withSuggestionsLock(async (): Promise<IngestResult> => {
    const stored = await readSuggestions(zakiFolder, deps.fs);
    if (!stored.ok) return { ok: false, reason: SUGGESTIONS_UNREADABLE };
    const text = await readResultText(zakiFolder, runId, maxBytes, deps.fs);
    if (text === null) return { ok: false, reason: RESULT_NOT_USABLE };
    const types = await readOntology(zakiFolder, deps.fs);
    const checked = checkOnboardingResult(text, runId, [...types.ids, ...stored.suggestions.map((s) => s.id)]);
    if (!checked.ok) return { ok: false, reason: RESULT_NOT_USABLE };
    const created = deps.now().toISOString();
    const kept: OpenSuggestion[] = checked.kept.filter((s) => !holdsSecret(s)).map((s) => ({ ...s, status: "open", run_id: runId, created }));
    const dropped = checked.dropped + checked.kept.length - kept.length;
    if (kept.length > 0) {
      try {
        await writeSuggestions(zakiFolder, deps.fs, deps.now, [...stored.suggestions, ...kept]);
      } catch (error) {
        return { ok: false, reason: error instanceof SuggestionsFull ? SUGGESTIONS_FULL : SUGGESTIONS_UNSAVED };
      }
    }
    return { ok: true, kept: kept.length, dropped };
  }).catch((): IngestResult => ({ ok: false, reason: RESULT_NOT_USABLE }));
}

const refuse = <R extends SuggestionRefusalReason>(reason: R) => ({ ok: false as const, reason, message: SUGGESTION_REFUSALS[reason] });

/** The stored suggestions and the open one with this id, or the refusal to send. */
async function openSuggestion(root: string, id: string, fs: StoreFs) {
  const read = await readSuggestions(root, fs);
  if (!read.ok) return { ok: false as const, refusal: refuse("suggestions-unreadable") };
  const found = read.suggestions.find((s): s is OpenSuggestion => s.id === id && s.status === "open");
  if (found === undefined) return { ok: false as const, refusal: refuse("suggestion-not-open") };
  return { ok: true as const, suggestions: read.suggestions, suggestion: found };
}

/** The entries with this one closed: only its id, status, run and time are kept (rt1 B1). */
const withStatus = (suggestions: readonly SuggestionEntry[], id: string, status: "skipped" | "accepted"): SuggestionEntry[] =>
  suggestions.map((s) => (s.id === id ? { id: s.id, status, run_id: s.run_id, created: s.created } : s));

/**
 * ONB-8: accepts an open suggestion. The writer checks the type (his edits, or the suggestion's own heading
 * and description) against ONB-2 and adds it; a refusal or failure changes nothing here. Only once the type
 * is added is the suggestion marked accepted.
 */
export function acceptSuggestion(
  root: string,
  id: string,
  edits: { heading?: string; description?: string },
  deps: SuggestionsDeps = nodeSuggestionsDeps,
): Promise<SuggestionsAcceptOutput> {
  return withSuggestionsLock(async (): Promise<SuggestionsAcceptOutput> => {
    const open = await openSuggestion(root, id, deps.fs);
    if (!open.ok) return open.refusal;
    const { suggestion } = open;
    const added = await deps.addType(root, { id: suggestion.id, heading: edits.heading ?? suggestion.heading, description: edits.description ?? suggestion.description });
    if (added.state === "refused") return { ok: false, reason: "type-refused", refusal: added.reason, message: added.message };
    if (added.state === "failed") return { ok: false, reason: "type-failed", message: added.message };
    let closed = true;
    try {
      await writeSuggestions(root, deps.fs, deps.now, withStatus(open.suggestions, id, "accepted"));
    } catch {
      closed = false;
    }
    return { ok: true, type: added.type, page: added.page, pageMessage: added.page === "failed" ? added.message : null, closed };
  });
}

/** ONB-8: marks an open suggestion skipped; its id is never kept from a result again. */
export function skipSuggestion(root: string, id: string, deps: SuggestionsDeps = nodeSuggestionsDeps): Promise<SuggestionsSkipOutput> {
  return withSuggestionsLock(async (): Promise<SuggestionsSkipOutput> => {
    const open = await openSuggestion(root, id, deps.fs);
    if (!open.ok) return open.refusal;
    try {
      await writeSuggestions(root, deps.fs, deps.now, withStatus(open.suggestions, id, "skipped"));
    } catch {
      return refuse("unwritable");
    }
    return { ok: true };
  });
}

const settingsInvalid = { ok: false as const, reason: "settings-invalid" as const };

/** The three suggestion calls. Each parses its input here whatever the caller's type says, before any file is read. */
export function createSuggestionHandlers(handlerDeps: ReadNoteHandlerDeps, deps: SuggestionsDeps = nodeSuggestionsDeps) {
  return {
    list: async (input: unknown): Promise<SuggestionsListOutput> => {
      suggestionsListRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return settingsInvalid;
      const read = await readSuggestions(root.root, deps.fs);
      return read.ok ? { ok: true, suggestions: read.suggestions.filter((s): s is OpenSuggestion => s.status === "open") } : refuse("suggestions-unreadable");
    },
    accept: async (input: unknown): Promise<SuggestionsAcceptOutput> => {
      const { id, heading, description } = suggestionsAcceptRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return settingsInvalid;
      return acceptSuggestion(root.root, id, { heading, description }, deps);
    },
    skip: async (input: unknown): Promise<SuggestionsSkipOutput> => {
      const { id } = suggestionsSkipRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return settingsInvalid;
      return skipSuggestion(root.root, id, deps);
    },
  };
}
