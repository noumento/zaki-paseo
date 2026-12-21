// BT-6c/T-0297 (UI-29): a brief's text as pieces the calendar draws in plain Text, and where each link leads. A brief
// was written from other people's text, so nothing here is handed to a Markdown renderer: Paseo's loads an image as
// soon as it is shown. The text arrives as server/meetings/links.ts stores it: a backslash before each character that
// could start a link, an image, HTML or code, and links written [label](<target>). Bullets, numbers, bold and links are
// read; anything else is shown as written.
import { WIKI_FOLDER } from "../shared/brain-names";
import { isBriefLinkTarget } from "../shared/calendar";
import { sourceTarget } from "./source-target";

export type LinkTarget =
  | { kind: "brain"; type: string; name: string; where: string }
  | { kind: "page"; slug: string; path: string; where: string }
  | { kind: "web"; url: string; where: string }
  | { kind: "none" };
export type Piece = { kind: "text"; text: string; bold: boolean } | { kind: "link"; label: string; target: Exclude<LinkTarget, { kind: "none" }> };
export interface BriefLine {
  /** "•" for a bullet, "2." for a numbered line, null for plain text. */
  marker: string | null;
  /** How far the line is indented, 0 to 3. */
  depth: number;
  pieces: Piece[];
}

const HOST = /^https?:\/\/([a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?)(:[1-9]\d{0,4})?(?=[/?#]|$)/i;
const QUAD = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/**
 * The host a web address opens, as it is shown; null when the shown host and the opened one could differ, and then the
 * address is not opened at all: a backslash, a name before "@", characters a browser rewrites, or a number a browser
 * reads as an IP address.
 */
export function shownHost(url: string): string | null {
  if (url.includes("\\")) return null;
  const match = HOST.exec(url);
  if (match === null) return null;
  const host = match[1].toLowerCase();
  const port = match[2] ?? "";
  if (port !== "" && Number(port.slice(1)) > 65_535) return null;
  const last = host.replace(/\.$/, "").split(".").pop() ?? "";
  if (/^(?:\d+|0x[0-9a-f]*)$/.test(last) && !QUAD.test(host)) return null;
  return host + port;
}

export const IN_BRAIN = "your brain";
export const IN_PROJECT = "project page";

/** Where a link leads and the words beside its label. The one answer both the label and the press use. */
export function linkTarget(target: string): LinkTarget {
  if (!isBriefLinkTarget(target)) return { kind: "none" };
  const [top, type, name] = target.split("/");
  if (top === WIKI_FOLDER) return { kind: "brain", type, name, where: IN_BRAIN };
  const source = sourceTarget(target);
  if (source.kind === "page") return { ...source, where: IN_PROJECT };
  if (source.kind === "none") return { kind: "none" };
  const host = shownHost(source.url);
  return host === null ? { kind: "none" } : { ...source, where: host };
}

const ESCAPED = /\\([!-/:-@[-`{-~])/g;
/** In order: an escaped character, a link (an image's "!" with it), a bold mark. */
const TOKEN = /\\([!-/:-@[-`{-~])|(!?)\[((?:\\.|[^\\[\]])+)\]\((?:<([^<>\\]+)>|([^\s()<>\\]+))\)|\*\*/g;

function piecesOf(line: string): Piece[] {
  const pieces: Piece[] = [];
  let bold = false;
  const say = (text: string) => {
    if (text === "") return;
    const before = pieces[pieces.length - 1];
    if (before !== undefined && before.kind === "text" && before.bold === bold) before.text += text;
    else pieces.push({ kind: "text", text, bold });
  };
  let last = 0;
  const tokens = [...line.matchAll(TOKEN)];
  for (const [at, match] of tokens.entries()) {
    const [whole, escaped, image, label, angled, bare] = match;
    const end = match.index + whole.length;
    say(line.slice(last, match.index));
    last = end;
    if (escaped !== undefined) say(escaped);
    else if (label === undefined) {
      if (bold || tokens.slice(at + 1).some(([later]) => later === "**")) bold = !bold;
      else say(whole);
    } else {
      const target = angled ?? bare;
      const words = label.replace(/\*\*(.+?)\*\*/g, "$1").replace(ESCAPED, "$1");
      const leads = image === "" ? linkTarget(target) : ({ kind: "none" } as const);
      if (leads.kind === "none") say(`${image}${words} (${target})`);
      else pieces.push({ kind: "link", label: words, target: leads });
    }
  }
  say(line.slice(last));
  return pieces;
}

/** One part of a brief, line by line; empty lines are left out. */
export function briefLines(text: string): BriefLine[] {
  return text.split(/\r?\n/).flatMap((line) => {
    if (line.trim() === "") return [];
    const [, indent, bullet, number, rest] = /^([ \t]*)(?:([-*+])[ \t]+|(\d{1,9})[.)][ \t]+)?(.*)$/.exec(line) as RegExpExecArray;
    const depth = Math.min(3, Math.floor(indent.replace(/\t/g, "  ").length / 2));
    return [{ marker: bullet !== undefined ? "•" : number !== undefined ? number + "." : null, depth, pieces: piecesOf(rest) }];
  });
}
