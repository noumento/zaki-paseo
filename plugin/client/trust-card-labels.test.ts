// BT-5i/T-0260 (TRU-1, TRU-6, US-LRN-7, UI-18): the words of the cards on Today that suggest raising how much Zaki
// does for a kind of work, what Yes sends and what each answer says. Every answer is parsed through the shared output
// schemas, so no fixture holds a shape the server cannot send. Every sentence is pinned by equality as a literal (the
// approved wording), never against the module's own constants. The fixture's level now, the card's level and the
// level it proposes all differ, so a card drawn from the wrong one fails. What the screen draws is proved by the walk.
import { describe, expect, it } from "vitest";
import { TASK_TYPE_STORE_REFUSALS } from "../shared/task-types-rpc";
import { trustCardsAcceptOutputSchema, trustCardsDismissOutputSchema, trustCardsListOutputSchema } from "../shared/trust-rpc";
import { UNREACHABLE_LINE } from "./failure-lines";
import { typeRefusalLine } from "./how-you-work-labels";
import { acceptInput, acceptNotice, dismissNotice, trustCard, trustCards, trustCardsNeedHim } from "./trust-card-labels";

const SETTINGS = "The Zaki settings or folder need attention: How Zaki keeps up says what to press.";
const ALWAYS = "At every level, nothing is sent, booked, changed or deleted outside the Zaki folder unless you ask for it in the chat.";
const CHECK_INS_LINE = "When you start a task, Zaki works through your usual steps one at a time and stops for your OK after each.";
const ep = (n: number) => "e-" + n.toString(16).padStart(12, "0");
const CARD_ID = "tc-" + "0123456789abcdef";
const list = (value: unknown) => trustCardsListOutputSchema.parse(value);
const accept = (value: unknown) => trustCardsAcceptOutputSchema.parse(value);
const dismiss = (value: unknown) => trustCardsDismissOutputSchema.parse(value);

const view = (over: Record<string, unknown> = {}) =>
  list({
    ok: true,
    cards: [
      {
        id: CARD_ID,
        slug: "weekly-report",
        name: "Weekly report",
        from: "suggest",
        to: "check-ins",
        levelNow: "finished-work",
        episodes: {
          live: [
            { id: ep(1), title: "Report for Monday", editMeasure: 0.7 },
            { id: ep(2), title: null, editMeasure: null },
            { id: ep(3), title: "Report for May", editMeasure: 0.004 },
          ],
          gone: 0,
        },
        createdAt: "2026-12-14T10:00:00.000Z",
        ...over,
      },
    ],
  });
const card = (over: Record<string, unknown> = {}) => {
  const answer = view(over);
  if (!answer.ok) throw new Error("fixture: list refused");
  return answer.cards[0];
};

describe("trustCard (TRU-1, US-LRN-7)", () => {
  it("trustCard shows the kind of work, the answer's level now, the level proposed and each chat with how much he kept", () => {
    expect(trustCard(card())).toEqual({
      id: CARD_ID,
      slug: "weekly-report",
      from: "suggest",
      to: "check-ins",
      heading: "Raise how much Zaki does for Weekly report?",
      now: "Now: Finished work for me to review",
      moved: "You changed this level after Zaki made this card.",
      proposed: "Zaki suggests: Check in with me",
      proposedLine: CHECK_INS_LINE,
      always: ALWAYS,
      chats: [
        { title: "Report for Monday", kept: "You kept 70% of Zaki's draft." },
        { title: "A chat with no title", kept: "Not measured." },
        { title: "Report for May", kept: "You kept 0% of Zaki's draft." },
      ],
      chatLines: [],
    });
  });

  it("trustCard shows no moved line when the level now is the card's level", () => {
    const shown = trustCard(card({ levelNow: "suggest" }));
    expect([shown.now, shown.moved]).toEqual(["Now: Suggest", null]);
  });

  it("trustCard says the level now is not shown when the page cannot be read, and names no kind of work when the name is unknown", () => {
    const shown = trustCard(card({ levelNow: null, name: null }));
    expect([shown.heading, shown.now, shown.moved]).toEqual([
      "Raise how much Zaki does for one of your kinds of work?",
      "Zaki could not read this kind of work's page, so its level now is not shown.",
      null,
    ]);
  });

  it("trustCard shows at most 5 chats then and N more, and the chats no longer there with the right plural", () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ id: ep(i + 1), title: "Chat " + (i + 1), editMeasure: 1 }));
    const many = trustCard(card({ episodes: { live: six, gone: 2 } }));
    const one = trustCard(card({ episodes: { live: six.slice(0, 3), gone: 1 } }));
    expect([many.chats.map((chat) => chat.title), many.chats[0].kept, many.chatLines, one.chatLines]).toEqual([
      ["Chat 1", "Chat 2", "Chat 3", "Chat 4", "Chat 5"],
      "You kept 100% of Zaki's draft.",
      ["and 1 more", "2 chats this card rests on are no longer there."],
      ["1 chat this card rests on is no longer there."],
    ]);
  });

  it("trustCard shows one fixed line and no chat when the chats cannot be read", () => {
    const shown = trustCard(card({ episodes: { live: null, gone: null } }));
    expect([shown.chats, shown.chatLines]).toEqual([[], ["Zaki cannot read your chats, so it cannot show which ones this card rests on."]]);
  });
});

