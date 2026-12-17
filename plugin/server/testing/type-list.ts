// Test-only (BT-5/T-0118, moved unchanged from T-0112's onb4-types.test.ts): finds a sentence that names
// a list of the default page types (ONB-4). Shared by every test that checks a text for such a list.

// The six default type ids, singular and plural, as whole words in any letter case.
const TYPE_WORDS: readonly (readonly [string, RegExp])[] = [
  ["person", /\b(person|persons|people)\b/i],
  ["company", /\b(company|companies)\b/i],
  ["project", /\bprojects?\b/i],
  ["meeting", /\bmeetings?\b/i],
  ["topic", /\btopics?\b/i],
  ["decision", /\bdecisions?\b/i],
];

/** Sentences of a text that name 3 or more different default types: a list of the types. */
export function typeListSentences(text: string): string[] {
  const sentences = text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, " "))
    .flatMap((paragraph) => paragraph.split(/[.;:!?](?=\s|$)/));
  return sentences.filter((sentence) => TYPE_WORDS.filter(([, word]) => word.test(sentence)).length >= 3);
}
