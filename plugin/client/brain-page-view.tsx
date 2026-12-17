// BT-5c/T-0135 (UI-9, UI-18, BRV-2), laid out by T-0149 (UI-22, UI-19): one brain page, read like a page, beside
// its rail. Its kind in small capitals, its title, the properties it has, then Summary, State, Open threads and the
// timeline newest first, each row with its day and a source chip; a fact's date and provenance show as a small chip.
// "That's wrong" shows on the line he points at or presses (UI-22). "View as text" shows the escaped body as
// before. Every sentence comes from brain-labels.ts. Text from his sources is plain Text only; Markdown renders
// only in the text view, after noteMarkdown has escaped it.
//
// The kind row's "⋯" menu holds View as plain text and Show in folder (UI-22, UI-24; T-0151): Show in folder sends
// the type and page name only, and the server opens the folder holding the page. Its words are in brain-folder-labels.ts.
// The rail's top holds Mentioned in (T-0150, UI-23): the pages that link here, each opening in the Brain tab.
import { useRpc } from "@getpaseo/plugin/client";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { brainFolderOpenRpc, brainPageMentionsRpc, type BrainPageMentionsOutput, type BrainPageReadOutput } from "../shared/brain-rpc";
import { connectorsListRpc } from "../shared/connectors-rpc";
import { notesReadRpc } from "../shared/notes";
import type { TaskStatus } from "../shared/tasks";
import { tasksListRpc, type TasksListOutput } from "../shared/tasks-rpc";
import { todayReadRpc, type TodayReadOutput } from "../shared/today-rpc";
import { ThatsWrong } from "./brain-correction";
import { FOLDER_LABELS, folderOpenLine, type PageMenuItem, pageMenuItems } from "./brain-folder-labels";
import { sourceNames } from "./connectors-labels";
import { LINK_FAILED_LINE, unreachableLine } from "./failure-lines";
import { railStateWord } from "./project-labels";
import { rowState, taskStates } from "./tasks-list";
import {
  BRAIN_TAB_LABELS,
  brainPageModel,
  BULLET_LINE_STYLE,
  focusLine,
  kindWords,
  LINE_WORDS_STYLE,
  type LineEvent,
  mentionRows,
  type LineFocus,
  NO_FOCUS,
  noteWebLink,
  offersCorrection,
  pageLayoutStyles,
  relatedTaskRows,
  type SourceLine,
  sourceChipLine,
  sourceChipName,
  TIMELINE_ENTRY_LAYOUT,
  TIMELINE_ROW_LAYOUT,
  type TimelineRowView,
} from "./brain-labels";
import { Button, Heading, ReadingColumn, SectionHeader, StateDot, useLook } from "./ui/components";
import { type DotTone, RADIUS, SPACE, sectionLabelText, TEXT } from "./ui/look";
import { openExternal } from "./web";

const unreachable = unreachableLine;

const MENU_WORDS: Record<PageMenuItem, string> = {
  "as-text": FOLDER_LABELS.viewAsText,
  "as-page": FOLDER_LABELS.viewAsPage,
  "show-in-folder": FOLDER_LABELS.showInFolder,
};

const STATE_TONES: Record<TaskStatus, DotTone> = { triage: "accent", todo: "muted", in_progress: "warning", done: "success", rejected: "muted" };

