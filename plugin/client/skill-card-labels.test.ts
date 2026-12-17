// BT-5h/T-0231 (LRN-4, LRN-5, UI-2, UI-18): the words of the "Zaki learned how you do" skill cards on Today, which
// cards show, what Approve sends and what each answer says. Every answer is parsed through the shared output schemas,
// so no fixture holds a shape the server cannot send. Every sentence is pinned by equality as a literal (the approved
// wording), never against the module's own constants. What the screen draws is proved by the walk (T-0241).
import { describe, expect, it } from "vitest";
import { NO_SENT_VERSION } from "../shared/skill-cards";
import {
  SKILL_INSTALL_REFUSALS,
  SKILL_NOT_YET_REFUSALS,
  skillCardsListOutputSchema,
  skillCardsNeverOutputSchema,
  skillCardsNotYetOutputSchema,
  skillsApproveOutputSchema,
} from "../shared/skills-rpc";
import { UNREACHABLE_LINE } from "./failure-lines";
import {
  approveInput,
  approveNotice,
  neverNotice,
  notYetNotice,
  notYetStaysOpen,
  SKILL_CARD_WORDS,
  skillCards,
  skillCardsNeedHim,
} from "./skill-card-labels";

const ep = (n: number) => "e-" + n.toString(16).padStart(12, "0");
const DIGEST_A = "a".repeat(64);
const DIGEST_B = "b".repeat(64);
const SETTINGS = "The Zaki settings or folder need attention: How Zaki keeps up says what to press.";

/** Text an outsider could have put in a file, a chat title or his note: markup, a link, a tag, a heading. */
const HOSTILE = "```js\n[open me](javascript:alert(1))\n<img src=x onerror=alert(1)>\n# Heading\n> quote";

type CardOver = Partial<{
  id: string;
  name: string | null;
  version: number;
  files: { name: string; text: string }[];
  live: { id: string; title: string | null }[] | null;
  gone: number | null;
  tryTitle: string | null;
  output: string | null;
  his: string | null;
  forgotten: boolean | null;
  digest: string;
}>;

function card(over: CardOver = {}) {
  const forgotten = over.forgotten === undefined ? false : over.forgotten;
  return {
    id: over.id ?? "sc-00000000000000a1",
    slug: "deal-memo",
    name: over.name === undefined ? "Deal memo" : over.name,
    version: over.version ?? 1,
    files: over.files ?? [{ name: "SKILL.md", text: "Open with the ask." }],
    episodes: { live: over.live === undefined ? [{ id: ep(1), title: "Memo for Acme" }] : over.live, gone: over.gone === undefined ? (over.live === null ? null : 0) : over.gone },
    dryRun: { episode: { id: ep(1), title: over.tryTitle === undefined ? "Memo for Acme" : over.tryTitle }, output: over.output === undefined ? "Draft memo text" : over.output },
    hisVersion: over.his === undefined ? "His memo text" : over.his,
    dryRunForgotten: forgotten,
    createdAt: "2026-12-14T03:10:00.000Z",
    cardDigest: over.digest ?? DIGEST_A,
  };
}
const list = (...cards: ReturnType<typeof card>[]) => skillCardsListOutputSchema.parse({ ok: true, cards });
const only = (over: CardOver = {}) => skillCards(list(card(over)), null).cards[0];

describe("the card's heading and version (LRN-4)", () => {
  it("names the kind of work, or says one of his kinds of work when its page cannot be read", () => {
    expect([only().heading, only({ name: null }).heading]).toEqual(["Zaki learned how you do Deal memo", "Zaki learned how you do one of your kinds of work"]);
  });

  it("says the version only above 1", () => {
    expect([only().version, only({ version: 3 }).version]).toEqual([null, "If you approve, this becomes version 3 of this skill."]);
  });
});

describe("the card shows the skill's full text as it came (LRN-4, UI-18)", () => {
  it("each file keeps its text byte for byte, in the server's order, under its heading", () => {
    const files = [
      { name: "SKILL.md", text: HOSTILE + "\r\nlast line" },
      { name: "board-intro.md", text: "Steps for the intro.\n" + HOSTILE },
    ];
    expect(only({ files }).files).toEqual([
      { heading: "What Zaki will follow", text: HOSTILE + "\r\nlast line" },
      { heading: "Part of it: board-intro", text: "Steps for the intro.\n" + HOSTILE },
    ]);
  });

  it("a reference file listed before the main file stays where the server put it", () => {
    const files = [
      { name: "a-part.md", text: "A" },
      { name: "SKILL.md", text: "Main" },
    ];
    expect(only({ files }).files.map((f) => f.heading)).toEqual(["Part of it: a-part", "What Zaki will follow"]);
  });
});

