// UI-10 (BT-5c/T-0136): "That's wrong" on a summary line, a State line or a timeline row of a brain page. It
// opens a box for his correction; Save sends the page by type and page name, the line as written in the page
// file, and his words to brain.page.correct. The server decides everything (the 1,000-character rule, whether
// the line is on the page, whether the corrections file can take it); the row shows its answer as one sentence
// from correction-labels.ts. "You corrected this" lasts while the page stays open (T-0136 Q4). TaskTypeThatsWrong
// (BT-5g/T-0210, TTY-4) is the same box on a line of a task type page, sending the page's slug to task-types.page.correct.
import { useRpc } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { brainPageCorrectRpc, styleLineCorrectRpc, taskTypePageCorrectRpc } from "../shared/corrections-rpc";
import { correctionShows, HIDDEN_SLOT_PROPS, HIDDEN_SLOT_STYLE } from "./brain-labels";
import { CORRECTION_LABELS, correctionResultLine, correctionUnreachableLine, styleCorrectionLine, taskTypeCorrectionLine } from "./correction-labels";
import { Button, useLook } from "./ui/components";
import { RADIUS, SPACE, TEXT } from "./ui/look";

type Box = { kind: "closed" } | { kind: "open"; text: string; saving: boolean; line: string | null } | { kind: "saved" };

// T-0149 (UI-22): `offered` false hides only the closed button; the component stays mounted, so an open box
// (and his typed words) and the saved sentence survive the pointer leaving the line.
export function ThatsWrong(props: { type: string; name: string; line: string; offered?: boolean }) {
  const correct = useRpc(brainPageCorrectRpc);
  const save = (correction: string) =>
    correct({ type: props.type, name: props.name, line: props.line, correction }).then((answer) => (answer.ok ? null : correctionResultLine(answer)));
  return <CorrectionBox save={save} offered={props.offered} />;
}

// TTY-4 (BT-5g/T-0210): "That's wrong" on a line of a task type page; the page goes by its slug only.
export function TaskTypeThatsWrong(props: { slug: string; line: string; offered?: boolean }) {
  const correct = useRpc(taskTypePageCorrectRpc);
  const save = (correction: string) =>
    correct({ slug: props.slug, line: props.line, correction }).then((answer) => (answer.ok ? null : taskTypeCorrectionLine(answer)));
  return <CorrectionBox save={save} offered={props.offered} />;
}

// STY-4, UI-10 (BT-5h/T-0245): "That's wrong" on a line of his style file (person null) or of one people file (its
// slug); the file goes by its person field only, never a path.
export function StyleThatsWrong(props: { person: string | null; line: string; offered?: boolean }) {
  const correct = useRpc(styleLineCorrectRpc);
  const save = (correction: string) => correct({ person: props.person, line: props.line, correction }).then((answer) => (answer.ok ? null : styleCorrectionLine(answer)));
  return <CorrectionBox save={save} offered={props.offered} />;
}

/** The button, the box and the saved sentence; `save` answers null when it saved, else the sentence to show. */
function CorrectionBox(props: { save: (correction: string) => Promise<string | null>; offered?: boolean }) {
  const look = useLook();
  const c = look.colors;
  const [box, setBox] = useState<Box>({ kind: "closed" });

  const muted = { color: c.foregroundMuted, fontSize: TEXT.s };

  const shows = correctionShows(box.kind, props.offered !== false);
  // T-0158: not offered, the button's slot keeps its size as an invisible, inert stand-in (a plain View, never
  // pressable or focusable, hidden from screen readers), so showing the button never moves the line.
  if (shows === "nothing") {
    return (
      <View {...HIDDEN_SLOT_PROPS} style={[look.styles.buttonQuiet, HIDDEN_SLOT_STYLE]}>
        <Text style={look.styles.buttonQuietText} selectable={false}>
          {CORRECTION_LABELS.thatsWrong}
        </Text>
      </View>
    );
  }
  if (box.kind === "saved") return <Text style={muted}>{CORRECTION_LABELS.corrected}</Text>;
  if (box.kind === "closed") {
    return <Button variant="quiet" label={CORRECTION_LABELS.thatsWrong} onPress={() => setBox({ kind: "open", text: "", saving: false, line: null })} />;
  }

  const text = box.text;
  function save() {
    setBox({ kind: "open", text, saving: true, line: null });
    props.save(text).then(
      (line) => setBox(line === null ? { kind: "saved" } : { kind: "open", text, saving: false, line }),
      (error) => setBox({ kind: "open", text, saving: false, line: correctionUnreachableLine(error) }),
    );
  }

  return (
    <View style={{ width: "100%", gap: SPACE.s, padding: SPACE.s, borderWidth: 1, borderRadius: RADIUS.m, borderColor: c.border, backgroundColor: c.surface1 }}>
      <TextInput
        accessibilityLabel={CORRECTION_LABELS.placeholder}
        placeholder={CORRECTION_LABELS.placeholder}
        placeholderTextColor={c.foregroundMuted}
        multiline
        style={{ padding: SPACE.s, minHeight: 64, borderWidth: 1, borderRadius: RADIUS.s, borderColor: c.border, color: c.foreground, fontSize: TEXT.body }}
        value={box.text}
        editable={!box.saving}
        onChangeText={(next) => setBox({ ...box, text: next })}
      />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.s, alignItems: "center" }}>
        <Button variant="primary" label={box.saving ? CORRECTION_LABELS.saving : CORRECTION_LABELS.save} disabled={box.saving} onPress={save} />
        <Button variant="quiet" label={CORRECTION_LABELS.cancel} disabled={box.saving} onPress={() => setBox({ kind: "closed" })} />
      </View>
      {box.line !== null ? <Text style={{ color: c.statusWarning, fontSize: TEXT.s }}>{box.line}</Text> : null}
    </View>
  );
}
