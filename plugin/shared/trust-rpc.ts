// The trust-raise card calls (BT-5i/T-0257: TRU-1, TRU-6). List the cards with each episode's stored edit measure,
// Accept one (the level is set through the task type store's setTrust, bound to the card's kind of work, the level it
// shows and the level it proposes), or Dismiss one. Today's card is T-0260's. The server handler parses its input with
// these schemas before acting. Imported by the server and the client, so this module imports neither Node nor React Native.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { episodeIdSchema } from "./episode-id";
import { TASK_TYPE_STORE_REFUSALS } from "./task-types-rpc";
import { taskTypeSlugSchema, TASK_TYPE_TRUST_LEVELS } from "./task-types";
import { trustCardIdSchema } from "./trust-cards";

const levelSchema = z.enum(TASK_TYPE_TRUST_LEVELS);
const settingsInvalid = z.strictObject({ ok: z.literal(false), reason: z.literal("settings-invalid") });
const cardsUnreadable = z.strictObject({ ok: z.literal(false), reason: z.literal("cards-unreadable") });
const noSuchCard = z.strictObject({ ok: z.literal(false), reason: z.literal("no-such-card") });

/** One episode a card rests on, as the list shows it: its title and the edit measure stored on it (LRN-9 (2)), or null. */
export const trustCardEpisodeSchema = z.strictObject({ id: episodeIdSchema, title: z.string().nullable(), editMeasure: z.number().min(0).max(1).nullable() });

export const trustCardViewSchema = z.strictObject({
  id: trustCardIdSchema,
  slug: z.string(),
  /** The kind of work's name, or null when its page cannot be read. */
  name: z.string().nullable(),
  /** The level the card shows, and the level it proposes. */
  from: levelSchema,
  to: levelSchema,
  /** The page's level now, or null when its page cannot be read; Accept refuses when it is not `from`. */
  levelNow: levelSchema.nullable(),
  /** The episodes still there and not forgotten, and how many are not; both null when that cannot be told. */
  episodes: z.union([
    z.strictObject({ live: z.array(trustCardEpisodeSchema), gone: z.number().int().nonnegative() }),
    z.strictObject({ live: z.null(), gone: z.null() }),
  ]),
  createdAt: z.string(),
});
export type TrustCardView = z.infer<typeof trustCardViewSchema>;

export const trustCardsListOutputSchema = z.union([z.strictObject({ ok: z.literal(true), cards: z.array(trustCardViewSchema) }), settingsInvalid, cardsUnreadable]);
export type TrustCardsListOutput = z.infer<typeof trustCardsListOutputSchema>;
export const trustCardsListRpc = defineRpc({ name: "trust.cards.list", input: z.strictObject({}), output: trustCardsListOutputSchema });

/** Why Accept refused before anything was written. */
export const TRUST_ACCEPT_REFUSALS = ["card-changed", "type-off", "level-moved", "too-few-episodes", "chats-unreadable"] as const;

export const trustCardsAcceptOutputSchema = z.union([
  z.strictObject({ ok: z.literal(true), slug: z.string(), trust: levelSchema, cardRemoved: z.boolean() }),
  settingsInvalid,
  cardsUnreadable,
  noSuchCard,
  ...TRUST_ACCEPT_REFUSALS.map((reason) => z.strictObject({ ok: z.literal(false), reason: z.literal(reason) })),
  /** The task type store refused the page (read or write), by its own reason. */
  z.strictObject({ ok: z.literal(false), reason: z.literal("page-refused"), refusal: z.enum(TASK_TYPE_STORE_REFUSALS) }),
]);
export type TrustCardsAcceptOutput = z.infer<typeof trustCardsAcceptOutputSchema>;
export const trustCardsAcceptRpc = defineRpc({
  name: "trust.cards.accept",
  /** Bound to the card he saw: its kind of work, the level it showed and the level it proposed. */
  input: z.strictObject({ id: trustCardIdSchema, slug: taskTypeSlugSchema, from: levelSchema, to: levelSchema }),
  output: trustCardsAcceptOutputSchema,
});

export const trustCardsDismissOutputSchema = z.union([
  z.strictObject({ ok: z.literal(true), slug: z.string(), cardRemoved: z.literal(true) }),
  settingsInvalid,
  cardsUnreadable,
  noSuchCard,
  z.strictObject({ ok: z.literal(false), reason: z.literal("unwritable") }),
]);
export type TrustCardsDismissOutput = z.infer<typeof trustCardsDismissOutputSchema>;
export const trustCardsDismissRpc = defineRpc({ name: "trust.cards.dismiss", input: z.strictObject({ id: trustCardIdSchema }), output: trustCardsDismissOutputSchema });
