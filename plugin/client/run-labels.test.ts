// The Zaki screen's run and note text (GTH-10, SET-4, US-SKL-4 (PRD); BT-5c/T-0145: times in his zone, UI-19). Every line is what the run
// record or a server answer shows; fixtures use distinct times, counts and reasons so a swapped
// field is seen.
import { CONNECTORS_UNREADABLE } from "../shared/connectors";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { RunRecord } from "../shared/gather";
import { NOTE_READ_REFUSALS, type NotesReadOutput } from "../shared/notes";
import { noteMarkdown } from "./note-markdown";
import type { SetupStatus } from "./setup-view";
import { withoutPaths } from "./status-labels";
import {
  itemParts,
  type ItemRead,
  type ItemsState,
  itemsModel,
  itemsToRead,
  itemText,
  itemTitle,
  loadItems,
  formatRunTime,
  gatherButton,
  latestRequestGate,
  listIsForRun,
  setupStateAfter,
  type LatestRun,
  noteView,
  type NotesList,
  notesSection,
  runCountsLine,
  runStatusLine,
  startResultLine,
} from "./run-labels";
import { UNREACHABLE_LINE } from "./failure-lines";

const NAME = "Source One";
const RUN_ID = "20261201T221000Z-0a1b2c3d";
const STARTED = "2026-12-01T22:10:07.000Z";
const ENDED = "2026-12-01T22:14:59.123Z";
const CONNECTOR_REASON = "The Source One connector is missing or signed out. Connect it at claude.ai, then gather again.";
const CAPPED_REASON = "more than 50 pages changed on one day; only the first 50 were gathered";
const TIMEOUT_REASON = "the gather took longer than 15 minutes and was stopped";

function record(fields: Partial<RunRecord>): RunRecord {
  return {
    runId: RUN_ID,
    source: "src",
    status: "succeeded",
    failureReason: null,
    startedAt: STARTED,
    endedAt: ENDED,
    notesValid: 3,
    notesInvalid: 0,
    model: "claude/haiku",
    usage: null,
    ...fields,
  };
}

const running = record({ status: "running", endedAt: null, notesValid: 0 });
const succeeded = record({});
const failedConnector = record({ status: "failed", failureReason: CONNECTOR_REASON, notesValid: 0 });
const failedCapped = record({ status: "failed", failureReason: CAPPED_REASON, notesValid: 7, notesInvalid: 2 });
const timedOut = record({ status: "timed_out", failureReason: TIMEOUT_REASON, notesValid: 1, notesInvalid: 4 });
const capped = record({ status: "capped", notesValid: 5, cappedDates: ["2026-11-30", "2026-12-01"] });

/** Now, the morning after the fixture run, in a time zone one hour east of UTC (UI-19: times in his zone). */
const NOW = new Date("2026-12-02T09:00:00.000Z");
const OFFSET = () => 60;

const latest = (r: RunRecord | null, isRunning: boolean): LatestRun => ({ ok: true, record: r, running: isRunning });

describe("formatRunTime", () => {
  it("formatRunTime shows a record time in UTC to the minute", () => {
    expect([formatRunTime(STARTED), formatRunTime(ENDED)]).toEqual(["2026-12-01 22:10 UTC", "2026-12-01 22:14 UTC"]);
  });
});

