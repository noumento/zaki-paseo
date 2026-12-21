import { describe, expect, it } from "vitest";
import {
  DEFAULT_COMPILE_MODEL,
  DEFAULT_LEARNING_MODEL,
  MODEL_CHOICES,
  PROVISIONAL_GATHER_MODEL,
  PROVISIONAL_PREP_MODEL,
  migrateZakiSettings,
  zakiSettings,
  zakiSettingsSchema,
} from "./settings";

const VALID = {
  folder: "",
  gatherIntervalHours: 3,
  models: { gather: "claude/claude-haiku-5-5", compile: "claude/claude-sonnet-5-5", learning: "claude/claude-sonnet-5-5", prep: "claude/claude-opus-5-5" },
  sources: ["notion"],
  learnFromWork: true,
  prepareRunsPerDay: 3,
  calendarIntervalHours: 5,
  webLookup: false,
};

describe("zakiSettingsSchema (SET-1)", () => {
  it("zakiSettingsSchema fills every default when the stored document is empty", () => {
    expect(zakiSettingsSchema.parse({})).toEqual({
      folder: "",
      gatherIntervalHours: 3,
      models: { gather: PROVISIONAL_GATHER_MODEL, compile: DEFAULT_COMPILE_MODEL, learning: "claude/claude-sonnet-5-5", prep: "claude/claude-sonnet-5-5" },
      sources: ["notion"],
      learnFromWork: true,
      prepareRunsPerDay: 2,
      calendarIntervalHours: 3,
      webLookup: true,
    });
  });

  it("zakiSettingsSchema keeps Learn from my work off when the stored document has it off (EPI-7, EPI-1)", () => {
    expect(zakiSettingsSchema.parse({ ...VALID, learnFromWork: false }).learnFromWork).toBe(false);
  });

  it("zakiSettingsSchema refuses Learn from my work when it is the string true or the number 1 (SET-1, no coercion)", () => {
    expect([
      zakiSettingsSchema.safeParse({ ...VALID, learnFromWork: "true" }).success,
      zakiSettingsSchema.safeParse({ ...VALID, learnFromWork: 1 }).success,
    ]).toEqual([false, false]);
  });

  it("zakiSettingsSchema accepts a complete valid document unchanged", () => {
    expect(zakiSettingsSchema.parse(VALID)).toEqual(VALID);
  });

  it("zakiSettingsSchema accepts the interval bounds when the interval is 1 or 24", () => {
    expect(zakiSettingsSchema.safeParse({ ...VALID, gatherIntervalHours: 1 }).success).toBe(true);
    expect(zakiSettingsSchema.safeParse({ ...VALID, gatherIntervalHours: 24 }).success).toBe(true);
  });

  it("zakiSettingsSchema refuses the document when it carries an unknown top-level field", () => {
    expect(zakiSettingsSchema.safeParse({ ...VALID, apiKey: "x" }).success).toBe(false);
  });

  it("zakiSettingsSchema accepts a compile model when models carries one beside gather (SET-5)", () => {
    const opus = { ...VALID, models: { gather: "claude/claude-haiku-5-5", compile: "claude/claude-opus-5-5" } };
    expect(zakiSettingsSchema.parse(opus)).toEqual({ ...opus, models: { ...opus.models, learning: "claude/claude-sonnet-5-5", prep: "claude/claude-sonnet-5-5" } });
  });

  it("zakiSettingsSchema accepts every listed choice as the compile model (SET-5)", () => {
    const accepted = MODEL_CHOICES.map((choice) => zakiSettingsSchema.safeParse({ ...VALID, models: { gather: "claude/claude-haiku-5-5", compile: choice.id } }).success);
    expect(accepted).toEqual([true, true, true, true]);
  });

  it("zakiSettingsSchema fills the compile model with Sonnet when models carries only gather (SET-5)", () => {
    expect(zakiSettingsSchema.parse({ models: { gather: "claude/claude-opus-5-5" } }).models).toEqual({
      gather: "claude/claude-opus-5-5",
      compile: "claude/claude-sonnet-5-5",
      learning: "claude/claude-sonnet-5-5",
      prep: "claude/claude-sonnet-5-5",
    });
  });

  it("zakiSettingsSchema refuses the document when models carries an unknown job type (SET-5)", () => {
    expect(zakiSettingsSchema.safeParse({ ...VALID, models: { ...VALID.models, summarise: "claude/claude-opus-5-5" } }).success).toBe(false);
  });

  it("zakiSettingsSchema refuses the compile model when it is not a listed choice (SET-5)", () => {
    expect(zakiSettingsSchema.safeParse({ ...VALID, models: { gather: "claude/claude-haiku-5-5", compile: "claude/unknown" } }).success).toBe(false);
  });

  it("zakiSettingsSchema refuses the interval when it is 0", () => {
    expect(zakiSettingsSchema.safeParse({ ...VALID, gatherIntervalHours: 0 }).success).toBe(false);
  });

  it("zakiSettingsSchema refuses the interval when it is 25", () => {
    expect(zakiSettingsSchema.safeParse({ ...VALID, gatherIntervalHours: 25 }).success).toBe(false);
  });

  it("zakiSettingsSchema refuses the interval when it is not a whole number of hours", () => {
    expect(zakiSettingsSchema.safeParse({ ...VALID, gatherIntervalHours: 2.5 }).success).toBe(false);
  });

  it("zakiSettingsSchema refuses the sources when one is not the seed", () => {
    expect(zakiSettingsSchema.safeParse({ ...VALID, sources: ["notion", "slack"] }).success).toBe(false);
  });

  it("zakiSettingsSchema refuses the gather model when it is not a listed choice", () => {
    expect(zakiSettingsSchema.safeParse({ ...VALID, models: { gather: "claude/unknown" } }).success).toBe(false);
  });

  it("zakiSettingsSchema holds exactly the configuration fields when its shape is listed (ARC-2)", () => {
    expect(Object.keys(zakiSettingsSchema.shape)).toEqual(["folder", "gatherIntervalHours", "models", "sources", "learnFromWork", "prepareRunsPerDay", "calendarIntervalHours", "webLookup"]);
    expect(Object.keys(zakiSettingsSchema.shape.models.unwrap().shape)).toEqual(["gather", "compile", "learning", "prep"]);
  });
});

