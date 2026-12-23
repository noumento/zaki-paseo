// A task and its file (BT-3/T-0087: TSK-3, TSK-10). Shared by the server, which alone writes task
// files, and the client, which renders the board, so this module imports neither Node nor React
// Native. A task file is tasks/{task id}.md: frontmatter with one key per line, each value written
// as JSON (JSON is YAML, so the file stays readable, and a value can never carry a line break or a
// second key), then a Brief section and a Next step section.
import { z } from "zod";
import { isBrainTypeShape } from "./brain-rpc";
import { isPageName } from "./brain-names";
import { isValidNoteFileName, RUN_ID_PATTERN, SOURCE_ID_PATTERN, sourceIdSchema } from "./gather";
import { isPagePath } from "./page-names";
import { isProjectSlug, PAGES_FOLDER, PROJECTS_FOLDER, ProjectSlugSchema, ProposalIdSchema } from "./projects";
import { taskTypeSlugSchema } from "./task-types";

/** A task id: t- then 12 lower-case hex characters, made by the plugin. */
export const TASK_ID_PATTERN = /^t-[0-9a-f]{12}$/;
export const taskIdSchema = z.string().regex(TASK_ID_PATTERN);
export type TaskId = z.infer<typeof taskIdSchema>;

export const isTaskId = (value: string): boolean => TASK_ID_PATTERN.test(value);

/** The task folder, relative to the Zaki folder. */
export const TASKS_FOLDER = "tasks";

/** TSK-10: the working folder of task sessions, relative to the Zaki folder. The one place a
 * ruling on BT-3/T-0086's measurement changes it. */
export const WORK_FOLDER = "projects/general";

/** The file name of a task: its id then .md. Throws on an id of the wrong shape. */
export function taskFileName(id: string): string {
  return taskIdSchema.parse(id) + ".md";
}

/** The task id a file name carries, or null unless the name is exactly a task id then .md. */
export function taskIdFromFileName(name: string): string | null {
  if (!name.endsWith(".md")) return null;
  const id = name.slice(0, -".md".length);
  return isTaskId(id) ? id : null;
}

export const TASK_STATUSES = ["triage", "todo", "in_progress", "done", "rejected"] as const;
export const taskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

/** TSK-7's reasons for a rejection. */
export const REJECT_REASONS = ["not_mine", "already_done", "not_actionable", "duplicate", "wrong_details", "other"] as const;
export const rejectReasonSchema = z.enum(REJECT_REASONS);
export type RejectReason = z.infer<typeof rejectReasonSchema>;

/** TRD Part E global parameters (field caps); dueWording and author are the orchestrator's. */
export const TASK_CAPS = {
  title: 120,
  author: 120,
  quote: 300,
  brief: 600,
  nextStep: 1000,
  rejectNote: 500,
  dueWording: 200,
  link: 2000,
  sources: 10,
  related: 5,
  /** TSK-17 (BT-6d/T-0310): who or what a coming-back task is waiting to hear from. */
  watch: 80,
} as const;

/** One line with no control character at all. */
const ONE_LINE = /^[^\u0000-\u001f\u007f]*$/;
const oneLine = (max: number) => z.string().min(1).max(max).regex(ONE_LINE);

/** A raw note's path relative to the Zaki folder: sources/{source id}/{run id}/{note file name}. */
export function isTaskNotePath(value: string): boolean {
  const parts = value.split("/");
  return (
    parts.length === 4 &&
    parts[0] === "sources" &&
    SOURCE_ID_PATTERN.test(parts[1]) &&
    RUN_ID_PATTERN.test(parts[2]) &&
    isValidNoteFileName(parts[3])
  );
}

/** An http or https link with no whitespace or control character. */
export const TASK_LINK_PATTERN = /^https?:\/\/[^\s\u0000-\u001f\u007f]+$/i;

