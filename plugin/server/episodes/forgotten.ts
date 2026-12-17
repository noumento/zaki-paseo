// BT-5f/T-0195 (EPI-7): the chats he has forgotten, in state/forgotten-sessions.json. Forget adds a session id here
// BEFORE it deletes that chat's episodes, so a turn arriving in between is refused, and a failed delete still
// leaves the chat forgotten. The file is read and written through the connector store's state-file helpers: a
// plain file with one name in the Zaki folder's own state/ folder, at most 1 MiB, written whole.
//
// isSessionForgotten is the check recording uses (T-0192), passed to writeEpisode as its `allow` so it runs inside
// the store's write lock. It fails closed: a file that cannot be read counts every chat as forgotten.
import { z } from "zod";
import { episodeSessionIdSchema } from "../../shared/episodes-rpc";
import { type ConnectorsStoreDeps, FileFull, nodeConnectorsDeps, readStateFile, writeStateFile } from "../connectors/store";
import { nodeStoreFs, type StoreFs } from "../runs-store";

export const FORGOTTEN_SESSIONS_FILE = "forgotten-sessions.json";
/** The most chats the file holds; Forget refuses past it and deletes nothing. */
export const MAX_FORGOTTEN_SESSIONS = 5000;
export const MAX_FORGOTTEN_FILE_BYTES = 1024 * 1024;

export const forgottenSessionsFileSchema = z.strictObject({
  schema: z.literal(1),
  sessions: z
    .array(episodeSessionIdSchema)
    .max(MAX_FORGOTTEN_SESSIONS)
    .refine((ids) => new Set(ids).size === ids.length),
});

/** Whether a chat must never be recorded: true when it is listed, and when the file cannot be read. */
export async function isSessionForgotten(zakiFolder: string, sessionId: string, fs: StoreFs = nodeStoreFs): Promise<boolean> {
  const read = await readStateFile(zakiFolder, FORGOTTEN_SESSIONS_FILE, MAX_FORGOTTEN_FILE_BYTES, forgottenSessionsFileSchema, fs);
  if (read.status === "no-file") return false;
  if (read.status !== "valid") return true;
  return read.value.sessions.includes(sessionId);
}

/** The `allow` check recording hands writeEpisode: a write of this chat goes ahead only while it is not forgotten. */
export function unlessForgotten(zakiFolder: string, sessionId: string, fs: StoreFs = nodeStoreFs): () => Promise<boolean> {
  return async () => !(await isSessionForgotten(zakiFolder, sessionId, fs));
}

let queue: Promise<unknown> = Promise.resolve();

/** Runs every change to the file one at a time in this process. */
function withForgottenLock<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

export type AddForgotten = { ok: true } | { ok: false; reason: "forget-list-unreadable" | "forget-list-full" | "unwritable" };

/** Adds a chat to the file, one change at a time in this process; a chat already listed is not written again. */
export async function addForgottenSession(zakiFolder: string, sessionId: string, deps: ConnectorsStoreDeps = nodeConnectorsDeps): Promise<AddForgotten> {
  return withForgottenLock(async (): Promise<AddForgotten> => {
    const read = await readStateFile(zakiFolder, FORGOTTEN_SESSIONS_FILE, MAX_FORGOTTEN_FILE_BYTES, forgottenSessionsFileSchema, deps.fs);
    // A damaged file is never rewritten: recording already treats every chat as forgotten while it is so.
    if (read.status === "unreadable") return { ok: false, reason: "forget-list-unreadable" };
    const sessions = read.status === "valid" ? read.value.sessions : [];
    if (sessions.includes(sessionId)) return { ok: true };
    if (sessions.length >= MAX_FORGOTTEN_SESSIONS) return { ok: false, reason: "forget-list-full" };
    try {
      await writeStateFile(zakiFolder, FORGOTTEN_SESSIONS_FILE, MAX_FORGOTTEN_FILE_BYTES, forgottenSessionsFileSchema, { schema: 1 as const, sessions: [...sessions, sessionId] }, deps);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: error instanceof FileFull ? "forget-list-full" : "unwritable" };
    }
  });
}