describe("model choices", () => {
  it("MODEL_CHOICES are Paseo claude provider strings when listed", () => {
    expect(MODEL_CHOICES.map((choice) => choice.id)).toEqual([
      "claude/claude-haiku-5-5",
      "claude/claude-sonnet-5-5",
      "claude/claude-opus-5-5",
      "claude/claude-fable-5-2",
    ]);
  });

  it("PROVISIONAL_GATHER_MODEL is the smaller model when gather has no setting", () => {
    expect(PROVISIONAL_GATHER_MODEL).toBe("claude/claude-haiku-5-5");
  });

  it("DEFAULT_COMPILE_MODEL is Sonnet when compile has no setting (SET-5, the Human's ruling of 2026-12-02)", () => {
    expect(DEFAULT_COMPILE_MODEL).toBe("claude/claude-sonnet-5-5");
  });
});

// BT-5b/T-0123 (SRC-1, SRC-5): the registry is gone; the settings' source list still accepts only the seed.
describe("the settings' source list (SRC-5)", () => {
  it("zakiSettingsSchema accepts notion as its only source id, the one SRC-5 seeds", () => {
    expect([zakiSettingsSchema.safeParse({ ...VALID, sources: ["notion"] }).success, zakiSettingsSchema.safeParse({ ...VALID, sources: ["beta"] }).success]).toEqual([true, false]);
  });
});

describe("zakiSettings definition", () => {
  it("zakiSettings is a host-scoped document so the server can read it", () => {
    expect({ id: zakiSettings.id, scope: zakiSettings.scope, version: zakiSettings.version }).toEqual({
      id: "zaki",
      scope: "host",
      version: 6,
    });
  });

  it("zakiSettings migrates stored documents with migrateZakiSettings (SET-5)", () => {
    expect(zakiSettings.migrate).toBe(migrateZakiSettings);
  });

  it("zakiSettings validates with zakiSettingsSchema", () => {
    expect(zakiSettings.schema).toBe(zakiSettingsSchema);
  });
});

// A version 1 document as BT-1 saved it: every field set, each to a value that is not its default.
const V1_EVERY_FIELD = {
  folder: "/Users/someone/Elsewhere",
  gatherIntervalHours: 7,
  models: { gather: "claude/claude-opus-5-5" },
  sources: [],
};

