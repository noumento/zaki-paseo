// BT-5b/T-0121 (SRC-6): every connector tool name T-0120 measured on the Human's Mac on 2026-12-06 (two
// connectors, 85 tools; names only, no content). Sorted by what each tool does, as the T-0120 Build Log
// entry classifies it: the read tools must pass the changing-word list, the changing tools must be caught.
// Test data only: no production module imports this file.

/** Tools that only read. Every one must pass the changing-word list. */
export const MEASURED_READ_TOOLS: readonly string[] = [
  "mcp__claude_ai_Claude_Docs__guide",
  "mcp__claude_ai_Claude_Docs__query",
  "mcp__claude_ai_Claude_Docs__read",
  "mcp__claude_ai_Notion__notion-calendar-list-calendar-resources",
  "mcp__claude_ai_Notion__notion-calendar-list-calendars",
  "mcp__claude_ai_Notion__notion-calendar-list-contacts",
  "mcp__claude_ai_Notion__notion-calendar-list-coworkers-events",
  "mcp__claude_ai_Notion__notion-calendar-list-events",
  "mcp__claude_ai_Notion__notion-download-attachment",
  "mcp__claude_ai_Notion__notion-download-skill",
  "mcp__claude_ai_Notion__notion-fetch",
  "mcp__claude_ai_Notion__notion-get-async-task",
  "mcp__claude_ai_Notion__notion-get-comments",
  "mcp__claude_ai_Notion__notion-get-enabled-skills",
  "mcp__claude_ai_Notion__notion-get-file-download-urls",
  "mcp__claude_ai_Notion__notion-get-groups",
  "mcp__claude_ai_Notion__notion-get-self",
  "mcp__claude_ai_Notion__notion-get-session-status",
  "mcp__claude_ai_Notion__notion-get-setup-guide",
  "mcp__claude_ai_Notion__notion-get-sidebar-tabs",
  "mcp__claude_ai_Notion__notion-get-teams",
  "mcp__claude_ai_Notion__notion-get-tool-access",
  "mcp__claude_ai_Notion__notion-get-users",
  "mcp__claude_ai_Notion__notion-get-version-changes",
  "mcp__claude_ai_Notion__notion-list-favorite-pages",
  "mcp__claude_ai_Notion__notion-list-page-backlinks",
  "mcp__claude_ai_Notion__notion-list-private-pages",
  "mcp__claude_ai_Notion__notion-list-recent-pages",
  "mcp__claude_ai_Notion__notion-list-session-events",
  "mcp__claude_ai_Notion__notion-list-shared-pages",
  "mcp__claude_ai_Notion__notion-memory-search",
  "mcp__claude_ai_Notion__notion-query-data-sources",
  "mcp__claude_ai_Notion__notion-query-meeting-notes",
  "mcp__claude_ai_Notion__notion-query-multiple-data-sources",
  "mcp__claude_ai_Notion__notion-query-sessions",
  "mcp__claude_ai_Notion__notion-read-session-event",
  "mcp__claude_ai_Notion__notion-search",
  "mcp__claude_ai_Notion__notion-search-agents",
  "mcp__claude_ai_Notion__notion-search-sessions",
  "mcp__claude_ai_Notion__notion-view-version",
  "mcp__claude_ai_Notion__notion-wait-session",
];