/** PG-6, PG-7: the source id of a page snapshot's notes (the server's PAGES_SOURCE; a test pins the two equal). */
export const PAGE_NOTES_SOURCE = "pages";

/** PG-7: a page's path relative to the Zaki folder, projects/{slug}/pages/{page path}, as a page note's link. */
export function isPageLink(link: string): boolean {
  const [projects, slug, pages, ...rest] = link.split("/");
  return projects === PROJECTS_FOLDER && isProjectSlug(slug ?? "") && pages === PAGES_FOLDER && isPagePath(rest.join("/"));
}

/**
 * TSK-2 widened by PG-7: a source whose note is under sources/pages/ carries a page link and nothing else;
 * every other source carries an http or https link.
 */
export function sourceLinkFits(source: { note: string; link: string }): boolean {
  // The note's shape is already held to sources/{source id}/{run id}/{note file} by isTaskNotePath.
  const pageNote = source.note.split("/")[1] === PAGE_NOTES_SOURCE;
  return pageNote ? isPageLink(source.link) : TASK_LINK_PATTERN.test(source.link);
}

/** A source's fields before the link rule; the rule is applied by each schema built on them. */
export const taskSourceShape = {
  note: z.string().refine(isTaskNotePath),
  link: z.string().max(TASK_CAPS.link),
  quote: z.string().max(TASK_CAPS.quote),
  /** From the raw note's frontmatter, filled by the plugin at ingest, never from a draft. */
  author: oneLine(TASK_CAPS.author).nullable(),
};

export const taskSourceSchema = z.strictObject(taskSourceShape).refine(sourceLinkFits);
export type TaskSource = z.infer<typeof taskSourceSchema>;

export const relatedPageSchema = z.strictObject({
  type: z.string().refine(isBrainTypeShape),
  page: z.string().refine(isPageName),
});
export type RelatedPage = z.infer<typeof relatedPageSchema>;

/**
 * A section's text: no carriage return, no surrounding whitespace, and no line that starts with "#",
 * so a section can never open a heading that would end it early.
 */
/**
 * TRU-4 (BT-5i/T-0262): a draft's file name, the prepare run's output shape (server/prepare/request.ts
 * PREPARE_OUTPUT_NAME; a test pins the two equal). Copy-back also refuses instruction-file and device names.
 */
export const DRAFT_FILE_NAME = /^[a-z0-9][a-z0-9-]{0,59}\.md$/;
/** TRU-4: the most files one prepare run's drafts hold. */
export const MAX_DRAFT_FILES = 10;

