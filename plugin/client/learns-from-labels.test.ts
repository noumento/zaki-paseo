// BT-5f/T-0196 (EPI-7, GTH-10, US-LRN-1): the words of "What Zaki learns from" on the status page. Every sentence is
// pinned by equality, typed here by hand. Rows DISAGREE (kinds, a null title, two episodes of one chat and one of
// another), so a line or a title built from a neighbour's value fails. Times are read under a fixed offset (+2 h).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EPISODES_FORGET_REFUSALS, EPISODES_LIST_REFUSALS, EPISODES_READ_REFUSALS, EPISODES_REMOVE_REFUSALS } from "../shared/episodes-rpc";
import { renderEpisode } from "../server/episodes/format";
import { type Episode, EPISODE_FRONTMATTER_KEYS, EPISODE_KINDS } from "../shared/episodes";
import { UNREACHABLE_LINE } from "./failure-lines";
import { pipelineWords } from "./status-labels";
import {
  CLOSE_EPISODE,
  EPISODE_CANNOT_OPEN,
  EPISODE_GONE,
  episodeView,
  FORGET_BUTTON,
  FORGET_CONFIRM,
  FORGET_KEEP,
  FORGET_QUESTION,
  FORGET_UNFINISHED,
  forgetLine,
  LEARNS_FROM_CHECKING,
  LEARNS_FROM_EMPTY,
  LEARNS_FROM_HEADING,
  LEARNS_FROM_RECORDING_OFF,
  LEARNS_FROM_UNREADABLE,
  learnsFromModel,
  REMOVE_BUTTON,
  REMOVE_CONFIRM,
  REMOVE_FAILED,
  REMOVE_QUESTION,
  removeLine,
  rowLine,
  actionWords,
} from "./learns-from-labels";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUS_2 = () => 120;
const NOW = new Date("2026-12-11T10:00:00.000Z");

const episode = (id: string, title: string | null, date: string, kind: string, sessionId: string | null) => ({ id, title, date, kind, taskType: null, sessionId });
const ROWS = [
  episode("e-00000000000c", "Plan the *launch* [notes](javascript:alert(1)) <b>now</b>", "2026-12-11T08:30:00.000Z", "chat", "sess-chat-1"),
  episode("e-00000000000b", null, "2026-12-05T20:15:00.000Z", "task", "sess-task-2"),
  episode("e-00000000000a", "Old chat", "2025-06-01T10:00:00.000Z", "chat", "sess-chat-1"),
];
// A whole record as the server writes it, every header value distinctive so a leak names itself.
const RECORD: Episode = {
  id: "e-0a1b2c3d4e5f",
  session: "sess-UNIQ-777",
  title: "Pay the March invoice",
  kind: "task",
  task: "t-9f8e7d6c5b4a",
  project: "general",
  started: "2026-12-10T10:00:00.000Z",
  last_turn: "2026-12-10T11:00:00.000Z",
  close_by: "2026-12-24",
  status: "open",
  task_type: null,
  skill_used: null,
  edit_measure: null,
  earlier_practice: null,
  turns: ["turn-QQQ-1"],
  trigger: { kind: "message", text: "Pay it today" },
  words: ["Pay it today"],
  steps: ["Bash"],
  brain_pages: [],
  files_written: [],
  last_reply: "Done.",
  verdict: [],
  summary: null,
  outcome: null,
};
const listOk = (learnFromWork: boolean, episodes: unknown[], extra: Record<string, unknown> = {}) => ({
  answer: { ok: true, learnFromWork, episodes, unreadable: 0, more: false, ...extra },
  error: null,
});

