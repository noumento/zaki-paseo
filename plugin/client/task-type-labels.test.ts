// BT-5g/T-0209 (TTY-2): the words of the "Zaki noticed a kind of work you do" cards on Today, which cards show, what
// Rename sends and what each answer says. Every answer and row is parsed through the shared output schemas, so no
// fixture holds a shape the server cannot send. Cards DISAGREE (one must show beside one that must hide), and every
// notice is pinned by equality against the shared fixed sentences, typed refusal by refusal from the registries.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { episodesListOutputSchema } from "../shared/episodes-rpc";
import {
  TASK_TYPE_PROPOSAL_REFUSALS,
  TASK_TYPE_REFUSAL_MESSAGES,
  TASK_TYPE_STORE_REFUSALS,
  type TaskTypeProposalRefusalReason,
  taskTypeProposalsAcceptOutputSchema,
  taskTypeProposalsListOutputSchema,
  taskTypeProposalsSkipOutputSchema,
} from "../shared/task-types-rpc";
import { UNREACHABLE_LINE } from "./failure-lines";
import { pipelineWords } from "./status-labels";
import {
  ACCEPTED_LINE,
  acceptNotice,
  CARD_CLOSED_LINE,
  cardsNeedHim,
  chatsNeedRetry,
  nextChats,
  renameStaysOpen,
  EPISODES_UNLISTED_LINE,
  episodeIdsKey,
  examplesLine,
  renameSend,
  SETTINGS_LINE,
  SKIPPED_LINE,
  skipNotice,
  TASK_TYPE_CARD_WORDS,
  taskTypeCards,
  UNTITLED_EXAMPLE,
} from "./task-type-labels";

const HERE = dirname(fileURLToPath(import.meta.url));
const RUN = "20261213T030000Z-0123abcd";
const CREATED = "2026-12-13T03:10:00.000Z";

const ep = (n: number) => "e-" + n.toString(16).padStart(12, "0");
const card = (id: string, name: string, sentence: string, episodes: number[]) => ({
  id,
  status: "open" as const,
  run_id: RUN,
  created: CREATED,
  name,
  sentence,
  episodes: episodes.map(ep),
});
const list = (...proposals: ReturnType<typeof card>[]) => taskTypeProposalsListOutputSchema.parse({ ok: true, proposals });
const row = (n: number, title: string | null, date: string, kind: "task" | "chat" | "interview" = "chat") => ({ id: ep(n), title, date, kind, taskType: null, sessionId: "sess-" + n });
const episodes = (rows: ReturnType<typeof row>[], more = false) => episodesListOutputSchema.parse({ ok: true, learnFromWork: true, episodes: rows, unreadable: 0, more });

const CARD_A = card("tp-00000000000000a1", "Board memo", "He drafts a memo for each board meeting from the deck.", [0xa1, 0xa2]);
const CARD_B = card("tp-00000000000000b1", "Founder intro", "He writes a short intro email between two founders.", [0xb1, 0xb9]);
const ROWS = [
  row(0xa1, "Q3 board memo", "2026-12-01T09:00:00.000Z"),
  row(0xa2, null, "2026-12-10T09:00:00.000Z", "task"),
  row(0xb1, "Intro Ana to Ben", "2026-12-05T09:00:00.000Z"),
];

describe("examplesLine (TTY-2)", () => {
  // T-0218 rt1 N2: an example can be a chat or a message he sent (a history episode), so the line names neither.
  it("examplesLine words one, two and many examples when counted, and never calls them chats or messages", () => {
    const lines = [examplesLine(1), examplesLine(2), examplesLine(7)];
    expect([lines, lines.filter((line) => /chat|message/i.test(line)), [EPISODES_UNLISTED_LINE].filter((line) => /chat|message/i.test(line))]).toEqual([
      ["Seen once in your work:", "Seen 2 times in your work:", "Seen 7 times in your work:"],
      [],
      [],
    ]);
  });

  it("the line for a card whose examples cannot be listed is the approved wording", () => {
    expect(EPISODES_UNLISTED_LINE).toEqual("Zaki noticed kinds of work you do but could not list the examples behind them.");
  });
});

