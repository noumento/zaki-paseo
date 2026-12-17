// state/interview.json, the last weekly interview started (BT-5i/T-0259: INT-2). The due rule's "no interview started
// in the last 7 days" reads it. It cannot be read from state/questions.json: a question the learning run finds answered
// is removed from that file, and the time it was asked with it. A plain file with one name in the Zaki folder's own
// state/ folder, through the connector store's state-file helpers; a file that cannot be read answers ok: false.
import { z } from "zod";
import { type ConnectorsStoreDeps, readStateFile, writeStateFile } from "../connectors/store";
import type { StoreFs } from "../runs-store";
import { taskSessionIdSchema } from "../../shared/tasks-rpc";

export const INTERVIEW_FILE = "interview.json";
export const MAX_INTERVIEW_FILE_BYTES = 4 * 1024;

export const interviewFileSchema = z.strictObject({
  schema: z.literal(1),
  /** The last interview started: its session and when. */
  last: z.strictObject({ session: taskSessionIdSchema, at: z.iso.datetime() }).nullable(),
});
export type InterviewFile = z.output<typeof interviewFileSchema>;
export type LastInterview = InterviewFile["last"];

/** The last interview started, null when none was; ok: false when the file cannot be read. Never throws. */
export async function readLastInterview(zakiFolder: string, fs: StoreFs): Promise<{ ok: true; last: LastInterview } | { ok: false }> {
  const read = await readStateFile(zakiFolder, INTERVIEW_FILE, MAX_INTERVIEW_FILE_BYTES, interviewFileSchema, fs);
  if (read.status === "no-file") return { ok: true, last: null };
  return read.status === "valid" ? { ok: true, last: read.value.last } : { ok: false };
}

/** Notes an interview started. Raises when the file cannot be written. */
export async function writeLastInterview(zakiFolder: string, last: NonNullable<LastInterview>, deps: ConnectorsStoreDeps): Promise<void> {
  await writeStateFile(zakiFolder, INTERVIEW_FILE, MAX_INTERVIEW_FILE_BYTES, interviewFileSchema, { schema: 1, last }, deps);
}
