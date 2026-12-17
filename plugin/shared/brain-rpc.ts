// The brain view's RPCs (BT-2/T-0061: BRV-1, BRV-2). The client asks for the pages of one type, or
// for one page by type and page name; the server parses this input again at its handler before any
// path is built. The schema checks only the type's SHAPE (shared code cannot see the server's type
// list); the server checks that the type is in its type list (ONB-1) before any lookup.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { brainHealthSchema } from "./brain-health";
import { isPageName } from "./brain-names";
import { isOneLineText, ontologyStatusSchema, TYPE_HEADING_MAX_CHARS } from "./ontology";

/** A type names a folder under wiki/, so it has a page name's shape without the .md: no separator, no dot. */
export const isBrainTypeShape = (type: string): boolean => isPageName(type + ".md");

const brainType = z.string().refine(isBrainTypeShape);
const pageName = z.string().refine(isPageName);

/**
 * Refusals as fixed codes: none carries a path. "unreadable" carries only the system error code.
 * "settings-invalid" carries no message, because setup's folder messages name folders (T-0061 Q2):
 * the screen points the user to Setup instead.
 */
export const BRAIN_REFUSALS = [
  "settings-invalid",
  "invalid-name",
  "unknown-type",
  "outside-type-folder",
  "not-found",
  "not-a-file",
] as const;

const refusal = z.strictObject({ ok: z.literal(false), reason: z.enum(BRAIN_REFUSALS) });
const unreadable = z.strictObject({
  ok: z.literal(false),
  reason: z.literal("unreadable"),
  code: z.string().regex(/^[A-Z0-9_]{1,40}$|^error$/),
});

export const brainPagesListRpc = defineRpc({
  name: "brain.pages.list",
  input: z.strictObject({ type: brainType }),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      type: z.string(),
      /** Pages that read whole and parse: their name, title and the first line of their summary. */
      pages: z.array(
        z.strictObject({ name: z.string().refine(isPageName), title: z.string(), firstSummaryLine: z.string() }),
      ),
      /** Every other entry in the type folder: counted, never named. */
      others: z.number().int().nonnegative(),
    }),
    refusal,
    unreadable,
  ]),
});

export const brainPageReadRpc = defineRpc({
  name: "brain.page.read",
  input: z.strictObject({ type: brainType, name: pageName }),
  output: z.union([
    z.strictObject({ ok: z.literal(true), text: z.string(), truncated: z.boolean() }),
    refusal,
    unreadable,
  ]),
});

/** The possible duplicates, wiki/duplicates.md (BRV-3, T-0062): read-only, no input; the server fixes the file. */
export const brainDuplicatesReadRpc = defineRpc({
  name: "brain.duplicates.read",
  input: z.strictObject({}),
  output: brainPageReadRpc.output,
});

/** Brain health (BRV-3, CMP-10; contract C4, T-0062): state/health.json, or null when there is none or it fails its schema. */
export const brainHealthRpc = defineRpc({
  name: "brain.health",
  input: z.strictObject({}),
  output: z.union([z.strictObject({ ok: z.literal(true), health: brainHealthSchema.nullable() }), refusal, unreadable]),
});

/**
 * The brain's types for the Zaki screen (ONB-5, ONB-2; BT-5/T-0113): the default types under their
 * headings, then his custom types under theirs, in the order the ontology reader answers them, and the
 * reader's status ("unreadable" means his own types are hidden). The screen keeps no list of its own.
 */
export const brainTypesListRpc = defineRpc({
  name: "brain.types.list",
  input: z.strictObject({}),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      status: ontologyStatusSchema,
      types: z.array(z.strictObject({ id: brainType, heading: z.string().refine((text) => isOneLineText(text, TYPE_HEADING_MAX_CHARS)) })),
    }),
    refusal,
    unreadable,
  ]),
});

/**
 * Mentioned in (UI-23, BT-5c/T-0150): for one brain page, the other brain pages whose body links to it, with
 * their titles; read-only. The page name is only compared with the links found in pages, never read.
 */
export const brainPageMentionsRpc = defineRpc({
  name: "brain.page.mentions",
  input: z.strictObject({ type: brainType, name: pageName }),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      pages: z.array(z.strictObject({ type: brainType, name: pageName, title: z.string() })),
    }),
    refusal,
    unreadable,
  ]),
});

export type BrainTypesListOutput = z.output<typeof brainTypesListRpc.output>;
export type BrainHealthOutput = z.output<typeof brainHealthRpc.output>;
export type BrainPagesListOutput = z.output<typeof brainPagesListRpc.output>;
export type BrainPageReadOutput = z.output<typeof brainPageReadRpc.output>;
export type BrainRefusal = Extract<BrainPageReadOutput, { ok: false }>;
export type BrainPageMentionsOutput = z.output<typeof brainPageMentionsRpc.output>;

/**
 * UI-24 (BT-5c/T-0151): open the Zaki folder ("brain"), or the folder holding one brain page ("page"), in his
 * system's file browser. The client sends a type and a page name only, never a path: the server finds the
 * folder from the folder setting and the page check, and opens only a folder inside the Zaki folder.
 * Refusals are fixed codes and carry no path.
 */
export const FOLDER_OPEN_REFUSALS = [
  "settings-invalid",
  "invalid-name",
  "unknown-type",
  "outside-type-folder",
  "not-found",
  "not-a-file",
  "unsupported-system",
  "unsupported-folder",
  "not-opened",
] as const;

export const brainFolderOpenRpc = defineRpc({
  name: "brain.folder.open",
  input: z.discriminatedUnion("target", [
    z.strictObject({ target: z.literal("brain") }),
    z.strictObject({ target: z.literal("page"), type: brainType, name: pageName }),
  ]),
  output: z.union([
    z.strictObject({ ok: z.literal(true) }),
    z.strictObject({ ok: z.literal(false), reason: z.enum(FOLDER_OPEN_REFUSALS) }),
    unreadable,
  ]),
});

export type BrainFolderOpenInput = z.input<typeof brainFolderOpenRpc.input>;
export type BrainFolderOpenOutput = z.output<typeof brainFolderOpenRpc.output>;
