// SET-6 (BT-6c/T-0296): what each calendar row on Zaki's settings screen changes in the draft that Save stores.
import type { ModelId, ZakiSettings } from "../shared/settings";

export const withCalendarInterval = (draft: ZakiSettings, value: string): ZakiSettings => ({ ...draft, calendarIntervalHours: Number(value) });
export const withPrepModel = (draft: ZakiSettings, prep: ModelId): ZakiSettings => ({ ...draft, models: { ...draft.models, prep } });
export const withWebLookup = (draft: ZakiSettings, webLookup: boolean): ZakiSettings => ({ ...draft, webLookup });
