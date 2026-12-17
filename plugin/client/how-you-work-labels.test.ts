// TTY-4, UI-2, UI-18, UI-19 (BT-5g/T-0210): every word and sentence of How you work in the Brain tab, pinned by
// equality. The list marks each task type On or Off; a page shows its sections' lines as written, cited ids
// included, as plain text; every refusal the server can give has its own plain sentence, enumerated from the contract.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { brainPage } from "../server/brain/fixtures";
import { createStyleReadHandlers } from "../server/style/pages-rpc";
import { replaceStyleSections, writePeopleFile } from "../server/style/store";
import { createFakeServer } from "../server/testing/fake-paseo";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../shared/settings";
import { SKILL_INSTALL_REFUSALS, type SkillsReadOutput } from "../shared/skills-rpc";
import { STYLE_STORE_REFUSALS, type StyleReadOutput } from "../shared/style-rpc";
import { emptySections, TASK_TYPE_TRUST_LEVELS } from "../shared/task-types";
import { TASK_TYPE_STORE_REFUSALS, type TaskTypesReadOutput } from "../shared/task-types-rpc";
import {
  HOW_YOU_WORK_LABELS,
  personPageModel,
  makeTopLevelLine,
  setStatusLine,
  setTrustLine,
  skillChangeLine,
  skillRefusalLine,
  skillSectionModel,
  STYLE_LABELS,
  stylePageModel,
  styleRefusalLine,
  styleRows,
  statusAction,
  taskTypeCount,
  taskTypePageModel,
  taskTypeRows,
  TRUST_LABELS,
  TRUST_LEVEL_WORDS,
  type TrustLevel,
  trustAfterAnswer,
  trustOptions,
  trustToSend,
  typeRefusalLine,
} from "./how-you-work-labels";
import { brainRefusalLine } from "./brain-labels";
import { pipelineWords } from "./status-labels";

const E1 = "e-0123456789ab";
const STEP_1 = `- Pull the numbers from the shared sheet (${E1})`;
const STEP_2 = `  - Check them against last week (${E1})`;

describe("the How you work words (TTY-4, UI-2)", () => {
  it("HOW_YOU_WORK_LABELS holds exactly the words the row, the list and the page show", () => {
    expect(HOW_YOU_WORK_LABELS).toEqual({
      row: "How you work",
      kind: "How you work",
      on: "On",
      off: "Off",
      turnOff: "Turn off",
      turnOn: "Turn on",
      saving: "Saving...",
      status: "Status",
      partOf: "Part of",
      offLine: "Off: Zaki does not tag new tasks with this kind of work, or show this page to a task's chat when it starts.",
      choose: "Choose a kind of work, or how you write, to read what Zaki has learned.",
      empty: "Zaki has not learned a kind of work you do yet.",
    });
  });

  it("no word or sentence of How you work is a pipeline word", () => {
    const sentences = [
      ...Object.values(HOW_YOU_WORK_LABELS),
      ...Object.values(TRUST_LABELS),
      ...Object.values(TRUST_LEVEL_WORDS).flatMap((words) => [words.label, words.line]),
      ...TASK_TYPE_STORE_REFUSALS.map(typeRefusalLine),
      ...taskTypeRows({ ok: true, taskTypes: [], unparsed: 2 }).lines,
      ...taskTypeRows({ ok: true, taskTypes: [], unparsed: 1 }).lines,
    ];
    // T-0254: the trust words add 8 sentences (2 labels, 3 names, 3 lines) to the 12 labels, 12 refusals and 2 counts.
    expect([sentences.length, sentences.filter((sentence) => sentence.trim() === "").length, sentences.flatMap(pipelineWords)]).toEqual([34, 0, []]);
  });
});

