// The Zaki folder's Claude Code project settings (FLD-9, GTH-5). They bind every session started in
// the folder, so the deny list holds only what no session may do: the shell (Bash and PowerShell), the web, the
// connector's other tools (by exact name and never wholesale, since a whole-server deny would also
// deny the read tools), and writes to files Claude Code loads as instructions or that the plugin
// owns. Each job's own writes are judged by the plugin (AGT-9). The registry adds the version
// marker (an env key).

/**
 * SRC-1 (BT-5b/T-0123): the one connector this template still names, kept byte for byte from the source
 * registry it replaced, as a second layer behind the plugin's judges (which never read it). Tool names were
 * measured in a Paseo session in BT-1/T-0002.
 */
const NOTION_SERVER = "claude_ai_Notion";
/** notion-search finds pages by edit date; notion-fetch reads one page's text and link. */
const NOTION_READ_TOOLS: readonly string[] = ["notion-search", "notion-fetch"];
/** Every other tool the connector offered, denied by exact name (GTH-5). */
export const NOTION_DENIED_TOOLS: readonly string[] = [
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

const notionTool = (tool: string) => "mcp__" + NOTION_SERVER + "__" + tool;

export const CLAUDE_SETTINGS_PATH = ".claude/settings.json";

// Version 4 (BT-5f/T-0190, EPI-4): episodes/ is denied beside state/. Version 5 (BT-5g/T-0203, TTY-1):
// know-how/task-types/ and know-how/me.md are denied too. Version 6 (BT-5h/T-0222, LRN-5, STY-1): know-how/skills/,
// know-how/style.md and know-how/style/ as well. Version 7 (BT-5i/T-0273, TRU-5): the four tools that reach outside the
// folder without asking, below.
export const CLAUDE_SETTINGS_VERSION = 7;

/** The files Claude Code loads as instructions from any folder it reads (T-0043). */
export const INSTRUCTION_FILE_NAMES: readonly string[] = ["CLAUDE.md", "AGENTS.md", "CLAUDE.local.md"];

/**
 * The name as a gitignore pattern that matches it in any letter case ("claude" becomes
 * "[Cc][Ll][Aa][Uu][Dd][Ee]"): on macOS and Windows a file written as claude.md loads as CLAUDE.md.
 */
export function anyCase(name: string): string {
  return name.replace(/[A-Za-z]/g, (letter) => `[${letter.toUpperCase()}${letter.toLowerCase()}]`);
}

// Edit rules also govern Write, MultiEdit and NotebookEdit. A bare file name matches at any depth;
// a single-folder pattern with no leading slash matches that folder at any depth in a deny rule; a
// leading slash anchors at the Zaki folder (the Claude Code permissions documentation).
// Windows drops the trailing dots and spaces of a name it saves, so "CLAUDE.md. " is saved as
// CLAUDE.md and ".claude./" as .claude/: each name and .claude also has a twin ending in "*" (T-0066).
export const FILE_EDIT_DENIES: readonly string[] = [
  ...INSTRUCTION_FILE_NAMES.flatMap((name) => [`Edit(${name})`, `Edit(${anyCase(name)})`]),
  ...INSTRUCTION_FILE_NAMES.flatMap((name) => [`Edit(${name}*)`, `Edit(${anyCase(name)}*)`]),
  "Edit(/.claude/**)",
  `Edit(/${anyCase(".claude")}/**)`,
  "Edit(.claude/**)",
  // Brackets may keep the single-folder rule from applying, so this twin says "any depth" itself.
  `Edit(**/${anyCase(".claude")}/**)`,
  "Edit(/.claude*/**)",
  "Edit(**/.claude*/**)",
  `Edit(**/${anyCase(".claude")}*/**)`,
  "Edit(/state/**)",
  // EPI-4: only the plugin writes episodes (server/episodes/store.ts).
  "Edit(/episodes/**)",
  // TTY-1: only the plugin writes task type pages (server/task-types/store.ts) and his addresses file. Each also
  // has a twin for the spellings that reach the same file: case classes for "Know-How/Task-Types" on macOS and
  // Windows, a trailing "*" for the trailing dots and spaces Windows drops, and the k and s of the names inside a
  // "*", because macOS also reads the Kelvin sign (U+212A) as k and the long s (U+017F) as s, and a class holding
  // either does not match it in git's byte matcher (red-team rt1 SHOULD-1, measured with git check-ignore).
  // Windows short names (KNOW-H~1) are not covered. The rest of know-how/ stays writable (the corrections file).
  "Edit(/know-how/task-types/**)",
  "Edit(/*[Nn][Oo][Ww]-[Hh][Oo][Ww]*/[Tt][Aa]*-[Tt][Yy][Pp][Ee]*/**)",
  "Edit(/know-how/me.md)",
  "Edit(/*[Nn][Oo][Ww]-[Hh][Oo][Ww]*/[Mm][Ee].[Mm][Dd]*)",
  // LRN-5, STY-1: only the plugin writes skill versions (server/skills/store.ts) and his style files, each with a twin
  // of the same shapes. s, k and i must sit inside a "*" (the long s, the Kelvin sign, and the dotless i and dotted
  // capital I, which a disk may fold to i; whether NTFS does is unmeasured), so the skills twin also covers any folder
  // under know-how/ whose name holds "ll", and the style twins any name there holding "tyle" (measured only as git's
  // matcher reads them, red-team rt1 S1).
  "Edit(/know-how/skills/**)",
  "Edit(/*[Nn][Oo][Ww]-[Hh][Oo][Ww]*/*[Ll][Ll]*/**)",
  "Edit(/know-how/style.md)",
  "Edit(/*[Nn][Oo][Ww]-[Hh][Oo][Ww]*/*[Tt][Yy][Ll][Ee].[Mm][Dd]*)",
  "Edit(/know-how/style/**)",
  "Edit(/*[Nn][Oo][Ww]-[Hh][Oo][Ww]*/*[Tt][Yy][Ll][Ee]*/**)",
  "Edit(/log.md)",
  "Edit(/ontology.md)",
];

/**
 * Tools that run without asking and reach past the session's folder: his other Claude Code sessions (ListAgents,
 * SendMessage), his cloud scheduled tasks on claude.ai (RemoteTrigger) and his notifications (PushNotification)
 * (measured in default mode, Claude Code 2.1.347, BT-5i/T-0272). No session the plugin starts uses them (TRU-5, T-0273).
 */
const OUTSIDE_REACH_TOOLS: readonly string[] = ["ListAgents", "SendMessage", "RemoteTrigger", "PushNotification"];

/**
 * The deny rules of the shared permission file (FLD-9). BT-5b/T-0126 (SRC-12): the working folder each moved
 * background job starts in carries exactly these, with no allow list (server/work-folder.ts).
 */
export const SHARED_DENY_RULES: readonly string[] = [
  ...NOTION_DENIED_TOOLS.map(notionTool),
  "Bash",
  // Claude Code's shell tool on Windows; a Bash deny turns it off only where Git Bash is installed.
  "PowerShell",
  "WebFetch",
  "WebSearch",
  ...OUTSIDE_REACH_TOOLS,
  ...FILE_EDIT_DENIES,
];

const settings = {
  permissions: {
    allow: [
      ...NOTION_READ_TOOLS.map(notionTool),
      // Ignored while Claude Code has never trusted the folder. Since T-0126 (SRC-12) gather sessions start
      // outside the Zaki folder and run under server/work-folder.ts's deny-only settings, not this file.
      "Edit(/sources/**)",
      // Connector tools are deferred in Paseo sessions and load through ToolSearch.
      "ToolSearch",
      "Skill(gather)",
    ],
    deny: SHARED_DENY_RULES,
  },
};

export const CLAUDE_SETTINGS_BODY = JSON.stringify(settings, null, 2) + "\n";