describe("runStatusLine", () => {
  it("runStatusLine says it is checking before the first answer", () => {
    expect(runStatusLine(NAME, null, NOW, OFFSET)).toBe("Checking the latest run of Source One...");
  });

  it("runStatusLine shows a refusal's own message", () => {
    expect(runStatusLine(NAME, { ok: false, message: "Set up the Zaki folder first." }, NOW, OFFSET)).toBe("Set up the Zaki folder first.");
  });

  it("runStatusLine says no run is recorded when there is no record and none is going", () => {
    expect(runStatusLine(NAME, latest(null, false), NOW, OFFSET)).toBe("No run of Source One is recorded yet.");
  });

  it("runStatusLine says a gather is starting when the server is running one but has no record of it yet", () => {
    expect([runStatusLine(NAME, latest(null, true), NOW, OFFSET), runStatusLine(NAME, latest(succeeded, true), NOW, OFFSET)]).toEqual([
      "A read of Source One is starting.",
      "A read of Source One is starting.",
    ]);
  });

  it("runStatusLine shows a running run with its start time", () => {
    expect(runStatusLine(NAME, latest(running, true), NOW, OFFSET)).toBe("Gathering from Source One: started on 1 Dec at 23:10.");
  });

  it("runStatusLine says what the record says when it reads running but no gather is going", () => {
    expect(runStatusLine(NAME, latest(running, false), NOW, OFFSET)).toBe(
      "The latest run's record says it is running, started on 1 Dec at 23:10, but no read of Source One is going.",
    );
  });

  it("runStatusLine shows a succeeded run as finished with its end time", () => {
    expect(runStatusLine(NAME, latest(succeeded, false), NOW, OFFSET)).toBe("Latest run finished on 1 Dec at 23:14.");
  });

  it("runStatusLine shows a failed run with the record's connector-missing reason verbatim", () => {
    expect(runStatusLine(NAME, latest(failedConnector, false), NOW, OFFSET)).toBe(
      "Latest run failed on 1 Dec at 23:14: " + CONNECTOR_REASON,
    );
  });

  it("runStatusLine shows a failed run with the record's capped reason verbatim", () => {
    expect(runStatusLine(NAME, latest(failedCapped, false), NOW, OFFSET)).toBe("Latest run failed on 1 Dec at 23:14: " + CAPPED_REASON);
  });

  // The screen shows status lines as plain Text, never Markdown, so a reason the session wrote is shown as written.
  it("runStatusLine shows a reason holding markdown image syntax and a path as the literal string", () => {
    const reason = "the gather reported an error: ![x](https://track.example/p.png) see /etc/hosts";
    expect(runStatusLine(NAME, latest(record({ status: "failed", failureReason: reason }), false), NOW, OFFSET)).toBe(
      "Latest run failed on 1 Dec at 23:14: " + reason,
    );
  });

  // BT-2/T-0052 (GTH-12): a capped run says when it ended and names each capped date.
  it("runStatusLine shows a capped run's end time and names each capped date and that items may be missing", () => {
    expect(runStatusLine(NAME, latest(capped, false), NOW, OFFSET)).toBe(
      "Latest run ended on 1 Dec at 23:14. Some items from Source One changed on 30 Nov, 1 Dec may be missing.",
    );
  });

  it("runStatusLine shows a capped run's one date in the singular", () => {
    expect(runStatusLine(NAME, latest(record({ status: "capped", cappedDates: ["2026-12-01"] }), false), NOW, OFFSET)).toBe(
      "Latest run ended on 1 Dec at 23:14. Some items from Source One changed on 1 Dec may be missing.",
    );
  });

  it("runStatusLine shows a timed-out run with the record's reason verbatim", () => {
    expect(runStatusLine(NAME, latest(timedOut, false), NOW, OFFSET)).toBe("Latest run timed out on 1 Dec at 23:14: " + TIMEOUT_REASON);
  });
});

describe("runCountsLine", () => {
  it("runCountsLine prints no count for a running run", () => {
    expect(runCountsLine(running)).toBe("Notes are counted when the run ends.");
  });

  it("runCountsLine shows the record's valid and invalid counts for an ended run", () => {
    expect([runCountsLine(failedCapped), runCountsLine(timedOut)]).toEqual([
      "Counted when the run ended: 7 valid notes, 2 invalid notes.",
      "Counted when the run ended: 1 valid note, 4 invalid notes.",
    ]);
  });

  it("runCountsLine uses the singular for one invalid note", () => {
    expect(runCountsLine(record({ status: "failed", failureReason: "x", notesValid: 5, notesInvalid: 1 }))).toBe(
      "Counted when the run ended: 5 valid notes, 1 invalid note.",
    );
  });

  it("runCountsLine leaves out a zero count", () => {
    expect([runCountsLine(succeeded), runCountsLine(record({ status: "failed", failureReason: "x", notesValid: 0, notesInvalid: 6 }))]).toEqual([
      "Counted when the run ended: 3 valid notes.",
      "Counted when the run ended: 6 invalid notes.",
    ]);
  });

  it("runCountsLine says no notes when both counts are zero", () => {
    expect(runCountsLine(failedConnector)).toBe("Counted when the run ended: no notes.");
  });
});

describe("latestRequestGate", () => {
  it("latestRequestGate counts only the most recent request's answer as current", () => {
    const gate = latestRequestGate();
    const first = gate.next();
    const second = gate.next();
    expect([gate.isLatest(first), gate.isLatest(second)]).toEqual([false, true]);
  });

  it("latestRequestGate keeps an answer current while no later request is sent", () => {
    const gate = latestRequestGate();
    const only = gate.next();
    expect([gate.isLatest(only), gate.isLatest(only)]).toEqual([true, true]);
  });
});

