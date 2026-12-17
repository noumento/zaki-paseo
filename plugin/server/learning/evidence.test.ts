// BT-5g/T-0205 (TRD Part L, DRM-4): an open episode is paired with the raw notes gathered since it started
// that share one of its evidence keys, and only note paths under sources/ ever leave the module.
import { describe, expect, it } from "vitest";
import { isTaskNotePath } from "../../shared/tasks";
import {
  evidenceKeys,
  type EvidenceEpisode,
  matchNotes,
  MATCHED_NOTES_CAP,
  type NoteEvidence,
  noteEvidence,
} from "./evidence";

// The episode starts at 09:30:15.500 on 1 December; runs are named by their UTC start second.
const STARTED = "2026-12-01T09:30:15.500Z";
const RUN_BEFORE = "20261201T093014Z-aaaaaaaa";
const RUN_SAME_SECOND = "20261201T093015Z-bbbbbbbb";
const RUN_AFTER = "20261202T080000Z-cccccccc";
const RUN_LATER = "20261203T080000Z-dddddddd";

function episode(fields: Partial<EvidenceEpisode> = {}): EvidenceEpisode {
  return {
    id: "e-0123456789ab",
    status: "open",
    started: STARTED,
    steps: [],
    files_written: [],
    last_reply: null,
    ...fields,
  };
}

function note(source: string, run: string, file: string, link: string, sourceId: string): NoteEvidence {
  return { path: `sources/${source}/${run}/${file}`, link, sourceId };
}

/** An unrelated note: its link, id and path appear in no fixture episode. */
const UNRELATED = note("slack", RUN_AFTER, "item-0009.md", "https://other.example/thread/77", "unrelated-9911");

