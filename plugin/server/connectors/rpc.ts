// BT-5b/T-0121 (SRC-4, SRC-5, SRC-9, SRC-11): the connectors.list, connectors.switch and connectors.rule
// handlers. Each parses its input with its contract's schema whatever the caller's type says, before the
// settings or any file is read; then it resolves the Zaki folder and the settings' source list (read only for
// the one-time seed, SRC-5) and hands over to the store. Refusals go out with their fixed sentences. Nothing
// here writes a Claude Code settings file (SRC-11): the store writes only the two connector files.
import { ASKS_UNREADABLE, CONNECTORS_UNREADABLE, openAsks } from "../../shared/connectors";
import {
  CONNECTOR_REFUSALS,
  type ConnectorRefusalReason,
  type ConnectorsListOutput,
  connectorsListRpc,
  type ConnectorsRuleOutput,
  connectorsRuleRpc,
  type ConnectorsSwitchOutput,
  connectorsSwitchRpc,
} from "../../shared/connectors-rpc";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { readZakiSettings } from "../settings";
import { type ConnectorsStoreDeps, loadConnectors, nodeConnectorsDeps, readAsks, setRuling, setSwitch } from "./store";

const settingsInvalid = { ok: false as const, reason: "settings-invalid" as const };
type Refusal<R extends ConnectorRefusalReason> = { [K in R]: { ok: false; reason: K; message: (typeof CONNECTOR_REFUSALS)[K] } }[R];
/** The refusal for one reason, typed per reason so a union of reasons gives a union of refusals. */
const refuse = <R extends ConnectorRefusalReason>(reason: R): Refusal<R> => ({ ok: false, reason, message: CONNECTOR_REFUSALS[reason] }) as Refusal<R>;

/** The Zaki folder and the settings' source list, or null when either cannot be had. */
async function resolve(deps: ReadNoteHandlerDeps): Promise<{ root: string; sources: readonly string[] } | null> {
  const read = await readZakiSettings(deps.settings);
  if (!read.ok) return null;
  const resolved = await deps.resolveFolder(read.settings.folder);
  if (!resolved.ok) return null;
  return { root: resolved.folder, sources: read.settings.sources };
}

/** The three connector calls. */
export function createConnectorHandlers(handlerDeps: ReadNoteHandlerDeps, deps: ConnectorsStoreDeps = nodeConnectorsDeps) {
  return {
    list: async (input: unknown): Promise<ConnectorsListOutput> => {
      connectorsListRpc.input.parse(input);
      const at = await resolve(handlerDeps);
      if (at === null) return settingsInvalid;
      const connectors = await loadConnectors(at.root, at.sources, deps);
      const asks = await readAsks(at.root, deps.fs);
      // An ask is open only while its tool has no ruling; with no usable connectors file, none is shown.
      const open = connectors.status === "valid" && asks.status === "valid" ? openAsks(asks.asks, connectors.rulings) : [];
      return {
        ok: true,
        connectors: { ...connectors, message: connectors.status === "valid" ? null : CONNECTORS_UNREADABLE },
        asks: { status: asks.status, message: asks.status === "valid" ? null : ASKS_UNREADABLE, open },
      };
    },
    switch: async (input: unknown): Promise<ConnectorsSwitchOutput> => {
      const { server, on } = connectorsSwitchRpc.input.parse(input);
      const at = await resolve(handlerDeps);
      if (at === null) return settingsInvalid;
      const result = await setSwitch(at.root, at.sources, server, on, deps);
      return result.ok ? result : refuse(result.reason);
    },
    rule: async (input: unknown): Promise<ConnectorsRuleOutput> => {
      const { tool, answer } = connectorsRuleRpc.input.parse(input);
      const at = await resolve(handlerDeps);
      if (at === null) return settingsInvalid;
      const result = await setRuling(at.root, at.sources, tool, answer, deps);
      if (result.ok) return result;
      // The schema already refused a name outside the full form; a store refusal of one is reported as not asked.
      return refuse(result.reason === "bad-name" ? "not-asked" : result.reason);
    },
  };
}
