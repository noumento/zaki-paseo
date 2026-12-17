// The task type page's skill (BT-5h/T-0232: LRN-6, LRN-4). Read only, except Never: readSkillPage answers what
// state/skills.json holds for one skill, each version with the chats it came from that still exist and were not
// forgotten (readLiveEpisodeIds, the rule the task type cards use), by title, and whether the installed version rests
// on nothing. allowDrafts turns Never for this kind of work back off through the skill store's changeSkillsState,
// which is the only writer of the state file; it never writes when there is nothing to change.
import { type SkillsAllowDraftsOutput, skillsAllowDraftsRpc, type SkillsReadOutput, skillsReadRpc } from "../../shared/skills-rpc";
import { episodeListMeta } from "../episodes/rpc";
import { listEpisodes, nodeEpisodeStoreDeps, type EpisodeStoreDeps } from "../episodes/store";
import { readLiveEpisodeIds } from "../learning/state";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { taskRoot } from "../tasks/store";
import { changeSkillsState, nodeSkillStoreDeps, readSkillsState, type SkillRefusal, type SkillStoreDeps } from "./store";

export interface SkillPageDeps {
  store: SkillStoreDeps;
  episodes: EpisodeStoreDeps;
  fs: StoreFs;
}
export const nodeSkillPageDeps: SkillPageDeps = { store: nodeSkillStoreDeps, episodes: nodeEpisodeStoreDeps, fs: nodeStoreFs };

type Read = Extract<SkillsReadOutput, { ok: true }>;

/** The live chats' titles by id; null when the chats or the forgotten list cannot be read. */
export async function liveTitles(root: string, deps: SkillPageDeps): Promise<Map<string, string | null> | null> {
  const live = await readLiveEpisodeIds(root, { episodes: deps.episodes, fs: deps.fs });
  if (live === null) return null;
  try {
    const listed = await listEpisodes(root, episodeListMeta(), deps.episodes);
    if (!listed.ok) return null;
    const titles = new Map(listed.episodes.map((e) => [e.id, e.meta.title] as const));
    return new Map([...live].map((id) => [id, titles.get(id) ?? null] as const));
  } catch {
    return null;
  }
}

/** LRN-6: one skill as its task type page shows it; null skill when the state file holds nothing for it. */
export async function readSkillPage(root: string, slug: string, deps: SkillPageDeps = nodeSkillPageDeps): Promise<Read | SkillRefusal> {
  const read = await readSkillsState(root, deps.store);
  if (!read.ok) return read;
  const entry = Object.hasOwn(read.state.skills, slug) ? read.state.skills[slug] : undefined;
  if (entry === undefined) return { ok: true, slug, skill: null };
  const live = await liveTitles(root, deps);
  const versions = entry.versions.map((v) => {
    if (live === null) return { number: v.number, approvedAt: v.approvedAt, episodes: null, gone: null };
    const kept = v.episodes.filter((id) => live.has(id));
    return { number: v.number, approvedAt: v.approvedAt, episodes: kept.map((id) => ({ id, title: live.get(id) ?? null })), gone: v.episodes.length - kept.length };
  });
  const installed = entry.versions.find((v) => v.number === entry.installed);
  const restingOnNothing = installed === undefined ? false : live === null ? null : !installed.episodes.some((id) => live.has(id));
  return { ok: true, slug, skill: { installed: entry.installed, never: entry.never, versions, restingOnNothing } };
}

/** LRN-4: Never for this kind of work back off. Writes only when the skill is held and its Never is on. */
export async function allowDrafts(root: string, slug: string, deps: SkillPageDeps = nodeSkillPageDeps): Promise<{ ok: true; slug: string } | SkillRefusal> {
  const read = await readSkillsState(root, deps.store);
  if (!read.ok) return read;
  if (!Object.hasOwn(read.state.skills, slug) || !read.state.skills[slug].never) return { ok: true, slug };
  const changed = await changeSkillsState(
    root,
    (state) => (Object.hasOwn(state.skills, slug) ? { ...state, skills: { ...state.skills, [slug]: { ...state.skills[slug], never: false } } } : state),
    deps.store,
  );
  return changed.ok ? { ok: true, slug } : changed;
}

const refused = (refusal: SkillRefusal) => ({ ok: false as const, reason: "skill-refused" as const, refusal: refusal.reason });
const settingsInvalid = { ok: false as const, reason: "settings-invalid" as const };

/** skills.read and skills.allow-drafts. Each parses its input here before the Zaki folder is looked up. */
export function createSkillPageHandlers(handlerDeps: ReadNoteHandlerDeps, deps: SkillPageDeps = nodeSkillPageDeps) {
  return {
    read: async (input: unknown): Promise<SkillsReadOutput> => {
      const { slug } = skillsReadRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return settingsInvalid;
      const read = await readSkillPage(root.root, slug, deps);
      return read.ok ? read : refused(read);
    },
    allowDrafts: async (input: unknown): Promise<SkillsAllowDraftsOutput> => {
      const { slug } = skillsAllowDraftsRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return settingsInvalid;
      const done = await allowDrafts(root.root, slug, deps);
      return done.ok ? done : refused(done);
    },
  };
}
