// The skill approval cards (BT-5h/T-0229: LRN-1, LRN-3, LRN-4). After a learning run that kept a skill draft, the
// plugin runs one dry run of it on a past episode (T-0242) and keeps the result as a card in state/skill-cards.json,
// written only by the plugin, like the task type proposals. A card holds the draft's rendered files (T-0221), the
// version it would become, the episodes it rests on, the digest of the task type's Judgement calls and His usual
// corrections when it was drafted (T-0222), the dry run's output and his own version from that episode's outcome.
// The file also keeps, per task type, when a draft was last tried, for the one-card-a-night rule and the 7-day
// spacing of the skill redraft rule. The card calls (list, Not yet, Never, Approve) are T-0247's; Today's card is
// T-0231's. Imported by both halves: no Node and no React Native here.
import { z } from "zod";
import { episodeIdSchema } from "./episode-id";
import { isSkillFileName, isSkillSlug, isSkillVersionNumber } from "./skills";

/** The state file's name inside state/. */
export const SKILL_CARDS_FILE = "skill-cards.json";
/** LRN-4: the fixed line a card shows when no note he sent was found for the dry run's episode. */
export const NO_SENT_VERSION = "No sent version was found.";
/** His version is cut to at most this many UTF-8 bytes (the dry run's own output cap). */
export const MAX_HIS_VERSION_BYTES = 64 * 1024;
/** A card's id: "sc-" and 16 lowercase hex digits. */
export const SKILL_CARD_ID_PATTERN = /^sc-[0-9a-f]{16}$/;

const isoTime = z.string().datetime({ offset: false });
const slugSchema = z.string().refine(isSkillSlug);

export const skillCardSchema = z.strictObject({
  id: z.string().regex(SKILL_CARD_ID_PATTERN),
  slug: slugSchema,
  /** The version Approve would write: the highest approved version plus one, or 1. */
  version: z.number().refine(isSkillVersionNumber),
  /** T-0221's rendered files, exactly as checkSkillDraft answered them. */
  files: z.array(z.strictObject({ name: z.string().refine(isSkillFileName), text: z.string() })).min(1),
  /** The episodes the draft rests on. */
  episodes: z.array(episodeIdSchema).min(1),
  /** T-0222's skillSectionsDigest of the task type page when the card was made. */
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  /** The dry run (LRN-3): the episode it ran on and the deliverable it wrote, as text. */
  dryRun: z.strictObject({ episode: episodeIdSchema, output: z.string() }),
  /** His own text from the note the episode's outcome rests on, or NO_SENT_VERSION. */
  hisVersion: z.string(),
  createdAt: isoTime,
});
export type SkillCard = z.infer<typeof skillCardSchema>;

export const skillCardsFileSchema = z.strictObject({
  schema: z.literal(1),
  cards: z.array(skillCardSchema),
  /** Per task type slug, when a draft was last tried (a card made or a dry run that gave none). */
  drafted: z.record(slugSchema, isoTime),
});
export type SkillCardsFile = z.infer<typeof skillCardsFileSchema>;

export const EMPTY_SKILL_CARDS: SkillCardsFile = { schema: 1, cards: [], drafted: {} };
