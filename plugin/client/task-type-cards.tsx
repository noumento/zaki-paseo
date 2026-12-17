/**
 * BT-5g/T-0209 (TTY-2): the "Zaki noticed a kind of work you do" cards on Today. useTaskTypeCards lists the open
 * cards when Today opens, every LIST_POLL_MS and after every answer, and lists the chats behind them only when the
 * set of their episode ids changes. TaskTypeCards draws what task-type-labels.ts decided: the name, the sentence as
 * plain Text (never Markdown: Zaki wrote it), the example titles, and Accept, Rename and Not a thing. One answer
 * runs at a time; each answer's notice is a fixed sentence. React Native only; colours only from the look.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { episodesListRpc } from "../shared/episodes-rpc";
import {
  type TaskTypeProposalsListOutput,
  taskTypeProposalsAcceptRpc,
  taskTypeProposalsListRpc,
  taskTypeProposalsSkipRpc,
} from "../shared/task-types-rpc";
import { unreachableLine } from "./failure-lines";
import { latestRequestGate } from "./run-labels";
import {
  acceptNotice,
  type ChatsState,
  chatsNeedRetry,
  episodeIdsKey,
  nextChats,
  renameSend,
  renameStaysOpen,
  skipNotice,
  TASK_TYPE_CARD_WORDS,
  type TaskTypeCardsModel,
  taskTypeCards,
} from "./task-type-labels";
import { Button, useLook } from "./ui/components";
import { RADIUS, SPACE, TEXT } from "./ui/look";

/** How often Today lists the open cards while it is shown: cards arrive overnight, so a minute is plenty. */
export const LIST_POLL_MS = 60_000;

export interface TaskTypeCardsState {
  model: TaskTypeCardsModel;
  notice: string | null;
  busy: boolean;
  /** `onAnswered` hears whether the Rename box stays open (rt1 S3: it closes only when Accept succeeds). */
  accept: (id: string, name?: string, onAnswered?: (staysOpen: boolean) => void) => void;
  skip: (id: string) => void;
  /** Shows a notice without a call (Rename with an empty name), or clears it (Cancel). */
  say: (notice: string | null) => void;
}

