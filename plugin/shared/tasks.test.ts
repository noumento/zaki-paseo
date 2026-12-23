// TSK-3: the task schema, the task id shape and the task file's round trip (BT-3/T-0087).
import { describe, expect, it } from "vitest";
import {
  isPageLink,
  PAGE_NOTES_SOURCE,
  parseTaskFile,
  serializeTask,
  type Task,
  TASK_STATUSES,
  taskFileName,
  taskIdFromFileName,
  taskIdSchema,
  taskSchema,
  taskSourceSchema,
  type MeetingLink,
  meetingLinkSchema,
  taskTypeOf,
  WORK_FOLDER,
  comeBackOf,
  latestComeBackDay,
  type ComeBack,
} from "./tasks";

const FULL: Task = {
  id: "t-0123456789ab",
  title: "Send Sam the signed invoice",
  status: "todo",
  created: "2026-12-04T10:00:00.000Z",
  updated: "2026-12-04T11:30:00.000Z",
  due: { date: "2026-12-09", wording: "by next Wednesday" },
  sources: [
    { note: "sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md", link: "https://mail.example.test/m/1", quote: "Could you send the signed invoice?", author: "Sam Example" },
    { note: "sources/notion/20261203T090000Z-0a1b2c3e/page-2.md", link: "http://notion.example.test/p/2", quote: "", author: null },
  ],
  related: [{ type: "person", page: "sam-example.md" }],
  session: "agent_01:abc-def",
  rejectReason: null,
  rejectNote: null,
  project: "q3-launch",
  proposed_project: "p-0123456789ab",
  brief: "Sam asked for the signed invoice.\nHe needs it for the quarter close.",
  nextStep: "Find the signed PDF and reply to Sam's email with it attached.",
};

const MINIMAL: Task = {
  ...FULL,
  status: "triage",
  due: null,
  sources: [{ note: "sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md", link: "https://mail.example.test/m/1", quote: "q", author: null }],
  related: [],
  session: null,
  rejectReason: null,
  rejectNote: null,
  project: null,
  proposed_project: null,
  brief: "",
};

const REJECTED: Task = { ...FULL, status: "rejected", rejectReason: "not_mine", rejectNote: "Sam's team handles \"invoices\"." };

describe("TSK-3: a task file round-trips", () => {
  it.each(TASK_STATUSES.map((status) => [status]))("parseTaskFile reads back the task serializeTask wrote when the status is %s", (status) => {
    const task = { ...FULL, status };
    expect(parseTaskFile(serializeTask(task))).toEqual({ ok: true, task });
  });

  it("parseTaskFile reads back a task when every optional field is absent and its one source has no author", () => {
    expect(parseTaskFile(serializeTask(MINIMAL))).toEqual({ ok: true, task: MINIMAL });
  });

  it("parseTaskFile reads back a rejected task with its reason and a note holding quotes", () => {
    expect(parseTaskFile(serializeTask(REJECTED))).toEqual({ ok: true, task: REJECTED });
  });

  it("parseTaskFile reads a task file when its line endings are CRLF", () => {
    expect(parseTaskFile(serializeTask(FULL).replace(/\n/g, "\r\n"))).toEqual({ ok: true, task: FULL });
  });

  it("serializeTask writes readable frontmatter with one key per line, then a Brief and a Next step section", () => {
    const text = serializeTask(MINIMAL);
    expect(text.split("\n").slice(0, 4)).toEqual(["---", 'id: "t-0123456789ab"', 'title: "Send Sam the signed invoice"', 'status: "triage"']);
    expect([text.includes("\n---\n\n## Brief\n"), text.includes("\n## Next step\n\nFind the signed PDF")]).toEqual([true, true]);
  });

  it("serializeTask throws on an invalid task so nothing is written", () => {
    expect(() => serializeTask({ ...FULL, title: "two\nlines" })).toThrow();
  });
});

// PRJ-4 (BT-4/T-0097): a task file gains project and proposed_project; a file written before BT-4 has neither.
/** A task file exactly as BT-3's serializeTask wrote it (69cee63), with no project keys. */
const PRE_BT4_FILE = [
  "---",
  'id: "t-0123456789ab"',
  'title: "Send Sam the signed invoice"',
  'status: "todo"',
  'created: "2026-12-04T10:00:00.000Z"',
  'updated: "2026-12-04T11:30:00.000Z"',
  "due: null",
  'sources: [{"note":"sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md","link":"https://mail.example.test/m/1","quote":"q","author":null}]',
  "related: []",
  'session: "agent_01:abc-def"',
  "rejectReason: null",
  "rejectNote: null",
  "---",
  "",
  "## Brief",
  "",
  "## Next step",
  "",
  "Reply with the PDF.",
  "",
].join("\n");

