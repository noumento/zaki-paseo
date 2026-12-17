// How you work in the Brain tab (BT-5g/T-0210: TTY-4, UI-10, UI-22). His task types, listed beside the kinds of
// page and marked On or Off, each opening like a brain page: its kind in small capitals, its name, Status and Part
// of, then the sections that hold lines, each line as written (cited ids included) as plain Text with "That's
// wrong" on the line he points at or presses. Turn off and Turn on change only the page's status. Every word comes
// from how-you-work-labels.ts; the screen only draws. A page goes to the server by its slug only.
// STY-4, UI-10 (BT-5h/T-0245): under the task types, "How you write" (his style file) and one row per person he writes
// to, each opening as its lines exactly as stored, each line plain Text, with "That's wrong" naming the file by
// person only (null for the style file, the slug for a person).
// LRN-6, LRN-4 (BT-5h/T-0232): a top-level task type page ends with its Skill section (skills.read): the version in use,
// each version with the chats it came from as plain Text, Turn off or Turn on, Use version n, and Let Zaki learn this
// again; a child page shows one line, and Turn off when its own skill is still installed (rt1 S2). After any change
// the section reads the skill again.
// LRN-10 (BT-5h/T-0246): a child page also offers Make this a kind of work of its own (task-types.make-top-level); once it
// saves, the page and its row lose their parent in place and the section shows a top-level page's skill.
// TRU-1, US-LRN-7 (BT-5i/T-0254): a page shows How much Zaki does: the three trust levels, the current one selected,
// each with its sentence, and the fixed sentence that nothing leaves the Zaki folder without him. One press on another
// level sends task-types.set-trust; the page and its row show the level only once the server's answer says it saved.
import { useRpc } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { type SkillChangeOutput, skillsAllowDraftsRpc, type SkillsAllowDraftsOutput, skillsReadRpc, type SkillsReadOutput, skillsTurnOffRpc, skillsUseVersionRpc } from "../shared/skills-rpc";
import { stylePersonReadRpc, type StylePersonReadOutput, styleReadRpc, type StyleReadOutput } from "../shared/style-rpc";
import {
  type TaskTypeListRow,
  taskTypesListRpc,
  type TaskTypesListOutput,
  taskTypesMakeTopLevelRpc,
  taskTypesReadRpc,
  type TaskTypesReadOutput,
  taskTypesSetStatusRpc,
  taskTypesSetTrustRpc,
  type TaskTypesSetTrustOutput,
} from "../shared/task-types-rpc";
import { StyleThatsWrong, TaskTypeThatsWrong } from "./brain-correction";
import { BRAIN_TAB_LABELS, focusLine, type LineEvent, type LineFocus, NO_FOCUS, offersCorrection } from "./brain-labels";
import { LineWords, PointableLine } from "./brain-page-view";
import { unreachableLine } from "./failure-lines";
import {
  HOW_YOU_WORK_LABELS,
  makeTopLevelLine,
  personPageModel,
  setStatusLine,
  type SkillAction,
  skillChangeLine,
  SKILL_LABELS,
  skillSectionModel,
  STYLE_LABELS,
  type StylePageModel,
  stylePageModel,
  styleRows,
  statusAction,
  taskTypePageModel,
  taskTypeRows,
  setTrustLine,
  TRUST_LABELS,
  type TrustLevel,
  trustAfterAnswer,
  trustOptions,
  trustToSend,
} from "./how-you-work-labels";
import { latestRequestGate } from "./run-labels";
import { Button, Heading, ReadingColumn, Row, SectionHeader, SkeletonRows, useLook } from "./ui/components";
import { RADIUS, SPACE, sectionLabelText, TEXT } from "./ui/look";

const unreachable = unreachableLine;

type OpenPage =
  | { kind: "task-type"; slug: string; title: string; answer: TaskTypesReadOutput }
  | { kind: "style"; answer: StyleReadOutput }
  | { kind: "style-person"; slug: string; answer: StylePersonReadOutput };

/** The key a style row is picked by; a task type slug never holds "|", so the two never meet. */
const styleKey = (person: string | null) => "style|" + (person ?? "");

