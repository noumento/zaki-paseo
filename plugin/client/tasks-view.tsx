// The Tasks tab (BT-5c/T-0132: UI-5, UI-2, UI-18; keeps TSK-5's link rule, TSK-6's moves, TSK-7's reasons,
// PRJ-8's project line, control and filter, and the T-0090 note). A list of to-do and in-progress tasks grouped
// by due date, with chips whose rows and counts come from today.read's states (never worked out here), "Not for
// me" and "Done" behind their own chips, a suggestions banner, and a preview of the selected task beside the
// list (in its place on a narrow window, with a way back). BT-5c/T-0152 (UI-19, screenshot 04): a fixed-width list
// pane and the preview pane with a thin divider, the four state chips on one row, the project control and the set-aside
// chips compact beneath them, the banner inside the list, and a preview of one meta line, the title, the why, a quote
// card per source and the actions. Every word comes from task-labels.ts; every set
// from tasks-list.ts. Task-file text (titles, quotes, why, next step, authors, wording) is plain Text only: this
// file imports no Markdown. A related brain page opens in place through brain-body.tsx, the brain view's own
// renderer. Every action lists the tasks and today.read again, whatever it answered. One action at a time.
import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { brainPageReadRpc } from "../shared/brain-rpc";
import { projectsListRpc, type ProjectsListOutput, proposalsListRpc, type ProposalsListOutput } from "../shared/projects-rpc";
import { REJECT_REASONS, type RejectReason, type Task, type TaskStatus } from "../shared/tasks";
import {
  tasksBringBackRpc,
  tasksListRpc,
  type TasksListOutput,
  tasksMoveRpc,
  tasksSetAsideRpc,
  tasksNextStepRpc,
  tasksRejectRpc,
  tasksSetProjectRpc,
  taskSessionTitle,
  tasksStartRpc,
} from "../shared/tasks-rpc";
import { todayReadRpc, type TodayReadOutput } from "../shared/today-rpc";
import { BrainPageBody } from "./brain-body";
import { comeBackActions, type ListChip, listRows, replyTarget, shownComeBack, shownListChip, splitComingBack } from "./come-back-list";
import { chaseUpInput, showsChaseUp } from "./chase-up";
import { NotNowPanel } from "./not-now-panel";
import { afterDone, type FollowUpOffer, followUpInput, offerShown } from "./follow-up-offer";
import { pageView } from "./brain-labels";
import { LINK_FAILED_LINE, unreachableLine } from "./failure-lines";
import { ALL_FILTER, canChangeProject, choiceDisabled, effectiveFilter, filterOptions, filterTasks, projectChoices, type ProjectFilter, projectFilterLabel, projectsListLines, sameFilter } from "./project-filter";
import { latestRequestGate } from "./run-labels";
import { type CardRead, cardKey, cardsFor, type Opened, openedAnswer, openFor, type Reads, settleRead, startReads } from "./sort-session";
import { OPEN_PAGE_LINE, type SourceTarget } from "./source-target";
import {
  ACTION_LABELS,
  actionRefusalLine,
  bannerParts,
  becameVisible,
  chatLine,
  CHIP_LABELS,
  COME_BACK_LABELS,
  comeBackPreviewLine,
  comeBackRefusalLine,
  comeBackRowLine,
  EDIT_LABELS,
  emptyListLine,
  FOLLOW_UP_LABELS,
  followUpLine,
  GROUP_TITLES,
  listLines,
  MENU_LABELS,
  PREVIEW_HEADINGS,
  previewModel,
  REJECT_REASON_LABELS,
  rejectNotice,
  setAsideNotice,
  setProjectNotice,
  startRefusalLine,
  STATE_WORDS,
  TASKS_LINES,
  todayLine,
} from "./task-labels";
import {
  actionLayout,
  type ChipId,
  chipCounts,
  groupDay,
  groupTasks,
  type MenuItem,
  type PreviewAction,
  previewActions,
  type RowState,
  rowState,
  SET_ASIDE_CHIPS,
  STATE_CHIPS,
  TASK_CHIPS,
  taskStates,
} from "./tasks-list";
import { Button, Chip, Column, Columns, EmptyState, ReadingColumn, Row, SectionHeader, SkeletonRows, StateDot, useLook } from "./ui/components";
import { type DotTone, RADIUS, SPACE, TEXT } from "./ui/look";
import { openExternal } from "./web";

type Navigation = PluginScreenProps["navigation"];

