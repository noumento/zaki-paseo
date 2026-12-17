// Task type proposals as cards (BT-5g/T-0204: TTY-2). The learning run proposes a new task type as a name, one
// sentence and the episodes behind it; the plugin keeps each kept proposal as an open card in
// state/task-type-proposals.json, and his Not a thing in state/task-type-skips.json, both written only by the
// plugin. A closed card keeps only its id, status, run and time. These are the files' shapes and the three calls
// behind the card on Today: list, accept (with an optional new name) and skip. Every input is checked by shape
// here and parsed at the handler before any file is read. Imported by server and client, so this module imports
// neither Node nor React Native.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { episodeIdSchema } from "./episode-id";
import { runIdSchema } from "./gather";
import { LEARNING_CAPS, taskTypeProposalSchema } from "./learning-result";
import { TASK_TYPE_STATUSES, TASK_TYPE_TRUST_LEVELS, taskTypeNameSchema, taskTypeSectionsSchema, taskTypeSlugSchema } from "./task-types";

/** The proposals file and the skips file, in the Zaki folder's state/ folder. */
export const TASK_TYPE_PROPOSALS_FILE = "task-type-proposals.json";
export const TASK_TYPE_SKIPS_FILE = "task-type-skips.json";

/** A card's id: the plugin's own shape, never a path. */
export const TASK_TYPE_PROPOSAL_ID_PATTERN = /^tp-[0-9a-f]{16}$/;
export const taskTypeProposalIdSchema = z.string().regex(TASK_TYPE_PROPOSAL_ID_PATTERN);

/** Episode ids sorted in code-unit order, each once: the set a card and a skip are keyed on. */
const sortedIds = (min: number) =>
  z
    .array(episodeIdSchema)
    .min(min)
    .max(LEARNING_CAPS.proposalEpisodes)
    .refine((ids) => ids.every((id, i) => i === 0 || ids[i - 1] < id));

/** An open card: the proposal as the run's check kept it, with its id, run and time. */
export const openTaskTypeProposalSchema = z.strictObject({
  id: taskTypeProposalIdSchema,
  status: z.literal("open"),
  run_id: runIdSchema,
  created: z.iso.datetime(),
  name: taskTypeProposalSchema.shape.name,
  sentence: taskTypeProposalSchema.shape.sentence,
  episodes: sortedIds(2),
});
export type OpenTaskTypeProposal = z.infer<typeof openTaskTypeProposalSchema>;

/**
 * A closed card keeps only its id, status, run and time. "accepting" is set before the page is written and is never
 * listed, accepted or skipped again, so a page is never written twice for one card.
 */
export const TASK_TYPE_PROPOSAL_CLOSED_STATUSES = ["accepting", "accepted", "skipped"] as const;
export const closedTaskTypeProposalSchema = z.strictObject({
  id: taskTypeProposalIdSchema,
  status: z.enum(TASK_TYPE_PROPOSAL_CLOSED_STATUSES),
  run_id: runIdSchema,
  created: z.iso.datetime(),
});
export const taskTypeProposalEntrySchema = z.union([openTaskTypeProposalSchema, closedTaskTypeProposalSchema]);
export type TaskTypeProposalEntry = z.infer<typeof taskTypeProposalEntrySchema>;

/** The proposals file as a whole, ids unique. */
export const taskTypeProposalsFileSchema = z
  .strictObject({ schema: z.literal(1), proposals: z.array(taskTypeProposalEntrySchema) })
  .refine((file) => new Set(file.proposals.map((p) => p.id)).size === file.proposals.length);

/** One Not a thing: the episodes of the card he skipped, as a sorted set. */
export const taskTypeSkipEntrySchema = z.strictObject({ episodes: sortedIds(1), skipped: z.iso.datetime(), card: taskTypeProposalIdSchema });
export type TaskTypeSkipEntry = z.infer<typeof taskTypeSkipEntrySchema>;
export const taskTypeSkipsFileSchema = z.strictObject({ schema: z.literal(1), skips: z.array(taskTypeSkipEntrySchema) });

/** The task type store's refusal reasons (server/task-types/store.ts pins this list at compile time). */
export const TASK_TYPE_STORE_REFUSALS = [
  "bad-shape",
  "name-unusable",
  "bad-parent",
  "invalid",
  "outside-zaki-folder",
  "not-found",
  "not-a-plain-file",
  "too-large",
  "not-a-task-type",
  "not-a-child",
  "unreadable",
  "unwritable",
] as const;
export type TaskTypeStoreRefusal = (typeof TASK_TYPE_STORE_REFUSALS)[number];