const sectionText = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .refine((text) => !text.includes("\r") && text === text.trim() && !/(^|\n)#/.test(text));

/** The most characters of a calendar's event id and of a meeting's title. */
export const MEETING_CAPS = { event: 1024, title: 300 } as const;

/** A connector's own event id: printable ASCII without spaces, kept exactly as given. */
export const meetingEventIdSchema = z.string().max(MEETING_CAPS.event).regex(/^[\x21-\x7e]+$/);
/** A meeting's title, other people's text: one line, no control, direction mark or lone surrogate. Empty when it has none. */
export const meetingTitleSchema = z
  .string()
  .max(MEETING_CAPS.title)
  .regex(/^[^\p{Cc}\p{Cs}\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]*$/u);

const meetingRefShape = {
  /** The source id of the connector whose calendar holds it. */
  connector: sourceIdSchema,
  event: meetingEventIdSchema,
  /** For a recurring event, the local date the occurrence starts on; otherwise null (shared/calendar.ts). */
  occurrence: z.iso.date().nullable(),
};
/** Which meeting: these three fields and nothing else. Here, not in shared/calendar.ts, which imports this module. */
export const meetingRefSchema = z.strictObject(meetingRefShape);
export type MeetingRef = z.infer<typeof meetingRefSchema>;

/** TSK-16: a task's meeting. The date and title are the meeting's when the task was made; the ref alone finds it. */
export const meetingLinkSchema = z.strictObject({ ...meetingRefShape, date: z.iso.date(), title: meetingTitleSchema });
export type MeetingLink = z.infer<typeof meetingLinkSchema>;

/**
 * TSK-17 (BT-6d/T-0310): who or what a task is waiting to hear from, in a few words. Often a source's author, so other
 * people's text: one trimmed line with no control, line or paragraph separator, direction mark or lone surrogate.
 */
export const watchSchema = z
  .string()
  .min(1)
  .max(TASK_CAPS.watch)
  .regex(/^[^\p{Cc}\p{Cs}\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]*$/u)
  .refine((text) => text === text.trim());

/**
 * TSK-17: the day a task comes back, what it waits to hear from (or null), when it was set aside, and, once compile
 * routed an answer to it (TSK-20), when and which of the task's sources answered, by its note path.
 */
export const comeBackSchema = z.strictObject({
  on: z.iso.date(),
  watch: watchSchema.nullable(),
  set: z.iso.datetime(),
  reply: z.strictObject({ at: z.iso.datetime(), note: z.string().refine(isTaskNotePath) }).optional(),
});
export type ComeBackKey = z.infer<typeof comeBackSchema>;

const taskObjectSchema = z.strictObject({
  id: taskIdSchema,
  title: oneLine(TASK_CAPS.title),
  status: taskStatusSchema,
  created: z.iso.datetime(),
  updated: z.iso.datetime(),
  due: z.strictObject({ date: z.iso.date(), wording: oneLine(TASK_CAPS.dueWording) }).nullable(),
  /** Empty only on a task that belongs to a meeting (TSK-16). */
  sources: z.array(taskSourceSchema).max(TASK_CAPS.sources),
  related: z.array(relatedPageSchema).max(TASK_CAPS.related),
  session: z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/).nullable(),
  rejectReason: rejectReasonSchema.nullable(),
  rejectNote: z.string().max(TASK_CAPS.rejectNote).nullable(),
  /** PRJ-4: the slug of the task's project, or null. */
  project: ProjectSlugSchema.nullable(),
  /** PRJ-4: the id of a project compile proposed for it (PRJ-6), or null. */
  proposed_project: ProposalIdSchema.nullable(),
  /**
   * TTY-3 (BT-5g/T-0211): the slug of the task type compile tagged it with, kept at ingest only while that page was
   * active. Absent on an untagged task, so a task written before BT-5g reads as untagged; read it with taskTypeOf.
   */
  task_type: taskTypeSlugSchema.optional(),
  /**
   * TRU-4 (BT-5i/T-0262): written when he presses Keep (Triage to To do) and cleared by Undo of Keep. Absent on a
   * task never kept since, so a task kept before T-0262 is never prepared.
   */
  kept: z.iso.datetime().optional(),
  /** TRU-4: the names copy-back put in drafts/{task id}/, each once. Absent until a prepare run's drafts landed. */
  drafts: z
    .array(z.string().regex(DRAFT_FILE_NAME))
    .min(1)
    .max(MAX_DRAFT_FILES)
    .refine((names) => new Set(names).size === names.length)
    .optional(),
  /**
   * TRU-4 (BT-5i/T-0269, the Human's ruling of 2026-12-15, "Skip started tasks"): the time of the task's first Start,
   * written by Start and never cleared or overwritten, so a task he started is never prepared, even back in To do.
   */
  started: z.iso.datetime().optional(),
  /**
   * TSK-14 (BT-6b/T-0288): the asked date, the user's local date (YYYY-MM-DD) of the earliest source note's own date,
   * read by the plugin at ingest, never from a draft. Absent on a task written before TSK-14 or whose notes' dates
   * could not be read.
   */
  asked: z.iso.date().optional(),
  /** TSK-16 (BT-6c/T-0294): the meeting the task belongs to. Absent on every other task. */
  meeting: meetingLinkSchema.optional(),
  /** TSK-17 (BT-6d/T-0310): written only by the plugin; never changes the status. Absent on a task not set aside. */
  come_back: comeBackSchema.optional(),
  brief: sectionText(0, TASK_CAPS.brief),
  nextStep: sectionText(1, TASK_CAPS.nextStep),
});
/**
 * TSK-17: a reply names one of the task's own sources by its note path. Zod 4 runs this object-level refine only once
 * every field has its type (a failed type check stops it; a failed refine inside a field does not), measured on the
 * pinned zod in BT-6d/T-0310, so `sources` is an array of sources here.
 */
