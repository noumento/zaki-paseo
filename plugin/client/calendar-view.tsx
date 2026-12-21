/**
 * BT-6c/T-0297 (UI-29): Today's calendar. useCalendar holds the day shown, the open meeting and the actions; the panel
 * draws the day beside the tasks; the opened meeting lies beside the panel, or takes the grid's place on a narrow
 * window. Every word comes from calendar-labels.ts, every position from calendar-grid.ts, and a brief's text from
 * brief-text.ts, drawn as plain Text: text other people wrote is never handed to a renderer that loads or opens
 * something by itself. React Native only; colours only from the look.
 */
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { calendarDayRpc, calendarRefreshRpc, meetingKey } from "../shared/calendar";
import { calendarStartTaskRpc } from "../shared/meeting-tasks-rpc";
import type { MeetingLink, RejectReason } from "../shared/tasks";
import { tasksMoveRpc, tasksRejectRpc, tasksStartRpc } from "../shared/tasks-rpc";
import { briefLines, type LinkTarget, linkTarget } from "./brief-text";
import { cardTop, type Notice, noticeOf, noticePlace, openRow, splitTasks } from "./calendar-card";
import { dayGrid, type DayRow, type GridBlock, nowTop } from "./calendar-grid";
import { attendeeSummary, blockView, CALENDAR_WORDS, freshness, invitedLines, keptBrief, meetingSigns, meetingTitle, panelBody, panelHead, timeWords } from "./calendar-labels";
import { checkLine, newTaskSays, openSays, type Says, startSays, taskAction, type Typed, typedFor, withTyped } from "./calendar-start";
import { CALENDAR_START, type CalendarReader, type CalendarState, createCalendarReader } from "./calendar-state";
import { LINK_FAILED_LINE, unreachableLine } from "./failure-lines";
import { reasonChips, SORT_LABELS } from "./sort-session";
import { ACTION_LABELS, actionRefusalLine, rejectNotice, STATE_WORDS } from "./task-labels";
import { rowState, type TaskStates } from "./tasks-list";
import { Button, Chip, SectionHeader, SkeletonRows, useLook } from "./ui/components";
import { RADIUS, SPACE, TEXT } from "./ui/look";
import { openExternal } from "./web";

const unreachable = unreachableLine;

/** The hour labels' width, left of the meetings. */
const HOURS_WIDTH = 46;
const DETAILS_WIDTH = 456;
const DOT = { width: 8, height: 8, borderRadius: 4 } as const;

export interface CalendarOpeners {
  onOpenPage: (slug: string, path: string) => void;
  onOpenBrainPage: (type: string, name: string, title: string) => void;
  /** Paseo's own, which opens a chat; absent where the host has none. */
  navigation: PluginScreenProps["navigation"];
}
type Openable = Exclude<LinkTarget, { kind: "none" }>;

