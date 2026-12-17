// One switched-on source on the Zaki screen (GTH-10, US-SKL-4 (PRD)): Gather now, the latest run's
// status, counts and folder, and that run's notes, each openable. Every sentence comes from
// run-labels.ts; status lines, reasons and messages are plain Text, and only a note's body is
// rendered as Markdown, after noteMarkdown has escaped its link and image syntax. BT-5c/T-0138 (UI-12, UI-2):
// it sits under its tool's row in first run, which names the tool; the button is Read now. BT-5c/T-0145 (UI-19):
// its times are in his time zone; the status page draws its tools from status-labels' rows instead.
import { useRpc } from "@getpaseo/plugin/client";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { skippedPagesOf } from "../shared/gather";
import { type gatherSourceInputSchema, latestRunRpc, startGatherRpc } from "../shared/gather-rpc";
import { notesReadRpc } from "../shared/notes";
import { notesListRpc } from "../shared/notes-list";
import { unreachableLine } from "./failure-lines";
import {
  gatherButton,
  type ItemsState,
  itemsModel,
  latestRequestGate,
  type LatestRun,
  loadItems,
  type NotesList,
  type NoteView,
  noteView,
  notesSection,
  runCountsLine,
  runStatusLine,
  startResultLine,
} from "./run-labels";
import { skippedPagesLines } from "./brain-labels";
import type { SetupStatus } from "./setup-view";
import { withoutPaths } from "./status-labels";
import { Button } from "./ui/components";
import { deviceOffset } from "./ui/time";

/** How often the screen asks for the latest run while a gather is going. */
export const POLL_MS = 3000;

export interface RunViewStyles {
  text: object;
  muted: object;
  heading: object;
  button: object;
  buttonText: object;
}

const unreachable = unreachableLine;

/** A source id the gather calls accept, as their own input schema types it (BT-5b/T-0125). */
export type GatherSource = (typeof gatherSourceInputSchema)["_output"]["source"];

/**
 * `waiting` is SRC-8's sentence when this connector has an open ask. `onRunEnded` is called when a run
 * this panel saw going has ended, so the screen reads the connectors again and a new ask shows as a card.
 * `onLatest` hands the page each latest-run answer (a failed read as a refusal), for its state sentence.
 */
