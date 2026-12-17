// BT-1/T-0039: the fake's agents.create refuses what Paseo 0.18.2 refuses. Paseo's agent manager
// (validateToolPolicyServers) throws for each pre-approved tool whose server is not among the same
// request's mcpServers; the fake accepted that shape, so the gather tests passed while every gather
// failed in the real app. The messages below are copied from Paseo's code, not from the fake.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import {
  createFakeAgentDirectory,
  createFakeAgents,
  fakeDirectoryEntry,
  createFakeWorkspaces,
  fakeProviderModel,
  createFakeServer,
  createFakeTimeline,
  fakeCanceledToolCall,
  fakeCreateRequest,
  fakeTurnAfterPayload,
  fakeHookContext,
  fakeOpenRequest,
  fakePermissionRequest,
  runCreateHooks,
  runOpenHooks,
  waitResult,
  type FakeCreateOptions,
} from "./fake-paseo";

const NOTION_SERVER = { type: "http" as const, url: "https://mcp.example.invalid/notion" };

// The request T-0005 built and Paseo refused in the Human's walk (2026-12-02 10:19 UTC).
const REFUSED_REQUEST: FakeCreateOptions = {
  cwd: "/fake/Zaki",
  background: true,
  config: {
    provider: "claude/claude-haiku-5-5",
    toolPolicy: {
      preapproved: [
        { kind: "mcp", server: "claude_ai_Notion", tool: "notion-search" },
        { kind: "mcp", server: "claude_ai_Notion", tool: "notion-fetch" },
      ],
    },
  },
};

describe("createFakeAgents create refuses a pre-approval Paseo refuses (T-0039)", () => {
  it("fake create rejects with Paseo's message and starts no session when a pre-approval's server is not in the request", async () => {
    const agents = createFakeAgents();
    agents.script({ wait: "pending" });
    await expect(agents.paseo.agents.create(REFUSED_REQUEST)).rejects.toThrow(
      "toolPolicy preapproval 'claude_ai_Notion.notion-search' requires MCP server 'claude_ai_Notion' in the same agent request",
    );
    expect(agents.calls.map((call) => call.op)).toEqual(["create"]);
  });

  it("fake create rejects naming the second grant when only the first grant's server is in the request", async () => {
    const agents = createFakeAgents();
    agents.script({ wait: "pending" });
    const request: FakeCreateOptions = {
      cwd: "/fake/Zaki",
      config: {
        provider: "claude/claude-haiku-5-5",
        mcpServers: { notion: NOTION_SERVER },
        toolPolicy: {
          preapproved: [
            { kind: "mcp", server: "notion", tool: "notion-search" },
            { kind: "mcp", server: "other", tool: "send" },
          ],
        },
      },
    };
    await expect(agents.paseo.agents.create(request)).rejects.toThrow(
      "toolPolicy preapproval 'other.send' requires MCP server 'other' in the same agent request",
    );
  });

  it("fake create starts a session when every pre-approval's server is in the request's mcpServers", async () => {
    const agents = createFakeAgents();
    agents.script({ wait: "pending" });
    const request: FakeCreateOptions = {
      cwd: "/fake/Zaki",
      config: {
        provider: "claude/claude-haiku-5-5",
        mcpServers: { notion: NOTION_SERVER },
        toolPolicy: { preapproved: [{ kind: "mcp", server: "notion", tool: "notion-search" }] },
      },
    };
    expect((await agents.paseo.agents.create(request)).id).toBe("agent-1");
  });

  it("fake create starts a session when the request carries no pre-approval", async () => {
    const agents = createFakeAgents();
    agents.script({ wait: "pending" });
    const { toolPolicy: _dropped, ...config } = REFUSED_REQUEST.config;
    expect((await agents.paseo.agents.create({ ...REFUSED_REQUEST, config })).id).toBe("agent-1");
  });
});

