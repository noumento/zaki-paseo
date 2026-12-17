// BT-5d/T-0168 (UI-18, UI-19, UI-20, UI-2, GTH-10, SRC-8): a failed read, update, look or start in fixed plain
// words with what to do next. The server's reason is for the log and the run record; the screen classifies it by
// its fixed text or stable opening words and shows only the sentences below, never the reason itself. A leaf
// module: it imports no client module, so every labels module can use it without an import loop.
import { ASKS_UNREADABLE, CONNECTORS_UNREADABLE } from "../shared/connectors";
import { CANNOT_LIST_REASON } from "../shared/gather-status";

/** The start of the reason a run records when its Claude session could not be started (a look records it bare). */
export const START_FAILED_PREFIX = "the session could not be started";
/** What the page says in place of that reason. */
export const START_FAILED_LINE = "Zaki could not start Claude just now. Try again.";
/** A press whose call could not reach the plugin, in place of Paseo's error text. */
export const UNREACHABLE_LINE = "Zaki could not be reached just now. Try again.";
/** A link that could not be opened, in place of the error's own text. */
export const LINK_FAILED_LINE = "Zaki could not open the link just now. Try again.";

/** What any call that could not reach the plugin shows: the one fixed sentence, never the error's own text (T-0176). */
export function unreachableLine(_error: unknown): string {
  return UNREACHABLE_LINE;
}

type Ended = "failed" | "timed_out";

/** The reason is this fixed text, alone or with the "; …" parts the run store adds after it. */
const is = (reason: string, fixed: string) => reason === fixed || reason.startsWith(fixed + ";");

const startFailed = (reason: string) => reason === START_FAILED_PREFIX || reason.startsWith(START_FAILED_PREFIX + ":");

/** The session loop's two permission endings, which Paseo caused, not Claude (rt1 S1). */
const paseoSide = (reason: string) =>
  reason.startsWith("the session asked for permission but Paseo") || reason.startsWith("Paseo reported a permission request");

/** Zaki's own check of a file failed; nothing Claude asked for was refused (rt1 S1). Said in the general sentence. */
const checkFailed = (reason: string) => reason.includes("a file Zaki could not check (");

/** A permission judge refused what Claude asked for and stopped the run (gather and update judges). */
const judged = (reason: string) =>
  !paseoSide(reason) &&
  !checkFailed(reason) &&
  (reason.startsWith("the session asked") ||
    reason.startsWith("the session made") ||
    reason.startsWith("the compile was given") ||
    reason.startsWith("The session kept reaching for tools"));

/** The session loop's endings that carry Paseo's or the session's own words, and its two permission endings. */
const loopEnded = (reason: string) =>
  paseoSide(reason) ||
  reason.startsWith("the session ended with an error") ||
  reason.startsWith("lost contact with the session") ||
  reason.startsWith("the session ended in an unknown state");

const INTERRUPTED = "interrupted";

/** A tool's failed read, for its card. */
export function readFailureLine(name: string, status: Ended, reason: string | null): string {
  const why = reason ?? "";
  if (is(why, CANNOT_LIST_REASON)) {
    return "Zaki can't read " + name + " on its schedule, because its tools have no way to list what changed. Try again still reads it once.";
  }
  if (startFailed(why)) return START_FAILED_LINE;
  if (status === "timed_out") return "The last read of " + name + " took too long, so Zaki stopped it. Try again.";
  if (why.startsWith(name + " is missing or signed out in your Claude account.")) {
    return name + " is missing or signed out in your Claude account. Connect it at claude.ai, then try again.";
  }
  if (why.startsWith("the gather reported an error")) return "Claude said something went wrong while reading " + name + ". Try again.";
  if (judged(why)) return "Claude tried something Zaki does not allow while reading " + name + ", so Zaki stopped. Try again; if it keeps happening, switch it off.";
  if (is(why, INTERRUPTED)) return "The last read of " + name + " was cut off when Paseo stopped. Try again.";
  if (loopEnded(why)) return "Claude stopped partway through reading " + name + ". Try again.";
  return "Something went wrong with the last read of " + name + ". Try again.";
}

/** The last brain update's failure; `when` is "" or " 4 h ago". */
export function updateFailureLine(status: Ended, reason: string | null, when: string): string {
  const why = reason ?? "";
  if (startFailed(why)) return START_FAILED_LINE;
  if (status === "timed_out") return "The last update took too long, so Zaki stopped it" + when + ". Try again.";
  if (judged(why)) return "Claude tried something Zaki does not allow while updating your brain" + when + ", so Zaki stopped. Try again.";
  if (is(why, INTERRUPTED)) return "The last update was cut off when Paseo stopped" + when + ". Try again.";
  if (loopEnded(why)) return "Claude stopped partway through updating your brain" + when + ". Try again.";
  if (why.startsWith("invalid pages:")) return "The last update failed" + when + ": Zaki found a problem with the pages Claude wrote. Try again.";
  return "Something went wrong with the last update" + when + ". Try again.";
}

/** The last look for new tools' failure. */
export function lookFailureLine(status: Ended, reason: string | null): string {
  if (startFailed(reason ?? "")) return START_FAILED_LINE;
  if (status === "timed_out") return "The last look for new tools took too long. Press Look for new tools to try again.";
  return "The last look for new tools failed. Press Look for new tools to try again.";
}

const DID_NOT_START = ["The gather did not start: ", "The compile did not start: ", "Finding connectors did not start: "];
/**
 * The one "did not start" refusal that is a fixed sentence written for him. The server's constant
 * (PROPOSALS_NOT_READABLE in server/compile/run.ts) cannot be imported by the client; a test pins the two equal.
 */
export const PROPOSALS_REFUSAL =
  "The compile did not start: the suggestions file state/project-proposals.json in the Zaki folder is not a plain file, so the compile session could not read it.";

/**
 * A refused start. The server's fixed refusals are sentences for him (UI-18) and are kept; a "did not start" refusal
 * carries Paseo's or the file system's words after its opening, so it is said in fixed words.
 */
export function startRefusalLine(message: string): string {
  const opening = DID_NOT_START.find((prefix) => message.startsWith(prefix));
  if (opening === undefined || message === PROPOSALS_REFUSAL) return message;
  if (startFailed(message.slice(opening.length))) return START_FAILED_LINE;
  return "Zaki could not start that just now. Try again.";
}

/** An unreadable switches or asks file, only in its fixed sentence (F1). */
export function unreadableFileLine(message: string): string {
  if (message === CONNECTORS_UNREADABLE || message === ASKS_UNREADABLE) return message;
  return "Zaki cannot read one of its own files. Open How Zaki keeps up to see what to do.";
}
