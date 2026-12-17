// BT-2/T-0062: what the Zaki screen says about the brain, its health and the schedule (BRV-1, BRV-2,
// BRV-3, SCH-10, GTH-12, GTH-14, US-BRN-7 (PRD)). Every sentence is pinned by equality, typed here by
// hand; outsider text (titles, summaries, names, reasons, page bodies) is fixture data.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { CompileRecord, LatestCompileOutput } from "../shared/compile-rpc";
import { runRecordSchema, SKIP_REASONS, skippedPagesOf } from "../shared/gather";
import { BRAIN_REFUSALS, type BrainPageReadOutput, type BrainPagesListOutput, type BrainTypesListOutput } from "../shared/brain-rpc";
import { NOTE_READ_REFUSALS } from "../shared/notes";
import { type TaskStatus, taskSchema } from "../shared/tasks";
import { type ConnectorsList, sourceNames } from "./connectors-labels";
import { STATE_WORDS } from "./task-labels";
import type { PluginTheme } from "@getpaseo/plugin";
import { columnStyle, makeLook } from "./ui/look";
import {
  BRAIN_TAB_LABELS,
  BRAIN_WIDTHS,
  brainPageModel,
  BULLET_LINE_STYLE,
  RAIL_BESIDE_MIN,
  railBelow,
  sourceChipName,
  claimChip,
  correctionShows,
  filterHint,
  filterPages,
  focusLine,
  HIDDEN_SLOT_PROPS,
  HIDDEN_SLOT_STYLE,
  LEAVE_GRACE_MS,
  LINE_WORDS_STYLE,
  NO_FOCUS,
  offersCorrection,
  kindRows,
  mentionRows,
  noteWebLink,
  pageLayoutStyles,
  TIMELINE_ENTRY_LAYOUT,
  TIMELINE_ROW_LAYOUT,
  plainText,
  relatedTaskRows,
  sourceChipLine,
  type BrainHealthAnswer,
  brainRefusalLine,
  brainTypesView,
  CUSTOM_TYPES_HIDDEN_LINE,
  pagesListSection,
  pageView,
  type ScheduleAnswer,
  type ScheduleSource,
  scheduleLines,
  skippedPagesLines,
  type BrainCheck,
  brainHeadLine,
  brainPagesSummary,
  checkPresses,
  duplicateChecks,
  healthChecks,
  invalidChecks,
  type PageTitles,
  parseDuplicates,
} from "./brain-labels";
import type { BrainHealth } from "../shared/brain-health";
import { noteMarkdown } from "./note-markdown";

const T1 = "2026-12-02T10:00:00.000Z";
const T2 = "2026-12-03T08:30:00.000Z";
const T3 = "2026-12-03T14:30:00.000Z";

// ONB-5: the sections come from brain.types.list's answer, in its order; the client keeps no list of
// its own. The answers are fixtures typed by hand; the server's answer is pinned in
// server/brain/types-list.test.ts.
const DEFAULTS = [
  { id: "person", heading: "People" },
  { id: "company", heading: "Companies" },
  { id: "project", heading: "Projects" },
  { id: "meeting", heading: "Meetings" },
  { id: "topic", heading: "Topics" },
  { id: "decision", heading: "Decisions" },
];
const CUSTOM = [
  { id: "deal", heading: "Deals" },
  { id: "fund", heading: "Funds we track" },
];

describe("brainTypesView builds the sections from the server's answer (ONB-5, ONB-2)", () => {
  it("brainTypesView says it is checking before the answer", () => {
    expect(brainTypesView(null)).toEqual({ types: [], lines: ["Checking the brain's types..."] });
  });

  it("brainTypesView shows the defaults then deal and fund in the answer's order, with no line", () => {
    expect(brainTypesView({ ok: true, status: "valid", types: [...DEFAULTS, ...CUSTOM] })).toEqual({ types: [...DEFAULTS, ...CUSTOM], lines: [] });
  });

  it("brainTypesView keeps the answer's order whatever it is", () => {
    const types = [CUSTOM[1], DEFAULTS[2], CUSTOM[0]];
    expect(brainTypesView({ ok: true, status: "valid", types })).toEqual({ types, lines: [] });
  });

  it("brainTypesView shows the defaults with no line when there is no ontology file", () => {
    expect(brainTypesView({ ok: true, status: "no-file", types: DEFAULTS })).toEqual({ types: DEFAULTS, lines: [] });
  });

  it("brainTypesView says in the fixed sentence that his types are hidden when the ontology file is unreadable", () => {
    expect(brainTypesView({ ok: true, status: "unreadable", types: DEFAULTS })).toEqual({ types: DEFAULTS, lines: [CUSTOM_TYPES_HIDDEN_LINE] });
  });

  it("CUSTOM_TYPES_HIDDEN_LINE is the fixed sentence", () => {
    expect(CUSTOM_TYPES_HIDDEN_LINE).toBe(
      "Your own kinds of page are hidden because the file that lists them cannot be read. Only the default kinds are shown.",
    );
  });

  it("brainTypesView shows no section and the refusal's sentence when the call is refused", () => {
    expect(brainTypesView({ ok: false, reason: "settings-invalid" })).toEqual({
      types: [],
      lines: ["The Zaki settings or folder need attention: open How Zaki keeps up."],
    });
  });
});

// ONB-5: "never from a list kept in the client". A client production file holding a default type's id
// or heading as a quoted string is a list of its own. "project" and "Projects" are left out: the board
// and the projects view use them for other things.
const CLIENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const OWN_LIST = /["'`](person|company|meeting|topic|decision|People|Companies|Meetings|Topics|Decisions)["'`]/;

async function clientFilesWithOwnList(dir: string): Promise<string[]> {
  const names = (await readdir(dir)).filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)).sort();
  const found: string[] = [];
  for (const name of names) if (OWN_LIST.test(await readFile(path.join(dir, name), "utf8"))) found.push(name);
  return found;
}

describe("the client keeps no type list of its own (ONB-5)", () => {
  it("no client production file names a default type's id or heading", async () => {
    expect(await clientFilesWithOwnList(CLIENT_DIR)).toEqual([]);
  });

  it("the scan finds the headings in the shared map (its positive control)", async () => {
    expect(await clientFilesWithOwnList(path.join(CLIENT_DIR, "..", "shared"))).toContain("ontology.ts");
  });

  it("the scan reads the client's production files", async () => {
    const names = await readdir(CLIENT_DIR);
    expect(["brain-labels.ts", "brain-view.tsx"].every((name) => names.includes(name))).toBe(true);
  });
});

describe("brainRefusalLine says why for every refusal (BRV-1, BRV-2)", () => {
  it.each([
    [{ ok: false, reason: "settings-invalid" }, "The Zaki settings or folder need attention: open How Zaki keeps up."],
    [{ ok: false, reason: "invalid-name" }, "Zaki does not open a page with this name."],
    [{ ok: false, reason: "unknown-type" }, "Zaki does not know this type of page."],
    [{ ok: false, reason: "outside-type-folder" }, "This is not a plain file directly in its brain folder, so Zaki did not open it."],
    [{ ok: false, reason: "not-found" }, "This is not in the brain yet."],
    [{ ok: false, reason: "not-a-file" }, "This entry is not a file, so Zaki did not open it."],
    [{ ok: false, reason: "unreadable", code: "EACCES" }, "Zaki could not read this from the disk (EACCES)."],
  ] as const)("brainRefusalLine for %o", (refusal, expected) => {
    expect(brainRefusalLine(refusal)).toBe(expected);
  });
});

describe("pagesListSection (BRV-1)", () => {
  it("pagesListSection says it is checking before the first answer", () => {
    expect(pagesListSection("People", null)).toEqual({ rows: [], lines: ["Checking the people pages..."] });
  });

  it("pagesListSection lists each page's title and first summary line as plain fields", () => {
    const answer = {
      ok: true as const,
      type: "person",
      pages: [{ name: "jane-doe.md", title: "Jane [x](javascript:y)", firstSummaryLine: "Runs finance <img src=x>" }],
      others: 0,
    };
    expect(pagesListSection("People", answer)).toEqual({
      rows: [{ name: "jane-doe.md", title: "Jane [x](javascript:y)", summary: "Runs finance <img src=x>" }],
      lines: [],
    });
  });

  it("pagesListSection says there are no pages when the folder lists none and holds nothing else", () => {
    expect(pagesListSection("Companies", { ok: true, type: "company", pages: [], others: 0 })).toEqual({ rows: [], lines: ["No companies pages yet."] });
  });

  it.each([
    [1, "1 other file in this folder is not shown."],
    [3, "3 other files in this folder are not shown."],
  ])("pagesListSection counts %i unlisted entries without naming them", (others, line) => {
    expect(pagesListSection("Topics", { ok: true, type: "topic", pages: [], others })).toEqual({ rows: [], lines: [line] });
  });

  it("pagesListSection shows a refusal as its plain sentence", () => {
    expect(pagesListSection("People", { ok: false, reason: "unreadable", code: "EIO" })).toEqual({
      rows: [],
      lines: ["Zaki could not read this from the disk (EIO)."],
    });
  });
});