export const taskSchema = taskObjectSchema
  .refine((task) => task.sources.length > 0 || task.meeting !== undefined)
  .refine((task) => task.come_back?.reply === undefined || task.sources.some((source) => source.note === task.come_back?.reply?.note));
export type Task = z.infer<typeof taskSchema>;

/** The frontmatter keys in the order they are written. Brief and next step are sections. */
export const TASK_FRONTMATTER_KEYS = [
  "id",
  "title",
  "status",
  "created",
  "updated",
  "due",
  "sources",
  "related",
  "session",
  "rejectReason",
  "rejectNote",
  "project",
  "proposed_project",
  "task_type",
  "kept",
  "drafts",
  "started",
  "asked",
  "meeting",
  "come_back",
] as const;

/** PRJ-4: the keys a task file written before BT-4 lacks; each reads as null when absent. Every other key is required but the optional ones. */
export const TASK_KEYS_ADDED_BY_BT4 = ["project", "proposed_project"] as const;

/**
 * The keys written only when they have a value: task_type (TTY-3; absent, the task is untagged), kept and drafts (TRU-4,
 * BT-5i/T-0262), started (TRU-4, BT-5i/T-0269), asked (TSK-14, BT-6b/T-0288), meeting (TSK-16, BT-6c/T-0294), come_back (TSK-17,
 * BT-6d/T-0310). Every other key is written always.
 */
export const OPTIONAL_TASK_KEYS: readonly string[] = ["task_type", "kept", "drafts", "started", "asked", "meeting", "come_back"];

/** TSK-19: whether a task is coming back, or back and why. Null for a task without come_back. */
export type ComeBack =
  | null
  | { state: "coming_back"; on: string; watch: string | null }
  | { state: "back"; reason: "reply" | "no_reply" | "reminder" };

/**
 * TSK-19: the one answer, for the server and the client, to whether a task is coming back or back and why. `today` is
 * her local date (YYYY-MM-DD); dates are fixed-width ISO text, so code-unit order is date order. A reply brings a task
 * back whatever its day; otherwise it is back once its day is today or earlier, for no reply yet when a watch was set
 * and as a reminder when none was.
 */
export function comeBackOf(task: Pick<Task, "come_back">, today: string): ComeBack {
  const comeBack = task.come_back;
  if (comeBack === undefined) return null;
  if (comeBack.reply !== undefined) return { state: "back", reason: "reply" };
  if (comeBack.on > today) return { state: "coming_back", on: comeBack.on, watch: comeBack.watch };
  return { state: "back", reason: comeBack.watch === null ? "reminder" : "no_reply" };
}

/**
 * TSK-18: the latest day a task can be set aside to, the same date a year after `today` (29 February goes to 1 March).
 * Pure: today in, a date out.
 */
export function latestComeBackDay(today: string): string {
  const [year, month, day] = today.split("-").map(Number);
  return new Date(Date.UTC(year + 1, month - 1, day)).toISOString().slice(0, 10);
}

/** TTY-3: the slug a task is tagged with, or null when it has none (a task file from before BT-5g included). */
export function taskTypeOf(task: Pick<Task, "task_type">): string | null {
  return task.task_type ?? null;
}

export const BRIEF_HEADING = "## Brief";
export const NEXT_STEP_HEADING = "## Next step";

