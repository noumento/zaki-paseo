// BT-5g/T-0213 (TTY-6): what his addresses card and list show, what Confirm sends, and what each answer says. Every
// answer is parsed through the shared output schemas, so no fixture holds a shape the server cannot send. Sentences
// are typed out here.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ME_REFUSALS, type MeRefusalReason, meReadOutputSchema, meWriteOutputSchema } from "../shared/learning-rpc";
import {
  ADDED_LINE,
  CONFIRMED_LINE,
  confirmSend,
  draftOf,
  draftStays,
  LATER_LINE,
  ME_REFUSAL_LINES,
  meCardModel,
  meListModel,
  meNeedsHim,
  meNotice,
  REMOVED_LINE,
  TYPED_NOT_ADDED_LINE,
  withoutLine,
  withTyped,
} from "./me-labels";

const HERE = dirname(fileURLToPath(import.meta.url));
const SAM = "sam@example.com";
const HANDLE = "@sam_k";
const PHONE = "+44 7700 900123";
const read = (value: unknown) => meReadOutputSchema.parse(value);
const write = (value: unknown) => meWriteOutputSchema.parse(value);
const refusalOf = (reason: MeRefusalReason, index?: number) => write(index === undefined ? { ok: false, reason, message: ME_REFUSALS[reason] } : { ok: false, reason, message: ME_REFUSALS[reason], index });

describe("meCardModel: Today's card shows once (TTY-6)", () => {
  it("shows the open proposal's lines while there is no me.md", () => {
    expect(meCardModel(read({ ok: true, confirmed: null, proposal: { status: "open", addresses: [SAM, HANDLE] } }))).toEqual({ show: true, addresses: [SAM, HANDLE] });
  });

  it.each([
    ["no answer yet", null],
    ["a proposal he put off with Not now", read({ ok: true, confirmed: null, proposal: { status: "later", addresses: [SAM] } })],
    ["his confirmed lines", read({ ok: true, confirmed: [SAM], proposal: null })],
    ["nothing waiting", read({ ok: true, confirmed: null, proposal: null })],
    ["a damaged proposal file", read({ ok: false, reason: "proposal-unreadable", message: ME_REFUSALS["proposal-unreadable"] })],
    ["a damaged me.md", read({ ok: false, reason: "me-unreadable", message: ME_REFUSALS["me-unreadable"] })],
  ])("shows no card for %s", (_name, answer) => {
    expect(meCardModel(answer)).toEqual({ show: false, addresses: [] });
  });

  it("meNeedsHim is true only while the card shows", () => {
    expect([meNeedsHim({ show: true, addresses: [SAM] }), meNeedsHim({ show: false, addresses: [] })]).toEqual([true, false]);
  });
});

describe("meListModel: the status page's list", () => {
  it.each([
    ["his confirmed lines", read({ ok: true, confirmed: [SAM, HANDLE], proposal: null }), null, { mode: "confirmed", lines: [SAM, HANDLE] }],
    ["an open proposal", read({ ok: true, confirmed: null, proposal: { status: "open", addresses: [SAM] } }), null, { mode: "waiting", lines: [SAM] }],
    ["a proposal put off with Not now", read({ ok: true, confirmed: null, proposal: { status: "later", addresses: [HANDLE] } }), null, { mode: "waiting", lines: [HANDLE] }],
    ["nothing at all", read({ ok: true, confirmed: null, proposal: null }), null, { mode: "none" }],
    ["a damaged me.md", read({ ok: false, reason: "me-unreadable", message: ME_REFUSALS["me-unreadable"] }), null, { mode: "line", line: "Zaki cannot read your addresses file (know-how/me.md). Fix or delete it, then try again." }],
    ["a failed call", null, "Could not reach the Zaki plugin.", { mode: "line", line: "Could not reach the Zaki plugin." }],
    ["no answer yet", null, null, { mode: "loading" }],
  ])("for %s", (_name, answer, error, expected) => {
    expect(meListModel(answer, error)).toEqual(expected);
  });
});