/** The list of task types and the opened one, for the Brain tab. Nothing lands after unmount or from an older call. */
export function useTaskTypes() {
  const list = useRpc(taskTypesListRpc);
  const read = useRpc(taskTypesReadRpc);
  const style = useRpc(styleReadRpc);
  const person = useRpc(stylePersonReadRpc);
  const rpc = useRef({ list, read, style, person });
  rpc.current = { list, read, style, person };
  const [answer, setAnswer] = useState<TaskTypesListOutput | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [styleAnswer, setStyleAnswer] = useState<StyleReadOutput | null>(null);
  const [styleError, setStyleError] = useState<string | null>(null);
  const [open, setOpen] = useState<OpenPage | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  // rt1 N3: a press whose read has not answered yet, so the page area shows skeleton rows, not "Choose".
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const listGate = useRef(latestRequestGate());
  const styleGate = useRef(latestRequestGate());
  const openGate = useRef(latestRequestGate());

  const refresh = useCallback(() => {
    const token = listGate.current.next();
    const current = () => alive.current && listGate.current.isLatest(token);
    setAnswer(null);
    setListError(null);
    rpc.current.list({}).then(
      (listed) => {
        if (current()) setAnswer(listed);
      },
      (error) => {
        if (current()) setListError(unreachable(error));
      },
    );
    const styleToken = styleGate.current.next();
    const styleCurrent = () => alive.current && styleGate.current.isLatest(styleToken);
    setStyleAnswer(null);
    setStyleError(null);
    rpc.current.style({}).then(
      (read) => {
        if (styleCurrent()) setStyleAnswer(read);
      },
      (error) => {
        if (styleCurrent()) setStyleError(unreachable(error));
      },
    );
  }, []);

  /** Opens one page: only the newest press lands, and nothing after unmount. */
  function opened(key: string, call: () => Promise<OpenPage>) {
    const token = openGate.current.next();
    const current = () => alive.current && openGate.current.isLatest(token);
    setOpenError(null);
    setPicked(key);
    setOpening(true);
    call().then(
      (page) => {
        if (!current()) return;
        setOpening(false);
        setOpen(page);
      },
      (error) => {
        if (!current()) return;
        setOpening(false);
        setOpenError(unreachable(error));
      },
    );
  }

  function press(slug: string, title: string) {
    opened(slug, () => rpc.current.read({ slug }).then((page) => ({ kind: "task-type" as const, slug, title, answer: page })));
  }

  /** STY-4: the style file (person null) is read again on each press, so its lines are the ones on disk now. */
  function pressStyle(slug: string | null) {
    opened(
      styleKey(slug),
      slug === null
        ? () => rpc.current.style({}).then((page) => ({ kind: "style" as const, answer: page }))
        : () => rpc.current.person({ slug }).then((page) => ({ kind: "style-person" as const, slug, answer: page })),
    );
  }

  function close() {
    openGate.current.next();
    setOpen(null);
    setPicked(null);
    setOpenError(null);
    setOpening(false);
  }

  /** After Turn off or Turn on saved: the open page and its row show the status the server answered. */
  function statusChanged(slug: string, status: "active" | "off") {
    setOpen((before) =>
      before !== null && before.kind === "task-type" && before.slug === slug && before.answer.ok ? { ...before, answer: { ...before.answer, page: { ...before.answer.page, status } } } : before,
    );
    setAnswer((before) =>
      before !== null && before.ok ? { ...before, taskTypes: before.taskTypes.map((type) => (type.slug === slug ? { ...type, status } : type)) } : before,
    );
  }

  /** LRN-10: after Make this a kind of work of its own saved, the open page and its row show the server's answer. */
  function madeTopLevel(row: TaskTypeListRow) {
    setOpen((before) =>
      before !== null && before.kind === "task-type" && before.slug === row.slug && before.answer.ok
        ? { ...before, answer: { ...before.answer, page: { ...before.answer.page, partOf: row.partOf } } }
        : before,
    );
    setAnswer((before) => (before !== null && before.ok ? { ...before, taskTypes: before.taskTypes.map((type) => (type.slug === row.slug ? row : type)) } : before));
  }

  /** TRU-1: after a set-trust answer for `slug`, the open page and its row show the level trustAfterAnswer picks. */
  function trustAnswered(slug: string, answer: TaskTypesSetTrustOutput) {
    setOpen((before) =>
      before !== null && before.kind === "task-type" && before.slug === slug && before.answer.ok
        ? { ...before, answer: { ...before.answer, page: { ...before.answer.page, trust: trustAfterAnswer(before.answer.page.trust, answer, slug) } } }
        : before,
    );
    setAnswer((before) =>
      before !== null && before.ok ? { ...before, taskTypes: before.taskTypes.map((type) => (type.slug === slug ? { ...type, trust: trustAfterAnswer(type.trust, answer, slug) } : type)) } : before,
    );
  }

  const names = new Map(answer !== null && answer.ok ? answer.taskTypes.map((type) => [type.slug, type.name] as const) : []);
  return { answer, listError, styleAnswer, styleError, open, picked, opening, openError, names, refresh, press, pressStyle, close, statusChanged, madeTopLevel, trustAnswered };
}

