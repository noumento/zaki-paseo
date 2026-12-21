// BT-6c/T-0298 (PPL-1, PPL-3; critical path 4): who is looked up on the public web, and by which two values. Made-up
// people on example domains. Every rule has a case it refuses beside a near miss it lets through.
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CalendarEvent, calendarEventSchema, type EventAttendee } from "../../shared/calendar";
import { lookupDomain, lookupName, pageEmails, type PersonPages, readPersonPages, selectPeople } from "./select";
import type { PeopleState } from "./store";

const posixIt = it.skipIf(process.platform === "win32");
const NOW = new Date("2026-12-21T08:00:00.000Z");
const RUN = "20261101T080000Z-00000001";

const person = (name: string | null, email: string | null, me = false): EventAttendee => ({ name, email, response: "accepted", me });
const ME = person("Ola Owner", "ola@owner.example", true);
const LUMI = person("Lumi Testerling", "lumi.t@example.com");
const LUMI_FOUND = { email: "lumi.t@example.com", name: "Lumi Testerling", domain: "example.com" };

function meeting(id: string, start: string, attendees: EventAttendee[]): CalendarEvent {
  return calendarEventSchema.parse({
    connector: "calendar", id, occurrence: null, title: "Private title " + id, cancelled: false, myResponse: "accepted", organiser: null,
    attendees, attendeesLeftOut: 0, location: null, joinLink: null, description: "Private description", allDay: false, start, end: start,
  });
}
const TODAY = "2026-12-21T09:00:00.000Z";
const LATER = "2026-12-21T15:00:00.000Z";
const NO_PAGES: PersonPages = { pages: [], unparsed: [], unread: 0 };
const NO_STATE: PeopleState = { schema: 1, people: {}, lastRun: null };
const select = (meetings: CalendarEvent[], over: { brain?: Partial<PersonPages>; people?: PeopleState["people"] } = {}) =>
  selectPeople({ meetings, brain: { ...NO_PAGES, ...over.brain }, state: { ...NO_STATE, people: over.people ?? {} }, now: NOW });
const one = (over: Parameters<typeof select>[1] = {}) => select([meeting("a", TODAY, [ME, LUMI])], over).people;

describe("lookupName lets only a plain name through (PPL-2)", () => {
  it.each([
    ["Lumi Testerling", "Lumi Testerling"],
    ["Testerling, Lumi", "Lumi Testerling"],
    ["Lumi Testerling (Example Ltd)", "Lumi Testerling"],
    ["Testerling, Lumi (Example Ltd)", "Lumi Testerling"],
    ["José-María O'Synthetic", "José-María O'Synthetic"],
    ["Lumi J. Testerling", "Lumi J. Testerling"],
    ["Дарья Тестова", "Дарья Тестова"],
    ["a b c d e f", "a b c d e f"],
    ["A".repeat(39) + " " + "B".repeat(40), "A".repeat(39) + " " + "B".repeat(40)],
  ])("lookupName(%s) is the name to search", (name, expected) => {
    expect(lookupName(name)).toBe(expected);
  });

  it.each([
    ["no name", null],
    ["one word", "Lumi"],
    ["seven words", "a b c d e f g"],
    ["81 characters", "A".repeat(40) + " " + "B".repeat(40)],
    ["an email address", "lumi.t@example.com"],
    ["a name with an address in it", "Lumi Testerling lumi@example.com"],
    ["a digit", "Meeting Room 4"],
    ["a quote", 'Lumi "Lu" Testerling'],
    ["a line break", "Lumi\nTesterling"],
    ["a colon", "Subject: Redundancies"],
    ["two commas", "Testerling, Lumi, Finance"],
    ["a dot inside a word", "Lumi example.com"],
    ["a slash", "Lumi Testerling / Example"],
    ["a hidden character", "Lumi Test\u200berling"],
    ["two trailing brackets", "Lumi Testerling (Example) (Finance)"],
    ["nothing before the comma", ", Lumi Testerling"],
    // A known limit: a last name of two words cannot be told from a whole name.
    ["a two-word last name before the comma", "De Souza, Ana"],
    // Ruling Q1: a title or a company after the comma never goes out.
    ["a job title after a comma", "Lumi Testerling, CFO"],
    ["a company after a comma", "Lumi Testerling, Example Ltd"],
    ["letters after a comma", "Lumi Testerling PhD, MBA"],
  ])("lookupName refuses %s", (_why, name) => {
    expect(lookupName(name)).toBeNull();
  });
});

