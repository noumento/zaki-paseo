// Task type pages (BT-5g/T-0203: TTY-1, TTY-4, FLD-2). A task type is one page the plugin writes at
// know-how/task-types/{slug}.md: frontmatter (name, slug, part of, status, trust, trust set, episodes, updated), then
// TTY-1's ten sections in order. The plugin makes the slug from the name; a page reads back whole or is refused.
// Imported by both halves: no Node and no React Native here.
import { z } from "zod";
import { episodeIdSchema } from "./episode-id";

/** The folder of task type pages, relative to the Zaki folder (FLD-2). */
export const TASK_TYPES_FOLDER = "know-how/task-types";

/** TTY-1 planning note (2026-12-13): a slug is at most 60 characters, the numeric suffix included. */
export const TASK_TYPE_SLUG_MAX = 60;
export const TASK_TYPE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Slugs no page may take. claude and agents: on a disk that ignores letter case, claude.md IS CLAUDE.md, a file
 * Claude Code loads as instructions (T-0042). The rest: Windows device names, which never name a plain file.
 */
export const RESERVED_TASK_TYPE_SLUGS: readonly string[] = [
  "claude",
  "agents",
  "con",
  "prn",
  "aux",
  "nul",
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => [`com${n}`, `lpt${n}`]),
];

/** TTY-1's sections, in the order a page holds them; the heading text without "## ". Other tickets take this list. */
export const TASK_TYPE_SECTIONS = [
  "When it starts",
  "When it is due",
  "What goes in",
  "Usual steps",
  "Judgement calls",
  "His usual corrections",
  "What good looks like",
  "The deliverable",
  "Examples",
  "Expected and actual",
] as const;
export type TaskTypeSection = (typeof TASK_TYPE_SECTIONS)[number];

export const TASK_TYPE_STATUSES = ["active", "off"] as const;
/** Part N's trust levels (TRU-1). A new page is "suggest"; only his call (setTrust, BT-5i/T-0253) changes the level. */
export const TASK_TYPE_TRUST_LEVELS = ["suggest", "check-ins", "finished-work"] as const;

export const TASK_TYPE_CAPS = { name: 80, section: 8000, episodes: 200 } as const;
/** A page is never larger than this; a larger file is not a task type page. */
export const MAX_TASK_TYPE_FILE_BYTES = 64 * 1024;

export const TASK_TYPE_FRONTMATTER_KEYS = ["name", "slug", "part_of", "status", "trust", "trust_set", "episodes", "updated"] as const;
/**
 * TRU-1 (BT-5i/T-0253): trust_set, when he last set the trust level, is written only once he has set it, so a page
 * written before it existed has no such line and still reads back whole.
 */
const OPTIONAL_FRONTMATTER_KEYS: readonly string[] = ["trust_set"];

/** A slug the plugin may write a page under: the pattern, at most 60 characters, and not reserved. */
export function isTaskTypeSlug(value: unknown): boolean {
  return typeof value === "string" && value.length <= TASK_TYPE_SLUG_MAX && TASK_TYPE_SLUG_PATTERN.test(value) && !RESERVED_TASK_TYPE_SLUGS.includes(value);
}

export const taskTypeSlugSchema = z.string().refine(isTaskTypeSlug);

/** Trims hyphens from both ends, then cuts at `max` and trims again, so a cut never leaves a trailing hyphen. */
function cutSlug(text: string, max: number): string {
  const trim = (value: string) => value.replace(/^-+|-+$/g, "");
  return trim(trim(text).slice(0, max));
}

/** The slug base of a name with no usable letter or digit, such as one written in Greek (red-team rt1 SHOULD-4). */
export const FALLBACK_TASK_TYPE_SLUG = "task-type";

/**
 * TTY-1: the slug for a new task type's name, or null when the name is empty or only spaces. Accents are dropped
 * (é becomes e), A to Z are lower-cased, every run of anything else becomes one hyphen, hyphens are trimmed from
 * both ends and the result is cut at 60; a name left with nothing gets "task-type". When that slug is taken
 * (compared without letter case) or reserved, "-2", "-3", ... is added, with the name part cut so the whole slug
 * stays within 60.
 */
