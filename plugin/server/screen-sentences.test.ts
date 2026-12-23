// BT-5d/T-0166 (UI-2, TSK-6, TSK-7, TSK-8, PRJ-4, PRJ-5, SRC-2, SRC-3, SRC-4, SRC-9): every fixed sentence the
// server sends that the Zaki screen shows as sent uses his words. One helper finds the pipeline words; the sweep
// and its matcher control both call it. The sentences are read from the modules that send them, never copied.
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ASKS_UNREADABLE, CONNECTORS_UNREADABLE } from "../shared/connectors";
import { CONNECTOR_REFUSALS, FOUND_REFUSALS, FOUND_UNREADABLE } from "../shared/connectors-rpc";
import { zakiSettingsSchema } from "../shared/settings";
import { TASK_ACTION_REFUSALS, TASK_COME_BACK_REFUSALS, TASK_SET_PROJECT_REFUSALS, TASK_START_REFUSALS, TASK_UNDO_REFUSALS, UNDO_SENTENCES } from "../shared/tasks-rpc";
import { buildFindRequest } from "./connectors/find";
import { checkClaudeCredentials } from "./env-guard";
import { buildGatherRequest } from "./gather/request";
import { connectorMissingReason, SWITCHED_OFF_MESSAGE } from "./gather/run";
import { buildOnboardingRequest, NO_CONNECTOR_ON } from "./onboarding/request";
import { prepareWorkFolder, workFolderChangedMessage, workFolderFor } from "./work-folder";

/** The words his screen never shows in a server sentence, in any case or form ("Triaged", "sessions", "Connectors"). */
const BANNED = /triage|session|connector/gi;
/** What a sentence on his screen never names: a file path in the Zaki folder, or a button that no longer exists. */
const NOT_ON_SCREEN = /state\/|projects\/|Find my connectors/g;

function found(pattern: RegExp, texts: readonly string[]): string[] {
  return texts.flatMap((text) => text.match(pattern) ?? []);
}
const bannedWords = (texts: readonly string[]) => found(BANNED, texts);

const SETTINGS = zakiSettingsSchema.parse({});
const ZAKI = path.resolve("/synthetic/Zaki");
const WORK = path.resolve("/synthetic/AppData/zaki-paseo/sessions/job-0123456789ab");
const NOW = new Date("2026-12-07T10:00:00.000Z");
const RUN = "20261207T100000Z-0a0b0c0d";
const NOT_A_NAME = "claude_ai_pages";

function refusal(result: { ok: boolean; message?: string }): string {
  return result.ok ? "(not refused)" : (result.message ?? "(no message)");
}

const gather = (over: { server?: string; cwd?: string }) =>
  refusal(
    buildGatherRequest({
      settings: SETTINGS,
      server: over.server ?? "claude_ai_Notion",
      runId: RUN,
      zakiFolder: ZAKI,
      cwd: over.cwd ?? WORK,
      now: NOW,
      window: { start: new Date(NOW.getTime() - 3_600_000), end: NOW },
      env: {},
    }),
  );
const onboarding = (over: { connectors?: string[]; cwd?: string }) =>
  refusal(
    buildOnboardingRequest({
      settings: SETTINGS,
      runId: RUN,
      zakiFolder: ZAKI,
      cwd: over.cwd ?? WORK,
      existingTypes: ["person"],
      connectors: over.connectors ?? ["claude_ai_Notion"],
      now: NOW,
      env: {},
    }),
  );
const find = (cwd: string) => refusal(buildFindRequest({ settings: SETTINGS, runId: RUN, cwd, resultFile: path.join(WORK, "result.json"), env: {} }));