describe("trustCards and trustCardsNeedHim (TRU-1, UI-4)", () => {
  it("trustCards shows every listed card, nothing before the first answer, and one fixed line for a refused or failed list", () => {
    expect([
      trustCards(view(), null).cards.map((shown) => shown.id),
      trustCards(null, null),
      trustCards(list({ ok: false, reason: "settings-invalid" }), null),
      trustCards(list({ ok: false, reason: "cards-unreadable" }), null),
      trustCards(null, UNREACHABLE_LINE),
    ]).toEqual([
      [CARD_ID],
      { lines: [], cards: [] },
      { lines: [SETTINGS], cards: [] },
      { lines: ["Zaki could not read its suggestions to raise a level. Try again later."], cards: [] },
      { lines: ["Zaki could not be reached just now. Try again."], cards: [] },
    ]);
  });

  it("trustCardsNeedHim is true for a card, true for a line and false when nothing shows", () => {
    expect([trustCardsNeedHim(trustCards(view(), null)), trustCardsNeedHim({ lines: ["a line"], cards: [] }), trustCardsNeedHim({ lines: [], cards: [] })]).toEqual([true, true, false]);
  });
});

describe("acceptInput (TRU-1)", () => {
  it("acceptInput sends the id, kind of work and both levels exactly as the list gave them", () => {
    const shown = trustCard(card());
    const sent = acceptInput(shown);
    expect([sent, sent.id === shown.id, sent.slug === shown.slug]).toEqual([{ id: CARD_ID, slug: "weekly-report", from: "suggest", to: "check-ins" }, true, true]);
  });
});

describe("acceptNotice and dismissNotice (TRU-1)", () => {
  it("acceptNotice names the level the answer saved, and says when the card still shows", () => {
    expect([
      acceptNotice(accept({ ok: true, slug: "weekly-report", trust: "finished-work", cardRemoved: true })),
      acceptNotice(accept({ ok: true, slug: "weekly-report", trust: "check-ins", cardRemoved: false })),
    ]).toEqual([
      "Raised. This kind of work is now at Finished work for me to review.",
      "Raised. This kind of work is now at Check in with me. Zaki could not take this card away, so it still shows.",
    ]);
  });

  it("acceptNotice words every refusal in fixed words", () => {
    expect(
      [
        { reason: "card-changed" },
        { reason: "type-off" },
        { reason: "level-moved" },
        { reason: "too-few-episodes" },
        { reason: "chats-unreadable" },
        { reason: "settings-invalid" },
        { reason: "cards-unreadable" },
        { reason: "no-such-card" },
      ].map((refusal) => acceptNotice(accept({ ok: false, ...refusal }))),
    ).toEqual([
      "This card changed since Today showed it, so nothing changed. Look at it again.",
      "This kind of work is turned off, so nothing changed.",
      "The level of this kind of work changed after Zaki made this card, so nothing changed.",
      "Zaki no longer has 3 chats to rest this card on, so nothing changed.",
      "Zaki could not read your chats to check this card, so nothing changed. Try again later.",
      SETTINGS,
      "Zaki could not read its suggestions to raise a level. Try again later.",
      "This card is no longer waiting, so nothing changed.",
    ]);
  });

  // rt1 S1: How you work's not-found sentence tells him to press Refresh, which Today does not have; Today says its own.
  it("acceptNotice says the page is gone in Today's own words when the page store cannot find it", () => {
    expect(acceptNotice(accept({ ok: false, reason: "page-refused", refusal: "not-found" }))).toBe("Zaki could not find this kind of work's page, so nothing changed.");
  });

  it("acceptNotice shows the page store's own sentence for each other page refusal", () => {
    const others = TASK_TYPE_STORE_REFUSALS.filter((refusal) => refusal !== "not-found");
    expect([others.length, others.map((refusal) => acceptNotice(accept({ ok: false, reason: "page-refused", refusal })))]).toEqual([TASK_TYPE_STORE_REFUSALS.length - 1, others.map(typeRefusalLine)]);
  });

  it("dismissNotice says the card is hidden for 30 days, and words every refusal in fixed words", () => {
    expect([
      dismissNotice(dismiss({ ok: true, slug: "weekly-report", cardRemoved: true })),
      dismissNotice(dismiss({ ok: false, reason: "unwritable" })),
      dismissNotice(dismiss({ ok: false, reason: "settings-invalid" })),
      dismissNotice(dismiss({ ok: false, reason: "cards-unreadable" })),
      dismissNotice(dismiss({ ok: false, reason: "no-such-card" })),
    ]).toEqual([
      "Zaki will not suggest this again for 30 days.",
      "Zaki could not save your answer, so the card still shows. Try again.",
      SETTINGS,
      "Zaki could not read its suggestions to raise a level. Try again later.",
      "This card is no longer waiting, so nothing changed.",
    ]);
  });
});
