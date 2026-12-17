import { describe, expect, it } from "vitest";
import { EDIT_MEASURE_RUN_WORDS, editMeasure } from "./edit-measure";

// LRN-9 (2): the hand-scored examples the Human accepted at the plan gate (2026-12-13), each scored by counting words
// by hand. Tolerance: +/- 0.02.
const TOLERANCE = 0.02;

/** 20 words: hi sam thanks for sending the contract over i will read it tonight and call you first thing friday morning. */
const DRAFT = "Hi Sam, thanks for sending the contract over. I will read it tonight and call you first thing Friday morning.";

interface Row {
  name: string;
  reply: string | null;
  sent: string;
  score: number | null;
}

const TABLE: Row[] = [
  // 20 of 20.
  { name: "1 sent unchanged", reply: DRAFT, sent: `${DRAFT}\n\nBest,\nAlex`, score: 1 },
  // Word 10 "will" becomes "shall" and a comma becomes a full stop: 19 of 20.
  {
    name: "2 lightly edited",
    reply: DRAFT,
    sent: "Hi Sam. Thanks for sending the contract over. I shall read it tonight and call you first thing Friday morning.",
    score: 0.95,
  },
  // Only "read it tonight and call you" (6 words) survives: 6 of 20.
  { name: "3 heavily rewritten", reply: DRAFT, sent: "Sam, got it. I'll read it tonight and call you once my lawyer has looked.", score: 0.3 },
  { name: "4 unrelated", reply: DRAFT, sent: "Can we move the board meeting to next week? The numbers are not ready yet.", score: 0 },
  // Every draft word is there, never 5 in a row.
  {
    name: "5 same words reordered",
    reply: DRAFT,
    sent: "morning Friday thing first you call and tonight it read will I over contract the sending for thanks Sam Hi",
    score: 0,
  },
  { name: "6 his note quoting the reply", reply: DRAFT, sent: `Fine by me, go ahead.\n\nOn Mon, 7 Dec 2026, Sam wrote:\n${DRAFT}`, score: 0 },
  { name: "7 empty reply", reply: "", sent: DRAFT, score: null },
  { name: "8 empty note", reply: DRAFT, sent: "", score: 0 },
  // 13 of 13: other capitals, line breaks for spaces, accents in the decomposed Unicode form, other punctuation.
  {
    name: "9 accents case and spacing",
    reply: "Merci pour le café, à demain. Je vous envoie le résumé ce soir.",
    sent: "MERCI POUR LE\nCAFÉ  à demain! je vous\r\nenvoie le résumé ce soir".normalize("NFD"),
    score: 1,
  },
  // 7 framing words + the 20-word draft + 6 framing words; he sends the draft: 20 of 33.
  { name: "10 draft wrapped in Claude's framing", reply: `Here is a draft you could send:\n\n${DRAFT}\n\nWant me to make it shorter?`, sent: DRAFT, score: 20 / 33 },
  // 4 words, under the run length: the whole reply must survive as one run.
  { name: "11 short reply sent as is", reply: "Yes, see you Friday", sent: "Yes, see you Friday.\n\nAlex", score: 1 },
];

describe("editMeasure hand-scored examples (LRN-9 (2))", () => {
  it("editMeasure table holds every accepted example when collected", () => {
    expect(TABLE.map((row) => row.name.split(" ")[0])).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"]);
  });

  for (const row of TABLE) {
    it(`editMeasure scores example ${row.name} as hand-scored`, () => {
      const score = editMeasure(row.reply, row.sent);
      if (row.score === null) {
        expect(score).toBeNull();
      } else {
        expect(score).not.toBeNull();
        expect(Math.abs((score as number) - row.score)).toBeLessThanOrEqual(TOLERANCE);
      }
    });
  }
});

