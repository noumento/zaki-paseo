/**
 * BT-5c/T-0134 (UI-6, UI-7, UI-8, UI-2): Sort mode. One suggestion at a time with Hand to Zaki, Keep, Later and
 * Not for me; "All sorted" with a tally at the end; a toast after each action, with Undo for the undo window
 * (Keep and Not for me through tasks.undo, Later on this client only) or Open chat after Hand to Zaki.
 *
 * The pass, the tally, the window and every word are in sort-session.ts; the keys are in sort-keys.ts and are
 * read only by this view's own focusable View (T-0128: page-level listeners fired several times per press),
 * never by a window or document listener. Buttons do everything keys do. Text from his sources (title, brief,
 * quote, next step, author) is plain Text, never Markdown. A refusal shows the server's own sentence (UI-18).
 * Mounted only while Sort mode shows, so each opening is a fresh pass; mounting twice has no side effect
 * beyond reading the task list and focusing the view.
 *
 * BT-5c/T-0153 (UI-6, UI-8, UI-19): laid out as screenshots 05 to 07. A progress bar beside "1 of N"; the card in
 * a reading-width column with From your brain beside it; the four actions in a 2 by 2 grid with key caps. Each
 * related page is read once with brain.page.read when its suggestion becomes current, and its card opens the
 * page in place through the Brain tab's own BrainPageView. Keys are held while that page is open (its "That's
 * wrong" box takes typing). The focus outline is hidden on the root only; the key handling is unchanged.
 *
 * BT-6d/T-0314 (UI-34): Later opens a panel. In a bit (preselected: Enter, or Later again) is the Later above, on this
 * client only. Tomorrow, Next week or a day from the grid sets the suggestion aside with tasks.set-aside and no watch,
 * and its Undo goes through tasks.undo. A pass leaves out suggestions coming back on her today.
 */