export type TaskTypesState = ReturnType<typeof useTaskTypes>;

/** The task types to press, each marked On or Off, in the pages column's place. */
export function TaskTypeList(props: { state: TaskTypesState; onBack: (() => void) | null }) {
  const look = useLook();
  const { state } = props;
  const muted = { color: look.colors.foregroundMuted, fontSize: TEXT.s };
  const view = state.listError !== null ? { rows: [], lines: [state.listError] } : taskTypeRows(state.answer);
  const styleView = state.styleError !== null ? { rows: [], lines: [state.styleError] } : styleRows(state.styleAnswer);
  return (
    <View style={{ gap: SPACE.xs }}>
      {props.onBack !== null ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.s }}>
          <Button variant="quiet" label={BRAIN_TAB_LABELS.back} onPress={props.onBack} />
        </View>
      ) : null}
      <SectionHeader title={HOW_YOU_WORK_LABELS.row} />
      {state.answer === null && state.listError === null ? <SkeletonRows /> : null}
      {view.rows.map((row) => (
        <Row
          key={row.slug}
          title={row.title}
          meta={row.mark}
          selected={state.picked === row.slug}
          accessibilityLabel={"Open " + row.title + ", " + row.mark}
          onPress={() => state.press(row.slug, row.title)}
        />
      ))}
      {view.lines.map((line, i) => (
        <Text key={"lines|" + i} style={muted}>
          {line}
        </Text>
      ))}
      {/* STY-4 (T-0245): How you write and the people he writes to. */}
      <SectionHeader title={STYLE_LABELS.section} />
      {state.styleAnswer === null && state.styleError === null ? <SkeletonRows /> : null}
      {styleView.rows.map((row) => (
        <Row
          key={styleKey(row.person)}
          title={row.title}
          meta={row.meta ?? undefined}
          selected={state.picked === styleKey(row.person)}
          accessibilityLabel={"Open " + row.title + (row.meta === null ? "" : ", " + row.meta)}
          onPress={() => state.pressStyle(row.person)}
        />
      ))}
      {styleView.lines.map((line, i) => (
        <Text key={"style-lines|" + i} style={muted}>
          {line}
        </Text>
      ))}
      {/* rt1 S4: on a narrow window the list stays in place while a page has not opened, so its error shows here too. */}
      {props.onBack !== null && state.openError !== null ? <Text style={muted}>{state.openError}</Text> : null}
    </View>
  );
}

