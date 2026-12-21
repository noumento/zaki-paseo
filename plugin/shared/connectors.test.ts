// BT-5b/T-0121: connector names, source ids, the changing-word list and the two file shapes (SRC-2, SRC-4,
// SRC-6, SRC-9). Synthetic names, plus the tool names T-0120 measured (names only).
import { describe, expect, it } from "vitest";
import {
  MEASURED_CHANGING_TOOLS,
  MEASURED_READ_TOOL_REFUSED,
  MEASURED_READ_TOOLS,
  MEASURED_UNCLEAR_TOOL,
} from "./connector-tool-names.fixture";
import {
  askJobs,
  holdsGathers,
  ASK_DESCRIPTION_MAX_CHARS,
  ASKS_FILE,
  ASKS_UNREADABLE,
  CHANGING_WORDS,
  cleanAskDescription,
  collidingServers,
  connectorLabel,
  connectorAsksFileSchema,
  connectorsFileSchema,
  CONNECTORS_FILE,
  CONNECTORS_UNREADABLE,
  fullToolNameSchema,
  isChangingTool,
  openAsks,
  parseFullToolName,
  serverNameSchema,
  sourceIdFor,
  toolShortNameSchema,
} from "./connectors";

const AT = "2026-12-06T13:00:00.000Z";
const SEARCH = "mcp__claude_ai_Notion__notion-search";
const FETCH = "mcp__claude_ai_Notion__notion-fetch";
const shortOf = (full: string) => parseFullToolName(full)?.tool ?? "(unparsed)";

describe("server names (SRC-2)", () => {
  it.each([
    ["claude_ai_Notion"],
    ["claude_ai_Claude_Docs"],
    ["claude_ai_Metricool_Social_Media_Management"],
    ["claude_ai_" + "A".repeat(60)],
    ["claude_ai_9"],
  ])("serverNameSchema accepts %s", (name) => {
    expect(serverNameSchema.safeParse(name).success).toBe(true);
  });

  it.each([
    ["no prefix", "Notion"],
    ["Paseo's own server", "paseo"],
    ["the prefix alone", "claude_ai_"],
    ["a space", "claude_ai_Google Drive"],
    ["a dot", "claude.ai_Notion"],
    ["a dot after the prefix", "claude_ai_Notion.v2"],
    ["a slash", "claude_ai_Notion/x"],
    ["a hyphen", "claude_ai_Google-Drive"],
    ["61 characters after the prefix", "claude_ai_" + "A".repeat(61)],
    ["upper-case prefix", "Claude_AI_Notion"],
    ["a line break at the end", "claude_ai_Notion\n"],
  ])("serverNameSchema refuses a name with %s", (_why, name) => {
    expect(serverNameSchema.safeParse(name).success).toBe(false);
  });
});

describe("connector labels (SRC-9, BT-5b/T-0123)", () => {
  it("connectorLabel drops claude_ai_ and shows underscores as spaces when the server name has several words", () => {
    expect(["claude_ai_Notion", "claude_ai_Claude_Docs", "claude_ai_A__B"].map(connectorLabel)).toEqual(["Notion", "Claude Docs", "A  B"]);
  });

  it("connectorLabel keeps a name without the prefix whole, underscores shown as spaces", () => {
    expect(connectorLabel("paseo_local")).toBe("paseo local");
  });
});

describe("tool short names (Global parameters)", () => {
  it.each([["notion-search"], ["read"], ["get_items"], ["A".repeat(64)]])("toolShortNameSchema accepts %s", (name) => {
    expect(toolShortNameSchema.safeParse(name).success).toBe(true);
  });

  it.each([["empty", ""], ["65 characters", "A".repeat(65)], ["a space", "notion search"], ["a dot", "notion.search"], ["a slash", "a/b"]])(
    "toolShortNameSchema refuses a name with %s",
    (_why, name) => {
      expect(toolShortNameSchema.safeParse(name).success).toBe(false);
    },
  );
});

