// The Projects tab on the Zaki screen (BT-4/T-0100: PRJ-9, PG-5, US-PRJ-1 and US-PG-1 (PRD); rebuilt by
// BT-5c/T-0137: UI-11, PRJ-7). Left: his projects with their open-task counts, archived ones behind a link,
// "+ New project", then Zaki's project suggestions. Middle: the selected project's page tree, or, once a page is
// pressed, that page's read-only preview at reading width in the tree's place (T-0164), with "‹ Pages" to go back
// and "Edit beside chats" for an active project. Right: the project's open tasks
// and its chats in Paseo, with "New chat in this project". Rename, archive, unarchive, move and delete sit
// behind a "⋯" menu and make the same calls as before. Kept thin: every sentence, button list, tree and name
// check comes from project-labels.ts, project-filter.ts and page-preview.ts. Every refusal is shown as the
// server sent it, delete asks inside the view, and an archived project's pages can only be read.
// Which project and page are open lives in the Zaki screen, so other parts of it can open a page here.
// Keyed on the folder in use by its parent, so a folder change remounts it and drops every answer.
import type { AgentRef, PluginScreenProps } from "@getpaseo/plugin/client";
import { useAgent, useAgents, useRpc } from "@getpaseo/plugin/client";
import { Icon, Markdown, TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  pagesCreateRpc,
  pagesDeleteRpc,
  pagesMkdirRpc,
  pagesMoveRpc,
  pagesReadRpc,
  pagesRenameRpc,
  pagesTreeRpc,
  type PagesTreeOutput,
} from "../shared/pages-rpc";
import type { ProjectFile } from "../shared/projects";
import {
  projectsArchiveRpc,
  projectsCreateRpc,
  projectsListRpc,
  type ProjectsListOutput,
  projectsOpenRpc,
  projectsRenameRpc,
  projectsUnarchiveRpc,
  proposalsAcceptRpc,
  proposalsDismissRpc,
  proposalsListRpc,
  type ProposalsListOutput,
} from "../shared/projects-rpc";
import { tasksListRpc, type TasksListOutput } from "../shared/tasks-rpc";
import type { TodayReadOutput } from "../shared/today-rpc";
import { LINK_FAILED_LINE, unreachableLine } from "./failure-lines";
import { pagePreviewView, type PreviewView } from "./page-preview";
import { acceptNotice, dismissNotice } from "./project-filter";
import {
  allFolderPaths,
  archivedLink,
  arrivalProject,
  buildPageTree,
  editedLine,
  FOLDER_ACTION_LABELS,
  folderActions,
  folderNameFromInput,
  headerNewPage,
  isProjectChat,
  moveTargets,
  offersNewChat,
  openPageActions,
  openProjectRoute,
  PAGE_ACTION_LABELS,
  pageAnswerLine,
  pageMenuActions,
  type PageNode,
  pageNameFromInput,
  pageShownName,
  pageShownPath,
  PROJECT_ACTION_LABELS,
  projectAnswerLine,
  projectMenuActions,
  projectOpenTasks,
  PROJECTS_LABELS,
  projectsMiddle,
  projectsSection,
  type ProjectsSelection,
  projectsSelectionAfter,
  projectSummaryLine,
  projectTaskCount,
  railStateWord,
  renameStartText,
  skippedLine,
  TOP_FOLDER_LABEL,
} from "./project-labels";
import { SuggestionCards } from "./proposals-strip";
import { latestRequestGate } from "./run-labels";
import type { RunViewStyles } from "./run-view";
import type { SourceTarget } from "./source-target";
import { listLines } from "./task-labels";
import { rowState, taskStates } from "./tasks-list";
import { Button, Column, Columns, EmptyState, Heading, ReadingColumn, Row, SectionHeader, SkeletonRows, StateDot, useLook } from "./ui/components";
import { SPACE, sectionLabelText } from "./ui/look";
import { plural } from "./ui/plural";
import { openExternal } from "./web";

export interface ProjectsViewStyles extends RunViewStyles {
  card: object;
  input: object;
}

export type { ProjectsSelection };

type Navigation = PluginScreenProps["navigation"];

/** A name or title being typed: what it is for, where, and the text so far. */
type Form =
  | { kind: "create-project"; text: string }
  | { kind: "rename-project"; slug: string; text: string }
  | { kind: "new-page" | "new-folder"; slug: string; folder: string; text: string }
  | { kind: "rename-entry"; slug: string; path: string; entry: "page" | "folder"; text: string };