/** Ruling R1 (2026-12-21), typed out here: each provider with the country forms people use. */
const FREE_MAIL = [
  "gmail.com", "googlemail.com", "outlook.com", "outlook.fr", "outlook.com.au", "hotmail.com", "hotmail.co.uk", "hotmail.it", "live.com", "live.co.uk",
  "live.nl", "msn.com", "yahoo.com", "yahoo.co.uk", "yahoo.com.br", "yahoo.de", "icloud.com", "me.com", "aol.com", "aol.co.uk", "proton.me",
  "protonmail.com", "protonmail.ch", "pm.me", "gmx.com", "gmx.net", "gmx.de", "gmx.co.uk",
];

describe("lookupDomain gives the email's domain and never the address (PPL-2)", () => {
  it.each([
    ["lumi.t@example.com", "example.com"],
    ["LUMI@Mail.Example.COM", "mail.example.com"],
    ["lumi@example.co.uk", "example.co.uk"],
    ["lumi@xn--tst-qla.example", "xn--tst-qla.example"],
    // Near misses of the free mail list.
    ["lumi@gmailworks.example", "gmailworks.example"],
    ["lumi@mygmail.com", "mygmail.com"],
    ["lumi@gmail.example.com", "gmail.example.com"],
    ["lumi@me-studio.com", "me-studio.com"],
    ["lumi@livecompany.com", "livecompany.com"],
    // Near miss of the calendar's own addresses.
    ["lumi@calendar.example.com", "calendar.example.com"],
  ])("lookupDomain(%s) is %s", (email, domain) => {
    expect(lookupDomain(email)).toBe(domain);
  });

  it.each(FREE_MAIL)("lookupDomain refuses the free mail domain %s, in any letter case (ruling R1)", (domain) => {
    expect([lookupDomain("lumi.t@" + domain), lookupDomain("lumi.t@" + domain.toUpperCase())]).toEqual([null, null]);
  });

  it.each([
    ["no email", null],
    ["no at sign", "example.com"],
    ["a room", "c_123@resource.calendar.google.com"],
    ["a shared calendar", "c_123@group.calendar.google.com"],
    ["a host of one label", "lumi@localhost"],
    ["a number address", "lumi@10.0.0.1"],
    ["a trailing dot", "lumi@example.com."],
    ["letters outside a host name", "lumi@exämple.com"],
    ["over 100 characters", "lumi@" + "a".repeat(50) + "." + "b".repeat(46) + ".com"],
    ["a label that starts with a hyphen", "lumi@-example.com"],
  ])("lookupDomain refuses %s", (_why, email) => {
    expect(lookupDomain(email)).toBeNull();
  });
});

describe("pageEmails reads a page's emails line", () => {
  it.each([
    [undefined, []],
    ["", []],
    ["[]", []],
    ["lumi.t@example.com", ["lumi.t@example.com"]],
    ["[Lumi.T@Example.com, lumi@old.example]", ["lumi.t@example.com", "lumi@old.example"]],
    ["[\"lumi.t@example.com\", 'lumi@old.example']", ["lumi.t@example.com", "lumi@old.example"]],
    ["[<lumi.t@example.com>]", ["lumi.t@example.com"]],
    ["[mailto:lumi.t@example.com]", ["lumi.t@example.com"]],
  ])("pageEmails(%s)", (value, emails) => {
    expect(pageEmails(value)).toEqual(emails);
  });
});