/** The calendar's state for as long as Today shows. `onTaskChanged`: Today reads its own counts again. */
export function useCalendar(openers: CalendarOpeners, onTaskChanged: () => void) {
  const readDay = useRpc(calendarDayRpc);
  const askRefresh = useRpc(calendarRefreshRpc);
  const moveTask = useRpc(tasksMoveRpc);
  const rejectTask = useRpc(tasksRejectRpc);
  const startTask = useRpc(tasksStartRpc);
  const startNew = useRpc(calendarStartTaskRpc);
  const calls = useRef({ readDay, askRefresh, moveTask, rejectTask, startTask, startNew, openers, onTaskChanged });
  calls.current = { readDay, askRefresh, moveTask, rejectTask, startTask, startNew, openers, onTaskChanged };
  const [state, setState] = useState<CalendarState>(CALENDAR_START);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [typed, setTyped] = useState<Typed>(new Map());
  const [top, setTop] = useState<number>(SPACE.l);
  /** Today's frame, which the opened card is placed in. */
  const frame = useRef<View>(null);
  const reader = useRef<CalendarReader | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const made = createCalendarReader({ day: (offset) => calls.current.readDay({ offset }), refresh: () => calls.current.askRefresh({}) }, setState);
    reader.current = made;
    made.read();
    return () => {
      alive.current = false;
      made.dispose();
    };
  }, []);

  const row = openRow(state.day, openKey);
  /** The line about the meeting whose card is open now, wherever she is when it arrives. */
  const say = row === null ? () => undefined : (line: string) => setNotice(noticeOf(row, line));

  /** `pressY`: where on the window she pressed. `block`: the meeting she pressed. */
  function open(key: string | null, pressY?: number, block?: View | null) {
    setNotice(null);
    setOpenKey(key);
    setTop(SPACE.l);
    if (key !== null) block?.measureInWindow((_x, blockY) => frame.current?.measureInWindow((_left, frameY) => setTop(cardTop(pressY, blockY, frameY))));
  }
  /** Runs one task action of the open meeting, says what came of it, then reads the day and Today again. */
  function act(call: Promise<string | null>) {
    setBusy(true);
    setNotice(null);
    call
      .then(
        (line) => {
          if (alive.current && line !== null) say(line);
        },
        (error) => {
          if (alive.current) say(unreachable(error));
        },
      )
      .finally(() => {
        if (!alive.current) return;
        setBusy(false);
        reader.current?.read();
        calls.current.onTaskChanged();
      });
  }
  const canOpen = () => calls.current.openers.navigation !== undefined;
  /** Opens the chat an answer names while Today still shows, and gives back the line to show. */
  function follows(says: Says): string | null {
    if (says.open !== null && alive.current) calls.current.openers.navigation?.openAgent({ agentId: says.open });
    return says.line;
  }
  /** Her line for the meeting becomes a task, handed to Zaki at once; the box is emptied once the task is kept. */
  function startLine({ connector, event, occurrence }: MeetingLink) {
    const meeting = { connector, event, occurrence };
    const key = meetingKey(meeting);
    const { line } = checkLine(typedFor(typed, key));
    if (line === null || busy) return;
    act(
      calls.current.startNew({ meeting, line }).then((answer) => {
        const says = newTaskSays(answer, canOpen());
        if (says.made && alive.current) setTyped((before) => withTyped(before, key, ""));
        return follows(says);
      }),
    );
  }
  return {
    typed,
    type: (key: string, text: string) => setTyped((before) => withTyped(before, key, text)),
    startLine,
    handOver: (id: string) => act(calls.current.startTask({ id }).then((answer) => follows(startSays(answer, canOpen())))),
    openChat: (agentId: string, title: string) => {
      const line = follows(openSays(agentId, title, canOpen()));
      if (line !== null) say(line);
    },
    state,
    openKey,
    open,
    busy,
    notice: noticePlace(notice, row === null ? null : openKey),
    row,
    top,
    frame,
    move: (offset: number) => {
      if (offset === state.offset) return;
      open(null);
      reader.current?.move(offset);
    },
    refresh: () => reader.current?.refresh(),
    keep: (id: string) => act(calls.current.moveTask({ id, target: "todo" }).then(actionRefusalLine)),
    reject: (id: string, title: string, reason: RejectReason) => act(calls.current.rejectTask({ id, reason }).then((answer) => (answer.ok ? rejectNotice(answer, title) : actionRefusalLine(answer)))),
    follow: (label: string, target: Openable) => {
      setNotice(null);
      if (target.kind === "brain") calls.current.openers.onOpenBrainPage(target.type, target.name, label);
      else if (target.kind === "page") calls.current.openers.onOpenPage(target.slug, target.path);
      else
        openExternal(target.url).catch(() => {
          if (alive.current) say(LINK_FAILED_LINE);
        });
    },
  };
}
export type Calendar = ReturnType<typeof useCalendar>;

