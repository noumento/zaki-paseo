// BT-5c/T-0139 (UI-14, SRC-3, SRC-9, ONB-8, US-UI-6 (PRD)): first run, in place of the tabs. The server answers
// the step (first-run.step); useFirstRun asks it when the screen opens, when the folder in use changes, after
// Set up or a connector change, and every FIRST_RUN_POLL_MS until first run ends for this visit. Nothing here
// starts a job by itself.
// BT-5c/T-0148 (UI-26, UI-19): each step is one centred column (first-run-labels' firstRunModel): a five-part
// progress bar, a heading, one sentence and one primary button. Steps 2 and 3 are drawn with the status page's own
// rows and cards (ToolRows, AttentionCards, LookForTools) and their presses (rowPresses, cardPresses), through the
// existing calls: Set up (the screen's own), the connectors calls (useConnectorCalls), each tool's latest read
// (read-only) and its read (Try again on a failing card), and the onboarding calls (OnboardingPanel, Keep and Skip).
// A step the server has moved past stays until he presses its button (releaseStep).
// BT-5d/T-0178 (UI-14, SRC-3): two presses start jobs, and one start is automatic. Step 2 starts Look for new tools
// by itself once (autoLookDue), Start reading starts each switched-on tool's read (the Read now call), and step 5
// asks compile.latest-run so it claims a find only after a brain update has succeeded.
import { useRpc } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { brainPagesListRpc, type BrainPagesListOutput } from "../shared/brain-rpc";
import { latestCompileRpc, type LatestCompileOutput } from "../shared/compile-rpc";
import { firstRunStepRpc, type FirstRunStepOutput } from "../shared/first-run-rpc";
import { latestRunRpc, startGatherRpc } from "../shared/gather-rpc";
import { COUNTED_TYPES } from "../shared/ontology";
import { todayReadRpc, type TodayReadOutput } from "../shared/today-rpc";
import { type ConnectorsList, connectorsLines, findButton } from "./connectors-labels";
import { AttentionCards, type ConnectorsViewStyles, LookForTools, ToolRows, useConnectorCalls } from "./connectors-view";
import { unreachableLine } from "./failure-lines";
import {
  COUNTING_LINE,
  countsLine,
  endFirstRun,
  FIRST_LATCH,
  FIRST_RUN_TOTAL,
  firstRunModel,
  firstRunShows,
  type FirstRunShows,
  freshAfter,
  KINDS_WORDS,
  nextLatch,
  NOT_NOW_LABEL,
  type PrimaryAction,
  readingSources,
  releaseStep,
  sourceName,
  startEach,
  takeAutoLook,
} from "./first-run-labels";
import { OnboardingPanel } from "./onboarding-strip";
import type { StripStyles } from "./proposals-strip";
import { gatherButton, latestRequestGate, type LatestRun, type StartGather, startResultLine } from "./run-labels";
import type { GatherSource } from "./run-view";
import type { SetupStatus, SetupStatusView } from "./setup-view";
import { cardPresses, readAllSources, rowPresses, type StatusInput, type StatusSends } from "./status-labels";
import { Button, Heading, ReadingColumn, StateDot, useLook } from "./ui/components";
import { deviceOffset } from "./ui/time";

/** How often first run asks for the step, and steps 2 and 3 for their counts and each tool's latest read, while first run lasts. */
export const FIRST_RUN_POLL_MS = 10_000;

// BT-5d/T-0169: a failed call shows one fixed line; the error's own text never reaches first run.
const unreachable = unreachableLine;

/**
 * BT-5d/T-0178: whether step 2's automatic look has been started in this app. Set just before the start and
 * never cleared, so a start the server refuses before any session is made is not repeated either; the server's
 * own `last` stops it across devices once a look's session has been created.
 */
const autoLook = { fired: false };

