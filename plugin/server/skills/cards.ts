// The skill cards (BT-5h/T-0229: LRN-3, LRN-4). state/skill-cards.json is written only by the plugin, through the
// proposals store's state-file helpers (1 MiB cap, a plain file by real path, whole writes), one change at a time in
// this process. This lane adds a card and reads the file; the card calls (list, Not yet, Never, Approve) are T-0247's.
//
// After a learning run that kept a draft and whose record is finished, cardFromDraft: (1) records the draft as tried
// for its task type, so a dry run that keeps failing is not redrafted every night (R3); (2) picks the most recent
// closed episode with an outcome among the due entry's episodes (R5); (3) runs T-0242's dry run through the daemon's
// one runner; (4) only when it succeeded, keeps one card: T-0221's rendered files, the next version number, the
// episodes, T-0222's digest of the page now, the dry run's output and his own version from the note the episode's
// outcome rests on (T-0227's finder, R4). Anything that fails gives no card and one fixed log line.
import { randomBytes } from "node:crypto";
import { addressKey } from "../../shared/learning-rpc";
import { EMPTY_SKILL_CARDS, MAX_HIS_VERSION_BYTES, NO_SENT_VERSION, SKILL_CARDS_FILE, skillCardsFileSchema, type SkillCard, type SkillCardsFile } from "../../shared/skill-cards";
import type { SkillsState } from "../../shared/skills";
import type { ZakiSettings } from "../../shared/settings";
import { isTaskNotePath } from "../../shared/tasks";
import { parseEpisodeFile } from "../episodes/format";
import { listEpisodes, type EpisodeParser, type EpisodeStoreMeta } from "../episodes/store";
import { errorCode } from "../gather/notes";
import { findHisSentNote } from "../learning/apply";
import { addressForms, type KeptSkillDraft, type SkillDraftDue } from "../learning/check";
import { nodeHistoryDeps, ownText, type HistoryDeps } from "../learning/head-start";
import { type MeRead, readMe } from "../learning/me";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { FileFull, MAX_TASK_TYPE_PROPOSALS_FILE_BYTES, readStateFile, writeStateFile } from "../task-types/proposals";
import { readTaskType } from "../task-types/store";
import { DRY_RUN_MAX_OUTPUT_BYTES, dryRunListedFiles, type DryRunEpisode } from "./dry-run/request";
import type { DryRunPaseo, DryRunRunner } from "./dry-run/run";
import { readSkillsState, skillSectionsDigest } from "./store";

export interface SkillCardsDeps {
  fs: StoreFs;
  now(): Date;
  /** 16 lowercase hex digits for a card's id. */
  random(): string;
}
export const nodeSkillCardsDeps: SkillCardsDeps = { fs: nodeStoreFs, now: () => new Date(), random: () => randomBytes(8).toString("hex") };

export type CardsRefusal = { ok: false; reason: "unreadable" | "too-large" | "unwritable" | "card-waiting" };
type CardsChange = { ok: true; next: SkillCardsFile } | { ok: false; reason: "card-waiting" };

/** The cards file; a missing file (or state folder) is empty, and one that cannot be read or parsed is null. Never throws. */
export function readSkillCards(root: string, fs: StoreFs = nodeStoreFs): Promise<SkillCardsFile | null> {
  return readStateFile(
    root,
    fs,
    SKILL_CARDS_FILE,
    (value) => {
      const parsed = skillCardsFileSchema.safeParse(value);
      return parsed.success ? parsed.data : null;
    },
    EMPTY_SKILL_CARDS,
  );
}

let queue: Promise<unknown> = Promise.resolve();
/** Runs every change of the cards file one at a time in this process. */
function withCardsLock<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

