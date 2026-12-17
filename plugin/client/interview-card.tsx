/**
 * BT-5i/T-0260 (INT-2, US-LRN-6): the interview card on Today. useInterviewCard reads interview.due when Today opens,
 * every LIST_POLL_MS and after Start answers; InterviewCard draws what interview-card-labels.ts decided. Start calls
 * interview.start and opens the chat its answer names, or says where the chat is when Paseo gives no navigation. One
 * press at a time; every notice is a fixed sentence or the server's own. React Native only; colours only from the look.
 */
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { type InterviewDueOutput, interviewDueRpc, interviewStartRpc } from "../shared/interview-rpc";
import { unreachableLine } from "./failure-lines";
import { interviewCard, type InterviewCardModel, startOutcome } from "./interview-card-labels";
import { latestRequestGate } from "./run-labels";
import { chatLine } from "./task-labels";
import { LIST_POLL_MS } from "./task-type-cards";
import { Button, useLook } from "./ui/components";
import { RADIUS, SPACE, TEXT } from "./ui/look";

const unreachable = unreachableLine;

export interface InterviewCardState {
  model: InterviewCardModel;
  notice: string | null;
  busy: boolean;
  start: () => void;
}

export function useInterviewCard(navigation: PluginScreenProps["navigation"]): InterviewCardState {
  const due = useRpc(interviewDueRpc);
  const start = useRpc(interviewStartRpc);
  // The callers are held in a ref so the effect below runs once per mount.
  const rpc = useRef({ due, start, navigation });
  rpc.current = { due, start, navigation };

  const [read, setRead] = useState<{ answer: InterviewDueOutput | null; error: string | null }>({ answer: null, error: null });
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set before the first await, so a second press in the same tick finds it (busy lands only on the next render).
  const acting = useRef(false);
  const alive = useRef(true);
  const gate = useRef(latestRequestGate());

  const refresh = useCallback(() => {
    const token = gate.current.next();
    const current = () => alive.current && gate.current.isLatest(token);
    rpc.current.due({}).then(
      (answer) => {
        if (current()) setRead({ answer, error: null });
      },
      (error) => {
        if (current()) setRead({ answer: null, error: unreachable(error) });
      },
    );
  }, []);

  useEffect(() => {
    alive.current = true;
    refresh();
    const timer = setInterval(refresh, LIST_POLL_MS);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [refresh]);

  function pressStart() {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setNotice(null);
    rpc.current
      .start({})
      .then(
        (answer) => {
          if (!alive.current) return;
          const outcome = startOutcome(answer);
          if (outcome.kind === "notice") setNotice(outcome.line);
          else if (rpc.current.navigation) rpc.current.navigation.openAgent({ agentId: outcome.agentId });
          else setNotice(chatLine(outcome.title));
        },
        (error) => {
          if (alive.current) setNotice(unreachable(error));
        },
      )
      .finally(() => {
        acting.current = false;
        if (!alive.current) return;
        setBusy(false);
        refresh();
      });
  }

  return { model: interviewCard(read.answer, read.error), notice, busy, start: pressStart };
}

export function InterviewCard(props: { state: InterviewCardState }) {
  const { styles, colors } = useLook();
  const { model, notice, busy } = props.state;
  if (model.lines.length === 0 && model.card === null && notice === null) return null;
  return (
    <View style={{ gap: SPACE.s }}>
      {notice !== null ? <Text style={styles.rowTitle}>{notice}</Text> : null}
      {model.lines.map((line, i) => (
        <Text key={"line|" + i} style={styles.rowSubtitle}>{line}</Text>
      ))}
      {model.card !== null ? (
        <View style={{ gap: SPACE.s, padding: SPACE.l, borderRadius: RADIUS.l, borderWidth: 1, borderColor: colors.border }}>
          <Text style={{ color: colors.foreground, fontSize: TEXT.body, fontWeight: "700" }}>{model.card.heading}</Text>
          <Text style={styles.rowSubtitle}>{model.card.minutes}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.s }}>
            <Button label={model.card.start} accessibilityLabel={model.card.start + ": " + model.card.heading} disabled={busy} onPress={props.state.start} />
          </View>
        </View>
      ) : null}
    </View>
  );
}
