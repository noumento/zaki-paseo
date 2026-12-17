// Project proposals (BT-4/T-0103: PRJ-6, PRJ-7). A compile lists proposals in its result file; the
// ingest (server/tasks/ingest.ts) checks each and keeps it in state/project-proposals.json, which only
// the plugin writes, whole (a temporary file, then a rename). He accepts a proposal (the project is made
// through the project store, PRJ-1, and given to the tasks naming the proposal with no project) or
// dismisses it (its title is never proposed again). The file is read only as a plain file with one name
// inside the Zaki folder's own state/ folder; a file that is a link, too large or does not parse refuses
// every call and is never rewritten, so the dismissed titles it holds are never lost. Accept and dismiss
// run under the task write lock, since they change tasks; accept also takes the project write lock inside
// it (no code takes the project lock and then the task lock, so the two never wait on each other).
import path from "node:path";
import { cleanProjectTitle, type ProjectFile } from "../../shared/projects";
import {
  PROPOSAL_REFUSALS,
  type ProjectProposal,
  PROPOSALS_FILE,
  type ProposalRefusalReason,
  type ProposalsAcceptOutput,
  type ProposalsDismissOutput,
  proposalsAcceptRpc,
  proposalsDismissRpc,
  proposalsFileSchema,
  type ProposalsListOutput,
  proposalsListRpc,
  PROJECT_ACTION_REFUSALS,
} from "../../shared/projects-rpc";
import type { Task } from "../../shared/tasks";
import { errorCode } from "../gather/notes";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { isRefusal, nodeStoreFs, openStateDir, type RunsStoreDeps, type StoreFs, writeWhole } from "../runs-store";
import { withTaskWriteLock } from "../tasks/lock";
import { listTasks, nodeTaskStoreDeps, taskRoot, type TaskStoreDeps, writeTask } from "../tasks/store";
import { createProject, nodeProjectStoreDeps, type ProjectStoreDeps, withProjectWriteLock } from "./store";

/** A proposals file larger than this is not read: it refuses, like a file that does not parse. */
export const MAX_PROPOSALS_FILE_BYTES = 1024 * 1024;

export interface ProposalsDeps {
  fs: StoreFs;
  now: () => Date;
  tasks: TaskStoreDeps;
  projects: ProjectStoreDeps;
}
export const nodeProposalsDeps: ProposalsDeps = { fs: nodeStoreFs, now: () => new Date(), tasks: nodeTaskStoreDeps, projects: nodeProjectStoreDeps };

export type ProposalsRead = { ok: true; proposals: ProjectProposal[] } | { ok: false };

const storeOf = (zakiFolder: string, fs: StoreFs, now: () => Date = () => new Date()): RunsStoreDeps => ({ zakiFolder, fs, now });
const refuse = <R extends ProposalRefusalReason>(reason: R) => ({ ok: false as const, reason, message: PROPOSAL_REFUSALS[reason] });

/**
 * Reads every stored proposal. A missing file (or state/ folder) is no proposals. A state/ folder that
 * leads outside the Zaki folder, a file that is not a plain file with one name, a file over the cap, or
 * one that does not parse refuses. Never throws.
 */
