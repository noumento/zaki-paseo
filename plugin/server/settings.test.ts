import { describe, expect, it } from "vitest";
import contribute from "../index.server";
import { zakiSettings } from "../shared/settings";
import { readZakiSettings, registerZakiSettings, type ZakiSettingsHandle } from "./settings";
import { createFakeServer } from "./testing/fake-paseo";

describe("readZakiSettings (SET-2)", () => {
  it("readZakiSettings returns the new values when the settings change between two reads", async () => {
    const server = createFakeServer();
    const handle = registerZakiSettings(server);
    const first = await readZakiSettings(handle);
    server.setSettingsValues("zaki", {
      folder: "/tmp/elsewhere",
      gatherIntervalHours: 7,
      models: { gather: "claude/claude-sonnet-5-5", compile: "claude/claude-opus-5-5" },
      sources: [],
    });
    const second = await readZakiSettings(handle);
    expect([first, second]).toEqual([
      {
        ok: true,
        settings: { folder: "", gatherIntervalHours: 3, models: { gather: "claude/claude-haiku-5-5", compile: "claude/claude-sonnet-5-5", learning: "claude/claude-sonnet-5-5", prep: "claude/claude-sonnet-5-5" }, sources: ["notion"], learnFromWork: true , prepareRunsPerDay: 2, calendarIntervalHours: 3, webLookup: true },
      },
      {
        ok: true,
        settings: { folder: "/tmp/elsewhere", gatherIntervalHours: 7, models: { gather: "claude/claude-sonnet-5-5", compile: "claude/claude-opus-5-5", learning: "claude/claude-sonnet-5-5", prep: "claude/claude-sonnet-5-5" }, sources: [], learnFromWork: true , prepareRunsPerDay: 2, calendarIntervalHours: 3, webLookup: true },
      },
    ]);
  });

  it("readZakiSettings refuses with a message naming the Zaki settings when Paseo reports them invalid", async () => {
    const server = createFakeServer();
    const handle = registerZakiSettings(server);
    server.setSettingsInvalid("zaki", "gatherIntervalHours: too big");
    expect(await readZakiSettings(handle)).toEqual({
      ok: false,
      message: "The Zaki settings are invalid (gatherIntervalHours: too big). Open Zaki's settings and save them again.",
    });
  });

  it("readZakiSettings refuses when a hand-edited settings file is reported ready with values the schema refuses", async () => {
    const handEdited: ZakiSettingsHandle = {
      read: async () => ({
        status: "ready",
        revision: "9",
        values: {
          folder: "/",
          gatherIntervalHours: 0,
          models: { gather: "claude/claude-haiku-5-5", compile: "claude/claude-sonnet-5-5", learning: "claude/claude-sonnet-5-5", prep: "claude/claude-sonnet-5-5" },
          sources: ["notion"],
          learnFromWork: true,
          prepareRunsPerDay: 2,
          calendarIntervalHours: 3,
          webLookup: true,
        },
      }),
    };
    const result = await readZakiSettings(handEdited);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.message.startsWith("The Zaki settings are invalid (")).toBe(true);
  });
});

describe("readZakiSettings of a document BT-1 saved (SET-5)", () => {
  it("readZakiSettings keeps every version 1 value and adds the Sonnet compile model when the stored document is version 1", async () => {
    const server = createFakeServer();
    const handle = registerZakiSettings(server);
    await server.setStoredDocument("zaki", {
      version: 1,
      values: { folder: "/Users/someone/Elsewhere", gatherIntervalHours: 5, models: { gather: "claude/claude-opus-5-5" }, sources: [] },
    });
    expect(await readZakiSettings(handle)).toEqual({
      ok: true,
      settings: {
        folder: "/Users/someone/Elsewhere",
        gatherIntervalHours: 5,
        models: { gather: "claude/claude-opus-5-5", compile: "claude/claude-sonnet-5-5", learning: "claude/claude-sonnet-5-5", prep: "claude/claude-sonnet-5-5" },
        sources: [],
        learnFromWork: true,
        prepareRunsPerDay: 2,
        calendarIntervalHours: 3,
        webLookup: true,
      },
    });
  });

  it("readZakiSettings refuses a version 1 document when it carries a compile model version 1 never allowed", async () => {
    const server = createFakeServer();
    const handle = registerZakiSettings(server);
    await server.setStoredDocument("zaki", {
      version: 1,
      values: { folder: "", gatherIntervalHours: 3, models: { gather: "claude/claude-haiku-5-5", compile: "claude/claude-opus-5-5" }, sources: ["notion"] },
    });
    const result = await readZakiSettings(handle);
    expect(result.ok === false && result.message.startsWith("The Zaki settings are invalid (")).toBe(true);
  });
});

