// The Brain tab (BT-5c/T-0149: UI-22, UI-19; T-0135: UI-9, UI-2, UI-18, ONB-5; before it BT-2/T-0062: BRV-1,
// BRV-2): side by side, his kinds of page with counts in the order brain.types.list answers them (ONB-5, ONB-2),
// the pages of the selected kind with their short line under a box that narrows them by title, and the open page
// with its rail through BrainPageView. The first kind is selected; no page opens by itself. On a narrow window the
// columns stack as steps (kinds, then pages, then the page), each with Back. Brain health, the possible duplicates, the
// corrections line and the invalid pages moved to the status page (T-0138). Every sentence comes from
// brain-labels.ts; titles and summaries are plain Text. The panel is keyed on the folder in use by its
// parent, so a folder change remounts it and drops every answer. SchedulePanel shows the schedule (SCH-10).
import { useRpc } from "@getpaseo/plugin/client";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import {
  brainFolderOpenRpc,
  brainPageReadRpc,
  brainPagesListRpc,
  type BrainPageReadOutput,
  type BrainPagesListOutput,
  brainTypesListRpc,
  type BrainTypesListOutput,
} from "../shared/brain-rpc";
import { scheduleStateRpc, type ScheduleStateOutput } from "../shared/schedule-rpc";
import { BRAIN_TAB_LABELS, BRAIN_WIDTHS, brainTypesView, filterHint, filterPages, kindRows, pagesListSection, scheduleLines } from "./brain-labels";
import { FOLDER_LABELS, folderOpenLine } from "./brain-folder-labels";
import { BrainPageView } from "./brain-page-view";
import { HOW_YOU_WORK_LABELS, taskTypeCount } from "./how-you-work-labels";
import { TaskTypeArea, TaskTypeList, useTaskTypes } from "./how-you-work-view";
import { unreachableLine } from "./failure-lines";
import { latestRequestGate } from "./run-labels";
import type { RunViewStyles } from "./run-view";
import { Button, Column, Columns, Row, SectionHeader, SkeletonRows, useLook } from "./ui/components";
import { RADIUS, SPACE, TEXT } from "./ui/look";

const unreachable = unreachableLine;

// Keyed by type id in a Map, never a plain object: a custom id such as "constructor" must not read
// an inherited property.
type Lists = ReadonlyMap<string, BrainPagesListOutput>;
type ListErrors = ReadonlyMap<string, string>;
type OpenPage = { type: string; name: string; title: string; answer: BrainPageReadOutput };

/** BT-5c/T-0146 (UI-20): a page another surface asks the Brain tab to open, by kind and page name. */
export type BrainOpenRequest = { type: string; name: string; title: string };

