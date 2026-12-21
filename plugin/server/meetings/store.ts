// Where briefs are kept (BT-6c/T-0300: MTG-3, MTG-5), in state/briefs/ of the Zaki folder, two files per meeting:
// - {hash}.md: the last good brief, plain markdown a person can read, with the meeting, the prep's time, the event's
//   fingerprint and the task drafts in its header. A prep that succeeds writes this file alone, in one atomic write.
// - {hash}.json: when the latest prep failed. A prep that fails writes this file alone, so it never touches the brief.
// The failure file names the brief it was recorded against by its time, so a later brief makes it stale and the reader
// ignores it. {hash} is from the meeting's key, so no part of a file's name comes from an event's id and two ids that
// differ only by letter case never share a file. Every brief is checked again when it is read.
import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import {
  type Brief,
  type BriefRecord,
  briefRecordSchema,
  briefSchema,
  type CalendarEvent,
  eventFingerprint,
  meetingKey,
  type MeetingRef,
  meetingRefOf,
} from "../../shared/calendar";
import { meetingTitleSchema } from "../../shared/tasks";
import { isRefusal, nodeStoreFs, openStateDir, STATE_OUTSIDE_REASON, type StoreFs, writeWhole } from "../runs-store";
import { escapeText, isSafeText, unescapeText } from "./links";
import { MAX_TASK_DRAFTS, type TaskDraft, taskDraftSchema } from "./result";

const BRIEFS_LEVEL = "briefs";
/** Above any brief this module writes: 12,000 characters of text, the links again as escaped, and three drafts. */
const MAX_BRIEF_FILE_BYTES = 256 * 1024;

/** What the plugin knows about one meeting's brief. `brief` is null exactly when `record` holds no `preparedAt`. */
export interface StoredBrief {
  record: BriefRecord | null;
  brief: Brief | null;
  tasks: TaskDraft[];
}
const NO_BRIEF: StoredBrief = { record: null, brief: null, tasks: [] };

const keptSchema = z.strictObject({ record: briefRecordSchema, title: meetingTitleSchema, brief: briefSchema, tasks: z.array(taskDraftSchema).max(MAX_TASK_DRAFTS) });
type Kept = z.output<typeof keptSchema>;

export function briefFileStem(meeting: MeetingRef): string {
  return createHash("sha256").update(meetingKey(meeting), "utf8").digest("hex").slice(0, 32);
}

const HEADINGS = ["## What's expected of you", "## What it's about", "## Who's coming", "## Useful links"] as const;
const NO_LINKS = "None.";

function serialize({ record, title, brief, tasks }: Kept): string {
  const links = brief.links.map(({ label, target }) => `- [${escapeText(label)}](<${target}>)`).join("\n");
  const parts = [brief.expected, brief.about, brief.whosComing, links === "" ? NO_LINKS : links];
  return [
    "---",
    "meeting: " + meetingKey(record.meeting),
    "title: " + JSON.stringify(title),
    "prepared_at: " + record.preparedAt,
    "fingerprint: " + record.fingerprint,
    "tasks: " + JSON.stringify(tasks.map(({ title, brief, nextStep }) => ({ title, brief, nextStep }))),
    "---",
    ...parts.flatMap((part, index) => ["", HEADINGS[index], "", part]),
    "",
  ].join("\n");
}

const FILE = new RegExp(
  "^---\\nmeeting: (.*)\\ntitle: (.*)\\nprepared_at: (.*)\\nfingerprint: (.*)\\ntasks: (.*)\\n---\\n" + HEADINGS.map((heading) => `\\n${heading}\\n\\n([\\s\\S]*?)\\n`).join("") + "$",
);

/** Whether a value is one this module may keep: the contract's shapes, and text that holds only checked links. */
function checked(value: unknown): Kept | null {
  const kept = keptSchema.safeParse(value).data;
  if (kept === undefined || kept.record.preparedAt === null) return null;
  return [kept.brief.expected, kept.brief.about, kept.brief.whosComing].every(isSafeText) ? kept : null;
}

/** The brief a file holds, or null unless the file is exactly what serialize writes for this meeting. */
function parse(text: string, meeting: MeetingRef): Kept | null {
  const plain = text.replace(/\r\n/g, "\n");
  const found = FILE.exec(plain);
  if (found === null) return null;
  const [, , title, preparedAt, fingerprint, tasks, expected, about, whosComing, links] = found;
  const list = links === NO_LINKS ? [] : links.split("\n").map((line) => /^- \[(.+)\]\(<(.+)>\)$/.exec(line));
  try {
    const kept = checked({
      record: { schema: 1, meeting, preparedAt, fingerprint, failedAt: null },
      title: JSON.parse(title),
      brief: { expected, about, whosComing, links: list.map((link) => ({ label: unescapeText(link?.[1] ?? ""), target: link?.[2] ?? "" })) },
      tasks: JSON.parse(tasks),
    });
    // The equality holds for this meeting only, whose key serialize writes.
    return kept !== null && serialize(kept) === plain ? kept : null;
  } catch {
    return null;
  }
}