/** Where the opened task type goes: the page, the sentence why it did not open, or what to do. */
export function TaskTypeArea(props: { state: TaskTypesState; onBack: (() => void) | null }) {
  const look = useLook();
  const { state } = props;
  const muted = { color: look.colors.foregroundMuted, fontSize: TEXT.s };
  const open = state.open;
  if (open !== null && open.kind === "task-type") {
    return <TaskTypePageView key={open.slug} answer={open.answer} title={open.title} names={state.names} onBack={props.onBack} onStatusChanged={state.statusChanged} onMadeTopLevel={state.madeTopLevel} onTrustAnswered={state.trustAnswered} />;
  }
  if (open !== null && open.kind === "style") {
    return <StylePageView key={styleKey(null)} model={stylePageModel(open.answer)} kindLabel={STYLE_LABELS.kind} title={STYLE_LABELS.row} onBack={props.onBack} />;
  }
  if (open !== null) {
    return <StylePageView key={styleKey(open.slug)} model={personPageModel(open.answer)} kindLabel={STYLE_LABELS.personKind} title={open.slug} onBack={props.onBack} />;
  }
  if (state.opening) return <SkeletonRows />;
  return <Text style={muted}>{state.openError ?? HOW_YOU_WORK_LABELS.choose}</Text>;
}

/** One task type page, read like a brain page. Keyed by its parent on the slug, so another page starts afresh. */
function TaskTypePageView(props: {
  answer: TaskTypesReadOutput;
  title: string;
  names: ReadonlyMap<string, string>;
  onBack: (() => void) | null;
  onStatusChanged: (slug: string, status: "active" | "off") => void;
  onMadeTopLevel: (row: TaskTypeListRow) => void;
  onTrustAnswered: (slug: string, answer: TaskTypesSetTrustOutput) => void;
}) {
  const look = useLook();
  const c = look.colors;
  const setStatus = useRpc(taskTypesSetStatusRpc);
  const rpc = useRef(setStatus);
  rpc.current = setStatus;
  const [focus, setFocus] = useState<LineFocus>(NO_FOCUS);
  const [saving, setSaving] = useState(false);
  const [statusLine, setStatusLineText] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const onEvent = (event: LineEvent) => setFocus((before) => focusLine(before, event));
  // T-0158: a line the pointer left keeps "That's wrong" until its grace ends.
  useEffect(() => {
    const due = focus.leaving;
    if (due === null) return;
    const timer = setTimeout(() => setFocus((before) => focusLine(before, { kind: "settle", at: due })), Math.max(0, due - Date.now()));
    return () => clearTimeout(timer);
  }, [focus.leaving]);

  const model = taskTypePageModel(props.answer, props.names);
  const styles = {
    kindRow: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.s },
    kind: { flex: 1, color: c.accent, fontSize: TEXT.xs, fontWeight: "600" as const, letterSpacing: 0.6 },
    props: { flexDirection: "row" as const, flexWrap: "wrap" as const, columnGap: SPACE.xl, rowGap: SPACE.s },
    propLabel: { color: c.foregroundMuted, fontSize: TEXT.xs },
    propValue: { color: c.foreground, fontSize: TEXT.s },
    line: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.s, paddingVertical: SPACE.xs },
    lineText: { color: c.foreground, fontSize: TEXT.body, flexShrink: 1 },
    notice: { color: c.statusWarning, fontSize: TEXT.s },
    muted: { color: c.foregroundMuted, fontSize: TEXT.s },
    offBox: { padding: SPACE.s, borderRadius: RADIUS.m, borderWidth: 1, borderColor: c.border },
  };

  function pressStatus(slug: string, next: "active" | "off") {
    setSaving(true);
    setStatusLineText(null);
    rpc.current({ slug, status: next }).then(
      (answer) => {
        if (!alive.current) return;
        setSaving(false);
        setStatusLineText(setStatusLine(answer));
        if (answer.ok) props.onStatusChanged(answer.slug, answer.status);
      },
      (error) => {
        if (!alive.current) return;
        setSaving(false);
        setStatusLineText(unreachable(error));
      },
    );
  }

  const kindRow = (
    <View style={styles.kindRow}>
      {props.onBack !== null ? <Button variant="quiet" label={BRAIN_TAB_LABELS.back} onPress={props.onBack} /> : null}
      <Text style={styles.kind}>{sectionLabelText(HOW_YOU_WORK_LABELS.kind)}</Text>
    </View>
  );

  if (model.kind === "message") {
    return (
      <ReadingColumn>
        {kindRow}
        <Heading title={props.title} />
        <Text style={styles.lineText}>{model.text}</Text>
      </ReadingColumn>
    );
  }

  const action = statusAction(model.status);
  const partOf = props.answer.ok ? props.answer.page.partOf : null;
  return (
    <ReadingColumn>
      {kindRow}
      <Heading title={model.name} />
      <View style={styles.props}>
        {model.properties.map((property) => (
          <View key={property.label} style={{ gap: 2 }}>
            <Text style={styles.propLabel}>{property.label}</Text>
            <Text style={styles.propValue}>{property.value}</Text>
          </View>
        ))}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.s }}>
        <Button variant="quiet" label={saving ? HOW_YOU_WORK_LABELS.saving : action.label} disabled={saving} onPress={() => pressStatus(model.slug, action.next)} />
      </View>
      {statusLine !== null ? <Text style={styles.notice}>{statusLine}</Text> : null}
      {model.offLine !== null ? (
        <View style={styles.offBox}>
          <Text style={styles.muted}>{model.offLine}</Text>
        </View>
      ) : null}
      <TrustControl slug={model.slug} trust={model.trust} onAnswered={props.onTrustAnswered} />
      {model.sections.map((section) => (
        <View key={section.heading} style={{ gap: SPACE.xs }}>
          <SectionHeader title={section.heading} />
          {section.lines.map((line, index) => {
            const key = section.heading + "|" + index;
            return (
              <PointableLine key={index} lineKey={key} onEvent={onEvent} style={styles.line}>
                <LineWords>
                  <Text style={styles.lineText}>{line}</Text>
                </LineWords>
                <TaskTypeThatsWrong slug={model.slug} line={line} offered={offersCorrection(focus, key)} />
              </PointableLine>
            );
          })}
        </View>
      ))}
      <SkillSection slug={model.slug} partOf={partOf} parentName={partOf === null ? null : (props.names.get(partOf) ?? null)} onMadeTopLevel={props.onMadeTopLevel} />
    </ReadingColumn>
  );
}