describe("PRJ-4: a task's project in its file", () => {
  it("parseTaskFile reads a task file written before BT-4 with project and proposed_project null", () => {
    const parsed = parseTaskFile(PRE_BT4_FILE);
    expect(parsed.ok && [parsed.task.project, parsed.task.proposed_project, parsed.task.session, parsed.task.nextStep]).toEqual([
      null,
      null,
      "agent_01:abc-def",
      "Reply with the PDF.",
    ]);
  });

  it("a task file written before BT-4 round-trips: serializeTask writes both keys as null and parseTaskFile reads the same task", () => {
    const parsed = parseTaskFile(PRE_BT4_FILE);
    if (!parsed.ok) throw new Error("the pre-BT-4 file did not parse");
    const text = serializeTask(parsed.task);
    expect([text.includes("\nproject: null\nproposed_project: null\n---\n"), parseTaskFile(text)]).toEqual([true, { ok: true, task: parsed.task }]);
  });

  it("serializeTask writes project and proposed_project as the last two frontmatter keys", () => {
    const lines = serializeTask(FULL).split("\n");
    expect(lines.slice(lines.indexOf("---", 1) - 2, lines.indexOf("---", 1))).toEqual(['project: "q3-launch"', 'proposed_project: "p-0123456789ab"']);
  });

  it("parseTaskFile reads a file holding only one of the two keys, the other as null", () => {
    const one = PRE_BT4_FILE.replace("rejectNote: null\n", 'rejectNote: null\nproject: "general"\n');
    const parsed = parseTaskFile(one);
    expect(parsed.ok && [parsed.task.project, parsed.task.proposed_project]).toEqual(["general", null]);
  });

  it.each([
    ["an unknown key with an underscore", 'foo_bar: "x"', "unknown_key"],
    ["a repeated project key", 'project: null\nproject: "general"', "repeated_key"],
    ["a project that is not a slug", 'project: "../x"', "invalid"],
    ["a project in upper case", 'project: "General"', "invalid"],
    ["a proposed project that is not a proposal id", 'proposed_project: "t-0123456789ab"', "invalid"],
  ])("parseTaskFile refuses %s", (_, line, code) => {
    expect(parseTaskFile(PRE_BT4_FILE.replace("rejectNote: null\n", `rejectNote: null\n${line}\n`))).toEqual({ ok: false, code });
  });

  it("parseTaskFile still refuses a file missing a key other than the two project keys (control)", () => {
    expect(parseTaskFile(PRE_BT4_FILE.replace("related: []\n", ""))).toEqual({ ok: false, code: "missing_key" });
  });
});

describe("TSK-3: the parser refuses a file that is not a task", () => {
  const good = serializeTask(FULL);
  it.each([
    ["no frontmatter", "## Brief\n", "no_frontmatter"],
    ["frontmatter never closed", good.replace(/\n---\n/, "\n"), "frontmatter_not_closed"],
    ["an unknown key", good.replace('status: "todo"', 'status: "todo"\nowner: "x"'), "unknown_key"],
    ["a repeated key", good.replace('status: "todo"', 'status: "todo"\nstatus: "done"'), "repeated_key"],
    ["a missing key", good.replace('status: "todo"\n', ""), "missing_key"],
    ["a value that is not JSON", good.replace('status: "todo"', "status: todo"), "bad_value"],
    ["a line that is not key: value", good.replace('status: "todo"', "status"), "frontmatter_line"],
    ["a status outside the list", good.replace('status: "todo"', 'status: "maybe"'), "invalid"],
    ["a title holding a line break", good.replace('"Send Sam the signed invoice"', '"Send\\nSam"'), "invalid"],
    ["no Next step section", good.replace("## Next step", "## Later"), "bad_body"],
    ["a source link that is not http or https", good.replace("https://mail.example.test/m/1", "javascript:alert(1)"), "invalid"],
    ["a source note outside sources/", good.replace("sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md", "../gmail/20261204T090000Z-0a1b2c3d/msg-1.md"), "invalid"],
  ])("parseTaskFile refuses %s", (_label, text, code) => {
    expect(parseTaskFile(text)).toEqual({ ok: false, code });
  });

  it("parseTaskFile accepts the unchanged file (control for the refusals above)", () => {
    expect(parseTaskFile(good).ok).toBe(true);
  });
});

// BT-3/T-0088 (T-0087 red-team S2): no Brief or Next step line may start with "#" and no section may
// hold a carriage return; that rule alone keeps a task file's sections intact. Ingest escapes "#".
describe("TSK-3: a section line starting with # never reaches a task file", () => {
  it.each([
    ["a brief line", { brief: "Sam asked.\n# Injected heading" }],
    ["a brief's first line", { brief: "## Next step" }],
    ["a next step line", { nextStep: "Reply.\n#tag" }],
    ["a carriage return in the brief", { brief: "Sam asked.\rHe waits." }],
  ])("serializeTask throws on %s", (_label, change) => {
    expect(() => serializeTask({ ...FULL, ...change })).toThrow();
  });

  it("serializeTask writes a brief whose line starts with an escaped # (control for the refusals above)", () => {
    const task = { ...FULL, brief: "Sam asked.\n\\# Not a heading" };
    expect(parseTaskFile(serializeTask(task))).toEqual({ ok: true, task });
  });

  it.each([
    ["a brief line", "Sam asked for the signed invoice.\n", "Sam asked for the signed invoice.\n# Injected\n"],
    ["a next step line", "Find the signed PDF", "#Find the signed PDF"],
  ])("parseTaskFile refuses a hand-written file whose %s starts with #", (_label, from, to) => {
    const text = serializeTask(FULL);
    expect([text.split(from).length, parseTaskFile(text.replace(from, to))]).toEqual([2, { ok: false, code: "invalid" }]);
  });
});