describe("pageView renders a page body only after the note escaping (BRV-2)", () => {
  const PAGE = "# Jane\n\n![t](https://track.example/p.png) [x](javascript:y) <img src=https://e.example/i.png> write to jane@acme.example\n";

  it("pageView escapes an image, a link, raw HTML and an email address", () => {
    expect(pageView({ ok: true, text: PAGE, truncated: false })).toEqual({
      kind: "page",
      markdown: "# Jane\n\n!\\[t\\](https://track.example/p.png) \\[x\\](javascript\\:y) \\<img src=https://e.example/i.png> write to jane\\@acme.example\n",
      notice: null,
    });
  });

  it("pageView output is exactly noteMarkdown of the body", () => {
    const view = pageView({ ok: true, text: PAGE, truncated: false });
    expect(view.kind === "page" ? view.markdown : null).toBe(noteMarkdown(PAGE));
  });

  it("pageView marks a page cut at 256 KiB", () => {
    expect(pageView({ ok: true, text: "a", truncated: true })).toEqual({ kind: "page", markdown: "a", notice: "Only the first 256 KiB of this page is shown." });
  });

  it("pageView shows a refusal as a plain message", () => {
    expect(pageView({ ok: false, reason: "not-found" })).toEqual({ kind: "message", text: "This is not in the brain yet." });
  });
});

function compileRecord(over: Partial<CompileRecord>): CompileRecord {
  return {
    job: "compile",
    runId: "20261202T100000Z-00000001",
    status: "failed",
    failureReason: "bad pages",
    startedAt: T1,
    endedAt: T2,
    model: "m",
    usage: null,
    gatherRuns: [],
    pagesWritten: [],
    pagesInvalid: [],
    ...over,
  };
}

describe("scheduleLines (SCH-10)", () => {
  const row = (over: Partial<ScheduleSource>): ScheduleSource => ({ source: "notion", enabled: true, cursor: T1, lastRunAt: T2, nextRunAt: T3, catchingUp: false, ...over });

  it.each([
    ["no answer yet", null, ["Checking the schedule..."]],
    ["a refusal", { ok: false, message: "The schedule could not be read." }, ["The schedule could not be read."]],
    ["no source switched on", { ok: true, sources: [row({ enabled: false })] }, ["No source is switched on, so nothing is scheduled."]],
    [
      "a source on schedule",
      { ok: true, sources: [row({})] },
      ["Notion: gathered up to 2026-12-02 10:00 UTC. Last run 2026-12-03 08:30 UTC. Next run due 2026-12-03 14:30 UTC. Not catching up."],
    ],
    [
      "a source catching up with nothing yet",
      { ok: true, sources: [row({ cursor: null, lastRunAt: null, nextRunAt: null, catchingUp: true })] },
      ["Notion: nothing gathered yet. No run yet. No next run is due. Catching up."],
    ],
  ] as Array<[string, ScheduleAnswer | null, string[]]>)("scheduleLines for %s", (_label, answer, expected) => {
    expect(scheduleLines(answer, { notion: "Notion" })).toEqual(expected);
  });

  it("scheduleLines shows only the sources the server says are switched on", () => {
    expect(scheduleLines({ ok: true, sources: [row({ enabled: false, cursor: null }), row({})] }, { notion: "Notion" })).toEqual([
      "Notion: gathered up to 2026-12-02 10:00 UTC. Last run 2026-12-03 08:30 UTC. Next run due 2026-12-03 14:30 UTC. Not catching up.",
    ]);
  });
});

describe("scheduleLines names (BT-5b/T-0125, SRC-9)", () => {
  const row = (over: Partial<ScheduleSource>): ScheduleSource => ({ source: "notion", enabled: true, cursor: T1, lastRunAt: T2, nextRunAt: T3, catchingUp: false, ...over });

  it("scheduleLines names each source by the display name the screen passes when it has one", () => {
    expect(scheduleLines({ ok: true, sources: [row({})] }, { notion: "Notes Box" })).toEqual([
      "Notes Box: gathered up to 2026-12-02 10:00 UTC. Last run 2026-12-03 08:30 UTC. Next run due 2026-12-03 14:30 UTC. Not catching up.",
    ]);
  });

  it("scheduleLines names a source by its id when the screen passes no name for it", () => {
    expect(scheduleLines({ ok: true, sources: [row({})] }, {})).toEqual([
      "notion: gathered up to 2026-12-02 10:00 UTC. Last run 2026-12-03 08:30 UTC. Next run due 2026-12-03 14:30 UTC. Not catching up.",
    ]);
  });
});

describe("skipped pages (GTH-14)", () => {
  const page = (i: number) => ({ title: `Page ${i} [x](y)`, reason: (i % 2 === 0 ? "too_large" : "no_access") as "too_large" | "no_access" });

  it("skippedPagesOf reads an old record without the field as no skipped pages", () => {
    expect(skippedPagesOf({})).toEqual([]);
  });

  it("skippedPagesOf returns the record's skipped pages", () => {
    expect(skippedPagesOf({ skippedPages: [page(0)] })).toEqual([page(0)]);
  });

  // The record's parser must keep the field, or the screen would never see a skipped page.
  it("skippedPagesLines names the pages of a run record that went through the record's parser", () => {
    const record = runRecordSchema.parse({
      runId: "20261203T080000Z-0000000a",
      source: "notion",
      status: "succeeded",
      failureReason: null,
      startedAt: T1,
      endedAt: T2,
      notesValid: 1,
      notesInvalid: 0,
      model: "m",
      usage: null,
      skippedPages: [{ title: "Board deck", reason: "too_large" }],
    });
    expect(skippedPagesLines("Notion", skippedPagesOf(record))).toEqual(["Notion skipped 1 page it could not fetch:", "Board deck (too large)"]);
  });

  it("skippedPagesLines has words for every skip reason", () => {
    expect(SKIP_REASONS.map((reason) => skippedPagesLines("N", [{ title: "t", reason }])[1])).toEqual(["t (too large)", "t (no access)"]);
  });

  it("skippedPagesLines says nothing when no page was skipped", () => {
    expect(skippedPagesLines("Notion", [])).toEqual([]);
  });

  it("skippedPagesLines names one skipped page and why, as plain text", () => {
    expect(skippedPagesLines("Notion", [page(1)])).toEqual(["Notion skipped 1 page it could not fetch:", "Page 1 [x](y) (no access)"]);
  });

  it("skippedPagesLines names five pages", () => {
    expect(skippedPagesLines("Notion", [0, 1, 2, 3, 4].map(page))).toEqual([
      "Notion skipped 5 pages it could not fetch:",
      "Page 0 [x](y) (too large)",
      "Page 1 [x](y) (no access)",
      "Page 2 [x](y) (too large)",
      "Page 3 [x](y) (no access)",
      "Page 4 [x](y) (too large)",
    ]);
  });

  it("skippedPagesLines names five pages, then how many more", () => {
    const lines = skippedPagesLines("Notion", [0, 1, 2, 3, 4, 5, 6].map(page));
    expect([lines.length, lines[0], lines[6]]).toEqual([7, "Notion skipped 7 pages it could not fetch:", "and 2 more."]);
  });
});

// ---- BT-5c/T-0135 (UI-9, UI-2, UI-18, ONB-5, BRV-2): the Brain tab's page view. Every sentence typed by hand. ----

const NOTE_A = "2f1c03fd-217f-8000-a1b2-c3d4e5f60718.md";
const NOTE_B = "3a2d03fd-217f-8000-b1c2-d3e4f5a60719.md";
const NOTE_C = "4a2d03fd-217f-8000-b1c2-d3e4f5a60719.md";
const NOTE_D = "5f1c03fd-217f-8000-a1b2-c3d4e5f60718.md";
const ROW_B = "- 2026-11-30 [gmail](../../sources/gmail/20261130T091500Z-4e5f6a7b/" + NOTE_B + ") Asked for the [term sheet](https://x.example/t).";
const ROW_C = "- 2026-11-30 [notion](../../sources/notion/20261130T101500Z-5e5f6a7b/" + NOTE_C + ") Second note that day.";
const DEAL_PAGE = [
  "---",
  "type: deal",
  "title: Acme Seed",
  "aliases: [Acme Round, Seed]",
  "emails: []",
  "tags: [fund]",
  "status: active",
  "updated: 2026-12-01",
  "last_evidence: 2026-11-30",
  "---",
  "",
  "# Acme Seed",
  "",
  "<!-- zaki:summary -->",
  "Led by [Lumi Testerling](../person/lumi-testerling.md), signed 2026-12-01 (observed)",
  "![logo](https://track.example/p.png) Term sheet in review (inferred)",
  "",
  "## State",
  "",
  "- Valuation agreed with [Example Ventures](../company/example-ventures.md) (observed)",
  "- Price is [not a link] yet (observed)",
  "",
  "## Open threads",
  "",
  "- Send the revised term sheet (observed)",
  "",
  "## Timeline",
  "",
  "- 2026-11-12 [notion](../../sources/notion/20261112T091500Z-0a1b2c3d/" + NOTE_A + ") First call.",
  ROW_B,
  ROW_C,
  "- 2026-11-20 [notion](../../sources/notion/20261120T091500Z-1a1b2c3d/" + NOTE_D + ") Middle.",
  "",
].join("\n");

