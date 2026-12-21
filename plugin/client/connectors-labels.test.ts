// BT-5b/T-0125: what the Zaki screen says about his connectors (SRC-2, SRC-3, SRC-4, SRC-8, SRC-9) and the
// exact request each button sends. Every sentence is pinned by equality, typed here by hand. Fixtures put
// the asks, rulings and switches on DIFFERENT connectors, so a request built from a neighbour's value fails.
import { describe, expect, it } from "vitest";
import { CONNECTOR_REFUSALS, FOUND_REFUSALS, FOUND_UNREADABLE } from "../shared/connectors-rpc";
import { ASKS_UNREADABLE, type ConnectorAsk, CONNECTORS_UNREADABLE, type Ruling } from "../shared/connectors";
import {
  askCards,
  cardSentence,
  type ConnectorsList,
  connectorRows,
  connectorsLines,
  displayName,
  type FindStatus,
  findButton,
  findLines,
  findStartLine,
  gatherPanels,
  ruleResultLine,
  rulingGroups,
  sourceNames,
  switchResultLine,
  toolShortName,
  waitingLine,
} from "./connectors-labels";

const T1 = "2026-12-06T10:00:00.000Z";
const T2 = "2026-12-06T11:30:00.000Z";
/** An hour and a half after T2, in a time zone one hour east of UTC (UI-19: times in his zone). */
const NOW = new Date("2026-12-06T13:00:00.000Z");
const OFFSET = () => 60;
const NOTION = "claude_ai_Notion";
const DOCS = "claude_ai_Claude_Docs";
const MAIL = "claude_ai_Mail_Box";
const DOCS_READ = "mcp__claude_ai_Claude_Docs__read";
const NOTION_SEARCH = "mcp__claude_ai_Notion__notion-search";
const NOTION_FETCH = "mcp__claude_ai_Notion__notion-fetch";

const ask = (tool: string, server: string, over: Partial<ConnectorAsk> = {}): ConnectorAsk => ({ tool, server, job: "gather", at: T1, description: null, ...over });
const ruling = (tool: string, answer: "allow" | "never"): Ruling => ({ tool, answer, at: T1 });

function list(over: { switchedOn?: string[]; rulings?: Ruling[]; open?: ConnectorAsk[]; connectors?: "valid" | "unreadable"; asks?: "valid" | "unreadable" } = {}): ConnectorsList {
  const connectorsValid = (over.connectors ?? "valid") === "valid";
  const asksValid = connectorsValid && (over.asks ?? "valid") === "valid";
  return {
    ok: true,
    connectors: connectorsValid
      ? { status: "valid", message: null, switchedOn: over.switchedOn ?? [], rulings: over.rulings ?? [] }
      : { status: "unreadable", message: CONNECTORS_UNREADABLE, switchedOn: [], rulings: [] },
    asks: asksValid ? { status: "valid", message: null, open: over.open ?? [] } : { status: "unreadable", message: ASKS_UNREADABLE, open: [] },
  };
}

function find(over: Partial<Extract<FindStatus, { ok: true }>> & { servers?: Extract<FindStatus, { ok: true }>["found"]["servers"] } = {}): FindStatus {
  return {
    ok: true,
    running: over.running ?? false,
    last: over.last ?? null,
    found: over.found ?? { status: "valid", message: null, foundAt: T2, servers: over.servers ?? [] },
  };
}
const found = (server: string, sourceId: string | null, refused: "bad-source-id" | "source-id-collision" | null = null) => ({
  server,
  sourceId,
  refused: refused === null ? null : { reason: refused, message: FOUND_REFUSALS[refused] },
});

describe("display names (SRC-9)", () => {
  it("displayName drops the prefix and shows underscores as spaces when the name has several words", () => {
    expect([displayName(NOTION), displayName(DOCS), displayName("claude_ai_A__B")]).toEqual(["Notion", "Claude Docs", "A  B"]);
  });

  it("displayName drops only the leading prefix when the rest also holds it", () => {
    expect(displayName("claude_ai_claude_ai_X")).toEqual("claude ai X");
  });

  it("toolShortName keeps the part after the server when the server has underscores", () => {
    expect([toolShortName(DOCS_READ), toolShortName(NOTION_SEARCH)]).toEqual(["read", "notion-search"]);
  });
});

