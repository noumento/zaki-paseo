// The Zaki settings document (SET-1). It holds configuration only (ARC-2): the user's data lives
// in the Zaki folder, because Paseo deletes a plugin's settings when the plugin is removed.
import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * SRC-5 (BT-5b/T-0123): the settings' source list now only seeds a missing connectors file, and Notion is the
 * one connector it can name: the one-time carry-over SRC-1 allows. Kept as an enum so a stored document that
 * version 1 or 2 refused is still refused.
 */
const SEED_SOURCE_IDS = ["notion"] as const;

// Paseo provider strings: "claude/" plus a model id, as `paseo provider models claude` lists them
// (measured in BT-1/T-0002).
export const MODEL_CHOICES = [
  { id: "claude/claude-haiku-5-5", label: "Haiku 5.5 (smaller, uses less of your plan)" },
  { id: "claude/claude-sonnet-5-5", label: "Sonnet 5.5" },
  { id: "claude/claude-opus-5-5", label: "Opus 5.5 (largest, uses the most of your plan)" },
  { id: "claude/claude-fable-5-2", label: "Fable 5.2" },
] as const;

export type ModelId = (typeof MODEL_CHOICES)[number]["id"];

const MODEL_IDS = MODEL_CHOICES.map((choice) => choice.id) as [ModelId, ...ModelId[]];

export const PROVISIONAL_GATHER_MODEL: ModelId = "claude/claude-haiku-5-5";

// The Human's ruling of 2026-12-02 (BT-2 planning): compile runs on Sonnet unless the user picks another.
export const DEFAULT_COMPILE_MODEL: ModelId = "claude/claude-sonnet-5-5";

// BT-5g/T-0206 (AGT-5, TRD Part L "Learning model"): the compile model's default, never his current compile choice
// (the orchestrator's ruling of 2026-12-13). Measured before it changes (DRM-6).
export const DEFAULT_LEARNING_MODEL: ModelId = DEFAULT_COMPILE_MODEL;

// TRU-4 (TRD Part N global parameters, "Prepare runs — at most 2 a day").
export const DEFAULT_PREPARE_RUNS_PER_DAY = 2;

// SET-6 (BT-6c/T-0294): provisional until a prep's cost is measured (MTG-6).
export const PROVISIONAL_PREP_MODEL: ModelId = "claude/claude-sonnet-5-5";
export const PROVISIONAL_CALENDAR_INTERVAL_HOURS = 3;

export const zakiSettingsSchema = z.strictObject({
  // Blank means the default: a folder named Zaki in the user's home folder (resolved by setup).
  folder: z.string().default(""),
  gatherIntervalHours: z.int().min(1).max(24).default(3),
  models: z
    .strictObject({
      gather: z.enum(MODEL_IDS).default(PROVISIONAL_GATHER_MODEL),
      compile: z.enum(MODEL_IDS).default(DEFAULT_COMPILE_MODEL),
      learning: z.enum(MODEL_IDS).default(DEFAULT_LEARNING_MODEL),
      prep: z.enum(MODEL_IDS).default(PROVISIONAL_PREP_MODEL),
    })
    .default({ gather: PROVISIONAL_GATHER_MODEL, compile: DEFAULT_COMPILE_MODEL, learning: DEFAULT_LEARNING_MODEL, prep: PROVISIONAL_PREP_MODEL }),
  sources: z.array(z.enum(SEED_SOURCE_IDS)).default(["notion"]),
  // EPI-7 (BT-5f/T-0191): "Learn from my work", on by default; when off, nothing is recorded (EPI-1).
  // A plain boolean: the string "true" or the number 1 is refused, never coerced.
  learnFromWork: z.boolean().default(true),
  // TRU-4, SET (BT-5i/T-0269, TRD Part N): the most prepare runs the scheduler starts in a day; 0 turns them off.
  // A whole number only: the string "2" is refused, never coerced.
  prepareRunsPerDay: z.int().min(0).max(5).default(DEFAULT_PREPARE_RUNS_PER_DAY),
  // SET-6 (BT-6c/T-0294): the hours between calendar pulls, and "Look people up on the web", on by default.
  calendarIntervalHours: z.int().min(1).max(24).default(PROVISIONAL_CALENDAR_INTERVAL_HOURS),
  webLookup: z.boolean().default(true),
});

export type ZakiSettings = z.output<typeof zakiSettingsSchema>;

// The version 1 schema exactly as BT-1 shipped it, kept frozen so a stored version 1 document is
// still refused for anything version 1 refused (a hand-added compile model included).
const zakiSettingsSchemaV1 = z.strictObject({
  folder: z.string().default(""),
  gatherIntervalHours: z.int().min(1).max(24).default(3),
  models: z
    .strictObject({ gather: z.enum(MODEL_IDS).default(PROVISIONAL_GATHER_MODEL) })
    .default({ gather: PROVISIONAL_GATHER_MODEL }),
  sources: z.array(z.enum(SEED_SOURCE_IDS)).default(["notion"]),
});

// The version 2 schema exactly as BT-2 shipped it, kept frozen for the same reason.
const zakiSettingsSchemaV2 = z.strictObject({
  folder: z.string().default(""),
  gatherIntervalHours: z.int().min(1).max(24).default(3),
  models: z
    .strictObject({
      gather: z.enum(MODEL_IDS).default(PROVISIONAL_GATHER_MODEL),
      compile: z.enum(MODEL_IDS).default(DEFAULT_COMPILE_MODEL),
    })
    .default({ gather: PROVISIONAL_GATHER_MODEL, compile: DEFAULT_COMPILE_MODEL }),
  sources: z.array(z.enum(SEED_SOURCE_IDS)).default(["notion"]),
});

