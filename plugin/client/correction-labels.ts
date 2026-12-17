// UI-10, UI-2, UI-18 (BT-5c/T-0136): every word and sentence of "That's wrong" on a brain page line. The
// screen shows only these, and the server's answer decides which: the client checks no length and no line
// itself. A refusal of the page read reuses the Brain tab's own sentence.
import type { BrainPageCorrectOutput, StyleLineCorrectOutput, TaskTypePageCorrectOutput } from "../shared/corrections-rpc";
import { brainRefusalLine } from "./brain-labels";
import { styleRefusalLine, typeRefusalLine } from "./how-you-work-labels";

export const CORRECTION_LABELS = {
  thatsWrong: "That's wrong",
  placeholder: "What is right? Write it as it should read.",
  save: "Save",
  cancel: "Cancel",
  saving: "Saving...",
  corrected: "You corrected this; Zaki applies it at its next update",
} as const;

/** The one sentence for the server's answer: the corrected line when it saved, else why nothing was saved. */
export function correctionResultLine(answer: BrainPageCorrectOutput): string {
  if (answer.ok) return CORRECTION_LABELS.corrected;
  switch (answer.reason) {
    case "empty":
      return "Write what is right before you save.";
    case "too-long":
      return "A correction can be at most 1,000 characters, so this one was not saved.";
    case "line-too-long":
      return "This line is too long for Zaki to quote, so add your correction to know-how/corrections.md in your Zaki folder instead.";
    case "line-not-in-page":
      return "This line has changed since the page was opened, so nothing was saved; go back and open the page again.";
    case "corrections-file-unusable":
      return "Zaki found no plain file at know-how/corrections.md in your Zaki folder, so nothing was saved.";
    case "corrections-file-unclear":
      return "Your corrections file must be plain text under 1 MiB that ends under its Corrections heading, so nothing was saved.";
    case "unwritable":
      return "Zaki could not save to your corrections file (" + answer.code + "), so nothing was saved.";
    case "unreadable":
      return brainRefusalLine({ ok: false, reason: "unreadable", code: answer.code });
    default:
      return brainRefusalLine({ ok: false, reason: answer.reason });
  }
}

/** The call never reached the server: nothing was saved. One fixed sentence; the error's own text never reaches the screen (T-0176). */
export function correctionUnreachableLine(_error: unknown): string {
  return "Zaki could not be reached just now, so nothing was saved. Try again.";
}

/**
 * TTY-4 (BT-5g/T-0210): the one sentence for "That's wrong" on a task type line. A save and the refusals it shares
 * with a brain page line use the brain page's own sentences; a page the task type store refused says why and that
 * nothing was saved.
 */
export function taskTypeCorrectionLine(answer: TaskTypePageCorrectOutput): string {
  if (answer.ok) return CORRECTION_LABELS.corrected;
  switch (answer.reason) {
    case "unreadable":
      return "Zaki could not read this kind of work's page (" + answer.code + "), so nothing was saved.";
    case "bad-shape":
    case "outside-zaki-folder":
    case "not-found":
    case "not-a-plain-file":
    case "too-large":
    case "not-a-task-type":
      return typeRefusalLine(answer.reason) + " Nothing was saved.";
    case "unwritable":
      return correctionResultLine({ ok: false, reason: "unwritable", code: answer.code });
    case "settings-invalid":
    case "empty":
    case "too-long":
    case "line-too-long":
    case "line-not-in-page":
    case "corrections-file-unusable":
    case "corrections-file-unclear":
      return correctionResultLine({ ok: false, reason: answer.reason });
  }
}

/**
 * STY-4, UI-10 (BT-5h/T-0245): the one sentence for "That's wrong" on a line of his style file or a people file. A
 * save and the refusals it shares with a brain page line use the brain page's own sentences; a file the style store
 * refused says why and that nothing was saved.
 */
export function styleCorrectionLine(answer: StyleLineCorrectOutput): string {
  if (answer.ok) return CORRECTION_LABELS.corrected;
  switch (answer.reason) {
    case "unreadable":
      return "Zaki could not read this page about how you write (" + answer.code + "), so nothing was saved.";
    case "bad-shape":
    case "outside-zaki-folder":
    case "not-found":
    case "not-a-plain-file":
    case "too-large":
    case "not-a-style-file":
      return styleRefusalLine(answer.reason) + " Nothing was saved.";
    case "index-out-of-date":
      return "Zaki could not save your correction because a file about someone you write to was added or removed outside Zaki. Zaki puts this right the next time it saves what it learned about how you write.";
    case "unwritable":
      return correctionResultLine({ ok: false, reason: "unwritable", code: answer.code });
    case "settings-invalid":
    case "empty":
    case "too-long":
    case "line-too-long":
    case "line-not-in-page":
    case "corrections-file-unusable":
    case "corrections-file-unclear":
      return correctionResultLine({ ok: false, reason: answer.reason });
  }
}