describe("ask cards (SRC-9)", () => {
  it("cardSentence names the job, connector and short tool name when Gather asked", () => {
    expect(cardSentence(ask(DOCS_READ, DOCS))).toEqual("Zaki wants to use Claude Docs's read");
  });

  // BT-5d/T-0169 (UI-2): the job by what it does on screen, never "Shape my brain".
  it("cardSentence names what Zaki is doing when the kinds-of-page job asked", () => {
    expect(cardSentence(ask(NOTION_SEARCH, NOTION, { job: "onboarding" }))).toEqual("Zaki, while suggesting kinds of page, wants to use Notion's notion-search");
  });

  it("cardSentence names what Zaki is doing when the calendar pull or a meeting prep asked (BT-6c/T-0294)", () => {
    expect([cardSentence(ask(NOTION_SEARCH, NOTION, { job: "calendar" })), cardSentence(ask(NOTION_SEARCH, NOTION, { job: "prep" }))]).toEqual([
      "Zaki, while reading your calendar, wants to use Notion's notion-search",
      "Zaki, while preparing a meeting, wants to use Notion's notion-search",
    ]);
  });

  it.each([
    [["calendar", "gather"], "Zaki, while reading Notion and reading your calendar, wants to use Notion's notion-search"],
    [["gather", "calendar"], "Zaki, while reading Notion and reading your calendar, wants to use Notion's notion-search"],
    [["prep", "calendar"], "Zaki, while reading your calendar and preparing a meeting, wants to use Notion's notion-search"],
    [["prep", "calendar", "gather"], "Zaki, while reading Notion, reading your calendar and preparing a meeting, wants to use Notion's notion-search"],
    [["prep", "calendar", "onboarding", "gather"], "Zaki, while reading Notion, suggesting kinds of page, reading your calendar and preparing a meeting, wants to use Notion's notion-search"],
  ] as const)("one card names every job when %j asked, in one order whoever asked first (T-0307)", ([job, ...alsoJobs], sentence) => {
    const cards = askCards(list({ switchedOn: [NOTION], open: [ask(NOTION_SEARCH, NOTION, { job, alsoJobs: [...alsoJobs] })] }));
    expect(cards.map((card) => card.sentence)).toEqual([sentence]);
  });

  it("askCards binds each card's buttons to its own ask's full tool name when two connectors ask", () => {
    const cards = askCards(list({ switchedOn: [NOTION, DOCS], open: [ask(NOTION_SEARCH, NOTION), ask(DOCS_READ, DOCS)] }));
    expect(cards).toEqual([
      {
        key: NOTION_SEARCH,
        sentence: "Zaki wants to use Notion's notion-search",
        allow: { tool: NOTION_SEARCH, answer: "allow" },
        never: { tool: NOTION_SEARCH, answer: "never" },
      },
      {
        key: DOCS_READ,
        sentence: "Zaki wants to use Claude Docs's read",
        allow: { tool: DOCS_READ, answer: "allow" },
        never: { tool: DOCS_READ, answer: "never" },
      },
    ]);
  });

  it("askCards shows the tool's name only when the ask carries a description (the Human's SRC-9 ruling)", () => {
    const description = "**Read** <b>everything</b> [here](javascript:alert(1))";
    const cards = askCards(list({ switchedOn: [DOCS], open: [ask(DOCS_READ, DOCS, { description })] }));
    expect([cards.length, JSON.stringify(cards).includes("everything")]).toEqual([1, false]);
  });

  it("askCards shows no card when the asks file cannot be read", () => {
    expect(askCards(list({ switchedOn: [DOCS], asks: "unreadable" }))).toEqual([]);
  });
});

describe("connector lines (SRC-4)", () => {
  it.each([
    ["no answer yet", null, ["Checking your tools..."]],
    ["the settings refused", { ok: false, reason: "settings-invalid" }, ["The Zaki settings could not be read, so your tools are not shown."]],
    ["both files readable", list(), []],
    ["the connectors file unreadable", list({ connectors: "unreadable" }), [CONNECTORS_UNREADABLE, ASKS_UNREADABLE]],
    ["the asks file unreadable", list({ asks: "unreadable" }), [ASKS_UNREADABLE]],
  ] as Array<[string, ConnectorsList | null, string[]]>)("connectorsLines for %s", (_label, answer, expected) => {
    expect(connectorsLines(answer)).toEqual(expected);
  });
});

describe("connector switches (SRC-3)", () => {
  it("connectorRows gives each found connector a switch that sends its own server and the other state", () => {
    const rows = connectorRows(list({ switchedOn: [NOTION, MAIL] }), find({ servers: [found(NOTION, "notion"), found(DOCS, "claude-docs")] }));
    expect(rows).toEqual([
      { key: NOTION, line: "Notion: on", request: { server: NOTION, on: false }, label: "Switch off" },
      { key: DOCS, line: "Claude Docs: off", request: { server: DOCS, on: true }, label: "Switch on" },
      { key: MAIL, line: "Mail Box: on. The last find did not list it, so its gathers may fail.", request: { server: MAIL, on: false }, label: "Switch off" },
    ]);
  });

  it("connectorRows offers no switch on a found connector Zaki refuses", () => {
    const rows = connectorRows(list(), find({ servers: [found("claude_ai_pages", null, "bad-source-id")] }));
    expect(rows).toEqual([{ key: "claude_ai_pages", line: "pages: " + FOUND_REFUSALS["bad-source-id"], request: null, label: null }]);
  });

  it("connectorRows lists switched-on connectors plainly when no find list is kept", () => {
    const none = find({ found: { status: "none", message: null, foundAt: null, servers: [] } });
    expect(connectorRows(list({ switchedOn: [NOTION] }), none)).toEqual([{ key: NOTION, line: "Notion: on", request: { server: NOTION, on: false }, label: "Switch off" }]);
  });

  it("connectorRows offers no switch when the connectors file cannot be read", () => {
    expect(connectorRows(list({ connectors: "unreadable" }), find({ servers: [found(DOCS, "claude-docs")] }))).toEqual([]);
  });
});