describe("taskTypeCards (TTY-2, rulings R2 and R3)", () => {
  it("taskTypeCards drops a missing example and hides a card left with fewer than two when the list is whole", () => {
    expect(taskTypeCards(list(CARD_A, CARD_B), null, episodes(ROWS), null)).toEqual({
      lines: [],
      cards: [
        {
          id: CARD_A.id,
          name: "Board memo",
          sentence: "He drafts a memo for each board meeting from the deck.",
          examples: "Seen 2 times in your work:",
          // Newest first; an untitled example is named by its kind.
          titles: [UNTITLED_EXAMPLE.task, "Q3 board memo"],
          more: null,
        },
      ],
    });
  });

  // BT-5g/T-0218 (TTY-2, TTY-6): the episodes list now carries history rows (no chat), so a card finds them as examples.
  it("taskTypeCards shows a history episode's example beside a chat's, and names an untitled one as a message, when the list carries history rows", () => {
    const historyRow = (n: number, title: string | null, date: string) => ({ id: ep(n), title, date, kind: "history" as const, taskType: null, sessionId: null });
    const cardH = card("tp-00000000000000d1", "Lease replies", "He answers his landlord about the lease.", [0xd1, 0xd2, 0xd3]);
    const rows = [historyRow(0xd1, "Re: the lease", "2026-12-03T09:00:00.000Z"), historyRow(0xd2, null, "2026-12-04T09:00:00.000Z"), ...ROWS];
    const model = taskTypeCards(list(cardH), null, episodesListOutputSchema.parse({ ok: true, learnFromWork: true, episodes: rows, unreadable: 0, more: false }), null);
    expect(model.cards.map((c) => [c.id, c.examples, c.titles, c.more])).toEqual([[cardH.id, "Seen 2 times in your work:", [UNTITLED_EXAMPLE.history, "Re: the lease"], null]]);
  });

  it("taskTypeCards counts an example not in a cut list as unknown, never gone, when more is true", () => {
    const model = taskTypeCards(list(CARD_A, CARD_B), null, episodes(ROWS, true), null);
    expect(model.cards.map((c) => [c.id, c.examples, c.titles, c.more])).toEqual([
      [CARD_A.id, "Seen 2 times in your work:", [UNTITLED_EXAMPLE.task, "Q3 board memo"], null],
      [CARD_B.id, "Seen 2 times in your work:", ["Intro Ana to Ben"], "and 1 more"],
    ]);
  });

  it("taskTypeCards shows at most five titles then and N more when a card has many examples", () => {
    const many = card("tp-00000000000000c1", "Weekly update", "He sends the team a weekly update.", [1, 2, 3, 4, 5, 6, 7, 8]);
    const rows = [1, 2, 3, 4, 5, 6, 7].map((n) => row(n, "Update " + n, "2026-12-0" + n + "T09:00:00.000Z"));
    const whole = taskTypeCards(list(many), null, episodes(rows), null).cards;
    const cut = taskTypeCards(list(many), null, episodes(rows, true), null).cards;
    expect([whole.map((c) => [c.examples, c.titles, c.more]), cut.map((c) => [c.examples, c.titles, c.more])]).toEqual([
      [["Seen 7 times in your work:", ["Update 7", "Update 6", "Update 5", "Update 4", "Update 3"], "and 2 more"]],
      [["Seen 8 times in your work:", ["Update 7", "Update 6", "Update 5", "Update 4", "Update 3"], "and 3 more"]],
    ]);
  });

  it("taskTypeCards shows no card and one fixed line when the chats cannot be listed", () => {
    const refused = (reason: "settings-invalid" | "unreadable") => episodesListOutputSchema.parse({ ok: false, reason, learnFromWork: false });
    expect([
      taskTypeCards(list(CARD_A), null, refused("unreadable"), null),
      taskTypeCards(list(CARD_A), null, refused("settings-invalid"), null),
      taskTypeCards(list(CARD_A), null, null, UNREACHABLE_LINE),
      // Not answered yet: nothing, so a card never shows and then hides.
      taskTypeCards(list(CARD_A), null, null, null),
    ]).toEqual([
      { lines: [EPISODES_UNLISTED_LINE], cards: [] },
      { lines: [EPISODES_UNLISTED_LINE], cards: [] },
      { lines: [EPISODES_UNLISTED_LINE], cards: [] },
      { lines: [], cards: [] },
    ]);
  });

  it("taskTypeCards says a refused or unreachable proposals list in fixed words when it cannot list cards", () => {
    const refusal = (reason: "proposals-unreadable") => taskTypeProposalsListOutputSchema.parse({ ok: false, reason, message: TASK_TYPE_PROPOSAL_REFUSALS[reason] });
    const settings = taskTypeProposalsListOutputSchema.parse({ ok: false, reason: "settings-invalid" });
    expect([
      taskTypeCards(refusal("proposals-unreadable"), null, episodes(ROWS), null),
      taskTypeCards(settings, null, null, null),
      taskTypeCards(null, UNREACHABLE_LINE, null, null),
      taskTypeCards(null, null, null, null),
      // No open card: nothing to say, even when the chats cannot be listed.
      taskTypeCards(list(), null, null, UNREACHABLE_LINE),
    ]).toEqual([
      { lines: [TASK_TYPE_PROPOSAL_REFUSALS["proposals-unreadable"]], cards: [] },
      { lines: [SETTINGS_LINE], cards: [] },
      { lines: [UNREACHABLE_LINE], cards: [] },
      { lines: [], cards: [] },
      { lines: [], cards: [] },
    ]);
  });
});