/** TRU-1: How much Zaki does. The level shown is the page's, as the server last answered it; a press changes nothing on screen until it saves. */
function TrustControl(props: { slug: string; trust: TrustLevel; onAnswered: (slug: string, answer: TaskTypesSetTrustOutput) => void }) {
  const look = useLook();
  const c = look.colors;
  const setTrust = useRpc(taskTypesSetTrustRpc);
  const rpc = useRef(setTrust);
  rpc.current = setTrust;
  const [saving, setSaving] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const { slug } = props;

  function press(pressed: TrustLevel) {
    const trust = trustToSend(props.trust, pressed);
    if (saving || trust === null) return;
    setSaving(true);
    setLine(null);
    rpc.current({ slug, trust }).then(
      (answer) => {
        // rt1 N1: the list's hook outlives this page, so a save that lands after he left still reaches its row.
        props.onAnswered(slug, answer);
        if (!alive.current) return;
        setSaving(false);
        setLine(setTrustLine(answer));
      },
      (error) => {
        if (!alive.current) return;
        setSaving(false);
        setLine(unreachable(error));
      },
    );
  }

  return (
    <View style={{ gap: SPACE.xs }}>
      <SectionHeader title={TRUST_LABELS.section} />
      {/* The sentence sits under its Row, not in Row's subtitle, which is cut to one line on a narrow window. */}
      {trustOptions(props.trust).map((option) => (
        <View key={option.level} style={{ gap: 2 }}>
          <Row title={option.label} selected={option.selected} onPress={() => press(option.level)} />
          <Text style={{ color: c.foregroundMuted, fontSize: TEXT.s, paddingHorizontal: SPACE.s }}>{option.line}</Text>
        </View>
      ))}
      {saving ? <Text style={{ color: c.foregroundMuted, fontSize: TEXT.s }}>{HOW_YOU_WORK_LABELS.saving}</Text> : null}
      <Text style={{ color: c.foregroundMuted, fontSize: TEXT.s }}>{TRUST_LABELS.always}</Text>
      {line !== null ? <Text style={{ color: c.statusWarning, fontSize: TEXT.s }}>{line}</Text> : null}
    </View>
  );
}