/** UI-19, screenshot 04: the list pane's fixed width on a wide window. */
const LIST_WIDTH = 420;

/** T-0312 (UI-32): Coming back sits before Not for me and Done. */
const COMING_BACK_CHIP: ListChip = "coming-back";

/** How often today.read is asked again while any in-progress task exists, so chips follow the chats. */
const TODAY_POLL_MS = 15_000;

const DOT_TONES: Readonly<Record<RowState, DotTone>> = {
  new: "accent",
  todo: "muted",
  "zaki-on-it": "accent",
  "needs-you": "warning",
  "ready-to-review": "success",
  "ready-for-you": "success",
  done: "success",
  "not-for-me": "muted",
};

const unreachable = unreachableLine;

/** The first line of the brief, for a row's subtitle; none when the brief is empty. */
const whyLine = (task: Task) => (task.brief === "" ? undefined : task.brief.split("\n")[0]);

export function TasksView(props: {
  navigation: Navigation;
  /** PG-7: opens a project page; without it, a page link shows OPEN_PAGE_LINE. */
  onOpenPage?: (slug: string, path: string) => void;
  /** UI-5's "Sort now". Until Sort mode (T-0134) passes this, Sort now opens this list on the New chip. */
  onSortNow?: () => void;
  /** Whether the tab is showing; it stays mounted while hidden, and re-reads its lists when shown again (T-0152 rt1 B1). */
  visible?: boolean;
  /** T-0163: his tools' names by source id (sourceNames of connectors.list), as Sort is given them. */
  names?: Readonly<Record<string, string>>;
}) {
  const look = useLook();
  const c = look.colors;
  const s = useMemo(
    () => ({
      text: { color: c.foreground, fontSize: TEXT.m },
      muted: { color: c.foregroundMuted, fontSize: TEXT.s },
      heading: { color: c.foreground, fontSize: TEXT.title, fontWeight: "600" as const },
      label: { color: c.foregroundMuted, fontSize: TEXT.xs, fontWeight: "600" as const },
      input: { padding: SPACE.s, borderWidth: 1, borderRadius: RADIUS.s, borderColor: c.border, color: c.foreground, fontSize: TEXT.m },
      wrap: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.s },
      controls: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, justifyContent: "space-between" as const, gap: SPACE.s },
      toggle: { color: c.foregroundMuted, fontSize: TEXT.s },
      toggleOn: { color: c.foreground, fontSize: TEXT.s, fontWeight: "600" as const },
      banner: { flexDirection: "row" as const, alignItems: "center" as const, gap: SPACE.s, paddingVertical: SPACE.s, paddingHorizontal: SPACE.m, borderRadius: RADIUS.m, backgroundColor: c.surface2 },
      badge: { minWidth: 22, paddingHorizontal: SPACE.xs, paddingVertical: 2, borderRadius: RADIUS.s, alignItems: "center" as const, backgroundColor: c.accent },
      badgeText: { color: c.accentForeground, fontSize: TEXT.xs, fontWeight: "600" as const },
      bannerWords: { flex: 1, color: c.foreground, fontSize: TEXT.s },
      bannerAction: { color: c.foreground, fontSize: TEXT.s, fontWeight: "600" as const },
      why: { color: c.foreground, fontSize: TEXT.body },
      card: { gap: SPACE.xs, padding: SPACE.m, borderWidth: 1, borderRadius: RADIUS.m, borderColor: c.border, backgroundColor: c.surface1 },
      divider: { height: 1, alignSelf: "stretch" as const, backgroundColor: c.border },
      // T-0163: Sort's brain card (sort-view.tsx), so From your brain looks the same on both.
      brainCard: { padding: SPACE.m, borderWidth: 1, borderColor: c.border, borderRadius: RADIUS.m, gap: SPACE.xs, backgroundColor: c.surface0 },
      brainTitle: { color: c.foreground, fontSize: TEXT.m, fontWeight: "600" as const },
      // T-0312 (UI-32): a task that is back says why at the top of its preview.
      backLine: { color: c.foreground, fontSize: TEXT.m, fontWeight: "600" as const },
    }),
    [c],
  );

  const listTasks = useRpc(tasksListRpc);
  const readToday = useRpc(todayReadRpc);
  const readPage = useRpc(brainPageReadRpc);
  const moveTask = useRpc(tasksMoveRpc);
  const editNextStep = useRpc(tasksNextStepRpc);
  const rejectTask = useRpc(tasksRejectRpc);
  const startTask = useRpc(tasksStartRpc);
  const setProject = useRpc(tasksSetProjectRpc);
  const listProjects = useRpc(projectsListRpc);
  const listProposals = useRpc(proposalsListRpc);
  const setAsideTask = useRpc(tasksSetAsideRpc);
  const bringBackTask = useRpc(tasksBringBackRpc);
  // The callers are held in a ref so the effects below run once per mount.
  const callers = { listTasks, readToday, readPage, moveTask, editNextStep, rejectTask, startTask, setProject, listProjects, listProposals, setAsideTask, bringBackTask, navigation: props.navigation, onOpenPage: props.onOpenPage };
  const rpc = useRef(callers);
  rpc.current = callers;

  const [answer, setAnswer] = useState<TasksListOutput | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [today, setToday] = useState<TodayReadOutput | null>(null);
  const [todayError, setTodayError] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectsListOutput | null>(null);
  const [proposals, setProposals] = useState<ProposalsListOutput | null>(null);
  const [chip, setChip] = useState<ListChip>("all");
  const [filter, setFilter] = useState<ProjectFilter>(ALL_FILTER);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [rejecting, setRejecting] = useState<{ id: string; note: string } | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  // T-0163: the selected task's related pages, read once when it is selected, and the card opened in place.
  const [reads, setReads] = useState<Reads | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  // T-0312 (UI-31): the task whose Not now panel is open.
  const [notNowFor, setNotNowFor] = useState<string | null>(null);
  // T-0316 (UI-36): the follow-up offered after Done, dropped when another task is chosen.
  const [followUp, setFollowUp] = useState<FollowUpOffer | null>(null);
  useEffect(() => setFollowUp((before) => (before !== null && before.id === selectedId ? before : null)), [selectedId]);
  // rt1 S1: the selection as it is when an answer lands, read by markDone.
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;

  // Nothing lands after the view unmounts, and only the newest answer of each read lands.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const listGate = useRef(latestRequestGate());
  const todayGate = useRef(latestRequestGate());
  const projectsGate = useRef(latestRequestGate());
  const proposalsGate = useRef(latestRequestGate());

  const refreshToday = useCallback(() => {
    const token = todayGate.current.next();
    const current = () => alive.current && todayGate.current.isLatest(token);
    rpc.current.readToday({}).then(
      (result) => {
        if (!current()) return;
        setToday(result);
        setTodayError(null);
      },
      (error) => {
        if (!current()) return;
        // A failed newest read drops the earlier answer, so no chip stays counted from it.
        setToday(null);
        setTodayError(unreachable(error));
      },
    );
  }, []);

  const refresh = useCallback(() => {
    const token = listGate.current.next();
    const current = () => alive.current && listGate.current.isLatest(token);
    setListError(null);
    rpc.current.listTasks({}).then(
      (result) => {
        if (current()) setAnswer(result);
      },
      (error) => {
        if (current()) {
          setAnswer(null);
          setListError(unreachable(error));
        }
      },
    );
    refreshToday();
    // A list that cannot be reached reads as not listed: the filter offers All and No project.
    const projectsToken = projectsGate.current.next();
    rpc.current.listProjects({}).then(
      (result) => {
        if (alive.current && projectsGate.current.isLatest(projectsToken)) setProjects(result);
      },
      () => {
        if (alive.current && projectsGate.current.isLatest(projectsToken)) setProjects(null);
      },
    );
    const proposalsToken = proposalsGate.current.next();
    rpc.current.listProposals({}).then(
      (result) => {
        if (alive.current && proposalsGate.current.isLatest(proposalsToken)) setProposals(result);
      },
      () => {
        if (alive.current && proposalsGate.current.isLatest(proposalsToken)) setProposals(null);
      },
    );
  }, [refreshToday]);

  useEffect(refresh, [refresh]);

  // T-0152 rt1 B1: back from another tab or Sort mode, the lists are read again (the mount read covers the first showing).
  const visible = props.visible ?? true;
  const wasVisible = useRef(visible);
  useEffect(() => {
    if (becameVisible(wasVisible.current, visible)) refresh();
    wasVisible.current = visible;
  }, [visible, refresh]);

  const tasks = answer !== null && answer.ok ? answer.tasks : [];
  const hasInProgress = tasks.some((task) => task.status === "in_progress");
  useEffect(() => {
    if (!hasInProgress) return;
    const timer = setInterval(refreshToday, TODAY_POLL_MS);
    return () => clearInterval(timer);
  }, [hasInProgress, refreshToday]);

  /** Runs one task call, shows the sentence `after` makes of its answer, then lists again whatever it answered. */
  function act<T>(call: () => Promise<T>, after: (result: T) => string | null) {
    setBusy(true);
    setNotice(null);
    call()
      .then(
        (result) => {
          if (alive.current) setNotice(after(result));
        },
        (error) => {
          if (alive.current) setNotice(unreachable(error));
        },
      )
      .finally(() => {
        if (!alive.current) return;
        setBusy(false);
        refresh();
      });
  }

  function move(id: string, target: TaskStatus) {
    act(() => rpc.current.moveTask({ id, target }), actionRefusalLine);
  }

  /** TSK-8: hands the task to Zaki, then opens its chat, or names its tab where the host cannot navigate. UI-35: or its chase-up. */
  function start(id: string, chaseUp = false) {
    act(
      () => rpc.current.startTask(chaseUp ? chaseUpInput(id) : { id }),
      (result) => {
        if (!result.ok) return startRefusalLine(result);
        const nav = rpc.current.navigation;
        if (nav) {
          nav.openAgent({ agentId: result.agentId });
          return null;
        }
        return chatLine(result.sessionTitle);
      },
    );
  }

  function openChat(task: Task, agentId: string) {
    const nav = rpc.current.navigation;
    if (nav) nav.openAgent({ agentId });
    else setNotice(chatLine(taskSessionTitle(task.title)));
  }

  /** Saves the next step and, for Save and keep, then keeps the task. The editor closes only for this task (T-0095 R13). */
  function saveNextStep(id: string, text: string, thenKeep: boolean) {
    act(
      async () => {
        const saved = await rpc.current.editNextStep({ id, text });
        if (!saved.ok || !thenKeep) return saved;
        return rpc.current.moveTask({ id, target: "todo" });
      },
      (result) => {
        if (result.ok) setEditing((before) => (before !== null && before.id === id ? null : before));
        return actionRefusalLine(result);
      },
    );
  }

  function reject(task: Task, reason: RejectReason, note: string) {
    const id = task.id;
    act(
      () => rpc.current.rejectTask(note === "" ? { id, reason } : { id, reason, note }),
      (result) => {
        if (!result.ok) return actionRefusalLine(result);
        setRejecting((before) => (before !== null && before.id === id ? null : before));
        return rejectNotice(result, task.title);
      },
    );
  }

  function chooseProject(id: string, project: string | null) {
    setChoosing(null);
    act(() => rpc.current.setProject({ id, project }), setProjectNotice);
  }

  /** T-0312 (UI-31, R6): sets the task aside; on success the panel closes and the selection clears, as the task leaves the list. */
  function setAside(input: { id: string; on: string; watch: string | null }) {
    act(
      () => rpc.current.setAsideTask(input),
      (result) => {
        if (!result.ok) return comeBackRefusalLine(result);
        setNotNowFor((before) => (before === input.id ? null : before));
        setSelectedId((before) => (before === input.id ? null : before));
        return setAsideNotice(result.task, day);
      },
    );
  }

  /** T-0316 (UI-36): Done, the one call it was before; once the server says done, the follow-up is offered from the task it returned. */
  function markDone(id: string) {
    act(
      () => rpc.current.moveTask({ id, target: "done" }),
      (result) => {
        setFollowUp(afterDone(result, day, selectedRef.current));
        return actionRefusalLine(result);
      },
    );
  }

  /** T-0312 (UI-32, rt1 N1): Bring back now; the server's refusal is shown as sent; on success the selection clears, as after Not now. */
  function bringBack(id: string) {
    act(
      () => rpc.current.bringBackTask({ id }),
      (result) => {
        if (!result.ok) return comeBackRefusalLine(result);
        setSelectedId((before) => (before === id ? null : before));
        return null;
      },
    );
  }

  /** T-0163: the "⋯" menu's items do what their buttons did; choosing one closes the menu. */
  function pressMenu(task: Task, item: MenuItem) {
    setMenuFor(null);
    if (item === "edit") setEditing({ id: task.id, text: task.nextStep });
    else setChoosing(task.id);
  }

  /** TSK-5, PG-7: a page link goes to the page route, a web address to openExternal; nothing else opens. */
  function openTarget(target: SourceTarget) {
    if (target.kind === "page") {
      const open = rpc.current.onOpenPage;
      if (open) open(target.slug, target.path);
      else setNotice(OPEN_PAGE_LINE);
      return;
    }
    if (target.kind === "web") {
      openExternal(target.url).catch(() => {
        if (alive.current) setNotice(LINK_FAILED_LINE);
      });
    }
  }

  function sortNow() {
    if (props.onSortNow) props.onSortNow();
    else setChip("new");
  }

  const shownFilter = effectiveFilter(filter, projects);
  const filtered = filterTasks(tasks, shownFilter);
  const states = taskStates(today);
  // T-0312 (UI-32): the day the due groups use; the tasks coming back on it leave every existing chip for Coming back.
  const day = groupDay(today, new Date());
  const split = splitComingBack(filtered, day);
  const counts = chipCounts(split.listed, states);
  // A state chip whose count is unknown shows All rather than an empty sentence it cannot know (S1).
  const shown = shownListChip(chip, counts);
  const rows = listRows(split, states, shown);
  const chipLabel = (id: ListChip) => (id === "coming-back" ? COME_BACK_LABELS.chip : CHIP_LABELS[id]);
  const datedChip = shown === "all" || shown === "needs-you" || shown === "zaki-on-it" || shown === "ready-to-review";
  const sections = datedChip
    ? groupTasks(rows, day).map((group) => ({ key: group.group, title: GROUP_TITLES[group.group], tasks: group.tasks }))
    : rows.length > 0
      ? [{ key: shown, title: chipLabel(shown), tasks: rows }]
      : [];
  const selected = selectedId === null ? null : (tasks.find((task) => task.id === selectedId) ?? null);

  // T-0163 (UI-5): each related page of the selected task is read once when it is selected, as Sort does; an
  // answer that lands after another task was selected is dropped (settleRead).
  useEffect(() => {
    if (selected === null || selected.related.length === 0) {
      setReads(null);
      return;
    }
    const taskId = selected.id;
    setReads(startReads(selected));
    selected.related.forEach((page, index) => {
      const key = cardKey(page, index);
      const settle = (read: CardRead) => {
        if (alive.current) setReads((before) => settleRead(before, taskId, key, read));
      };
      rpc.current.readPage({ type: page.type, name: page.page }).then(
        (answer) => settle({ kind: "answer", answer }),
        (error) => settle({ kind: "unreachable", line: unreachable(error) }),
      );
    });
  }, [selected?.id]);
  const suggestions = today !== null && today.ok ? today.suggestions.count : null;
  const banner = suggestions === null ? null : bannerParts(suggestions);
  const lines = [...(listError !== null ? [listError] : listLines(answer)), ...projectsListLines(projects), ...[todayError ?? todayLine(today)].filter((line): line is string => line !== null)];

  function renderRow(task: Task) {
    const state = rowState(task, states);
    return (
      <Row
        key={task.id}
        title={task.title}
        subtitle={comeBackRowLine(task, day) ?? whyLine(task)}
        meta={state === null ? undefined : STATE_WORDS[state]}
        leading={state === null ? undefined : <StateDot tone={DOT_TONES[state]} />}
        selected={task.id === selectedId}
        onPress={() => setSelectedId(task.id)}
      />
    );
  }

  function renderAction(task: Task, action: PreviewAction, index: number) {
    const variant = index === 0 ? "primary" : "secondary";
    const label = ACTION_LABELS[action.kind];
    const a11y = label + ": " + task.title;
    switch (action.kind) {
      case "done":
        return <Button key={action.kind} variant={variant} label={label} accessibilityLabel={a11y} disabled={busy} onPress={() => markDone(task.id)} />;
      case "keep":
      case "back-to-todo":
      case "back-to-suggestions":
        return <Button key={action.kind} variant={variant} label={label} accessibilityLabel={a11y} disabled={busy} onPress={() => move(task.id, action.target)} />;
      case "start":
        return <Button key={action.kind} variant={variant} label={label} accessibilityLabel={a11y} disabled={busy} onPress={() => start(task.id)} />;
      case "reject":
        return <Button key={action.kind} variant={variant} label={label} accessibilityLabel={a11y} disabled={busy} onPress={() => setRejecting({ id: task.id, note: "" })} />;
      case "edit":
        return <Button key={action.kind} variant={variant} label={label} accessibilityLabel={a11y} onPress={() => setEditing({ id: task.id, text: task.nextStep })} />;
      case "open-chat":
        return <Button key={action.kind} variant={variant} label={label} accessibilityLabel={a11y} onPress={() => openChat(task, action.agentId)} />;
    }
  }

  function renderPreview(task: Task) {
    const state = rowState(task, states);
    const view = previewModel(task, state, projects, proposals, props.names ?? {}, new Date());
    const editingThis = editing !== null && editing.id === task.id;
    const rejectingThis = rejecting !== null && rejecting.id === task.id;
    const layout = actionLayout(previewActions(task, today), task.status);
    const menuOpen = menuFor === task.id;
    const cards = cardsFor(task, reads);
    const openCard = openFor(opened, task.id);
    const openAnswer = openedAnswer(opened, task.id, reads);
    // T-0312 (UI-31, UI-32): comeBackOf's answer on the list's day, what sits beside the usual actions, and the reply to open.
    const comeBack = shownComeBack(task, day);
    const comeBackLine = comeBackPreviewLine(task, day);
    const extra = comeBackActions(task, today, day);
    const reply = comeBack !== null && comeBack.state === "back" && comeBack.reason === "reply" ? replyTarget(task) : null;
    return (
      <ReadingColumn>
        {comeBackLine !== null ? (
          <View style={s.wrap}>
            <Text style={s.backLine}>{comeBackLine}</Text>
            {reply !== null ? (
              <Pressable accessibilityRole="link" accessibilityLabel={COME_BACK_LABELS.openReply} onPress={() => openTarget(reply)}>
                <Text style={s.muted}>{"· " + COME_BACK_LABELS.openReply + " \u2197"}</Text>
              </Pressable>
            ) : null}
            {showsChaseUp(task, day) ? <Button label={COME_BACK_LABELS.chaseUp} disabled={busy} onPress={() => start(task.id, true)} /> : null}
          </View>
        ) : null}
        {view.meta !== "" ? (
          <View style={s.wrap}>
            {state !== null ? <StateDot tone={DOT_TONES[state]} /> : null}
            <Text style={s.muted}>{view.meta}</Text>
          </View>
        ) : null}
        <Text style={s.heading}>{view.title}</Text>
        {view.rejected !== null ? <Text style={s.muted}>{view.rejected}</Text> : null}
        {view.why !== null ? <Text style={s.why}>{view.why}</Text> : null}
        {view.sources.map((source, i) => (
          <View key={"source|" + i} style={s.card}>
            <Text style={s.text}>{source.quote}</Text>
            <View style={s.wrap}>
              <Text style={s.muted}>{source.from}</Text>
              {source.open !== null ? (
                <Pressable
                  accessibilityRole="link"
                  accessibilityLabel={source.open.label}
                  onPress={() => {
                    if (source.open !== null) openTarget(source.open.target);
                  }}
                >
                  <Text style={s.muted}>{"· " + source.open.label + " \u2197"}</Text>
                </Pressable>
              ) : null}
            </View>
            {source.refused !== null ? <Text style={s.muted}>{source.refused}</Text> : null}
          </View>
        ))}
        {editingThis ? (
          <View style={{ gap: SPACE.s }}>
            <TextInput
              accessibilityLabel={PREVIEW_HEADINGS.nextStep}
              multiline
              style={s.input}
              value={editing.text}
              onChangeText={(text) => setEditing({ id: task.id, text })}
            />
            <View style={s.wrap}>
              <Button label={EDIT_LABELS.save} disabled={busy} onPress={() => saveNextStep(task.id, editing.text, false)} />
              {task.status === "triage" ? <Button label={EDIT_LABELS.saveAndKeep} disabled={busy} onPress={() => saveNextStep(task.id, editing.text, true)} /> : null}
              <Button variant="quiet" label={EDIT_LABELS.cancel} onPress={() => setEditing(null)} />
            </View>
          </View>
        ) : (
          <Text style={s.text}>{view.nextStep}</Text>
        )}
        <View style={s.wrap}>
          {extra.some((action) => action.kind === "bring-back") ? (
            <Button label={COME_BACK_LABELS.bringBack} accessibilityLabel={COME_BACK_LABELS.bringBack + ": " + task.title} disabled={busy} onPress={() => bringBack(task.id)} />
          ) : null}
          {layout.buttons.map((action, index) => renderAction(task, action, index))}
          {extra.some((action) => action.kind === "not-now") ? (
            <Button
              label={COME_BACK_LABELS.notNow}
              accessibilityLabel={COME_BACK_LABELS.notNow + ": " + task.title}
              disabled={busy}
              onPress={() => setNotNowFor(notNowFor === task.id ? null : task.id)}
            />
          ) : null}
          {layout.menu.length > 0 ? (
            <Button label={TASKS_LINES.more} accessibilityLabel={TASKS_LINES.moreActions + ": " + task.title} onPress={() => setMenuFor(menuOpen ? null : task.id)} />
          ) : null}
        </View>
        {followUp !== null && offerShown(followUp, task) ? (
          <View style={{ gap: SPACE.s }}>
            <Text style={s.text}>{followUpLine(followUp, day)}</Text>
            <View style={s.wrap}>
              <Button label={FOLLOW_UP_LABELS.yes} accessibilityLabel={FOLLOW_UP_LABELS.yes + ": " + task.title} disabled={busy} onPress={() => setAside(followUpInput(followUp))} />
              <Button variant="quiet" label={FOLLOW_UP_LABELS.no} accessibilityLabel={FOLLOW_UP_LABELS.no + ": " + task.title} onPress={() => setFollowUp(null)} />
            </View>
          </View>
        ) : null}
        {notNowFor === task.id && extra.some((action) => action.kind === "not-now") ? (
          <NotNowPanel key={task.id} task={task} day={day} busy={busy} textStyle={s.text} mutedStyle={s.muted} inputStyle={s.input} onConfirm={setAside} onCancel={() => setNotNowFor(null)} />
        ) : null}
        {menuOpen ? (
          <View style={s.wrap}>
            {layout.menu.map((item) => (
              <Button
                key={item}
                label={MENU_LABELS[item]}
                accessibilityLabel={(item === "project" ? "Change the project of " : MENU_LABELS[item] + ": ") + task.title}
                disabled={item === "project" && busy}
                onPress={() => pressMenu(task, item)}
              />
            ))}
          </View>
        ) : null}
        {canChangeProject(task.status) && choosing === task.id ? (
          <View style={s.wrap}>
            {projectChoices(projects).map((choice) => (
              <Button
                key={choice.project ?? "|none"}
                label={choice.label + (choice.project === task.project ? TASKS_LINES.current : "")}
                accessibilityLabel={"Set the project of " + task.title + " to " + choice.label}
                disabled={busy || choiceDisabled(choice, task)}
                onPress={() => chooseProject(task.id, choice.project)}
              />
            ))}
            <Button variant="quiet" label={EDIT_LABELS.cancel} onPress={() => setChoosing(null)} />
          </View>
        ) : null}
        {rejectingThis ? (
          <View style={{ gap: SPACE.s }}>
            <Text style={s.text}>{TASKS_LINES.rejectPrompt}</Text>
            <TextInput
              accessibilityLabel={TASKS_LINES.rejectNote}
              placeholder={TASKS_LINES.rejectNote}
              style={s.input}
              value={rejecting.note}
              onChangeText={(note) => setRejecting({ id: task.id, note })}
            />
            <View style={s.wrap}>
              {REJECT_REASONS.map((reason) => (
                <Chip key={reason} label={REJECT_REASON_LABELS[reason]} onPress={() => (busy ? undefined : reject(task, reason, rejecting.note))} />
              ))}
              <Button variant="quiet" label={EDIT_LABELS.cancel} onPress={() => setRejecting(null)} />
            </View>
          </View>
        ) : null}
        {cards.length > 0 ? (
          <View style={{ gap: SPACE.s }}>
            <View style={s.divider} />
            <SectionHeader title={PREVIEW_HEADINGS.related} />
            {cards.map(({ card, canOpen }) => (
              <View key={card.key} style={{ gap: SPACE.s }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={"Open page " + card.title}
                  accessibilityState={{ disabled: !canOpen }}
                  disabled={!canOpen}
                  onPress={() => setOpened({ taskId: task.id, card })}
                  style={s.brainCard}
                >
                  <Text style={s.muted}>{card.kind}</Text>
                  <Text style={s.brainTitle}>{card.title}</Text>
                  {card.summary !== "" ? <Text style={s.muted}>{card.summary}</Text> : null}
                </Pressable>
                {openCard !== null && openCard.card.key === card.key && openAnswer !== null ? (
                  <View style={{ gap: SPACE.s }}>
                    <Button variant="quiet" label={TASKS_LINES.close} accessibilityLabel={"Close " + card.title} onPress={() => setOpened(null)} />
                    <BrainPageBody view={pageView(openAnswer)} textStyle={s.text} mutedStyle={s.muted} />
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
      </ReadingColumn>
    );
  }

  const setAsideToggle = (id: ListChip) => {
    // T-0312 (UI-32): Coming back's count is the number of its rows, as every other chip's is.
    const count = id === "coming-back" ? split.comingBack.length : counts[id];
    const on = id === shown;
    return (
      <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => setChip(on ? "all" : id)}>
        <Text style={on ? s.toggleOn : s.toggle}>{chipLabel(id) + (count === null ? "" : " " + count)}</Text>
      </Pressable>
    );
  };

  /** T-0163 (UI-5, screenshot 04): a compact chip, so the four fit the list or wrap, never scroll sideways. */
  const stateChip = (id: ChipId, count: number | null, on: boolean, onPress: () => void) => {
    const label = CHIP_LABELS[id] + (count === null ? "" : " " + count);
    return (
      <Pressable
        key={id}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: on }}
        onPress={onPress}
        style={[look.styles.chip, on ? look.styles.chipSelected : null, TASK_CHIPS.chip]}
      >
        <Text style={on ? look.styles.chipTextSelected : look.styles.chipText}>{label}</Text>
      </Pressable>
    );
  };

  const list = (
    <View style={{ gap: SPACE.m }}>
      <View style={TASK_CHIPS.row}>
        {STATE_CHIPS.map((id) => {
          const count = counts[id];
          const off = count === null;
          return stateChip(id, count, id === shown, () => {
            if (!off) setChip(id);
          });
        })}
        {shown === "new" ? stateChip("new", counts.new, true, () => setChip("new")) : null}
      </View>
      <View style={s.controls}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: filterOpen }} onPress={() => setFilterOpen(!filterOpen)}>
          <Text style={s.toggle}>{projectFilterLabel(filter, projects) + " \u25BE"}</Text>
        </Pressable>
        <View style={s.wrap}>{[COMING_BACK_CHIP, ...SET_ASIDE_CHIPS].map(setAsideToggle)}</View>
      </View>
      {filterOpen ? (
        <View style={s.wrap}>
          {filterOptions(projects).map((option) => (
            <Chip
              key={option.filter.kind === "project" ? "project|" + option.filter.slug : option.filter.kind}
              label={option.label}
              selected={sameFilter(option.filter, shownFilter)}
              onPress={() => {
                setFilter(option.filter);
                setFilterOpen(false);
              }}
            />
          ))}
        </View>
      ) : null}
      {banner !== null ? (
        <Pressable accessibilityRole="button" accessibilityLabel={banner.count + " " + banner.words + ". " + TASKS_LINES.sortNow} onPress={sortNow} style={s.banner}>
          <View style={s.badge}>
            <Text style={s.badgeText}>{banner.count}</Text>
          </View>
          <Text style={s.bannerWords}>{banner.words}</Text>
          <Text style={s.bannerAction}>{TASKS_LINES.sortNow}</Text>
        </Pressable>
      ) : null}
      {lines.map((line, i) => (
        <Text key={"line|" + i} style={s.text}>
          {line}
        </Text>
      ))}
      {notice !== null ? <Text style={s.text}>{notice}</Text> : null}
      {answer === null && listError === null ? (
        <SkeletonRows />
      ) : sections.length === 0 ? (
        <EmptyState title={shown === "coming-back" ? COME_BACK_LABELS.empty : emptyListLine(shown, suggestions)} />
      ) : (
        sections.map((section) => (
          <View key={section.key} style={{ gap: SPACE.xs }}>
            <SectionHeader title={section.title} count={section.tasks.length} />
            {section.tasks.map(renderRow)}
          </View>
        ))
      )}
    </View>
  );

  // UI-5: on a narrow window the preview replaces the list, with a way back.
  if (look.narrow) {
    if (selected === null) return list;
    return (
      <View style={{ gap: SPACE.m }}>
        <Button variant="quiet" label={TASKS_LINES.backToList} onPress={() => setSelectedId(null)} />
        {notice !== null ? <Text style={s.text}>{notice}</Text> : null}
        {renderPreview(selected)}
      </View>
    );
  }
  return (
    <Columns>
      <Column width={LIST_WIDTH}>{list}</Column>
      <Column>
        {selected === null ? (
          // T-0163: the empty preview's sentence is quiet grey, not a bold title.
          <View style={look.styles.empty}>
            <Text style={look.styles.emptyBody}>{TASKS_LINES.noSelection}</Text>
          </View>
        ) : (
          renderPreview(selected)
        )}
      </Column>
    </Columns>
  );
}