describe("full tool names (SRC-2, SRC-7's name check)", () => {
  it("parseFullToolName splits a measured name into its server and short name", () => {
    expect([parseFullToolName(SEARCH), parseFullToolName("mcp__claude_ai_Claude_Docs__read")]).toEqual([
      { server: "claude_ai_Notion", tool: "notion-search" },
      { server: "claude_ai_Claude_Docs", tool: "read" },
    ]);
  });

  it.each([
    ["no mcp__ prefix", "claude_ai_Notion__notion-search"],
    ["another prefix of the same length", "mcp--claude_ai_Notion__notion-search"],
    ["a server outside the prefix", "mcp__paseo__create_agent"],
    ["no short name", "mcp__claude_ai_Notion__"],
    ["a short name with a dot", "mcp__claude_ai_Notion__notion.search"],
    ["a short name with shell syntax", "mcp__claude_ai_Notion__x;rm -rf ~"],
    ["two ways to split at a double underscore", "mcp__claude_ai_A__b__c"],
    ["two ways to split at a triple underscore", "mcp__claude_ai_A___x"],
    ["a built-in tool", "Write"],
  ])("parseFullToolName refuses a name with %s", (_why, name) => {
    expect([parseFullToolName(name), fullToolNameSchema.safeParse(name).success]).toEqual([null, false]);
  });

  it("fullToolNameSchema accepts a measured name and a short name holding a single underscore", () => {
    expect([fullToolNameSchema.safeParse(SEARCH).success, parseFullToolName("mcp__claude_ai_Gmail__get_thread")]).toEqual([
      true,
      { server: "claude_ai_Gmail", tool: "get_thread" },
    ]);
  });
});

describe("source ids (SRC-2)", () => {
  it.each([
    ["claude_ai_Notion", "notion"],
    ["claude_ai_Google_Drive", "google-drive"],
    ["claude_ai_Claude_Docs", "claude-docs"],
    ["claude_ai_A__B", "a-b"],
    ["claude_ai_Metricool_Social_Media_Management", "metricool-social-media-management"],
    ["claude_ai_COM10", "com10"],
    ["claude_ai_Pages2", "pages2"],
    ["claude_ai_Web2", "web2"],
  ])("sourceIdFor(%s) is %s", (server, id) => {
    expect(sourceIdFor(server)).toBe(id);
  });

  it.each([
    ["the page snapshots' folder", "claude_ai_Pages"],
    ["the web research notes' folder (PPL-2)", "claude_ai_Web"],
    ["a device name", "claude_ai_CON"],
    ["a device name in lower case", "claude_ai_nul"],
    ["a numbered device name", "claude_ai_com1"],
    ["a numbered device name in mixed case", "claude_ai_Lpt9"],
    ["a trailing underscore", "claude_ai_Notion_"],
    ["a leading underscore", "claude_ai__Notion"],
    ["a leading digit", "claude_ai_9lives"],
    ["41 characters", "claude_ai_" + "a".repeat(41)],
    ["a name outside the server shape", "claude_ai_Notion-x"],
    ["a name without the prefix", "Xlaude_ai_Notion"],
  ])("sourceIdFor refuses %s", (_why, server) => {
    expect(sourceIdFor(server)).toBeNull();
  });

  it("sourceIdFor accepts an id of exactly 40 characters", () => {
    expect(sourceIdFor("claude_ai_" + "a".repeat(40))).toBe("a".repeat(40));
  });

  it("collidingServers names both servers that give one source id and leaves an unrelated server out", () => {
    expect([...collidingServers(["claude_ai_Google_Drive", "claude_ai_Notion", "claude_ai_Google__Drive"])].sort()).toEqual([
      "claude_ai_Google_Drive",
      "claude_ai_Google__Drive",
    ]);
  });

  it("collidingServers names two servers that differ only in letter case", () => {
    expect([...collidingServers(["claude_ai_notion", "claude_ai_Notion"])].sort()).toEqual(["claude_ai_Notion", "claude_ai_notion"]);
  });

  it("collidingServers names nothing when every source id differs", () => {
    expect([...collidingServers(["claude_ai_Notion", "claude_ai_Claude_Docs"])]).toEqual([]);
  });
});

/** The SRC-6 list as the TRD writes it, plus the six words of the Human's ruling of 2026-12-06. */
const TRD_WORDS =
  "send reply forward draft create add insert new update edit modify patch set rename move copy duplicate delete remove trash archive cancel accept decline respond rsvp comment post publish share invite upload write save mark label assign complete schedule book approve submit".split(
    " ",
  );
const RULED_WORDS = ["convert", "link", "restore", "spawn", "stop", "batch"];
const capital = (word: string) => word[0].toUpperCase() + word.slice(1);
const WORD_ARMS = [...TRD_WORDS, ...RULED_WORDS].flatMap((word) => [
  [word, "snake", `get_${word}_item`],
  [word, "kebab", `item-${word}`],
  [word, "camel", `item${capital(word)}Now`],
  [word, "upper", `ITEM_${word.toUpperCase()}`],
]);

