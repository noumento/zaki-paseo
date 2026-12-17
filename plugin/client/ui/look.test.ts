// BT-5c/T-0129 (UI-17): one look. Colours come only from the plugin theme, sizes only from Part I's
// look parameters, touch targets are 44 px on mobile, and a narrow window is under 720 px.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginTheme } from "@getpaseo/plugin";
import { describe, expect, it } from "vitest";
import { columnStyle, fixedColumnStyle, isNarrow, makeLook, NARROW_BELOW, panelStyles, RADIUS, sectionLabelText, SPACE, TEXT, UNDO_WINDOW_MS } from "./look";

const UI_DIR = dirname(fileURLToPath(import.meta.url));
const SCREEN = join(UI_DIR, "..", "zaki-screen.tsx");
const CLIENT_DIR = join(UI_DIR, "..");
const COMPONENTS = join(UI_DIR, "components.tsx");

/** A theme whose 11 colours are sentinels no literal colour can equal. */
const SENTINEL_THEME: PluginTheme = {
  colors: {
    surface0: "sentinel-surface0",
    surface1: "sentinel-surface1",
    surface2: "sentinel-surface2",
    border: "sentinel-border",
    foreground: "sentinel-foreground",
    foregroundMuted: "sentinel-foregroundMuted",
    accent: "sentinel-accent",
    accentForeground: "sentinel-accentForeground",
    statusSuccess: "sentinel-statusSuccess",
    statusWarning: "sentinel-statusWarning",
    statusDanger: "sentinel-statusDanger",
  },
};
const SENTINELS = new Set(Object.values(SENTINEL_THEME.colors));

/** Walks a style tree and returns every [path, value] leaf. */
function leaves(value: unknown, path = ""): [string, unknown][] {
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, inner]) => leaves(inner, path === "" ? key : path + "." + key));
  }
  return [[path, value]];
}

/** Colour leaves (any path naming a colour) and the ones that are not a theme colour. */
function colourCheck(styles: unknown): { checked: number; foreign: string[] } {
  const colour = leaves(styles).filter(([path]) => /colou?r/i.test(path));
  return { checked: colour.length, foreign: colour.filter(([, value]) => !SENTINELS.has(value as string)).map(([path]) => path) };
}

const SIZE_SCALES: [RegExp, readonly number[]][] = [
  [/(^|\.)(padding|margin)(Horizontal|Vertical|Top|Bottom|Left|Right)?$|(^|\.)(gap|rowGap|columnGap)$/, Object.values(SPACE)],
  [/(^|\.)border(TopLeft|TopRight|BottomLeft|BottomRight)?Radius$/, Object.values(RADIUS)],
  [/(^|\.)fontSize$/, Object.values(TEXT)],
];

/** Size leaves (spacing, radius, text size) and the ones off their Part I scale. */
function sizeCheck(styles: unknown): { checked: number; offScale: string[] } {
  let checked = 0;
  const offScale: string[] = [];
  for (const [path, value] of leaves(styles)) {
    const scale = SIZE_SCALES.find(([pattern]) => pattern.test(path));
    if (scale === undefined) continue;
    checked += 1;
    if (!scale[1].includes(value as number)) offScale.push(path);
  }
  return { checked, offScale };
}

