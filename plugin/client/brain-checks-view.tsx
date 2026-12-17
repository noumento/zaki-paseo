// BT-5c/T-0138 (BRV-3, UI-12) and BT-5c/T-0146 (UI-20, UI-19): his brain on the status page. The page count and
// when it was checked, the last update (the tile the page hands in), each brain check as one sentence with a button
// that opens its pages in the Brain tab by kind and page name, the plain lines, the pointer to That's wrong and the
// Suggest entry the page hands in. Every sentence comes from status-labels' brainChecksSections and every page press
// from brain-labels' checkPresses. Everything is plain Text: no Zaki file is rendered as Markdown. It reads when it
// is shown, and again each time the page is shown, never on a timer. Keyed on the folder in use by its parent.
import { useRpc } from "@getpaseo/plugin/client";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { brainDuplicatesReadRpc, brainHealthRpc, type BrainHealthOutput, type BrainPageReadOutput, brainPagesListRpc, type BrainPagesListOutput, brainTypesListRpc, type BrainTypesListOutput } from "../shared/brain-rpc";
import { latestCompileRpc, type LatestCompileOutput } from "../shared/compile-rpc";
import { checkPresses, type PressableCheck } from "./brain-labels";
import { unreachableLine } from "./failure-lines";
import { latestRequestGate } from "./run-labels";
import type { RunViewStyles } from "./run-view";
import { brainChecksSections } from "./status-labels";
import { Button, SectionHeader } from "./ui/components";
import { deviceOffset } from "./ui/time";

const unreachable = unreachableLine;

interface Answer<T> {
  value: T | null;
  error: string | null;
}
const NONE = { value: null, error: null };

export function BrainChecksPanel(props: {
  styles: RunViewStyles & { card: object };
  /** False while the status page is hidden: it reads when it becomes shown. Absent means shown. */
  visible?: boolean;
  onOpenPage: (type: string, name: string, title: string) => void;
  update: ReactNode;
  suggest: ReactNode;
}) {
  const { styles } = props;
  const visible = props.visible !== false;
  const getLatest = useRpc(latestCompileRpc);
  const getHealth = useRpc(brainHealthRpc);
  const readDuplicates = useRpc(brainDuplicatesReadRpc);
  const listTypes = useRpc(brainTypesListRpc);
  const listPages = useRpc(brainPagesListRpc);
  const rpc = useRef({ getLatest, getHealth, readDuplicates, listTypes, listPages, onOpenPage: props.onOpenPage });
  rpc.current = { getLatest, getHealth, readDuplicates, listTypes, listPages, onOpenPage: props.onOpenPage };

  const [latest, setLatest] = useState<Answer<LatestCompileOutput>>(NONE);
  const [health, setHealth] = useState<Answer<BrainHealthOutput>>(NONE);
  const [duplicates, setDuplicates] = useState<Answer<BrainPageReadOutput>>(NONE);
  const [types, setTypes] = useState<BrainTypesListOutput | null>(null);
  const [lists, setLists] = useState<ReadonlyMap<string, BrainPagesListOutput>>(new Map());
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());

  // Nothing lands after the panel unmounts, and only the newest refresh's answers land.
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
    setLatest(NONE);
    setHealth(NONE);
    setDuplicates(NONE);
    setTypes(null);
    setLists(new Map());
    function land<T>(call: Promise<T>, set: (answer: Answer<T>) => void) {
      call.then(
        (value) => {
          if (current()) set({ value, error: null });
        },
        (error) => {
          if (current()) set({ value: null, error: unreachable(error) });
        },
      );
    }
    land(rpc.current.getLatest({}), setLatest);
    land(rpc.current.getHealth({}), setHealth);
    land(rpc.current.readDuplicates({}), setDuplicates);
    // The kinds and their lists give the page count and the pages' titles; a failed read leaves the count out.
    rpc.current.listTypes({}).then(
      (answer) => {
        if (!current()) return;
        setTypes(answer);
        if (!answer.ok) return;
        for (const type of answer.types) {
          rpc.current.listPages({ type: type.id }).then(
            (list) => {
              if (current()) setLists((before) => new Map(before).set(type.id, list));
            },
            () => undefined,
          );
        }
      },
      () => undefined,
    );
  }, []);

  // UI-20 ruling: reads when the page is shown (on open and each time it is shown again), never in a poll loop.
  useEffect(() => {
    if (visible) refresh();
  }, [visible, refresh]);

  const model = brainChecksSections(
    {
      latestCompile: latest.value,
      latestCompileError: latest.error,
      health: health.value,
      healthError: health.error,
      duplicates: duplicates.value,
      duplicatesError: duplicates.error,
      types,
      lists,
    },
    new Date(),
    deviceOffset,
  );
  const checks = checkPresses(model.checks, (type, name, title) => rpc.current.onOpenPage(type, name, title));

  function CheckRow(check: PressableCheck) {
    const open = shown.has(check.key);
    const single = check.pages.length === 1 ? check.pages[0].press : null;
    const toggle = () =>
      setShown((before) => {
        const after = new Set(before);
        if (after.has(check.key)) after.delete(check.key);
        else after.add(check.key);
        return after;
      });
    return (
      <View key={check.key} style={[styles.card, { gap: 8 }]}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Text style={[styles.text, { flex: 1, minWidth: 200 }]}>{check.sentence}</Text>
          {check.button !== null ? <Button label={open && single === null ? "Hide" : check.button} accessibilityLabel={check.sentence} onPress={single ?? toggle} /> : null}
        </View>
        {open && single === null ? (
          <View style={{ gap: 4, alignItems: "flex-start" }}>
            {check.pages.map((target) => (
              <Button key={target.type + "/" + target.name} variant="quiet" label={target.title} accessibilityLabel={"Open " + target.title} onPress={target.press} />
            ))}
            {check.more > 0 ? <Text style={styles.muted}>{"And " + check.more + " more."}</Text> : null}
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <SectionHeader title="Your brain" />
        {model.head !== null ? <Text style={styles.muted}>{model.head}</Text> : null}
      </View>
      {props.update}
      {checks.map(CheckRow)}
      {model.lines.map((line, i) => (
        <Text key={"line|" + i} style={styles.text}>
          {line}
        </Text>
      ))}
      <Text style={styles.muted}>{model.pointer}</Text>
      {props.suggest}
      <View style={{ alignItems: "flex-start" }}>
        <Button variant="quiet" label="Check again" accessibilityLabel="Check the brain again" onPress={refresh} />
      </View>
    </View>
  );
}