// The version 3 schema exactly as BT-5f shipped it, kept frozen for the same reason (a hand-added learning model
// included).
const zakiSettingsSchemaV3 = z.strictObject({
  folder: z.string().default(""),
  gatherIntervalHours: z.int().min(1).max(24).default(3),
  models: z
    .strictObject({
      gather: z.enum(MODEL_IDS).default(PROVISIONAL_GATHER_MODEL),
      compile: z.enum(MODEL_IDS).default(DEFAULT_COMPILE_MODEL),
    })
    .default({ gather: PROVISIONAL_GATHER_MODEL, compile: DEFAULT_COMPILE_MODEL }),
  sources: z.array(z.enum(SEED_SOURCE_IDS)).default(["notion"]),
  learnFromWork: z.boolean().default(true),
});

// The version 4 schema exactly as BT-5g shipped it, kept frozen for the same reason (a hand-added prepareRunsPerDay
// included).
const zakiSettingsSchemaV4 = z.strictObject({
  folder: z.string().default(""),
  gatherIntervalHours: z.int().min(1).max(24).default(3),
  models: z
    .strictObject({
      gather: z.enum(MODEL_IDS).default(PROVISIONAL_GATHER_MODEL),
      compile: z.enum(MODEL_IDS).default(DEFAULT_COMPILE_MODEL),
      learning: z.enum(MODEL_IDS).default(DEFAULT_LEARNING_MODEL),
    })
    .default({ gather: PROVISIONAL_GATHER_MODEL, compile: DEFAULT_COMPILE_MODEL, learning: DEFAULT_LEARNING_MODEL }),
  sources: z.array(z.enum(SEED_SOURCE_IDS)).default(["notion"]),
  learnFromWork: z.boolean().default(true),
});

// The version 5 schema exactly as BT-5i shipped it, kept frozen for the same reason (a hand-added calendar setting
// included).
const zakiSettingsSchemaV5 = z.strictObject({
  folder: z.string().default(""),
  gatherIntervalHours: z.int().min(1).max(24).default(3),
  models: z
    .strictObject({
      gather: z.enum(MODEL_IDS).default(PROVISIONAL_GATHER_MODEL),
      compile: z.enum(MODEL_IDS).default(DEFAULT_COMPILE_MODEL),
      learning: z.enum(MODEL_IDS).default(DEFAULT_LEARNING_MODEL),
    })
    .default({ gather: PROVISIONAL_GATHER_MODEL, compile: DEFAULT_COMPILE_MODEL, learning: DEFAULT_LEARNING_MODEL }),
  sources: z.array(z.enum(SEED_SOURCE_IDS)).default(["notion"]),
  learnFromWork: z.boolean().default(true),
  prepareRunsPerDay: z.int().min(0).max(5).default(DEFAULT_PREPARE_RUNS_PER_DAY),
});

// Paseo calls this when the stored document's version is older than the definition's, then parses
// the result with zakiSettingsSchema and saves it as version 6 (SET-5, EPI-7, AGT-5, TRU-4, SET-6). The output always
// carries every field added since the stored version itself. A throw leaves the settings invalid.
export function migrateZakiSettings(values: unknown, fromVersion: number): unknown {
  const v5 = migrateToVersion5(values, fromVersion);
  return { ...v5, models: { ...v5.models, prep: PROVISIONAL_PREP_MODEL }, calendarIntervalHours: PROVISIONAL_CALENDAR_INTERVAL_HOURS, webLookup: true };
}

function migrateToVersion5(values: unknown, fromVersion: number): z.output<typeof zakiSettingsSchemaV5> {
  if (fromVersion === 1) {
    const v1 = zakiSettingsSchemaV1.parse(values);
    return { ...v1, models: { ...v1.models, compile: DEFAULT_COMPILE_MODEL, learning: DEFAULT_LEARNING_MODEL }, learnFromWork: true, prepareRunsPerDay: DEFAULT_PREPARE_RUNS_PER_DAY };
  }
  if (fromVersion === 2) {
    const v2 = zakiSettingsSchemaV2.parse(values);
    return { ...v2, models: { ...v2.models, learning: DEFAULT_LEARNING_MODEL }, learnFromWork: true, prepareRunsPerDay: DEFAULT_PREPARE_RUNS_PER_DAY };
  }
  if (fromVersion === 3) {
    const v3 = zakiSettingsSchemaV3.parse(values);
    return { ...v3, models: { ...v3.models, learning: DEFAULT_LEARNING_MODEL }, prepareRunsPerDay: DEFAULT_PREPARE_RUNS_PER_DAY };
  }
  if (fromVersion === 4) {
    const v4 = zakiSettingsSchemaV4.parse(values);
    return { ...v4, prepareRunsPerDay: DEFAULT_PREPARE_RUNS_PER_DAY };
  }
  if (fromVersion === 5) return zakiSettingsSchemaV5.parse(values);
  throw new Error("Zaki settings version " + fromVersion + " cannot be migrated");
}

export const ZAKI_SETTINGS_ID = "zaki";

export const zakiSettings = defineSettings({
  id: ZAKI_SETTINGS_ID,
  scope: "host",
  version: 6,
  schema: zakiSettingsSchema,
  migrate: migrateZakiSettings,
});
