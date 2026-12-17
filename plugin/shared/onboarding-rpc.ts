// The onboarding run's RPC contracts and its fixed values (BT-5/T-0114: ONB-6). The server handler parses
// its input with these schemas before acting. Imported by the server (request, judge, runner) and by the
// client, so this module imports neither Node nor React Native.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { runIdSchema } from "./gather";

/** The job name an onboarding session's metadata carries. */
export const ONBOARDING_JOB = "onboarding";

/** The folder, directly in the Zaki folder, that holds one folder per onboarding run. */
export const ONBOARDING_RESULTS_FOLDER = "onboarding-runs";

/** The one file an onboarding session may write, in its own run's folder. */
export const ONBOARDING_RESULT_FILE = "result.json";

/**
 * The three sampling periods (TRD Part G global parameters), as whole days before today: the last 14 days,
 * 30 to 90 days ago, and 180 to 365 days ago. `from` is the earlier end.
 */
export const SAMPLING_PERIODS: readonly { fromDaysAgo: number; toDaysAgo: number }[] = [
  { fromDaysAgo: 14, toDaysAgo: 0 },
  { fromDaysAgo: 90, toDaysAgo: 30 },
  { fromDaysAgo: 365, toDaysAgo: 180 },
];

/** At most this many source pages are read in each period. */
export const PAGES_PER_PERIOD = 10;
/** At most this many suggestions in one run's result. */
export const MAX_SUGGESTIONS = 6;
/** A suggestion's reason has at most this many characters. */
export const MAX_REASON_CHARS = 300;
/** A suggestion has at least and at most this many sources. */
export const MIN_SUGGESTION_SOURCES = 1;
export const MAX_SUGGESTION_SOURCES = 5;

export const onboardingInputSchema = z.strictObject({});

const refusal = z.strictObject({ ok: z.literal(false), message: z.string().min(1) });

export const startOnboardingOutputSchema = z.discriminatedUnion("ok", [z.strictObject({ ok: z.literal(true), runId: runIdSchema }), refusal]);
export type StartOnboardingOutput = z.output<typeof startOnboardingOutputSchema>;

export const onboardingStatusSchema = z.enum(["running", "succeeded", "failed", "timed_out"]);

const count = z.number().int().nonnegative();

/**
 * The latest run this plugin process started, kept in memory only (T-0115 Q1). A succeeded run carries how
 * many suggestions its result file listed that were kept and dropped (ONB-7); any other run carries null.
 */
export const onboardingRunSchema = z
  .strictObject({
    runId: runIdSchema,
    status: onboardingStatusSchema,
    reason: z.string().min(1).nullable(),
    suggestions: z.strictObject({ kept: count, dropped: count }).nullable(),
  })
  .refine((run) => (run.status === "failed" || run.status === "timed_out") === (run.reason !== null), "only a failed or timed-out run has a reason")
  .refine((run) => (run.status === "succeeded") === (run.suggestions !== null), "only a succeeded run has suggestion counts");
export type OnboardingRun = z.output<typeof onboardingRunSchema>;

export const onboardingStatusOutputSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), running: z.boolean(), last: onboardingRunSchema.nullable() }),
  refusal,
]);
export type OnboardingStatusOutput = z.output<typeof onboardingStatusOutputSchema>;

export const startOnboardingRpc = defineRpc({
  name: "onboarding.start",
  input: onboardingInputSchema,
  output: startOnboardingOutputSchema,
});

export const onboardingStatusRpc = defineRpc({
  name: "onboarding.status",
  input: onboardingInputSchema,
  output: onboardingStatusOutputSchema,
});
