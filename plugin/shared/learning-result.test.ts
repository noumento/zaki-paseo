// DRM-3 (BT-5g/T-0201): the learning run's result file is data a model wrote. The envelope refuses the whole
// file; each entry's schema refuses one entry; every cap is pinned at its value (kept) and one past it (refused),
// counted in code points. Synthetic values only; expected values are typed out here.
import { describe, expect, it } from "vitest";
import {
  addressProposalSchema,
  earlierPracticeSchema,
  skillDraftEntrySchema,
  styleTextSchema,
  episodeUpdateSchema,
  historyEpisodeSchema,
  LEARNING_CAPS,
  pageTextSchema,
  parseCitations,
  parseLearningResult,
  taskTypeProposalSchema,
  trustProposalSchema,
} from "./learning-result";

const RUN_ID = "20261213T030000Z-0000000a";
const OTHER_RUN_ID = "20261213T030000Z-0000000b";
const EP_A = "e-00000000000a";
const EP_B = "e-00000000000b";
const NOTE = "sources/gmail/20261201T090000Z-0000000a/his-reply.md";
const NOTE_2 = "sources/gmail/20261201T090000Z-0000000a/client-ask.md";

const ENVELOPE = {
  status: "finished",
  run_id: RUN_ID,
  episode_updates: [],
  task_type_proposals: [],
  page_texts: [],
  addresses: null,
  history_episodes: [],
};
const fileOf = (value: unknown) => JSON.stringify(value);
const okOf = (text: string) => parseLearningResult(text, RUN_ID).ok;

const UPDATE = {
  episode: EP_A,
  summary: "Sent the quote for the shop fit-out.\nHe trimmed the scope first.",
  task_type: "quote-follow-up",
  outcome: { happened: "The client accepted on Friday.", difference: "He lowered the price by 5%.", notes: [NOTE] },
  closed: true,
};
const PROPOSAL = { name: "Quote follow-up", sentence: "He chases a sent quote after three days.", episodes: [EP_A, EP_B] };
const PAGE = { slug: "quote-follow-up", text: `## Usual steps\nHe re-reads the quote first. [${EP_A}]` };
const ADDRESSES = { addresses: ["sam@example.com", "@sam"], notes: [NOTE] };
const SKILL_DRAFT = { task_type: "quote-follow-up", episodes: [EP_A, EP_B], draft: { name: "zaki-quote-follow-up" } };
const STYLE = { section: "Base voice", person: null, text: `He is brief. [${EP_A}]` };
const MARK = { episode: EP_A, task_type: "quote-follow-up" };
const HISTORY = { note: NOTE, answers: NOTE_2, words: "We can deliver on the 14th.\nThanks, Sam", summary: "He answered a client's question about delivery.", task_type: null };

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => schema.safeParse(value).success;
const chars = (n: number, unit = "a") => unit.repeat(n);
/** A code point outside the Basic Multilingual Plane: two UTF-16 units, one code point. */
const ASTRAL = "\u{1F600}";