// BT-3/T-0091 walk fix: Paseo's client splits config.provider into provider and model before anything
// reaches the daemon (@getpaseo/client dist/index.js parseProviderModel), and throws for any value that
// is not "provider/model". The walk's Start failed there; the fake accepted the bare "claude".
describe("createFakeAgents create refuses a provider that is not provider/model (T-0091)", () => {
  it.each([["claude"], ["/claude-sonnet-5-5"], ["claude/"], [""]])("fake create rejects provider %j with Paseo's message and starts no session", async (provider) => {
    const agents = createFakeAgents();
    agents.script({ wait: "pending" });
    await expect(agents.paseo.agents.create({ cwd: "/fake/Zaki", config: { provider } })).rejects.toThrow('Expected config.provider in "provider/model" format');
    expect(agents.calls.map((call) => call.op)).toEqual(["create"]);
  });

  it("fake create refuses a bare provider before Paseo's daemon-side pre-approval check", async () => {
    const agents = createFakeAgents();
    agents.script({ wait: "pending" });
    await expect(agents.paseo.agents.create({ ...REFUSED_REQUEST, config: { ...REFUSED_REQUEST.config, provider: "claude" } })).rejects.toThrow(
      'Expected config.provider in "provider/model" format',
    );
  });

  it("fake create starts a session for a provider/model value", async () => {
    const agents = createFakeAgents();
    agents.script({ wait: "pending" });
    expect((await agents.paseo.agents.create({ cwd: "/fake/Zaki", config: { provider: "claude/claude-sonnet-5-5" } })).id).toBe("agent-1");
  });

  it("fakeProviderModel splits a selection as Paseo's client does", () => {
    expect(fakeProviderModel("claude/claude-sonnet-5-5")).toEqual({ provider: "claude", model: "claude-sonnet-5-5" });
  });
});

// BT-1/T-0040: the fake models a pending permission and its answer in Paseo 0.18.2's shapes. A
// "permission" wait carries the pending requests in final.pendingPermissions (daemon
// agent-projections.js), and the plugin's handle answers with respondToPermission({ requestId,
// response }) (client index.d.ts PaseoAgentHandle), which only sends a message and never rejects on a
// daemon-side refusal (client index.js -> daemon-client-core.js sendSessionMessage).
describe("createFakeAgents permissions and repeated waits (T-0040)", () => {
  it("fake waitForFinish returns the scripted results in order when the script holds a list", async () => {
    const agents = createFakeAgents();
    const ask = fakePermissionRequest("mcp__claude_ai_Notion__notion-search", { id: "permission-1" });
    const first = waitResult("agent-1", "permission", { pendingPermissions: [ask] });
    const second = waitResult("agent-1", "idle");
    agents.script({ wait: [first, second] });
    const handle = await agents.paseo.agents.create({ cwd: "/fake", config: { provider: "claude/claude-haiku-5-5" } });
    expect(await handle.waitForFinish(10)).toBe(first);
    expect(await handle.waitForFinish(10)).toBe(second);
  });

  it("fake waitForFinish rejects loudly when it is called more times than the list scripts", async () => {
    const agents = createFakeAgents();
    agents.script({ wait: [waitResult("agent-1", "idle")] });
    const handle = await agents.paseo.agents.create({ cwd: "/fake", config: { provider: "claude/claude-haiku-5-5" } });
    await handle.waitForFinish(10);
    await expect(handle.waitForFinish(10)).rejects.toThrow("waitForFinish called more times than scripted");
  });

  it("fake respondToPermission records the request id and the response object it was given", async () => {
    const agents = createFakeAgents();
    agents.script({ wait: "pending" });
    const handle = await agents.paseo.agents.create({ cwd: "/fake", config: { provider: "claude/claude-haiku-5-5" } });
    const response = { behavior: "allow" as const };
    await handle.respondToPermission({ requestId: "permission-7", response });
    const call = agents.calls.at(-1);
    expect(call?.op === "respondToPermission" && call.requestId).toBe("permission-7");
    expect(call?.op === "respondToPermission" && call.response).toBe(response);
  });

  it("fake snapshot carries the pending requests and the snapshot id a wait result is given", () => {
    const ask = fakePermissionRequest("Bash", { id: "permission-2", kind: "tool" });
    const result = waitResult("agent-1", "permission", { pendingPermissions: [ask], snapshotId: "agent-9" });
    expect(result.final?.pendingPermissions).toEqual([ask]);
    expect(result.final?.id).toBe("agent-9");
    expect(ask).toEqual({ id: "permission-2", provider: "claude", name: "Bash", kind: "tool" });
  });
});

// BT-1/T-0042: a Write request carries its input, and a script can act when the session starts and
// when an answer arrives (an approved Write writes its file only after its approval).
describe("createFakeAgents inputs and session hooks (T-0042)", () => {
  it("fakePermissionRequest carries the input it is given by identity and none when it is given none", () => {
    const input = { file_path: "/z/a.md", content: "x" };
    expect([fakePermissionRequest("Write", { input }).input, "input" in fakePermissionRequest("Write")]).toEqual([input, false]);
    expect(fakePermissionRequest("Write", { input }).input).toBe(input);
  });

  it("fake create runs onCreate before the handle returns", async () => {
    const agents = createFakeAgents();
    const seen: string[] = [];
    agents.script({ wait: "pending", onCreate: async () => void seen.push("created") });
    const handle = await agents.paseo.agents.create({ cwd: "/fake", config: { provider: "claude/claude-haiku-5-5" } });
    expect([seen, handle.id]).toEqual([["created"], "agent-1"]);
  });

  it("fake respondToPermission runs onAnswer with the request id and the response after recording it", async () => {
    const agents = createFakeAgents();
    const seen: unknown[] = [];
    agents.script({ wait: "pending", onAnswer: async (requestId, response) => void seen.push([requestId, response, agents.count("respondToPermission")]) });
    const handle = await agents.paseo.agents.create({ cwd: "/fake", config: { provider: "claude/claude-haiku-5-5" } });
    const response = { behavior: "allow" as const };
    await handle.respondToPermission({ requestId: "permission-3", response });
    expect(seen).toEqual([["permission-3", response, 1]]);
  });
});