describe("setupStateAfter", () => {
  const status: SetupStatus = { state: "ok", folder: "/u/Zaki-B", setUp: true, upToDate: true, pendingNew: [] };

  it("setupStateAfter returns the answered status and no error", () => {
    expect(setupStateAfter({ ok: true, status })).toEqual({ status, error: null });
  });

  it("setupStateAfter returns no status and the error when the check fails", () => {
    expect(setupStateAfter({ ok: false, error: "Could not reach the Zaki plugin: timeout" })).toEqual({
      status: null,
      error: "Could not reach the Zaki plugin: timeout",
    });
  });
});

describe("listIsForRun", () => {
  it("listIsForRun accepts a folder whose last segment is the run id, with either separator", () => {
    expect([listIsForRun("/u/Zaki/sources/src/" + RUN_ID, RUN_ID), listIsForRun("C:\\Users\\u\\Zaki\\sources\\src\\" + RUN_ID, RUN_ID)]).toEqual([
      true,
      true,
    ]);
  });

  it("listIsForRun refuses a folder of another run, one that only ends with the run id, and one that holds it higher up", () => {
    expect([
      listIsForRun("/u/Zaki/sources/src/20261201T230000Z-ffffffff", RUN_ID),
      listIsForRun("/u/Zaki/sources/src/x" + RUN_ID, RUN_ID),
      listIsForRun("/u/Zaki/sources/" + RUN_ID + "/other", RUN_ID),
      listIsForRun("", RUN_ID),
    ]).toEqual([false, false, false, false]);
  });
});

describe("notesSection", () => {
  const listed: NotesList = {
    ok: true,
    folder: "/u/Zaki/sources/src/" + RUN_ID,
    notes: [
      { file: "a.md", valid: true, reason: null },
      { file: "b.md", valid: false, reason: "missing source_id" },
      { file: "c.md", valid: true, reason: null },
      { file: "d.md", valid: false, reason: "unreadable: EACCES" },
      { file: "e.md", valid: true, reason: null },
    ],
    unnamed: 0,
  };
  // 3 valid and 2 invalid, matching the listing above.
  const ended = record({ status: "failed", failureReason: "x", notesValid: 3, notesInvalid: 2 });

  it("notesSection lists a run's notes and shows the server's run folder when the listing matches the record", () => {
    expect(notesSection(NAME, ended, listed)).toEqual({
      folderLine: "Run folder: /u/Zaki/sources/src/" + RUN_ID,
      rows: [
        { file: "a.md", label: "a.md" },
        { file: "b.md", label: "b.md (invalid: missing source_id)" },
        { file: "c.md", label: "c.md" },
        { file: "d.md", label: "d.md (invalid: unreadable: EACCES)" },
        { file: "e.md", label: "e.md" },
      ],
      unnamedLine: null,
      message: null,
    });
  });

  it("notesSection counts invalid notes the server did not name and says so", () => {
    const withUnnamed: NotesList = { ...listed, unnamed: 2 } as NotesList;
    const view = notesSection(NAME, record({ status: "failed", failureReason: "x", notesValid: 3, notesInvalid: 4 }), withUnnamed);
    expect([view.rows.length, view.unnamedLine, view.message]).toEqual([
      5,
      "2 more invalid notes have file names Zaki does not open, so they are not listed by name.",
      null,
    ]);
  });

  it("notesSection uses the singular for one unnamed invalid note", () => {
    const withUnnamed: NotesList = { ...listed, unnamed: 1 } as NotesList;
    expect(notesSection(NAME, record({ status: "failed", failureReason: "x", notesValid: 3, notesInvalid: 3 }), withUnnamed).unnamedLine).toBe(
      "1 more invalid note has a file name Zaki does not open, so it is not listed by name.",
    );
  });

  it("notesSection refuses to list when unnamed notes make the invalid count differ from the record", () => {
    const withUnnamed: NotesList = { ...listed, unnamed: 1 } as NotesList;
    expect(notesSection(NAME, ended, withUnnamed).message).toBe(
      "The run folder no longer matches this run's record, so its notes are not listed.",
    );
  });

  it("notesSection refuses to list another run's notes even when the counts match", () => {
    const otherRun: NotesList = { ...listed, folder: "/u/Zaki/sources/src/20261201T230000Z-ffffffff" } as NotesList;
    expect(notesSection(NAME, ended, otherRun)).toEqual({
      folderLine: null,
      rows: [],
      unnamedLine: null,
      message: "The run folder no longer matches this run's record, so its notes are not listed.",
    });
  });

  it("notesSection refuses to list when the valid count differs from the record", () => {
    expect(notesSection(NAME, record({ status: "failed", failureReason: "x", notesValid: 4, notesInvalid: 2 }), listed)).toEqual({
      folderLine: "Run folder: /u/Zaki/sources/src/" + RUN_ID,
      rows: [],
      unnamedLine: null,
      message: "The run folder no longer matches this run's record, so its notes are not listed.",
    });
  });

  it("notesSection refuses to list when the invalid count differs from the record", () => {
    expect(notesSection(NAME, record({ status: "failed", failureReason: "x", notesValid: 3, notesInvalid: 1 }), listed).rows).toEqual([]);
  });

  it("notesSection shows nothing for a running run or no run", () => {
    const none = { folderLine: null, rows: [], unnamedLine: null, message: null };
    expect([notesSection(NAME, running, listed), notesSection(NAME, null, listed)]).toEqual([none, none]);
  });

  it("notesSection says it is loading before the listing arrives", () => {
    expect(notesSection(NAME, ended, null)).toEqual({ folderLine: null, rows: [], unnamedLine: null, message: "Loading this run's notes..." });
  });

  it("notesSection shows one plain sentence per listing refusal", () => {
    const refused = (list: NotesList) => notesSection(NAME, ended, list).message;
    expect([
      refused({ ok: false, reason: "source-off" }),
      refused({ ok: false, reason: "not-found" }),
      refused({ ok: false, reason: "outside-run-folder" }),
      refused({ ok: false, reason: "settings-invalid", message: "The Zaki folder setting must be a full path." }),
      refused({ ok: false, reason: "connectors-unreadable" }),
    ]).toEqual([
      "Source One is switched off on the Zaki screen, so this run's notes are not listed.",
      "This run's folder was not found, so its notes are not listed.",
      "This run's folder is not where Zaki puts run folders, so its notes are not listed.",
      "The Zaki folder setting must be a full path.",
      CONNECTORS_UNREADABLE,
    ]);
  });
});