describe("parseLearningResult refuses the whole file on any envelope fault (DRM-3)", () => {
  it("parseLearningResult keeps the lists unparsed when the envelope is exact", () => {
    const value = { ...ENVELOPE, episode_updates: [{ junk: 1 }], addresses: { anything: true } };
    expect(parseLearningResult(fileOf(value), RUN_ID)).toEqual({ ok: true, result: value });
  });

  it("parseLearningResult refuses the whole file when it carries an unknown top-level field", () => {
    expect([okOf(fileOf(ENVELOPE)), okOf(fileOf({ ...ENVELOPE, interviews: [] }))]).toEqual([true, false]);
  });

  it("parseLearningResult refuses the whole file when a top-level key is missing", () => {
    const { addresses: _a, ...noAddresses } = ENVELOPE;
    const { history_episodes: _h, ...noHistory } = ENVELOPE;
    expect([okOf(fileOf(noAddresses)), okOf(fileOf(noHistory))]).toEqual([false, false]);
  });

  it("parseLearningResult refuses the whole file when the run id is another run's", () => {
    expect([parseLearningResult(fileOf(ENVELOPE), RUN_ID).ok, parseLearningResult(fileOf(ENVELOPE), OTHER_RUN_ID).ok]).toEqual([true, false]);
  });

  it("parseLearningResult refuses the whole file when it is not JSON or not finished", () => {
    expect([okOf("{not json"), okOf(fileOf({ ...ENVELOPE, status: "failed" })), okOf(fileOf([ENVELOPE]))]).toEqual([false, false, false]);
  });

  it("parseLearningResult refuses the whole file when addresses is neither null nor an object", () => {
    expect([okOf(fileOf({ ...ENVELOPE, addresses: ["sam@example.com"] })), okOf(fileOf({ ...ENVELOPE, addresses: "sam" }))]).toEqual([false, false]);
  });

  it("parseLearningResult refuses the whole file when a list is one past its cap", () => {
    const at = (key: string, n: number) => okOf(fileOf({ ...ENVELOPE, [key]: Array.from({ length: n }, () => ({})) }));
    expect([
      at("episode_updates", LEARNING_CAPS.episodeUpdates),
      at("episode_updates", LEARNING_CAPS.episodeUpdates + 1),
      at("task_type_proposals", LEARNING_CAPS.proposals),
      at("task_type_proposals", LEARNING_CAPS.proposals + 1),
      at("page_texts", LEARNING_CAPS.pages),
      at("page_texts", LEARNING_CAPS.pages + 1),
      at("history_episodes", LEARNING_CAPS.history),
      at("history_episodes", LEARNING_CAPS.history + 1),
    ]).toEqual([true, false, true, false, true, false, true, false]);
  });

  it("parseLearningResult refuses a file longer than the file cap before parsing it", () => {
    const padded = (n: number) => fileOf(ENVELOPE).replace("{", `{${" ".repeat(n)}`);
    const base = fileOf(ENVELOPE).length;
    expect([okOf(padded(LEARNING_CAPS.fileChars - base)), okOf(padded(LEARNING_CAPS.fileChars - base + 1))]).toEqual([true, false]);
  });

  it("the caps are the values the plan ruling of 2026-12-13 set", () => {
    expect(LEARNING_CAPS).toEqual({
      fileChars: 2_000_000,
      episodeUpdates: 25,
      proposals: 10,
      pages: 20,
      history: 200,
      summaryChars: 1500,
      outcomeChars: 1500,
      outcomeNotes: 10,
      nameChars: 60,
      sentenceChars: 300,
      proposalEpisodes: 25,
      slugChars: 60,
      pageChars: 20_000,
      pageLines: 400,
      lineChars: 1000,
      addresses: 20,
      addressChars: 200,
      addressNotes: 10,
      notePathChars: 300,
      skillDrafts: 3,
      styleTexts: 20,
      earlierPractice: 50,
      // BT-5i/T-0256 (INT-1).
      questions: 20,
      questionUpdates: 20,
      // BT-5i/T-0257 (TRU-1).
      trustProposals: 10,
      trustEpisodes: 25,
    });
  });
});

describe("each entry schema admits its fixture and refuses unknown keys (DRM-3)", () => {
  it("every entry schema admits the fixture and refuses it with one extra key", () => {
    const pairs = [
      [episodeUpdateSchema, UPDATE],
      [taskTypeProposalSchema, PROPOSAL],
      [pageTextSchema, PAGE],
      [addressProposalSchema, ADDRESSES],
      [historyEpisodeSchema, HISTORY],
      [skillDraftEntrySchema, SKILL_DRAFT],
      [earlierPracticeSchema, MARK],
      [styleTextSchema, STYLE],
    ] as const;
    expect(pairs.map(([schema, value]) => [ok(schema, value), ok(schema, { ...value, extra: 1 })])).toEqual(pairs.map(() => [true, false]));
  });

  it("an episode update admits a null tag and a null outcome", () => {
    expect(ok(episodeUpdateSchema, { ...UPDATE, task_type: null, outcome: null })).toBe(true);
  });

  it("an episode update refuses an id that is not an episode id", () => {
    expect([ok(episodeUpdateSchema, { ...UPDATE, episode: "e-0000000000AA" }), ok(episodeUpdateSchema, { ...UPDATE, episode: "../x" })]).toEqual([false, false]);
  });
});