/** `openRequest`: opened once through openMentioned, then `onOpenHandled`; absent (Sort mode, first mount), nothing opens. */
export function BrainPanel(props: { folder: string; styles: RunViewStyles; openRequest?: BrainOpenRequest | null; onOpenHandled?: () => void }) {
  const look = useLook();
  const listTypes = useRpc(brainTypesListRpc);
  const listPages = useRpc(brainPagesListRpc);
  const readPage = useRpc(brainPageReadRpc);
  const openFolder = useRpc(brainFolderOpenRpc);
  // The RPC callers are held in a ref so the effects below run once per mount.
  const rpc = useRef({ listTypes, listPages, readPage, openFolder });
  rpc.current = { listTypes, listPages, readPage, openFolder };
  // UI-24: the one sentence after Open folder was refused; null when it opened or was not pressed.
  const [folderLine, setFolderLine] = useState<string | null>(null);

  const [types, setTypes] = useState<BrainTypesListOutput | null>(null);
  const [typesError, setTypesError] = useState<string | null>(null);
  const [lists, setLists] = useState<Lists>(new Map());
  const [listErrors, setListErrors] = useState<ListErrors>(new Map());
  const [kind, setKind] = useState<string | null>(null);
  const [open, setOpen] = useState<OpenPage | null>(null);
  // The page he pressed, shown selected in the list while it opens.
  const [picked, setPicked] = useState<{ type: string; name: string } | null>(null);
  const [filter, setFilter] = useState("");
  const [openError, setOpenError] = useState<string | null>(null);
  // TTY-4 (T-0210): How you work, chosen in the kinds column in a kind's place; its task types and open page.
  const [howYouWork, setHowYouWork] = useState(false);
  const taskTypes = useTaskTypes();
  const taskTypesRef = useRef(taskTypes);
  taskTypesRef.current = taskTypes;

  // Nothing lands after the panel unmounts, and only the newest refresh's and the newest open's answers land.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const refreshGate = useRef(latestRequestGate());
  const openGate = useRef(latestRequestGate());

  const refresh = useCallback(() => {
    const token = refreshGate.current.next();
    const current = () => alive.current && refreshGate.current.isLatest(token);
    setTypes(null);
    setTypesError(null);
    setLists(new Map());
    setListErrors(new Map());
    taskTypesRef.current.refresh();
    // The types first (ONB-5), then one page list per type the server answered.
    rpc.current.listTypes({}).then(
      (answer) => {
        if (!current()) return;
        setTypes(answer);
        for (const { id } of brainTypesView(answer).types) {
          rpc.current.listPages({ type: id }).then(
            (list) => {
              if (current()) setLists((before) => new Map(before).set(id, list));
            },
            (error) => {
              if (current()) setListErrors((before) => new Map(before).set(id, unreachable(error)));
            },
          );
        }
      },
      (error) => {
        if (current()) setTypesError(unreachable(error));
      },
    );
  }, []);

  useEffect(refresh, [refresh]);

  function pressPage(type: string, name: string, title: string) {
    const token = openGate.current.next();
    const current = () => alive.current && openGate.current.isLatest(token);
    setOpenError(null);
    setPicked({ type, name });
    rpc.current.readPage({ type, name }).then(
      (answer) => {
        if (current()) setOpen({ type, name, title, answer });
      },
      (error) => {
        if (current()) setOpenError(unreachable(error));
      },
    );
  }

  function closePage() {
    // A read still in flight must not reopen the page after Back or another kind.
    openGate.current.next();
    setOpen(null);
    setPicked(null);
    setOpenError(null);
  }

  function pressOpenFolder() {
    setFolderLine(null);
    rpc.current.openFolder({ target: "brain" }).then(
      (answer) => {
        if (alive.current) setFolderLine(folderOpenLine(answer));
      },
      (error) => {
        if (alive.current) setFolderLine(unreachable(error));
      },
    );
  }

  function chooseKind(id: string | null) {
    closePage();
    setFilter("");
    setKind(id);
    setHowYouWork(false);
    taskTypes.close();
  }

  function chooseHowYouWork() {
    chooseKind(null);
    setHowYouWork(true);
  }

  // UI-23: a page Mentioned in lists opens with its own kind chosen, so the list beside it shows it.
  function openMentioned(type: string, name: string, title: string) {
    chooseKind(type);
    pressPage(type, name, title);
  }

  // UI-20 (T-0146): a brain check's page opens by the same route as Mentioned in; the request is handed back once opened.
  const request = props.openRequest ?? null;
  useEffect(() => {
    if (request === null) return;
    openMentioned(request.type, request.name, request.title);
    props.onOpenHandled?.();
  }, [request]);

  const muted = { color: look.colors.foregroundMuted, fontSize: TEXT.s };
  const narrow = look.narrow;

  const typesView = typesError !== null ? { types: [], lines: [typesError] } : brainTypesView(types);
  const kinds = kindRows(typesView.types, lists);
  // Side by side, the first kind is selected until he picks one (UI-22); stacked, nothing is until he does.
  const chosen = howYouWork ? null : (kinds.find((row) => row.id === kind) ?? (narrow ? null : (kinds[0] ?? null)));
  const taskTypesCount = taskTypeCount(taskTypes.answer);

  const kindsColumn = (
    <View style={{ gap: SPACE.xs }}>
      {/* T-0162 (UI-19): the header holds only its label, so it never wraps; Refresh is in the footer. */}
      <SectionHeader title={BRAIN_TAB_LABELS.kinds} />
      {typesView.lines.map((line, i) => (
        <Text key={"types|" + i} style={muted}>
          {line}
        </Text>
      ))}
      {types === null && typesError === null ? <SkeletonRows /> : null}
      {kinds.map((row) => (
        <Row
          key={row.id}
          title={row.heading}
          meta={row.count === null ? undefined : String(row.count)}
          selected={!narrow && chosen !== null && row.id === chosen.id}
          accessibilityLabel={"Open " + row.heading}
          onPress={() => chooseKind(row.id)}
        />
      ))}
      {/* TTY-4 (T-0210): How you work, under the kinds of page. */}
      <Row
        title={HOW_YOU_WORK_LABELS.row}
        meta={taskTypesCount === null ? undefined : String(taskTypesCount)}
        selected={howYouWork}
        accessibilityLabel={"Open " + HOW_YOU_WORK_LABELS.row}
        onPress={chooseHowYouWork}
      />
      {/* UI-24 (T-0151): the server opens the Zaki folder from the folder setting; no path is sent. */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.xs, paddingTop: SPACE.m }}>
        <Text style={{ color: look.colors.foregroundMuted, fontSize: TEXT.xs }}>{FOLDER_LABELS.footer}</Text>
        <Button variant="quiet" label={FOLDER_LABELS.openFolder} onPress={pressOpenFolder} />
        <Button variant="quiet" label={BRAIN_TAB_LABELS.refresh} onPress={refresh} />
      </View>
      {folderLine !== null ? <Text style={{ color: look.colors.statusWarning, fontSize: TEXT.xs }}>{folderLine}</Text> : null}
    </View>
  );

  let pagesColumn: ReactNode = null;
  if (howYouWork) {
    pagesColumn = <TaskTypeList state={taskTypes} onBack={narrow ? () => chooseKind(null) : null} />;
  } else if (chosen !== null) {
    const error = listErrors.get(chosen.id);
    const section = error !== undefined ? { rows: [], lines: [error] } : pagesListSection(chosen.heading, lists.get(chosen.id) ?? null);
    const filtered = filterPages(section.rows, filter);
    pagesColumn = (
      <View style={{ gap: SPACE.xs }}>
        {narrow ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.s }}>
            <Button variant="quiet" label={BRAIN_TAB_LABELS.back} onPress={() => chooseKind(null)} />
          </View>
        ) : null}
        <TextInput
          accessibilityLabel={BRAIN_TAB_LABELS.filter}
          placeholder={filterHint(chosen.heading, chosen.count)}
          placeholderTextColor={look.colors.foregroundMuted}
          value={filter}
          onChangeText={setFilter}
          style={{ paddingHorizontal: SPACE.s, paddingVertical: SPACE.xs + 2, borderWidth: 1, borderRadius: RADIUS.m, borderColor: look.colors.border, color: look.colors.foreground, fontSize: TEXT.s }}
        />
        {filtered.rows.map((row) => (
          <Row
            key={row.name}
            title={row.title}
            subtitle={row.summary}
            selected={picked !== null && picked.type === chosen.id && picked.name === row.name}
            accessibilityLabel={"Open page " + row.title}
            onPress={() => pressPage(chosen.id, row.name, row.title)}
          />
        ))}
        {filtered.line !== null ? <Text style={muted}>{filtered.line}</Text> : null}
        {section.lines.map((line, i) => (
          <Text key={"lines|" + i} style={muted}>
            {line}
          </Text>
        ))}
      </View>
    );
  }

  const pageArea = howYouWork ? (
    <TaskTypeArea state={taskTypes} onBack={narrow ? taskTypes.close : null} />
  ) : open !== null ? (
      <BrainPageView key={open.type + "|" + open.name} type={open.type} name={open.name} title={open.title} answer={open.answer} onBack={narrow ? closePage : null} onOpenPage={openMentioned} />
    ) : openError !== null ? (
      <Text style={muted}>{openError}</Text>
    ) : (
      <Text style={muted}>{BRAIN_TAB_LABELS.choosePage}</Text>
    );

  // A narrow window: one step at a time, each with Back (UI-22's way back).
  if (narrow) {
    if (open !== null || (howYouWork && taskTypes.open !== null)) return pageArea;
    return (
      <View style={{ gap: look.styles.content.gap }}>
        {openError !== null ? <Text style={muted}>{openError}</Text> : null}
        {pagesColumn ?? kindsColumn}
      </View>
    );
  }

  return (
    <Columns>
      <Column width={BRAIN_WIDTHS.kinds}>{kindsColumn}</Column>
      <Column width={BRAIN_WIDTHS.pages}>{pagesColumn}</Column>
      <View style={{ flex: 1, minWidth: 0 }}>{open !== null || (howYouWork && taskTypes.open !== null) ? pageArea : <Column>{pageArea}</Column>}</View>
    </Columns>
  );
}

/**
 * The schedule (SCH-10): per switched-on source, its cursor, last run, next run and whether it is
 * catching up, from schedule.state. Keyed on the folder in use by its parent, like BrainPanel.
 */
export function SchedulePanel(props: { names: Readonly<Record<string, string>>; styles: RunViewStyles }) {
  const { names, styles } = props;
  const getState = useRpc(scheduleStateRpc);
  const rpc = useRef(getState);
  rpc.current = getState;
  const [state, setState] = useState<ScheduleStateOutput | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    setState(null);
    setError(null);
    rpc.current({}).then(
      (answer) => {
        if (current()) setState(answer);
      },
      (failure) => {
        if (current()) setError(unreachable(failure));
      },
    );
  }, []);

  useEffect(refresh, [refresh]);

  const lines = error !== null ? [error] : scheduleLines(state, names);
  return (
    <View style={{ gap: 8 }}>
      <Text style={styles.heading}>Schedule</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Refresh the schedule" style={styles.button} onPress={refresh}>
        <Text style={styles.buttonText}>Refresh</Text>
      </Pressable>
      {lines.map((line, i) => (
        <Text key={"schedule|" + i} style={styles.text}>
          {line}
        </Text>
      ))}
    </View>
  );
}
