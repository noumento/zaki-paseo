// Opening a page from the Zaki screen (BT-4/T-0100: PG-5). The route is chosen by a pure function with
// the host's capability injected: until the Zaki tab exists (T-0101) it is the preview in place.
// The preview is read-only and follows PG-3's preview rules through noteMarkdown, as the brain view does:
// "[", "]", "<", "@" and every ":" but that of http:// and https:// are escaped, so no image, raw HTML or
// markdown link of any scheme forms, and only a bare http or https address stays for Paseo's Markdown to
// link. Its known gap: Paseo also makes plain text that looks like a local file path tappable.
import { isPagePath } from "../shared/page-names";
import { resolvePageLink } from "../shared/page-links";
import { pagesCheckRpc, type PagesCheckOutput, type PagesReadOutput, pagesTreeRpc } from "../shared/pages-rpc";
import { setupStatusRpc } from "../shared/setup";
import { ProjectSlugSchema } from "../shared/projects";
import { LINK_FAILED_LINE, unreachableLine } from "./failure-lines";
import { noteMarkdown } from "./note-markdown";
import { openableLink } from "./source-target";
import { pageAnswerLine, projectAnswerLine, type TreeEntry } from "./project-labels";
import type { ProjectsListOutput, ProjectsOpenOutput } from "../shared/projects-rpc";

/** Whether this build opens the Zaki tab on a page (T-0101: through Paseo's own file panel, R3). */
export const CAN_OPEN_EDITOR_TAB = true;

export type PageRoute = "editor-tab" | "preview";
export type PreviewView = { kind: "markdown"; markdown: string } | { kind: "message"; text: string };
export type OpenPageRequest = { ok: true; slug: string; path: string } | { ok: false; line: string };

export const OPEN_PAGE_REFUSED = "Zaki cannot open that page: its project or page name is not one Zaki uses.";

/** PG-5: the Zaki tab when the host can open it and the page's Open button asked (G3), else the preview on the Zaki screen. */
export function choosePageRoute(capability: { canOpenEditorTab: boolean; inTab?: boolean }): PageRoute {
  return capability.canOpenEditorTab && capability.inTab === true ? "editor-tab" : "preview";
}

/** A page read as escaped Markdown, or the refusal's fixed sentence. */
export function pagePreviewView(answer: PagesReadOutput): PreviewView {
  if (!answer.ok) return { kind: "message", text: pageAnswerLine(answer) };
  return { kind: "markdown", markdown: noteMarkdown(answer.text) };
}

export const EDIT_WITH_OPEN_LINE = "To edit this page, press Open beside it in the page list above.";
export const EDIT_ARCHIVED_LINE =
  "This project is archived, so its pages can only be read here. To edit this page, turn on Show archived, press Unarchive on the project, then press Open beside the page.";

/**
 * PG-5 (T-0106): how to edit the previewed page, from the project's status in the server's list; null when
 * the project is not in it, or when the last refresh failed and the screen shows its error instead of the list.
 */
export function editLineFor(list: ProjectsListOutput | null, slug: string, refreshFailed: boolean): string | null {
  if (refreshFailed) return null;
  if (list === null || !list.ok) return null;
  const project = list.projects.find((row) => row.slug === slug);
  if (project === undefined) return null;
  return project.status === "active" ? EDIT_WITH_OPEN_LINE : EDIT_ARCHIVED_LINE;
}

/** R3: a page asked for from elsewhere on the screen is used only when its slug and path have the shared shapes. */
export function parseOpenPageRequest(slug: unknown, path: unknown): OpenPageRequest {
  if (typeof slug !== "string" || typeof path !== "string") return { ok: false, line: OPEN_PAGE_REFUSED };
  if (!ProjectSlugSchema.safeParse(slug).success || !isPagePath(path)) return { ok: false, line: OPEN_PAGE_REFUSED };
  return { ok: true, slug, path };
}