// T-0149: a fixed "now" and two offsets far from UTC on either side, so a date moved by a time zone shows.
const NOW = new Date("2026-12-06T12:00:00.000Z");
const EAST_14 = () => 14 * 60;
const WEST_11 = () => -11 * 60;

describe("brainPageModel renders a page from its parsed parts (UI-9)", () => {
  it("brainPageModel gives the exact properties, lines, newest-first timeline and chips of a fixed page", () => {
    expect(brainPageModel({ ok: true, text: DEAL_PAGE, truncated: false }, "deal", NOW, EAST_14)).toEqual({
      kind: "page",
      title: "Acme Seed",
      properties: [
        { label: "Last seen in your tools", value: "30 Nov" },
        { label: "Also known as", value: "Acme Round, Seed" },
      ],
      summary: [
        { raw: "Led by [Lumi Testerling](../person/lumi-testerling.md), signed 2026-12-01 (observed)", parts: [{ text: "Led by Lumi Testerling", chip: "Seen 1 Dec" }] },
        { raw: "![logo](https://track.example/p.png) Term sheet in review (inferred)", parts: [{ text: "logo Term sheet in review", chip: "Inferred" }] },
      ],
      state: [
        { raw: "- Valuation agreed with [Example Ventures](../company/example-ventures.md) (observed)", parts: [{ text: "Valuation agreed with Example Ventures", chip: "Seen" }] },
        { raw: "- Price is [not a link] yet (observed)", parts: [{ text: "Price is [not a link] yet", chip: "Seen" }] },
      ],
      openThreads: [{ raw: "- Send the revised term sheet (observed)", parts: [{ text: "Send the revised term sheet", chip: "Seen" }] }],
      timeline: [
        {
          date: "30 Nov",
          chip: { label: "notion", note: { source: "notion", runId: "20261130T101500Z-5e5f6a7b", fileName: NOTE_C } },
          line: { raw: ROW_C, parts: [{ text: "Second note that day.", chip: null }] },
        },
        {
          date: "30 Nov",
          chip: { label: "gmail", note: { source: "gmail", runId: "20261130T091500Z-4e5f6a7b", fileName: NOTE_B } },
          line: { raw: ROW_B, parts: [{ text: "Asked for the term sheet.", chip: null }] },
        },
        {
          date: "20 Nov",
          chip: { label: "notion", note: { source: "notion", runId: "20261120T091500Z-1a1b2c3d", fileName: NOTE_D } },
          line: { raw: "- 2026-11-20 [notion](../../sources/notion/20261120T091500Z-1a1b2c3d/" + NOTE_D + ") Middle.", parts: [{ text: "Middle.", chip: null }] },
        },
        {
          date: "12 Nov",
          chip: { label: "notion", note: { source: "notion", runId: "20261112T091500Z-0a1b2c3d", fileName: NOTE_A } },
          line: { raw: "- 2026-11-12 [notion](../../sources/notion/20261112T091500Z-0a1b2c3d/" + NOTE_A + ") First call.", parts: [{ text: "First call.", chip: null }] },
        },
      ],
      markdown: noteMarkdown(DEAL_PAGE),
      notice: null,
    });
  });
});

const note = (link: string | null, eol = "\n") =>
  ["---", "source: Gmail", "source_id: abc-1", ...(link === null ? [] : ["link: " + link]), "date: 2026-11-30", "---", "", "Body https://body.example/x"].join(eol);

describe("noteWebLink opens only an http or https link from the note's frontmatter (UI-9 chip guard)", () => {
  it.each([
    [note("https://mail.example/t/1"), "https://mail.example/t/1"],
    [note("http://mail.example/t/2"), "http://mail.example/t/2"],
    [note('"https://mail.example/t/3"'), "https://mail.example/t/3"],
    [note("https://mail.example/t/4", "\r\n"), "https://mail.example/t/4"],
    [note("javascript:alert(1)"), null],
    [note("JavaScript://%0aalert(1)"), null],
    [note("data:text/html,<b>x</b>"), null],
    [note("file:///etc/passwd"), null],
    [note("https://mail.example/a b"), null],
    [note(""), null],
    [note(null), null],
    ["link: https://outside.example/frontmatter\n---\n", null],
    [note(null) + "\nlink: https://body.example/y", null],
    [note("https://a.example/1").replace("date:", "link: https://b.example/2\ndate:"), null],
  ])("noteWebLink of note %# is %s", (text, expected) => {
    expect(noteWebLink(text)).toBe(expected);
  });
});

describe("sourceChipLine says what happened when a chip opens nothing (UI-9, UI-18)", () => {
  it.each([
    [{ ok: true, text: "", truncated: false }, "https://mail.example/t/1", null],
    [{ ok: true, text: "", truncated: false }, null, "This source has no web link to open."],
    [{ ok: false, reason: "source-off" }, null, "This source is switched off, so Zaki does not open it."],
    [{ ok: false, reason: "connectors-unreadable" }, null, "Zaki cannot tell whether this source is switched on, so it does not open it."],
    [{ ok: false, reason: "not-found" }, null, "Zaki cannot find this source's note any more."],
    [{ ok: false, reason: "invalid-name" }, null, "Zaki did not open this source's note."],
    [{ ok: false, reason: "outside-run-folder" }, null, "Zaki did not open this source's note."],
    [{ ok: false, reason: "not-a-file" }, null, "Zaki did not open this source's note."],
    [{ ok: false, reason: "settings-invalid", message: "The folder /Users/x is gone." }, null, "The Zaki settings or folder need attention: open How Zaki keeps up."],
  ] as const)("sourceChipLine for %o", (answer, link, expected) => {
    expect(sourceChipLine(answer, link)).toBe(expected);
  });
});

describe("brainPageModel keeps BRV-2's cut mark and its text view", () => {
  const CUT = "Only the first 256 KiB of this page is shown.";
  const NOT_A_PAGE = "Zaki cannot show this page as a page, so it is shown as text.";
  it.each([
    [{ ok: true, text: DEAL_PAGE, truncated: true }, "page", CUT],
    [{ ok: true, text: DEAL_PAGE.slice(0, DEAL_PAGE.indexOf("## State")), truncated: true }, "text", CUT],
    [{ ok: true, text: "[x](javascript:y)", truncated: false }, "text", null],
  ] as const)("brainPageModel of case %# is a %s view with notice %s", (answer, kind, notice) => {
    const model = brainPageModel(answer, "deal", NOW);
    const shown = model.kind === "message" ? null : { kind: model.kind, notice: model.notice, markdown: model.markdown, line: model.kind === "text" ? model.line : null };
    expect(shown).toEqual({ kind, notice, markdown: noteMarkdown(answer.text), line: kind === "text" ? NOT_A_PAGE : null });
  });
});

describe("plainText shows text from his sources with no link syntax (UI-18)", () => {
  it.each([
    ["Met [Lumi](../person/lumi.md) today", "Met Lumi today"],
    ["See [the deck](https://deck.example/a) and [notes](javascript:alert(1))", "See the deck and notes"],
    ["![tracker](https://track.example/p.png) Signed", "tracker Signed"],
    ["A [bracket] stays and so does (this)", "A [bracket] stays and so does (this)"],
    ["Plain line (observed)", "Plain line (observed)"],
  ])("plainText(%j) is %j", (raw, text) => {
    expect(plainText(raw)).toBe(text);
  });
});

describe("kindRows lists his kinds in the server's order with counts (ONB-5, UI-9)", () => {
  it("kindRows keeps the answer's order, his kinds after the defaults, and counts only the named pages", () => {
    const page = (name: string) => ({ name, title: name, firstSummaryLine: "x" });
    const lists = new Map<string, BrainPagesListOutput>([
      ["person", { ok: true, type: "person", pages: [page("a.md"), page("b.md")], others: 3 }],
      ["deal", { ok: true, type: "deal", pages: [page("c.md")], others: 0 }],
      ["fund", { ok: false, reason: "unreadable", code: "EIO" }],
      ["topic", { ok: true, type: "topic", pages: [], others: 2 }],
    ]);
    expect(kindRows([...DEFAULTS, ...CUSTOM], lists)).toEqual([
      { id: "person", heading: "People", count: 2 },
      { id: "company", heading: "Companies", count: null },
      { id: "project", heading: "Projects", count: null },
      { id: "meeting", heading: "Meetings", count: null },
      { id: "topic", heading: "Topics", count: 0 },
      { id: "decision", heading: "Decisions", count: null },
      { id: "deal", heading: "Deals", count: 1 },
      { id: "fund", heading: "Funds we track", count: null },
    ]);
  });
});

