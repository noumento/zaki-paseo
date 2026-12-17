// The edit measure (BT-5h/T-0223: LRN-9 (2)), worked out in code, never in a session: how much of a chat's Last reply
// survives word for word into the message he sent, as a share from 0 to 1. Ruled at the plan gate (2026-12-13):
//
// - Only what he wrote himself counts: his note is cut to `ownText`, so text he only quoted never counts as his.
// - Words are runs of letters and digits after Unicode NFC and lower-casing: case, spacing, line ends, punctuation and
//   formatting marks are ignored.
// - The share is the reply's words that sit in a run of EDIT_MEASURE_RUN_WORDS consecutive reply words found, in the
//   same order, in his text; a reply shorter than that needs a run of its whole length.
// - A reply with no words has no measure (null), never 0.
//
// Every window of his words goes into one Set, then one window slides over the reply. A word covered by a longer
// surviving run is covered by one of that run's windows, so the windows give exactly the runs.
import { ownText } from "./head-start";

/** The shortest run of consecutive reply words that counts as surviving into what he sent. */
export const EDIT_MEASURE_RUN_WORDS = 5;

const WORD = /[\p{L}\p{M}\p{N}]+/gu;
/** Formatting marks that sit inside a word without splitting it: zero-width spaces and joiners, word joiner, BOM, soft hyphen. */
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;

/** The words of a text as the measure compares them. */
const wordsOf = (text: string): string[] => text.replace(INVISIBLE, "").normalize("NFC").toLowerCase().match(WORD) ?? [];

/** Every run of `size` consecutive words, joined by a space (which no word holds). */
function windows(words: readonly string[], size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i + size <= words.length; i += 1) out.push(words.slice(i, i + size).join(" "));
  return out;
}

/** LRN-9 (2): the share of `lastReply`'s words that survive into his own text of `sentBody` (the note after its frontmatter). */
export function editMeasure(lastReply: string | null, sentBody: string): number | null {
  const reply = wordsOf(lastReply ?? "");
  if (reply.length === 0) return null;
  const size = Math.min(EDIT_MEASURE_RUN_WORDS, reply.length);
  const his = new Set(windows(wordsOf(ownText(sentBody)), size));
  const covered = new Array<boolean>(reply.length).fill(false);
  windows(reply, size).forEach((window, i) => {
    if (his.has(window)) covered.fill(true, i, i + size);
  });
  return covered.filter(Boolean).length / reply.length;
}
