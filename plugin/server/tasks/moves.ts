// Moving, editing and rejecting a task (BT-3/T-0089: TSK-6, TSK-7, US-TSK-4). Every change reads the
// task file first and decides from the status IN THE FILE, never from anything the client sends; a
// refused change writes nothing. A rejection for not mine, not actionable or other appends its rule line
// first and only then writes the task (a failure between the two leaves the line and a task still in
// Triage, so he can retry; the other order could leave a rejected task with no rule and no retry).
// Every change runs under the process-wide task write lock.
import { type RejectReason, type Task, type TaskId, type TaskStatus } from "../../shared/tasks";
import {
  NO_RULE_SENTENCE,
  RULE_REASONS,
  RULE_SAVED_PREFIX,
  TASK_ACTION_REFUSALS,
  TASK_UNDO_REFUSALS,
  type TaskActionRefusalReason,
  type TasksMoveOutput,
  type TasksNextStepOutput,
  type TasksRejectOutput,
  type TasksUndoOutput,
  type TaskWriteRefusal,
  tasksMoveRpc,
  tasksNextStepRpc,
  tasksRejectRpc,
  tasksUndoRpc,
  UNDO_SENTENCES,
  type UndoAction,
} from "../../shared/tasks-rpc";
import type { VerdictWriter } from "../episodes/verdict";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { withTaskWriteLock } from "./lock";
import { appendRuleLine, formatRuleLine, nodeRulesFileDeps, removeRuleLine, type RuleReason, type RulesFileDeps } from "./rules";
import { nodeTaskStoreDeps, readTask, type TaskStoreDeps, taskRoot, writeTask } from "./store";

/** TSK-6: the only moves tasks.move makes, as (status in the file, target). Start and Reject have their own calls. */
export const ALLOWED_MOVES: readonly (readonly [TaskStatus, TaskStatus])[] = [
  ["triage", "todo"],
  ["todo", "done"],
  ["in_progress", "done"],
  // T-0091 (Human, 2026-12-04): back to To do from In progress, offered when the task's session has ended.
  ["in_progress", "todo"],
  ["done", "todo"],
  ["rejected", "triage"],
];

/**
 * UI-7: the one status each undo starts from; all go back to Triage. To do back to Triage exists only here. Later with
 * a day (TSK-18, BT-6d/T-0310) is undone only from a suggestion that holds come_back, and moves nothing.
 */
const UNDO_FROM: Record<UndoAction, TaskStatus> = { keep: "todo", not_for_me: "rejected", later: "triage" };

/** TSK-18 (BT-6d/T-0310): the task without its come-back day; any move, Start, Not for me and every undo write this. */
export function withoutComeBack(task: Task): Task {
  const { come_back: _comeBack, ...rest } = task;
  return rest;
}

/** TSK-6: the statuses in which the next step can be edited. */
const NEXT_STEP_EDITABLE: readonly TaskStatus[] = ["triage", "todo"];

export interface TaskActionDeps {
  now: () => Date;
  store: TaskStoreDeps;
  rules: RulesFileDeps;
  /**
   * UI-7: the rule line this process wrote for each task it rejected, without its "- " prefix. Set when
   * a rejection writes a line, cleared when a task leaves rejected; the only source of the line an undo
   * removes. Kept in memory only, so a reload forgets it and an undo then leaves the line.
   */
  written: Map<TaskId, string>;
}
export const nodeTaskActionDeps: TaskActionDeps = { now: () => new Date(), store: nodeTaskStoreDeps, rules: nodeRulesFileDeps, written: new Map() };

const refuse = <R extends TaskActionRefusalReason>(reason: R) => ({ ok: false as const, reason, message: TASK_ACTION_REFUSALS[reason] });

const isRuleReason = (reason: RejectReason): reason is RuleReason => (RULE_REASONS as readonly string[]).includes(reason);

/** Told once a change of a task was written: the task as read before the change, and as written. */
export type TaskChanged = (before: Task, after: Task) => void;

/** Tells `changed`, if any; whatever it does, the change already written stands. */
export function tell(changed: TaskChanged | undefined, before: Task, after: Task): void {
  try {
    changed?.(before, after);
  } catch {
    // The task write succeeded; nothing told afterwards undoes it.
  }
}

/** Writes the changed task and answers with it, or with the store's refusal. */
async function save(root: string, task: Task, deps: TaskActionDeps): Promise<{ ok: true; task: Task } | TaskWriteRefusal> {
  const written = await writeTask(root, task, deps.store);
  return written.ok ? { ok: true, task } : written;
}