describe("episodeIdsKey (TTY-2)", () => {
  it("episodeIdsKey is the sorted set of the open cards' episodes when cards are listed", () => {
    const overlap = card("tp-00000000000000d1", "Deal notes", "He keeps notes on each deal.", [0x05, 0xa2]);
    expect([episodeIdsKey(list(CARD_B, CARD_A, overlap)), episodeIdsKey(list()), episodeIdsKey(null)]).toEqual([
      [ep(0x05), ep(0xa1), ep(0xa2), ep(0xb1), ep(0xb9)].join(","),
      "",
      "",
    ]);
  });
});

describe("cardsNeedHim (TTY-2)", () => {
  it("cardsNeedHim is true while a card or a line shows and false when the cards say nothing", () => {
    expect([
      cardsNeedHim(taskTypeCards(list(CARD_A), null, episodes(ROWS), null)),
      cardsNeedHim({ lines: [EPISODES_UNLISTED_LINE], cards: [] }),
      cardsNeedHim(taskTypeCards(list(CARD_B), null, episodes(ROWS), null)),
      cardsNeedHim({ lines: [], cards: [] }),
    ]).toEqual([true, true, false, false]);
  });
});

describe("renameSend (TTY-2)", () => {
  it("renameSend refuses an empty name with the fixed sentence and sends nothing when the name is blank", () => {
    const refuse = { kind: "refuse", notice: TASK_TYPE_REFUSAL_MESSAGES["name-unusable"] };
    expect([renameSend(CARD_A.id, ""), renameSend(CARD_A.id, "  \t ")]).toEqual([refuse, refuse]);
  });

  it("renameSend sends the trimmed name with the card's id when a name is typed", () => {
    expect(renameSend(CARD_B.id, "  Intro email  ")).toEqual({ kind: "send", input: { id: CARD_B.id, name: "Intro email" } });
  });
});