describe("matchNotes (DRM-4)", () => {
  it("matchNotes pairs a note when its link is in Last reply", () => {
    const linked = note("notion", RUN_AFTER, "item-0001.md", "https://www.notion.so/Plan-2f1c03fd217f8000", "page-2f1c03fd");
    const sameHostOtherPage = note("notion", RUN_AFTER, "item-0002.md", "https://www.notion.so/Other-9a9a", "page-9a9a00aa");
    const result = matchNotes(
      [episode({ last_reply: "I drafted it in https://www.notion.so/Plan-2f1c03fd217f8000." })],
      [linked, sameHostOtherPage, UNRELATED],
    );
    expect(result).toEqual([{ episodeId: "e-0123456789ab", notes: [linked.path] }]);
  });

  it("matchNotes matches a link when host case or a trailing slash differ", () => {
    const a = note("mail", RUN_AFTER, "item-0001.md", "https://docs.example.com/a/b/", "doc-a1b2c3");
    const b = note("mail", RUN_AFTER, "item-0002.md", "https://docs.example.com/c", "doc-c4d5e6");
    const otherQuery = note("mail", RUN_AFTER, "item-0003.md", "https://docs.example.com/a/b?v=2", "doc-q7q8q9");
    const result = matchNotes(
      [episode({ last_reply: "See https://DOCS.Example.COM/a/b and https://docs.example.com/c/ please" })],
      [a, b, otherQuery],
    );
    expect(result[0].notes).toEqual([a.path, b.path]);
  });

  it("matchNotes pairs a note when its thread id is in a Steps file path", () => {
    const thread = note("gmail", RUN_AFTER, "item-0001.md", "", "18c2f3a9b7d4e5f6");
    const nearMiss = note("gmail", RUN_AFTER, "item-0002.md", "", "18c2f3a9b7d4e5f7");
    const inLongerRun = note("gmail", RUN_AFTER, "item-0003.md", "", "c2f3a9b7d4");
    const result = matchNotes(
      [episode({ steps: ["Read /Users/him/Downloads/thread-18c2f3a9b7d4e5f6.eml", "mcp__claude_ai_Gmail__search"] })],
      [thread, nearMiss, inLongerRun],
    );
    expect(result[0].notes).toEqual([thread.path]);
  });

  it("matchNotes pairs a note when its id is in Last reply", () => {
    const message = note("slack", RUN_AFTER, "item-0001.md", "", "1712345678.123456");
    const result = matchNotes([episode({ last_reply: "Replied in the thread (ts 1712345678.123456)." })], [message, UNRELATED]);
    expect(result[0].notes).toEqual([message.path]);
  });

  it("matchNotes pairs a note when Files written names its path, whatever the separators and case", () => {
    const a = note("gmail", RUN_AFTER, "item-0001.md", "", "msg-aa0001");
    const b = note("gmail", RUN_AFTER, "item-0002.md", "", "msg-bb0002");
    const result = matchNotes(
      [
        episode({
          files_written: [
            `/Users/him/Zaki/sources/gmail/${RUN_AFTER}/item-0001.md`,
            `C:\\Users\\him\\Zaki\\SOURCES\\Gmail\\${RUN_AFTER.toUpperCase()}\\ITEM-0002.MD`,
          ],
        }),
      ],
      [a, b, UNRELATED],
    );
    expect(result[0].notes).toEqual([a.path, b.path]);
  });

  it("matchNotes refuses a file key when the path holds a dot segment", () => {
    const target = note("gmail", RUN_AFTER, "item-0001.md", "", "msg-aa0001");
    const result = matchNotes(
      [episode({ steps: [`Read /Users/him/Zaki/x/../sources/gmail/${RUN_AFTER}/item-0001.md`, `Read ./sources/gmail/${RUN_AFTER}/./item-0001.md`] })],
      [target],
    );
    expect(result[0].notes).toEqual([]);
  });

  it("matchNotes lists an open episode with no notes when no key is shared", () => {
    const result = matchNotes([episode({ last_reply: "Nothing to see at https://nowhere.example/x", steps: ["Bash"] })], [UNRELATED]);
    expect(result).toEqual([{ episodeId: "e-0123456789ab", notes: [] }]);
  });

  it("matchNotes skips a note gathered before the episode started and keeps one from the same second", () => {
    const before = note("slack", RUN_BEFORE, "item-0001.md", "https://chat.example/t/1", "ts-100001");
    const sameSecond = note("slack", RUN_SAME_SECOND, "item-0001.md", "https://chat.example/t/2", "ts-100002");
    const result = matchNotes(
      [episode({ last_reply: "https://chat.example/t/1 and https://chat.example/t/2" })],
      [before, sameSecond],
    );
    expect(result[0].notes).toEqual([sameSecond.path]);
  });

  it("matchNotes keeps the ten oldest matches when twelve match", () => {
    const notes = Array.from({ length: 12 }, (_, i) =>
      note("slack", i < 6 ? RUN_AFTER : RUN_LATER, `item-${String(i + 1).padStart(4, "0")}.md`, "", `ts-20000${i}`),
    );
    const reply = notes.map((n) => n.sourceId).join(" ");
    const result = matchNotes([episode({ last_reply: reply })], [...notes].reverse());
    expect(MATCHED_NOTES_CAP).toBe(10);
    expect(result[0].notes).toEqual(notes.slice(0, 10).map((n) => n.path));
  });

  it("matchNotes gives the same oldest-first order whatever the input order", () => {
    const a = note("gmail", RUN_LATER, "item-0001.md", "", "msg-cc0001");
    const b = note("slack", RUN_AFTER, "item-0002.md", "", "msg-cc0002");
    const c = note("gmail", RUN_AFTER, "item-0010.md", "", "msg-cc0003");
    const d = note("gmail", RUN_AFTER, "item-0002.md", "", "msg-cc0004");
    const open = [episode({ last_reply: "msg-cc0001 msg-cc0002 msg-cc0003 msg-cc0004" })];
    const expected = [d.path, c.path, b.path, a.path];
    expect(matchNotes(open, [a, b, c, d])[0].notes).toEqual(expected);
    expect(matchNotes(open, [c, a, d, b])[0].notes).toEqual(expected);
    expect(matchNotes(open, [d, c, b, a, d])[0].notes).toEqual(expected);
  });

  it("matchNotes leaves out a closed episode and keeps open ones in input order", () => {
    const result = matchNotes(
      [episode({ id: "e-00000000000b" }), episode({ id: "e-00000000000c", status: "closed" }), episode({ id: "e-00000000000a" })],
      [],
    );
    expect(result.map((r) => r.episodeId)).toEqual(["e-00000000000b", "e-00000000000a"]);
  });

  it("matchNotes uses no link with a fragment when only one Gmail note is handed in", () => {
    const one = note("gmail", RUN_AFTER, "item-0001.md", "https://mail.google.com/mail/u/0/#inbox/18c2f3a9b7d4e5f6", "18c2f3a9b7d4e5f6");
    const result = matchNotes([episode({ last_reply: "Sent: https://mail.google.com/mail/u/0/#inbox/AAAAAAAAAAAA99" })], [one]);
    expect(result[0].notes).toEqual([]);
  });

  it("matchNotes still matches a link without a fragment when it is the only note", () => {
    const one = note("docs", RUN_AFTER, "item-0001.md", "https://docs.example.com/d/abc", "doc-ee7700");
    const result = matchNotes([episode({ last_reply: "Updated https://docs.example.com/d/abc/" })], [one]);
    expect(result[0].notes).toEqual([one.path]);
  });

  it("matchNotes pairs a note when Last reply names its path", () => {
    const named = note("slack", RUN_AFTER, "item-0001.md", "", "abcdefgh");
    const other = note("slack", RUN_AFTER, "item-0002.md", "", "ijklmnop");
    const result = matchNotes([episode({ last_reply: `I read sources/slack/${RUN_AFTER}/item-0001.md.` })], [named, other]);
    expect(result[0].notes).toEqual([named.path]);
  });

  it("matchNotes refuses a Last reply path with a dot segment", () => {
    const named = note("slack", RUN_AFTER, "item-0001.md", "", "abcdefgh");
    const result = matchNotes(
      [episode({ last_reply: `I read /Users/him/Zaki/x/../sources/slack/${RUN_AFTER}/item-0001.md` })],
      [named],
    );
    expect(result[0].notes).toEqual([]);
  });

  it("matchNotes uses no link shared by notes with different ids, but still matches the fragment's id", () => {
    const inbox = "https://mail.google.com/mail/u/0/#inbox/";
    const one = note("gmail", RUN_AFTER, "item-0001.md", `${inbox}18c2f3a9b7d4e5f6`, "18c2f3a9b7d4e5f6");
    const two = note("gmail", RUN_AFTER, "item-0002.md", `${inbox}19d3a4b5c6d7e8f9`, "19d3a4b5c6d7e8f9");
    const result = matchNotes([episode({ last_reply: `Sent: ${inbox}18c2f3a9b7d4e5f6` })], [one, two]);
    expect(result[0].notes).toEqual([one.path]);
  });

  it("matchNotes uses a link shared by two notes of one id", () => {
    const one = note("slack", RUN_AFTER, "item-0001.md", "https://chat.example/thread/42", "thread-a42x");
    const again = note("slack", RUN_LATER, "item-0001.md", "https://chat.example/thread/42", "thread-a42x");
    const result = matchNotes([episode({ last_reply: "https://chat.example/thread/42" })], [one, again]);
    expect(result[0].notes).toEqual([one.path, again.path]);
  });

  it("matchNotes never matches an id shorter than six characters or without a digit", () => {
    const short = note("gmail", RUN_AFTER, "item-0001.md", "", "12345");
    const wordy = note("gmail", RUN_AFTER, "item-0002.md", "", "inboxes");
    const result = matchNotes([episode({ last_reply: "inboxes 12345" })], [short, wordy]);
    expect(result[0].notes).toEqual([]);
  });
});