const task = (id: string, status: TaskStatus, related: { type: string; page: string }[]) =>
  taskSchema.parse({
    id,
    title: "Task " + id,
    status,
    created: T1,
    updated: T1,
    due: null,
    sources: [{ note: "sources/gmail/20261130T091500Z-4e5f6a7b/" + NOTE_B, link: "https://mail.example/t/1", quote: "q", author: null }],
    related,
    session: null,
    rejectReason: status === "rejected" ? "not_mine" : null,
    rejectNote: null,
    project: null,
    proposed_project: null,
    brief: "",
    nextStep: "Do it",
  });

describe("relatedTaskRows lists the tasks whose related pages include this page (UI-9, UI-2)", () => {
  it("relatedTaskRows matches type and page name together and gives each task the word its caller names", () => {
    const ACME = { type: "deal", page: "acme-seed.md" };
    const tasks = [
      task("t-00000000000a", "in_progress", [ACME]),
      task("t-00000000000b", "todo", [{ type: "company", page: "acme-seed.md" }]),
      task("t-00000000000c", "todo", [{ type: "deal", page: "other-deal.md" }]),
      task("t-00000000000d", "rejected", [{ type: "deal", page: "other-deal.md" }, ACME]),
      task("t-00000000000e", "triage", [ACME]),
      task("t-00000000000f", "todo", [ACME]),
      task("t-000000000010", "done", [ACME]),
    ];
    // T-0172: the word is the caller's (the Projects rail's railStateWord over Today's states); a null word stays null.
    const wordOf = (t: { id: string }) => (t.id === "t-00000000000a" ? null : "word of " + t.id);
    expect(relatedTaskRows({ ok: true, tasks, unparsed: 0 }, "deal", "acme-seed.md", wordOf)).toEqual({
      rows: [
        { id: "t-00000000000a", title: "Task t-00000000000a", word: null, status: "in_progress" },
        { id: "t-00000000000d", title: "Task t-00000000000d", word: "word of t-00000000000d", status: "rejected" },
        { id: "t-00000000000e", title: "Task t-00000000000e", word: "word of t-00000000000e", status: "triage" },
        { id: "t-00000000000f", title: "Task t-00000000000f", word: "word of t-00000000000f", status: "todo" },
        { id: "t-000000000010", title: "Task t-000000000010", word: "word of t-000000000010", status: "done" },
      ],
      line: null,
    });
    expect([
      relatedTaskRows(null, "deal", "acme-seed.md", wordOf),
      relatedTaskRows({ ok: false, reason: "not-found" }, "deal", "acme-seed.md", wordOf),
      relatedTaskRows({ ok: true, tasks: tasks.slice(1, 3), unparsed: 0 }, "deal", "acme-seed.md", wordOf),
    ]).toEqual([
      { rows: [], line: "Checking your tasks..." },
      { rows: [], line: "Zaki could not read your tasks." },
      { rows: [], line: "No task mentions this page yet." },
    ]);
  });
});

describe("mentionRows lists the pages that link to this page (UI-23, UI-22, US-UI-10)", () => {
  it("mentionRows keeps the server's pages in order with each kind in words, and says one sentence while reading, when refused or unreachable, and when none links here", () => {
    const pages = [
      { type: "board-member", name: "otto.md", title: "Otto Examplar" },
      { type: "company", name: "pexample.md", title: "Pexample" },
    ];
    expect([
      mentionRows({ ok: true, pages }, null),
      mentionRows(null, null),
      mentionRows({ ok: false, reason: "unknown-type" }, null),
      mentionRows(null, "Could not reach the Zaki plugin: down"),
      mentionRows({ ok: true, pages: [] }, null),
    ]).toEqual([
      {
        rows: [
          { type: "board-member", name: "otto.md", title: "Otto Examplar", kind: "board member" },
          { type: "company", name: "pexample.md", title: "Pexample", kind: "company" },
        ],
        line: null,
      },
      { rows: [], line: "Checking which pages mention this one..." },
      { rows: [], line: "Zaki could not read which pages mention this one." },
      { rows: [], line: "Could not reach the Zaki plugin: down" },
      { rows: [], line: "No other page links here yet." },
    ]);
  });
});

// UI-2: the words the Brain tab may never show, as whole words in any letter case, with their usual forms.
const PIPELINE_WORD = /\b(gather\w*|compil\w*|runs?|running|cursors?|triage\w*|ontolog\w*|sessions?|agents?)\b/i;

function brainTabSentences(): string[] {
  const refusals = BRAIN_REFUSALS.map((reason) => brainRefusalLine({ ok: false, reason }));
  const notes = [
    ...NOTE_READ_REFUSALS.map((reason) => sourceChipLine({ ok: false, reason }, null)),
    sourceChipLine({ ok: false, reason: "settings-invalid", message: "m" }, null),
    sourceChipLine({ ok: true, text: "", truncated: false }, null),
  ];
  const lists = [null, { ok: true as const, type: "deal", pages: [], others: 0 }, { ok: true as const, type: "deal", pages: [], others: 1 }, { ok: true as const, type: "deal", pages: [], others: 2 }];
  const models = [brainPageModel({ ok: true, text: "x", truncated: true }, "deal", NOW)];
  const mentions = [null, { ok: false as const, reason: "not-found" as const }, { ok: true as const, pages: [] }].map((a) => mentionRows(a, null).line);
  const rails = [null, { ok: false as const, reason: "not-found" as const }, { ok: true as const, tasks: [], unparsed: 0 }].map((a) => relatedTaskRows(a, "deal", "a.md", () => null).line);
  return [
    CUSTOM_TYPES_HIDDEN_LINE,
    ...brainTypesView(null).lines,
    ...refusals,
    brainRefusalLine({ ok: false, reason: "unreadable", code: "EIO" }),
    ...lists.flatMap((answer) => pagesListSection("Deals", answer).lines),
    ...models.flatMap((m) => (m.kind === "text" ? [m.line, m.notice ?? ""] : [])),
    ...notes.map((line) => line ?? ""),
    ...rails.map((line) => line ?? ""),
    ...mentions.map((line) => line ?? ""),
    ...Object.values(STATE_WORDS),
    ...Object.values(BRAIN_TAB_LABELS),
  ];
}

describe("the Brain tab shows no pipeline word (UI-2)", () => {
  it("no Brain tab sentence or label holds a pipeline word, and the matcher catches each word and clears near misses", () => {
    const sentences = brainTabSentences();
    const offenders = ["gather now", "Compiled", "a run", "runs", "running", "Cursor", "triage", "ontology file", "a session", "Agent"];
    const nearMisses = ["Runway", "agenda", "trust", "compare", "cursory note", "rerun"];
    expect([
      sentences.length > 30 && Object.keys(BRAIN_TAB_LABELS).length > 3,
      sentences.filter((line) => PIPELINE_WORD.test(line)),
      offenders.filter((line) => !PIPELINE_WORD.test(line)),
      nearMisses.filter((line) => PIPELINE_WORD.test(line)),
    ]).toEqual([true, [], [], []]);
  });
});

// ---- BT-5c/T-0149 (UI-22, UI-10, UI-19): the Brain tab in columns. ----

describe("pagesListSection's short line (UI-22)", () => {
  it("pagesListSection strips the link syntax and the date and provenance suffix and keeps the words", () => {
    const answer: BrainPagesListOutput = {
      ok: true,
      type: "deal",
      pages: [
        { name: "acme-seed.md", title: "Acme Seed", firstSummaryLine: "Led by [Lumi Testerling](../person/lumi-testerling.md), signed 2026-12-01 (observed)" },
        { name: "beta.md", title: "Beta", firstSummaryLine: "Broken suffix, 2026-13-45 (observed)" },
      ],
      others: 0,
    };
    expect(pagesListSection("Deals", answer).rows.map((row) => row.summary)).toEqual(["Led by Lumi Testerling", "Broken suffix, 2026-13-45 (observed)"]);
  });
});

describe("claimChip says a claim's provenance and day as people say them (UI-22, UI-19)", () => {
  it("claimChip words each kind and keeps the written day under offsets on both sides of UTC", () => {
    const chips = (offset: () => number) => [
      claimChip("observed", "2026-10-21", NOW, offset),
      claimChip("inferred", "2026-12-03", NOW, offset),
      claimChip("self-described", "2026-11-30", NOW, offset),
      claimChip("his correction", "2026-12-01", NOW, offset),
      claimChip("observed", "2025-01-01", NOW, offset),
      claimChip("inferred", null, NOW, offset),
      claimChip(null, "2026-10-21", NOW, offset),
      claimChip(null, null, NOW, offset),
    ];
    const expected = ["Seen 21 Oct", "Inferred 3 Dec", "Said 30 Nov", "Corrected 1 Dec", "Seen 1 Jan 2025", "Inferred", "21 Oct", null];
    expect([chips(EAST_14), chips(WEST_11)]).toEqual([expected, expected]);
  });
});

