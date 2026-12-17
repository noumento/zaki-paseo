// An episode (BT-5f/T-0189: TRD Part K, EPI-3 and EPI-5). One file in episodes/{YYYY-MM}/ recording one
// stretch of one visible Paseo session. Shared by the server, which alone writes episodes, and the
// client, which shows them, so this module imports neither Node nor React Native.
//
// Text in an episode reaches a later learning session's prompt (Part L), so the schema admits only
// what EPI-3 lists: his words and Claude's last reply as blocks of text; tool names and file paths as
// single lines; a task's title, next step and its sources' note path, link and author. Nothing here
// can hold a tool's input beyond a name or a path, or a tool's output.
import { z } from "zod";
import { episodeIdSchema } from "./episode-id";
import { ProjectSlugSchema } from "./projects";
import { DRAFT_FILE_NAME, isTaskNotePath, sourceLinkFits, TASK_CAPS, taskIdSchema, taskStatusSchema } from "./tasks";
import { LEARNED_SKILL_NAME_PREFIX } from "./learned-skill";
import { isSkillSlug, isSkillVersionNumber } from "./skills";

/** TRD Part K "Episode caps", plus the orchestrator's bounds of the 2026-12-10 plan ruling. Characters are code points. */
export const EPISODE_CAPS = {
  /** His messages kept per episode, the newest. */
  messages: 40,
  /** Characters of each of his messages. */
  messageChars: 2000,
  /** Step lines kept per episode, the newest. */
  steps: 200,
  /** Characters of Claude's last reply. */
  replyChars: 4000,
  /** Characters of a step line, a brain page or a file written. */
  lineChars: 500,
  /** Characters of the session title. */
  titleChars: 200,
  /** Brain pages read kept per episode, the newest. */
  brainPages: 200,
  /** Files written kept per episode, the newest. */
  filesWritten: 200,
  /** Characters of the learning run's summary (Part L, DRM-3). */
  summaryChars: 2000,
  /** Characters of the learning run's outcome (Part L, DRM-4). */
  outcomeChars: 4000,
} as const;

/** EPI-3 / Part K "Episode open window": the close-by date is this many days after the last turn. */
export const EPISODE_OPEN_DAYS = 14;

/** A history episode (Part L, TTY-6) is built from a message he sent, with no session behind it. */
export const EPISODE_KINDS = ["task", "chat", "interview", "history"] as const;
export const EPISODE_STATUSES = ["open", "closed"] as const;

/** A Paseo session (agent) id or turn id: the shape task files already accept for a session. */
export const PASEO_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;

const codePoints = (text: string): number => Array.from(text).length;

/** Control characters other than a line break or a tab; a carriage return is one of them. */
const BLOCK_FORBIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f]/;
/** Every control character, and the line and paragraph separators a frontmatter line cannot hold. */
const LINE_FORBIDDEN = /[\u0000-\u001f\u007f\u0085\u2028\u2029]/;

/** Text shown as a quoted block: not empty, no carriage return or other control character but line break and tab. */
const blockText = (max: number) =>
  z.string().refine((text) => text.trim() !== "" && codePoints(text) <= max && !BLOCK_FORBIDDEN.test(text));

/** One line of text with no control character, not empty, not starting or ending with a space. */
const lineText = (max: number) =>
  z.string().refine((text) => text !== "" && text === text.trim() && codePoints(text) <= max && !LINE_FORBIDDEN.test(text));

/** A task's source as an episode keeps it: its note path, link and author, never its quote (EPI-5). */
export const episodeSourceSchema = z
  .strictObject({
    note: z.string().refine(isTaskNotePath),
    link: z.string().max(TASK_CAPS.link),
    author: lineText(TASK_CAPS.author).nullable(),
  })
  .refine(sourceLinkFits);
export type EpisodeSource = z.infer<typeof episodeSourceSchema>;

/** T-0214 (TTY-6): a link as a history Trigger keeps it: empty, or one a task source may hold for that note. */
const historyLinkFits = (source: { note: string; link: string }) => source.link === "" || sourceLinkFits(source);

