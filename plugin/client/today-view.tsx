/**
 * BT-5c/T-0131 (UI-4, UI-12, UI-13): the Today tab, and the today.read poll (useTodayRead) that the Zaki screen and
 * the sidebar pill each run. Everything Today shows comes from today-labels.ts over the newest today.read
 * answer; schedule.state gives only the status line's time. Hand to Zaki is the existing tasks.start call; Open chat
 * is Paseo's own navigation. React Native only; colours only from the look.
 * BT-5c/T-0155 (UI-4, UI-19): laid out as screenshots 01 to 03 in a reading-width column. The Zaki screen owns the
 * today.read and schedule polls and hands them in, so Today and the status beside the tabs share one read.
 * BT-5c/T-0159 (UI-4, UI-12, UI-19): beside the briefing, a YOUR BRAIN column (the short state words with their dot,
 * the last brain update from latestCompile, the next read); on a narrow window it stacks under the briefing. The foot's
 * status line is grey words with a dot that open the status page, and names what needs him.
 * BT-6c/T-0297 (UI-29): the day's calendar sits in that column above YOUR BRAIN; an opened meeting lies beside it.
 */
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { latestCompileRpc } from "../shared/compile-rpc";
import { scheduleStateRpc, type ScheduleStateOutput } from "../shared/schedule-rpc";
import { tasksStartRpc } from "../shared/tasks-rpc";
import { type TodayReadOutput, todayReadRpc } from "../shared/today-rpc";
import { CalendarPanel, MeetingBeside, useCalendar } from "./calendar-view";
import { unreachableLine } from "./failure-lines";
import { latestRequestGate } from "./run-labels";
import { chatLine, startRefusalLine } from "./task-labels";
import { SkillCards, useSkillCards } from "./skill-cards";
import { skillCardsNeedHim } from "./skill-card-labels";
import { TaskTypeCards, useTaskTypeCards } from "./task-type-cards";
import { cardsNeedHim } from "./task-type-labels";
import { InterviewCard, useInterviewCard } from "./interview-card";
import { interviewNeedsHim } from "./interview-card-labels";
import { MeCard, useMe } from "./me-card";
import { meNeedsHim } from "./me-labels";
import { POLL_MS } from "./run-view";
import {
  brainColumn,
  type CompileState,
  type DueChip,
  footStatus,
  needsBeyondTasks,
  type PageNeeds,
  refusalLine,
  rowLines,
  type TodayAction,
  type TodayMark,
  type TodayRowView,
  todayNeedsBeyondTasks,
  todayView,
} from "./today-labels";
import { taskStates } from "./tasks-list";
import { TrustCards, useTrustCards } from "./trust-cards";
import { trustCardsNeedHim } from "./trust-card-labels";
import { Button, Column, Columns, ReadingColumn, Row, SectionHeader, SkeletonRows, StateDot, useLook } from "./ui/components";
import { RADIUS, SPACE, TEXT } from "./ui/look";

/** How often Today and the sidebar pill read today.read while they are shown (T-0128: a client poll slows while Paseo is hidden). */
export const TODAY_POLL_MS = 5_000;
/** How often Today reads the schedule for its status line. */
const SCHEDULE_POLL_MS = 60_000;

const unreachable = unreachableLine;

export interface TodayReadState {
  /** The newest answer; null before the first one and after a call that could not reach the plugin. */
  answer: TodayReadOutput | null;
  error: string | null;
}

/**
 * Reads today.read now and every TODAY_POLL_MS while mounted. A tick is skipped while a read is in flight;
 * refresh() reads at once. Only the newest read's answer is applied, and an answer arriving after unmount is dropped.
 */
export function useTodayRead(): TodayReadState & { refresh: () => void } {
  const readToday = useRpc(todayReadRpc);
  const readRef = useRef(readToday);
  readRef.current = readToday;
  const gate = useRef(latestRequestGate());
  const inFlight = useRef(false);
  const [state, setState] = useState<TodayReadState>({ answer: null, error: null });

  function read(force: boolean) {
    if (inFlight.current && !force) return;
    inFlight.current = true;
    const token = gate.current.next();
    readRef.current({})
      .then(
        (answer) => {
          if (gate.current.isLatest(token)) setState({ answer, error: null });
        },
        (error) => {
          // A failed newest read drops the earlier answer, so no stale count stays on show.
          if (gate.current.isLatest(token)) setState({ answer: null, error: unreachable(error) });
        },
      )
      .finally(() => {
        if (gate.current.isLatest(token)) inFlight.current = false;
      });
  }

  useEffect(() => {
    read(true);
    const timer = setInterval(() => read(false), TODAY_POLL_MS);
    return () => {
      clearInterval(timer);
      gate.current.next();
    };
  }, []);

  return { ...state, refresh: () => read(true) };
}

