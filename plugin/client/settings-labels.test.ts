// EPI-7 (BT-5f/T-0191): the words of the "Learn from my work" switch on Zaki's settings screen.
import { describe, expect, it } from "vitest";
import { zakiSettingsSchema } from "../shared/settings";
import { LEARN_FROM_WORK, LEARNING_MODEL, PREPARE_RUNS_PER_DAY, prepareRunsOptions } from "./settings-labels";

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
