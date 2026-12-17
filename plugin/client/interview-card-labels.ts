/**
 * BT-5i/T-0260 (INT-2, US-LRN-6, UI-18): every word the interview card on Today shows, made from the interview.due
 * answer, and what Start's answer says. The card shows only when the answer says the interview is due, with the count
 * of open questions the answer gave; the client works neither out. A refusal that carries its own fixed sentence is
 * shown exactly as sent. Pure: no React Native. This whole file is swept for internal words (PLAIN_WORD_MODULES in
 * status-labels.ts), comments included.
 */
import type { InterviewDueOutput, InterviewStartOutput } from "../shared/interview-rpc";
import { SETTINGS_LINE } from "./task-type-labels";

/** The card's fixed words (INT-2). */
export const INTERVIEW_CARD_WORDS = {
  minutes: "About five minutes.",
  start: "Start",
} as const;

export const INTERVIEW_UNCHECKED_LINE = "Zaki could not check whether it has questions for you. Try again later.";
export const START_STATE_UNREADABLE_LINE = "Zaki could not read when it last asked you questions, so the interview did not start. Try again later.";
export const START_QUESTIONS_UNREADABLE_LINE = "Zaki could not read its questions for you, so the interview did not start. Try again later.";
export const PROJECT_UNREADABLE_LINE = "Zaki could not read General's project in your Zaki folder, so the interview did not start.";
export const PROJECT_UNWRITABLE_LINE = "Zaki could not save General's project in your Zaki folder, so the interview did not start.";

export interface InterviewCardModel {
  lines: string[];
  card: { heading: string; minutes: string; start: string } | null;
}

/** "Zaki has 4 questions about how you work", with the right plural. */
export function questionsHeading(count: number): string {
  return "Zaki has " + count + (count === 1 ? " question" : " questions") + " about how you work";
}

/** The card shows only when interview.due says due; a refused or failed read is one fixed line. */
export function interviewCard(answer: InterviewDueOutput | null, error: string | null): InterviewCardModel {
  if (error !== null) return { lines: [error], card: null };
  if (answer === null) return { lines: [], card: null };
  if (!answer.ok) return { lines: [answer.reason === "settings-invalid" ? SETTINGS_LINE : INTERVIEW_UNCHECKED_LINE], card: null };
  if (!answer.due) return { lines: [], card: null };
  return { lines: [], card: { heading: questionsHeading(answer.open), minutes: INTERVIEW_CARD_WORDS.minutes, start: INTERVIEW_CARD_WORDS.start } };
}

/** True while the card or its line shows, so Today never says "Nothing needs you" beside it. */
export function interviewNeedsHim(model: InterviewCardModel): boolean {
  return model.lines.length > 0 || model.card !== null;
}

export type StartOutcome = { kind: "open"; agentId: string; title: string } | { kind: "notice"; line: string };

/** What Start's answer does: open the chat it named, or one sentence. */
export function startOutcome(answer: InterviewStartOutput): StartOutcome {
  if (answer.ok) return { kind: "open", agentId: answer.agentId, title: answer.sessionTitle };
  if ("message" in answer) return { kind: "notice", line: answer.message };
  switch (answer.reason) {
    case "settings-invalid":
      return { kind: "notice", line: SETTINGS_LINE };
    case "state-unreadable":
      return { kind: "notice", line: START_STATE_UNREADABLE_LINE };
    case "questions-unreadable":
      return { kind: "notice", line: START_QUESTIONS_UNREADABLE_LINE };
    case "unreadable":
      return { kind: "notice", line: PROJECT_UNREADABLE_LINE };
    case "unwritable":
      return { kind: "notice", line: PROJECT_UNWRITABLE_LINE };
  }
}
