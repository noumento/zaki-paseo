import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { MODEL_CHOICES, type ModelId, type ZakiSettings, zakiSettings } from "../shared/settings";
import { withCalendarInterval, withPrepModel, withWebLookup } from "./settings-draft";
import { CALENDAR_INTERVAL, intervalOptions, LEARN_FROM_WORK, LEARNING_MODEL, PREP_MODEL, PREPARE_RUNS_PER_DAY, prepareRunsOptions, WEB_LOOKUP } from "./settings-labels";

const INTERVAL_OPTIONS = intervalOptions();

const PREPARE_RUNS_OPTIONS = prepareRunsOptions();

const MODEL_OPTIONS = MODEL_CHOICES.map((choice) => ({ value: choice.id as ModelId, label: choice.label }));

export function ZakiSettingsScreen(_props: PluginSurfaceProps) {
  const settings = useSettings(zakiSettings);
  const saved = settings.status === "ready" ? settings.values : null;
  const [draft, setDraft] = useState<ZakiSettings | null>(saved);

  useEffect(() => {
    setDraft(saved);
  }, [settings.status === "ready" ? settings.revision : null]);

  if (settings.status === "loading") {
    return (
      <SettingsSection title="Zaki">
        <SettingsRow label="Loading settings..." />
      </SettingsSection>
    );
  }
  if (settings.status !== "ready" || draft === null) {
    return (
      <SettingsSection title="Zaki">
        <SettingsCard>
          <SettingsRow label="The settings could not be read" error={settings.status === "ready" ? null : settings.error} />
          <SettingsAction label="Restore the defaults" actionLabel="Reset" onPress={() => void settings.reset()} />
        </SettingsCard>
      </SettingsSection>
    );
  }

  const revision = settings.revision;
  return (
    <SettingsSection title="Zaki">
      <SettingsCard>
        <SettingsInput
          key={"folder-" + revision}
          label="Zaki folder"
          hint="Leave blank to use a folder named Zaki in your home folder."
          initialValue={draft.folder}
          placeholder="Zaki in your home folder"
          onChangeText={(folder) => setDraft({ ...draft, folder })}
        />
        <SettingsSelect
          label="Gather interval"
          value={String(draft.gatherIntervalHours)}
          options={INTERVAL_OPTIONS}
          onValueChange={(value) => setDraft({ ...draft, gatherIntervalHours: Number(value) })}
        />
        <SettingsSelect
          label="Gather model"
          value={draft.models.gather}
          options={MODEL_OPTIONS}
          onValueChange={(gather) => setDraft({ ...draft, models: { ...draft.models, gather } })}
        />
        <SettingsSelect
          label="Compile model"
          value={draft.models.compile}
          options={MODEL_OPTIONS}
          onValueChange={(compile) => setDraft({ ...draft, models: { ...draft.models, compile } })}
        />
        <SettingsSelect
          label={LEARNING_MODEL.label}
          hint={LEARNING_MODEL.hint}
          value={draft.models.learning}
          options={MODEL_OPTIONS}
          onValueChange={(learning) => setDraft({ ...draft, models: { ...draft.models, learning } })}
        />
        <SettingsSwitch
          label={LEARN_FROM_WORK.label}
          hint={LEARN_FROM_WORK.hint}
          value={draft.learnFromWork}
          onValueChange={(learnFromWork) => setDraft({ ...draft, learnFromWork })}
        />
        <SettingsSelect
          label={PREPARE_RUNS_PER_DAY.label}
          hint={PREPARE_RUNS_PER_DAY.hint}
          value={String(draft.prepareRunsPerDay)}
          options={PREPARE_RUNS_OPTIONS}
          onValueChange={(value) => setDraft({ ...draft, prepareRunsPerDay: Number(value) })}
        />
        <SettingsSelect
          label={CALENDAR_INTERVAL.label}
          hint={CALENDAR_INTERVAL.hint}
          value={String(draft.calendarIntervalHours)}
          options={INTERVAL_OPTIONS}
          onValueChange={(value) => setDraft(withCalendarInterval(draft, value))}
        />
        <SettingsSelect
          label={PREP_MODEL.label}
          hint={PREP_MODEL.hint}
          value={draft.models.prep}
          options={MODEL_OPTIONS}
          onValueChange={(prep) => setDraft(withPrepModel(draft, prep))}
        />
        <SettingsSwitch
          label={WEB_LOOKUP.label}
          hint={WEB_LOOKUP.hint}
          value={draft.webLookup}
          onValueChange={(webLookup) => setDraft(withWebLookup(draft, webLookup))}
        />
        <SettingsAction
          label="Save changes"
          error={settings.saveError}
          actionLabel={settings.saving ? "Saving..." : "Save"}
          disabled={settings.saving}
          onPress={() => void settings.save(draft, revision)}
        />
        <SettingsAction label="Restore the defaults" actionLabel="Reset" disabled={settings.saving} onPress={() => void settings.reset()} />
      </SettingsCard>
    </SettingsSection>
  );
}