/** LRN-6, LRN-4: the page's skill, read when the page opens and again after each change he makes here. */
function SkillSection(props: { slug: string; partOf: string | null; parentName: string | null; onMadeTopLevel: (row: TaskTypeListRow) => void }) {
  const look = useLook();
  const c = look.colors;
  const read = useRpc(skillsReadRpc);
  const turnOff = useRpc(skillsTurnOffRpc);
  const useVersion = useRpc(skillsUseVersionRpc);
  const allowDrafts = useRpc(skillsAllowDraftsRpc);
  const makeTopLevel = useRpc(taskTypesMakeTopLevelRpc);
  const rpc = useRef({ read, turnOff, useVersion, allowDrafts, makeTopLevel });
  rpc.current = { read, turnOff, useVersion, allowDrafts, makeTopLevel };
  const [answer, setAnswer] = useState<SkillsReadOutput | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [changeLine, setChangeLine] = useState<string | null>(null);
  const alive = useRef(true);
  const gate = useRef(latestRequestGate());
  const { slug, partOf } = props;

  const load = useCallback(() => {
    const token = gate.current.next();
    const current = () => alive.current && gate.current.isLatest(token);
    rpc.current.read({ slug }).then(
      (skill) => {
        if (!current()) return;
        setReadError(null);
        setAnswer(skill);
      },
      (error) => {
        if (current()) setReadError(unreachable(error));
      },
    );
  }, [slug]);

  useEffect(() => {
    alive.current = true;
    load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  function press(action: SkillAction) {
    setSaving(true);
    setChangeLine(null);
    if (action.kind === "make-top-level") {
      rpc.current.makeTopLevel({ slug }).then(
        (made) => {
          if (!alive.current) return;
          setSaving(false);
          setChangeLine(makeTopLevelLine(made));
          if (made.ok) props.onMadeTopLevel(made.taskType);
          load();
        },
        (error) => {
          if (!alive.current) return;
          setSaving(false);
          setChangeLine(unreachable(error));
          // rt1 N2 (b): the page may have been written though the answer was lost; read the skill again, as below.
          load();
        },
      );
      return;
    }
    const sent: Promise<SkillChangeOutput | SkillsAllowDraftsOutput> =
      action.kind === "turn-off"
        ? rpc.current.turnOff({ slug })
        : action.kind === "use-version"
          ? rpc.current.useVersion({ slug, version: action.version })
          : rpc.current.allowDrafts({ slug });
    sent.then(
      (changed) => {
        if (!alive.current) return;
        setSaving(false);
        setChangeLine(skillChangeLine(changed));
        load();
      },
      (error) => {
        if (!alive.current) return;
        setSaving(false);
        setChangeLine(unreachable(error));
        load();
      },
    );
  }

  const styles = {
    lineText: { color: c.foreground, fontSize: TEXT.body, flexShrink: 1 },
    muted: { color: c.foregroundMuted, fontSize: TEXT.s },
    notice: { color: c.statusWarning, fontSize: TEXT.s },
    propLabel: { color: c.foregroundMuted, fontSize: TEXT.xs },
    propValue: { color: c.foreground, fontSize: TEXT.s },
    buttons: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.s },
  };
  const model = readError !== null ? { kind: "message" as const, text: readError } : skillSectionModel(answer, partOf, props.parentName);

  return (
    <View style={{ gap: SPACE.xs }}>
      <SectionHeader title={SKILL_LABELS.section} />
      {model.kind === "child" || model.kind === "message" ? <Text style={styles.muted}>{model.kind === "child" ? model.line : model.text}</Text> : null}
      {model.kind === "child"
        ? model.lines.map((line, i) => (
            <Text key={"child-line|" + i} style={styles.lineText}>
              {line}
            </Text>
          ))
        : null}
      {model.kind === "child" && model.actions.length > 0 ? (
        <View style={styles.buttons}>
          {model.actions.map((item) => (
            <Button key={item.label} variant="quiet" label={saving ? SKILL_LABELS.saving : item.label} disabled={saving} onPress={() => press(item.action)} />
          ))}
        </View>
      ) : null}
      {model.kind === "child" && changeLine !== null ? <Text style={styles.notice}>{changeLine}</Text> : null}
      {model.kind === "loading" ? <SkeletonRows /> : null}
      {model.kind === "skill" ? (
        <View style={{ gap: SPACE.s }}>
          {model.lines.map((line, i) => (
            <Text key={"skill-line|" + i} style={styles.lineText}>
              {line}
            </Text>
          ))}
          {model.actions.length > 0 ? (
            <View style={styles.buttons}>
              {model.actions.map((item) => (
                <Button key={item.label} variant="quiet" label={saving ? SKILL_LABELS.saving : item.label} disabled={saving} onPress={() => press(item.action)} />
              ))}
            </View>
          ) : null}
          {changeLine !== null ? <Text style={styles.notice}>{changeLine}</Text> : null}
          {model.versions.map((version) => (
            <View key={"version|" + version.number} style={{ gap: 2 }}>
              <Text style={styles.propValue}>{version.line}</Text>
              {version.chats.map((chat, i) => (
                <Text key={"chat|" + i} style={styles.muted}>
                  {chat}
                </Text>
              ))}
              {version.note !== null ? <Text style={styles.muted}>{version.note}</Text> : null}
              {version.use !== null ? (
                <View style={styles.buttons}>
                  <Button variant="quiet" label={saving ? SKILL_LABELS.saving : version.use.label} disabled={saving} onPress={() => version.use !== null && press(version.use.action)} />
                </View>
              ) : null}
            </View>
          ))}
          <View style={{ gap: 2 }}>
            <Text style={styles.propLabel}>{model.measure.label}</Text>
            <Text style={styles.propValue}>{model.measure.value}</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** STY-4 (T-0245): his style file or one people file, each line as stored in a plain Text, with That's wrong. */
function StylePageView(props: { model: StylePageModel; kindLabel: string; title: string; onBack: (() => void) | null }) {
  const look = useLook();
  const c = look.colors;
  const [focus, setFocus] = useState<LineFocus>(NO_FOCUS);
  const onEvent = (event: LineEvent) => setFocus((before) => focusLine(before, event));
  // T-0158: a line the pointer left keeps "That's wrong" until its grace ends.
  useEffect(() => {
    const due = focus.leaving;
    if (due === null) return;
    const timer = setTimeout(() => setFocus((before) => focusLine(before, { kind: "settle", at: due })), Math.max(0, due - Date.now()));
    return () => clearTimeout(timer);
  }, [focus.leaving]);

  const styles = {
    kindRow: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.s },
    kind: { flex: 1, color: c.accent, fontSize: TEXT.xs, fontWeight: "600" as const, letterSpacing: 0.6 },
    line: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.s, paddingVertical: SPACE.xs },
    lineText: { color: c.foreground, fontSize: TEXT.body, flexShrink: 1 },
  };
  const { model } = props;

  return (
    <ReadingColumn>
      <View style={styles.kindRow}>
        {props.onBack !== null ? <Button variant="quiet" label={BRAIN_TAB_LABELS.back} onPress={props.onBack} /> : null}
        <Text style={styles.kind}>{sectionLabelText(props.kindLabel)}</Text>
      </View>
      <Heading title={model.kind === "page" ? model.heading : props.title} />
      {model.kind === "message" ? <Text style={styles.lineText}>{model.text}</Text> : null}
      {model.kind === "page"
        ? model.sections.map((section, s) => (
            <View key={section.heading ?? "lines|" + s} style={{ gap: SPACE.xs }}>
              {section.heading !== null ? <SectionHeader title={section.heading} /> : null}
              {section.lines.map((line, index) => {
                const key = (section.heading ?? "") + "|" + index;
                return (
                  <PointableLine key={index} lineKey={key} onEvent={onEvent} style={styles.line}>
                    <LineWords>
                      <Text style={styles.lineText}>{line}</Text>
                    </LineWords>
                    <StyleThatsWrong person={model.person} line={line} offered={offersCorrection(focus, key)} />
                  </PointableLine>
                );
              })}
            </View>
          ))
        : null}
    </ReadingColumn>
  );
}
