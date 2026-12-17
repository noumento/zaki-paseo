// The Gather now and latest-run RPC contracts (BT-1/T-0006: GTH-2, GTH-7). The server handler
// parses its input with these schemas before acting; the client (T-0007) calls them with useRpc.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { runIdSchema, runRecordSchema, sourceIdSchema } from "./gather";

/**
 * Only a source id in the run-folder shape passes; anything else is refused here, before any work. Whether a
 * connector gives that source id and is switched on is the runner's check against the store (T-0122, GTH-2).
 */
export const gatherSourceInputSchema = z.strictObject({ source: sourceIdSchema });

const refusal = z.strictObject({ ok: z.literal(false), message: z.string().min(1) });

export const startGatherOutputSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), runId: runIdSchema, alreadyRunning: z.boolean() }),
  refusal,
]);
export type StartGatherOutput = z.output<typeof startGatherOutputSchema>;

export const latestRunOutputSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), record: runRecordSchema.nullable(), running: z.boolean() }),
  refusal,
]);
export type LatestRunOutput = z.output<typeof latestRunOutputSchema>;

export const startGatherRpc = defineRpc({
  name: "gather.start",
  input: gatherSourceInputSchema,
  output: startGatherOutputSchema,
});

export const latestRunRpc = defineRpc({
  name: "gather.latest-run",
  input: gatherSourceInputSchema,
  output: latestRunOutputSchema,
});
