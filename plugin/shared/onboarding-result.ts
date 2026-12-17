// The onboarding result file and the suggestions file (BT-5/T-0115: ONB-7, ONB-8). An onboarding session
// writes onboarding-runs/{run id}/result.json after reading pages strangers wrote, so every field is data.
// The outer shape refuses the whole file; each suggestion is then checked alone and dropped alone, by
// ONB-2's type rules (shared/ontology.ts) and Part G's caps (shared/onboarding-rpc.ts), never a second copy.
// The kept suggestions live in state/ontology-suggestions.json, which only the plugin writes. Imported by
// server and client, so this module imports neither Node nor React Native.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { BIDI_CONTROLS } from "./compile-result";
import { runIdSchema } from "./gather";
import { MAX_REASON_CHARS, MAX_SUGGESTION_SOURCES, MAX_SUGGESTIONS, MIN_SUGGESTION_SOURCES } from "./onboarding-rpc";
import { ADD_TYPE_REFUSALS, customTypeSchema, isOneLineText, isTypeIdShape } from "./ontology";
import { TASK_CAPS, TASK_LINK_PATTERN } from "./tasks";

/** The suggestions file, in the Zaki folder's state/ folder. */
export const SUGGESTIONS_FILE = "ontology-suggestions.json";
/** A suggestion source's title is one line of at most this many characters (T-0115 Q2; Part G sets none). */
export const MAX_SOURCE_TITLE_CHARS = 200;

/** One line with no bidirectional control: text he reads on a card, where a control could reorder it. */
const cardText = (maxChars: number) => z.string().refine((value) => isOneLineText(value, maxChars) && !BIDI_CONTROLS.test(value));
const noBidi = (value: string) => !BIDI_CONTROLS.test(value);

/** A page the run read: its title, and an http or https link (a navigation sink: no other scheme). */
export const suggestionSourceSchema = z.strictObject({
  title: cardText(MAX_SOURCE_TITLE_CHARS),
  url: z.string().max(TASK_CAPS.link).regex(TASK_LINK_PATTERN),
});
/** One suggestion as the result file lists it: ONB-2's type rules for id, heading and description, Part G's caps. */
export const suggestionDraftSchema = z.strictObject({
  id: customTypeSchema.shape.id,
  heading: customTypeSchema.shape.heading.refine(noBidi),
  description: customTypeSchema.shape.description.refine(noBidi),
  reason: cardText(MAX_REASON_CHARS),
  sources: z.array(suggestionSourceSchema).min(MIN_SUGGESTION_SOURCES).max(MAX_SUGGESTION_SOURCES),
});
export type SuggestionDraft = z.infer<typeof suggestionDraftSchema>;

export const onboardingResultEnvelopeSchema = z.strictObject({ status: z.literal("finished"), run_id: runIdSchema, suggestions: z.array(z.unknown()) });

export const SUGGESTION_STATUSES = ["open", "skipped", "accepted"] as const;
export const storedSuggestionSchema = suggestionDraftSchema.extend({ status: z.enum(SUGGESTION_STATUSES), run_id: runIdSchema, created: z.iso.datetime() });
export type StoredSuggestion = z.infer<typeof storedSuggestionSchema>;

/** An open suggestion as the file keeps it: all its text, for the card. */
export const openSuggestionSchema = storedSuggestionSchema.extend({ status: z.literal("open") });
/**
 * A skipped or accepted suggestion as the file keeps it: its id, status, run and time only, so the file a
 * closed suggestion stays in for good grows by a few bytes per id (red-team rt1 B1).
 */
export const closedSuggestionSchema = z.strictObject({ id: customTypeSchema.shape.id, status: z.enum(["skipped", "accepted"]), run_id: runIdSchema, created: z.iso.datetime() });
export const suggestionEntrySchema = z.union([openSuggestionSchema, closedSuggestionSchema]);
export type OpenSuggestion = z.infer<typeof openSuggestionSchema>;
export type SuggestionEntry = z.infer<typeof suggestionEntrySchema>;

/** The suggestions file as a whole: open, skipped and accepted suggestions, ids unique in any letter case. */
export const suggestionsFileSchema = z
  .strictObject({ schema: z.literal(1), suggestions: z.array(suggestionEntrySchema) })
  .refine((file) => new Set(file.suggestions.map((s) => s.id.toLowerCase())).size === file.suggestions.length);
export type SuggestionsFile = z.infer<typeof suggestionsFileSchema>;

export type ResultCheck = { ok: true; kept: SuggestionDraft[]; dropped: number } | { ok: false };