// The work folder's two refusals (BT-5d/T-0166 pre-commit ruling, S2). The one that carries a system code is made
// for real: its app-data folder sits under a plain file in a temporary folder only this file uses, beside (never
// inside) a Zaki folder. That sentence names the folder, whose own path holds "sessions"; the client's path scrubber
// removes it before the screen, so the sweep reads the sentence with the folder replaced by "{folder}".
let tmp = "";
let notMade = "";
let notMadeFolder = "";
let linkedAt = "";
let linked = "";
beforeAll(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), "zaki-t0166-sentences-")));
  await mkdir(path.join(tmp, "Zaki"));
  await writeFile(path.join(tmp, "file"), "");
  const appData = path.join(tmp, "file", "AppData");
  notMadeFolder = workFolderFor(appData, "gather");
  notMade = refusal(await prepareWorkFolder({ zakiFolder: path.join(tmp, "Zaki"), appData, job: "gather", title: "Gather", log: () => {} }));
  // The refusal of a level that is not a plain folder: a plain file where the plugin's own first level goes.
  const plainAppData = path.join(tmp, "PlainAppData");
  await mkdir(plainAppData);
  linkedAt = path.join(plainAppData, "zaki-paseo");
  await writeFile(linkedAt, "");
  linked = refusal(await prepareWorkFolder({ zakiFolder: path.join(tmp, "Zaki"), appData: plainAppData, job: "gather", title: "Gather", log: () => {} }));
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

/** One row per table or sentence family this ticket changed; each row's sentences as the server builds them (after setup). */
const TABLES: [string, () => string[]][] = [
  ["TASK_ACTION_REFUSALS", () => Object.values(TASK_ACTION_REFUSALS)],
  ["UNDO_SENTENCES and TASK_UNDO_REFUSALS", () => [...Object.values(UNDO_SENTENCES), ...Object.values(TASK_UNDO_REFUSALS)]],
  ["TASK_START_REFUSALS", () => Object.values(TASK_START_REFUSALS)],
  ["TASK_SET_PROJECT_REFUSALS", () => Object.values(TASK_SET_PROJECT_REFUSALS)],
  ["TASK_COME_BACK_REFUSALS (BT-6d/T-0310)", () => Object.values(TASK_COME_BACK_REFUSALS)],
  ["CONNECTORS_UNREADABLE and ASKS_UNREADABLE", () => [CONNECTORS_UNREADABLE, ASKS_UNREADABLE]],
  ["CONNECTOR_REFUSALS", () => Object.values(CONNECTOR_REFUSALS)],
  ["FOUND_REFUSALS and FOUND_UNREADABLE", () => [...Object.values(FOUND_REFUSALS), FOUND_UNREADABLE]],
  ["the gather's switched-off and missing-tool sentences", () => [SWITCHED_OFF_MESSAGE, connectorMissingReason("claude_ai_Notion")]],
  ["the gather request's refusals", () => [gather({ server: NOT_A_NAME }), gather({ cwd: "relative-work" })]],
  ["the onboarding request's refusals", () => [onboarding({ connectors: [] }), onboarding({ connectors: [NOT_A_NAME] }), onboarding({ cwd: "relative-work" })]],
  ["the find request's work-folder refusal", () => [find("relative-work")]],
  ["the credentials sentence", () => [refusal(checkClaudeCredentials({ ANTHROPIC_API_KEY: "x" }))]],

  ["the work folder's refusals", () => [workFolderChangedMessage("Gather"), notMade.replace(notMadeFolder, "{folder}"), linked.split(linkedAt).join("{folder}")]],];

describe("server sentences on his screen (T-0166: UI-2 and the refusals of TSK, PRJ and SRC)", () => {
  it.each(TABLES)("%s holds no Triage, session or connector, and every row is a real refusal", (_name, built) => {
    const sentences = built();
    expect([sentences.length > 0, sentences.filter((text) => text.startsWith("(")), bannedWords(sentences)]).toEqual([true, [], []]);
  });

  it("no server sentence on his screen names a file path in the Zaki folder or the old Find my connectors button", () => {
    expect(found(NOT_ON_SCREEN, TABLES.flatMap(([, built]) => built()))).toEqual([]);
  });

  it("the word check catches each banned word in any form and clears his screen's own words (matcher control)", () => {
    const planted = ["Only a task in Triage can move.", "the triage rules file", "Paseo could not start the session.", "Switch the connector on.", "Connectors are off.", "two sessions"];
    const cleared = ["New", "To do", "Not for me", "Back to suggestions", "Hand to Zaki", "Open chat", "your tools", "Look for new tools"];
    expect([planted.map((text) => bannedWords([text]).length), bannedWords(cleared), found(NOT_ON_SCREEN, ["(state/connectors.json)", "projects/general", "Press Find my connectors."]).length]).toEqual([
      [1, 1, 1, 1, 1, 1],
      [],
      3,
    ]);
  });
});

