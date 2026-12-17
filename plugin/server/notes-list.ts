// GTH-10 (BT-1/T-0007): list the notes of one run for the Zaki screen. The run folder comes from
// T-0012's resolveRunFolder, the one containment guard for every reader of a run folder; this file
// adds only that the folder it approves must be a folder. Names and validity come from T-0011's
// countRunNotes; a note's text is never returned (notes.read serves it, checking the file).
import { promises as fsp } from "node:fs";
import { isValidNoteFileName } from "../shared/gather";
import type { NotesListOutput } from "../shared/notes-list";
import { notesListRpc } from "../shared/notes-list";
import { countRunNotes } from "./gather/notes";
import { type ReadNoteHandlerDeps, resolveRunFolder, sourceSwitch } from "./notes-read";
import { readZakiSettings } from "./settings";

const NOT_FOUND: NotesListOutput = { ok: false, reason: "not-found" };

/** Lists a run folder already resolved to its real path; anything but a folder is not-found. */
export async function listRunNotes(runFolder: string): Promise<NotesListOutput> {
  try {
    if (!(await fsp.lstat(runFolder)).isDirectory()) return NOT_FOUND;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return NOT_FOUND;
    throw error;
  }
  const count = await countRunNotes(runFolder);
  if (count === null) return NOT_FOUND;
  const named = count.notes.filter((note) => isValidNoteFileName(note.file));
  return {
    ok: true,
    folder: runFolder,
    notes: named.map((note) => ({ file: note.file, valid: note.valid, reason: note.reason ?? null })),
    unnamed: count.notes.length - named.length,
  };
}

export function createListNotesHandler(deps: ReadNoteHandlerDeps) {
  return async (input: unknown): Promise<NotesListOutput> => {
    // Parsed here whatever the caller's type says: the schema is the clearance boundary.
    const { source, runId } = notesListRpc.input.parse(input);
    const read = await readZakiSettings(deps.settings);
    if (!read.ok) return { ok: false, reason: "settings-invalid", message: read.message };
    const resolved = await deps.resolveFolder(read.settings.folder);
    if (!resolved.ok) return { ok: false, reason: "settings-invalid", message: resolved.message };
    const on = await sourceSwitch(resolved.folder, read.settings.sources, source);
    if (on !== "on") return { ok: false, reason: on };
    const run = await resolveRunFolder({ root: resolved.folder, source, runId });
    if (!run.ok) return { ok: false, reason: run.reason };
    return listRunNotes(run.runFolder);
  };
}
