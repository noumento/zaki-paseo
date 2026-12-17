// The skill card calls (BT-5h/T-0247: LRN-4, LRN-5). Critical paths 2 and 5: Approve installs a learned skill into the
// Zaki folder's .claude/skills/ through T-0230's approveSkill; Not yet appends to his corrections file; Never writes
// state/skills.json through the skill store's changeSkillsState. Today's card (T-0231) is the client.
//
// Each acting call runs through T-0229's cards lock for its whole length (cards.ts actOnCard): find the card by id, act,
// and remove that card only when the act succeeded, so a failed act leaves the cards file as it was and a double press
// finds no card the second time. Lock order: the cards lock first, then the skills, install or corrections lock.
//
// Approve is bound to the card he saw (CLAUDE.md: a clearance binds to the exact value it authorizes): the list answers
// cardDigest, the SHA-256 of the card's slug, version, files, episodes and sections digest, and Approve installs only
// when the card it finds has that same digest. This binds the approved bytes to the bytes shown from the card side;
// T-0230's decided gap (the installed bytes are not bound to the saved version's) is unchanged for Use version.
//
// Forget is a promise to him (rt1 S-3): a card whose dry run ran on a chat he forgot, or one that is gone, shows nothing
// made from it, and Approve records only the chats still there and not forgotten (refusing when that cannot be told).
import { createHash } from "node:crypto";
import type { SkillCard } from "../../shared/skill-cards";
import { type SkillCardsListOutput, type SkillCardsNeverOutput, type SkillCardsNotYetOutput, type SkillCardView, type SkillsApproveOutput, skillCardsListRpc, skillCardsNeverRpc, skillCardsNotYetRpc, skillsApproveRpc } from "../../shared/skills-rpc";
import { type CorrectionsFileDeps, nodeCorrectionsFileDeps, saveSkillNotYet } from "../brain/correct";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { nodeTaskTypeStoreDeps, readTaskType, type TaskTypeStoreDeps } from "../task-types/store";
import { taskRoot } from "../tasks/store";
import { actOnCard, type CardAct, nodeSkillCardsDeps, readSkillCards, type SkillCardsDeps } from "./cards";
import { readLiveEpisodeIds } from "../learning/state";
import { approveSkill, installVersion, type InstallResult, nodeSkillInstallDeps, type SkillInstallDeps } from "./install";
import { liveTitles, nodeSkillPageDeps, type SkillPageDeps } from "./page";
import { changeSkillsState } from "./store";

export interface CardCallsDeps {
  cards: SkillCardsDeps;
  install: SkillInstallDeps;
  page: SkillPageDeps;
  taskTypes: TaskTypeStoreDeps;
  corrections: CorrectionsFileDeps;
  now(): Date;
}
export const nodeCardCallsDeps: CardCallsDeps = {
  cards: nodeSkillCardsDeps,
  install: nodeSkillInstallDeps,
  page: nodeSkillPageDeps,
  taskTypes: nodeTaskTypeStoreDeps,
  corrections: nodeCorrectionsFileDeps,
  now: () => new Date(),
};

/** What Approve records and installs from a card, as one digest: the value his Approve authorizes. */
export function cardDigest(card: SkillCard): string {
  const bound = [card.slug, card.version, card.files.map((file) => [file.name, file.text]), card.episodes, card.digest];
  return createHash("sha256").update(JSON.stringify(bound), "utf8").digest("hex");
}

/** LRN-4: every waiting card as Today shows it. */
export async function listSkillCards(root: string, deps: CardCallsDeps = nodeCardCallsDeps): Promise<SkillCardsListOutput> {
  const file = await readSkillCards(root, deps.cards.fs);
  if (file === null) return { ok: false, reason: "cards-unreadable" };
  const live = file.cards.length === 0 ? new Map<string, string | null>() : await liveTitles(root, deps.page);
  const cards: SkillCardView[] = [];
  for (const card of file.cards) {
    const page = await readTaskType(root, card.slug, deps.taskTypes);
    const kept = live === null ? null : card.episodes.filter((id) => live.has(id));
    const dryRunLive = live !== null && live.has(card.dryRun.episode);
    cards.push({
      id: card.id,
      slug: card.slug,
      name: page.ok ? page.page.name : null,
      version: card.version,
      files: card.files.map((f) => ({ name: f.name, text: f.text })),
      episodes: kept === null || live === null ? { live: null, gone: null } : { live: kept.map((id) => ({ id, title: live.get(id) ?? null })), gone: card.episodes.length - kept.length },
      // rt1 S-3: a dry run on a chat he forgot (or that is gone) shows nothing made from it; unknown hides it too.
      dryRun: { episode: { id: card.dryRun.episode, title: dryRunLive ? (live?.get(card.dryRun.episode) ?? null) : null }, output: dryRunLive ? card.dryRun.output : null },
      hisVersion: dryRunLive ? card.hisVersion : null,
      dryRunForgotten: live === null ? null : !dryRunLive,
      createdAt: card.createdAt,
      cardDigest: cardDigest(card),
    });
  }
  return { ok: true, cards };
}

type Missing = Extract<CardAct<never>, { found: false }>;
const missing = (act: Missing) => (act.reason === "unreadable" ? ({ ok: false, reason: "cards-unreadable" } as const) : ({ ok: false, reason: "no-such-card" } as const));

/** A card whose digest differs from the one listed, or whose chats cannot be read: refused before anything is written. */
type Refused = { ok: false; refused: "card-changed" | "chats-unreadable" };

