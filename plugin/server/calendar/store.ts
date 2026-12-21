// What Zaki knows of each connector's calendar (BT-6c/T-0295: CAL-2): state/calendar-{source id}.json in the Zaki folder,
// one file per connector, so two connectors' pulls never write over each other. Read and written by the connector files'
// own rules (connectors/store.ts): a plain file with one name in the folder's own state/, checked against its schema both
// ways, written whole.
import { type StoredCalendar, storedCalendarSchema } from "../../shared/calendar";
import { sourceIdSchema } from "../../shared/gather";
import { type ConnectorsStoreDeps, readStateFile, writeStateFile } from "../connectors/store";
import { nodeStoreFs, type StoreFs } from "../runs-store";

/** Far above any file a pull can lead to (its own events file is at most 1 MiB); a longer one is refused. */
export const MAX_CALENDAR_FILE_BYTES = 16 * 1024 * 1024;

/** "unreadable" is told from "no-file", so a broken file is never taken for a calendar nobody read yet. */
export type StoredCalendarRead = { status: "valid"; value: StoredCalendar } | { status: "no-file" } | { status: "unreadable" };

/** The file's name in state/. Throws for a connector that is not a source id: the name becomes part of a path. */
export function calendarFileName(connector: string): string {
  return `calendar-${sourceIdSchema.parse(connector)}.json`;
}

export async function readStoredCalendar(zakiFolder: string, connector: string, fs: StoreFs = nodeStoreFs): Promise<StoredCalendarRead> {
  const read = await readStateFile(zakiFolder, calendarFileName(connector), MAX_CALENDAR_FILE_BYTES, storedCalendarSchema, fs);
  return read.status === "valid" && read.value.connector !== connector ? { status: "unreadable" } : read;
}

/** Writes one connector's calendar whole. Throws when it cannot. */
export async function writeStoredCalendar(zakiFolder: string, value: StoredCalendar, deps: ConnectorsStoreDeps): Promise<void> {
  await writeStateFile(zakiFolder, calendarFileName(value.connector), MAX_CALENDAR_FILE_BYTES, storedCalendarSchema, value, deps);
}
