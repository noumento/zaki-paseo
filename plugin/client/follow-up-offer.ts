// BT-6d/T-0316 (UI-36): after Done on a task Zaki worked on, the preview offers to bring it back next week unless the
// person replies first. Plain functions so tests reach them; every word is in task-labels.ts. The offer is decided
// from the task file alone (orchestrator's ruling under the Human's delegated authority, 2026-12-22): its chat was
// started and its first source names a known author, by T-0312's watchGuess. No model call.
import type { Task } from "../shared/tasks";
import type { TasksMoveOutput } from "../shared/tasks-rpc";
import { addDays } from "./come-back-days";
import { watchGuess } from "./come-back-list";

/** Next week: seven days on, as Not now's Next week. */
const WEEK = 7;

/** What Yes would send: the task, next week's day and who to watch for. */
export interface FollowUpOffer {
  readonly id: string;
  readonly on: string;
  readonly watch: string;
}

/** UI-36: the offer for a task, on her today `day`; none unless its chat was started and its first source names a known author. */
export function followUpOffer(task: Task, day: string): FollowUpOffer | null {
  if (task.started === undefined) return null;
  const watch = watchGuess(task);
  return watch === null ? null : { id: task.id, on: addDays(day, WEEK), watch };
}

/**
 * The offer after tasks.move answered a Done: from the task the server returned; none on a refusal, and none when
 * `selected`, the task chosen when the answer lands, is no longer that task (rt1 S1).
 */
export function afterDone(result: TasksMoveOutput, day: string, selected: string | null): FollowUpOffer | null {
  return result.ok && result.task.id === selected ? followUpOffer(result.task, day) : null;
}

/** The offer shows only on its own task, and only while that task is done. */
export function offerShown(offer: FollowUpOffer | null, task: Task): boolean {
  return offer !== null && offer.id === task.id && task.status === "done";
}

/** Yes: tasks.set-aside's input, exactly the id, the day and the watch. Never a status. */
export function followUpInput(offer: FollowUpOffer): { id: string; on: string; watch: string | null } {
  return { id: offer.id, on: offer.on, watch: offer.watch };
}