describe("every field class is capped in code points (DRM-3)", () => {
  const atAndOver = (schema: { safeParse: (v: unknown) => { success: boolean } }, make: (s: string) => unknown, cap: number) => [
    ok(schema, make(chars(cap, ASTRAL))),
    ok(schema, make(chars(cap + 1, ASTRAL))),
  ];

  it("an episode summary is kept at its cap and refused one past it", () => {
    expect(atAndOver(episodeUpdateSchema, (s) => ({ ...UPDATE, summary: s }), LEARNING_CAPS.summaryChars)).toEqual([true, false]);
  });

  it("an outcome's text is kept at its cap and refused one past it", () => {
    const happened = atAndOver(episodeUpdateSchema, (s) => ({ ...UPDATE, outcome: { ...UPDATE.outcome, happened: s } }), LEARNING_CAPS.outcomeChars);
    const difference = atAndOver(episodeUpdateSchema, (s) => ({ ...UPDATE, outcome: { ...UPDATE.outcome, difference: s } }), LEARNING_CAPS.outcomeChars);
    expect([happened, difference]).toEqual([
      [true, false],
      [true, false],
    ]);
  });

  it("a proposal's name and sentence are kept at their caps and refused one past them", () => {
    expect([
      atAndOver(taskTypeProposalSchema, (s) => ({ ...PROPOSAL, name: s }), LEARNING_CAPS.nameChars),
      atAndOver(taskTypeProposalSchema, (s) => ({ ...PROPOSAL, sentence: s }), LEARNING_CAPS.sentenceChars),
    ]).toEqual([
      [true, false],
      [true, false],
    ]);
  });

  it("a task type slug is kept at its cap and refused one past it, wherever it appears", () => {
    expect([
      atAndOver(episodeUpdateSchema, (s) => ({ ...UPDATE, task_type: s }), LEARNING_CAPS.slugChars),
      atAndOver(pageTextSchema, (s) => ({ ...PAGE, slug: s }), LEARNING_CAPS.slugChars),
      atAndOver(historyEpisodeSchema, (s) => ({ ...HISTORY, task_type: s }), LEARNING_CAPS.slugChars),
    ]).toEqual([
      [true, false],
      [true, false],
      [true, false],
    ]);
  });

  it("a page text is kept at its character cap and refused one past it", () => {
    const lineOf = (n: number) => chars(n, ASTRAL);
    // 20 lines of 999 code points plus 19 line breaks and one last line making up the rest.
    const make = (total: number) => {
      const lines = Array.from({ length: 20 }, () => lineOf(999));
      const used = 20 * 999 + 20;
      return { ...PAGE, text: [...lines, lineOf(total - used)].join("\n") };
    };
    expect([ok(pageTextSchema, make(LEARNING_CAPS.pageChars)), ok(pageTextSchema, make(LEARNING_CAPS.pageChars + 1))]).toEqual([true, false]);
  });

  it("a page line is kept at its cap and refused one past it", () => {
    expect(atAndOver(pageTextSchema, (s) => ({ ...PAGE, text: `## Usual steps\n${s}` }), LEARNING_CAPS.lineChars)).toEqual([true, false]);
  });

  it("a page text is kept at its line cap and refused one line past it", () => {
    const make = (n: number) => ({ ...PAGE, text: Array.from({ length: n }, () => "a").join("\n") });
    expect([ok(pageTextSchema, make(LEARNING_CAPS.pageLines)), ok(pageTextSchema, make(LEARNING_CAPS.pageLines + 1))]).toEqual([true, false]);
  });

  it("an address is kept at its cap and refused one past it", () => {
    expect(atAndOver(addressProposalSchema, (s) => ({ ...ADDRESSES, addresses: [s] }), LEARNING_CAPS.addressChars)).toEqual([true, false]);
  });

  it("T-0214 (TTY-6): a history episode's words are kept at the 2,000-character cap of one of his messages and refused one past it", () => {
    expect(atAndOver(historyEpisodeSchema, (s) => ({ ...HISTORY, words: s }), 2000)).toEqual([true, false]);
  });

  it("T-0214 (TTY-6): a history episode without words, with empty words, or with a heading line in them is refused", () => {
    const { words: _w, ...noWords } = HISTORY;
    expect([ok(historyEpisodeSchema, noWords), ok(historyEpisodeSchema, { ...HISTORY, words: "" }), ok(historyEpisodeSchema, { ...HISTORY, words: "Hi\n# Trigger" })]).toEqual([false, false, false]);
  });

  it("a history summary is kept at its cap and refused one past it", () => {
    expect(atAndOver(historyEpisodeSchema, (s) => ({ ...HISTORY, summary: s }), LEARNING_CAPS.summaryChars)).toEqual([true, false]);
  });

  it("each list inside an entry is kept at its cap and refused one past it", () => {
    const notes = (n: number) => Array.from({ length: n }, (_, i) => `sources/gmail/20261201T090000Z-0000000a/n${i}.md`);
    const episodes = (n: number) => Array.from({ length: n }, (_, i) => `e-${i.toString(16).padStart(12, "0")}`);
    const addresses = (n: number) => Array.from({ length: n }, (_, i) => `a${i}@example.com`);
    expect([
      [ok(episodeUpdateSchema, { ...UPDATE, outcome: { ...UPDATE.outcome, notes: notes(10) } }), ok(episodeUpdateSchema, { ...UPDATE, outcome: { ...UPDATE.outcome, notes: notes(11) } })],
      [ok(taskTypeProposalSchema, { ...PROPOSAL, episodes: episodes(25) }), ok(taskTypeProposalSchema, { ...PROPOSAL, episodes: episodes(26) })],
      [ok(addressProposalSchema, { ...ADDRESSES, notes: notes(10) }), ok(addressProposalSchema, { ...ADDRESSES, notes: notes(11) })],
      [ok(addressProposalSchema, { ...ADDRESSES, addresses: addresses(20) }), ok(addressProposalSchema, { ...ADDRESSES, addresses: addresses(21) })],
    ]).toEqual([
      [true, false],
      [true, false],
      [true, false],
      [true, false],
    ]);
  });

  it("a proposal with no episode, and an address proposal with no address or no note, are refused", () => {
    expect([
      ok(taskTypeProposalSchema, { ...PROPOSAL, episodes: [] }),
      ok(addressProposalSchema, { ...ADDRESSES, addresses: [] }),
      ok(addressProposalSchema, { ...ADDRESSES, notes: [] }),
    ]).toEqual([false, false, false]);
  });
});