describe("his answers (SRC-9)", () => {
  it("rulingGroups lists each ruling under its own connector with the request that turns it the other way", () => {
    const groups = rulingGroups(list({ switchedOn: [NOTION, DOCS], rulings: [ruling(NOTION_SEARCH, "allow"), ruling(DOCS_READ, "never"), ruling(NOTION_FETCH, "never")] }));
    expect(groups).toEqual([
      {
        key: NOTION,
        name: "Notion",
        rows: [
          { key: NOTION_SEARCH, line: "notion-search: Allowed", request: { tool: NOTION_SEARCH, answer: "never" }, label: "Change to Don't allow" },
          { key: NOTION_FETCH, line: "notion-fetch: Not allowed", request: { tool: NOTION_FETCH, answer: "allow" }, label: "Change to Allow always" },
        ],
      },
      { key: DOCS, name: "Claude Docs", rows: [{ key: DOCS_READ, line: "read: Not allowed", request: { tool: DOCS_READ, answer: "allow" }, label: "Change to Allow always" }] },
    ]);
  });

  it("rulingGroups offers no change while the asks file cannot be read", () => {
    const groups = rulingGroups(list({ switchedOn: [DOCS], rulings: [ruling(DOCS_READ, "allow")], asks: "unreadable" }));
    expect(groups).toEqual([{ key: DOCS, name: "Claude Docs", rows: [{ key: DOCS_READ, line: "read: Allowed", request: null, label: null }] }]);
  });

  it("rulingGroups lists nothing when the connectors file cannot be read", () => {
    expect(rulingGroups(list({ connectors: "unreadable" }))).toEqual([]);
  });
});

describe("source panels (SRC-8, SRC-2)", () => {
  const WAITING_DOCS = "Waiting for your answer above. Until you answer, Zaki won't read Claude Docs on its schedule. Read now still works.";

  it("waitingLine names the connector when it has an open ask", () => {
    expect(waitingLine(DOCS, list({ switchedOn: [NOTION, DOCS], open: [ask(DOCS_READ, DOCS)] }))).toEqual(WAITING_DOCS);
  });

  it("waitingLine is null for a question only the calendar and a prep raised, and back once a gather raised it too (T-0307)", () => {
    const line = (...alsoJobs: ("prep" | "gather")[]) => waitingLine(DOCS, list({ switchedOn: [DOCS], open: [ask(DOCS_READ, DOCS, { job: "calendar", alsoJobs })] }));
    expect([line("prep"), line("prep", "gather")]).toEqual([null, WAITING_DOCS]);
  });

  it("waitingLine shows when either of two questions on the connector holds its gathers, in either order (T-0307)", () => {
    const open = [ask(DOCS_READ, DOCS, { job: "calendar" }), ask("mcp__claude_ai_Claude_Docs__search", DOCS)];
    const line = (asks: ConnectorAsk[]) => waitingLine(DOCS, list({ switchedOn: [DOCS], open: asks }));
    expect([line(open), line([...open].reverse())]).toEqual([WAITING_DOCS, WAITING_DOCS]);
  });

  it("waitingLine is null for a connector without an ask when another connector has one", () => {
    expect(waitingLine(NOTION, list({ switchedOn: [NOTION, DOCS], open: [ask(DOCS_READ, DOCS)] }))).toBeNull();
  });

  it("gatherPanels gives one panel per switched-on connector in the file's order with its own waiting line", () => {
    expect(gatherPanels(list({ switchedOn: [DOCS, NOTION], open: [ask(DOCS_READ, DOCS)] }))).toEqual([
      { kind: "panel", key: DOCS, source: "claude-docs", name: "Claude Docs", waiting: WAITING_DOCS },
      { kind: "panel", key: NOTION, source: "notion", name: "Notion", waiting: null },
    ]);
  });

  // A server name in the server-name shape whose source id is 41 characters, longer than the gather call's
  // source-id schema allows. The list contract admits it in switchedOn; the server's connectors-file reader
  // refuses such a file today, so no connector the server lists reaches this branch. The arm proves the
  // screen still refuses to build a panel for a source id the gather call would refuse.
  it("gatherPanels gives the cannot-gather sentence and no panel when the gather call would refuse the source id", () => {
    const longServer = "claude_ai_" + "a".repeat(41);
    expect(gatherPanels(list({ switchedOn: [longServer, NOTION] }))).toEqual([
      { kind: "refused", key: longServer, line: "Zaki cannot read " + "a".repeat(41) + " yet." },
      { kind: "panel", key: NOTION, source: "notion", name: "Notion", waiting: null },
    ]);
  });

  it("gatherPanels shows the waiting line on the panel of the connector that asked", () => {
    expect(gatherPanels(list({ switchedOn: [NOTION], open: [ask(NOTION_SEARCH, NOTION)] }))).toEqual([
      {
        kind: "panel",
        key: NOTION,
        source: "notion",
        name: "Notion",
        waiting: "Waiting for your answer above. Until you answer, Zaki won't read Notion on its schedule. Read now still works.",
      },
    ]);
  });

  it("gatherPanels gives no panel when no connector is switched on", () => {
    expect(gatherPanels(list({ switchedOn: [] }))).toEqual([]);
  });

  it("gatherPanels gives no panel when the connectors file cannot be read", () => {
    expect(gatherPanels(list({ connectors: "unreadable" }))).toEqual([]);
  });

  it("sourceNames maps each switched-on connector's source id to its display name", () => {
    expect(sourceNames(list({ switchedOn: [NOTION, DOCS] }))).toEqual({ notion: "Notion", "claude-docs": "Claude Docs" });
  });
});