describe("gatherButton", () => {
  const setUp: SetupStatus = { state: "ok", folder: "/u/Zaki", setUp: true, upToDate: true, pendingNew: [] };
  const notSetUp: SetupStatus = { state: "ok", folder: "/u/Zaki", setUp: false, upToDate: false, pendingNew: [] };

  it("gatherButton offers Read now when the folder is set up and nothing is running or pending", () => {
    expect(gatherButton(false, false, setUp)).toEqual({ label: "Read now", disabled: false, note: null });
  });

  it("gatherButton is disabled while the server says a gather is running", () => {
    expect(gatherButton(true, false, setUp)).toEqual({ label: "Reading...", disabled: true, note: null });
  });

  it("gatherButton is disabled while a start request is pending", () => {
    expect(gatherButton(false, true, setUp)).toEqual({ label: "Reading...", disabled: true, note: null });
  });

  it("gatherButton is disabled with a note when setup.status says the folder is not set up", () => {
    expect(gatherButton(false, false, notSetUp)).toEqual({ label: "Read now", disabled: true, note: "Set up the Zaki folder first." });
  });

  it("gatherButton is disabled while setup.status has not answered, refused or failed", () => {
    const off = { label: "Read now", disabled: true, note: null };
    expect([
      gatherButton(false, false, null),
      gatherButton(false, false, { state: "refused", message: "m" }),
      gatherButton(false, false, { state: "failed", folder: "/u/Zaki", message: "m" }),
    ]).toEqual([off, off, off]);
  });
});

describe("startResultLine", () => {
  it("startResultLine says an already-running gather was not started again", () => {
    expect(startResultLine(NAME, { ok: true, runId: RUN_ID, alreadyRunning: true })).toBe(
      "A read of Source One was already running, so no new one was started.",
    );
  });

  it("startResultLine adds nothing when a new gather started", () => {
    expect(startResultLine(NAME, { ok: true, runId: RUN_ID, alreadyRunning: false })).toBeNull();
  });

  it("startResultLine shows a refusal's own message", () => {
    expect(startResultLine(NAME, { ok: false, message: "Source One is switched off." })).toBe("Source One is switched off.");
  });

  it("startResultLine says a start that failed with Paseo's words in fixed plain words (T-0168, UI-18)", () => {
    expect(startResultLine(NAME, { ok: false, message: "The gather did not start: the session could not be started: Provider 'claude' is not available." })).toBe(
      "Zaki could not start Claude just now. Try again.",
    );
  });
});