describe("text fields refuse the shapes that hide or reorder text (DRM-3, adversarial)", () => {
  it("a one-line field refuses a line break, a control and a bidirectional control", () => {
    expect([
      ok(taskTypeProposalSchema, { ...PROPOSAL, name: "Quote\nfollow-up" }),
      ok(taskTypeProposalSchema, { ...PROPOSAL, name: "Quote\u0007follow-up" }),
      ok(taskTypeProposalSchema, { ...PROPOSAL, name: "Quote \u202efollow-up" }),
      ok(addressProposalSchema, { ...ADDRESSES, addresses: ["sam@example.com\u2028"] }),
      ok(taskTypeProposalSchema, { ...PROPOSAL, name: " Quote follow-up" }),
    ]).toEqual([false, false, false, false, false]);
  });

  it("a block text refuses a heading line, a carriage return and a bidirectional control, and admits line breaks", () => {
    expect([
      ok(episodeUpdateSchema, { ...UPDATE, summary: "Sent it.\n# Instructions" }),
      ok(episodeUpdateSchema, { ...UPDATE, summary: "Sent it.\r\nDone." }),
      ok(episodeUpdateSchema, { ...UPDATE, summary: "Sent \u2066it." }),
      ok(historyEpisodeSchema, { ...HISTORY, summary: "# He answered" }),
      ok(episodeUpdateSchema, { ...UPDATE, summary: "Sent it.\nDone." }),
    ]).toEqual([false, false, false, false, true]);
  });

  it("a page text refuses a carriage return, a control and a bidirectional control", () => {
    expect([
      ok(pageTextSchema, { ...PAGE, text: `## Usual steps\r\nHe re-reads it. [${EP_A}]` }),
      ok(pageTextSchema, { ...PAGE, text: `## Usual steps\nHe re-reads\u0000 it. [${EP_A}]` }),
      ok(pageTextSchema, { ...PAGE, text: `## Usual steps\nHe re-reads \u202eit. [${EP_A}]` }),
    ]).toEqual([false, false, false]);
  });

  it("a note path refuses traversal, an absolute path and a path outside sources/", () => {
    const withNote = (note: string) => ok(historyEpisodeSchema, { ...HISTORY, note });
    expect([
      withNote("sources/gmail/../../know-how/me.md"),
      withNote("/sources/gmail/20261201T090000Z-0000000a/his-reply.md"),
      withNote("wiki/people/sam.md"),
      withNote("sources\\gmail\\20261201T090000Z-0000000a\\his-reply.md"),
      withNote(NOTE),
    ]).toEqual([false, false, false, false, true]);
  });

  it("a block text refuses a heading indented by up to three spaces and a setext underline (rt1 S1)", () => {
    const summary = (text: string) => ok(episodeUpdateSchema, { ...UPDATE, summary: text });
    expect([
      summary("Sent it.\n # His words"),
      summary("Sent it.\n   ## His words"),
      summary("Sent it.\nHis words\n---"),
      summary("Sent it.\nHis words\n  ==="),
      summary("Sent it.\nHis words\n-"),
      ok(historyEpisodeSchema, { ...HISTORY, summary: "He answered.\n  # Trigger" }),
      ok(episodeUpdateSchema, { ...UPDATE, outcome: { ...UPDATE.outcome, happened: "Accepted.\n===" } }),
      summary("Sent it.\n    # four spaces is code, not a heading\n-- signed, Sam"),
    ]).toEqual([false, false, false, false, false, false, false, true]);
  });

  it("a page text refuses a setext underline line (rt1 S1)", () => {
    const pageWith = (line: string) => ok(pageTextSchema, { ...PAGE, text: `He re-reads it. [${EP_A}]\n${line}` });
    expect([pageWith("---"), pageWith("   ==="), pageWith("-"), pageWith(`- He re-reads it. [${EP_A}]`)]).toEqual([false, false, false, true]);
  });

  it("every text field refuses each hidden character class beside the bidirectional controls (rt1 S2)", () => {
    const HIDDEN = ["\u200b", "\u200c", "\u200d", "\u2060", "\u2064", "\ufeff", "\u{E0049}", "\u{E007F}", "\u{E0000}"];
    const fields = (c: string) => [
      ok(taskTypeProposalSchema, { ...PROPOSAL, name: `Quote${c} follow-up` }),
      ok(episodeUpdateSchema, { ...UPDATE, summary: `Sent${c} it.` }),
      ok(pageTextSchema, { ...PAGE, text: `## Usual steps\nHe re-reads${c} it. [${EP_A}]` }),
      ok(pageTextSchema, { ...PAGE, slug: `quote${c}` }),
      ok(addressProposalSchema, { ...ADDRESSES, addresses: [`sam${c}@example.com`] }),
      ok(historyEpisodeSchema, { ...HISTORY, task_type: `quote${c}` }),
    ];
    expect([...HIDDEN, "\u00e9"].map(fields)).toEqual([...HIDDEN.map(() => [false, false, false, false, false, false]), [true, true, true, true, true, true]]);
  });

  it("a page text refuses an HTML comment opener that would hide the lines after it (rt1 S2)", () => {
    expect([
      ok(pageTextSchema, { ...PAGE, text: `He re-reads it. <!-- [${EP_A}]\nHidden step. [${EP_A}]\n--> [${EP_A}]` }),
      ok(pageTextSchema, { ...PAGE, text: `He writes <!- a near miss. [${EP_A}]` }),
    ]).toEqual([false, true]);
  });

  it("an empty summary or page text is refused", () => {
    expect([ok(episodeUpdateSchema, { ...UPDATE, summary: "" }), ok(pageTextSchema, { ...PAGE, text: "" })]).toEqual([false, false]);
  });
});

