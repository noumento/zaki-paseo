// The schedule state RPC contract (BT-2/T-0058: SCH-10, contract C3). Read-only: for each switched-on
// connector in the store (BT-5b/T-0122, SCH-11), whether it is switched on, its cursor, its last run, when its next run is due and
// whether it is catching up. Imported by the server and the client, so it imports neither Node nor
// React Native.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { sourceIdSchema } from "./gather";

export const scheduleStateInputSchema = z.strictObject({});

const isoTime = z.string().datetime();

export const scheduleSourceStateSchema = z.strictObject({
  source: sourceIdSchema,
  enabled: z.boolean(),
  cursor: isoTime.nullable(),
  lastRunAt: isoTime.nullable(),
  nextRunAt: isoTime.nullable(),
  catchingUp: z.boolean(),
  // BT-5c/T-0160 (SCH-4): present only for a source the scheduler skips, saying why: its latest read found no way to
  // list what changed, or a question about one of its tools waits for his answer. Its nextRunAt is not a read that will happen.
  held: z.enum(["cannot-list", "waiting"]).optional(),
});
export type ScheduleSourceState = z.infer<typeof scheduleSourceStateSchema>;
export type ScheduleHeld = NonNullable<ScheduleSourceState["held"]>;

const refusal = z.strictObject({ ok: z.literal(false), message: z.string().min(1) });

export const scheduleStateOutputSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), sources: z.array(scheduleSourceStateSchema) }),
  refusal,
]);
export type ScheduleStateOutput = z.output<typeof scheduleStateOutputSchema>;

export const scheduleStateRpc = defineRpc({
  name: "schedule.state",
  input: scheduleStateInputSchema,
  output: scheduleStateOutputSchema,
});
