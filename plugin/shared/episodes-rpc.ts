// BT-5f/T-0195 (EPI-7, EPI-4): the calls behind "What Zaki learns from": list his episodes, read one, and
// forget a chat; T-0218 adds removing one history episode. Each input is checked by shape here and parsed at the handler before any file is touched: an
// episode id is the plugin's own shape (never a path), a session id is the shape task files accept. A list row
// carries only id, title, date, kind, task type and session id, never an episode's text. Imported by the server
// and the client, so this module imports neither Node nor React Native.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { episodeIdSchema } from "./episode-id";
import { EPISODE_CAPS, EPISODE_KINDS, PASEO_ID_PATTERN } from "./episodes";

/** The most rows one list answer carries, the newest. */
export const EPISODES_LIST_CAP = 500;
/** The most characters of one episode's text a read answers (the store refuses a file over 2 MiB). */
export const MAX_EPISODE_TEXT_CHARS = 2 * 1024 * 1024;

/** A Paseo session id, as an episode's frontmatter and a task file accept it. */
export const episodeSessionIdSchema = z.string().regex(PASEO_ID_PATTERN);

const count = z.number().int().nonnegative();

/** One episode as the list shows it. */
export const episodeRowSchema = z.strictObject({
  id: episodeIdSchema,
  title: z
    .string()
    .refine((title) => Array.from(title).length <= EPISODE_CAPS.titleChars)
    .nullable(),
  /** When the episode started. */
  date: z.iso.datetime(),
  kind: z.enum(EPISODE_KINDS),
  /** Empty until the learning run (Part L) fills it. */
  taskType: z.null(),
  /** The chat behind the episode; null only for a history episode, which has none (TTY-6). */
  sessionId: episodeSessionIdSchema.nullable(),
})
  // As the episode itself: a history row, and only a history row, has no chat (T-0218).
  .refine((row) => (row.sessionId === null) === (row.kind === "history"));
export type EpisodeRow = z.infer<typeof episodeRowSchema>;

export const EPISODES_LIST_REFUSALS = ["settings-invalid", "unreadable"] as const;

export const episodesListOutputSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    /** Whether "Learn from my work" is on. */
    learnFromWork: z.boolean(),
    /** Newest first, at most EPISODES_LIST_CAP. */
    episodes: z.array(episodeRowSchema).max(EPISODES_LIST_CAP),
    /** Entries in episodes/ that are not a readable episode, as a count only. */
    unreadable: count,
    /** Whether older episodes were left out by the cap. */
    more: z.boolean(),
  }),
  // Settings that cannot be read report recording as off (fail closed).
  z.strictObject({ ok: z.literal(false), reason: z.enum(EPISODES_LIST_REFUSALS), learnFromWork: z.boolean() }),
]);
export type EpisodesListOutput = z.output<typeof episodesListOutputSchema>;

export const episodesListRpc = defineRpc({
  name: "episodes.list",
  input: z.strictObject({}),
  output: episodesListOutputSchema,
});

export const EPISODES_READ_REFUSALS = ["settings-invalid", "not-found", "unreadable"] as const;

export const episodesReadOutputSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), text: z.string().max(MAX_EPISODE_TEXT_CHARS) }),
  z.strictObject({ ok: z.literal(false), reason: z.enum(EPISODES_READ_REFUSALS) }),
]);
export type EpisodesReadOutput = z.output<typeof episodesReadOutputSchema>;

export const episodesReadRpc = defineRpc({
  name: "episodes.read",
  input: z.strictObject({ id: episodeIdSchema }),
  output: episodesReadOutputSchema,
});

/**
 * Why a forget answered no counts: the settings; the forgotten-chats file cannot be read, is full, or could not
 * be written (each deletes nothing); or the episodes could not be listed after the chat was already forgotten.
 */
export const EPISODES_FORGET_REFUSALS = ["settings-invalid", "forget-list-unreadable", "forget-list-full", "unwritable", "unreadable"] as const;

export const episodesForgetOutputSchema = z.discriminatedUnion("ok", [
  /** The chat is forgotten; `notDeleted` of its episodes could not be deleted, and Forget again finishes them. */
  z.strictObject({ ok: z.literal(true), deleted: count, notDeleted: count }),
  z.strictObject({ ok: z.literal(false), reason: z.enum(EPISODES_FORGET_REFUSALS) }),
]);
export type EpisodesForgetOutput = z.output<typeof episodesForgetOutputSchema>;

export const episodesForgetRpc = defineRpc({
  name: "episodes.forget",
  input: z.strictObject({ sessionId: episodeSessionIdSchema }),
  output: episodesForgetOutputSchema,
});

/**
 * BT-5g/T-0218 (EPI-7, TTY-6): Remove deletes one history episode, by id. It refuses a chat's episode (Forget acts on
 * chats) with not-history, and an episode the list does not find with not-found.
 */
export const EPISODES_REMOVE_REFUSALS = ["settings-invalid", "not-found", "not-history", "unreadable", "unwritable"] as const;

export const episodesRemoveOutputSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), reason: z.enum(EPISODES_REMOVE_REFUSALS) }),
]);
export type EpisodesRemoveOutput = z.output<typeof episodesRemoveOutputSchema>;

export const episodesRemoveRpc = defineRpc({
  name: "episodes.remove",
  input: z.strictObject({ id: episodeIdSchema }),
  output: episodesRemoveOutputSchema,
});
