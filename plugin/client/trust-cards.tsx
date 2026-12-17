/**
 * BT-5i/T-0260 (TRU-1, TRU-6, US-LRN-7): the cards on Today that suggest raising how much Zaki does for a kind of
 * work. useTrustCards lists the cards when Today opens, every LIST_POLL_MS and after every answer; TrustCards draws
 * what trust-card-labels.ts decided. The kind of work's name and each chat title are text from a file, each the only
 * child of a plain Text: never markup, never a link. Yes sends the card's id, kind of work and two levels as the list
 * gave them; Not now hides the card. One answer at a time; each answer's notice is a fixed sentence. React Native
 * only; colours only from the look.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { type TrustCardsListOutput, trustCardsAcceptRpc, trustCardsDismissRpc, trustCardsListRpc } from "../shared/trust-rpc";
import { unreachableLine } from "./failure-lines";
import { latestRequestGate } from "./run-labels";
import { LIST_POLL_MS } from "./task-type-cards";
import { acceptInput, acceptNotice, dismissNotice, TRUST_CARD_WORDS, type TrustCardModel, type TrustCardsModel, trustCards } from "./trust-card-labels";
import { Button, useLook } from "./ui/components";
import { RADIUS, SPACE, TEXT } from "./ui/look";

const unreachable = unreachableLine;

export interface TrustCardsState {
  model: TrustCardsModel;
  notice: string | null;
  busy: boolean;
  accept: (card: TrustCardModel) => void;
  dismiss: (id: string) => void;
}

export function useTrustCards(): TrustCardsState {
  const list = useRpc(trustCardsListRpc);
  const accept = useRpc(trustCardsAcceptRpc);
  const dismiss = useRpc(trustCardsDismissRpc);
  // The callers are held in a ref so the effect below runs once per mount.
  const rpc = useRef({ list, accept, dismiss });
  rpc.current = { list, accept, dismiss };

  const [cards, setCards] = useState<{ answer: TrustCardsListOutput | null; error: string | null }>({ answer: null, error: null });
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set before the first await, so a second press in the same tick finds it (busy lands only on the next render).
  const acting = useRef(false);
  const alive = useRef(true);
  const listGate = useRef(latestRequestGate());

  const refreshList = useCallback(() => {
    const token = listGate.current.next();
    const current = () => alive.current && listGate.current.isLatest(token);
    rpc.current.list({}).then(
      (answer) => {
        if (current()) setCards({ answer, error: null });
      },
      (error) => {
        if (current()) setCards({ answer: null, error: unreachable(error) });
      },
    );
  }, []);

  useEffect(() => {
    alive.current = true;
    refreshList();
    const timer = setInterval(refreshList, LIST_POLL_MS);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [refreshList]);

  /** Runs one answer at a time, shows its sentence, then lists the cards again whatever it answered. */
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
          if (alive.current) setNotice(unreachable(error));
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
    model: trustCards(cards.answer, cards.error),
    notice,
    busy,
    accept: (card) => act(async () => acceptNotice(await rpc.current.accept(acceptInput(card)))),
    dismiss: (id) => act(async () => dismissNotice(await rpc.current.dismiss({ id }))),
  };
}

export function TrustCards(props: { state: TrustCardsState }) {
  const { styles, colors } = useLook();
  const { model, notice, busy } = props.state;
  if (model.lines.length === 0 && model.cards.length === 0 && notice === null) return null;
  return (
    <View style={{ gap: SPACE.s }}>
      {notice !== null ? <Text style={styles.rowTitle}>{notice}</Text> : null}
      {model.lines.map((line, i) => (
        <Text key={"line|" + i} style={styles.rowSubtitle}>{line}</Text>
      ))}
      {model.cards.map((card) => (
        <View key={card.id} style={{ gap: SPACE.s, padding: SPACE.l, borderRadius: RADIUS.l, borderWidth: 1, borderColor: colors.border }}>
          <Text style={{ color: colors.foreground, fontSize: TEXT.body, fontWeight: "700" }}>{card.heading}</Text>
          <View style={{ gap: 2 }}>
            <Text style={styles.rowSubtitle}>{card.now}</Text>
            {card.moved !== null ? <Text style={styles.rowMeta}>{card.moved}</Text> : null}
            <Text style={styles.rowSubtitle}>{card.proposed}</Text>
            <Text style={styles.rowMeta}>{card.proposedLine}</Text>
          </View>
          <View style={{ gap: 2 }}>
            <Text style={styles.rowMeta}>{TRUST_CARD_WORDS.fromChats}</Text>
            {card.chats.map((chat, i) => (
              <View key={"chat|" + i} style={{ gap: 2 }}>
                <Text style={styles.rowSubtitle}>{chat.title}</Text>
                <Text style={styles.rowMeta}>{chat.kept}</Text>
              </View>
            ))}
            {card.chatLines.map((chatLine, i) => (
              <Text key={"chat-line|" + i} style={styles.rowMeta}>{chatLine}</Text>
            ))}
          </View>
          <Text style={styles.rowMeta}>{card.always}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.s }}>
            <Button label={TRUST_CARD_WORDS.yes} accessibilityLabel={TRUST_CARD_WORDS.yes + ": " + card.heading} disabled={busy} onPress={() => props.state.accept(card)} />
            <Button variant="quiet" label={TRUST_CARD_WORDS.notNow} accessibilityLabel={TRUST_CARD_WORDS.notNow + ": " + card.heading} disabled={busy} onPress={() => props.state.dismiss(card.id)} />
          </View>
        </View>
      ))}
    </View>
  );
}