describe("taskTypeRows marks every task type On or Off (TTY-4)", () => {
  it("rows keep the server's order, each with its name and its mark", () => {
    expect(
      taskTypeRows({
        ok: true,
        taskTypes: [
          { slug: "board-pack", name: "Board pack", partOf: "weekly-report", status: "active", trust: "suggest" },
          { slug: "supplier-quotes", name: "Supplier quotes", partOf: null, status: "off", trust: "suggest" },
        ],
        unparsed: 0,
      }),
    ).toEqual({
      rows: [
        { slug: "board-pack", title: "Board pack", mark: "On" },
        { slug: "supplier-quotes", title: "Supplier quotes", mark: "Off" },
      ],
      lines: [],
    });
  });

  it.each([
    [1, "1 file in know-how/task-types is not a task type page Zaki can read."],
    [3, "3 files in know-how/task-types are not task type pages Zaki can read."],
  ])("counts %i unread file(s) in one sentence with the right plural and no file name", (unparsed, line) => {
    expect(taskTypeRows({ ok: true, taskTypes: [{ slug: "board-pack", name: "Board pack", partOf: null, status: "active", trust: "suggest" }], unparsed }).lines).toEqual([line]);
  });

  it("says Zaki has learned none yet when the list is empty, and nothing while it loads", () => {
    expect([taskTypeRows({ ok: true, taskTypes: [], unparsed: 0 }), taskTypeRows(null)]).toEqual([
      { rows: [], lines: ["Zaki has not learned a kind of work you do yet."] },
      { rows: [], lines: [] },
    ]);
  });

  it("a refusal is its one sentence, and settings-invalid is the Brain tab's settings sentence", () => {
    expect([
      taskTypeRows({ ok: false, reason: "type-refused", refusal: "unreadable" }),
      taskTypeRows({ ok: false, reason: "settings-invalid" }),
    ]).toEqual([
      { rows: [], lines: ["Zaki could not read your kinds of work in know-how/task-types in the Zaki folder."] },
      { rows: [], lines: ["The Zaki settings or folder need attention: open How Zaki keeps up."] },
    ]);
  });

  it("taskTypeCount is the number of task types listed, and null until the list answers or when it is refused", () => {
    expect([
      taskTypeCount({ ok: true, taskTypes: [{ slug: "a", name: "A", partOf: null, status: "off", trust: "suggest" }], unparsed: 4 }),
      taskTypeCount(null),
      taskTypeCount({ ok: false, reason: "settings-invalid" }),
    ]).toEqual([1, null, null]);
  });
});

describe("typeRefusalLine answers each store refusal with its own sentence (UI-18)", () => {
  it("every refusal the contract names has a distinct sentence that shows no file ending in .md", () => {
    const lines = TASK_TYPE_STORE_REFUSALS.map(typeRefusalLine);
    expect([lines.length, new Set(lines).size, lines.filter((l) => l === "" || /\.md\b/.test(l))]).toEqual([TASK_TYPE_STORE_REFUSALS.length, TASK_TYPE_STORE_REFUSALS.length, []]);
  });

  it("not-found says the kind of work is gone and how to see the list again", () => {
    expect(typeRefusalLine("not-found")).toBe("Zaki could not find this kind of work. Press Refresh to see the list again.");
  });
});

const page = (status: "active" | "off", partOf: string | null = null, trust: TrustLevel = "suggest"): TaskTypesReadOutput => ({
  ok: true,
  page: {
    slug: "weekly-report",
    name: "Weekly report",
    partOf,
    status,
    trust,
    sections: { ...emptySections(), "Usual steps": STEP_1 + "\n\n" + STEP_2, Examples: `He wrote it on a Friday (${E1})`, "Judgement calls": " " },
  },
});

describe("taskTypePageModel draws a task type like a brain page (TTY-4)", () => {
  it("shows the name, the status, and only the sections with lines, each line as written with its cited ids", () => {
    expect(taskTypePageModel(page("active"), new Map())).toEqual({
      kind: "page",
      slug: "weekly-report",
      name: "Weekly report",
      status: "active",
      trust: "suggest",
      properties: [{ label: "Status", value: "On" }],
      offLine: null,
      sections: [
        { heading: "Usual steps", lines: [STEP_1, STEP_2] },
        { heading: "Examples", lines: [`He wrote it on a Friday (${E1})`] },
      ],
    });
  });

  it("an off page says so in its status and in the off sentence", () => {
    const model = taskTypePageModel(page("off"), new Map());
    expect(model.kind === "page" && [model.properties, model.offLine]).toEqual([[{ label: "Status", value: "Off" }], "Off: Zaki does not tag new tasks with this kind of work, or show this page to a task's chat when it starts."]);
  });

  it("names the parent by its name when the list knows it, and leaves Part of out when it does not", () => {
    const named = taskTypePageModel(page("active", "board-pack"), new Map([["board-pack", "Board pack"]]));
    const unnamed = taskTypePageModel(page("active", "board-pack"), new Map());
    expect([named.kind === "page" && named.properties, unnamed.kind === "page" && unnamed.properties]).toEqual([
      [
        { label: "Status", value: "On" },
        { label: "Part of", value: "Board pack" },
      ],
      [{ label: "Status", value: "On" }],
    ]);
  });

  it("a refused read is one sentence", () => {
    expect([
      taskTypePageModel({ ok: false, reason: "type-refused", refusal: "not-a-task-type" }, new Map()),
      taskTypePageModel({ ok: false, reason: "settings-invalid" }, new Map()),
    ]).toEqual([
      { kind: "message", text: typeRefusalLine("not-a-task-type") },
      { kind: "message", text: "The Zaki settings or folder need attention: open How Zaki keeps up." },
    ]);
  });
});

