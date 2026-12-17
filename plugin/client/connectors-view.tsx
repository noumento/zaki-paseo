// BT-5b/T-0125 (SRC-3, SRC-4, SRC-8, SRC-9): his connectors on the Zaki screen. Find my connectors, one
// switch per connector, one card per open ask with Allow always and Don't allow, and his answers under each
// connector with a button that turns each the other way. ConnectorsPanel is first run's (T-0148 rebuilds it).
// BT-5c/T-0145 (UI-20): the status page's top half draws its cards and his tools from status-labels' model with
// AttentionCards, ToolRows and LookForTools. Every sentence comes from the labels modules, and every button's press
// is built there from its own card's or row's value (cardPresses, rowPresses): these views only call it. All text is plain
// <Text>: nothing here is rendered as Markdown. The screen owns the connectors.list answer and reloads it after
// every call these panels make (onChanged).
import { useRpc } from "@getpaseo/plugin/client";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Switch, Text, View } from "react-native";
import { connectorsFindStartRpc, connectorsFindStatusRpc, connectorsRuleRpc, connectorsSwitchRpc } from "../shared/connectors-rpc";
import {
  ALLOW_LABEL,
  ANSWERS_HEADING,
  CARDS_HEADING,
  CONNECTORS_HEADING,
  type ConnectorsList,
  connectorRows,
  connectorsLines,
  type FindStatus,
  findButton,
  findLines,
  findStartLine,
  NEVER_LABEL,
  type RuleRequest,
  ruleResultLine,
  rulingGroups,
  type SwitchRequest,
  switchResultLine,
} from "./connectors-labels";
import { unreachableLine } from "./failure-lines";
import { latestRequestGate } from "./run-labels";
import type { RunViewStyles } from "./run-view";
import { askCardPresses, type PressableCard, type PressableRow } from "./status-labels";
import { Button, Row, SectionHeader, StateDot, useLook } from "./ui/components";
import type { DotTone } from "./ui/look";
import { deviceOffset } from "./ui/time";

/** How often the panel asks for the find's status while a find is going. */
export const FIND_POLL_MS = 3000;

export interface ConnectorsViewStyles extends RunViewStyles {
  card: object;
}

const unreachable = unreachableLine;

function PanelButton(props: { label: string; a11y: string; disabled: boolean; onPress: () => void }) {
  return <Button label={props.label} accessibilityLabel={props.a11y} disabled={props.disabled} onPress={props.onPress} />;
}

/**
 * The connectors calls a panel makes: the last find and its polling, Find my connectors, and the switch and
 * answer calls. Each press sends the request it is handed, unchanged, then reads the connectors list again.
 */
export function useConnectorCalls(onChanged: () => void) {
  const getFindStatus = useRpc(connectorsFindStatusRpc);
  const startFind = useRpc(connectorsFindStartRpc);
  const switchConnector = useRpc(connectorsSwitchRpc);
  const rule = useRpc(connectorsRuleRpc);
  const rpc = useRef({ getFindStatus, startFind, switchConnector, rule, onChanged });
  rpc.current = { getFindStatus, startFind, switchConnector, rule, onChanged };

  const [find, setFind] = useState<FindStatus | null>(null);
  const [findError, setFindError] = useState<string | null>(null);
  const [findPending, setFindPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resultLine, setResultLine] = useState<string | null>(null);
  // BT-5d/T-0178: the request number of the find-status answer that landed last, so first run can tell an answer
  // to the request it sent when step 2 came on screen (refreshFind returns that request's number).
  const [findAnswered, setFindAnswered] = useState<number | null>(null);

  // Nothing lands after the panel unmounts, and a find-status answer lands only if no later request was sent.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const findGate = useRef(latestRequestGate());

  const refreshFind = useCallback((): number => {
    const token = findGate.current.next();
    const current = () => alive.current && findGate.current.isLatest(token);
    rpc.current.getFindStatus({}).then(
      (answer) => {
        if (!current()) return;
        setFind(answer);
        setFindError(null);
        setFindAnswered(token);
      },
      (error) => {
        if (current()) setFindError(unreachable(error));
      },
    );
    return token;
  }, []);
  useEffect(() => {
    refreshFind();
  }, [refreshFind]);

  // Polling only while a find runs or its start is pending; the list of connectors is read again when it ends.
  const finding = findPending || (find !== null && find.ok && find.running);
  const wasFinding = useRef(false);
  useEffect(() => {
    if (wasFinding.current && !finding) rpc.current.onChanged();
    wasFinding.current = finding;
    if (!finding) return;
    const timer = setInterval(refreshFind, FIND_POLL_MS);
    return () => clearInterval(timer);
  }, [finding, refreshFind]);

  function pressFind() {
    setFindPending(true);
    setResultLine(null);
    rpc.current
      .startFind({})
      .then(
        (answer) => {
          if (alive.current) setResultLine(findStartLine(answer));
        },
        (error) => {
          if (alive.current) setResultLine(unreachable(error));
        },
      )
      .finally(() => {
        if (!alive.current) return;
        setFindPending(false);
        refreshFind();
      });
  }

  /** Runs one switch or answer call with the request its own row built, then reads the list again. */
  function send<T>(call: () => Promise<T>, line: (answer: T) => string | null) {
    setBusy(true);
    setResultLine(null);
    call()
      .then(
        (answer) => {
          if (alive.current) setResultLine(line(answer));
        },
        (error) => {
          if (alive.current) setResultLine(unreachable(error));
        },
      )
      .finally(() => {
        if (!alive.current) return;
        setBusy(false);
        rpc.current.onChanged();
      });
  }
  const pressSwitch = (request: SwitchRequest) => send(() => rpc.current.switchConnector(request), switchResultLine);
  const pressRule = (request: RuleRequest) => send(() => rpc.current.rule(request), ruleResultLine);

  return { find, findError, findPending, findAnswered, busy, resultLine, refreshFind, pressFind, pressSwitch, pressRule };
}

