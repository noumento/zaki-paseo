/**
 * The episode id and month shapes (TRD Part K, EPI-3 and EPI-4). An episode id is plugin-made:
 * "e-" and 12 lowercase hex digits, like task ids. An episode lives at
 * episodes/{YYYY-MM}/{episode id}.md, the month from the episode's start.
 */
import { z } from "zod";

export const EPISODE_ID_PATTERN = /^e-[0-9a-f]{12}$/;
export const episodeIdSchema = z.string().regex(EPISODE_ID_PATTERN);

export const EPISODE_MONTH_PATTERN = /^[0-9]{4}-(0[1-9]|1[0-2])$/;

export function isEpisodeId(value: string): boolean {
  return EPISODE_ID_PATTERN.test(value);
}

export function isEpisodeMonth(value: string): boolean {
  return EPISODE_MONTH_PATTERN.test(value);
}