describe("turning a task type off and on (TTY-4)", () => {
  it("statusAction offers Turn off on an active page and Turn on on an off page", () => {
    expect([statusAction("active"), statusAction("off")]).toEqual([
      { label: "Turn off", next: "off" },
      { label: "Turn on", next: "active" },
    ]);
  });

  it("setStatusLine is null when the change saved, and the refusal's sentence when it did not", () => {
    expect([
      setStatusLine({ ok: true, slug: "weekly-report", status: "off" }),
      setStatusLine({ ok: false, reason: "type-refused", refusal: "unwritable" }),
      setStatusLine({ ok: false, reason: "settings-invalid" }),
    ]).toEqual([null, "Zaki could not save this kind of work's page, so nothing changed.", "The Zaki settings or folder need attention: open How Zaki keeps up."]);
  });

  it("makeTopLevelLine is null when the page was made top-level, and one sentence for each answer that changed nothing (LRN-10)", () => {
    expect([
      makeTopLevelLine({ ok: true, taskType: { slug: "board-pack", name: "Board pack", partOf: null, status: "active", trust: "suggest" } }),
      makeTopLevelLine({ ok: false, reason: "type-refused", refusal: "not-a-child" }),
      makeTopLevelLine({ ok: false, reason: "type-refused", refusal: "unwritable" }),
      makeTopLevelLine({ ok: false, reason: "settings-invalid" }),
    ]).toEqual([
      null,
      "This kind of work is already a kind of work of its own, so nothing changed.",
      "Zaki could not save this kind of work's page, so nothing changed.",
      "The Zaki settings or folder need attention: open How Zaki keeps up.",
    ]);
  });
});

// ---- BT-5i/T-0254 (TRU-1, US-LRN-7): how much Zaki does for a kind of work, set only by his press. ----
const savedRow = (slug: string, trust: TrustLevel) => ({ ok: true as const, taskType: { slug, name: "Weekly report", partOf: null, status: "active" as const, trust } });

describe("the trust level words (TRU-1, US-LRN-7)", () => {
  it("TRUST_LEVEL_WORDS has words for exactly the levels the contract names, so a new level without words fails", () => {
    expect(Object.keys(TRUST_LEVEL_WORDS)).toEqual([...TASK_TYPE_TRUST_LEVELS]);
  });

  it("TRUST_LABELS and TRUST_LEVEL_WORDS hold exactly the words the page shows", () => {
    expect([TRUST_LABELS, TRUST_LEVEL_WORDS]).toEqual([
      {
        section: "How much Zaki does",
        always: "At every level, nothing is sent, booked, changed or deleted outside the Zaki folder unless you ask for it in the chat.",
      },
      {
        suggest: { label: "Suggest", line: "Zaki writes a brief and a next step on each task, and you do the work in the chat." },
        "check-ins": { label: "Check in with me", line: "When you start a task, Zaki works through your usual steps one at a time and stops for your OK after each." },
        "finished-work": { label: "Finished work for me to review", line: "When you keep a task, Zaki drafts the work in the background, so it is ready for you to review when you start." },
      },
    ]);
  });
});

