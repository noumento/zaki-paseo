// BT-6c/T-0303 (UI-30, TSK-16): calendar.start-task, a new task for a meeting from its card, handed to Zaki at once. Its
// own module: shared/calendar.ts imports tasks-rpc.ts, so a contract that needs both can be in neither.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { CALENDAR_REFUSALS, cleanText, meetingRefSchema } from "./calendar";
import { TASK_CAPS, taskSchema } from "./tasks";
import { taskRefusalSchema, tasksStartRpc, taskUnreadableSchema, taskUnwritableSchema } from "./tasks-rpc";

/** What she typed as the one line it becomes: nothing hidden in it, and no space but single ones between words. */
export const taskLineOf = (text: string): string => cleanText(cleanText(text).replace(/\s+/g, " "));

/** The one line she types: the new task's title. A line of nothing but "#", spaces and hidden characters says nothing. */
export const taskLineSchema = z
  .string()
  .trim()
  .min(1)
  .max(TASK_CAPS.title)
  .refine((line) => taskLineOf(line) === line)
  .refine((line) => /[^#\s\p{C}]/u.test(line));

export const MEETING_GONE = "Zaki can no longer find this meeting in your calendar, so nothing was started. Press Refresh calendar, then try again.";

export const calendarStartTaskRpc = defineRpc({
  name: "calendar.start-task",
  /** Which meeting, and her line. The meeting's date and title are the server's to read. */
  input: z.strictObject({ meeting: meetingRefSchema, line: taskLineSchema }),
  output: z.union([
    /** The task is kept whatever `start` says: `start` is tasks.start's own answer for it. */
    z.strictObject({ ok: z.literal(true), task: taskSchema, start: tasksStartRpc.output }),
    z.strictObject({ ok: z.literal(false), reason: z.literal("meeting-gone"), message: z.literal(MEETING_GONE) }),
    z.strictObject({ ok: z.literal(false), reason: z.literal("calendar-unreadable"), message: z.literal(CALENDAR_REFUSALS["calendar-unreadable"]) }),
    /** AGT-2: a credential variable is set in Paseo's environment; the message names it, never its value. */
    z.strictObject({ ok: z.literal(false), reason: z.literal("credentials-set"), message: z.string().min(1) }),
    taskRefusalSchema,
    taskUnreadableSchema,
    taskUnwritableSchema,
  ]),
});
export type CalendarStartTaskOutput = z.output<typeof calendarStartTaskRpc.output>;