/** A small square button holding one sign, named for a screen reader. */
function SignButton(props: { sign: string; label: string; disabled?: boolean; onPress: () => void }) {
  const { styles, colors, touchMin } = useLook();
  const box = { width: touchMin, height: touchMin, alignItems: "center" as const, justifyContent: "center" as const, borderRadius: RADIUS.s };
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.label} accessibilityState={{ disabled: props.disabled === true }} disabled={props.disabled} onPress={props.onPress} style={props.disabled ? [box, styles.disabled] : box}>
      <Text style={{ color: colors.foreground, fontSize: TEXT.title }}>{props.sign}</Text>
    </Pressable>
  );
}

function WeekStrip(props: { calendar: Calendar; days: ReturnType<typeof panelHead>["strip"] }) {
  const { styles, colors } = useLook();
  return (
    <View style={{ flexDirection: "row" }}>
      {props.days.map((day) => {
        const ink = day.selected ? colors.surface0 : day.today ? colors.statusDanger : colors.foreground;
        const box = { flex: 1, minWidth: 0, alignItems: "center" as const, gap: 2, paddingVertical: SPACE.xs };
        return (
          <Pressable key={day.offset} accessibilityRole="button" accessibilityLabel={day.label} accessibilityState={{ disabled: day.off, selected: day.selected }} disabled={day.off} onPress={() => props.calendar.move(day.offset)} style={day.off ? [box, styles.disabled] : box}>
            <Text style={styles.rowMeta}>{day.letter}</Text>
            <View style={{ width: 28, height: 28, borderRadius: RADIUS.l, alignItems: "center", justifyContent: "center", backgroundColor: day.selected ? colors.foreground : undefined }}>
              <Text style={{ color: ink, fontSize: TEXT.s, fontWeight: day.selected || day.today ? "600" : "400" }}>{day.number}</Text>
            </View>
            <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: day.dot ? colors.accent : undefined }} />
          </Pressable>
        );
      })}
    </View>
  );
}

/** One meeting, filling the place it is put in: a block of the grid, or an all-day row. */
function MeetingBlock(props: { calendar: Calendar; row: DayRow; date: string; now: Date; twoLines: boolean }) {
  const { colors } = useLook();
  const { calendar, row } = props;
  const view = blockView(row, props.date, props.now);
  const key = meetingKey(row.meeting);
  const open = calendar.openKey === key;
  const ink = open ? colors.accentForeground : view.look === "plain" ? colors.foregroundMuted : colors.foreground;
  const small = { color: ink, fontSize: TEXT.xs, lineHeight: 16 };
  const block = useRef<View>(null);
  return (
    <Pressable
      ref={block}
      accessibilityRole="button"
      accessibilityLabel={view.label}
      accessibilityState={{ expanded: open }}
      hitSlop={SPACE.xs}
      onPress={(event) => calendar.open(open ? null : key, event.nativeEvent.pageY, block.current)}
      style={{
        flex: 1,
        overflow: "hidden",
        paddingHorizontal: SPACE.s,
        paddingVertical: props.twoLines ? SPACE.xs : 2,
        borderRadius: RADIUS.s,
        borderWidth: 1,
        borderStyle: view.look === "preparing" ? "dashed" : "solid",
        borderColor: view.look === "plain" && !open ? colors.border : colors.accent,
        backgroundColor: open ? colors.accent : view.look === "plain" ? colors.surface2 : colors.surface0,
      }}
    >
      {/* The theme has no pale accent, so a ready brief's fill is the accent at low strength behind the words. */}
      {view.look === "ready" && !open ? <View style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, backgroundColor: colors.accent, opacity: 0.16 }} /> : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
        {/* In a narrow lane the state word is the one cut short, never the whole title. */}
        <Text style={[small, { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: "55%", fontWeight: "600", textDecorationLine: view.struck ? "line-through" : "none" }]} numberOfLines={1}>
          {view.title}
        </Text>
        {props.twoLines ? null : (
          <Text style={[small, { flexShrink: 1, minWidth: 0 }]} numberOfLines={1}>
            {view.word}
          </Text>
        )}
        {view.dot ? <View style={{ ...DOT, backgroundColor: colors.statusWarning }} /> : null}
      </View>
      {props.twoLines ? (
        <Text style={small} numberOfLines={1}>
          {view.time !== null ? view.time + " · " + view.word : view.word}
        </Text>
      ) : null}
    </Pressable>
  );
}