describe("the trust level control (TRU-1)", () => {
  it.each(TASK_TYPE_TRUST_LEVELS.map((level) => [level]))("trustOptions lists the three levels in order with only %s selected", (level) => {
    expect(trustOptions(level)).toEqual(
      TASK_TYPE_TRUST_LEVELS.map((each) => ({ level: each, label: TRUST_LEVEL_WORDS[each].label, line: TRUST_LEVEL_WORDS[each].line, selected: each === level })),
    );
  });

  it("trustToSend asks for the pressed level, and nothing when it is the level already shown", () => {
    expect([trustToSend("suggest", "check-ins"), trustToSend("check-ins", "finished-work"), trustToSend("finished-work", "suggest"), trustToSend("check-ins", "check-ins")]).toEqual([
      "check-ins",
      "finished-work",
      "suggest",
      null,
    ]);
  });

  it("trustAfterAnswer shows the saved row's level when the server saved this page's level", () => {
    expect([trustAfterAnswer("suggest", savedRow("weekly-report", "finished-work"), "weekly-report"), trustAfterAnswer("finished-work", savedRow("weekly-report", "check-ins"), "weekly-report")]).toEqual([
      "finished-work",
      "check-ins",
    ]);
  });

  it("trustAfterAnswer keeps the level shown before the press when the call was refused", () => {
    expect([
      trustAfterAnswer("check-ins", { ok: false, reason: "type-refused", refusal: "unwritable" }, "weekly-report"),
      trustAfterAnswer("finished-work", { ok: false, reason: "settings-invalid" }, "weekly-report"),
    ]).toEqual(["check-ins", "finished-work"]);
  });

  it("trustAfterAnswer keeps the level shown before when the saved row is another kind of work's", () => {
    expect(trustAfterAnswer("suggest", savedRow("board-pack", "finished-work"), "weekly-report")).toBe("suggest");
  });

  it("setTrustLine is null when the level saved, and the refusal's sentence when it did not", () => {
    expect([
      setTrustLine(savedRow("weekly-report", "check-ins")),
      setTrustLine({ ok: false, reason: "type-refused", refusal: "unwritable" }),
      setTrustLine({ ok: false, reason: "settings-invalid" }),
    ]).toEqual([null, "Zaki could not save this kind of work's page, so nothing changed.", "The Zaki settings or folder need attention: open How Zaki keeps up."]);
  });

  it("taskTypePageModel carries the level the page was read with", () => {
    const models = TASK_TYPE_TRUST_LEVELS.map((level) => taskTypePageModel(page("active", null, level), new Map()));
    expect(models.map((model) => model.kind === "page" && model.trust)).toEqual(["suggest", "check-ins", "finished-work"]);
  });
});

// ---- BT-5h/T-0245 (STY-4, UI-10, UI-18, UI-2): his style in How you work, as plain lines exactly as stored. ----
const S1 = "e-0123456789ab";
const S2 = "e-00000000000b";
// T-0224 N4: lines a learned section can hold that carry markdown structure, each ending with a citation.
const FENCE = `\`\`\`js [${S1}]`;
const QUOTED_HEADING = `> ## Not a heading [${S1}]`;
const HTML = `<b>bold</b> <img src=x onerror=alert(1)> [${S2}]`;
const JS_LINK = `[click](javascript:alert(1)) [${S1}]`;
const BASE = `- Short replies. [${S1}]`;
const AUDIENCE = `- LPs: formal. [${S2}]`;
const CHANNEL = `- Email: full sentences. [${S2}]`;
// Leading spaces are part of the stored line: a trimmed line is not the line That's wrong must send.
const NESTED = `  - Sign off with his first name. [${S2}]`;

const styleAnswer = (people: string[], unparsed = 0): StyleReadOutput => ({
  ok: true,
  style: { sections: { "Base voice": BASE, Audiences: "", Channels: "" }, people },
  unparsed,
});

