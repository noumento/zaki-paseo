/**
 * BT-5g/T-0213 (TTY-6): his addresses. useMe reads learning.me.read when its screen opens, every READ_POLL_MS and
 * after every answer. MeCard on Today shows the addresses Zaki found, each removable, one line to add, Confirm and
 * Not now; MeList on How Zaki keeps up shows his confirmed lines with Remove and Add, or the waiting lines to confirm.
 * me-labels.ts decides what shows and every word; a refused Confirm keeps his edit. One answer runs at a time.
 * React Native only; colours only from the look.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { meAddRpc, meConfirmRpc, meLaterRpc, type MeReadOutput, meReadRpc, meRemoveRpc, type MeWriteOutput } from "../shared/learning-rpc";
import { unreachableLine } from "./failure-lines";
import {
  confirmSend,
  type MeAction,
  type MeCardModel,
  type MeDraft,
  draftOf,
  draftStays,
  type MeListModel,
  meCardModel,
  meListModel,
  meNotice,
  ME_WORDS,
  withoutLine,
  withTyped,
} from "./me-labels";
import { latestRequestGate } from "./run-labels";
import { Button, SectionHeader, useLook } from "./ui/components";
import { RADIUS, SPACE, TEXT } from "./ui/look";

const unreachable = unreachableLine;

/** How often the screen reads his addresses while it is shown: a proposal arrives overnight. */
export const READ_POLL_MS = 60_000;

export interface MeState {
  card: MeCardModel;
  list: MeListModel;
  notice: string | null;
  busy: boolean;
  /** Runs one call; `onAnswered` hears whether the call was refused (so the card keeps his edit). */
  act: (action: MeAction, input: { addresses?: string[]; address?: string }, onAnswered?: (keepEdit: boolean) => void) => void;
  say: (notice: string | null) => void;
}

export function useMe(visible = true): MeState {
  const read = useRpc(meReadRpc);
  const confirm = useRpc(meConfirmRpc);
  const later = useRpc(meLaterRpc);
  const add = useRpc(meAddRpc);
  const remove = useRpc(meRemoveRpc);
  const rpc = useRef({ read, confirm, later, add, remove });
  rpc.current = { read, confirm, later, add, remove };

  const [state, setState] = useState<{ answer: MeReadOutput | null; error: string | null }>({ answer: null, error: null });
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set before the first await, so a second press in the same tick finds it.
  const acting = useRef(false);
  const alive = useRef(true);
  const gate = useRef(latestRequestGate());

  const refresh = useCallback(() => {
    const token = gate.current.next();
    const current = () => alive.current && gate.current.isLatest(token);
    rpc.current.read({}).then(
      (answer) => {
        if (current()) setState({ answer, error: null });
      },
      (error) => {
        if (current()) setState({ answer: null, error: unreachable(error) });
      },
    );
  }, []);

  useEffect(() => {
    alive.current = true;
    if (!visible) return () => {
      alive.current = false;
    };
    refresh();
    const timer = setInterval(refresh, READ_POLL_MS);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, [refresh, visible]);

  function act(action: MeAction, input: { addresses?: string[]; address?: string }, onAnswered?: (keepEdit: boolean) => void) {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setNotice(null);
    const call = (): Promise<MeWriteOutput> => {
      if (action === "confirm") return rpc.current.confirm({ addresses: input.addresses ?? [] });
      if (action === "later") return rpc.current.later({});
      if (action === "add") return rpc.current.add({ address: input.address ?? "" });
      return rpc.current.remove({ address: input.address ?? "" });
    };
    call()
      .then(
        (answer) => {
          if (!alive.current) return;
          setNotice(meNotice(action, answer));
          if (onAnswered !== undefined) onAnswered(draftStays(answer));
        },
        (error) => {
          if (!alive.current) return;
          setNotice(unreachable(error));
          if (onAnswered !== undefined) onAnswered(true);
        },
      )
      .finally(() => {
        acting.current = false;
        if (!alive.current) return;
        setBusy(false);
        refresh();
      });
  }

  return { card: meCardModel(state.answer), list: meListModel(state.answer, state.error), notice, busy, act, say: setNotice };
}

/** The editable lines, the add box, and Confirm (and Not now on Today). Holds his edit until a Confirm succeeds. */
function MeEditor(props: { state: MeState; addresses: string[]; withNotNow: boolean }) {
  const { colors } = useLook();
  const { state } = props;
  const key = props.addresses.join("\n");
  const [draft, setDraft] = useState<MeDraft>(() => draftOf(props.addresses));
  // A new proposal (a different list) starts a new edit; the same list read again keeps his edit.
  const shown = useRef(key);
  useEffect(() => {
    if (shown.current === key) return;
    shown.current = key;
    setDraft(draftOf(props.addresses));
  }, [key]);

  function addTyped() {
    const next = withTyped(draft);
    setDraft(next.draft);
    state.say(next.notice);
  }
  function confirmDraft() {
    const send = confirmSend(draft);
    if (send.kind === "refuse") {
      state.say(send.notice);
      return;
    }
    state.act("confirm", send.input);
  }

  return (
    <View style={{ gap: SPACE.s }}>
      {draft.lines.map((line, i) => (
        <View key={"line|" + i + "|" + line} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.s }}>
          <Text style={{ flex: 1, minWidth: 160, color: colors.foreground, fontSize: TEXT.body }}>{line}</Text>
          <Button variant="quiet" label={ME_WORDS.remove} accessibilityLabel={ME_WORDS.remove + ": " + line} disabled={state.busy} onPress={() => setDraft(withoutLine(draft, i))} />
        </View>
      ))}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.s }}>
        <TextInput
          accessibilityLabel={ME_WORDS.addLabel}
          placeholder={ME_WORDS.addLabel}
          placeholderTextColor={colors.foregroundMuted}
          style={{ flex: 1, minWidth: 200, paddingHorizontal: SPACE.s, paddingVertical: SPACE.xs + 2, borderWidth: 1, borderRadius: RADIUS.m, borderColor: colors.border, color: colors.foreground, fontSize: TEXT.body }}
          value={draft.typed}
          onChangeText={(typed) => setDraft({ ...draft, typed })}
        />
        <Button variant="quiet" label={ME_WORDS.add} accessibilityLabel={ME_WORDS.addLabel} disabled={state.busy} onPress={addTyped} />
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.s }}>
        <Button label={ME_WORDS.confirm} accessibilityLabel={ME_WORDS.confirm + ": " + ME_WORDS.heading} disabled={state.busy} onPress={confirmDraft} />
        {props.withNotNow ? <Button variant="quiet" label={ME_WORDS.notNow} accessibilityLabel={ME_WORDS.notNow + ": " + ME_WORDS.heading} disabled={state.busy} onPress={() => state.act("later", {})} /> : null}
      </View>
    </View>
  );
}