describe("editMeasure rules (LRN-9 (2))", () => {
  it("editMeasure gives null when the reply is null, blank or punctuation only", () => {
    expect([editMeasure(null, DRAFT), editMeasure("  \n\t", DRAFT), editMeasure("... !! -- **", DRAFT)]).toEqual([null, null, null]);
  });

  it("editMeasure scores a reply copied only inside the quoted lines of his note as 0 when no header marks the quote", () => {
    const quoted = DRAFT.split(". ").map((line) => `> ${line}`).join("\n");
    expect(editMeasure(DRAFT, `Fine by me.\n${quoted}`)).toBe(0);
  });

  it("editMeasure scores the same reply in his own lines as 1 when nothing is quoted", () => {
    const own = DRAFT.split(". ").join("\n");
    expect(editMeasure(DRAFT, `Fine by me.\n${own}`)).toBe(1);
  });

  it("editMeasure scores 0 when only 4 of a 5-word reply survive in a row", () => {
    expect(EDIT_MEASURE_RUN_WORDS).toBe(5);
    expect(editMeasure("Please send the signed copy", "please send the signed version today")).toBe(0);
  });

  it("editMeasure scores 1 when all 5 words of a 5-word reply survive in a row", () => {
    expect(editMeasure("Please send the signed copy", "Hi, please send the signed copy today")).toBe(1);
  });

  it("editMeasure scores 0 when a short reply survives only in part", () => {
    expect(editMeasure("Yes, see you Friday", "Yes, see you Monday")).toBe(0);
  });

  it("editMeasure counts a run of exactly 5 words inside a longer reply", () => {
    // Only "read it tonight and call" (5 of 20) survives: the next word is "you" in the reply and "later" in his note.
    expect(editMeasure(DRAFT, "Sam, got it. I'll read it tonight and call later once my lawyer has looked.")).toBe(0.25);
  });

  it("editMeasure counts digits as words when a number changes", () => {
    expect(editMeasure("Please pay 500 pounds today", "Please pay 900 pounds today")).toBe(0);
  });

  it("editMeasure keeps word boundaries inside a run when the spaces move", () => {
    expect(editMeasure("ab c d e f", "a bc d e f")).toBe(0);
  });

  it("editMeasure ignores zero-width spaces and soft hyphens inside words", () => {
    const reply = DRAFT.replace("Friday", "Fri\u200Bday");
    const sent = DRAFT.replace("contract", "con\u00ADtract").replace("tonight", "to\u200Cnight").replace("thing", "th\u2060ing\uFEFF").replace("Sam", "S\u200Dam");
    expect(editMeasure(reply, sent)).toBe(1);
  });
});

/** Deterministic words: `w0 w1 ...` up to a character count, so no run repeats by chance. */
function words(prefix: string, chars: number): string {
  const out: string[] = [];
  let length = 0;
  for (let i = 0; length < chars; i += 1) {
    const word = `${prefix}${i}`;
    out.push(word);
    length += word.length + 1;
  }
  return out.join(" ");
}

// The bound at the size caps (BT-5g/T-0205). It does not tell a linear scan from a pairwise one at these sizes:
// a pairwise scan measured about 200 ms against the 1 MB note (2026-12-13).
describe("editMeasure time bound at the reply and note caps", () => {
  const reply = words("r", 4000);

  it("editMeasure finishes a 4,000-character reply against a 20 KB note within 200 ms", () => {
    const note = `${words("n", 10_000)} ${reply.slice(0, 2000)} ${words("m", 8_000)}`;
    const start = performance.now();
    const score = editMeasure(reply, note);
    const elapsed = performance.now() - start;
    expect(score).toBeGreaterThan(0.3);
    expect(elapsed).toBeLessThan(200);
  });

  it("editMeasure finishes a 4,000-character reply against a 1 MB note within 1,000 ms", () => {
    const note = `${words("n", 1_000_000 - 2_100)} ${reply.slice(0, 2000)}`;
    const start = performance.now();
    const score = editMeasure(reply, note);
    const elapsed = performance.now() - start;
    expect(score).toBeGreaterThan(0.3);
    expect(elapsed).toBeLessThan(1000);
  });
});