describe("his style reads back as plain lines exactly as stored (STY-4)", () => {
  let tmp: string;
  let root: string;
  beforeEach(async () => {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0245-style-"));
    root = path.join(tmp, "Zaki");
    await fsp.mkdir(path.join(root, "know-how", "style", "people"), { recursive: true });
    await fsp.mkdir(path.join(root, "wiki", "person"), { recursive: true });
    await fsp.writeFile(path.join(root, "wiki", "person", "jane-doe.md"), brainPage("person", "Jane Doe", "Jane runs finance (observed)"));
  });
  afterEach(async () => {
    await fsp.rm(tmp, { recursive: true, force: true });
  });
  const handlers = () => {
    const server = createFakeServer();
    const settings = server.registerSettings(zakiSettings);
    server.setSettingsValues(ZAKI_SETTINGS_ID, {});
    return createStyleReadHandlers({ settings, resolveFolder: () => ({ ok: true, folder: root }) });
  };

  it("stylePageModel shows each learned line planted through the store byte for byte, in order, markdown structure included", async () => {
    const seeded = await replaceStyleSections(root, { "Base voice": [BASE, FENCE, QUOTED_HEADING].join("\n"), Audiences: AUDIENCE + "\n\n" + HTML, Channels: JS_LINK + "\n" + CHANNEL + "\n" + NESTED });
    expect(seeded.ok).toBe(true);
    const model = stylePageModel(await handlers().read({}));
    expect(model).toEqual({
      kind: "page",
      person: null,
      kindLabel: "How you write",
      heading: "How you write",
      sections: [
        { heading: "Base voice", lines: [BASE, FENCE, QUOTED_HEADING] },
        { heading: "Audiences", lines: [AUDIENCE, HTML] },
        { heading: "Channels", lines: [JS_LINK, CHANNEL, NESTED] },
      ],
    });
  });

  it("personPageModel shows a people file's lines planted through the store byte for byte, under the person's slug", async () => {
    const written = await writePeopleFile(root, "jane-doe", [`- First names only. [${S2}]`, NESTED, JS_LINK, "", HTML].join("\n"));
    expect(written.ok).toBe(true);
    const model = personPageModel(await handlers().person({ slug: "jane-doe" }));
    expect(model).toEqual({
      kind: "page",
      person: "jane-doe",
      kindLabel: "How you write to",
      heading: "jane-doe",
      sections: [{ heading: null, lines: [`- First names only. [${S2}]`, NESTED, JS_LINK, HTML] }],
    });
  });

  it("the list offers How you write and one row per person, read through the handler", async () => {
    await replaceStyleSections(root, { "Base voice": BASE });
    await writePeopleFile(root, "jane-doe", BASE);
    expect(styleRows(await handlers().read({}))).toEqual({
      rows: [
        { person: null, title: "How you write", meta: null },
        { person: "jane-doe", title: "jane-doe", meta: "Person" },
      ],
      lines: [],
    });
  });

  it("with no style file yet the list holds no row and the empty sentence, read through the handler", async () => {
    expect(styleRows(await handlers().read({}))).toEqual({ rows: [], lines: ["Zaki has not learned how you write yet."] });
  });
});

describe("the How you write words (STY-4, UI-2, UI-18)", () => {
  it("STYLE_LABELS holds exactly the words the list and the page show", () => {
    expect(STYLE_LABELS).toEqual({
      section: "How you write",
      row: "How you write",
      kind: "How you write",
      personKind: "How you write to",
      person: "Person",
      empty: "Zaki has not learned how you write yet.",
    });
  });

  it("index-out-of-date is the plain sentence, never the reason code", () => {
    const refused: StyleReadOutput = { ok: false, reason: "style-refused", refusal: "index-out-of-date" };
    const line =
      "Zaki could not show how you write because a file about someone you write to was added or removed outside Zaki. Zaki puts this right the next time it saves what it learned about how you write.";
    expect([styleRefusalLine("index-out-of-date"), styleRows(refused), stylePageModel(refused)]).toEqual([line, { rows: [], lines: [line] }, { kind: "message", text: line }]);
  });

  it("every store refusal has its own plain sentence", () => {
    expect(STYLE_STORE_REFUSALS.map((refusal) => [refusal, styleRefusalLine(refusal)])).toEqual([
      ["bad-shape", "Zaki does not open a page about how you write with this name."],
      ["invalid", "Zaki could not keep this change to how you write, so nothing changed."],
      ["outside-zaki-folder", "Zaki could not read how you write: the folder where Zaki keeps it is not a plain folder."],
      ["not-found", "Zaki could not find this page about how you write. Press Refresh to see the list again."],
      ["not-a-plain-file", "This page about how you write is not a plain file, so Zaki did not open it."],
      ["too-large", "This page about how you write is too large for Zaki to open."],
      ["not-a-style-file", "This page is not one Zaki wrote about how you write, so Zaki did not open it."],
      ["no-person-page", "Zaki could not find the brain page of the person this is about, so nothing changed."],
      ["too-many-people", "Zaki keeps how you write for at most 50 people, so nothing changed."],
      ["index-out-of-date", "Zaki could not show how you write because a file about someone you write to was added or removed outside Zaki. Zaki puts this right the next time it saves what it learned about how you write."],
      ["unreadable", "Zaki could not read how you write."],
      ["unwritable", "Zaki could not save how you write, so nothing changed."],
    ]);
  });

  // The sentences this ticket writes; the shared correction sentences styleCorrectionLine borrows are the brain page's.
  const styleSentences = () => [
    ...Object.values(STYLE_LABELS),
    ...STYLE_STORE_REFUSALS.map(styleRefusalLine),
    ...styleRows(styleAnswer([], 1)).lines,
    ...styleRows(styleAnswer([], 2)).lines,
    ...styleRows({ ok: false, reason: "settings-invalid" }).lines,
  ];

  it("no two refusals share a sentence, and none holds a reason code, a pipeline word, know-how or a slash", () => {
    const sentences = styleSentences();
    const lines = STYLE_STORE_REFUSALS.map(styleRefusalLine);
    expect([
      sentences.length,
      new Set(lines).size,
      sentences.filter((s) => s === "" || STYLE_STORE_REFUSALS.some((code) => s.includes(code))),
      sentences.flatMap(pipelineWords),
      sentences.filter((s) => s.includes("know-how") || s.includes("/")),
    ]).toEqual([21, 12, [], [], []]);
  });

  it("the path matcher catches a folder path and a slash, and clears a plain sentence (matcher control)", () => {
    const flagged = (s: string) => s.includes("know-how") || s.includes("/");
    expect(["Zaki could not read know-how/style.", "1 file in style/people.", "Zaki could not read how you write."].map(flagged)).toEqual([true, true, false]);
  });
});

