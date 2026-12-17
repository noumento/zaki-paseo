/**
 * BT-5h/T-0231 (LRN-4, LRN-5): the "Zaki learned how you do" skill cards on Today. useSkillCards lists the waiting
 * cards when Today opens, every LIST_POLL_MS and after every answer. SkillCards draws what skill-card-labels.ts
 * decided. The skill's files, its try, his own version and the chat titles are text from a file, each drawn as the
 * only child of a plain Text: never markup, never a link. Approve sends the id and digest the list gave; Not yet
 * opens a box for an optional line, which stays open with his words unless Not yet saved; Never for this kind of
 * work acts at once. One answer runs at a time; each answer's notice is a fixed sentence. React Native only; colours
 * only from the look.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { type SkillCardsListOutput, skillCardsListRpc, skillCardsNeverRpc, skillCardsNotYetRpc, skillsApproveRpc } from "../shared/skills-rpc";
import { unreachableLine } from "./failure-lines";
import { latestRequestGate } from "./run-labels";
import {
  approveInput,
  approveNotice,
  neverNotice,
  notYetNotice,
  notYetStaysOpen,
  SKILL_CARD_WORDS,
  type SkillCardModel,
  type SkillCardsModel,
  skillCards,
} from "./skill-card-labels";
import { LIST_POLL_MS } from "./task-type-cards";
import { Button, useLook } from "./ui/components";
import { RADIUS, SPACE, TEXT } from "./ui/look";

const unreachable = unreachableLine;

export interface SkillCardsState {
  model: SkillCardsModel;
  notice: string | null;
  busy: boolean;
  approve: (card: SkillCardModel) => void;
  /** `onAnswered` hears whether the Not yet box stays open: it closes only when Not yet saved. */
  notYet: (id: string, words: string, onAnswered: (staysOpen: boolean) => void) => void;
  never: (id: string) => void;
  /** Clears the notice (Cancel). */
  say: (notice: string | null) => void;
}

export function useSkillCards(): SkillCardsState {
  const list = useRpc(skillCardsListRpc);
  const approve = useRpc(skillsApproveRpc);
  const notYet = useRpc(skillCardsNotYetRpc);
  const never = useRpc(skillCardsNeverRpc);
  // The callers are held in a ref so the effect below runs once per mount.
  const rpc = useRef({ list, approve, notYet, never });
  rpc.current = { list, approve, notYet, never };

  const [cards, setCards] = useState<{ answer: SkillCardsListOutput | null; error: string | null }>({ answer: null, error: null });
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

  /** Runs one act at a time, shows its sentence, then lists the cards again whatever it answered. */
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
    model: skillCards(cards.answer, cards.error),
    notice,
    busy,
    approve: (card) => act(async () => approveNotice(await rpc.current.approve(approveInput(card)))),
    notYet: (id, words, onAnswered) =>
      act(async () => {
        const answer = await rpc.current.notYet({ id, words });
        if (alive.current) onAnswered(notYetStaysOpen(answer));
        return notYetNotice(answer, words.trim() !== "");
      }),
    never: (id) => act(async () => neverNotice(await rpc.current.never({ id }))),
    say: (line) => setNotice(line),
  };
}