describe("readZakiSettings and Learn from my work (EPI-1, EPI-7)", () => {
  it("readZakiSettings returns Learn from my work off on the next read when he switches it off", async () => {
    const server = createFakeServer();
    const handle = registerZakiSettings(server);
    const first = await readZakiSettings(handle);
    server.setSettingsValues("zaki", { learnFromWork: false });
    const second = await readZakiSettings(handle);
    expect([first.ok && first.settings.learnFromWork, second.ok && second.settings.learnFromWork]).toEqual([true, false]);
  });

  it("readZakiSettings keeps every version 2 value and reads Learn from my work on when the stored document is version 2", async () => {
    const server = createFakeServer();
    const handle = registerZakiSettings(server);
    await server.setStoredDocument("zaki", {
      version: 2,
      values: { folder: "/Users/someone/Elsewhere", gatherIntervalHours: 5, models: { gather: "claude/claude-opus-5-5", compile: "claude/claude-fable-5-2" }, sources: [] },
    });
    expect(await readZakiSettings(handle)).toEqual({
      ok: true,
      settings: {
        folder: "/Users/someone/Elsewhere",
        gatherIntervalHours: 5,
        models: { gather: "claude/claude-opus-5-5", compile: "claude/claude-fable-5-2", learning: "claude/claude-sonnet-5-5", prep: "claude/claude-sonnet-5-5" },
        sources: [],
        learnFromWork: true,
        prepareRunsPerDay: 2,
        calendarIntervalHours: 3,
        webLookup: true,
      },
    });
  });
});

describe("server registration", () => {
  it("contribute registers the Zaki settings once and the setup.status, setup.run, notes.read, notes.list, brain.pages.list, brain.page.read, gather.start, gather.latest-run, compile.start, compile.latest-run and schedule.state RPCs when the server loads", () => {
    const server = createFakeServer();
    contribute(server);
    expect(server.registeredSettings.map((definition) => definition.id)).toEqual(["zaki"]);
    expect(server.registeredSettings[0]).toBe(zakiSettings);
    expect([...server.handlers.keys()]).toEqual(["setup.status", "setup.run", "notes.read", "notes.list", "brain.pages.list", "brain.page.read", "brain.duplicates.read", "brain.health", "brain.types.list", "brain.page.mentions", "brain.folder.open", "gather.start", "gather.latest-run", "compile.start", "compile.latest-run", "onboarding.start", "onboarding.status", "onboarding.suggestions.list", "onboarding.suggestions.accept", "onboarding.suggestions.skip", "connectors.list", "connectors.switch", "connectors.rule", "connectors.find.start", "connectors.find.status", "schedule.state", "tasks.list", "tasks.move", "tasks.next-step", "tasks.reject", "tasks.undo", "tasks.start", "tasks.waiting", "tasks.set-project", "tasks.set-aside", "tasks.bring-back", "projects.list", "projects.create", "projects.rename", "projects.archive", "projects.unarchive", "pages.tree", "pages.read", "pages.create", "pages.rename", "pages.move", "pages.mkdir", "pages.delete", "pages.check", "pages.linked-from", "proposals.list", "proposals.accept", "proposals.dismiss", "projects.open", "today.read", "brain.page.correct", "first-run.step", "runs.today", "episodes.list", "episodes.read", "episodes.forget", "learning.start", "learning.latest-run", "task-types.proposals.list", "task-types.proposals.accept", "task-types.proposals.skip", "task-types.list", "task-types.read", "task-types.set-status", "task-types.make-top-level", "task-types.set-trust", "task-types.page.correct", "learning.me.read", "learning.me.confirm", "learning.me.later", "learning.me.add", "learning.me.remove", "episodes.remove", "style.read", "style.person.read", "style.line.correct", "skills.turn-off", "skills.use-version", "skills.read", "skills.allow-drafts", "skills.cards.list", "skills.approve", "skills.cards.not-yet", "skills.cards.never", "interview.due", "interview.start", "trust.cards.list", "trust.cards.accept", "trust.cards.dismiss", "calendar.refresh", "calendar.day", "calendar.start-task"]);
  });
});
