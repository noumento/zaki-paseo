// Which task types are due a skill draft (BT-5h/T-0229: LRN-1, LRN-9, LRN-10; TRD Part M's skill threshold, skill
// redraft rule and skill caps). Worked out once, before a learning run builds its request: the request prints the
// answer and apply judges drafts against that same value (T-0226 red-team S2), never a second working-out.
//
// A task type is due when all of these hold (the ticket's list, with the orchestrator's rulings R1 to R6):
// - it is active and has no parent (LRN-10);
// - at least the skill threshold of COUNTED episodes: closed, tagged it or one of its active children, never marked
//   earlier practice (LRN-9 (3)), of a chat he has not forgotten; and not all of them history episodes (R1);
// - Never for this kind of work is not set in state/skills.json (LRN-4), and no card for it is waiting;
// - no approved version yet, or, since the highest approved version (installed or turned off, R6), the redraft rule
//   holds: a corrections entry naming its page, a change of the Judgement calls / His usual corrections digest kept
//   with the version (T-0222), at least 3 more counted episodes not cited by the version and started after its
//   approval (R6), or the edit measure got worse (false until T-0235 records the skill used per episode);
// - at most one draft per 7 days (from the version's approval or the last draft tried) unless he corrected something
//   since.
// At most one task type is named per run, and none when a draft was tried today (R2, one card a night). Any state that
// cannot be read names none: drafting nothing is the closed side.
import { LEARNING_CAPS } from "../../shared/learning-result";
import type { SkillCardsFile } from "../../shared/skill-cards";
import type { SkillsState } from "../../shared/skills";
import { TASK_TYPES_FOLDER } from "../../shared/task-types";
import { localDate, readCorrectionsText } from "../brain/correct";
import { parseEpisodeFile } from "../episodes/format";
import { listEpisodes, type EpisodeParser, type EpisodeStoreMeta } from "../episodes/store";
import type { SkillDraftDue } from "../learning/check";
import { readForgottenSessions } from "../learning/state";
import { readTaskType, listTaskTypes } from "../task-types/store";
import { ZAKI_SCREEN_MARK } from "../templates/corrections";
import { own, readSkillCards } from "./cards";
import { readSkillsState, skillSectionsDigest } from "./store";

/** TRD Part M, the skill threshold: closed episodes of the task type and its children together. */
export const SKILL_THRESHOLD = 3;
/** The skill redraft rule: this many more closed episodes since the current version. */
export const REDRAFT_EPISODES = 3;
/** The skill redraft rule: at most one new version per 7 days unless he corrected something. */
export const REDRAFT_SPACING_MS = 7 * 24 * 60 * 60 * 1000;
/** A due entry lists at most this many episodes, the most recent first: the request's own cap. */
export const MAX_DUE_EPISODES = LEARNING_CAPS.proposalEpisodes;

/** A task type as the due rule reads it. */
export interface DueTaskType {
  slug: string;
  partOf: string | null;
  status: "active" | "off";
}

/** An episode as the due rule reads it. */
export interface DueEpisode {
  id: string;
  kind: string;
  status: "open" | "closed";
  taskType: string | null;
  earlierPractice: string | null;
  session: string | null;
  started: string;
}

export interface DueInputs {
  taskTypes: readonly DueTaskType[];
  episodes: readonly DueEpisode[];
  /** The session ids of the chats he has forgotten. */
  forgotten: ReadonlySet<string>;
  skills: SkillsState;
  cards: SkillCardsFile;
  /** The digest of each top-level active task type's page now, for the types with an approved version. */
  digests: ReadonlyMap<string, string>;
  /** The corrections file's text; empty when there is none. */
  corrections: string;
  now: Date;
  /** His calendar date of an instant (the daemon's local date); the corrections file's entries are dated with it. */
  localDate(at: Date): string;
}

/**
 * LRN-9 (2): whether the edit measure of the current version got worse. Always false until T-0235 records the skill
 * and version each episode used, without which no per-version average exists.
 */
export function editMeasureWorse(): boolean {
  return false;
}

const ENTRY_DATE = /^- ([0-9]{4}-[0-9]{2}-[0-9]{2}): /;

/** Where the JSON string starting at `start` ends (one past its closing quote), or -1 when there is none there. */
function jsonStringEnd(line: string, start: number): number {
  if (line[start] !== '"') return -1;
  for (let at = start + 1; at < line.length; at++) {
    if (line[at] === "\\") at += 1;
    else if (line[at] === '"') return at + 1;
  }
  return -1;
}

