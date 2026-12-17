// UI-24, UI-22 (BT-5c/T-0151): the words of Open folder and Show in folder, and the page's "⋯" menu.
import { describe, expect, it } from "vitest";
import { FOLDER_OPEN_REFUSALS } from "../shared/brain-rpc";
import { FOLDER_LABELS, folderOpenLine, pageMenuItems } from "./brain-folder-labels";

const NOT_OPENED = "Zaki could not open the folder.";
const CHECK_SETTINGS = "Zaki could not open the folder; check your Zaki folder on How Zaki keeps up.";

describe("folderOpenLine", () => {
  it("folderOpenLine says nothing when the folder opened", () => {
    expect(folderOpenLine({ ok: true })).toBeNull();
  });

  it("folderOpenLine points to the folder setting when the settings or folder are invalid", () => {
    expect(folderOpenLine({ ok: false, reason: "settings-invalid" })).toBe(CHECK_SETTINGS);
  });

  it.each(FOLDER_OPEN_REFUSALS.filter((reason) => reason !== "settings-invalid").map((reason) => [reason]))(
    "folderOpenLine gives one plain sentence with no reason code when the refusal is %s",
    (reason) => {
      expect(folderOpenLine({ ok: false, reason })).toBe(NOT_OPENED);
    },
  );

  it("folderOpenLine gives the same sentence, never the system code, when a lookup failed", () => {
    expect(folderOpenLine({ ok: false, reason: "unreadable", code: "EACCES" })).toBe(NOT_OPENED);
  });
});

describe("pageMenuItems", () => {
  it("pageMenuItems offers View as plain text and Show in folder on a page read as a page", () => {
    expect(pageMenuItems("page", false)).toEqual(["as-text", "show-in-folder"]);
  });

  it("pageMenuItems offers View as page and Show in folder while the page is shown as text", () => {
    expect(pageMenuItems("page", true)).toEqual(["as-page", "show-in-folder"]);
  });

  it("pageMenuItems offers only Show in folder for a page that was read but does not parse", () => {
    expect(pageMenuItems("text", false)).toEqual(["show-in-folder"]);
  });

  it("pageMenuItems offers nothing when the page could not be read", () => {
    expect(pageMenuItems("message", false)).toEqual([]);
  });

  it("the folder words are the design's", () => {
    expect([FOLDER_LABELS.footer, FOLDER_LABELS.openFolder, FOLDER_LABELS.showInFolder, FOLDER_LABELS.viewAsText, FOLDER_LABELS.more]).toEqual([
      "Your brain is plain files on this computer.",
      "Open folder",
      "Show in folder",
      "View as plain text",
      "⋯",
    ]);
  });
});
