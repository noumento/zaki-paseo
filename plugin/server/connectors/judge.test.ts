// BT-5b/T-0122: the connector tool rule both background jobs apply (SRC-7, SRC-8, SRC-10, ONB-11). The view's
// rulings DISAGREE across two switched-on connectors: one short name is allowed on A and has no ruling on B,
// and B has an allowed tool A does not. A third connector has an allow ruling but is switched off. These are
// unit arms of the rule; the runners' tests prove the session loop and the store are wired to it.
import { describe, expect, it } from "vitest";
import { fakePermissionRequest } from "../testing/fake-paseo";
import type { ConnectorsView } from "./store";
import {
  askDescriptionOf,
  classifyConnectorTool,
  SOFT_LIMIT_REASON,
  TOOL_NOT_ALLOWED_MESSAGE,
  TOOL_SOFT_REASON,
  WAITING_FOR_ANSWER_REASON,
} from "./judge";

const A = "claude_ai_Notion";
const B = "claude_ai_Beta";
const OFF = "claude_ai_Gamma";
const AT = "2026-12-06T12:00:00.000Z";
const full = (server: string, tool: string) => `mcp__${server}__${tool}`;

const SHARED = "notion-search";
const A_SHARED = full(A, SHARED);
const B_SHARED = full(B, SHARED);
const B_ONLY = full(B, "list-things");
const A_NEVER = full(A, "read-items");
const A_CHANGING = full(A, "send-email");
const OFF_ALLOWED = full(OFF, SHARED);

const VIEW: ConnectorsView = {
  status: "valid",
  switchedOn: [A, B],
  rulings: [
    { tool: A_SHARED, answer: "allow", at: AT },
    { tool: B_ONLY, answer: "allow", at: AT },
    { tool: A_NEVER, answer: "never", at: AT },
    { tool: OFF_ALLOWED, answer: "allow", at: AT },
  ],
};
const UNREADABLE: ConnectorsView = { status: "unreadable", switchedOn: [], rulings: [] };

const gather = (name: string, view: ConnectorsView = VIEW) => classifyConnectorTool(fakePermissionRequest(name), view, A);
const onboarding = (name: string, view: ConnectorsView = VIEW) => classifyConnectorTool(fakePermissionRequest(name), view, null);

describe("classifyConnectorTool approves only a tool he allowed (SRC-7)", () => {
  it("classifyConnectorTool approves the gather's own connector's tool when its ruling is allow", () => {
    expect(gather(A_SHARED)).toEqual({ kind: "approve" });
  });

  it("classifyConnectorTool approves an allowed tool of every switched-on connector when the job is onboarding", () => {
    expect([onboarding(A_SHARED), onboarding(B_ONLY)]).toEqual([{ kind: "approve" }, { kind: "approve" }]);
  });
});

describe("classifyConnectorTool makes a tool with no ruling an ask (SRC-8)", () => {
  it("classifyConnectorTool asks about an allowed tool's name with only the tool part's letter case changed, because a ruling covers exactly one name", () => {
    const recased = full(A, "Notion-Search");
    expect([gather(recased), onboarding(recased)]).toEqual([
      { kind: "ask", tool: recased, description: null },
      { kind: "ask", tool: recased, description: null },
    ]);
  });

  it("classifyConnectorTool asks about the same short name on another connector when that connector has no ruling for it", () => {
    expect(onboarding(B_SHARED)).toEqual({ kind: "ask", tool: B_SHARED, description: null });
  });

  it("classifyConnectorTool asks about the gather's own connector's tool when it has no ruling", () => {
    const tool = full(A, "list-items");
    expect(gather(tool)).toEqual({ kind: "ask", tool, description: null });
  });
});

describe("classifyConnectorTool refuses a decided tool softly (SRC-10)", () => {
  it("classifyConnectorTool refuses softly a tool ruled never when the gather asks for it", () => {
    expect(gather(A_NEVER)).toEqual({ kind: "soft" });
  });

  it("classifyConnectorTool refuses softly a tool ruled never when onboarding asks for it", () => {
    expect(onboarding(A_NEVER)).toEqual({ kind: "soft" });
  });

  it("classifyConnectorTool refuses softly a changing tool with no ruling, so it never becomes an ask", () => {
    expect(gather(A_CHANGING)).toEqual({ kind: "soft" });
  });

  it("classifyConnectorTool refuses softly a changing tool with no ruling when onboarding asks for it", () => {
    expect(onboarding(A_CHANGING)).toEqual({ kind: "soft" });
  });

  it("classifyConnectorTool refuses softly another switched-on connector's allowed tool when the job is a gather", () => {
    expect(gather(B_ONLY)).toEqual({ kind: "soft" });
  });

  it("classifyConnectorTool refuses softly another connector's unruled tool in a gather, so a gather never asks about it", () => {
    expect(gather(B_SHARED)).toEqual({ kind: "soft" });
  });
});

