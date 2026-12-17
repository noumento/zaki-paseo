// BT-5i/T-0260 (INT-2, US-LRN-6, UI-18): the words of the interview card on Today, when it shows, and what Start's
// answer does. Every answer is parsed through the shared output schemas, so no fixture holds a shape the server
// cannot send. Every sentence is pinned by equality as a literal (the approved wording), never against the module's
// own constants. What the screen draws is proved by the walk.
import { describe, expect, it } from "vitest";
import { INTERVIEW_START_REFUSALS, interviewDueRpc, interviewStartRpc } from "../shared/interview-rpc";
import { UNREACHABLE_LINE } from "./failure-lines";
import { interviewCard, interviewNeedsHim, questionsHeading, startOutcome } from "./interview-card-labels";

const SETTINGS = "The Zaki settings or folder need attention: How Zaki keeps up says what to press.";
const due = (value: unknown) => interviewDueRpc.output.parse(value);
const start = (value: unknown) => interviewStartRpc.output.parse(value);

describe("interview card heading (INT-2, UI-18)", () => {
  it("questionsHeading names the count with the right plural when the count is 3, 7 or 1", () => {
    expect([questionsHeading(3), questionsHeading(7), questionsHeading(1)]).toEqual([
      "Zaki has 3 questions about how you work",
      "Zaki has 7 questions about how you work",
      "Zaki has 1 question about how you work",
    ]);
  });
});

describe("interviewCard (INT-2)", () => {
  it("interviewCard shows the card with the answer's open count when the answer says due", () => {
    expect(interviewCard(due({ ok: true, due: true, open: 4, agentId: null }), null)).toEqual({
      lines: [],
      card: { heading: "Zaki has 4 questions about how you work", minutes: "About five minutes.", start: "Start" },
    });
  });

  it("interviewCard shows nothing when the answer says not due, whatever the open count", () => {
    expect([
      interviewCard(due({ ok: true, due: false, open: 5, agentId: "agent-1" }), null),
      interviewCard(due({ ok: true, due: false, open: 6, agentId: null }), null),
    ]).toEqual([
      { lines: [], card: null },
      { lines: [], card: null },
    ]);
  });

  it("interviewCard shows nothing before the first answer", () => {
    expect(interviewCard(null, null)).toEqual({ lines: [], card: null });
  });

  it("interviewCard shows one fixed line for each refused read and the unreachable line when the call failed", () => {
    expect([
      interviewCard(due({ ok: false, reason: "settings-invalid" }), null),
      interviewCard(due({ ok: false, reason: "questions-unreadable" }), null),
      interviewCard(due({ ok: false, reason: "state-unreadable" }), null),
      interviewCard(null, UNREACHABLE_LINE),
    ]).toEqual([
      { lines: [SETTINGS], card: null },
      { lines: ["Zaki could not check whether it has questions for you. Try again later."], card: null },
      { lines: ["Zaki could not check whether it has questions for you. Try again later."], card: null },
      { lines: ["Zaki could not be reached just now. Try again."], card: null },
    ]);
  });
});

describe("interviewNeedsHim (INT-2, UI-4)", () => {
  it("interviewNeedsHim is true for a card, true for a line and false when nothing shows", () => {
    expect([
      interviewNeedsHim({ lines: [], card: { heading: "h", minutes: "m", start: "s" } }),
      interviewNeedsHim({ lines: ["a line"], card: null }),
      interviewNeedsHim({ lines: [], card: null }),
    ]).toEqual([true, true, false]);
  });
});

describe("startOutcome (INT-2)", () => {
  it("startOutcome opens the chat the answer named, whether it was made now or earlier", () => {
    expect([
      startOutcome(start({ ok: true, agentId: "agent-new", sessionTitle: "Zaki interview", created: true, asked: 4 })),
      startOutcome(start({ ok: true, agentId: "agent-old", sessionTitle: "Zaki interview", created: false, asked: 0 })),
    ]).toEqual([
      { kind: "open", agentId: "agent-new", title: "Zaki interview" },
      { kind: "open", agentId: "agent-old", title: "Zaki interview" },
    ]);
  });

  it("startOutcome shows a refusal's own sentence exactly as sent", () => {
    const credentials = "ANTHROPIC_API_KEY is set in Paseo's environment. A sentinel the client never writes.";
    expect([
      ...(Object.keys(INTERVIEW_START_REFUSALS) as (keyof typeof INTERVIEW_START_REFUSALS)[]).map((reason) =>
        startOutcome(start({ ok: false, reason, message: INTERVIEW_START_REFUSALS[reason] })),
      ),
      startOutcome(start({ ok: false, reason: "credentials-set", message: credentials })),
    ]).toEqual([
      { kind: "notice", line: "Zaki has no interview for you right now." },
      {
        kind: "notice",
        line: "General's project folder in your Zaki folder is missing, is not a plain folder, or has no project file. Open How Zaki keeps up: it says what is wrong with your Zaki folder and what to press. Then start the interview again.",
      },
      { kind: "notice", line: "Paseo could not open a chat for the interview. Start it again to try once more." },
      { kind: "notice", line: "Paseo opened General in a different folder than Zaki expected, so Zaki did not open the interview." },
      { kind: "notice", line: "Zaki opened the interview but could not note it in your Zaki folder, so it may offer the interview again." },
      { kind: "notice", line: credentials },
    ]);
  });

  it("startOutcome words each refusal that carries no sentence in fixed words, never its code", () => {
    expect([
      startOutcome(start({ ok: false, reason: "settings-invalid" })),
      startOutcome(start({ ok: false, reason: "state-unreadable" })),
      startOutcome(start({ ok: false, reason: "questions-unreadable" })),
      startOutcome(start({ ok: false, reason: "unreadable", code: "EACCES" })),
      startOutcome(start({ ok: false, reason: "unwritable", code: "ENOSPC" })),
    ]).toEqual([
      { kind: "notice", line: SETTINGS },
      { kind: "notice", line: "Zaki could not read when it last asked you questions, so the interview did not start. Try again later." },
      { kind: "notice", line: "Zaki could not read its questions for you, so the interview did not start. Try again later." },
      { kind: "notice", line: "Zaki could not read General's project in your Zaki folder, so the interview did not start." },
      { kind: "notice", line: "Zaki could not save General's project in your Zaki folder, so the interview did not start." },
    ]);
  });
});
