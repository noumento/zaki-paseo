import type { PluginClientContext, PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { zakiSettings } from "../shared/settings";
import { runSetupRpc, setupStatusRpc } from "../shared/setup";
import { connectorsListRpc } from "../shared/connectors-rpc";
import { BrainPanel, type BrainOpenRequest } from "./brain-view";
import type { ConnectorsList } from "./connectors-labels";
import { unreachableLine } from "./failure-lines";
import { sourceDisplayNames } from "./task-labels";
import { pagesCheckRpc } from "../shared/pages-rpc";
import { projectsOpenRpc } from "../shared/projects-rpc";
import type { ScheduleStateOutput } from "../shared/schedule-rpc";
import { CAN_OPEN_EDITOR_TAB, choosePageRoute, openPageInTab, parseOpenPageRequest } from "./page-preview";
import { projectsSelectionAfter } from "./project-labels";
import { type ProjectsSelection, ProjectsView } from "./projects-view";
import { latestRequestGate, type SetupState, setupStateAfter } from "./run-labels";
import { TasksView } from "./tasks-view";
import { setupRunLine, setupStatusView } from "./setup-view";
import { StatusView } from "./status-view";
import { FirstRunView, useFirstRun } from "./first-run-view";
import { back, backLabel, frameModel, initialNav, isShown, type Nav, openSort, openStatus, type PanelId, selectTab, STATUS_PAGE_TITLE, TABS } from "./screen-nav";
import { SortView } from "./sort-view";
import { type PageNeeds, tabStatus } from "./today-labels";
import { type TodayReadState, TodayView, useSchedule, useTodayRead } from "./today-view";
import { Button, Heading, LookProvider, SkeletonRows, StatusBesideTabs, Tabs } from "./ui/components";
import { makeLook, panelStyles } from "./ui/look";

/** BT-5c/T-0129 (UI-1): a panel in its home. Hidden, not unmounted, elsewhere, so its polling and any action in flight carry on. */
function Place(props: { panel: PanelId; nav: Nav; gap: number; hidden?: boolean; children: ReactNode }) {
  return <View style={isShown(props.panel, props.nav) && props.hidden !== true ? { gap: props.gap } : { display: "none" }}>{props.children}</View>;
}

/** BT-5c/T-0144 (UI-25): the dot and words beside the tabs, from the same reads as Today's status line; they open the status page. */
function FrameStatus(props: { today: TodayReadState; schedule: ScheduleStateOutput | null; onPress: () => void; pageNeeds?: PageNeeds | null }) {
  // T-0145: the status page's cards (Zaki's folder, a failed read) say Needs you here too.
  const status = tabStatus(props.today, props.schedule, new Date(), props.pageNeeds ?? null);
  return <StatusBesideTabs tone={status.tone} words={status.words} accessibilityLabel={"Open " + STATUS_PAGE_TITLE + ". " + status.words} onPress={props.onPress} />;
}

/** How often the screen reads his connectors again while it is shown, so an ask from a scheduled gather appears (BT-5b/T-0125). */
export const CONNECTORS_RELOAD_MS = 30_000;

const unreachable = unreachableLine;

export function createZakiScreen(openSettings: () => void, workspaceLayout: PluginClientContext["workspaceLayout"]) {
  return function ZakiScreen({ theme, layout, navigation }: PluginScreenProps) {
    const settings = useSettings(zakiSettings);
    // BT-5c/T-0155: one today.read poll and one schedule poll for the screen, shared by Today and the status beside the tabs.
    const today = useTodayRead();
    const schedule = useSchedule();
    const getSetupStatus = useRpc(setupStatusRpc);
    const runSetup = useRpc(runSetupRpc);
    const checkPage = useRpc(pagesCheckRpc);
    const openProject = useRpc(projectsOpenRpc);
    const listConnectors = useRpc(connectorsListRpc);
    const listConnectorsRef = useRef(listConnectors);
    listConnectorsRef.current = listConnectors;
    // BT-5b/T-0125 (SRC-3, SRC-8, SRC-9): his connectors, switches, rulings and open asks; only the newest answer is applied.
    const [connectors, setConnectors] = useState<{ list: ConnectorsList | null; error: string | null }>({ list: null, error: null });
    const connectorsGate = useRef(latestRequestGate());
    const [setup, setSetup] = useState<SetupState>({ status: null, error: null });
    const setupStatus = setup.status;
    const setupError = setup.error;
    const [runLine, setRunLine] = useState<string | null>(null);
    const [running, setRunning] = useState(false);
    const folderSetting = settings.status === "ready" ? settings.values.folder : null;
    // BT-5c/T-0129 (UI-1): which tab or page shows; T-0100 (PG-5, R3): the project and page open in the projects view.
    const [nav, setNav] = useState<Nav>(initialNav);
    // The screen's measured width, for the narrow-window check (null until the first layout).
    const [width, setWidth] = useState<number | null>(null);
    const [selection, setSelection] = useState<ProjectsSelection>({ slug: null, path: null });
    const [openPageLine, setOpenPageLine] = useState<string | null>(null);
    // T-0116 (ONB-8): bumped after an Accept that added a type, so the brain section remounts and lists the types again.
    const [brainVersion, setBrainVersion] = useState(0);
    // BT-5c/T-0146 (UI-20): a page a brain check on the status page opens in the Brain tab, until the Brain tab has opened it.
    const [brainOpen, setBrainOpen] = useState<BrainOpenRequest | null>(null);
    // BT-5c/T-0145 (UI-25): what the status page's cards say needs him, for the status beside the tabs and Today's line.
    const [pageNeeds, setPageNeeds] = useState<PageNeeds | null>(null);

    /**
     * Shows the projects view with that page's preview open and, when the page's Open button asked (inTab) and
     * the host can, opens the Zaki tab on it in the project's workspace (PG-5, R3: pages.check first, then
     * Paseo's file panel, then the workspace). Other callers (a new, renamed or moved page, a task card's page
     * link) keep the preview only. A slug or path of the wrong shape, or a route that fails, gets a fixed
     * sentence; the preview stays.
     */
    function openPage(slug: string, path: string, options?: { inTab?: boolean }) {
      const request = parseOpenPageRequest(slug, path);
      if (!request.ok) {
        setOpenPageLine(request.line);
        return;
      }
      setOpenPageLine(null);
      setNav((before) => selectTab(before, "projects"));
      setSelection({ slug: request.slug, path: request.path });
      const nav = navigation;
      const canOpenEditorTab = CAN_OPEN_EDITOR_TAB && nav !== undefined && folderInUse !== "";
      if (nav === undefined || choosePageRoute({ canOpenEditorTab, inTab: options?.inTab }) !== "editor-tab") return;
      const deps = {
        folder: folderInUse,
        checkPage,
        openProject,
        workspaceLayout,
        openWorkspace: (workspaceId: string) => nav.openWorkspace({ workspaceId }),
      };
      openPageInTab(deps, request.slug, request.path).then(
        (result) => {
          if (!result.ok) setOpenPageLine(result.line);
        },
        (error) => setOpenPageLine(unreachable(error)),
      );
    }

    // Only the most recent setup.status answer is applied: the folder it names keys the source panels.
    const setupGate = useRef(latestRequestGate());

    function refreshSetup() {
      const token = setupGate.current.next();
      getSetupStatus({}).then(
        (status) => {
          if (setupGate.current.isLatest(token)) setSetup(setupStateAfter({ ok: true, status }));
        },
        (error) => {
          // A failed newest check drops the earlier status, so no folder stays asserted as in use.
          if (setupGate.current.isLatest(token)) setSetup(setupStateAfter({ ok: false, error: unreachable(error) }));
        },
      );
    }

    // Asks again whenever the folder setting changes, so the screen always shows the folder in use.
    useEffect(refreshSetup, [folderSetting]);

    function pressSetUp() {
      setRunning(true);
      runSetup({})
        .then(
          (result) => setRunLine(setupRunLine(result)),
          (error) => setRunLine(unreachable(error)),
        )
        .finally(() => {
          setRunning(false);
          refreshSetup();
          firstRun.refresh();
        });
    }

    const setupView = setupStatus ? setupStatusView(setupStatus) : { lines: [setupError ?? "Checking the Zaki folder..."], pendingNew: [] };
    // UI-17: one look from the plugin theme; the panels moved in unchanged take panelStyles drawn from it.
    const look = useMemo(() => makeLook(theme, layout, width), [theme, layout.compact, layout.platform, width]);
    const styles = useMemo(() => panelStyles(look), [look]);
    const gap = look.styles.content.gap;
    const frame = frameModel(nav);

    const folderInUse = setupStatus !== null && setupStatus.state !== "refused" ? setupStatus.folder : "";
    // A folder change closes the open project and page, as it drops the projects view's answers.
    useEffect(() => {
      setSelection({ slug: null, path: null });
      setBrainOpen(null);
    }, [folderInUse]);

    function refreshConnectors() {
      const token = connectorsGate.current.next();
      listConnectorsRef.current({}).then(
        (list) => {
          if (connectorsGate.current.isLatest(token)) setConnectors({ list, error: null });
        },
        (error) => {
          // A failed newest read drops the earlier answer, so no switch or card stays offered from it.
          if (connectorsGate.current.isLatest(token)) setConnectors({ list: null, error: unreachable(error) });
        },
      );
    }
    // BT-5c/T-0139 (UI-14): first run covers the tabs (not the status page) until the server says done or he
    // leaves it for this visit; a refusal shows the tabs with its sentence above them (firstRunShows).
    const firstRun = useFirstRun(folderInUse);
    const shows = firstRun.shows;
    const firstRunCovers = nav.page === null && shows.kind !== "tabs";
    const firstRunLine = shows.kind === "tabs" ? shows.line : null;
    function connectorsChangedInFirstRun() {
      refreshConnectors();
      firstRun.refresh();
    }

    // Read again when the folder in use changes, and every CONNECTORS_RELOAD_MS while the screen is shown.
    useEffect(() => {
      setConnectors({ list: null, error: null });
      refreshConnectors();
      const timer = setInterval(refreshConnectors, CONNECTORS_RELOAD_MS);
      return () => {
        clearInterval(timer);
        // An answer still in flight when the screen goes or the folder changes is dropped.
        connectorsGate.current.next();
      };
    }, [folderInUse]);

    return (
      <LookProvider value={look}>
        <View style={look.styles.screen} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
          {/* BT-5c/T-0134 (UI-6): Sort mode replaces the screen while it shows; the screen is hidden, not unmounted, so every panel carries on. */}
          <ScrollView style={nav.page === "sort" ? { display: "none" } : look.styles.screen} contentContainerStyle={look.styles.content}>
            {/* UI-19, UI-25 (T-0144): the frame. On a tab: the segmented tabs, no screen title, and the status beside
                them opening the status page; first run hides the tabs but keeps the status. The status page has a way back. */}
            {frame.kind === "tabs" ? (
              <View style={look.styles.frame}>
                {firstRunCovers ? <View /> : <Tabs items={TABS} selected={nav.tab} onSelect={(tab) => setNav((before) => selectTab(before, tab))} />}
                <FrameStatus today={today} schedule={schedule} onPress={() => setNav(openStatus)} pageNeeds={pageNeeds} />
              </View>
            ) : null}
            {frame.kind === "page" ? (
              <>
                <Button variant="quiet" label={frame.back} onPress={() => setNav(back)} />
                <Heading title={frame.title} />
              </>
            ) : null}
            {nav.page === null && firstRunLine !== null ? <Text style={styles.text}>{firstRunLine}</Text> : null}
            {firstRunCovers && shows.kind === "loading" ? <SkeletonRows /> : null}
            {firstRunCovers && (shows.kind === "step" || shows.kind === "ready") ? (
              <FirstRunView
                shows={shows}
                list={connectors.list}
                listError={connectors.error}
                onConnectorsChanged={connectorsChangedInFirstRun}
                setup={setupStatus}
                setupView={setupView}
                setupRunning={running}
                setupRunLine={runLine}
                onSetUp={pressSetUp}
                onTypesChanged={() => setBrainVersion((v) => v + 1)}
                onNotNow={firstRun.end}
                onRelease={firstRun.release}
                onSort={() => {
                  firstRun.end();
                  setNav(openSort);
                }}
                onToday={() => {
                  firstRun.end();
                  setNav((before) => selectTab(before, "today"));
                }}
                styles={styles}
              />
            ) : null}
            {!firstRunCovers && nav.page === null && nav.tab === "today" ? (
              // UI-4 (T-0131): Today, mounted only while it shows. Its status line and
              // Answer open the status page; "Sort now" opens Sort mode (UI-6, T-0134).
              <TodayView
                navigation={navigation}
                today={today}
                schedule={schedule}
                onOpenStatus={() => setNav(openStatus)}
                onSortNow={() => setNav(openSort)}
                pageNeeds={pageNeeds}
                onOpenPage={(slug, path) => openPage(slug, path)}
                onOpenBrainPage={(type, name, title) => {
                  setBrainOpen({ type, name, title });
                  setNav((before) => selectTab(before, "brain"));
                }}
              />
            ) : null}
            <Place panel="open-page-line" nav={nav} gap={gap}>
              {openPageLine !== null ? <Text style={styles.text}>{openPageLine}</Text> : null}
            </Place>
            {/* UI-5 (T-0132): the Tasks tab. Keyed on the folder in use, so a folder change drops the old folder's tasks.
                It stays mounted while another tab shows, only hidden, so an action in flight still lands and its polling goes on. */}
            <Place panel="task-board" nav={nav} gap={gap} hidden={firstRunCovers}>
              <TasksView key={"tasks|" + folderInUse} navigation={navigation} onOpenPage={(slug, path) => openPage(slug, path)} onSortNow={() => setNav(openSort)} visible={isShown("task-board", nav) && !firstRunCovers} names={sourceDisplayNames(connectors.list)} />
            </Place>
            {/* UI-11 (T-0137): the Projects tab, with Zaki's project suggestions; mounted only while it shows, as before. */}
            <Place panel="projects" nav={nav} gap={gap} hidden={firstRunCovers}>
              {isShown("projects", nav) ? (
                <ProjectsView
                  key={"projects|" + folderInUse}
                  styles={styles}
                  navigation={navigation}
                  selection={selection}
                  onSelectProject={(slug) => setSelection((before) => projectsSelectionAfter(before, { kind: "select-project", slug }))}
                  onOpenPage={openPage}
                  onClosePage={() => setSelection((before) => projectsSelectionAfter(before, { kind: "back" }))}
                  today={today.answer}
                />
              ) : null}
            </Place>
            {/* T-0135 (UI-9): the Brain tab: kinds, pages and a page read like a page. Keyed on the folder in use, so a folder change drops every answer about the old folder. */}
            <Place panel="brain" nav={nav} gap={gap} hidden={firstRunCovers}>
              <BrainPanel key={"brain|" + folderInUse + "|" + brainVersion} folder={folderInUse} styles={styles} openRequest={brainOpen} onOpenHandled={() => setBrainOpen(null)} />
            </Place>
            {/* BT-5c/T-0138 (UI-12): the status page. Keyed on the folder in use, so a folder change drops every
                answer about the old folder: connectors, finds, schedule, runs, brain checks and compile. */}
            <Place panel="status-page" nav={nav} gap={gap}>
              <StatusView
                key={"status|" + folderInUse}
                folder={folderInUse}
                list={connectors.list}
                listError={connectors.error}
                onConnectorsChanged={refreshConnectors}
                setup={setupStatus}
                setupError={setupError}
                setupRunning={running}
                setupRunLine={runLine}
                onSetUp={pressSetUp}
                onCheckAgain={refreshSetup}
                settings={settings}
                openSettings={openSettings}
                onOpenBrainPage={(type, name, title) => {
                  setBrainOpen({ type, name, title });
                  setNav((before) => selectTab(before, "brain"));
                }}
                visible={isShown("status-page", nav)}
                onTypesChanged={() => setBrainVersion((v) => v + 1)}
                onNeeds={setPageNeeds}
                styles={styles}
              />
            </Place>
          </ScrollView>
          {nav.page === "sort" ? (
            <SortView
              key={"sort|" + folderInUse}
              navigation={navigation}
              names={sourceDisplayNames(connectors.list)}
              backLabel={backLabel(nav)}
              onBack={() => setNav(back)}
              onToday={() => setNav((before) => selectTab(before, "today"))}
              onOpenPage={(slug, path) => openPage(slug, path)}
              showKeys={layout.platform === "web" && !layout.compact}
            />
          ) : null}
        </View>
      </LookProvider>
    );
  };
}