describe("the chats it came from, by title (LRN-4)", () => {
  const live = (n: number): { id: string; title: string | null }[] => Array.from({ length: n }, (_, i) => ({ id: ep(i + 1), title: "Chat " + (i + 1) }));

  it("lists up to 5 titles, says how many more, and names an untitled chat", () => {
    const seven = live(7);
    seven[0] = { id: ep(1), title: null };
    const shown = only({ live: seven });
    expect([SKILL_CARD_WORDS.learnedFrom, shown.chats, shown.chatLines]).toEqual([
      "Learned from these chats:",
      ["A chat with no title", "Chat 2", "Chat 3", "Chat 4", "Chat 5"],
      ["and 2 more"],
    ]);
  });

  it("keeps a title holding markup as it came", () => {
    expect(only({ live: [{ id: ep(1), title: HOSTILE }] }).chats).toEqual([HOSTILE]);
  });

  it("says how many chats are no longer there, with the right plural", () => {
    expect([only({ gone: 1 }).chatLines, only({ live: live(6), gone: 2 }).chatLines]).toEqual([
      ["1 chat it came from is no longer there."],
      ["and 1 more", "2 chats it came from are no longer there."],
    ]);
  });

  it("says the chats cannot be read when the server could not tell", () => {
    const shown = only({ live: null, gone: null, forgotten: null, tryTitle: null, output: null, his: null });
    expect([shown.chats, shown.chatLines]).toEqual([[], ["Zaki cannot read your chats, so it cannot say which ones this skill came from."]]);
  });
});

describe("the try beside his own version (LRN-4)", () => {
  it("shows the try's chat, what Zaki wrote and what he sent, each as it came", () => {
    expect([SKILL_CARD_WORDS.wrote, SKILL_CARD_WORDS.sent, only({ output: HOSTILE, his: HOSTILE + "!" }).tryView]).toEqual([
      "What Zaki wrote:",
      "What you sent:",
      { kind: "shown", on: "Zaki tried it on: Memo for Acme", output: HOSTILE, his: HOSTILE + "!" },
    ]);
  });

  it("names an untitled chat it tried and shows the fixed line when no sent version was found", () => {
    expect(only({ tryTitle: null, his: NO_SENT_VERSION }).tryView).toEqual({ kind: "shown", on: "Zaki tried it on: a chat with no title", output: "Draft memo text", his: "No sent version was found." });
  });

  it("shows nothing made from a chat he forgot, and says so", () => {
    expect(only({ forgotten: true, tryTitle: null, output: null, his: null }).tryView).toEqual({ kind: "hidden", line: "The chat Zaki tried this on was forgotten or is gone, so the try is not shown." });
  });

  it("shows nothing when the chats cannot be read, and says it cannot tell", () => {
    expect(only({ forgotten: null, live: null, gone: null, tryTitle: null, output: null, his: null }).tryView).toEqual({ kind: "hidden", line: "Zaki cannot read your chats, so it cannot show how this skill did." });
  });

  it("hides the try's texts on dryRunForgotten alone, even when the answer still carries them (the schema allows it)", () => {
    expect([only({ forgotten: true }).tryView, only({ forgotten: null }).tryView]).toEqual([
      { kind: "hidden", line: "The chat Zaki tried this on was forgotten or is gone, so the try is not shown." },
      { kind: "hidden", line: "Zaki cannot read your chats, so it cannot show how this skill did." },
    ]);
  });

  it("shows nothing when the chat is live but the try's text is missing (a shape the server should not send)", () => {
    expect([only({ output: null }).tryView, only({ his: null }).tryView]).toEqual([
      { kind: "hidden", line: "Zaki cannot read your chats, so it cannot show how this skill did." },
      { kind: "hidden", line: "Zaki cannot read your chats, so it cannot show how this skill did." },
    ]);
  });
});

