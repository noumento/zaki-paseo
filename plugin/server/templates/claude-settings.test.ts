import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CLAUDE_SETTINGS_V1_CONTENT } from "./claude-settings-v1.fixture";
import { CLAUDE_SETTINGS_V2_CONTENT } from "./claude-settings-v2.fixture";
import { CLAUDE_SETTINGS_V3_CONTENT } from "./claude-settings-v3.fixture";
import { CLAUDE_SETTINGS_V4_CONTENT } from "./claude-settings-v4.fixture";
import { CLAUDE_SETTINGS_V5_CONTENT } from "./claude-settings-v5.fixture";
import { CLAUDE_SETTINGS_V6_CONTENT } from "./claude-settings-v6.fixture";
import {
  anyCase,
  CLAUDE_SETTINGS_BODY,
  CLAUDE_SETTINGS_PATH,
  CLAUDE_SETTINGS_VERSION,
  FILE_EDIT_DENIES,
  INSTRUCTION_FILE_NAMES,
  NOTION_DENIED_TOOLS,
} from "./claude-settings";
import { TEMPLATES } from "./registry";

interface ParsedSettings {
  permissions: { allow: string[]; deny: string[] };
  env: Record<string, string>;
}

// SRC-1 (BT-5b/T-0123): the version 3 body is byte-equal to the one at base commit 4d342b2, when the Notion rules
// came from the source registry; computed from that commit's CLAUDE_SETTINGS_BODY, not from this module.
const BASE_BODY_SHA256 = "5aecb9cf0744bf25c9ff9f70351f16fe351cac9fa00986a93c709caecbb84318";

// The file setup writes: the body plus the registry's version marker.
const registered = TEMPLATES.files.find((file) => file.path === CLAUDE_SETTINGS_PATH);
const parsed = JSON.parse(registered?.content ?? "{}") as ParsedSettings;

const EXPECTED_ALLOW = [
  "mcp__claude_ai_Notion__notion-search",
  "mcp__claude_ai_Notion__notion-fetch",
  "Edit(/sources/**)",
  "ToolSearch",
  "Skill(gather)",
];

// FLD-9 (T-0054 rulings R1, R2): the instruction-file names at any depth, each with an any-case
// twin; .claude/ at the top and at any depth, each with an any-case twin; state/, log.md and
// ontology.md at the top. Nothing under wiki/, index.md, know-how/, tasks/, projects/ or sources/.
// T-0066: each instruction name and .claude/ also with a trailing "*", because Windows drops the
// trailing dots and spaces of a name it saves.
const EXPECTED_FILE_DENIES = [
  "Edit(CLAUDE.md)",
  "Edit([Cc][Ll][Aa][Uu][Dd][Ee].[Mm][Dd])",
  "Edit(AGENTS.md)",
  "Edit([Aa][Gg][Ee][Nn][Tt][Ss].[Mm][Dd])",
  "Edit(CLAUDE.local.md)",
  "Edit([Cc][Ll][Aa][Uu][Dd][Ee].[Ll][Oo][Cc][Aa][Ll].[Mm][Dd])",
  "Edit(CLAUDE.md*)",
  "Edit([Cc][Ll][Aa][Uu][Dd][Ee].[Mm][Dd]*)",
  "Edit(AGENTS.md*)",
  "Edit([Aa][Gg][Ee][Nn][Tt][Ss].[Mm][Dd]*)",
  "Edit(CLAUDE.local.md*)",
  "Edit([Cc][Ll][Aa][Uu][Dd][Ee].[Ll][Oo][Cc][Aa][Ll].[Mm][Dd]*)",
  "Edit(/.claude/**)",
  "Edit(/.[Cc][Ll][Aa][Uu][Dd][Ee]/**)",
  "Edit(.claude/**)",
  "Edit(**/.[Cc][Ll][Aa][Uu][Dd][Ee]/**)",
  "Edit(/.claude*/**)",
  "Edit(**/.claude*/**)",
  "Edit(**/.[Cc][Ll][Aa][Uu][Dd][Ee]*/**)",
  "Edit(/state/**)",
  // EPI-4 (BT-5f/T-0190): only the plugin writes episodes.
  "Edit(/episodes/**)",
  // TTY-1 (BT-5g/T-0203): only the plugin writes task type pages and his addresses file. Each twin puts the k and
  // s of the names inside a "*", so the Kelvin sign (U+212A) and the long s (U+017F), which macOS reads as k and s,
  // match too (red-team rt1 SHOULD-1); its other parts are case classes with a trailing "*" for Windows' dropped
  // trailing dots and spaces.
  "Edit(/know-how/task-types/**)",
  "Edit(/*[Nn][Oo][Ww]-[Hh][Oo][Ww]*/[Tt][Aa]*-[Tt][Yy][Pp][Ee]*/**)",
  "Edit(/know-how/me.md)",
  "Edit(/*[Nn][Oo][Ww]-[Hh][Oo][Ww]*/[Mm][Ee].[Mm][Dd]*)",
  // LRN-5, STY-1 (BT-5h/T-0222): only the plugin writes skill versions and his style files, with T-0203's twin shapes.
  "Edit(/know-how/skills/**)",
  "Edit(/*[Nn][Oo][Ww]-[Hh][Oo][Ww]*/*[Ll][Ll]*/**)",
  "Edit(/know-how/style.md)",
  "Edit(/*[Nn][Oo][Ww]-[Hh][Oo][Ww]*/*[Tt][Yy][Ll][Ee].[Mm][Dd]*)",
  "Edit(/know-how/style/**)",
  "Edit(/*[Nn][Oo][Ww]-[Hh][Oo][Ww]*/*[Tt][Yy][Ll][Ee]*/**)",
  "Edit(/log.md)",
  "Edit(/ontology.md)",
];

