// BT-6d/T-0315 (UI-35): when the preview offers Ask Zaki to draft a chase-up, and what it sends. Whether a task is back
// for no reply yet is comeBackOf's answer (TSK-19) through shownComeBack, on the list's day, never worked out here. The
// server decides again from the file (tasks.start refuses otherwise); this only chooses when to show the button.
import type { Task } from "../shared/tasks";
import { shownComeBack } from "./come-back-list";

/** UI-35: a suggestion or a to-do task that is back on `day` with no reply yet. */
export function showsChaseUp(task: Task, day: string): boolean {
  const comeBack = shownComeBack(task, day);
  return comeBack !== null && comeBack.state === "back" && comeBack.reason === "no_reply";
}

/** UI-35: tasks.start's input for the chase-up: the id and the flag, nothing else. */
export function chaseUpInput(id: string): { id: string; chaseUp: true } {
  return { id, chaseUp: true };
}
