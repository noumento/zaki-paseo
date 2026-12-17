import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { createPageTab } from "./client/page-tab";
import { ZakiSettingsScreen } from "./client/settings-screen";
import { pillText } from "./client/today-labels";
import { useTodayRead } from "./client/today-view";
import { RADIUS, SPACE, TEXT } from "./client/ui/look";
import { createZakiScreen } from "./client/zaki-screen";

const ZAKI_SCREEN_ID = "zaki";
const ZAKI_SETTINGS_SCREEN_ID = "zaki-settings";
/** BT-4/T-0101 (PG-3): the Zaki tab, offered by Paseo for markdown files ("Open .md files with"). */
const PAGE_PANEL_ID = "page";

/**
 * BT-5c/T-0131 (UI-13): the Zaki row, with the Needs you count from today.read as a pill in its trailing slot
 * while it is above zero. A refusal or a failed read shows no pill, never the last number.
 */
function ZakiItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  const today = useTodayRead();
  const count = pillText(today.answer);
  const pill =
    count === null ? undefined : (
      <View
        accessibilityLabel={"Needs you: " + count}
        style={{ minWidth: SPACE.l + SPACE.xs, paddingHorizontal: SPACE.xs, borderRadius: RADIUS.m, alignItems: "center", backgroundColor: theme.colors.accent }}
      >
        <Text style={{ color: theme.colors.accentForeground, fontSize: TEXT.xs }}>{count}</Text>
      </View>
    );
  return (
    <SidebarRow
      icon="Brain"
      active={currentScreen?.screenId === ZAKI_SCREEN_ID}
      onPress={() => openScreen({ screenId: ZAKI_SCREEN_ID })}
      trailing={pill}
    />
  );
}

export default function contribute(
  client: Pick<PluginClientContext, "addScreen" | "addSidebarHeaderItem" | "addSettingsScreen" | "openSettings" | "addFilePanel" | "workspaceLayout">,
) {
  const ZakiScreen = createZakiScreen(
    () => client.openSettings(ZAKI_SETTINGS_SCREEN_ID),
    (workspaceId) => client.workspaceLayout(workspaceId),
  );
  const cleanups = [
    client.addScreen({ id: ZAKI_SCREEN_ID, title: "Zaki", Component: ZakiScreen }),
    client.addSidebarHeaderItem({ id: ZAKI_SCREEN_ID, title: "Zaki", Component: ZakiItem }),
    client.addSettingsScreen({ id: ZAKI_SETTINGS_SCREEN_ID, title: "Zaki", icon: "Brain", Component: ZakiSettingsScreen }),
    client.addFilePanel({ id: PAGE_PANEL_ID, title: "Zaki page", icon: "FileText", files: { extensions: ["md"] }, Component: createPageTab((workspaceId) => client.workspaceLayout(workspaceId)) }),
  ];
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