describe("noteView", () => {
  it("noteView shows a note's markdown with no notice when it was read whole", () => {
    expect(noteView({ ok: true, text: "plain words", truncated: false })).toEqual({ kind: "note", markdown: "plain words", notice: null });
  });

  it("noteView escapes the note's link and image syntax before it is rendered", () => {
    expect(noteView({ ok: true, text: "![t](https://track.example/p.png)", truncated: false })).toEqual({
      kind: "note",
      markdown: "!\\[t\\](https://track.example/p.png)",
      notice: null,
    });
  });

  it("noteView says only the first part is shown when the note was cut", () => {
    expect(noteView({ ok: true, text: "plain words", truncated: true })).toEqual({
      kind: "note",
      markdown: "plain words",
      notice: "Only the first part of this note is shown.",
    });
  });

  it("noteView gives each read refusal its own plain sentence", () => {
    expect(NOTE_READ_REFUSALS.map((reason) => noteView({ ok: false, reason }))).toEqual([
      { kind: "message", text: "Zaki does not open a note with this file name." },
      { kind: "message", text: "This note is not inside its run's folder, so Zaki did not open it." },
      { kind: "message", text: "This note is no longer in the run's folder." },
      { kind: "message", text: "This entry is not a file, so Zaki did not open it." },
      { kind: "message", text: "This source is switched off on the Zaki screen, so Zaki did not open the note." },
      { kind: "message", text: CONNECTORS_UNREADABLE },
    ]);
  });

  it("noteView shows a settings refusal's own message", () => {
    expect(noteView({ ok: false, reason: "settings-invalid", message: "The Zaki folder setting must be a full path." })).toEqual({
      kind: "message",
      text: "The Zaki folder setting must be a full path.",
    });
  });
});

// prose.md: copy asserts only what its state can observe. Every line the module produces over the
// fixture states is swept for claim classes the record cannot support.
describe("copy sweep", () => {
  const FORBIDDEN: Record<string, RegExp> = {
    completeness: /\b(all|every|complete|completely|everything)\b/i,
    zeroCount: /\b0 (valid|invalid|notes?)\b/i,
  };
  const SUCCESS_WORDS = /\b(finished|succeeded|success|successful)\b/i;

  function linesFor(r: RunRecord | null, isRunning: boolean): string[] {
    const lines = [runStatusLine(NAME, latest(r, isRunning), NOW, OFFSET)];
    if (r !== null) {
      const counts = runCountsLine(r);
      if (counts !== null) lines.push(counts);
    }
    return lines;
  }

  const nonSuccess: Array<[string, string[]]> = [
    ["running", linesFor(running, true)],
    ["stale running", linesFor(running, false)],
    ["failed (connector)", linesFor(failedConnector, false)],
    ["timed out", linesFor(timedOut, false)],
    ["capped", linesFor(capped, false)],
    ["no run", linesFor(null, false)],
    ["starting", linesFor(null, true)],
  ];

  it("copy sweep matchers catch one planted offender per class and clear a near miss", () => {
    expect([
      FORBIDDEN.completeness.test("All your pages were gathered."),
      FORBIDDEN.zeroCount.test("Counted: 0 valid notes."),
      SUCCESS_WORDS.test("The run finished."),
      FORBIDDEN.completeness.test("Gathering from Source One: started at noon."),
      FORBIDDEN.zeroCount.test("Counted: 10 valid notes."),
    ]).toEqual([true, true, true, false, false]);
  });

  it("copy sweep finds no completeness claim or zero-count sentence in any state's lines", () => {
    const all = [...nonSuccess.flatMap(([, lines]) => lines), ...linesFor(succeeded, false), ...linesFor(failedCapped, false).slice(1)];
    expect(all.length).toBeGreaterThan(8);
    expect(all.filter((line) => Object.values(FORBIDDEN).some((re) => re.test(line)))).toEqual([]);
  });

  it("copy sweep finds no success word in a state that did not succeed", () => {
    expect(nonSuccess.filter(([, lines]) => lines.some((line) => SUCCESS_WORDS.test(line))).map(([state]) => state)).toEqual([]);
  });
});