import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { brainPageReadRpc } from "../shared/brain-rpc";
import { ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { type RejectReason, type Task, TASK_CAPS } from "../shared/tasks";
import { tasksListRpc, tasksMoveRpc, tasksRejectRpc, tasksSetAsideRpc, tasksStartRpc, tasksUndoRpc, type TaskWriteRefusal } from "../shared/tasks-rpc";
import { dayGrid, dayWords, monthWords, WEEK_HEADINGS } from "./come-back-days";
import { LINK_FAILED_LINE, unreachableLine } from "./failure-lines";
import {
  actionToast,
  applyAction,
  cardKey,
  cardsFor,
  cardSummaryLines,
  applyUndo,
  canUndo,
  type Chooser,
  chooserFor,
  currentId,
  dueWords,
  handedNoChatLine,
  laterDays,
  laterDayToast,
  laterFor,
  type LaterPanel,
  laterPress,
  laterUndoneLine,
  type Opened,
  openedAnswer,
  openFor,
  type Pass,
  progressFill,
  progressLine,
  quoteAttribution,
  type Reads,
  reasonChips,
  setAsideCall,
  setAsideLanded,
  settleRead,
  SORT_LABELS,
  type SortAction,
  sortColumnStyles,
  sourceParts,
  startPass,
  startReads,
  tallyLine,
  undoCall,
  undoneToast,
  viewKeyState,
} from "./sort-session";
import { BrainPageView } from "./brain-page-view";
import { focusTracker, keyAction, type KeyEventLike, SORT_KEYS, type SortKeyAction } from "./sort-keys";
import { sourceTarget } from "./source-target";
import { taskRefusalLine } from "./task-labels";
import { Button, Columns, EmptyState, ReadingColumn, SkeletonRows, Toast, useLook } from "./ui/components";
import { RADIUS, SPACE, TEXT } from "./ui/look";
import { taskAge, wallDate } from "./ui/time";
import { openExternal } from "./web";

type Navigation = PluginScreenProps["navigation"];

type Phase = { kind: "loading" } | { kind: "refused"; line: string } | { kind: "ready"; tasks: ReadonlyMap<string, Task>; pass: Pass };

/** A toast; `seq` keys it, so each new one replaces the last and restarts its time (T-0129 N5). */
type ToastState = { seq: number; message: string; action: { kind: "undo" } | { kind: "open-chat"; agentId: string } | null };

const unreachable = unreachableLine;

/** A refusal's own sentence where the server sent one, else the task store's sentence. */
const refusalLine = (answer: { message: string } | TaskWriteRefusal): string => ("message" in answer ? answer.message : taskRefusalLine(answer));

/** The letter shown on each button, from the key map itself (desktop and web only). */
const KEY_OF = Object.fromEntries(Object.entries(SORT_KEYS).map(([key, action]) => [action, key.toUpperCase()])) as Record<SortKeyAction, string>;

export function SortView(props: {
  navigation: Navigation;
  /** His tools' names by source id (sourceNames of connectors.list). */
  names: Readonly<Record<string, string>>;
  /** The way back to the tab Sort mode was opened from, and its label. */
  backLabel: string;
  onBack: () => void;
  onToday: () => void;
  /** PG-7: opens a project page, for a source that is one. */
  onOpenPage: (slug: string, path: string) => void;
  /** UI-8: show each button's key on desktop and web; on mobile, buttons only. */
  showKeys: boolean;
}) {
  const { navigation, names, backLabel, onBack, onToday, onOpenPage, showKeys } = props;
  const look = useLook();
  const c = look.colors;
  const listTasks = useRpc(tasksListRpc);
  const moveTask = useRpc(tasksMoveRpc);
  const rejectTask = useRpc(tasksRejectRpc);
  const startTask = useRpc(tasksStartRpc);
  const undoTask = useRpc(tasksUndoRpc);
  const setAside = useRpc(tasksSetAsideRpc);
  const readPage = useRpc(brainPageReadRpc);
  const readPageRef = useRef(readPage);
  readPageRef.current = readPage;
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState<Chooser | null>(null);
  // T-0314: the Later panel, for the suggestion it was opened on.
  const [laterPanel, setLaterPanel] = useState<LaterPanel | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastSeq = useRef(0);
  const alive = useRef(true);
  const viewRef = useRef<View>(null);
  const focus = useRef(focusTracker());
  // T-0153: the related pages' reads, for the suggestion they were read for, and the brain page opened from a card.
  const [reads, setReads] = useState<Reads | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);

  useEffect(() => {
    alive.current = true;
    listTasks({}).then(
      (answer) => {
        if (!alive.current) return;
        if (!answer.ok) setPhase({ kind: "refused", line: taskRefusalLine(answer) });
        else setPhase({ kind: "ready", tasks: new Map(answer.tasks.map((task) => [task.id, task])), pass: startPass(answer.tasks, wallDate(new Date())) });
      },
      (error) => {
        if (alive.current) setPhase({ kind: "refused", line: unreachable(error) });
      },
    );
    return () => {
      alive.current = false;
    };
  }, []);

  const pass = phase.kind === "ready" ? phase.pass : null;
  const current = pass !== null ? currentId(pass) : null;
  const task = current !== null && phase.kind === "ready" ? (phase.tasks.get(current) ?? null) : null;
  // S1: the chooser belongs to the task it was opened for; once another is current it is closed and its note dropped.
  const chooser = chooserFor(choosing, current);
  useEffect(() => {
    if (chooser === null && choosing !== null) setChoosing(null);
  }, [chooser, choosing]);

  // T-0314: the Later panel belongs to its suggestion too; once another is current it is closed.
  const later = laterFor(laterPanel, current);
  useEffect(() => {
    if (later === null && laterPanel !== null) setLaterPanel(null);
  }, [later, laterPanel]);

  // T-0153: a page opened from a card belongs to its suggestion; once another is current it is closed.
  const openPage = openFor(opened, current);
  useEffect(() => {
    if (openPage === null && opened !== null) setOpened(null);
  }, [openPage, opened]);

  // T-0153 (UI-6): each related page is read once when its suggestion becomes current; a late answer for a
  // suggestion that is no longer current is dropped.
  useEffect(() => {
    if (task === null || task.related.length === 0) return;
    const taskId = task.id;
    setReads(startReads(task));
    task.related.forEach((page, index) => {
      const key = cardKey(page, index);
      const settle = (read: Parameters<typeof settleRead>[3]) => {
        if (alive.current) setReads((before) => settleRead(before, taskId, key, read));
      };
      readPageRef.current({ type: page.type, name: page.page }).then(
        (answer) => settle({ kind: "answer", answer }),
        (error) => settle({ kind: "unreachable", line: unreachable(error) }),
      );
    });
  }, [task?.id]);

  // Keys reach the focused view only. When Sort itself removed the focused button (a new card, the chooser
  // closing), focus goes back to the view, but only if it was inside Sort mode and has not moved out since.
  useEffect(() => {
    if (focus.current.shouldRefocus()) (viewRef.current as unknown as { focus?: () => void } | null)?.focus?.();
  // T-0314: opening or closing the Later panel also takes focus to the view, so Enter there is In a bit.
  }, [current, phase.kind, chooser === null, openPage === null, later === null]);

  const styles = useMemo(
    () => ({
      // UI-19 (Q8): no focus ring round the whole view; the view still takes focus and keys as before.
      root: { flex: 1, outlineWidth: 0 },
      bar: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.m },
      progress: { flex: 1, flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, justifyContent: "center" as const, gap: SPACE.m },
      barText: { color: c.foregroundMuted, fontSize: TEXT.s },
      track: { width: look.narrow ? 120 : 220, height: 4, borderRadius: 2, backgroundColor: c.surface2, overflow: "hidden" as const },
      fill: { height: 4, borderRadius: 2, backgroundColor: c.statusSuccess },
      metaRow: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.s },
      tag: { paddingHorizontal: SPACE.s, paddingVertical: 2, borderWidth: 1, borderColor: c.border, borderRadius: RADIUS.s },
      due: { color: c.statusWarning, fontSize: TEXT.s, fontWeight: "600" as const },
      meta: { color: c.foregroundMuted, fontSize: TEXT.s },
      title: { color: c.foreground, fontSize: TEXT.heading, fontWeight: "600" as const },
      text: { color: c.foreground, fontSize: TEXT.body },
      label: { color: c.foregroundMuted, fontSize: TEXT.xs, fontWeight: "600" as const },
      quote: { gap: SPACE.s, padding: SPACE.m, borderWidth: 1, borderColor: c.border, borderRadius: RADIUS.m, backgroundColor: c.surface1 },
      attribution: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.xs },
      link: { color: c.foregroundMuted, fontSize: TEXT.s, textDecorationLine: "underline" as const },
      page: { padding: SPACE.m, borderWidth: 1, borderColor: c.border, borderRadius: RADIUS.m, gap: SPACE.xs, backgroundColor: c.surface0 },
      pageTitle: { color: c.foreground, fontSize: TEXT.m, fontWeight: "600" as const },
      grid: { gap: SPACE.s },
      gridRow: { flexDirection: "row" as const, gap: SPACE.s },
      action: { ...look.styles.buttonSecondary, flex: 1, alignSelf: "stretch" as const, flexDirection: "row" as const, justifyContent: "space-between" as const },
      actionPrimary: { ...look.styles.buttonPrimary, flex: 1, alignSelf: "stretch" as const, flexDirection: "row" as const, justifyContent: "space-between" as const },
      keyCap: { minWidth: 18, paddingHorizontal: 4, borderWidth: 1, borderRadius: 4, alignItems: "center" as const },
      keyCapText: { fontSize: TEXT.xs },
      whyNot: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.xs },
      reason: { paddingHorizontal: SPACE.s, paddingVertical: SPACE.xs, borderWidth: 1, borderColor: c.border, borderRadius: RADIUS.l, backgroundColor: c.surface1 },
      reasonText: { color: c.foreground, fontSize: TEXT.s },
      chipOn: { paddingHorizontal: SPACE.s, paddingVertical: SPACE.xs, borderWidth: 1, borderColor: c.foreground, borderRadius: RADIUS.l, backgroundColor: c.foreground, flexDirection: "row" as const, alignItems: "center" as const, gap: SPACE.xs },
      chipOnText: { color: c.surface0, fontSize: TEXT.s },
      laterPanel: { gap: SPACE.s, padding: SPACE.m, borderWidth: 1, borderColor: c.border, borderRadius: RADIUS.m },
      weekRow: { flexDirection: "row" as const, gap: SPACE.xs },
      gridHead: { width: 40, color: c.foregroundMuted, fontSize: TEXT.xs, textAlign: "center" as const },
      dayCell: { width: 40, paddingVertical: SPACE.xs, borderRadius: RADIUS.s, alignItems: "center" as const },
      monthBar: { flexDirection: "row" as const, alignItems: "center" as const, gap: SPACE.s },
      input: { padding: SPACE.xs, paddingHorizontal: SPACE.s, borderWidth: 1, borderColor: c.border, borderRadius: RADIUS.s, color: c.foreground, fontSize: TEXT.s },
    }),
    [c, look.narrow, look.styles],
  );

  function showToast(message: string, action: ToastState["action"]) {
    toastSeq.current += 1;
    setToast({ seq: toastSeq.current, message, action });
  }

  function updatePass(change: (pass: Pass) => Pass) {
    setPhase((before) => (before.kind === "ready" ? { ...before, pass: change(before.pass) } : before));
  }

  /** Records an action that has landed and shows its toast. */
  function landed(target: Task, action: SortAction, message: string, toastAction: ToastState["action"]) {
    updatePass((before) => applyAction(before, target.id, target.title, action, Date.now()));
    showToast(message, toastAction);
  }

  /** Runs one server call with the buttons and keys held, and shows an unreachable plugin as a toast. */
  function hold(work: () => Promise<void>) {
    setBusy(true);
    work()
      .catch((error: unknown) => {
        if (alive.current) showToast(unreachable(error), null);
      })
      .finally(() => {
        if (alive.current) setBusy(false);
      });
  }

  /** In a bit: Later as it always was, on this client only. */
  function inABit(target: Task) {
    setLaterPanel(null);
    landed(target, "later", actionToast("later", target.title), { kind: "undo" });
  }

  /** UI-34: Later with a day sets the suggestion aside (TSK-18), with no watch; a refusal shows the server's sentence. */
  function laterOn(target: Task, on: string, today: string) {
    hold(async () => {
      const answer = await setAside(setAsideCall(target.id, on));
      if (!alive.current) return;
      if (!answer.ok) {
        showToast(refusalLine(answer), null);
        return;
      }
      setLaterPanel(null);
      updatePass((before) => setAsideLanded(before, target, on, Date.now()));
      showToast(laterDayToast(target.title, on, today), { kind: "undo" });
    });
  }

  function keep(target: Task) {
    hold(async () => {
      const moved = await moveTask({ id: target.id, target: "todo" });
      if (!alive.current) return;
      if (!moved.ok) showToast(refusalLine(moved), null);
      else landed(target, "keep", actionToast("keep", target.title), { kind: "undo" });
    });
  }

  /** UI-6: Keep, then Start. A refused or failed start leaves the task kept, and says why. */
  function hand(target: Task) {
    hold(async () => {
      const moved = await moveTask({ id: target.id, target: "todo" });
      if (!alive.current) return;
      if (!moved.ok) {
        showToast(refusalLine(moved), null);
        return;
      }
      let started;
      try {
        started = await startTask({ id: target.id });
      } catch (error) {
        if (alive.current) landed(target, "keep", unreachable(error), { kind: "undo" });
        return;
      }
      if (!alive.current) return;
      if (!started.ok) landed(target, "keep", "message" in started ? started.message : taskRefusalLine(started), { kind: "undo" });
      else if (navigation) landed(target, "hand", actionToast("hand", target.title), { kind: "open-chat", agentId: started.agentId });
      else landed(target, "hand", handedNoChatLine(target.title, started.sessionTitle), null);
    });
  }

  function notForMe(target: Task, reason: RejectReason, note: string) {
    hold(async () => {
      const rejected = await rejectTask(note === "" ? { id: target.id, reason } : { id: target.id, reason, note });
      if (!alive.current) return;
      if (!rejected.ok) {
        showToast(refusalLine(rejected), null);
        return;
      }
      setChoosing(null);
      landed(target, "not_for_me", actionToast("not_for_me", target.title), { kind: "undo" });
    });
  }

  /** UI-7: undoes the last action while its window is open; the server's sentence is shown as sent. */
  function undo() {
    if (busy || pass === null || !canUndo(pass, Date.now()) || pass.last === null) return;
    const last = pass.last;
    const call = undoCall(last);
    if (call === null) {
      updatePass(applyUndo);
      showToast(laterUndoneLine(last.title), null);
      return;
    }
    hold(async () => {
      const answer = await undoTask(call);
      if (!alive.current) return;
      if (!answer.ok) {
        showToast(refusalLine(answer), null);
        return;
      }
      updatePass(applyUndo);
      showToast(undoneToast(last, answer.sentence), null);
    });
  }

  function openChat(agentId: string) {
    navigation?.openAgent({ agentId });
  }

  function press(action: SortKeyAction) {
    if (action === "undo") {
      undo();
      return;
    }
    if (task === null || busy) return;
    if (action === "hand") hand(task);
    else if (action === "keep") keep(task);
    else if (action === "later") {
      // UI-34: the first Later opens the panel; a second (or Enter on the view) is In a bit.
      if (laterPress(laterPanel, current) === "in_a_bit") inABit(task);
      else {
        setChoosing(null);
        setLaterPanel({ id: task.id, month: null });
      }
    } else if (action === "close") setLaterPanel(null);
    else {
      setLaterPanel(null);
      setChoosing({ id: task.id, note: "" });
    }
  }

  function onKeyDown(event: KeyEventLike) {
    // T-0153: an opened brain page's "That's wrong" box takes typing, so no key acts while a page is open.
    const action = keyAction(event, viewKeyState({ choosing, opened, current, busy, later: laterPanel }));
    if (action !== null) press(action);
  }

  function openSource(link: string) {
    const target = sourceTarget(link);
    if (target.kind === "page") onOpenPage(target.slug, target.path);
    else if (target.kind === "web") openExternal(target.url).catch(() => showToast(LINK_FAILED_LINE, null));
  }

  // React Native's View types have no key events; Paseo's web view passes them through (T-0128).
  // Focus and blur events bubble from Sort's own buttons, so the tracker sees focus enter and leave the view.
  const keyProps = { focusable: true, onKeyDown, onFocus: () => focus.current.focus(), onBlur: () => focus.current.blur() } as unknown as object;

  /** One of the four actions: its label and, on desktop and web, its key as a small key cap (UI-8). */
  function actionButton(action: Exclude<SortKeyAction, "undo" | "close">, label: string, primary: boolean) {
    const box = primary ? styles.actionPrimary : styles.action;
    const ink = primary ? c.surface0 : c.foreground;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: busy }}
        disabled={busy}
        onPress={() => press(action)}
        style={busy ? [box, look.styles.disabled] : box}
      >
        <Text style={primary ? look.styles.buttonPrimaryText : look.styles.buttonSecondaryText}>{label}</Text>
        {showKeys ? (
          <View style={[styles.keyCap, { borderColor: ink }]}>
            <Text style={[styles.keyCapText, { color: ink }]}>{KEY_OF[action]}</Text>
          </View>
        ) : null}
      </Pressable>
    );
  }

  /** UI-34: the Later panel: In a bit (preselected), Tomorrow, Next week or a day from the month grid, and Cancel. */
  function laterChoices(target: Task, panel: LaterPanel) {
    const today = wallDate(new Date());
    const days = laterDays(today);
    const chip = (label: string, onPress: () => void) => (
      <Pressable key={label} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: busy }} disabled={busy} style={styles.reason} onPress={onPress}>
        <Text style={styles.reasonText}>{label}</Text>
      </Pressable>
    );
    const grid = panel.month !== null ? dayGrid(panel.month, today) : null;
    return (
      <View style={styles.laterPanel}>
        <Text style={look.styles.sectionLabel}>{SORT_LABELS.later.toUpperCase()}</Text>
        <View style={styles.whyNot}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={SORT_LABELS.inABit}
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            style={styles.chipOn}
            onPress={() => inABit(target)}
          >
            <Text style={styles.chipOnText}>{SORT_LABELS.inABit}</Text>
            {showKeys ? (
              <View style={[styles.keyCap, { borderColor: c.surface0 }]}>
                <Text style={[styles.keyCapText, { color: c.surface0 }]}>{SORT_LABELS.enterKey}</Text>
              </View>
            ) : null}
          </Pressable>
          {chip(SORT_LABELS.tomorrow, () => laterOn(target, days.tomorrow, today))}
          {chip(SORT_LABELS.nextWeek, () => laterOn(target, days.nextWeek, today))}
          {chip(SORT_LABELS.pickDay, () => setLaterPanel({ id: panel.id, month: panel.month === null ? today.slice(0, 7) : null }))}
          <Button variant="quiet" label={SORT_LABELS.cancel} onPress={() => setLaterPanel(null)} />
        </View>
        {grid !== null ? (
          <View style={{ gap: SPACE.xs }}>
            <View style={styles.monthBar}>
              <Button
                variant="quiet"
                label={"\u2039"}
                accessibilityLabel={SORT_LABELS.prevMonth}
                disabled={grid.prev === null}
                onPress={() => (grid.prev !== null ? setLaterPanel({ id: panel.id, month: grid.prev }) : undefined)}
              />
              <Text style={styles.text}>{monthWords(grid.month)}</Text>
              <Button
                variant="quiet"
                label={"\u203a"}
                accessibilityLabel={SORT_LABELS.nextMonth}
                disabled={grid.next === null}
                onPress={() => (grid.next !== null ? setLaterPanel({ id: panel.id, month: grid.next }) : undefined)}
              />
            </View>
            <View style={styles.weekRow}>
              {WEEK_HEADINGS.map((heading) => (
                <Text key={heading} style={styles.gridHead}>
                  {heading}
                </Text>
              ))}
            </View>
            {grid.weeks.map((week, row) => (
              <View key={grid.month + "-" + row} style={styles.weekRow}>
                {week.map((cell, column) =>
                  cell === null ? (
                    <View key={column} style={styles.dayCell} />
                  ) : (
                    <Pressable
                      key={cell.day}
                      accessibilityRole="button"
                      accessibilityLabel={dayWords(cell.day, today)}
                      accessibilityState={{ disabled: busy || !cell.selectable }}
                      disabled={busy || !cell.selectable}
                      style={cell.selectable ? [styles.dayCell, { borderWidth: 1, borderColor: c.border }] : [styles.dayCell, look.styles.disabled]}
                      onPress={() => laterOn(target, cell.day, today)}
                    >
                      <Text style={styles.reasonText}>{Number(cell.day.slice(8))}</Text>
                    </Pressable>
                  ),
                )}
              </View>
            ))}
          </View>
        ) : null}
        <Text style={styles.meta}>{SORT_LABELS.laterHint}</Text>
      </View>
    );
  }

  let content;
  if (phase.kind === "loading") {
    content = (
      <ReadingColumn centered>
        <Text style={styles.meta}>{SORT_LABELS.loading}</Text>
        <SkeletonRows />
      </ReadingColumn>
    );
  } else if (phase.kind === "refused") {
    content = (
      <ReadingColumn centered>
        <Text style={styles.text}>{phase.line}</Text>
      </ReadingColumn>
    );
  } else if (task === null) {
    content =
      phase.pass.total === 0 ? (
        <EmptyState title={SORT_LABELS.empty} action={{ label: SORT_LABELS.backToToday, onPress: onToday }} />
      ) : (
        <View style={look.styles.empty}>
          <Text style={look.styles.heading}>{SORT_LABELS.allSorted}</Text>
          <Text style={look.styles.emptyBody}>{tallyLine(phase.pass.tally)}</Text>
          <Button variant="primary" label={SORT_LABELS.backToToday} onPress={onToday} />
        </View>
      );
  } else if (openPage !== null) {
    const answer = openedAnswer(opened, current, reads);
    content =
      answer !== null ? (
        <BrainPageView
          key={openPage.card.key}
          type={openPage.card.type}
          name={openPage.card.page}
          title={openPage.card.title}
          answer={answer}
          onBack={() => setOpened(null)}
        />
      ) : null;
  } else {
    const source = task.sources.at(0);
    const canOpen = source !== undefined && sourceTarget(source.link).kind !== "none";
    const now = new Date();
    const parts = sourceParts(task, names);
    const due = dueWords(task.due, now);
    const cards = cardsFor(task, reads);
    const columns = sortColumnStyles(look);
    content = (
      <Columns>
        <View style={columns.reading}>
          <View style={styles.metaRow}>
            <View style={styles.tag}>
              <Text style={styles.meta}>{parts.tool}</Text>
            </View>
            <Text style={styles.meta}>{taskAge(task, now, wallDate(now))}</Text>
            {due !== "" ? <Text style={styles.due}>{"· " + due}</Text> : null}
          </View>
          <Text style={styles.title} accessibilityRole="header">
            {task.title}
          </Text>
          {task.brief !== "" ? <Text style={styles.text}>{task.brief}</Text> : null}
          <View style={styles.quote}>
            {source !== undefined ? <Text style={styles.text}>{source.quote}</Text> : null}
            <View style={styles.attribution}>
              <Text style={styles.meta}>{quoteAttribution(parts) + (canOpen ? " ·" : "")}</Text>
              {canOpen ? (
                <Pressable accessibilityRole="link" accessibilityLabel={SORT_LABELS.openOriginal} onPress={() => openSource(source.link)}>
                  <Text style={styles.link}>{SORT_LABELS.openOriginal}</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
          <Text style={look.styles.sectionLabel}>{SORT_LABELS.zakiWould.toUpperCase()}</Text>
          <Text style={styles.text}>{task.nextStep}</Text>
          <View style={styles.grid}>
            <View style={styles.gridRow}>
              {actionButton("hand", SORT_LABELS.hand, true)}
              {actionButton("keep", SORT_LABELS.keep, false)}
            </View>
            <View style={styles.gridRow}>
              {actionButton("later", SORT_LABELS.later, false)}
              {actionButton("not_for_me", SORT_LABELS.notForMe, false)}
            </View>
          </View>
          {later !== null ? laterChoices(task, later) : null}
          {chooser !== null ? (
            <View style={{ gap: SPACE.s }}>
              <View style={styles.whyNot}>
                <Text style={styles.meta}>{SORT_LABELS.whyNot}</Text>
                {reasonChips().map((chip) => (
                  <Pressable
                    key={chip.reason}
                    accessibilityRole="button"
                    accessibilityLabel={chip.label}
                    style={styles.reason}
                    onPress={() => (busy ? undefined : notForMe(task, chip.reason, chooser.note))}
                  >
                    <Text style={styles.reasonText}>{chip.label}</Text>
                  </Pressable>
                ))}
                <Button variant="quiet" label={SORT_LABELS.cancel} onPress={() => setChoosing(null)} />
              </View>
              <TextInput
                accessibilityLabel={SORT_LABELS.note}
                placeholder={SORT_LABELS.note}
                style={styles.input}
                maxLength={TASK_CAPS.rejectNote}
                value={chooser.note}
                onChangeText={(note: string) => setChoosing({ id: chooser.id, note })}
              />
            </View>
          ) : null}
        </View>
        {cards.length > 0 ? (
          <View style={columns.rail}>
            <Text style={look.styles.sectionLabel}>{SORT_LABELS.fromYourBrain.toUpperCase()}</Text>
            <Text style={styles.meta}>{SORT_LABELS.brainHint}</Text>
            {cards.map(({ card, canOpen: opens }, index) => (
              <Pressable
                key={card.key}
                accessibilityRole="button"
                accessibilityLabel={"Open page " + card.title}
                accessibilityState={{ disabled: !opens }}
                disabled={!opens}
                onPress={() => setOpened({ taskId: task.id, card })}
                style={styles.page}
              >
                <Text style={styles.meta}>{card.kind}</Text>
                <Text style={styles.pageTitle}>{card.title}</Text>
                {card.summary !== "" ? (
                  <Text style={styles.meta} numberOfLines={cardSummaryLines(task, reads, index)}>
                    {card.summary}
                  </Text>
                ) : null}
              </Pressable>
            ))}
          </View>
        ) : null}
      </Columns>
    );
  }

  const toastAction = toast?.action ?? null;
  const fill = pass !== null ? progressFill(pass) : 0;
  return (
    <View ref={viewRef} style={styles.root} {...keyProps}>
      <ScrollView style={look.styles.screen} contentContainerStyle={look.styles.content}>
        <View style={styles.bar}>
          <Button variant="quiet" label={"\u2039 " + backLabel} accessibilityLabel={backLabel} onPress={onBack} />
          <View style={styles.progress}>
            <Text style={styles.barText}>{SORT_LABELS.heading}</Text>
            {pass !== null && pass.total > 0 ? (
              <>
                <View style={styles.track}>
                  <View style={[styles.fill, { width: `${Math.round(fill * 100)}%` as const }]} />
                </View>
                <Text style={styles.barText}>{progressLine(pass)}</Text>
              </>
            ) : null}
          </View>
        </View>
        {content}
      </ScrollView>
      {toast !== null ? (
        <Toast
          key={toast.seq}
          message={toast.message}
          action={
            toastAction === null
              ? undefined
              : toastAction.kind === "undo"
                ? { label: SORT_LABELS.undo, onPress: undo }
                : { label: SORT_LABELS.openChat, onPress: () => openChat(toastAction.agentId) }
          }
          onDismiss={() => setToast((before) => (before !== null && before.seq === toast.seq ? null : before))}
        />
      ) : null}
    </View>
  );
}