describe("TSK-3: the task id shape", () => {
  it.each([["t-.."], ["t-0123456789ab/x"], ["t-0123456789AB"], ["t-0123456789a"], ["t-0123456789abc"], ["T-0123456789ab"], ["t-0123456789ab\n"], ["..\\t-0123456789ab"]])(
    "taskIdSchema refuses %j",
    (id) => {
      expect(taskIdSchema.safeParse(id).success).toBe(false);
    },
  );

  it.each([["t-0123456789ab.md.tmp"], ["T-0123456789AB.md"], ["t-0123456789ab.MD"], ["t-0123456789ab"], ["x/t-0123456789ab.md"], [".t-0123456789ab.md"]])(
    "taskIdFromFileName gives no id for %j",
    (name) => {
      expect(taskIdFromFileName(name)).toBe(null);
    },
  );

  it("taskIdFromFileName gives the id of a task file name and taskFileName inverts it", () => {
    expect([taskIdFromFileName("t-0123456789ab.md"), taskFileName("t-0123456789ab")]).toEqual(["t-0123456789ab", "t-0123456789ab.md"]);
  });

  it("taskFileName throws on an id of the wrong shape", () => {
    expect(() => taskFileName("../t-0123456789ab")).toThrow();
  });

  it("WORK_FOLDER is projects/general (TSK-10)", () => {
    expect(WORK_FOLDER).toBe("projects/general");
  });
});

// BT-4/T-0103 (TSK-2 widened by PG-7): a page note's source carries the page's path as its link, and only
// a page note does. Every expected value is typed out here.
describe("TSK-2, PG-7: a source's link fits its note", () => {
  const PAGE_NOTE = "sources/pages/20261204T090000Z-0a1b2c3d/general-overview.md";
  const CONNECTOR_NOTE = "sources/notion/20261204T090000Z-0a1b2c3d/page-1.md";
  const PAGE_LINK = "projects/general/pages/Overview.md";
  const source = (note: string, link: string) => ({ note, link, quote: "q", author: null });

  it("the page notes' source id is pages (PG-6; ingest.test.ts pins it equal to the snapshot's)", () => {
    expect(PAGE_NOTES_SOURCE).toBe("pages");
  });

  it.each([
    ["a page at the top of pages/", PAGE_LINK],
    ["a page three folders deep", "projects/q3-launch/pages/Plans/2026/Q3 (draft)/Budget.md"],
    ["a page name in Arabic script", "projects/general/pages/ملاحظات.md"],
  ])("taskSourceSchema accepts a page note's source whose link is %s", (_, link) => {
    expect(taskSourceSchema.safeParse(source(PAGE_NOTE, link)).success).toBe(true);
  });

  it("a task whose source is a page note round-trips through its file", () => {
    const task: Task = { ...MINIMAL, sources: [source(PAGE_NOTE, PAGE_LINK)] };
    expect(parseTaskFile(serializeTask(task))).toEqual({ ok: true, task });
  });

  it.each([
    ["an http link on a page note (fail closed)", PAGE_NOTE, "https://example.test/p/1"],
    ["a page link on a connector note", CONNECTOR_NOTE, PAGE_LINK],
    ["a page link with a .. part", PAGE_NOTE, "projects/general/pages/../project.json"],
    ["a page link through a .. folder", PAGE_NOTE, "projects/general/pages/../../../.claude/settings.md"],
    ["a page link naming CLAUDE.md", PAGE_NOTE, "projects/general/pages/CLAUDE.md"],
    ["a page link naming agents.md in another case", PAGE_NOTE, "projects/general/pages/Notes/Agents.MD"],
    ["a page link under a .claude folder", PAGE_NOTE, "projects/general/pages/.claude/x.md"],
    ["a page link whose slug is upper case", PAGE_NOTE, "projects/General/pages/Overview.md"],
    ["a page link whose slug is ..", PAGE_NOTE, "projects/../pages/Overview.md"],
    ["a page link outside pages/", PAGE_NOTE, "projects/general/project.json"],
    ["a page link not under projects/", PAGE_NOTE, "wiki/general/pages/Overview.md"],
    ["a page link to deleted-pages/", PAGE_NOTE, "projects/general/deleted-pages/Overview.md"],
    ["a full path", PAGE_NOTE, "/projects/general/pages/Overview.md"],
    ["a Windows separator", PAGE_NOTE, "projects\\general\\pages\\Overview.md"],
    ["a page four folders deep", PAGE_NOTE, "projects/general/pages/a/b/c/d/Overview.md"],
    ["a page that is not markdown", PAGE_NOTE, "projects/general/pages/Overview.txt"],
    ["a link to pages/ itself", PAGE_NOTE, "projects/general/pages/"],
    ["a page link with a line break", PAGE_NOTE, "projects/general/pages/Over\nview.md"],
  ])("taskSourceSchema refuses %s", (_, note, link) => {
    expect(taskSourceSchema.safeParse(source(note, link)).success).toBe(false);
  });

  it("a connector note still takes an http or https link (control)", () => {
    expect([
      taskSourceSchema.safeParse(source(CONNECTOR_NOTE, "https://example.test/p/1")).success,
      taskSourceSchema.safeParse(source(CONNECTOR_NOTE, "javascript:alert(1)")).success,
    ]).toEqual([true, false]);
  });

  it("a task file whose page note carries an http link does not parse", () => {
    const bad = serializeTask(MINIMAL).replace(
      JSON.stringify(MINIMAL.sources),
      JSON.stringify([source(PAGE_NOTE, "https://example.test/p/1")]),
    );
    expect([bad.includes(PAGE_NOTE), parseTaskFile(bad).ok]).toEqual([true, false]);
  });

  it("isPageLink accepts only projects/{slug}/pages/{page path}", () => {
    expect([isPageLink(PAGE_LINK), isPageLink("projects/general/pages/x.md/"), isPageLink("projects/general/Overview.md")]).toEqual([true, false, false]);
  });

  it("taskSchema keeps the link cap of 2000 characters for a page link", () => {
    const long = "projects/general/pages/" + Array.from({ length: 3 }, () => "f".repeat(80)).join("/") + "/" + "p".repeat(77) + ".md";
    expect([long.length <= 2000, taskSchema.shape.sources.safeParse([source(PAGE_NOTE, long)]).success]).toEqual([true, true]);
  });
});