/** The step the server answers, and what the screen shows for it. `folder` is the folder in use: a new folder starts afresh. */
export function useFirstRun(folder: string): { shows: FirstRunShows; refresh: () => void; end: () => void; release: () => void } {
  const getStep = useRpc(firstRunStepRpc);
  const rpc = useRef(getStep);
  rpc.current = getStep;
  const [state, setState] = useState<{ answer: FirstRunStepOutput | null; error: string | null }>({ answer: null, error: null });
  const [latch, setLatch] = useState(FIRST_LATCH);
  // Only the newest answer lands, and none after the screen goes or the folder changes.
  const gate = useRef(latestRequestGate());

  const refresh = useCallback(() => {
    const token = gate.current.next();
    rpc.current({}).then(
      (answer) => {
        if (!gate.current.isLatest(token)) return;
        setState({ answer, error: null });
        setLatch((before) => nextLatch(before, answer));
      },
      (error) => {
        if (gate.current.isLatest(token)) setState((before) => ({ answer: before.answer, error: unreachable(error) }));
      },
    );
  }, []);

  useEffect(() => {
    setState({ answer: null, error: null });
    setLatch(FIRST_LATCH);
    refresh();
    return () => {
      gate.current.next();
    };
  }, [folder, refresh]);

  useEffect(() => {
    if (latch.ended) return;
    const timer = setInterval(refresh, FIRST_RUN_POLL_MS);
    return () => clearInterval(timer);
  }, [latch.ended, refresh]);

  const end = useCallback(() => setLatch(endFirstRun), []);
  const answer = state.answer;
  const release = useCallback(() => setLatch((before) => releaseStep(before, answer)), [answer]);
  return { shows: firstRunShows(state.answer, state.error, latch), refresh, end, release };
}

/** Step 3's running counts, from the brain's own lists and Today's read, asked again every FIRST_RUN_POLL_MS. */
function ReadingCounts(props: { styles: StripStyles & ConnectorsViewStyles }) {
  const listPages = useRpc(brainPagesListRpc);
  const readToday = useRpc(todayReadRpc);
  const rpc = useRef({ listPages, readToday });
  rpc.current = { listPages, readToday };
  const [answers, setAnswers] = useState<{ people: BrainPagesListOutput | null; companies: BrainPagesListOutput | null; today: TodayReadOutput | null }>({
    people: null,
    companies: null,
    today: null,
  });
  const gate = useRef(latestRequestGate());

  useEffect(() => {
    const count = () => {
      const token = gate.current.next();
      // A failed call leaves that answer missing, so the line says it is still counting, never a number.
      const settle = <T,>(call: Promise<T>) => call.then((value): T | null => value, () => null);
      Promise.all([settle(rpc.current.listPages({ type: COUNTED_TYPES.people })), settle(rpc.current.listPages({ type: COUNTED_TYPES.companies })), settle(rpc.current.readToday({}))]).then(
        ([people, companies, today]) => {
          if (gate.current.isLatest(token)) setAnswers({ people, companies, today });
        },
      );
    };
    count();
    const timer = setInterval(count, FIRST_RUN_POLL_MS);
    return () => {
      clearInterval(timer);
      gate.current.next();
    };
  }, []);

  const line = countsLine(answers.people, answers.companies, answers.today);
  return (
    <View style={props.styles.card}>
      <Text style={line === COUNTING_LINE ? props.styles.muted : props.styles.text}>{line}</Text>
    </View>
  );
}

/** UI-26: the five-part progress bar, as many parts filled as the step's number. */
function ProgressBar(props: { filled: number; label: string }) {
  const look = useLook();
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={props.label} style={{ flexDirection: "row", gap: 6 }}>
      {Array.from({ length: FIRST_RUN_TOTAL }, (_, i) => (
        <View key={i} style={{ flex: 1, height: 3, borderRadius: 2, backgroundColor: i < props.filled ? look.colors.foreground : look.colors.border }} />
      ))}
    </View>
  );
}

/**
 * Each switched-on tool's latest read (read-only), asked when the tools change and every FIRST_RUN_POLL_MS while
 * `asking`; a read that ended has the screen read the connectors again, so a new ask shows as a card.
 */