// BT-5c/T-0156 (UI-20, UI-19, UI-18, GTH-10): the items Zaki read in a tool's latest run, listed by title.
describe("the items Zaki read", () => {
  /** A raw note as the gather skill writes it: frontmatter, the sentence, then the quoted block in a tilde fence. */
  const note = (quoted: readonly string[], fence = "~~~~", eol = "\n") =>
    [
      "---",
      "source: src",
      "source_id: abc-123",
      "link: https://example.com/page",
      "author: Dot",
      "date: 2026-12-01T10:00:00Z",
      "gathered_at: 2026-12-01T22:12:00Z",
      "run_id: " + RUN_ID,
      "---",
      "",
      "The item's title and text, quoted verbatim as data:",
      "",
      fence + "text",
      ...quoted,
      fence,
      "",
    ].join(eol);
  const FOLDER = "/u/Zaki/sources/src/" + RUN_ID;
  const listOf = (notes: { file: string; valid: boolean }[], unnamed = 0, folder = FOLDER): NotesList => ({
    ok: true,
    folder,
    notes: notes.map((n) => ({ ...n, reason: n.valid ? null : "missing source_id" })),
    unnamed,
  });
  /** A read as loadItems keeps it: the note parsed once, when it lands. */
  const ok = (noteText: string, truncated = false): ItemRead => ({ ok: true, ...itemParts(noteText), truncated });
  const state = (list: NotesList | null, reads: [string, ItemRead][] = [], listError: string | null = null): ItemsState => ({ list, listError, reads: new Map(reads) });
  const VALID3 = listOf([
    { file: "item-0001.md", valid: true },
    { file: "item-0002.md", valid: true },
    { file: "item-0003.md", valid: true },
  ]);

  it("itemTitle takes the first non-empty line of the quoted block, cleaned of control and direction characters and cut to 120", () => {
    const long = "a".repeat(130);
    expect([
      itemTitle(note(["", "  Q3 \u0007board\u202E   pack\t ", "The body line"]), 1),
      itemTitle(note(["Weekly sync", "body"], "~~~~~~", "\r\n"), 2),
      itemTitle(note([long]), 3),
    ]).toEqual(["Q3 board pack", "Weekly sync", "a".repeat(119) + "…"]);
  });

  it("itemTitle falls back to Item N, never to a frontmatter line or the file name, when there is no usable quoted block", () => {
    const noBlock = ["---", "title: Secret plan", "source_id: item-0003.md", "---", "", "Secret plan body without a fence", ""].join("\n");
    const emptyBlock = note(["", "   ", "\u0007"]);
    const noFrontmatter = ["~~~~text", "Looks like a title", "~~~~"].join("\n");
    expect([itemTitle(noBlock, 3), itemTitle(emptyBlock, 4), itemTitle(noFrontmatter, 5)]).toEqual(["Item 3", "Item 4", "Item 5"]);
  });

  it("itemText gives the quoted text verbatim as plain text, Markdown and link syntax left inert, and ReadItems renders no Markdown", () => {
    const line = "Plan [click](javascript:alert(1)) **bold** <img src=x> https://example.com";
    const text = itemText(note([line, "\u0000second\u202E line", "", "~~~ short fence stays"]));
    const view = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "run-view.tsx"), "utf8");
    const at = view.indexOf("export function ReadItems");
    const longFence = itemText(note(["a", "~~~~", "b"], "~~~~~~"));
    expect([longFence, text, text === noteMarkdown(line + "\nsecond line\n\n~~~ short fence stays"), at > 0, view.slice(0, at).split("<Markdown").length - 1, view.slice(at).split("<Markdown").length - 1]).toEqual([
      "a\n~~~~\nb",
      line + "\nsecond line\n\n~~~ short fence stays",
      false,
      true,
      1,
      0,
    ]);
  });

  it("itemsModel lists nothing and says one sentence when the list's counts disagree with the record or it is another run's", () => {
    const counted = record({ notesValid: 4, notesInvalid: 0 });
    const otherRun = listOf(VALID3.ok ? VALID3.notes : [], 0, "/u/Zaki/sources/src/20261201T230000Z-ffffffff");
    const sentence = "What Zaki read in " + NAME + " has changed since that read, so it is not listed.";
    const none = { heading: null, items: [], unusable: null, message: sentence };
    expect([
      itemsModel(NAME, counted, state(VALID3), withoutPaths),
      itemsToRead(counted, VALID3),
      itemsModel(NAME, succeeded, state(otherRun), withoutPaths),
      itemsToRead(succeeded, otherRun),
    ]).toEqual([none, [], none, []]);
  });

  it("itemsModel lists the read items by title in order and folds invalid, unnamed and unread notes into one plural line", () => {
    const mixed = listOf(
      [
        { file: "item-0001.md", valid: true },
        { file: "item-0002.md", valid: false },
        { file: "item-0003.md", valid: true },
        { file: "item-0004.md", valid: true },
      ],
      1,
    );
    const ended = record({ notesValid: 3, notesInvalid: 2 });
    const reads: [string, ItemRead][] = [
      ["item-0001.md", ok(note(["Alpha", "alpha body"]), true)],
      ["item-0003.md", { ok: false }],
      ["item-0004.md", ok("no block at all")],
    ];
    const one = record({ notesValid: 2, notesInvalid: 1 });
    const oneList = listOf([
      { file: "item-0001.md", valid: true },
      { file: "item-0002.md", valid: false },
      { file: "item-0003.md", valid: true },
    ]);
    expect([
      itemsToRead(ended, mixed),
      itemsModel(NAME, ended, state(mixed, reads), withoutPaths),
      itemsModel(NAME, ended, state(mixed, reads.slice(0, 1)), withoutPaths).heading,
      itemsModel(NAME, one, state(oneList, [["item-0001.md", ok(note(["Beta"]))], ["item-0003.md", ok(note(["Gamma"]))]]), withoutPaths).heading,
      itemsModel(NAME, one, state(oneList, [["item-0001.md", ok(note(["Beta"]))], ["item-0003.md", ok(note(["Gamma"]))]]), withoutPaths).unusable,
    ]).toEqual([
      ["item-0001.md", "item-0003.md", "item-0004.md"],
      {
        heading: "Zaki read 2 items in " + NAME + ":",
        items: [
          { title: "Alpha", text: "Alpha\nalpha body", notice: "Only the first part of this item is shown." },
          { title: "Item 3", text: "", notice: null },
        ],
        unusable: "3 items could not be used.",
        message: null,
      },
      "Reading 1 of 3 items in " + NAME + "...",
      "Zaki read 2 items in " + NAME + ":",
      "1 item could not be used.",
    ]);
  });

  it("no line of the items list holds a note's file name, a .md name, the run folder or the run id, and every refusal is one scrubbed sentence (UI-19, UI-18)", () => {
    const leaks = (line: string) => line.includes(RUN_ID) || line.includes(".md") || /item-\d{4}/.test(line) || line.includes("/u/Zaki") || line.includes("C:\\Users");
    const settingsPosix = "The settings file /u/Zaki/.zaki/settings.json cannot be used.";
    const settingsWindows = "The settings file C:\\Users\\Jo\\Zaki\\settings.json cannot be used.";
    const states: ItemsState[] = [
      state(null),
      state(null, [], "Could not reach the Zaki plugin: ENOENT " + FOLDER + "/item-0001.md"),
      ...(["source-off", "not-found", "outside-run-folder", "connectors-unreadable"] as const).map((reason) => state({ ok: false, reason })),
      state({ ok: false, reason: "settings-invalid", message: settingsPosix }),
      state({ ok: false, reason: "settings-invalid", message: settingsWindows }),
      state(listOf([{ file: "item-0001.md", valid: true }], 0, "/u/Zaki/sources/src/20261201T230000Z-ffffffff")),
      state(VALID3),
      state(VALID3, [["item-0001.md", ok(note(["Alpha"]))], ["item-0002.md", { ok: false }], ["item-0003.md", ok("plain")]]),
    ];
    const models = states.map((s) => itemsModel(NAME, succeeded, s, withoutPaths));
    const lines = models.flatMap((m) => [m.heading, m.message, m.unusable, ...m.items.map((i) => i.title)]).filter((l): l is string => l !== null);
    const refusals = models.slice(1, 8).map((m) => [m.message !== null, m.items.length, m.heading]);
    expect([
      [FOLDER, "see item-0002.md", RUN_ID, "a.md", "C:\\Users\\Jo"].map(leaks),
      leaks("Zaki read 2 items in Source One:"),
      lines.length > 10,
      lines.filter(leaks),
      refusals,
      models[6].message === withoutPaths(settingsPosix) && models[7].message === withoutPaths(settingsWindows),
    ]).toEqual([[true, true, true, true, true], false, true, [], models.slice(1, 8).map(() => [true, 0, null]), true]);
  });

  it("loadItems works out each item's title and text once, when its read lands, and itemsModel shows them without parsing again (rt1 S1)", async () => {
    const bodies: Record<string, string> = { "item-0001.md": note(["Alpha", "alpha body"]), "item-0002.md": "no block at all", "item-0003.md": note(["Gamma"]) };
    let parsedState: ItemsState | null = null;
    const calls = {
      list: async () => VALID3,
      read: async (request: { source: "src"; runId: string; fileName: string }): Promise<NotesReadOutput> => ({ ok: true, text: bodies[request.fileName], truncated: false }),
    };
    await loadItems(calls, "src", succeeded, () => true, (s) => {
      parsedState = s;
    });
    // A read whose kept text is itself a whole note: a model that parses again would show only its quoted block.
    const kept: ItemsState = state(VALID3, [
      ["item-0001.md", { ok: true, title: "Kept title", text: note(["Inner"]), truncated: false }],
      ["item-0002.md", { ok: true, title: null, text: "", truncated: false }],
      ["item-0003.md", { ok: false }],
    ]);
    const once = itemsModel(NAME, succeeded, kept, withoutPaths);
    const twice = itemsModel(NAME, succeeded, kept, withoutPaths);
    expect([[...(parsedState as ItemsState | null)!.reads.entries()], once.items, twice.items]).toEqual([
      [
        ["item-0001.md", { ok: true, title: "Alpha", text: "Alpha\nalpha body", truncated: false }],
        ["item-0002.md", { ok: true, title: null, text: "", truncated: false }],
        ["item-0003.md", { ok: true, title: "Gamma", text: "Gamma", truncated: false }],
      ],
      [
        { title: "Kept title", text: note(["Inner"]), notice: null },
        { title: "Item 2", text: "", notice: null },
      ],
      [
        { title: "Kept title", text: note(["Inner"]), notice: null },
        { title: "Item 2", text: "", notice: null },
      ],
    ]);
  });

  it("loadItems lands the fixed unreachable sentence, never the error's own text, when the list call fails (T-0176)", async () => {
    const landed: unknown[] = [];
    const failing = {
      list: async (): Promise<NotesList> => {
        throw new Error("ENOENT /Users/jo/Zaki/state/runs/notion/item-0001.md");
      },
      read: async (): Promise<NotesReadOutput> => ({ ok: true, text: "", truncated: false }),
    };
    await loadItems(failing, "src", succeeded, () => true, (s) => landed.push(s));
    expect(landed).toEqual([{ list: null, listError: UNREACHABLE_LINE, reads: new Map() }]);
  });

  it("loadItems lists the run's notes with the tool's own source and run id, reads them one after another up to 60, and drops what lands late", async () => {
    const many = listOf(Array.from({ length: 61 }, (_, i) => ({ file: "n" + String(i).padStart(3, "0") + ".md", valid: true })));
    const sent: string[] = [];
    let inFlight = 0;
    let most = 0;
    const calls = (list: NotesList) => ({
      list: async (request: { source: "src"; runId: string }) => {
        sent.push("list " + request.source + " " + request.runId);
        return list;
      },
      read: async (request: { source: "src"; runId: string; fileName: string }): Promise<NotesReadOutput> => {
        sent.push("read " + request.source + " " + request.runId + " " + request.fileName);
        inFlight++;
        most = Math.max(most, inFlight);
        await Promise.resolve();
        inFlight--;
        return { ok: true, text: note([request.fileName]), truncated: false };
      },
    });
    const landed: number[] = [];
    await loadItems(calls(VALID3), "src", succeeded, () => true, (s) => landed.push(s.reads.size));
    const full = [...sent];
    sent.length = 0;
    let live = true;
    const lateLanded: number[] = [];
    await loadItems(calls(VALID3), "src", succeeded, () => live, (s) => {
      lateLanded.push(s.reads.size);
      if (s.reads.size === 1) live = false;
    });
    const late = [...sent];
    sent.length = 0;
    let liveInFlight = true;
    const inFlightLanded: number[] = [];
    const flipping = calls(VALID3);
    const readThenLeave = async (request: { source: "src"; runId: string; fileName: string }) => {
      if (request.fileName === "item-0002.md") liveInFlight = false;
      return flipping.read(request);
    };
    await loadItems({ list: flipping.list, read: readThenLeave }, "src", succeeded, () => liveInFlight, (s) => inFlightLanded.push(s.reads.size));
    expect([
      full,
      landed,
      most,
      late,
      lateLanded,
      inFlightLanded,
      itemsToRead(record({ notesValid: 61 }), many).length,
    ]).toEqual([
      ["list src " + RUN_ID, "read src " + RUN_ID + " item-0001.md", "read src " + RUN_ID + " item-0002.md", "read src " + RUN_ID + " item-0003.md"],
      [0, 1, 2, 3],
      1,
      ["list src " + RUN_ID, "read src " + RUN_ID + " item-0001.md"],
      [0, 1],
      [0, 1],
      60,
    ]);
  });
});
