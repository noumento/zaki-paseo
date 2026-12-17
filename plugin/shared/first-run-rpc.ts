// BT-5c/T-0139 (UI-14): which first-run step he is on, answered by the server from the Zaki folder's state
// (set up or not; any tool ever read; any tool switched on; Suggest kinds of page run or not), so leaving and
// coming back lands on the same step. Read-only, with no stored flag of its own. A fact that cannot be read
// is a refusal, never "done". Imported by server and client, so this module imports neither Node nor React Native.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** The server's steps: (1) set up, (2) his tools, (3) reading, (4) kinds of page; done ends first run. Step 5 is the client's. */
export const FIRST_RUN_STEPS = ["set-up", "tools", "reading", "kinds", "done"] as const;
export const firstRunStepSchema = z.enum(FIRST_RUN_STEPS);
export type FirstRunStep = z.infer<typeof firstRunStepSchema>;

const CANNOT_TELL = "Zaki cannot tell how far you are in getting started, because ";
const SEE_STATUS = " Open How Zaki keeps up to see what is wrong.";

/** Fixed refusal sentences, in plain words; the folder check's own message is sent as it is ("folder"). */
export const FIRST_RUN_REFUSALS = {
  "reads-unreadable": CANNOT_TELL + "its record of what it has read from your tools cannot be read." + SEE_STATUS,
  "tools-unreadable": CANNOT_TELL + "the list of your switched-on tools cannot be read." + SEE_STATUS,
  "kinds-unreadable": CANNOT_TELL + "the folder where it keeps its suggested kinds of page cannot be read." + SEE_STATUS,
  "suggestions-unreadable": CANNOT_TELL + "the file of suggested kinds of page cannot be read." + SEE_STATUS,
} as const;
export type FirstRunRefusalReason = keyof typeof FIRST_RUN_REFUSALS;
const fixedRefusal = <R extends FirstRunRefusalReason>(reason: R) =>
  z.strictObject({ ok: z.literal(false), reason: z.literal(reason), message: z.literal(FIRST_RUN_REFUSALS[reason]) });

export const firstRunStepRpc = defineRpc({
  name: "first-run.step",
  input: z.strictObject({}),
  output: z.union([
    z.strictObject({ ok: z.literal(true), step: firstRunStepSchema }),
    /** The Zaki folder check refused or failed: its own sentence. */
    z.strictObject({ ok: z.literal(false), reason: z.literal("folder"), message: z.string().min(1) }),
    fixedRefusal("reads-unreadable"),
    fixedRefusal("tools-unreadable"),
    fixedRefusal("kinds-unreadable"),
    fixedRefusal("suggestions-unreadable"),
  ]),
});

export type FirstRunStepOutput = z.output<typeof firstRunStepRpc.output>;