// The SHA-256 of the version 1 file, read from the bytes setup wrote at commit 85e106f.
const V1_SHA256 = "cb12e5dfa7e5da9eb32d8a3d235970ba098a42dfbbf7878fade4051c1900acae";

// The SHA-256 of the version 2 file, read by shasum from the bytes the registry built at commit 805f795.
const V2_SHA256 = "6bf061230e101d88db03f4d06224fd65bb0180c1e0154f0b19dd865db244d73d";

// The SHA-256 of the version 3 file, read by shasum from the bytes the registry built at commit 8ed033a (BT-5f/T-0190).
const V3_SHA256 = "1834fc335ab6acd45435e7d1df304e04108875dbc5e8087ac699ef199e4581d9";

// The SHA-256 of the version 4 file, read by shasum from the bytes the registry built at commit 67711b0 (BT-5g/T-0203).
const V4_SHA256 = "6998ce2fd4aaa4cbba8b94fe86987d342f8134843e8ba50c2e2040a92d54730c";

// The SHA-256 of the version 5 file, read by shasum from the bytes the registry built at commit 064cb23 (BT-5h/T-0222).
const V5_SHA256 = "d5cd1dcb6717ba4104a1cbaec3d84f6140899fa1daea872a353759e3f97c6769";

// The SHA-256 of the version 6 file, read by shasum from the bytes the registry built at commit 0cb5a48 (BT-5i/T-0273).
const V6_SHA256 = "ba4714d79ebf7c406e20e8664308f680af626093216600eea4fc35f8321832c1";

// TRU-5 (BT-5i/T-0273): the four tools that run without asking and reach past the folder (his other Claude Code
// sessions, his cloud scheduled tasks, his notifications), typed out here rather than taken from the module.
const OUTSIDE_REACH = ["ListAgents", "SendMessage", "RemoteTrigger", "PushNotification"];

// TTY-1 (BT-5g/T-0203): the know-how rules, the only denies under an entry the brain or the user owns.
const KNOW_HOW_DENIES = [
  "Edit(/know-how/task-types/**)",
  "Edit(/*[Nn][Oo][Ww]-[Hh][Oo][Ww]*/[Tt][Aa]*-[Tt][Yy][Pp][Ee]*/**)",
  "Edit(/know-how/me.md)",
  "Edit(/*[Nn][Oo][Ww]-[Hh][Oo][Ww]*/[Mm][Ee].[Mm][Dd]*)",
];

// LRN-5, STY-1 (BT-5h/T-0222): the skill and style rules, each with its twin. s, k and i sit inside a "*" (the long s,
// the Kelvin sign, and the dotless i and dotted capital I, red-team rt1 S1), so the skills twin also covers any folder
// under know-how/ whose name holds "ll", and the style twins any name holding "tyle" (the over-deny the orchestrator
// accepted, Q5 and the rt1 ruling).
const SKILL_STYLE_DENIES = [
  "Edit(/know-how/skills/**)",
  "Edit(/*[Nn][Oo][Ww]-[Hh][Oo][Ww]*/*[Ll][Ll]*/**)",
  "Edit(/know-how/style.md)",
  "Edit(/*[Nn][Oo][Ww]-[Hh][Oo][Ww]*/*[Tt][Yy][Ll][Ee].[Mm][Dd]*)",
  "Edit(/know-how/style/**)",
  "Edit(/*[Nn][Oo][Ww]-[Hh][Oo][Ww]*/*[Tt][Yy][Ll][Ee]*/**)",
];

/** The body of a settings file: its permissions only, as the template module writes it. */
function bodyOf(content: string): string {
  return JSON.stringify({ permissions: (JSON.parse(content) as ParsedSettings).permissions }, null, 2) + "\n";
}

// The pattern inside Edit(...) for each deny that names a folder entry the brain or the user owns.
const UNDENIED_ENTRY = /(^|[/(])(wiki|index\.md|know-how|tasks|projects|sources)([/)]|$)/;

/** Reads an any-case twin as a regular expression: its only special characters are [..] classes. */
function twinMatches(twin: string, name: string): boolean {
  return new RegExp("^" + twin.replace(/\./g, "\\.") + "$").test(name);
}

