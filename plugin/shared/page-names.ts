// PG-1 (BT-4/T-0098): the names a project's pages and page folders may have. An allow-list of shapes,
// never a deny-list (T-0042): letters in any script (with their combining marks), digits, space and
// - _ ( ) . , ' only; 1 to 80 characters; no leading full stop or space, no trailing space or full
// stop; a page ends in ".md". Refused in any letter case: the names Claude Code loads as instructions,
// .claude, and the names Windows reserves, with or without an extension. Imported by the server's page
// store and by the client, so this module imports neither Node nor React Native.
import { WINDOWS_RESERVED_NAMES } from "./gather";

/** The most characters a page or folder name may have, counted as characters, not UTF-16 units. */
export const PAGE_NAME_MAX = 80;
/** The most folders a page may sit in under a project's pages/ folder. */
export const PAGE_MAX_FOLDER_DEPTH = 3;
/** Every page's name ends with this, in lower case. */
export const PAGE_EXTENSION = ".md";

/** Names Claude Code loads as instructions, and its settings folder: refused in any letter case. */
export const INSTRUCTION_FILE_NAMES: readonly string[] = ["claude.md", "claude.local.md", "agents.md", ".claude"];

/**
 * A name folded the way a disk that ignores letter case compares names, as near as text can: composed
 * (NFC), then upper case, then lower case, so that the long s (ſ) matches s and final sigma matches
 * sigma (T-0098 red-team B2: "AGENTſ.md" opened as AGENTS.md on macOS).
 */
export const foldName = (name: string): string => name.normalize("NFC").toUpperCase().toLowerCase();

const NAME_SHAPE = /^[\p{L}\p{M}\p{Nd} ()_.,'-]+$/u;

/** Whether a name may be a page folder's name, and the shape a page's name has before its extension rule. */
export function isPageFolderName(name: string): boolean {
  const length = [...name].length;
  if (length < 1 || length > PAGE_NAME_MAX) return false;
  if (!NAME_SHAPE.test(name)) return false;
  if (/^[. ]/.test(name) || /[. ]$/.test(name)) return false;
  if (INSTRUCTION_FILE_NAMES.includes(foldName(name))) return false;
  // Windows reserves a device name whatever follows its first full stop, and ignores spaces before it.
  const stem = name.split(".")[0].trimEnd().toUpperCase();
  return !WINDOWS_RESERVED_NAMES.includes(stem);
}

/** Whether a name may be a page's name: a folder-shaped name ending in ".md". */
export function isPageName(name: string): boolean {
  return name.endsWith(PAGE_EXTENSION) && isPageFolderName(name);
}

const segments = (p: string): string[] => p.split("/");

/** A folder under pages/: "" (pages/ itself) or 1 to 3 folder names joined by "/". */
export function isPageFolderPath(p: string): boolean {
  if (p === "") return true;
  const parts = segments(p);
  return parts.length <= PAGE_MAX_FOLDER_DEPTH && parts.every(isPageFolderName);
}

/** A page under pages/: at most 3 folder names, then a page name, joined by "/". */
export function isPagePath(p: string): boolean {
  const parts = segments(p);
  const name = parts.pop() as string;
  // No folders, or 1 to 3 folder names: a leading "/" leaves one empty folder name, which is refused.
  return isPageName(name) && (parts.length === 0 || parts.every(isPageFolderName)) && parts.length <= PAGE_MAX_FOLDER_DEPTH;
}

/** A page or a folder under pages/ (never pages/ itself): what rename, move and delete may name. */
export function isPageEntryPath(p: string): boolean {
  return p !== "" && (isPagePath(p) || isPageFolderPath(p));
}
