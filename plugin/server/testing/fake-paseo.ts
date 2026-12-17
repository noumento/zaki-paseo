// A typed fake of the slice of Paseo's server context the plugin uses. The SDK ships no fake.
// Every member is typed by the SDK's own interfaces, so the fake cannot express a shape Paseo
// cannot. Later tickets extend it (agents for gather); add only what a test needs.
import type { PluginRpcContract, PluginSubscriptionContract, SettingsDefinition } from "@getpaseo/plugin";
import type {
  AgentToolDefinition,
  PluginHandlerContext,
  PluginHookContext,
  PluginHookPayload,
  PluginHooks,
  PluginServerContext,
  PluginSessionOpenRequest,
  PluginSettings,
  PluginSettingsState,
} from "@getpaseo/plugin/server";
import { statSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { type ZodType, z } from "zod";

export type FakeServerSlice = Pick<PluginServerContext, "registerSettings" | "handle" | "addHook">;

export interface FakeHookEntry {
  name: keyof PluginHooks;
  handler: (...args: never[]) => unknown;
}

export interface FakeHandlerEntry {
  contract: PluginRpcContract | PluginSubscriptionContract;
  handler: (...args: never[]) => unknown;
}

interface StoredSettings {
  definition: SettingsDefinition;
  state: PluginSettingsState<ZodType>;
  revision: number;
}

export interface FakeServer extends FakeServerSlice {
  /** Every settings definition registered, in registration order. */
  readonly registeredSettings: SettingsDefinition[];
  /** Every RPC or subscription handler registered, keyed by contract name. */
  readonly handlers: Map<string, FakeHandlerEntry>;
  /** Every hook registered and not yet removed, in registration order. */
  readonly hooks: FakeHookEntry[];
  /** Stores new values as a saved settings document would: parsed by its schema, new revision. */
  setSettingsValues(id: string, values: unknown): void;
  /** Marks a stored settings document invalid, as Paseo reports a document its schema refuses. */
  setSettingsInvalid(id: string, error: string): void;
  /**
   * Stores a settings file as it sits on disk ({ version, values }) and reads it the way Paseo
   * does, migrating an older version (setStoredDocument below mirrors Paseo's read).
   */
  setStoredDocument(id: string, stored: unknown): Promise<void>;
}

// Copied from Paseo 0.18.2's settings store: the class PluginSettingsStore, methods read and
// stored, with envelopeSchema and message, in node_modules/@getpaseo/server/dist/server/server/
// plugins/settings/index.js inside /Applications/Paseo.app/Contents/Resources/app.asar (read for
// BT-2/T-0049). Re-check it against a newer Paseo before trusting a migration test.
const envelopeSchema = z.object({ version: z.number().int().positive(), values: z.json() });

function paseoMessage(error: unknown): string {
  if (error instanceof z.ZodError) return error.issues.map((issue) => issue.message).join("\n");
  return error instanceof Error ? error.message : String(error);
}

async function readStoredDocument(definition: SettingsDefinition, stored: unknown): Promise<{ ok: true; values: unknown } | { ok: false; error: string }> {
  try {
    const envelope = envelopeSchema.parse(stored);
    let values: unknown = envelope.values;
    if (envelope.version !== definition.version) {
      if (envelope.version > definition.version) throw new Error("Settings were saved by a newer plugin version");
      if (!definition.migrate) throw new Error(`Settings version ${envelope.version} requires a migration`);
      values = await definition.migrate(values, envelope.version);
    }
    const parsed = await definition.schema.parseAsync(values);
    z.json().parse(parsed);
    return { ok: true, values: parsed };
  } catch (error) {
    return { ok: false, error: paseoMessage(error) };
  }
}

export function createFakeServer(): FakeServer {
  const registeredSettings: SettingsDefinition[] = [];
  const handlers = new Map<string, FakeHandlerEntry>();
  const hooks: FakeHookEntry[] = [];
  const stored = new Map<string, StoredSettings>();

  function storedFor(id: string): StoredSettings {
    const entry = stored.get(id);
    if (!entry) throw new Error("fake-paseo: no settings registered with id " + id);
    return entry;
  }

  function registerSettings<Schema extends ZodType>(definition: SettingsDefinition<Schema>): PluginSettings<Schema> {
    if (stored.has(definition.id)) throw new Error("fake-paseo: settings registered twice: " + definition.id);
    registeredSettings.push(definition);
    const entry: StoredSettings = {
      definition,
      revision: 1,
      state: { status: "ready", revision: "1", values: definition.schema.parse({}) },
    };
    stored.set(definition.id, entry);
    return {
      read: async () => storedFor(definition.id).state as PluginSettingsState<Schema>,
      subscribe: () => {
        throw new Error("fake-paseo: settings subscribe is not supported yet");
      },
    };
  }

  function handle(
    contract: PluginRpcContract | PluginSubscriptionContract,
    handler: (...args: never[]) => unknown,
  ): void {
    if (handlers.has(contract.name)) throw new Error("fake-paseo: handler registered twice: " + contract.name);
    handlers.set(contract.name, { contract, handler });
  }

  // Paseo keeps a set of handlers per hook name and returns a function that removes this one.
  function addHook(name: keyof PluginHooks, handler: (...args: never[]) => unknown): () => void {
    const entry: FakeHookEntry = { name, handler };
    hooks.push(entry);
    return () => {
      const at = hooks.indexOf(entry);
      if (at >= 0) hooks.splice(at, 1);
    };
  }

  return {
    registeredSettings,
    handlers,
    hooks,
    registerSettings,
    handle: handle as FakeServerSlice["handle"],
    addHook: addHook as FakeServerSlice["addHook"],
    setSettingsValues(id, values) {
      const entry = storedFor(id);
      entry.revision += 1;
      entry.state = {
        status: "ready",
        revision: String(entry.revision),
        values: entry.definition.schema.parse(values),
      };
    },
    async setStoredDocument(id, stored) {
      const entry = storedFor(id);
      const read = await readStoredDocument(entry.definition, stored);
      entry.revision += 1;
      const revision = String(entry.revision);
      entry.state = read.ok ? { status: "ready", revision, values: read.values } : { status: "invalid", revision, error: read.error };
    },
    setSettingsInvalid(id, error) {
      const entry = storedFor(id);
      entry.revision += 1;
      entry.state = { status: "invalid", revision: String(entry.revision), error };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The agent.open.before hook (BT-2/T-0059), copied from Paseo 0.18.2's own code in
// /Applications/Paseo.app/Contents/Resources/app.asar: the request agent-manager.js
// buildLaunchContext builds, and the loop plugins/lifecycle/index.js runs over the handlers
// (openSession, validateBeforeResult, changesSessionOpenTarget, beforeSchemas["agent.open.before"]).
// Re-check it against a newer Paseo before trusting a hook test.

/** An open request with exactly the fields Paseo sets: no appendSystemPrompt and no wrap. */
export function fakeOpenRequest(overrides: Partial<PluginSessionOpenRequest> = {}): PluginSessionOpenRequest {
  return {
    agentId: "agent-open-1",
    provider: "claude",
    cwd: "/fake/elsewhere",
    workspaceId: "wks-1",
    reason: "create",
    purpose: "interactive",
    env: {},
    title: null,
    background: false,
    labels: {},
    metadata: {},
    tools: [],
    mcpServers: {},
    ...overrides,
  };
}

// Paseo parses every result with this strict schema, so an unknown key fails the open. The tool
// and MCP server entries are left loose here: the fake's requests carry none.
const openResultSchema = z.strictObject({
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  provider: z.string(),
  cwd: z.string(),
  reason: z.enum(["create", "resume", "refresh", "import"]),
  purpose: z.enum(["interactive", "history"]),
  title: z.string().nullable(),
  background: z.boolean().optional(),
  labels: z.record(z.string(), z.string()),
  metadata: z.record(z.string(), z.unknown()).optional(),
  appendSystemPrompt: z.array(z.string()).optional(),
  tools: z.array(z.unknown()),
  env: z.record(z.string(), z.string()),
  mcpServers: z.record(z.string(), z.unknown()),
  wrap: z.tuple([z.string()], z.string()).optional(),
});

type OpenResult = z.output<typeof openResultSchema>;

// Paseo 0.18.2's checks on the tools an open hook returns, read from the installed app's daemon code
// (Paseo.app/Contents/Resources/app.asar, stored uncompressed; byte offsets, T-0075):
// sessionOpenLocalResultSchema (37380550) takes an object holding `input` and an `execute` function;
// PluginHookHandlers.openSession (37389241) hands each hook `tools: [...tools]` from the plugin's
// earlier hooks and keeps only serializeAgentTool's metadata in the request; serializeAgentTool
// (37289310) refuses a name outside /^[a-z][a-z0-9_]*$/ or over 64 characters; PluginAgentTools.attach
// (37289812) throws "Duplicate agent tool: <name>"; a history open attaches none.
const agentToolSchema = z.custom<AgentToolDefinition>(
  (tool) => typeof tool === "object" && tool !== null && "input" in tool && "execute" in tool && typeof tool.execute === "function",
);
const agentToolMetadataSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9_]*$/).max(64),
  title: z.string().optional(),
  description: z.string(),
  inputSchema: z.record(z.string(), z.unknown()),
});