/**
 * First run's panel. `tone` gives the dot beside a tool from its server name and whether it is switched on;
 * `detail` gives what is shown under a switched-on tool (its progress).
 */
export function ConnectorsPanel(props: {
  list: ConnectorsList | null;
  listError: string | null;
  onChanged: () => void;
  styles: ConnectorsViewStyles;
  tone: (server: string, on: boolean) => DotTone;
  detail: (server: string) => ReactNode;
}) {
  const { list, listError, onChanged, styles, tone, detail } = props;
  const { find, findError, findPending, busy, resultLine, pressFind, pressSwitch, pressRule } = useConnectorCalls(onChanged);

  const switchButton = (request: SwitchRequest | null, label: string | null, key: string) =>
    request !== null && label !== null ? <PanelButton label={label} a11y={label + ": " + key} disabled={busy} onPress={() => pressSwitch(request)} /> : null;
  const changeButton = (request: RuleRequest | null, label: string | null, key: string) =>
    request !== null && label !== null ? <PanelButton label={label} a11y={label + ": " + key} disabled={busy} onPress={() => pressRule(request)} /> : null;

  const button = findButton(find, findPending);
  const headLines = [...(listError !== null ? [listError] : connectorsLines(list)), ...(findError !== null ? [findError] : findLines(find, new Date(), deviceOffset))];
  const rows = connectorRows(list, find);
  const on = new Set(list !== null && list.ok && list.connectors.status === "valid" ? list.connectors.switchedOn : []);
  const cards = askCardPresses(list, pressRule);
  const groups = rulingGroups(list);

  return (
    <View style={{ gap: 8 }}>
      {cards.length > 0 ? <SectionHeader title={CARDS_HEADING} count={cards.length} /> : null}
      {cards.map((card) => (
        <View key={card.key} style={styles.card}>
          <Text style={styles.text}>{card.sentence}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <PanelButton label={ALLOW_LABEL} a11y={ALLOW_LABEL + ": " + card.key} disabled={busy} onPress={card.pressAllow} />
            <PanelButton label={NEVER_LABEL} a11y={NEVER_LABEL + ": " + card.key} disabled={busy} onPress={card.pressNever} />
          </View>
        </View>
      ))}
      <SectionHeader title={CONNECTORS_HEADING} />
      {headLines.map((line, i) => (
        <Text key={"head|" + i} style={styles.text}>
          {line}
        </Text>
      ))}
      {resultLine !== null ? <Text style={styles.text}>{resultLine}</Text> : null}
      {rows.map((row) => (
        <View key={row.key} style={styles.card}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <StateDot tone={tone(row.key, on.has(row.key))} />
            <Text style={styles.heading}>{row.line}</Text>
            {switchButton(row.request, row.label, row.key)}
          </View>
          {on.has(row.key) ? detail(row.key) : null}
        </View>
      ))}
      <PanelButton label={button.label} a11y="Find my connectors" disabled={button.disabled} onPress={pressFind} />
      {groups.length > 0 ? <SectionHeader title={ANSWERS_HEADING} /> : null}
      {groups.map((group) => (
        <View key={group.key} style={{ gap: 4 }}>
          <Text style={styles.text}>{group.name}</Text>
          {group.rows.map((row) => (
            <View key={row.key} style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <Text style={styles.muted}>{row.line}</Text>
              {changeButton(row.request, row.label, row.key)}
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

/**
 * BT-5c/T-0145 (UI-20): the cards that need him, in the model's order. Each button calls the press cardPresses
 * built from its own card: the folder action, the ask's two answers, or the failing tool's switch and read.
 */
export function AttentionCards(props: {
  cards: readonly PressableCard[];
  busy: boolean;
  styles: ConnectorsViewStyles;
  /** Whether Try again is off for this failing card (its tool is being read, or the folder is not set up). */
  tryAgainDisabled: (card: Extract<PressableCard, { kind: "failing" }>) => boolean;
}) {
  const { styles, busy } = props;
  return (
    <View style={{ gap: 12 }}>
      {props.cards.map((card) => (
        <View key={card.kind + "|" + card.key} style={styles.card}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <StateDot tone={card.kind === "folder" && card.action.kind === "check" ? "danger" : card.kind === "failing" ? "danger" : "warning"} />
            <Text style={styles.heading}>{card.title}</Text>
          </View>
          {card.lines.map((line, i) => (
            <Text key={i} style={styles.text}>
              {line}
            </Text>
          ))}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {card.kind === "folder" ? (
              <Button
                variant={card.action.kind === "setup" ? "primary" : "secondary"}
                label={card.action.label}
                accessibilityLabel={card.action.a11y}
                disabled={card.action.disabled}
                onPress={card.press}
              />
            ) : null}
            {card.kind === "ask" ? (
              <>
                <Button variant="primary" label={ALLOW_LABEL} accessibilityLabel={ALLOW_LABEL + ": " + card.key} disabled={busy} onPress={card.pressAllow} />
                <Button label={NEVER_LABEL} accessibilityLabel={NEVER_LABEL + ": " + card.key} disabled={busy} onPress={card.pressNever} />
              </>
            ) : null}
            {card.kind === "failing" ? (
              <>
                <Button label="Switch it off" accessibilityLabel={"Switch it off: " + card.key} disabled={busy} onPress={card.pressSwitchOff} />
                <Button label="Try again" accessibilityLabel={"Try again: " + card.key} disabled={props.tryAgainDisabled(card)} onPress={card.pressTryAgain} />
              </>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}

/** The letter beside a tool's name. */
function Letter(props: { letter: string }) {
  const look = useLook();
  return (
    <View style={{ width: 28, height: 28, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: look.colors.surface2 }}>
      <Text style={{ color: look.colors.foregroundMuted, fontWeight: "600" }}>{props.letter}</Text>
    </View>
  );
}

/**
 * BT-5c/T-0145 (UI-20, SRC-3, SRC-9): his tools as rows (a letter, the name, one status line, a dot and a switch),
 * each opening in place to its reads, its answers with a way to change each, and Read now (`readNow`, which the
 * page draws, as it owns the reads). The switch, Read now and each Change call the presses rowPresses built from
 * the row's own server, source and answers.
 */
export function ToolRows(props: {
  rows: readonly PressableRow[];
  busy: boolean;
  styles: ConnectorsViewStyles;
  readNow: (row: PressableRow) => ReactNode;
}) {
  const { styles, busy } = props;
  const look = useLook();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <View style={{ gap: 4 }}>
      {props.rows.map((row) => {
        const expanded = open === row.key;
        const pressSwitch = row.pressSwitch;
        return (
          <View key={row.key} style={{ gap: 8, borderTopWidth: 1, borderColor: look.colors.border, paddingVertical: 4 }}>
            <Row
              title={row.name}
              subtitle={row.line}
              accessibilityLabel={(expanded ? "Close " : "Open ") + row.name + ". " + row.line}
              selected={expanded}
              onPress={() => setOpen(expanded ? null : row.key)}
              leading={
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <StateDot tone={row.tone} />
                  <Letter letter={row.letter} />
                </View>
              }
              trailing={
                pressSwitch !== null && row.switchLabel !== null ? (
                  <Switch
                    value={row.on}
                    disabled={busy}
                    accessibilityLabel={row.switchLabel + ": " + row.key}
                    trackColor={{ true: look.colors.statusSuccess, false: look.colors.border }}
                    onValueChange={pressSwitch}
                  />
                ) : undefined
              }
            />
            {expanded ? (
              <View style={{ gap: 8, paddingLeft: 48, paddingBottom: 8 }}>
                {row.detail.map((line, i) => (
                  <Text key={i} style={i === 0 ? styles.text : styles.muted}>
                    {line}
                  </Text>
                ))}
                {row.rulings.length > 0 ? <Text style={styles.text}>What Zaki may use in {row.name}:</Text> : null}
                {row.rulings.map((ruling) => {
                  const change = ruling.press;
                  return (
                    <View key={ruling.key} style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                      <Text style={styles.muted}>{ruling.line}</Text>
                      {change !== null && ruling.label !== null ? (
                        <PanelButton label={ruling.label} a11y={ruling.label + ": " + ruling.key} disabled={busy} onPress={change} />
                      ) : null}
                    </View>
                  );
                })}
                {props.readNow(row)}
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

/** BT-5c/T-0145 (UI-20, SRC-3): the way to look for newly connected tools (the existing find call). */
export function LookForTools(props: { lines: readonly string[]; disabled: boolean; finding: boolean; onPress: () => void; styles: ConnectorsViewStyles }) {
  const { styles } = props;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <Text style={styles.muted}>Connected a new tool in Claude?</Text>
        <Button label={props.finding ? "Looking..." : "Look for new tools"} disabled={props.disabled} onPress={props.onPress} />
      </View>
      {props.lines.map((line, i) => (
        <Text key={i} style={styles.muted}>
          {line}
        </Text>
      ))}
    </View>
  );
}