// BT-2/T-0049: setStoredDocument reads a stored settings file the way Paseo 0.18.2 does (the
// settings store's read in @getpaseo/server, plugins/settings/index.js): one arm per branch.
describe("createFakeServer setStoredDocument (T-0049)", () => {
  const schema = z.strictObject({ n: z.int().default(0), extra: z.string().default("x") });
  const migrations: [unknown, number][] = [];
  const migrating = defineSettings({
    id: "migrating",
    scope: "host",
    version: 2,
    schema,
    migrate: (values, fromVersion) => {
      migrations.push([values, fromVersion]);
      if ((values as { boom?: boolean }).boom) throw new Error("cannot migrate this document");
      return { ...(values as object), extra: "migrated" };
    },
  });
  const plain = defineSettings({ id: "plain", scope: "host", version: 2, schema });

  function register() {
    migrations.length = 0;
    const server = createFakeServer();
    return { server, migrating: server.registerSettings(migrating), plain: server.registerSettings(plain) };
  }

  it("setStoredDocument reports the document ready unmigrated when its version is the definition's", async () => {
    const r = register();
    await r.server.setStoredDocument("migrating", { version: 2, values: { n: 5 } });
    expect([await r.migrating.read(), migrations]).toEqual([{ status: "ready", revision: "2", values: { n: 5, extra: "x" } }, []]);
  });

  it("setStoredDocument migrates then parses when the stored version is older and the definition migrates", async () => {
    const r = register();
    await r.server.setStoredDocument("migrating", { version: 1, values: { n: 5 } });
    expect([await r.migrating.read(), migrations]).toEqual([{ status: "ready", revision: "2", values: { n: 5, extra: "migrated" } }, [[{ n: 5 }, 1]]]);
  });

  it("setStoredDocument reports invalid with Paseo's message when the stored version is older and the definition has no migrate", async () => {
    const r = register();
    await r.server.setStoredDocument("plain", { version: 1, values: { n: 5 } });
    expect(await r.plain.read()).toEqual({ status: "invalid", revision: "2", error: "Settings version 1 requires a migration" });
  });

  it("setStoredDocument reports invalid with Paseo's message when the stored version is newer", async () => {
    const r = register();
    await r.server.setStoredDocument("migrating", { version: 3, values: { n: 5 } });
    expect([await r.migrating.read(), migrations]).toEqual([{ status: "invalid", revision: "2", error: "Settings were saved by a newer plugin version" }, []]);
  });

  it("setStoredDocument reports invalid with the migrate's message when the migrate throws", async () => {
    const r = register();
    await r.server.setStoredDocument("migrating", { version: 1, values: { boom: true } });
    expect(await r.migrating.read()).toEqual({ status: "invalid", revision: "2", error: "cannot migrate this document" });
  });

  it("setStoredDocument reports invalid when the migrated values fail the schema", async () => {
    const r = register();
    await r.server.setStoredDocument("migrating", { version: 1, values: { n: "five" } });
    expect((await r.migrating.read()).status).toBe("invalid");
  });

  it("setStoredDocument reports invalid when the stored file is not a version and values envelope", async () => {
    const r = register();
    await r.server.setStoredDocument("migrating", { values: { n: 5 } });
    expect([(await r.migrating.read()).status, migrations]).toEqual(["invalid", []]);
  });
});

