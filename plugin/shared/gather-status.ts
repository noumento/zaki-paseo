// The status file a gather session writes last in its run folder (GTH-8). The plugin parses it with
// this schema after the session ends (T-0006); the gather skill names the same file and values.
import { z } from "zod";
import { cappedDateListSchema, skipReasonSchema } from "./gather";

// Not .md, so it is never counted as a raw note.
export const GATHER_STATUS_FILE = "status.json";

export const GATHER_STATUSES = ["finished", "connector_missing", "cannot_list", "error"] as const;

const message = z.string().min(1).max(500);

// capped is true when any one search returned the connector's 50-result maximum, so the run may have
// missed pages. capped_dates lists the dates whose search did, and only beside capped true (GTH-12);
// the plugin records only those of them it searched itself.
// skipped_pages lists the pages the connector refused for their size or for access, and only beside
// finished (GTH-14). A title is the page's own text, so the plugin cleans it before it keeps it; its
// length is bounded only by the status file's size, so a long title never fails the run.
export const skippedPageStatusSchema = z.strictObject({ title: z.string(), reason: skipReasonSchema });

export const gatherStatusSchema = z.discriminatedUnion("status", [
  z
    .strictObject({
      status: z.literal("finished"),
      message: message.optional(),
      capped: z.boolean(),
      capped_dates: cappedDateListSchema.optional(),
      skipped_pages: z.array(skippedPageStatusSchema).optional(),
    })
    .refine((status) => status.capped || status.capped_dates === undefined, "capped dates are listed only when capped"),
  z.strictObject({ status: z.literal("connector_missing"), message: message.optional(), capped: z.boolean() }),
  // GTH-15 (BT-5b/T-0123): the connector's tools offer no way to list items by the time they changed. The run
  // ends with a fixed sentence; a message, if the session adds one, is never read.
  z.strictObject({ status: z.literal("cannot_list"), message: message.optional(), capped: z.boolean() }),
  z.strictObject({ status: z.literal("error"), message, capped: z.boolean() }),
]);

export type GatherStatus = z.output<typeof gatherStatusSchema>;

/**
 * GTH-15 (BT-5b/T-0123): the fixed reason a run ends with when the session reports cannot_list. The session's
 * own words never reach the run record; the scheduler skips a connector whose latest run ended with exactly
 * this reason (SCH-11), and Gather now still runs it.
 */
export const CANNOT_LIST_REASON = "Zaki cannot gather from this connector, because it has no way to list what changed.";