// TTY-3 (BT-5g/T-0211): a task carries at most one task type slug, written last and only when it has one.
/** A task file exactly as the plugin wrote it before BT-5g (af1fb08): every key up to proposed_project, no task_type. */
const PRE_BT5G_FILE = [
  "---",
  'id: "t-0123456789ab"',
  'title: "Send Sam the signed invoice"',
  'status: "todo"',
  'created: "2026-12-04T10:00:00.000Z"',
  'updated: "2026-12-04T11:30:00.000Z"',
  "due: null",
  'sources: [{"note":"sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md","link":"https://mail.example.test/m/1","quote":"q","author":null}]',
  "related: []",
  "session: null",
  "rejectReason: null",
  "rejectNote: null",
  'project: "general"',
  "proposed_project: null",
  "---",
  "",
  "## Brief",
  "",
  "## Next step",
  "",
  "Reply with the PDF.",
  "",
].join("\n");

const TAGGED: Task = { ...FULL, task_type: "board-pack" };

describe("TTY-3: a task's task type in its file", () => {
  it("parseTaskFile reads a task file written before BT-5g as untagged, and serializeTask writes it back byte for byte", () => {
    const parsed = parseTaskFile(PRE_BT5G_FILE);
    if (!parsed.ok) throw new Error("the pre-BT-5g file did not parse");
    expect([taskTypeOf(parsed.task), "task_type" in parsed.task, serializeTask(parsed.task) === PRE_BT5G_FILE]).toEqual([null, false, true]);
  });

  it("serializeTask writes a tagged task's task_type as the last frontmatter key, right after proposed_project", () => {
    const lines = serializeTask(TAGGED).split("\n");
    expect(lines.slice(lines.indexOf("---", 1) - 3, lines.indexOf("---", 1) + 1)).toEqual(['project: "q3-launch"', 'proposed_project: "p-0123456789ab"', 'task_type: "board-pack"', "---"]);
  });

  it("parseTaskFile reads back the tagged task serializeTask wrote, and taskTypeOf gives its slug", () => {
    const parsed = parseTaskFile(serializeTask(TAGGED));
    expect([parsed, parsed.ok && taskTypeOf(parsed.task)]).toEqual([{ ok: true, task: TAGGED }, "board-pack"]);
  });

  it("taskTypeOf gives null for an untagged task (control for the tagged row above)", () => {
    expect([taskTypeOf(FULL), taskTypeOf(TAGGED)]).toEqual([null, "board-pack"]);
  });

  it.each([
    ["a null task_type, which the plugin never writes", "task_type: null", "invalid"],
    ["a task_type holding ..", 'task_type: "../x"', "invalid"],
    ["a task_type in upper case", 'task_type: "Board-pack"', "invalid"],
    ["a reserved slug", 'task_type: "claude"', "invalid"],
    ["a task_type that is not a string", "task_type: 7", "invalid"],
    ["a repeated task_type", 'task_type: "a"\ntask_type: "b"', "repeated_key"],
  ])("parseTaskFile refuses %s", (_, line, code) => {
    expect(parseTaskFile(PRE_BT5G_FILE.replace("proposed_project: null\n", `proposed_project: null\n${line}\n`))).toEqual({ ok: false, code });
  });

  it("parseTaskFile reads a file whose task_type is a valid slug (control for the refusals above)", () => {
    const parsed = parseTaskFile(PRE_BT5G_FILE.replace("proposed_project: null\n", 'proposed_project: null\ntask_type: "board-pack"\n'));
    expect(parsed.ok && taskTypeOf(parsed.task)).toBe("board-pack");
  });

  it("serializeTask throws on a task whose task_type is not a slug, so nothing is written", () => {
    expect(() => serializeTask({ ...FULL, task_type: "../x" })).toThrow();
  });
});

// BT-5i/T-0262 (TRU-4): kept, written when he presses Keep and cleared by Undo, and drafts, the names a prepare run's copy-back
// put in drafts/{task id}/. Each is written only when it has a value, after task_type, kept first.
const PREPARED: Task = { ...TAGGED, kept: "2026-12-14T10:00:00.000Z", drafts: ["quote.md", "what-i-did.md"] };
const withLine = (line: string) => PRE_BT5G_FILE.replace("proposed_project: null\n", `proposed_project: null\n${line}\n`);