/** Reads the file under the lock, writes what `change` makes of it, parsed first. A file that cannot be read is never rewritten. */
function changeCards(root: string, deps: SkillCardsDeps, change: (file: SkillCardsFile) => CardsChange): Promise<{ ok: true } | CardsRefusal> {
  return withCardsLock(async () => {
    const current = await readSkillCards(root, deps.fs);
    if (current === null) return { ok: false, reason: "unreadable" };
    const changed = change(current);
    if (!changed.ok) return changed;
    try {
      await writeStateFile(root, deps.fs, deps.now, SKILL_CARDS_FILE, JSON.stringify(skillCardsFileSchema.parse(changed.next), null, 2) + "\n");
    } catch (error) {
      return { ok: false, reason: error instanceof FileFull ? "too-large" : "unwritable" };
    }
    return { ok: true };
  });
}

/** What actOnCard did: the card was not found (or the file not read), or the act ran and, when it succeeded, the card went. */
export type CardAct<R> = { found: false; reason: "unreadable" | "no-such-card" } | { found: true; card: SkillCard; result: R; cardRemoved: boolean };

/**
 * BT-5h/T-0247 (LRN-4, LRN-5): runs `act` on the card with this id, under the cards lock for the whole call, and removes
 * that card only when the act answers ok. A double press therefore finds no card the second time. A failed act leaves
 * the file untouched. When the act succeeded but the card could not be removed, cardRemoved is false (the act stands).
 * Lock order: the cards lock is always taken first; an act may take the skills, install or corrections lock inside it,
 * and nothing holding one of those ever waits on the cards lock.
 */
export function actOnCard<R extends { ok: boolean }>(root: string, id: string, act: (card: SkillCard) => Promise<R>, deps: SkillCardsDeps = nodeSkillCardsDeps): Promise<CardAct<R>> {
  return withCardsLock(async (): Promise<CardAct<R>> => {
    const current = await readSkillCards(root, deps.fs);
    if (current === null) return { found: false, reason: "unreadable" };
    const card = current.cards.find((waiting) => waiting.id === id);
    if (card === undefined) return { found: false, reason: "no-such-card" };
    const result = await act(card);
    if (!result.ok) return { found: true, card, result, cardRemoved: false };
    const after = await readSkillCards(root, deps.fs);
    if (after === null) return { found: true, card, result, cardRemoved: false };
    const next: SkillCardsFile = { ...after, cards: after.cards.filter((waiting) => waiting.id !== id) };
    try {
      await writeStateFile(root, deps.fs, deps.now, SKILL_CARDS_FILE, JSON.stringify(skillCardsFileSchema.parse(next), null, 2) + "\n");
    } catch {
      return { found: true, card, result, cardRemoved: false };
    }
    return { found: true, card, result, cardRemoved: true };
  });
}

/** R3: records that a draft was tried for the task type now. */
export function recordDraftTried(root: string, slug: string, deps: SkillCardsDeps = nodeSkillCardsDeps): Promise<{ ok: true } | CardsRefusal> {
  return changeCards(root, deps, (file) => ({ ok: true, next: { ...file, drafted: { ...file.drafted, [slug]: deps.now().toISOString() } } }));
}

/** LRN-4: keeps one card, refused while a card for the same task type waits. */
export async function addSkillCard(root: string, card: Omit<SkillCard, "id" | "createdAt">, deps: SkillCardsDeps = nodeSkillCardsDeps): Promise<{ ok: true; card: SkillCard } | CardsRefusal> {
  const made: { card: SkillCard | null } = { card: null };
  const written = await changeCards(root, deps, (file): CardsChange => {
    if (file.cards.some((waiting) => waiting.slug === card.slug)) return { ok: false, reason: "card-waiting" };
    const now = deps.now().toISOString();
    const kept: SkillCard = { id: "sc-" + deps.random(), ...card, createdAt: now };
    made.card = kept;
    return { ok: true, next: { ...file, cards: [...file.cards, kept], drafted: { ...file.drafted, [card.slug]: now } } };
  });
  if (!written.ok) return written;
  return made.card === null ? { ok: false, reason: "unwritable" } : { ok: true, card: made.card };
}

