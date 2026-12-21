// SET-6 (BT-6c/T-0296): changing one calendar setting keeps every other one.
import { describe, expect, it } from "vitest";
import { type ZakiSettings, zakiSettingsSchema } from "../shared/settings";
import { withCalendarInterval, withPrepModel, withWebLookup } from "./settings-draft";

/** Every field differs from its default. */
const draft: ZakiSettings = {
  folder: "/synthetic/Elsewhere",
  gatherIntervalHours: 5,
  models: { gather: "claude/claude-opus-5-5", compile: "claude/claude-fable-5-2", learning: "claude/claude-haiku-5-5", prep: "claude/claude-opus-5-5" },
  sources: [],
  learnFromWork: false,
  prepareRunsPerDay: 4,
  calendarIntervalHours: 7,
  webLookup: false,
};

describe("the calendar rows' changes to the draft", () => {
  it("the draft these tests start from holds a value other than the default in every field", () => {
    const defaults = zakiSettingsSchema.parse({});
    const leaves = (settings: ZakiSettings) => ({ ...settings, sources: settings.sources.join(), ...settings.models, models: null });
    const same = Object.entries(leaves(defaults)).filter(([key, value]) => key !== "models" && leaves(draft)[key as keyof ReturnType<typeof leaves>] === value);
    expect(same).toEqual([]);
  });

  it("withCalendarInterval changes the interval alone, to a whole number the schema accepts", () => {
    const changed = withCalendarInterval(draft, "24");
    expect([changed, zakiSettingsSchema.safeParse(changed).success]).toEqual([{ ...draft, calendarIntervalHours: 24 }, true]);
  });

  it("withPrepModel changes the prep model alone, keeping the other three models", () => {
    expect(withPrepModel(draft, "claude/claude-haiku-5-5")).toEqual({
      ...draft,
      models: { gather: "claude/claude-opus-5-5", compile: "claude/claude-fable-5-2", learning: "claude/claude-haiku-5-5", prep: "claude/claude-haiku-5-5" },
    });
  });

  it("withWebLookup changes the web switch alone, either way", () => {
    expect([withWebLookup(draft, true), withWebLookup({ ...draft, webLookup: true }, false)]).toEqual([{ ...draft, webLookup: true }, draft]);
  });
});