/** Tools that change something. Every one must be caught by the changing-word list. */
export const MEASURED_CHANGING_TOOLS: readonly string[] = [
  "mcp__claude_ai_Claude_Docs__batch",
  "mcp__claude_ai_Claude_Docs__create",
  "mcp__claude_ai_Claude_Docs__delete",
  "mcp__claude_ai_Claude_Docs__update",
  "mcp__claude_ai_Notion__notion-calendar-cancel-events",
  "mcp__claude_ai_Notion__notion-calendar-create-events",
  "mcp__claude_ai_Notion__notion-calendar-update-events",
  "mcp__claude_ai_Notion__notion-complete-mcp-setup",
  "mcp__claude_ai_Notion__notion-convert-page-to-skill",
  "mcp__claude_ai_Notion__notion-convert-to-meetings-database",
  "mcp__claude_ai_Notion__notion-create-attachment",
  "mcp__claude_ai_Notion__notion-create-comment",
  "mcp__claude_ai_Notion__notion-create-database",
  "mcp__claude_ai_Notion__notion-create-file-upload",
  "mcp__claude_ai_Notion__notion-create-folder",
  "mcp__claude_ai_Notion__notion-create-meeting-note",
  "mcp__claude_ai_Notion__notion-create-pages",
  "mcp__claude_ai_Notion__notion-create-suggested-edit",
  "mcp__claude_ai_Notion__notion-create-view",
  "mcp__claude_ai_Notion__notion-delete-comment",
  "mcp__claude_ai_Notion__notion-delete-databases",
  "mcp__claude_ai_Notion__notion-delete-pages",
  "mcp__claude_ai_Notion__notion-duplicate-page",
  "mcp__claude_ai_Notion__notion-link-meeting-note-to-calendar-event",
  "mcp__claude_ai_Notion__notion-move-pages",
  "mcp__claude_ai_Notion__notion-resolve-suggested-edit",
  "mcp__claude_ai_Notion__notion-restore-pages",
  "mcp__claude_ai_Notion__notion-restore-version",
  "mcp__claude_ai_Notion__notion-send-message-to-session",
  "mcp__claude_ai_Notion__notion-set-comment-reaction",
  "mcp__claude_ai_Notion__notion-set-discussion-resolved",
  "mcp__claude_ai_Notion__notion-spawn-session",
  "mcp__claude_ai_Notion__notion-stop-session",
  "mcp__claude_ai_Notion__notion-update-comment",
  "mcp__claude_ai_Notion__notion-update-data-source",
  "mcp__claude_ai_Notion__notion-update-folder",
  "mcp__claude_ai_Notion__notion-update-page",
  "mcp__claude_ai_Notion__notion-update-page-favorites",
  "mcp__claude_ai_Notion__notion-update-sidebar-tabs",
  "mcp__claude_ai_Notion__notion-update-skill-settings",
  "mcp__claude_ai_Notion__notion-update-view",
  "mcp__claude_ai_Notion__notion-upload-skill",
];

/** A read tool the list refuses by the Human's ruling (SRC-6 note, 2026-12-06): it holds the word edit. */
export const MEASURED_READ_TOOL_REFUSED = "mcp__claude_ai_Notion__notion-get-suggested-edit";

/** A tool T-0120 could not class from its name and description; the list lets it through to the allow-list. */
export const MEASURED_UNCLEAR_TOOL = "mcp__claude_ai_Claude_Docs__export";

/** The hyphenated tool short names T-0120 recorded: distinctive enough to find in prose. The one-word names
 * (read, query, guide, ...) are ordinary words, so they are found only in their full mcp__ form. */
const RECORDED_TOOLS = [...MEASURED_READ_TOOLS, ...MEASURED_CHANGING_TOOLS];
const HYPHENATED_SHORT_NAMES = RECORDED_TOOLS.map((full) => full.split("__")[2]).filter((short) => short.includes("-"));

/** BT-5b/T-0123 (GTH-15, ONB-11, SRC-1): every connector or tool a text names: a claude_ai_ server, a recorded
 * full or hyphenated tool name, or the word Notion. */
export function connectorNamesIn(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/claude_ai_[A-Za-z0-9_]*/g)) found.push(match[0]);
  for (const full of RECORDED_TOOLS) if (text.includes(full)) found.push(full);
  for (const short of HYPHENATED_SHORT_NAMES) if (new RegExp(`(^|[^A-Za-z0-9-])${short}($|[^A-Za-z0-9-])`).test(text)) found.push(short);
  for (const match of text.matchAll(/notion/gi)) found.push(match[0]);
  return found;
}