describe("the fixed words of What Zaki learns from (EPI-7, US-LRN-1)", () => {
  it("every sentence and button label is the approved wording, the Forget question as the ticket writes it", () => {
    expect({
      LEARNS_FROM_HEADING,
      LEARNS_FROM_CHECKING,
      LEARNS_FROM_UNREADABLE,
      LEARNS_FROM_EMPTY,
      LEARNS_FROM_RECORDING_OFF,
      EPISODE_GONE,
      EPISODE_CANNOT_OPEN,
      FORGET_UNFINISHED,
      FORGET_BUTTON,
      FORGET_QUESTION,
      FORGET_CONFIRM,
      FORGET_KEEP,
      CLOSE_EPISODE,
    }).toEqual({
      LEARNS_FROM_HEADING: "What Zaki learns from",
      LEARNS_FROM_CHECKING: "Checking what Zaki has recorded...",
      LEARNS_FROM_UNREADABLE: "Zaki could not read what it has recorded.",
      LEARNS_FROM_EMPTY: "Nothing recorded yet. Your chats in Paseo show here once they finish.",
      LEARNS_FROM_RECORDING_OFF: 'Zaki is not recording your chats. Turn on "Learn from my work" in Zaki settings to let it learn from them.',
      EPISODE_GONE: "This record is no longer there.",
      EPISODE_CANNOT_OPEN: "Zaki could not open this record.",
      FORGET_UNFINISHED: "Zaki could not forget all of this chat. Press Forget again to finish.",
      FORGET_BUTTON: "Forget this chat",
      FORGET_QUESTION: "Forget this chat? Zaki deletes what it recorded from it and won't record it again.",
      FORGET_CONFIRM: "Forget",
      FORGET_KEEP: "Keep",
      CLOSE_EPISODE: "Close",
    });
  });

  it("the recording-off line names the setting through the settings screen's own label, never a retyped copy (source pin)", () => {
    const text = readFileSync(join(HERE, "learns-from-labels.ts"), "utf8");
    const count = (needle: string) => text.split(needle).length - 1;
    expect([count('import { LEARN_FROM_WORK } from "./settings-labels";'), count("LEARN_FROM_WORK.label"), count("Learn from my work")]).toEqual([1, 1, 0]);
  });
});

describe("rowLine says when, what kind and which task type (EPI-7)", () => {
  it("rowLine reads the date on his clock as people say it: today, a day this year, a day of another year", () => {
    expect([
      rowLine({ date: "2026-12-11T08:30:00.000Z", kind: "chat", taskType: null }, NOW, PLUS_2),
      rowLine({ date: "2026-12-05T20:15:00.000Z", kind: "chat", taskType: null }, NOW, PLUS_2),
      // 23:30 UTC on 31 Dec 2025 is 01:30 on 1 Jan 2026 on his clock, so no year is shown.
      rowLine({ date: "2025-12-31T23:30:00.000Z", kind: "chat", taskType: null }, NOW, PLUS_2),
      rowLine({ date: "2025-06-01T10:00:00.000Z", kind: "chat", taskType: null }, NOW, PLUS_2),
    ]).toEqual(["today at 10:30 · Chat", "5 Dec at 22:15 · Chat", "1 Jan at 01:30 · Chat", "1 Jun 2025 at 12:00 · Chat"]);
  });

  it("rowLine gives every episode kind its own word and adds the task type when there is one", () => {
    const at = "2026-12-11T08:30:00.000Z";
    expect([...EPISODE_KINDS.map((kind) => rowLine({ date: at, kind, taskType: null }, NOW, PLUS_2)), rowLine({ date: at, kind: "task", taskType: "Writing a brief" }, NOW, PLUS_2)]).toEqual([
      "today at 10:30 · Task",
      "today at 10:30 · Chat",
      "today at 10:30 · Interview",
      "today at 10:30 · History",
      "today at 10:30 · Task · Writing a brief",
    ]);
  });
});

