// BT-4/T-0101 (PG-3, PG-4): the Zaki tab, a file panel for markdown files. On mount it asks pages.check
// whether the file is a page of an active project; it edits only such a page on the web platform, and
// shows every other file as a read-only preview with one line saying why. Saving is page-save.ts's state
// machine; the preview is pageMarkdown's output only. Editor state is keyed by the file's path, because
// Paseo reuses the tab for the next file opened from its file list (T-0096 F6).
// BT-5e/T-0181 (PG-8, PG-9): the editor is CodeMirror (page-editor.tsx) and fills the tab; the side preview
// and its narrow-window toggle are gone. A page whose lines end in mixed ways, or an editor that could not
// start, shows the read-only preview with one sentence (editorBlock).
// BT-5e/T-0183 (PG-10, PG-12): pressing a link in the editor opens a web address through openExternal (only a
// lower-case http or https one, openWebLink) or a page of this tab's project by PG-5's route (openPageLink), for
// which the tab is built with Paseo's workspace layout (createPageTab); the "[[" suggestions list pages.tree.
// BT-5e/T-0184 (PG-13, PG-3, PG-9, PG-2): beside the editor, the project's page list (page-list.ts: its own pages.tree,
// names as text, the open page marked), each page opening by PG-5's route (openTreePage), and New page, which creates
// an empty "Untitled" page at the top of the project's pages folder through pages.create and opens it. On a narrow
// window the list sits behind a Pages button, above the editor, which stays mounted. "Show markdown" switches live
// formatting off and on in the same editor (a reconfiguration; the text is untouched).
// BT-5e/T-0185 (PG-13): at the foot of the editor column, "Linked from": the pages of this project that link to this
// page, from pages.linked-from (linked-from.ts), asked once on opening and again when a save lands, one scan at a time;
// each name is text and a press opens the path the server answered by PG-5's route (openTreePage).
import type { PluginClientContext, PluginFile, PluginFilePanelProps, PluginTab } from "@getpaseo/plugin/client";
import { useRpc, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { pagesCheckRpc, pagesCreateRpc, pagesLinkedFromRpc, pagesTreeRpc } from "../shared/pages-rpc";
import { projectsOpenRpc } from "../shared/projects-rpc";
import { setupStatusRpc } from "../shared/setup";
import { unreachableLine } from "./failure-lines";
import { skippedLine } from "./project-labels";
import { createLinkedFromAsker, type LinkedFromAsker, type LinkedFromView } from "./linked-from";
import { PageCodeEditor } from "./page-editor";
import type { LinkTarget } from "./page-live-format";
import { createUntitledPage, listColumnStyle, listFrom, type ListState, pageListPlacement, pageListRows } from "./page-list";
import { type CheckedPath, editorBlock, openPageLink, openTreePage, openWebLink, type PageLinkDeps, pageMarkdown, resolvePanelPath, tabMode, treeEntries } from "./page-preview";
import { createPageCopy, createPageSaver, fileSaverDeps, localDate, type PageSaver, type SaverState } from "./page-save";
import { openExternal } from "./web";

type Layout = PluginClientContext["workspaceLayout"];

type Styles = ReturnType<typeof makeStyles>;

function makeStyles(theme: PluginFilePanelProps["theme"]) {
  return {
    screen: { flex: 1, backgroundColor: theme.colors.surface0 },
    pad: { padding: 12, gap: 8 },
    text: { color: theme.colors.foreground },
    textStrong: { color: theme.colors.foreground, fontWeight: "600" as const },
    muted: { color: theme.colors.foregroundMuted },
    caption: { color: theme.colors.foregroundMuted, fontSize: 11.5, fontWeight: "600" as const, letterSpacing: 0.5, paddingHorizontal: 10, paddingBottom: 6 },
    list: { gap: 1, paddingVertical: 6 },
    listRow: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 7 },
    listRowOpen: { backgroundColor: theme.colors.surface2 },
    quiet: { paddingVertical: 5, paddingHorizontal: 11, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface0 },
    row: { flexDirection: "row" as const, gap: 8, flexWrap: "wrap" as const },
    button: { paddingVertical: 8, paddingHorizontal: 12, alignSelf: "flex-start" as const, backgroundColor: theme.colors.accent },
    buttonText: { color: theme.colors.accentForeground },
    linkedFrom: { borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: 10, gap: 6 },
    banner: { padding: 12, gap: 8, borderWidth: 1, borderRadius: 8, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 },
  };
}