/** Today's card: shown only while me-labels says so, or while its last notice stands. */
export function MeCard(props: { state: MeState }) {
  const { styles, colors } = useLook();
  const { card, notice } = props.state;
  if (!card.show && notice === null) return null;
  return (
    <View style={{ gap: SPACE.s }}>
      {notice !== null ? <Text style={styles.rowTitle}>{notice}</Text> : null}
      {card.show ? (
        <View style={{ gap: SPACE.s, padding: SPACE.l, borderRadius: RADIUS.l, borderWidth: 1, borderColor: colors.border }}>
          <Text style={{ color: colors.foreground, fontSize: TEXT.body, fontWeight: "700" }}>{ME_WORDS.heading}</Text>
          <Text style={styles.rowSubtitle}>{ME_WORDS.why}</Text>
          <MeEditor state={props.state} addresses={card.addresses} withNotNow={true} />
        </View>
      ) : null}
    </View>
  );
}

/** The status page's list: his lines with Remove and one line to add, or the waiting lines to confirm. */
export function MeList(props: { visible?: boolean }) {
  const { styles, colors } = useLook();
  const state = useMe(props.visible !== false);
  const { list, notice, busy } = state;
  const [typed, setTyped] = useState("");
  return (
    <View style={{ gap: SPACE.s }}>
      <SectionHeader title={ME_WORDS.listHeading} />
      {notice !== null ? <Text style={styles.rowTitle}>{notice}</Text> : null}
      {list.mode === "line" ? <Text style={styles.rowSubtitle}>{list.line}</Text> : null}
      {list.mode === "waiting" ? (
        <>
          <Text style={styles.rowSubtitle}>{ME_WORDS.waiting}</Text>
          <MeEditor state={state} addresses={list.lines} withNotNow={false} />
        </>
      ) : null}
      {list.mode === "confirmed" || list.mode === "none" ? (
        <>
          <Text style={styles.rowSubtitle}>{list.mode === "none" ? ME_WORDS.none : ME_WORDS.listWhy}</Text>
          {list.mode === "confirmed"
            ? list.lines.map((line) => (
                <View key={"line|" + line} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.s }}>
                  <Text style={{ flex: 1, minWidth: 160, color: colors.foreground, fontSize: TEXT.body }}>{line}</Text>
                  <Button variant="quiet" label={ME_WORDS.remove} accessibilityLabel={ME_WORDS.remove + ": " + line} disabled={busy} onPress={() => state.act("remove", { address: line })} />
                </View>
              ))
            : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.s }}>
            <TextInput
              accessibilityLabel={ME_WORDS.addLabel}
              placeholder={ME_WORDS.addLabel}
              placeholderTextColor={colors.foregroundMuted}
              style={{ flex: 1, minWidth: 200, paddingHorizontal: SPACE.s, paddingVertical: SPACE.xs + 2, borderWidth: 1, borderRadius: RADIUS.m, borderColor: colors.border, color: colors.foreground, fontSize: TEXT.body }}
              value={typed}
              onChangeText={setTyped}
            />
            <Button
              variant="quiet"
              label={ME_WORDS.add}
              accessibilityLabel={ME_WORDS.addLabel}
              disabled={busy}
              onPress={() =>
                state.act("add", { address: typed.trim() }, (keepEdit) => {
                  if (!keepEdit) setTyped("");
                })
              }
            />
          </View>
        </>
      ) : null}
    </View>
  );
}