/** The episode fields the card step reads. */
export type CardEpisode = DryRunEpisode & { status: "open" | "closed"; earlier_practice: string | null };

export interface DraftCardInput {
  zakiFolder: string;
  settings: ZakiSettings;
  draft: KeptSkillDraft;
  /** The due entry the request printed for the draft's task type. */
  due: SkillDraftDue;
  paseo: DryRunPaseo;
}

export interface DraftCardDeps {
  cards: SkillCardsDeps;
  dryRuns: Pick<DryRunRunner, "run">;
  listEpisodes(root: string): Promise<CardEpisode[] | null>;
  readTaskType: typeof readTaskType;
  readSkills(root: string): Promise<SkillsState | null>;
  readMe(root: string): Promise<MeRead>;
  readNote: HistoryDeps["readNote"];
  log(line: string): void;
}

/** What cardFromDraft did, for the log and the tests: fixed words only. */
export type DraftCardOutcome = "card" | "not-recorded" | "no-room" | "no-episode" | "dry-run-failed" | "page-unreadable" | "skills-unreadable" | "card-not-kept";

/** The text cut to at most `max` UTF-8 bytes, never inside a character. */
function capBytes(text: string, max: number): string {
  if (Buffer.byteLength(text, "utf8") <= max) return text;
  let out = "";
  let bytes = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char, "utf8");
    if (bytes + size > max) break;
    out += char;
    bytes += size;
  }
  return out;
}

/** The record's own value for a key, never one inherited from Object.prototype (rt1 S-2: "constructor" is a valid slug). */
export function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** The most a card adds besides its files: the dry run's output and his version at their caps, and the card's own fields. */
const CARD_OVERHEAD_BYTES = DRY_RUN_MAX_OUTPUT_BYTES + MAX_HIS_VERSION_BYTES + 4096;

/**
 * rt1 S-3: whether the cards file has room for this draft's card at its caps, judged on the file as written now. A text
 * that JSON escaping blows up past this estimate still ends as card-not-kept (accepted by the orchestrator).
 */
async function roomFor(root: string, draft: KeptSkillDraft, deps: SkillCardsDeps): Promise<"room" | "no-room" | "unreadable"> {
  const current = await readSkillCards(root, deps.fs);
  if (current === null) return "unreadable";
  const bytes = Buffer.byteLength(JSON.stringify(current, null, 2), "utf8") + Buffer.byteLength(JSON.stringify(draft.files, null, 2), "utf8") + CARD_OVERHEAD_BYTES;
  return bytes <= MAX_TASK_TYPE_PROPOSALS_FILE_BYTES ? "room" : "no-room";
}

/** LRN-4, R4: his own text from the first note of his the episode's outcome rests on, sent at or after its start. */
async function hisVersion(root: string, episode: CardEpisode, deps: DraftCardDeps): Promise<string> {
  const me = await deps.readMe(root);
  const his = new Set((me.state === "present" ? me.addresses : []).map(addressKey));
  const isHisAuthor = (author: string | null | undefined) => author !== undefined && author !== null && addressForms(author).some((form) => his.has(form));
  const notes = (dryRunListedFiles(episode) ?? []).filter((listed) => isTaskNotePath(listed));
  const body = await findHisSentNote(root, notes, episode.started, isHisAuthor, deps.readNote);
  const own = body === null ? "" : capBytes(ownText(body).trim(), MAX_HIS_VERSION_BYTES);
  return own === "" ? NO_SENT_VERSION : own;
}

