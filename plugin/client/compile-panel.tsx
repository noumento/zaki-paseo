// Compile now on the Zaki screen (BT-2/T-0057: CMP-1, CMP-9): the button and one status line from
// the latest compile record. Every sentence comes from compile-view.ts. BT-5c/T-0146 (UI-20): on the status page
// it is one tile, the last update with a secondary Update now; it renders no run panel and no Markdown.
import { useRpc } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { latestCompileRpc, startCompileRpc } from "../shared/compile-rpc";
import { compileButton, compileStartLine, compileStatusLine } from "./compile-view";
import { UNREACHABLE_LINE, unreachableLine } from "./failure-lines";
import { latestRequestGate } from "./run-labels";
import { POLL_MS, type RunViewStyles } from "./run-view";
import type { SetupStatus } from "./setup-view";
import { withoutPaths } from "./status-labels";
import { Button } from "./ui/components";
import { deviceOffset } from "./ui/time";

const unreachable = unreachableLine;

type LatestCompile = Parameters<typeof compileStatusLine>[0];

export function CompilePanel(props: { setup: SetupStatus | null; styles: RunViewStyles & { card: object } }) {
  const { setup, styles } = props;
  const getLatest = useRpc(latestCompileRpc);
  const startCompile = useRpc(startCompileRpc);
  // The RPC callers are held in a ref so the effects below run once per mount.
  const rpc = useRef({ getLatest, startCompile });
  rpc.current = { getLatest, startCompile };

  const [latest, setLatest] = useState<LatestCompile>(null);
  const [latestError, setLatestError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [startLine, setStartLine] = useState<string | null>(null);

  // Nothing lands after the panel unmounts (it is remounted when the folder in use changes), and a
  // latest-compile answer lands only if no later request was sent.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const gate = useRef(latestRequestGate());

  const refresh = useCallback(() => {
    const token = gate.current.next();
    const current = () => alive.current && gate.current.isLatest(token);
    rpc.current.getLatest({}).then(
      (answer) => {
        if (!current()) return;
        setLatest(answer);
        setLatestError(null);
      },
      (error) => {
        if (current()) setLatestError(unreachable(error));
      },
    );
  }, []);

  useEffect(refresh, [refresh]);

  // Polling: only while the server says a compile is running, or a start is pending.
  const live = pending || (latest !== null && latest.ok && latest.running);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [live, refresh]);

  function pressCompile() {
    setPending(true);
    setStartLine(null);
    rpc.current
      .startCompile({})
      .then(
        (answer) => {
          if (alive.current) setStartLine(compileStartLine(answer));
        },
        () => {
          // T-0168 (Q2 ruling): never Paseo's error text.
          if (alive.current) setStartLine(UNREACHABLE_LINE);
        },
      )
      .finally(() => {
        if (!alive.current) return;
        setPending(false);
        refresh();
      });
  }

  const button = compileButton(latest !== null && latest.ok && latest.running, pending, setup);
  // UI-19: a failure to reach the plugin is server text too, so its paths are replaced like the rest.
  const status = latestError !== null ? withoutPaths(latestError) : compileStatusLine(latest, new Date(), deviceOffset);

  return (
    <View style={[styles.card, { gap: 8 }]}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text style={[styles.text, { flex: 1, minWidth: 200 }]}>{status}</Text>
        <Button label={button.label} accessibilityLabel="Update your brain now" disabled={button.disabled} onPress={pressCompile} />
      </View>
      {button.note !== null ? <Text style={styles.muted}>{button.note}</Text> : null}
      {startLine !== null ? <Text style={styles.text}>{withoutPaths(startLine)}</Text> : null}
    </View>
  );
}
