// BT-5c/T-0129 (UI-1): the Zaki screen opens on Today, moves between four tabs and the status page and
// back, and every panel that existed before the new frame has exactly one home.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { back, backLabel, frameModel, initialNav, isShown, type Nav, openSort, openStatus, PANEL_PLACES, placeOf, selectTab, STATUS_PAGE_TITLE, TABS } from "./screen-nav";

const SCREEN = join(dirname(fileURLToPath(import.meta.url)), "zaki-screen.tsx");

/** How many times each panel id is mounted as `panel="<id>"` in the screen's source. */
function panelMounts(source: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const match of source.matchAll(/\bpanel="([a-z][a-z-]*)"/g)) counts[match[1]] = (counts[match[1]] ?? 0) + 1;
  return counts;
}

describe("screen-nav (UI-1)", () => {
  it("screen-nav opens on Today with the four tabs in order when the screen first shows", () => {
    expect([initialNav(), TABS.map((tab) => [tab.id, tab.label]), STATUS_PAGE_TITLE]).toEqual([
      { tab: "today", page: null },
      [
        ["today", "Today"],
        ["tasks", "Tasks"],
        ["brain", "Brain"],
        ["projects", "Projects"],
      ],
      "How Zaki keeps up",
    ]);
  });

  it("frameModel shows the tabs with no screen title on a tab, the way back and the title on the status page, and nothing over Sort mode (UI-19, UI-25)", () => {
    expect([
      frameModel(initialNav()),
      frameModel(selectTab(initialNav(), "brain")),
      frameModel(openStatus(selectTab(initialNav(), "tasks"))),
      frameModel(openSort(initialNav())),
    ]).toEqual([{ kind: "tabs" }, { kind: "tabs" }, { kind: "page", back: "Back to Tasks", title: "How Zaki keeps up" }, { kind: "none" }]);
  });

  it("screen-nav moves between the four tabs and the status page and back when each is chosen", () => {
    const steps: [string, Nav][] = [];
    let nav = initialNav();
    for (const tab of ["tasks", "brain", "projects", "today"] as const) {
      nav = selectTab(nav, tab);
      steps.push(["tab " + tab, nav]);
      nav = openStatus(nav);
      steps.push(["status from " + tab + " / " + placeOf(nav) + " / " + backLabel(nav), nav]);
      nav = back(nav);
      steps.push(["back to " + placeOf(nav), nav]);
    }
    nav = selectTab(openStatus(selectTab(nav, "brain")), "projects");
    steps.push(["tab from status", nav]);
    // BT-5c/T-0134 (UI-6): Sort mode opens over Today or Tasks and goes back to the tab it came from.
    for (const tab of ["today", "tasks"] as const) {
      nav = openSort(selectTab(nav, tab));
      steps.push(["sort from " + tab + " / " + placeOf(nav) + " / " + backLabel(nav), nav]);
      nav = back(nav);
      steps.push(["back to " + placeOf(nav), nav]);
    }
    expect(steps).toEqual([
      ["tab tasks", { tab: "tasks", page: null }],
      ["status from tasks / status / Back to Tasks", { tab: "tasks", page: "status" }],
      ["back to tasks", { tab: "tasks", page: null }],
      ["tab brain", { tab: "brain", page: null }],
      ["status from brain / status / Back to Brain", { tab: "brain", page: "status" }],
      ["back to brain", { tab: "brain", page: null }],
      ["tab projects", { tab: "projects", page: null }],
      ["status from projects / status / Back to Projects", { tab: "projects", page: "status" }],
      ["back to projects", { tab: "projects", page: null }],
      ["tab today", { tab: "today", page: null }],
      ["status from today / status / Back to Today", { tab: "today", page: "status" }],
      ["back to today", { tab: "today", page: null }],
      ["tab from status", { tab: "projects", page: null }],
      ["sort from today / sort / Back to Today", { tab: "today", page: "sort" }],
      ["back to today", { tab: "today", page: null }],
      ["sort from tasks / sort / Back to Tasks", { tab: "tasks", page: "sort" }],
      ["back to tasks", { tab: "tasks", page: null }],
    ]);
  });

  it("screen-nav places every existing panel in exactly one place when the panel list is read", () => {
    const status: Nav = { tab: "tasks", page: "status" };
    const brain: Nav = { tab: "brain", page: null };
    expect([
      PANEL_PLACES,
      Object.keys(PANEL_PLACES).filter((panel) => isShown(panel, status)),
      Object.keys(PANEL_PLACES).filter((panel) => isShown(panel, brain)),
    ]).toEqual([
      {
        "open-page-line": "frame",
        "task-board": "tasks",
        projects: "projects",
        brain: "brain",
        "status-page": "status",
      },
      ["open-page-line", "status-page"],
      ["open-page-line", "brain"],
    ]);
  });

  it("zaki-screen mounts each listed panel exactly once when its source is read", () => {
    const once = Object.fromEntries(Object.keys(PANEL_PLACES).map((panel) => [panel, 1]));
    // Matcher control: a source missing one panel and mounting another twice is told apart.
    const planted = '<Place panel="setup"><Place panel="setup"><Place panel="compile"> panel = "brain"';
    // The count guards against two empty sides comparing equal.
    expect([Object.keys(once).length, panelMounts(planted), panelMounts(readFileSync(SCREEN, "utf8"))]).toEqual([5, { setup: 2, compile: 1 }, once]);
  });
});