// BT-2/T-0059: the fake's agent.open.before loop does what Paseo 0.18.2's does (plugins/lifecycle
// index.js openSession and validateBeforeResult); the messages are copied from Paseo's code.
describe("createFakeServer addHook and runOpenHooks (T-0059)", () => {
  it("addHook records hooks in registration order and its returned function removes only that hook", () => {
    const server = createFakeServer();
    const first = async () => undefined;
    const second = async () => undefined;
    const removeFirst = server.addHook("agent.open.before", first);
    server.addHook("agent.turn.after", second);
    removeFirst();
    expect(server.hooks.map((hook) => [hook.name, hook.handler])).toEqual([["agent.turn.after", second]]);
  });

  it("runOpenHooks returns the request unchanged when the hook returns nothing", async () => {
    const server = createFakeServer();
    server.addHook("agent.open.before", async () => undefined);
    expect(await runOpenHooks(server, fakeOpenRequest())).toEqual(fakeOpenRequest());
  });

  it("runOpenHooks keeps an earlier hook's appended text when a later hook returns its own object without it", async () => {
    const server = createFakeServer();
    server.addHook("agent.open.before", async ({ request }) => ({ ...request, appendSystemPrompt: ["first"] }));
    server.addHook("agent.open.before", async ({ request }) => {
      const { appendSystemPrompt: _dropped, ...rest } = request;
      return rest;
    });
    expect((await runOpenHooks(server, fakeOpenRequest())).appendSystemPrompt).toEqual(["first"]);
  });

  it("runOpenHooks throws Paseo's message when a hook changes the session's folder", async () => {
    const server = createFakeServer();
    server.addHook("agent.open.before", async ({ request }) => ({ ...request, cwd: "/other" }));
    await expect(runOpenHooks(server, fakeOpenRequest())).rejects.toThrow(
      "agent.open.before hooks can only change env, tools, mcpServers, appendSystemPrompt, and wrap",
    );
  });

  it("runOpenHooks refuses a result carrying a key Paseo's strict schema does not know", async () => {
    const server = createFakeServer();
    server.addHook("agent.open.before", async ({ request }) => ({ ...request, brain: "x" }) as typeof request);
    await expect(runOpenHooks(server, fakeOpenRequest())).rejects.toMatchObject({ name: "ZodError" });
  });

  it("runOpenHooks drops appended text from a history open as Paseo does", async () => {
    const server = createFakeServer();
    server.addHook("agent.open.before", async ({ request }) => ({ ...request, appendSystemPrompt: ["x"] }));
    expect("appendSystemPrompt" in (await runOpenHooks(server, fakeOpenRequest({ purpose: "history" })))).toBe(false);
  });

  it("fakeOpenRequest carries no appendSystemPrompt key, as Paseo's first hook receives it", () => {
    expect(Object.keys(fakeOpenRequest()).sort()).toEqual(
      ["agentId", "background", "cwd", "env", "labels", "mcpServers", "metadata", "provider", "purpose", "reason", "title", "tools", "workspaceId"],
    );
  });

  it("fakeHookContext's paseo throws on any use", () => {
    expect(() => fakeHookContext().paseo.agents).toThrow("the hook context's paseo is not supported");
  });
});

// BT-2/T-0075: Paseo 0.18.2's openSession hands each of a plugin's open hooks the tools its earlier
// hooks returned, keeps only their metadata in the request, and refuses a tool that is not an object
// with an execute function, a name outside /^[a-z][a-z0-9_]*$/ or over 64 characters, and a duplicate name.
describe("runOpenHooks and agent tools (T-0075)", () => {
  const tool = (name: string) => ({ name, description: "d", input: z.strictObject({}), execute: () => ({ text: "t" }) });

  it("runOpenHooks returns the tools the hooks attached, for an interactive open", async () => {
    const server = createFakeServer();
    const one = tool("one_tool");
    server.addHook("agent.open.before", async ({ request }) => ({ ...request, tools: [...request.tools, one] }));
    expect((await runOpenHooks(server, fakeOpenRequest())).tools).toEqual([one]);
  });

  it("runOpenHooks hands a later hook the tools an earlier hook returned", async () => {
    const server = createFakeServer();
    const one = tool("one_tool");
    const seen: string[][] = [];
    server.addHook("agent.open.before", async ({ request }) => ({ ...request, tools: [one] }));
    server.addHook("agent.open.before", async ({ request }) => (seen.push(request.tools.map((t) => t.name)), undefined));
    await runOpenHooks(server, fakeOpenRequest());
    expect(seen).toEqual([["one_tool"]]);
  });

  it("runOpenHooks drops the tools from a history open as Paseo does", async () => {
    const server = createFakeServer();
    server.addHook("agent.open.before", async ({ request }) => ({ ...request, tools: [tool("one_tool")] }));
    expect((await runOpenHooks(server, fakeOpenRequest({ purpose: "history" }))).tools).toEqual([]);
  });

  it.each<[string, unknown]>([
    ["a name with an upper-case letter", tool("Bad_name")],
    ["a name with a dash", tool("bad-name")],
    ["a name over 64 characters", tool("a".repeat(65))],
    ["a tool with no execute function", { name: "no_execute", description: "d", input: z.strictObject({}) }],
    ["a tool whose execute is not a function", { name: "bad_execute", description: "d", input: z.strictObject({}), execute: "run" }],
    ["a tool whose input cannot be written as JSON Schema", { name: "bad_input", description: "d", input: z.strictObject({ x: z.custom<string>(() => true) }), execute: () => ({ text: "t" }) }],
  ])("runOpenHooks throws, as Paseo does, for %s", async (_label, bad) => {
    const server = createFakeServer();
    server.addHook("agent.open.before", async ({ request }) => ({ ...request, tools: [bad] }) as typeof request);
    await expect(runOpenHooks(server, fakeOpenRequest())).rejects.toThrow();
  });

  it("the control: a 64-character lower-case name is accepted", async () => {
    const server = createFakeServer();
    server.addHook("agent.open.before", async ({ request }) => ({ ...request, tools: [tool("a".repeat(64))] }));
    expect((await runOpenHooks(server, fakeOpenRequest())).tools.map((t) => t.name)).toEqual(["a".repeat(64)]);
  });

  it("runOpenHooks throws Paseo's message for two tools of one name", async () => {
    const server = createFakeServer();
    server.addHook("agent.open.before", async ({ request }) => ({ ...request, tools: [tool("same_name"), tool("same_name")] }));
    await expect(runOpenHooks(server, fakeOpenRequest())).rejects.toThrow("Duplicate agent tool: same_name");
  });
});