/** What he reads when the store refuses the page. */
export const TASK_TYPE_REFUSAL_MESSAGES: Record<TaskTypeStoreRefusal, string> = {
  "bad-shape": "Zaki could not write this task type page.",
  "name-unusable": "Type a name for this kind of work.",
  "bad-parent": "Zaki could not write this task type page.",
  invalid: "That name is too long or holds a character Zaki cannot keep. Use at most 80 characters on one line.",
  "outside-zaki-folder": "Zaki could not write this task type page: know-how/task-types in the Zaki folder is not a plain folder.",
  "not-found": "Zaki could not write this task type page: the Zaki folder or know-how/task-types is missing.",
  "not-a-plain-file": "Zaki could not write this task type page: something that is not a plain page already has its name.",
  "too-large": "Zaki could not write this task type page: it would be too large.",
  "not-a-task-type": "Zaki could not write this task type page.",
  "not-a-child": "This kind of work is already a kind of work of its own.",
  unreadable: "Zaki could not read know-how/task-types in the Zaki folder.",
  unwritable: "Zaki could not save the task type page.",
};

export const TASK_TYPE_PROPOSAL_REFUSALS = {
  "proposals-unreadable":
    "Task type cards are paused: Zaki cannot read its proposals file (state/task-type-proposals.json in the Zaki folder). No card is shown or changed until that file is a plain file Zaki can read.",
  "skips-unreadable":
    "Not a thing is paused: Zaki cannot read its skipped task types file (state/task-type-skips.json in the Zaki folder). Nothing is changed until that file is a plain file Zaki can read.",
  "proposal-not-open": "This card was already accepted or skipped, or is no longer in the proposals file.",
  /** rt1 S3: the name (his Rename or the card's own) is already a task type's or another open card's. */
  "name-taken": "You already have a task type or a card with this name. Choose another name.",
  unwritable: "Zaki could not save its task type proposals, so the card is still open.",
  /** T-0207 (N4): Accept checks the card's episodes are still there and not forgotten; it cannot when these cannot be read. */
  "episodes-unreadable": "Zaki cannot read your chats or the list of chats you asked it to forget, so the card is still open.",
} as const;
export type TaskTypeProposalRefusalReason = keyof typeof TASK_TYPE_PROPOSAL_REFUSALS;
const proposalRefusal = <R extends TaskTypeProposalRefusalReason>(reason: R) =>
  z.strictObject({ ok: z.literal(false), reason: z.literal(reason), message: z.literal(TASK_TYPE_PROPOSAL_REFUSALS[reason]) });
const settingsInvalid = z.strictObject({ ok: z.literal(false), reason: z.literal("settings-invalid") });

/** His new name: only a size bound here; the task type store judges it and says why. */
const renameInput = z.string().max(1000);

export const taskTypeProposalsListOutputSchema = z.union([
  /** The open cards, in the order they were kept. */
  z.strictObject({ ok: z.literal(true), proposals: z.array(openTaskTypeProposalSchema) }),
  proposalRefusal("proposals-unreadable"),
  settingsInvalid,
]);
export type TaskTypeProposalsListOutput = z.output<typeof taskTypeProposalsListOutputSchema>;

export const taskTypeProposalsListRpc = defineRpc({ name: "task-types.proposals.list", input: z.strictObject({}), output: taskTypeProposalsListOutputSchema });

export const taskTypeProposalsAcceptOutputSchema = z.union([
  z.strictObject({ ok: z.literal(true), slug: taskTypeSlugSchema, name: z.string().min(1) }),
  /**
   * The store refused the page and nothing was written. `cardOpen` is false only when the card could not be put
   * back open after the refusal: it is then closed for good, never a second page.
   */
  z.strictObject({
    ok: z.literal(false),
    reason: z.literal("type-refused"),
    refusal: z.enum(TASK_TYPE_STORE_REFUSALS),
    message: z.string().min(1),
    cardOpen: z.boolean(),
  }),
  proposalRefusal("proposals-unreadable"),
  proposalRefusal("proposal-not-open"),
  proposalRefusal("name-taken"),
  proposalRefusal("unwritable"),
  proposalRefusal("episodes-unreadable"),
  settingsInvalid,
]);
export type TaskTypeProposalsAcceptOutput = z.output<typeof taskTypeProposalsAcceptOutputSchema>;

export const taskTypeProposalsAcceptRpc = defineRpc({
  name: "task-types.proposals.accept",
  /** `name` is his Rename; left out, the card's own name is used. */
  input: z.strictObject({ id: taskTypeProposalIdSchema, name: renameInput.optional() }),
  output: taskTypeProposalsAcceptOutputSchema,
});

