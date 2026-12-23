// A succeeded compile's task drafts become task files (BT-3/T-0088: TSK-1, TSK-2, TSK-4). The drafts are
// the session's own text, so each is checked here before anything is written, and the only writer is
// the task store's writeTask. A draft that fails a check is dropped and counted; it never fails the
// compile. Nothing here logs or returns draft text: the caller gets three counts.
//
// Checks, in order: the list (a list of at most 30); the draft (strict shape and field caps); every
// source note (a raw note of a gather run handed to this compile, found by real path as a plain file);
// every related page (a page in a type folder the compile may use, by real path, a plain file); then
// the text is cleaned (line endings, the secret pass, an escaped "#"); then TSK-4's merge rules.
//
// BT-4/T-0103 (PRJ-6, PG-7): the result file's projects list is checked first, inside the same lock. Each
// proposal is checked alone and dropped alone: only the first 3 entries are considered; the strict shape
// and caps (no control or bidirectional control in title or reason); every source as a draft's (a raw note
// of a handed run, by real path, a plain file; its link by TSK-2's rule, a page path only for a page
// note); the secret pass over every field, where any match drops the proposal; and the title, folded as
// the pages store folds names, must match no project (active or archived), no stored proposal (open,
// dismissed or accepted) and no proposal kept earlier in the same file. The proposals file must be
// readable and projects/ listable, or every proposal is dropped. Kept proposals are written in one whole
// write before any draft, so no task names a proposal that was not written. A new draft's project is
// then an active project's slug, or the id of a proposal kept from this file whose title matches; any
// other value is removed and the draft kept.
//
// BT-5g/T-0211 (TTY-3): a new draft's task_type is kept on the task it becomes only when it is exactly the slug of
// a task type page the task type store lists as active, read once here inside the lock. Any other value, a draft
// that merges into an open task, or a folder that cannot be read keeps no tag; the task is still written, and the
// kept and dropped tags are counted (only for drafts that became or merged into a task).
//
// BT-6b/T-0289 (TSK-13): a draft that would create a task is kept only when one of its source notes, by the note's own
// date field, is dated from the suggestion window's first day, counted back from today in the user's local time, to
// today + 1 day (a date written without a zone can read as tomorrow; a sender sets a message's date, so a later date
// is outside). A note with no readable date counts as outside. A draft that adds to an existing task, named or found by a
// shared source, is not affected. When today cannot be read, no draft creates a task.
//
// BT-6c/T-0299 (PPL-4): a source that is a web note (a people search's, PPL-2) is removed from every draft and proposal
// right after its shape is parsed, so a web note is never the source that starts, joins or dates a task. A draft or a
// proposal left with no source is dropped. Only the citation is removed: keeping a web note's words out of a draft's
// text rests on the compile skill.
import { constants, promises as fsp } from "node:fs";
import path from "node:path";
import { MAX_PROJECT_PROPOSALS, projectProposalDraftSchema, proposalListSchema, taskDraftListSchema, taskDraftSchema, type TaskDraft } from "../../shared/compile-result";
import { foldName } from "../../shared/page-names";
import type { ProjectProposal } from "../../shared/projects-rpc";
import { RAW_NOTE_FIELDS } from "../../shared/gather";
import { type RelatedPage, type Task, TASK_CAPS, type TaskSource, taskSchema } from "../../shared/tasks";
import type { CompileTaskCounts } from "../compile/ledger";
import { MAX_NOTE_BYTES, parseRawNote } from "../gather/notes";
import { redactText } from "../gather/redact";
import { readCapped, realpathOrNull } from "../notes-read";
import { readProposals, writeProposals } from "../projects/proposals";
import { listProjects, nodeProjectStoreDeps, type ProjectRef, type ProjectStoreDeps } from "../projects/store";
import { isTaskTypeSlug } from "../../shared/task-types";
import { listTaskTypes } from "../task-types/store";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { suggestionWindowStart } from "../../shared/suggestion-window";
import { localDate } from "../today/read";
import { noteAskedDate } from "./note-date";
import { listTasks, nodeTaskStoreDeps, readTask, type TaskStoreDeps, writeTask } from "./store";