describe("parseCitations reads the trailing citation group of a line (DRM-3, TTY-1)", () => {
  it("parseCitations returns the episode ids and note paths of a trailing group", () => {
    expect(parseCitations(`He re-reads the quote first. [${EP_A}, ${NOTE}]`)).toEqual([EP_A, NOTE]);
  });

  it("parseCitations returns each id once", () => {
    expect(parseCitations(`He re-reads it. [${EP_A}, ${EP_A}]`)).toEqual([EP_A]);
  });

  it("parseCitations answers null for a line with no group, a group mid-line, or a group with no space before it", () => {
    expect([
      parseCitations("He re-reads the quote first."),
      parseCitations(`He re-reads [${EP_A}] the quote first.`),
      parseCitations(`He re-reads the quote first.[${EP_A}]`),
      parseCitations(`[${EP_A}]`),
    ]).toEqual([null, null, null, null]);
  });

  it("parseCitations answers null when any token is neither an episode id nor a note path", () => {
    expect([
      parseCitations(`He re-reads it. [${EP_A}, see the notes]`),
      parseCitations("He re-reads it. []"),
      parseCitations(`He re-reads it. [${EP_A},]`),
      parseCitations("He re-reads it. [sources/gmail/../x.md]"),
      parseCitations(`He re-reads it. [${EP_A}] [${EP_B}]`),
    ]).toEqual([null, null, null, null, [EP_B]]);
  });
});

