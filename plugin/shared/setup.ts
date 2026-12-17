// RPC contracts for setting up the Zaki folder (FLD-7, FLD-8, SET-3, SET-4).
// The server handlers parse their input against these schemas before acting.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const noInput = z.object({}).strict();

/** The folder setting or a path in the folder is unsafe; nothing was written. */
const refused = z.object({ state: z.literal("refused"), message: z.string() }).strict();
/** Reading or writing failed; running setup again finishes the job. */
const failed = z.object({ state: z.literal("failed"), folder: z.string(), message: z.string() }).strict();

export const setupStatusRpc = defineRpc({
  name: "setup.status",
  input: noInput,
  output: z.discriminatedUnion("state", [
    refused,
    failed,
    z
      .object({
        state: z.literal("ok"),
        /** The folder in use, always shown (SET-4). */
        folder: z.string(),
        /** Every template folder and file exists. */
        setUp: z.boolean(),
        /** Running setup now would write nothing. */
        upToDate: z.boolean(),
        /** `.zaki-new` files waiting beside edited files, relative to the folder. */
        pendingNew: z.array(z.string()),
      })
      .strict(),
  ]),
});

export const runSetupRpc = defineRpc({
  name: "setup.run",
  input: noInput,
  output: z.discriminatedUnion("state", [
    refused,
    failed,
    z
      .object({
        state: z.literal("ok"),
        folder: z.string(),
        changed: z.boolean(),
        created: z.array(z.string()),
        upgraded: z.array(z.string()),
        newBeside: z.array(z.string()),
        manifestRebuilt: z.boolean(),
      })
      .strict(),
  ]),
});