describe("migrateZakiSettings (SET-5)", () => {
  it("migrateZakiSettings keeps every version 1 value and adds the Sonnet compile model when every field is set", () => {
    expect(migrateZakiSettings(V1_EVERY_FIELD, 1)).toEqual({
      folder: "/Users/someone/Elsewhere",
      gatherIntervalHours: 7,
      models: { gather: "claude/claude-opus-5-5", compile: "claude/claude-sonnet-5-5", learning: "claude/claude-sonnet-5-5", prep: "claude/claude-sonnet-5-5" },
      sources: [],
      learnFromWork: true,
      prepareRunsPerDay: 2,
      calendarIntervalHours: 3,
      webLookup: true,
    });
  });

  it("migrateZakiSettings gives the version 3 defaults when the version 1 document is empty", () => {
    expect(migrateZakiSettings({}, 1)).toEqual({
      folder: "",
      gatherIntervalHours: 3,
      models: { gather: "claude/claude-haiku-5-5", compile: "claude/claude-sonnet-5-5", learning: "claude/claude-sonnet-5-5", prep: "claude/claude-sonnet-5-5" },
      sources: ["notion"],
      learnFromWork: true,
      prepareRunsPerDay: 2,
      calendarIntervalHours: 3,
      webLookup: true,
    });
  });

  it("migrateZakiSettings output passes the version 3 schema unchanged when every field was set", () => {
    const migrated = migrateZakiSettings(V1_EVERY_FIELD, 1);
    expect(zakiSettingsSchema.parse(migrated)).toEqual(migrated);
  });

  it("migrateZakiSettings refuses a version 1 document when it carries a compile model version 1 never allowed", () => {
    expect(() => migrateZakiSettings({ ...V1_EVERY_FIELD, models: { gather: "claude/claude-opus-5-5", compile: "claude/claude-opus-5-5" } }, 1)).toThrow();
  });

  it("migrateZakiSettings refuses a version 1 document when it carries an unknown top-level field", () => {
    expect(() => migrateZakiSettings({ ...V1_EVERY_FIELD, apiKey: "x" }, 1)).toThrow();
  });

  it("migrateZakiSettings refuses a version 1 document when a value is out of range", () => {
    expect(() => migrateZakiSettings({ ...V1_EVERY_FIELD, gatherIntervalHours: 0 }, 1)).toThrow();
  });

  it("migrateZakiSettings refuses with a message naming the version when the stored version is 0", () => {
    expect(() => migrateZakiSettings(V1_EVERY_FIELD, 0)).toThrow("Zaki settings version 0 cannot be migrated");
  });

  it("migrateZakiSettings refuses with a message naming the version when the stored version is 6", () => {
    expect(() => migrateZakiSettings(V2_EVERY_FIELD, 6)).toThrow("Zaki settings version 6 cannot be migrated");
  });
});

// A version 2 document as BT-2 saved it: every field set, each to a value that is not its default.
const V2_EVERY_FIELD = {
  folder: "/Users/someone/Elsewhere",
  gatherIntervalHours: 7,
  models: { gather: "claude/claude-opus-5-5", compile: "claude/claude-fable-5-2" },
  sources: [],
};

describe("migrateZakiSettings from version 2 (EPI-7)", () => {
  it("migrateZakiSettings keeps every version 2 value and writes Learn from my work on when every field is set", () => {
    expect(migrateZakiSettings(V2_EVERY_FIELD, 2)).toEqual({
      folder: "/Users/someone/Elsewhere",
      gatherIntervalHours: 7,
      models: { gather: "claude/claude-opus-5-5", compile: "claude/claude-fable-5-2", learning: "claude/claude-sonnet-5-5", prep: "claude/claude-sonnet-5-5" },
      sources: [],
      learnFromWork: true,
      prepareRunsPerDay: 2,
      calendarIntervalHours: 3,
      webLookup: true,
    });
  });

  it("migrateZakiSettings refuses a version 2 document when it already carries Learn from my work", () => {
    expect(() => migrateZakiSettings({ ...V2_EVERY_FIELD, learnFromWork: false }, 2)).toThrow();
  });
});

// BT-5g/T-0206 (AGT-5, SET): settings version 4 adds the learning model, Sonnet by default (the orchestrator's ruling
// of 2026-12-13: the compile model's default, never his current compile choice).
const V3_EVERY_FIELD = {
  folder: "/Users/someone/Elsewhere",
  gatherIntervalHours: 7,
  models: { gather: "claude/claude-opus-5-5", compile: "claude/claude-fable-5-2" },
  sources: [],
  learnFromWork: false,
};