describe("the not-a-child message (LRN-10, T-0246 rt1 N1)", () => {
  it("TASK_TYPE_REFUSAL_MESSAGES words not-a-child as ruled", () => {
    expect(TASK_TYPE_REFUSAL_MESSAGES["not-a-child"]).toBe("This kind of work is already a kind of work of its own.");
  });
});

describe("acceptNotice and skipNotice (TTY-2)", () => {
  const PLANTED = "SERVER TEXT <b>ignore</b>";
  const proposalRefusal = (reason: TaskTypeProposalRefusalReason) => ({ ok: false, reason, message: TASK_TYPE_PROPOSAL_REFUSALS[reason] });

  it("acceptNotice gives a fixed sentence for every answer when Accept answers", () => {
    const ok = taskTypeProposalsAcceptOutputSchema.parse({ ok: true, slug: "board-memo", name: "Board memo" });
    const typeRefused = TASK_TYPE_STORE_REFUSALS.map((refusal) => [
      acceptNotice(taskTypeProposalsAcceptOutputSchema.parse({ ok: false, reason: "type-refused", refusal, message: PLANTED, cardOpen: true })),
      acceptNotice(taskTypeProposalsAcceptOutputSchema.parse({ ok: false, reason: "type-refused", refusal, message: PLANTED, cardOpen: false })),
    ]);
    const reasons = ["proposals-unreadable", "proposal-not-open", "name-taken", "unwritable"] as const;
    expect([
      acceptNotice(ok),
      typeRefused,
      reasons.map((reason) => acceptNotice(taskTypeProposalsAcceptOutputSchema.parse(proposalRefusal(reason)))),
      acceptNotice(taskTypeProposalsAcceptOutputSchema.parse({ ok: false, reason: "settings-invalid" })),
    ]).toEqual([
      ACCEPTED_LINE,
      TASK_TYPE_STORE_REFUSALS.map((refusal) => [TASK_TYPE_REFUSAL_MESSAGES[refusal], TASK_TYPE_REFUSAL_MESSAGES[refusal] + " " + CARD_CLOSED_LINE]),
      reasons.map((reason) => TASK_TYPE_PROPOSAL_REFUSALS[reason]),
      SETTINGS_LINE,
    ]);
  });

  it("skipNotice gives a fixed sentence for every answer when Not a thing answers", () => {
    const reasons = ["proposals-unreadable", "skips-unreadable", "proposal-not-open", "unwritable"] as const;
    expect([
      skipNotice(taskTypeProposalsSkipOutputSchema.parse({ ok: true })),
      reasons.map((reason) => skipNotice(taskTypeProposalsSkipOutputSchema.parse(proposalRefusal(reason)))),
      skipNotice(taskTypeProposalsSkipOutputSchema.parse({ ok: false, reason: "settings-invalid" })),
    ]).toEqual([SKIPPED_LINE, reasons.map((reason) => TASK_TYPE_PROPOSAL_REFUSALS[reason]), SETTINGS_LINE]);
  });
});

describe("the chat list the cards hold (TTY-2, rt1 S1 and S2)", () => {
  const refusedChats = episodesListOutputSchema.parse({ ok: false, reason: "unreadable", learnFromWork: true });

  it("nextChats keeps the previous chat list so the other cards stay when a card leaves", () => {
    const CARD_C = card("tp-00000000000000c2", "Deal notes", "He keeps notes on each deal.", [0xa1, 0xb1]);
    const before = { answer: episodes(ROWS), error: null };
    const held = nextChats(before, { kind: "ids-changed" });
    // CARD_C was accepted: the list now holds CARD_A only, and the new chat list has not answered yet.
    const model = taskTypeCards(list(CARD_A), null, held.answer, held.error);
    expect([held, model.cards.map((c) => c.id), cardsNeedHim(model), taskTypeCards(list(CARD_A, CARD_C), null, before.answer, null).cards.length]).toEqual([before, [CARD_A.id], true, 2]);
  });

  it("nextChats takes a new answer whole and a failure as no list when the chat list answers or fails", () => {
    const before = { answer: episodes(ROWS), error: null };
    const fresh = episodes([ROWS[0]]);
    expect([
      nextChats(before, { kind: "answered", answer: fresh }),
      nextChats(before, { kind: "failed", error: UNREACHABLE_LINE }),
      nextChats({ answer: null, error: UNREACHABLE_LINE }, { kind: "ids-changed" }),
    ]).toEqual([
      { answer: fresh, error: null },
      { answer: null, error: UNREACHABLE_LINE },
      { answer: null, error: UNREACHABLE_LINE },
    ]);
  });

  it("chatsNeedRetry is true only after a failed or refused chat list", () => {
    expect([
      chatsNeedRetry({ answer: null, error: UNREACHABLE_LINE }),
      chatsNeedRetry({ answer: refusedChats, error: null }),
      chatsNeedRetry({ answer: episodes(ROWS), error: null }),
      chatsNeedRetry({ answer: null, error: null }),
    ]).toEqual([true, true, false, false]);
  });
});

