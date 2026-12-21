// EPI-7 (BT-5f/T-0191): the words of the "Learn from my work" switch on Zaki's settings screen.
import { describe, expect, it } from "vitest";
import { zakiSettingsSchema } from "../shared/settings";
import { CALENDAR_INTERVAL, intervalOptions, LEARN_FROM_WORK, LEARNING_MODEL, PREP_MODEL, PREPARE_RUNS_PER_DAY, prepareRunsOptions, WEB_LOOKUP } from "./settings-labels";

describe("LEARN_FROM_WORK", () => {
  it("LEARN_FROM_WORK names the switch and explains it in one plain line when the settings screen draws it", () => {
    expect(LEARN_FROM_WORK).toEqual({
      label: "Learn from my work",
      hint: "When on, Zaki keeps a short record of your chats in Paseo so it can learn how you work.",
    });
  });
});

describe("LEARNING_MODEL", () => {
  it("LEARNING_MODEL names the select and says when the model is used, in plain words, when the settings screen draws it", () => {
    expect(LEARNING_MODEL).toEqual({ label: "Learning model", hint: "The model Zaki uses when it learns from your work at night or when you press Learn now." });
  });
});

// BT-5i/T-0270 (SET, TRU-4): the Prepare runs a day select. The hint must stay true of the scheduler
// (server/prepare/schedule.ts): the cap counts every run started that day, only kinds of work at
// "Finished work for me to review" qualify, each run spends his Claude allowance, and 0 turns them off.
describe("PREPARE_RUNS_PER_DAY", () => {
  it("PREPARE_RUNS_PER_DAY names the select and explains the daily cap in one plain line when the settings screen draws it", () => {
    expect(PREPARE_RUNS_PER_DAY).toEqual({
      label: "Prepare runs a day",
      hint: "The most tasks Zaki starts drafting in the background each day, only for kinds of work set to Finished work for me to review. Each one uses some of your Claude allowance. 0 turns them off.",
    });
  });
});

describe("prepareRunsOptions", () => {
  it("prepareRunsOptions lists 0 to 5 in order with 0 marked off when the settings screen draws the select", () => {
    expect(prepareRunsOptions()).toEqual([
      { value: "0", label: "0 (off)" },
      { value: "1", label: "1" },
      { value: "2", label: "2" },
      { value: "3", label: "3" },
      { value: "4", label: "4" },
      { value: "5", label: "5" },
    ]);
  });

  it("prepareRunsOptions offers exactly the values the settings schema accepts when each is saved as a number", () => {
    const accepted = [-1, 0, 1, 2, 3, 4, 5, 6].filter((n) => zakiSettingsSchema.safeParse({ prepareRunsPerDay: n }).success);
    expect(prepareRunsOptions().map((option) => Number(option.value))).toEqual(accepted);
  });

  it("prepareRunsOptions includes the schema default when the stored settings never set the field", () => {
    const fallback = String(zakiSettingsSchema.parse({}).prepareRunsPerDay);
    expect(prepareRunsOptions().filter((option) => option.value === fallback)).toHaveLength(1);
  });
});

// SET-6 (BT-6c/T-0296): the calendar rows. The web hint is a promise about what a search sends (PPL-2).
describe("the calendar rows", () => {
  it("CALENDAR_INTERVAL, PREP_MODEL and WEB_LOOKUP name each row and explain it in plain words when the settings screen draws them", () => {
    expect([CALENDAR_INTERVAL, PREP_MODEL, WEB_LOOKUP]).toEqual([
      { label: "Calendar interval", hint: "How often Zaki reads your calendar. Each read uses some of your Claude allowance." },
      { label: "Meeting prep model", hint: "The model Zaki uses to prepare a brief before each meeting." },
      {
        label: "Look people up on the web",
        hint: "When Zaki knows little about someone in a meeting, it searches the web for them. A search uses their name and the part of their email address after the @. It never includes a full email address or the text of your messages.",
      },
    ]);
  });
});

describe("intervalOptions", () => {
  it.each(["calendarIntervalHours", "gatherIntervalHours"])("intervalOptions offers exactly the values the settings schema accepts for %s when each is saved as a number", (field) => {
    const accepted = Array.from({ length: 27 }, (_, i) => i - 1).filter((n) => zakiSettingsSchema.safeParse({ [field]: n }).success);
    expect([accepted.length, intervalOptions().map((option) => Number(option.value))]).toEqual([24, accepted]);
  });

  it("intervalOptions says Every hour for 1 and counts the hours after that", () => {
    expect([intervalOptions()[0], intervalOptions()[2]]).toEqual([{ value: "1", label: "Every hour" }, { value: "3", label: "Every 3 hours" }]);
  });
});