/**
 * serializeAgentTool's metadata. Its inputSchema comes from the MCP SDK's toJsonSchemaCompat, which for a
 * zod 4 schema calls zod's toJSONSchema with target draft-7 and io "input" (app.asar 48688067); that call
 * throws for an input JSON Schema cannot express, outside the hook, so the open fails (red-team round 1, B1).
 */
function agentToolMetadata(tool: AgentToolDefinition) {
  const inputSchema = z.toJSONSchema(tool.input, { target: "draft-7", io: "input" });
  return agentToolMetadataSchema.parse({ name: tool.name, title: tool.title, description: tool.description, inputSchema });
}

function changesTarget(previous: PluginSessionOpenRequest, next: OpenResult): boolean {
  return (
    previous.agentId !== next.agentId ||
    previous.workspaceId !== next.workspaceId ||
    previous.provider !== next.provider ||
    previous.cwd !== next.cwd ||
    previous.reason !== next.reason ||
    previous.purpose !== next.purpose ||
    previous.title !== next.title ||
    (next.background !== undefined && previous.background !== next.background) ||
    !isDeepStrictEqual(previous.labels, next.labels) ||
    (next.metadata !== undefined && !isDeepStrictEqual(previous.metadata, next.metadata))
  );
}

/** A hook context whose `paseo` throws on any use, so a hook that starts using it fails loudly. */
export function fakeHookContext(signal: AbortSignal = new AbortController().signal, slice?: unknown): PluginHookContext {
  // BT-5f/T-0192: a test hands the slice it models (createFakeTimeline's paseo); anything else still throws.
  if (slice !== undefined) return { paseo: slice as PluginHookContext["paseo"], signal };
  const paseo = new Proxy(
    {},
    {
      get(_target, key) {
        throw new Error("fake-paseo: the hook context's paseo is not supported (" + String(key) + ")");
      },
    },
  ) as PluginHookContext["paseo"];
  return { paseo, signal };
}

/**
 * Runs every registered agent.open.before handler over `request` the way Paseo does and returns the
 * request Paseo would launch with. Throws Paseo's error where Paseo would fail the open.
 */
export async function runOpenHooks(
  server: Pick<FakeServer, "hooks">,
  request: PluginSessionOpenRequest,
  context: PluginHookContext = fakeHookContext(),
): Promise<PluginSessionOpenRequest> {
  let current: PluginSessionOpenRequest = request;
  // The tools the plugin's hooks attached so far: the request itself holds only their metadata.
  let tools: AgentToolDefinition[] = [];
  for (const entry of server.hooks.filter((hook) => hook.name === "agent.open.before")) {
    const handler = entry.handler as unknown as (payload: { request: PluginSessionOpenRequest }, ctx: PluginHookContext) => Promise<unknown>;
    const result = await handler({ request: { ...structuredClone(current), tools: [...tools] } }, context);
    if (result === undefined) continue;
    const local = z.looseObject({ tools: z.array(agentToolSchema) }).parse(result);
    const next = openResultSchema.parse({ ...(result as object), tools: local.tools.map(agentToolMetadata) });
    if (changesTarget(current, next)) {
      throw new Error("agent.open.before hooks can only change env, tools, mcpServers, appendSystemPrompt, and wrap");
    }
    current = {
      ...(next as PluginSessionOpenRequest),
      background: current.background,
      metadata: current.metadata,
      ...(next.appendSystemPrompt === undefined && current.appendSystemPrompt !== undefined
        ? { appendSystemPrompt: current.appendSystemPrompt }
        : {}),
    };
    tools = local.tools;
  }
  if (current.purpose === "history") {
    current = { ...current, tools: [], mcpServers: {} };
    delete current.appendSystemPrompt;
    return current;
  }
  // PluginAgentTools.attach: a second tool of one name fails the open.
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name)) throw new Error(`Duplicate agent tool: ${tool.name}`);
    names.add(tool.name);
  }
  return { ...current, tools };
}

