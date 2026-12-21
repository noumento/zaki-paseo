// EPI-7 (BT-5f/T-0191): the words of the "Learn from my work" switch on Zaki's settings screen
// (settings-screen.tsx only draws them).
export const LEARN_FROM_WORK = {
  label: "Learn from my work",
  hint: "When on, Zaki keeps a short record of your chats in Paseo so it can learn how you work.",
} as const;

// BT-5g/T-0208 (AGT-5, DRM-1): the learning model select on Zaki's settings screen.
export const LEARNING_MODEL = {
  label: "Learning model",
  hint: "The model Zaki uses when it learns from your work at night or when you press Learn now.",
} as const;

// BT-5i/T-0270 (SET, TRU-4): the Prepare runs a day select on Zaki's settings screen.
export const PREPARE_RUNS_PER_DAY = {
  label: "Prepare runs a day",
  hint: "The most tasks Zaki starts drafting in the background each day, only for kinds of work set to Finished work for me to review. Each one uses some of your Claude allowance. 0 turns them off.",
} as const;

/** The select's options, 0 to 5 (the settings schema's bounds); the screen saves Number(value). */
export function prepareRunsOptions(): { value: string; label: string }[] {
  return Array.from({ length: 6 }, (_, runs) => ({ value: String(runs), label: runs === 0 ? "0 (off)" : String(runs) }));
}

/** An interval select's options, 1 to 24 hours (the settings schema's bounds); the screen saves Number(value). */
export function intervalOptions(): { value: string; label: string }[] {
  return Array.from({ length: 24 }, (_, index) => {
    const hours = index + 1;
    return { value: String(hours), label: hours === 1 ? "Every hour" : "Every " + hours + " hours" };
  });
}

// SET-6 (BT-6c/T-0296): the calendar rows on Zaki's settings screen.
export const CALENDAR_INTERVAL = {
  label: "Calendar interval",
  hint: "How often Zaki reads your calendar. Each read uses some of your Claude allowance.",
} as const;
export const PREP_MODEL = {
  label: "Meeting prep model",
  hint: "The model Zaki uses to prepare a brief before each meeting.",
} as const;
/** What a search sends is PPL-2's rule: a change to that changes this hint. */
export const WEB_LOOKUP = {
  label: "Look people up on the web",
  hint: "When Zaki knows little about someone in a meeting, it searches the web for them. A search uses their name and the part of their email address after the @. It never includes a full email address or the text of your messages.",
} as const;
