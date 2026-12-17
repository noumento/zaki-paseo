/**
 * BT-5c/T-0129 (UI-1): which tab or page of the Zaki screen shows, and where each panel lives. Pure, so the
 * moves and the panel homes are tested without rendering. The screen keeps one Nav in its state and mounts
 * each panel inside a Place keyed by its id in PANEL_PLACES.
 */
export type Tab = "today" | "tasks" | "brain" | "projects";
/** Where a panel lives: one of the tabs, the status page, or the frame (shown above every tab and page). */
export type Place = Tab | "status" | "sort" | "frame";

/** The tab chosen, and whether the status page or Sort mode is open over it ("Back" returns to that tab). */
export interface Nav {
  readonly tab: Tab;
  readonly page: "status" | "sort" | null;
}

export const TABS: readonly { readonly id: Tab; readonly label: string }[] = [
  { id: "today", label: "Today" },
  { id: "tasks", label: "Tasks" },
  { id: "brain", label: "Brain" },
  { id: "projects", label: "Projects" },
];

export const STATUS_PAGE_TITLE = "How Zaki keeps up";

/**
 * Every panel the screen had before the new frame, and its home until the ticket that restyles it:
 * the board in Tasks (T-0132), the projects view in Projects (T-0137), the brain panel in Brain (T-0135),
 * the machinery on the status page, one panel since T-0138 (UI-12). The line from opening a page shows above every tab, as before.
 */
export const PANEL_PLACES = Object.freeze({
  "open-page-line": "frame",
  "task-board": "tasks",
  projects: "projects",
  brain: "brain",
  "status-page": "status",
} as const satisfies Record<string, Place>);
export type PanelId = keyof typeof PANEL_PLACES;

/** The screen opens on Today (UI-1). */
export function initialNav(): Nav {
  return { tab: "today", page: null };
}

/** Choosing a tab closes the status page. */
export function selectTab(_nav: Nav, tab: Tab): Nav {
  return { tab, page: null };
}

/** Opens the status page over the current tab. */
export function openStatus(nav: Nav): Nav {
  return { tab: nav.tab, page: "status" };
}

/** BT-5c/T-0134 (UI-6): opens Sort mode over the current tab (Today or Tasks); "Back" returns to that tab. */
export function openSort(nav: Nav): Nav {
  return { tab: nav.tab, page: "sort" };
}

/** Leaves the status page or Sort mode for the tab it was opened from. */
export function back(nav: Nav): Nav {
  return { tab: nav.tab, page: null };
}

export function placeOf(nav: Nav): Place {
  return nav.page ?? nav.tab;
}

/** The status page's way back, naming the tab it returns to. */
export function backLabel(nav: Nav): string {
  const tab = TABS.find((candidate) => candidate.id === nav.tab);
  return "Back to " + (tab ? tab.label : "Today");
}

/**
 * BT-5c/T-0144 (UI-19, UI-25): what the frame above the tabs and pages shows. On a tab: the segmented tabs and the
 * status beside them, with no screen title; on the status page: its way back and its title; Sort mode draws its own.
 */
export type Frame = { kind: "tabs" } | { kind: "page"; back: string; title: string } | { kind: "none" };

export function frameModel(nav: Nav): Frame {
  if (nav.page === null) return { kind: "tabs" };
  if (nav.page === "status") return { kind: "page", back: backLabel(nav), title: STATUS_PAGE_TITLE };
  return { kind: "none" };
}

/** True when the panel's home is showing (a frame panel always is). */
export function isShown(panel: string, nav: Nav): boolean {
  const place = (PANEL_PLACES as Readonly<Record<string, Place>>)[panel];
  return place === "frame" || (place !== undefined && place === placeOf(nav));
}