describe("selectPeople picks only thin attendees (PPL-1)", () => {
  it("selectPeople picks an attendee when no page lists the email, and never her own entry", () => {
    expect(select([meeting("a", TODAY, [ME, LUMI])])).toEqual({ people: [LUMI_FOUND], heldBack: 0 });
  });

  it("selectPeople leaves out an address marked as hers in another meeting", () => {
    const hers = person("Ola Owner", "OLA@owner.example");
    expect(select([meeting("a", TODAY, [ME, LUMI]), meeting("b", LATER, [person("Ola Other", "ola2@owner.example", true), hers])]).people).toEqual([LUMI_FOUND]);
  });

  it.each([
    [0, [LUMI_FOUND]],
    [1, [LUMI_FOUND]],
    [2, []],
    [3, []],
  ])("selectPeople with a page of %i timeline rows", (rows, people) => {
    expect(one({ brain: { pages: [{ emails: ["lumi.t@example.com"], rows }] } })).toEqual(people);
  });

  it("selectPeople goes by the page with the most rows when two list the email", () => {
    const pages = [2, 1].map((rows) => ({ emails: ["lumi.t@example.com"], rows }));
    expect([one({ brain: { pages } }), one({ brain: { pages: [...pages].reverse() } })]).toEqual([[], []]);
  });

  it("selectPeople matches the email whole and without letter case", () => {
    const upper = person("Lumi Testerling", "Lumi.T@Example.com");
    const known = { pages: [{ emails: ["lumi.t@example.com"], rows: 5 }] };
    const near = { pages: [{ emails: ["xlumi.t@example.com", "t@example.com"], rows: 5 }] };
    expect([select([meeting("a", TODAY, [ME, upper])], { brain: known }).people, one({ brain: near })]).toEqual([[], [LUMI_FOUND]]);
  });

  it("selectPeople leaves out a person whose address stands in a page that does not parse, and only that person", () => {
    const ada = person("Ada Sample", "ada@example.org");
    expect(select([meeting("a", TODAY, [ME, LUMI, ada])], { brain: { unparsed: ["emails:\n- lumi.t@example.com\n"] } })).toEqual({
      people: [{ email: "ada@example.org", name: "Ada Sample", domain: "example.org" }],
      heldBack: 0,
    });
  });

  it("selectPeople holds back everyone not on a good page while a page cannot be read", () => {
    expect(select([meeting("a", TODAY, [ME, LUMI])], { brain: { unread: 1 } })).toEqual({ people: [], heldBack: 1 });
  });

  it("selectPeople leaves out an attendee with no email, no plain name or a free mail address (R1)", () => {
    const others = [person("No Email", null), person(null, "noname@example.com"), person("Free Mail", "free@" + FREE_MAIL[0]), person("Lumi", "single@example.com")];
    expect(select([meeting("a", TODAY, [ME, ...others, LUMI])]).people).toEqual([LUMI_FOUND]);
  });
});

describe("selectPeople is bounded (PPL-3)", () => {
  const many = (count: number, prefix: string) => Array.from({ length: count }, (_, i) => person(`${prefix} Sample${"abcdefgh"[i]}`, `${prefix}${i}@example.com`.toLowerCase()));

  it("selectPeople takes at most 5, from the earliest meeting first whatever order they are given in", () => {
    const people = select([meeting("late", LATER, [ME, ...many(4, "Late")]), meeting("early", TODAY, [ME, ...many(3, "Early")])]).people;
    expect(people.map((found) => found.email)).toEqual(["early0@example.com", "early1@example.com", "early2@example.com", "late0@example.com", "late1@example.com"]);
  });

  it("selectPeople asks once about a person in two meetings, by the first usable name", () => {
    expect(select([meeting("a", TODAY, [ME, person(null, "lumi.t@example.com")]), meeting("b", LATER, [ME, LUMI, person("Lumi Testerling", "LUMI.T@example.com")])]).people).toEqual([LUMI_FOUND]);
  });

  it.each([
    ["29 days ago", "2026-11-22T08:00:00.000Z", []],
    ["a minute short of 30 days ago", "2026-11-21T08:01:00.000Z", []],
    ["30 days ago", "2026-11-21T08:00:00.000Z", [LUMI_FOUND]],
    ["never", null, [LUMI_FOUND]],
    ["tomorrow, by a clock since moved back", "2026-12-22T08:00:00.000Z", []],
    ["a year ahead, by a clock since moved back", "2027-12-22T08:00:00.000Z", [LUMI_FOUND]],
  ])("selectPeople and a person looked up %s", (_when, lookedUpAt, people) => {
    expect(one({ people: { "lumi.t@example.com": { lookedUpAt, failedAt: null, runId: lookedUpAt === null ? null : RUN } } })).toEqual(people);
  });

  it("selectPeople tries a person whose search failed again, after those never tried", () => {
    const [first, ...rest] = many(6, "New");
    const picked = select([meeting("a", TODAY, [ME, first, ...rest])], { people: { "new0@example.com": { lookedUpAt: null, failedAt: "2026-12-21T07:00:00.000Z", runId: null } } }).people;
    const alone = select([meeting("a", TODAY, [ME, first])], { people: { "new0@example.com": { lookedUpAt: null, failedAt: "2026-12-21T07:00:00.000Z", runId: null } } }).people;
    expect([picked.map((found) => found.email), alone.map((found) => found.email)]).toEqual([
      ["new1@example.com", "new2@example.com", "new3@example.com", "new4@example.com", "new5@example.com"],
      ["new0@example.com"],
    ]);
  });
});