describe("TRU-4: a task's kept time and drafts in its file", () => {
  it("serializeTask writes kept then drafts after task_type, as the last frontmatter keys", () => {
    const lines = serializeTask(PREPARED).split("\n");
    expect(lines.slice(lines.indexOf("---", 1) - 3, lines.indexOf("---", 1) + 1)).toEqual([
      'task_type: "board-pack"',
      'kept: "2026-12-14T10:00:00.000Z"',
      'drafts: ["quote.md","what-i-did.md"]',
      "---",
    ]);
  });

  it("parseTaskFile reads back the prepared task serializeTask wrote", () => {
    expect(parseTaskFile(serializeTask(PREPARED))).toEqual({ ok: true, task: PREPARED });
  });

  it("serializeTask writes neither key for a task without them, so a file written before T-0262 reads back byte for byte", () => {
    const parsed = parseTaskFile(PRE_BT5G_FILE);
    expect([parsed.ok && "kept" in parsed.task, parsed.ok && "drafts" in parsed.task, parsed.ok && serializeTask(parsed.task) === PRE_BT5G_FILE]).toEqual([false, false, true]);
  });

  it("parseTaskFile reads a kept time with no task type and no drafts (control for the refusals below)", () => {
    const parsed = parseTaskFile(withLine('kept: "2026-12-14T10:00:00.000Z"'));
    expect(parsed.ok && [parsed.task.kept, "drafts" in parsed.task]).toEqual(["2026-12-14T10:00:00.000Z", false]);
  });

  it("parseTaskFile reads ten draft names (control for the eleven-name refusal)", () => {
    const names = Array.from({ length: 10 }, (_, k) => `part-${k}.md`);
    const parsed = parseTaskFile(withLine(`drafts: ${JSON.stringify(names)}`));
    expect(parsed.ok && parsed.task.drafts).toEqual(names);
  });

  it.each([
    ["a kept time that is not a time", 'kept: "yesterday"', "invalid"],
    ["a null kept", "kept: null", "invalid"],
    ["an empty drafts list", "drafts: []", "invalid"],
    ["eleven draft names", `drafts: ${JSON.stringify(Array.from({ length: 11 }, (_, k) => `part-${k}.md`))}`, "invalid"],
    ["a draft name holding ..", 'drafts: ["../x.md"]', "invalid"],
    ["a draft name with a capital", 'drafts: ["Quote.md"]', "invalid"],
    ["a draft name with a space", 'drafts: ["my quote.md"]', "invalid"],
    ["a draft name that is not markdown", 'drafts: ["quote.txt"]', "invalid"],
    ["a draft name given twice", 'drafts: ["quote.md","quote.md"]', "invalid"],
    ["drafts that are not a list", 'drafts: "quote.md"', "invalid"],
    ["a repeated kept", 'kept: "2026-12-14T10:00:00.000Z"\nkept: "2026-12-14T10:00:00.000Z"', "repeated_key"],
  ])("parseTaskFile refuses %s", (_, line, code) => {
    expect(parseTaskFile(withLine(line))).toEqual({ ok: false, code });
  });
});

// BT-5i/T-0269 (TRU-4, the Human's ruling of 2026-12-15, "Skip started tasks (Recommended)"): started, the time of the
// task's first Start, written by Start and never cleared, so a task he started and moved back to To do is never
// prepared. Written only when it has a value, after drafts.
const STARTED: Task = { ...PREPARED, started: "2026-12-14T11:00:00.000Z" };

describe("TRU-4: a task's started time in its file", () => {
  it("serializeTask writes started after drafts, as the last frontmatter key", () => {
    const lines = serializeTask(STARTED).split("\n");
    expect(lines.slice(lines.indexOf("---", 1) - 2, lines.indexOf("---", 1) + 1)).toEqual(['drafts: ["quote.md","what-i-did.md"]', 'started: "2026-12-14T11:00:00.000Z"', "---"]);
  });

  it("parseTaskFile reads back the started task serializeTask wrote", () => {
    expect(parseTaskFile(serializeTask(STARTED))).toEqual({ ok: true, task: STARTED });
  });

  it("parseTaskFile reads a started time with no task type, kept or drafts, and a file without one reads back byte for byte", () => {
    const parsed = parseTaskFile(withLine('started: "2026-12-14T11:00:00.000Z"'));
    const plain = parseTaskFile(PRE_BT5G_FILE);
    expect([parsed.ok && parsed.task.started, plain.ok && "started" in plain.task, plain.ok && serializeTask(plain.task) === PRE_BT5G_FILE]).toEqual(["2026-12-14T11:00:00.000Z", false, true]);
  });

  it.each([
    ["a started time that is not a time", 'started: "yesterday"', "invalid"],
    ["a null started", "started: null", "invalid"],
    ["a repeated started", 'started: "2026-12-14T11:00:00.000Z"\nstarted: "2026-12-14T11:00:00.000Z"', "repeated_key"],
  ])("parseTaskFile refuses %s", (_, line, code) => {
    expect(parseTaskFile(withLine(line))).toEqual({ ok: false, code });
  });
});

// BT-6b/T-0288 (TSK-14): asked, the local date the task's request was first made, read by the plugin from its
// source notes at ingest. Optional, after started, written only when it has a value.
const ASKED: Task = { ...STARTED, asked: "2026-11-28" };

/** A whole task file as the plugin wrote it before TSK-14: every optional key but asked, hand-written here. */
const PRE_TSK14_FILE = [
  "---",
  'id: "t-0123456789ab"',
  'title: "Send Sam the signed invoice"',
  'status: "todo"',
  'created: "2026-12-04T10:00:00.000Z"',
  'updated: "2026-12-04T11:30:00.000Z"',
  "due: null",
  'sources: [{"note":"sources/gmail/20261204T090000Z-0a1b2c3d/msg-1.md","link":"https://mail.example.test/m/1","quote":"q","author":null}]',
  "related: []",
  "session: null",
  "rejectReason: null",
  "rejectNote: null",
  "project: null",
  "proposed_project: null",
  'task_type: "invoice-reply"',
  'kept: "2026-12-14T10:00:00.000Z"',
  'drafts: ["what-i-did.md"]',
  'started: "2026-12-14T11:00:00.000Z"',
  "---",
  "",
  "## Brief",
  "",
  "## Next step",
  "",
  "Reply with the PDF.",
  "",
].join("\n");

