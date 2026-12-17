// BRV-3 (BT-2/T-0062, contract C4): brain health for the Zaki screen. The input is empty and parsed at
// the handler; the Zaki folder comes from setup's check, read fresh, and the file is read by T-0060's
// readHealth, which answers null for a missing file or one that fails its schema.
import { type BrainHealthOutput, brainHealthRpc } from "../../shared/brain-rpc";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { readHealth } from "./health";
import { brainRoot } from "./pages-read";

export function createBrainHealthHandler(deps: ReadNoteHandlerDeps) {
  return async (input: unknown): Promise<BrainHealthOutput> => {
    // Parsed here whatever the caller's type says: the schema is the clearance boundary.
    brainHealthRpc.input.parse(input);
    const root = await brainRoot(deps);
    if (!root.ok) return root;
    return { ok: true, health: await readHealth(root.root) };
  };
}