/** Literal colours in source text: hex, rgb/hsl calls, and quoted CSS colour names. */
function literalColours(text: string): string[] {
  const pattern = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(|["'`](?:white|black|red|green|blue|gray|grey|transparent|yellow|orange|purple|pink|silver)["'`]/g;
  return [...text.matchAll(pattern)].map((match) => match[0]);
}

const desktop = makeLook(SENTINEL_THEME, { compact: false, platform: "web" }, 1200);

describe("look (UI-17)", () => {
  it("look maps every colour to a theme colour when made from a sentinel theme", () => {
    // Matcher control: one offender per shape (flat, nested under a colour-named key) and one theme colour.
    const planted = { a: { color: "#fff" }, dotColors: { x: "red" }, b: { backgroundColor: "sentinel-accent" } };
    const look = colourCheck(desktop.styles);
    const panels = colourCheck(panelStyles(desktop));
    expect([colourCheck(planted), look.checked > 20, look.foreign, panels.checked > 5, panels.foreign]).toEqual([
      { checked: 3, foreign: ["a.color", "dotColors.x"] },
      true,
      [],
      true,
      [],
    ]);
  });

  it("ui folder holds no literal colour when its sources are swept", () => {
    const files = readdirSync(UI_DIR).filter((name) => /\.(ts|tsx)$/.test(name) && !name.endsWith(".test.ts"));
    const offenders = [...files.map((name) => join(UI_DIR, name)), SCREEN].filter((file) => literalColours(readFileSync(file, "utf8")).length > 0);
    // Matcher controls: each class of offender is flagged; near-misses are cleared.
    expect([
      literalColours(`color: "#fff"; b: '#A1B2C3'; c: rgb(0,0,0); d: rgba (1,2,3,0.5); e: hsl(1,2%,3%); f: "white"; g: 'transparent'`),
      literalColours(`id "#1"; theme.colors.accent; "a red flag"; colors.statusDanger; whitespace`),
      files.includes("components.tsx") && files.includes("look.ts"),
      offenders,
    ]).toEqual([['#fff', "#A1B2C3", "rgb(", "rgba (", "hsl(", '"white"', "'transparent'"], [], true, []]);
  });

  it("look values equal Part I's parameters and every size in the styles is on the scale when the look is made", () => {
    // Matcher control: one off-scale value per scale, one on-scale value.
    const planted = { x: { padding: 5, borderRadius: 8, fontSize: 16, gap: 12 } };
    const look = sizeCheck(desktop.styles);
    const panels = sizeCheck(panelStyles(desktop));
    expect([
      Object.values(SPACE),
      Object.values(RADIUS),
      Object.values(TEXT),
      UNDO_WINDOW_MS,
      NARROW_BELOW,
      (["ios", "android", "web"] as const).map((platform) => makeLook(SENTINEL_THEME, { compact: true, platform }, null).touchMin),
      sizeCheck(planted),
      look.checked > 20,
      look.offScale,
      panels.checked > 5,
      panels.offScale,
    ]).toEqual([
      [4, 8, 12, 16, 24, 32],
      [6, 10, 14],
      [12, 13, 14, 15, 18, 22, 28],
      5000,
      720,
      [44, 44, 32],
      { checked: 4, offScale: ["x.padding", "x.borderRadius", "x.fontSize"] },
      true,
      [],
      true,
      [],
    ]);
  });

  it("primary button and selected chip are drawn in the theme's foreground with surface text, never the accent, in every theme (UI-19)", () => {
    // A second theme with foreground and surface swapped (a dark theme's shape): the primary follows it.
    const dark: PluginTheme = { colors: { ...SENTINEL_THEME.colors, foreground: "sentinel-surface0", surface0: "sentinel-foreground" } };
    const drawn = (theme: PluginTheme) => {
      const look = makeLook(theme, { compact: false, platform: "web" }, 1200);
      const panel = panelStyles(look);
      return [
        look.styles.buttonPrimary.backgroundColor,
        look.styles.buttonPrimaryText.color,
        look.styles.chipSelected.backgroundColor,
        look.styles.chipTextSelected.color,
        panel.button.backgroundColor,
        panel.buttonText.color,
      ];
    };
    const light = ["sentinel-foreground", "sentinel-surface0", "sentinel-foreground", "sentinel-surface0", "sentinel-foreground", "sentinel-surface0"];
    expect([drawn(SENTINEL_THEME), drawn(dark)]).toEqual([light, light.map((value) => (value === "sentinel-foreground" ? "sentinel-surface0" : "sentinel-foreground"))]);
  });

  it("sectionLabelText is the title in capitals with its count when a count is given (UI-19)", () => {
    expect([sectionLabelText("Needs you", 3), sectionLabelText("Zaki is on it", 0), sectionLabelText("Timeline")]).toEqual(["NEEDS YOU · 3", "ZAKI IS ON IT · 0", "TIMELINE"]);
  });

  it("isNarrow is true under 720 px and false from 720 when a width is measured, and follows compact before it is", () => {
    expect([isNarrow(719, false), isNarrow(720, true), isNarrow(0, false), isNarrow(null, true), isNarrow(null, false)]).toEqual([true, false, true, true, false]);
  });
});

/** Every non-test .ts and .tsx file under a folder, depth first. */
function clientSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return clientSources(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** A style literal setting the flex shorthand to zero, which react-native-web emits as CSS "flex: 0 1 0%". */
const FLEX_ZERO = /\bflex:\s*0(?![.\d])/;

describe("fixed-width columns (UI-19, UI-17, T-0157)", () => {
  const narrowLook = makeLook(SENTINEL_THEME, { compact: false, platform: "web" }, 400);

  it("fixedColumnStyle is exactly no grow, no shrink and a basis and width equal to the width, with no flex key, when a width is given", () => {
    expect([fixedColumnStyle(240), fixedColumnStyle(300)]).toStrictEqual([
      { flexGrow: 0, flexShrink: 0, flexBasis: 240, width: 240 },
      { flexGrow: 0, flexShrink: 0, flexBasis: 300, width: 300 },
    ]);
  });

  it("columnStyle is the column box plus the fixed style, with no flex key, when the window is wide and a width is given", () => {
    const style = columnStyle(desktop, 300);
    expect([style, "flex" in style]).toStrictEqual([{ minWidth: 0, padding: SPACE.xl, gap: SPACE.m, flexGrow: 0, flexShrink: 0, flexBasis: 300, width: 300 }, false]);
  });

  it("columnStyle is the plain column style when the window is narrow or no width is given", () => {
    expect([columnStyle(narrowLook, 300) === narrowLook.styles.column, columnStyle(desktop) === desktop.styles.column, narrowLook.narrow, desktop.narrow]).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it("Column builds its style only through columnStyle and no client source sets the flex shorthand to zero when the client folder is swept", () => {
    const column = /export function Column\(props[\s\S]*?\n}\n/.exec(readFileSync(COMPONENTS, "utf8"))?.[0] ?? "";
    const files = clientSources(CLIENT_DIR);
    const offenders = files.filter((file) => FLEX_ZERO.test(readFileSync(file, "utf8")));
    // Matcher controls: the old Column line is flagged; grow, the flex-1 shorthand and a fraction are cleared.
    expect([
      FLEX_ZERO.test("[styles.column, { flex: 0, width: props.width }]"),
      ["flexGrow: 0", "flexShrink: 0", "flex: 1", "flex: 0.5", "flex: 10"].filter((text) => FLEX_ZERO.test(text)),
      column.includes("columnStyle(") && column.includes("<View"),
      files.length > 20 && files.includes(COMPONENTS) && files.includes(join(CLIENT_DIR, "status-view.tsx")),
      offenders,
    ]).toEqual([true, [], true, true, []]);
  });
});