export function useTaskTypeCards(): TaskTypeCardsState {
  const list = useRpc(taskTypeProposalsListRpc);
  const listEpisodes = useRpc(episodesListRpc);
  const accept = useRpc(taskTypeProposalsAcceptRpc);
  const skip = useRpc(taskTypeProposalsSkipRpc);
  // The callers are held in a ref so the effects below run once per mount.
  const rpc = useRef({ list, listEpisodes, accept, skip });
  rpc.current = { list, listEpisodes, accept, skip };

  const [cards, setCards] = useState<{ answer: TaskTypeProposalsListOutput | null; error: string | null }>({ answer: null, error: null });
  const [chats, setChats] = useState<ChatsState>({ answer: null, error: null });
  // The newest chat list and card ids, for the poll's retry (rt1 S1), which runs outside a render.
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set before the first await, so a second press in the same tick finds it (busy lands only on the next render).
  const acting = useRef(false);
  const alive = useRef(true);
  const listGate = useRef(latestRequestGate());
  const chatsGate = useRef(latestRequestGate());

  const refreshList = useCallback(() => {
    const token = listGate.current.next();
    const current = () => alive.current && listGate.current.isLatest(token);
    rpc.current.list({}).then(
      (answer) => {
        if (current()) setCards({ answer, error: null });
      },
      (error) => {
        if (current()) setCards({ answer: null, error: unreachableLine(error) });
      },
    );
  }, []);

  const key = episodeIdsKey(cards.answer);
  const keyRef = useRef(key);
  keyRef.current = key;

  /** Reads the chats behind the cards; only the newest answer lands (nextChats). */
  const readChats = useCallback(() => {
    const token = chatsGate.current.next();
    const current = () => alive.current && chatsGate.current.isLatest(token);
    rpc.current.listEpisodes({}).then(
      (answer) => {
        if (current()) setChats((before) => nextChats(before, { kind: "answered", answer }));
      },
      (error) => {
        if (current()) setChats((before) => nextChats(before, { kind: "failed", error: unreachableLine(error) }));
      },
    );
  }, []);

  useEffect(() => {
    alive.current = true;
    refreshList();
    const timer = setInterval(() => {
      refreshList();
      // rt1 S1: a failed or refused chat list is read again on the next tick, so one failure does not hide the
      // cards until Today is opened again.
      if (keyRef.current !== "" && chatsNeedRetry(chatsRef.current)) readChats();
    }, LIST_POLL_MS);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [refreshList, readChats]);

  // The chats behind the cards, read again when the set of their episode ids changes. rt1 S2: the previous list is
  // kept until the new one lands (nextChats), so the open cards stay while it is read; a new card whose chats are
  // not in it yet shows once the new list lands.
  useEffect(() => {
    setChats((before) => nextChats(before, { kind: "ids-changed" }));
    if (key === "") return;
    readChats();
  }, [key, readChats]);

  /** Runs one Accept or Not a thing at a time, shows its sentence, then lists again whatever it answered. */
  function act(call: () => Promise<string>) {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setNotice(null);
    call()
      .then(
        (line) => {
          if (alive.current) setNotice(line);
        },
        (error) => {
          if (alive.current) setNotice(unreachableLine(error));
        },
      )
      .finally(() => {
        acting.current = false;
        if (!alive.current) return;
        setBusy(false);
        refreshList();
      });
  }

  return {
    model: taskTypeCards(cards.answer, cards.error, chats.answer, chats.error),
    notice,
    busy,
    accept: (id, name, onAnswered) =>
      act(async () => {
        const answer = await rpc.current.accept(name === undefined ? { id } : { id, name });
        if (alive.current && onAnswered !== undefined) onAnswered(renameStaysOpen(answer));
        return acceptNotice(answer);
      }),
    skip: (id) => act(async () => skipNotice(await rpc.current.skip({ id }))),
    say: (line) => setNotice(line),
  };
}

export function TaskTypeCards(props: { state: TaskTypeCardsState }) {
  const { styles, colors } = useLook();
  const { model, notice, busy } = props.state;
  /** The card being renamed and the name typed so far; null while no card is being renamed. */
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  if (model.lines.length === 0 && model.cards.length === 0 && notice === null) return null;

  function acceptRenamed(id: string, text: string) {
    const send = renameSend(id, text);
    if (send.kind === "refuse") {
      props.state.say(send.notice);
      return;
    }
    // rt1 S3: the box closes only when Accept succeeds, so a refused name stays typed for him to change.
    props.state.accept(send.input.id, send.input.name, (staysOpen) => {
      if (!staysOpen) setRenaming(null);
    });
  }

  return (
    <View style={{ gap: SPACE.s }}>
      {notice !== null ? <Text style={styles.rowTitle}>{notice}</Text> : null}
      {model.lines.map((line, i) => (
        <Text key={"line|" + i} style={styles.rowSubtitle}>
          {line}
        </Text>
      ))}
      {model.cards.map((card) => {
        const editing = renaming !== null && renaming.id === card.id ? renaming : null;
        return (
          <View key={card.id} style={{ gap: SPACE.s, padding: SPACE.l, borderRadius: RADIUS.l, borderWidth: 1, borderColor: colors.border }}>
            <Text style={styles.rowMeta}>{TASK_TYPE_CARD_WORDS.heading}</Text>
            {editing !== null ? (
              <TextInput
                accessibilityLabel={TASK_TYPE_CARD_WORDS.nameLabel + ": " + card.name}
                style={{ paddingHorizontal: SPACE.s, paddingVertical: SPACE.xs + 2, borderWidth: 1, borderRadius: RADIUS.m, borderColor: colors.border, color: colors.foreground, fontSize: TEXT.body }}
                value={editing.text}
                onChangeText={(text) => setRenaming({ id: card.id, text })}
              />
            ) : (
              <Text style={{ color: colors.foreground, fontSize: TEXT.body, fontWeight: "700" }}>{card.name}</Text>
            )}
            <Text style={styles.rowSubtitle}>{card.sentence}</Text>
            <View style={{ gap: 2 }}>
              <Text style={styles.rowMeta}>{card.examples}</Text>
              {card.titles.map((title, i) => (
                <Text key={"title|" + i} style={styles.rowSubtitle} numberOfLines={1}>
                  {title}
                </Text>
              ))}
              {card.more !== null ? <Text style={styles.rowMeta}>{card.more}</Text> : null}
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.s }}>
              {editing !== null ? (
                <>
                  <Button
                    label={TASK_TYPE_CARD_WORDS.accept}
                    accessibilityLabel={TASK_TYPE_CARD_WORDS.accept + " with the new name: " + editing.text}
                    disabled={busy}
                    onPress={() => acceptRenamed(card.id, editing.text)}
                  />
                  <Button variant="quiet" label={TASK_TYPE_CARD_WORDS.cancel} accessibilityLabel={TASK_TYPE_CARD_WORDS.cancel + ": " + card.name} disabled={busy}
                    onPress={() => {
                      // rt1 N2: Cancel also clears the empty-name sentence.
                      setRenaming(null);
                      props.state.say(null);
                    }}
                  />
                </>
              ) : (
                <>
                  <Button label={TASK_TYPE_CARD_WORDS.accept} accessibilityLabel={TASK_TYPE_CARD_WORDS.accept + ": " + card.name} disabled={busy} onPress={() => props.state.accept(card.id)} />
                  <Button
                    label={TASK_TYPE_CARD_WORDS.rename}
                    accessibilityLabel={TASK_TYPE_CARD_WORDS.rename + ": " + card.name}
                    disabled={busy}
                    onPress={() => setRenaming({ id: card.id, text: card.name })}
                  />
                  <Button variant="quiet" label={TASK_TYPE_CARD_WORDS.notAThing} accessibilityLabel={TASK_TYPE_CARD_WORDS.notAThing + ": " + card.name} disabled={busy} onPress={() => props.state.skip(card.id)} />
                </>
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
}
