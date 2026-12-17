// BT-5e/T-0181 (PG-8, PG-9): the page editor, a web-only module. On the web platform a React Native View's
// ref is a real page element (measured by T-0180); a CodeMirror editor is mounted into it once, after
// mountTarget confirms it is an element, and otherwise the tab is told the editor is unavailable and shows
// the read-only preview. This plugin typechecks without the DOM library, so the node is cast, never typed.
// Its configuration is editorExtensions (page-editor-core.ts, tested in Node). The saver can replace the
// text without an edit (load, "Use the other version", a change made elsewhere): the editor then takes the
// saver's LIVE text, read through a getter rather than this render's props. That replacement starts a fresh
// editor state, so the cursor goes to the top and undo history starts again.
// Loaded on every platform because page-tab.tsx imports it; it mounts only on web. CodeMirror's modules load
// with no navigator, document or window (measured in Node); loading in a phone's runtime is not measured.
import { Compartment } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useEffect, useRef } from "react";
import { Platform, View } from "react-native";
import type { PageTreeEntry } from "../shared/page-links";
import { type EditorColors, editorExtensions, formatEffect, mountTarget, pageState, readOnlyEffect, syncedState, themeFor } from "./page-editor-core";
import type { LinkTarget } from "./page-live-format";

type Props = {
  /** The saver's text at this render: only the signal to compare the editor with the saver. */
  text: string;
  /** The saver's text now. */
  current(): string;
  readOnly: boolean;
  /** Show markdown: live formatting off, editing still allowed (T-0184). */
  showMarkdown: boolean;
  label: string;
  /** The open page's path under pages/. */
  pagePath: string;
  colors: EditorColors;
  onChange(text: string): void;
  /** Opens a pressed link (T-0183). */
  openLink(target: LinkTarget): void;
  /** The project's pages for the "[[" suggestions (T-0183). */
  tree(): Promise<readonly PageTreeEntry[] | null>;
  onBlur(): void;
  onUnavailable(): void;
};

export function PageCodeEditor(props: Props) {
  const host = useRef<unknown>(null);
  const viewRef = useRef<EditorView | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const boxes = useRef({ readOnly: new Compartment(), theme: new Compartment(), format: new Compartment() });

  const extensions = () =>
    editorExtensions(
      {
        readOnly: latest.current.readOnly,
        showMarkdown: latest.current.showMarkdown,
        colors: latest.current.colors,
        label: latest.current.label,
        current: () => latest.current.current(),
        onChange: (text) => latest.current.onChange(text),
        onStale: () => void Promise.resolve().then(syncRef.current),
        onBlur: () => latest.current.onBlur(),
        pagePath: latest.current.pagePath,
        openLink: (target) => latest.current.openLink(target),
        tree: () => latest.current.tree(),
      },
      boxes.current,
    );
  /** The editor takes the saver's text when it differs; setState sends no change to the saver. */
  const sync = () => {
    const view = viewRef.current;
    if (view === null) return;
    const next = syncedState(view.state, latest.current.current(), extensions);
    if (next !== null) view.setState(next);
  };
  const syncRef = useRef(sync);
  syncRef.current = sync;

  // Mounted once: the page tab keys its editor on the file's path, so another page mounts a new one.
  useEffect(() => {
    const node = Platform.OS === "web" ? mountTarget(host.current) : null;
    if (node === null) {
      latest.current.onUnavailable();
      return;
    }
    // A text that turned mixed since this render mounts nothing: the tab's next render shows the preview.
    const state = pageState(latest.current.current(), extensions());
    if (state === null) return;
    const view = new EditorView({ parent: node as never, state });
    viewRef.current = view;
    return () => {
      viewRef.current = null;
      view.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => syncRef.current(), [props.text]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: readOnlyEffect(boxes.current, props.readOnly) });
  }, [props.readOnly]);

  // T-0184: Show markdown reconfigures the one editor; the text, the cursor and undo stay.
  useEffect(() => {
    viewRef.current?.dispatch({ effects: formatEffect(boxes.current, props.showMarkdown) });
  }, [props.showMarkdown]);

  const { foreground, muted, surface, raised, code, accent, onAccent, border } = props.colors;
  useEffect(() => {
    viewRef.current?.dispatch({ effects: boxes.current.theme.reconfigure(themeFor({ foreground, muted, surface, raised, code, accent, onAccent, border })) });
  }, [foreground, muted, surface, raised, code, accent, onAccent, border]);

  return <View ref={host as never} style={{ flex: 1, minHeight: 300 }} />;
}
