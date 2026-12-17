// The task RPCs (BT-3). T-0087: tasks.list (TSK-5, the list call). The server parses each input
// again at its handler. A refusal is a fixed reason word and never carries a path; a disk error
// sends only its system code. Later tickets add tasks.move, tasks.next-step, tasks.reject (T-0089)
// and tasks.start, tasks.waiting (T-0091) here.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { rejectReasonSchema, TASK_CAPS, taskIdSchema, taskSchema, taskStatusSchema } from "./tasks";
import { stripTitleControls } from "./gather";
import { ProjectSlugSchema } from "./projects";

/**
 * "settings-invalid" carries no message, because setup's folder messages name folders; the screen
 * points the user to Setup instead. "not-found": the Zaki folder or its tasks/ folder is missing.
 * "outside-zaki-folder": tasks/ is a link, or the folder setting's text is not a full path.
 * "not-a-plain-file": a task file is a link, has a second name or is not a file. "not-a-task": a task
 * file does not parse, or its id differs from its file name. A list never sends the last two: it counts.
 */
export const TASK_REFUSALS = ["settings-invalid", "not-found", "outside-zaki-folder", "not-a-plain-file", "not-a-task"] as const;

export const taskRefusalSchema = z.strictObject({ ok: z.literal(false), reason: z.enum(TASK_REFUSALS) });
export const taskUnreadableSchema = z.strictObject({
  ok: z.literal(false),
  reason: z.literal("unreadable"),
  code: z.string().regex(/^[A-Z0-9_]{1,40}$|^error$/),
});

/** A write that failed on the disk: its system code only. */
export const taskUnwritableSchema = z.strictObject({
  ok: z.literal(false),
  reason: z.literal("unwritable"),
  code: z.string().regex(/^[A-Z0-9_]{1,40}$|^error$/),
});

export const tasksListRpc = defineRpc({
  name: "tasks.list",
  input: z.strictObject({}),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      /** Every task file that parses, rejected ones included, by due date (none last), then created, then id. */
      tasks: z.array(taskSchema),
      /** Every other entry in tasks/: counted, never named. */
      unparsed: z.number().int().nonnegative(),
    }),
    taskRefusalSchema,
    taskUnreadableSchema,
  ]),
});

export type TasksListOutput = z.output<typeof tasksListRpc.output>;
export type TaskRefusal = z.output<typeof taskRefusalSchema> | z.output<typeof taskUnreadableSchema>;
export type TaskWriteRefusal = TaskRefusal | z.output<typeof taskUnwritableSchema>;

// BT-3/T-0089 (TSK-6, TSK-7): moves, next-step edits and rejections. The server decides every move
// from the status in the task file; the client never sends a current status (a strict input refuses one).

/** Fixed refusal sentences; the board shows `message` exactly as sent. */
export const TASK_ACTION_REFUSALS = {
  "move-not-allowed": "This task cannot move there from where it is now.",
  "next-step-not-editable": "The next step can be changed only while the task is New or in To do.",
  "next-step-invalid": "The next step needs some text, and no line of it can start with #.",
  "reject-not-allowed": "Only a New task can be marked Not for me.",
  "rules-file-unusable":
    "The task was not marked Not for me: the file where Zaki keeps what you don't want suggested is missing or is not a plain file. Open How Zaki keeps up: it says what is wrong with your Zaki folder and what to press. Then try Not for me again.",
} as const;
export type TaskActionRefusalReason = keyof typeof TASK_ACTION_REFUSALS;
const actionRefusal = <R extends TaskActionRefusalReason>(reason: R) =>
  z.strictObject({ ok: z.literal(false), reason: z.literal(reason), message: z.literal(TASK_ACTION_REFUSALS[reason]) });

/** TSK-7: the reasons that write a rule line, and the sentences the card shows. */
export const RULE_REASONS = ["not_mine", "not_actionable", "other"] as const;
export const RULE_SAVED_PREFIX = "Saved to your triage rules: ";
export const NO_RULE_SENTENCE = "No rule was saved: a task rejected as already done, a duplicate or with wrong details teaches Zaki nothing to avoid.";

export const tasksMoveRpc = defineRpc({
  name: "tasks.move",
  input: z.strictObject({ id: taskIdSchema, target: taskStatusSchema }),
  output: z.union([
    z.strictObject({ ok: z.literal(true), task: taskSchema }),
    actionRefusal("move-not-allowed"),
    taskRefusalSchema,
    taskUnreadableSchema,
    taskUnwritableSchema,
  ]),
});