export const taskTypeProposalsSkipOutputSchema = z.union([
  z.strictObject({ ok: z.literal(true) }),
  proposalRefusal("proposals-unreadable"),
  proposalRefusal("skips-unreadable"),
  proposalRefusal("proposal-not-open"),
  proposalRefusal("unwritable"),
  settingsInvalid,
]);
export type TaskTypeProposalsSkipOutput = z.output<typeof taskTypeProposalsSkipOutputSchema>;

export const taskTypeProposalsSkipRpc = defineRpc({ name: "task-types.proposals.skip", input: z.strictObject({ id: taskTypeProposalIdSchema }), output: taskTypeProposalsSkipOutputSchema });

// How you work (BT-5g/T-0210: TTY-4). The Brain tab lists his task type pages, opens one, and turns one off or back
// on. A page is named by its slug only, checked by T-0203's slug rule here and again by the store before any path
// is built. A refusal carries the store's reason code, never a path; the screen words it.
const typeRefused = z.strictObject({ ok: z.literal(false), reason: z.literal("type-refused"), refusal: z.enum(TASK_TYPE_STORE_REFUSALS) });

/** One task type as the list shows it: its name and whether it is on. */
export const taskTypeListRowSchema = z.strictObject({
  slug: taskTypeSlugSchema,
  name: taskTypeNameSchema,
  partOf: taskTypeSlugSchema.nullable(),
  status: z.enum(TASK_TYPE_STATUSES),
  trust: z.enum(TASK_TYPE_TRUST_LEVELS),
});
export type TaskTypeListRow = z.infer<typeof taskTypeListRowSchema>;

export const taskTypesListOutputSchema = z.union([
  /** Every page that reads whole, in slug order, and how many other entries the folder holds (never named). */
  z.strictObject({ ok: z.literal(true), taskTypes: z.array(taskTypeListRowSchema), unparsed: z.number().int().min(0) }),
  typeRefused,
  settingsInvalid,
]);
export type TaskTypesListOutput = z.output<typeof taskTypesListOutputSchema>;
export const taskTypesListRpc = defineRpc({ name: "task-types.list", input: z.strictObject({}), output: taskTypesListOutputSchema });

export const taskTypesReadOutputSchema = z.union([
  z.strictObject({ ok: z.literal(true), page: taskTypeListRowSchema.extend({ sections: taskTypeSectionsSchema }) }),
  typeRefused,
  settingsInvalid,
]);
export type TaskTypesReadOutput = z.output<typeof taskTypesReadOutputSchema>;
export const taskTypesReadRpc = defineRpc({ name: "task-types.read", input: z.strictObject({ slug: taskTypeSlugSchema }), output: taskTypesReadOutputSchema });

export const taskTypesSetStatusOutputSchema = z.union([
  z.strictObject({ ok: z.literal(true), slug: taskTypeSlugSchema, status: z.enum(TASK_TYPE_STATUSES) }),
  typeRefused,
  settingsInvalid,
]);
export type TaskTypesSetStatusOutput = z.output<typeof taskTypesSetStatusOutputSchema>;
export const taskTypesSetStatusRpc = defineRpc({
  name: "task-types.set-status",
  input: z.strictObject({ slug: taskTypeSlugSchema, status: z.enum(TASK_TYPE_STATUSES) }),
  output: taskTypesSetStatusOutputSchema,
});

// LRN-10 (BT-5h/T-0246): Make this a kind of work of its own, on a child task type's page. Only the page's part_of
// (to none) and updated lines change; the answer is the page as its list row, so the screen updates it in place.
export const taskTypesMakeTopLevelOutputSchema = z.union([z.strictObject({ ok: z.literal(true), taskType: taskTypeListRowSchema }), typeRefused, settingsInvalid]);
export type TaskTypesMakeTopLevelOutput = z.output<typeof taskTypesMakeTopLevelOutputSchema>;
export const taskTypesMakeTopLevelRpc = defineRpc({
  name: "task-types.make-top-level",
  input: z.strictObject({ slug: taskTypeSlugSchema }),
  output: taskTypesMakeTopLevelOutputSchema,
});

// TRU-1 (BT-5i/T-0253): his trust level for a kind of work, set only through this call. Only the page's trust and
// trust_set lines change; the answer is the page as its list row.
export const taskTypesSetTrustOutputSchema = z.union([z.strictObject({ ok: z.literal(true), taskType: taskTypeListRowSchema }), typeRefused, settingsInvalid]);
export type TaskTypesSetTrustOutput = z.output<typeof taskTypesSetTrustOutputSchema>;
export const taskTypesSetTrustRpc = defineRpc({
  name: "task-types.set-trust",
  input: z.strictObject({ slug: taskTypeSlugSchema, trust: z.enum(TASK_TYPE_TRUST_LEVELS) }),
  output: taskTypesSetTrustOutputSchema,
});
