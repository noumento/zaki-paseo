// The read-note RPC (GTH-10, BT-1/T-0012): the client asks for one note of a run by source,
// run id and file name; the server parses this input again at its handler before reading.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { isValidNoteFileName, runIdSchema, sourceIdSchema } from "./gather";

/** Refusals that need no further words: the screen maps each to its own text. */
export const NOTE_READ_REFUSALS = [
  "invalid-name",
  "outside-run-folder",
  "not-found",
  "not-a-file",
  "source-off",
  // BT-5b/T-0123 (SRC-4): the connectors file cannot be used, so every connector counts as switched off.
  "connectors-unreadable",
] as const;

export const notesReadRpc = defineRpc({
  name: "notes.read",
  input: z.strictObject({
    source: sourceIdSchema,
    runId: runIdSchema,
    fileName: z.string().refine(isValidNoteFileName),
  }),
  output: z.union([
    z.strictObject({ ok: z.literal(true), text: z.string(), truncated: z.boolean() }),
    z.strictObject({ ok: z.literal(false), reason: z.enum(NOTE_READ_REFUSALS) }),
    // The settings cannot be used; the message names what to fix.
    z.strictObject({ ok: z.literal(false), reason: z.literal("settings-invalid"), message: z.string() }),
  ]),
});

export type NotesReadOutput = z.output<typeof notesReadRpc.output>;