describe("learnsFromModel lists his recorded chats or says one plain line (EPI-7, US-LRN-1)", () => {
  it("learnsFromModel keeps the server's order, each row its own title and line, and a title carrying markdown, a link or a tag as written (GTH-10)", () => {
    expect(learnsFromModel(listOk(true, ROWS), NOW, PLUS_2)).toEqual({
      rows: [
        { id: "e-00000000000c", action: { kind: "forget", sessionId: "sess-chat-1" }, title: "Plan the *launch* [notes](javascript:alert(1)) <b>now</b>", line: "today at 10:30 · Chat" },
        { id: "e-00000000000b", action: { kind: "forget", sessionId: "sess-task-2" }, title: "Untitled task", line: "5 Dec at 22:15 · Task" },
        { id: "e-00000000000a", action: { kind: "forget", sessionId: "sess-chat-1" }, title: "Old chat", line: "1 Jun 2025 at 12:00 · Chat" },
      ],
      lines: [],
    });
  });

  it("learnsFromModel never re-sorts: an answer in another order is shown in that order", () => {
    const reversed = [...ROWS].reverse();
    expect(learnsFromModel(listOk(true, reversed), NOW, PLUS_2).rows.map((row) => row.id)).toEqual(["e-00000000000a", "e-00000000000b", "e-00000000000c"]);
  });

  it("learnsFromModel names an untitled episode by its kind for each kind", () => {
    const untitled = EPISODE_KINDS.map((kind, i) => episode("e-00000000000" + (i + 1), null, "2026-12-11T08:30:00.000Z", kind, kind === "history" ? null : "s-" + i));
    expect(learnsFromModel(listOk(true, untitled), NOW, PLUS_2).rows.map((row) => row.title)).toEqual(["Untitled task", "Untitled chat", "Untitled interview", "Untitled message"]);
  });

  it("learnsFromModel says recording is off from the answer's own flag, and still lists what was recorded so he can forget it", () => {
    expect([learnsFromModel(listOk(false, []), NOW, PLUS_2), learnsFromModel(listOk(false, ROWS.slice(0, 1)), NOW, PLUS_2)]).toEqual([
      { rows: [], lines: [LEARNS_FROM_RECORDING_OFF] },
      { rows: [{ id: "e-00000000000c", action: { kind: "forget", sessionId: "sess-chat-1" }, title: "Plan the *launch* [notes](javascript:alert(1)) <b>now</b>", line: "today at 10:30 · Chat" }], lines: [LEARNS_FROM_RECORDING_OFF] },
    ]);
  });

  it("learnsFromModel shows the empty state only when recording is on and nothing is recorded, and nothing about unreadable entries or more rows", () => {
    expect([learnsFromModel(listOk(true, []), NOW, PLUS_2), learnsFromModel(listOk(true, ROWS.slice(1, 2), { unreadable: 4, more: true }), NOW, PLUS_2)]).toEqual([
      { rows: [], lines: [LEARNS_FROM_EMPTY] },
      { rows: [{ id: "e-00000000000b", action: { kind: "forget", sessionId: "sess-task-2" }, title: "Untitled task", line: "5 Dec at 22:15 · Task" }], lines: [] },
    ]);
  });

  it("learnsFromModel says it could not read for every refusal, even one reporting recording off, and for an answer that fails its schema", () => {
    const refused = EPISODES_LIST_REFUSALS.map((reason) => learnsFromModel({ answer: { ok: false, reason, learnFromWork: false }, error: null }, NOW, PLUS_2));
    const malformed = [
      { ok: true, learnFromWork: true, episodes: [{ ...ROWS[0], id: "../e-00000000000c" }], unreadable: 0, more: false },
      { ok: true, learnFromWork: "false", episodes: [], unreadable: 0, more: false },
      { ok: true, learnFromWork: true, episodes: [{ ...ROWS[0], path: "/Users/jo/Zaki/episodes/2026-12/e-00000000000c.md" }], unreadable: 0, more: false },
      "nonsense",
    ].map((answer) => learnsFromModel({ answer, error: null }, NOW, PLUS_2));
    const expected = { rows: [], lines: [LEARNS_FROM_UNREADABLE] };
    expect([refused, malformed]).toEqual([EPISODES_LIST_REFUSALS.map(() => expected), Array(4).fill(expected)]);
  });

  it("learnsFromModel says checking before an answer and the fixed unreachable sentence, never the error's text, when the call failed", () => {
    expect([
      learnsFromModel({ answer: null, error: null }, NOW, PLUS_2),
      learnsFromModel({ answer: null, error: "connect ECONNREFUSED /Users/jo/.paseo/daemon.sock" }, NOW, PLUS_2),
    ]).toEqual([
      { rows: [], lines: [LEARNS_FROM_CHECKING] },
      { rows: [], lines: [UNREACHABLE_LINE] },
    ]);
  });
});