function Button(props: { label: string; onPress: () => void; disabled?: boolean; styles: Styles }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[props.styles.button, props.disabled ? { opacity: 0.5 } : null]}
    >
      <Text style={props.styles.buttonText}>{props.label}</Text>
    </Pressable>
  );
}

/** The Zaki tab, given Paseo's workspace layout so a page link can open its page in the project's workspace. */
export function createPageTab(workspaceLayout: Layout) {
  return function PageTab(props: PluginFilePanelProps) {
    return <PageTabBody {...props} workspaceLayout={workspaceLayout} />;
  };
}

function PageTabBody(props: PluginFilePanelProps & { workspaceLayout: Layout }) {
  const { file, layout, theme } = props;
  const styles = useMemo(() => makeStyles(theme), [theme]);
  const checkPage = useRpc(pagesCheckRpc);
  const [check, setCheck] = useState<CheckedPath | null>(null);
  const path = resolvePanelPath(file.path);

  useEffect(() => {
    let live = true;
    if (path === null) return;
    checkPage({ path }).then(
      (answer) => live && setCheck({ path, answer }),
      () => live && setCheck({ path, answer: "unreachable" }),
    );
    return () => {
      live = false;
    };
  }, [path, checkPage]);

  const mode = tabMode(check, path, layout.platform);
  return (
    <View style={styles.screen}>
      {mode.mode === "edit" ? (
        <PageEditor key={file.path} {...props} page={mode.page} styles={styles} />
      ) : (
        <ScrollView contentContainerStyle={styles.pad}>
          {mode.mode === "preview" ? <Text style={styles.muted}>{mode.line}</Text> : null}
          <PagePreview key={file.path} file={file} styles={styles} />
        </ScrollView>
      )}
    </View>
  );
}

/** Read-only: the file's text, through the sanitiser, re-read when it changes on disk. */
function PagePreview(props: { file: PluginFile; styles: Styles }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const read = () =>
      props.file.readText().then(
        (value) => live && setText(value),
        () => live && setText(null),
      );
    read();
    const stop = props.file.watch(() => void read());
    return () => {
      live = false;
      stop();
    };
  }, [props.file]);
  if (text === null) return <Text style={props.styles.muted}>Loading the page...</Text>;
  return <Markdown>{pageMarkdown(text)}</Markdown>;
}