/**
 * Whether the corrections file holds his correction of a line of the task type's page, dated on or after `since` (his
 * local date; entries carry only a date, so one made earlier that same day counts: his Not yet on the morning after a
 * card must). Only the plugin's own framing counts (T-0229 rt1 S-1): the date, his words as one JSON string, then
 * exactly " (his correction from the Zaki screen; the line it corrects, on the task type page {page}, " as
 * taskTypeCorrectionEntry writes it. The quoted line after it is other people's text, so a page path inside it, or
 * anywhere else on the line, never counts.
 */
export function correctedSince(corrections: string, slug: string, since: string): boolean {
  const framing = ` (${ZAKI_SCREEN_MARK}; the line it corrects, on the task type page ${TASK_TYPES_FOLDER}/${slug}.md, `;
  return corrections.split(/\r?\n/).some((line) => {
    const dated = ENTRY_DATE.exec(line);
    if (dated === null || dated[1] < since) return false;
    const end = jsonStringEnd(line, dated[0].length);
    return end !== -1 && line.startsWith(framing, end);
  });
}

/** Code-unit order, never locale order. */
const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

/** LRN-1: the task types due a draft (at most one), each with the episodes a draft may rest on. */
export function dueSkillDrafts(inputs: DueInputs): SkillDraftDue[] {
  const { now, localDate } = inputs;
  // R2: one card a night; a draft tried today, for any type, names none.
  const today = localDate(now);
  if (Object.values(inputs.cards.drafted).some((at) => localDate(new Date(at)) === today)) return [];
  const active = inputs.taskTypes.filter((type) => type.status === "active");
  const candidates: { slug: string; hasSkill: boolean; counted: DueEpisode[] }[] = [];
  for (const type of active) {
    if (type.partOf !== null) continue;
    const entry = own(inputs.skills.skills, type.slug);
    if (entry?.never === true) continue;
    if (inputs.cards.cards.some((card) => card.slug === type.slug)) continue;
    const family = new Set([type.slug, ...active.filter((child) => child.partOf === type.slug).map((child) => child.slug)]);
    const counted = inputs.episodes.filter(
      (episode) =>
        episode.status === "closed" &&
        episode.taskType !== null &&
        family.has(episode.taskType) &&
        episode.earlierPractice === null &&
        (episode.session === null || !inputs.forgotten.has(episode.session)),
    );
    if (counted.length < SKILL_THRESHOLD || !counted.some((episode) => episode.kind !== "history")) continue;
    // The highest approved version is the last: state/skills.json's schema refuses versions out of number order (rt1 N-10).
    const latest = entry?.versions.at(-1);
    if (latest !== undefined) {
      const digest = inputs.digests.get(type.slug);
      if (digest === undefined) continue;
      const approved = Date.parse(latest.approvedAt);
      const cited = new Set(latest.episodes);
      const more = counted.filter((episode) => !cited.has(episode.id) && Date.parse(episode.started) > approved).length;
      const redraft =
        correctedSince(inputs.corrections, type.slug, localDate(new Date(approved))) || digest !== latest.digest || more >= REDRAFT_EPISODES || editMeasureWorse();
      if (!redraft) continue;
    }
    // At most one draft per 7 days, from the version's approval or the last draft tried, unless corrected since.
    const anchors = [latest?.approvedAt, own(inputs.cards.drafted, type.slug)].filter((at): at is string => at !== undefined).map((at) => Date.parse(at));
    if (anchors.length > 0) {
      const anchor = Math.max(...anchors);
      if (now.getTime() - anchor < REDRAFT_SPACING_MS && !correctedSince(inputs.corrections, type.slug, localDate(new Date(anchor)))) continue;
    }
    candidates.push({ slug: type.slug, hasSkill: latest !== undefined, counted });
  }
  candidates.sort((a, b) => Number(a.hasSkill) - Number(b.hasSkill) || b.counted.length - a.counted.length || cmp(a.slug, b.slug));
  const first = candidates.at(0);
  if (first === undefined) return [];
  const recent = [...first.counted].sort((a, b) => Date.parse(b.started) - Date.parse(a.started) || cmp(b.id, a.id));
  return [{ slug: first.slug, episodes: recent.slice(0, MAX_DUE_EPISODES).map((episode) => episode.id) }];
}