/** Whether two versions' files are the same files: the same names, each with the same text. */
function sameFiles(a: readonly { name: string; text: string }[], b: readonly { name: string; text: string }[]): boolean {
  const byName = new Map(a.map((file) => [file.name, file.text] as const));
  return a.length === b.length && byName.size === a.length && b.every((file) => byName.get(file.name) === file.text);
}

/**
 * rt1 S-1: approveSkill records the version before it installs, so after an install that was refused (an entry he put in
 * the skill's folder) every later Approve meets version-exists. Then, and only when the saved version holds exactly the
 * card's files, by name and text, the press installs that saved version; any other saved version is refused as before.
 */
async function approveOrRetry(root: string, card: SkillCard, episodes: readonly string[], deps: CardCallsDeps): Promise<InstallResult> {
  const approved = await approveSkill(root, { slug: card.slug, version: card.version, files: card.files, episodes, digest: card.digest }, deps.install);
  if (approved.ok || approved.reason !== "version-exists") return approved;
  const saved = await deps.install.readVersion(root, card.slug, card.version, deps.install.store);
  if (!saved.ok || !sameFiles(saved.files, card.files)) return approved;
  return installVersion(root, card.slug, card.version, deps.install);
}

/** LRN-5: Approve installs the card's version through approveSkill; the card goes only when that succeeded. */
export async function approveCard(root: string, id: string, digest: string, deps: CardCallsDeps = nodeCardCallsDeps): Promise<SkillsApproveOutput> {
  const act = await actOnCard<InstallResult | Refused>(
    root,
    id,
    async (card) => {
      if (cardDigest(card) !== digest) return { ok: false, refused: "card-changed" };
      // rt1 S-3: only the chats still there and not forgotten are recorded; when that cannot be told, nothing is.
      const live = await readLiveEpisodeIds(root, { episodes: deps.page.episodes, fs: deps.page.fs });
      if (live === null) return { ok: false, refused: "chats-unreadable" };
      return approveOrRetry(
        root,
        card,
        card.episodes.filter((episode) => live.has(episode)),
        deps,
      );
    },
    deps.cards,
  );
  if (!act.found) return missing(act);
  const result = act.result;
  if (result.ok) return { ok: true, slug: result.slug, installed: result.installed, cardRemoved: act.cardRemoved };
  if ("refused" in result) return { ok: false, reason: result.refused };
  return result.reason === "unexpected-entry"
    ? { ok: false, reason: "skill-refused", refusal: result.reason, entry: result.entry ?? null }
    : { ok: false, reason: "skill-refused", refusal: result.reason };
}

/** LRN-4: Not yet appends his line (or "Not yet") to the corrections file as his correction naming the task type. */
export async function notYetCard(root: string, id: string, words: string, deps: CardCallsDeps = nodeCardCallsDeps): Promise<SkillCardsNotYetOutput> {
  const act = await actOnCard(root, id, (card) => saveSkillNotYet({ root, slug: card.slug, version: card.version, words, now: deps.now() }, deps.corrections), deps.cards);
  if (!act.found) return missing(act);
  const result = act.result;
  if (!result.ok) return { ok: false, reason: "not-recorded", refusal: result.reason };
  return { ok: true, slug: act.card.slug, cardRemoved: act.cardRemoved };
}

/** LRN-4: Never for this kind of work sets never in state/skills.json for the card's task type (an own entry only). */
export async function neverCard(root: string, id: string, deps: CardCallsDeps = nodeCardCallsDeps): Promise<SkillCardsNeverOutput> {
  const act = await actOnCard(
    root,
    id,
    (card) =>
      changeSkillsState(
        root,
        (state) => {
          const entry = Object.hasOwn(state.skills, card.slug) ? state.skills[card.slug] : { installed: null, versions: [], never: false, lastUsed: null };
          return { ...state, skills: { ...state.skills, [card.slug]: { ...entry, never: true } } };
        },
        deps.install.store,
      ),
    deps.cards,
  );
  if (!act.found) return missing(act);
  const result = act.result;
  if (!result.ok) return { ok: false, reason: "skill-refused", refusal: result.reason };
  return { ok: true, slug: act.card.slug, cardRemoved: act.cardRemoved };
}

const settingsInvalid = { ok: false as const, reason: "settings-invalid" as const };

/** skills.cards.list, skills.approve, skills.cards.not-yet and skills.cards.never. Each parses its input before the Zaki folder is looked up. */
export function createSkillCardHandlers(handlerDeps: ReadNoteHandlerDeps, deps: CardCallsDeps = nodeCardCallsDeps) {
  return {
    list: async (input: unknown): Promise<SkillCardsListOutput> => {
      skillCardsListRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      return root.ok ? listSkillCards(root.root, deps) : settingsInvalid;
    },
    approve: async (input: unknown): Promise<SkillsApproveOutput> => {
      const { id, cardDigest: digest } = skillsApproveRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      return root.ok ? approveCard(root.root, id, digest, deps) : settingsInvalid;
    },
    notYet: async (input: unknown): Promise<SkillCardsNotYetOutput> => {
      const { id, words } = skillCardsNotYetRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      return root.ok ? notYetCard(root.root, id, words, deps) : settingsInvalid;
    },
    never: async (input: unknown): Promise<SkillCardsNeverOutput> => {
      const { id } = skillCardsNeverRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      return root.ok ? neverCard(root.root, id, deps) : settingsInvalid;
    },
  };
}
