// Brain health (BT-2/T-0060: CMP-10): the stale pages, orphan pages and open conflicts plugin code
// works out after each compile, stored as state/health.json. Imported by the server (writer, reader)
// and by the client (T-0062), so this module imports neither Node nor React Native.
import { z } from "zod";
import { brainPagePathSchema } from "./compile-rpc";

/** The health file's path relative to the Zaki folder. */
export const HEALTH_FILE = "state/health.json";

export const brainHealthSchema = z.strictObject({
  computedAt: z.string().datetime(),
  stale: z.array(brainPagePathSchema),
  orphans: z.array(brainPagePathSchema),
  conflicts: z.array(z.strictObject({ page: brainPagePathSchema, line: z.number().int().positive() })),
  skipped: z.number().int().nonnegative(),
});
export type BrainHealth = z.infer<typeof brainHealthSchema>;