/** TSK-6: moves a task to `target` when (status in the file, target) is an allowed move. */
export async function moveTask(root: string, id: TaskId, target: TaskStatus, deps: TaskActionDeps = nodeTaskActionDeps, changed?: TaskChanged): Promise<TasksMoveOutput> {
  const read = await readTask(root, id, deps.store);
  if (!read.ok) return read;
  const from = read.task.status;
  if (!ALLOWED_MOVES.some(([f, t]) => f === from && t === target)) return refuse("move-not-allowed");
  const moved: Task = { ...withoutComeBack(read.task), status: target, updated: deps.now().toISOString() };
  // A task back in Triage carries no stale reason; a rule line already written stays in his file.
  if (from === "rejected") Object.assign(moved, { rejectReason: null, rejectNote: null });
  // UI-7: once the task has left rejected, no undo may remove that rejection's line.
  if (from === "rejected") deps.written.delete(id);
  // T-0091: a task back in To do from In progress drops its session, so the next Start makes a fresh one.
  if (from === "in_progress" && target === "todo") moved.session = null;
  // TRU-4 (BT-5i/T-0262, the Human's ruling of 2026-12-15): when he pressed Keep, so a prepare run is only for a task
  // kept on or after its kind of work's level was set. Any other move into To do leaves kept as it was (rt1 N1).
  if (from === "triage" && target === "todo") moved.kept = moved.updated;
  const saved = await save(root, moved, deps);
  if (saved.ok) tell(changed, read.task, moved);
  return saved;
}