/**
 * T-0214 (TTY-6, EPI-5): the note of the message he sent, by path and link, and the note it answered, by path, link
 * and author only; every value is read from the notes' frontmatter by the plugin, never from a session's text.
 */
export const historyTriggerSchema = z.strictObject({
  kind: z.literal("sent"),
  sent: z.strictObject({ note: z.string().refine(isTaskNotePath), link: z.string().max(TASK_CAPS.link) }).refine(historyLinkFits),
  answered: z
    .strictObject({ note: z.string().refine(isTaskNotePath), link: z.string().max(TASK_CAPS.link), author: lineText(TASK_CAPS.author).nullable() })
    .refine(historyLinkFits)
    .nullable(),
});
export type HistoryTrigger = z.infer<typeof historyTriggerSchema>;

/**
 * Trigger: his first message for a chat; for a task, its title, its next step as it stood at Start, and its sources;
 * for a history episode (T-0214), the note he sent and the note it answered.
 */
export const episodeTriggerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("message"), text: blockText(EPISODE_CAPS.messageChars) }),
  z.strictObject({
    kind: z.literal("task"),
    title: blockText(TASK_CAPS.title),
    nextStep: blockText(TASK_CAPS.nextStep),
    sources: z.array(episodeSourceSchema).max(TASK_CAPS.sources),
  }),
  historyTriggerSchema,
]);
export type EpisodeTrigger = z.infer<typeof episodeTriggerSchema>;

/** His verdict: one entry per task move after the episode started (EPI-3 note 2026-12-10), the new status and when. */
export const verdictEntrySchema = z.strictObject({ to: taskStatusSchema, at: z.iso.datetime() });
export type VerdictEntry = z.infer<typeof verdictEntrySchema>;

/**
 * TRU-6, LRN-9 (2) (BT-5i/T-0264): his review of a prepared draft, the last line of His verdict. The draft of the task's
 * drafts/{task id}/ that survives best into the note he sent (the note the edit measure reads), the share of its words
 * that survive as a whole percent rounded down, and the note's date. 100 only when every word survives.
 */
export const draftVerdictSchema = z.strictObject({ at: z.iso.datetime(), draft: z.string().regex(DRAFT_FILE_NAME), kept: z.number().int().min(0).max(100) });
export type DraftVerdict = z.infer<typeof draftVerdictSchema>;

const unique = (values: readonly string[]) => new Set(values).size === values.length;

/**
 * A task type's slug as an episode keeps it (TTY-3): lower-case letters, digits and hyphens, at most 60 characters,
 * starting with a letter or digit. Looser than the canonical slug rule (T-0203 owns it), which every slug it makes passes.
 */
export const EPISODE_TASK_TYPE_PATTERN = /^[a-z0-9][a-z0-9-]{0,59}$/;

/** LRN-9 (1), BT-5h/T-0235: the slug of a learned skill's name, "zaki-" and a skill slug; null for any other name. */
export function learnedSkillSlug(name: string): string | null {
  if (!name.startsWith(LEARNED_SKILL_NAME_PREFIX)) return null;
  const slug = name.slice(LEARNED_SKILL_NAME_PREFIX.length);
  return isSkillSlug(slug) ? slug : null;
}

/**
 * LRN-9 (1), BT-5h/T-0235: the learned skill an episode's chat used and the version installed at that turn; the
 * version is null when it cannot be known: state/skills.json unreadable or no entry for the skill; on the live hook, a
 * skill turned off or installed at a version approved after the turn; for a turn caught up late, any number of versions
 * approved by the turn's time other than one (server/episodes/capture.ts, versionAt).
 */
export const episodeSkillUsedSchema = z.strictObject({
  name: z.string().refine((name) => learnedSkillSlug(name) !== null),
  version: z.number().refine(isSkillVersionNumber).nullable(),
});
export type EpisodeSkillUsed = z.infer<typeof episodeSkillUsedSchema>;