function HourGrid(props: { calendar: Calendar; day: NonNullable<CalendarState["day"]>; now: Date }) {
  const { colors } = useLook();
  const { calendar, day, now } = props;
  const grid = dayGrid(day.events, day.date);
  const line = nowTop(now, day, grid);
  const place = (block: GridBlock) => ({ position: "absolute", top: block.top, height: block.height, left: `${(block.lane * 100) / block.lanes}%`, width: `${100 / block.lanes}%`, paddingRight: 3 }) as const;
  return (
    <View style={{ gap: SPACE.xs }}>
      {day.events
        .filter((row) => row.event.allDay)
        .map((row) => (
          <View key={meetingKey(row.meeting)} style={{ flexDirection: "row", alignItems: "center" }}>
            <Text style={{ width: HOURS_WIDTH, color: colors.foregroundMuted, fontSize: TEXT.xs }}>{CALENDAR_WORDS.allDay}</Text>
            <MeetingBlock calendar={calendar} row={row} date={day.date} now={now} twoLines={false} />
          </View>
        ))}
      <View style={{ height: grid.height, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.border }}>
        {grid.hours.map((hour) => (
          <View key={hour.label} style={{ position: "absolute", left: 0, right: 0, top: hour.top, height: 1 }}>
            <View style={{ position: "absolute", left: HOURS_WIDTH, right: 0, top: 0, height: 1, backgroundColor: colors.surface2 }} />
            <Text style={{ position: "absolute", left: 0, top: -8, color: colors.foregroundMuted, fontSize: TEXT.xs, lineHeight: 16 }}>{hour.label}</Text>
          </View>
        ))}
        <View style={{ position: "absolute", left: HOURS_WIDTH, right: 0, top: 0, bottom: 0 }}>
          {grid.blocks.map((block) => (
            <View key={meetingKey(block.row.meeting)} style={place(block)}>
              <MeetingBlock calendar={calendar} row={block.row} date={day.date} now={now} twoLines={block.twoLines} />
            </View>
          ))}
          {line !== null ? (
            <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: line - 1, height: 2, backgroundColor: colors.statusDanger }}>
              <View style={{ ...DOT, position: "absolute", left: -4, top: -3, backgroundColor: colors.statusDanger }} />
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

/** The day: its title and buttons, the week, the hours (or the opened meeting on a narrow window), and the read line. */
export function CalendarPanel(props: { calendar: Calendar; now: Date; states: TaskStates | null }) {
  const { styles, colors, narrow } = useLook();
  const { calendar, now } = props;
  const { state } = calendar;
  const head = panelHead(state);
  const body = state.day === null ? null : panelBody(state.day, now);
  return (
    <View style={{ gap: SPACE.s }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.xs }}>
        <Text style={{ flex: 1, color: colors.foreground, fontSize: TEXT.body, fontWeight: "600" }} accessibilityRole="header">
          {head.title}
        </Text>
        {head.away ? <Button label={CALENDAR_WORDS.today} onPress={() => calendar.move(0)} /> : null}
        <SignButton sign="‹" label={CALENDAR_WORDS.previous} disabled={head.previousOff} onPress={() => calendar.move(state.offset - 1)} />
        <SignButton sign="›" label={CALENDAR_WORDS.next} disabled={head.nextOff} onPress={() => calendar.move(state.offset + 1)} />
        <SignButton sign="↻" label={CALENDAR_WORDS.refresh} disabled={state.refreshing} onPress={calendar.refresh} />
      </View>
      {head.strip.length > 0 ? <WeekStrip calendar={calendar} days={head.strip} /> : null}
      {state.refreshLines.map((line) => (
        <Text key={line} style={styles.rowSubtitle}>
          {line}
        </Text>
      ))}
      {state.day === null ? state.line === null ? <SkeletonRows /> : <Text style={styles.rowSubtitle}>{state.line}</Text> : null}
      {body?.message ? <Text style={styles.rowSubtitle}>{body.message}</Text> : null}
      {calendar.notice.panel !== null ? <Text style={styles.rowTitle}>{calendar.notice.panel}</Text> : null}
      {(body?.notes ?? []).map((note, index) => (
        <Text key={index} style={styles.rowSubtitle}>
          {note}
        </Text>
      ))}
      {narrow && calendar.row !== null ? (
        <MeetingDetails key={calendar.openKey} calendar={calendar} row={calendar.row} now={now} states={props.states} />
      ) : state.day !== null && body?.grid ? (
        <HourGrid calendar={calendar} day={state.day} now={now} />
      ) : null}
      {body?.read ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: SPACE.s }}>
          <Text style={styles.rowMeta}>{body.read}</Text>
          <Text style={styles.rowMeta}>{body.count}</Text>
        </View>
      ) : null}
    </View>
  );
}

