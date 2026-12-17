// A project and its file (BT-4/T-0097: PRJ-1, PRJ-2). Shared by the server, which alone writes project
// files, and the client, which lists projects, so this module imports neither Node nor React Native.
// A project is the folder projects/{slug}/ in the Zaki folder: project.json (written only by the plugin),
// and pages/, which starts with Overview.md and is the user's own.
import { z } from "zod";

/** PRJ-1: a slug is 1 to 40 characters, the numeric suffix included. */
export const PROJECT_SLUG_MAX = 40;
/** Lower-case a to z and digits in runs joined by single hyphens; no hyphen at either end. */
export const PROJECT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const ProjectSlugSchema = z.string().min(1).max(PROJECT_SLUG_MAX).regex(PROJECT_SLUG_PATTERN);
export type ProjectSlug = z.infer<typeof ProjectSlugSchema>;

export const isProjectSlug = (value: string): boolean => ProjectSlugSchema.safeParse(value).success;

/** A proposal id (PRJ-6, made by T-0103): p- then 12 lower-case hex characters. A task names one in proposed_project. */
export const PROPOSAL_ID_PATTERN = /^p-[0-9a-f]{12}$/;
export const ProposalIdSchema = z.string().regex(PROPOSAL_ID_PATTERN);
export type ProposalId = z.infer<typeof ProposalIdSchema>;

/** Relative to the Zaki folder. */
export const PROJECTS_FOLDER = "projects";
/** In each project folder. */
export const PROJECT_FILE = "project.json";
export const PAGES_FOLDER = "pages";
export const OVERVIEW_PAGE = "Overview.md";

/** PRJ-1: the project setup makes. Its folder is BT-3's work folder, projects/general. */
export const GENERAL_SLUG = "general";
export const GENERAL_TITLE = "General";

/** TRD Part F global parameter: a project title is one line of at most 60 characters. */
export const PROJECT_TITLE_MAX = 60;

/** A project file is never larger than this; a larger file is not a project. */
export const MAX_PROJECT_FILE_BYTES = 16 * 1024;

export const PROJECT_STATUSES = ["active", "archived"] as const;
export const projectStatusSchema = z.enum(PROJECT_STATUSES);
export type ProjectStatus = z.infer<typeof projectStatusSchema>;

/** One line, no control character, no surrounding whitespace. */
export const projectTitleSchema = z
  .string()
  .min(1)
  .max(PROJECT_TITLE_MAX)
  .regex(/^[^\u0000-\u001f\u007f\u0085\u2028\u2029]*$/)
  .refine((title) => title === title.trim());

/** PRJ-1: the project file. `workspace` is the project workspace's id (PRJ-3, T-0099) or null. */
export const projectFileSchema = z.strictObject({
  title: projectTitleSchema,
  slug: ProjectSlugSchema,
  status: projectStatusSchema,
  created: z.iso.datetime(),
  updated: z.iso.datetime(),
  workspace: z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/).nullable(),
});
export type ProjectFile = z.infer<typeof projectFileSchema>;

/** A title as typed: line breaks and runs of whitespace become one space, then trimmed; null when not a valid title. */
export function cleanProjectTitle(text: string): string | null {
  const title = text.replace(/\s+/g, " ").trim();
  return projectTitleSchema.safeParse(title).success ? title : null;
}

/** Trims hyphens from both ends, then cuts at `max` and trims again, so a cut never leaves a trailing hyphen. */
function cutSlug(text: string, max: number): string {
  const trim = (value: string) => value.replace(/^-+|-+$/g, "");
  return trim(trim(text).slice(0, max));
}

/**
 * PRJ-1: the slug for a new project. Lower-case a to z and digits are kept (A to Z lower-cased), every run
 * of anything else becomes one hyphen, hyphens are trimmed from both ends and the result is cut at 40.
 * A title with nothing usable gets "project". When that name is taken by any entry in projects/, compared
 * without letter case, "-2", "-3", ... is added, with the title part cut so the whole slug stays within 40.
 */
export function makeSlug(title: string, takenNames: readonly string[]): string {
  const taken = new Set(takenNames.map((name) => name.toLowerCase()));
  // Only A to Z are lower-cased: any other letter is "anything else" and becomes a hyphen.
  const base = cutSlug(title.replace(/[A-Z]/g, (c) => c.toLowerCase()).replace(/[^a-z0-9]+/g, "-"), PROJECT_SLUG_MAX) || "project";
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const slug = cutSlug(base, PROJECT_SLUG_MAX - suffix.length) + suffix;
    if (!taken.has(slug)) return slug;
  }
}

/** The text of a project file. Parses first, so an invalid project throws and nothing is written. */
export function serializeProjectFile(project: ProjectFile): string {
  return JSON.stringify(projectFileSchema.parse(project), null, 2) + "\n";
}

/** Parses a project file's text strictly. Never throws. */
export function parseProjectFile(text: string): { ok: true; project: ProjectFile } | { ok: false } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  const parsed = projectFileSchema.safeParse(value);
  return parsed.success ? { ok: true, project: parsed.data } : { ok: false };
}

/** The first page of a new project (PRJ-1). */
export function overviewPageText(title: string): string {
  return `# ${title}\n`;
}
