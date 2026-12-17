// What the Zaki screen's Shape my brain section says and sends (BT-5/T-0116: ONB-6, ONB-7, ONB-8,
// US-ONB-1 (PRD)). Plain functions, so tests reach them; onboarding-strip.tsx stays thin. BT-5d/T-0169 (UI-19,
// ONB-8): every line is a fixed plain sentence, chosen by the answer's reason code where it has one; the
// server's sentences (paths, file names, guardrail words) and an error's own text never reach the screen. The
// lines name the action as the screen does, "suggest kinds of page" (UI-2). A suggestion's reason and source titles are text a
// session wrote from pages strangers wrote: they are handed on unchanged, and the strip shows them as
// plain Text (never Markdown), so markdown and HTML in them show as written.
import type { OnboardingStatusOutput, StartOnboardingOutput } from "../shared/onboarding-rpc";
import type { SuggestionRefusalReason, SuggestionsAcceptOutput, SuggestionsListOutput, SuggestionsSkipOutput } from "../shared/onboarding-result";
import { openableLink, type SourceTarget } from "./source-target";
import { ADD_TYPE_REFUSALS, MAX_CUSTOM_TYPES, TYPE_DESCRIPTION_MAX_CHARS, TYPE_HEADING_MAX_CHARS } from "../shared/ontology";
import { START_FAILED_LINE, START_FAILED_PREFIX } from "./status-labels";
import type { SetupStatus } from "./setup-view";

export const ONBOARDING_HEADING = "Shape my brain";
export const ONBOARDING_INTRO =
  "Shape my brain looks at a sample of your switched-on sources and suggests new kinds of pages for your brain. You decide on each one.";
// T-0169 (ruling Q2): true on first run (the status beside the tabs opens How Zaki keeps up) and on the status page.
const SETTINGS_LINE = "The Zaki settings or folder need attention: How Zaki keeps up says what to press.";
const START_REFUSED_LINE =
  "Zaki could not start looking for kinds of page. If one is already going, wait for it to finish; otherwise How Zaki keeps up says what needs attention.";
const IN_THE_WAY = "Something in your Zaki folder is in the way, so this kind of page was not added.";
/** ONB-8: why a refused Keep added nothing, one plain sentence per refusal the contract can carry. */
const TYPE_REFUSED_LINES: Record<(typeof ADD_TYPE_REFUSALS)[number], string> = {
  "invalid-id": "This kind of page's name does not meet Zaki's rules, so it was not added.",
  "reserved-id": "Zaki keeps this name for itself, so it was not added.",
  exists: "You already have a kind of page with this name, so it was not added.",
  "bad-heading": "The name must be one line of at most " + TYPE_HEADING_MAX_CHARS + " characters. Nothing was changed.",
  "bad-description": "The description must be one line of at most " + TYPE_DESCRIPTION_MAX_CHARS + " characters. Nothing was changed.",
  "too-many": "Zaki keeps at most " + MAX_CUSTOM_TYPES + " kinds of page of your own, so this one was not added.",
  "ontology-unreadable": "Zaki could not read your list of kinds of page, so it added nothing rather than lose the ones already there.",
  "folder-blocked": IN_THE_WAY,
  "page-blocked": IN_THE_WAY,
};
const SUGGESTION_REFUSED_LINES: Record<SuggestionRefusalReason, string> = {
  "suggestions-unreadable": "Zaki cannot read its saved suggestions just now, so it cannot show or change them.",
  "suggestion-not-open": "This suggestion was already kept or skipped, or is gone.",
  unwritable: "Zaki could not save your choice, so nothing was changed. Try again.",
};

export interface OnboardingButton {
  label: string;
  disabled: boolean;
  note: string | null;
}

export interface SuggestionCard {
  id: string;
  heading: string;
  description: string;
  reason: string;
  sources: { title: string; url: string; target: SourceTarget }[];
}

/** Shape my brain is pressable only when the folder in use is set up and no run is going (as Compile now). */
export function onboardingButton(running: boolean, pending: boolean, setup: SetupStatus | null): OnboardingButton {
  if (running || pending) return { label: "Suggesting kinds of page...", disabled: true, note: null };
  if (setup === null || setup.state !== "ok") return { label: "Shape my brain", disabled: true, note: null };
  if (!setup.setUp) return { label: "Shape my brain", disabled: true, note: "Set up the Zaki folder first." };
  return { label: "Shape my brain", disabled: false, note: null };
}

const kindCount = (n: number) => (n === 1 ? "1 new kind of page" : n + " new kinds of page");

function droppedPart(n: number): string {
  if (n === 0) return "";
  return n === 1 ? " 1 suggestion was left out because it did not pass Zaki's checks." : " " + n + " suggestions were left out because they did not pass Zaki's checks.";
}