// BT-2/T-0077: the fake's agent.create.before loop does what Paseo 0.18.2's does (agent/agent-manager.js
// createAgentSession, agent/option-controls.js, plugins/lifecycle/index.js validateBeforeResult); the
// messages are copied from Paseo's code.
describe("runCreateHooks mirrors Paseo's create-hook checks (T-0077)", () => {
  const OPTIONS = { allowedTools: ["Bash(ls)"], settings: { permissions: { deny: ["Edit"] } } };

  it("runCreateHooks returns the create unchanged, with no featureValues copy left, when the hook returns nothing", async () => {
    const server = createFakeServer();
    server.addHook("agent.create.before", async () => undefined);
    const config = { provider: "claude", cwd: "/x", providerOptions: OPTIONS };
    expect(await runCreateHooks(server, fakeCreateRequest({ config }))).toEqual(fakeCreateRequest({ config }));
  });

  it("runCreateHooks hands the hook a featureValues copy of non-empty options, as Paseo does", async () => {
    const server = createFakeServer();
    const seen: unknown[] = [];
    server.addHook("agent.create.before", async ({ request }) => void seen.push(request.config.featureValues));
    await runCreateHooks(server, fakeCreateRequest({ config: { provider: "claude", cwd: "/x", providerOptions: OPTIONS } }));
    await runCreateHooks(server, fakeCreateRequest());
    expect(seen).toEqual([OPTIONS, undefined]);
  });

  it("runCreateHooks drops every option when a hook removes the featureValues copy, as Paseo's fold does", async () => {
    const server = createFakeServer();
    server.addHook("agent.create.before", async ({ request }) => {
      const { featureValues: _dropped, ...config } = request.config;
      return { ...request, config };
    });
    const result = await runCreateHooks(server, fakeCreateRequest({ config: { provider: "claude", cwd: "/x", providerOptions: OPTIONS } }));
    expect(result.config.providerOptions).toEqual({});
  });

  it("runCreateHooks keeps options a hook changes while it leaves the featureValues copy alone", async () => {
    const server = createFakeServer();
    server.addHook("agent.create.before", async ({ request }) => ({ ...request, config: { ...request.config, providerOptions: { model: "x" } } }));
    const result = await runCreateHooks(server, fakeCreateRequest({ config: { provider: "claude", cwd: "/x", providerOptions: OPTIONS } }));
    expect(result.config).toEqual({ provider: "claude", cwd: "/x", providerOptions: { model: "x" } });
  });

  it("runCreateHooks throws Paseo's message when a hook changes the session's folder", async () => {
    const server = createFakeServer();
    server.addHook("agent.create.before", async ({ request }) => ({ ...request, config: { ...request.config, cwd: "/elsewhere" } }));
    await expect(runCreateHooks(server, fakeCreateRequest())).rejects.toThrow("agent.create.before hooks cannot change the workspace directory");
  });

  it("runCreateHooks throws Paseo's message when a hook changes the workspace", async () => {
    const server = createFakeServer();
    server.addHook("agent.create.before", async ({ request }) => ({ ...request, workspaceId: "other" }));
    await expect(runCreateHooks(server, fakeCreateRequest())).rejects.toThrow("agent.create.before hooks cannot change the workspace");
  });

  it("runCreateHooks refuses a result carrying a key Paseo's strict schema does not know", async () => {
    const server = createFakeServer();
    server.addHook("agent.create.before", async ({ request }) => ({ ...request, extra: 1 }) as typeof request);
    await expect(runCreateHooks(server, fakeCreateRequest())).rejects.toMatchObject({ name: "ZodError" });
  });

  it("runCreateHooks keeps the metadata when a hook's result leaves it out", async () => {
    const server = createFakeServer();
    server.addHook("agent.create.before", async ({ request }) => {
      const { metadata: _left, ...rest } = request;
      return rest;
    });
    expect((await runCreateHooks(server, fakeCreateRequest({ metadata: { a: 1 } }))).metadata).toEqual({ a: 1 });
  });

  it.each([
    ["an allow list that is not a list", { settings: { permissions: { allow: "Read" } } }],
    ["a permissions key the claude provider does not know", { settings: { permissions: { allowAll: ["Read"] } } }],
  ])("runCreateHooks refuses claude options holding %s", async (_name, providerOptions) => {
    const server = createFakeServer();
    server.addHook("agent.create.before", async ({ request }) => ({ ...request, config: { ...request.config, providerOptions } }));
    await expect(runCreateHooks(server, fakeCreateRequest())).rejects.toMatchObject({ name: "ZodError" });
  });
});