describe("styleRows and the page models (STY-4)", () => {
  it("counts the files about people Zaki cannot read with the right plural", () => {
    expect([styleRows(styleAnswer([], 1)).lines, styleRows(styleAnswer([], 2)).lines]).toEqual([
      ["1 file about someone you write to is not one Zaki can read."],
      ["2 files about people you write to are not ones Zaki can read."],
    ]);
  });

  it("with no style file the list holds the empty sentence and the unreadable count", () => {
    expect(styleRows({ ok: true, style: null, unparsed: 2 })).toEqual({ rows: [], lines: ["Zaki has not learned how you write yet.", "2 files about people you write to are not ones Zaki can read."] });
  });

  it("holds nothing until style.read answers", () => {
    expect(styleRows(null)).toEqual({ rows: [], lines: [] });
  });

  it("a style file whose learned sections are all empty opens as the empty sentence; one empty section is left out", () => {
    const empty: StyleReadOutput = { ok: true, style: { sections: { "Base voice": "", Audiences: "", Channels: "" }, people: ["jane-doe"] }, unparsed: 0 };
    const one = stylePageModel(styleAnswer([]));
    expect([stylePageModel(empty), one.kind === "page" && one.sections]).toEqual([
      { kind: "message", text: "Zaki has not learned how you write yet." },
      [{ heading: "Base voice", lines: [BASE] }],
    ]);
  });

  it("a refused or empty person read is one sentence", () => {
    expect([
      personPageModel({ ok: false, reason: "style-refused", refusal: "not-found" }),
      personPageModel({ ok: false, reason: "settings-invalid" }),
      personPageModel({ ok: true, slug: "jane-doe", text: "" }),
      stylePageModel({ ok: true, style: null, unparsed: 0 }),
    ]).toEqual([
      { kind: "message", text: "Zaki could not find this page about how you write. Press Refresh to see the list again." },
      { kind: "message", text: "The Zaki settings or folder need attention: open How Zaki keeps up." },
      { kind: "message", text: "Zaki has not learned how you write yet." },
      { kind: "message", text: "Zaki has not learned how you write yet." },
    ]);
  });
});