export const episodeSchema = z.strictObject({
  // Frontmatter.
  id: episodeIdSchema,
  /** The Paseo session recorded; null only for a history episode, which has none (TTY-6). */
  session: z.string().regex(PASEO_ID_PATTERN).nullable(),
  title: lineText(EPISODE_CAPS.titleChars).nullable(),
  kind: z.enum(EPISODE_KINDS),
  task: taskIdSchema.nullable(),
  project: ProjectSlugSchema.nullable(),
  started: z.iso.datetime(),
  last_turn: z.iso.datetime(),
  close_by: z.iso.date(),
  status: z.enum(EPISODE_STATUSES),
  /** The one task type the learning run tagged (TTY-3), as its slug; null until then. */
  task_type: z.string().regex(EPISODE_TASK_TYPE_PATTERN).nullable(),
  /** LRN-9 (1), BT-5h/T-0235: the first learned skill the chat used, and its version at that turn; null when none. */
  skill_used: episodeSkillUsedSchema.nullable(),
  /** LRN-9 (2), BT-5h/T-0227: the edit measure, a share from 0 to 1 the plugin works out when the episode closes; null when none. */
  edit_measure: z.number().min(0).max(1).nullable(),
  /** LRN-9 (3), BT-5h/T-0227: the UTC date the episode was marked earlier practice; null when it is not. */
  earlier_practice: z.iso.date().nullable(),
  /** The ids of the turns recorded (EPI-3 note 2026-12-10), so a turn is appended at most once. */
  turns: z.array(z.string().regex(PASEO_ID_PATTERN)).refine(unique),
  // Sections.
  trigger: episodeTriggerSchema.nullable(),
  words: z.array(blockText(EPISODE_CAPS.messageChars)).max(EPISODE_CAPS.messages),
  steps: z.array(lineText(EPISODE_CAPS.lineChars)).max(EPISODE_CAPS.steps),
  brain_pages: z.array(lineText(EPISODE_CAPS.lineChars)).max(EPISODE_CAPS.brainPages).refine(unique),
  files_written: z.array(lineText(EPISODE_CAPS.lineChars)).max(EPISODE_CAPS.filesWritten).refine(unique),
  last_reply: blockText(EPISODE_CAPS.replyChars).nullable(),
  verdict: z.array(verdictEntrySchema),
  /** TRU-6 (T-0264): his review of the task's prepared draft, written once by the plugin when the episode closes; absent when none. */
  draft_verdict: draftVerdictSchema.optional(),
  /** The learning run's summary (DRM-3), written only by the plugin; quoted material. */
  summary: blockText(EPISODE_CAPS.summaryChars).nullable(),
  /** What happened afterwards (DRM-4), written only by the plugin; quoted material. */
  outcome: blockText(EPISODE_CAPS.outcomeChars).nullable(),
})
  // TTY-6: a history episode, and only a history episode, has no session.
  .refine((episode) => (episode.session === null) === (episode.kind === "history"))
  // T-0214: a sent-message Trigger belongs only to a history episode.
  .refine((episode) => episode.trigger?.kind !== "sent" || episode.kind === "history")
  // T-0264: a draft verdict belongs only to an episode that records a task.
  .refine((episode) => episode.draft_verdict === undefined || episode.task !== null);
export type Episode = z.infer<typeof episodeSchema>;

/** The frontmatter keys, in the order they are written. */
export const EPISODE_FRONTMATTER_KEYS = [
  "id",
  "session",
  "title",
  "kind",
  "task",
  "project",
  "started",
  "last_turn",
  "close_by",
  "status",
  "task_type",
  "skill_used",
  "edit_measure",
  "earlier_practice",
  "turns",
] as const satisfies readonly (keyof Episode)[];

/** Frontmatter keys a file may leave out; each reads as null (plan ruling 2026-12-10). Every other key is required. */
export const EPISODE_KEYS_ABSENT_AS_NULL = ["skill_used", "edit_measure", "earlier_practice"] as const;

/** The section headings, in the order they are written (EPI-3). */
export const EPISODE_SECTIONS = [
  "Trigger",
  "His words",
  "Steps",
  "Brain pages read",
  "Files written",
  "Last reply",
  "His verdict",
  "Summary",
  "Outcome",
] as const;