describe("find my connectors (SRC-3)", () => {
  it.each([
    ["no answer yet", null, false, { label: "Find my connectors", disabled: false }],
    ["a find running", find({ running: true }), false, { label: "Finding your connectors...", disabled: true }],
    ["a start pending", find(), true, { label: "Finding your connectors...", disabled: true }],
    ["nothing running", find(), false, { label: "Find my connectors", disabled: false }],
  ] as Array<[string, FindStatus | null, boolean, object]>)("findButton for %s", (_label, status, pending, expected) => {
    expect(findButton(status, pending)).toEqual(expected);
  });

  it.each([
    ["no answer yet", null, ["Checking your tools..."]],
    ["the settings refused", { ok: false, reason: "settings-invalid" }, ["The Zaki settings could not be read, so your tools are not shown."]],
    ["no list kept", find({ found: { status: "none", message: null, foundAt: null, servers: [] } }), ["Press Find my connectors to list the connectors your Claude account offers."]],
    ["an unreadable list", find({ found: { status: "unreadable", message: FOUND_UNREADABLE, foundAt: null, servers: [] } }), [FOUND_UNREADABLE]],
    ["a kept list", find(), ["Zaki last found your connectors 1 h ago."]],
    [
      "a failed find",
      find({ last: { runId: "20261206T113000Z-abcdef12", status: "failed", reason: "The session ended." } }),
      ["Zaki last found your connectors 1 h ago.", "The last find failed: The session ended."],
    ],
    [
      "a timed-out find",
      find({ last: { runId: "20261206T113000Z-abcdef12", status: "timed_out", reason: "It ran past 5 minutes." } }),
      ["Zaki last found your connectors 1 h ago.", "The last find took too long: It ran past 5 minutes."],
    ],
  ] as Array<[string, FindStatus | null, string[]]>)("findLines for %s", (_label, status, expected) => {
    expect(findLines(status, NOW, OFFSET)).toEqual(expected);
  });
});

describe("call results", () => {
  it("findStartLine is the refusal's sentence when refused and nothing when started", () => {
    expect([findStartLine({ ok: false, message: "No." }), findStartLine({ ok: true, runId: "20261206T113000Z-abcdef12", started: false })]).toEqual(["No.", null]);
  });

  it("switchResultLine shows the server's sentence as sent when refused", () => {
    expect([
      switchResultLine({ ok: false, reason: "source-id-collision", message: CONNECTOR_REFUSALS["source-id-collision"] }),
      switchResultLine({ ok: false, reason: "settings-invalid" }),
      switchResultLine({ ok: true, switchedOn: [DOCS] }),
    ]).toEqual([CONNECTOR_REFUSALS["source-id-collision"], "The Zaki settings could not be read, so your tools are not shown.", null]);
  });

  it("ruleResultLine shows the server's sentence as sent when refused", () => {
    expect([
      ruleResultLine({ ok: false, reason: "not-switched-on", message: CONNECTOR_REFUSALS["not-switched-on"] }),
      ruleResultLine({ ok: true, ruling: ruling(DOCS_READ, "allow"), askRemoved: false }),
    ]).toEqual([CONNECTOR_REFUSALS["not-switched-on"], null]);
  });
});