export function SourcePanel(props: {
  source: GatherSource;
  name: string;
  waiting: string | null;
  setup: SetupStatus | null;
  styles: RunViewStyles;
  onRunEnded: () => void;
  onLatest: (source: GatherSource, latest: LatestRun) => void;
}) {
  const { source, name, waiting, setup, styles, onRunEnded } = props;
  const runEnded = useRef(onRunEnded);
  runEnded.current = onRunEnded;
  const onLatest = useRef(props.onLatest);
  onLatest.current = props.onLatest;
  const getLatest = useRpc(latestRunRpc);
  const startGather = useRpc(startGatherRpc);
  const listNotes = useRpc(notesListRpc);
  const readNote = useRpc(notesReadRpc);
  // The RPC callers are held in a ref so the effects below depend on the source alone.
  const rpc = useRef({ getLatest, startGather, listNotes, readNote });
  rpc.current = { getLatest, startGather, listNotes, readNote };

  const [latest, setLatest] = useState<LatestRun | null>(null);
  const [latestError, setLatestError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [startLine, setStartLine] = useState<string | null>(null);
  const [list, setList] = useState<NotesList | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ file: string; view: NoteView } | null>(null);

  // Stale answers are dropped: nothing lands after the panel unmounts (it is remounted when the
  // folder in use changes), and a latest-run answer lands only if no later request was sent.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const latestGate = useRef(latestRequestGate());

  const refresh = useCallback(() => {
    const token = latestGate.current.next();
    const current = () => alive.current && latestGate.current.isLatest(token);
    rpc.current.getLatest({ source }).then(
      (answer) => {
        if (!current()) return;
        setLatest(answer);
        setLatestError(null);
      },
      (error) => {
        if (current()) setLatestError(unreachable(error));
      },
    );
  }, [source]);

  useEffect(refresh, [refresh]);

  useEffect(() => {
    if (latestError !== null) onLatest.current(source, { ok: false, message: latestError });
    else if (latest !== null) onLatest.current(source, latest);
  }, [source, latest, latestError]);

  // Polling: only while the server says a gather of this source is running, or a start is pending.
  const live = pending || (latest !== null && latest.ok && latest.running);
  const wasLive = useRef(false);
  useEffect(() => {
    if (wasLive.current && !live) runEnded.current();
    wasLive.current = live;
    if (!live) return;
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [live, refresh]);

  const record = latest !== null && latest.ok ? latest.record : null;
  const endedRunId = record !== null && record.status !== "running" ? record.runId : null;

  // The notes are listed once per ended run; an answer for a run that is no longer shown is dropped.
  const shownRun = useRef<string | null>(null);
  shownRun.current = endedRunId;
  useEffect(() => {
    setList(null);
    setListError(null);
    setOpen(null);
    if (endedRunId === null) return;
    let stale = false;
    rpc.current.listNotes({ source, runId: endedRunId }).then(
      (answer) => {
        if (!stale) setList(answer);
      },
      (error) => {
        if (!stale) setListError(unreachable(error));
      },
    );
    return () => {
      stale = true;
    };
  }, [source, endedRunId]);

  function pressGather() {
    setPending(true);
    setStartLine(null);
    rpc.current
      .startGather({ source })
      .then(
        (answer) => {
          if (alive.current) setStartLine(startResultLine(name, answer));
        },
        (error) => {
          if (alive.current) setStartLine(unreachable(error));
        },
      )
      .finally(() => {
        if (!alive.current) return;
        setPending(false);
        refresh();
      });
  }

  function pressNote(runId: string, file: string) {
    const current = () => alive.current && shownRun.current === runId;
    rpc.current.readNote({ source, runId, fileName: file }).then(
      (answer) => {
        if (current()) setOpen({ file, view: noteView(answer) });
      },
      (error) => {
        if (current()) setOpen({ file, view: { kind: "message", text: unreachable(error) } });
      },
    );
  }

  const button = gatherButton(latest !== null && latest.ok && latest.running, pending, setup);
  const status = latestError ?? runStatusLine(name, latest, new Date(), deviceOffset);
  const counts = record !== null ? runCountsLine(record) : null;
  // GTH-14: the pages the latest run skipped, named as plain text, bounded.
  const skipped = record !== null ? skippedPagesLines(name, skippedPagesOf(record)) : [];
  const notes = notesSection(name, record, list);
  const notesMessage = listError ?? notes.message;

  return (
    <View style={{ gap: 8 }}>
      {waiting !== null ? <Text style={styles.text}>{waiting}</Text> : null}
      <Button label={button.label} accessibilityLabel={"Read now from " + name} disabled={button.disabled} onPress={pressGather} />
      {button.note !== null ? <Text style={styles.muted}>{button.note}</Text> : null}
      {startLine !== null ? <Text style={styles.text}>{startLine}</Text> : null}
      <Text style={styles.text}>{status}</Text>
      {counts !== null ? <Text style={styles.text}>{counts}</Text> : null}
      {skipped.map((line, i) => (
        <Text key={"skipped|" + i} style={i === 0 ? styles.text : styles.muted}>
          {line}
        </Text>
      ))}
      {notes.folderLine !== null ? <Text style={styles.muted}>{notes.folderLine}</Text> : null}
      {notesMessage !== null ? <Text style={styles.text}>{notesMessage}</Text> : null}
      {record !== null && endedRunId !== null
        ? notes.rows.map((row) => (
            <Pressable
              key={row.file}
              accessibilityRole="button"
              accessibilityLabel={"Open note " + row.file}
              onPress={() => pressNote(endedRunId, row.file)}
            >
              <Text style={styles.text}>{row.label}</Text>
            </Pressable>
          ))
        : null}
      {notes.unnamedLine !== null ? <Text style={styles.muted}>{notes.unnamedLine}</Text> : null}
      {open !== null ? (
        <View style={{ gap: 8 }}>
          <Text style={styles.heading}>{open.file}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close the note" style={styles.button} onPress={() => setOpen(null)}>
            <Text style={styles.buttonText}>Close</Text>
          </Pressable>
          {open.view.kind === "note" ? (
            <>
              {open.view.notice !== null ? <Text style={styles.muted}>{open.view.notice}</Text> : null}
              <Markdown>{open.view.markdown}</Markdown>
            </>
          ) : (
            <Text style={styles.text}>{open.view.text}</Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

/**
 * BT-5c/T-0156 (UI-20, UI-19, UI-18, GTH-10): under a tool's Read now on the status page, "Show what Zaki read" lists
 * the items of the tool's latest ended run by title (loadItems: notes.list, then notes.read one note at a time, only
 * on his press), and a pressed title shows the item's quoted text. Everything here is plain <Text>: an item's text
 * was written by others and is never rendered as Markdown. No file name, folder or run id is shown.
 */
export function ReadItems(props: { source: GatherSource; name: string; latest: LatestRun | undefined; styles: RunViewStyles }) {
  const { source, name, styles } = props;
  const listNotes = useRpc(notesListRpc);
  const readNote = useRpc(notesReadRpc);
  const rpc = useRef({ list: listNotes, read: readNote });
  rpc.current = { list: listNotes, read: readNote };
  const record = props.latest !== undefined && props.latest.ok && props.latest.record !== null && props.latest.record.status !== "running" ? props.latest.record : null;
  const runId = record?.runId ?? null;

  const [shown, setShown] = useState(false);
  const [state, setState] = useState<ItemsState | null>(null);
  const [opened, setOpened] = useState<number | null>(null);

  // Each showing has its own token; closing the list, a new run or leaving the page makes every answer of it late.
  const showing = useRef(0);
  useEffect(() => {
    showing.current++;
    setShown(false);
    setState(null);
    setOpened(null);
  }, [runId]);
  useEffect(
    () => () => {
      showing.current++;
    },
    [],
  );

  if (record === null) return null;

  function press() {
    const token = ++showing.current;
    setOpened(null);
    if (shown || record === null) {
      setShown(false);
      setState(null);
      return;
    }
    setShown(true);
    setState({ list: null, listError: null, reads: new Map() });
    void loadItems({ list: (request) => rpc.current.list(request), read: (request) => rpc.current.read(request) }, source, record, () => showing.current === token, setState);
  }

  const model = shown && state !== null ? itemsModel(name, record, state, withoutPaths) : null;
  const open = model !== null && opened !== null ? (model.items[opened] ?? null) : null;
  return (
    <View style={{ gap: 4 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={(shown ? "Hide what Zaki read in " : "Show what Zaki read in ") + name} onPress={press}>
        <Text style={styles.muted}>{shown ? "Hide what Zaki read" : "Show what Zaki read"}</Text>
      </Pressable>
      {model !== null && model.message !== null ? <Text style={styles.text}>{model.message}</Text> : null}
      {model !== null && model.heading !== null ? <Text style={styles.text}>{model.heading}</Text> : null}
      {model !== null
        ? model.items.map((item, i) => (
            <Pressable key={"item|" + i} accessibilityRole="button" accessibilityLabel={"Open " + item.title} onPress={() => setOpened(opened === i ? null : i)}>
              <Text style={styles.text} numberOfLines={1}>
                {item.title}
              </Text>
            </Pressable>
          ))
        : null}
      {model !== null && model.unusable !== null ? <Text style={styles.muted}>{model.unusable}</Text> : null}
      {open !== null ? (
        <View style={{ gap: 4 }}>
          <Text style={styles.heading}>{open.title}</Text>
          {open.notice !== null ? <Text style={styles.muted}>{open.notice}</Text> : null}
          <Text style={styles.text} selectable>
            {open.text}
          </Text>
          <Button label="Close" accessibilityLabel={"Close " + open.title} onPress={() => setOpened(null)} />
        </View>
      ) : null}
    </View>
  );
}
