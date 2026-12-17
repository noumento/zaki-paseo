/**
 * BT-5c/T-0129 (UI-17): the one look of every Zaki surface. Part I's look parameters as constants, and the
 * styles of the shared components (ui/components.tsx) made from the plugin theme. Every colour here is a
 * reference to theme.colors, so the screen follows Paseo's light, dark and other themes; look.test.ts sweeps
 * this folder for literal colours and every size against its scale. Pure: no React Native import.
 */
import type { PluginTheme } from "@getpaseo/plugin";

export type Platform = "ios" | "android" | "web";

/** Spacing scale (Part I, Look). */
export const SPACE = { xs: 4, s: 8, m: 12, l: 16, xl: 24, xxl: 32 } as const;
/** Corner radius scale (Part I, Look). */
export const RADIUS = { s: 6, m: 10, l: 14 } as const;
/** Text size scale (Part I, Look). */
export const TEXT = { xs: 12, s: 13, m: 14, body: 15, title: 18, heading: 22, display: 28 } as const;
/** Undo window (Part I): how long a toast with an action stays. */
export const UNDO_WINDOW_MS = 5000;
/** Narrow window (Part I): under this width, list and preview stack. */
export const NARROW_BELOW = 720;
/** UI-19: the widest a column of reading text grows. */
export const READING_WIDTH = 640;
/** Touch targets on mobile are at least 44 px (UI-17); desktop and web rows can be tighter. */
const TOUCH_MIN = { mobile: 44, desktop: 32 } as const;

/** Narrow when the measured width is under 720 px; before a width is measured, Paseo's compact layout decides. */
export function isNarrow(width: number | null, compact: boolean): boolean {
  return width === null ? compact : width < NARROW_BELOW;
}

export type DotTone = "accent" | "success" | "warning" | "danger" | "muted";

const bold = "600" as const;

/** The look for one theme, platform and width. The screen makes it once and shares it through LookProvider. */
export function makeLook(theme: PluginTheme, layout: { compact: boolean; platform: Platform }, width: number | null) {
  const c = theme.colors;
  const narrow = isNarrow(width, layout.compact);
  const touchMin = layout.platform === "web" ? TOUCH_MIN.desktop : TOUCH_MIN.mobile;
  const pressable = { minHeight: touchMin, justifyContent: "center" as const };
  const button = { ...pressable, alignItems: "center" as const, alignSelf: "flex-start" as const, paddingHorizontal: SPACE.l, paddingVertical: SPACE.s, borderRadius: RADIUS.m };
  const columnBox = { minWidth: 0, padding: narrow ? SPACE.l : SPACE.xl, gap: SPACE.m };
  const styles = {
    screen: { flex: 1, backgroundColor: c.surface0 },
    content: { padding: narrow ? SPACE.l : SPACE.xl, gap: SPACE.m },
    header: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, justifyContent: "space-between" as const, gap: SPACE.s },
    title: { color: c.foreground, fontSize: TEXT.heading, fontWeight: bold },
    statusLine: { color: c.foregroundMuted, fontSize: TEXT.s },

    // UI-19: the one solid primary of a view is drawn in the theme's foreground (near-black in light, near-white in dark), never the accent.
    buttonPrimary: { ...button, backgroundColor: c.foreground },
    buttonPrimaryText: { color: c.surface0, fontSize: TEXT.m, fontWeight: bold },
    buttonSecondary: { ...button, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1 },
    buttonSecondaryText: { color: c.foreground, fontSize: TEXT.m },
    buttonQuiet: { ...button, paddingHorizontal: SPACE.s },
    buttonQuietText: { color: c.accent, fontSize: TEXT.m },
    disabled: { opacity: 0.5 },

    row: { ...pressable, flexDirection: "row" as const, alignItems: "center" as const, gap: SPACE.m, paddingHorizontal: SPACE.m, paddingVertical: SPACE.s, borderRadius: RADIUS.m },
    rowSelected: { backgroundColor: c.surface2 },
    rowBody: { flex: 1, gap: SPACE.xs },
    rowTitle: { color: c.foreground, fontSize: TEXT.body },
    rowSubtitle: { color: c.foregroundMuted, fontSize: TEXT.s },
    rowMeta: { color: c.foregroundMuted, fontSize: TEXT.xs },

    chip: { ...pressable, flexDirection: "row" as const, alignItems: "center" as const, gap: SPACE.xs, paddingHorizontal: SPACE.m, borderRadius: RADIUS.l, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1 },
    chipSelected: { borderColor: c.foreground, backgroundColor: c.foreground },
    chipText: { color: c.foreground, fontSize: TEXT.s },
    chipTextSelected: { color: c.surface0, fontSize: TEXT.s },

    dot: { width: 12, height: 12, borderRadius: RADIUS.s },
    dotColors: { accent: c.accent, success: c.statusSuccess, warning: c.statusWarning, danger: c.statusDanger, muted: c.foregroundMuted } satisfies Record<DotTone, string>,

    sectionHeader: { flexDirection: "row" as const, alignItems: "center" as const, justifyContent: "space-between" as const, gap: SPACE.s, paddingVertical: SPACE.s },
    sectionTitle: { color: c.foreground, fontSize: TEXT.title, fontWeight: bold },
    sectionCount: { color: c.foregroundMuted, fontSize: TEXT.m },
    // UI-19: a section label is small grey capitals with its count ("NEEDS YOU · 3"); sectionTitle stays for big headings.
    sectionLabel: { color: c.foregroundMuted, fontSize: TEXT.xs, fontWeight: bold, letterSpacing: 0.6 },
    heading: { color: c.foreground, fontSize: TEXT.heading, fontWeight: bold },

    // UI-19: the tabs are a segmented bar; the chosen segment is raised on the screen's surface.
    tabs: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignSelf: "flex-start" as const, gap: SPACE.xs, padding: SPACE.xs, borderRadius: RADIUS.m, backgroundColor: c.surface2 },
    tab: { ...pressable, paddingHorizontal: SPACE.m, borderRadius: RADIUS.s, borderWidth: 1, borderColor: c.surface2 },
    tabSelected: { backgroundColor: c.surface0, borderColor: c.border },
    tabText: { color: c.foregroundMuted, fontSize: TEXT.s },
    tabTextSelected: { color: c.foreground, fontSize: TEXT.s, fontWeight: bold },
    // UI-25: the frame row holds the tabs and, at its right, the status beside them.
    frame: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, justifyContent: "space-between" as const, gap: SPACE.m },
    tabStatus: { ...pressable, flexDirection: "row" as const, alignItems: "center" as const, gap: SPACE.s, paddingHorizontal: SPACE.s },
    tabStatusText: { color: c.foregroundMuted, fontSize: TEXT.s },
    tabStatusDot: { width: 8, height: 8, borderRadius: RADIUS.s },

    // UI-19: side-by-side columns with a thin divider; on a narrow window they stack with a thin rule between.
    columns: { flexDirection: narrow ? ("column" as const) : ("row" as const), alignItems: "stretch" as const },
    columnDivider: narrow ? { height: 1, alignSelf: "stretch" as const, backgroundColor: c.border } : { width: 1, alignSelf: "stretch" as const, backgroundColor: c.border },
    // T-0157: a column's padding and gap; column takes the rest of the row, a fixed column adds fixedColumnStyle.
    columnBox,
    column: { flex: 1, ...columnBox },
    // UI-19: reading text sits in a column of readable width.
    readingColumn: { width: "100%" as const, maxWidth: READING_WIDTH, gap: SPACE.m },

    toast: { position: "absolute" as const, left: SPACE.l, right: SPACE.l, bottom: SPACE.l, flexDirection: "row" as const, alignItems: "center" as const, gap: SPACE.m, padding: SPACE.m, borderRadius: RADIUS.m, backgroundColor: c.foreground },
    toastText: { flex: 1, color: c.surface0, fontSize: TEXT.m },
    toastAction: { ...pressable, paddingHorizontal: SPACE.s },
    toastActionText: { color: c.surface0, fontSize: TEXT.m, fontWeight: bold },

    skeletonRow: { height: touchMin, justifyContent: "center" as const, gap: SPACE.xs, paddingHorizontal: SPACE.m, borderRadius: RADIUS.m, backgroundColor: c.surface1 },
    skeletonLine: { height: 10, width: "60%" as const, borderRadius: RADIUS.s, backgroundColor: c.surface2 },
    skeletonList: { gap: SPACE.s },

    empty: { alignItems: "center" as const, gap: SPACE.s, padding: SPACE.xl },
    emptyTitle: { color: c.foreground, fontSize: TEXT.body, fontWeight: bold, textAlign: "center" as const },
    emptyBody: { color: c.foregroundMuted, fontSize: TEXT.m, textAlign: "center" as const },
  };
  return { colors: c, narrow, touchMin, styles };
}