describe("episodeView opens one record escaped as GTH-10 (EPI-7, GTH-10)", () => {
  it("episodeView escapes link, image and tag syntax in the record's text before it is rendered", () => {
    const text = '---\nid: "e-0123456789ab"\n---\n## His words\n\nSee [x](javascript:alert(1)) and ![i](http://e/x.png) and <img src=x> at https://example.com';
    expect(episodeView({ answer: { ok: true, text }, error: null })).toEqual({
      kind: "markdown",
      markdown: "## His words\n\nSee \\[x\\](javascript\\:alert(1)) and !\\[i\\](http://e/x.png) and \\<img src=x> at https://example.com",
    });
  });

  // rt1 B1: a record as the server writes it opens with a header of ids and field names Zaki adds; none reaches the screen.
  it("episodeView leaves out the record's header, so no id, session, task, turn or header key is shown, when fed a record renderEpisode wrote", () => {
    const text = renderEpisode({ ...RECORD });
    const view = episodeView({ answer: { ok: true, text }, error: null });
    const markdown = view.kind === "markdown" ? view.markdown : "";
    const lines = markdown.split("\n");
    const IDS = ["e-0a1b2c3d4e5f", "sess-UNIQ-777", "t-9f8e7d6c5b4a", "turn-QQQ-1", "general", "2026-12-24"];
    expect({
      // Positive control: every id and header key IS in what the server answered.
      inInput: [IDS.filter((id) => !text.includes(id)), EPISODE_FRONTMATTER_KEYS.filter((key) => !text.includes("\n" + key + ": "))],
      kind: view.kind,
      start: markdown.slice(0, 12),
      ids: IDS.filter((id) => markdown.includes(id)),
      keys: EPISODE_FRONTMATTER_KEYS.filter((key) => lines.some((line) => line.startsWith(key + ":") || line.startsWith(key + "\\:"))),
      words: markdown.includes("Pay it today"),
    }).toEqual({ inInput: [[], []], kind: "markdown", start: "\n## Trigger\n", ids: [], keys: [], words: true });
  });

  // Orchestrator review: the server reads a record with CR LF line endings (parseEpisodeFile), so the screen opens it too.
  it("episodeView opens a record with CR LF line endings without its header, when fed renderEpisode output with every line ending CR LF", () => {
    const text = renderEpisode({ ...RECORD }).replace(/\n/g, "\r\n");
    const view = episodeView({ answer: { ok: true, text }, error: null });
    const markdown = view.kind === "markdown" ? view.markdown : "";
    const IDS = ["e-0a1b2c3d4e5f", "sess-UNIQ-777", "t-9f8e7d6c5b4a", "turn-QQQ-1"];
    expect({
      inInput: [text.includes("\r\n"), IDS.filter((id) => !text.includes(id))],
      kind: view.kind,
      ids: IDS.filter((id) => markdown.includes(id)),
      keys: EPISODE_FRONTMATTER_KEYS.filter((key) => markdown.split(/\r?\n/).some((line) => line.startsWith(key + ":") || line.startsWith(key + "\\:"))),
      words: markdown.includes("Pay it today"),
    }).toEqual({ inInput: [true, []], kind: "markdown", ids: [], keys: [], words: true });
  });

  it("episodeView shows no text when the record has no header, an unclosed one, or one not at the start (fail closed)", () => {
    expect([
      episodeView({ answer: { ok: true, text: "## His words\n\nhello" }, error: null }),
      episodeView({ answer: { ok: true, text: '---\nid: "e-0123456789ab"\n## His words\n\nhello' }, error: null }),
      episodeView({ answer: { ok: true, text: '\n---\nid: "e-0123456789ab"\n---\n## His words\n\nhello' }, error: null }),
      episodeView({ answer: { ok: true, text: '## His words\n---\nid: "e-0123456789ab"\n---\nhello' }, error: null }),
      episodeView({ answer: { ok: true, text: "" }, error: null }),
    ]).toEqual(Array(5).fill({ kind: "message", text: EPISODE_CANNOT_OPEN }));
  });

  it("episodeView says one plain sentence for each refusal, a malformed answer and a failed call, and waits before an answer", () => {
    expect([
      ...EPISODES_READ_REFUSALS.map((reason) => episodeView({ answer: { ok: false, reason }, error: null })),
      episodeView({ answer: { ok: true, text: 42 }, error: null }),
      episodeView({ answer: null, error: "EACCES C:\\Users\\Jo\\Zaki" }),
      episodeView({ answer: null, error: null }),
    ]).toEqual([
      { kind: "message", text: EPISODE_CANNOT_OPEN },
      { kind: "message", text: EPISODE_GONE },
      { kind: "message", text: EPISODE_CANNOT_OPEN },
      { kind: "message", text: EPISODE_CANNOT_OPEN },
      { kind: "message", text: UNREACHABLE_LINE },
      { kind: "loading" },
    ]);
  });
});