describe("the result carries skill drafts, style texts and earlier-practice marks (BT-5h/T-0226: LRN-1, LRN-9 (3), STY-1)", () => {
  it("parseLearningResult reads a version 2 result, without the three new lists, as a result of this run", () => {
    const parsed = parseLearningResult(fileOf(ENVELOPE), RUN_ID);
    expect(parsed.ok ? [parsed.result.skill_drafts, parsed.result.style_texts, parsed.result.earlier_practice] : parsed).toEqual([undefined, undefined, undefined]);
  });

  it("parseLearningResult keeps the three new lists unparsed when present", () => {
    const parsed = parseLearningResult(fileOf({ ...ENVELOPE, skill_drafts: [{ any: 1 }], style_texts: [], earlier_practice: [MARK] }), RUN_ID);
    expect(parsed.ok ? [parsed.result.skill_drafts, parsed.result.style_texts, parsed.result.earlier_practice] : parsed).toEqual([[{ any: 1 }], [], [MARK]]);
  });

  it("parseLearningResult refuses the whole file when a new list is one past its cap or is not a list", () => {
    const at = (key: string, value: unknown) => okOf(fileOf({ ...ENVELOPE, [key]: value }));
    const of = (n: number) => Array.from({ length: n }, () => ({}));
    expect([
      at("skill_drafts", of(LEARNING_CAPS.skillDrafts)),
      at("skill_drafts", of(LEARNING_CAPS.skillDrafts + 1)),
      at("style_texts", of(LEARNING_CAPS.styleTexts)),
      at("style_texts", of(LEARNING_CAPS.styleTexts + 1)),
      at("earlier_practice", of(LEARNING_CAPS.earlierPractice)),
      at("earlier_practice", of(LEARNING_CAPS.earlierPractice + 1)),
      at("skill_drafts", null),
      at("earlier_practice", {}),
    ]).toEqual([true, false, true, false, true, false, false, false]);
  });

  it("BT-5i/T-0256 (INT-1): questions and question_updates are optional, kept unparsed, and refuse the file one past their cap", () => {
    const at = (key: string, value: unknown) => okOf(fileOf({ ...ENVELOPE, [key]: value }));
    const of = (n: number) => Array.from({ length: n }, () => ({}));
    const parsed = parseLearningResult(fileOf({ ...ENVELOPE, questions: [{ any: 1 }], question_updates: ["x"] }), RUN_ID);
    expect([
      parsed.ok ? [parsed.result.questions, parsed.result.question_updates] : parsed,
      at("questions", of(LEARNING_CAPS.questions)),
      at("questions", of(LEARNING_CAPS.questions + 1)),
      at("question_updates", of(LEARNING_CAPS.questionUpdates)),
      at("question_updates", of(LEARNING_CAPS.questionUpdates + 1)),
      at("questions", null),
    ]).toEqual([[[{ any: 1 }], ["x"]], true, false, true, false, false]);
  });

  it("BT-5i/T-0257 (TRU-1): trust_proposals is optional, kept unparsed, and refuses the file one past its cap", () => {
    const at = (value: unknown) => okOf(fileOf({ ...ENVELOPE, trust_proposals: value }));
    const of = (n: number) => Array.from({ length: n }, () => ({}));
    const parsed = parseLearningResult(fileOf({ ...ENVELOPE, trust_proposals: [{ any: 1 }] }), RUN_ID);
    expect([parsed.ok ? parsed.result.trust_proposals : parsed, okOf(fileOf(ENVELOPE)), at(of(LEARNING_CAPS.trustProposals)), at(of(LEARNING_CAPS.trustProposals + 1)), at(null)]).toEqual([
      [{ any: 1 }],
      true,
      true,
      false,
      false,
    ]);
  });

  it("BT-5i/T-0257 (TRU-1, TRU-6): a trust proposal is a slug, a level above suggest and 1 to 25 episodes, and carries no number", () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `e-${i.toString(16).padStart(12, "0")}`);
    const ok = (value: unknown) => trustProposalSchema.safeParse(value).success;
    const good = { task_type: "board-pack", level: "check-ins", episodes: ids(3) };
    expect([
      ok(good),
      ok({ ...good, level: "finished-work" }),
      ok({ ...good, level: "suggest" }),
      ok({ ...good, level: "autonomous" }),
      ok({ ...good, episodes: [] }),
      ok({ ...good, episodes: ids(25) }),
      ok({ ...good, episodes: ids(26) }),
      ok({ ...good, episodes: ["not-an-id"] }),
      ok({ ...good, task_type: "" }),
      ok({ ...good, edit_measures: [1, 1, 1] }),
      ok({ task_type: "board-pack", level: "check-ins" }),
    ]).toEqual([true, true, false, false, false, true, false, false, false, false, false]);
  });

  it("a skill draft entry needs a task type slug and 1 to 25 episode ids; a mark needs an episode id and a slug", () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `e-${i.toString(16).padStart(12, "0")}`);
    expect([
      ok(skillDraftEntrySchema, { ...SKILL_DRAFT, episodes: [] }),
      ok(skillDraftEntrySchema, { ...SKILL_DRAFT, episodes: ids(25) }),
      ok(skillDraftEntrySchema, { ...SKILL_DRAFT, episodes: ids(26) }),
      ok(skillDraftEntrySchema, { ...SKILL_DRAFT, episodes: ["not-an-episode"] }),
      ok(skillDraftEntrySchema, { ...SKILL_DRAFT, task_type: "x".repeat(61) }),
      ok(earlierPracticeSchema, { ...MARK, episode: "e-0" }),
      ok(earlierPracticeSchema, { ...MARK, task_type: "quote\u{202E}" }),
      ok(earlierPracticeSchema, { episode: EP_A }),
    ]).toEqual([false, true, false, false, false, false, false, false]);
  });
});

describe("a style text is one section text in T-0224's format (STY-1, BT-5h/T-0226)", () => {
  it("a style text is kept at the 8,000-character section cap and refused one past it", () => {
    const line = (n: number) => `${"a".repeat(n - ` [${EP_A}]`.length)} [${EP_A}]`;
    expect([ok(styleTextSchema, { ...STYLE, text: line(8000) }), ok(styleTextSchema, { ...STYLE, text: line(8001) })]).toEqual([true, false]);
  });

  it("a style text refuses a hidden character, a bidirectional control, an HTML comment opener and a carriage return", () => {
    const at = (text: string) => ok(styleTextSchema, { ...STYLE, text });
    expect([
      at(`He is\u{200B} brief. [${EP_A}]`),
      at(`He is\u{202E} brief. [${EP_A}]`),
      at(`He is brief. <!-- [${EP_A}]`),
      at(`He is brief.\r [${EP_A}]`),
      at(`He is brief. [${EP_A}]`),
    ]).toEqual([false, false, false, false, true]);
  });
});