// ---------------------------------------------------------------------------------------------
// The agent.create.before hook (BT-2/T-0077), copied from Paseo 0.18.2's own code in
// /Applications/Paseo.app/Contents/Resources/app.asar, node_modules/@getpaseo/server/dist/server/server:
// agent/agent-manager.js createAgentSession sends the hook a copy of the options in `featureValues`
// (agent/option-controls.js exposeFeatureValuesToHook) and folds what the hook changed in that copy over
// the options it returned (foldHookFeatureValues, applyProviderOptionsPatch); plugins/lifecycle/index.js
// parses the request and every result with beforeSchemas["agent.create.before"] (the create request's
// config, env and metadata, plus an optional workspaceId, strict) and refuses a changed cwd or workspace
// (validateBeforeResult). The claude provider then refuses options outside ClaudeProviderOptionsSchema
// (agent/providers/claude/options.js); the `settings.permissions` part is copied below, the rest left loose.
// Paseo converts legacy option keys in the fold; the fake's conversion is the identity.
// Re-check it against a newer Paseo before trusting a hook test.

export type FakeCreateRequest = PluginHookPayload<"agent.create.before">["request"];

const createConfigSchema = z.looseObject({
  provider: z.string(),
  cwd: z.string(),
  featureValues: z.record(z.string(), z.unknown()).optional(),
  providerOptions: z.record(z.string(), z.unknown()).optional(),
});
const createRequestSchema = z.strictObject({
  config: createConfigSchema,
  env: z.record(z.string(), z.string()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  workspaceId: z.string().nullable().optional(),
});
const claudePermissionRulesSchema = z.strictObject({
  allow: z.array(z.string()).optional(),
  ask: z.array(z.string()).optional(),
  deny: z.array(z.string()).optional(),
});
const claudeOptionsSchema = z.looseObject({
  settings: z.looseObject({ permissions: claudePermissionRulesSchema.optional() }).optional(),
});

type CreateConfig = FakeCreateRequest["config"];

function exposeFeatureValues(config: CreateConfig): CreateConfig {
  if (!config.providerOptions || Object.keys(config.providerOptions).length === 0) return config;
  return { ...config, featureValues: { ...config.providerOptions } };
}

function foldFeatureValues(returned: CreateConfig, sent: CreateConfig): CreateConfig {
  const { featureValues, ...rest } = returned;
  const before = sent.featureValues;
  if (!before) {
    if (!featureValues || Object.keys(featureValues).length === 0) return rest;
    return { ...rest, providerOptions: { ...featureValues, ...rest.providerOptions } };
  }
  const after = featureValues ?? {};
  const next: Record<string, unknown> = { ...rest.providerOptions };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (isDeepStrictEqual(after[key], before[key])) continue;
    if (key in after) next[key] = after[key];
    else delete next[key];
  }
  return { ...rest, providerOptions: next as CreateConfig["providerOptions"] };
}

/** A create request as createAgentSession hands it to the hooks, before the featureValues copy. */
export function fakeCreateRequest(overrides: Partial<FakeCreateRequest> = {}): FakeCreateRequest {
  return { config: { provider: "claude", cwd: "/fake/elsewhere" }, env: {}, metadata: {}, workspaceId: "wks-1", ...overrides };
}

/**
 * Runs every registered agent.create.before handler over `request` the way Paseo does and returns the
 * config, env and metadata Paseo would create the session with. Throws where Paseo would fail the create.
 */
export async function runCreateHooks(
  server: Pick<FakeServer, "hooks">,
  request: FakeCreateRequest,
  context: PluginHookContext = fakeHookContext(),
): Promise<FakeCreateRequest> {
  const sent = exposeFeatureValues(request.config);
  let current: FakeCreateRequest = createRequestSchema.parse({ ...request, config: sent, metadata: request.metadata ?? {} }) as FakeCreateRequest;
  for (const entry of server.hooks.filter((hook) => hook.name === "agent.create.before")) {
    const handler = entry.handler as unknown as (payload: { request: FakeCreateRequest }, ctx: PluginHookContext) => Promise<unknown>;
    const result = await handler({ request: structuredClone(current) }, context);
    if (result === undefined) continue;
    const previous = createRequestSchema.parse(current);
    const next = createRequestSchema.parse(result);
    if (previous.config.cwd !== next.config.cwd) throw new Error("agent.create.before hooks cannot change the workspace directory");
    if ((next.workspaceId ?? previous.workspaceId ?? null) !== (previous.workspaceId ?? null)) {
      throw new Error("agent.create.before hooks cannot change the workspace");
    }
    current = { ...(result as FakeCreateRequest), metadata: (next.metadata ?? previous.metadata) as FakeCreateRequest["metadata"], workspaceId: previous.workspaceId ?? null };
  }
  const config = foldFeatureValues(current.config, sent);
  if (config.provider === "claude") claudeOptionsSchema.parse(config.providerOptions ?? {});
  return { ...current, config };
}

// ---------------------------------------------------------------------------------------------
// The agents subset (BT-1/T-0006): create, waitForFinish, reload, archive and respondToPermission,
// typed by the SDK's own handler-context types so a scripted result has Paseo's real shape.

type Paseo = PluginHandlerContext["paseo"];
export type FakeAgentHandle = Awaited<ReturnType<Paseo["agents"]["create"]>>;
export type FakeCreateOptions = Parameters<Paseo["agents"]["create"]>[0];
export type FakeWaitResult = Awaited<ReturnType<FakeAgentHandle["waitForFinish"]>>;
export type FakeSnapshot = NonNullable<FakeWaitResult["final"]>;
export type FakeUsage = NonNullable<FakeSnapshot["lastUsage"]>;
/** A pending permission request as a wait result's snapshot carries it (AgentPermissionRequest). */
export type FakePermissionRequest = FakeSnapshot["pendingPermissions"][number];
export type FakePermissionResponse = Parameters<FakeAgentHandle["respondToPermission"]>[0]["response"];
type FakeWait = FakeWaitResult | "pending" | Error;