describe("forgetLine says when Forget did not finish (EPI-7)", () => {
  it("forgetLine says nothing only when every record of the chat was deleted", () => {
    expect([
      forgetLine({ answer: { ok: true, deleted: 2, notDeleted: 0 }, error: null }),
      forgetLine({ answer: { ok: true, deleted: 0, notDeleted: 0 }, error: null }),
      forgetLine({ answer: { ok: true, deleted: 1, notDeleted: 1 }, error: null }),
    ]).toEqual([null, null, FORGET_UNFINISHED]);
  });

  it("forgetLine says Forget did not finish for every refusal and a malformed answer, and the unreachable sentence when the call failed", () => {
    expect([
      ...EPISODES_FORGET_REFUSALS.map((reason) => forgetLine({ answer: { ok: false, reason }, error: null })),
      forgetLine({ answer: { ok: true, deleted: 1, notDeleted: -1 }, error: null }),
      forgetLine({ answer: null, error: "ECONNRESET" }),
    ]).toEqual([...EPISODES_FORGET_REFUSALS.map(() => FORGET_UNFINISHED), FORGET_UNFINISHED, UNREACHABLE_LINE]);
  });
});

// The screen is a React Native view no unit test renders; these pins hold its GTH-10 shape. The walk proves the rest.
describe("the view renders only escaped record text as markdown (GTH-10, source pin)", () => {
  const view = readFileSync(join(HERE, "learns-from-view.tsx"), "utf8");
  const count = (needle: string) => view.split(needle).length - 1;

  it("learns-from-view.tsx has exactly one Markdown, fed by episodeView's output, and calls noteMarkdown nowhere", () => {
    expect([count("<Markdown"), count("<Markdown>{shown.markdown}</Markdown>"), count("noteMarkdown"), count("episodeView(")]).toEqual([1, 1, 0, 1]);
  });

  it("the status page mounts the section once, at the end of the main column after the brain checks", () => {
    const page = readFileSync(join(HERE, "status-view.tsx"), "utf8");
    const brain = page.indexOf("<BrainChecksPanel");
    const mount = page.indexOf("<LearnsFrom visible={props.visible} styles={styles} />");
    const side = page.indexOf("<Column width={300}>");
    expect([page.split("<LearnsFrom ").length - 1, brain > 0 && mount > brain && mount < side]).toEqual([1, true]);
  });
});

// BT-5g/T-0218 (EPI-7, TTY-6): a history record (one message he sent, no chat) offers Remove, never Forget; a chat's
// record offers Forget with its own chat id. Rows DISAGREE: two history rows, a chat and a task of different chats.
describe("a history record offers Remove and a chat's record Forget (EPI-7, T-0218)", () => {
  const MIXED = [
    episode("e-00000000001d", "Re: the lease", "2026-12-11T08:00:00.000Z", "history", null),
    episode("e-00000000001c", "Plan the launch", "2026-12-10T08:00:00.000Z", "chat", "sess-chat-1"),
    episode("e-00000000001b", null, "2026-12-09T08:00:00.000Z", "history", null),
    episode("e-00000000001a", "Pay it", "2026-12-08T08:00:00.000Z", "task", "sess-task-2"),
  ];

  it("learnsFromModel gives each history row Remove and each chat or task row Forget with its own chat", () => {
    expect(learnsFromModel(listOk(true, MIXED), NOW, PLUS_2).rows.map((row) => [row.id, row.title, row.action])).toEqual([
      ["e-00000000001d", "Re: the lease", { kind: "remove" }],
      ["e-00000000001c", "Plan the launch", { kind: "forget", sessionId: "sess-chat-1" }],
      ["e-00000000001b", "Untitled message", { kind: "remove" }],
      ["e-00000000001a", "Pay it", { kind: "forget", sessionId: "sess-task-2" }],
    ]);
  });

  it("learnsFromModel says it could not read when a row's kind and chat disagree", () => {
    const bad = [episode("e-00000000001d", "x", "2026-12-11T08:00:00.000Z", "history", "sess-1"), episode("e-00000000001c", "y", "2026-12-10T08:00:00.000Z", "chat", null)];
    expect(bad.map((row) => learnsFromModel(listOk(true, [row]), NOW, PLUS_2))).toEqual([
      { rows: [], lines: [LEARNS_FROM_UNREADABLE] },
      { rows: [], lines: [LEARNS_FROM_UNREADABLE] },
    ]);
  });

  it("the Remove words are the approved wording, and none holds a pipeline word", () => {
    const words = { REMOVE_BUTTON, REMOVE_QUESTION, REMOVE_CONFIRM, REMOVE_FAILED };
    expect([words, Object.values(words).flatMap(pipelineWords), pipelineWords("a run of a session")]).toEqual([
      {
        REMOVE_BUTTON: "Remove this message",
        REMOVE_QUESTION: "Remove this message? Zaki deletes its record of it.",
        REMOVE_CONFIRM: "Remove",
        REMOVE_FAILED: "Zaki could not remove this message.",
      },
      [],
      ["run", "session"],
    ]);
  });
});