function PageEditor(props: PluginFilePanelProps & { workspaceLayout: Layout; page: { slug: string; path: string }; styles: Styles }) {
  const { file, tab, workspaceId, page, styles } = props;
  const createPage = useRpc(pagesCreateRpc);
  const checkPage = useRpc(pagesCheckRpc);
  const listPages = useRpc(pagesTreeRpc);
  const getSetup = useRpc(setupStatusRpc);
  const openProject = useRpc(projectsOpenRpc);
  const linkedFrom = useRpc(pagesLinkedFromRpc);
  const [linked, setLinked] = useState<LinkedFromView>({ kind: "none" });
  const [linkedLine, setLinkedLine] = useState<string | null>(null);
  const [linkLine, setLinkLine] = useState<string | null>(null);
  const [showMarkdown, setShowMarkdown] = useState(false);
  const [list, setList] = useState<ListState | null>(null);
  const [listLine, setListLine] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [width, setWidth] = useState<number | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const [state, setState] = useState<SaverState>({ status: "loading", text: "", line: null, busy: false });
  const [unavailable, setUnavailable] = useState(false);
  const saver = useRef<PageSaver | null>(null);
  // The machine lives as long as the file's PATH and the page (Paseo may hand a new file object for the same
  // path; round-2 Should A): it reads the newest handle, tab and create call through refs.
  const fileRef = useRef<PluginFile>(file);
  fileRef.current = file;
  const tabRef = useRef<PluginTab>(tab);
  tabRef.current = tab;
  const createRef = useRef(createPage);
  createRef.current = createPage;

  useEffect(() => {
    const machine = createPageSaver({
      ...fileSaverDeps({
        readText: () => fileRef.current.readText(),
        writeText: (text) => fileRef.current.writeText(text),
      }),
      setModified: (modified) => tabRef.current.setModified(modified),
      createCopy: (text) => createPageCopy((input) => createRef.current(input), page, text, localDate(new Date())),
      onChange: setState,
    });
    saver.current = machine;
    machine.load();
    return () => {
      machine.dispose();
      saver.current = null;
    };
  }, [file.path, page.slug, page.path]);

  // The watch follows the handle object; its events go to the machine of this path.
  useEffect(
    () =>
      file.watch((event) => {
        if (event.type === "deleted") saver.current?.fileDeleted();
        else if (event.type === "changed") saver.current?.fileChanged();
      }),
    [file],
  );

  // PG-13: Linked from, asked once on opening this page and again when a save lands (saving, then idle). The asker
  // runs one scan at a time: a save during a scan asks once more after it ends.
  const linkedFromRef = useRef(linkedFrom);
  linkedFromRef.current = linkedFrom;
  const linkedAsker = useRef<LinkedFromAsker | null>(null);
  useEffect(() => {
    setLinked({ kind: "none" });
    setLinkedLine(null);
    const asker = createLinkedFromAsker(() => linkedFromRef.current({ slug: page.slug, path: page.path }), setLinked);
    linkedAsker.current = asker;
    asker.request();
    return () => {
      asker.dispose();
      linkedAsker.current = null;
    };
  }, [page.slug, page.path]);
  const wasSaving = useRef(false);
  useEffect(() => {
    if (wasSaving.current && state.status === "idle") linkedAsker.current?.request();
    wasSaving.current = state.status === "saving";
  }, [state.status]);

  // Leaving the tab saves at once (PG-4): Paseo's layout says when this tab stops being the focused one.
  const focused = useWorkspaceLayout(workspaceId, (layoutState) => layoutState.focusedTabId === tab.id);
  const wasFocused = useRef(focused);
  useEffect(() => {
    if (wasFocused.current && !focused) saver.current?.blur();
    if (!wasFocused.current && focused) readList.current();
    wasFocused.current = focused;
  }, [focused]);

  // PG-13: the project's own page list, read for the slug pages.check gave this tab: on mount, after New page, and
  // when the tab is focused again (ruling Q7).
  const readList = useRef(() => {});
  readList.current = () => {
    listPages({ slug: page.slug }).then(
      (answer) => live.current && setList(listFrom(answer)),
      (error) => live.current && setList({ kind: "line", line: unreachableLine(error) }),
    );
  };
  useEffect(() => readList.current(), [page.slug]);

  const editable = state.status === "idle" || state.status === "dirty" || state.status === "saving" || state.status === "conflict" || state.status === "deleted";
  const status =
    state.status === "loading"
      ? "Loading the page..."
      : state.status === "saving"
        ? "Saving..."
        : state.status === "dirty"
          ? "Not saved yet"
          : state.status === "idle"
            ? "Saved"
            : null;

  const block = editorBlock(state.status, state.text, unavailable);

  /** PG-5's route from inside the tab: the page check, the project, Paseo's file panel and the workspace. */
  function routeDeps(): PageLinkDeps {
    const navigation = props.navigation;
    return {
      tree: (input) => listPages(input),
      setupStatus: () => getSetup({}),
      checkPage: (input) => checkPage(input),
      openProject: (input) => openProject(input),
      workspaceLayout: props.workspaceLayout,
      openWorkspace: navigation === undefined ? null : (id) => navigation.openWorkspace({ workspaceId: id }),
    };
  }

  /** PG-10, PG-12: a pressed link; a sentence under the path when it opens nothing. */
  function openLink(target: LinkTarget) {
    setLinkLine(null);
    if (target.kind === "web") {
      void openWebLink(target.url, openExternal).then(setLinkLine);
      return;
    }
    const deps = routeDeps();
    openPageLink(deps, page.slug, target.name).then(
      (result) => setLinkLine(result.ok ? null : result.line),
      (error) => setLinkLine(unreachableLine(error)),
    );
  }

  /** PG-13: a page of the list, by its tree entry's own path; the open page does nothing (ruling Q7). */
  function openFromList(path: string) {
    setListOpen(false);
    if (path === page.path) return;
    setListLine(null);
    openTreePage(routeDeps(), page.slug, path).then(
      (result) => live.current && setListLine(result.ok ? null : result.line),
      (error) => live.current && setListLine(unreachableLine(error)),
    );
  }

  /** PG-13: a page of Linked from, by the path the server answered. */
  function openLinkedFrom(path: string) {
    setLinkedLine(null);
    openTreePage(routeDeps(), page.slug, path).then(
      (result) => live.current && setLinkedLine(result.ok ? null : result.line),
      (error) => live.current && setLinkedLine(unreachableLine(error)),
    );
  }

  /** PG-13, PG-2: an empty "Untitled" page at the top of this project's pages folder, then opened. */
  function newPage() {
    if (list === null || list.kind !== "rows" || creating) return;
    setCreating(true);
    setListLine(null);
    createUntitledPage(
      { create: (input) => createPage(input), open: (path) => openTreePage(routeDeps(), page.slug, path) },
      page.slug,
      list.entries,
    ).then(
      (result) => {
        if (!live.current) return;
        setCreating(false);
        setListOpen(false);
        setListLine(result.ok ? null : result.line);
        readList.current();
      },
      (error) => {
        if (!live.current) return;
        setCreating(false);
        setListLine(unreachableLine(error));
        readList.current();
      },
    );
  }

  const placement = pageListPlacement(width, props.layout.compact);
  // Show markdown is offered only over the editor, never over the read-only preview.
  const editorShown = block.kind === "editor";
  const pageList =
    placement === "beside" || listOpen ? (
      <ScrollView style={listColumnStyle(placement, props.theme.colors.border)} contentContainerStyle={styles.list} accessibilityLabel="Pages in this project">
        <Text style={styles.caption}>PAGES</Text>
        {list === null ? (
          <Text style={[styles.muted, styles.listRow]}>Loading the pages...</Text>
        ) : list.kind === "line" ? (
          <Text style={[styles.muted, styles.listRow]}>{list.line}</Text>
        ) : (
          pageListRows(list.entries, page.path).map((row) =>
            row.kind === "folder" ? (
              <View key={"folder:" + row.path} style={[styles.listRow, { marginLeft: row.depth * 16 }]}>
                <Text style={styles.muted} numberOfLines={1}>
                  {row.name}
                </Text>
              </View>
            ) : (
              <Pressable
                key={"page:" + row.path}
                accessibilityRole="button"
                accessibilityLabel={"Open page " + row.name}
                accessibilityState={{ selected: row.open }}
                onPress={() => openFromList(row.path)}
                style={[styles.listRow, { marginLeft: row.depth * 16 }, row.open ? styles.listRowOpen : null]}
              >
                <Text style={row.open ? styles.textStrong : styles.text} numberOfLines={1}>
                  {row.name}
                </Text>
              </Pressable>
            ),
          )
        )}
        {list !== null && list.kind === "rows" && list.skipped > 0 ? <Text style={[styles.muted, styles.listRow]}>{skippedLine(list.skipped)}</Text> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="New page"
          disabled={creating || list === null || list.kind !== "rows"}
          onPress={newPage}
          style={[styles.listRow, creating || list === null || list.kind !== "rows" ? { opacity: 0.5 } : null]}
        >
          <Text style={styles.muted}>+ New page</Text>
        </Pressable>
      </ScrollView>
    ) : null;

  return (
    <View style={[styles.pad, { flex: 1 }]} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <View style={[styles.row, { alignItems: "center" }]}>
        {placement === "behind-button" ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Pages" accessibilityState={{ expanded: listOpen }} onPress={() => setListOpen(!listOpen)} style={styles.quiet}>
            <Text style={styles.text}>Pages</Text>
          </Pressable>
        ) : null}
        <Text style={styles.text}>{page.path}</Text>
        {status !== null ? <Text style={styles.muted}>{status}</Text> : null}
        {editorShown ? (
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel="Show markdown"
            accessibilityState={{ checked: showMarkdown }}
            onPress={() => setShowMarkdown(!showMarkdown)}
            style={styles.quiet}
          >
            <Text style={styles.text}>{showMarkdown ? "Back to page" : "Show markdown"}</Text>
          </Pressable>
        ) : null}
      </View>
      {linkLine !== null ? <Text style={styles.muted}>{linkLine}</Text> : null}
      {listLine !== null ? <Text style={styles.muted}>{listLine}</Text> : null}
      {state.status === "conflict" ? (
        <View style={styles.banner}>
          <Text style={styles.text}>{state.line}</Text>
          <View style={styles.row}>
            <Button label="Use the other version" disabled={state.busy} onPress={() => saver.current?.useOther()} styles={styles} />
            <Button label="Keep both" disabled={state.busy} onPress={() => saver.current?.keepBoth()} styles={styles} />
          </View>
        </View>
      ) : state.status === "deleted" ? (
        <View style={styles.banner}>
          <Text style={styles.text}>{state.line}</Text>
          <Button label="Save as a new page" disabled={state.busy} onPress={() => saver.current?.saveAsNew()} styles={styles} />
        </View>
      ) : state.line !== null ? (
        <Text style={styles.muted}>{state.line}</Text>
      ) : null}
      <View style={{ flex: 1, flexDirection: placement === "beside" ? "row" : "column", gap: 12, minHeight: 0 }}>
        {pageList}
        <View style={{ flex: 1, minWidth: 0 }}>
          {block.kind === "editor" ? (
            <PageCodeEditor
              text={state.text}
              showMarkdown={showMarkdown}
              current={() => saver.current?.state().text ?? ""}
              readOnly={!editable || state.busy}
              label={"Edit " + page.path}
              pagePath={page.path}
              openLink={openLink}
              tree={() => listPages({ slug: page.slug }).then(treeEntries, () => null)}
              colors={{ foreground: props.theme.colors.foreground, muted: props.theme.colors.foregroundMuted, surface: props.theme.colors.surface0, raised: props.theme.colors.surface1, code: props.theme.colors.surface2, accent: props.theme.colors.accent, onAccent: props.theme.colors.accentForeground, border: props.theme.colors.border }}
              onChange={(text) => saver.current?.edit(text)}
              onBlur={() => saver.current?.blur()}
              onUnavailable={() => setUnavailable(true)}
            />
          ) : block.kind === "read-only" ? (
            <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.pad}>
              <Text style={styles.muted}>{block.line}</Text>
              <Markdown>{pageMarkdown(state.text)}</Markdown>
            </ScrollView>
          ) : null}
          {linked.kind === "none" ? null : (
            <View style={styles.linkedFrom} accessibilityLabel="Linked from">
              <Text style={styles.caption}>LINKED FROM</Text>
              {linked.kind === "line" ? (
                <Text style={styles.muted}>{linked.line}</Text>
              ) : (
                <>
                  <View style={styles.row}>
                    {linked.rows.map((row) => (
                      <Pressable key={"linked:" + row.path} accessibilityRole="button" accessibilityLabel={"Open page " + row.name} onPress={() => openLinkedFrom(row.path)} style={styles.quiet}>
                        <Text style={styles.text} numberOfLines={1}>
                          {row.name}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  {linked.cutLine !== null ? <Text style={styles.muted}>{linked.cutLine}</Text> : null}
                </>
              )}
              {linkedLine !== null ? <Text style={styles.muted}>{linkedLine}</Text> : null}
            </View>
          )}
        </View>
      </View>
    </View>
  );
}