/** How one created session behaves; each create call takes the next script in order. */
export interface FakeAgentScript {
  /** When set, create rejects with this error and no session exists. */
  createThrows?: Error;
  /**
   * A result resolves waitForFinish at once; "pending" waits for finish(); an Error rejects it. A
   * list scripts successive waitForFinish calls in order, and a call past its end rejects.
   */
  wait?: FakeWait | FakeWait[];
  reloadThrows?: Error;
  archiveThrows?: Error;
  /** Runs inside archive, before it returns: what the session does while it is being stopped. */
  onArchive?: () => Promise<void>;
  /** Runs inside create, after the create is accepted and before the handle returns: the moment
   * the session starts. */
  onCreate?: () => Promise<void>;
  /** Runs inside respondToPermission after the answer is recorded: what the session does once the
   * answer arrives (an approved Write writes its file). */
  onAnswer?: (requestId: string, response: FakePermissionResponse) => Promise<void>;
}

export type FakeAgentCall =
  | { op: "create"; options: FakeCreateOptions }
  | { op: "waitForFinish"; agentId: string; timeoutMs: number | undefined }
  | { op: "reload"; agentId: string }
  | { op: "archive"; agentId: string }
  | { op: "respondToPermission"; agentId: string; requestId: string; response: FakePermissionResponse };

export interface FakeAgents {
  /** The slice of the handler context's `paseo` the gather runner uses. */
  paseo: { agents: Pick<Paseo["agents"], "create"> };
  /** Every call, in the order it was made. */
  readonly calls: FakeAgentCall[];
  /** Adds the script for the next create call. */
  script(next: FakeAgentScript): void;
  /** Resolves a "pending" waitForFinish of the session with this id. */
  finish(agentId: string, result: FakeWaitResult): void;
  /** Resolves when the session with this id has called waitForFinish. */
  waiting(agentId: string): Promise<void>;
  count(op: FakeAgentCall["op"]): number;
}

/** A snapshot with every field Paseo requires, as a finished Claude session reports it. */
export function fakeSnapshot(
  agentId: string,
  lastUsage?: FakeUsage,
  pendingPermissions: FakePermissionRequest[] = [],
): FakeSnapshot {
  return {
    id: agentId,
    provider: "claude",
    cwd: "/fake",
    model: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    lastUserMessageAt: null,
    status: "idle",
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
      supportsRewindConversation: false,
      supportsRewindFiles: false,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions,
    persistence: null,
    title: null,
    labels: {},
    ...(lastUsage === undefined ? {} : { lastUsage }),
  };
}

export function waitResult(
  agentId: string,
  status: FakeWaitResult["status"],
  extra: {
    error?: string;
    lastMessage?: string;
    lastUsage?: FakeUsage;
    pendingPermissions?: FakePermissionRequest[];
    /** The id the snapshot names, when it should differ from the session waited on. */
    snapshotId?: string;
  } = {},
): FakeWaitResult {
  return {
    status,
    final: fakeSnapshot(extra.snapshotId ?? agentId, extra.lastUsage, extra.pendingPermissions),
    error: extra.error ?? null,
    lastMessage: extra.lastMessage ?? null,
  };
}

/**
 * A permission request with the fields Paseo's Claude provider always sets (provider agent.js
 * handlePermissionRequest): id, provider, the tool name exactly as Claude Code gives it, and kind.
 */
export function fakePermissionRequest(
  name: string,
  options: {
    id?: string;
    kind?: FakePermissionRequest["kind"];
    suggestions?: FakePermissionRequest["suggestions"];
    /** The tool's input as Claude Code gives it (a Write carries file_path and content). */
    input?: FakePermissionRequest["input"];
  } = {},
): FakePermissionRequest {
  return {
    id: options.id ?? "permission-" + name,
    provider: "claude",
    name,
    kind: options.kind ?? "tool",
    ...(options.suggestions === undefined ? {} : { suggestions: options.suggestions }),
    ...(options.input === undefined ? {} : { input: options.input }),
  };
}

export function createFakeAgents(): FakeAgents {
  const calls: FakeAgentCall[] = [];
  const scripts: FakeAgentScript[] = [];
  const pending = new Map<string, (result: FakeWaitResult) => void>();
  const waiters = new Map<string, { promise: Promise<void>; resolve: () => void }>();
  let created = 0;

  function waiterFor(agentId: string) {
    let entry = waiters.get(agentId);
    if (!entry) {
      let resolve = () => {};
      const promise = new Promise<void>((r) => (resolve = r));
      entry = { promise, resolve };
      waiters.set(agentId, entry);
    }
    return entry;
  }

  async function create(options: FakeCreateOptions): Promise<FakeAgentHandle> {
    calls.push({ op: "create", options });
    // T-0091: the client-side split runs first, so a bare provider never reaches the daemon's checks.
    fakeProviderModel(options.config.provider);
    // T-0039: Paseo 0.18.2 refuses the create, before any session exists, when a pre-approved tool's
    // server is not among the same request's mcpServers (agent manager, validateToolPolicyServers).
    const servers = new Set(Object.keys(options.config.mcpServers ?? {}));
    for (const grant of options.config.toolPolicy?.preapproved ?? []) {
      if (!servers.has(grant.server)) {
        throw new Error(`toolPolicy preapproval '${grant.server}.${grant.tool}' requires MCP server '${grant.server}' in the same agent request`);
      }
    }
    const script = scripts.shift();
    if (!script) throw new Error("fake-paseo: create called with no script");
    if (script.createThrows) throw script.createThrows;
    created += 1;
    const id = "agent-" + created;
    await script.onCreate?.();
    let waits = 0;
    const handle = {
      id,
      async waitForFinish(timeoutMs?: number): Promise<FakeWaitResult> {
        calls.push({ op: "waitForFinish", agentId: id, timeoutMs });
        waiterFor(id).resolve();
        const scripted = script.wait ?? "pending";
        let wait: FakeWait;
        if (Array.isArray(scripted)) {
          const next = scripted[waits];
          if (next === undefined) throw new Error("fake-paseo: waitForFinish called more times than scripted for " + id);
          waits += 1;
          wait = next;
        } else {
          wait = scripted;
        }
        if (wait instanceof Error) throw wait;
        if (wait === "pending") return new Promise((resolve) => pending.set(id, resolve));
        return wait;
      },
      async reload() {
        calls.push({ op: "reload", agentId: id });
        if (script.reloadThrows) throw script.reloadThrows;
        return null;
      },
      async archive() {
        calls.push({ op: "archive", agentId: id });
        await script.onArchive?.();
        if (script.archiveThrows) throw script.archiveThrows;
        return { archivedAt: "2026-12-01T00:00:00.000Z" };
      },
      // Paseo's handle only sends the answer and resolves (client index.js respondToPermission ->
      // daemon-client-core.js sendSessionMessage); a daemon-side refusal never reaches the plugin.
      async respondToPermission(options: Parameters<FakeAgentHandle["respondToPermission"]>[0]) {
        calls.push({ op: "respondToPermission", agentId: id, requestId: options.requestId, response: options.response });
        await script.onAnswer?.(options.requestId, options.response);
      },
    } satisfies Pick<FakeAgentHandle, "id" | "waitForFinish" | "reload" | "archive" | "respondToPermission">;
    // The one cast: a full handle has ~30 members the gather runner never calls. Any member not
    // listed above is absent, so a runner that starts calling one fails its test loudly.
    return handle as unknown as FakeAgentHandle;
  }

  return {
    paseo: { agents: { create } },
    calls,
    script: (next) => void scripts.push(next),
    finish(agentId, result) {
      const resolve = pending.get(agentId);
      if (!resolve) throw new Error("fake-paseo: no pending waitForFinish for " + agentId);
      pending.delete(agentId);
      resolve(result);
    },
    waiting: (agentId) => waiterFor(agentId).promise,
    count: (op) => calls.filter((call) => call.op === op).length,
  };
}

