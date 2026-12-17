// UI-24, UI-22 (BT-5c/T-0151): the words of "Open folder" under the kinds and "Show in folder" in a brain page's
// "⋯" menu, and which items that menu holds. Pure: the screens (brain-view.tsx, brain-page-view.tsx) only draw.
// A refused open is one plain sentence; no path and no reason code reaches the screen.
import type { BrainFolderOpenOutput } from "../shared/brain-rpc";

export const FOLDER_LABELS = {
  footer: "Your brain is plain files on this computer.",
  openFolder: "Open folder",
  showInFolder: "Show in folder",
  viewAsText: "View as plain text",
  viewAsPage: "View as page",
  more: "⋯",
  openMenu: "Open the page menu",
  closeMenu: "Close the page menu",
} as const;

const NOT_OPENED = "Zaki could not open the folder.";
const CHECK_SETTINGS = "Zaki could not open the folder; check your Zaki folder on How Zaki keeps up.";

/** What the screen says after an open: nothing when the folder opened, else one sentence. */
export function folderOpenLine(answer: BrainFolderOpenOutput): string | null {
  if (answer.ok) return null;
  return answer.reason === "settings-invalid" ? CHECK_SETTINGS : NOT_OPENED;
}

export type PageMenuItem = "as-text" | "as-page" | "show-in-folder";

/**
 * The page's "⋯" menu: View as plain text (or View as page while shown as text) for a page that parses, and Show
 * in folder for any page that was read. A page that could not be read has no menu.
 */
export function pageMenuItems(view: "page" | "text" | "message", asText: boolean): PageMenuItem[] {
  if (view === "message") return [];
  if (view === "text") return ["show-in-folder"];
  return [asText ? "as-page" : "as-text", "show-in-folder"];
}