describe("TSK-14: a task's asked date in its file", () => {
  it("serializeTask writes asked after started, as the last frontmatter key", () => {
    const lines = serializeTask(ASKED).split("\n");
    expect(lines.slice(lines.indexOf("---", 1) - 2, lines.indexOf("---", 1) + 1)).toEqual(['started: "2026-12-14T11:00:00.000Z"', 'asked: "2026-11-28"', "---"]);
  });

  it("parseTaskFile reads back the task with an asked date serializeTask wrote", () => {
    expect(parseTaskFile(serializeTask(ASKED))).toEqual({ ok: true, task: ASKED });
  });

  it("parseTaskFile reads an asked date in a file with no other optional key", () => {
    const parsed = parseTaskFile(withLine('asked: "2026-11-28"'));
    expect(parsed.ok && parsed.task.asked).toBe("2026-11-28");
  });

  it("a task file written before TSK-14 parses with no asked date and serializes back byte for byte", () => {
    const parsed = parseTaskFile(PRE_TSK14_FILE);
    expect([parsed.ok, parsed.ok && "asked" in parsed.task, parsed.ok && serializeTask(parsed.task) === PRE_TSK14_FILE]).toEqual([true, false, true]);
  });

  it.each([
    ["an asked datetime", 'asked: "2026-11-28T10:00:00.000Z"', "invalid"],
    ["an asked month 13", 'asked: "2026-13-01"', "invalid"],
    ["an asked day that does not exist", 'asked: "2026-02-30"', "invalid"],
    ["an asked date written day first", 'asked: "12/01/2026"', "invalid"],
    ["an empty asked date", 'asked: ""', "invalid"],
    ["a null asked date", "asked: null", "invalid"],
    ["an asked date that is a number", "asked: 20261128", "invalid"],
    ["a repeated asked date", 'asked: "2026-11-28"\nasked: "2026-11-28"', "repeated_key"],
  ])("parseTaskFile refuses %s", (_, line, code) => {
    expect(parseTaskFile(withLine(line))).toEqual({ ok: false, code });
  });

  it("taskSchema refuses an asked date that is not an ISO date, and takes one that is (control)", () => {
    expect([taskSchema.safeParse({ ...ASKED, asked: "28 Nov 2026" }).success, taskSchema.safeParse(ASKED).success]).toEqual([false, true]);
  });
});

// BT-6c/T-0294 (TSK-16): a task's meeting link. Optional, after asked, written only when it has a value; the one
// thing that lets a task have no source note.
const MEETING: MeetingLink = { connector: "outlook", event: "AAMkAD=_evt-1", occurrence: "2026-12-22", date: "2026-12-22", title: "Budget review" };
const FROM_MEETING: Task = { ...MINIMAL, sources: [], meeting: MEETING };

describe("TSK-16: a task's meeting link in its file", () => {
  it("parseTaskFile reads back a task with a meeting and no source", () => {
    expect(parseTaskFile(serializeTask(FROM_MEETING))).toEqual({ ok: true, task: FROM_MEETING });
  });

  it("taskSchema refuses a task with neither a source nor a meeting, and takes one with either or both", () => {
    const { meeting: _meeting, ...neither } = FROM_MEETING;
    expect([neither, FROM_MEETING, MINIMAL, { ...MINIMAL, meeting: MEETING }].map((task) => taskSchema.safeParse(task).success)).toEqual([false, true, true, true]);
  });

  it("taskSchema still refuses an eleventh source when the task has a meeting", () => {
    const sources = Array.from({ length: 11 }, () => MINIMAL.sources[0]);
    expect([taskSchema.safeParse({ ...FROM_MEETING, sources }).success, taskSchema.safeParse({ ...FROM_MEETING, sources: sources.slice(1) }).success]).toEqual([false, true]);
  });

  it("serializeTask writes meeting after asked, as the last frontmatter key", () => {
    const lines = serializeTask({ ...ASKED, meeting: MEETING }).split("\n");
    expect(lines.slice(lines.indexOf("---", 1) - 2, lines.indexOf("---", 1) + 1)).toEqual([
      'asked: "2026-11-28"',
      'meeting: {"connector":"outlook","event":"AAMkAD=_evt-1","occurrence":"2026-12-22","date":"2026-12-22","title":"Budget review"}',
      "---",
    ]);
  });

  it("a task file written before TSK-16 parses with no meeting and serializes back byte for byte", () => {
    const before = PRE_TSK14_FILE.replace('started: "2026-12-14T11:00:00.000Z"\n', 'started: "2026-12-14T11:00:00.000Z"\nasked: "2026-11-28"\n');
    const parsed = parseTaskFile(before);
    expect([before.includes("asked"), parsed.ok, parsed.ok && "meeting" in parsed.task, parsed.ok && serializeTask(parsed.task) === before]).toEqual([true, true, false, true]);
  });

  it("parseTaskFile refuses a file with no source and no meeting", () => {
    const text = serializeTask(FROM_MEETING);
    expect(parseTaskFile(text.replace(/\nmeeting: .*/, ""))).toEqual({ ok: false, code: "invalid" });
  });

  it.each([
    ["a connector that is not a source id", { connector: "../x" }],
    ["an empty event id", { event: "" }],
    ["an event id with a space", { event: "evt 1" }],
    ["an event id over 1024 characters", { event: "e".repeat(1025) }],
    ["an occurrence that is a time", { occurrence: "2026-12-22T09:00:00.000Z" }],
    ["a date that does not exist", { date: "2026-02-30" }],
    ["a title with a line break", { title: "Budget\nreview" }],
    ["a title that reverses the text after it", { title: "Budget \u202ereview" }],
    ["a title over 300 characters", { title: "t".repeat(301) }],
    ["an unknown key", { extra: 1 }],
  ])("meetingLinkSchema refuses %s", (_, change) => {
    expect(meetingLinkSchema.safeParse({ ...MEETING, ...change }).success).toBe(false);
  });

  it("meetingLinkSchema takes a link at every cap, one with no title and one with no occurrence (control)", () => {
    const links = [{ ...MEETING, event: "e".repeat(1024), title: "t".repeat(300) }, { ...MEETING, title: "" }, { ...MEETING, occurrence: null }];
    expect(links.map((link) => meetingLinkSchema.safeParse(link).success)).toEqual([true, true, true]);
  });
});

