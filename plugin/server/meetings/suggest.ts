// A prep's task drafts become suggestions of their meeting (BT-6c/T-0302: MTG-4, TSK-16). It runs inside the prep, after
// its brief is kept (run.ts), under the task lock, and writes only through the task store. The drafts may repeat what an
// outsider wrote: they are stored as data, and nothing of them names a file. Every prep words the same need differently,
// so a draft is compared with every task the meeting has, dismissed ones included.
import { addDays, type CalendarEvent, meetingKey, meetingLinkOf, meetingRefOf } from "../../shared/calendar";
import { MEETING_CAPS, type Task, TASK_CAPS, taskSchema } from "../../shared/tasks";
import { redactText } from "../gather/redact";
import { listTasks, nodeTaskStoreDeps, readTask, type TaskStoreDeps, writeTask } from "../tasks/store";
import { localDate } from "../today/read";
import type { TaskDraft } from "./result";

/** MTG-4: the most tasks Zaki suggests for one meeting, over all its preps. */
const MAX_SUGGESTIONS = 3;
/** The due wording of a task made here. It is also how such a task is told from one she started for the meeting herself. */
const DUE_WORDING = "the day of the meeting";
/** The statuses in which a due date still follows its meeting. */
const REDATED: readonly Task["status"][] = ["triage", "todo"];

export interface SuggestDeps {
  /** Holds every other writer of tasks/ off from the first read to the last write. */
  lock: <T>(fn: () => Promise<T>) => Promise<T>;
  now(): Date;
  randomBytes(count: number): Uint8Array;
  store?: TaskStoreDeps;
  /** Her time zone; the machine's when left out. */
  timeZone?: string;
}

export interface SuggestCounts {
  created: number;
  /** Drafts not suggested: the need is there already, the meeting has its 3, or it is not today or tomorrow. */
  skipped: number;
  /** Tasks that could not be written or corrected; every draft when the tasks cannot be read. */
  failed: number;
  /** Tasks whose due date now follows their meeting. */
  redated: number;
}

const wordsIn = (title: string): string[] => title.normalize("NFKC").toUpperCase().toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
/** A title without its letter case, punctuation and spacing; as written when nothing else is in it. */
const plainTitle = (title: string): string => wordsIn(title).join(" ") || title;

/** Words that say nothing about which need it is. */
const COMMON = new Set(
  "the and for with from about her his your our their this that before into over prepare present bring make write get ready draft send share review create put together update meeting".split(" "),
);
/** A title's meaningful words: each with a digit in it, or of 3 letters or more and not common; an "s" at its end does not count. */
function meaningfulWords(title: string): Set<string> {
  const kept = wordsIn(title).filter((word) => /\p{N}/u.test(word) || ([...word].length > 2 && !COMMON.has(word)));
  return new Set(kept.map((word) => word.replace(/s$/, "")));
}

/** MTG-4: whether two titles name one need: equal when plain, or sharing more than half of the shorter one's meaningful words. */
function sameNeed(a: string, b: string): boolean {
  if (plainTitle(a) === plainTitle(b)) return true;
  const [wordsA, wordsB] = [meaningfulWords(a), meaningfulWords(b)];
  const shared = [...wordsA].filter((word) => wordsB.has(word)).length;
  return shared * 2 > Math.min(wordsA.size, wordsB.size);
}

/** The text with its secrets removed. The marker can be longer than the secret, so the text is cut to its limit after, never mid-character. */
const redacted = (text: string, max: number): string => redactText(text).text.slice(0, max).replace(/[\ud800-\udbff]$/, "").trimEnd();
const isOurs = (task: Task): boolean => task.due?.wording === DUE_WORDING;

/** Makes the drafts of one prep suggestions of its meeting, and moves the due dates that no longer fit it. Never rejects. */
export async function suggestMeetingTasks(input: { zakiFolder: string; event: CalendarEvent; drafts: readonly TaskDraft[] }, deps: SuggestDeps): Promise<SuggestCounts> {
  try {
    return await deps.lock(() => suggest(input, deps));
  } catch {
    // The lock, or a date that cannot be read.
    return { created: 0, skipped: 0, failed: input.drafts.length, redated: 0 };
  }
}

async function suggest({ zakiFolder, event, drafts }: Parameters<typeof suggestMeetingTasks>[0], deps: SuggestDeps): Promise<SuggestCounts> {
  const counts: SuggestCounts = { created: 0, skipped: 0, failed: 0, redated: 0 };
  const store = deps.store ?? nodeTaskStoreDeps;
  const link = meetingLinkOf(event, (at) => localDate(at, deps.timeZone));
  const today = localDate(deps.now(), deps.timeZone);
  if (link.date !== today && link.date !== addDays(today, 1)) return { ...counts, skipped: drafts.length };
  const listed = await listTasks(zakiFolder, store);
  // What the meeting has cannot be known, so nothing is suggested.
  if (!listed.ok) return { ...counts, failed: drafts.length };
  const key = meetingKey(meetingRefOf(event));
  const linked = listed.tasks.filter((task) => task.meeting !== undefined && meetingKey(task.meeting) === key);
  const now = deps.now().toISOString();
  const due = { date: link.date, wording: DUE_WORDING };

  for (const task of linked) {
    if (!isOurs(task) || !REDATED.includes(task.status) || task.due?.date === due.date) continue;
    counts[(await writeTask(zakiFolder, { ...task, due, updated: now }, store)).ok ? "redated" : "failed"] += 1;
  }

  const suggestOne = async (draft: TaskDraft): Promise<"created" | "skipped" | "failed"> => {
    // The secret pass comes first, so what is compared is what is stored.
    const title = redacted(draft.title, TASK_CAPS.title);
    if (linked.filter(isOurs).length >= MAX_SUGGESTIONS || linked.some((task) => sameNeed(task.title, title))) return "skipped";
    const id = "t-" + Buffer.from(deps.randomBytes(6)).toString("hex");
    // A new task never takes the name of anything already in tasks/, a file that is not a task included.
    const free = await readTask(zakiFolder, id, store);
    if (free.ok || free.reason !== "not-found") return "failed";
    const task = taskSchema.parse({
      id,
      title,
      status: "triage",
      created: now,
      updated: now,
      due,
      sources: [],
      related: [],
      session: null,
      rejectReason: null,
      rejectNote: null,
      project: null,
      proposed_project: null,
      meeting: { ...link, title: redacted(link.title, MEETING_CAPS.title) },
      brief: redacted(draft.brief, TASK_CAPS.brief),
      nextStep: redacted(draft.nextStep, TASK_CAPS.nextStep),
    } satisfies Task);
    if (!(await writeTask(zakiFolder, task, store)).ok) return "failed";
    linked.push(task);
    return "created";
  };
  for (const draft of drafts) counts[await suggestOne(draft).catch(() => "failed" as const)] += 1;
  return counts;
}