function useLatestReads(sources: readonly GatherSource[], asking: boolean, onEnded: () => void) {
  const getLatest = useRpc(latestRunRpc);
  const rpc = useRef({ getLatest, onEnded });
  rpc.current = { getLatest, onEnded };
  const [latest, setLatest] = useState<ReadonlyMap<string, LatestRun>>(new Map());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const gates = useRef(new Map<string, ReturnType<typeof latestRequestGate>>());
  const refresh = useCallback((source: GatherSource) => {
    const gate = gates.current.get(source) ?? latestRequestGate();
    gates.current.set(source, gate);
    const token = gate.next();
    const current = () => alive.current && gate.isLatest(token);
    rpc.current.getLatest({ source }).then(
      (answer) => {
        if (current()) setLatest((before) => new Map(before).set(source, answer));
      },
      (error) => {
        if (current()) setLatest((before) => new Map(before).set(source, { ok: false, message: unreachable(error) }));
      },
    );
  }, []);
  const key = sources.join("|");
  useEffect(() => {
    if (!asking) return;
    const all = key.split("|").filter((source) => source !== "") as GatherSource[];
    for (const source of all) refresh(source);
    const timer = setInterval(() => {
      for (const source of all) refresh(source);
    }, FIRST_RUN_POLL_MS);
    return () => clearInterval(timer);
  }, [key, asking, refresh]);

  const running = sources.filter((source) => {
    const answer = latest.get(source);
    return answer !== undefined && answer.ok && answer.running;
  });
  const runningKey = running.join("|");
  const wasRunning = useRef("");
  useEffect(() => {
    const ended = wasRunning.current.split("|").some((source) => source !== "" && !runningKey.split("|").includes(source));
    wasRunning.current = runningKey;
    if (ended) rpc.current.onEnded();
  }, [runningKey]);
  return { latest, refresh };
}

/** BT-5d/T-0178: the latest brain update's answer, asked while `asking` and every FIRST_RUN_POLL_MS; null before one or when the call failed. */
function useLatestCompile(asking: boolean): LatestCompileOutput | null {
  const getLatest = useRpc(latestCompileRpc);
  const rpc = useRef(getLatest);
  rpc.current = getLatest;
  const [answer, setAnswer] = useState<LatestCompileOutput | null>(null);
  const gate = useRef(latestRequestGate());
  useEffect(() => {
    if (!asking) return;
    const ask = () => {
      const token = gate.current.next();
      rpc.current({}).then(
        (latest) => {
          if (gate.current.isLatest(token)) setAnswer(latest);
        },
        () => {
          // Fail closed: with no answer, step 5 says Zaki is still reading.
          if (gate.current.isLatest(token)) setAnswer(null);
        },
      );
    };
    ask();
    const timer = setInterval(ask, FIRST_RUN_POLL_MS);
    return () => {
      clearInterval(timer);
      gate.current.next();
    };
  }, [asking]);
  return asking ? answer : null;
}

export interface FirstRunViewProps {
  shows: Extract<FirstRunShows, { kind: "step" } | { kind: "ready" }>;
  list: ConnectorsList | null;
  listError: string | null;
  onConnectorsChanged: () => void;
  setup: SetupStatus | null;
  /** Kept for the screen's call; step 1 no longer prints the folder's lines (UI-19: they hold its path). */
  setupView: SetupStatusView;
  setupRunning: boolean;
  setupRunLine: string | null;
  onSetUp: () => void;
  onTypesChanged: () => void;
  /** Not now on step 4: the tabs for this visit. */
  onNotNow: () => void;
  /** Start reading, Continue or Done: the held step gives way to the server's step. */
  onRelease: () => void;
  /** Sort suggestions on step 5. */
  onSort: () => void;
  /** BT-5d/T-0178: Go to Today on step 5 before a brain update has succeeded: first run ends and Today shows. */
  onToday: () => void;
  styles: ConnectorsViewStyles & StripStyles;
}