// ---------------------------------------------------------------------------------------------
// The session list (BT-3/T-0091, TSK-9): agents.list as fetch_agents_request answers it, typed by the
// SDK's own result type (FetchAgentsResponseMessageSchema in @getpaseo/protocol messages.js). The fake
// applies the status filter and hides an archived session unless filter.includeArchived is true (BT-5f/T-0193;
// AgentDirectoryFilterSchema's includeArchived, QUOTED, its default not measured); every other option is
// recorded for the test to pin.

export type FakeListOptions = NonNullable<Parameters<Paseo["agents"]["list"]>[0]>;
export type FakeListResult = Awaited<ReturnType<Paseo["agents"]["list"]>>;
export type FakeDirectoryEntry = FakeListResult["entries"][number];
export type FakeDirectoryAgent = FakeDirectoryEntry["agent"];

/** A listed session: a snapshot with every field Paseo requires, placed in a folder that is not a git checkout. */
export function fakeDirectoryEntry(agent: Partial<FakeDirectoryAgent> & { id: string }): FakeDirectoryEntry {
  const snapshot: FakeDirectoryAgent = { ...fakeSnapshot(agent.id), status: "running", ...agent };
  return {
    agent: snapshot,
    project: {
      projectKey: "project-general",
      projectName: "general",
      checkout: { cwd: snapshot.cwd, isGit: false, currentBranch: null, remoteUrl: null, worktreeRoot: null, isPaseoOwnedWorktree: false, mainRepoRoot: null },
    },
  };
}

export interface FakeAgentDirectory {
  /** The slice of the handler context's `paseo` the waiting read uses. */
  paseo: { agents: Pick<Paseo["agents"], "list"> };
  /** The options of every list call, in order. */
  readonly calls: FakeListOptions[];
}

/** A session list holding `entries`; `throws` makes every list call reject with it. */
export function createFakeAgentDirectory(entries: FakeDirectoryEntry[], throws?: Error): FakeAgentDirectory {
  const calls: FakeListOptions[] = [];
  async function list(options?: FakeListOptions): Promise<FakeListResult> {
    calls.push(structuredClone(options ?? {}));
    if (throws) throw throws;
    const statuses = options?.filter?.statuses;
    const archivedToo = options?.filter?.includeArchived === true;
    const kept = entries.filter(
      (entry) => (statuses === undefined || statuses.includes(entry.agent.status)) && (archivedToo || entry.agent.archivedAt === undefined || entry.agent.archivedAt === null),
    );
    // BT-5c/T-0130: a page of `page.limit` entries from the opaque `page.cursor` (here the index it starts at);
    // with no page option every entry comes back in one answer.
    const start = options?.page?.cursor === undefined ? 0 : Number(options.page.cursor);
    const end = options?.page === undefined ? kept.length : Math.min(kept.length, start + options.page.limit);
    const hasMore = end < kept.length;
    return { requestId: "request-1", entries: kept.slice(start, end), pageInfo: { nextCursor: hasMore ? String(end) : null, prevCursor: null, hasMore } };
  }
  // The one cast: list is overloaded (a subscribing form returns more); the waiting read never subscribes.
  return { paseo: { agents: { list: list as Paseo["agents"]["list"] } }, calls };
}

/**
 * BT-3/T-0091 walk fix: Paseo's client splits config.provider before the request leaves the plugin
 * (@getpaseo/client dist/index.js parseProviderModel, Paseo 0.18.2), and throws, with this message,
 * for any value that is not "provider/model". Same check, same message.
 */
export function fakeProviderModel(selection: string): { provider: string; model: string } {
  const separator = selection.indexOf("/");
  if (separator <= 0 || separator === selection.length - 1) {
    throw new Error('Expected config.provider in "provider/model" format');
  }
  return { provider: selection.slice(0, separator), model: selection.slice(separator + 1) };
}

// ---------------------------------------------------------------------------------------------
// Workspaces (BT-4/T-0099: PRJ-3, PRJ-5), typed by the SDK's own handle types. Each behaviour below was
// MEASURED in the real app by BT-4/T-0096 (Q1, Q2) or read in @getpaseo/client 0.18.2 dist/index.js:
// - workspaces.create rejects "Directory not found: <path>" for a folder that does not exist, and never
//   de-duplicates: a second create for one folder makes a second workspace (Q1.2, Q1.5).
// - ref(id) gives a handle with no snapshot; refresh() answers null for an archived workspace and for an
//   id Paseo never had alike (Q1.4).
// - setTitle resolves {title}, on an archived workspace too (Q1.3).
// - archive() resolves {archivedAt, error:null, removedDirectory:false}; on an unknown id it RESOLVES with
//   error "Workspace not found: <id>" (Q1.4). An archived id is not listed, so it answers the same.
// - handle.agents.create takes the snapshot `current ?? await refresh()`, throws "Workspace <id> has no
//   available directory" without one, and creates the session with cwd = that snapshot's directory
//   (index.js createWorkspaceHandleFactory); the provider/model split runs first (fakeProviderModel).

