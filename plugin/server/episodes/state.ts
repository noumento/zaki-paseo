// BT-5f/T-0192 (EPI-1, EPI-2 note (3)): state/episodes.json, when recording started and the last value of "Learn
// from my work" a recorded turn saw; catch-up (T-0193) appends only turns after the start time. While the setting
// is off, a turn writes only the value it saw here, never an episode (plan ruling 2026-12-11 10:09 UTC).
//
// Read and written through the connector store's state-file helpers: a plain file with one name in the Zaki
// folder's own state/ folder, within its cap, written whole. A file that cannot be read is never rewritten, and
// nothing is recorded while it is so (fail closed, same ruling).
import { z } from "zod";
import { type ConnectorsStoreDeps, readStateFile, writeStateFile } from "../connectors/store";

export const EPISODES_STATE_FILE = "episodes.json";
export const MAX_EPISODES_STATE_BYTES = 4 * 1024;

export const episodesStateSchema = z.strictObject({
  schema: z.literal(1),
  /** When recording started; null while the setting has only ever been seen off. */
  recordingSince: z.iso.datetime().nullable(),
  /** The value of "Learn from my work" the last recorded turn saw. */
  learnFromWork: z.boolean(),
});
export type EpisodesState = z.infer<typeof episodesStateSchema>;

export type LearnSettingNote = { ok: true; since: string } | { ok: false; reason: "learning-off" | "state-unreadable" | "state-unwritable" };

let queue: Promise<unknown> = Promise.resolve();

/** Runs every note one at a time in this process: the state file's whole write uses one temporary name. */
function withStateLock<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

/** Notes the setting a turn saw; answers whether that turn may be recorded, and since when recording runs. */
export function noteLearnSetting(zakiFolder: string, on: boolean, deps: ConnectorsStoreDeps): Promise<LearnSettingNote> {
  return withStateLock(async (): Promise<LearnSettingNote> => {
    const read = await readStateFile(zakiFolder, EPISODES_STATE_FILE, MAX_EPISODES_STATE_BYTES, episodesStateSchema, deps.fs);
    if (read.status === "unreadable") return { ok: false, reason: "state-unreadable" };
    const current = read.status === "valid" ? read.value : null;
    let next: EpisodesState | null = null;
    if (!on) {
      if (current?.learnFromWork !== false) next = { schema: 1, recordingSince: current?.recordingSince ?? null, learnFromWork: false };
    } else if (current === null || !current.learnFromWork || current.recordingSince === null) {
      next = { schema: 1, recordingSince: deps.now().toISOString(), learnFromWork: true };
    }
    if (next !== null) {
      try {
        await writeStateFile(zakiFolder, EPISODES_STATE_FILE, MAX_EPISODES_STATE_BYTES, episodesStateSchema, next, deps);
      } catch {
        return { ok: false, reason: "state-unwritable" };
      }
    }
    if (!on) return { ok: false, reason: "learning-off" };
    const since = next?.recordingSince ?? current?.recordingSince;
    return typeof since === "string" ? { ok: true, since } : { ok: false, reason: "state-unreadable" };
  });
}