// BT-6d/T-0310 (TSK-17, TSK-19): a task can carry a come-back day, and one shared function says whether it is back.
const SET = "2026-12-22T10:00:00.000Z";
const SEEN = "2026-12-24T08:00:00.000Z";
const SECOND_NOTE = FULL.sources[1].note;
const WAITING = { on: "2026-12-29", watch: "Northwind", set: SET };
const REPLIED = { ...WAITING, reply: { at: SEEN, note: SECOND_NOTE } };
const COMING: Task = { ...FULL, come_back: WAITING } as Task;

describe("TSK-17: a task's come-back day in its file", () => {
  it.each([
    ["with a watch and no reply", WAITING],
    ["with no watch", { ...WAITING, watch: null }],
    ["with a watch and a reply", REPLIED],
    ["with no watch and a reply", { ...REPLIED, watch: null }],
  ])("parseTaskFile reads back the task serializeTask wrote %s", (_, comeBack) => {
    const task = { ...FULL, come_back: comeBack } as Task;
    expect(parseTaskFile(serializeTask(task))).toEqual({ ok: true, task });
  });

  it("serializeTask writes come_back after meeting, as the last frontmatter key, in the order on, watch, set, reply", () => {
    const lines = serializeTask({ ...FULL, meeting: MEETING, come_back: REPLIED } as Task).split("\n");
    expect(lines.slice(lines.indexOf("---", 1) - 2, lines.indexOf("---", 1) + 1)).toEqual([
      'meeting: {"connector":"outlook","event":"AAMkAD=_evt-1","occurrence":"2026-12-22","date":"2026-12-22","title":"Budget review"}',
      `come_back: {"on":"2026-12-29","watch":"Northwind","set":"${SET}","reply":{"at":"${SEEN}","note":"${SECOND_NOTE}"}}`,
      "---",
    ]);
  });

  it("a task file written before TSK-17 parses with no come_back and serializes back byte for byte", () => {
    const before = PRE_TSK14_FILE.replace(
      'started: "2026-12-14T11:00:00.000Z"\n',
      'started: "2026-12-14T11:00:00.000Z"\nasked: "2026-11-28"\nmeeting: {"connector":"outlook","event":"AAMkAD=_evt-1","occurrence":"2026-12-22","date":"2026-12-22","title":"Budget review"}\n',
    );
    const parsed = parseTaskFile(before);
    expect([before.includes("meeting"), parsed.ok, parsed.ok && "come_back" in parsed.task, parsed.ok && serializeTask(parsed.task) === before]).toEqual([true, true, false, true]);
  });

  it("parseTaskFile reads a come_back line in a hand-written file", () => {
    const text = PRE_TSK14_FILE.replace('started: "2026-12-14T11:00:00.000Z"\n', 'started: "2026-12-14T11:00:00.000Z"\ncome_back: {"on":"2026-12-29","watch":null,"set":"2026-12-22T10:00:00.000Z"}\n');
    const parsed = parseTaskFile(text);
    expect(parsed.ok && parsed.task.come_back).toEqual({ on: "2026-12-29", watch: null, set: SET });
  });

  it.each([
    ["a watch over 80 characters", { ...WAITING, watch: "w".repeat(81) }],
    ["a watch with a line feed", { ...WAITING, watch: "North\nwind" }],
    ["a watch with a carriage return", { ...WAITING, watch: "North\rwind" }],
    ["a watch with a line separator", { ...WAITING, watch: "North\u2028wind" }],
    ["a watch with a paragraph separator", { ...WAITING, watch: "North\u2029wind" }],
    ["a watch that reverses the text after it", { ...WAITING, watch: "North \u202ewind" }],
    ["a watch with a bell control", { ...WAITING, watch: "North\u0007wind" }],
    ["an empty watch", { ...WAITING, watch: "" }],
    ["a watch with surrounding spaces", { ...WAITING, watch: " Northwind " }],
    ["a day that does not exist", { ...WAITING, on: "2026-02-30" }],
    ["a day that is a time", { ...WAITING, on: "2026-12-29T00:00:00.000Z" }],
    ["a set time that is a date", { ...WAITING, set: "2026-12-22" }],
    ["no set time", { on: WAITING.on, watch: WAITING.watch }],
    ["an unknown key", { ...WAITING, extra: 1 }],
    ["a reply with an unknown key", { ...REPLIED, reply: { ...REPLIED.reply, link: "https://mail.example.test/m/1" } }],
    ["a reply whose time is a date", { ...REPLIED, reply: { ...REPLIED.reply, at: "2026-12-24" } }],
    ["a reply source that is not one of the task's sources", { ...REPLIED, reply: { at: SEEN, note: "sources/gmail/20261204T090000Z-0a1b2c3d/msg-9.md" } }],
    ["a reply source given by its link", { ...REPLIED, reply: { at: SEEN, note: FULL.sources[0].link } }],
    ["a come_back that is not an object", "2026-12-29"],
    ["a come_back that is null", null],
  ])("taskSchema refuses %s", (_, comeBack) => {
    expect(taskSchema.safeParse({ ...FULL, come_back: comeBack }).success).toBe(false);
  });

  it("taskSchema takes a watch of exactly 80 characters, a watch with inner spaces and punctuation, and a reply naming each source (control)", () => {
    const takes = [
      { ...WAITING, watch: "w".repeat(80) },
      { ...WAITING, watch: "Sam at Northwind (re: the invoice)" },
      { ...REPLIED, reply: { at: SEEN, note: FULL.sources[0].note } },
      REPLIED,
    ];
    expect(takes.map((comeBack) => taskSchema.safeParse({ ...FULL, come_back: comeBack }).success)).toEqual([true, true, true, true]);
  });

  it("taskSchema refuses a reply on a meeting task with no source, and takes that task waiting with no reply (control)", () => {
    expect([
      taskSchema.safeParse({ ...FROM_MEETING, come_back: { ...REPLIED, reply: { at: SEEN, note: MINIMAL.sources[0].note } } }).success,
      taskSchema.safeParse({ ...FROM_MEETING, come_back: WAITING }).success,
    ]).toEqual([false, true]);
  });

  it("taskSchema refuses, without throwing, a task whose sources are malformed and whose come_back holds a reply", () => {
    expect(() => taskSchema.safeParse({ ...FULL, sources: "x", come_back: REPLIED })).not.toThrow();
    expect(taskSchema.safeParse({ ...FULL, sources: "x", come_back: REPLIED }).success).toBe(false);
  });

  it("parseTaskFile refuses a file whose come_back reply names a note the task does not have", () => {
    const text = serializeTask(COMING).replace(/\ncome_back: .*/, `\ncome_back: {"on":"2026-12-29","watch":null,"set":"${SET}","reply":{"at":"${SEEN}","note":"sources/gmail/20261204T090000Z-0a1b2c3d/msg-9.md"}}`);
    expect([text.includes("msg-9.md"), parseTaskFile(text)]).toEqual([true, { ok: false, code: "invalid" }]);
  });
});

