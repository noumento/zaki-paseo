// The Zaki screen's setup text: SET-4 (the folder in use is always shown), FLD-7 (new versions
// beside edited files are listed), FLD-8 (a run that changed nothing says so).
import { describe, expect, it } from "vitest";
import { setupRunLine, setupStatusView } from "./setup-view";

describe("setupStatusView", () => {
  it("setupStatusView names the folder in use and says it is not set up when it is not", () => {
    expect(setupStatusView({ state: "ok", folder: "/u/Zaki", setUp: false, upToDate: false, pendingNew: [] })).toEqual({
      lines: ["Zaki folder in use: /u/Zaki", "Not set up yet. Press Set up to create it."],
      pendingNew: [],
    });
  });

  it("setupStatusView says a set-up folder is up to date", () => {
    expect(setupStatusView({ state: "ok", folder: "/u/Zaki", setUp: true, upToDate: true, pendingNew: [] }).lines).toEqual([
      "Zaki folder in use: /u/Zaki",
      "Set up and up to date.",
    ]);
  });

  it("setupStatusView says when a template update is ready", () => {
    expect(setupStatusView({ state: "ok", folder: "/u/Zaki", setUp: true, upToDate: false, pendingNew: [] }).lines).toEqual([
      "Zaki folder in use: /u/Zaki",
      "Set up. An update to Zaki's own files is ready: press Set up to apply it.",
    ]);
  });

  it("setupStatusView lists the new versions written beside edited files", () => {
    const view = setupStatusView({ state: "ok", folder: "/u/Zaki", setUp: true, upToDate: true, pendingNew: ["CLAUDE.md.zaki-new"] });
    expect(view).toEqual({
      lines: ["Zaki folder in use: /u/Zaki", "Set up and up to date.", "You edited these files, so the new version was saved beside each one:"],
      pendingNew: ["CLAUDE.md.zaki-new"],
    });
  });

  it("setupStatusView shows a refusal's own message", () => {
    expect(setupStatusView({ state: "refused", message: "The Zaki folder setting must be a full path." })).toEqual({
      lines: ["The Zaki folder setting must be a full path."],
      pendingNew: [],
    });
  });

  it("setupStatusView shows the folder and the message when reading failed", () => {
    expect(setupStatusView({ state: "failed", folder: "/u/Zaki", message: "The Zaki folder could not be read (EACCES)." }).lines).toEqual([
      "Zaki folder in use: /u/Zaki",
      "The Zaki folder could not be read (EACCES).",
    ]);
  });
});

describe("setupRunLine", () => {
  it("setupRunLine says nothing changed when a run wrote nothing", () => {
    expect(
      setupRunLine({ state: "ok", folder: "/u/Zaki", changed: false, created: [], upgraded: [], newBeside: [], manifestRebuilt: false }),
    ).toBe("Set up ran: nothing changed.");
  });

  it("setupRunLine counts what a run wrote", () => {
    expect(
      setupRunLine({
        state: "ok",
        folder: "/u/Zaki",
        changed: true,
        created: ["a.md", "b.md"],
        upgraded: ["c.md"],
        newBeside: ["d.md.zaki-new"],
        manifestRebuilt: false,
      }),
    ).toBe("Set up ran: 2 files created, 1 updated, 1 new version saved beside an edited file.");
  });

  it("setupRunLine says when the record of Zaki's files had to be rebuilt", () => {
    expect(
      setupRunLine({ state: "ok", folder: "/u/Zaki", changed: true, created: [], upgraded: [], newBeside: [], manifestRebuilt: true }),
    ).toBe("Set up ran: 0 files created, 0 updated, 0 new versions saved beside edited files. Zaki's record of its own files could not be read and was rebuilt.");
  });

  it("setupRunLine shows a refusal's own message", () => {
    expect(setupRunLine({ state: "refused", message: "Setup refused: wiki leads outside the Zaki folder through a link. Nothing was written." })).toBe(
      "Setup refused: wiki leads outside the Zaki folder through a link. Nothing was written.",
    );
  });

  it("setupRunLine shows a failure's own message", () => {
    expect(setupRunLine({ state: "failed", folder: "/u/Zaki", message: "Setup stopped while writing CLAUDE.md (EPERM). Run it again to finish." })).toBe(
      "Setup stopped while writing CLAUDE.md (EPERM). Run it again to finish.",
    );
  });
});
