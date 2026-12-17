// The trust-raise cards (BT-5i/T-0257: TRU-1, TRU-6, DRM-3). After a learning run, each trust proposal the check kept
// and the cards store judged (one step above the page's level, not dismissed in the last 30 days, no card waiting for
// that kind of work) becomes a card in state/trust-cards.json, written only by the plugin (server/trust/cards.ts). A card
// holds the level it shows (from), the level it proposes (to) and the episodes it rests on; how much he changed in each
// episode is read from the episode file when the card is listed, never kept here and never taken from the result file.
// He accepts a card (the level is set through the task type store's setTrust) or dismisses it, which hides a proposal
// for the same kind of work and level for 30 days. Imported by both halves: no Node and no React Native here.
import { z } from "zod";
import { episodeIdSchema } from "./episode-id";
import { isTaskTypeSlug, TASK_TYPE_TRUST_LEVELS } from "./task-types";

/** The state file's name inside state/. */
export const TRUST_CARDS_FILE = "trust-cards.json";
/** A card's id: "tc-" and 16 lowercase hex digits. */
export const TRUST_CARD_ID_PATTERN = /^tc-[0-9a-f]{16}$/;
/** TRU-1 (the ticket): a dismissed proposal for the same kind of work and level is not shown again for this many days. */
export const TRUST_DISMISS_DAYS = 30;
/** The most dismissals kept; past it the oldest goes. Each is pruned 30 days after it was made. */
export const MAX_TRUST_DISMISSALS = 500;
/** The most episodes a card cites (the result's cap). */
export const MAX_TRUST_CARD_EPISODES = 25;

export type TrustLevel = (typeof TASK_TYPE_TRUST_LEVELS)[number];

/** The level one step above `level`, or null at the top. */
export function nextTrustLevel(level: TrustLevel): TrustLevel | null {
  const at = TASK_TYPE_TRUST_LEVELS.indexOf(level);
  return at >= 0 && at + 1 < TASK_TYPE_TRUST_LEVELS.length ? TASK_TYPE_TRUST_LEVELS[at + 1] : null;
}

const isoTime = z.string().datetime({ offset: false });
const slugSchema = z.string().refine(isTaskTypeSlug);
const levelSchema = z.enum(TASK_TYPE_TRUST_LEVELS);

export const trustCardIdSchema = z.string().regex(TRUST_CARD_ID_PATTERN);

export const trustCardSchema = z
  .strictObject({
    id: trustCardIdSchema,
    slug: slugSchema,
    /** The page's level when the card was made: the level the card shows. */
    from: levelSchema,
    /** The level the card proposes: exactly one above `from`. */
    to: levelSchema,
    /** The episodes it rests on: closed, live and of this kind of work when the card was made. */
    episodes: z.array(episodeIdSchema).min(1).max(MAX_TRUST_CARD_EPISODES),
    createdAt: isoTime,
  })
  .refine((card) => nextTrustLevel(card.from) === card.to);
export type TrustCard = z.infer<typeof trustCardSchema>;

export const trustDismissalSchema = z.strictObject({ slug: slugSchema, level: levelSchema, at: isoTime });
export type TrustDismissal = z.infer<typeof trustDismissalSchema>;

export const trustCardsFileSchema = z.strictObject({
  schema: z.literal(1),
  cards: z.array(trustCardSchema),
  dismissed: z.array(trustDismissalSchema).max(MAX_TRUST_DISMISSALS),
});
export type TrustCardsFile = z.infer<typeof trustCardsFileSchema>;

export const EMPTY_TRUST_CARDS: TrustCardsFile = { schema: 1, cards: [], dismissed: [] };