describe("readPersonPages reads wiki/person (PPL-1)", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0298-select-"));
    await mkdir(path.join(root, "wiki", "person"), { recursive: true });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));
  const put = (name: string, text: string) => writeFile(path.join(root, "wiki", "person", name), text);
  const row = "- 2026-12-01 [note](../../sources/gmail/20261201T080000Z-00000001/item-0001.md) Met.\n";
  const page = (rows: number) =>
    `---\ntype: person\ntitle: Lumi Testerling\nemails: [Lumi.T@example.com]\n---\nA made-up person.\n\n## State\n\n## Open threads\n\n## Timeline\n${row.repeat(rows)}`;

  it("readPersonPages counts rows, sets aside a page that does not parse, and ignores what is not a page", async () => {
    await put("lumi-testerling.md", page(2));
    await put("windows.md", page(1).replaceAll("\n", "\r\n"));
    await put("broken.md", "---\nemails:\n- Broken@example.com\n---\n");
    await put("Notes.txt", "x");
    expect(await readPersonPages(root)).toEqual({
      ok: true,
      value: {
        pages: [
          { emails: ["lumi.t@example.com"], rows: 2 },
          { emails: ["lumi.t@example.com"], rows: 1 },
        ],
        unparsed: ["---\nemails:\n- broken@example.com\n---\n"],
        unread: 0,
      },
    });
  });

  it("readPersonPages sets aside the start of a page too long to read whole, so it holds back only who it names", async () => {
    const text = page(1) + "x".repeat(256 * 1024);
    await put("long.md", text);
    expect(await readPersonPages(root)).toEqual({ ok: true, value: { pages: [], unparsed: [text.slice(0, 256 * 1024).toLowerCase()], unread: 0 } });
  });

  it("readPersonPages never counts the rows of a page cut short, though the part it read parses", async () => {
    const whole = page(3);
    // The cut falls inside the last row's words, so what is left still parses.
    const pad = 256 * 1024 - Buffer.byteLength(whole) + 3;
    await put("long.md", whole.replace("A made-up person.", "A made-up person." + "x".repeat(pad)));
    const read = await readPersonPages(root);
    expect(read).toMatchObject({ ok: true, value: { pages: [], unparsed: [expect.stringContaining("lumi.t@example.com")], unread: 0 } });
  });

  it("readPersonPages counts a page that is a folder as unread", async () => {
    await mkdir(path.join(root, "wiki", "person", "old.md"));
    expect(await readPersonPages(root)).toEqual({ ok: true, value: { pages: [], unparsed: [], unread: 1 } });
  });

  posixIt("readPersonPages counts a page that is a link out of the folder as unread, on POSIX", async () => {
    await writeFile(path.join(root, "outside.md"), page(2));
    await symlink(path.join(root, "outside.md"), path.join(root, "wiki", "person", "lumi-testerling.md"));
    expect(await readPersonPages(root)).toEqual({ ok: true, value: { pages: [], unparsed: [], unread: 1 } });
  });

  it("readPersonPages refuses when the person folder is missing", async () => {
    await rm(path.join(root, "wiki", "person"), { recursive: true });
    expect(await readPersonPages(root)).toEqual({ ok: false });
  });
});