// T-0218 rt1 S1: the button, question, confirm and keep words of an opened record come from its action only.
describe("actionWords gives Forget's words to a chat's record and Remove's to a history record (EPI-7, T-0218 rt1 S1)", () => {
  it.each([
    [{ kind: "forget" as const, sessionId: "sess-chat-1" }, { button: FORGET_BUTTON, question: FORGET_QUESTION, confirm: FORGET_CONFIRM, keep: FORGET_KEEP, keepLabel: "Keep this chat" }],
    [{ kind: "remove" as const }, { button: REMOVE_BUTTON, question: REMOVE_QUESTION, confirm: REMOVE_CONFIRM, keep: FORGET_KEEP, keepLabel: "Keep this message" }],
  ])("actionWords(%j) is that action's words", (action, words) => {
    expect(actionWords(action)).toEqual(words);
  });

  it("a history record's words never say Forget or chat, and a chat's never say Remove or message", () => {
    const text = (action: Parameters<typeof actionWords>[0]) => Object.values(actionWords(action)).join(" | ");
    expect([/forget|chat/i.test(text({ kind: "remove" })), /remove|message/i.test(text({ kind: "forget", sessionId: "s" }))]).toEqual([false, false]);
  });
});

describe("removeLine says when Remove did not finish (EPI-7, T-0218)", () => {
  it("removeLine says nothing when the record went, that it is gone when it was not found, and that it could not remove otherwise", () => {
    expect([
      removeLine({ answer: { ok: true }, error: null }),
      ...EPISODES_REMOVE_REFUSALS.map((reason) => removeLine({ answer: { ok: false, reason }, error: null })),
      removeLine({ answer: { ok: true, deleted: true }, error: null }),
      removeLine({ answer: "nonsense", error: null }),
      removeLine({ answer: null, error: "connect ECONNREFUSED /Users/jo/.paseo/daemon.sock" }),
    ]).toEqual([
      null,
      ...EPISODES_REMOVE_REFUSALS.map((reason) => (reason === "not-found" ? EPISODE_GONE : REMOVE_FAILED)),
      REMOVE_FAILED,
      REMOVE_FAILED,
      UNREACHABLE_LINE,
    ]);
  });
});

describe("the view sends Remove only by the row's id and Forget only from a chat's action (T-0218, source pin)", () => {
  const view = readFileSync(join(HERE, "learns-from-view.tsx"), "utf8");
  const count = (needle: string) => view.split(needle).length - 1;

  it("learns-from-view.tsx calls remove once with the open row's id, and Forget once with the forget action's chat", () => {
    expect([
      count(".remove("),
      count(".remove({ id: row.id })"),
      count(".forget("),
      count(".forget({ sessionId })"),
      count("forgetChat("),
      count("forgetChat(forgets.sessionId)"),
      count('const forgets = row.action.kind === "forget" ? row.action : null;'),
      count("useRpc(episodesRemoveRpc)"),
    ]).toEqual([1, 1, 1, 1, 2, 1, 1, 1]);
  });

  it("learns-from-view.tsx takes an opened record's words only from actionWords (rt1 S1)", () => {
    expect([
      count("const words = actionWords(row.action);"),
      count("label={words.button}"),
      count("{words.question}"),
      count("label={words.confirm}"),
      count("label={words.keep}"),
      count("accessibilityLabel={words.keepLabel}"),
      count('accessibilityLabel={"Confirm: " + words.button}'),
      ...["FORGET_BUTTON", "FORGET_QUESTION", "FORGET_CONFIRM", "FORGET_KEEP", "REMOVE_BUTTON", "REMOVE_QUESTION", "REMOVE_CONFIRM"].map(count),
    ]).toEqual([1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0]);
  });
});