describe("classifyConnectorTool refuses everything else hard (SRC-7, SRC-10)", () => {
  it("classifyConnectorTool refuses hard a switched-off connector's tool even when its ruling is allow", () => {
    expect([gather(OFF_ALLOWED), onboarding(OFF_ALLOWED)]).toEqual([{ kind: "hard" }, { kind: "hard" }]);
  });

  it("classifyConnectorTool refuses hard the same short name on a server without the connector prefix", () => {
    expect([gather(full("paseo", SHARED)), onboarding(full("Notion", SHARED))]).toEqual([{ kind: "hard" }, { kind: "hard" }]);
  });

  it("classifyConnectorTool refuses hard an allowed tool when the request comes from another provider", () => {
    const request = { ...fakePermissionRequest(A_SHARED), provider: "codex" as const };
    expect(classifyConnectorTool(request, VIEW, A)).toEqual({ kind: "hard" });
  });

  for (const kind of ["plan", "question", "mode", "other"] as const) {
    it(`classifyConnectorTool refuses hard a ${kind} request that carries an allowed tool's name`, () => {
      expect(classifyConnectorTool(fakePermissionRequest(A_SHARED, { kind }), VIEW, A)).toEqual({ kind: "hard" });
    });
  }

  const MALFORMED: [string, string][] = [
    ["no tool part", `mcp__${A}`],
    ["an empty tool part", `mcp__${A}__`],
    ["a dot in the tool part", full(A, "notion.search")],
    ["a space in the tool part", full(A, "notion search")],
    ["the whole of an allowed name in capitals", A_SHARED.toUpperCase()],
    ["a switched-on connector's name with only its letter case changed", full("claude_ai_notion", SHARED)],
    ["a name that splits two ways at a double underscore", `mcp__${A}__x__notion-search`],
    ["the bare short name", SHARED],
    ["a prefix added before an allowed name", "x" + A_SHARED],
    ["a non-connector tool", "Bash"],
  ];
  for (const [label, name] of MALFORMED) {
    it(`classifyConnectorTool refuses hard ${label}`, () => {
      expect([gather(name), onboarding(name)]).toEqual([{ kind: "hard" }, { kind: "hard" }]);
    });
  }

  it("classifyConnectorTool refuses hard an allowed tool when the store cannot be read", () => {
    expect([gather(A_SHARED, UNREADABLE), onboarding(A_SHARED, UNREADABLE)]).toEqual([{ kind: "hard" }, { kind: "hard" }]);
  });

  it("classifyConnectorTool refuses hard an unruled tool when the store cannot be read, so no ask is made", () => {
    expect(onboarding(B_SHARED, UNREADABLE)).toEqual({ kind: "hard" });
  });
});

describe("askDescriptionOf keeps the request's title and description as plain text (SRC-8)", () => {
  const withText = (fields: { title?: string; description?: string }) => ({ ...fakePermissionRequest(B_SHARED), ...fields });

  it("askDescriptionOf is null when the request carries neither, as measured for connector tools", () => {
    expect(askDescriptionOf(fakePermissionRequest(B_SHARED))).toBeNull();
  });

  it("askDescriptionOf joins the title and description when the request carries both", () => {
    expect(askDescriptionOf(withText({ title: "Search", description: "Finds pages" }))).toBe("Search: Finds pages");
  });

  it("askDescriptionOf keeps the description alone when there is no title", () => {
    expect(askDescriptionOf(withText({ description: "Finds pages" }))).toBe("Finds pages");
  });

  it("askDescriptionOf keeps the title alone when there is no description", () => {
    expect(askDescriptionOf(withText({ title: "Search" }))).toBe("Search");
  });

  it("askDescriptionOf removes control characters and cuts the text at 300 characters", () => {
    const description = askDescriptionOf(withText({ title: "Se\u0000arch\u202e", description: "x\n".repeat(400) }));
    expect(description).toBe("Search: " + "x".repeat(292));
  });
});

describe("the fixed texts of the connector tool rule", () => {
  it("the soft refusal message, the waiting reason, the soft log reason and the limit reason are fixed text", () => {
    expect([TOOL_NOT_ALLOWED_MESSAGE, WAITING_FOR_ANSWER_REASON, TOOL_SOFT_REASON, SOFT_LIMIT_REASON]).toEqual([
      "Zaki does not allow this tool for this job. Carry on with the tools you have.",
      "Waiting for your answer on the Zaki screen",
      "the session asked for a tool Zaki does not allow for this job, and only that request was refused",
      "The session kept reaching for tools Zaki does not allow for this job, so the run was stopped.",
    ]);
  });
});