export const tasksNextStepRpc = defineRpc({
  name: "tasks.next-step",
  input: z.strictObject({ id: taskIdSchema, text: z.string().min(1).max(TASK_CAPS.nextStep) }),
  output: z.union([
    z.strictObject({ ok: z.literal(true), task: taskSchema }),
    actionRefusal("next-step-not-editable"),
    actionRefusal("next-step-invalid"),
    taskRefusalSchema,
    taskUnreadableSchema,
    taskUnwritableSchema,
  ]),
});

export const tasksRejectRpc = defineRpc({
  name: "tasks.reject",
  input: z.strictObject({ id: taskIdSchema, reason: rejectReasonSchema, note: z.string().max(TASK_CAPS.rejectNote).optional() }),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      task: taskSchema,
      /** The rule line as written (without its "- " prefix and newline), or null for already_done, duplicate, wrong_details. */
      rule: z.string().nullable(),
      /** RULE_SAVED_PREFIX + rule, or NO_RULE_SENTENCE. Contains his text: render it with the note escaping. */
      sentence: z.string(),
    }),
    actionRefusal("reject-not-allowed"),
    actionRefusal("rules-file-unusable"),
    taskRefusalSchema,
    taskUnreadableSchema,
    taskUnwritableSchema,
  ]),
});

export type TasksMoveOutput = z.output<typeof tasksMoveRpc.output>;
export type TasksNextStepOutput = z.output<typeof tasksNextStepRpc.output>;
export type TasksRejectOutput = z.output<typeof tasksRejectRpc.output>;

// BT-5c/T-0133 (UI-7): undo of Keep and of Not for me. The client sends only the id and which action it
// undoes; the server decides from the status in the task file, and the rule line it removes is the one
// this process recorded when it wrote it, never a line or a path from the client.

/** UI-7: the actions that can be undone. Keep is undone from To do, Not for me from rejected; both go back to Triage. */
export const UNDO_ACTIONS = ["keep", "not_for_me"] as const;

/** Fixed refusal sentence for tasks.undo; the screen shows `message` exactly as sent. */
export const TASK_UNDO_REFUSALS = {
  "undo-not-allowed": "This can no longer be undone, because the task has moved since.",
} as const;

/**
 * What an undo did with the triage rules: "removed" the line its rejection wrote; "stays" when that
 * rejection wrote a line and it was not removed; "none" when there was no line (Keep, or a reason that writes none).
 */
export const UNDO_RULE_OUTCOMES = ["removed", "stays", "none"] as const;
export const UNDO_SENTENCES = {
  none: "Moved back to suggestions.",
  removed: "Moved back to suggestions, and the rule it saved about what Zaki suggests was removed.",
  stays: "Moved back to suggestions. The rule it saved about what Zaki suggests was not removed.",
} as const satisfies Record<(typeof UNDO_RULE_OUTCOMES)[number], string>;

export const tasksUndoRpc = defineRpc({
  name: "tasks.undo",
  input: z.strictObject({ id: taskIdSchema, action: z.enum(UNDO_ACTIONS) }),
  output: z.union([
    z.strictObject({ ok: z.literal(true), task: taskSchema, rule: z.enum(UNDO_RULE_OUTCOMES), sentence: z.string() }),
    z.strictObject({ ok: z.literal(false), reason: z.literal("undo-not-allowed"), message: z.literal(TASK_UNDO_REFUSALS["undo-not-allowed"]) }),
    taskRefusalSchema,
    taskUnreadableSchema,
    taskUnwritableSchema,
  ]),
});

export type UndoAction = (typeof UNDO_ACTIONS)[number];
export type TasksUndoOutput = z.output<typeof tasksUndoRpc.output>;

// BT-3/T-0091 (TSK-8, TSK-9): Start and the read of sessions waiting on him. The server decides from the
// task file; the client sends only the id.

/** A session id as a task file stores it (TSK-3's session field). */
export const taskSessionIdSchema = taskSchema.shape.session.unwrap();