export type FakeWorkspaceHandle = ReturnType<Paseo["workspaces"]["ref"]>;
export type FakeWorkspaceDescriptor = NonNullable<Awaited<ReturnType<FakeWorkspaceHandle["refresh"]>>>;
export type FakeWorkspaceCreateOptions = Parameters<Paseo["workspaces"]["create"]>[0];
export type FakeWorkspaceAgentOptions = Parameters<FakeWorkspaceHandle["agents"]["create"]>[0];
export type FakeWorkspaceArchiveResult = Awaited<ReturnType<FakeWorkspaceHandle["archive"]>>;

export type FakeWorkspaceCall =
  | { op: "create"; options: FakeWorkspaceCreateOptions }
  | { op: "refresh"; workspaceId: string }
  | { op: "setTitle"; workspaceId: string; title: string | null }
  | { op: "archive"; workspaceId: string }
  | { op: "agents.create"; workspaceId: string; options: FakeWorkspaceAgentOptions };

/** One-shot faults, each used by the next call of its kind. */
export interface FakeWorkspaceFaults {
  create?: Error;
  setTitle?: Error;
  archiveThrows?: Error;
  /** The next archive resolves with this error text (Paseo reports some failures this way). */
  archiveError?: string;
  /** Runs inside the next create, before it returns: holds a create open for a race test. */
  onCreate?: () => Promise<void>;
  /** The next refresh rejects with this error (the daemon gone). */
  refreshThrows?: Error;
}

export interface FakeWorkspaces {
  /** The slice of the handler context's `paseo` the workspace code uses. */
  paseo: { workspaces: Pick<Paseo["workspaces"], "create" | "ref"> };
  /** The sessions created inside workspaces: every create lands here with its cwd. */
  agents: FakeAgents;
  readonly calls: FakeWorkspaceCall[];
  /** A workspace Paseo already knows, as another plugin or the user made it; returns its id. */
  add(directory: string, title: string, options?: { archived?: boolean; archiving?: boolean }): string;
  /** The workspace's state, or undefined for an id the fake never made. */
  get(id: string): { directory: string; title: string | null; archived: boolean; archiving: boolean } | undefined;
  fault(next: FakeWorkspaceFaults): void;
  count(op: FakeWorkspaceCall["op"]): number;
}

/** A workspace as Paseo's refresh describes a plain-folder workspace (fields from the T-0096 probe log). */
export function fakeWorkspaceDescriptor(id: string, directory: string, title: string | null): FakeWorkspaceDescriptor {
  const base = directory.split(/[\\/]/).filter((part) => part !== "").pop() ?? directory;
  return {
    id,
    projectId: "prj_" + id.slice(4),
    projectDisplayName: base,
    projectCustomName: null,
    projectCustomIconRevision: null,
    projectRootPath: directory,
    workspaceDirectory: directory,
    setupStatus: null,
    projectKind: "non_git",
    workspaceKind: "directory",
    name: title ?? base,
    title,
    pinnedAt: null,
    metadata: {},
    background: false,
    archivingAt: null,
    status: "done",
    statusEnteredAt: "2026-12-04T16:28:16.287Z",
    activityAt: null,
    createdAt: "2026-12-04T16:28:16.287Z",
    diffStat: null,
    scripts: [],
  };
}

/**
 * A fake of Paseo's workspaces. `reportDirectory` stands for a Paseo that records a folder in another
 * spelling than it was given (unmeasured on Windows); by default it records the path as given (Q1.1).
 */