describe("the learning model (AGT-5, settings version 4)", () => {
  it("zakiSettingsSchema fills the learning model with Sonnet when his compile model is Opus", () => {
    expect(zakiSettingsSchema.parse({ models: { gather: "claude/claude-haiku-5-5", compile: "claude/claude-opus-5-5" } }).models.learning).toBe("claude/claude-sonnet-5-5");
  });

  it("zakiSettingsSchema accepts every listed choice as the learning model and refuses an unlisted one", () => {
    const accepted = [...MODEL_CHOICES.map((choice) => choice.id), "claude/unknown"].map(
      (id) => zakiSettingsSchema.safeParse({ ...VALID, models: { ...VALID.models, learning: id } }).success,
    );
    expect(accepted).toEqual([true, true, true, true, false]);
  });

  it("DEFAULT_LEARNING_MODEL is Sonnet", () => {
    expect(DEFAULT_LEARNING_MODEL).toBe("claude/claude-sonnet-5-5");
  });

  it("migrateZakiSettings keeps every version 3 value and adds the Sonnet learning model when every field is set", () => {
    expect(migrateZakiSettings(V3_EVERY_FIELD, 3)).toEqual({
      folder: "/Users/someone/Elsewhere",
      gatherIntervalHours: 7,
      models: { gather: "claude/claude-opus-5-5", compile: "claude/claude-fable-5-2", learning: "claude/claude-sonnet-5-5", prep: "claude/claude-sonnet-5-5" },
      sources: [],
      learnFromWork: false,
      prepareRunsPerDay: 2,
      calendarIntervalHours: 3,
      webLookup: true,
    });
  });

  it("migrateZakiSettings gives the version 4 defaults when the version 3 document is empty", () => {
    expect(migrateZakiSettings({}, 3)).toEqual({
      folder: "",
      gatherIntervalHours: 3,
      models: { gather: "claude/claude-haiku-5-5", compile: "claude/claude-sonnet-5-5", learning: "claude/claude-sonnet-5-5", prep: "claude/claude-sonnet-5-5" },
      sources: ["notion"],
      learnFromWork: true,
      prepareRunsPerDay: 2,
      calendarIntervalHours: 3,
      webLookup: true,
    });
  });

  it("migrateZakiSettings refuses a version 3 document when it already carries a learning model version 3 never allowed", () => {
    expect(() => migrateZakiSettings({ ...V3_EVERY_FIELD, models: { ...V3_EVERY_FIELD.models, learning: "claude/claude-opus-5-5" } }, 3)).toThrow();
  });

  it("migrateZakiSettings output passes the version 4 schema unchanged when every version 3 field was set", () => {
    const migrated = migrateZakiSettings(V3_EVERY_FIELD, 3);
    expect(zakiSettingsSchema.parse(migrated)).toEqual(migrated);
  });
});

// BT-5i/T-0269 (TRU-4, SET, TRD Part N: "SET. One setting, prepare runs a day (0 to 5, default 2; 0 turns them off), in
// settings version 5"): the daily cap of prepare runs. Version 5 adds it; every older document migrates keeping every value.
const V4_EVERY_FIELD = {
  folder: "/Users/someone/Elsewhere",
  gatherIntervalHours: 7,
  models: { gather: "claude/claude-opus-5-5", compile: "claude/claude-fable-5-2", learning: "claude/claude-haiku-5-5" },
  sources: [],
  learnFromWork: false,
};

describe("prepare runs a day (TRU-4, SET, settings version 5)", () => {
  it("zakiSettingsSchema accepts 0 and 5 prepare runs a day (the bounds)", () => {
    expect([0, 5].map((n) => zakiSettingsSchema.parse({ ...VALID, prepareRunsPerDay: n }).prepareRunsPerDay)).toEqual([0, 5]);
  });

  it.each([
    ["-1", -1],
    ["6", 6],
    ["2.5", 2.5],
    ['the string "2"', "2"],
    ["null", null],
  ])("zakiSettingsSchema refuses %s prepare runs a day, never coercing it", (_, value) => {
    expect(zakiSettingsSchema.safeParse({ ...VALID, prepareRunsPerDay: value }).success).toBe(false);
  });

  it("migrateZakiSettings keeps every version 4 value and writes 2 prepare runs a day", () => {
    expect(migrateZakiSettings(V4_EVERY_FIELD, 4)).toEqual({
      ...V4_EVERY_FIELD,
      models: { ...V4_EVERY_FIELD.models, prep: "claude/claude-sonnet-5-5" },
      prepareRunsPerDay: 2,
      calendarIntervalHours: 3,
      webLookup: true,
    });
  });

  it("migrateZakiSettings gives the version 5 defaults when the version 4 document is empty", () => {
    expect(migrateZakiSettings({}, 4)).toEqual(zakiSettingsSchema.parse({}));
  });

  it("migrateZakiSettings refuses a version 4 document when it already carries prepare runs a day", () => {
    expect(() => migrateZakiSettings({ ...V4_EVERY_FIELD, prepareRunsPerDay: 5 }, 4)).toThrow();
  });

  it("migrateZakiSettings output passes the version 5 schema unchanged when every version 4 field was set", () => {
    const migrated = migrateZakiSettings(V4_EVERY_FIELD, 4);
    expect(zakiSettingsSchema.parse(migrated)).toEqual(migrated);
  });
});