export interface IngestInput {
  zakiFolder: string;
  /** The gather runs handed to this compile: a source note must be a raw note of one of them. */
  handed: readonly { source: string; runId: string }[];
  /** The page types the compile may write in (CMP-3 note); a related page must be in one. */
  types: readonly string[];
  /** The result file's tasks value, unparsed; undefined when the file had none. */
  tasks: unknown;
  /** The result file's projects value, unparsed; undefined when the file had none (PRJ-6). */
  projects?: unknown;
}

export interface IngestDeps {
  /** Holds every other writer of tasks/ off from the first read to the last write (T-0089's lock). */
  lock: <T>(fn: () => Promise<T>) => Promise<T>;
  now(): Date;
  randomBytes(count: number): Uint8Array;
  store?: TaskStoreDeps;
  /** The project store's file operations (PRJ-6); the node defaults when left out. */
  projects?: ProjectStoreDeps;
  /** The file operations the proposals file is read and written with (PRJ-6); the node defaults when left out. */
  proposalsFs?: StoreFs;
  /** TTY-3: lists the task type pages; the task type store's listTaskTypes when left out. */
  listTaskTypes?: ListTaskTypes;
  /** TSK-14: the zone of the user's local date a note's time is read in; the daemon's own zone when left out. */
  timeZone?: string;
}

type ListTaskTypes = (root: string) => ReturnType<typeof listTaskTypes>;

/** What one ingest did: the compile record's counts, and (TTY-3) how many drafts' task types were kept and dropped. */
export interface IngestCounts extends CompileTaskCounts {
  /** Present only when at least one new draft named a task type; never written to the compile record. */
  taskTypes?: { kept: number; dropped: number };
}

/** A task type compile may tag a task with: an active page's slug and his name for it (TTY-3). */
export interface ActiveTaskType {
  slug: string;
  name: string;
}

/**
 * TTY-3: the active task types, by slug, as the task type store lists them; null when the folder cannot be
 * read or the list throws, so no tag is kept. The one definition of "active" the prompt and the ingest share.
 */
export async function readActiveTaskTypes(zakiFolder: string, list: ListTaskTypes = listTaskTypes): Promise<ActiveTaskType[] | null> {
  try {
    const listed = await list(zakiFolder);
    if (!listed.ok) return null;
    return listed.taskTypes.filter((t) => t.status === "active" && isTaskTypeSlug(t.slug)).map((t) => ({ slug: t.slug, name: t.name }));
  } catch {
    return null;
  }
}

type DraftSource = Omit<TaskSource, "author">;

/** PPL-2: the source id of the notes a web search for a person left. */
const WEB_NOTES_SOURCE = "web";

/** PPL-4: the sources that are not web notes, judged by the note path's source id, which the draft schemas hold in place. */
const withoutWebNotes = <T extends { note: string }>(sources: readonly T[]): T[] => sources.filter((s) => s.note.split("/")[1] !== WEB_NOTES_SOURCE);

/** The statuses a merge may add sources to (TSK-4). */
const OPEN: ReadonlySet<Task["status"]> = new Set(["triage", "todo", "in_progress"]);

// Read-only, never following a link in the last part, and never waiting on a pipe (as the task store).
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** One line with no control character, as taskSourceSchema's author. */
const AUTHOR = /^[^\u0000-\u001f\u007f]{1,120}$/;

/**
 * Whether `real` is exactly the real Zaki folder joined with `parts`, each part's name matched exactly,
 * letter case included. On a disk that ignores case (Windows), path.relative alone accepts "Msg-1.md" for
 * "msg-1.md", and the draft's spelling would then be stored and miss the exact-string source checks
 * (T-0088 red-team S1; the task store's isOwnName guards the same case).
 */
export function isExactRealPath(realRoot: string, parts: readonly string[], real: string, pathApi: typeof path.posix = path): boolean {
  return pathApi.relative(realRoot, real).split(pathApi.sep).join("/") === parts.join("/");
}

/**
 * Whether `rel` (parts joined by "/") names a plain file with one name whose real path is exactly the
 * Zaki folder's real path joined with those parts: no link anywhere on the way, the file itself included.
 */
async function isPlainFileAt(store: TaskStoreDeps, realRoot: string, zakiFolder: string, parts: string[]): Promise<boolean> {
  const real = await realpathOrNull(store.fs.realpath, path.join(zakiFolder, ...parts));
  if (real === null || !isExactRealPath(realRoot, parts, real)) return false;
  const stats = await store.check.lstat(real);
  return stats.isFile() && stats.nlink === 1;
}