/**
 * Today's columns with the opened meeting laid over the main one, just left of the panel and level with the press. The
 * frame grows to the card's height, so a long card can be scrolled to its end. On a narrow window the panel shows the meeting itself.
 */
export function MeetingBeside(props: { calendar: Calendar; panelWidth: number; now: Date; states: TaskStates | null; children: ReactNode }) {
  const { colors, narrow } = useLook();
  const { calendar } = props;
  const [height, setHeight] = useState(0);
  const row = narrow ? null : calendar.row;
  return (
    <View ref={calendar.frame} style={{ minHeight: row === null ? 0 : calendar.top + height + SPACE.l }}>
      {props.children}
      {row !== null ? (
        <View pointerEvents="box-none" style={{ position: "absolute", left: SPACE.m, right: props.panelWidth + SPACE.m, top: calendar.top, alignItems: "flex-end" }}>
          <View onLayout={(event) => setHeight(event.nativeEvent.layout.height)} style={{ width: "100%", maxWidth: DETAILS_WIDTH, padding: SPACE.l, borderWidth: 1, borderColor: colors.border, borderRadius: RADIUS.l, backgroundColor: colors.surface0 }}>
            <MeetingDetails key={calendar.openKey} calendar={calendar} row={row} now={props.now} states={props.states} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** A link's label, which can be pressed, and beside it where it leads. */
function BriefLink(props: { calendar: Calendar; label: string; target: Openable }) {
  const { styles, colors } = useLook();
  const { label, target } = props;
  return (
    <>
      <Text accessibilityRole="link" accessibilityLabel={label + ", " + target.where} style={{ color: colors.accent }} onPress={() => props.calendar.follow(label, target)}>
        {label}
      </Text>
      <Text style={styles.rowMeta}>{" " + target.where}</Text>
    </>
  );
}

function BriefText(props: { calendar: Calendar; text: string }) {
  const { colors } = useLook();
  const words = { color: colors.foreground, fontSize: TEXT.m, lineHeight: 20 };
  return (
    <>
      {briefLines(props.text).map((line, index) => (
        <View key={index} style={{ flexDirection: "row", gap: SPACE.s, paddingLeft: line.depth * SPACE.l }}>
          {line.marker !== null ? <Text style={words}>{line.marker}</Text> : null}
          <Text style={[words, { flex: 1, minWidth: 0 }]}>
            {line.pieces.map((piece, at) =>
              piece.kind === "link" ? (
                <BriefLink key={at} calendar={props.calendar} label={piece.label} target={piece.target} />
              ) : (
                <Text key={at} style={piece.bold ? { fontWeight: "600" } : undefined}>
                  {piece.text}
                </Text>
              ),
            )}
          </Text>
        </View>
      ))}
    </>
  );
}

/** One link on its own line; an address that may not be opened shows in full and cannot be pressed. */
function LinkLine(props: { calendar: Calendar; label: string; address: string }) {
  const { styles, colors } = useLook();
  const target = linkTarget(props.address);
  return (
    <Text style={{ color: colors.foreground, fontSize: TEXT.m, lineHeight: 20 }}>
      {target.kind === "none" ? (
        <>
          {props.label}
          <Text style={styles.rowMeta}>{" " + props.address}</Text>
        </>
      ) : (
        <BriefLink calendar={props.calendar} label={props.label} target={target} />
      )}
    </Text>
  );
}

/** A suggestion for the meeting, with Sort's own words and reasons (UI-2, TSK-7). */
function Suggestion(props: { calendar: Calendar; task: DayRow["tasks"][number] }) {
  const { styles, colors } = useLook();
  const { calendar, task } = props;
  const [asking, setAsking] = useState(false);
  return (
    <View style={{ gap: SPACE.s, padding: SPACE.m, borderRadius: RADIUS.m, backgroundColor: colors.surface1 }}>
      <Text style={styles.rowTitle}>{task.title}</Text>
      {asking ? <Text style={styles.rowSubtitle}>{SORT_LABELS.whyNot}</Text> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.s }}>
        {asking ? (
          <>
            {reasonChips().map((chip) => (
              <Chip key={chip.reason} label={chip.label} onPress={() => (calendar.busy ? undefined : calendar.reject(task.taskId, task.title, chip.reason))} />
            ))}
            <Button variant="quiet" label={SORT_LABELS.cancel} onPress={() => setAsking(false)} />
          </>
        ) : (
          <>
            <Button label={SORT_LABELS.keep} accessibilityLabel={SORT_LABELS.keep + ": " + task.title} disabled={calendar.busy} onPress={() => calendar.keep(task.taskId)} />
            <Button label={SORT_LABELS.notForMe} accessibilityLabel={SORT_LABELS.notForMe + ": " + task.title} disabled={calendar.busy} onPress={() => setAsking(true)} />
          </>
        )}
      </View>
    </View>
  );
}

/** A task of the meeting: its title, its state, and its chat or Hand to Zaki. */
function MeetingTask(props: { calendar: Calendar; task: DayRow["tasks"][number]; states: TaskStates | null }) {
  const { styles, colors } = useLook();
  const { calendar, task } = props;
  const state = rowState({ id: task.taskId, status: task.status }, props.states);
  const action = taskAction(task);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.s }}>
      <Text style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: TEXT.m, lineHeight: 20 }}>{task.title}</Text>
      {state !== null ? <Text style={styles.rowMeta}>{STATE_WORDS[state]}</Text> : null}
      {action?.kind === "open" ? <Button variant="quiet" label={ACTION_LABELS["open-chat"]} accessibilityLabel={ACTION_LABELS["open-chat"] + ": " + task.title} onPress={() => calendar.openChat(action.agentId, task.title)} /> : null}
      {action?.kind === "start" ? <Button label={ACTION_LABELS.start} accessibilityLabel={ACTION_LABELS.start + ": " + task.title} disabled={calendar.busy} onPress={() => calendar.handOver(task.taskId)} /> : null}
    </View>
  );
}