/**
 * Reads the pattern inside Edit(...) the way gitignore does, for the forms these rules use: "[..]"
 * classes, a literal ".", "*" within one path segment, a leading "**\/" for any depth, a leading "/"
 * for the top and a trailing "/**" for everything below. A pattern with no slash is matched against
 * each segment of the path, so a bare name matches at any depth. A re-implementation: the T-0066
 * measurement with git and the in-app walk are the proof that Claude Code reads the rules the same.
 */
function ruleMatches(rule: string, rel: string): boolean {
  const pattern = rule.slice("Edit(".length, -1);
  const toRegex = (glob: string) =>
    glob
      .split(/(\[[^\]]*\]|\*\*\/|\/\*\*|\*)/)
      .map((part) => {
        if (part === "**/") return "(?:.*/)?";
        if (part === "/**") return "/.*";
        if (part === "*") return "[^/]*";
        if (part.startsWith("[")) return part;
        return part.replace(/[.+?^${}()|\\]/g, "\\$&");
      })
      .join("");
  if (!pattern.includes("/")) return rel.split("/").some((segment) => new RegExp("^" + toRegex(pattern) + "$").test(segment));
  return new RegExp("^" + toRegex(pattern.replace(/^\//, "")) + "$").test(rel);
}

/** The FILE_EDIT_DENIES rules that match a path. */
function denying(rel: string): string[] {
  return FILE_EDIT_DENIES.filter((rule) => ruleMatches(rule, rel));
}

/** Each way Windows saves as the name itself: a trailing dot, space, both, two dots, a stream name. */
function windowsStripped(name: string): string[] {
  return [name + ".", name + " ", name + ". .", name + "..", name + "::$DATA"];
}

// Copied by hand from the tool list a Paseo session showed for the Notion connector (BT-1/T-0002).
// Independent of claude-settings.ts on purpose: the template must account for every one of them. Moved here from
// shared/sources.test.ts when BT-5b/T-0123 deleted the source registry (SRC-1).
const MEASURED_NOTION_TOOLS = [
  "notion-calendar-cancel-events",
  "notion-calendar-create-events",
  "notion-calendar-list-calendar-resources",
  "notion-calendar-list-calendars",
  "notion-calendar-list-contacts",
  "notion-calendar-list-coworkers-events",
  "notion-calendar-list-events",
  "notion-calendar-update-events",
  "notion-complete-mcp-setup",
  "notion-convert-page-to-skill",
  "notion-convert-to-meetings-database",
  "notion-create-attachment",
  "notion-create-comment",
  "notion-create-database",
  "notion-create-file-upload",
  "notion-create-folder",
  "notion-create-meeting-note",
  "notion-create-pages",
  "notion-create-suggested-edit",
  "notion-create-view",
  "notion-delete-comment",
  "notion-delete-databases",
  "notion-delete-pages",
  "notion-download-attachment",
  "notion-download-skill",
  "notion-duplicate-page",
  "notion-fetch",
  "notion-get-async-task",
  "notion-get-comments",
  "notion-get-enabled-skills",
  "notion-get-file-download-urls",
  "notion-get-groups",
  "notion-get-self",
  "notion-get-session-status",
  "notion-get-setup-guide",
  "notion-get-sidebar-tabs",
  "notion-get-suggested-edit",
  "notion-get-teams",
  "notion-get-tool-access",
  "notion-get-users",
  "notion-get-version-changes",
  "notion-link-meeting-note-to-calendar-event",
  "notion-list-favorite-pages",
  "notion-list-page-backlinks",
  "notion-list-private-pages",
  "notion-list-recent-pages",
  "notion-list-session-events",
  "notion-memory-search",
  "notion-move-pages",
  "notion-query-data-sources",
  "notion-query-meeting-notes",
  "notion-query-multiple-data-sources",
  "notion-query-sessions",
  "notion-read-session-event",
  "notion-resolve-suggested-edit",
  "notion-restore-pages",
  "notion-restore-version",
  "notion-search",
  "notion-search-agents",
  "notion-search-sessions",
  "notion-send-message-to-session",
  "notion-set-comment-reaction",
  "notion-set-discussion-resolved",
  "notion-spawn-session",
  "notion-stop-session",
  "notion-update-comment",
  "notion-update-data-source",
  "notion-update-folder",
  "notion-update-page",
  "notion-update-page-favorites",
  "notion-update-sidebar-tabs",
  "notion-update-skill-settings",
  "notion-update-view",
  "notion-upload-skill",
  "notion-view-version",
  "notion-wait-session",
];

const NOTION_PREFIX = "mcp__claude_ai_Notion__";
const notionToolsIn = (rules: readonly string[]) => rules.filter((rule) => rule.startsWith(NOTION_PREFIX)).map((rule) => rule.slice(NOTION_PREFIX.length));

describe("the settings template keeps its Notion rules byte for byte (SRC-1)", () => {
  it("the template allows exactly Notion's two read tools and denies every other measured Notion tool", () => {
    expect([notionToolsIn(parsed.permissions.allow), [...notionToolsIn(parsed.permissions.deny)].sort()]).toEqual([
      ["notion-search", "notion-fetch"],
      MEASURED_NOTION_TOOLS.filter((tool) => tool !== "notion-search" && tool !== "notion-fetch").sort(),
    ]);
  });

  it("the template's allowed and denied Notion tools are disjoint and cover the 76 measured tools exactly once", () => {
    const combined = [...notionToolsIn(parsed.permissions.allow), ...notionToolsIn(parsed.permissions.deny)];
    expect([new Set(combined).size === combined.length, [...combined].sort(), MEASURED_NOTION_TOOLS.length]).toEqual([true, [...MEASURED_NOTION_TOOLS].sort(), 76]);
  });

  it("the version 3 file's body is byte-equal to the base commit's body", () => {
    expect(createHash("sha256").update(bodyOf(CLAUDE_SETTINGS_V3_CONTENT), "utf8").digest("hex")).toBe(BASE_BODY_SHA256);
  });

  it("the version 4 file is the version 3 body with only the episodes deny added after state/ (EPI-4, FLD-2)", () => {
    const v3 = JSON.parse(CLAUDE_SETTINGS_V3_CONTENT) as ParsedSettings;
    const deny = [...v3.permissions.deny];
    deny.splice(deny.indexOf("Edit(/state/**)") + 1, 0, "Edit(/episodes/**)");
    expect([v3.permissions.deny.includes("Edit(/state/**)"), bodyOf(CLAUDE_SETTINGS_V4_CONTENT)]).toEqual([
      true,
      JSON.stringify({ permissions: { allow: v3.permissions.allow, deny } }, null, 2) + "\n",
    ]);
  });

  it("the version 5 file is the version 4 body with only the four know-how denies added after episodes/ (TTY-1, FLD-2)", () => {
    const v4 = JSON.parse(CLAUDE_SETTINGS_V4_CONTENT) as ParsedSettings;
    const deny = [...v4.permissions.deny];
    deny.splice(deny.indexOf("Edit(/episodes/**)") + 1, 0, ...KNOW_HOW_DENIES);
    expect([v4.permissions.deny.includes("Edit(/episodes/**)"), bodyOf(CLAUDE_SETTINGS_V5_CONTENT)]).toEqual([
      true,
      JSON.stringify({ permissions: { allow: v4.permissions.allow, deny } }, null, 2) + "\n",
    ]);
  });

  it("the version 6 file is the version 5 body with only the six skill and style denies added after the me.md twin (LRN-5, STY-1)", () => {
    const v5 = JSON.parse(CLAUDE_SETTINGS_V5_CONTENT) as ParsedSettings;
    const deny = [...v5.permissions.deny];
    deny.splice(deny.indexOf(KNOW_HOW_DENIES[3]) + 1, 0, ...SKILL_STYLE_DENIES);
    expect([v5.permissions.deny.includes(KNOW_HOW_DENIES[3]), bodyOf(CLAUDE_SETTINGS_V6_CONTENT)]).toEqual([
      true,
      JSON.stringify({ permissions: { allow: v5.permissions.allow, deny } }, null, 2) + "\n",
    ]);
  });

  it("CLAUDE_SETTINGS_BODY is the version 6 body with only the four outside-reach tools added after WebSearch (TRU-5, BT-5i/T-0273)", () => {
    const v6 = JSON.parse(CLAUDE_SETTINGS_V6_CONTENT) as ParsedSettings;
    const deny = [...v6.permissions.deny];
    deny.splice(deny.indexOf("WebSearch") + 1, 0, ...OUTSIDE_REACH);
    expect([v6.permissions.deny.includes("WebSearch"), CLAUDE_SETTINGS_BODY]).toEqual([
      true,
      JSON.stringify({ permissions: { allow: v6.permissions.allow, deny } }, null, 2) + "\n",
    ]);
  });
});

describe("Claude Code permission template (FLD-9, GTH-1, GTH-5)", () => {
  it("CLAUDE_SETTINGS_PATH is the Zaki folder's project settings file at version 7", () => {
    expect([CLAUDE_SETTINGS_PATH, CLAUDE_SETTINGS_VERSION]).toEqual([".claude/settings.json", 7]);
  });

  it("CLAUDE_SETTINGS_BODY holds only the permissions, leaving the version marker to the registry", () => {
    expect(Object.keys(JSON.parse(CLAUDE_SETTINGS_BODY))).toEqual(["permissions"]);
    expect(registered?.version).toBe(CLAUDE_SETTINGS_VERSION);
  });

  it("the registered settings file holds only permissions and the version 7 marker when parsed", () => {
    expect(Object.keys(parsed)).toEqual(["permissions", "env"]);
    expect(parsed.env).toEqual({ ZAKI_TEMPLATE_VERSION: "7" });
    expect(Object.keys(parsed.permissions)).toEqual(["allow", "deny"]);
  });

  it("CLAUDE_SETTINGS_BODY allows exactly the read tools, writes under sources/, ToolSearch and the gather skill", () => {
    expect(parsed.permissions.allow).toEqual(EXPECTED_ALLOW);
  });

  it("CLAUDE_SETTINGS_BODY denies every other Notion tool by exact name, the shell, web access and the FLD-9 file rules", () => {
    expect(parsed.permissions.deny).toEqual([
      ...NOTION_DENIED_TOOLS.map((tool) => "mcp__claude_ai_Notion__" + tool),
      "Bash",
      "PowerShell",
      "WebFetch",
      "WebSearch",
      ...OUTSIDE_REACH,
      ...EXPECTED_FILE_DENIES,
    ]);
    expect(FILE_EDIT_DENIES).toEqual(EXPECTED_FILE_DENIES);
  });

  it("CLAUDE_SETTINGS_BODY denies each of the four outside-reach tools exactly once and allows none of them (TRU-5, BT-5i/T-0273)", () => {
    expect([
      OUTSIDE_REACH.map((tool) => [tool, parsed.permissions.deny.filter((rule) => rule === tool).length]),
      parsed.permissions.allow.filter((rule) => OUTSIDE_REACH.includes(rule)),
    ]).toEqual([OUTSIDE_REACH.map((tool) => [tool, 1]), []]);
  });

  it("CLAUDE_SETTINGS_BODY denies each instruction-file name by its bare name and its any-case twin (FLD-9, T-0043)", () => {
    expect(INSTRUCTION_FILE_NAMES).toEqual(["CLAUDE.md", "AGENTS.md", "CLAUDE.local.md"]);
    for (const name of INSTRUCTION_FILE_NAMES) {
      expect(parsed.permissions.deny).toContain("Edit(" + name + ")");
      expect(parsed.permissions.deny).toContain("Edit(" + anyCase(name) + ")");
    }
  });

  it("CLAUDE_SETTINGS_BODY denies .claude/ at the top of the folder and at any depth, in any case (FLD-9, R1)", () => {
    expect(parsed.permissions.deny.filter((rule) => rule.includes("/**") && /[Cc]laude|\[Cc\]/.test(rule))).toEqual([
      "Edit(/.claude/**)",
      "Edit(/.[Cc][Ll][Aa][Uu][Dd][Ee]/**)",
      "Edit(.claude/**)",
      "Edit(**/.[Cc][Ll][Aa][Uu][Dd][Ee]/**)",
      "Edit(/.claude*/**)",
      "Edit(**/.claude*/**)",
      "Edit(**/.[Cc][Ll][Aa][Uu][Dd][Ee]*/**)",
    ]);
  });

  it("CLAUDE_SETTINGS_BODY denies the shell through both of Claude Code's shell tools, each whole (FLD-9, T-0066)", () => {
    expect(parsed.permissions.deny.filter((rule) => /^(Bash|PowerShell)\b/.test(rule))).toEqual(["Bash", "PowerShell"]);
  });

  it("each instruction name is denied, at any depth, in every spelling Windows saves as that name (FLD-9, T-0066)", () => {
    for (const name of INSTRUCTION_FILE_NAMES) {
      for (const spelling of windowsStripped(name)) {
        expect(denying("sources/x/" + spelling)).toEqual(["Edit(" + name + "*)", "Edit(" + anyCase(name) + "*)"]);
        expect(denying(spelling.toLowerCase())).toEqual(["Edit(" + anyCase(name) + "*)"]);
      }
    }
  });

  it("the trailing-star rules refuse no near miss of an instruction name (FLD-9, T-0066)", () => {
    for (const name of INSTRUCTION_FILE_NAMES) {
      for (const miss of [name.slice(0, -1), "x" + name + ".", name.replace(".", "-") + ".", "wiki/a/x" + name]) {
        expect(denying("sources/x/" + miss)).toEqual([]);
      }
    }
  });

  it(".claude/ is denied at the top and at any depth when Windows would drop a trailing dot or space from it (FLD-9, T-0066)", () => {
    expect([
      denying(".claude./settings.json"),
      denying(".claude /settings.json"),
      denying("sources/x/.claude./skills/a/SKILL.md"),
      denying("wiki/a/.Claude /skills/a/SKILL.md"),
    ]).toEqual([
      ["Edit(/.claude*/**)", "Edit(**/.claude*/**)", "Edit(**/.[Cc][Ll][Aa][Uu][Dd][Ee]*/**)"],
      ["Edit(/.claude*/**)", "Edit(**/.claude*/**)", "Edit(**/.[Cc][Ll][Aa][Uu][Dd][Ee]*/**)"],
      ["Edit(**/.claude*/**)", "Edit(**/.[Cc][Ll][Aa][Uu][Dd][Ee]*/**)"],
      ["Edit(**/.[Cc][Ll][Aa][Uu][Dd][Ee]*/**)"],
    ]);
  });

  it("no file rule refuses a brain path, a folder merely ending in claude or a page whose name starts with claude- (FLD-9, T-0066)", () => {
    const owned = ["wiki/person/claude-shannon.md", "sources/x/claude/a.md", "know-how/corrections.md", "wiki/a/x.claude/b.md", "index.md"];
    expect(owned.map(denying)).toEqual(owned.map(() => []));
  });

  it("ruleMatches reads each rule form the way git measured it (matcher control)", () => {
    expect([
      ruleMatches("Edit(CLAUDE.md*)", "sources/x/CLAUDE.md "),
      ruleMatches("Edit(CLAUDE.md*)", "sources/x/xCLAUDE.md."),
      ruleMatches("Edit(CLAUDE.md*)", "sources/x/CLAUDExmd"),
      ruleMatches("Edit(.claude*/**)", "sources/x/.claude/a"),
      ruleMatches("Edit(**/.claude*/**)", "sources/x/.claude/a"),
      ruleMatches("Edit(/state/**)", "state/a.json"),
      ruleMatches("Edit(/state/**)", "sources/state/a.json"),
    ]).toEqual([true, false, false, false, true, true, false]);
  });

  it("the episodes deny refuses an episode file and nothing named episodes below the top (EPI-4)", () => {
    expect([denying("episodes/2026-12/e-0123456789ab.md"), denying("sources/episodes/x.md"), denying("wiki/topic/episodes.md")]).toEqual([
      ["Edit(/episodes/**)"],
      [],
      [],
    ]);
  });

  // Replaces T-0054's "no rule for know-how/" (BT-5g/T-0203, orchestrator ruling of 2026-12-13): the only denies
  // under an owned entry are the four know-how rules, and the rest of know-how/ stays his and the sessions'.
  // BT-5h/T-0222 widens it to the six skill and style rules, after the four.
  it("the only rules in the deny list naming wiki/, index.md, know-how/, tasks/, projects/ or sources/ are the ten know-how rules (TTY-1, LRN-5, STY-1)", () => {
    expect(parsed.permissions.deny.filter((rule) => UNDENIED_ENTRY.test(rule) || rule.includes("[Nn][Oo][Ww]-[Hh][Oo][Ww]"))).toEqual([...KNOW_HOW_DENIES, ...SKILL_STYLE_DENIES]);
    expect([denying("know-how/corrections.md"), denying("know-how/triage-rules.md")]).toEqual([[], []]);
  });

  it.each([
    ["know-how/task-types/board-pack.md", [KNOW_HOW_DENIES[0], KNOW_HOW_DENIES[1]]],
    ["know-how/task-types/sub/x.md", [KNOW_HOW_DENIES[0], KNOW_HOW_DENIES[1]]],
    ["Know-How/Task-Types/board-pack.md", [KNOW_HOW_DENIES[1]]],
    ["know-how./task-types./board-pack.md", [KNOW_HOW_DENIES[1]]],
    ["KNOW-HOW /task-types/board-pack.md", [KNOW_HOW_DENIES[1]]],
    ["know-how/me.md", [KNOW_HOW_DENIES[2], KNOW_HOW_DENIES[3]]],
    ["Know-How/ME.md", [KNOW_HOW_DENIES[3]]],
    ["know-how/me.md.", [KNOW_HOW_DENIES[3]]],
    ["know-how./Me.Md ", [KNOW_HOW_DENIES[3]]],
    // The Kelvin sign and the long s, which a disk that ignores case on macOS reads as k and s (rt1 SHOULD-1).
    ["\u212Anow-how/me.md", [KNOW_HOW_DENIES[3]]],
    ["know-how/ta\u017Fk-types/a.md", [KNOW_HOW_DENIES[1]]],
    ["\u212ANOW-HOW/TA\u017F\u212A-TYPE\u017F/a.md", [KNOW_HOW_DENIES[1]]],
  ])("the know-how denies refuse %s (TTY-1)", (rel, rules) => {
    expect(denying(rel)).toEqual(rules);
  });

  it.each([
    ["know-how/corrections.md"],
    ["know-how/triage-rules.md"],
    ["wiki/topic/me.md"],
    ["know-how/meeting.md"],
    ["know-how/task-types.md"],
    ["sources/x/know-how/task-types/a.md"],
    ["wiki/topic/know-how/me.md"],
    ["know-how/tasks.md"],
  ])("no file rule refuses %s, a near miss of a know-how deny (TTY-1)", (rel) => {
    expect(denying(rel)).toEqual([]);
  });

  // LRN-5, STY-1 (BT-5h/T-0222): one row per rule and per twin form, each naming exactly the rules that match.
  it.each([
    ["know-how/skills/board-pack/v1/SKILL.md", [SKILL_STYLE_DENIES[0], SKILL_STYLE_DENIES[1]]],
    ["know-how/skills/board-pack/v2/lp-letter.md", [SKILL_STYLE_DENIES[0], SKILL_STYLE_DENIES[1]]],
    ["Know-How/Skills/board-pack/v1/SKILL.md", [SKILL_STYLE_DENIES[1]]],
    ["know-how./skills./board-pack/v1/SKILL.md", [SKILL_STYLE_DENIES[1]]],
    ["KNOW-HOW /SKILLS /a", [SKILL_STYLE_DENIES[1]]],
    ["\u212Anow-how/\u017F\u212Aills/a/v1/SKILL.md", [SKILL_STYLE_DENIES[1]]],
    // The dotless i (U+0131) and the dotted capital I (U+0130), which a disk may fold to i (rt1 S1; NTFS unmeasured).
    ["know-how/sk\u0131lls/a/v1/SKILL.md", [SKILL_STYLE_DENIES[1]]],
    ["KNOW-HOW/SK\u0130LLS/a/v1/SKILL.md", [SKILL_STYLE_DENIES[1]]],
    ["know-how/style.md", [SKILL_STYLE_DENIES[2], SKILL_STYLE_DENIES[3]]],
    ["Know-How/Style.MD", [SKILL_STYLE_DENIES[3]]],
    ["know-how/style.md.", [SKILL_STYLE_DENIES[3]]],
    ["know-how./STYLE.md ", [SKILL_STYLE_DENIES[3]]],
    ["know-how/\u017Ftyle.md", [SKILL_STYLE_DENIES[3]]],
    ["know-how/style/people/ann-lee.md", [SKILL_STYLE_DENIES[4], SKILL_STYLE_DENIES[5]]],
    ["Know-How/Style/People/ann-lee.md", [SKILL_STYLE_DENIES[5]]],
    ["know-how/style./people/a.md", [SKILL_STYLE_DENIES[5]]],
    ["\u212ANOW-HOW/\u017FTYLE/a.md", [SKILL_STYLE_DENIES[5]]],
  ])("the skill and style denies refuse %s (LRN-5, STY-1)", (rel, rules) => {
    expect(denying(rel)).toEqual(rules);
  });

  it.each([
    ["know-how/corrections.md"],
    ["know-how/triage-rules.md"],
    ["know-how/skills.md"],
    ["know-how/styles.md"],
    ["sources/x/know-how/skills/a/v1/SKILL.md"],
    ["wiki/topic/style.md"],
    ["wiki/topic/know-how/style/a.md"],
    ["projects/general/pages/skills/a.md"],
  ])("no file rule refuses %s, a near miss of a skill or style deny (LRN-5, STY-1)", (rel) => {
    expect(denying(rel)).toEqual([]);
  });

  it("the task type deny is still in place beside the skill and style denies (control)", () => {
    expect(denying("know-how/task-types/board-pack.md")).toEqual([KNOW_HOW_DENIES[0], KNOW_HOW_DENIES[1]]);
  });

  it("UNDENIED_ENTRY finds each owned entry's old deny and clears the kept denies (matcher control)", () => {
    const old = ["Edit(/wiki/**)", "Edit(/index.md)", "Edit(/know-how/**)", "Edit(/tasks/**)", "Edit(/projects/**)", "Edit(/sources/**)", "Edit(wiki/**)"];
    expect(old.filter((rule) => UNDENIED_ENTRY.test(rule))).toEqual(old);
    expect(EXPECTED_FILE_DENIES.filter((rule) => UNDENIED_ENTRY.test(rule))).toEqual([
      KNOW_HOW_DENIES[0],
      KNOW_HOW_DENIES[2],
      SKILL_STYLE_DENIES[0],
      SKILL_STYLE_DENIES[2],
      SKILL_STYLE_DENIES[4],
    ]);
    expect(["Edit(/wikis/**)", "Edit(/my-tasks/**)"].filter((rule) => UNDENIED_ENTRY.test(rule))).toEqual([]);
  });

  it("anyCase brackets every letter in both cases and keeps every other character", () => {
    expect([anyCase("CLAUDE.md"), anyCase(".claude"), anyCase("CLAUDE.local.md")]).toEqual([
      "[Cc][Ll][Aa][Uu][Dd][Ee].[Mm][Dd]",
      ".[Cc][Ll][Aa][Uu][Dd][Ee]",
      "[Cc][Ll][Aa][Uu][Dd][Ee].[Ll][Oo][Cc][Aa][Ll].[Mm][Dd]",
    ]);
  });

  it("each any-case twin matches its name in every case form tried and nothing else", () => {
    expect(INSTRUCTION_FILE_NAMES.length).toBe(3);
    for (const name of INSTRUCTION_FILE_NAMES) {
      const twin = anyCase(name);
      expect([name, name.toLowerCase(), name.toUpperCase(), name[0].toLowerCase() + name.slice(1)].every((n) => twinMatches(twin, n))).toBe(true);
      expect([name + "x", "x" + name, name.replace(".", "-")].some((n) => twinMatches(twin, n))).toBe(false);
    }
  });

  it("CLAUDE_SETTINGS_BODY denies the connector's write tools when spot-checked by name", () => {
    for (const tool of ["notion-update-page", "notion-create-pages", "notion-delete-pages", "notion-move-pages", "notion-spawn-session"]) {
      expect(parsed.permissions.deny.includes("mcp__claude_ai_Notion__" + tool)).toBe(true);
    }
  });

  it("CLAUDE_SETTINGS_BODY shares no rule between allow and deny", () => {
    expect(parsed.permissions.allow.filter((rule) => parsed.permissions.deny.includes(rule))).toEqual([]);
  });

  it("CLAUDE_SETTINGS_BODY names connector tools only exactly, never by wildcard or whole server", () => {
    const mcpRules = [...parsed.permissions.allow, ...parsed.permissions.deny].filter((rule) => rule.startsWith("mcp__"));
    expect(mcpRules.length).toBe(76);
    for (const rule of mcpRules) expect(rule).toMatch(/^mcp__claude_ai_Notion__notion-[a-z-]+$/);
  });

  it("CLAUDE_SETTINGS_BODY is LF-terminated JSON", () => {
    expect(CLAUDE_SETTINGS_BODY.includes("\r")).toBe(false);
    expect(CLAUDE_SETTINGS_BODY.endsWith("}\n")).toBe(true);
  });
});

describe("the previous template version (FLD-7, FLD-9)", () => {
  it("CLAUDE_SETTINGS_V1_CONTENT is the version 1 file setup wrote, byte for byte", () => {
    expect(createHash("sha256").update(CLAUDE_SETTINGS_V1_CONTENT, "utf8").digest("hex")).toBe(V1_SHA256);
    expect(JSON.parse(CLAUDE_SETTINGS_V1_CONTENT).env).toEqual({ ZAKI_TEMPLATE_VERSION: "1" });
  });

  it("the registered settings file differs from version 1", () => {
    expect(registered?.content === CLAUDE_SETTINGS_V1_CONTENT).toBe(false);
  });

  it("CLAUDE_SETTINGS_V2_CONTENT is the version 2 file setup wrote, byte for byte", () => {
    expect(createHash("sha256").update(CLAUDE_SETTINGS_V2_CONTENT, "utf8").digest("hex")).toBe(V2_SHA256);
    expect(JSON.parse(CLAUDE_SETTINGS_V2_CONTENT).env).toEqual({ ZAKI_TEMPLATE_VERSION: "2" });
  });

  it("the registered settings file differs from version 2", () => {
    expect(registered?.content === CLAUDE_SETTINGS_V2_CONTENT).toBe(false);
  });

  it("CLAUDE_SETTINGS_V4_CONTENT is the version 4 file setup wrote, byte for byte", () => {
    expect(createHash("sha256").update(CLAUDE_SETTINGS_V4_CONTENT, "utf8").digest("hex")).toBe(V4_SHA256);
    expect(JSON.parse(CLAUDE_SETTINGS_V4_CONTENT).env).toEqual({ ZAKI_TEMPLATE_VERSION: "4" });
  });

  it("the registered settings file differs from version 4", () => {
    expect(registered?.content === CLAUDE_SETTINGS_V4_CONTENT).toBe(false);
  });

  it("CLAUDE_SETTINGS_V5_CONTENT is the version 5 file setup wrote, byte for byte", () => {
    expect(createHash("sha256").update(CLAUDE_SETTINGS_V5_CONTENT, "utf8").digest("hex")).toBe(V5_SHA256);
    expect(JSON.parse(CLAUDE_SETTINGS_V5_CONTENT).env).toEqual({ ZAKI_TEMPLATE_VERSION: "5" });
  });

  it("the registered settings file differs from version 5", () => {
    expect(registered?.content === CLAUDE_SETTINGS_V5_CONTENT).toBe(false);
  });

  it("CLAUDE_SETTINGS_V6_CONTENT is the version 6 file setup wrote, byte for byte", () => {
    expect(createHash("sha256").update(CLAUDE_SETTINGS_V6_CONTENT, "utf8").digest("hex")).toBe(V6_SHA256);
    expect(JSON.parse(CLAUDE_SETTINGS_V6_CONTENT).env).toEqual({ ZAKI_TEMPLATE_VERSION: "6" });
  });

  it("the registered settings file differs from version 6", () => {
    expect(registered?.content === CLAUDE_SETTINGS_V6_CONTENT).toBe(false);
  });

  it("CLAUDE_SETTINGS_V3_CONTENT is the version 3 file setup wrote, byte for byte", () => {
    expect(createHash("sha256").update(CLAUDE_SETTINGS_V3_CONTENT, "utf8").digest("hex")).toBe(V3_SHA256);
    expect(JSON.parse(CLAUDE_SETTINGS_V3_CONTENT).env).toEqual({ ZAKI_TEMPLATE_VERSION: "3" });
  });

  it("the registered settings file differs from version 3", () => {
    expect(registered?.content === CLAUDE_SETTINGS_V3_CONTENT).toBe(false);
  });
});
