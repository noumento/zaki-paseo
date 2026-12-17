// BRV-3 (BT-2/T-0062): read the possible duplicates, wiki/duplicates.md, for the Zaki screen. The
// input is empty and parsed at the handler; the file name is fixed here, never taken from the caller,
// and the read goes through readWikiFile, which applies the brain page reader's checks.
import { type BrainPageReadOutput, brainDuplicatesReadRpc } from "../../shared/brain-rpc";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { DUPLICATES_FILE } from "../../shared/brain-names";
import { brainRoot, type BrainReadDeps } from "./pages-read";
import { readWikiFile } from "./session-tools";

export function createReadDuplicatesHandler(deps: ReadNoteHandlerDeps & { fs?: Partial<BrainReadDeps> }) {
  return async (input: unknown): Promise<BrainPageReadOutput> => {
    // Parsed here whatever the caller's type says: the schema is the clearance boundary.
    brainDuplicatesReadRpc.input.parse(input);
    const root = await brainRoot(deps);
    if (!root.ok) return root;
    return readWikiFile({ root: root.root, file: DUPLICATES_FILE, deps: deps.fs });
  };
}