/** The next step as stored: line breaks as \n, trimmed; null when empty or a line would open a heading. */
function cleanNextStep(text: string): string | null {
  const clean = text.replace(/\r\n?/g, "\n").trim();
  if (clean === "" || /(^|\n)#/.test(clean)) return null;
  return clean;
}

/** TSK-6: edits the next step of a task in Triage or To do. */
export async function editNextStep(root: string, id: TaskId, text: string, deps: TaskActionDeps = nodeTaskActionDeps): Promise<TasksNextStepOutput> {
  const read = await readTask(root, id, deps.store);
  if (!read.ok) return read;
  if (!NEXT_STEP_EDITABLE.includes(read.task.status)) return refuse("next-step-not-editable");
  const nextStep = cleanNextStep(text);
  if (nextStep === null) return refuse("next-step-invalid");
  return save(root, { ...read.task, nextStep, updated: deps.now().toISOString() }, deps);
}

/** TSK-7: rejects a task in Triage; for not mine, not actionable and other, first appends its rule line. */
export async function rejectTask(
  root: string,
  id: TaskId,
  reason: RejectReason,
  note: string | undefined,
  deps: TaskActionDeps = nodeTaskActionDeps,
  changed?: TaskChanged,
): Promise<TasksRejectOutput> {
  const read = await readTask(root, id, deps.store);
  if (!read.ok) return read;
  if (read.task.status !== "triage") return refuse("reject-not-allowed");
  const now = deps.now();
  const trimmed = note?.trim() ?? "";
  const rejectNote = trimmed === "" ? null : trimmed;
  let rule: string | null = null;
  if (isRuleReason(reason)) {
    rule = formatRuleLine(read.task, reason, rejectNote, now);
    const appended = await appendRuleLine(root, rule, deps.rules);
    if (!appended.ok) return appended.reason === "rules-file-unusable" ? refuse("rules-file-unusable") : appended;
  }
  const rejected: Task = { ...withoutComeBack(read.task), status: "rejected", updated: now.toISOString(), rejectReason: reason, rejectNote };
  const saved = await save(root, rejected, deps);
  if (!saved.ok) return saved;
  // UI-7: the record an undo removes by.
  if (rule !== null) deps.written.set(id, rule);
  tell(changed, read.task, rejected);
  return { ok: true, task: rejected, rule, sentence: rule === null ? NO_RULE_SENTENCE : RULE_SAVED_PREFIX + rule };
}

/**
 * EPI-3 (BT-5f/T-0194): `verdict`, when given, writes each change of a task whose file names a chat into that
 * chat's episode. Absent, nothing is written (every caller but the server entry).
 */
type HandlerDeps = ReadNoteHandlerDeps & { actions?: TaskActionDeps; verdict?: VerdictWriter };

/**
 * The `changed` a handler passes: a task whose file named a chat before the change has the change queued for that
 * chat's episode, under the task lock so lines keep the order of the moves, and never awaited: the move's answer
 * does not wait for the episode queue, and nothing it does reaches the answer.
 */
export function verdictFor(verdict: VerdictWriter | undefined, root: string): TaskChanged | undefined {
  if (verdict === undefined) return undefined;
  return (before, after) => {
    if (before.session === null) return;
    verdict(root, before, after.status, after.updated).catch(() => undefined);
  };
}

// Each handler parses its input here whatever the caller's type says (the schema is the clearance
// boundary), then reads the settings and the task under the lock, so the file it decides from is the
// file it writes.
export function createMoveTaskHandler(deps: HandlerDeps) {
  return async (input: unknown): Promise<TasksMoveOutput> => {
    const { id, target } = tasksMoveRpc.input.parse(input);
    return withTaskWriteLock(async () => {
      const root = await taskRoot(deps);
      if (!root.ok) return root;
      return moveTask(root.root, id, target, deps.actions, verdictFor(deps.verdict, root.root));
    });
  };
}

export function createNextStepHandler(deps: HandlerDeps) {
  return async (input: unknown): Promise<TasksNextStepOutput> => {
    const { id, text } = tasksNextStepRpc.input.parse(input);
    return withTaskWriteLock(async () => {
      const root = await taskRoot(deps);
      if (!root.ok) return root;
      return editNextStep(root.root, id, text, deps.actions);
    });
  };
}

export function createRejectTaskHandler(deps: HandlerDeps) {
  return async (input: unknown): Promise<TasksRejectOutput> => {
    const { id, reason, note } = tasksRejectRpc.input.parse(input);
    return withTaskWriteLock(async () => {
      const root = await taskRoot(deps);
      if (!root.ok) return root;
      return rejectTask(root.root, id, reason, note, deps.actions, verdictFor(deps.verdict, root.root));
    });
  };
}

/**
 * UI-7: undoes Keep (To do back to Triage) or Not for me (rejected back to Triage, then the rule line
 * that rejection wrote removed when it is in the file exactly once). The task is written first: a
 * failed task write removes nothing and keeps the record, so a retry does the whole undo; a failed
 * removal after it answers that the rule was not removed, which is true.
 */
export async function undoTask(root: string, id: TaskId, action: UndoAction, deps: TaskActionDeps = nodeTaskActionDeps, changed?: TaskChanged): Promise<TasksUndoOutput> {
  const read = await readTask(root, id, deps.store);
  if (!read.ok) return read;
  const from = read.task.status;
  if (from !== UNDO_FROM[action]) return { ok: false, reason: "undo-not-allowed", message: TASK_UNDO_REFUSALS["undo-not-allowed"] };
  if (action === "later") return undoLater(root, read.task, deps);
  // TRU-4 (BT-5i/T-0262): a task back in Triage is not kept; a later Keep writes kept afresh.
  const { kept: _kept, ...rest } = withoutComeBack(read.task);
  const back: Task = { ...rest, status: "triage", updated: deps.now().toISOString() };
  // As a rejected task moved back to Triage: no stale reason.
  if (from === "rejected") Object.assign(back, { rejectReason: null, rejectNote: null });
  const saved = await save(root, back, deps);
  if (!saved.ok) return saved;
  tell(changed, read.task, back);
  const reason = read.task.rejectReason;
  if (from !== "rejected" || reason === null || !isRuleReason(reason)) return { ok: true, task: back, rule: "none", sentence: UNDO_SENTENCES.none };
  const line = deps.written.get(id);
  deps.written.delete(id);
  const removed = line !== undefined && (await removeRuleLine(root, line, deps.rules));
  return removed ? { ok: true, task: back, rule: "removed", sentence: UNDO_SENTENCES.removed } : { ok: true, task: back, rule: "stays", sentence: UNDO_SENTENCES.stays };
}

/**
 * TSK-18: undo of Later with a day removes come_back from a suggestion that holds it; the status, and kept, stay, and
 * no verdict is told, because nothing moved.
 */
async function undoLater(root: string, task: Task, deps: TaskActionDeps): Promise<TasksUndoOutput> {
  if (task.come_back === undefined) return { ok: false, reason: "undo-not-allowed", message: TASK_UNDO_REFUSALS["undo-not-allowed"] };
  const back: Task = { ...withoutComeBack(task), updated: deps.now().toISOString() };
  const saved = await save(root, back, deps);
  return saved.ok ? { ok: true, task: back, rule: "none", sentence: UNDO_SENTENCES.none } : saved;
}

export function createUndoTaskHandler(deps: HandlerDeps) {
  return async (input: unknown): Promise<TasksUndoOutput> => {
    const { id, action } = tasksUndoRpc.input.parse(input);
    return withTaskWriteLock(async () => {
      const root = await taskRoot(deps);
      if (!root.ok) return root;
      return undoTask(root.root, id, action, deps.actions, verdictFor(deps.verdict, root.root));
    });
  };
}