describe("filterPages narrows the page list by title (UI-22, US-UI-10)", () => {
  const rows = [
    { name: "lumi-testerling.md", title: "Lumi Testerling", summary: "Partner" },
    { name: "otto.md", title: "Otto Examplar", summary: "Lumi's colleague" },
    { name: "suki.md", title: "Suki Stubsworth", summary: "Associate" },
  ];
  it("filterPages keeps the titles holding the words in any letter case, all rows for an empty box, and says when none matches", () => {
    expect([filterPages(rows, "LUM"), filterPages(rows, "  "), filterPages(rows, "zzz")]).toEqual([
      { rows: [rows[0]], line: null },
      { rows, line: null },
      { rows: [], line: "No page matches." },
    ]);
  });

  it("filterHint names the kind's count and heading", () => {
    expect([filterHint("Deals", 12), filterHint("Funds we track", null)]).toEqual(["Filter 12 deals", "Filter funds we track"]);
  });
});

describe("That's wrong is offered only on the line he points at or selects (UI-22, UI-10)", () => {
  it("focusLine offers the pointed and the pressed line and no other, the pressed one past the grace", () => {
    const pointedA = focusLine(NO_FOCUS, { kind: "enter", key: "summary|0", at: 1000 });
    const pressedB = focusLine(pointedA, { kind: "press", key: "state|1", at: 1100 });
    const leftOldA = focusLine(focusLine(pressedB, { kind: "enter", key: "timeline|2", at: 1200 }), { kind: "leave", key: "summary|0", at: 1300 });
    const settledOldA = focusLine(leftOldA, { kind: "settle", at: 1300 + LEAVE_GRACE_MS });
    const leftC = focusLine(focusLine(settledOldA, { kind: "leave", key: "timeline|2", at: 1400 }), { kind: "settle", at: 1400 + LEAVE_GRACE_MS });
    const offered = (focus: typeof NO_FOCUS) => ["summary|0", "state|1", "timeline|2"].filter((key) => offersCorrection(focus, key));
    expect([NO_FOCUS, pointedA, pressedB, leftOldA, settledOldA, leftC].map(offered)).toEqual([
      [],
      ["summary|0"],
      ["summary|0", "state|1"],
      ["state|1", "timeline|2"],
      ["state|1", "timeline|2"],
      ["state|1"],
    ]);
  });

  it("correctionShows keeps an open box and a saved sentence when the line is no longer offered, and the button only on an offered line", () => {
    expect([
      correctionShows("closed", true),
      correctionShows("closed", false),
      correctionShows("open", false),
      correctionShows("saved", false),
      correctionShows("open", true),
    ]).toEqual(["button", "nothing", "box", "saved", "box"]);
  });
});