/** The latest run's status, from the server's record (kept in memory only) and its running flag. */
export function onboardingStatusLine(status: OnboardingStatusOutput | null): string {
  if (status === null) return "Checking for suggested kinds of page...";
  if (!status.ok) return "Zaki cannot check on suggested kinds of page just now.";
  const { running, last } = status;
  if (running && (last === null || last.status !== "running")) return "Zaki is starting to suggest kinds of page.";
  // The record is kept in memory only: true when none was made, a restart cut one off, or one finished before a restart (rt1 S1).
  if (last === null) return "Zaki has not suggested kinds of page since Paseo last started.";
  switch (last.status) {
    case "running":
      return running ? "Zaki is suggesting kinds of page: looking at a sample of your switched-on tools." : "Zaki is not suggesting kinds of page just now.";
    case "succeeded": {
      const counts = last.suggestions ?? { kept: 0, dropped: 0 };
      const kept = counts.kept === 0 ? "no new kinds of page" : kindCount(counts.kept);
      return "Zaki last found " + kept + " to suggest." + droppedPart(counts.dropped);
    }
    // BT-5c/T-0160 (UI-19): the run's own reason is never shown; a failed start says so in plain words.
    case "failed":
      return last.reason?.startsWith(START_FAILED_PREFIX + ":") ? START_FAILED_LINE : "Zaki did not finish suggesting kinds of page. Try again.";
    case "timed_out":
      return "Zaki took too long suggesting kinds of page and stopped. Try again.";
  }
}

/** What a press adds: one fixed line for any refusal (the answer carries no reason code); a started one speaks through the status line. */
export function onboardingStartLine(result: StartOnboardingOutput): string | null {
  return result.ok ? null : START_REFUSED_LINE;
}

/** Why the suggestions could not be listed; nothing while waiting or when they were. */
export function suggestionsLines(answer: SuggestionsListOutput | null): string[] {
  if (answer === null || answer.ok) return [];
  return answer.reason === "settings-invalid" ? [SETTINGS_LINE] : [SUGGESTION_REFUSED_LINES[answer.reason]];
}

/** A suggestion's link opens only as an http or https address with a host; never as a page link (ONB-7). */
function webTarget(url: string): SourceTarget {
  const link = openableLink(url);
  return link === null ? { kind: "none" } : { kind: "web", url: link };
}

/** ONB-7, ONB-8: the suggestions as the server listed them (open ones only, in stored order), text unchanged. */
export function suggestionCards(answer: SuggestionsListOutput | null): SuggestionCard[] {
  if (answer === null || !answer.ok) return [];
  return answer.suggestions.map((s) => ({
    id: s.id,
    heading: s.heading,
    description: s.description,
    reason: s.reason,
    sources: s.sources.map((source) => ({ title: source.title, url: source.url, target: webTarget(source.url) })),
  }));
}

/** ONB-8: Accept sends his edited heading and description, trimmed; the server checks them against ONB-2. */
export function acceptInput(id: string, heading: string, description: string): { id: string; heading: string; description: string } {
  return { id, heading: heading.trim(), description: description.trim() };
}

/** What Accept answered: the type added (and what happened to the page that lists the types), or why not, in fixed words. */
export function acceptNotice(answer: SuggestionsAcceptOutput): string {
  if (!answer.ok) {
    if (answer.reason === "settings-invalid") return SETTINGS_LINE;
    if (answer.reason === "type-refused") return TYPE_REFUSED_LINES[answer.refusal];
    if (answer.reason === "type-failed") return "Zaki could not add this kind of page. Try again.";
    return SUGGESTION_REFUSED_LINES[answer.reason];
  }
  let line = 'Added "' + answer.type.heading + "\" to your brain's page types.";
  if (answer.page === "new-beside") line += " You had edited the page that lists your kinds of page, so Zaki kept your version and saved its new one beside it.";
  if (answer.page === "failed") line += " Zaki could not update the page that lists your kinds of page; How Zaki keeps up says what needs attention.";
  if (!answer.closed) line += " Zaki could not mark this suggestion as accepted, so it still shows: press Skip to close it.";
  return line;
}

/** What Skip answered. */
export function skipNotice(answer: SuggestionsSkipOutput): string {
  if (answer.ok) return "Suggestion skipped. Zaki will not suggest it again.";
  return answer.reason === "settings-invalid" ? SETTINGS_LINE : SUGGESTION_REFUSED_LINES[answer.reason];
}

/** BT-5c/T-0139 (UI-14, ONB-8, UI-2): the words a page hands the strip in place of its own heading, intro and start label. */
export interface StripWordsOverride {
  heading: string;
  intro: string;
  start: string;
}
export interface StripWords extends StripWordsOverride {
  keep: string;
  skip: string;
}

const IDLE_START = "Shape my brain";

/** The strip's words: its own (the status page's), or a page's heading, intro and start label; always Keep and Skip (UI-2: Accept is "Keep"). */
export function stripWords(words?: StripWordsOverride): StripWords {
  const own = words ?? { heading: ONBOARDING_HEADING, intro: ONBOARDING_INTRO, start: IDLE_START };
  return { heading: own.heading, intro: own.intro, start: own.start, keep: "Keep", skip: "Skip" };
}

/** The start button's label: the page's start label in place of the idle "Shape my brain"; the running label as it is. */
export function startLabel(button: OnboardingButton, words: StripWords): string {
  return button.label === IDLE_START ? words.start : button.label;
}
