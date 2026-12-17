// Learned skill versions and their state (BT-5h/T-0222: LRN-5, LRN-6, FLD-2). Every approved version of a skill is
// kept at know-how/skills/{slug}/v{n}/: its main file SKILL.md and a reference file {child slug}.md per child task
// type (LRN-10). Per-skill state lives in state/skills.json. The plugin is the only writer of both (sessions are
// denied edits by the shared settings file, version 6). Imported by both halves: no Node and no React Native here.
import { z } from "zod";
import { episodeIdSchema } from "./episode-id";
import { isTaskTypeSlug } from "./task-types";

/** The folder of skill versions, relative to the Zaki folder (FLD-2). */
export const SKILLS_FOLDER = "know-how/skills";
/** The main file of a version, in exactly this letter case. */
export const SKILL_MAIN_FILE = "SKILL.md";
/** The state file's name inside state/. */
export const SKILLS_STATE_FILE = "skills.json";
/** A file of a version is never larger than this. */
export const MAX_SKILL_FILE_BYTES = 64 * 1024;
/** A version holds at most this many files, its main file included. */
export const MAX_SKILL_FILES = 32;
export const MAX_SKILL_VERSION = 9999;

const REFERENCE_SUFFIX = ".md";

/**
 * Files Finder and Explorer write into a folder he opens (red-team rt1 S2): reading and listing skip exactly these
 * names, compared without letter case, rather than refusing a version for them. Copying a version anywhere (T-0230)
 * must never copy them: a copy takes only the files readSkillVersion returns.
 */
export const IGNORED_SYSTEM_FILE_NAMES: readonly string[] = [".ds_store", "desktop.ini", "thumbs.db"];

/** Whether a name in a skill folder is one of the operating system's own files. */
export function isIgnoredSystemFileName(name: string): boolean {
  return IGNORED_SYSTEM_FILE_NAMES.includes(name.toLowerCase());
}
/** skill.md is SKILL.md on a disk that ignores letter case, so no child slug may be "skill". */
const MAIN_FILE_STEM = "skill";
const VERSION_FOLDER = /^v([1-9][0-9]{0,3})$/;

/** A skill's slug is its task type's slug (LRN-2): the task type slug rule, checked before any path is built. */
export function isSkillSlug(value: unknown): boolean {
  return isTaskTypeSlug(value);
}

/** A reference file's name: a child task type's slug and ".md", in lower case, never "skill.md". */
export function isReferenceFileName(name: unknown): boolean {
  if (typeof name !== "string" || !name.endsWith(REFERENCE_SUFFIX)) return false;
  const stem = name.slice(0, -REFERENCE_SUFFIX.length);
  return stem !== MAIN_FILE_STEM && isTaskTypeSlug(stem);
}

/** A name a version may hold: SKILL.md or a reference file. */
export function isSkillFileName(name: unknown): boolean {
  return name === SKILL_MAIN_FILE || isReferenceFileName(name);
}

/** A version number: a whole number from 1 to 9999. */
export function isSkillVersionNumber(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_SKILL_VERSION;
}

/** The folder name of version n. */
export function versionFolderName(n: number): string {
  return "v" + n;
}

/** The version a folder name spells, or null for any other name (a leading zero, a capital V, a staging folder). */
export function versionOfFolderName(name: string): number | null {
  const match = VERSION_FOLDER.exec(name);
  return match === null ? null : Number(match[1]);
}

const isoTime = z.string().datetime({ offset: false });

export const skillVersionEntrySchema = z
  .object({
    number: z.number().refine(isSkillVersionNumber),
    approvedAt: isoTime,
    episodes: z.array(episodeIdSchema),
    /** SHA-256 hex of Judgement calls and His usual corrections at approval (server/skills/store.ts makes it). */
    digest: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

export const skillStateEntrySchema = z
  .object({
    installed: z.number().nullable(),
    versions: z.array(skillVersionEntrySchema),
    /** Never for this kind of work (LRN-4). */
    never: z.boolean(),
    lastUsed: isoTime.nullable(),
  })
  .strict()
  .refine((entry) => entry.versions.every((version, i) => i === 0 || version.number > entry.versions[i - 1].number), {
    message: "versions are listed once each, in number order",
  })
  .refine((entry) => entry.installed === null || entry.versions.some((version) => version.number === entry.installed), {
    message: "the installed version is one of the versions",
  });

export const skillsStateSchema = z
  .object({
    schema: z.literal(1),
    skills: z.record(z.string().refine(isSkillSlug), skillStateEntrySchema),
  })
  .strict();

export type SkillVersionEntry = z.infer<typeof skillVersionEntrySchema>;
export type SkillStateEntry = z.infer<typeof skillStateEntrySchema>;
export type SkillsState = z.infer<typeof skillsStateSchema>;

export const EMPTY_SKILLS_STATE: SkillsState = { schema: 1, skills: {} };

/** One file of a version: its name in the version folder and its whole text. */
export interface SkillFile {
  name: string;
  text: string;
}
