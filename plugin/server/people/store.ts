// The plugin's own record of who was looked up on the web and when (BT-6c/T-0298: PPL-3), state/people-research.json,
// keyed by the lower-case email. It also keeps the last run's usage, for measuring what a pull costs.
import { z } from "zod";
import { agentUsageSchema, runIdSchema } from "../../shared/gather";
import { type ConnectorsStoreDeps, readStateFile, writeStateFile } from "../connectors/store";
import { nodeStoreFs, type StoreFs } from "../runs-store";

const PEOPLE_FILE = "people-research.json";
const MAX_PEOPLE_FILE_BYTES = 4 * 1024 * 1024;
/** A person whose latest look-up is older than this leaves the file; they are due again long before. */
const KEPT_MS = 180 * 24 * 60 * 60 * 1000;

const time = z.iso.datetime();
const lookupSchema = z.strictObject({
  /** When a look-up last finished, with or without a finding. */
  lookedUpAt: time.nullable(),
  /** When the latest look-up failed; null once one finishes. */
  failedAt: time.nullable(),
  /** The run whose notes hold what was found; null when none were kept. */
  runId: runIdSchema.nullable(),
});
export type PersonLookup = z.infer<typeof lookupSchema>;
const stateSchema = z.strictObject({
  schema: z.literal(1),
  people: z.record(z.string(), lookupSchema),
  lastRun: z.strictObject({ runId: runIdSchema, endedAt: time, usage: agentUsageSchema.nullable() }).nullable(),
});
export type PeopleState = z.infer<typeof stateSchema>;

export const emptyPeopleState = (): PeopleState => ({ schema: 1, people: {}, lastRun: null });

/** The record; empty when there is no file yet; null when the file cannot be trusted. Never throws. */
export async function readPeopleState(zakiFolder: string, fs: StoreFs = nodeStoreFs): Promise<PeopleState | null> {
  const read = await readStateFile(zakiFolder, PEOPLE_FILE, MAX_PEOPLE_FILE_BYTES, stateSchema, fs);
  if (read.status === "no-file") return emptyPeopleState();
  return read.status === "valid" ? read.value : null;
}

/** Writes the record whole. Raises on any failure. */
export async function writePeopleState(zakiFolder: string, state: PeopleState, deps: ConnectorsStoreDeps): Promise<void> {
  const oldest = deps.now().getTime() - KEPT_MS;
  const recent = ([, lookup]: [string, PersonLookup]) => [lookup.lookedUpAt, lookup.failedAt].some((at) => at !== null && Date.parse(at) >= oldest);
  await writeStateFile(zakiFolder, PEOPLE_FILE, MAX_PEOPLE_FILE_BYTES, stateSchema, { ...state, people: Object.fromEntries(Object.entries(state.people).filter(recent)) }, deps);
}