describe("the changing-word list (SRC-6 and the Human's ruling of 2026-12-06)", () => {
  it("CHANGING_WORDS is the TRD's 42 words then the 6 ruled words, in that order", () => {
    expect(CHANGING_WORDS).toEqual([...TRD_WORDS, ...RULED_WORDS]);
  });

  it("the word arms cover 48 words in four forms each", () => {
    expect(WORD_ARMS.length).toBe(192);
  });

  it.each(WORD_ARMS)("isChangingTool catches %s in %s form (%s)", (_word, _form, name) => {
    expect(isChangingTool(name)).toBe(true);
  });

  it.each([
    ["a word inside a longer word", "get_address"],
    ["settings holds set", "list-settings"],
    ["camel case with a word inside a longer word", "getAddresses"],
    ["setup holds set", "notion-get-setup-guide"],
    ["shared holds share", "notion-list-shared-pages"],
    ["backlinks holds link", "notion-list-page-backlinks"],
    ["changes is not on the list", "notion-get-version-changes"],
    ["newsletter holds new", "list_newsletters"],
    ["a plain read", "read"],
  ])("isChangingTool lets through %s (%s)", (_why, name) => {
    expect(isChangingTool(name)).toBe(false);
  });

  it("the measured corpus holds 41 read tools, 42 changing tools, one refused read tool and one unclear tool", () => {
    expect([MEASURED_READ_TOOLS.length, MEASURED_CHANGING_TOOLS.length, new Set([...MEASURED_READ_TOOLS, ...MEASURED_CHANGING_TOOLS]).size]).toEqual([41, 42, 83]);
  });

  it("isChangingTool lets through every read tool T-0120 measured", () => {
    expect(MEASURED_READ_TOOLS.filter((name) => isChangingTool(shortOf(name)))).toEqual([]);
  });

  it("isChangingTool catches every changing tool T-0120 measured", () => {
    expect(MEASURED_CHANGING_TOOLS.filter((name) => !isChangingTool(shortOf(name)))).toEqual([]);
  });

  it("isChangingTool catches notion-get-suggested-edit and lets through Claude Docs export, as ruled", () => {
    expect([isChangingTool(shortOf(MEASURED_READ_TOOL_REFUSED)), isChangingTool(shortOf(MEASURED_UNCLEAR_TOOL))]).toEqual([true, false]);
  });
});

const VALID_FILE = {
  schema: 1,
  switchedOn: ["claude_ai_Notion", "claude_ai_Claude_Docs"],
  rulings: [
    { tool: SEARCH, answer: "allow", at: AT },
    { tool: "mcp__claude_ai_Notion__notion-create-pages", answer: "never", at: AT },
  ],
};
const ruling = (tool: string, answer = "allow") => ({ tool, answer, at: AT });

describe("the connectors file shape (SRC-4)", () => {
  it("connectorsFileSchema accepts switches and rulings in their shapes, a never ruling for a changing tool included", () => {
    expect(connectorsFileSchema.safeParse(VALID_FILE).success).toBe(true);
  });

  it.each([
    ["another schema version", { ...VALID_FILE, schema: 2 }],
    ["an extra key", { ...VALID_FILE, extra: true }],
    ["a server outside the shape", { ...VALID_FILE, switchedOn: ["paseo"] }],
    ["a server whose source id is refused", { ...VALID_FILE, switchedOn: ["claude_ai_Pages"] }],
    ["a server named twice", { ...VALID_FILE, switchedOn: ["claude_ai_Notion", "claude_ai_Notion"] }],
    ["two servers giving one source id", { ...VALID_FILE, switchedOn: ["claude_ai_Notion", "claude_ai_notion"] }],
    ["a ruling for a name outside the full form", { ...VALID_FILE, rulings: [ruling("mcp__paseo__x")] }],
    ["a ruling for an ambiguous name", { ...VALID_FILE, rulings: [ruling("mcp__claude_ai_A__b__c")] }],
    ["a tool ruled twice", { ...VALID_FILE, rulings: [ruling(SEARCH), ruling(SEARCH, "never")] }],
    ["an allow ruling for a changing tool", { ...VALID_FILE, rulings: [ruling("mcp__claude_ai_Notion__notion-update-page")] }],
    ["a third answer", { ...VALID_FILE, rulings: [ruling(SEARCH, "ask")] }],
    ["a time that is not a time", { ...VALID_FILE, rulings: [{ tool: SEARCH, answer: "allow", at: "yesterday" }] }],
    ["a ruling with an extra key", { ...VALID_FILE, rulings: [{ ...ruling(SEARCH), by: "me" }] }],
  ])("connectorsFileSchema refuses %s", (_why, value) => {
    expect(connectorsFileSchema.safeParse(value).success).toBe(false);
  });
});

const ASK = { tool: FETCH, server: "claude_ai_Notion", job: "gather" as const, at: AT, description: null };