// BT-4/T-0101 (PG-3, R2): the Zaki tab's preview. Paseo's Markdown draws remote images, raw HTML and
// links of any scheme (T-0096), so the text is escaped as noteMarkdown escapes a note, and then only two
// shapes are let through as written: an inline link whose target starts with a lower-case http:// or
// https:// (label without brackets, target from a fixed character class, not after "!" or "\"), and a
// task-list marker ("- [ ] ", "- [x] ") at the start of a line, so checklists render. Known gaps: Paseo
// makes plain text that looks like a local file path tappable; inside code the escapes show.
const KEEP = /^([ \t]{0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX])\](?=[ \t])|([!\\])?\[([^[\]\\\r\n]{1,300})\]\((https?:\/\/[A-Za-z0-9\-._~/?#&=%+,;:@$*!]+)\)/gm;

export function pageMarkdown(text: string): string {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(KEEP)) {
    const [whole, marker, mark, before, label, url] = match;
    const at = match.index ?? 0;
    if (marker !== undefined) {
      out += noteMarkdown(text.slice(last, at)) + marker + "[" + mark + "]";
    } else if (before === undefined) {
      out += noteMarkdown(text.slice(last, at)) + "[" + noteMarkdown(label) + "](" + url + ")";
    } else {
      continue;
    }
    last = at + whole.length;
  }
  return out + noteMarkdown(text.slice(last));
}

export const NOT_A_PAGE_LINE = "Read-only: this file is not a page of an active Zaki project.";
export const DEVICE_LINE = "Read-only on this device: Zaki edits pages in the desktop app or a browser.";
export const CHECK_FAILED_LINE = "Read-only: Zaki could not check this file.";

export type TabMode = { mode: "checking" } | { mode: "edit"; page: { slug: string; path: string } } | { mode: "preview"; line: string };

/** The server's answer about one path; the tab uses it only for that path (S1: Paseo reuses the tab for the next file). */
export type CheckedPath = { path: string; answer: PagesCheckOutput | "unreachable" };

/** PG-3: the tab edits only a page the server confirmed, at this exact path, on the web platform (the desktop app and a browser). */
export function tabMode(checked: CheckedPath | null, path: string | null, platform: string): TabMode {
  if (path === null) return { mode: "preview", line: NOT_A_PAGE_LINE };
  if (checked === null || checked.path !== path) return { mode: "checking" };
  const check = checked.answer;
  if (check === "unreachable" || !check.ok) return { mode: "preview", line: CHECK_FAILED_LINE };
  if (check.page === null) return { mode: "preview", line: NOT_A_PAGE_LINE };
  if (platform !== "web") return { mode: "preview", line: DEVICE_LINE };
  return { mode: "edit", page: check.page };
}

// BT-5e/T-0181 (PG-9): the editor holds a page with its own line ending, so it edits only a page whose
// lines all end one way (LF, or CR LF). A lone CR anywhere counts as mixed. Anything else is read-only.
export type LineEnding = "\n" | "\r\n" | "mixed";

/** The one line ending a text uses ("\n" when it has none), or "mixed" when its lines end in more than one way. */
export function lineEndingOf(text: string): LineEnding {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length - crlf;
  const cr = (text.match(/\r/g) ?? []).length - crlf;
  if (cr > 0) return "mixed";
  if (crlf > 0 && lf > 0) return "mixed";
  return crlf > 0 ? "\r\n" : "\n";
}

export const MIXED_ENDINGS_LINE =
  "This page can only be read here: different programs have saved it in different ways, and editing it here could change parts you did not touch.";
export const EDITOR_UNAVAILABLE_LINE = "Zaki could not open its editor here, so this page can only be read.";

export type EditorBlock = { kind: "none" } | { kind: "read-only"; line: string } | { kind: "editor"; ending: "\n" | "\r\n" };

/**
 * What the page tab shows under its banners: nothing while the saver loads or cannot read the page (its own
 * line says why), the read-only preview with one sentence for mixed line endings or an editor that could not
 * start, and otherwise the editor with the page's own line ending.
 */
export function editorBlock(status: string, text: string, unavailable: boolean): EditorBlock {
  if (status === "loading" || status === "unreadable") return { kind: "none" };
  const ending = lineEndingOf(text);
  if (ending === "mixed") return { kind: "read-only", line: MIXED_ENDINGS_LINE };
  if (unavailable) return { kind: "read-only", line: EDITOR_UNAVAILABLE_LINE };
  return { kind: "editor", ending };
}

/** A full path on macOS, Linux or Windows (a drive letter or a network share). */
export function isAbsolutePath(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");
}

/**
 * R3 as amended by S4: the path the panel asks pages.check about is the file handle's own absolute path, the
 * path every write goes through; the panel's param is never used. Anything else: none, and the tab is read-only.
 */
export function resolvePanelPath(filePath: string): string | null {
  return isAbsolutePath(filePath) ? filePath : null;
}

/** R6: the page's absolute path in the Zaki folder the server reported; null for any shape it should not build. */
export function pageAbsolutePath(folder: string, slug: string, path: string): string | null {
  if (!isAbsolutePath(folder) || !ProjectSlugSchema.safeParse(slug).success || !isPagePath(path)) return null;
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
  const separator = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
  const root = folder.length > 1 ? folder.replace(/[\\/]+$/, "") : folder;
  return [root, "projects", slug, "pages", ...parts].join(separator);
}

/** Paseo's own file panel: the only panel a plugin screen can open on a path (T-0096 F5). */
export const FILE_PANEL_ID = "paseo/file";
export const TAB_NOT_CONFIRMED_LINE = "Zaki could not confirm this is a page of an active project, so it is not opened in a tab.";
export const TAB_FAILED_LINE = "Paseo could not open the page in a tab.";

export type OpenTabDeps = {
  /** The Zaki folder as setup.status reported it. */
  folder: string;
  checkPage(input: { path: string }): Promise<unknown>;
  openProject(input: { slug: string }): Promise<unknown>;
  workspaceLayout(workspaceId: string): { open(target: { panelId: string; params: { path: string } }): unknown };
  openWorkspace(workspaceId: string): void;
};

const reachLine = unreachableLine;

/**
 * PG-5, R3, R6: the server confirms the built path is this page of an active project before anything
 * opens; then the project's workspace id comes from projects.open, Paseo's file panel opens on the path in
 * that workspace, and Paseo switches to it. Any refusal or throw opens nothing further.
 */
export async function openPageInTab(deps: OpenTabDeps, slug: string, path: string): Promise<{ ok: true } | { ok: false; line: string }> {
  const absolute = pageAbsolutePath(deps.folder, slug, path);
  if (absolute === null) return { ok: false, line: TAB_NOT_CONFIRMED_LINE };
  let checked: unknown;
  try {
    checked = await deps.checkPage({ path: absolute });
  } catch (error) {
    return { ok: false, line: reachLine(error) };
  }
  const check = pagesCheckRpc.output.safeParse(checked);
  if (!check.success || !check.data.ok || check.data.page === null || check.data.page.slug !== slug || check.data.page.path !== path) {
    return { ok: false, line: TAB_NOT_CONFIRMED_LINE };
  }
  let opened: ProjectsOpenOutput;
  try {
    opened = (await deps.openProject({ slug })) as ProjectsOpenOutput;
  } catch (error) {
    return { ok: false, line: reachLine(error) };
  }
  if (!opened.ok) return { ok: false, line: projectAnswerLine(opened) ?? TAB_FAILED_LINE };
  try {
    deps.workspaceLayout(opened.workspaceId).open({ panelId: FILE_PANEL_ID, params: { path: absolute } });
  } catch {
    return { ok: false, line: TAB_FAILED_LINE };
  }
  deps.openWorkspace(opened.workspaceId);
  return { ok: true };
}

// BT-5e/T-0183 (PG-10, PG-12): what pressing a link in the editor opens.
export const NO_PAGE_LINK_LINE = "No page in this project has that name, so nothing was opened.";
export const MANY_PAGES_LINK_LINE = "More than one page in this project has that name, so nothing was opened.";

// The same lower-case test live formatting draws a link by, and then the board's own openable-link shape (a host,
// no whitespace or control character), so a press can hand the opener nothing else.
const LOWER_CASE_WEB = /^https?:\/\//;

/** Opens a web link only when its target starts with a lower-case http:// or https://; the sentence to show, or null. */
export async function openWebLink(url: string, opener: (url: string) => Promise<void>): Promise<string | null> {
  if (!LOWER_CASE_WEB.test(url) || openableLink(url) === null) return null;
  try {
    await opener(url);
    return null;
  } catch {
    return LINK_FAILED_LINE;
  }
}

/** The entries of a pages.tree answer, parsed by its own schema; null for a refusal or an answer of the wrong shape. */
export function treeEntries(answer: unknown): readonly TreeEntry[] | null {
  const parsed = pagesTreeRpc.output.safeParse(answer);
  return parsed.success && parsed.data.ok ? parsed.data.entries : null;
}

/** The Zaki folder of a setup.status answer, or null when setup did not report one in use. */
export function folderFrom(answer: unknown): string | null {
  const parsed = setupStatusRpc.output.safeParse(answer);
  return parsed.success && parsed.data.state === "ok" ? parsed.data.folder : null;
}

export type PageLinkDeps = Omit<OpenTabDeps, "folder" | "openWorkspace"> & {
  tree(input: { slug: string }): Promise<unknown>;
  setupStatus(): Promise<unknown>;
  /** Paseo's navigation; null on a host that offers none. */
  openWorkspace: ((workspaceId: string) => void) | null;
};

/** What openTreePage needs: PG-5's route, and setup's answer for the Zaki folder. */
export type TreePageDeps = Omit<PageLinkDeps, "tree">;

/**
 * PG-13, PG-5 (T-0184): a page of this project the tree listed, opened by PG-5's route (openPageInTab) with the Zaki
 * folder setup reports. The path is the tree entry's own; the page check refuses any other.
 */
export async function openTreePage(deps: TreePageDeps, slug: string, path: string): Promise<{ ok: true } | { ok: false; line: string }> {
  const openWorkspace = deps.openWorkspace;
  if (openWorkspace === null) return { ok: false, line: TAB_FAILED_LINE };
  let folder: string | null;
  try {
    folder = folderFrom(await deps.setupStatus());
  } catch (error) {
    return { ok: false, line: reachLine(error) };
  }
  if (folder === null) return { ok: false, line: TAB_NOT_CONFIRMED_LINE };
  return openPageInTab({ ...deps, folder, openWorkspace }, slug, path);
}

/**
 * PG-12: the page a page link names, among the pages pages.tree lists for this project, opened by PG-5's route
 * (openPageInTab: pages.check, projects.open, Paseo's file panel with its default reveal intent, the workspace)
 * by the tree entry's own path, never by what was typed. A name no page has, or two share, opens and creates
 * nothing and says so in one sentence.
 */
export async function openPageLink(deps: PageLinkDeps, slug: string, name: string): Promise<{ ok: true } | { ok: false; line: string }> {
  const openWorkspace = deps.openWorkspace;
  if (openWorkspace === null) return { ok: false, line: TAB_FAILED_LINE };
  let tree: unknown;
  try {
    tree = await deps.tree({ slug });
  } catch (error) {
    return { ok: false, line: reachLine(error) };
  }
  const parsed = pagesTreeRpc.output.safeParse(tree);
  if (!parsed.success) return { ok: false, line: TAB_NOT_CONFIRMED_LINE };
  if (!parsed.data.ok) return { ok: false, line: pageAnswerLine(parsed.data) };
  const answer = resolvePageLink(name, parsed.data.entries);
  if (answer.kind === "none") return { ok: false, line: NO_PAGE_LINK_LINE };
  if (answer.kind === "many") return { ok: false, line: MANY_PAGES_LINK_LINE };
  return openTreePage({ ...deps, openWorkspace }, slug, answer.page.path);
}
