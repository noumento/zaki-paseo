/**
 * BT-6d/T-0313 (UI-32, UI-33): the one wording of why a task is back (TSK-19), shown on Today's rows and, after
 * T-0312, on the Tasks tab. The watch is text she confirmed from a source author: shown as plain text only.
 * Pure: no React Native.
 */
import type { TodayBack } from "../shared/today-rpc";

/** "Back: Northwind replied.", "Back: a reply came in.", "Back: no reply from Northwind yet." or "Back: you asked to see this again." */
export function backLine(back: { reason: TodayBack["reason"]; watch: string | null }): string {
  switch (back.reason) {
    case "reply":
      return back.watch === null ? "Back: a reply came in." : "Back: " + back.watch + " replied.";
    case "no_reply":
      return "Back: no reply from " + back.watch + " yet.";
    case "reminder":
      return "Back: you asked to see this again.";
  }
}