export async function readProposals(zakiFolder: string, fs: StoreFs): Promise<ProposalsRead> {
  try {
    const dir = await openStateDir(storeOf(zakiFolder, fs), null, false);
    if (isRefusal(dir)) return { ok: false };
    if (dir === null) return { ok: true, proposals: [] };
    const file = path.join(dir, PROPOSALS_FILE);
    let stats: { isFile(): boolean; nlink: number };
    try {
      stats = await fs.lstat(file);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return { ok: true, proposals: [] };
      return { ok: false };
    }
    if (!stats.isFile() || stats.nlink !== 1) return { ok: false };
    const opened = await fs.readFileNoFollow(file, MAX_PROPOSALS_FILE_BYTES + 1);
    if (!opened.isFile || opened.nlink !== 1 || opened.bytes.length > MAX_PROPOSALS_FILE_BYTES) return { ok: false };
    const parsed = proposalsFileSchema.safeParse(JSON.parse(opened.bytes.toString("utf8")));
    return parsed.success ? { ok: true, proposals: parsed.data.proposals } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** Writes every proposal, whole, into the Zaki folder's own state/ folder. Parses first: throws and writes nothing on an invalid proposal. */
export async function writeProposals(zakiFolder: string, fs: StoreFs, now: () => Date, proposals: readonly ProjectProposal[]): Promise<void> {
  const text = JSON.stringify(proposalsFileSchema.parse({ schema: 1, proposals }), null, 2) + "\n";
  const store = storeOf(zakiFolder, fs, now);
  const dir = await openStateDir(store, null, true);
  if (isRefusal(dir)) throw Object.assign(new Error(dir.reason), { code: "EOUTSIDE" });
  if (dir === null) throw new Error("the state folder could not be made");
  await writeWhole(store, path.join(dir, PROPOSALS_FILE), text);
}

/**
 * Before a compile session starts: makes an empty proposals file when there is none, because the
 * compile skill reads it and the compile judge refuses a Read of a missing file (red-team S1). A file
 * already there is never touched, even one that does not parse. False when the name holds anything other
 * than a plain file with one name, or the file cannot be checked or made. Call it under the task write
 * lock, the lock every other writer of the file holds.
 */
export async function ensureProposalsFile(zakiFolder: string, fs: StoreFs, now: () => Date): Promise<boolean> {
  try {
    const dir = await openStateDir(storeOf(zakiFolder, fs, now), null, true);
    if (isRefusal(dir) || dir === null) return false;
    let stats: { isFile(): boolean; nlink: number };
    try {
      stats = await fs.lstat(path.join(dir, PROPOSALS_FILE));
    } catch (error) {
      if (errorCode(error) !== "ENOENT") return false;
      await writeProposals(zakiFolder, fs, now, []);
      return true;
    }
    return stats.isFile() && stats.nlink === 1;
  } catch {
    return false;
  }
}

type TaskChanges = { updated: number; failed: number } | null;

/** Applies `change` to every task naming the proposal that is not rejected; a task `change` leaves as it is (null) is not written. */
async function changeTasksNaming(root: string, id: string, change: (task: Task) => Task | null, deps: ProposalsDeps): Promise<TaskChanges> {
  const listed = await listTasks(root, deps.tasks);
  if (!listed.ok) return null;
  const counts = { updated: 0, failed: 0 };
  for (const task of listed.tasks) {
    if (task.proposed_project !== id || task.status === "rejected") continue;
    const changed = change(task);
    if (changed === null) continue;
    const written = await writeTask(root, { ...changed, updated: deps.now().toISOString() }, deps.tasks);
    counts[written.ok ? "updated" : "failed"]++;
  }
  return counts;
}

/** The open proposal with this id, or the refusal to send. */
async function openProposal(root: string, id: string, deps: ProposalsDeps) {
  const read = await readProposals(root, deps.fs);
  if (!read.ok) return { ok: false as const, refusal: refuse("proposals-unreadable") };
  const found = read.proposals.find((p) => p.id === id);
  if (found === undefined || found.status !== "open") return { ok: false as const, refusal: refuse("proposal-not-open") };
  return { ok: true as const, proposals: read.proposals, proposal: found };
}

/** Writes the proposals with this one's status changed; the error's system code when it cannot. */
async function setStatus(root: string, proposals: readonly ProjectProposal[], id: string, status: ProjectProposal["status"], deps: ProposalsDeps) {
  try {
    await writeProposals(root, deps.fs, deps.now, proposals.map((p) => (p.id === id ? { ...p, status } : p)));
    return null;
  } catch (error) {
    return { ok: false as const, reason: "unwritable" as const, code: errorCode(error) };
  }
}

/**
 * PRJ-7: accepts an open proposal. The project is created first (with his edited title, or the
 * proposal's), then the proposal is marked accepted, then each task naming it with no project gets the
 * project. A refusal before the project is created writes nothing. Call it under both write locks.
 */
export async function acceptProposal(root: string, id: string, title: string | undefined, deps: ProposalsDeps = nodeProposalsDeps): Promise<ProposalsAcceptOutput> {
  const open = await openProposal(root, id, deps);
  if (!open.ok) return open.refusal;
  const wanted = title ?? open.proposal.title;
  if (cleanProjectTitle(wanted) === null) return { ok: false, reason: "title-invalid", message: PROJECT_ACTION_REFUSALS["title-invalid"] };
  const created = await createProject(root, wanted, deps.projects);
  if (!created.ok) return created;
  const project: ProjectFile = created.project;
  const unsaved = await setStatus(root, open.proposals, id, "accepted", deps);
  if (unsaved !== null) return unsaved;
  const tasks = await changeTasksNaming(root, id, (task) => (task.project === null ? { ...task, project: project.slug, proposed_project: null } : null), deps);
  return { ok: true, project, tasks };
}

/** PRJ-7: dismisses an open proposal and clears it from every task naming it. A refusal writes nothing. Call it under the task write lock. */
export async function dismissProposal(root: string, id: string, deps: ProposalsDeps = nodeProposalsDeps): Promise<ProposalsDismissOutput> {
  const open = await openProposal(root, id, deps);
  if (!open.ok) return open.refusal;
  const unsaved = await setStatus(root, open.proposals, id, "dismissed", deps);
  if (unsaved !== null) return unsaved;
  const tasks = await changeTasksNaming(root, id, (task) => ({ ...task, proposed_project: null }), deps);
  return { ok: true, tasks };
}

/** The Zaki folder for a proposals call, by the task store's check; never a message or a path. */
async function proposalsRoot(handlerDeps: ReadNoteHandlerDeps): Promise<{ ok: true; root: string } | { ok: false; reason: "settings-invalid" }> {
  const root = await taskRoot(handlerDeps);
  return root.ok ? root : { ok: false, reason: "settings-invalid" };
}

// Each handler parses its input here whatever the caller's type says: the schema refuses an id of the
// wrong shape before any file is read.

export function createListProposalsHandler(handlerDeps: ReadNoteHandlerDeps, deps: ProposalsDeps = nodeProposalsDeps) {
  return async (input: unknown): Promise<ProposalsListOutput> => {
    proposalsListRpc.input.parse(input);
    const root = await proposalsRoot(handlerDeps);
    if (!root.ok) return root;
    const read = await readProposals(root.root, deps.fs);
    return read.ok ? { ok: true, proposals: read.proposals } : refuse("proposals-unreadable");
  };
}

export function createAcceptProposalHandler(handlerDeps: ReadNoteHandlerDeps, deps: ProposalsDeps = nodeProposalsDeps) {
  return async (input: unknown): Promise<ProposalsAcceptOutput> => {
    const { id, title } = proposalsAcceptRpc.input.parse(input);
    return withTaskWriteLock(() =>
      withProjectWriteLock(async () => {
        const root = await proposalsRoot(handlerDeps);
        if (!root.ok) return root;
        return acceptProposal(root.root, id, title, deps);
      }),
    );
  };
}

export function createDismissProposalHandler(handlerDeps: ReadNoteHandlerDeps, deps: ProposalsDeps = nodeProposalsDeps) {
  return async (input: unknown): Promise<ProposalsDismissOutput> => {
    const { id } = proposalsDismissRpc.input.parse(input);
    return withTaskWriteLock(async () => {
      const root = await proposalsRoot(handlerDeps);
      if (!root.ok) return root;
      return dismissProposal(root.root, id, deps);
    });
  };
}
