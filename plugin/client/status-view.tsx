// BT-5c/T-0138 (UI-12) and BT-5c/T-0145 (UI-20, UI-19): the status page "How Zaki keeps up". The top half is
// status-labels' one model: the state line with its dot, what Zaki does, the cards that need him (Zaki's folder,
// each open tool ask, each failing tool), his tools as rows that open in place, Read all now and Look for new
// tools. BT-5c/T-0146 (UI-20, UI-19, SET-4): then his brain (page count and when it was checked, the last update with
// Update now, each check as a sentence opening its pages in the Brain tab, That's wrong, Suggest kinds of page), and
// beside them a column: what Zaki did today (T-0147, UI-21, did-today-labels), the schedule with the keep-running advice (SCH-4,
// SCH-6) and the settings summary with the folder in use, named without a path (status-labels' sideModel). The page
// holds schedule.state and each switched-on tool's latest run; the screen hands it the connectors list, setup and
// the settings. Keyed on the folder in use by its parent.
import { useRpc } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { latestRunRpc, startGatherRpc } from "../shared/gather-rpc";
import { runsTodayRpc } from "../shared/runs-rpc";
import { scheduleStateRpc, type ScheduleStateOutput } from "../shared/schedule-rpc";
import { latestLearningRpc, startLearningRpc } from "../shared/learning-rpc";
import { SUGGEST_KINDS_LABEL } from "./brain-labels";
import { BrainChecksPanel } from "./brain-checks-view";
import { CompilePanel } from "./compile-panel";
import { connectorsLines, type ConnectorsList, findButton } from "./connectors-labels";
import { DID_TODAY_TIME_STYLE, didTodayModel, type DidTodayState, todayOffset } from "./did-today-labels";
import { AttentionCards, type ConnectorsViewStyles, LookForTools, ToolRows, useConnectorCalls } from "./connectors-view";
import { UNREACHABLE_LINE, unreachableLine } from "./failure-lines";
import { LearnsFrom } from "./learns-from-view";
import { MeList } from "./me-card";
import { OnboardingPanel } from "./onboarding-strip";
import type { StripStyles } from "./proposals-strip";
import { gatherButton, latestRequestGate, type LatestRun, startResultLine } from "./run-labels";
import { type GatherSource, POLL_MS, ReadItems } from "./run-view";
import type { SetupStatus } from "./setup-view";
import { cardPresses, type LearningRead, learnNowLine, pageNeeds, type PressableRow, readAllPress, rowPresses, type SettingsRead, sideModel, type StatusInput, type StatusSends, statusTopModel } from "./status-labels";
import type { PageNeeds } from "./today-labels";
import { Button, Column, Columns, SectionHeader, StateDot } from "./ui/components";
import { deviceOffset } from "./ui/time";

const unreachable = unreachableLine;

export interface StatusViewProps {
  folder: string;
  list: ConnectorsList | null;
  listError: string | null;
  onConnectorsChanged: () => void;
  setup: SetupStatus | null;
  /** The folder check's own failure (it could not reach the plugin), or null. */
  setupError: string | null;
  setupRunning: boolean;
  setupRunLine: string | null;
  onSetUp: () => void;
  /** Runs the folder check again, without Set up. */
  onCheckAgain: () => void;
  /** The settings as Paseo answered them; the summary names the folder IN USE (`folder`), never the setting (SET-4). */
  settings: SettingsRead;
  openSettings: () => void;
  /** UI-20: opens a page a brain check names in the Brain tab, by kind and page name. */
  onOpenBrainPage: (type: string, name: string, title: string) => void;
  /** False while the status page is hidden; the brain checks read when it is shown. Absent means shown. */
  visible?: boolean;
  onTypesChanged: () => void;
  /** BT-5c/T-0145 (UI-25): what the page's cards say needs him, for the status beside the tabs and Today's line. */
  onNeeds?: (needs: PageNeeds) => void;
  styles: ConnectorsViewStyles & StripStyles;
}