/** What ingest takes from a raw note's own frontmatter: its author (TSK-3 note) and its local date (TSK-14), each or null. */
interface NoteFacts {
  author: string | null;
  asked: string | null;
}

/** The author and local date from a raw note's own frontmatter, in one read; undefined when the note fails a check. */
async function noteFacts(store: TaskStoreDeps, realRoot: string, input: IngestInput, note: string, timeZone: string | undefined): Promise<NoteFacts | undefined> {
  const parts = note.split("/");
  // The draft schema has already held the path to sources/{source}/{run id}/{note file name}.
  const [, source, runId] = parts;
  if (!input.handed.some((run) => run.source === source && run.runId === runId)) return undefined;
  if (!(await isPlainFileAt(store, realRoot, input.zakiFolder, parts))) return undefined;
  const handle = await store.open(path.join(realRoot, ...parts), READ_FLAGS);
  let text: string;
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1) return undefined;
    const read = await readCapped(handle, MAX_NOTE_BYTES);
    if (read.truncated) return undefined;
    text = read.text;
  } finally {
    await handle.close();
  }
  const parsed = parseRawNote(text);
  const author = parsed.ok ? parsed.fields[RAW_NOTE_FIELDS.author] : undefined;
  const date = parsed.ok ? parsed.fields[RAW_NOTE_FIELDS.date] : undefined;
  return { author: author !== undefined && AUTHOR.test(author) ? author : null, asked: noteAskedDate(date, timeZone) };
}

/** TSK-14: the earliest of the dates given, ignoring null; undefined when there is none. Dates are fixed-width ISO text. */
function earliest(dates: readonly (string | null | undefined)[]): string | undefined {
  let first: string | undefined;
  for (const date of dates) {
    if (typeof date === "string" && (first === undefined || date < first)) first = date;
  }
  return first;
}

/** TSK-13: the dates, YYYY-MM-DD, a source note may carry and still start a new task: the window's first day to today + 1 day. */
interface DateRange {
  first: string;
  last: string;
}

const DAY_MS = 86_400_000;

/** TSK-13: the range for the clock and zone given; null when today cannot be read (fail closed). */
function recentRange(now: Date, timeZone: string | undefined): DateRange | null {
  try {
    const today = localDate(now, timeZone);
    const first = suggestionWindowStart(today);
    // A non-null first day means today is a real YYYY-MM-DD date, which Date.parse reads as UTC midnight.
    if (first === null) return null;
    return { first, last: new Date(Date.parse(today) + DAY_MS).toISOString().slice(0, 10) };
  } catch {
    return null;
  }
}

/** TSK-13: whether at least one source note is dated inside the range. Dates are fixed-width ISO text. */
function isRecent(sources: readonly CheckedSource[], range: DateRange | null): boolean {
  return range !== null && sources.some((checked) => checked.asked !== null && checked.asked >= range.first && checked.asked <= range.last);
}

/** A source as the draft's checks keep it: the task's source, and its note's local date beside it (never written in the source). */
interface CheckedSource {
  source: TaskSource;
  asked: string | null;
}

async function relatedExists(store: TaskStoreDeps, realRoot: string, input: IngestInput, page: RelatedPage): Promise<boolean> {
  if (!input.types.includes(page.type)) return false;
  return isPlainFileAt(store, realRoot, input.zakiFolder, ["wiki", page.type, page.page]);
}

