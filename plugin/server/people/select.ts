// Who is looked up on the public web, and by what (BT-6c/T-0298: PPL-1, PPL-2, PPL-3; critical path 4). The plugin
// decides, before any session exists: an attendee whom the brain barely knows, by name and email domain only. A name
// comes from an invite somebody else wrote, so it passes an allow-list of shapes or the person is not looked up: it is
// never trimmed to fit. Where the brain cannot say how well it knows a person, that person is not looked up either.
import { readdir } from "node:fs/promises";
import { isPageName } from "../../shared/brain-names";
import { parseBrainPage } from "../../shared/brain-page";
import type { CalendarEvent } from "../../shared/calendar";
import { readBrainPageFile, resolveTypeFolder } from "../brain/pages-read";
import type { PeopleState } from "./store";

/** PPL-3: the most people one pull looks up, and how long a finished look-up stands. */
export const PEOPLE_PER_PULL = 5;
export const LOOKUP_STANDS_MS = 30 * 24 * 60 * 60 * 1000;
/** PPL-1: a page with fewer timeline rows than this barely knows its person. */
const KNOWN_ROWS = 2;
const PERSON_TYPE = "person";

/** One person to look up. The email keys the plugin's own state and never reaches a session. */
export interface ResearchPerson {
  email: string;
  name: string;
  domain: string;
}

/** What wiki/person says about addresses: good pages, the lower-case text of pages that do not parse or are cut short, and how many could not be read. */
export interface PersonPages {
  pages: { emails: string[]; rows: number }[];
  unparsed: string[];
  unread: number;
}

const NAME_MAX = 80;
/** A word of a name: letters and their marks, hyphens and apostrophes, and a dot only at its end ("J."). */
const NAME_WORD = "['\u2019]?\\p{L}[\\p{L}\\p{M}'\u2019-]*\\.?";
const PLAIN_NAME = new RegExp(`^${NAME_WORD}(?: ${NAME_WORD}){1,5}$`, "u");

/**
 * The name to search for, two to six plain words; null when the invite's name is anything else. "Last, First" is turned
 * round only after a one-word last name: after a whole name, a comma brings a title or a company. "Lumi, CFO" cannot be
 * told from "Testerling, Lumi", so a title an invite puts in the name itself can still go out.
 */
export function lookupName(name: string | null): string | null {
  if (name === null) return null;
  const bare = name.replace(/ \([^()]*\)$/, "");
  const parts = bare.split(", ");
  const ordered = parts.length === 2 && !parts[0].includes(" ") ? `${parts[1]} ${parts[0]}` : bare;
  return ordered.length <= NAME_MAX && PLAIN_NAME.test(ordered) ? ordered : null;
}

const DOMAIN_MAX = 100;
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/;
/** Google's addresses for rooms and shared calendars: not people. */
const CALENDAR_HOST = /(?:^|\.)calendar\.google\.com$/;
/**
 * Free mail (the orchestrator's ruling R1, 2026-12-21): the domain says nothing about the person, so the name of a
 * private person would go out for nothing. Each provider under .com, .net, a country's ending, or .co/.com and one.
 */
const FREE_MAIL = /^(?:(?:gmail|googlemail|outlook|hotmail|live|msn|yahoo|icloud|me|aol|proton|protonmail|gmx)\.(?:com|net|[a-z]{2}|com?\.[a-z]{2})|pm\.me)$/;

/** Whether a text is a host name in lower case. */
export const isHost = (text: string): boolean => text.length <= DOMAIN_MAX && HOST.test(text);

/** The domain of an email address when it says something about the person, else null. */
export function lookupDomain(email: string | null): string | null {
  const at = email === null ? -1 : email.lastIndexOf("@");
  if (email === null || at === -1) return null;
  const domain = email.slice(at + 1).toLowerCase();
  return isHost(domain) && !CALENDAR_HOST.test(domain) && !FREE_MAIL.test(domain) ? domain : null;
}

/** The addresses in a page's emails value, "[a, b]" or one address, in lower case. */
export function pageEmails(value: string | undefined): string[] {
  return (value ?? "").toLowerCase().split(/[\s,;:[\]"'<>]+/).filter((part) => part.includes("@"));
}

/** Reads every person page. Not ok when the folder itself cannot be read, so nobody can be called barely known. */
export async function readPersonPages(root: string): Promise<{ ok: true; value: PersonPages } | { ok: false }> {
  const folder = await resolveTypeFolder({ root, type: PERSON_TYPE });
  if (!folder.ok) return { ok: false };
  let names: string[];
  try {
    names = await readdir(folder.typeFolder);
  } catch {
    return { ok: false };
  }
  const value: PersonPages = { pages: [], unparsed: [], unread: 0 };
  for (const name of names.filter(isPageName).sort()) {
    const read = await readBrainPageFile({ root, type: PERSON_TYPE, name });
    if (!read.ok) {
      value.unread += 1;
      continue;
    }
    const parsed = parseBrainPage(read.text, PERSON_TYPE);
    // A page cut short may still parse, with fewer rows than it has.
    if (parsed.ok && !read.truncated) value.pages.push({ emails: pageEmails(parsed.page.frontmatter.emails), rows: parsed.page.timeline.length });
    else value.unparsed.push(read.text.toLowerCase());
  }
  return { ok: true, value };
}

export interface SelectInput {
  /** The meetings to prepare (meetingsToPrepare). */
  meetings: readonly CalendarEvent[];
  brain: PersonPages;
  state: PeopleState;
  now: Date;
}

/** Whether a finished look-up still stands. One dated far ahead was written by a clock since moved back and does not. */
function stands(lookedUpAt: string | null | undefined, now: Date): boolean {
  return lookedUpAt != null && Math.abs(now.getTime() - Date.parse(lookedUpAt)) < LOOKUP_STANDS_MS;
}

/** PPL-1, PPL-3: the people to look up now, and how many were held back because a page could not be read. */
export function selectPeople({ meetings, brain, state, now }: SelectInput): { people: ResearchPerson[]; heldBack: number } {
  const attendees = [...meetings].sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).flatMap((meeting) => meeting.attendees);
  // Hers in any meeting is hers in all: two of her calendars can list each other's address.
  const seen = new Set(attendees.flatMap((attendee) => (attendee.me && attendee.email !== null ? [attendee.email.toLowerCase()] : [])));
  const found: ResearchPerson[] = [];
  let heldBack = 0;
  for (const attendee of attendees) {
    const email = attendee.email?.toLowerCase();
    const name = lookupName(attendee.name);
    const domain = lookupDomain(attendee.email);
    if (email === undefined || name === null || domain === null || seen.has(email)) continue;
    seen.add(email);
    if (stands(state.people[email]?.lookedUpAt, now)) continue;
    if (brain.pages.some((page) => page.rows >= KNOWN_ROWS && page.emails.includes(email))) continue;
    if (brain.unparsed.some((text) => text.includes(email))) continue;
    // A page that could not be read may be the one that knows this person.
    if (brain.unread > 0) {
      heldBack += 1;
      continue;
    }
    found.push({ email, name, domain });
  }
  const failedBefore = (person: ResearchPerson) => state.people[person.email]?.failedAt != null;
  return { people: [...found.filter((person) => !failedBefore(person)), ...found.filter(failedBefore)].slice(0, PEOPLE_PER_PULL), heldBack };
}
