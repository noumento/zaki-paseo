// ONB-5, ONB-2 (BT-5/T-0113): the brain's types for the Zaki screen. The input is empty and parsed at
// the handler; the Zaki folder comes from setup's check, read fresh, and the list from the one ontology
// reader (ONB-1), read afresh on every call: the default types under their fixed headings, then his
// custom types under their own, in the order he accepted them. The reader's status rides along, so the
// screen can say when his types are hidden because the file is unreadable.
import { type BrainTypesListOutput, brainTypesListRpc } from "../../shared/brain-rpc";
import { DEFAULT_TYPE_HEADINGS } from "../../shared/ontology";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { readOntology } from "../ontology/read";
import { brainRoot } from "./pages-read";

export function createListBrainTypesHandler(deps: ReadNoteHandlerDeps) {
  return async (input: unknown): Promise<BrainTypesListOutput> => {
    // Parsed here whatever the caller's type says: the schema is the clearance boundary.
    brainTypesListRpc.input.parse(input);
    const root = await brainRoot(deps);
    if (!root.ok) return root;
    const read = await readOntology(root.root);
    const custom = new Map(read.custom.map((type) => [type.id, type.heading]));
    // Every id the reader answers is a default or one of the file's custom types: a default takes its
    // fixed heading, a custom type the heading he accepted.
    const types = read.ids.map((id) => ({ id, heading: Object.hasOwn(DEFAULT_TYPE_HEADINGS, id) ? DEFAULT_TYPE_HEADINGS[id] : (custom.get(id) ?? id) }));
    return { ok: true, status: read.status, types };
  };
}