export function StatusView(props: StatusViewProps) {
  const { folder, list, listError, setup, styles } = props;
  const getSchedule = useRpc(scheduleStateRpc);
  const getLatest = useRpc(latestRunRpc);
  const startGather = useRpc(startGatherRpc);
  const rpc = useRef({ getSchedule, getLatest, startGather, onConnectorsChanged: props.onConnectorsChanged, onNeeds: props.onNeeds });
  rpc.current = { getSchedule, getLatest, startGather, onConnectorsChanged: props.onConnectorsChanged, onNeeds: props.onNeeds };
  const [schedule, setSchedule] = useState<{ answer: ScheduleStateOutput | null; error: string | null }>({ answer: null, error: null });
  const [latest, setLatest] = useState<ReadonlyMap<string, LatestRun>>(new Map());
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [readLine, setReadLine] = useState<string | null>(null);
  const calls = useConnectorCalls(props.onConnectorsChanged);

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const gate = useRef(latestRequestGate());
  const refreshSchedule = useCallback(() => {
    const token = gate.current.next();
    const current = () => alive.current && gate.current.isLatest(token);
    rpc.current.getSchedule({}).then(
      (answer) => {
        if (current()) setSchedule({ answer, error: null });
      },
      (error) => {
        if (current()) setSchedule({ answer: null, error: unreachable(error) });
      },
    );
  }, []);
  // Read again whenever the screen hands in a new connectors answer (a switch, an answer, every reload).
  useEffect(refreshSchedule, [list, refreshSchedule]);

  const now = new Date();
  const offset = deviceOffset;
  const input: StatusInput = {
    list,
    listError,
    schedule: schedule.answer,
    scheduleError: schedule.error,
    latest,
    setup: { status: setup, error: props.setupError },
    setupRunning: props.setupRunning,
    setupRunLine: props.setupRunLine,
    find: calls.find,
    // UI-19: every other line of server text the page prints goes through the model, so the path scrub covers it.
    notices: [...(listError !== null ? [listError] : connectorsLines(list)), calls.resultLine, readLine],
    findError: calls.findError,
  };
  const model = statusTopModel(input, now, offset);
  /** A tool is being read: the server says so, or a start from this page is pending. */
  const isRunning = (source: string) => {
    const answer = latest.get(source);
    return pending.has(source) || (answer !== undefined && answer.ok && answer.running);
  };

  // Each switched-on tool's latest run: one gate per source, so only that source's newest answer lands.
  const latestGates = useRef(new Map<string, ReturnType<typeof latestRequestGate>>());
  const refreshLatest = useCallback((source: GatherSource) => {
    const gates = latestGates.current;
    const sourceGate = gates.get(source) ?? latestRequestGate();
    gates.set(source, sourceGate);
    const token = sourceGate.next();
    const current = () => alive.current && sourceGate.isLatest(token);
    rpc.current.getLatest({ source }).then(
      (answer) => {
        if (current()) setLatest((before) => new Map(before).set(source, answer));
      },
      (error) => {
        if (current()) setLatest((before) => new Map(before).set(source, { ok: false, message: unreachable(error) }));
      },
    );
  }, []);
  // Read each tool's latest run when the tools change and whenever the schedule says a tool was read since: a read
  // that ended while the page is open (a scheduled one included) shows within one connectors reload.
  const sources = model.readAll;
  const lastRuns = schedule.answer !== null && schedule.answer.ok ? schedule.answer.sources.map((row) => row.source + "@" + (row.lastRunAt ?? "")).join("|") : "";
  const sourcesKey = sources.join("|");
  useEffect(() => {
    for (const source of sourcesKey.split("|")) if (source !== "") refreshLatest(source as GatherSource);
  }, [sourcesKey, lastRuns, refreshLatest]);

  // Polling: only while the server says a tool is being read, or a start is pending.
  const running = sources.filter((source) => isRunning(source));
  const runningKey = running.join("|");
  const wasRunning = useRef("");
  useEffect(() => {
    // A read that ended: the screen reads the connectors again (a new ask shows as a card) and the schedule.
    const ended = wasRunning.current.split("|").some((source) => source !== "" && !runningKey.split("|").includes(source));
    wasRunning.current = runningKey;
    if (ended) {
      rpc.current.onConnectorsChanged();
      refreshSchedule();
    }
    if (runningKey === "") return;
    const timer = setInterval(() => {
      for (const source of runningKey.split("|")) refreshLatest(source as GatherSource);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [runningKey, refreshLatest, refreshSchedule]);

  /** Starts one tool's read with its own source; resolves with the line to show, or null. */
  const start = useCallback(
    (source: GatherSource, name: string): Promise<string | null> => {
      setPending((before) => new Set(before).add(source));
      return rpc.current
        .startGather({ source })
        .then(
          (answer) => startResultLine(name, answer),
          () => UNREACHABLE_LINE,
        )
        .finally(() => {
          if (!alive.current) return;
          setPending((before) => {
            const after = new Set(before);
            after.delete(source);
            return after;
          });
          refreshLatest(source);
        });
    },
    [refreshLatest],
  );

  const names = new Map(model.rows.map((row) => [row.source ?? "", row.name]));
  const readButton = (source: string) => gatherButton(isRunning(source), false, setup);

  function readOne(source: GatherSource) {
    setReadLine(null);
    void start(source, names.get(source) ?? source).then((line) => {
      if (alive.current && line !== null) setReadLine(line);
    });
  }
  // UI-20, Q5 ruling: one after another, each switched-on tool's own source once, one line for what was said.
  const [readingAll, setReadingAll] = useState(false);
  async function readAll(all: readonly GatherSource[]) {
    setReadingAll(true);
    setReadLine(null);
    const lines: string[] = [];
    for (const source of all) {
      const line = await start(source, names.get(source) ?? source);
      if (line !== null) lines.push(line);
    }
    if (!alive.current) return;
    setReadingAll(false);
    setReadLine(lines.length > 0 ? lines.join(" ") : null);
  }
  const allButton = gatherButton(readingAll || model.readAll.some(isRunning), false, setup);

  // UI-25: hand the page's needs up when they change.
  const needs = pageNeeds(input);
  useEffect(() => {
    rpc.current.onNeeds?.({ folder: needs.folder, failedRead: needs.failedRead, folderWhy: needs.folderWhy, failedWhy: needs.failedWhy, reading: needs.reading });
  }, [needs.folder, needs.failedRead, needs.folderWhy, needs.failedWhy, needs.reading]);

  // Every button's press is built in status-labels from its own card's or row's value; the view only calls it.
  const sends: StatusSends = {
    rule: calls.pressRule,
    switchTool: calls.pressSwitch,
    read: readOne,
    readAll: (all) => void readAll(all),
    setUp: props.onSetUp,
    checkAgain: props.onCheckAgain,
  };
  const cards = cardPresses(model.cards, sends);
  const rows = rowPresses(model.rows, sends);
  const pressReadAll = readAllPress(model.readAll, sends);

  function readNow(row: PressableRow) {
    const source = row.source;
    const pressRead = row.pressRead;
    if (source === null || pressRead === null) return null;
    const button = readButton(source);
    return (
      <View style={{ gap: 4 }}>
        <Button label={button.label === "Read now" ? "Read " + row.name + " now" : button.label} accessibilityLabel={"Read now from " + row.name} disabled={button.disabled} onPress={pressRead} />
        {button.note !== null ? <Text style={styles.muted}>{button.note}</Text> : null}
      </View>
    );
  }

  const find = findButton(calls.find, calls.findPending);
  // BT-5c/T-0156 (UI-20): an opened row's Read now, then the items Zaki read in its latest run, for a tool that can be read.
  function rowDetail(row: PressableRow) {
    const source = row.source;
    return (
      <View style={{ gap: 8 }}>
        {readNow(row)}
        {source !== null && row.pressRead !== null ? <ReadItems source={source} name={row.name} latest={latest.get(source)} styles={styles} /> : null}
      </View>
    );
  }
  const learning = useLearning(props.visible !== false);
  const side = sideModel(schedule, props.settings, { status: setup, error: props.setupError }, now, offset, learning.read);
  return (
    <Columns>
      <Column>
        <View style={{ gap: 16 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <StateDot tone={model.state.tone} />
            <Text style={styles.text} accessibilityRole="summary">
              {model.state.text}
            </Text>
          </View>
          <Text style={styles.muted}>{model.about}</Text>
          <AttentionCards cards={cards} busy={calls.busy} styles={styles} tryAgainDisabled={(card) => readButton(card.tryAgain).disabled} />
          {model.afterSetup !== null ? <Text style={styles.text}>{model.afterSetup}</Text> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <SectionHeader title="Your tools" />
            {model.readAll.length > 0 ? (
              <Button label={allButton.label === "Read now" ? "Read all now" : allButton.label} accessibilityLabel="Read all your switched-on tools now" disabled={allButton.disabled} onPress={pressReadAll} />
            ) : null}
          </View>
          {model.notices.map((line, i) => (
            <Text key={"notice|" + i} style={styles.text}>
              {line}
            </Text>
          ))}
          <ToolRows rows={rows} busy={calls.busy} styles={styles} readNow={rowDetail} />
          <LookForTools lines={model.look} disabled={find.disabled} finding={find.disabled} onPress={calls.pressFind} styles={styles} />
          <BrainChecksPanel
            styles={styles}
            visible={props.visible}
            onOpenPage={props.onOpenBrainPage}
            update={<CompilePanel setup={setup} styles={styles} />}
            suggest={<OnboardingPanel setup={setup} styles={styles} onTypesChanged={props.onTypesChanged} words={{ heading: SUGGEST_KINDS_LABEL, intro: "", start: SUGGEST_KINDS_LABEL }} entry="link" />}
          />
          <LearnsFrom visible={props.visible} styles={styles} />
          {/* BT-5g/T-0213 (TTY-6): his addresses, edited as a plain list. */}
          <MeList visible={props.visible} />
        </View>
      </Column>
      <Column width={300}>
        <View style={{ gap: 22 }}>
          <DidToday names={names} visible={props.visible} refreshKey={lastRuns} styles={styles} />
          <View style={{ gap: 6 }}>
            <SectionHeader title="Schedule" />
            <Text style={styles.text}>{side.schedule}</Text>
            <Text style={styles.muted}>{side.keepRunning}</Text>
          </View>
          <View style={{ gap: 6 }}>
            <SectionHeader title="Learning" />
            <Text style={styles.text}>{side.learning}</Text>
            <View style={{ alignItems: "flex-start" }}>
              <Button label={learning.pending ? "Starting..." : "Learn now"} accessibilityLabel="Learn from your work now" disabled={learning.pending} onPress={learning.press} />
            </View>
            {learning.line !== null ? <Text style={styles.muted}>{learning.line}</Text> : null}
          </View>
          <View style={{ gap: 6 }}>
            <SectionHeader title="Settings" />
            {side.settings.map((entry) => (
              <View key={entry.label} style={{ flexDirection: "row", gap: 8 }}>
                <Text style={[styles.muted, { width: 88 }]}>{entry.label}</Text>
                <Text style={[styles.text, { flex: 1 }]}>{entry.value}</Text>
              </View>
            ))}
            {side.settingsLine !== null ? <Text style={styles.muted}>{side.settingsLine}</Text> : null}
            <View style={{ alignItems: "flex-start" }}>
              <Button variant="quiet" label="Change in Zaki settings" accessibilityLabel="Open Zaki settings" onPress={props.openSettings} />
            </View>
          </View>
        </View>
      </Column>
    </Columns>
  );
}

/**
 * BT-5c/T-0147 (UI-21): what Zaki did today, from runs.today. Read when the page is shown (on open and each time it
 * is shown again) and when the schedule says a tool was read since; never on a timer of its own.
 */
function DidToday(props: { names: ReadonlyMap<string, string>; visible?: boolean; refreshKey: string; styles: ConnectorsViewStyles }) {
  const { styles } = props;
  const readToday = useRpc(runsTodayRpc);
  const rpc = useRef(readToday);
  rpc.current = readToday;
  const [state, setState] = useState<DidTodayState>({ answer: null, error: null });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const gate = useRef(latestRequestGate());
  const visible = props.visible !== false;
  useEffect(() => {
    if (!visible) return;
    const token = gate.current.next();
    const current = () => alive.current && gate.current.isLatest(token);
    rpc.current({ offsetMinutes: todayOffset(new Date(), deviceOffset) }).then(
      (answer) => {
        if (current()) setState({ answer, error: null });
      },
      (error) => {
        if (current()) setState({ answer: null, error: unreachable(error) });
      },
    );
  }, [visible, props.refreshKey]);
  const model = didTodayModel(state, props.names, deviceOffset);
  return (
    <View style={{ gap: 10 }}>
      <SectionHeader title="What Zaki did today" />
      {model.rows.map((row, i) => (
        <View key={"did|" + i} style={{ flexDirection: "row", gap: 12 }}>
          <Text style={[styles.muted, DID_TODAY_TIME_STYLE]} numberOfLines={1}>
            {row.time}
          </Text>
          <Text style={[styles.text, { flex: 1 }]}>{row.text}</Text>
        </View>
      ))}
      {model.lines.map((line, i) => (
        <Text key={"didline|" + i} style={styles.muted}>
          {line}
        </Text>
      ))}
    </View>
  );
}

/**
 * BT-5g/T-0208 (DRM-6, DRM-1): the latest learning and Learn now. Read when the page is shown, after a press, and
 * every POLL_MS while a learning run is going. One press at a time; the answer is a fixed sentence (learnNowLine).
 */
function useLearning(visible: boolean): { read: LearningRead; pending: boolean; line: string | null; press: () => void } {
  const getLatest = useRpc(latestLearningRpc);
  const start = useRpc(startLearningRpc);
  const calls = useRef({ getLatest, start });
  calls.current = { getLatest, start };
  const [read, setRead] = useState<LearningRead>({ answer: null, error: null });
  const [pending, setPending] = useState(false);
  const [line, setLine] = useState<string | null>(null);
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
    calls.current.getLatest({}).then(
      (answer) => {
        if (current()) setRead({ answer, error: null });
      },
      (error) => {
        if (current()) setRead({ answer: null, error: unreachable(error) });
      },
    );
  }, []);
  useEffect(() => {
    if (visible) refresh();
  }, [visible, refresh]);
  const running = read.answer !== null && read.answer.ok && read.answer.running;
  useEffect(() => {
    if (!running || !visible) return;
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [running, visible, refresh]);
  const busy = useRef(false);
  const press = useCallback(() => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setLine(null);
    calls.current
      .start({})
      .then(
        (answer) => learnNowLine(answer),
        () => learnNowLine(null),
      )
      .then((sentence) => {
        busy.current = false;
        if (!alive.current) return;
        setPending(false);
        setLine(sentence);
        refresh();
      });
  }, [refresh]);
  return { read, pending, line, press };
}
