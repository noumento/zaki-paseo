// The weekly interview's two calls (BT-5i/T-0259: INT-2). The client names nothing: no question, folder or session.
// interview.due answers whether Today offers the interview; interview.start opens it, or returns the interview
// started in the last 7 days.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { taskSessionIdSchema, taskUnreadableSchema, taskUnwritableSchema } from "./tasks-rpc";

/** The tab he looks for: a fixed title, never text from a question. */
export const INTERVIEW_SESSION_TITLE = "Zaki interview";

/** Why neither call can answer, with no sentence: the screen words them (T-0260). */
export const INTERVIEW_READ_REFUSALS = ["settings-invalid", "questions-unreadable", "state-unreadable"] as const;
const readRefusalSchema = z.strictObject({ ok: z.literal(false), reason: z.enum(INTERVIEW_READ_REFUSALS) });

export const interviewDueRpc = defineRpc({
  name: "interview.due",
  input: z.strictObject({}),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      /** At least 3 open questions and no interview started in the last 7 days. */
      due: z.boolean(),
      /** Open questions: not yet carried by an interview. */
      open: z.number().int().min(0),
      /** The interview started in the last 7 days, or null. */
      agentId: taskSessionIdSchema.nullable(),
    }),
    readRefusalSchema,
  ]),
});

/** Fixed refusal sentences for interview.start; the screen shows `message` exactly as sent. */
export const INTERVIEW_START_REFUSALS = {
  "not-due": "Zaki has no interview for you right now.",
  "work-folder-missing":
    "General's project folder in your Zaki folder is missing, is not a plain folder, or has no project file. Open How Zaki keeps up: it says what is wrong with your Zaki folder and what to press. Then start the interview again.",
  "create-failed": "Paseo could not open a chat for the interview. Start it again to try once more.",
  "workspace-elsewhere": "Paseo opened General in a different folder than Zaki expected, so Zaki did not open the interview.",
  "state-unwritable": "Zaki opened the interview but could not note it in your Zaki folder, so it may offer the interview again.",
} as const;
export type InterviewStartRefusalReason = keyof typeof INTERVIEW_START_REFUSALS;
const startRefusal = <R extends InterviewStartRefusalReason>(reason: R) =>
  z.strictObject({ ok: z.literal(false), reason: z.literal(reason), message: z.literal(INTERVIEW_START_REFUSALS[reason]) });

export const interviewStartRpc = defineRpc({
  name: "interview.start",
  input: z.strictObject({}),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      agentId: taskSessionIdSchema,
      sessionTitle: z.literal(INTERVIEW_SESSION_TITLE),
      /** False when the interview started in the last 7 days was returned and no chat was made. */
      created: z.boolean(),
      /** The questions marked asked with this session. */
      asked: z.number().int().min(0),
    }),
    startRefusal("not-due"),
    startRefusal("work-folder-missing"),
    startRefusal("create-failed"),
    startRefusal("workspace-elsewhere"),
    startRefusal("state-unwritable"),
    /** AGT-2: a credential variable is set in Paseo's environment; the message names it, never its value. */
    z.strictObject({ ok: z.literal(false), reason: z.literal("credentials-set"), message: z.string() }),
    readRefusalSchema,
    taskUnreadableSchema,
    taskUnwritableSchema,
  ]),
});

export type InterviewDueOutput = z.output<typeof interviewDueRpc.output>;
export type InterviewStartOutput = z.output<typeof interviewStartRpc.output>;