/** UI-30: the one line that becomes a new task of the meeting, handed to Zaki at once. */
function AskZaki(props: { calendar: Calendar; meeting: MeetingLink }) {
  const { styles, colors } = useLook();
  const { calendar, meeting } = props;
  const key = meetingKey(meeting);
  const text = typedFor(calendar.typed, key);
  const { line, problem } = checkLine(text);
  return (
    <View style={{ gap: SPACE.xs }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.s }}>
        <TextInput
          accessibilityLabel={CALENDAR_WORDS.ask}
          placeholder={CALENDAR_WORDS.askHint}
          placeholderTextColor={colors.foregroundMuted}
          style={{ flex: 1, minWidth: 200, paddingHorizontal: SPACE.s, paddingVertical: SPACE.xs + 2, borderWidth: 1, borderRadius: RADIUS.m, borderColor: colors.border, color: colors.foreground, fontSize: TEXT.body }}
          value={text}
          editable={!calendar.busy}
          onChangeText={(next) => calendar.type(key, next)}
          onSubmitEditing={() => calendar.startLine(meeting)}
        />
        <Button label={ACTION_LABELS.start} accessibilityLabel={ACTION_LABELS.start + ": " + CALENDAR_WORDS.ask} disabled={calendar.busy || line === null} onPress={() => calendar.startLine(meeting)} />
      </View>
      {problem !== null ? <Text style={styles.rowSubtitle}>{problem}</Text> : null}
    </View>
  );
}