// BT-4/T-0099 (R6): the workspaces fake refuses what Paseo refuses. Each answer below was measured in the
// real app by T-0096 (Q1, Q2) or read in @getpaseo/client 0.18.2 dist/index.js.
describe("createFakeWorkspaces applies Paseo's own workspace checks (T-0099)", () => {
  function withFolder(run: (folder: string) => Promise<void>) {
    return async () => {
      const folder = mkdtempSync(path.join(os.tmpdir(), "zaki-t0099-fake-"));
      try {
        await run(folder);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    };
  }
  const SESSION = { title: "Task: x", background: false, config: { provider: "claude/claude-sonnet-5-5", modeId: "default" } };

  it("create on a folder that does not exist rejects with Paseo's sentence and makes no workspace", async () => {
    const ws = createFakeWorkspaces();
    const missing = path.join(os.tmpdir(), "zaki-t0099-no-such-folder", "alpha");
    await expect(ws.paseo.workspaces.create({ source: { kind: "directory", path: missing }, title: "Alpha" })).rejects.toThrow(`Directory not found: ${missing}`);
    expect(ws.get("wks_0000000000000001")).toBeUndefined();
  });

  it(
    "create twice for one folder makes two workspaces (Paseo does not de-duplicate)",
    withFolder(async (folder) => {
      const ws = createFakeWorkspaces();
      const first = await ws.paseo.workspaces.create({ source: { kind: "directory", path: folder }, title: "A" });
      const second = await ws.paseo.workspaces.create({ source: { kind: "directory", path: folder }, title: "A" });
      expect([first.id === second.id, first.directory, second.directory]).toEqual([false, folder, folder]);
    }),
  );

  it("refresh answers null for an archived workspace and for an id Paseo never had alike", async () => {
    const ws = createFakeWorkspaces();
    const archived = ws.add("/fake/projects/alpha", "Alpha", { archived: true });
    const live = ws.add("/fake/projects/beta", "Beta");
    expect([await ws.paseo.workspaces.ref(archived).refresh(), await ws.paseo.workspaces.ref("wks_0000000000000000").refresh(), (await ws.paseo.workspaces.ref(live).refresh())?.workspaceDirectory]).toEqual([
      null,
      null,
      "/fake/projects/beta",
    ]);
  });

  it("setTitle resolves on an archived workspace too", async () => {
    const ws = createFakeWorkspaces();
    const archived = ws.add("/fake/projects/alpha", "Alpha", { archived: true });
    expect(await ws.paseo.workspaces.ref(archived).setTitle("Renamed while archived")).toEqual({ title: "Renamed while archived" });
  });

  it("archive of an id Paseo never had resolves with Paseo's error, never throws", async () => {
    const ws = createFakeWorkspaces();
    const result = await ws.paseo.workspaces.ref("wks_0000000000000000").archive();
    expect([result.archivedAt, result.error]).toEqual([null, "Workspace not found: wks_0000000000000000"]);
  });

  it("a session created on a workspace Paseo does not have throws Paseo's sentence", async () => {
    const ws = createFakeWorkspaces();
    await expect(ws.paseo.workspaces.ref("wks_0000000000000000").agents.create(SESSION)).rejects.toThrow("Workspace wks_0000000000000000 has no available directory");
    expect(ws.agents.count("create")).toBe(0);
  });

  it("a session created on a workspace takes the workspace's folder as its cwd", async () => {
    const ws = createFakeWorkspaces();
    const id = ws.add("/fake/projects/alpha", "Alpha");
    ws.agents.script({});
    await ws.paseo.workspaces.ref(id).agents.create(SESSION);
    expect(ws.agents.calls).toEqual([{ op: "create", options: { ...SESSION, cwd: "/fake/projects/alpha" } }]);
  });

  it("a session created on a workspace with a bare provider is refused before the daemon (T-0091)", async () => {
    const ws = createFakeWorkspaces();
    const id = ws.add("/fake/projects/alpha", "Alpha");
    ws.agents.script({});
    await expect(ws.paseo.workspaces.ref(id).agents.create({ ...SESSION, config: { provider: "claude" } })).rejects.toThrow('Expected config.provider in "provider/model" format');
  });
});

describe("createFakeAgentDirectory pages as Paseo's list does (T-0130)", () => {
  const entries = ["a", "b", "c"].map((id) => fakeDirectoryEntry({ id }));
  it("answers pages of page.limit from page.cursor, with the next cursor while more remain", async () => {
    const directory = createFakeAgentDirectory(entries);
    const first = await directory.paseo.agents.list({ page: { limit: 2 } });
    const second = await directory.paseo.agents.list({ page: { limit: 2, cursor: first.pageInfo.nextCursor ?? "none" } });
    expect([first.entries.map((e) => e.agent.id), first.pageInfo, second.entries.map((e) => e.agent.id), second.pageInfo]).toEqual([
      ["a", "b"],
      { nextCursor: "2", prevCursor: null, hasMore: true },
      ["c"],
      { nextCursor: null, prevCursor: null, hasMore: false },
    ]);
  });

  it("answers every entry in one page when no page option is given", async () => {
    const listed = await createFakeAgentDirectory(entries).paseo.agents.list({});
    expect([listed.entries.length, listed.pageInfo.hasMore]).toEqual([3, false]);
  });

  // BT-5f/T-0193: catch-up asks for archived chats too.
  it("hides an archived session unless the filter asks for archived sessions", async () => {
    const directory = createFakeAgentDirectory([fakeDirectoryEntry({ id: "live" }), fakeDirectoryEntry({ id: "old", archivedAt: "2026-12-01T00:00:00.000Z" })]);
    const plain = await directory.paseo.agents.list({});
    const all = await directory.paseo.agents.list({ filter: { includeArchived: true } });
    expect([plain.entries.map((e) => e.agent.id), all.entries.map((e) => e.agent.id)]).toEqual([["live"], ["live", "old"]]);
  });
});

// BT-5f/T-0192: the turn-end hook's payload and the whole-turn timeline read, as Paseo 0.19.1 declares them and the
// T-0188 probe read them.
describe("createFakeTimeline and fakeTurnAfterPayload (T-0192)", () => {
  const READ = { direction: "tail", limit: 1, wholeTurns: true } as const;
  const user = (text: string) => ({ type: "user_message", text });

  it("refetch answers every entry of the latest turn, each carrying that turn id", async () => {
    const timeline = createFakeTimeline();
    timeline.addTurn("a-1", "turn-1", [user("one")]);
    timeline.addTurn("a-1", "turn-2", [user("two"), { type: "assistant_message", text: "r" }]);
    const page = await timeline.paseo.agents.ref("a-1").timeline.refetch(READ);
    expect([page.error, page.entries.map((entry) => [entry.turnId, entry.item.type])]).toEqual([
      null,
      [
        ["turn-2", "user_message"],
        ["turn-2", "assistant_message"],
      ],
    ]);
  });

  it("refetch finds nothing of an older turn once a newer turn has started, even before it has an entry", async () => {
    const timeline = createFakeTimeline();
    timeline.addTurn("a-1", "turn-1", [user("one")]);
    timeline.addTurn("a-1", "turn-2", []);
    const page = await timeline.paseo.agents.ref("a-1").timeline.refetch(READ);
    expect(page.entries.filter((entry) => entry.turnId === "turn-1")).toEqual([]);
  });

  it("a canceled turn's pending tool calls come after the turn's entries with no turn id and the name tool", async () => {
    const timeline = createFakeTimeline();
    timeline.addTurn("a-1", "turn-1", [user("one")]);
    timeline.addLooseEntry("a-1", fakeCanceledToolCall("p-1"));
    const page = await timeline.paseo.agents.ref("a-1").timeline.refetch(READ);
    expect(page.entries.map((entry) => [entry.turnId, entry.item.type === "tool_call" ? entry.item.name : null])).toEqual([
      ["turn-1", null],
      [undefined, "tool"],
    ]);
  });

  it("refetch refuses an option Paseo's client does not take, a limit below one, an unknown direction and any read but a whole-turn tail read", async () => {
    const timeline = createFakeTimeline();
    const refetch = timeline.paseo.agents.ref("a-1").timeline.refetch;
    const outcomes = await Promise.allSettled([
      refetch({ ...READ, turnId: "turn-1" } as never),
      refetch({ ...READ, limit: 0 }),
      refetch({ ...READ, direction: "sideways" } as never),
      refetch({ ...READ, wholeTurns: false }),
      refetch({ direction: "tail", wholeTurns: true }),
    ]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["rejected", "rejected", "rejected", "rejected", "rejected"]);
  });

  // BT-5f/T-0193: catch-up's read of a session's recent turns.
  it("a tail read of N entries answers the last N, extended back to the first entry of the oldest turn they touch, and says older ones exist", async () => {
    const timeline = createFakeTimeline();
    timeline.addTurn("a-1", "turn-1", [user("one")]);
    timeline.addTurn("a-1", "turn-2", [user("two"), { type: "assistant_message", text: "r2" }, { type: "assistant_message", text: "r2b" }]);
    timeline.addTurn("a-1", "turn-3", [user("three")]);
    const page = await timeline.paseo.agents.ref("a-1").timeline.refetch({ ...READ, limit: 2 });
    expect([page.entries.map((entry) => entry.turnId), page.hasOlder]).toEqual([["turn-2", "turn-2", "turn-2", "turn-3"], true]);
  });

  it("a tail read of more entries than the session holds answers all of them and says none is older", async () => {
    const timeline = createFakeTimeline();
    timeline.addTurn("a-1", "turn-1", [user("one")]);
    timeline.addTurn("a-1", "turn-2", [user("two")]);
    const page = await timeline.paseo.agents.ref("a-1").timeline.refetch({ ...READ, limit: 500 });
    expect([page.entries.map((entry) => entry.turnId), page.hasOlder]).toEqual([["turn-1", "turn-2"], false]);
  });

  it("every entry's timestamp is later than the one before it", async () => {
    const timeline = createFakeTimeline();
    timeline.addTurn("a-1", "turn-1", [user("one"), user("two")]);
    timeline.addTurn("a-2", "turn-1", [user("three")]);
    const one = await timeline.paseo.agents.ref("a-1").timeline.refetch({ ...READ, limit: 500 });
    const two = await timeline.paseo.agents.ref("a-2").timeline.refetch({ ...READ, limit: 500 });
    const times = [...one.entries, ...two.entries].map((entry) => Date.parse(entry.timestamp));
    expect(times.every((time, index) => index === 0 || time > times[index - 1])).toBe(true);
  });

  it("refuses to hold a timeline item of a type Paseo does not send", () => {
    expect(() => createFakeTimeline().addTurn("a-1", "turn-1", [{ type: "tool_output", text: "x" }])).toThrow("Paseo sends no timeline item of type tool_output");
  });

  it("failNext rejects the next read and errorNext answers the next with an error and no entries, each once", async () => {
    const timeline = createFakeTimeline();
    timeline.addTurn("a-1", "turn-1", [user("one")]);
    const refetch = timeline.paseo.agents.ref("a-1").timeline.refetch;
    timeline.failNext("a-1", new Error("gone"));
    const failed = await refetch(READ).then(() => "answered", (error: Error) => error.message);
    timeline.errorNext("a-1", "unavailable");
    const errored = await refetch(READ);
    const after = await refetch(READ);
    expect([failed, errored.error, errored.entries.length, after.entries.length]).toEqual(["gone", "unavailable", 0, 1]);
  });

  it("fakeTurnAfterPayload fills every field Paseo sends and refuses one it does not", () => {
    expect(fakeTurnAfterPayload({ id: "a-1" }, "turn-1")).toEqual({
      agent: { id: "a-1", workspaceId: "workspace-1", parentAgentId: null, provider: "claude", cwd: "/work/elsewhere", title: "A chat", background: false, metadata: {} },
      turnId: "turn-1",
      outcome: { kind: "completed" },
    });
    expect(() => fakeTurnAfterPayload({ id: "a-1", workspace: "w" } as never, "turn-1")).toThrow("Paseo's hook agent has no field workspace");
  });

  it("fakeHookContext hands the slice a test gives it, and without one still throws on use", () => {
    const timeline = createFakeTimeline();
    expect(fakeHookContext(undefined, timeline.paseo).paseo).toBe(timeline.paseo);
    expect(() => fakeHookContext().paseo.agents).toThrow("the hook context's paseo is not supported");
  });
});