/** Which "⋯" menu is open: the project's, or a folder's or page's by its path ("" is the top of the pages). */
type Menu = { kind: "project"; slug: string } | { kind: "folder" | "page"; path: string };

const unreachable = unreachableLine;
const row = { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: SPACE.s, alignItems: "center" as const };
const lastName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const sameMenu = (a: Menu | null, b: Menu) =>
  a !== null && a.kind === b.kind && (a.kind === "project" ? a.slug === (b as { slug: string }).slug : a.path === (b as { path: string }).path);

/** One chat of the project: its title from Paseo, pressed to open it there. */
function ChatRow(props: { agent: AgentRef; onOpen: (agentId: string) => void }) {
  const title = useAgent(props.agent, (agent) => agent.title);
  const name = title === null || title === "" ? "Untitled chat" : title;
  return <Row title={name} accessibilityLabel={"Open the chat " + name} onPress={() => props.onOpen(props.agent.id)} />;
}

/** UI-11: the project's chats, as the view read them from Paseo; the summary line counts this same list. */
function ChatList(props: { agents: readonly AgentRef[]; onOpen: (agentId: string) => void; styles: ProjectsViewStyles }) {
  const { agents } = props;
  if (agents.length === 0) return <Text style={props.styles.muted}>{PROJECTS_LABELS.noChats}</Text>;
  return (
    <>
      {agents.map((agent) => (
        <ChatRow key={agent.key} agent={agent} onOpen={props.onOpen} />
      ))}
    </>
  );
}