// BT-6c/T-0294 (SET-6): the calendar interval, the prep model and "Look people up on the web", in settings version 6.
const V5_EVERY_FIELD = { ...V4_EVERY_FIELD, prepareRunsPerDay: 4 };

describe("the calendar settings (SET-6, settings version 6)", () => {
  it("zakiSettingsSchema reads the calendar every 3 hours, prepares with Sonnet and looks people up when nothing is stored", () => {
    const read = zakiSettingsSchema.parse({});
    expect([read.calendarIntervalHours, read.models.prep, read.webLookup]).toEqual([3, "claude/claude-sonnet-5-5", true]);
  });

  it("PROVISIONAL_PREP_MODEL is Sonnet until MTG-6 is measured", () => {
    expect(PROVISIONAL_PREP_MODEL).toBe("claude/claude-sonnet-5-5");
  });

  it("zakiSettingsSchema accepts a calendar interval of 1 and 24 hours (the bounds)", () => {
    expect([1, 24].map((n) => zakiSettingsSchema.parse({ ...VALID, calendarIntervalHours: n }).calendarIntervalHours)).toEqual([1, 24]);
  });

  it.each([
    ["0", 0],
    ["25", 25],
    ["2.5", 2.5],
    ['the string "3"', "3"],
    ["null", null],
  ])("zakiSettingsSchema refuses a calendar interval of %s, never coercing it", (_, value) => {
    expect(zakiSettingsSchema.safeParse({ ...VALID, calendarIntervalHours: value }).success).toBe(false);
  });

  it.each([
    ['the string "true"', "true"],
    ["the number 1", 1],
    ["null", null],
  ])("zakiSettingsSchema refuses web lookups set to %s, never coercing it", (_, value) => {
    expect(zakiSettingsSchema.safeParse({ ...VALID, webLookup: value }).success).toBe(false);
  });

  it("zakiSettingsSchema accepts every listed choice as the prep model and refuses an unlisted one", () => {
    const accepted = [...MODEL_CHOICES.map((choice) => choice.id), "claude/unknown"].map((id) => zakiSettingsSchema.safeParse({ ...VALID, models: { ...VALID.models, prep: id } }).success);
    expect(accepted).toEqual([true, true, true, true, false]);
  });

  it("migrateZakiSettings keeps every version 5 value and adds the three calendar settings", () => {
    expect(migrateZakiSettings(V5_EVERY_FIELD, 5)).toEqual({
      folder: "/Users/someone/Elsewhere",
      gatherIntervalHours: 7,
      models: { gather: "claude/claude-opus-5-5", compile: "claude/claude-fable-5-2", learning: "claude/claude-haiku-5-5", prep: "claude/claude-sonnet-5-5" },
      sources: [],
      learnFromWork: false,
      prepareRunsPerDay: 4,
      calendarIntervalHours: 3,
      webLookup: true,
    });
  });

  it("migrateZakiSettings gives the version 6 defaults when the version 5 document is empty", () => {
    expect(migrateZakiSettings({}, 5)).toEqual(zakiSettingsSchema.parse({}));
  });

  it.each([
    ["a calendar interval", { ...V5_EVERY_FIELD, calendarIntervalHours: 5 }],
    ["web lookups", { ...V5_EVERY_FIELD, webLookup: false }],
    ["a prep model", { ...V5_EVERY_FIELD, models: { ...V5_EVERY_FIELD.models, prep: "claude/claude-opus-5-5" } }],
    ["a prepare-runs value out of range", { ...V5_EVERY_FIELD, prepareRunsPerDay: 6 }],
  ])("migrateZakiSettings refuses a version 5 document holding %s", (_, values) => {
    expect(() => migrateZakiSettings(values, 5)).toThrow();
  });
});