/** What the runner gets: the due list and the active task types' parents (each null when it has none). */
export interface SkillDraftsDueRead {
  due: SkillDraftDue[];
  parents: Map<string, string | null>;
}

/** The reads the due rule needs; each answers null when its state cannot be read. */
export interface DueReadDeps {
  listTaskTypes(root: string): Promise<DueTaskType[] | null>;
  listEpisodes(root: string): Promise<DueEpisode[] | null>;
  readForgotten(root: string): Promise<Set<string> | null>;
  readSkills(root: string): Promise<SkillsState | null>;
  readCards(root: string): Promise<SkillCardsFile | null>;
  /** The page's skillSectionsDigest (T-0222) now; null when the page cannot be read. */
  readPageDigest(root: string, slug: string): Promise<string | null>;
  /** The corrections file's text, empty when there is none; null when it cannot be read. */
  readCorrections(root: string): Promise<string | null>;
  now(): Date;
  localDate(at: Date): string;
  log(line: string): void;
}

/** LRN-1: reads the state and names the due task types. Never throws; a state that cannot be read names none. */
export async function readSkillDraftsDue(root: string, deps: DueReadDeps): Promise<SkillDraftsDueRead> {
  const none = (what: string, parents = new Map<string, string | null>()): SkillDraftsDueRead => {
    deps.log(`zaki-paseo: no skill draft is due: ${what} could not be read`);
    return { due: [], parents };
  };
  try {
    const taskTypes = await deps.listTaskTypes(root);
    if (taskTypes === null) return none("the task types");
    const parents = new Map(taskTypes.filter((type) => type.status === "active").map((type) => [type.slug, type.partOf] as const));
    const episodes = await deps.listEpisodes(root);
    if (episodes === null) return none("the episodes", parents);
    const forgotten = await deps.readForgotten(root);
    if (forgotten === null) return none("the forgotten chats", parents);
    const skills = await deps.readSkills(root);
    if (skills === null) return none("state/skills.json", parents);
    const cards = await deps.readCards(root);
    if (cards === null) return none("state/skill-cards.json", parents);
    const corrections = await deps.readCorrections(root);
    if (corrections === null) return none("the corrections file", parents);
    const digests = new Map<string, string>();
    for (const type of taskTypes) {
      if (type.status !== "active" || type.partOf !== null || (own(skills.skills, type.slug)?.versions.length ?? 0) === 0) continue;
      const digest = await deps.readPageDigest(root, type.slug);
      if (digest !== null) digests.set(type.slug, digest);
    }
    return { due: dueSkillDrafts({ taskTypes, episodes, forgotten, skills, cards, digests, corrections, now: deps.now(), localDate: deps.localDate }), parents };
  } catch {
    return none("the learning state");
  }
}

const dueEpisodes: EpisodeParser<EpisodeStoreMeta & { readonly row: DueEpisode }> = (text) => {
  const parsed = parseEpisodeFile(text);
  if (!parsed.ok) return null;
  const e = parsed.episode;
  return { id: e.id, sessionId: e.session, started: e.started, row: { id: e.id, kind: e.kind, status: e.status, taskType: e.task_type, earlierPractice: e.earlier_practice, session: e.session, started: e.started } };
};

/** The running plugin's reads. */
export function nodeDueDeps(log: (line: string) => void): DueReadDeps {
  return {
    listTaskTypes: async (root) => {
      const listed = await listTaskTypes(root);
      return listed.ok ? listed.taskTypes.map(({ slug, partOf, status }) => ({ slug, partOf, status })) : null;
    },
    listEpisodes: async (root) => {
      const listing = await listEpisodes(root, dueEpisodes);
      return listing.ok ? listing.episodes.map((listed) => listed.meta.row) : null;
    },
    readForgotten: (root) => readForgottenSessions(root),
    readSkills: async (root) => {
      const read = await readSkillsState(root);
      return read.ok ? read.state : null;
    },
    readCards: (root) => readSkillCards(root),
    readPageDigest: async (root, slug) => {
      const page = await readTaskType(root, slug);
      return page.ok ? skillSectionsDigest(page.page.sections["Judgement calls"], page.page.sections["His usual corrections"]) : null;
    },
    readCorrections: readCorrectionsText,
    now: () => new Date(),
    localDate,
    log,
  };
}