const storeOf = (zakiFolder: string, fs: StoreFs) => ({ zakiFolder, fs, now: () => new Date() });

async function writeIn(zakiFolder: string, name: string, text: string, fs: StoreFs): Promise<void> {
  // A Zaki folder that is gone is never made again here.
  await fs.realpath(zakiFolder);
  const deps = storeOf(zakiFolder, fs);
  const dir = await openStateDir(deps, BRIEFS_LEVEL, true);
  if (dir === null || isRefusal(dir)) throw Object.assign(new Error(STATE_OUTSIDE_REASON), { code: "EOUTSIDE" });
  await writeWhole(deps, path.join(dir, name), text);
}

/** Keeps a prep's brief in place of the last one. Rejects, with the last one whole, when it cannot. */
export async function writeBrief(
  zakiFolder: string,
  kept: { event: CalendarEvent; preparedAt: string; brief: Brief; tasks: readonly TaskDraft[] },
  fs: StoreFs = nodeStoreFs,
): Promise<void> {
  const meeting = meetingRefOf(kept.event);
  const value = checked({
    record: { schema: 1, meeting, preparedAt: kept.preparedAt, fingerprint: eventFingerprint(kept.event), failedAt: null },
    title: kept.event.title,
    brief: kept.brief,
    tasks: kept.tasks,
  });
  if (value === null) throw Object.assign(new Error("the brief is not one Zaki may keep"), { code: "EBRIEF" });
  await writeIn(zakiFolder, briefFileStem(meeting) + ".md", serialize(value), fs);
}

/** Records that a prep failed, against the brief that stands now. The brief's own file is only read. */
export async function recordFailure(zakiFolder: string, meeting: MeetingRef, failedAt: string, fs: StoreFs = nodeStoreFs): Promise<void> {
  const { record } = await readStoredBrief(zakiFolder, meeting, fs);
  const next = briefRecordSchema.parse({ schema: 1, meeting, preparedAt: record?.preparedAt ?? null, fingerprint: record?.fingerprint ?? null, failedAt });
  await writeIn(zakiFolder, briefFileStem(meeting) + ".json", JSON.stringify(next, null, 2) + "\n", fs);
}

/** The text of a plain file with one name, or null: missing, a link, too large or unreadable. */
async function readPlain(file: string, fs: StoreFs): Promise<string | null> {
  try {
    const stats = await fs.lstat(file);
    if (!stats.isFile() || stats.nlink !== 1) return null;
    const opened = await fs.readFileNoFollow(file, MAX_BRIEF_FILE_BYTES);
    if (!opened.isFile || opened.nlink !== 1 || opened.bytes.length > MAX_BRIEF_FILE_BYTES) return null;
    return opened.bytes.toString("utf8");
  } catch {
    return null;
  }
}

function parseRecord(text: string | null, meeting: MeetingRef): BriefRecord | null {
  if (text === null) return null;
  try {
    const record = briefRecordSchema.safeParse(JSON.parse(text)).data;
    return record !== undefined && meetingKey(record.meeting) === meetingKey(meeting) ? record : null;
  } catch {
    return null;
  }
}

/**
 * A meeting's brief, its drafts and how its preps stand. Never rejects. A brief that cannot be read, or is not what the
 * plugin wrote, reads as no brief, so the meeting is prepared again.
 */
export async function readStoredBrief(zakiFolder: string, meeting: MeetingRef, fs: StoreFs = nodeStoreFs): Promise<StoredBrief> {
  try {
    const dir = await openStateDir(storeOf(zakiFolder, fs), BRIEFS_LEVEL, false);
    if (dir === null || isRefusal(dir)) return NO_BRIEF;
    const file = path.join(dir, briefFileStem(meeting));
    const text = await readPlain(file + ".md", fs);
    const kept = text === null ? null : parse(text, meeting);
    const failure = parseRecord(await readPlain(file + ".json", fs), meeting);
    if (kept === null) {
      const failedAt = failure?.failedAt ?? null;
      return failedAt === null ? NO_BRIEF : { ...NO_BRIEF, record: { schema: 1, meeting, preparedAt: null, fingerprint: null, failedAt } };
    }
    // A failure recorded against another brief is over: a newer prep has succeeded since.
    const failedAt = failure?.preparedAt === kept.record.preparedAt ? failure.failedAt : null;
    return { record: { ...kept.record, failedAt }, brief: kept.brief, tasks: kept.tasks };
  } catch {
    return NO_BRIEF;
  }
}
