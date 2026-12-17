// UI-10 (BT-5c/T-0136): "That's wrong" on a brain page line. The client sends the page by type and page
// name (never a path), the line as written in the page file, and his correction; the server parses this
// input again at its handler, reads the page through the BRV-2 reader, checks the line is one of its lines,
// and appends one dated entry to know-how/corrections.md. The schema bounds only absurd sizes: the
// 1,000-character rule is a refusal the screen shows as a sentence (UI-10, UI-18), never a schema error.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { isPageName } from "./brain-names";
import { BRAIN_REFUSALS, isBrainTypeShape } from "./brain-rpc";
import { taskTypeSlugSchema } from "./task-types";
import { stylePersonSlugSchema } from "./style-rpc";

/** Refusals of a correction beyond the page reader's own, each a fixed code; none carries a path. */
export const CORRECTION_REFUSALS = [
  "empty",
  "too-long",
  "line-too-long",
  "line-not-in-page",
  "corrections-file-unusable",
  "corrections-file-unclear",
] as const;

export const brainPageCorrectRpc = defineRpc({
  name: "brain.page.correct",
  input: z.strictObject({
    type: z.string().refine(isBrainTypeShape),
    name: z.string().refine(isPageName),
    /** The line as written in the page file. A page is at most 256 KiB, so no real line is longer. */
    line: z.string().min(1).max(300_000),
    /** His words. Over 1,000 characters is refused with a reason, not here. */
    correction: z.string().max(100_000),
  }),
  output: z.union([
    z.strictObject({ ok: z.literal(true) }),
    z.strictObject({ ok: z.literal(false), reason: z.enum([...BRAIN_REFUSALS, ...CORRECTION_REFUSALS]) }),
    z.strictObject({
      ok: z.literal(false),
      reason: z.enum(["unreadable", "unwritable"]),
      code: z.string().regex(/^[A-Z0-9_]{1,40}$|^error$/),
    }),
  ]),
});

export type BrainPageCorrectInput = z.input<typeof brainPageCorrectRpc.input>;
export type BrainPageCorrectOutput = z.output<typeof brainPageCorrectRpc.output>;

// TTY-4, UI-10 (BT-5g/T-0210): "That's wrong" on a line of a task type page. The client sends the page by its slug
// only (never a path), checked here by T-0203's slug rule and again by the server before any path is built, the
// line as written in the page's section text, and his words. The server reads the page through the task type
// store and appends one entry to the same corrections file, naming know-how/task-types/{slug}.md.

/** The task type store's refusals a correction can meet when it reads the page; none carries a path. */
export const TASK_TYPE_CORRECTION_PAGE_REFUSALS = ["settings-invalid", "bad-shape", "outside-zaki-folder", "not-found", "not-a-plain-file", "too-large", "not-a-task-type"] as const;

export const taskTypePageCorrectRpc = defineRpc({
  name: "task-types.page.correct",
  input: z.strictObject({
    slug: taskTypeSlugSchema,
    /** The line as written in one section of the page. A page is at most 64 KiB, so no real line is longer. */
    line: z.string().min(1).max(70_000),
    /** His words. Over 1,000 characters is refused with a reason, not here. */
    correction: z.string().max(100_000),
  }),
  output: z.union([
    z.strictObject({ ok: z.literal(true) }),
    z.strictObject({ ok: z.literal(false), reason: z.enum([...TASK_TYPE_CORRECTION_PAGE_REFUSALS, ...CORRECTION_REFUSALS]) }),
    z.strictObject({
      ok: z.literal(false),
      reason: z.enum(["unreadable", "unwritable"]),
      code: z.string().regex(/^[A-Z0-9_]{1,40}$|^error$/),
    }),
  ]),
});

export type TaskTypePageCorrectInput = z.input<typeof taskTypePageCorrectRpc.input>;
export type TaskTypePageCorrectOutput = z.output<typeof taskTypePageCorrectRpc.output>;

// STY-4 (BT-5h/T-0234): "That's wrong" on a line of his style file or of one people file. The client names the file by
// `person`: null is know-how/style.md, a slug is know-how/style/people/{slug}.md, checked here by the people-file slug
// rule and again by the server before any path is built (never a path). The line must equal one whole, non-blank line
// of a learned section (Base voice, Audiences, Channels) or of the people file's text; the People index, which the
// plugin builds, is never a target. The entry goes to the same corrections file through the same checks and lock.

/** The style store's read refusals a correction can meet; none carries a path. */
export const STYLE_CORRECTION_PAGE_REFUSALS = ["settings-invalid", "bad-shape", "outside-zaki-folder", "not-found", "not-a-plain-file", "too-large", "not-a-style-file", "index-out-of-date"] as const;

export const styleLineCorrectRpc = defineRpc({
  name: "style.line.correct",
  input: z.strictObject({
    person: stylePersonSlugSchema.nullable(),
    /** The line as written in the file. A style file is at most 64 KiB, so no real line is longer. */
    line: z.string().min(1).max(70_000),
    /** His words. Over 1,000 characters is refused with a reason, not here. */
    correction: z.string().max(100_000),
  }),
  output: z.union([
    z.strictObject({ ok: z.literal(true) }),
    z.strictObject({ ok: z.literal(false), reason: z.enum([...STYLE_CORRECTION_PAGE_REFUSALS, ...CORRECTION_REFUSALS]) }),
    z.strictObject({
      ok: z.literal(false),
      reason: z.enum(["unreadable", "unwritable"]),
      code: z.string().regex(/^[A-Z0-9_]{1,40}$|^error$/),
    }),
  ]),
});

export type StyleLineCorrectInput = z.input<typeof styleLineCorrectRpc.input>;
export type StyleLineCorrectOutput = z.output<typeof styleLineCorrectRpc.output>;