export function makeTaskTypeSlug(name: string, takenSlugs: readonly string[]): string | null {
  const taken = new Set([...takenSlugs.map((slug) => slug.toLowerCase()), ...RESERVED_TASK_TYPE_SLUGS]);
  const plain = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  if (name.trim() === "") return null;
  const base = cutSlug(plain.replace(/[A-Z]/g, (c) => c.toLowerCase()).replace(/[^a-z0-9]+/g, "-"), TASK_TYPE_SLUG_MAX) || FALLBACK_TASK_TYPE_SLUG;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const slug = cutSlug(base, TASK_TYPE_SLUG_MAX - suffix.length) + suffix;
    if (!taken.has(slug)) return slug;
  }
}

/** A control character other than a line break or tab. */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;

export const taskTypeNameSchema = z
  .string()
  .min(1)
  .max(TASK_TYPE_CAPS.name)
  .refine((name) => name === name.trim() && !/[\r\n\t]/.test(name) && !CONTROL.test(name));

/** Section text: no CR, no line a parser would read as a section heading, no leading or trailing line break. */
export const sectionTextSchema = z
  .string()
  .max(TASK_TYPE_CAPS.section)
  .refine((text) => !text.includes("\r") && !CONTROL.test(text) && !/^##(?:[ \t]|$)/m.test(text) && !text.startsWith("\n") && !text.endsWith("\n"));

const sectionsShape = Object.fromEntries(TASK_TYPE_SECTIONS.map((heading) => [heading, sectionTextSchema])) as Record<TaskTypeSection, typeof sectionTextSchema>;
export const taskTypeSectionsSchema = z.strictObject(sectionsShape);
export type TaskTypeSections = z.infer<typeof taskTypeSectionsSchema>;

export const taskTypePageSchema = z
  .strictObject({
    name: taskTypeNameSchema,
    slug: taskTypeSlugSchema,
    partOf: taskTypeSlugSchema.nullable(),
    status: z.enum(TASK_TYPE_STATUSES),
    trust: z.enum(TASK_TYPE_TRUST_LEVELS),
    trustSet: z.iso.datetime().optional(),
    episodes: z
      .array(episodeIdSchema)
      .max(TASK_TYPE_CAPS.episodes)
      .refine((ids) => new Set(ids).size === ids.length),
    updated: z.iso.datetime(),
    sections: taskTypeSectionsSchema,
  })
  .refine((page) => page.partOf !== page.slug);
export type TaskTypePage = z.infer<typeof taskTypePageSchema>;

/** Every section empty. */
export function emptySections(): TaskTypeSections {
  return Object.fromEntries(TASK_TYPE_SECTIONS.map((heading) => [heading, ""])) as TaskTypeSections;
}

/** The UTF-8 length of a string, without Node's Buffer (this module runs in the app too). */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** The text of a page. Parses first, so an invalid page, or one over the cap, throws and nothing is written. */
export function serializeTaskTypePage(page: TaskTypePage): string {
  const checked = taskTypePageSchema.parse(page);
  const values: Record<(typeof TASK_TYPE_FRONTMATTER_KEYS)[number], unknown> = {
    name: checked.name,
    slug: checked.slug,
    part_of: checked.partOf,
    status: checked.status,
    trust: checked.trust,
    trust_set: checked.trustSet,
    episodes: checked.episodes,
    updated: checked.updated,
  };
  const frontmatter = TASK_TYPE_FRONTMATTER_KEYS.filter((key) => values[key] !== undefined)
    .map((key) => `${key}: ${JSON.stringify(values[key])}`)
    .join("\n");
  const body = TASK_TYPE_SECTIONS.map((heading) => {
    const text = checked.sections[heading];
    return text === "" ? `## ${heading}\n` : `## ${heading}\n\n${text}\n`;
  }).join("\n");
  const out = `---\n${frontmatter}\n---\n\n${body}`;
  if (utf8Length(out) > MAX_TASK_TYPE_FILE_BYTES) throw new Error("A task type page over the size cap is never written");
  return out;
}

export type TaskTypeFileError = "no_frontmatter" | "frontmatter_not_closed" | "frontmatter_line" | "unknown_key" | "repeated_key" | "bad_value" | "missing_key" | "bad_body" | "invalid" | "too_large" | "not_canonical";

export type ParsedTaskTypeFile = { ok: true; page: TaskTypePage } | { ok: false; code: TaskTypeFileError };

/** Parses a page's text strictly; tolerates CRLF line endings. Never throws. */
export function parseTaskTypeFile(text: string): ParsedTaskTypeFile {
  if (utf8Length(text) > MAX_TASK_TYPE_FILE_BYTES) return { ok: false, code: "too_large" };
  const lf = text.replace(/\r\n/g, "\n");
  if (!lf.startsWith("---\n")) return { ok: false, code: "no_frontmatter" };
  const closing = lf.indexOf("\n---\n", 3);
  if (closing < 0) return { ok: false, code: "frontmatter_not_closed" };
  const values: Record<string, unknown> = {};
  for (const line of lf.slice(4, closing).split("\n")) {
    const match = FRONTMATTER_LINE.exec(line);
    if (!match) return { ok: false, code: "frontmatter_line" };
    const [, key, raw] = match;
    if (!(TASK_TYPE_FRONTMATTER_KEYS as readonly string[]).includes(key)) return { ok: false, code: "unknown_key" };
    if (Object.hasOwn(values, key)) return { ok: false, code: "repeated_key" };
    try {
      values[key] = JSON.parse(raw);
    } catch {
      return { ok: false, code: "bad_value" };
    }
  }
  if (TASK_TYPE_FRONTMATTER_KEYS.some((key) => !Object.hasOwn(values, key) && !OPTIONAL_FRONTMATTER_KEYS.includes(key))) return { ok: false, code: "missing_key" };

  const sections = readSections(lf.slice(closing + "\n---\n".length));
  if (sections === null) return { ok: false, code: "bad_body" };
  const parsed = taskTypePageSchema.safeParse({
    name: values.name,
    slug: values.slug,
    partOf: values.part_of,
    status: values.status,
    trust: values.trust,
    ...(Object.hasOwn(values, "trust_set") ? { trustSet: values.trust_set } : {}),
    episodes: values.episodes,
    updated: values.updated,
    sections,
  });
  if (!parsed.success) return { ok: false, code: "invalid" };
  // Reads back whole: the text must be exactly what the plugin writes for this page.
  let canonical: string;
  try {
    canonical = serializeTaskTypePage(parsed.data);
  } catch {
    return { ok: false, code: "too_large" };
  }
  if (canonical !== lf) return { ok: false, code: "not_canonical" };
  return { ok: true, page: parsed.data };
}

const FRONTMATTER_LINE = /^([a-z_]+): (.*)$/;
/** A line a reader takes for a section heading; no section text may hold one. */
const HEADING_LINE = /^##(?:[ \t]|$)/m;

/**
 * The ten sections' texts from a page's body, or null when the body is not exactly the ten headings in order,
 * each followed by nothing or by a blank line, its text and a line break. A section's text never holds a line
 * that starts with "##", so the next heading is found by search.
 */
function readSections(body: string): Record<string, string> | null {
  if (!body.startsWith("\n")) return null;
  let at = 1;
  const out: Record<string, string> = {};
  for (let i = 0; i < TASK_TYPE_SECTIONS.length; i++) {
    const heading = `## ${TASK_TYPE_SECTIONS[i]}\n`;
    if (!body.startsWith(heading, at)) return null;
    at += heading.length;
    const next = i + 1 < TASK_TYPE_SECTIONS.length ? body.indexOf(`\n## ${TASK_TYPE_SECTIONS[i + 1]}\n`, at) : body.length;
    if (next < 0) return null;
    const segment = body.slice(at, next);
    if (segment === "") out[TASK_TYPE_SECTIONS[i]] = "";
    else if (segment.length >= 3 && segment.startsWith("\n") && segment.endsWith("\n") && !HEADING_LINE.test(segment.slice(1, -1))) out[TASK_TYPE_SECTIONS[i]] = segment.slice(1, -1);
    else return null;
    at = next + 1;
  }
  return out;
}
