// PG-2 (BT-4/T-0098): the server calls that list, read and change a project's pages. Every path in an
// input is relative to the project's pages/ folder, "/"-separated, and each name in it passes PG-1; the
// server parses this input again at its handler before any path is built. A refusal is a fixed reason
// word and never carries a path; "unreadable" carries only the system error code.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { isPageEntryPath, isPageFolderName, isPageFolderPath, isPageName, isPagePath } from "./page-names";
import { ProjectSlugSchema } from "./projects";

/** The most bytes a page read returns, and the most a created page may hold (PG-2 read cap). */
export const PAGE_READ_CAP_BYTES = 1024 * 1024;
/** The most entries (pages and folders) a tree lists per project (PG-2 tree cap). */
export const PAGE_TREE_CAP = 500;
/** The most bytes of page text one "Linked from" answer reads (TRD Part J, link scan cap); its page count is the tree cap. */
export const LINK_SCAN_CAP_BYTES = 8 * 1024 * 1024;

/** A project slug (PRJ-1), by the projects module's own schema (T-0097). */
const projectSlug = ProjectSlugSchema;

export const PAGE_REFUSALS = [
  "settings-invalid",
  "project-not-found",
  "project-archived",
  "invalid-name",
  "invalid-path",
  "not-found",
  "outside-pages",
  "not-a-page",
  "not-a-folder",
  "exists",
  "too-deep",
  "too-large",
] as const;

const refusal = z.strictObject({ ok: z.literal(false), reason: z.enum(PAGE_REFUSALS) });
const unreadable = z.strictObject({
  ok: z.literal(false),
  reason: z.literal("unreadable"),
  code: z.string().regex(/^[A-Z0-9_]{1,40}$|^error$/),
});
const answer = <T extends z.ZodTypeAny>(ok: T) => z.union([ok, refusal, unreadable]);

const pagePath = z.string().max(1000).refine(isPagePath);
const folderPath = z.string().max(1000).refine(isPageFolderPath);
const entryPath = z.string().max(1000).refine(isPageEntryPath);
const isoTime = z.iso.datetime();

export const pagesTreeRpc = defineRpc({
  name: "pages.tree",
  input: z.strictObject({ slug: projectSlug }),
  output: answer(
    z.strictObject({
      ok: z.literal(true),
      entries: z.array(
        z.discriminatedUnion("kind", [
          z.strictObject({ kind: z.literal("folder"), path: folderPath, modified: isoTime }),
          z.strictObject({ kind: z.literal("page"), path: pagePath, size: z.number().int().nonnegative(), modified: isoTime }),
        ]),
      ),
      /** Links, second hard links, names PG-1 refuses, other files, too-deep entries and entries past the cap: counted, never named. */
      skipped: z.number().int().nonnegative(),
    }),
  ),
});

export const pagesReadRpc = defineRpc({
  name: "pages.read",
  input: z.strictObject({ slug: projectSlug, path: pagePath }),
  output: answer(z.strictObject({ ok: z.literal(true), text: z.string(), modified: isoTime })),
});

const changed = z.strictObject({ ok: z.literal(true), path: entryPath });

export const pagesCreateRpc = defineRpc({
  name: "pages.create",
  input: z.strictObject({
    slug: projectSlug,
    folder: folderPath,
    name: z.string().refine(isPageName),
    text: z.string().max(PAGE_READ_CAP_BYTES).optional(),
  }),
  output: answer(changed),
});

export const pagesRenameRpc = defineRpc({
  name: "pages.rename",
  input: z.strictObject({ slug: projectSlug, path: entryPath, name: z.string().refine(isPageFolderName) }),
  output: answer(changed),
});

export const pagesMoveRpc = defineRpc({
  name: "pages.move",
  input: z.strictObject({ slug: projectSlug, path: entryPath, folder: folderPath }),
  output: answer(changed),
});

export const pagesMkdirRpc = defineRpc({
  name: "pages.mkdir",
  input: z.strictObject({ slug: projectSlug, folder: folderPath, name: z.string().refine(isPageFolderName) }),
  output: answer(changed),
});

export const pagesDeleteRpc = defineRpc({
  name: "pages.delete",
  input: z.strictObject({ slug: projectSlug, path: pagePath }),
  /** The page's new name inside the project's deleted-pages/ folder. */
  output: answer(z.strictObject({ ok: z.literal(true), deletedAs: z.string().min(1).max(200) })),
});

export const pagesCheckRpc = defineRpc({
  name: "pages.check",
  /** An absolute path, as Paseo's file panel names the file it opened. */
  input: z.strictObject({ path: z.string().min(1).max(4096) }),
  output: answer(
    z.strictObject({
      ok: z.literal(true),
      /** The active project and page the file is, by real path; null when it is not a page of an active project. */
      page: z.strictObject({ slug: projectSlug, path: pagePath }).nullable(),
    }),
  ),
});

/**
 * PG-13 (BT-5e/T-0185): the pages of the project whose text holds a page link resolving (PG-12) to this page, by
 * path, and whether the answer was cut (the link scan cap, a full tree, or a page that could not be read).
 */
export const pagesLinkedFromRpc = defineRpc({
  name: "pages.linked-from",
  input: z.strictObject({ slug: projectSlug, path: pagePath }),
  output: answer(z.strictObject({ ok: z.literal(true), paths: z.array(pagePath).max(PAGE_TREE_CAP), cut: z.boolean() })),
});

export type PageRefusalReason = (typeof PAGE_REFUSALS)[number];
export type PagesTreeOutput = z.output<typeof pagesTreeRpc.output>;
export type PagesReadOutput = z.output<typeof pagesReadRpc.output>;
export type PagesChangeOutput = z.output<typeof pagesCreateRpc.output>;
export type PagesDeleteOutput = z.output<typeof pagesDeleteRpc.output>;
export type PagesCheckOutput = z.output<typeof pagesCheckRpc.output>;
export type PagesLinkedFromOutput = z.output<typeof pagesLinkedFromRpc.output>;