describe("Approve sends the digest the list gave (LRN-5)", () => {
  it("each card's Approve carries its own listed id and digest, never another card's", () => {
    const cards = skillCards(list(card({ id: "sc-00000000000000a1", digest: DIGEST_A }), card({ id: "sc-00000000000000b2", digest: DIGEST_B })), null).cards;
    expect(cards.map(approveInput)).toEqual([
      { id: "sc-00000000000000a1", cardDigest: DIGEST_A },
      { id: "sc-00000000000000b2", cardDigest: DIGEST_B },
    ]);
  });

  it("approveInput sends the card's digest itself (identity against a sentinel)", () => {
    const sentinel = { id: "sc-00000000000000c3", cardDigest: "c".repeat(64) };
    expect(approveInput(sentinel).cardDigest).toBe(sentinel.cardDigest);
  });
});

describe("which cards show and whether they need him (LRN-4)", () => {
  it("a refused or failed list is one fixed line and no card", () => {
    expect([
      skillCards(null, null),
      skillCards(null, UNREACHABLE_LINE),
      skillCards(skillCardsListOutputSchema.parse({ ok: false, reason: "settings-invalid" }), null),
      skillCards(skillCardsListOutputSchema.parse({ ok: false, reason: "cards-unreadable" }), null),
      skillCards(list(), null),
    ]).toEqual([
      { lines: [], cards: [] },
      { lines: [UNREACHABLE_LINE], cards: [] },
      { lines: [SETTINGS], cards: [] },
      { lines: ["Zaki could not read its skill cards. Try again later."], cards: [] },
      { lines: [], cards: [] },
    ]);
  });

  it("skillCardsNeedHim is true while a card or a line shows and false when the cards say nothing", () => {
    expect([skillCardsNeedHim(skillCards(list(card()), null)), skillCardsNeedHim(skillCards(null, UNREACHABLE_LINE)), skillCardsNeedHim(skillCards(list(), null))]).toEqual([true, true, false]);
  });

  it("the buttons and the Not yet box say the approved words", () => {
    expect([SKILL_CARD_WORDS.approve, SKILL_CARD_WORDS.notYet, SKILL_CARD_WORDS.never, SKILL_CARD_WORDS.cancel, SKILL_CARD_WORDS.noteLabel]).toEqual([
      "Approve",
      "Not yet",
      "Never for this kind of work",
      "Cancel",
      "Anything Zaki should change? You can leave this empty.",
    ]);
  });
});

const STILL = " Zaki could not take this card away, so it still shows.";

describe("what Approve answered, in fixed words (LRN-5, UI-18)", () => {
  const approve = (answer: unknown) => approveNotice(skillsApproveOutputSchema.parse(answer));

  it.each([
    ["installed, card gone", { ok: true, slug: "deal-memo", installed: 3, cardRemoved: true }, "Approved. Version 3 of this skill is in use."],
    ["installed, card still there", { ok: true, slug: "deal-memo", installed: 2, cardRemoved: false }, "Approved. Version 2 of this skill is in use." + STILL],
    ["approved with nothing installed", { ok: true, slug: "deal-memo", installed: null, cardRemoved: true }, "Approved."],
    ["settings", { ok: false, reason: "settings-invalid" }, SETTINGS],
    ["cards unreadable", { ok: false, reason: "cards-unreadable" }, "Zaki could not read its skill cards. Try again later."],
    ["no such card", { ok: false, reason: "no-such-card" }, "This card is no longer waiting, so nothing changed."],
    ["card changed", { ok: false, reason: "card-changed" }, "This card changed since Today showed it, so nothing was approved. Look at it again before you approve."],
    ["chats unreadable", { ok: false, reason: "chats-unreadable" }, "Zaki couldn't check which of your chats this skill came from, so nothing was approved; try again later."],
    ["an unexpected entry it can name", { ok: false, reason: "skill-refused", refusal: "unexpected-entry", entry: "notes.txt" }, 'Zaki left this skill as it was because its folder holds "notes.txt", which Zaki did not put there. Move or delete it, then try again.'],
    ["an unexpected entry it cannot name", { ok: false, reason: "skill-refused", refusal: "unexpected-entry", entry: null }, "Zaki left this skill as it was because its folder holds something Zaki did not put there. Move or delete it, then try again."],
    ["too large", { ok: false, reason: "skill-refused", refusal: "too-large" }, "A file of this skill is too large for Zaki. The skill in use did not change."],
  ] as const)("approveNotice when %s", (_label, answer, expected) => {
    expect(approve(answer)).toBe(expected);
  });

  it("the version named is the one the answer installed, not the card's (W12)", () => {
    const shown = only({ version: 5 });
    expect([shown.version, approve({ ok: true, slug: "deal-memo", installed: 4, cardRemoved: true })]).toEqual(["If you approve, this becomes version 5 of this skill.", "Approved. Version 4 of this skill is in use."]);
  });

  it("every install refusal gets its own sentence ending in the fixed tail", () => {
    const lines = SKILL_INSTALL_REFUSALS.filter((r) => r !== "unexpected-entry").map((refusal) => approve({ ok: false, reason: "skill-refused", refusal }));
    expect([lines.length, new Set(lines).size, lines.filter((l) => !l.endsWith(" The skill in use did not change.")), lines.filter((l) => l.startsWith(" "))]).toEqual([13, 13, [], []]);
  });
});