describe("matchNotes path guard (agent control)", () => {
  const LINK = "https://shared.example/doc/1";
  const offenders: NoteEvidence[] = [
    { path: "sources/../wiki/x.md", link: LINK, sourceId: "doc-000001" },
    { path: "/etc/passwd", link: LINK, sourceId: "doc-000001" },
    { path: "wiki/a.md", link: LINK, sourceId: "doc-000001" },
    { path: `sources/gmail/${RUN_AFTER}/item-0001.md/../x.md`, link: LINK, sourceId: "doc-000001" },
    { path: "C:\\x\\y.md", link: LINK, sourceId: "doc-000001" },
    { path: `sources/gmail/${RUN_AFTER}/CLAUDE`, link: LINK, sourceId: "doc-000001" },
    // Each of these names a run at the third segment, so only the path guard can refuse it.
    { path: `sources/../${RUN_AFTER}/x.md`, link: LINK, sourceId: "doc-000001" },
    { path: `wiki/gmail/${RUN_AFTER}/item-0001.md`, link: LINK, sourceId: "doc-000001" },
    { path: `sources/gmail/${RUN_AFTER}/CLAUDE.md/x.md`, link: LINK, sourceId: "doc-000001" },
  ];

  it("matchNotes returns no path that is not a note path under sources/", () => {
    const valid = note("gmail", RUN_AFTER, "item-0005.md", LINK, "doc-000001");
    const result = matchNotes([episode({ last_reply: LINK })], [...offenders, valid]);
    expect(result[0].notes).toEqual([valid.path]);
  });

  it("matchNotes returns nothing when only offending paths carry the episode's key", () => {
    const result = matchNotes([episode({ last_reply: `${LINK} doc-000001` })], offenders);
    expect(result[0].notes).toEqual([]);
  });

  it("matchNotes never turns a Steps target into an output path", () => {
    const valid = note("gmail", RUN_AFTER, "item-0001.md", "", "msg-dd0001");
    // A path outside the Zaki folder shaped like a note path selects the real note; the path returned is the note's own.
    const mirrored = note("gmail", RUN_AFTER, "item-0002.md", "", "msg-dd0002");
    const result = matchNotes(
      [
        episode({
          steps: [
            "Read ../../etc/passwd",
            `Read /Users/him/Zaki/sources/../wiki/secret.md`,
            `Write /tmp/sources/gmail/${RUN_AFTER}/item-0002.md`,
            "Read /Users/him/Zaki/sources/gmail/msg-dd0001.md",
          ],
        }),
      ],
      [valid, mirrored],
    );
    expect(result[0].notes).toEqual([valid.path, mirrored.path]);
    expect(result[0].notes.every((p) => isTaskNotePath(p) && p.startsWith("sources/"))).toBe(true);
  });
});

