// BT-5c/T-0147 (UI-21): what Zaki did today, one read-only call over the run records. The input is only his device's
// time-zone offset; nothing in it names a run, a file or a folder. The answer carries no run id, no failure reason
// and no path: each entry is the kind of work, its status, when it started and one count from its own record.
// Imported by the server (the handler parses its input with this schema) and by the client (which parses the
// answer before it shows a time), so this module imports neither Node nor React Native.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { compileStatusSchema } from "./compile-rpc";
import { runStatusSchema, sourceIdSchema } from "./gather";

/** The widest offsets a time zone has: UTC-14:00 to UTC+14:00, in minutes east of UTC. */
export const MAX_OFFSET_MINUTES = 14 * 60;

export const runsTodayInputSchema = z.strictObject({
  /** Minutes east of UTC in force at his local midnight today. */
  offsetMinutes: z.number().int().min(-MAX_OFFSET_MINUTES).max(MAX_OFFSET_MINUTES),
});

const isoTime = z.string().datetime();
const count = z.number().int().nonnegative();

/** One thing Zaki did: a read of one tool (its valid items) or a brain update (the pages it wrote). */
export const runsTodayEntrySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("read"), source: sourceIdSchema, status: runStatusSchema, startedAt: isoTime, items: count }),
  z.strictObject({ kind: z.literal("update"), status: compileStatusSchema, startedAt: isoTime, pages: count }),
]);
export type RunsTodayEntry = z.infer<typeof runsTodayEntrySchema>;

/** Why the call answered no list: the folder setting cannot be used, or the records could not be read. */
export const RUNS_TODAY_REFUSALS = ["settings-invalid", "unreadable"] as const;

export const runsTodayOutputSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    /** Today's entries, newest first. */
    entries: z.array(runsTodayEntrySchema),
    /** How many files in the runs folder are not a readable record (any day), as a count only. */
    unreadable: count,
  }),
  z.strictObject({ ok: z.literal(false), reason: z.enum(RUNS_TODAY_REFUSALS) }),
]);
export type RunsTodayOutput = z.output<typeof runsTodayOutputSchema>;

export const runsTodayRpc = defineRpc({
  name: "runs.today",
  input: runsTodayInputSchema,
  output: runsTodayOutputSchema,
});