/** LRN-3, LRN-4: the kept draft's dry run and, only when it succeeded, its card. Never throws. */
export async function cardFromDraft(input: DraftCardInput, deps: DraftCardDeps): Promise<DraftCardOutcome> {
  const { zakiFolder: root, draft, due } = input;
  const slug = draft.task_type;
  const noCard = (outcome: Exclude<DraftCardOutcome, "card">): DraftCardOutcome => {
    deps.log(`zaki-paseo: the skill draft for ${slug} gave no card (${outcome})`);
    return outcome;
  };
  try {
    // rt1 S-3: room for the card is checked before the dry run spends his allowance; no room is not a draft tried.
    const room = await roomFor(root, draft, deps.cards);
    if (room === "unreadable") return noCard("not-recorded");
    if (room === "no-room") return noCard("no-room");
    // R3: tried before anything else runs, so a dry run that fails or never ends still holds back the next draft.
    const tried = await recordDraftTried(root, slug, deps.cards);
    if (!tried.ok) return noCard("not-recorded");
    const listed = await deps.listEpisodes(root);
    // rt1 N-9: an episode this same run marked earlier practice is never a dry run's case (LRN-9 (3)).
    const candidates = (listed ?? []).filter(
      (episode) => due.episodes.includes(episode.id) && episode.status === "closed" && episode.earlier_practice === null && episode.outcome !== null && episode.outcome.trim() !== "",
    );
    candidates.sort((a, b) => Date.parse(b.started) - Date.parse(a.started) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    const episode = candidates.at(0);
    if (episode === undefined) return noCard("no-episode");
    const ran = await deps.dryRuns.run({ zakiFolder: root, settings: input.settings, episodeId: episode.id, files: draft.files }, input.paseo);
    if (!ran.ok) return noCard("dry-run-failed");
    const page = await deps.readTaskType(root, slug);
    if (!page.ok) return noCard("page-unreadable");
    const skills = await deps.readSkills(root);
    if (skills === null) return noCard("skills-unreadable");
    // The highest approved version is the last (the state schema refuses any other order); an own key only (rt1 S-2).
    const version = (own(skills.skills, slug)?.versions.at(-1)?.number ?? 0) + 1;
    const kept = await addSkillCard(
      root,
      {
        slug,
        version,
        files: draft.files.map((file) => ({ name: file.name, text: file.text })),
        episodes: [...draft.episodes],
        digest: skillSectionsDigest(page.page.sections["Judgement calls"], page.page.sections["His usual corrections"]),
        dryRun: { episode: episode.id, output: ran.output },
        hisVersion: await hisVersion(root, episode, deps),
      },
      deps.cards,
    );
    if (!kept.ok) return noCard("card-not-kept");
    deps.log(`zaki-paseo: kept a skill card for ${slug}, version ${version}`);
    return "card";
  } catch (error) {
    deps.log(`zaki-paseo: the skill draft for ${slug} gave no card (${errorCode(error)})`);
    return "card-not-kept";
  }
}

const cardEpisodes: EpisodeParser<EpisodeStoreMeta & { readonly episode: CardEpisode }> = (text) => {
  const parsed = parseEpisodeFile(text);
  if (!parsed.ok) return null;
  const { id, status, started, brain_pages, outcome, earlier_practice } = parsed.episode;
  return { id, sessionId: parsed.episode.session, started, episode: { id, status, started, brain_pages, outcome, earlier_practice } };
};

/** The running plugin's dependencies, with the daemon's one dry-run runner. */
export function nodeDraftCardDeps(dryRuns: Pick<DryRunRunner, "run">, log: (line: string) => void): DraftCardDeps {
  return {
    cards: nodeSkillCardsDeps,
    dryRuns,
    listEpisodes: async (root) => {
      const listing = await listEpisodes(root, cardEpisodes);
      return listing.ok ? listing.episodes.map((listed) => listed.meta.episode) : null;
    },
    readTaskType: (root, slug) => readTaskType(root, slug),
    readSkills: async (root) => {
      const read = await readSkillsState(root);
      return read.ok ? read.state : null;
    },
    readMe: (root) => readMe(root),
    readNote: nodeHistoryDeps.readNote,
    log,
  };
}
