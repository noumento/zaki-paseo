// What the Zaki screen says about compiles (BT-2/T-0057: CMP-9, US-BRN-3 (PRD)): the Update now
// button (BT-5c/T-0146, UI-20) and one status line from the latest compile record. Plain functions, so tests reach them;
// T-0062 builds the brain screen. The copy says only what the record and the server's answers show.
import type { LatestCompileOutput, StartCompileOutput } from "../shared/compile-rpc";
import type { SetupStatus } from "./setup-view";
import { startRefusalLine, updateFailureLine } from "./failure-lines";
import { withoutPaths } from "./status-labels";
import { ago, deviceOffset, type Offset } from "./ui/time";

export interface CompileButton {
  label: string;
  disabled: boolean;
  note: string | null;
}

/** Update now is pressable only when the folder in use is set up and no update is going. */
export function compileButton(running: boolean, pending: boolean, setup: SetupStatus | null): CompileButton {
  if (running || pending) return { label: "Updating...", disabled: true, note: null };
  if (setup === null || setup.state !== "ok") return { label: "Update now", disabled: true, note: null };
  if (!setup.setUp) return { label: "Update now", disabled: true, note: "Set up the Zaki folder first." };
  return { label: "Update now", disabled: false, note: null };
}

/**
 * The last brain update, from its record and the server's running flag (UI-20). Its times are the record's,
 * which the server's schema checked, said as people say them (UI-19); server text has its paths replaced.
 */
export function compileStatusLine(latest: LatestCompileOutput | null, now: Date, offset: Offset = deviceOffset): string {
  if (latest === null) return "Checking when your brain was last updated...";
  if (!latest.ok) return withoutPaths(latest.message);
  const { record, running } = latest;
  if (running && (record === null || record.status !== "running")) return "Your brain update is starting.";
  if (record === null) return "Your brain has not been updated yet.";
  const when = (iso: string | null) => (iso === null ? "" : " " + ago(iso, now, offset));
  const started = ago(record.startedAt, now, offset);
  switch (record.status) {
    case "running":
      return running
        ? "Updating your brain now, started " + started + "."
        : "The last update's record says it is still going, started " + started + ", but nothing is updating your brain.";
    case "succeeded": {
      const n = record.pagesWritten.length;
      return "Your brain was last updated" + when(record.endedAt) + ": " + n + (n === 1 ? " page" : " pages") + " changed.";
    }
    case "failed":
    case "timed_out":
      // T-0168: in fixed plain words, never the server's reason.
      return updateFailureLine(record.status, record.failureReason, when(record.endedAt));
  }
}

/** What an Update now press adds; a new update speaks through the status line. */
export function compileStartLine(result: StartCompileOutput): string | null {
  if (!result.ok) return withoutPaths(startRefusalLine(result.message));
  return result.alreadyRunning ? "Zaki was already updating your brain, so no new update was started." : null;
}