describe("what Not yet answered, in fixed words (LRN-4)", () => {
  const notYet = (answer: unknown, hadWords: boolean) => notYetNotice(skillCardsNotYetOutputSchema.parse(answer), hadWords);
  const refused = (refusal: string) => ({ ok: false, reason: "not-recorded", refusal });

  it.each([
    ["saved with his note", { ok: true, slug: "deal-memo", cardRemoved: true }, true, "Saved. Zaki will read your note the next time it learns this kind of work."],
    ["saved with no note", { ok: true, slug: "deal-memo", cardRemoved: true }, false, "Saved. Zaki will try again another time."],
    ["saved, card still there", { ok: true, slug: "deal-memo", cardRemoved: false }, false, "Saved. Zaki will try again another time." + STILL],
    ["settings", { ok: false, reason: "settings-invalid" }, true, SETTINGS],
    ["cards unreadable", { ok: false, reason: "cards-unreadable" }, true, "Zaki could not read its skill cards. Try again later."],
    ["no such card", { ok: false, reason: "no-such-card" }, true, "This card is no longer waiting, so nothing changed."],
    ["too long", refused("too-long"), true, "Your note is longer than 1,000 characters. Shorten it, then press Not yet again."],
    ["bad shape", refused("bad-shape"), true, "Zaki does not change a skill with this name."],
    ["corrections file unusable", refused("corrections-file-unusable"), true, "Zaki could not save your answer because the file it keeps your corrections in needs attention."],
    ["corrections file unclear", refused("corrections-file-unclear"), true, "Zaki could not save your answer because the file it keeps your corrections in needs attention."],
    ["unwritable", refused("unwritable"), true, "Zaki could not save your answer. Try again."],
  ] as const)("notYetNotice when %s", (_label, answer, hadWords, expected) => {
    expect(notYet(answer, hadWords)).toBe(expected);
  });

  it("the table covers every Not yet refusal the server can send", () => {
    expect(SKILL_NOT_YET_REFUSALS).toEqual(["too-long", "bad-shape", "corrections-file-unusable", "corrections-file-unclear", "unwritable"]);
  });

  it("the box stays open with his words on every refusal and closes only when Not yet saved", () => {
    const answers = [
      { ok: true, slug: "deal-memo", cardRemoved: true },
      { ok: true, slug: "deal-memo", cardRemoved: false },
      { ok: false, reason: "settings-invalid" },
      { ok: false, reason: "cards-unreadable" },
      { ok: false, reason: "no-such-card" },
      ...SKILL_NOT_YET_REFUSALS.map(refused),
    ].map((answer) => notYetStaysOpen(skillCardsNotYetOutputSchema.parse(answer)));
    expect(answers).toEqual([false, false, true, true, true, true, true, true, true, true]);
  });
});

describe("what Never answered, in fixed words (LRN-4)", () => {
  const never = (answer: unknown) => neverNotice(skillCardsNeverOutputSchema.parse(answer));

  it.each([
    ["saved", { ok: true, slug: "deal-memo", cardRemoved: true }, "Zaki will not learn a skill for this kind of work. You can turn this back on from its page in How you work."],
    ["saved, card still there", { ok: true, slug: "deal-memo", cardRemoved: false }, "Zaki will not learn a skill for this kind of work. You can turn this back on from its page in How you work." + STILL],
    ["settings", { ok: false, reason: "settings-invalid" }, SETTINGS],
    ["cards unreadable", { ok: false, reason: "cards-unreadable" }, "Zaki could not read its skill cards. Try again later."],
    ["no such card", { ok: false, reason: "no-such-card" }, "This card is no longer waiting, so nothing changed."],
    ["unwritable", { ok: false, reason: "skill-refused", refusal: "unwritable" }, "Zaki could not save the change to the skill. Nothing changed."],
  ] as const)("neverNotice when %s", (_label, answer, expected) => {
    expect(never(answer)).toBe(expected);
  });
});