// T-0158 (UI-22, UI-10): "That's wrong" holds steady under the pointer. Times are fixed numbers in ms; the
// view sends settle when its timer for `leaving` fires, with the time it was set for.
describe("That's wrong stays on the pointed line through a short grace (T-0158, UI-22, UI-10)", () => {
  const A = "summary|0";
  const B = "state|1";
  const offered = (focus: typeof NO_FOCUS) => [A, B].filter((key) => offersCorrection(focus, key));
  const run = (events: Parameters<typeof focusLine>[1][]) => events.reduce(focusLine, NO_FOCUS);

  it("the grace is 120 ms", () => {
    expect(LEAVE_GRACE_MS).toBe(120);
  });

  it("focusLine keeps a left line offered until the grace has passed, then drops it", () => {
    const left = run([
      { kind: "enter", key: A, at: 1000 },
      { kind: "leave", key: A, at: 2000 },
    ]);
    const early = focusLine(left, { kind: "settle", at: 2119 });
    const due = focusLine(left, { kind: "settle", at: 2120 });
    expect([offered(left), offered(early), offered(due)]).toEqual([[A], [A], []]);
  });

  it("focusLine keeps a line offered with no hide when the pointer comes back inside the grace", () => {
    const back = run([
      { kind: "enter", key: A, at: 1000 },
      { kind: "leave", key: A, at: 2000 },
      { kind: "enter", key: A, at: 2050 },
      { kind: "settle", at: 2120 },
    ]);
    expect(offered(back)).toEqual([A]);
  });

  it("focusLine offers only the newly entered line at once when another line is still in its grace", () => {
    const moved = run([
      { kind: "enter", key: A, at: 1000 },
      { kind: "leave", key: A, at: 2000 },
      { kind: "enter", key: B, at: 2010 },
    ]);
    const later = focusLine(focusLine(moved, { kind: "settle", at: 2120 }), { kind: "settle", at: 5000 });
    expect([offered(moved), offered(later)]).toEqual([[B], [B]]);
  });

  it("LINE_WORDS_STYLE grows from a zero basis in longhands, with no flex shorthand", () => {
    expect(LINE_WORDS_STYLE).toEqual({ flexDirection: "row", flexWrap: "wrap", alignItems: "center", flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 });
    expect("flex" in LINE_WORDS_STYLE).toBe(false);
  });

  it("the not-offered slot is invisible, takes no pointer and is hidden from screen readers", () => {
    expect([HIDDEN_SLOT_PROPS, HIDDEN_SLOT_STYLE]).toEqual([
      { "aria-hidden": true, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" },
      { opacity: 0, pointerEvents: "none" },
    ]);
  });
});

// A PIN on the source text, not a runtime guard (T-0158): react-native-web's Pressable reports reaching a
// nested Pressable (the That's wrong button, a source chip) as a hover-out, so the line reads the pointer
// with onPointerEnter/onPointerLeave on a View; and the not-offered slot is a plain View, never pressable.
const HOVER_OUT_PROPS = /\bonHover(In|Out)\b/;
const POINTER_PROPS = /\bonPointerEnter=\{[\s\S]*?\bonPointerLeave=\{/;
const SLOT_BRANCH = /if \(shows === "nothing"\) \{\n([\s\S]*?)\n  \}/;
const SLOT_RETURNS_VIEW = /^\s*return \(\s*<View \{\.\.\.HIDDEN_SLOT_PROPS\}/;
const PRESSABLE_WORDS = /Pressable|Button|onPress|focusable|tabIndex/;

describe("the brain page reads the pointer per line, and the hidden slot is inert (T-0158, a source pin)", () => {
  it("the matchers find what they look for in hand-written text and nothing in the near misses", () => {
    expect([
      HOVER_OUT_PROPS.test("<Pressable onHoverIn={x}>"),
      HOVER_OUT_PROPS.test("<Pressable onHoverOut={x}>"),
      HOVER_OUT_PROPS.test("<View onHovering={x}>"),
      POINTER_PROPS.test("<View onPointerEnter={a}\n onPointerLeave={b}>"),
      POINTER_PROPS.test("<View onPointerEnter={a}>"),
      SLOT_BRANCH.exec('  if (shows === "nothing") {\n    return <View />;\n  }')?.[1],
      SLOT_RETURNS_VIEW.test("    return (\n      <View {...HIDDEN_SLOT_PROPS} style={x}>"),
      SLOT_RETURNS_VIEW.test("    return null;\n    return (\n      <View {...HIDDEN_SLOT_PROPS} style={x}>"),
      PRESSABLE_WORDS.test("<Button label />"),
      PRESSABLE_WORDS.test("<View style={HIDDEN_SLOT_STYLE} />"),
    ]).toEqual([true, true, false, true, false, "    return <View />;", true, false, true, false]);
  });

  it("brain-page-view.tsx passes no onHoverIn or onHoverOut and passes onPointerEnter and onPointerLeave", async () => {
    const source = await readFile(path.join(CLIENT_DIR, "brain-page-view.tsx"), "utf8");
    expect([HOVER_OUT_PROPS.test(source), POINTER_PROPS.test(source)]).toEqual([false, true]);
  });

  it("brain-correction.tsx draws the not-offered slot as a plain View with the hidden props, never a pressable", async () => {
    const branch = SLOT_BRANCH.exec(await readFile(path.join(CLIENT_DIR, "brain-correction.tsx"), "utf8"))?.[1] ?? "";
    expect([
      SLOT_RETURNS_VIEW.test(branch),
      branch.includes("style={[look.styles.buttonQuiet, HIDDEN_SLOT_STYLE]}"),
      branch.includes("<Text style={look.styles.buttonQuietText} selectable={false}>"),
      branch.includes("{CORRECTION_LABELS.thatsWrong}"),
      PRESSABLE_WORDS.test(branch),
    ]).toEqual([true, true, true, true, false]);
  });
});

describe("a page shows no ISO date and no provenance suffix (UI-19)", () => {
  const ISO_DATE = /\b\d{4}-\d{2}-\d{2}\b/;
  const SUFFIX = /\((?:observed|self-described|inferred|his correction)\)/;
  const leaks = (line: string) => ISO_DATE.test(line) || SUFFIX.test(line);
  it("every shown string of a fixed page is clean, and the matcher catches each offender and clears near misses", () => {
    const model = brainPageModel({ ok: true, text: DEAL_PAGE, truncated: false }, "deal", NOW, EAST_14);
    const shown =
      model.kind === "page"
        ? [
            ...model.properties.map((p) => p.value),
            ...[...model.summary, ...model.state, ...model.openThreads].flatMap((line) => line.parts.flatMap((part) => [part.text, part.chip ?? ""])),
            ...model.timeline.flatMap((row) => [row.date, row.chip.label, ...row.line.parts.map((part) => part.text)]),
          ]
        : [];
    expect([
      shown.length > 10,
      shown.filter(leaks),
      ["on 2026-11-30", "x (observed)", "y (self-described)", "z (inferred)", "w (his correction)"].filter((line) => !leaks(line)),
      ["observed the market", "30 Nov", "Seen 1 Dec", "(observer)"].filter(leaks),
    ]).toEqual([true, [], [], []]);
  });
});

// ---- BT-5c/T-0146 (UI-20, UI-19, BRV-3): the brain checks as sentences, each opening its pages by kind and page name. ----

const CHECK_NOW = new Date("2026-12-06T14:30:00.000Z");
const CHECK_OFFSET = () => 120;
const NO_TITLES: PageTitles = new Map();
const TITLES: PageTitles = new Map([
  ["topic/fund-nine.md", "Fund Nine"],
  ["company/pexample.md", "Pexample"],
  ["person/otto-examplar.md", "Otto Examplar"],
]);
const health = (over: Partial<BrainHealth>): BrainHealth => ({ computedAt: "2026-12-06T10:30:00.000Z", stale: [], orphans: [], conflicts: [], skipped: 0, ...over });
const page = (type: string, name: string, title: string) => ({ type, name, title });
const many = (n: number) => Array.from({ length: n }, (_, i) => `wiki/topic/p-${i}.md`);

describe("brain checks as sentences (UI-20, BRV-3)", () => {
  it.each([
    ["nothing to check", health({}), []],
    [
      "one page out of date",
      health({ stale: ["wiki/topic/fund-nine.md"] }),
      [{ key: "stale", sentence: "1 page may be out of date: Fund Nine.", button: "Open", pages: [page("topic", "fund-nine.md", "Fund Nine")], more: 0 }],
    ],
    [
      "two pages out of date, one without a listed title",
      health({ stale: ["wiki/topic/fund-nine.md", "wiki/company/acme-gulf.md"] }),
      [{ key: "stale", sentence: "2 pages may be out of date.", button: "See both", pages: [page("topic", "fund-nine.md", "Fund Nine"), page("company", "acme-gulf.md", "acme gulf")], more: 0 }],
    ],
    [
      "one page nothing links to",
      health({ orphans: ["wiki/company/pexample.md"] }),
      [{ key: "orphans", sentence: "1 page has no other page linking to it: Pexample.", button: "Open", pages: [page("company", "pexample.md", "Pexample")], more: 0 }],
    ],
    [
      "three pages nothing links to",
      health({ orphans: ["wiki/topic/p-0.md", "wiki/topic/p-1.md", "wiki/topic/p-2.md"] }),
      [{ key: "orphans", sentence: "3 pages have no other page linking to them.", button: "See 3", pages: [page("topic", "p-0.md", "p 0"), page("topic", "p-1.md", "p 1"), page("topic", "p-2.md", "p 2")], more: 0 }],
    ],
    [
      "two conflicts on one page",
      health({ conflicts: [{ page: "wiki/company/pexample.md", line: 3 }, { page: "wiki/company/pexample.md", line: 9 }] }),
      [{ key: "conflicts", sentence: "Facts disagree on 1 page: Pexample. Which is right?", button: "Open", pages: [page("company", "pexample.md", "Pexample")], more: 0 }],
    ],
    [
      "conflicts on two pages, then a page out of date, in that order",
      health({ stale: ["wiki/topic/fund-nine.md"], conflicts: [{ page: "wiki/company/pexample.md", line: 3 }, { page: "wiki/person/otto-examplar.md", line: 12 }] }),
      [
        { key: "conflicts", sentence: "Facts disagree on 2 pages. Which is right?", button: "See both", pages: [page("company", "pexample.md", "Pexample"), page("person", "otto-examplar.md", "Otto Examplar")], more: 0 },
        { key: "stale", sentence: "1 page may be out of date: Fund Nine.", button: "Open", pages: [page("topic", "fund-nine.md", "Fund Nine")], more: 0 },
      ],
    ],
  ] as Array<[string, BrainHealth, BrainCheck[]]>)("healthChecks for %s", (_label, answer, expected) => {
    expect(healthChecks(answer, TITLES)).toEqual(expected);
  });

  it("healthChecks shows ten pages of a long list and counts the rest", () => {
    const [check] = healthChecks(health({ stale: many(12) }), NO_TITLES);
    expect([check.sentence, check.button, check.pages.length, check.pages[9], check.more]).toEqual(["12 pages may be out of date.", "See 12", 10, page("topic", "p-9.md", "p 9"), 2]);
  });

  it.each([
    ["no answer yet", null, []],
    ["a refusal", { ok: false, message: "m" }, []],
    ["no record", { ok: true, record: null, running: false }, []],
    ["no invalid page", { ok: true, record: compileRecord({}), running: false }, []],
    [
      "one invalid page",
      { ok: true, record: compileRecord({ pagesInvalid: [{ page: "wiki/person/otto-examplar.md", reason: "no title" }] }), running: false },
      [{ key: "invalid", sentence: "1 page could not be read after the last update: Otto Examplar.", button: "Open", pages: [page("person", "otto-examplar.md", "Otto Examplar")], more: 0 }],
    ],
    [
      "two invalid pages",
      { ok: true, record: compileRecord({ pagesInvalid: [{ page: "wiki/person/otto-examplar.md", reason: "a" }, { page: "wiki/topic/b.md", reason: "b" }] }), running: false },
      [{ key: "invalid", sentence: "2 pages could not be read after the last update.", button: "See both", pages: [page("person", "otto-examplar.md", "Otto Examplar"), page("topic", "b.md", "b")], more: 0 }],
    ],
  ] as Array<[string, LatestCompileOutput | null, BrainCheck[]]>)("invalidChecks for %s", (_label, latest, expected) => {
    expect(invalidChecks(latest, TITLES)).toEqual(expected);
  });
});

// The compile skill's line shape (server/templates/compile-skill.ts): `- [{title A}]({type}/{page a}.md) and [{title B}]({type}/{page b}.md): {why}`.
const DUPLICATES_FILE = [
  "<!-- zaki-template: wiki/duplicates.md v1 -->",
  "# Possible duplicates",
  "",
  "Pairs of pages that may be the same person or company. Compile adds a pair here when no raw note shows they are the same.",
  "",
  "- [Otto E.](person/otto-examplar.md) and [O. Examplar](company/o-examplar.md): same surname, same email domain",
  "- [Lumi](person/lumi.md) and [Lumi T.](person/lumi-2.md): same name",
  "- Sam and Samuel might be one person",
  "",
].join("\r\n");

describe("possible duplicates as sentences (UI-20, BRV-3, CMP-6)", () => {
  it("parseDuplicates reads each pair line and counts a list line it cannot read, ignoring the marker, heading and description", () => {
    expect(parseDuplicates(DUPLICATES_FILE)).toEqual({
      pairs: [
        [page("person", "otto-examplar.md", "Otto E."), page("company", "o-examplar.md", "O. Examplar")],
        [page("person", "lumi.md", "Lumi"), page("person", "lumi-2.md", "Lumi T.")],
      ],
      unread: 1,
    });
  });

  it("parseDuplicates counts a pair whose link is not a page of the brain as unread", () => {
    expect(parseDuplicates("- [A](../../etc/passwd.md) and [B](person/b.md): x\n- [A](person/a.md) and [B](person/b.md)\n")).toEqual({
      pairs: [[page("person", "a.md", "A"), page("person", "b.md", "B")]],
      unread: 1,
    });
  });

  it.each([
    ["no answer yet", null, { checks: [], lines: [] }],
    ["no file", { ok: false, reason: "not-found" }, { checks: [], lines: [] }],
    ["an empty list", { ok: true, text: "# Possible duplicates\n\nPairs of pages.\n", truncated: false }, { checks: [], lines: [] }],
    ["another refusal", { ok: false, reason: "outside-type-folder" }, { checks: [], lines: ["Zaki could not read the list of possible duplicates."] }],
    [
      "two pairs and a line it cannot read",
      { ok: true, text: DUPLICATES_FILE, truncated: false },
      {
        checks: [
          { key: "duplicates|0", sentence: "“Otto Examplar” and “O. Examplar” might be the same person or company.", button: "See both", pages: [page("person", "otto-examplar.md", "Otto Examplar"), page("company", "o-examplar.md", "O. Examplar")], more: 0 },
          { key: "duplicates|1", sentence: "“Lumi” and “Lumi T.” might be the same person or company.", button: "See both", pages: [page("person", "lumi.md", "Lumi"), page("person", "lumi-2.md", "Lumi T.")], more: 0 },
        ],
        lines: ["1 line of the list of possible duplicates could not be read."],
      },
    ],
    [
      "a cut file",
      { ok: true, text: "- [A](person/a.md) and [B](person/b.md): x\n- x\n- y\n", truncated: true },
      {
        checks: [{ key: "duplicates|0", sentence: "“A” and “B” might be the same person or company.", button: "See both", pages: [page("person", "a.md", "A"), page("person", "b.md", "B")], more: 0 }],
        lines: ["2 lines of the list of possible duplicates could not be read.", "Only the first part of the list of possible duplicates was read."],
      },
    ],
  ] as Array<[string, BrainPageReadOutput | null, { checks: BrainCheck[]; lines: string[] }]>)("duplicateChecks for %s", (_label, answer, expected) => {
    expect(duplicateChecks(answer, TITLES)).toEqual(expected);
  });

  it("duplicateChecks shows ten pairs and counts the rest", () => {
    const text = Array.from({ length: 12 }, (_, i) => `- [A${i}](person/a-${i}.md) and [B${i}](person/b-${i}.md): x`).join("\n");
    const shown = duplicateChecks({ ok: true, text, truncated: false }, NO_TITLES);
    expect([shown.checks.length, shown.checks[9].sentence, shown.lines]).toEqual([10, "“A9” and “B9” might be the same person or company.", ["And 2 more possible duplicates."]]);
  });
});

describe("a check's button opens its own pages by kind and page name (UI-20)", () => {
  it("checkPresses sends each page's own kind, page name and title, never a path, and nothing before a press", () => {
    const opened: string[][] = [];
    const checks = [...healthChecks(health({ conflicts: [{ page: "wiki/company/pexample.md", line: 4 }], stale: ["wiki/topic/fund-nine.md"] }), TITLES), ...duplicateChecks({ ok: true, text: DUPLICATES_FILE, truncated: false }, TITLES).checks];
    const pressed = checkPresses(checks, (type, name, title) => opened.push([type, name, title]));
    const before = opened.length;
    for (const check of pressed) for (const target of check.pages) target.press();
    expect([before, opened]).toEqual([
      0,
      [
        ["company", "pexample.md", "Pexample"],
        ["topic", "fund-nine.md", "Fund Nine"],
        ["person", "otto-examplar.md", "Otto Examplar"],
        ["company", "o-examplar.md", "O. Examplar"],
        ["person", "lumi.md", "Lumi"],
        ["person", "lumi-2.md", "Lumi T."],
      ],
    ]);
  });
});

describe("the brain's page count and when it was checked (UI-20)", () => {
  const TYPES: BrainTypesListOutput = { ok: true, status: "valid", types: [{ id: "person", heading: "People" }, { id: "company", heading: "Companies" }] };
  const PEOPLE: BrainPagesListOutput = { ok: true, type: "person", pages: [{ name: "otto-examplar.md", title: "Otto Examplar", firstSummaryLine: "" }, { name: "lumi.md", title: "Lumi", firstSummaryLine: "" }], others: 3 };
  const COMPANIES: BrainPagesListOutput = { ok: true, type: "company", pages: [{ name: "pexample.md", title: "Pexample Ltd", firstSummaryLine: "" }], others: 0 };

  it("brainPagesSummary counts the pages every kind's list holds and keys their titles by kind and page name", () => {
    const summary = brainPagesSummary(TYPES, new Map([["person", PEOPLE], ["company", COMPANIES]]));
    expect([summary.count, [...summary.titles.entries()]]).toEqual([
      3,
      [
        ["person/otto-examplar.md", "Otto Examplar"],
        ["person/lumi.md", "Lumi"],
        ["company/pexample.md", "Pexample Ltd"],
      ],
    ]);
  });

  it.each([
    ["a kind's list has not answered", TYPES, new Map([["person", PEOPLE]])],
    ["a kind's list was refused", TYPES, new Map<string, BrainPagesListOutput>([["person", PEOPLE], ["company", { ok: false, reason: "unknown-type" }]])],
    ["the kinds have not answered", null, new Map([["person", PEOPLE], ["company", COMPANIES]])],
    ["the kinds were refused", { ok: false, reason: "settings-invalid" }, new Map([["person", PEOPLE], ["company", COMPANIES]])],
  ] as Array<[string, BrainTypesListOutput | null, Map<string, BrainPagesListOutput>]>)("brainPagesSummary gives no count when %s", (_label, types, lists) => {
    expect(brainPagesSummary(types, lists).count).toBeNull();
  });

  it.each([
    ["a count and a check", 743, { ok: true, health: health({}) }, "743 pages · checked 4 h ago"],
    ["one page", 1, { ok: true, health: health({}) }, "1 page · checked 4 h ago"],
    ["no count", null, { ok: true, health: health({}) }, "Checked 4 h ago"],
    ["no check recorded", 12, { ok: true, health: null }, "12 pages"],
    ["no health answer", 12, null, "12 pages"],
    ["nothing known", null, { ok: false, reason: "settings-invalid" }, null],
  ] as Array<[string, number | null, BrainHealthAnswer | null, string | null]>)("brainHeadLine for %s", (_label, count, answer, expected) => {
    expect(brainHeadLine(count, answer, CHECK_NOW, CHECK_OFFSET)).toBe(expected);
  });
});

// ---- BT-5c/T-0162 (UI-22, UI-19, UI-10): the brain page at a laptop width. ----

const CHIP = (label: string, source: string) => ({ label, note: { source, runId: "20261130T101500Z-ab12", fileName: "note.md" } });
const TOOL_NAMES: Readonly<Record<string, string>> = { notion: "Notion", gmail: "Gmail" };
const LISTED: ConnectorsList = {
  ok: true,
  connectors: { status: "valid", message: null, switchedOn: ["claude_ai_Claude_Docs", "claude_ai_Notion"], rulings: [] },
  asks: { status: "valid", message: null, open: [] },
};

describe("a timeline chip names the tool (UI-22, T-0162)", () => {
  it("sourceChipName gives the tool's name for a known source id and the link's label for an unknown one", () => {
    expect([
      sourceChipName(CHIP("notion", "notion"), TOOL_NAMES),
      sourceChipName(CHIP("mail", "gmail"), TOOL_NAMES),
      sourceChipName(CHIP("calendar", "calendar"), TOOL_NAMES),
      sourceChipName(CHIP("gmail", "calendar"), TOOL_NAMES),
      sourceChipName(CHIP("notion", "notion"), {}),
    ]).toEqual(["Notion", "Gmail", "calendar", "gmail", "notion"]);
  });

  it("sourceChipName never reads an inherited property when the source id is constructor or __proto__", () => {
    expect([sourceChipName(CHIP("constructor", "constructor"), TOOL_NAMES), sourceChipName(CHIP("__proto__", "__proto__"), TOOL_NAMES)]).toEqual([
      "constructor",
      "__proto__",
    ]);
  });

  it("sourceChipName reads the names connectors.list gives, by the production source id rule", () => {
    const names = sourceNames(LISTED);
    expect([sourceChipName(CHIP("claude-docs", "claude-docs"), names), sourceChipName(CHIP("notion", "notion"), names)]).toEqual(["Claude Docs", "Notion"]);
  });
});

describe("the brain columns at a laptop width (UI-19, T-0162)", () => {
  it("railBelow puts the rail under the page under 750 of measured width, beside it from 750, and always when narrow", () => {
    expect([railBelow(false, 749), railBelow(false, 750), railBelow(false, 2000), railBelow(false, null), railBelow(true, 2000), railBelow(true, null)]).toEqual([
      true,
      false,
      false,
      false,
      true,
      true,
    ]);
  });

  it("RAIL_BESIDE_MIN holds the rail, its divider, the page's padding and 480 of text; the kinds column is 210 wide", () => {
    expect([RAIL_BESIDE_MIN, RAIL_BESIDE_MIN >= BRAIN_WIDTHS.rail + 1 + 48 + 480, BRAIN_WIDTHS]).toEqual([750, true, { kinds: 210, pages: 240, rail: 220 }]);
  });

  it("BULLET_LINE_STYLE keeps the bullet on the first row: top-aligned, no wrap, longhands only", () => {
    expect(BULLET_LINE_STYLE).toEqual({ flexDirection: "row", flexWrap: "nowrap", alignItems: "flex-start", flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 });
    expect("flex" in BULLET_LINE_STYLE).toBe(false);
  });

  it("a timeline row is top-aligned and its entry grows from a zero basis in longhands", () => {
    expect([TIMELINE_ROW_LAYOUT, TIMELINE_ENTRY_LAYOUT, "flex" in TIMELINE_ENTRY_LAYOUT]).toEqual([
      { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start" },
      { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
      false,
    ]);
  });
});

/** A theme whose colours are sentinels, so a style is traced to the theme key it came from. */
const PAGE_THEME: PluginTheme = {
  colors: {
    surface0: "s-surface0",
    surface1: "s-surface1",
    surface2: "s-surface2",
    border: "s-border",
    foreground: "s-foreground",
    foregroundMuted: "s-foregroundMuted",
    accent: "s-accent",
    accentForeground: "s-accentForeground",
    statusSuccess: "s-statusSuccess",
    statusWarning: "s-statusWarning",
    statusDanger: "s-statusDanger",
  },
};
const WIDE_LOOK = makeLook(PAGE_THEME, { compact: false, platform: "web" }, 1200);
const NARROW_LOOK = makeLook(PAGE_THEME, { compact: false, platform: "web" }, 400);
const BELOW_STYLES = (look: typeof WIDE_LOOK) => ({
  columns: { flexDirection: "column", alignItems: "stretch" },
  page: look.styles.columnBox,
  rule: { height: 1, alignSelf: "stretch", backgroundColor: "s-border" },
  rail: look.styles.columnBox,
});

describe("the page view's one layout tree (UI-19, UI-22, T-0162 rt1 S1)", () => {
  it("pageLayoutStyles puts the rail beside the page from 750 of measured width: a row, a divider, the rail at its width", () => {
    const { frame, ...rest } = pageLayoutStyles(WIDE_LOOK, 1000);
    expect([frame, rest]).toEqual([
      { opacity: 1 },
      { columns: WIDE_LOOK.styles.columns, page: WIDE_LOOK.styles.column, rule: WIDE_LOOK.styles.columnDivider, rail: columnStyle(WIDE_LOOK, 220) },
    ]);
    expect([WIDE_LOOK.styles.columns.flexDirection, (columnStyle(WIDE_LOOK, 220) as { width?: number }).width]).toEqual(["row", 220]);
  });

  it("pageLayoutStyles puts the rail under the page under 750 and on a narrow window: a column, a rule, the rail at full width", () => {
    const below = pageLayoutStyles(WIDE_LOOK, 749);
    const narrow = pageLayoutStyles(NARROW_LOOK, 2000);
    expect([below.frame, { ...below, frame: undefined }, narrow.frame, { ...narrow, frame: undefined }]).toEqual([
      { opacity: 1 },
      { ...BELOW_STYLES(WIDE_LOOK), frame: undefined },
      { opacity: 1 },
      { ...BELOW_STYLES(NARROW_LOOK), frame: undefined },
    ]);
  });

  it("pageLayoutStyles keeps the page invisible until it is measured, in the side-by-side layout", () => {
    const unmeasured = pageLayoutStyles(WIDE_LOOK, null);
    expect([unmeasured.frame, unmeasured.columns, unmeasured.rail]).toEqual([{ opacity: 0 }, WIDE_LOOK.styles.columns, columnStyle(WIDE_LOOK, 220)]);
  });
});

// A PIN on the source text, not a runtime guard (T-0162): where the layout moves sit in the two views.
const BULLET_IN_WORDS = /<View style=\{BULLET_LINE_STYLE\}>\s*<Text style=\{styles\.bullet\}>•<\/Text>/;
const SLOT_BESIDE_CHIP =
  /<View style=\{styles\.timelineEntry\}>\s*(?:\{\/\*[^*]*\*\/\}\s*)?<View style=\{styles\.timelineWords\}>\s*<LineParts line=\{row\.line\} style=\{styles\.timelineText\} \/>\s*<\/View>\s*<View style=\{styles\.timelineUnder\}>\s*<SourceChip row=\{row\} name=\{sourceChipName\(row\.chip, names\)\} onPress=\{[^}]*\}\s*\/>\s*<ThatsWrong type=\{type\} name=\{name\} line=\{row\.line\.raw\}/;
const ROW_STYLES = /timelineRow: \{ \.\.\.TIMELINE_ROW_LAYOUT, [\s\S]*?timelineEntry: \{ \.\.\.TIMELINE_ENTRY_LAYOUT, /;
const count = (text: string, part: string) => text.split(part).length - 1;
const RAIL_MEASURED = /<View style=\{layout\.frame\} onLayout=\{[^}]*setWidth\(/;
const RAIL_RULE = /pageLayoutStyles\(look, width\)/;
const KINDS_HEADER_BARE = /<SectionHeader title=\{BRAIN_TAB_LABELS\.kinds\} \/>/;
const REFRESH_BUTTON = /<Button variant="quiet" label=\{BRAIN_TAB_LABELS\.refresh\} onPress=\{refresh\} \/>/;

const UNDER =
  "<View style={styles.timelineEntry}>\n  <View style={styles.timelineWords}>\n    <LineParts line={row.line} style={styles.timelineText} />\n  </View>\n  <View style={styles.timelineUnder}>\n  ";
// The red-team's mutant MA: the entry closed before the chip, so the chip and the slot sit beside the words again.
const BESIDE = "<View style={styles.timelineEntry}>\n  <View style={styles.timelineWords}>\n    <LineParts line={row.line} style={styles.timelineText} />\n  </View>\n</View>\n  ";

describe("the brain page's layout moves sit where T-0162 put them (a source pin)", () => {
  it("the matchers find what they look for in hand-written text and nothing in the near misses", () => {
    expect([
      BULLET_IN_WORDS.test('<View style={BULLET_LINE_STYLE}>\n  <Text style={styles.bullet}>•</Text>'),
      BULLET_IN_WORDS.test('<Text style={styles.bullet}>•</Text>\n<View style={BULLET_LINE_STYLE}>'),
      SLOT_BESIDE_CHIP.test(UNDER + "<SourceChip row={row} name={sourceChipName(row.chip, names)} onPress={p} />\n  <ThatsWrong type={type} name={name} line={row.line.raw} />"),
      SLOT_BESIDE_CHIP.test(UNDER + "<ThatsWrong type={type} name={name} line={row.line.raw} />\n<SourceChip row={row} name={sourceChipName(row.chip, names)} onPress={p} />"),
      SLOT_BESIDE_CHIP.test(UNDER + "<SourceChip row={row} name={row.chip.label} onPress={p} />\n  <ThatsWrong type={type} name={name} line={row.line.raw} />"),
      SLOT_BESIDE_CHIP.test(BESIDE + "<SourceChip row={row} name={sourceChipName(row.chip, names)} onPress={p} />\n  <ThatsWrong type={type} name={name} line={row.line.raw} />"),
      RAIL_MEASURED.test("<View style={layout.frame} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>"),
      RAIL_MEASURED.test("<View onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>"),
      RAIL_RULE.test("pageLayoutStyles(look, width)"),
      RAIL_RULE.test("pageLayoutStyles(look, null)"),
      ROW_STYLES.test("timelineRow: { ...TIMELINE_ROW_LAYOUT, gap: 1 },\n    timelineEntry: { ...TIMELINE_ENTRY_LAYOUT, gap: 2 },"),
      ROW_STYLES.test("timelineRow: { flexDirection: \"row\", gap: 1 },\n    timelineEntry: { ...TIMELINE_ENTRY_LAYOUT, gap: 2 },"),
      count("{pageColumn}{pageColumn}", "{pageColumn}"),
      KINDS_HEADER_BARE.test("<SectionHeader title={BRAIN_TAB_LABELS.kinds} />"),
      KINDS_HEADER_BARE.test("<SectionHeader title={BRAIN_TAB_LABELS.kinds} action={x} />"),
      REFRESH_BUTTON.test('<Button variant="quiet" label={BRAIN_TAB_LABELS.refresh} onPress={refresh} />'),
      REFRESH_BUTTON.test('<Button variant="quiet" label={BRAIN_TAB_LABELS.back} onPress={refresh} />'),
    ]).toEqual([true, false, true, false, false, false, true, false, true, false, true, false, 2, true, false, true, false]);
  });

  it("brain-page-view.tsx puts the bullet inside the words, the slot beside the chip under the entry, and measures for the rail", async () => {
    const source = await readFile(path.join(CLIENT_DIR, "brain-page-view.tsx"), "utf8");
    expect([BULLET_IN_WORDS.test(source), SLOT_BESIDE_CHIP.test(source), RAIL_MEASURED.test(source), RAIL_RULE.test(source), ROW_STYLES.test(source)]).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  it("brain-page-view.tsx draws the page and the rail once each, in one tree, never choosing between two trees (rt1 S1)", async () => {
    const source = await readFile(path.join(CLIENT_DIR, "brain-page-view.tsx"), "utf8");
    expect([count(source, "{pageColumn}"), count(source, "{railParts}"), count(source, "railBelow(")]).toEqual([1, 1, 0]);
  });

  it("brain-view.tsx draws the kinds header with no button and Refresh in the footer", async () => {
    const source = await readFile(path.join(CLIENT_DIR, "brain-view.tsx"), "utf8");
    expect([KINDS_HEADER_BARE.test(source), REFRESH_BUTTON.test(source)]).toEqual([true, true]);
  });
});