export function ProjectsView(props: {
  styles: ProjectsViewStyles;
  navigation: Navigation;
  selection: ProjectsSelection;
  onSelectProject: (slug: string | null) => void;
  /** Opens a page's preview; the Zaki screen checks the slug and path first. */
  onOpenPage: (slug: string, path: string, options?: { inTab?: boolean }) => void;
  onClosePage: () => void;
  /** T-0172: the screen's today.read answer, so the rail's words are the Tasks tab's; null before it answers or when it cannot. */
  today: TodayReadOutput | null;
}) {
  const { styles, navigation, selection, onSelectProject, onOpenPage, onClosePage } = props;
  const look = useLook();
  const listProjects = useRpc(projectsListRpc);
  const createProject = useRpc(projectsCreateRpc);
  const renameProject = useRpc(projectsRenameRpc);
  const archiveProject = useRpc(projectsArchiveRpc);
  const unarchiveProject = useRpc(projectsUnarchiveRpc);
  const openProject = useRpc(projectsOpenRpc);
  const readTree = useRpc(pagesTreeRpc);
  const readPage = useRpc(pagesReadRpc);
  const createPage = useRpc(pagesCreateRpc);
  const renameEntry = useRpc(pagesRenameRpc);
  const moveEntry = useRpc(pagesMoveRpc);
  const makeFolder = useRpc(pagesMkdirRpc);
  const deletePage = useRpc(pagesDeleteRpc);
  const listTasks = useRpc(tasksListRpc);
  const listProposals = useRpc(proposalsListRpc);
  const acceptProposal = useRpc(proposalsAcceptRpc);
  const dismissProposal = useRpc(proposalsDismissRpc);
  const calls = {
    listProjects,
    createProject,
    renameProject,
    archiveProject,
    unarchiveProject,
    openProject,
    readTree,
    readPage,
    createPage,
    renameEntry,
    moveEntry,
    makeFolder,
    deletePage,
    listTasks,
    listProposals,
    acceptProposal,
    dismissProposal,
    navigation,
  };
  // The RPC callers are held in a ref so the effects below run on the selection alone.
  const rpc = useRef(calls);
  rpc.current = calls;
  // The selection as of the latest render, so a change that finishes later re-reads the tree now open.
  const selected = useRef(selection);
  selected.current = selection;

  const [list, setList] = useState<ProjectsListOutput | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [tree, setTree] = useState<{ slug: string; answer: PagesTreeOutput } | null>(null);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ slug: string; path: string; view: PreviewView } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [moving, setMoving] = useState<{ path: string; kind: "page" | "folder" } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [tasks, setTasks] = useState<TasksListOutput | null>(null);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [proposals, setProposals] = useState<ProposalsListOutput | null>(null);

  // Nothing lands after the view unmounts, and only the newest answer of each kind lands.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const listGate = useRef(latestRequestGate());
  const treeGate = useRef(latestRequestGate());
  const readGate = useRef(latestRequestGate());
  const tasksGate = useRef(latestRequestGate());
  const proposalsGate = useRef(latestRequestGate());

  /** Lists the projects, their tasks and the suggestions again; only the newest answer of each lands. */
  const refreshProjects = useCallback(() => {
    const token = listGate.current.next();
    const current = () => alive.current && listGate.current.isLatest(token);
    setListError(null);
    rpc.current.listProjects({}).then(
      (answer) => {
        if (current()) setList(answer);
      },
      (error) => {
        if (current()) setListError(unreachable(error));
      },
    );
    const tasksToken = tasksGate.current.next();
    const tasksCurrent = () => alive.current && tasksGate.current.isLatest(tasksToken);
    setTasksError(null);
    rpc.current.listTasks({}).then(
      (answer) => {
        if (tasksCurrent()) setTasks(answer);
      },
      (error) => {
        if (tasksCurrent()) {
          setTasks(null);
          setTasksError(unreachable(error));
        }
      },
    );
    // Suggestions that cannot be reached read as none listed: the cards hide, as the board's strip does.
    const proposalsToken = proposalsGate.current.next();
    const proposalsCurrent = () => alive.current && proposalsGate.current.isLatest(proposalsToken);
    rpc.current.listProposals({}).then(
      (answer) => {
        if (proposalsCurrent()) setProposals(answer);
      },
      () => {
        if (proposalsCurrent()) setProposals(null);
      },
    );
  }, []);

  useEffect(refreshProjects, [refreshProjects]);

  const refreshTree = useCallback((slug: string | null) => {
    const token = treeGate.current.next();
    const current = () => alive.current && treeGate.current.isLatest(token);
    setTree(null);
    setTreeError(null);
    if (slug === null) return;
    rpc.current.readTree({ slug }).then(
      (answer) => {
        if (current()) setTree({ slug, answer });
      },
      (error) => {
        if (current()) setTreeError(unreachable(error));
      },
    );
  }, []);

  useEffect(() => refreshTree(selection.slug), [selection.slug, refreshTree]);

  // The page asked for is previewed here, read-only, whether or not the Zaki tab opened on it (T-0101).
  useEffect(() => {
    const token = readGate.current.next();
    const current = () => alive.current && readGate.current.isLatest(token);
    setPreview(null);
    const { slug, path } = selection;
    if (slug === null || path === null) return;
    rpc.current.readPage({ slug, path }).then(
      (answer) => {
        if (current()) setPreview({ slug, path, view: pagePreviewView(answer) });
      },
      (error) => {
        if (current()) setPreview({ slug, path, view: { kind: "message", text: unreachable(error) } });
      },
    );
  }, [selection.slug, selection.path]);

  /** Closes every open form, move, delete question and menu before another one opens. */
  function closeAll() {
    setForm(null);
    setMoving(null);
    setConfirmDelete(null);
    setMenu(null);
  }

  /** Runs one change: the busy flag, the answer's line, then the lists read again. */
  function run<T>(call: Promise<T>, line: (answer: T) => string | null, after?: (answer: T) => void) {
    setBusy(true);
    setNotice(null);
    call
      .then(
        (answer) => {
          if (!alive.current) return;
          setNotice(line(answer));
          if (after) after(answer);
        },
        (error) => {
          if (alive.current) setNotice(unreachable(error));
        },
      )
      .finally(() => {
        if (!alive.current) return;
        setBusy(false);
        refreshProjects();
        refreshTree(selected.current.slug);
      });
  }

  function pressProjectAction(project: ProjectFile, action: "rename" | "archive" | "unarchive") {
    closeAll();
    if (action === "rename") setForm({ kind: "rename-project", slug: project.slug, text: project.title });
    else if (action === "archive") run(rpc.current.archiveProject({ slug: project.slug }), projectAnswerLine);
    else run(rpc.current.unarchiveProject({ slug: project.slug }), projectAnswerLine);
  }

  /** UI-11, PRJ-9: "New chat in this project" opens the project's workspace, made first when needed, as Open did. */
  function openWorkspace(project: ProjectFile) {
    closeAll();
    run(rpc.current.openProject({ slug: project.slug }), (answer) => {
      if (!answer.ok) return projectAnswerLine(answer);
      const nav = rpc.current.navigation;
      const route = openProjectRoute(nav !== undefined, project);
      if (route.kind === "sentence") return route.text;
      if (nav) nav.openWorkspace({ workspaceId: answer.workspaceId });
      return null;
    });
  }

  function openChat(agentId: string) {
    const nav = rpc.current.navigation;
    if (nav) nav.openAgent({ agentId });
  }

  /** PRJ-7: Create sends the edited title, already trimmed by acceptTitle; Not now dismisses. */
  function createSuggested(id: string, title: string) {
    closeAll();
    run(rpc.current.acceptProposal({ id, title }), acceptNotice);
  }

  function dismissSuggested(id: string) {
    closeAll();
    run(rpc.current.dismissProposal({ id }), dismissNotice);
  }

  /** A suggestion's source: a page link through the page route, a web address through openExternal, anything else never. */
  function openSource(target: SourceTarget) {
    if (target.kind === "page") onOpenPage(target.slug, target.path);
    else if (target.kind === "web") {
      openExternal(target.url).catch(() => {
        if (alive.current) setNotice(LINK_FAILED_LINE);
      });
    }
  }

  function submitForm() {
    if (form === null) return;
    const done = () => setForm(null);
    switch (form.kind) {
      case "create-project":
        run(rpc.current.createProject({ title: form.text }), projectAnswerLine, (answer) => {
          if (answer.ok) {
            done();
            onSelectProject(answer.project.slug);
          }
        });
        return;
      case "rename-project":
        run(rpc.current.renameProject({ slug: form.slug, title: form.text }), projectAnswerLine, (answer) => {
          if (answer.ok) done();
        });
        return;
      case "new-page": {
        const name = pageNameFromInput(form.text);
        if (!name.ok) return setNotice(name.line);
        const slug = form.slug;
        run(rpc.current.createPage({ slug, folder: form.folder, name: name.name }), (a) => (a.ok ? null : pageAnswerLine(a)), (answer) => {
          if (answer.ok) {
            done();
            onOpenPage(slug, answer.path);
          }
        });
        return;
      }
      case "new-folder": {
        const name = folderNameFromInput(form.text);
        if (!name.ok) return setNotice(name.line);
        run(rpc.current.makeFolder({ slug: form.slug, folder: form.folder, name: name.name }), (a) => (a.ok ? null : pageAnswerLine(a)), (answer) => {
          if (answer.ok) done();
        });
        return;
      }
      case "rename-entry": {
        const name = form.entry === "page" ? pageNameFromInput(form.text) : folderNameFromInput(form.text);
        if (!name.ok) return setNotice(name.line);
        const { slug, path } = form;
        run(rpc.current.renameEntry({ slug, path, name: name.name }), (a) => (a.ok ? null : pageAnswerLine(a)), (answer) => {
          if (!answer.ok) return;
          done();
          followChange(slug, path, answer.path);
        });
        return;
      }
    }
  }

  function moveTo(slug: string, path: string, folder: string) {
    setMoving(null);
    run(rpc.current.moveEntry({ slug, path, folder }), (a) => (a.ok ? null : pageAnswerLine(a)), (answer) => {
      if (!answer.ok) return;
      followChange(slug, path, answer.path);
    });
  }

  /** After a rename or move lands: the open page follows, or closes when a folder holding it moved. Read from the live selection, not the one at the press. */
  function followChange(slug: string, path: string, newPath: string) {
    const now = selected.current;
    if (now.slug !== slug || now.path === null) return;
    if (now.path === path) onOpenPage(slug, newPath);
    else if (now.path.startsWith(path + "/")) onClosePage();
  }

  function deleteNow(slug: string, path: string) {
    setConfirmDelete(null);
    run(
      rpc.current.deletePage({ slug, path }),
      (a) => (a.ok ? "Moved to the project's deleted pages as " + pageShownName(a.deletedAs) + "." : pageAnswerLine(a)),
      (answer) => {
        const now = selected.current;
        if (answer.ok && projectsSelectionAfter(now, { kind: "deleted", slug, path }).path !== now.path) onClosePage();
      },
    );
  }

  function formBlock(label: string) {
    if (form === null) return null;
    return (
      <View style={{ gap: SPACE.s }}>
        <TextInput accessibilityLabel={label} style={styles.input} value={form.text} onChangeText={(text) => setForm({ ...form, text })} />
        <View style={row}>
          <Button label="Save" accessibilityLabel={"Save: " + label} disabled={busy} onPress={submitForm} />
          <Button variant="quiet" label="Cancel" accessibilityLabel={"Cancel: " + label} onPress={() => setForm(null)} />
        </View>
      </View>
    );
  }

  function formHere(match: (f: Form) => boolean, label: string) {
    return form !== null && match(form) ? formBlock(label) : null;
  }

  /** The "⋯" button that opens or closes one menu. */
  function moreButton(target: Menu, what: string) {
    const open = sameMenu(menu, target);
    return (
      <Button
        variant="quiet"
        label={PROJECTS_LABELS.more}
        accessibilityLabel={(open ? "Close the menu of " : "Open the menu of ") + what}
        disabled={busy}
        onPress={() => {
          const wasOpen = open;
          closeAll();
          if (!wasOpen) setMenu(target);
        }}
      />
    );
  }

  function treeNodes(p: { nodes: PageNode[]; project: ProjectFile; folders: string[]; depth: number }) {
    const { project } = p;
    const slug = project.slug;
    return (
      <>
        {p.nodes.map((node) => {
          const indent = { marginLeft: p.depth * SPACE.l, gap: SPACE.xs };
          if (node.kind === "folder") {
            return (
              <View key={node.path} style={indent}>
                <View style={[row, { paddingHorizontal: SPACE.m }]}>
                  <Icon name="folder" size={14} color={look.colors.foregroundMuted} />
                  <Text style={styles.text}>{node.name}</Text>
                  {folderActions(node.path, project.status).length > 0 ? moreButton({ kind: "folder", path: node.path }, "folder " + node.path) : null}
                </View>
                {folderMenu({ slug, project, folder: node.path, folders: p.folders })}
                {treeNodes({ nodes: node.children, project, folders: p.folders, depth: p.depth + 1 })}
              </View>
            );
          }
          const actions = pageMenuActions(project.status);
          const shownPath = pageShownPath(node.path);
          return (
            <View key={node.path} style={indent}>
              <Row
                title={pageShownName(node.name)}
                leading={<Icon name="file-text" size={14} color={look.colors.foregroundMuted} />}
                selected={selection.slug === slug && selection.path === node.path}
                accessibilityLabel={"Read page " + shownPath}
                onPress={() => {
                  closeAll();
                  onOpenPage(slug, node.path);
                }}
                trailing={actions.length > 0 ? moreButton({ kind: "page", path: node.path }, "page " + shownPath) : undefined}
              />
              {pageMenuBlock({ slug, project, path: node.path, folders: p.folders })}
            </View>
          );
        })}
      </>
    );
  }

  /** A page's ⋯ menu while open, and its rename form, move choices and delete question; the tree row and the open page share it. */
  function pageMenuBlock(p: { slug: string; project: ProjectFile; path: string; folders: string[] }) {
    const { slug, path } = p;
    const actions = pageMenuActions(p.project.status);
    const name = lastName(path);
    const shownPath = pageShownPath(path);
    return (
      <>
        {sameMenu(menu, { kind: "page", path }) ? (
          <View style={row}>
            {actions.map((action) => (
              <Button
                key={action}
                label={PAGE_ACTION_LABELS[action]}
                accessibilityLabel={PAGE_ACTION_LABELS[action] + " page " + shownPath}
                disabled={busy}
                onPress={() => {
                  closeAll();
                  if (action === "rename") setForm({ kind: "rename-entry", slug, path, entry: "page", text: renameStartText(name) });
                  else if (action === "move") setMoving({ path, kind: "page" });
                  else setConfirmDelete(path);
                }}
              />
            ))}
          </View>
        ) : null}
        {formHere((f) => f.kind === "rename-entry" && f.path === path, "New name for " + shownPath)}
        {moving !== null && moving.path === path ? moveChoices(slug, p.folders) : null}
        {confirmDelete === path ? (
          <View style={{ gap: SPACE.xs }}>
            <Text style={styles.text}>{"Delete " + pageShownName(name) + "? It moves to the project's deleted pages."}</Text>
            <View style={row}>
              <Button label="Delete" accessibilityLabel={"Confirm delete page " + shownPath} disabled={busy} onPress={() => deleteNow(slug, path)} />
              <Button variant="quiet" label="Keep" accessibilityLabel={"Keep page " + shownPath} onPress={() => setConfirmDelete(null)} />
            </View>
          </View>
        ) : null}
      </>
    );
  }

  /** A folder's menu while open ("" is the top of the pages), and its forms and move choices. */
  function folderMenu(p: { slug: string; project: ProjectFile; folder: string; folders: string[] }) {
    const { slug, folder } = p;
    const actions = folderActions(folder, p.project.status);
    const where = folder === "" ? "the top of the pages" : "folder " + folder;
    return (
      <>
        {actions.length > 0 && sameMenu(menu, { kind: "folder", path: folder }) ? (
          <View style={row}>
            {actions.map((action) => (
              <Button
                key={action}
                label={FOLDER_ACTION_LABELS[action]}
                accessibilityLabel={FOLDER_ACTION_LABELS[action] + " in " + where}
                disabled={busy}
                onPress={() => {
                  closeAll();
                  if (action === "new-page") setForm({ kind: "new-page", slug, folder, text: "" });
                  else if (action === "new-folder") setForm({ kind: "new-folder", slug, folder, text: "" });
                  else if (action === "rename") setForm({ kind: "rename-entry", slug, path: folder, entry: "folder", text: lastName(folder) });
                  else setMoving({ path: folder, kind: "folder" });
                }}
              />
            ))}
          </View>
        ) : null}
        {formHere((f) => f.kind === "new-page" && f.folder === folder, "New page name in " + where)}
        {formHere((f) => f.kind === "new-folder" && f.folder === folder, "New folder name in " + where)}
        {folder !== "" ? formHere((f) => f.kind === "rename-entry" && f.path === folder, "New name for folder " + folder) : null}
        {folder !== "" && moving !== null && moving.path === folder ? moveChoices(slug, p.folders) : null}
      </>
    );
  }

  function moveChoices(slug: string, folders: string[]) {
    if (moving === null) return null;
    const targets = moveTargets(folders, moving);
    return (
      <View style={{ gap: SPACE.xs }}>
        <Text style={styles.muted}>{targets.length > 0 ? "Move to:" : "There is no other folder it can move to."}</Text>
        <View style={row}>
          {targets.map((target) => (
            <Button
              key={"to|" + target}
              label={target === "" ? TOP_FOLDER_LABEL : target}
              accessibilityLabel={"Move " + pageShownPath(moving.path) + " to " + (target === "" ? TOP_FOLDER_LABEL : target)}
              disabled={busy}
              onPress={() => moveTo(slug, moving.path, target)}
            />
          ))}
          <Button variant="quiet" label="Cancel" accessibilityLabel={"Cancel moving " + pageShownPath(moving.path)} onPress={() => setMoving(null)} />
        </View>
      </View>
    );
  }

  function pageTree(project: ProjectFile) {
    if (treeError !== null) return <Text style={styles.text}>{treeError}</Text>;
    if (tree === null || tree.slug !== project.slug) return <SkeletonRows count={3} />;
    const answer = tree.answer;
    if (!answer.ok) return <Text style={styles.text}>{pageAnswerLine(answer)}</Text>;
    const nodes = buildPageTree(answer.entries);
    const folders = allFolderPaths(nodes);
    const skipped = skippedLine(answer.skipped);
    return (
      <View style={{ gap: SPACE.xs }}>
        {folderMenu({ slug: project.slug, project, folder: "", folders })}
        {treeNodes({ nodes, project, folders, depth: 0 })}
        {nodes.length === 0 ? <Text style={styles.muted}>This project has no pages.</Text> : null}
        {skipped !== null ? <Text style={styles.muted}>{skipped}</Text> : null}
      </View>
    );
  }

  /**
   * UI-11 (T-0164): the open page at reading width, in place of the page list: "‹ Pages" to go back, then Edit beside
   * chats and the page's ⋯ menu for an active project. `project` is null when the list does not name it, and then
   * only "‹ Pages" shows; `folders` is null until the page list has loaded, and the ⋯ menu waits for it and is never offered for a page the list does not hold.
   */
  function pageBlock(p: { slug: string; path: string; project: ProjectFile | null; modified: string | null; folders: string[] | null; inTree: boolean }) {
    const { slug, path, project, modified, folders } = p;
    const shown = preview !== null && preview.slug === slug && preview.path === path ? preview.view : null;
    const name = pageShownName(lastName(path));
    const shownPath = pageShownPath(path);
    // The ⋯ menu needs the folders to move to and the open page among the listed pages, as on its row in the list.
    const actions = openPageActions(project === null ? null : project.status, folders !== null && p.inTree);
    return (
      <View style={{ gap: SPACE.m }}>
        <View style={[row, { justifyContent: "space-between" }]}>
          <Button variant="quiet" label={PROJECTS_LABELS.backToPages} accessibilityLabel={"Back to the pages, closing " + shownPath} onPress={onClosePage} />
          <View style={row}>
            {project !== null && actions.includes("edit") ? (
              <Button label={PROJECTS_LABELS.edit} accessibilityLabel={PROJECTS_LABELS.edit + ": " + shownPath} onPress={() => onOpenPage(slug, path, { inTab: true })} />
            ) : null}
            {actions.includes("more") ? moreButton({ kind: "page", path }, "page " + shownPath) : null}
          </View>
        </View>
        {project !== null && folders !== null && actions.includes("more") ? pageMenuBlock({ slug, project, path, folders }) : null}
        {project === null ? <Text style={styles.muted}>{"A page of the project " + slug}</Text> : null}
        <ReadingColumn>
          {modified !== null ? <Text style={styles.muted}>{editedLine(modified, new Date())}</Text> : null}
          <Heading title={name} />
          {shown === null ? <SkeletonRows count={2} /> : shown.kind === "message" ? <Text style={styles.text}>{shown.text}</Text> : <Markdown>{shown.markdown}</Markdown>}
        </ReadingColumn>
        {project !== null && project.status === "archived" ? <Text style={styles.muted}>{PROJECTS_LABELS.editArchived}</Text> : null}
      </View>
    );
  }

  const allProjects = list !== null && list.ok ? list.projects : [];
  const allTasks = tasks !== null && tasks.ok ? tasks.tasks : [];
  const tasksListed = tasks !== null && tasks.ok;
  const archivedCount = allProjects.filter((project) => project.status === "archived").length;
  const section = listError !== null ? { rows: [], lines: [listError] } : projectsSection(list, showArchived);
  const current = selection.slug === null ? null : (allProjects.find((project) => project.slug === selection.slug) ?? null);
  const link = archivedLink(archivedCount, showArchived);

  // UI-11: the project's chats are Paseo's foreground agents in its workspace, newest activity first; listed and counted from this one answer.
  const workspace = current === null ? null : current.workspace;
  const chats = useAgents({ where: (agent) => isProjectChat(agent, workspace), orderBy: ["lastActivityAt", "desc"] });

  // UI-11: arriving with nothing selected opens the first active project; a selection (a task's page link) stays.
  useEffect(() => {
    const slug = arrivalProject(list, selection.slug);
    if (slug !== null) onSelectProject(slug);
  }, [list, selection.slug, onSelectProject]);

  // The page list and the summary line read the same tree answer, so the page count is the length of the list drawn.
  const treeAnswer = current !== null && tree !== null && tree.slug === current.slug && tree.answer.ok ? tree.answer : null;
  const pageCount = treeAnswer === null ? null : treeAnswer.entries.filter((entry) => entry.kind === "page").length;
  const openEntry = treeAnswer === null ? undefined : treeAnswer.entries.find((entry) => entry.kind === "page" && entry.path === selection.path);
  const treeFolders = treeAnswer === null ? null : allFolderPaths(buildPageTree(treeAnswer.entries));
  const mode = projectsMiddle(selection);
  const openTasks = current === null ? [] : projectOpenTasks(allTasks, current.slug);
  const states = taskStates(props.today);

  const left = (
    <Column width={look.narrow ? undefined : 240}>
      {list === null && listError === null ? (
        <SkeletonRows count={3} />
      ) : (
        section.lines.map((line, i) => (
          <Text key={"projects|" + i} style={styles.muted}>
            {line}
          </Text>
        ))
      )}
      <View>
        {section.rows.map((project) => {
          const count = tasksListed ? projectTaskCount(allTasks, project.slug) : null;
          return (
            <Row
              key={project.slug}
              title={project.title}
              leading={<StateDot tone="muted" />}
              subtitle={project.status === "archived" ? "Archived" : undefined}
              meta={count === null ? undefined : String(count)}
              selected={selection.slug === project.slug}
              accessibilityLabel={"Show the project " + project.title + (count === null ? "" : ", " + plural(count, "open task"))}
              onPress={() => {
                closeAll();
                onSelectProject(project.slug);
              }}
            />
          );
        })}
      </View>
      <Button
        variant="quiet"
        label={PROJECTS_LABELS.newProject}
        accessibilityLabel="Create a project"
        disabled={busy}
        onPress={() => {
          closeAll();
          setForm({ kind: "create-project", text: "" });
        }}
      />
      {formHere((f) => f.kind === "create-project", "New project title")}
      <SuggestionCards
        answer={proposals}
        tasks={tasks}
        busy={busy}
        styles={styles}
        onCreate={createSuggested}
        onNotNow={(id) => dismissSuggested(id)}
        onOpenSource={openSource}
      />
      {link !== null ? <Button variant="quiet" label={link} onPress={() => setShowArchived(!showArchived)} /> : null}
    </Column>
  );

  let middle;
  if (current === null) {
    // A page opened for a project the list does not name (not loaded, refused, or gone) still shows its answer.
    if (mode.kind === "page") middle = pageBlock({ slug: mode.slug, path: mode.path, project: null, modified: null, folders: null, inTree: false });
    else if (list === null && listError === null) middle = <SkeletonRows count={3} />;
    else middle = <EmptyState title={PROJECTS_LABELS.pickProject} />;
  } else {
    const summary = projectSummaryLine({ tasks: tasksListed ? openTasks.length : null, pages: pageCount, chats: chats.length });
    const canAddPage = headerNewPage(current.status, current.slug, tree);
    middle = (
      <>
        <View style={[row, { justifyContent: "space-between", alignItems: "flex-start" }]}>
          <View style={{ flexShrink: 1, gap: SPACE.xs }}>
            <Heading title={current.title} />
            {summary !== null ? <Text style={styles.muted}>{summary}</Text> : null}
          </View>
          <View style={row}>
            {canAddPage ? (
              <Button
                label={PROJECTS_LABELS.newPage}
                accessibilityLabel={"New page in " + current.title}
                disabled={busy}
                onPress={() => {
                  closeAll();
                  // Its form is drawn at the top of the page list, so an open page closes first.
                  if (mode.kind === "page") onClosePage();
                  setForm({ kind: "new-page", slug: current.slug, folder: "", text: "" });
                }}
              />
            ) : null}
            {moreButton({ kind: "project", slug: current.slug }, "project " + current.title)}
          </View>
        </View>
        {sameMenu(menu, { kind: "project", slug: current.slug }) ? (
          <View style={row}>
            {projectMenuActions(current.status).map((action) => (
              <Button
                key={action}
                label={PROJECT_ACTION_LABELS[action]}
                accessibilityLabel={PROJECT_ACTION_LABELS[action] + " project " + current.title}
                disabled={busy}
                onPress={() => pressProjectAction(current, action)}
              />
            ))}
          </View>
        ) : null}
        {formHere((f) => f.kind === "rename-project" && f.slug === current.slug, "New title for " + current.title)}
        {mode.kind === "page" ? (
          pageBlock({
            slug: mode.slug,
            path: mode.path,
            project: current,
            modified: openEntry === undefined ? null : openEntry.modified,
            folders: treeFolders,
            inTree: openEntry !== undefined,
          })
        ) : (
          <View style={{ gap: SPACE.xs }}>
            <View style={[row, { justifyContent: "space-between" }]}>
              <Text style={look.styles.sectionLabel} accessibilityRole="header" accessibilityLabel={PROJECTS_LABELS.pagesHeading}>
                {sectionLabelText(PROJECTS_LABELS.pagesHeading)}
              </Text>
              {folderActions("", current.status).length > 0 ? moreButton({ kind: "folder", path: "" }, "the top of the pages") : null}
            </View>
            {pageTree(current)}
          </View>
        )}
      </>
    );
  }

  const rail =
    current === null ? null : (
      <Column width={look.narrow ? undefined : 280}>
        <SectionHeader title={PROJECTS_LABELS.tasksHeading} count={tasksListed ? openTasks.length : undefined} />
        {tasksError !== null ? <Text style={styles.text}>{tasksError}</Text> : null}
        {tasksError === null && !tasksListed ? (
          tasks === null ? (
            <SkeletonRows count={2} />
          ) : (
            listLines(tasks).map((line, i) => (
              <Text key={"tasks|" + i} style={styles.muted}>
                {line}
              </Text>
            ))
          )
        ) : null}
        {tasksListed && openTasks.length === 0 ? <Text style={styles.muted}>{PROJECTS_LABELS.noOpenTasks}</Text> : null}
        {openTasks.map((task) => (
          <Row key={task.id} title={task.title} leading={<StateDot tone={task.status === "in_progress" ? "accent" : "muted"} />} meta={railStateWord(rowState(task, states)) ?? undefined} />
        ))}
        <SectionHeader title={PROJECTS_LABELS.chatsHeading} />
        <ChatList agents={chats} onOpen={openChat} styles={styles} />
        {offersNewChat(current) ? <Button label={PROJECTS_LABELS.newChat} disabled={busy} onPress={() => openWorkspace(current)} /> : null}
      </Column>
    );

  return (
    <View style={{ gap: SPACE.m }}>
      {notice !== null ? <Text style={styles.text}>{notice}</Text> : null}
      <Columns>
        {left}
        <Column>{middle}</Column>
        {rail}
      </Columns>
    </View>
  );
}