export function FirstRunView(props: FirstRunViewProps) {
  const { shows, list, listError, setup, styles } = props;
  const look = useLook();
  const step = shows.kind === "ready" ? "ready" : shows.step;
  const changed = useRef(props.onConnectorsChanged);
  changed.current = props.onConnectorsChanged;
  const onEnded = useCallback(() => changed.current(), []);
  const calls = useConnectorCalls(props.onConnectorsChanged);
  const sources = readAllSources(list);
  const reads = useLatestReads(sources, step === "tools" || step === "reading", onEnded);
  const compile = useLatestCompile(step === "ready");

  // BT-5d/T-0178 (UI-14, SRC-3): when step 2 comes on screen, the find status is asked again, and the automatic
  // look is decided only on an answer that landed after that (the request gate drops any older one).
  const onTools = step === "tools";
  const askedAt = useRef<number | null>(null);
  const refreshFind = calls.refreshFind;
  useEffect(() => {
    askedAt.current = null;
    if (!onTools) return;
    askedAt.current = refreshFind();
  }, [onTools, refreshFind]);
  const fresh = freshAfter(askedAt.current, calls.findAnswered);
  const pressFind = useRef(calls.pressFind);
  pressFind.current = calls.pressFind;
  const lookStatus = calls.find;
  const lookPending = calls.findPending;
  useEffect(() => {
    // takeAutoLook checks and marks the latch in one call, so two first-run screens cannot both start a look.
    if (takeAutoLook(autoLook, { step, find: lookStatus, fresh, pending: lookPending })) pressFind.current();
  }, [step, lookStatus, fresh, lookPending]);

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const startGather = useRpc(startGatherRpc);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [readLine, setReadLine] = useState<string | null>(null);
  const isRunning = (source: string) => {
    const answer = reads.latest.get(source);
    return pending.has(source) || (answer !== undefined && answer.ok && answer.running);
  };

  const input: StatusInput = {
    list,
    listError,
    schedule: null,
    scheduleError: null,
    latest: reads.latest,
    setup: { status: setup, error: null },
    setupRunning: props.setupRunning,
    setupRunLine: props.setupRunLine,
    find: calls.find,
    // UI-19: every other line of server text goes through the model, so the path scrub covers it.
    notices: [...(listError !== null ? [listError] : connectorsLines(list)), calls.resultLine, readLine],
    findError: calls.findError,
  };
  const model = firstRunModel({ shows, status: input, compile }, new Date(), deviceOffset);

  /** Try again on a failing card: that tool's own read, the call the status page's Read now sends. */
  function readOne(source: GatherSource) {
    setReadLine(null);
    setPending((before) => new Set(before).add(source));
    startGather({ source })
      .then(
        (answer) => startResultLine(sourceName(model, source), answer),
        (error) => unreachable(error),
      )
      .then((line) => {
        if (alive.current && line !== null) setReadLine(line);
      })
      .finally(() => {
        if (!alive.current) return;
        setPending((before) => {
          const after = new Set(before);
          after.delete(source);
          return after;
        });
        reads.refresh(source);
      });
  }

  /** BT-5d/T-0178: one tool's read through the Read now call, marked pending until it answers. */
  function startOne(source: GatherSource): Promise<StartGather> {
    setPending((before) => new Set(before).add(source));
    return startGather({ source }).finally(() => {
      if (!alive.current) return;
      setPending((before) => {
        const after = new Set(before);
        after.delete(source);
        return after;
      });
      reads.refresh(source);
    });
  }
  /** BT-5d/T-0178: each tool's read, one after another, and one line for what was said. */
  function readAll(all: readonly GatherSource[]) {
    setReadLine(null);
    void startEach(all, startOne, (source) => sourceName(model, source)).then((line) => {
      if (alive.current) setReadLine(line);
    });
  }
  /** BT-5d/T-0178 (UI-14): Start reading starts each switched-on tool's read that is not already going, then shows step 3. */
  function startReading() {
    readAll(readingSources(list, reads.latest));
    props.onRelease();
  }

  // Every button's press is built in status-labels from its own card's or row's value; first run draws no folder
  // card and no Read all button, so checkAgain is never pressed here, and readAll only through Start reading.
  const sends: StatusSends = {
    rule: calls.pressRule,
    switchTool: calls.pressSwitch,
    read: readOne,
    readAll,
    setUp: props.onSetUp,
    checkAgain: () => undefined,
  };
  const find = findButton(calls.find, calls.findPending);
  // Get started writes his folder (Set up): which handler a step's button calls is primaryAction's answer alone.
  const presses: Record<PrimaryAction, () => void> = { "set-up": props.onSetUp, "start-reading": startReading, release: props.onRelease, sort: props.onSort, today: props.onToday };
  const primaryPress = presses[model.action];
  // Q2 ruling on T-0148: the panel's own start button takes the secondary look, so Done stays the step's one primary.
  const kindsStyles = { ...styles, button: look.styles.buttonSecondary, buttonText: look.styles.buttonSecondaryText };

  return (
    <ReadingColumn centered>
      <View style={{ gap: 20, paddingTop: 16 }}>
        <ProgressBar filled={model.filled} label={model.progressLabel} />
        <Heading title={model.heading} />
        {model.sentence !== null && step !== "kinds" ? <Text style={styles.muted}>{model.sentence}</Text> : null}
        {model.intro.length > 0 ? (
          <View style={{ gap: 12 }}>
            {model.intro.map((item, i) => (
              <View key={item.lead} style={{ flexDirection: "row", gap: 12 }}>
                <Text style={styles.muted}>{i + 1}</Text>
                <Text style={[styles.text, { flex: 1 }]}>
                  <Text style={{ fontWeight: "600" }}>{item.lead}</Text>
                  {item.rest}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        {model.note !== null ? (
          <View style={styles.card}>
            <Text style={styles.muted}>{model.note}</Text>
          </View>
        ) : null}
        {model.notices.map((line, i) => (
          <Text key={"notice|" + i} style={styles.text}>
            {line}
          </Text>
        ))}
        {step === "tools" ? (
          <>
            <ToolRows rows={rowPresses(model.rows, sends)} busy={calls.busy} styles={styles} readNow={() => null} />
            <LookForTools lines={model.look} disabled={find.disabled} finding={find.disabled} onPress={calls.pressFind} styles={styles} />
          </>
        ) : null}
        {step === "reading" ? (
          <>
            <View>
              {model.tools.map((tool) => (
                <View key={tool.key} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderTopWidth: 1, borderColor: look.colors.border }}>
                  <StateDot tone={tool.tone} />
                  <Text style={[styles.heading, { width: 160 }]} numberOfLines={1}>
                    {tool.name}
                  </Text>
                  <Text style={[styles.muted, { flex: 1 }]}>{tool.line}</Text>
                </View>
              ))}
            </View>
            <AttentionCards
              cards={cardPresses(model.cards, sends)}
              busy={calls.busy}
              styles={styles}
              tryAgainDisabled={(card) => gatherButton(isRunning(card.tryAgain), false, setup).disabled}
            />
            <ReadingCounts styles={styles} />
          </>
        ) : null}
        {step === "kinds" ? <OnboardingPanel setup={setup} styles={kindsStyles} onTypesChanged={props.onTypesChanged} words={KINDS_WORDS} /> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Button variant="primary" label={model.primary.label} disabled={!model.primary.enabled} onPress={primaryPress} />
          {step === "kinds" ? <Button variant="quiet" label={NOT_NOW_LABEL} onPress={props.onNotNow} /> : null}
        </View>
        {model.afterSetup !== null ? <Text style={styles.text}>{model.afterSetup}</Text> : null}
      </View>
    </ReadingColumn>
  );
}
