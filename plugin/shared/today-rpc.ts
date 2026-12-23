// BT-5c/T-0130 (UI-3, UI-4, UI-13): the one read Today and the sidebar row show. The server decides every
// set and every count; the client renders what it is given and never recomputes either. Each count equals the
// length of the list sent beside it: the schema refuses an answer where it does not, and the server refuses
// rather than send one. Imported by server and client, so this module imports neither Node nor React Native.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { connectorAskSchema } from "./connectors";
import { taskIdSchema } from "./tasks";
import { taskSessionIdSchema } from "./tasks-rpc";

/**
 * A to-do or in-progress task's place on Today and on the Tasks tab's chips (UI-3, UI-5); null is none of them.
 * "ready-for-you" is a To do task whose prepared drafts are waiting (TRU-4, BT-5i/T-0263); it sits in Ready to review.
 */
export const TODAY_STATES = ["needs-you", "zaki-on-it", "ready-to-review", "ready-for-you"] as const;
export const todayStateSchema = z.enum(TODAY_STATES);
export type TodayState = z.infer<typeof todayStateSchema>;

/** Fixed refusal sentences; the screen shows `message` exactly as sent (UI-18). */
export const TODAY_REFUSALS = {
  "settings-invalid": "Zaki's folder is not set up or cannot be used, so Today cannot be shown. Press Set up on the Zaki screen.",
  "tasks-unreadable": "Zaki cannot read the tasks folder in the Zaki folder, so Today cannot be shown. Press Set up on the Zaki screen, then try again.",
  "sessions-unavailable": "Zaki could not read Paseo's list of chats, so Today cannot be shown right now. Try again in a moment.",
  inconsistent: "Zaki's counts did not match its lists, so Today is not shown rather than show a wrong number. Try again in a moment.",
} as const;
export type TodayRefusalReason = keyof typeof TODAY_REFUSALS;
const todayRefusal = <R extends TodayRefusalReason>(reason: R) =>
  z.strictObject({ ok: z.literal(false), reason: z.literal(reason), message: z.literal(TODAY_REFUSALS[reason]) });

/** What a task row shows (UI-4, UI-27): its title, a one-line why, its source, its asked date or age (from created) and its due date. */
const taskRowShape = {
  taskId: taskIdSchema,
  title: z.string(),
  /** The task's brief cut to its first line; null when the brief is empty. */
  why: z.string().nullable(),
  /** The label of the task's first source: its connector's label, or the source id when no switched-on connector gives it. */
  source: z.string(),
  /** When the task was made; the screen shows its age when the task has no asked date. */
  created: z.iso.datetime(),
  /** UI-27 (BT-6b/T-0290): the task's asked date (TSK-14), a calendar date; absent when the task has none. */
  asked: z.iso.date().optional(),
  due: z.iso.date().nullable(),
};

/**
 * UI-33 (BT-6d/T-0313): why a to-do task is back (TSK-19, comeBackOf's reason) and what it was waiting to hear from.
 * The client words it; absent on a row whose task is not back.
 */
export const todayBackSchema = z.discriminatedUnion("reason", [
  z.strictObject({ reason: z.literal("reply"), watch: z.string().nullable() }),
  // comeBackOf answers no_reply only when a watch is set, and reminder only when none is.
  z.strictObject({ reason: z.literal("no_reply"), watch: z.string() }),
  z.strictObject({ reason: z.literal("reminder"), watch: z.null() }),
]);
export type TodayBack = z.output<typeof todayBackSchema>;

/** A to-do task due today or earlier, or back (UI-33): its inline action is Hand to Zaki. */
export const todayTodoRowSchema = z.strictObject({ kind: z.literal("todo"), ...taskRowShape, back: todayBackSchema.optional() });
/**
 * An in-progress task and its chat: its action is Open chat. `agentId` is the session the task file names, and
 * only when Paseo lists that session naming this task back; otherwise null (the chat is listed under another task,
 * or no longer listed), and the row offers no chat to open. Needs you and Zaki is on it rows always carry one.
 */
export const todaySessionRowSchema = z.strictObject({ kind: z.literal("session"), ...taskRowShape, agentId: taskSessionIdSchema.nullable() });
/** An open tool ask (SRC-9): its action is Answer. `connector` and `tool` are the card's words. */
export const todayAskRowSchema = z.strictObject({ kind: z.literal("ask"), ask: connectorAskSchema, connector: z.string(), tool: z.string() });

const counted = <T extends z.ZodType>(row: T) =>
  z.strictObject({ count: z.number().int().nonnegative(), rows: z.array(row) }).refine((section) => section.count === section.rows.length);
const countedIds = z.strictObject({ count: z.number().int().nonnegative(), ids: z.array(taskIdSchema) }).refine((section) => section.count === section.ids.length);
/** BT-5c/T-0155 (UI-4): the suggestions, with the labels of their first sources, each once, most suggestions first, then A to Z. */
const suggestionsSchema = z
  .strictObject({ count: z.number().int().nonnegative(), ids: z.array(taskIdSchema), sources: z.array(z.string()) })
  .refine((section) => section.count === section.ids.length);

export const todayReadRpc = defineRpc({
  name: "today.read",
  input: z.strictObject({}),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      /** His local date, YYYY-MM-DD: the day "due today or earlier" and "done today" were judged on. */
      today: z.iso.date(),
      /** UI-3 Needs you: to-do rows due by today, session rows holding a question or permission request, and open asks. The sidebar pill shows `count` (UI-13). */
      needsYou: counted(z.discriminatedUnion("kind", [todayTodoRowSchema, todaySessionRowSchema, todayAskRowSchema])),
      /** UI-3 Zaki is on it: task chats still working, with no pending request. */
      zakiOnIt: counted(todaySessionRowSchema),
      /**
       * UI-3 Ready to review: in-progress tasks whose chat has stopped, or is no longer in Paseo's list, and (TRU-4)
       * To do tasks whose prepared drafts are waiting, as todo rows.
       */
      readyToReview: counted(z.discriminatedUnion("kind", [todayTodoRowSchema, todaySessionRowSchema])),
      /** Tasks in triage (suggestions), and where they came from for Today's banner. */
      suggestions: suggestionsSchema,
      /** Tasks marked done on his local today. */
      doneToday: countedIds,
      /** UI-33 (BT-6d/T-0313): suggestions and to-do tasks still coming back (TSK-19), in no section and no other count. */
      comingBack: countedIds,
      /**
       * Whether the open asks could be read. When `status` is "unreadable", Needs you holds no ask row and
       * `message` is the fixed sentence the status page shows for the file that cannot be read.
       */
      asks: z.strictObject({ status: z.enum(["valid", "unreadable"]), message: z.string().min(1).nullable() }),
      /** Every to-do and in-progress task's state, for the Tasks tab's chips (UI-5); null is in no section. */
      taskStates: z.array(z.strictObject({ id: taskIdSchema, state: todayStateSchema.nullable() })),
    }),
    todayRefusal("settings-invalid"),
    todayRefusal("tasks-unreadable"),
    todayRefusal("sessions-unavailable"),
    todayRefusal("inconsistent"),
  ]),
});

export type TodayReadOutput = z.output<typeof todayReadRpc.output>;
export type TodayRead = Extract<TodayReadOutput, { ok: true }>;
export type TodayTodoRow = z.output<typeof todayTodoRowSchema>;
export type TodaySessionRow = z.output<typeof todaySessionRowSchema>;
export type TodayAskRow = z.output<typeof todayAskRowSchema>;