// LRN-6, LRN-4, LRN-9 (2) (BT-5h/T-0232): the Skill section of a task type page, pinned by equality.
describe("the Skill section of a task type page (LRN-6, LRN-4, LRN-9)", () => {
  const AT1 = "2026-12-01T09:00:00.000Z";
  const AT2 = "2026-12-10T23:30:00.000Z";
  const v1 = { number: 1, approvedAt: AT1, episodes: [], gone: 2 };
  const v2 = { number: 2, approvedAt: AT2, episodes: [{ id: "e-00000000000a", title: "Board pack for March" }, { id: "e-00000000000e", title: null }], gone: 1 };
  const read = (skill: Extract<SkillsReadOutput, { ok: true }>["skill"]): SkillsReadOutput => ({ ok: true, slug: "board-pack", skill });
  const SETTINGS = brainRefusalLine({ ok: false, reason: "settings-invalid" });
  const MEASURE = { label: "How much of the draft you kept", value: "Not enough examples yet." };

  it("shows the version in use with its approval date, each version's chats by title, Turn off, and Use version for the other version", () => {
    expect(skillSectionModel(read({ installed: 2, never: false, versions: [v1, v2], restingOnNothing: false }), null, null)).toEqual({
      kind: "skill",
      lines: ["Version 2 is in use. Approved 10 December 2026."],
      versions: [
        { number: 1, line: "Version 1, approved 1 December 2026", chats: [], note: "2 chats it came from are no longer there.", use: { label: "Use version 1", action: { kind: "use-version", version: 1 } } },
        { number: 2, line: "Version 2, approved 10 December 2026, in use", chats: ["Board pack for March", "A chat with no title"], note: "1 chat it came from is no longer there.", use: null },
      ],
      actions: [{ label: "Turn off this skill", action: { kind: "turn-off" } }],
      measure: MEASURE,
    });
  });

  it("offers Turn this skill on with the highest version when the skill is off, and Use version for the others", () => {
    const model = skillSectionModel(read({ installed: null, never: false, versions: [v1, v2], restingOnNothing: false }), null, null);
    expect(model.kind === "skill" && [model.lines, model.actions, model.versions.map((v) => v.use)]).toEqual([
      ["This skill is off. Zaki keeps every version."],
      [{ label: "Turn this skill on", action: { kind: "use-version", version: 2 } }],
      [{ label: "Use version 1", action: { kind: "use-version", version: 1 } }, null],
    ]);
  });

  it("says the skill rests on nothing only when the server says so", () => {
    const resting = skillSectionModel(read({ installed: 1, never: false, versions: [v1, v2], restingOnNothing: true }), null, null);
    const not = skillSectionModel(read({ installed: 1, never: false, versions: [v1, v2], restingOnNothing: false }), null, null);
    expect([resting.kind === "skill" && resting.lines, not.kind === "skill" && not.lines]).toEqual([
      ["Version 1 is in use. Approved 1 December 2026.", "Every chat this skill came from has been forgotten, so it rests on nothing. It stays in use until you turn it off or a new version replaces it."],
      ["Version 1 is in use. Approved 1 December 2026."],
    ]);
  });

  it("says the chats cannot be read when the server could not read them, and shows no chat or count", () => {
    const blind = { ...v2, episodes: null, gone: null };
    const model = skillSectionModel(read({ installed: 2, never: false, versions: [blind], restingOnNothing: null }), null, null);
    expect(model.kind === "skill" && [model.lines, model.versions[0].chats, model.versions[0].note]).toEqual([
      ["Version 2 is in use. Approved 10 December 2026.", "Zaki cannot read your chats, so it cannot say which ones this skill came from."],
      [],
      null,
    ]);
  });

  it("shows Never with Let Zaki learn this again, also when no version was ever approved", () => {
    expect(skillSectionModel(read({ installed: null, never: true, versions: [], restingOnNothing: false }), null, null)).toEqual({
      kind: "skill",
      lines: ["Zaki has not learned a skill for this kind of work yet.", "You asked Zaki not to learn a skill for this kind of work."],
      versions: [],
      actions: [{ label: "Let Zaki learn this again", action: { kind: "allow-drafts" } }],
      measure: MEASURE,
    });
  });

  it("says no skill was learned when the state file holds nothing for it, and offers nothing", () => {
    expect(skillSectionModel(read(null), null, null)).toEqual({ kind: "skill", lines: ["Zaki has not learned a skill for this kind of work yet."], versions: [], actions: [], measure: MEASURE });
  });

  it("shows a child page's one line, naming its parent, and Make this a kind of work of its own when it has no installed skill (LRN-10)", () => {
    expect([
      skillSectionModel(null, "weekly-report", "Weekly report"),
      skillSectionModel(null, "weekly-report", null),
      skillSectionModel(read({ installed: null, never: true, versions: [v1, v2], restingOnNothing: false }), "weekly-report", "Weekly report"),
      skillSectionModel(read(null), "weekly-report", "Weekly report"),
      skillSectionModel({ ok: false, reason: "skill-refused", refusal: "unreadable" }, "weekly-report", "Weekly report"),
    ]).toEqual([
      { kind: "child", line: "Its steps are part of the Weekly report's skill.", lines: [], actions: [{ label: "Make this a kind of work of its own", action: { kind: "make-top-level" } }] },
      { kind: "child", line: "Its steps are part of the skill of the kind of work it belongs to.", lines: [], actions: [{ label: "Make this a kind of work of its own", action: { kind: "make-top-level" } }] },
      { kind: "child", line: "Its steps are part of the Weekly report's skill.", lines: [], actions: [{ label: "Make this a kind of work of its own", action: { kind: "make-top-level" } }] },
      { kind: "child", line: "Its steps are part of the Weekly report's skill.", lines: [], actions: [{ label: "Make this a kind of work of its own", action: { kind: "make-top-level" } }] },
      { kind: "child", line: "Its steps are part of the Weekly report's skill.", lines: [], actions: [{ label: "Make this a kind of work of its own", action: { kind: "make-top-level" } }] },
    ]);
  });

  it("offers Turn off this skill, then Make this a kind of work of its own, on a child page whose own skill is still installed (rt1 S2, LRN-10)", () => {
    expect(skillSectionModel(read({ installed: 2, never: true, versions: [v1, v2], restingOnNothing: true }), "weekly-report", "Weekly report")).toEqual({
      kind: "child",
      line: "Its steps are part of the Weekly report's skill.",
      lines: ["Version 2 is in use."],
      actions: [{ label: "Turn off this skill", action: { kind: "turn-off" } }, { label: "Make this a kind of work of its own", action: { kind: "make-top-level" } }],
    });
  });

  it("reads an approval date in UTC, so 00:30 UTC is that day everywhere (rt1 N3)", () => {
    const early = { number: 1, approvedAt: "2026-12-02T00:30:00.000Z", episodes: [], gone: 0 };
    const model = skillSectionModel(read({ installed: 1, never: false, versions: [early], restingOnNothing: true }), null, null);
    expect(model.kind === "skill" && [model.lines[0], model.versions[0].line]).toEqual(["Version 1 is in use. Approved 2 December 2026.", "Version 1, approved 2 December 2026, in use"]);
  });

  it("leaves the date out when an approval time does not parse (rt1 N5)", () => {
    const odd = { number: 1, approvedAt: "not a time", episodes: [], gone: 0 };
    const model = skillSectionModel(read({ installed: 1, never: false, versions: [odd], restingOnNothing: true }), null, null);
    expect(model.kind === "skill" && [model.lines[0], model.versions[0].line]).toEqual(["Version 1 is in use.", "Version 1, in use"]);
  });

  it("waits while the answer has not come, and words a refused read", () => {
    expect([
      skillSectionModel(null, null, null),
      skillSectionModel({ ok: false, reason: "skill-refused", refusal: "unreadable" }, null, null),
      skillSectionModel({ ok: false, reason: "settings-invalid" }, null, null),
    ]).toEqual([
      { kind: "loading" },
      { kind: "message", text: skillRefusalLine("unreadable") },
      { kind: "message", text: SETTINGS },
    ]);
  });

  it("gives every refusal its own plain sentence, with no folder path, no file name and no pipeline word", () => {
    const lines = SKILL_INSTALL_REFUSALS.map(skillRefusalLine);
    expect([lines.length, new Set(lines).size, lines.filter((l) => l === "" || /[\\/]|\.md\b|know-how|\.claude/i.test(l)), lines.flatMap(pipelineWords)]).toEqual([
      SKILL_INSTALL_REFUSALS.length,
      SKILL_INSTALL_REFUSALS.length,
      [],
      [],
    ]);
  });

  it("names the entry an unexpected-entry refusal names, and says something Zaki did not put there when it cannot be shown", () => {
    expect([
      skillChangeLine({ ok: false, reason: "skill-refused", refusal: "unexpected-entry", entry: "notes.txt" }),
      skillChangeLine({ ok: false, reason: "skill-refused", refusal: "unexpected-entry", entry: null }),
      skillChangeLine({ ok: false, reason: "skill-refused", refusal: "unexpected-entry" }),
    ]).toEqual([
      'Zaki left this skill as it was because its folder holds "notes.txt", which Zaki did not put there. Move or delete it, then try again.',
      "Zaki left this skill as it was because its folder holds something Zaki did not put there. Move or delete it, then try again.",
      "Zaki left this skill as it was because its folder holds something Zaki did not put there. Move or delete it, then try again.",
    ]);
  });

  it("says nothing changed after any other refusal, nothing after a saved change, and the settings line when settings are invalid", () => {
    expect([
      skillChangeLine({ ok: true, slug: "board-pack", installed: 2 }),
      skillChangeLine({ ok: true, slug: "board-pack" }),
      skillChangeLine({ ok: false, reason: "skill-refused", refusal: "not-approved" }),
      skillChangeLine({ ok: false, reason: "settings-invalid" }),
    ]).toEqual([null, null, skillRefusalLine("not-approved") + " Nothing changed.", SETTINGS]);
  });
});