function usePageStyles() {
  const look = useLook();
  const c = look.colors;
  return {
    narrow: look.narrow,
    kindRow: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.s },
    kind: { flex: 1, color: c.accent, fontSize: TEXT.xs, fontWeight: "600" as const, letterSpacing: 0.6 },
    props: { flexDirection: "row" as const, flexWrap: "wrap" as const, columnGap: SPACE.xl, rowGap: SPACE.s },
    prop: { gap: 2 },
    propLabel: { color: c.foregroundMuted, fontSize: TEXT.xs },
    propValue: { color: c.foreground, fontSize: TEXT.s },
    section: { gap: SPACE.xs },
    line: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.s, paddingVertical: SPACE.xs },
    lineText: { color: c.foreground, fontSize: TEXT.body, flexShrink: 1 },
    timelineRow: { ...TIMELINE_ROW_LAYOUT, gap: SPACE.m, paddingVertical: SPACE.s, borderTopWidth: 1, borderTopColor: c.border },
    timelineDate: { width: 52, color: c.foregroundMuted, fontSize: TEXT.s },
    timelineText: { color: c.foreground, fontSize: TEXT.m, flex: 1, minWidth: 120 },
    // T-0162: a timeline entry takes the row beside its date: its words, then its chip and the That's wrong slot under them.
    timelineEntry: { ...TIMELINE_ENTRY_LAYOUT, gap: SPACE.xs },
    timelineWords: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.s },
    timelineUnder: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.s },
    bullet: { color: c.foregroundMuted, fontSize: TEXT.body, marginRight: SPACE.s },
    muted: { color: c.foregroundMuted, fontSize: TEXT.s },
    notice: { color: c.statusWarning, fontSize: TEXT.s },
    factChip: { paddingHorizontal: SPACE.xs + 2, borderRadius: RADIUS.s, borderWidth: 1, borderColor: c.border },
    factChipText: { color: c.foregroundMuted, fontSize: TEXT.xs },
    chip: { paddingHorizontal: SPACE.s, paddingVertical: 2, borderRadius: RADIUS.s, borderWidth: 1, borderColor: c.border },
    chipText: { color: c.foregroundMuted, fontSize: TEXT.xs },
    railRow: { flexDirection: "row" as const, alignItems: "center" as const, gap: SPACE.s },
    railTitle: { color: c.foreground, fontSize: TEXT.m, flex: 1, flexShrink: 1 },
    railWord: { color: c.foregroundMuted, fontSize: TEXT.xs },
    menu: { alignSelf: "flex-end" as const, gap: 2, padding: SPACE.xs, borderRadius: RADIUS.m, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface0 },
  };
}

/** A line's words and its fact chips, as plain Text ("Seen 21 Oct" after the words it dates). */
function LineParts(props: { line: SourceLine; style: object }) {
  const styles = usePageStyles();
  return (
    <>
      {props.line.parts.map((part, index) => (
        <View key={index} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.s, flexShrink: 1 }}>
          <Text style={props.style}>{index > 0 ? "; " + part.text : part.text}</Text>
          {part.chip !== null ? (
            <View style={styles.factChip}>
              <Text style={styles.factChipText}>{part.chip}</Text>
            </View>
          ) : null}
        </View>
      ))}
    </>
  );
}

/**
 * One line of a page that he can point at or press (UI-22). Pointing (hover, on a pointer device) and pressing
 * (any device) are sent as line events; `children` is the line's content. T-0158: the pointer is read by a
 * View's pointer enter and leave, where the line's buttons count as inside it; a Pressable's hover-out also
 * fires when the pointer reaches a Pressable inside it (react-native-web), which hid "That's wrong" under it.
 */
export function PointableLine(props: { lineKey: string; onEvent: (event: LineEvent) => void; style: object; children: ReactNode }) {
  const { lineKey, onEvent } = props;
  return (
    <View
      onPointerEnter={() => onEvent({ kind: "enter", key: lineKey, at: Date.now() })}
      onPointerLeave={() => onEvent({ kind: "leave", key: lineKey, at: Date.now() })}
    >
      <Pressable style={props.style} onPress={() => onEvent({ kind: "press", key: lineKey, at: Date.now() })}>
        {props.children}
      </Pressable>
    </View>
  );
}

/** A line's words, growing beside the "That's wrong" slot so the slot keeps its place (T-0158). */
export function LineWords(props: { children: ReactNode }) {
  return <View style={[LINE_WORDS_STYLE, { gap: SPACE.s }]}>{props.children}</View>;
}

/** A timeline row's source chip: the tool's name (T-0162) and an arrow. */
function SourceChip(props: { row: TimelineRowView; name: string; onPress: () => void }) {
  const styles = usePageStyles();
  return (
    <Pressable accessibilityRole="link" accessibilityLabel={"Open the source " + props.name + ", " + props.row.date} style={styles.chip} onPress={props.onPress}>
      <Text style={styles.chipText}>{props.name + " ↗"}</Text>
    </Pressable>
  );
}

