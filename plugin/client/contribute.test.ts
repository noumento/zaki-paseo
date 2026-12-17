// Node cannot load React Native, so the modules Paseo supplies to client code are replaced by
// empty stand-ins; this test reads only what the client entry registers, never what it renders.
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Pressable: () => null, Text: () => null, View: () => null }));
vi.mock("@getpaseo/plugin/client", () => ({ useSettings: () => ({ status: "loading" }) }));
vi.mock("@getpaseo/plugin/client/ui", () => ({}));
// T-0183: the page tab is built with Paseo's workspace layout; the marker stands for the component it builds.
const PAGE_TAB = { marker: "the Zaki page tab" };
const built: unknown[] = [];
vi.mock("./page-tab", () => ({
  createPageTab: (layout: unknown) => {
    built.push(layout);
    return PAGE_TAB;
  },
}));

const { default: contribute } = await import("../index.client");

type Registrar = Pick<PluginClientContext, "addScreen" | "addSidebarHeaderItem" | "addSettingsScreen" | "openSettings" | "addFilePanel" | "workspaceLayout">;

function recordingClient() {
  const ids = { screens: [] as string[], sidebar: [] as string[], settingsScreens: [] as string[], filePanels: [] as unknown[] };
  const layouts: string[] = [];
  const LAYOUT = { workspaceId: "sentinel" };
  const client: Registrar = {
    addScreen: (contribution) => {
      ids.screens.push(contribution.id);
      return () => {};
    },
    addSidebarHeaderItem: (contribution) => {
      ids.sidebar.push(contribution.id);
      return () => {};
    },
    addSettingsScreen: (contribution) => {
      ids.settingsScreens.push(contribution.id);
      return () => {};
    },
    openSettings: () => {},
    addFilePanel: (contribution) => {
      ids.filePanels.push({ id: contribution.id, files: contribution.files, component: contribution.Component });
      return () => {};
    },
    workspaceLayout: (workspaceId) => {
      layouts.push(workspaceId);
      return LAYOUT as never;
    },
  };
  return { client, ids, layouts, LAYOUT };
}

describe("client registration", () => {
  it("contribute registers the Zaki screen, sidebar item, settings screen and the md file panel when the client loads", () => {
    const { client, ids, layouts } = recordingClient();
    built.length = 0;
    contribute(client);
    expect([ids, built.length, layouts]).toEqual([
      {
        screens: ["zaki"],
        sidebar: ["zaki"],
        settingsScreens: ["zaki-settings"],
        filePanels: [{ id: "page", files: { extensions: ["md"] }, component: PAGE_TAB }],
      },
      1,
      [],
    ]);
  });

  it("the page tab's workspace layout is Paseo's own for the same workspace id (T-0183)", () => {
    const { client, layouts, LAYOUT } = recordingClient();
    built.length = 0;
    contribute(client);
    const layout = built[0] as (workspaceId: string) => unknown;
    expect([layout("wks_9") === LAYOUT, layouts]).toEqual([true, ["wks_9"]]);
  });
});
