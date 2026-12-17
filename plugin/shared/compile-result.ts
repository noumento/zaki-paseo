// The result file a compile session writes last (BT-2/T-0076: CMP-2, AGT-4). The plugin makes a new
// folder compile-runs/{run id}/ for each compile, names the file's full path in the prompt, and reads
// the file with this schema when the session ends idle. Its verdict rests on status and run_id alone.
// BT-3/T-0088 (TSK-1, TSK-2): it may also carry a tasks list of drafts. Their text reaches only task
// files, after the plugin's checks (server/tasks/ingest.ts), never the run record or the log.
import { z } from "zod";
import { runIdSchema } from "./gather";
import { projectTitleSchema } from "./projects";
import { sourceLinkFits, TASK_CAPS, taskIdSchema, taskSchema, taskSourceShape } from "./tasks";

/** The top-level folder of the Zaki folder that holds one folder per compile (FLD-10). */
export const COMPILE_RESULTS_FOLDER = "compile-runs";
export const COMPILE_RESULT_FILE = "result.json";

export const compileResultSchema = z.strictObject({
  status: z.literal("finished"),
  run_id: runIdSchema,
  tasks: z.unknown().optional(),
  /** BT-4/T-0103 (PRJ-6): project proposals, unparsed here; checked only once the compile is recorded succeeded. */
  projects: z.unknown().optional(),
});

/** TRD Part E global parameters: at most this many drafts in one result file. */
export const MAX_TASK_DRAFTS = 30;

/** The list is parsed as a whole first: not a list, or too long, and every draft is dropped. */
export const taskDraftListSchema = z.array(z.unknown()).max(MAX_TASK_DRAFTS);

// The caps come from the task schema itself, so a draft can never carry more than a task file holds.
// A draft's source never carries an author: the plugin copies it from the raw note (TSK-3 note).
const { author: _author, ...draftSourceShape } = taskSourceShape;
const draftSourcesSchema = z.array(z.strictObject(draftSourceShape).refine(sourceLinkFits)).min(1).max(TASK_CAPS.sources);

/** A new action. due and related may be left out. brief and next_step are checked again, cleaned, as a task. */
export const newTaskDraftSchema = z.strictObject({
  title: taskSchema.shape.title,
  sources: draftSourcesSchema,
  due: taskSchema.shape.due.optional(),
  related: taskSchema.shape.related.optional(),
  brief: z.string().max(TASK_CAPS.brief),
  next_step: z.string().min(1).max(TASK_CAPS.nextStep),
  /** PRJ-6: an active project's slug or a proposal title from the same file; resolved, never parsed here,
   * so a value that names nothing is dropped from the draft and the draft is kept. */
  project: z.unknown().optional(),
  /** TTY-3 (BT-5g/T-0211): the slug of one active task type; resolved at ingest, never parsed here, so a value
   * that names no active task type page is dropped from the draft and the draft is kept. */
  task_type: z.unknown().optional(),
});

/** An action that is an existing task: its id and the new sources only (TSK-1). */
export const existingTaskDraftSchema = z.strictObject({ task_id: taskIdSchema, sources: draftSourcesSchema });

/** One entry of the tasks list: the contract the compile skill (BT-3/T-0094) writes against. */
export const taskDraftSchema = z.union([newTaskDraftSchema, existingTaskDraftSchema]);
export type TaskDraft = z.output<typeof taskDraftSchema>;

export type CompileResult = z.output<typeof compileResultSchema>;

// BT-4/T-0103 (PRJ-6): the proposals a compile may list. Each is parsed and checked alone by the ingest.

/** TRD Part F global parameter: at most this many proposals per compile; later entries are dropped. */
export const MAX_PROJECT_PROPOSALS = 3;
/** PRJ-6: a proposal's reason is at most this many characters. */
export const PROPOSAL_REASON_MAX = 300;

/** Bidirectional controls (ALM, LRM, RLM, the embeddings and overrides, the isolates): never in a proposal. */
export const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/** A proposal title: a project title (one line, 1 to 60 characters, trimmed) with no C1 control and no bidirectional control. */
export const proposalTitleSchema = projectTitleSchema.refine((title) => !/[\u0080-\u009f]/.test(title) && !BIDI_CONTROLS.test(title));
/** A proposal reason: one line of 1 to 300 characters, trimmed, with no control or bidirectional control. */
export const proposalReasonSchema = z
  .string()
  .min(1)
  .max(PROPOSAL_REASON_MAX)
  .regex(/^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]*$/)
  .refine((reason) => reason === reason.trim() && !BIDI_CONTROLS.test(reason));

/** A proposal's source: a raw note and its link, by TSK-2's rules (no quote, no author). */
export const proposalSourceSchema = z.strictObject({ note: taskSourceShape.note, link: taskSourceShape.link }).refine(sourceLinkFits);

/** One proposal as a compile lists it; the plugin adds the id, status and created time. */
export const projectProposalDraftSchema = z.strictObject({
  title: proposalTitleSchema,
  reason: proposalReasonSchema,
  sources: z.array(proposalSourceSchema).min(1).max(TASK_CAPS.sources),
});
export type ProjectProposalDraft = z.output<typeof projectProposalDraftSchema>;

/** The list is a list; anything else drops every proposal. Its length is not capped here: entries past the third are dropped one by one. */
export const proposalListSchema = z.array(z.unknown());
