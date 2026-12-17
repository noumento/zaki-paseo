// The list-notes RPC (GTH-10, BT-1/T-0007): the Zaki screen asks for the notes of one run by source
// and run id; the server parses this input again at its handler before listing. It returns file
// names and validity only, never a note's text: a note is read only through notes.read.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { isValidNoteFileName, runIdSchema, sourceIdSchema } from "./gather";

export const NOTE_LIST_REFUSALS = ["source-off", "not-found", "outside-run-folder", "connectors-unreadable"] as const;

export const notesListRpc = defineRpc({
  name: "notes.list",
  input: z.strictObject({ source: sourceIdSchema, runId: runIdSchema }),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      /** The run folder's real path, shown on the screen (GTH-10 "and folder"). */
      folder: z.string(),
      notes: z.array(
        z.strictObject({
          file: z.string().refine(isValidNoteFileName),
          valid: z.boolean(),
          reason: z.string().nullable(),
        }),
      ),
      /** Markdown files whose name fails the note-name rule: counted invalid, never named. */
      unnamed: z.number().int().nonnegative(),
    }),
    z.strictObject({ ok: z.literal(false), reason: z.enum(NOTE_LIST_REFUSALS) }),
    z.strictObject({ ok: z.literal(false), reason: z.literal("settings-invalid"), message: z.string() }),
  ]),
});

export type NotesListOutput = z.output<typeof notesListRpc.output>;