/** A section's lines; `page` given, the pointed or pressed line offers "That's wrong" (UI-10: State, never Open threads). */
function Lines(props: {
  section: string;
  title: string;
  lines: SourceLine[];
  bullets: boolean;
  focus: LineFocus;
  onEvent: (event: LineEvent) => void;
  page?: { type: string; name: string };
}) {
  const styles = usePageStyles();
  if (props.lines.length === 0) return null;
  return (
    <View style={styles.section}>
      <SectionHeader title={props.title} />
      {props.lines.map((line, index) => {
        const key = props.section + "|" + index;
        return (
          <PointableLine key={index} lineKey={key} onEvent={props.onEvent} style={styles.line}>
            {/* T-0162: the bullet sits beside the words, top-aligned, so it stays on their first row. */}
            {props.bullets ? (
              <View style={BULLET_LINE_STYLE}>
                <Text style={styles.bullet}>•</Text>
                <LineWords>
                  <LineParts line={line} style={styles.lineText} />
                </LineWords>
              </View>
            ) : (
              <LineWords>
                <LineParts line={line} style={styles.lineText} />
              </LineWords>
            )}
            {props.page ? <ThatsWrong type={props.page.type} name={props.page.name} line={line.raw} offered={offersCorrection(props.focus, key)} /> : null}
          </PointableLine>
        );
      })}
    </View>
  );
}

/**
 * The page the user opened, from brain.page.read's answer for this type and page name, beside its rail. Keyed
 * by its parent on the page, so another page starts with no chip lines, no focus and no task answer. `onBack`
 * is given only where the columns stack (a narrow window), as the way back to the list.
 */