export type Look = ReturnType<typeof makeLook>;

/**
 * UI-19, T-0157: a side column that keeps its width. No flex shorthand: react-native-web passes a zero
 * shorthand through as CSS "0 1 0%", whose zero basis beat the width and squeezed the column to a sliver.
 */
export function fixedColumnStyle(width: number) {
  return { flexGrow: 0, flexShrink: 0, flexBasis: width, width };
}

/** UI-19, UI-17: a column's style; a fixed width on a wide window, else the column that takes the rest (stacked when narrow). */
export function columnStyle(look: Look, width?: number) {
  if (width === undefined || look.narrow) return look.styles.column;
  return { ...look.styles.columnBox, ...fixedColumnStyle(width) };
}

/** UI-19: a section label's words, small capitals with their count: "NEEDS YOU · 3". */
export function sectionLabelText(title: string, count?: number): string {
  return title.toUpperCase() + (count !== undefined ? " · " + count : "");
}

/**
 * The style object the panels moved in unchanged take (RunViewStyles and its widenings), drawn from the look,
 * until each panel's restyle ticket moves it onto the shared components.
 */
export function panelStyles(look: Look) {
  const c = look.colors;
  return {
    heading: { color: c.foreground, fontSize: TEXT.body, fontWeight: bold },
    title: { color: c.foreground, fontSize: TEXT.heading, fontWeight: bold },
    text: { color: c.foreground },
    muted: { color: c.foregroundMuted },
    button: { padding: SPACE.m, alignSelf: "flex-start" as const, borderRadius: RADIUS.m, backgroundColor: c.foreground },
    buttonText: { color: c.surface0 },
    card: { padding: SPACE.m, gap: SPACE.s, borderWidth: 1, borderRadius: RADIUS.m, borderColor: c.border, backgroundColor: c.surface1 },
    input: { padding: SPACE.s, borderWidth: 1, borderColor: c.border, color: c.foreground },
  };
}