describe("TSK-19: when a task is back", () => {
  const TODAY = "2026-12-22";
  const DAYS = [
    ["after today", "2026-12-23"],
    ["today", "2026-12-22"],
    ["before today", "2026-12-21"],
  ] as const;
  const WATCHES = [
    ["a watch", "Northwind"],
    ["no watch", null],
  ] as const;
  /** Written out by hand from TSK-19's text, independently of the module. */
  const expected = (day: string, watch: string | null, replied: boolean): ComeBack => {
    if (replied) return { state: "back", reason: "reply" };
    if (day === "after today") return { state: "coming_back", on: "2026-12-23", watch };
    return { state: "back", reason: watch === null ? "reminder" : "no_reply" };
  };
  const ROWS = DAYS.flatMap(([day, on]) =>
    WATCHES.flatMap(([watchName, watch]) =>
      [false, true].map((replied) => [day, watchName, replied ? "a reply" : "no reply", on, watch, replied, expected(day, watch, replied)] as const),
    ),
  );

  it("the table under test holds 12 rows: 6 back for a reply, 2 coming back, 2 with no reply yet and 2 reminders", () => {
    const reasons = ROWS.map((row) => (row[6] === null ? "none" : row[6].state === "back" ? row[6].reason : row[6].state));
    expect([ROWS.length, ["reply", "coming_back", "no_reply", "reminder"].map((r) => reasons.filter((x) => x === r).length)]).toEqual([12, [6, 2, 2, 2]]);
  });

  it.each(ROWS)("comeBackOf a task whose day is %s with %s and %s", (_d, _w, _r, on, watch, replied, answer) => {
    const comeBack = replied ? { on, watch, set: SET, reply: { at: SEEN, note: SECOND_NOTE } } : { on, watch, set: SET };
    expect(comeBackOf({ ...FULL, come_back: comeBack } as Task, TODAY)).toEqual(answer);
  });

  it("comeBackOf a task without come_back is null, whatever today is", () => {
    expect([comeBackOf(FULL, TODAY), comeBackOf(FULL, "1999-01-01"), comeBackOf(FULL, "2099-12-31")]).toEqual([null, null, null]);
  });

  it("comeBackOf compares days across a month and a year end", () => {
    const on = (day: string) => ({ ...FULL, come_back: { on: day, watch: null, set: SET } }) as Task;
    expect([comeBackOf(on("2027-01-01"), "2026-12-31"), comeBackOf(on("2026-12-31"), "2027-01-01")]).toEqual([
      { state: "coming_back", on: "2027-01-01", watch: null },
      { state: "back", reason: "reminder" },
    ]);
  });
});

describe("TSK-18: the latest day a task can be set aside to", () => {
  it.each([
    ["2026-12-22", "2027-12-22"],
    ["2026-12-31", "2027-12-31"],
    ["2027-02-28", "2028-02-28"],
    ["2028-02-29", "2029-03-01"],
    ["2026-01-01", "2027-01-01"],
  ])("latestComeBackDay of %s is %s", (today, latest) => {
    expect(latestComeBackDay(today)).toBe(latest);
  });
});