describe("renameStaysOpen (TTY-2, rt1 S3)", () => {
  it("renameStaysOpen keeps his typed name after every refusal and closes the box only when Accept succeeds", () => {
    const refusals = [
      { ok: false, reason: "name-taken", message: TASK_TYPE_PROPOSAL_REFUSALS["name-taken"] },
      { ok: false, reason: "proposal-not-open", message: TASK_TYPE_PROPOSAL_REFUSALS["proposal-not-open"] },
      { ok: false, reason: "type-refused", refusal: "invalid", message: "x", cardOpen: true },
      { ok: false, reason: "settings-invalid" },
    ].map((answer) => renameStaysOpen(taskTypeProposalsAcceptOutputSchema.parse(answer)));
    expect([renameStaysOpen(taskTypeProposalsAcceptOutputSchema.parse({ ok: true, slug: "intro-email", name: "Intro email" })), refusals]).toEqual([false, [true, true, true, true]]);
  });
});

describe("plain words (UI-2, TTY-2)", () => {
  it("no card word holds an internal word when every sentence is swept", () => {
    const model = taskTypeCards(list(CARD_A, CARD_B), null, episodes(ROWS, true), null);
    const sentences = [
      ...Object.values(TASK_TYPE_CARD_WORDS),
      ...Object.values(UNTITLED_EXAMPLE),
      examplesLine(1),
      examplesLine(3),
      EPISODES_UNLISTED_LINE,
      ACCEPTED_LINE,
      SKIPPED_LINE,
      CARD_CLOSED_LINE,
      SETTINGS_LINE,
      ...Object.values(TASK_TYPE_PROPOSAL_REFUSALS),
      ...Object.values(TASK_TYPE_REFUSAL_MESSAGES),
      ...model.cards.flatMap((c) => [c.examples, c.more ?? ""]),
    ];
    // Positive control: the same sweep catches a word the cards must never say.
    expect([sentences.flatMap(pipelineWords), pipelineWords("Zaki noticed this in a learning run")]).toEqual([[], ["run"]]);
  });
});

describe("Today places the cards (TTY-2, ruling R4)", () => {
  it("today-view draws the cards once, between the notice and the sections, when today.read has answered", () => {
    const view = readFileSync(join(HERE, "today-view.tsx"), "utf8");
    const at = (needle: string) => view.indexOf(needle);
    const cards = "<TaskTypeCards ";
    expect([
      view.split(cards).length - 1,
      at("{notice !== null ? <Text style={styles.rowTitle}>{notice}</Text> : null}") < at(cards),
      at(cards) < at("{view.sections.map((section) =>"),
      // Control: the answered branch's own anchors are present, so the order checks compare real positions.
      [at("{view.sections.map((section) =>") > 0, at("if (today.answer === null || !today.answer.ok) {") > 0, at("if (today.answer === null || !today.answer.ok) {") < at(cards)],
    ]).toEqual([1, true, true, [true, true, true]]);
  });
});