export function createFakeWorkspaces(options: { reportDirectory?: (given: string) => string; idFor?: (n: number) => string } = {}): FakeWorkspaces {
  const agents = createFakeAgents();
  const calls: FakeWorkspaceCall[] = [];
  // `archiving`: an archive Paseo has begun and not finished (the descriptor's archivingAt is set).
  const known = new Map<string, { directory: string; title: string | null; archived: boolean; archiving: boolean }>();
  let faults: FakeWorkspaceFaults = {};
  let made = 0;

  // `idFor` stands for an id of a shape Paseo has not been seen to make (its ids are not validated by the SDK).
  function newId(): string {
    made += 1;
    return options.idFor ? options.idFor(made) : "wks_" + made.toString(16).padStart(16, "0");
  }

  function describeWorkspace(id: string): FakeWorkspaceDescriptor | null {
    const entry = known.get(id);
    if (entry === undefined || entry.archived) return null;
    const descriptor = fakeWorkspaceDescriptor(id, entry.directory, entry.title);
    return entry.archiving ? { ...descriptor, archivingAt: "2026-12-04T16:28:32.000Z" } : descriptor;
  }

  function handleFor(id: string, initial: FakeWorkspaceDescriptor | null): FakeWorkspaceHandle {
    let current = initial;
    const refresh = async () => {
      calls.push({ op: "refresh", workspaceId: id });
      const fault = faults.refreshThrows;
      faults = { ...faults, refreshThrows: undefined };
      if (fault) throw fault;
      current = describeWorkspace(id);
      return current;
    };
    const handle = {
      id,
      get directory() {
        return current?.workspaceDirectory ?? null;
      },
      get name() {
        return current?.name ?? null;
      },
      current: () => current,
      refresh,
      agents: {
        create: async (agentOptions: FakeWorkspaceAgentOptions) => {
          calls.push({ op: "agents.create", workspaceId: id, options: agentOptions });
          const snapshot = current ?? (await refresh());
          if (!snapshot?.workspaceDirectory) throw new Error(`Workspace ${id} has no available directory`);
          return agents.paseo.agents.create({ ...agentOptions, cwd: snapshot.workspaceDirectory });
        },
      },
      setTitle: async (title: string | null) => {
        calls.push({ op: "setTitle", workspaceId: id, title });
        const fault = faults.setTitle;
        faults = { ...faults, setTitle: undefined };
        if (fault) throw fault;
        const entry = known.get(id);
        if (entry) entry.title = title;
        return { title };
      },
      archive: async (): Promise<FakeWorkspaceArchiveResult> => {
        calls.push({ op: "archive", workspaceId: id });
        const { archiveThrows, archiveError } = faults;
        faults = { ...faults, archiveThrows: undefined, archiveError: undefined };
        if (archiveThrows) throw archiveThrows;
        if (archiveError !== undefined) return { requestId: "request-1", workspaceId: id, archivedAt: null, error: archiveError };
        const entry = known.get(id);
        if (entry === undefined || entry.archived) return { requestId: "request-1", workspaceId: id, archivedAt: null, error: `Workspace not found: ${id}` };
        entry.archived = true;
        return { requestId: "request-1", workspaceId: id, archivedAt: "2026-12-04T16:28:32.272Z", error: null };
      },
    } satisfies Pick<FakeWorkspaceHandle, "id" | "directory" | "name" | "current" | "refresh" | "agents" | "setTitle" | "archive">;
    // The one cast: a full handle has members (terminals, labels, pins) the plugin never calls; any
    // member not listed above is absent, so code that starts calling one fails its test loudly.
    return handle as unknown as FakeWorkspaceHandle;
  }

  async function create(createOptions: FakeWorkspaceCreateOptions): Promise<FakeWorkspaceHandle> {
    calls.push({ op: "create", options: structuredClone(createOptions) });
    const { create: fault, onCreate } = faults;
    faults = { ...faults, create: undefined, onCreate: undefined };
    if (fault) throw fault;
    const source = createOptions.source;
    if (source?.kind !== "directory") throw new Error("fake-paseo: only directory workspaces are modelled");
    let isFolder = false;
    try {
      isFolder = statSync(source.path).isDirectory();
    } catch {
      isFolder = false;
    }
    if (!isFolder) throw new Error(`Directory not found: ${source.path}`);
    await onCreate?.();
    const id = newId();
    const directory = options.reportDirectory ? options.reportDirectory(source.path) : source.path;
    known.set(id, { directory, title: createOptions.title ?? null, archived: false, archiving: false });
    return handleFor(id, describeWorkspace(id));
  }

  return {
    paseo: { workspaces: { create, ref: (workspace) => handleFor(typeof workspace === "string" ? workspace : workspace.id, null) } },
    agents,
    calls,
    add(directory, title, addOptions = {}) {
      const id = newId();
      known.set(id, { directory, title, archived: addOptions.archived ?? false, archiving: addOptions.archiving ?? false });
      return id;
    },
    get: (id) => {
      const entry = known.get(id);
      return entry === undefined ? undefined : { ...entry };
    },
    fault(next) {
      faults = { ...faults, ...next };
    },
    count: (op) => calls.filter((call) => call.op === op).length,
  };
}

// ---------------------------------------------------------------------------------------------
// The turn-end hook and the timeline read (BT-5f/T-0192: EPI-2), typed by the SDK's own types. Behaviour from
// the agent.turn.after declaration (@getpaseo/plugin 0.19.1 server/lifecycle.d.ts) and from the T-0188 probe's
// reads (MEASURED on Paseo 0.19.1, orchestrator 2026-12-11): `refetch({ direction: "tail", limit: 1, wholeTurns:
// true })` answers every entry of the latest turn, each tool call once with its lifecycle collapsed into one
// entry; when a newer turn has started, the latest turn is that one, so an older turn id finds nothing; a
// canceled turn's pending tool calls come back with no turn id and the name "tool".
// BT-5f/T-0193: a tail read of `limit` N > 1 entries is modelled from the SDK's own comment (QUOTED, not measured:
// "Extends a tail or before page back to the start of the oldest turn it touches"): the last N entries, extended
// back to the first entry of the oldest turn they touch; hasOlder says whether any entry is older.

type HookPaseo = PluginHookContext["paseo"];
export type FakeTimelineHandle = ReturnType<HookPaseo["agents"]["ref"]>["timeline"];
export type FakeTimelineOptions = NonNullable<Parameters<FakeTimelineHandle["refetch"]>[0]>;
export type FakeTimelinePayload = Awaited<ReturnType<FakeTimelineHandle["refetch"]>>;
export type FakeTimelineEntry = FakeTimelinePayload["entries"][number];
export type FakeTimelineItem = FakeTimelineEntry["item"];
export type FakeTurnAfterPayload = PluginHookPayload<"agent.turn.after">;
export type FakeHookAgent = FakeTurnAfterPayload["agent"];

/** The item types AgentTimelineItem declares (@getpaseo/protocol 0.19.1 agent-types.d.ts). */
export const FAKE_TIMELINE_ITEM_TYPES = [
  "user_message",
  "assistant_message",
  "reasoning",
  "tool_call",
  "todo",
  "error",
  "notification",
  "compaction",
  "plugin",
  "provider_switch",
] as const;
const TIMELINE_DIRECTIONS = ["tail", "before", "after"];
const TIMELINE_OPTION_KEYS = ["direction", "cursor", "limit", "projection", "wholeTurns", "requestId"];

export interface FakeTimeline {
  /** The slice of the hook context's `paseo` the recorder uses. */
  paseo: { agents: { ref: (agent: string) => { timeline: Pick<FakeTimelineHandle, "refetch"> } } };
  /** Every refetch, in order. */
  readonly calls: { agentId: string; options: FakeTimelineOptions | undefined }[];
  /** A new turn of the session, holding these items: from now on it is the session's latest turn. */
  addTurn(agentId: string, turnId: string, items: readonly unknown[]): void;
  /** An entry with no turn id after the latest turn (a canceled turn's pending tool call, as measured). */
  addLooseEntry(agentId: string, item: unknown): void;
  /** The next refetch of this session rejects with `error`. */
  failNext(agentId: string, error: Error): void;
  /** The next refetch of this session answers with this payload error and no entries. */
  errorNext(agentId: string, message: string): void;
  /** The next refetch of this session waits until the returned function is called with an outcome. */
  holdNext(agentId: string): (outcome: "answer" | Error) => void;
}

function checkedItem(item: unknown): FakeTimelineItem {
  const type = typeof item === "object" && item !== null ? (item as { type?: unknown }).type : undefined;
  if (typeof type !== "string" || !(FAKE_TIMELINE_ITEM_TYPES as readonly string[]).includes(type)) {
    throw new Error("fake-paseo: Paseo sends no timeline item of type " + String(type));
  }
  return item as FakeTimelineItem;
}

