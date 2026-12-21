// The links of a brief, and the text around them (BT-6c/T-0300: MTG-3). A prep session read text other people wrote, so
// a brief's text keeps only the links the plugin checked, written [label](<target>); every other character that starts
// a link, an image, raw HTML, an autolink or code is backslash-escaped, the set client/note-markdown.ts escapes plus
// the backtick and "!" before a link. An image matters most: Paseo loads one as soon as it is shown. Plain http(s)
// addresses are left as written, so a reader may still turn one into a link that shows where it leads.
import path from "node:path";
import { isBriefLinkTarget } from "../../shared/calendar";
import { WIKI_FOLDER } from "../../shared/brain-names";
import { readBrainPageFile } from "../brain/pages-read";
import { checkPagePath } from "../pages/store";
import { findProject } from "../projects/store";

/** A link as a session writes it: [label](target) or [label](<target>). */
const LINK = /(!?)\[([^[\]\n\\`<]{1,200})\]\((?:<([^<>\n\\]{1,2000})>|([^\s()<>\\]{1,2000}))\)/.source;
const WEB = /https?:\/\//.source;
/** A colon that could end a scheme: not before a space or bold text, and not a time such as 10:05. */
const COLON = /(?<!\d):(?=[^\s*])|(?<=\d):(?=[^\s*\d])/.source;
const RAW = `[\\\\\`[\\]<@]|${COLON}`;
/** A line that would open a heading or a "~~~" code block, inside a quote or a list item too. */
const LINE_START = /^([ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*)*)(#|~~~)/gm;

/** Text with nothing left in it that starts a link, an image, HTML or code. unescapeText gives the text back. */
export function escapeText(text: string): string {
  return text.replace(new RegExp(`${WEB}|${RAW}`, "g"), (match) => (match.length > 1 ? match : "\\" + match));
}

export function unescapeText(text: string): string {
  return text.replace(/\\([\\`[\]<@:])/g, "$1");
}

/** A character reference such as "&#64;": a markdown reader decodes one inside a link's address, so it could change the host. */
const REFERENCE = /&(?=#?[a-z0-9]+;)/gi;

/** The HTML form of "&", as an address copied from HTML carries it (BT-6c/T-0308). */
const HTML_AMPERSAND = /&amp;/gi;

/**
 * The target as a brief keeps it, or null when no brief may hold it (MTG-3). It never holds "<", ">", "\" or a character
 * reference. A web address's "&amp;" becomes "&" first, in one pass, so it keeps the address it stands for.
 */
export function keptTarget(target: string): string | null {
  const web = /^https?:\/\//i.test(target);
  const kept = web ? target.replace(HTML_AMPERSAND, "&").replace(/[<>\\]/g, (char) => encodeURIComponent(char)).replace(REFERENCE, "%26") : target;
  // A page's own name shape allows none of these characters.
  return isBriefLinkTarget(kept) ? kept : null;
}

/** Every target a link in the text leads to, as it would be kept, each once. */
export function linkTargetsIn(text: string): string[] {
  const kept = [...text.matchAll(new RegExp(LINK, "g"))].map((match) => keptTarget(match[3] ?? match[4]));
  return [...new Set(kept.filter((target) => target !== null))];
}

/** One part's text, already cleaned, with only the links whose kept target is in `usable`. */
export function safeText(text: string, usable: ReadonlySet<string>): string {
  const tokens = new RegExp(`${LINK}|${WEB}|${RAW}`, "g");
  const safe = text.replace(tokens, (match: string, mark: string | undefined, label: string | undefined, angled: string | undefined, bare: string | undefined) => {
    if (label === undefined) return match.length > 1 ? match : "\\" + match;
    const target = keptTarget(angled ?? bare ?? "");
    if (target === null || !usable.has(target)) return escapeText(match);
    return `${mark === "" ? "" : "\\!"}[${escapeText(label)}](<${target}>)`;
  });
  return safe.replace(LINE_START, "$1\\$2");
}

/** Whether stored text is as safeText writes it. It does not look at whether a page a link names still exists. */
export function isSafeText(text: string): boolean {
  if (text.search(LINE_START) !== -1) return false;
  const link = /(!?)\[((?:\\.|[^\\[\]\n])+)\]\(<([^<>\n\\]+)>\)/.source;
  const tokens = new RegExp(`\\\\[\\\\\`[\\]<@:!#~]|${link}|${WEB}|${RAW}`, "g");
  for (const [match, mark, label, target] of text.matchAll(tokens)) {
    if (label !== undefined) {
      if (mark !== "" || escapeText(unescapeText(label)) !== label || keptTarget(target) !== target) return false;
    } else if (match.length === 1) return false;
  }
  return true;
}

/** Whether a kept target leads somewhere: a web address always does, a page only when its reader finds it by real path. */
export async function targetExists(zakiFolder: string, target: string): Promise<boolean> {
  const [top, name, ...rest] = target.split("/");
  if (/^https?:\/\//i.test(target)) return true;
  if (top === WIKI_FOLDER) return (await readBrainPageFile({ root: zakiFolder, type: name, name: rest.join("/"), capBytes: 1 })).ok;
  const found = await findProject(zakiFolder, name);
  if (!found.ok) return false;
  const page = await checkPagePath([found.project], path.join(found.project.folder, ...rest));
  return page.ok && page.page !== null;
}