// BT-5d/T-0166 pre-commit ruling (S3, UI-2 "pinned by equality"): every sentence this ticket reworded, against its
// words typed here by hand, so a new wording that avoids the three words but says something else still fails.
describe("server sentences on his screen, word for word (T-0166, UI-2)", () => {
  const PINS: [string, () => string, string][] = [
    ["next-step-not-editable", () => TASK_ACTION_REFUSALS["next-step-not-editable"], "The next step can be changed only while the task is New or in To do."],
    ["reject-not-allowed", () => TASK_ACTION_REFUSALS["reject-not-allowed"], "Only a New task can be marked Not for me."],
    [
      "rules-file-unusable",
      () => TASK_ACTION_REFUSALS["rules-file-unusable"],
      "The task was not marked Not for me: the file where Zaki keeps what you don't want suggested is missing or is not a plain file. Open How Zaki keeps up: it says what is wrong with your Zaki folder and what to press. Then try Not for me again.",
    ],
    ["undo removed", () => UNDO_SENTENCES.removed, "Moved back to suggestions, and the rule it saved about what Zaki suggests was removed."],
    ["undo stays", () => UNDO_SENTENCES.stays, "Moved back to suggestions. The rule it saved about what Zaki suggests was not removed."],
    ["start-not-allowed", () => TASK_START_REFUSALS["start-not-allowed"], "Only a task that is New or in To do can be handed to Zaki."],
    [
      "work-folder-missing",
      () => TASK_START_REFUSALS["work-folder-missing"],
      "General's project folder in your Zaki folder is missing, is not a plain folder, or has no project file. Open How Zaki keeps up: it says what is wrong with your Zaki folder and what to press. Then press Hand to Zaki again.",
    ],
    ["create-failed", () => TASK_START_REFUSALS["create-failed"], "Paseo could not open a chat for this task, so the task was not changed. Press Hand to Zaki to try again."],
    [
      "project-not-startable",
      () => TASK_START_REFUSALS["project-not-startable"],
      "This task's project is archived or no longer exists. Unarchive the project or change the task's project, then press Hand to Zaki again.",
    ],
    ["workspace-elsewhere", () => TASK_START_REFUSALS["workspace-elsewhere"], "Paseo opened this project in a different folder than Zaki expected, so Zaki did not open a chat for the task."],
    // BT-6d/T-0315 (UI-35): the chase-up refusal as the orchestrator ruled it (R3).
    ["chase-up-not-allowed", () => TASK_START_REFUSALS["chase-up-not-allowed"], "Zaki can draft a chase-up only for a task that came back with no reply yet."],
    ["set-project-rejected", () => TASK_SET_PROJECT_REFUSALS["set-project-rejected"], "A task marked Not for me cannot be given a project. Press Back to suggestions first."],
    // BT-6d/T-0310 (TSK-18): the seven come-back sentences as the orchestrator approved them (R5).
    ["set-aside-rejected", () => TASK_COME_BACK_REFUSALS["set-aside-rejected"], "A task marked Not for me cannot be set aside. Press Back to suggestions first."],
    ["set-aside-chat-running", () => TASK_COME_BACK_REFUSALS["set-aside-chat-running"], "Zaki's chat on this task is still going. Set it aside once the chat has finished."],
    ["come-back-too-soon", () => TASK_COME_BACK_REFUSALS["come-back-too-soon"], "Choose a day after today for this task to come back."],
    ["come-back-too-far", () => TASK_COME_BACK_REFUSALS["come-back-too-far"], "Choose a day within the next year for this task to come back."],
    ["watch-invalid", () => TASK_COME_BACK_REFUSALS["watch-invalid"], "Who you are waiting to hear from must fit on one line of at most 80 characters."],
    ["sessions-unavailable", () => TASK_COME_BACK_REFUSALS["sessions-unavailable"], "Zaki could not check whether this task's chat has finished, so it was not set aside. Try again in a moment."],
    ["bring-back-not-allowed", () => TASK_COME_BACK_REFUSALS["bring-back-not-allowed"], "This task is not waiting to come back, so there is nothing to bring back."],
    ["CONNECTORS_UNREADABLE", () => CONNECTORS_UNREADABLE, "Zaki cannot read the file where it keeps your tool switches and your answers. Until it is fixed, Zaki reads none of your tools."],
    ["ASKS_UNREADABLE", () => ASKS_UNREADABLE, "Zaki cannot read the file where it keeps the questions waiting for your answer. Until it is fixed, you cannot answer them."],
    [
      "switch bad-source-id",
      () => CONNECTOR_REFUSALS["bad-source-id"],
      "Zaki cannot switch this tool on, because its name is too long or matches a folder name Zaki or Windows keeps for itself. Nothing was changed.",
    ],
    [
      "switch source-id-collision",
      () => CONNECTOR_REFUSALS["source-id-collision"],
      "Zaki cannot switch this tool on, because another tool that is on has a name Zaki would keep in the same place. Switch that one off first. Nothing was changed.",
    ],
    ["not-switched-on", () => CONNECTOR_REFUSALS["not-switched-on"], "This tool is switched off. Switch it on first, then answer. Nothing was changed."],
    ["full", () => CONNECTOR_REFUSALS.full, "Zaki has no room left in the file where it keeps your answers about your tools, so this change was not saved. Nothing was changed."],
    ["found bad-source-id", () => FOUND_REFUSALS["bad-source-id"], "Zaki cannot use this tool, because its name is too long or matches a folder name Zaki or Windows keeps for itself."],
    ["found source-id-collision", () => FOUND_REFUSALS["source-id-collision"], "Zaki cannot use this tool, because another tool in this list has a name Zaki would keep in the same place."],
    ["FOUND_UNREADABLE", () => FOUND_UNREADABLE, "Zaki cannot read the file where it keeps the list of your tools. Press Look for new tools to make it again."],
    ["SWITCHED_OFF_MESSAGE", () => SWITCHED_OFF_MESSAGE, "This tool is switched off. Switch it on in How Zaki keeps up, then try again."],
    ["connectorMissingReason", () => connectorMissingReason("claude_ai_Google_Drive"), "Google Drive is missing or signed out in your Claude account. Connect it at claude.ai, then press Read Google Drive now."],
    ["gather request: a bad name", () => gather({ server: NOT_A_NAME }), "This tool's name is not valid."],
    ["gather request: a relative work folder", () => gather({ cwd: "relative-work" }), "Zaki's work folder must be an absolute path."],
    ["onboarding request: nothing switched on", () => onboarding({ connectors: [] }), "Switch on a tool in How Zaki keeps up first: Zaki suggests kinds of page only from tools that are switched on."],
    ["onboarding request: a bad name", () => onboarding({ connectors: [NOT_A_NAME] }), "A tool's name is not valid."],
    ["onboarding request: a relative work folder", () => onboarding({ cwd: "relative-work" }), "Zaki's work folder must be an absolute path."],
    ["find request: a relative work folder", () => find("relative-work"), "Zaki's work folder must be an absolute path."],
    [
      "credentials",
      () => refusal(checkClaudeCredentials({ ANTHROPIC_API_KEY: "x" })),
      "Zaki can't start this job because ANTHROPIC_API_KEY is set in the environment Paseo runs in. It switches Claude off your claude.ai login, so Zaki could not reach your tools. Remove it, then restart Paseo.",
    ],
    ["work folder changed", () => workFolderChangedMessage("Gather"), "Gather did not start: Zaki's work folder changed while Zaki was making it. Try again."],
    ["work folder not made", () => notMade, "Gather did not start: Zaki could not make its work folder {folder} (ENOTDIR)."],
    ["work folder level not a plain folder", () => linked.split(linkedAt).join("{folder}"), "Gather did not start: {folder} is a link to another place, so Zaki will not work there. Delete {folder} and try again."],
  ];

  it.each(PINS)("%s says exactly what was approved", (_name, built, words) => {
    expect(built()).toBe(words.replace("{folder} (ENOTDIR)", notMadeFolder + " (ENOTDIR)"));
  });
});
