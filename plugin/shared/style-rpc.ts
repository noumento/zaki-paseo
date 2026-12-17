// STY-4 (BT-5h/T-0234): How you work reads his style file and the people files. `style.read` answers the style
// file's three learned sections as parsed, with LF line endings (or null when there is none yet), the slugs of the people files present
// and a count of every other entry in the people folder, never named. `style.person.read` answers one people file's
// text by its slug, checked here by the people-file slug rule and again by the store before any path is built. A
// refusal carries the store's reason code only, never a path or a raw message; the screen words it (T-0245).
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { isStylePersonSlug, isStyleSectionText } from "./style";

/** The style store's refusal reasons (server/style/store.ts STYLE_REFUSALS; a test pins the two lists equal). */
export const STYLE_STORE_REFUSALS = [
  "bad-shape",
  "invalid",
  "outside-zaki-folder",
  "not-found",
  "not-a-plain-file",
  "too-large",
  "not-a-style-file",
  "no-person-page",
  "too-many-people",
  "index-out-of-date",
  "unreadable",
  "unwritable",
] as const;
export type StyleStoreRefusal = (typeof STYLE_STORE_REFUSALS)[number];

export const stylePersonSlugSchema = z.string().refine(isStylePersonSlug);
const sectionText = z.string().refine(isStyleSectionText);

const settingsInvalid = z.strictObject({ ok: z.literal(false), reason: z.literal("settings-invalid") });
const styleRefused = z.strictObject({ ok: z.literal(false), reason: z.literal("style-refused"), refusal: z.enum(STYLE_STORE_REFUSALS) });

export const styleReadRpc = defineRpc({
  name: "style.read",
  input: z.strictObject({}),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      /** Null when there is no style file yet. */
      style: z
        .strictObject({
          sections: z.strictObject({ "Base voice": sectionText, Audiences: sectionText, Channels: sectionText }),
          people: z.array(stylePersonSlugSchema),
        })
        .nullable(),
      /** Entries of the people folder that are not a people file Zaki can read, never named. */
      unparsed: z.number().int().min(0),
    }),
    settingsInvalid,
    styleRefused,
  ]),
});
export type StyleReadOutput = z.output<typeof styleReadRpc.output>;

export const stylePersonReadRpc = defineRpc({
  name: "style.person.read",
  input: z.strictObject({ slug: stylePersonSlugSchema }),
  output: z.union([z.strictObject({ ok: z.literal(true), slug: stylePersonSlugSchema, text: sectionText }), settingsInvalid, styleRefused]),
});
export type StylePersonReadOutput = z.output<typeof stylePersonReadRpc.output>;
