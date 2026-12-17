// The compile record and the Compile now RPC contracts (BT-2/T-0057: CMP-1, CMP-9). The server
// handler parses its input with these schemas before acting. Imported by the server (compile store,
// runner) and by the client, so this module imports neither Node nor React Native.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { isPageName, WIKI_FOLDER } from "./brain-names";
import { agentUsageSchema, runIdSchema } from "./gather";

/** The job name a compile record and a compile session's metadata carry. */
export const COMPILE_JOB = "compile";

/**
 * Whether a path is a brain page relative to the Zaki folder: wiki/{type}/{page name}, where the
 * type has a page name's shape without .md. Pure: no file is read.
 */
export function isBrainPagePath(value: string): boolean {
  const parts = value.split("/");
  if (parts.length !== 3 || parts[0] !== WIKI_FOLDER) return false;
  return isPageName(parts[1] + ".md") && isPageName(parts[2]);
}

export const brainPagePathSchema = z.string().refine(isBrainPagePath, "not a brain page path");

/** The most characters of a page problem's reason the record keeps. */
export const MAX_PAGE_REASON_CHARS = 300;

/** A page the plugin found invalid after a compile, with the parser's reason (CMP-4, CMP-5). */
export const pageProblemSchema = z.strictObject({
  page: brainPagePathSchema,
  reason: z.string().min(1).max(MAX_PAGE_REASON_CHARS),
});
export type PageProblem = z.infer<typeof pageProblemSchema>;

export const compileStatusSchema = z.enum(["running", "succeeded", "failed", "timed_out"]);

const isoTime = z.string().datetime();
const count = z.number().int().nonnegative();

/** The record of one compile, stored as state/runs/{run id}.json (CMP-9). */
export const compileRecordSchema = z
  .strictObject({
    job: z.literal(COMPILE_JOB),
    runId: runIdSchema,
    status: compileStatusSchema,
    failureReason: z.string().min(1).nullable(),
    startedAt: isoTime,
    endedAt: isoTime.nullable(),
    model: z.string().min(1),
    usage: agentUsageSchema.nullable(),
    /** The gather runs handed to this compile, oldest first. */
    gatherRuns: z.array(runIdSchema),
    pagesWritten: z.array(brainPagePathSchema),
    pagesInvalid: z.array(pageProblemSchema),
    /** BT-3/T-0088 (TSK-2): how many task drafts became tasks, merged or were dropped. Counts only,
     * never draft text; absent on records written before T-0088 and on any compile not succeeded. */
    tasks: z.strictObject({ created: count, merged: count, dropped: count }).optional(),
    /** BT-4/T-0103 (PRJ-6): how many project proposals were kept and dropped. Counts only, never a title;
     * absent when the result file had no projects value and on any compile not succeeded. */
    proposals: z.strictObject({ kept: count, dropped: count }).optional(),
  })
  .superRefine((record, ctx) => {
    const running = record.status === "running";
    const failing = record.status === "failed" || record.status === "timed_out";
    if (running !== (record.endedAt === null)) {
      ctx.addIssue({ code: "custom", path: ["endedAt"], message: "only a running record has no end time" });
    }
    if (failing !== (record.failureReason !== null)) {
      ctx.addIssue({ code: "custom", path: ["failureReason"], message: "only a failed or timed-out record has a reason" });
    }
    if (record.status === "succeeded" && record.pagesInvalid.length !== 0) {
      ctx.addIssue({ code: "custom", path: ["pagesInvalid"], message: "a succeeded compile has no invalid page" });
    }
    if (record.tasks !== undefined && record.status !== "succeeded") {
      ctx.addIssue({ code: "custom", path: ["tasks"], message: "only a succeeded compile has task counts" });
    }
    if (record.proposals !== undefined && record.status !== "succeeded") {
      ctx.addIssue({ code: "custom", path: ["proposals"], message: "only a succeeded compile has proposal counts" });
    }
  });
export type CompileRecord = z.infer<typeof compileRecordSchema>;

export const compileInputSchema = z.strictObject({});

const refusal = z.strictObject({ ok: z.literal(false), message: z.string().min(1) });

export const startCompileOutputSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), runId: runIdSchema, alreadyRunning: z.boolean() }),
  refusal,
]);
export type StartCompileOutput = z.output<typeof startCompileOutputSchema>;

export const latestCompileOutputSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), record: compileRecordSchema.nullable(), running: z.boolean() }),
  refusal,
]);
export type LatestCompileOutput = z.output<typeof latestCompileOutputSchema>;

export const startCompileRpc = defineRpc({
  name: "compile.start",
  input: compileInputSchema,
  output: startCompileOutputSchema,
});

export const latestCompileRpc = defineRpc({
  name: "compile.latest-run",
  input: compileInputSchema,
  output: latestCompileOutputSchema,
});
