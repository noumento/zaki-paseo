// The ontology file's shape and rules (BT-5/T-0110: ONB-1, ONB-2; TRD Part G global parameters).
// The ontology file, state/ontology.json, holds his accepted custom types and is written only by the
// plugin. A custom type names a folder under wiki/ that the compile may write in, so every rule here
// fails closed: one invalid entry makes the whole file invalid, and the reader then answers the
// default types only. Imported by server and client, so this module imports neither Node nor React Native.
import { z } from "zod";
import { WINDOWS_RESERVED_NAMES } from "./gather";

/**
 * The default types' headings on the Zaki screen (ONB-5), by id, in the defaults' order. Shared code
 * cannot see the server's default list, so a server test pins these keys to it by equality.
 */
export const DEFAULT_TYPE_HEADINGS: Readonly<Record<string, string>> = {
  person: "People",
  company: "Companies",
  project: "Projects",
  meeting: "Meetings",
  topic: "Topics",
  decision: "Decisions",
};

/** BT-5c/T-0139 (UI-14 step 3): the two default types first run counts, by id (keys of DEFAULT_TYPE_HEADINGS). */
export const COUNTED_TYPES = { people: "person", companies: "company" } as const;

/** Why the custom-type writer (server/ontology/write.ts) refused an add; a server test pins it to the writer's type. */
export const ADD_TYPE_REFUSALS = [
  "invalid-id",
  "reserved-id",
  "exists",
  "bad-heading",
  "bad-description",
  "too-many",
  "ontology-unreadable",
  "folder-blocked",
  "page-blocked",
] as const;

/** At most this many custom types (Part G). */
export const MAX_CUSTOM_TYPES = 6;
export const TYPE_ID_MIN_CHARS = 2;
export const TYPE_ID_MAX_CHARS = 30;
export const TYPE_HEADING_MAX_CHARS = 40;
export const TYPE_DESCRIPTION_MAX_CHARS = 200;
/** Ids that name a fixed brain file or a file Claude Code loads as instructions, refused in any letter case (ONB-2). */
export const RESERVED_TYPE_IDS: readonly string[] = ["claude", "agents", "more", "duplicates", "index"];
/** The ontology file's name inside the Zaki folder's state/ folder. */
export const ONTOLOGY_FILE = "ontology.json";
/** What the reader found: no file (the defaults), a valid file, or a file it could not use (the defaults). */
export const ONTOLOGY_STATUSES = ["no-file", "valid", "unreadable"] as const;
export const ontologyStatusSchema = z.enum(ONTOLOGY_STATUSES);
export type OntologyStatus = z.infer<typeof ontologyStatusSchema>;

// Lower-case letters and digits, single hyphens between them, starting with a letter.
const TYPE_ID_PATTERN = /^[a-z](?:[a-z0-9]|-(?=[a-z0-9]))*$/;

/** The type-id shape: 2 to 30 lower-case letters, digits and single hyphens, a letter first, no hyphen last. */
export function isTypeIdShape(id: string): boolean {
  return id.length >= TYPE_ID_MIN_CHARS && id.length <= TYPE_ID_MAX_CHARS && TYPE_ID_PATTERN.test(id);
}

/** True for a reserved id or a Windows device name, in any letter case. */
export function isReservedTypeId(id: string): boolean {
  return RESERVED_TYPE_IDS.includes(id.toLowerCase()) || WINDOWS_RESERVED_NAMES.includes(id.toUpperCase());
}

// Every control character (line feed, carriage return, tab, NEL among them) and the Unicode line and
// paragraph separators: a heading or description is one line (ONB-2, stricter than its words: T-0110 Q5).
const NOT_ONE_LINE = /[\p{Cc}\u2028\u2029]/u;

/** One line of text that is not blank and has at most maxChars characters. */
export function isOneLineText(text: string, maxChars: number): boolean {
  return !NOT_ONE_LINE.test(text) && text.trim() !== "" && Array.from(text).length <= maxChars;
}

const typeId = z.string().refine((id) => isTypeIdShape(id) && !isReservedTypeId(id));

/** One custom type as the ontology file holds it. */
export const customTypeSchema = z.strictObject({
  id: typeId,
  heading: z.string().refine((text) => isOneLineText(text, TYPE_HEADING_MAX_CHARS)),
  description: z.string().refine((text) => isOneLineText(text, TYPE_DESCRIPTION_MAX_CHARS)),
});
export type CustomType = z.infer<typeof customTypeSchema>;

/** The ontology file: `{ "schema": 1, "types": [...] }`, custom types in the order he accepted them. */
export const ontologyFileSchema = z
  .strictObject({ schema: z.literal(1), types: z.array(customTypeSchema).max(MAX_CUSTOM_TYPES) })
  .refine((file) => new Set(file.types.map((type) => type.id.toLowerCase())).size === file.types.length);
export type OntologyFile = z.infer<typeof ontologyFileSchema>;

export type CustomTypesCheck = { ok: true; types: CustomType[] } | { ok: false };

/**
 * Checks a parsed ontology file against every ONB-2 rule, the default ids included (any letter case).
 * Any failure refuses the whole file: never part of the list.
 */
export function parseOntologyFile(value: unknown, defaultIds: readonly string[]): CustomTypesCheck {
  const parsed = ontologyFileSchema.safeParse(value);
  if (!parsed.success) return { ok: false };
  const defaults = new Set(defaultIds.map((id) => id.toLowerCase()));
  if (parsed.data.types.some((type) => defaults.has(type.id.toLowerCase()))) return { ok: false };
  return { ok: true, types: parsed.data.types };
}
