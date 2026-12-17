// BT-5b/T-0121 (SRC-3's switch, SRC-4, SRC-9): the three calls the Zaki screen makes about his connectors.
// Each handler parses its input with these schemas before it reads any file. Refusals carry fixed sentences
// the screen shows exactly as sent. Imported by server and client, so this module imports neither Node nor
// React Native.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { ASKS_UNREADABLE, connectorAskSchema, CONNECTORS_UNREADABLE, fullToolNameSchema, RULING_ANSWERS, rulingSchema, serverNameSchema } from "./connectors";
import { runIdSchema } from "./gather";

/** Fixed refusal sentences: what happened, and what he can do. */
export const CONNECTOR_REFUSALS = {
  "connectors-unreadable": CONNECTORS_UNREADABLE,
  "asks-unreadable": ASKS_UNREADABLE,
  "bad-source-id":
    "Zaki cannot switch this tool on, because its name is too long or matches a folder name Zaki or Windows keeps for itself. Nothing was changed.",
  "source-id-collision":
    "Zaki cannot switch this tool on, because another tool that is on has a name Zaki would keep in the same place. Switch that one off first. Nothing was changed.",
  "changing-tool": "Zaki never lets a background job use a tool that changes things, so this answer cannot be saved. Nothing was changed.",
  "not-switched-on": "This tool is switched off. Switch it on first, then answer. Nothing was changed.",
  "not-asked": "No question is waiting about this tool, so there is nothing to answer. Nothing was changed.",
  full: "Zaki has no room left in the file where it keeps your answers about your tools, so this change was not saved. Nothing was changed.",
  unwritable: "Zaki could not save your change in the Zaki folder. Nothing was changed. Try again.",
} as const;
export type ConnectorRefusalReason = keyof typeof CONNECTOR_REFUSALS;
const connectorRefusal = <R extends ConnectorRefusalReason>(reason: R) =>
  z.strictObject({ ok: z.literal(false), reason: z.literal(reason), message: z.literal(CONNECTOR_REFUSALS[reason]) });
const settingsInvalid = z.strictObject({ ok: z.literal(false), reason: z.literal("settings-invalid") });
const fileStatus = z.enum(["valid", "unreadable"]);

export const connectorsListRpc = defineRpc({
  name: "connectors.list",
  input: z.strictObject({}),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      /** Both lists are empty unless the status is valid; `message` is the fixed sentence when it is not. */
      connectors: z.strictObject({ status: fileStatus, message: z.string().min(1).nullable(), switchedOn: z.array(serverNameSchema), rulings: z.array(rulingSchema) }),
      /** The open asks only (asks whose tool has no ruling); empty when either file cannot be read. */
      asks: z.strictObject({ status: fileStatus, message: z.string().min(1).nullable(), open: z.array(connectorAskSchema) }),
    }),
    settingsInvalid,
  ]),
});

export const connectorsSwitchRpc = defineRpc({
  name: "connectors.switch",
  input: z.strictObject({ server: serverNameSchema, on: z.boolean() }),
  output: z.union([
    z.strictObject({ ok: z.literal(true), switchedOn: z.array(serverNameSchema) }),
    connectorRefusal("connectors-unreadable"),
    connectorRefusal("bad-source-id"),
    connectorRefusal("source-id-collision"),
    connectorRefusal("full"),
    connectorRefusal("unwritable"),
    settingsInvalid,
  ]),
});

export const connectorsRuleRpc = defineRpc({
  name: "connectors.rule",
  input: z.strictObject({ tool: fullToolNameSchema, answer: z.enum(RULING_ANSWERS) }),
  output: z.union([
    /** `askRemoved` is false when the ruling was saved but its ask could not be removed; the ask is no longer open. */
    z.strictObject({ ok: z.literal(true), ruling: rulingSchema, askRemoved: z.boolean() }),
    connectorRefusal("changing-tool"),
    connectorRefusal("not-switched-on"),
    connectorRefusal("not-asked"),
    connectorRefusal("connectors-unreadable"),
    connectorRefusal("asks-unreadable"),
    connectorRefusal("full"),
    connectorRefusal("unwritable"),
    settingsInvalid,
  ]),
});

export type ConnectorsListOutput = z.output<typeof connectorsListRpc.output>;
export type ConnectorsSwitchOutput = z.output<typeof connectorsSwitchRpc.output>;
export type ConnectorsRuleOutput = z.output<typeof connectorsRuleRpc.output>;

// BT-5b/T-0124 (SRC-2, SRC-3): finding the connectors a session on his login can see. A find starts a short
// background session that writes one result file; the plugin keeps at most MAX_FOUND_CONNECTORS server names
// from it in state/connectors-found.json. The list only shows switches: a find never switches a connector on
// and never allows a tool.

/** The most server names a find keeps. */
export const MAX_FOUND_CONNECTORS = 30;
/** Why a found connector cannot be switched on (SRC-2), as the screen shows it. */
export const FOUND_REFUSALS = {
  "bad-source-id": "Zaki cannot use this tool, because its name is too long or matches a folder name Zaki or Windows keeps for itself.",
  "source-id-collision": "Zaki cannot use this tool, because another tool in this list has a name Zaki would keep in the same place.",
} as const;
export const FOUND_UNREADABLE =
  "Zaki cannot read the file where it keeps the list of your tools. Press Look for new tools to make it again.";
const foundRefusal = z.enum(["bad-source-id", "source-id-collision"]);
export const foundConnectorSchema = z.strictObject({
  server: serverNameSchema,
  /** Null exactly when the connector is refused as bad-source-id. */
  sourceId: z.string().min(1).nullable(),
  refused: z.strictObject({ reason: foundRefusal, message: z.string().min(1) }).nullable(),
});
export type FoundConnector = z.output<typeof foundConnectorSchema>;
export const findRunSchema = z
  .strictObject({
    runId: runIdSchema,
    status: z.enum(["running", "succeeded", "failed", "timed_out"]),
    /** Non-null exactly for a failed or timed-out find. */
    reason: z.string().min(1).nullable(),
  })
  .refine((run) => (run.status === "failed" || run.status === "timed_out") === (run.reason !== null));
export type FindRun = z.output<typeof findRunSchema>;

export const connectorsFindStartRpc = defineRpc({
  name: "connectors.find.start",
  input: z.strictObject({}),
  output: z.discriminatedUnion("ok", [
    /** `started` is false when a find was already running; `runId` is then that find's. */
    z.strictObject({ ok: z.literal(true), runId: runIdSchema, started: z.boolean() }),
    z.strictObject({ ok: z.literal(false), message: z.string().min(1) }),
  ]),
});

export const connectorsFindStatusRpc = defineRpc({
  name: "connectors.find.status",
  input: z.strictObject({}),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      running: z.boolean(),
      /** This plugin process's latest find, kept in memory only. */
      last: findRunSchema.nullable(),
      found: z.strictObject({
        /** none: no find has been kept yet. */
        status: z.enum(["valid", "none", "unreadable"]),
        message: z.string().min(1).nullable(),
        foundAt: z.iso.datetime().nullable(),
        servers: z.array(foundConnectorSchema).max(MAX_FOUND_CONNECTORS),
      }),
    }),
    settingsInvalid,
  ]),
});

export type ConnectorsFindStartOutput = z.output<typeof connectorsFindStartRpc.output>;
export type ConnectorsFindStatusOutput = z.output<typeof connectorsFindStatusRpc.output>;