describe("editing the card's lines", () => {
  it("withoutLine removes exactly the line at that position", () => {
    expect(withoutLine(draftOf([SAM, HANDLE, PHONE]), 1)).toEqual({ lines: [SAM, PHONE], typed: "" });
  });

  it("withTyped adds the typed line, trimmed, and clears the box", () => {
    expect(withTyped({ lines: [SAM], typed: "  @sam_k " })).toEqual({ draft: { lines: [SAM, HANDLE], typed: "" }, notice: null });
  });

  it.each([
    ["a refused shape", "Sam Sample", "That is not an email address, an @handle or a phone number."],
    ["an address already there in another letter case", "SAM@Example.com", "That address is already in the list."],
  ])("withTyped keeps his draft and his typed text for %s", (_name, typed, notice) => {
    const draft = { lines: [SAM], typed };
    expect(withTyped(draft)).toEqual({ draft, notice });
  });

  it("withTyped refuses a 21st line", () => {
    const draft = { lines: Array.from({ length: 20 }, (_, i) => `s${i}@example.com`), typed: SAM };
    expect(withTyped(draft)).toEqual({ draft, notice: "Zaki keeps at most 20 addresses." });
  });

  it("withTyped with an empty box changes nothing and says nothing", () => {
    const draft = { lines: [SAM], typed: "   " };
    expect(withTyped(draft)).toEqual({ draft, notice: null });
  });

  it("confirmSend sends exactly the kept lines, and refuses an empty list without a call", () => {
    expect([confirmSend({ lines: [HANDLE, PHONE], typed: "" }), confirmSend({ lines: [], typed: "" })]).toEqual([
      { kind: "send", input: { addresses: [HANDLE, PHONE] } },
      { kind: "refuse", notice: "Keep at least one address, or choose Not now." },
    ]);
  });
});

describe("rt1 N3: Confirm while the add box holds text", () => {
  it("confirmSend refuses and sends nothing, so the typed line is not lost; blank space alone does not hold it back", () => {
    expect([confirmSend({ lines: [SAM], typed: HANDLE }), confirmSend({ lines: [SAM], typed: "   " }), TYPED_NOT_ADDED_LINE]).toEqual([
      { kind: "refuse", notice: "Press Add first, or clear the box." },
      { kind: "send", input: { addresses: [SAM] } },
      "Press Add first, or clear the box.",
    ]);
  });
});

describe("meNotice and draftStays", () => {
  it("each success says its own fixed line", () => {
    const ok = write({ ok: true });
    expect([meNotice("confirm", ok), meNotice("later", ok), meNotice("add", ok), meNotice("remove", ok)]).toEqual([CONFIRMED_LINE, LATER_LINE, ADDED_LINE, REMOVED_LINE]);
  });

  it("each refusal says its reason's own line, never the server's message", () => {
    const reasons = Object.keys(ME_REFUSALS) as MeRefusalReason[];
    const said = reasons.map((reason) => meNotice("confirm", write({ ok: false, reason, message: "SERVER-TEXT" })));
    expect([reasons.length, said, said.some((line) => line.includes("SERVER-TEXT"))]).toEqual([13, reasons.map((reason) => ME_REFUSAL_LINES[reason]), false]);
  });

  it("an address refused by shape keeps his edit on the card; a success clears it", () => {
    expect([draftStays(refusalOf("bad-shape", 1)), draftStays(write({ ok: true }))]).toEqual([true, false]);
  });

  it("the fixed lines are typed out", () => {
    expect([CONFIRMED_LINE, LATER_LINE, ME_REFUSAL_LINES["bad-shape"]]).toEqual([
      "Saved. Zaki now knows which messages are yours.",
      "Zaki will keep these for later. You can confirm them on How Zaki keeps up.",
      "That is not an email address, an @handle or a phone number.",
    ]);
  });
});

describe("Today and the status page place his addresses", () => {
  it("today-view draws the card once, after the task type cards and before the sections", () => {
    const view = readFileSync(join(HERE, "today-view.tsx"), "utf8");
    const at = (needle: string) => view.indexOf(needle);
    expect([view.split("<MeCard ").length - 1, at("<TaskTypeCards ") < at("<MeCard "), at("<MeCard ") < at("{view.sections.map((section) =>"), at("<TaskTypeCards ") > 0]).toEqual([1, true, true, true]);
  });

  it("status-view draws the list once", () => {
    const view = readFileSync(join(HERE, "status-view.tsx"), "utf8");
    expect(view.split("<MeList ").length - 1).toBe(1);
  });
});