const lineEndings = (text: string) => text.replace(/\r\n?/g, "\n");
/** The secret pass (GTH-13) over one text field. */
const redacted = (text: string) => redactText(text).text;
/** A section line that starts with "#" would open a heading; it is kept, escaped (ruling 2). */
const section = (text: string) => redacted(lineEndings(text)).trim().replace(/(^|\n)#/g, "$1\\#");

/** The draft's sources with the plugin's authors and their notes' dates, cleaned; null when any source fails a check. */
async function checkedSources(store: TaskStoreDeps, realRoot: string, input: IngestInput, sources: readonly DraftSource[], timeZone: string | undefined): Promise<CheckedSource[] | null> {
  const result: CheckedSource[] = [];
  for (const source of sources) {
    // A link holding a secret cannot be kept whole, and a cut link is no link.
    if (redactText(source.link).count > 0) return null;
    const facts = await noteFacts(store, realRoot, input, source.note, timeZone);
    if (facts === undefined) return null;
    result.push({ source: { note: source.note, link: source.link, quote: redacted(lineEndings(source.quote)), author: facts.author }, asked: facts.asked });
  }
  return result;
}

const shares = (task: Task, sources: readonly CheckedSource[]) =>
  task.sources.some((own) => sources.some(({ source: s }) => s.note === own.note || s.link === own.link));

function newId(randomBytes: IngestDeps["randomBytes"]): string {
  return "t-" + Buffer.from(randomBytes(6)).toString("hex");
}

/** What a draft's project may name: the active projects' slugs, and the proposals kept from this result file. */
interface ProjectNames {
  active: ReadonlySet<string>;
  kept: readonly ProjectProposal[];
}

/** Turns the drafts and proposals of one compile into task files and stored proposals. Never throws for one; returns the counts. */
export async function ingestDrafts(input: IngestInput, deps: IngestDeps): Promise<IngestCounts> {
  const counts: IngestCounts = { created: 0, merged: 0, dropped: 0 };
  if (input.projects !== undefined) counts.proposals = { kept: 0, dropped: 0 };
  const proposalList = input.projects === undefined ? null : proposalListSchema.safeParse(input.projects);
  if (proposalList !== null && !proposalList.success && counts.proposals) counts.proposals.dropped = 1;
  const proposals = proposalList?.success ? proposalList.data : [];

  let drafts: unknown[] = [];
  if (input.tasks !== undefined) {
    const list = taskDraftListSchema.safeParse(input.tasks);
    if (list.success) drafts = list.data;
    else counts.dropped = Array.isArray(input.tasks) ? input.tasks.length : 1;
  }
  if (drafts.length === 0 && proposals.length === 0) return counts;

  const store = deps.store ?? nodeTaskStoreDeps;
  return deps.lock(async () => {
    const realRoot = await realpathOrNull(store.fs.realpath, input.zakiFolder).catch(() => null);
    const projects = await listProjects(input.zakiFolder, deps.projects ?? nodeProjectStoreDeps).catch(() => null);
    const listedProjects = projects?.ok ? projects.projects : null;
    let kept: ProjectProposal[] = [];
    if (proposals.length > 0 && counts.proposals) {
      kept = realRoot === null || listedProjects === null ? [] : await keepProposals(proposals, input, deps, store, realRoot, listedProjects);
      counts.proposals = { kept: kept.length, dropped: proposals.length - kept.length };
    }
    if (drafts.length === 0) return counts;
    const names: ProjectNames = { active: new Set((listedProjects ?? []).filter((p) => p.status === "active").map((p) => p.slug)), kept };
    const listed = await listTasks(input.zakiFolder, store);
    if (!listed.ok || realRoot === null) {
      counts.dropped = drafts.length;
      return counts;
    }
    const tasks = [...listed.tasks];
    // TTY-3: read here, inside the lock and after the session ended, never the list the prompt was given.
    const active = await readActiveTaskTypes(input.zakiFolder, deps.listTaskTypes);
    const tagging: Tagging = { active: new Set((active ?? []).map((t) => t.slug)), kept: 0, dropped: 0 };
    const recent = recentRange(deps.now(), deps.timeZone);
    for (const raw of drafts) {
      let outcome: "created" | "merged" | "dropped";
      try {
        outcome = await ingestOne(raw, input, deps, store, realRoot, tasks, names, tagging, recent);
      } catch {
        outcome = "dropped";
      }
      counts[outcome]++;
    }
    if (tagging.kept + tagging.dropped > 0) counts.taskTypes = { kept: tagging.kept, dropped: tagging.dropped };
    return counts;
  });
}

/** Whether the secret pass finds anything in the text. */
const holdsSecret = (text: string) => redactText(text).count > 0;

/**
 * PRJ-6: checks each of the first MAX_PROJECT_PROPOSALS entries alone and writes the kept ones after the
 * stored proposals, in one whole write. Returns the proposals written: none when the file cannot be read
 * or written.
 */
async function keepProposals(
  entries: readonly unknown[],
  input: IngestInput,
  deps: IngestDeps,
  store: TaskStoreDeps,
  realRoot: string,
  projects: readonly ProjectRef[],
): Promise<ProjectProposal[]> {
  const fs = deps.proposalsFs ?? nodeStoreFs;
  const stored = await readProposals(input.zakiFolder, fs);
  if (!stored.ok) return [];
  const taken = new Set([...projects.map((p) => foldName(p.title)), ...stored.proposals.map((p) => foldName(p.title))]);
  const ids = new Set(stored.proposals.map((p) => p.id));
  const now = deps.now().toISOString();
  const kept: ProjectProposal[] = [];
  for (const raw of entries.slice(0, MAX_PROJECT_PROPOSALS)) {
    try {
      const parsed = projectProposalDraftSchema.safeParse(raw);
      if (!parsed.success) continue;
      const { title, reason } = parsed.data;
      const sources = withoutWebNotes(parsed.data.sources);
      if (sources.length === 0) continue;
      if (holdsSecret(title) || holdsSecret(reason) || sources.some((s) => holdsSecret(s.link))) continue;
      if (taken.has(foldName(title))) continue;
      let notesOk = true;
      for (const source of sources) {
        if ((await noteFacts(store, realRoot, input, source.note, deps.timeZone)) === undefined) notesOk = false;
      }
      if (!notesOk) continue;
      const id = newProposalId(deps.randomBytes, ids);
      ids.add(id);
      taken.add(foldName(title));
      kept.push({ id, title, reason, sources, status: "open", created: now });
    } catch {
      // A check that throws drops its own proposal only.
    }
  }
  if (kept.length === 0) return [];
  try {
    await writeProposals(input.zakiFolder, fs, deps.now, [...stored.proposals, ...kept]);
    return kept;
  } catch {
    return [];
  }
}

function newProposalId(randomBytes: IngestDeps["randomBytes"], taken: ReadonlySet<string>): string {
  for (;;) {
    const id = "p-" + Buffer.from(randomBytes(6)).toString("hex");
    if (!taken.has(id)) return id;
  }
}

/** PRJ-6: a new draft's project. An active project's slug, exactly; else a kept proposal's title, folded; else none. */
function resolveProject(value: unknown, names: ProjectNames): { project: string | null; proposed_project: string | null } {
  if (typeof value !== "string") return { project: null, proposed_project: null };
  if (names.active.has(value)) return { project: value, proposed_project: null };
  const proposal = names.kept.find((p) => foldName(p.title) === foldName(value));
  return { project: null, proposed_project: proposal?.id ?? null };
}

/** TTY-3: the active slugs read at ingest, and how many new drafts' task types were kept and dropped. */
interface Tagging {
  active: ReadonlySet<string>;
  kept: number;
  dropped: number;
}

/** Whether a new draft that named something (anything but undefined) names an active task type's slug, exactly. */
// isTaskTypeSlug here and in readActiveTaskTypes cannot be killed by a mutant while the store lists only slug-named files; kept as belt and braces (rt1 NIT-1).
const isActiveSlug = (value: unknown, tagging: Tagging): value is string => typeof value === "string" && isTaskTypeSlug(value) && tagging.active.has(value);

/**
 * Adds the sources whose note the task does not have yet; never changes anything else (TSK-4) but the asked date
 * (TSK-14), which moves earlier when an added source the cap keeps is dated earlier. A task with no asked date stays
 * without one: its other sources' dates are not known (orchestrator's ruling R4).
 */
async function merge(target: Task, sources: readonly CheckedSource[], now: string, input: IngestInput, store: TaskStoreDeps, tasks: Task[]): Promise<"merged" | "dropped"> {
  const added: CheckedSource[] = [];
  for (const checked of sources) {
    if (![...target.sources, ...added.map((a) => a.source)].some((own) => own.note === checked.source.note)) added.push(checked);
  }
  const room = Math.max(0, TASK_CAPS.sources - target.sources.length);
  const keptAdded = added.slice(0, room);
  const kept = [...target.sources, ...keptAdded.map((a) => a.source)];
  if (kept.length === target.sources.length) return "dropped";
  const asked = target.asked === undefined ? undefined : earliest([target.asked, ...keptAdded.map((a) => a.asked)]);
  // TSK-20 (BT-6d/T-0311): a task waiting on a watch with no reply yet records the first new source it keeps as the
  // reply, whether or not its day has passed. Only the reply is added: the day, the watch and the set time stay.
  const waiting = target.come_back;
  const comeBack = waiting !== undefined && waiting.watch !== null && waiting.reply === undefined ? { come_back: { ...waiting, reply: { at: now, note: keptAdded[0].source.note } } } : {};
  // Only the sources, the updated time, the asked date and a first reply change: never the status, title, brief or next step.
  const task = taskSchema.parse({ ...target, sources: kept, updated: now, ...(asked === undefined ? {} : { asked }), ...comeBack });
  const written = await writeTask(input.zakiFolder, task, store);
  if (!written.ok) return "dropped";
  tasks[tasks.indexOf(target)] = task;
  return "merged";
}

async function ingestOne(
  raw: unknown,
  input: IngestInput,
  deps: IngestDeps,
  store: TaskStoreDeps,
  realRoot: string,
  tasks: Task[],
  names: ProjectNames,
  tagging: Tagging,
  recent: DateRange | null,
): Promise<"created" | "merged" | "dropped"> {
  const parsed = taskDraftSchema.safeParse(raw);
  if (!parsed.success) return "dropped";
  const draft: TaskDraft = parsed.data;
  // PPL-4: a draft left with no source is dropped below, by the merge or by the suggestion window.
  const sources = await checkedSources(store, realRoot, input, withoutWebNotes(draft.sources), deps.timeZone);
  if (sources === null) return "dropped";
  // TSK-4 / US-TSK-4: a rejected task does not come back from the same source, whatever the draft says.
  if (tasks.some((task) => task.status === "rejected" && shares(task, sources))) return "dropped";

  const now = deps.now().toISOString();
  if ("task_id" in draft) {
    // A named task that is not there, done or rejected is never reopened by compile.
    const named = tasks.find((task) => task.id === draft.task_id);
    if (named === undefined || !OPEN.has(named.status)) return "dropped";
    return merge(named, sources, now, input, store, tasks);
  }
  for (const page of draft.related ?? []) {
    if (!(await relatedExists(store, realRoot, input, page))) return "dropped";
  }
  // TTY-3: a tag is kept only on a new task, and only when the draft names an active page's slug. A draft that
  // merges, or whose tag names anything else, counts as a dropped tag; the draft itself goes on.
  const named = draft.task_type !== undefined;
  const taskType = isActiveSlug(draft.task_type, tagging) ? draft.task_type : undefined;
  // TSK-4: one task per action. An open task that already has one of its sources takes the draft.
  const open = tasks.find((task) => OPEN.has(task.status) && shares(task, sources));
  if (open !== undefined) {
    const merged = await merge(open, sources, now, input, store, tasks);
    if (named && merged === "merged") tagging.dropped++;
    return merged;
  }
  // TSK-13: only a draft that would create a task gets here; it needs a source note dated inside the window.
  if (!isRecent(sources, recent)) return "dropped";

  const asked = earliest(sources.map((checked) => checked.asked));
  const id = newId(deps.randomBytes);
  // A new task never takes the name of anything already in tasks/, a file that is not a task included.
  const free = await readTask(input.zakiFolder, id, store);
  if (free.ok || free.reason !== "not-found") return "dropped";
  const built = taskSchema.safeParse({
    id,
    title: redacted(draft.title),
    status: "triage",
    created: now,
    updated: now,
    due: draft.due ? { date: draft.due.date, wording: redacted(draft.due.wording) } : null,
    sources: sources.map((checked) => checked.source),
    related: draft.related ?? [],
    session: null,
    rejectReason: null,
    rejectNote: null,
    ...resolveProject(draft.project, names),
    brief: section(draft.brief),
    nextStep: section(draft.next_step),
    ...(taskType === undefined ? {} : { task_type: taskType }),
    // TSK-14: the earliest of the source notes' own dates, read above; never anything the draft says.
    ...(asked === undefined ? {} : { asked }),
  } satisfies Task);
  if (!built.success) return "dropped";
  const written = await writeTask(input.zakiFolder, built.data, store);
  if (!written.ok) return "dropped";
  tasks.push(built.data);
  if (named) {
    if (taskType === undefined) tagging.dropped++;
    else tagging.kept++;
  }
  return "created";
}
