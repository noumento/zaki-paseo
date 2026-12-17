// BT-5f/T-0196 (EPI-7, GTH-10, US-LRN-1): "What Zaki learns from", at the end of the status page's main column. His
// recorded chats newest first; a row opens in place to its record, escaped by episodeView (GTH-10) before it
// reaches Markdown; the opened record's "Forget this chat" asks inline (as a project page's Delete does) and acts on
// the whole chat, then the list is read again, never edited here. The list is read when the page is shown and each
// time it is shown again, never on a timer. Every word comes from learns-from-labels; titles are plain Text.
// T-0218: a history record (one message he sent, no chat) offers "Remove this message" instead, which asks inline and
// deletes that record only, by its id.
import { useRpc } from "@getpaseo/plugin/client";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { episodesForgetRpc, episodesListRpc, episodesReadRpc, episodesRemoveRpc } from "../shared/episodes-rpc";
import { unreachableLine } from "./failure-lines";
import {
  actionWords,
  type CallState,
  CLOSE_EPISODE,
  episodeView,
  forgetLine,
  LEARNS_FROM_HEADING,
  learnsFromModel,
  type LearnsFromRow,
  removeLine,
} from "./learns-from-labels";
import { latestRequestGate } from "./run-labels";
import { Button, Heading, Row, SectionHeader, SkeletonRows } from "./ui/components";
import { SPACE } from "./ui/look";
import { deviceOffset } from "./ui/time";

const unreachable = unreachableLine;

const EMPTY: CallState = { answer: null, error: null };

export function LearnsFrom(props: { visible?: boolean; styles: { text: object; muted: object } }) {
  const { styles } = props;
  const list = useRpc(episodesListRpc);
  const read = useRpc(episodesReadRpc);
  const forget = useRpc(episodesForgetRpc);
  const remove = useRpc(episodesRemoveRpc);
  const rpc = useRef({ list, read, forget, remove });
  rpc.current = { list, read, forget, remove };

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const [listed, setListed] = useState<CallState>(EMPTY);
  const listGate = useRef(latestRequestGate());
  const refreshList = useCallback(() => {
    const token = listGate.current.next();
    const current = () => alive.current && listGate.current.isLatest(token);
    rpc.current.list({}).then(
      (answer) => {
        if (current()) setListed({ answer, error: null });
      },
      (error) => {
        if (current()) setListed({ answer: null, error: unreachable(error) });
      },
    );
  }, []);
  const visible = props.visible !== false;
  useEffect(() => {
    if (visible) refreshList();
  }, [visible, refreshList]);

  const [open, setOpen] = useState<LearnsFromRow | null>(null);
  const [opened, setOpened] = useState<CallState>(EMPTY);
  const readGate = useRef(latestRequestGate());
  const [confirming, setConfirming] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [line, setLine] = useState<string | null>(null);

  function close() {
    readGate.current.next();
    setOpen(null);
    setOpened(EMPTY);
    setConfirming(false);
  }

  function openRow(row: LearnsFromRow) {
    if (open !== null && open.id === row.id) return close();
    setOpen(row);
    setOpened(EMPTY);
    setConfirming(false);
    setLine(null);
    const token = readGate.current.next();
    const current = () => alive.current && readGate.current.isLatest(token);
    rpc.current.read({ id: row.id }).then(
      (answer) => {
        if (current()) setOpened({ answer, error: null });
      },
      (error) => {
        if (current()) setOpened({ answer: null, error: unreachable(error) });
      },
    );
  }

  function forgetChat(sessionId: string) {
    setConfirming(false);
    setForgetting(true);
    setLine(null);
    rpc.current
      .forget({ sessionId })
      .then(
        (answer) => forgetLine({ answer, error: null }),
        (error) => forgetLine({ answer: null, error: unreachable(error) }),
      )
      .then((result) => {
        if (!alive.current) return;
        setForgetting(false);
        setLine(result);
        if (result === null) close();
        refreshList();
      });
  }

  function removeRecord(row: LearnsFromRow) {
    setConfirming(false);
    setForgetting(true);
    setLine(null);
    rpc.current
      .remove({ id: row.id })
      .then(
        (answer) => removeLine({ answer, error: null }),
        (error) => removeLine({ answer: null, error: unreachable(error) }),
      )
      .then((result) => {
        if (!alive.current) return;
        setForgetting(false);
        setLine(result);
        if (result === null) close();
        refreshList();
      });
  }

  function record(row: LearnsFromRow) {
    const shown = episodeView(opened);
    const forgets = row.action.kind === "forget" ? row.action : null;
    const words = actionWords(row.action);
    return (
      <View style={{ gap: SPACE.s, paddingLeft: SPACE.m }}>
        <Heading title={row.title} />
        {shown.kind === "loading" ? <SkeletonRows count={2} /> : shown.kind === "message" ? <Text style={styles.text}>{shown.text}</Text> : <Markdown>{shown.markdown}</Markdown>}
        {confirming ? (
          <View style={{ gap: SPACE.xs }}>
            <Text style={styles.text}>{words.question}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.s }}>
              <Button
                label={words.confirm}
                accessibilityLabel={"Confirm: " + words.button}
                disabled={forgetting}
                onPress={() => (forgets !== null ? forgetChat(forgets.sessionId) : removeRecord(row))}
              />
              <Button variant="quiet" label={words.keep} accessibilityLabel={words.keepLabel} onPress={() => setConfirming(false)} />
            </View>
          </View>
        ) : (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.s }}>
            <Button label={words.button} disabled={forgetting} onPress={() => setConfirming(true)} />
            <Button variant="quiet" label={CLOSE_EPISODE} accessibilityLabel={CLOSE_EPISODE + " this record"} onPress={close} />
          </View>
        )}
      </View>
    );
  }

  const model = learnsFromModel(listed, new Date(), deviceOffset);
  return (
    <View style={{ gap: SPACE.s }}>
      <SectionHeader title={LEARNS_FROM_HEADING} />
      {line !== null ? <Text style={styles.text}>{line}</Text> : null}
      {model.lines.map((text, i) => (
        <Text key={"learnsline|" + i} style={styles.muted}>
          {text}
        </Text>
      ))}
      {model.rows.map((row) => (
        <View key={row.id}>
          <Row title={row.title} subtitle={row.line} selected={open !== null && open.id === row.id} onPress={() => openRow(row)} />
          {open !== null && open.id === row.id ? record(row) : null}
        </View>
      ))}
    </View>
  );
}