describe("evidenceKeys (DRM-4)", () => {
  it("evidenceKeys reads links, ids and note paths from Steps, Files written and Last reply only", () => {
    const keys = evidenceKeys({
      steps: [`Read C:\\Zaki\\sources\\gmail\\${RUN_AFTER}\\item-0003.md`],
      files_written: ["/tmp/report-77aa11.md"],
      last_reply: `Done: https://Example.com/x/ and https://example.com/y#top (ref abc123), see sources/slack/${RUN_LATER}/item-0004.md`,
    });
    expect([...keys.links]).toEqual(["https://example.com/x"]);
    expect(keys.ids.has("top")).toBe(false);
    expect(keys.ids.has("abc123")).toBe(true);
    expect(keys.ids.has("77aa11")).toBe(true);
    expect(keys.ids.has("Done")).toBe(false);
    expect([...keys.files]).toEqual([
      `sources/gmail/${RUN_AFTER.toLowerCase()}/item-0003.md`,
      `sources/slack/${RUN_LATER.toLowerCase()}/item-0004.md`,
    ]);
  });
});

describe("noteEvidence", () => {
  const path = `sources/gmail/${RUN_AFTER}/item-0001.md`;

  it("noteEvidence carries the path, link and source id when the path is a note path", () => {
    expect(noteEvidence(path, { source_id: "msg-aa0001", link: "https://mail.example/m/1", author: "x" })).toEqual({
      path,
      link: "https://mail.example/m/1",
      sourceId: "msg-aa0001",
    });
  });

  it("noteEvidence gives an empty link when the note has none", () => {
    expect(noteEvidence(path, { source_id: "msg-aa0001" })).toEqual({ path, link: "", sourceId: "msg-aa0001" });
  });

  it("noteEvidence refuses a path that is not a note path", () => {
    expect(noteEvidence("sources/../wiki/x.md", { source_id: "msg-aa0001", link: "" })).toBeNull();
  });

  it("noteEvidence refuses a note with no source id", () => {
    expect(noteEvidence(path, { link: "https://mail.example/m/1" })).toBeNull();
  });
});