/** A pending tool call of a canceled turn as the T-0188 probe read it: name "tool", no path, no turn id. */
export function fakeCanceledToolCall(callId: string): FakeTimelineItem {
  return { type: "tool_call", callId, name: "tool", status: "canceled", error: null, detail: { type: "unknown", input: null, output: null } };
}

export function createFakeTimeline(): FakeTimeline {
  const entries = new Map<string, FakeTimelineEntry[]>();
  const latestTurn = new Map<string, string>();
  const next = new Map<string, Error | { message: string } | Promise<"answer" | Error>>();
  const calls: FakeTimeline["calls"] = [];
  let seq = 0;

  const push = (agentId: string, item: unknown, turnId: string | undefined) => {
    const checked = checkedItem(item);
    seq += 1;
    const entry: FakeTimelineEntry = {
      provider: "claude",
      item: checked,
      ...(turnId === undefined ? {} : { turnId }),
      timestamp: new Date(Date.UTC(2026, 11, 11, 10, 0, seq)).toISOString(),
      seqStart: seq,
      seqEnd: seq,
      sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
      collapsed: checked.type === "tool_call" ? ["tool_lifecycle"] : [],
    };
    entries.set(agentId, [...(entries.get(agentId) ?? []), entry]);
  };

  /** tail, limit N > 1, whole turns: the last N entries and the rest of the oldest turn they touch. */
  const tailStart = (all: readonly FakeTimelineEntry[], limit: number): number => {
    const start = Math.max(0, all.length - limit);
    const turnId = all[start]?.turnId;
    return turnId === undefined ? start : all.findIndex((entry) => entry.turnId === turnId);
  };

  const answer = (agentId: string, options: FakeTimelineOptions | undefined, error: string | null): FakeTimelinePayload => {
    const all = entries.get(agentId) ?? [];
    const turn = latestTurn.get(agentId);
    // tail, limit 1, whole turns: the latest turn's entries and every entry after it.
    const found = turn === undefined ? -1 : all.findIndex((entry) => entry.turnId === turn);
    // A latest turn with no entry yet answers nothing: an older turn id then finds nothing.
    const firstOfTurn = options?.limit !== undefined && options.limit > 1 ? tailStart(all, options.limit) : found === -1 ? all.length : found;
    const kept = error !== null ? [] : all.slice(firstOfTurn);
    const first = kept[0]?.seqStart ?? 0;
    const last = kept.at(-1)?.seqEnd ?? 0;
    return {
      requestId: options?.requestId ?? "request-1",
      agentId,
      agent: null,
      direction: "tail",
      projection: "projected",
      epoch: "epoch-1",
      reset: false,
      staleCursor: false,
      gap: false,
      window: { minSeq: all[0]?.seqStart ?? 0, maxSeq: all.at(-1)?.seqEnd ?? 0, nextSeq: seq + 1 },
      startCursor: kept.length === 0 ? null : { epoch: "epoch-1", seq: first },
      endCursor: kept.length === 0 ? null : { epoch: "epoch-1", seq: last },
      hasOlder: firstOfTurn > 0,
      hasNewer: false,
      entries: kept,
      error,
    };
  };

  async function refetch(agentId: string, options?: FakeTimelineOptions): Promise<FakeTimelinePayload> {
    calls.push({ agentId, options: options === undefined ? undefined : structuredClone(options) });
    // The options Paseo's client type admits; anything else is a shape the plugin cannot send.
    for (const key of Object.keys(options ?? {})) {
      if (!TIMELINE_OPTION_KEYS.includes(key)) throw new Error("fake-paseo: refetch takes no option " + key);
    }
    if (options?.direction !== undefined && !TIMELINE_DIRECTIONS.includes(options.direction)) throw new Error("fake-paseo: no direction " + String(options.direction));
    if (options?.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1)) throw new Error("fake-paseo: limit must be a positive integer");
    if (options?.direction !== "tail" || options.limit === undefined || options.wholeTurns !== true) {
      throw new Error("fake-paseo: only the whole-turn tail read with a limit is modelled");
    }
    const planned = next.get(agentId);
    next.delete(agentId);
    if (planned instanceof Error) throw planned;
    if (planned instanceof Promise) {
      const outcome = await planned;
      if (outcome instanceof Error) throw outcome;
    } else if (planned !== undefined) {
      return answer(agentId, options, planned.message);
    }
    return answer(agentId, options, null);
  }

  return {
    paseo: { agents: { ref: (agentId: string) => ({ timeline: { refetch: (options?: FakeTimelineOptions) => refetch(agentId, options) } }) } },
    calls,
    addTurn(agentId, turnId, items) {
      if (typeof turnId !== "string" || turnId === "") throw new Error("fake-paseo: a turn id is a non-empty string");
      latestTurn.set(agentId, turnId);
      for (const item of items) push(agentId, item, turnId);
    },
    addLooseEntry(agentId, item) {
      push(agentId, item, undefined);
    },
    failNext(agentId, error) {
      next.set(agentId, error);
    },
    errorNext(agentId, message) {
      next.set(agentId, { message });
    },
    holdNext(agentId) {
      let release: (outcome: "answer" | Error) => void = () => {};
      next.set(agentId, new Promise<"answer" | Error>((resolve) => (release = resolve)));
      return (outcome) => release(outcome);
    },
  };
}

const HOOK_AGENT_KEYS = ["id", "workspaceId", "parentAgentId", "provider", "cwd", "title", "background", "metadata"];

/** An agent.turn.after payload with every field Paseo sends; refuses a key PluginHookAgent does not have. */
export function fakeTurnAfterPayload(agent: Partial<FakeHookAgent> & { id: string }, turnId: string | null, outcome: FakeTurnAfterPayload["outcome"] = { kind: "completed" }): FakeTurnAfterPayload {
  for (const key of Object.keys(agent)) {
    if (!HOOK_AGENT_KEYS.includes(key)) throw new Error("fake-paseo: Paseo's hook agent has no field " + key);
  }
  return {
    agent: { workspaceId: "workspace-1", parentAgentId: null, provider: "claude", cwd: "/work/elsewhere", title: "A chat", background: false, metadata: {}, ...agent },
    turnId,
    outcome,
  };
}