/** An opened meeting. It is given the whole row of the answer, so a later section needs nothing more from the panel. */
function MeetingDetails(props: { calendar: Calendar; row: DayRow; now: Date; states: TaskStates | null }) {
  const { styles, colors } = useLook();
  const { calendar, row, now } = props;
  const { event } = row;
  const signs = meetingSigns(row);
  const kept = keptBrief(row.brief);
  const { suggestions, tasks } = splitTasks(row);
  const words = { color: colors.foreground, fontSize: TEXT.m, lineHeight: 20 };
  return (
    <View style={{ gap: SPACE.m }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.s }}>
        <View style={{ flex: 1, minWidth: 0, gap: SPACE.xs }}>
          <Text style={[styles.sectionTitle, signs.struck ? { textDecorationLine: "line-through" } : null]} accessibilityRole="header">
            {meetingTitle(event)}
          </Text>
          <Text style={styles.rowSubtitle}>{timeWords(event) + " · " + attendeeSummary(event)}</Text>
          {event.location !== null ? <Text style={styles.rowSubtitle}>{event.location}</Text> : null}
          {signs.off !== null ? <Text style={styles.rowSubtitle}>{signs.off}</Text> : null}
          <Text style={[styles.rowSubtitle, signs.dot ? { color: colors.statusWarning } : null]}>{freshness(row, now)}</Text>
        </View>
        <SignButton sign="×" label={CALENDAR_WORDS.close} onPress={() => calendar.open(null)} />
      </View>
      {event.joinLink !== null ? <LinkLine calendar={calendar} label={CALENDAR_WORDS.join} address={event.joinLink} /> : null}
      {calendar.notice.card !== null ? <Text style={styles.rowTitle}>{calendar.notice.card}</Text> : null}
      {kept !== null ? (
        <View>
          <SectionHeader title={CALENDAR_WORDS.expected} />
          <BriefText calendar={calendar} text={kept.brief.expected} />
        </View>
      ) : null}
      {suggestions.map((task) => (
        <Suggestion key={task.taskId} calendar={calendar} task={task} />
      ))}
      {kept !== null ? (
        <>
          <View>
            <SectionHeader title={CALENDAR_WORDS.about} />
            <BriefText calendar={calendar} text={kept.brief.about} />
          </View>
          <View>
            <SectionHeader title={CALENDAR_WORDS.whosComing} />
            <BriefText calendar={calendar} text={kept.brief.whosComing} />
          </View>
        </>
      ) : invitedLines(event).length > 0 ? (
        <View>
          <SectionHeader title={CALENDAR_WORDS.invited} />
          {invitedLines(event).map((line, index) => (
            <Text key={index} style={words}>
              {line}
            </Text>
          ))}
        </View>
      ) : null}
      {kept !== null && kept.brief.links.length > 0 ? (
        <View>
          <SectionHeader title={CALENDAR_WORDS.links} />
          {kept.brief.links.map((link, index) => (
            <LinkLine key={index} calendar={calendar} label={link.label} address={link.target} />
          ))}
        </View>
      ) : null}
      <View style={{ gap: SPACE.s }}>
        <SectionHeader title={CALENDAR_WORDS.tasks} />
        {tasks.map((task) => (
          <MeetingTask key={task.taskId} calendar={calendar} task={task} states={props.states} />
        ))}
        <AskZaki calendar={calendar} meeting={row.meeting} />
      </View>
    </View>
  );
}