export function BrainPageView(props: {
  type: string;
  name: string;
  title: string;
  answer: BrainPageReadOutput;
  onBack: (() => void) | null;
  /** UI-23: opens a page Mentioned in lists, in the Brain tab; absent (Sort mode), the rows are listed but not pressable. */
  onOpenPage?: (type: string, name: string, title: string) => void;
}) {
  const { type, name, answer } = props;
  const styles = usePageStyles();
  const look = useLook();
  const readNote = useRpc(notesReadRpc);
  const listTasks = useRpc(tasksListRpc);
  const listMentions = useRpc(brainPageMentionsRpc);
  const openFolder = useRpc(brainFolderOpenRpc);
  const listConnectors = useRpc(connectorsListRpc);
  const readToday = useRpc(todayReadRpc);
  const rpc = useRef({ readNote, listTasks, listMentions, openFolder, listConnectors, readToday });
  rpc.current = { readNote, listTasks, listMentions, openFolder, listConnectors, readToday };
  const [asText, setAsText] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // The one sentence after Show in folder was refused; null when it opened or was not pressed.
  const [folderLine, setFolderLine] = useState<string | null>(null);
  const [focus, setFocus] = useState<LineFocus>(NO_FOCUS);
  const [tasks, setTasks] = useState<TasksListOutput | null>(null);
  const [tasksError, setTasksError] = useState<string | null>(null);
  // T-0172 (UI-2): today.read's answer, read once beside the tasks, so the rail's words are the Tasks tab's; null until it answers or when it cannot.
  const [today, setToday] = useState<TodayReadOutput | null>(null);
  const [mentions, setMentions] = useState<BrainPageMentionsOutput | null>(null);
  const [mentionsError, setMentionsError] = useState<string | null>(null);
  // Keyed by the row's place in the shown timeline; a newer press on the same row replaces the line.
  const [chipLines, setChipLines] = useState<ReadonlyMap<number, string>>(new Map());
  const pressCount = useRef(new Map<number, number>());
  // T-0162 (UI-22): his tools' names by source id, for the timeline chips; empty until read, and on a refusal.
  const [names, setNames] = useState<Readonly<Record<string, string>>>({});
  // T-0162 (UI-19): the page view's measured width, for where the rail goes (null until the first layout).
  const [width, setWidth] = useState<number | null>(null);

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    rpc.current.listTasks({}).then(
      (list) => {
        if (alive.current) setTasks(list);
      },
      (error) => {
        if (alive.current) setTasksError(unreachable(error));
      },
    );
    rpc.current.readToday({}).then(
      (answer) => {
        if (alive.current) setToday(answer);
      },
      () => undefined,
    );
    // UI-23: the pages that link to this one; the page is keyed by its parent, so this reads once per page.
    rpc.current.listMentions({ type, name }).then(
      (answer) => {
        if (alive.current) setMentions(answer);
      },
      (error) => {
        if (alive.current) setMentionsError(unreachable(error));
      },
    );
    // T-0162 (UI-22): the chips name his tools as the status page does. A refused or unreachable read leaves the
    // names empty, so each chip keeps its link's label as before; nothing else on the page reads this answer.
    rpc.current.listConnectors({}).then(
      (list) => {
        if (alive.current) setNames(sourceNames(list));
      },
      () => undefined,
    );
    return () => {
      alive.current = false;
    };
  }, []);

  const model = brainPageModel(answer, type, new Date());
  const mentioned = mentionRows(mentions, mentionsError);
  const states = taskStates(today);
  const rail = tasksError !== null ? { rows: [], line: tasksError } : relatedTaskRows(tasks, type, name, (task) => railStateWord(rowState(task, states)));
  const onEvent = (event: LineEvent) => setFocus((before) => focusLine(before, event));

  // T-0158: a line the pointer left keeps "That's wrong" until its grace ends; the timer settles at the time it
  // was set for, so a timer that fires early cannot leave the button on.
  useEffect(() => {
    const due = focus.leaving;
    if (due === null) return;
    const timer = setTimeout(() => setFocus((before) => focusLine(before, { kind: "settle", at: due })), Math.max(0, due - Date.now()));
    return () => clearTimeout(timer);
  }, [focus.leaving]);

  function setLine(index: number, token: number, line: string | null) {
    if (!alive.current || pressCount.current.get(index) !== token) return;
    setChipLines((before) => {
      const next = new Map(before);
      if (line === null) next.delete(index);
      else next.set(index, line);
      return next;
    });
  }

  // UI-9: the note is read only on a press; only an http or https link from its frontmatter is opened.
  function pressChip(index: number, row: TimelineRowView) {
    const token = (pressCount.current.get(index) ?? 0) + 1;
    pressCount.current.set(index, token);
    setLine(index, token, BRAIN_TAB_LABELS.opening);
    rpc.current.readNote(row.chip.note).then(
      (note) => {
        const link = note.ok ? noteWebLink(note.text) : null;
        setLine(index, token, sourceChipLine(note, link));
        if (link === null) return;
        openExternal(link).catch(() => setLine(index, token, LINK_FAILED_LINE));
      },
      (error) => setLine(index, token, unreachable(error)),
    );
  }

  const menuItems = pageMenuItems(model.kind, asText);

  // UI-24: the server finds the folder from the type and page name; the client never sends a path.
  function pressMenu(item: PageMenuItem) {
    setMenuOpen(false);
    if (item !== "show-in-folder") {
      setAsText(item === "as-text");
      return;
    }
    setFolderLine(null);
    rpc.current.openFolder({ target: "page", type, name }).then(
      (answer) => {
        if (alive.current) setFolderLine(folderOpenLine(answer));
      },
      (error) => {
        if (alive.current) setFolderLine(unreachable(error));
      },
    );
  }

  const kindRow = (
    <View style={styles.kindRow}>
      {props.onBack !== null ? <Button variant="quiet" label={BRAIN_TAB_LABELS.back} onPress={props.onBack} /> : null}
      <Text style={styles.kind}>{sectionLabelText(kindWords(type))}</Text>
      {menuItems.length > 0 ? (
        <Button
          variant="quiet"
          label={FOLDER_LABELS.more}
          accessibilityLabel={menuOpen ? FOLDER_LABELS.closeMenu : FOLDER_LABELS.openMenu}
          onPress={() => setMenuOpen((open) => !open)}
        />
      ) : null}
    </View>
  );

  const menu =
    menuOpen && menuItems.length > 0 ? (
      <View style={styles.menu}>
        {menuItems.map((item) => (
          <Button key={item} variant="quiet" label={MENU_WORDS[item]} onPress={() => pressMenu(item)} />
        ))}
      </View>
    ) : null;

  let body: ReactNode;
  if (model.kind === "message") {
    body = <Text style={styles.lineText}>{model.text}</Text>;
  } else if (model.kind === "text" || asText) {
    body = (
      <>
        {model.kind === "text" ? <Text style={styles.muted}>{model.line}</Text> : null}
        {model.notice !== null ? <Text style={styles.notice}>{model.notice}</Text> : null}
        <Markdown>{model.markdown}</Markdown>
      </>
    );
  } else {
    const page = { type, name };
    body = (
      <>
        {model.notice !== null ? <Text style={styles.notice}>{model.notice}</Text> : null}
        {model.properties.length > 0 ? (
          <View style={styles.props}>
            {model.properties.map((property) => (
              <View key={property.label} style={styles.prop}>
                <Text style={styles.propLabel}>{property.label}</Text>
                <Text style={styles.propValue}>{property.value}</Text>
              </View>
            ))}
          </View>
        ) : null}
        <Lines section="summary" title={BRAIN_TAB_LABELS.summary} lines={model.summary} bullets={false} focus={focus} onEvent={onEvent} page={page} />
        <Lines section="state" title={BRAIN_TAB_LABELS.state} lines={model.state} bullets focus={focus} onEvent={onEvent} page={page} />
        <Lines section="threads" title={BRAIN_TAB_LABELS.openThreads} lines={model.openThreads} bullets focus={focus} onEvent={onEvent} />
        <View style={styles.section}>
          <SectionHeader title={BRAIN_TAB_LABELS.timeline} count={model.timeline.length} />
          {model.timeline.map((row, index) => {
            const key = "timeline|" + index;
            const below = chipLines.get(index) ?? null;
            return (
              <View key={index}>
                <PointableLine lineKey={key} onEvent={onEvent} style={styles.timelineRow}>
                  <Text style={styles.timelineDate}>{row.date}</Text>
                  {/* T-0162: the words take the row; the chip and the That's wrong slot sit under them. */}
                  <View style={styles.timelineEntry}>
                    <View style={styles.timelineWords}>
                      <LineParts line={row.line} style={styles.timelineText} />
                    </View>
                    <View style={styles.timelineUnder}>
                      <SourceChip row={row} name={sourceChipName(row.chip, names)} onPress={() => pressChip(index, row)} />
                      <ThatsWrong type={type} name={name} line={row.line.raw} offered={offersCorrection(focus, key)} />
                    </View>
                  </View>
                </PointableLine>
                {below !== null ? <Text style={styles.muted}>{below}</Text> : null}
              </View>
            );
          })}
        </View>
      </>
    );
  }

  const pageColumn = (
    <ReadingColumn>
      {kindRow}
      {menu}
      {folderLine !== null ? <Text style={styles.notice}>{folderLine}</Text> : null}
      <Heading title={model.kind === "page" ? model.title : props.title} />
      {body}
    </ReadingColumn>
  );

  const railParts = (
    <>
        <View style={styles.section}>
          <SectionHeader title={BRAIN_TAB_LABELS.mentionedIn} />
          {mentioned.line !== null ? <Text style={styles.muted}>{mentioned.line}</Text> : null}
          {mentioned.rows.map((row) => {
            const words = (
              <Text style={styles.railTitle}>
                {row.title}
                <Text style={styles.railWord}>{" · " + row.kind}</Text>
              </Text>
            );
            const open = props.onOpenPage;
            return open === undefined ? (
              <View key={row.type + "|" + row.name} style={styles.railRow}>
                {words}
              </View>
            ) : (
              <Pressable
                key={row.type + "|" + row.name}
                accessibilityRole="button"
                accessibilityLabel={"Open page " + row.title + ", " + row.kind}
                style={styles.railRow}
                onPress={() => open(row.type, row.name, row.title)}
              >
                {words}
              </Pressable>
            );
          })}
        </View>
        <View style={styles.section}>
          <SectionHeader title={BRAIN_TAB_LABELS.tasks} count={rail.rows.length > 0 ? rail.rows.length : undefined} />
          {rail.line !== null ? <Text style={styles.muted}>{rail.line}</Text> : null}
          {rail.rows.map((task) => (
            <View key={task.id} style={styles.railRow}>
              <StateDot tone={STATE_TONES[task.status]} />
              <Text style={styles.railTitle}>{task.title}</Text>
              {task.word !== null ? <Text style={styles.railWord}>{task.word}</Text> : null}
            </View>
          ))}
        </View>
    </>
  );

  // T-0162 (UI-19, UI-22): when the page view is too narrow for the page and the rail side by side, the rail
  // goes under the page, after a thin rule. One tree whose styles change, so a switch never remounts the page
  // (an open "That's wrong" box keeps his words); invisible until measured, so the first frame shows no switch.
  const layout = pageLayoutStyles(look, width);
  return (
    <View style={layout.frame} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <View style={layout.columns}>
        <View style={layout.page}>{pageColumn}</View>
        <View style={layout.rule} />
        <View style={layout.rail}>{railParts}</View>
      </View>
    </View>
  );
}