/** The schedule, for the status line's "last read" time only. */
export function useSchedule(): ScheduleStateOutput | null {
  const getState = useRpc(scheduleStateRpc);
  const getRef = useRef(getState);
  getRef.current = getState;
  const [schedule, setSchedule] = useState<ScheduleStateOutput | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      getRef.current({}).then(
        (answer) => {
          if (alive) setSchedule(answer);
        },
        (error) => {
          if (alive) setSchedule({ ok: false, message: unreachable(error) });
        },
      );
    load();
    const timer = setInterval(load, SCHEDULE_POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  return schedule;
}

/** UI-19, UI-29: the side column's width, wide enough for the calendar above YOUR BRAIN. */
export const BRAIN_COLUMN_WIDTH = 372;
const FOOT_STYLE = { flexDirection: "row", alignItems: "center", gap: SPACE.s, alignSelf: "flex-start" } as const;

/**
 * T-0159 (UI-4): the last brain update, from latestCompile (the call the status page's update tile reads). Read when
 * Today opens and every SCHEDULE_POLL_MS, every POLL_MS while an update is going; only the newest answer lands.
 */
function useLastUpdate(): CompileState {
  const getLatest = useRpc(latestCompileRpc);
  const getRef = useRef(getLatest);
  getRef.current = getLatest;
  const gate = useRef(latestRequestGate());
  const alive = useRef(true);
  const [state, setState] = useState<CompileState>({ answer: null, error: null });
  const refresh = useCallback(() => {
    const token = gate.current.next();
    const current = () => alive.current && gate.current.isLatest(token);
    getRef.current({}).then(
      (answer) => {
        if (current()) setState({ answer, error: null });
      },
      (error) => {
        if (current()) setState({ answer: null, error: unreachable(error) });
      },
    );
  }, []);
  useEffect(() => {
    alive.current = true;
    refresh();
    return () => {
      alive.current = false;
    };
  }, [refresh]);
  const live = state.answer !== null && state.answer.ok && state.answer.running;
  useEffect(() => {
    const timer = setInterval(refresh, live ? POLL_MS : SCHEDULE_POLL_MS);
    return () => clearInterval(timer);
  }, [live, refresh]);
  return state;
}

/** A row's state mark (UI-19): an open circle, a waiting dot, a working dot, or a check. */
function Mark(props: { mark: TodayMark }) {
  const { styles, colors } = useLook();
  if (props.mark === "open") return <View style={{ width: 16, height: 16, borderRadius: 8, borderWidth: 1.5, borderColor: colors.foregroundMuted }} />;
  if (props.mark === "done")
    return (
      <View style={{ width: 16, height: 16, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: styles.dotColors.success }}>
        <Text style={{ color: colors.surface0, fontSize: TEXT.xs, fontWeight: "700" }}>✓</Text>
      </View>
    );
  return <StateDot tone={props.mark === "working" ? "accent" : "warning"} />;
}

/** A due date as a small bordered chip ("Today", "Thu"). */
function Due(props: { due: DueChip }) {
  const { styles, colors } = useLook();
  const tone = styles.dotColors[props.due.tone];
  return (
    <View style={{ paddingHorizontal: SPACE.s, paddingVertical: 2, borderRadius: RADIUS.s, borderWidth: 1, borderColor: props.due.tone === "muted" ? colors.border : tone }}>
      <Text style={{ color: tone, fontSize: TEXT.xs, fontWeight: "600" }}>{props.due.words}</Text>
    </View>
  );
}

/** UI-33: why a task is back, under its title in the warning colour. Plain text: the watch is never a link or markup. */
function BackLine(props: { words: string | undefined }) {
  const { styles } = useLook();
  if (props.words === undefined) return null;
  return <Text style={[styles.rowSubtitle, { color: styles.dotColors.warning, fontWeight: "600", paddingLeft: 16 + SPACE.m }]}>{props.words}</Text>;
}

export function TodayView(props: {
  navigation: PluginScreenProps["navigation"];
  /** The screen's one today.read poll, shared with the status beside the tabs. */
  today: TodayReadState & { refresh: () => void };
  schedule: ScheduleStateOutput | null;
  onOpenStatus: () => void;
  onSortNow: () => void;
  /** T-0145 (UI-25): what the status page's cards say needs him (Zaki's folder, a failed read). */
  pageNeeds?: PageNeeds | null;
  /** UI-29: where a link in a meeting's brief opens: a project page, or a page of the brain. */
  onOpenPage: (slug: string, path: string) => void;
  onOpenBrainPage: (type: string, name: string, title: string) => void;
}) {
  const look = useLook();
  const { styles, colors } = look;
  const today = props.today;
  const schedule = props.schedule;
  const startTask = useRpc(tasksStartRpc);
  const lastUpdate = useLastUpdate();
  // BT-5g/T-0209 (TTY-2): the "Zaki noticed a kind of work you do" cards, shown once today.read has answered.
  const typeCards = useTaskTypeCards();
  // BT-5h/T-0231 (LRN-4): the "Zaki learned how you do" skill cards, under the task type cards.
  const skillCards = useSkillCards();
  // BT-5i/T-0260 (INT-2, TRU-1): the interview card and the cards that suggest raising a level, under the skill cards.
  const interview = useInterviewCard(props.navigation);
  const trustCards = useTrustCards();
  // BT-5g/T-0213 (TTY-6): his addresses card, shown once while Zaki's guess waits and there is no me.md.
  const me = useMe();
  // BT-6c/T-0297 (UI-29): held here, so the day shown survives Today's own loading and refusals.
  const calendar = useCalendar({ onOpenPage: props.onOpenPage, onOpenBrainPage: props.onOpenBrainPage, navigation: props.navigation }, today.refresh);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    // T-0155 rt1 S2: the screen's shared poll may be up to TODAY_POLL_MS old when Today opens, so read at once.
    today.refresh();
    return () => {
      alive.current = false;
    };
  }, []);

  function handToZaki(taskId: string) {
    setBusy(true);
    setNotice(null);
    startTask({ id: taskId })
      .then(
        (result) => {
          if (!alive.current) return;
          if (!result.ok) {
            setNotice(startRefusalLine(result));
            return;
          }
          if (props.navigation) props.navigation.openAgent({ agentId: result.agentId });
          else setNotice(chatLine(result.sessionTitle));
        },
        (error) => {
          if (alive.current) setNotice(unreachable(error));
        },
      )
      .finally(() => {
        if (!alive.current) return;
        setBusy(false);
        today.refresh();
      });
  }

  function press(action: TodayAction) {
    if (action.kind === "start") handToZaki(action.taskId);
    else if (action.kind === "open-chat") props.navigation?.openAgent({ agentId: action.agentId });
    else props.onOpenStatus();
  }

  const now = new Date();
  const read = today.answer !== null && today.answer.ok ? today.answer : null;
  const page = props.pageNeeds ?? null;
  const states = taskStates(today.answer);
  // T-0145: the status page's cards (Zaki's folder, a failed read) say Needs you here too; T-0159 names the cause.
  const foot = footStatus(today, schedule, now, page);
  const column = brainColumn(today, schedule, lastUpdate, now, page);
  // UI-12 (T-0159): quiet grey words with the dot of the same facts, not an accent button; they open the status page.
  const footer = (
    <Pressable accessibilityRole="button" accessibilityLabel={"Open How Zaki keeps up. " + foot.words} onPress={props.onOpenStatus} style={FOOT_STYLE}>
      <StateDot tone={foot.tone} />
      <Text style={styles.rowSubtitle}>{foot.words}</Text>
    </Pressable>
  );
  // UI-4, UI-19 (T-0159): YOUR BRAIN beside the briefing; the short state words, since the foot carries the sentence.
  const brain = (
    <Column width={BRAIN_COLUMN_WIDTH}>
      <CalendarPanel calendar={calendar} now={now} states={states} />
      <View style={{ gap: SPACE.s }}>
        <SectionHeader title="Your brain" />
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.s }}>
          <StateDot tone={column.tone} />
          <Text style={styles.rowTitle}>{column.state}</Text>
        </View>
        <Text style={styles.rowSubtitle}>{column.update}</Text>
        {column.next !== null ? <Text style={styles.rowSubtitle}>{column.next}</Text> : null}
      </View>
    </Column>
  );

  // UI-29: both layouts below show an opened meeting beside the calendar.
  const withMeeting = (columns: ReactNode) => (
    <MeetingBeside calendar={calendar} panelWidth={BRAIN_COLUMN_WIDTH} now={now} states={states}>
      {columns}
    </MeetingBeside>
  );

  if (today.answer === null || !today.answer.ok) {
    const line = today.answer !== null && !today.answer.ok ? refusalLine(today.answer) : today.error;
    return withMeeting(
      <Columns>
        <Column>
          <View style={{ gap: SPACE.m }}>
            {line === null ? <SkeletonRows /> : <Text style={styles.rowTitle}>{line}</Text>}
            {footer}
          </View>
        </Column>
        {brain}
      </Columns>,
    );
  }

  // UI-4 (T-0159): while the status says something that is not a task needs him, Today never says "Nothing needs you".
  // T-0209 (TTY-2): while a task type card or its line shows, Today says "No task needs you", never "Nothing needs you".
  // T-0260 (INT-2, TRU-1): the interview card and the trust cards too, one field per kind in todayNeedsBeyondTasks.
  const view = todayView(today.answer, now, todayNeedsBeyondTasks({ beyondTasks: needsBeyondTasks(read, page), typeCards: cardsNeedHim(typeCards.model), skillCards: skillCardsNeedHim(skillCards.model), me: meNeedsHim(me.card), interview: interviewNeedsHim(interview.model), trustCards: trustCardsNeedHim(trustCards.model) }));
  // UI-19 (T-0155 rt1 N3): Sort now is the view's one solid primary; every row's and card's action is secondary.
  const actionButton = (row: TodayRowView) =>
    row.action !== null ? (
      <Button label={row.action.label} accessibilityLabel={row.action.label + ": " + row.title} disabled={busy} onPress={() => press(row.action as TodayAction)} />
    ) : null;
  return withMeeting(
    <Columns>
      <Column>
        <ReadingColumn>
          <View style={{ gap: SPACE.xs }}>
            <Text style={styles.rowSubtitle}>{view.date}</Text>
            <Text style={{ color: colors.foreground, fontSize: TEXT.display, fontWeight: "700" }} accessibilityRole="header">
              {view.greeting}
            </Text>
            <Text style={styles.rowSubtitle}>{view.counts ?? view.allEmpty}</Text>
          </View>
          {view.banner !== null ? (
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: SPACE.m,
                padding: SPACE.l,
                borderRadius: RADIUS.l,
                backgroundColor: colors.surface1,
              }}
            >
              <View style={{ minWidth: 32, height: 32, paddingHorizontal: SPACE.xs, borderRadius: RADIUS.s, alignItems: "center", justifyContent: "center", backgroundColor: colors.accent }}>
                <Text style={{ color: colors.accentForeground, fontSize: TEXT.m, fontWeight: "700" }}>{view.banner.count}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
                <Text style={{ color: colors.foreground, fontSize: TEXT.body, fontWeight: "700" }}>{view.banner.title}</Text>
                <Text style={styles.rowSubtitle}>{view.banner.subtitle}</Text>
              </View>
              <Button variant="primary" label={view.banner.action} onPress={props.onSortNow} />
            </View>
          ) : null}
          {notice !== null ? <Text style={styles.rowTitle}>{notice}</Text> : null}
          <TaskTypeCards state={typeCards} />
          <SkillCards state={skillCards} />
          <InterviewCard state={interview} />
          <TrustCards state={trustCards} />
          <MeCard state={me} />
          {view.sections.map((section) => (
            <View key={section.id} style={{ gap: SPACE.xs }}>
              <SectionHeader title={section.title} count={section.count} />
              {section.empty !== null ? <Text style={styles.rowSubtitle}>{section.empty}</Text> : null}
              {section.rows.map((row) =>
                section.id === "ready-to-review" ? (
                  // UI-19: a Ready to review row is a card; its Review opens the task's chat (UI-4).
                  <View key={row.key} style={{ gap: SPACE.s, padding: SPACE.l, borderRadius: RADIUS.l, borderWidth: 1, borderColor: colors.border }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.m }}>
                      <Mark mark={row.mark} />
                      <Text style={[styles.rowTitle, { flex: 1, fontWeight: "700" }]} numberOfLines={1}>
                        {row.title}
                      </Text>
                      {row.due !== null ? <Due due={row.due} /> : null}
                      {actionButton(row)}
                    </View>
                    <BackLine words={row.back} />
                    {rowLines(row).clipped !== null ? <Text style={[styles.rowSubtitle, { paddingLeft: 16 + SPACE.m }]} numberOfLines={1}>{rowLines(row).clipped}</Text> : null}
                    <Text style={[styles.rowMeta, { paddingLeft: 16 + SPACE.m }]}>{rowLines(row).whole}</Text>
                  </View>
                ) : (
                  <View key={row.key}>
                    <Row
                      leading={<Mark mark={row.mark} />}
                      title={row.title}
                      subtitle={rowLines(row).clipped ?? undefined}
                      meta={rowLines(row).whole}
                      trailing={
                        row.due !== null || row.action !== null ? (
                          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.s }}>
                            {row.due !== null ? <Due due={row.due} /> : null}
                            {actionButton(row)}
                          </View>
                        ) : undefined
                      }
                    />
                    <BackLine words={row.back} />
                  </View>
                ),
              )}
              {section.more !== null ? <Text style={styles.rowMeta}>{section.more}</Text> : null}
            </View>
          ))}
          <View style={{ gap: SPACE.xs }}>
            <Text style={styles.rowSubtitle}>{view.done}</Text>
            <Text style={styles.rowSubtitle}>{view.end}</Text>
            {view.comingBack !== undefined ? <Text style={styles.rowSubtitle}>{view.comingBack}</Text> : null}
          </View>
          {footer}
        </ReadingColumn>
      </Column>
      {brain}
    </Columns>,
  );
}