/** A task file is never larger than this; a larger file is not a task. */
export const MAX_TASK_FILE_BYTES = 64 * 1024;

export type TaskFileError =
  | "no_frontmatter"
  | "frontmatter_not_closed"
  | "frontmatter_line"
  | "unknown_key"
  | "repeated_key"
  | "bad_value"
  | "missing_key"
  | "bad_body"
  | "invalid";

export type ParsedTaskFile = { ok: true; task: Task } | { ok: false; code: TaskFileError };

/** The text of a task file. Parses the task first, so an invalid task throws and nothing is written. */
export function serializeTask(task: Task): string {
  const checked = taskSchema.parse(task);
  const keys = TASK_FRONTMATTER_KEYS.filter((key) => !OPTIONAL_TASK_KEYS.includes(key) || checked[key] !== undefined);
  const lines = keys.map((key) => `${key}: ${JSON.stringify(checked[key])}`);
  const brief = checked.brief === "" ? "" : `${checked.brief}\n\n`;
  return `---\n${lines.join("\n")}\n---\n\n${BRIEF_HEADING}\n\n${brief}${NEXT_STEP_HEADING}\n\n${checked.nextStep}\n`;
}

// The key's shape admits an underscore (proposed_project, PRJ-4); TASK_FRONTMATTER_KEYS still decides which keys exist.
const FRONTMATTER_LINE = /^([A-Za-z_]+): (.*)$/;
const BRIEF_OPEN = `\n${BRIEF_HEADING}\n\n`;
const NEXT_STEP_OPEN = `${NEXT_STEP_HEADING}\n\n`;

/** Parses a task file's text strictly; tolerates CRLF line endings. Never throws. */
export function parseTaskFile(text: string): ParsedTaskFile {
  const lf = text.replace(/\r\n/g, "\n");
  if (!lf.startsWith("---\n")) return { ok: false, code: "no_frontmatter" };
  const closing = lf.indexOf("\n---\n", 3);
  if (closing < 0) return { ok: false, code: "frontmatter_not_closed" };
  const values: Record<string, unknown> = {};
  for (const line of lf.slice(4, closing).split("\n")) {
    const match = FRONTMATTER_LINE.exec(line);
    if (!match) return { ok: false, code: "frontmatter_line" };
    const [, key, raw] = match;
    if (!(TASK_FRONTMATTER_KEYS as readonly string[]).includes(key)) return { ok: false, code: "unknown_key" };
    if (Object.hasOwn(values, key)) return { ok: false, code: "repeated_key" };
    try {
      values[key] = JSON.parse(raw);
    } catch {
      return { ok: false, code: "bad_value" };
    }
  }
  for (const key of TASK_KEYS_ADDED_BY_BT4) if (!Object.hasOwn(values, key)) values[key] = null;
  if (TASK_FRONTMATTER_KEYS.some((key) => !OPTIONAL_TASK_KEYS.includes(key) && !Object.hasOwn(values, key))) return { ok: false, code: "missing_key" };

  const body = lf.slice(closing + "\n---\n".length);
  if (!body.startsWith(BRIEF_OPEN) || !body.endsWith("\n")) return { ok: false, code: "bad_body" };
  const rest = body.slice(BRIEF_OPEN.length, -1);
  let brief: string;
  let nextStep: string;
  if (rest.startsWith(NEXT_STEP_OPEN)) {
    brief = "";
    nextStep = rest.slice(NEXT_STEP_OPEN.length);
  } else {
    const at = rest.indexOf(`\n\n${NEXT_STEP_OPEN}`);
    if (at < 0) return { ok: false, code: "bad_body" };
    brief = rest.slice(0, at);
    nextStep = rest.slice(at + 2 + NEXT_STEP_OPEN.length);
  }
  const parsed = taskSchema.safeParse({ ...values, brief, nextStep });
  return parsed.success ? { ok: true, task: parsed.data } : { ok: false, code: "invalid" };
}