export function SkillCards(props: { state: SkillCardsState }) {
  const look = useLook();
  const colors = look.colors;
  const { model, notice, busy } = props.state;
  /** The card whose Not yet box is open and the words typed so far; null while no box is open. */
  const [noting, setNoting] = useState<{ id: string; text: string } | null>(null);
  if (model.lines.length === 0 && model.cards.length === 0 && notice === null) return null;

  function sendNotYet(id: string, text: string) {
    props.state.notYet(id, text, (staysOpen) => {
      if (!staysOpen) setNoting(null);
    });
  }

  const styles = {
    ...look.styles,
    plain: { color: colors.foreground, fontSize: TEXT.body, flexShrink: 1 },
    heading: { color: colors.foreground, fontSize: TEXT.body, fontWeight: "700" as const },
  };

  return (
    <View style={{ gap: SPACE.s }}>
      {notice !== null ? <Text style={styles.rowTitle}>{notice}</Text> : null}
      {model.lines.map((line, i) => (
        <Text key={"line|" + i} style={styles.rowSubtitle}>{line}</Text>
      ))}
      {model.cards.map((card) => {
        const box = noting !== null && noting.id === card.id ? noting : null;
        return (
          <View key={card.id} style={{ gap: SPACE.s, padding: SPACE.l, borderRadius: RADIUS.l, borderWidth: 1, borderColor: colors.border }}>
            <Text style={styles.heading}>{card.heading}</Text>
            {card.version !== null ? <Text style={styles.rowMeta}>{card.version}</Text> : null}
            {card.files.map((file, i) => (
              <View key={"file|" + i} style={{ gap: 2 }}>
                <Text style={styles.rowMeta}>{file.heading}</Text>
                <Text style={styles.plain}>{file.text}</Text>
              </View>
            ))}
            <View style={{ gap: 2 }}>
              <Text style={styles.rowMeta}>{SKILL_CARD_WORDS.learnedFrom}</Text>
              {card.chats.map((title, i) => (
                <Text key={"chat|" + i} style={styles.rowSubtitle}>{title}</Text>
              ))}
              {card.chatLines.map((chatLine, i) => (
                <Text key={"chat-line|" + i} style={styles.rowMeta}>{chatLine}</Text>
              ))}
            </View>
            {card.tryView.kind === "shown" ? (
              <View style={{ gap: 2 }}>
                <Text style={styles.rowMeta}>{card.tryView.on}</Text>
                <Text style={styles.rowMeta}>{SKILL_CARD_WORDS.wrote}</Text>
                <Text style={styles.plain}>{card.tryView.output}</Text>
                <Text style={styles.rowMeta}>{SKILL_CARD_WORDS.sent}</Text>
                <Text style={styles.plain}>{card.tryView.his}</Text>
              </View>
            ) : (
              <Text style={styles.rowSubtitle}>{card.tryView.line}</Text>
            )}
            {box !== null ? (
              <View style={{ gap: SPACE.s }}>
                <Text style={styles.rowMeta}>{SKILL_CARD_WORDS.noteLabel}</Text>
                <TextInput
                  accessibilityLabel={SKILL_CARD_WORDS.noteLabel}
                  multiline
                  style={{ paddingHorizontal: SPACE.s, paddingVertical: SPACE.xs + 2, borderWidth: 1, borderRadius: RADIUS.m, borderColor: colors.border, color: colors.foreground, fontSize: TEXT.body }}
                  value={box.text}
                  onChangeText={(text) => setNoting({ id: card.id, text })}
                />
              </View>
            ) : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.s }}>
              {box !== null ? (
                <>
                  <Button label={SKILL_CARD_WORDS.notYet} accessibilityLabel={SKILL_CARD_WORDS.notYet + ": " + card.heading} disabled={busy} onPress={() => sendNotYet(card.id, box.text)} />
                  <Button
                    variant="quiet"
                    label={SKILL_CARD_WORDS.cancel}
                    accessibilityLabel={SKILL_CARD_WORDS.cancel + ": " + card.heading}
                    disabled={busy}
                    onPress={() => {
                      setNoting(null);
                      props.state.say(null);
                    }}
                  />
                </>
              ) : (
                <>
                  <Button label={SKILL_CARD_WORDS.approve} accessibilityLabel={SKILL_CARD_WORDS.approve + ": " + card.heading} disabled={busy} onPress={() => props.state.approve(card)} />
                  <Button label={SKILL_CARD_WORDS.notYet} accessibilityLabel={SKILL_CARD_WORDS.notYet + ": " + card.heading} disabled={busy} onPress={() => setNoting({ id: card.id, text: "" })} />
                  <Button variant="quiet" label={SKILL_CARD_WORDS.never} accessibilityLabel={SKILL_CARD_WORDS.never + ": " + card.heading} disabled={busy} onPress={() => props.state.never(card.id)} />
                </>
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
}