/** Fixed refusal sentences for tasks.start; the board shows `message` exactly as sent. */
export const TASK_START_REFUSALS = {
  "start-not-allowed": "Only a task that is New or in To do can be handed to Zaki.",
  "work-folder-missing":
    "General's project folder in your Zaki folder is missing, is not a plain folder, or has no project file. Open How Zaki keeps up: it says what is wrong with your Zaki folder and what to press. Then press Hand to Zaki again.",
  "create-failed": "Paseo could not open a chat for this task, so the task was not changed. Press Hand to Zaki to try again.",
  // BT-4/T-0099 (PRJ-5): a task whose project cannot be worked in, and a workspace Paseo placed elsewhere.
  "project-not-startable":
    "This task's project is archived or no longer exists. Unarchive the project or change the task's project, then press Hand to Zaki again.",
  "workspace-elsewhere": "Paseo opened this project in a different folder than Zaki expected, so Zaki did not open a chat for the task.",
} as const;
export type TaskStartRefusalReason = keyof typeof TASK_START_REFUSALS;
const startRefusal = <R extends TaskStartRefusalReason>(reason: R) =>
  z.strictObject({ ok: z.literal(false), reason: z.literal(reason), message: z.literal(TASK_START_REFUSALS[reason]) });

/** TSK-8: the title of a task session, the tab name he sees: "Task: " then the task title, cleaned to one line. */
export function taskSessionTitle(title: string): string {
  // A line break becomes a space first, so the words on either side stay apart once the cleaning removes controls.
  const clean = stripTitleControls(title.replace(/[\r\n\u0085\u2028\u2029]/g, " ")).replace(/\s+/g, " ").trim();
  return "Task: " + (clean === "" ? "untitled task" : clean);
}

export const tasksStartRpc = defineRpc({
  name: "tasks.start",
  input: z.strictObject({ id: taskIdSchema }),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      task: taskSchema,
      agentId: taskSessionIdSchema,
      /** taskSessionTitle of the task's title: the tab to look for where the host cannot navigate. */
      sessionTitle: z.string(),
      /** False when the task was already in progress with a session, which is returned unchanged. */
      created: z.boolean(),
    }),
    startRefusal("start-not-allowed"),
    startRefusal("work-folder-missing"),
    startRefusal("create-failed"),
    startRefusal("project-not-startable"),
    startRefusal("workspace-elsewhere"),
    /** AGT-2: a credential variable is set in Paseo's environment; the message names it, never its value. */
    z.strictObject({ ok: z.literal(false), reason: z.literal("credentials-set"), message: z.string() }),
    taskRefusalSchema,
    taskUnreadableSchema,
    taskUnwritableSchema,
  ]),
});

/** TSK-9: the task sessions waiting on him for a permission or a question, read from Paseo's session list. */
export const tasksWaitingRpc = defineRpc({
  name: "tasks.waiting",
  input: z.strictObject({}),
  output: z.union([
    z.strictObject({ ok: z.literal(true), agents: z.array(taskSessionIdSchema) }),
    z.strictObject({ ok: z.literal(false), reason: z.literal("unavailable") }),
  ]),
});

export type TasksStartOutput = z.output<typeof tasksStartRpc.output>;
export type TasksWaitingOutput = z.output<typeof tasksWaitingRpc.output>;

// BT-4/T-0097 (PRJ-4): give a task a project, or none. The server decides from the task file and the
// project file; the client sends only the task id and the slug (or null).

/** Fixed refusal sentences for tasks.set-project; the board shows `message` exactly as sent. */
export const TASK_SET_PROJECT_REFUSALS = {
  "set-project-rejected": "A task marked Not for me cannot be given a project. Press Back to suggestions first.",
  "project-not-active": "That project is archived or no longer exists. Choose an active project.",
} as const;
export type TaskSetProjectRefusalReason = keyof typeof TASK_SET_PROJECT_REFUSALS;
const setProjectRefusal = <R extends TaskSetProjectRefusalReason>(reason: R) =>
  z.strictObject({ ok: z.literal(false), reason: z.literal(reason), message: z.literal(TASK_SET_PROJECT_REFUSALS[reason]) });

export const tasksSetProjectRpc = defineRpc({
  name: "tasks.set-project",
  input: z.strictObject({ id: taskIdSchema, project: ProjectSlugSchema.nullable() }),
  output: z.union([
    z.strictObject({ ok: z.literal(true), task: taskSchema }),
    setProjectRefusal("set-project-rejected"),
    setProjectRefusal("project-not-active"),
    taskRefusalSchema,
    taskUnreadableSchema,
    taskUnwritableSchema,
  ]),
});

export type TasksSetProjectOutput = z.output<typeof tasksSetProjectRpc.output>;
