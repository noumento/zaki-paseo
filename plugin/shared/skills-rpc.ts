// The learned skill calls (BT-5h/T-0230: LRN-5, LRN-6). Turn off removes a skill's installed files from the Zaki
// folder's .claude/skills/zaki-{slug}/ and keeps every version; Use version installs version n from
// know-how/skills/{slug}/v{n}/. Approve is T-0229's call (it owns the cards) and installs through the same server
// function. The server handler parses its input with these schemas before acting. Imported by the server and the
// client, so this module imports neither Node nor React Native.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { episodeIdSchema } from "./episode-id";
import { SKILL_CARD_ID_PATTERN } from "./skill-cards";
import { isSkillSlug, isSkillVersionNumber } from "./skills";

/**
 * Why installing, turning off or switching a skill was refused: the skill store's reasons (server/skills/store.ts),
 * then install's own. "not-approved": the version is not recorded in state/skills.json. "name-collision": two of the
 * version's file names are the same name when letter case is ignored. "unexpected-entry": something the plugin did
 * not write (a link, a folder, a file of another name, a file with a second name) where install would write; the
 * refusal names it.
 */
export const SKILL_INSTALL_REFUSALS = [
  "bad-shape",
  "too-large",
  "outside-zaki-folder",
  "not-found",
  "not-a-plain-file",
  "not-a-skill-version",
  "version-exists",
  "not-next",
  "invalid",
  "unreadable",
  "unwritable",
  "not-approved",
  "name-collision",
  "unexpected-entry",
] as const;
export type SkillInstallRefusalReason = (typeof SKILL_INSTALL_REFUSALS)[number];

const skillSlugSchema = z.string().refine(isSkillSlug);

const skillChangeOutputSchema = z.union([
  z.strictObject({ ok: z.literal(true), slug: z.string(), installed: z.number().nullable() }),
  z.strictObject({ ok: z.literal(false), reason: z.literal("settings-invalid") }),
  z.strictObject({
    ok: z.literal(false),
    reason: z.literal("skill-refused"),
    refusal: z.enum(SKILL_INSTALL_REFUSALS),
    /** The entry an "unexpected-entry" refusal names, or null when its name cannot be shown. */
    entry: z.string().nullable().optional(),
  }),
]);
export type SkillChangeOutput = z.infer<typeof skillChangeOutputSchema>;

export const skillsTurnOffRpc = defineRpc({
  name: "skills.turn-off",
  input: z.strictObject({ slug: skillSlugSchema }),
  output: skillChangeOutputSchema,
});

export const skillsUseVersionRpc = defineRpc({
  name: "skills.use-version",
  input: z.strictObject({ slug: skillSlugSchema, version: z.number().refine(isSkillVersionNumber) }),
  output: skillChangeOutputSchema,
});

// The task type page's skill (BT-5h/T-0232: LRN-6, LRN-4). skills.read answers what state/skills.json holds for one
// skill: the installed version, Never, and each version with its approval time and the chats it came from that still
// exist and were not forgotten (the rest only counted). restingOnNothing is true when a version is installed and no
// chat its version came from is left (LRN-6); episodes and restingOnNothing are null when the chats cannot be read.
// skills.allow-drafts turns Never for this kind of work back off (LRN-4); T-0229's card turns it on.
const skillPageVersionSchema = z.strictObject({
  number: z.number().refine(isSkillVersionNumber),
  approvedAt: z.string(),
  /** The live chats this version came from, each by id and title (a title is text from a file: shown as plain text). */
  episodes: z.array(z.strictObject({ id: episodeIdSchema, title: z.string().nullable() })).nullable(),
  /** How many of the chats it came from no longer exist or were forgotten; null when the chats cannot be read. */
  gone: z.number().int().min(0).nullable(),
});

const skillRefusedSchema = z.strictObject({ ok: z.literal(false), reason: z.literal("skill-refused"), refusal: z.enum(SKILL_INSTALL_REFUSALS) });
const skillSettingsInvalidSchema = z.strictObject({ ok: z.literal(false), reason: z.literal("settings-invalid") });

export const skillsReadOutputSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    slug: z.string(),
    /** Null when state/skills.json holds nothing for this skill. */
    skill: z
      .strictObject({
        installed: z.number().nullable(),
        never: z.boolean(),
        versions: z.array(skillPageVersionSchema),
        restingOnNothing: z.boolean().nullable(),
      })
      .nullable(),
  }),
  skillSettingsInvalidSchema,
  skillRefusedSchema,
]);
export type SkillsReadOutput = z.infer<typeof skillsReadOutputSchema>;

export const skillsReadRpc = defineRpc({ name: "skills.read", input: z.strictObject({ slug: skillSlugSchema }), output: skillsReadOutputSchema });

export const skillsAllowDraftsOutputSchema = z.union([z.strictObject({ ok: z.literal(true), slug: z.string() }), skillSettingsInvalidSchema, skillRefusedSchema]);
export type SkillsAllowDraftsOutput = z.infer<typeof skillsAllowDraftsOutputSchema>;

export const skillsAllowDraftsRpc = defineRpc({ name: "skills.allow-drafts", input: z.strictObject({ slug: skillSlugSchema }), output: skillsAllowDraftsOutputSchema });