/**
 * ONB-7: checks a result file's text. Not JSON, or not exactly { status: "finished", run_id: this run's id,
 * suggestions: [...] }, refuses the whole file. Of the list, only the first MAX_SUGGESTIONS entries are
 * looked at; each is kept only when it passes its schema and its id, in any letter case, is not in
 * `takenIds` and was not kept earlier from the same file. `dropped` counts every entry not kept.
 */
export function checkOnboardingResult(text: string, runId: string, takenIds: readonly string[]): ResultCheck {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  const envelope = onboardingResultEnvelopeSchema.safeParse(value);
  if (!envelope.success || envelope.data.run_id !== runId) return { ok: false };
  const entries = envelope.data.suggestions;
  const taken = new Set(takenIds.map((id) => id.toLowerCase()));
  const kept: SuggestionDraft[] = [];
  for (const entry of entries.slice(0, MAX_SUGGESTIONS)) {
    const parsed = suggestionDraftSchema.safeParse(entry);
    if (!parsed.success || taken.has(parsed.data.id.toLowerCase())) continue;
    taken.add(parsed.data.id.toLowerCase());
    kept.push(parsed.data);
  }
  return { ok: true, kept, dropped: entries.length - kept.length };
}

// The calls the Zaki screen (T-0116) makes. Each handler parses its input with these schemas before acting.

/** Fixed refusal sentences; the screen shows `message` exactly as sent. */
export const SUGGESTION_REFUSALS = {
  "suggestions-unreadable":
    "Suggested page types are paused: Zaki cannot read its suggestions file (state/ontology-suggestions.json in the Zaki folder). Onboarding keeps no new suggestion until that file is a plain file Zaki can read.",
  "suggestion-not-open": "This suggestion was already accepted or skipped, or is no longer in the suggestions file.",
  unwritable: "Zaki could not save the suggestions file, so nothing was changed.",
} as const;
export type SuggestionRefusalReason = keyof typeof SUGGESTION_REFUSALS;
const suggestionRefusal = <R extends SuggestionRefusalReason>(reason: R) =>
  z.strictObject({ ok: z.literal(false), reason: z.literal(reason), message: z.literal(SUGGESTION_REFUSALS[reason]) });
const settingsInvalid = z.strictObject({ ok: z.literal(false), reason: z.literal("settings-invalid") });

/** A suggestion's id as a call names it: the type-id shape, checked before any file is read. */
const suggestionIdInput = z.string().refine(isTypeIdShape);
/** His edit of a heading or description: only a size bound here; the writer checks it against ONB-2 and says why. */
const editInput = z.string().max(1000);

export const suggestionsListRpc = defineRpc({
  name: "onboarding.suggestions.list",
  input: z.strictObject({}),
  output: z.union([
    /** The open suggestions, in the order they were kept. */
    z.strictObject({ ok: z.literal(true), suggestions: z.array(storedSuggestionSchema) }),
    suggestionRefusal("suggestions-unreadable"),
    settingsInvalid,
  ]),
});

export const suggestionsAcceptRpc = defineRpc({
  name: "onboarding.suggestions.accept",
  /** `heading` and `description` are his edits; left out, the suggestion's own are used. */
  input: z.strictObject({ id: suggestionIdInput, heading: editInput.optional(), description: editInput.optional() }),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      type: customTypeSchema,
      page: z.enum(["written", "unchanged", "new-beside", "failed"]),
      /** The writer's sentence when ontology.md could not be written; null otherwise. */
      pageMessage: z.string().min(1).nullable(),
      /** False only when the type was added but the suggestion could not be marked accepted (Skip closes it). */
      closed: z.boolean(),
    }),
    z.strictObject({ ok: z.literal(false), reason: z.literal("type-refused"), refusal: z.enum(ADD_TYPE_REFUSALS), message: z.string().min(1) }),
    z.strictObject({ ok: z.literal(false), reason: z.literal("type-failed"), message: z.string().min(1) }),
    suggestionRefusal("suggestions-unreadable"),
    suggestionRefusal("suggestion-not-open"),
    settingsInvalid,
  ]),
});

export const suggestionsSkipRpc = defineRpc({
  name: "onboarding.suggestions.skip",
  input: z.strictObject({ id: suggestionIdInput }),
  output: z.union([
    z.strictObject({ ok: z.literal(true) }),
    suggestionRefusal("suggestions-unreadable"),
    suggestionRefusal("suggestion-not-open"),
    suggestionRefusal("unwritable"),
    settingsInvalid,
  ]),
});

export type SuggestionsListOutput = z.output<typeof suggestionsListRpc.output>;
export type SuggestionsAcceptOutput = z.output<typeof suggestionsAcceptRpc.output>;
export type SuggestionsSkipOutput = z.output<typeof suggestionsSkipRpc.output>;