describe("the asks file shape (SRC-8, SRC-9)", () => {
  it("connectorAsksFileSchema accepts an ask with and without a description", () => {
    expect(connectorAsksFileSchema.safeParse({ schema: 1, asks: [ASK, { ...ASK, tool: SEARCH, job: "onboarding", description: "Searches pages" }] }).success).toBe(true);
  });

  it("connectorAsksFileSchema accepts an ask from the calendar pull and from a meeting prep (BT-6c/T-0294)", () => {
    expect(connectorAsksFileSchema.safeParse({ schema: 1, asks: [{ ...ASK, job: "calendar" }, { ...ASK, tool: SEARCH, job: "prep" }] }).success).toBe(true);
  });

  it("a question lists every job that raised it, and one written before T-0307 reads as one job", () => {
    const read = connectorAsksFileSchema.parse({ schema: 1, asks: [ASK, { ...ASK, tool: SEARCH, job: "calendar", alsoJobs: ["gather", "prep"] }] });
    expect(read.asks.map(askJobs)).toEqual([["gather"], ["calendar", "gather", "prep"]]);
  });

  it.each([
    ["gather", [], true],
    ["onboarding", [], true],
    ["calendar", [], false],
    ["prep", [], false],
    ["calendar", ["prep"], false],
    ["calendar", ["gather"], true],
    ["prep", ["calendar", "onboarding"], true],
    ["gather", ["prep"], true],
  ] as const)("holdsGathers for a question from %s and then %j is %s", (job, also, holds) => {
    expect(holdsGathers({ ...ASK, job, ...(also.length === 0 ? {} : { alsoJobs: [...also] }) })).toBe(holds);
  });

  it.each([
    ["no later jobs", []],
    ["the first job again", ["gather"]],
    ["one job twice", ["prep", "prep"]],
    ["a job it does not know", ["compile"]],
    ["a job that is not in a list", "prep"],
  ])("connectorAsksFileSchema refuses a question whose later jobs hold %s", (_why, alsoJobs) => {
    expect(connectorAsksFileSchema.safeParse({ schema: 1, asks: [{ ...ASK, alsoJobs }] }).success).toBe(false);
  });

  it.each([
    ["an extra key", { schema: 1, asks: [], extra: 1 }],
    ["a tool asked twice", { schema: 1, asks: [ASK, { ...ASK, job: "onboarding" }] }],
    ["a server that is not the tool's own", { schema: 1, asks: [{ ...ASK, server: "claude_ai_Claude_Docs" }] }],
    ["an ask for a changing tool", { schema: 1, asks: [{ ...ASK, tool: "mcp__claude_ai_Notion__notion-delete-pages" }] }],
    ["another job", { schema: 1, asks: [{ ...ASK, job: "compile" }] }],
    ["a description over the cap", { schema: 1, asks: [{ ...ASK, description: "a".repeat(ASK_DESCRIPTION_MAX_CHARS + 1) }] }],
    ["a description with a line break", { schema: 1, asks: [{ ...ASK, description: "one\ntwo" }] }],
    ["a description with a bidirectional override", { schema: 1, asks: [{ ...ASK, description: "a\u202eb" }] }],
  ])("connectorAsksFileSchema refuses %s", (_why, value) => {
    expect(connectorAsksFileSchema.safeParse(value).success).toBe(false);
  });

  it("cleanAskDescription removes control characters and cuts to the ask-description length", () => {
    expect([cleanAskDescription("Reads\u0007 one\npage\u202e"), cleanAskDescription("x".repeat(400))?.length, ASK_DESCRIPTION_MAX_CHARS]).toEqual([
      "Reads onepage",
      300,
      300,
    ]);
  });

  it("cleanAskDescription gives null for nothing, an empty text or one of control characters only", () => {
    expect([cleanAskDescription(undefined), cleanAskDescription(null), cleanAskDescription(""), cleanAskDescription("\u0000\n")]).toEqual([null, null, null, null]);
  });

  it("cleanAskDescription never cuts a character pair in half", () => {
    expect(cleanAskDescription("x".repeat(299) + "\u{1F600}")).toBe("x".repeat(299));
  });

  it("openAsks keeps only the asks whose tool has no ruling", () => {
    const other = { ...ASK, tool: SEARCH };
    expect(openAsks([ASK, other], [ruling(SEARCH, "never") as never])).toEqual([ASK]);
  });
});

describe("file names and fixed sentences (SRC-4, SRC-8)", () => {
  it("the two files are connectors.json and connector-asks.json (TRD Part H defined terms)", () => {
    expect([CONNECTORS_FILE, ASKS_FILE]).toEqual(["connectors.json", "connector-asks.json"]);
  });

  it("the sentences for an unreadable file say what happened and what he can do", () => {
    expect([CONNECTORS_UNREADABLE, ASKS_UNREADABLE]).toEqual([
      "Zaki cannot read the file where it keeps your tool switches and your answers. Until it is fixed, Zaki reads none of your tools.",
      "Zaki cannot read the file where it keeps the questions waiting for your answer. Until it is fixed, you cannot answer them.",
    ]);
  });
});