// The skill cards' calls (BT-5h/T-0247: LRN-4, LRN-5). skills.cards.list answers every waiting card with what Today's
// card shows (T-0231), worked out on the server: the task type page's name, the live chats the draft rests on by title
// (a forgotten or missing chat only counted, as skills.read does), the dry run's chat by title, the files' full text and
// his version. Every text here is text from a file: the screen shows it as plain text (GTH-10). cardDigest binds
// Approve to the card he saw: Approve refuses card-changed when the card's slug, version, files, episodes or digest
// differ from the ones listed. Approve, Not yet and Never each act on one card by its id and remove that card only when
// the act succeeded; cardRemoved false means the act was done but the card could not be removed and still shows.
const cardIdSchema = z.string().regex(SKILL_CARD_ID_PATTERN);
const cardDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);

const cardsUnreadableSchema = z.strictObject({ ok: z.literal(false), reason: z.literal("cards-unreadable") });
const noSuchCardSchema = z.strictObject({ ok: z.literal(false), reason: z.literal("no-such-card") });

export const skillCardViewSchema = z.strictObject({
  id: cardIdSchema,
  slug: z.string(),
  /** The task type page's name; null when the page cannot be read. */
  name: z.string().nullable(),
  version: z.number().refine(isSkillVersionNumber),
  files: z.array(z.strictObject({ name: z.string(), text: z.string() })),
  /** The live chats the draft rests on, by title, and how many are forgotten or gone; both null when the chats cannot be read. */
  episodes: z.strictObject({
    live: z.array(z.strictObject({ id: episodeIdSchema, title: z.string().nullable() })).nullable(),
    gone: z.number().int().min(0).nullable(),
  }),
  /**
   * The dry run's chat and the deliverable it wrote. When that chat is forgotten or gone (Forget is a promise to him),
   * its title, the output and his version are null and dryRunForgotten is true; when the chats cannot be read, they are
   * null too and dryRunForgotten is null ("cannot tell"). The card can still be acted on.
   */
  dryRun: z.strictObject({ episode: z.strictObject({ id: episodeIdSchema, title: z.string().nullable() }), output: z.string().nullable() }),
  hisVersion: z.string().nullable(),
  dryRunForgotten: z.boolean().nullable(),
  createdAt: z.string(),
  /** What Approve must send back: the SHA-256 of the card's slug, version, files, episodes and digest. */
  cardDigest: cardDigestSchema,
});
export type SkillCardView = z.infer<typeof skillCardViewSchema>;

export const skillCardsListOutputSchema = z.union([
  z.strictObject({ ok: z.literal(true), cards: z.array(skillCardViewSchema) }),
  skillSettingsInvalidSchema,
  cardsUnreadableSchema,
]);
export type SkillCardsListOutput = z.infer<typeof skillCardsListOutputSchema>;

export const skillCardsListRpc = defineRpc({ name: "skills.cards.list", input: z.strictObject({}), output: skillCardsListOutputSchema });

export const skillsApproveOutputSchema = z.union([
  z.strictObject({ ok: z.literal(true), slug: z.string(), installed: z.number().nullable(), cardRemoved: z.boolean() }),
  skillSettingsInvalidSchema,
  cardsUnreadableSchema,
  noSuchCardSchema,
  z.strictObject({ ok: z.literal(false), reason: z.literal("card-changed") }),
  /** The chats (or the list of forgotten ones) cannot be read, so the chats a version rests on cannot be told: nothing is recorded. */
  z.strictObject({ ok: z.literal(false), reason: z.literal("chats-unreadable") }),
  z.strictObject({
    ok: z.literal(false),
    reason: z.literal("skill-refused"),
    refusal: z.enum(SKILL_INSTALL_REFUSALS),
    /** The entry an "unexpected-entry" refusal names, or null when its name cannot be shown. */
    entry: z.string().nullable().optional(),
  }),
]);
export type SkillsApproveOutput = z.infer<typeof skillsApproveOutputSchema>;

export const skillsApproveRpc = defineRpc({
  name: "skills.approve",
  input: z.strictObject({ id: cardIdSchema, cardDigest: cardDigestSchema }),
  output: skillsApproveOutputSchema,
});

/** Why Not yet's corrections entry was not written: his line over 1,000 characters, a slug that is not a task type's, or the corrections file's own refusals. */
export const SKILL_NOT_YET_REFUSALS = ["too-long", "bad-shape", "corrections-file-unusable", "corrections-file-unclear", "unwritable"] as const;

export const skillCardsNotYetOutputSchema = z.union([
  z.strictObject({ ok: z.literal(true), slug: z.string(), cardRemoved: z.boolean() }),
  skillSettingsInvalidSchema,
  cardsUnreadableSchema,
  noSuchCardSchema,
  z.strictObject({ ok: z.literal(false), reason: z.literal("not-recorded"), refusal: z.enum(SKILL_NOT_YET_REFUSALS) }),
]);
export type SkillCardsNotYetOutput = z.infer<typeof skillCardsNotYetOutputSchema>;

export const skillCardsNotYetRpc = defineRpc({
  name: "skills.cards.not-yet",
  /** His words: optional (empty records Not yet alone); over 1,000 characters is refused with a reason, not here. */
  input: z.strictObject({ id: cardIdSchema, words: z.string().max(100_000) }),
  output: skillCardsNotYetOutputSchema,
});

export const skillCardsNeverOutputSchema = z.union([
  z.strictObject({ ok: z.literal(true), slug: z.string(), cardRemoved: z.boolean() }),
  skillSettingsInvalidSchema,
  cardsUnreadableSchema,
  noSuchCardSchema,
  skillRefusedSchema,
]);
export type SkillCardsNeverOutput = z.infer<typeof skillCardsNeverOutputSchema>;

export const skillCardsNeverRpc = defineRpc({ name: "skills.cards.never", input: z.strictObject({ id: cardIdSchema }), output: skillCardsNeverOutputSchema });
