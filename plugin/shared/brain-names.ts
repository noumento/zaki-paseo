// The brain's file names (BT-2/T-0056: CMP-3). Imported by the compile judge (server) and by the
// brain reader (T-0061), so this module imports neither Node nor React Native.
import { WINDOWS_RESERVED_NAMES } from "./gather";

/** The brain's folder of type folders, and the fixed brain files beside the pages. */
export const WIKI_FOLDER = "wiki";
/** The index, directly in the Zaki folder. */
export const INDEX_FILE = "index.md";
/** The index overflow, directly in the wiki folder. */
export const INDEX_OVERFLOW_FILE = "more.md";
/** The proposed merges, directly in the wiki folder. */
export const DUPLICATES_FILE = "duplicates.md";

/** Lower-case letters and digits joined by single hyphens, then .md. */
export const PAGE_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
/** The most characters a page name may have before its .md. */
export const PAGE_NAME_MAX_STEM = 80;
/** Names the shape admits that Claude Code loads as instructions, refused in any letter case. */
export const EXCLUDED_PAGE_NAMES: readonly string[] = ["claude.md", "claude.local.md", "agents.md"];

/** The page-name rule in words; the compile skill states this sentence verbatim (T-0055). */
export const PAGE_NAME_RULE =
  "A page name is lower-case letters and digits joined by single hyphens, at most 80 characters, then .md; it is never claude.md, claude.local.md or agents.md in any letter case, and never a Windows device name (con, prn, aux, nul, com1 to com9, lpt1 to lpt9) before the .md.";

/** Whether a file name is a page name under PAGE_NAME_RULE. */
export function isPageName(name: string): boolean {
  if (!PAGE_NAME_PATTERN.test(name)) return false;
  const stem = name.slice(0, -".md".length);
  if (stem.length > PAGE_NAME_MAX_STEM) return false;
  if (EXCLUDED_PAGE_NAMES.includes(name.toLowerCase())) return false;
  return !WINDOWS_RESERVED_NAMES.includes(stem.toUpperCase());
}
