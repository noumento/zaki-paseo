// BT-5c/T-0132: an opened brain page's body, drawn the way the brain panel draws it (T-0090 note: a task's
// related page opens in place with the brain view's own reader and renderer). The body is a compiled brain page,
// escaped by pageView (noteMarkdown) before it reaches Markdown; a refusal is its plain sentence. Kept apart from
// tasks-view.tsx so that file imports no Markdown at all: task-file text there is only ever plain Text.
import { Markdown } from "@getpaseo/plugin/client/ui";
import { Text } from "react-native";
import type { BrainBodyView } from "./brain-labels";

export function BrainPageBody(props: { view: BrainBodyView; textStyle: object; mutedStyle: object }) {
  const { view, textStyle, mutedStyle } = props;
  if (view.kind === "message") return <Text style={textStyle}>{view.text}</Text>;
  return (
    <>
      {view.notice !== null ? <Text style={mutedStyle}>{view.notice}</Text> : null}
      <Markdown>{view.markdown}</Markdown>
    </>
  );
}
