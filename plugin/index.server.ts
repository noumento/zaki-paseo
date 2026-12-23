import os from "node:os";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createBrainCreateHook } from "./server/brain/create-hook";
import { createReadDuplicatesHandler } from "./server/brain/duplicates-read";
import { createBrainHealthHandler } from "./server/brain/health-read";
import { createBrainHook } from "./server/brain/hook";
import { createPageMentionsHandler } from "./server/brain/mentions";
import { createListBrainPagesHandler } from "./server/brain/pages-list";
import { createReadBrainPageHandler } from "./server/brain/pages-read";
import { createListBrainTypesHandler } from "./server/brain/types-list";
import { createCompileDeps, createCompileRunner, registerCompileRpcs } from "./server/compile/run";
import { createGatherDeps, createGatherRunner, registerGatherRpcs } from "./server/gather/run";
import { createOnboardingDeps, createOnboardingRunner, registerOnboardingRpcs } from "./server/onboarding/run";
import { createSuggestionHandlers } from "./server/onboarding/suggestions";
import { createConnectorHandlers } from "./server/connectors/rpc";
import { createFindDeps, createFindRunner, registerFindRpcs } from "./server/connectors/find";
import { readInstallFolder } from "./server/install-folder";
import { capturePaseo } from "./server/schedule/capture";
import { createScheduler, createSchedulerDeps } from "./server/schedule/scheduler";
import { createPrepareDeps, createPrepareRunner } from "./server/prepare/run";
import { createCalendarDeps, createCalendarRunner, registerCalendarRpcs } from "./server/calendar/run";
import { createCalendarDayHandler } from "./server/calendar/day";
import { readStoredCalendar } from "./server/calendar/store";
import { createPrepDeps, createPrepRunner } from "./server/meetings/run";
import { readStoredBrief } from "./server/meetings/store";
import { calendarDayRpc } from "./shared/calendar";
import { createStartMeetingTaskHandler } from "./server/tasks/meeting";
import { calendarStartTaskRpc } from "./shared/meeting-tasks-rpc";
import { createListNotesHandler } from "./server/notes-list";
import { createPagesHandlers } from "./server/pages/store";
import { createAcceptProposalHandler, createDismissProposalHandler, createListProposalsHandler } from "./server/projects/proposals";
import { createReadNoteHandler, noteFolderResolver } from "./server/notes-read";
import { registerZakiSettings } from "./server/settings";
import { createSetupDeps, handleRunSetup, handleSetupStatus } from "./server/setup";
import { createMoveTaskHandler, createNextStepHandler, createRejectTaskHandler, createUndoTaskHandler } from "./server/tasks/moves";
import { createBringBackHandler, createSetAsideHandler } from "./server/tasks/come-back";
import { createStartTaskHandler, createWaitingHandler } from "./server/tasks/start";
import { createInterviewHandlers } from "./server/interview/start";
import { interviewDueRpc, interviewStartRpc } from "./shared/interview-rpc";
import { createListTasksHandler } from "./server/tasks/store";
import { createSetProjectHandler } from "./server/tasks/set-project";
import { createTodayHandler } from "./server/today/read";
import { createFirstRunHandler } from "./server/first-run/state";
import { createRunsTodayHandler } from "./server/runs-today";
import { nodeStoreFs } from "./server/runs-store";
import { createDryRunDeps, createDryRunRunner } from "./server/skills/dry-run/run";
import {
  createArchiveProjectHandler,
  createCreateProjectHandler,
  createListProjectsHandler,
  createRenameProjectHandler,
  createUnarchiveProjectHandler,
  findProject,
  listProjects,
} from "./server/projects/store";
import { createOpenProjectHandler, workspaceFollowUps } from "./server/projects/workspace";
import {
  projectsArchiveRpc,
  projectsCreateRpc,
  projectsListRpc,
  projectsOpenRpc,
  projectsRenameRpc,
  projectsUnarchiveRpc,
  proposalsAcceptRpc,
  proposalsDismissRpc,
  proposalsListRpc,
} from "./shared/projects-rpc";
import { brainDuplicatesReadRpc, brainFolderOpenRpc, brainHealthRpc, brainPageMentionsRpc, brainPageReadRpc, brainPagesListRpc, brainTypesListRpc } from "./shared/brain-rpc";
import { createOpenBrainFolderHandler } from "./server/brain/folder-open";
import { notesReadRpc } from "./shared/notes";
import { suggestionsAcceptRpc, suggestionsListRpc, suggestionsSkipRpc } from "./shared/onboarding-result";
import { connectorsListRpc, connectorsRuleRpc, connectorsSwitchRpc } from "./shared/connectors-rpc";
import { notesListRpc } from "./shared/notes-list";
import { pagesCheckRpc, pagesCreateRpc, pagesDeleteRpc, pagesLinkedFromRpc, pagesMkdirRpc, pagesMoveRpc, pagesReadRpc, pagesRenameRpc, pagesTreeRpc } from "./shared/pages-rpc";
import { scheduleStateRpc } from "./shared/schedule-rpc";
import { runSetupRpc, setupStatusRpc } from "./shared/setup";
import { tasksBringBackRpc, tasksListRpc, tasksMoveRpc, tasksNextStepRpc, tasksRejectRpc, tasksSetAsideRpc, tasksSetProjectRpc, tasksStartRpc, tasksUndoRpc, tasksWaitingRpc } from "./shared/tasks-rpc";
import { todayReadRpc } from "./shared/today-rpc";
import { brainPageCorrectRpc } from "./shared/corrections-rpc";
import { createCorrectPageHandler } from "./server/brain/correct";
import { firstRunStepRpc } from "./shared/first-run-rpc";
import { runsTodayRpc } from "./shared/runs-rpc";
import { episodesForgetRpc, episodesListRpc, episodesReadRpc, episodesRemoveRpc } from "./shared/episodes-rpc";
import { createEpisodeHandlers } from "./server/episodes/rpc";
import { createAfterPullDeps, createMeetingPreparer } from "./server/meetings/after-pull";
import { createPeopleResearchDeps, createPeopleResearchRunner } from "./server/people/run";
import { createEpisodeRecorder } from "./server/episodes/capture";
import { createLearningDeps, createLearningRunner, registerLearningRpcs } from "./server/learning/run";
import { createCatchUp } from "./server/episodes/catch-up";
import { createVerdictWriter } from "./server/episodes/verdict";
import { taskTypeProposalsAcceptRpc, taskTypeProposalsListRpc, taskTypeProposalsSkipRpc } from "./shared/task-types-rpc";
import { createMeHandlers } from "./server/learning/me";
import { meAddRpc, meConfirmRpc, meLaterRpc, meReadRpc, meRemoveRpc } from "./shared/learning-rpc";
import { createTaskTypeProposalHandlers } from "./server/task-types/proposals";
import { taskTypesListRpc, taskTypesMakeTopLevelRpc, taskTypesReadRpc, taskTypesSetStatusRpc, taskTypesSetTrustRpc } from "./shared/task-types-rpc";
import { createTaskTypePageHandlers } from "./server/task-types/pages-rpc";
import { taskTypePageCorrectRpc } from "./shared/corrections-rpc";
import { createCorrectTaskTypeHandler } from "./server/brain/correct";
import { styleLineCorrectRpc } from "./shared/corrections-rpc";
import { createCorrectStyleHandler } from "./server/brain/correct";
import { stylePersonReadRpc, styleReadRpc } from "./shared/style-rpc";
import { createStyleReadHandlers } from "./server/style/pages-rpc";
import { skillsAllowDraftsRpc, skillsReadRpc, skillsTurnOffRpc, skillsUseVersionRpc } from "./shared/skills-rpc";
import { createSkillHandlers } from "./server/skills/install";
import { createSkillPageHandlers } from "./server/skills/page";
import { skillCardsListRpc, skillCardsNeverRpc, skillCardsNotYetRpc, skillsApproveRpc } from "./shared/skills-rpc";
import { createSkillCardHandlers } from "./server/skills/card-calls";
import { trustCardsAcceptRpc, trustCardsDismissRpc, trustCardsListRpc } from "./shared/trust-rpc";
import { createTrustCardHandlers } from "./server/trust/cards";

/** The folder this plugin is installed in, from its entry in Paseo's config file, read on every call (T-0037). */
function pluginRoot() {
  return readInstallFolder({ env: process.env, home: os.homedir() });
}

export default function contribute(server: Pick<PluginServerContext, "registerSettings" | "handle" | "addHook">) {
  const settings = registerZakiSettings(server);
  const setup = createSetupDeps(settings, pluginRoot, os.homedir());
  const gatherDeps = createGatherDeps(settings, pluginRoot, os.homedir());
  const gather = createGatherRunner(gatherDeps);
  const compile = createCompileRunner(createCompileDeps(settings, pluginRoot, os.homedir()));
  // EPI-1, EPI-2 (BT-5f/T-0192, T-0193): one recorder, so the turn-end hook and catch-up write through one queue;
  // catch-up's one pass starts on the same first call that hands over Paseo's API object.
  const recorder = createEpisodeRecorder({ settings, resolveFolder: noteFolderResolver(setup), log: (line) => console.error(line) });
  const catchUp = createCatchUp({ settings, resolveFolder: noteFolderResolver(setup), recorder, log: (line) => console.error(line) });
  // LRN-3 (BT-5h/T-0229, T-0242's ruling): ONE dry-run runner per daemon, shared by the dry run after a learning run
  // and the learning run's guard, so the guard's stale-record sweep never marks this runner's run in flight.
  const dryRuns = createDryRunRunner(createDryRunDeps(os.homedir()));
  // DRM-2, SCH-2 (BT-5g/T-0206): one learning runner, for Learn now and (T-0208, DRM-1) the nightly run.
  const learning = createLearningRunner(createLearningDeps(settings, pluginRoot, os.homedir(), recorder, dryRuns));
  // SCH-6: the scheduler's timer starts on the first handler or hook call that carries Paseo's API
  // object, so every handler and hook is registered through the capturing slice. T-0208: it also starts the
  // nightly learning run, after catch-up.
  // TRU-4 (BT-5i/T-0269): one prepare runner; the tick starts at most the daily cap of prepare runs, one at a time.
  const prepare = createPrepareRunner(createPrepareDeps(os.homedir()));
  // MTG-1, MTG-5 (BT-6c/T-0296): one prep runner, so the day read sees every prep under way.
  const preps = createPrepRunner(createPrepDeps(os.homedir()));
  // MTG-1 (BT-6c/T-0301): each finished pull goes to one preparer, which awaits the people research and then prepares.
  const meetings = createMeetingPreparer(createAfterPullDeps({ settings, resolveFolder: noteFolderResolver(setup) }, createPeopleResearchRunner(createPeopleResearchDeps(os.homedir())), preps));
  // CAL-1, CAL-3 (BT-6c/T-0295): one calendar runner, so the schedule and Refresh never pull one connector twice at once.
  const calendar = createCalendarRunner(createCalendarDeps(settings, pluginRoot, os.homedir(), meetings.afterPull));
  const scheduler = createScheduler(createSchedulerDeps(gatherDeps, gather, compile, { runner: learning, catchUp }, { runner: prepare }, { runner: calendar }));
  // EPI-3 (BT-5f/T-0194): His verdict lines join the same recorder's queue (writes in episodes/).
  const verdict = createVerdictWriter({ settings, recorder, log: (line) => console.error(line) });
  const host = capturePaseo(server, (paseo) => {
    try {
      scheduler.hold(paseo);
    } finally {
      catchUp.hold(paseo);
    }
  });
  host.handle(setupStatusRpc, (input) => handleSetupStatus(input, setup));
  host.handle(runSetupRpc, (input) => handleRunSetup(input, setup));
  host.handle(notesReadRpc, createReadNoteHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  host.handle(notesListRpc, createListNotesHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  host.handle(brainPagesListRpc, createListBrainPagesHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  host.handle(brainPageReadRpc, createReadBrainPageHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  host.handle(brainDuplicatesReadRpc, createReadDuplicatesHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  host.handle(brainHealthRpc, createBrainHealthHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  // ONB-5, ONB-2: the brain's types for the Zaki screen, from the ontology reader (BT-5/T-0113).
  host.handle(brainTypesListRpc, createListBrainTypesHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  // UI-23 (BT-5c/T-0150): Mentioned in, the brain pages that link to one page; it reads only and writes nothing.
  host.handle(brainPageMentionsRpc, createPageMentionsHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  // UI-24 (BT-5c/T-0151): open the Zaki folder, or a brain page's folder, in his file browser; no path from the client.
  host.handle(brainFolderOpenRpc, createOpenBrainFolderHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  registerGatherRpcs(host, gather);
  registerCompileRpcs(host, compile);
  // ONB-6 (BT-5/T-0114): one onboarding run at a time, started only by his click; never scheduled.
  const onboarding = createOnboardingRunner(createOnboardingDeps(settings, pluginRoot, os.homedir()));
  registerOnboardingRpcs(host, onboarding);
  // ONB-7, ONB-8 (BT-5/T-0115): the suggestions a run kept, and his accept or skip of each.
  const suggestionCalls = createSuggestionHandlers({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(suggestionsListRpc, suggestionCalls.list);
  host.handle(suggestionsAcceptRpc, suggestionCalls.accept);
  host.handle(suggestionsSkipRpc, suggestionCalls.skip);
  // SRC-4, SRC-5, SRC-9 (BT-5b/T-0121): his connector switches, his tool rulings and the open asks.
  const connectorCalls = createConnectorHandlers({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(connectorsListRpc, connectorCalls.list);
  host.handle(connectorsSwitchRpc, connectorCalls.switch);
  host.handle(connectorsRuleRpc, connectorCalls.rule);
  // SRC-2, SRC-3 (BT-5b/T-0124): Find my connectors, one short background session at a time, started only by his click.
  registerFindRpcs(host, createFindRunner(createFindDeps(settings, pluginRoot, os.homedir())));
  host.handle(scheduleStateRpc, (input) => scheduler.state(input));
  // TSK-5: the board's list of task files (BT-3/T-0087).
  host.handle(tasksListRpc, createListTasksHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  // TSK-6, TSK-7: moves, next-step edits and rejections, each decided from the task file (BT-3/T-0089).
  host.handle(tasksMoveRpc, createMoveTaskHandler({ settings, resolveFolder: noteFolderResolver(setup), verdict }));
  host.handle(tasksNextStepRpc, createNextStepHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  host.handle(tasksRejectRpc, createRejectTaskHandler({ settings, resolveFolder: noteFolderResolver(setup), verdict }));
  // UI-7: undo of Keep and Not for me, decided from the task file; the rule line removed is the one this process wrote (BT-5c/T-0133).
  host.handle(tasksUndoRpc, createUndoTaskHandler({ settings, resolveFolder: noteFolderResolver(setup), verdict }));
  // TSK-8: Start creates one visible task session through Paseo's agent API; TSK-9: the read-only list of
  // task sessions waiting on him (BT-3/T-0091).
  const startTask = createStartTaskHandler({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(tasksStartRpc, (input, context) => startTask(input, context));
  const readWaiting = createWaitingHandler();
  host.handle(tasksWaitingRpc, (input, context) => readWaiting(input, context));
  // PRJ-4: give a task a project, or none (BT-4/T-0097).
  host.handle(tasksSetProjectRpc, createSetProjectHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  // TSK-18: set a task aside until a day, and bring it back, each decided from the task file (BT-6d/T-0310).
  const setAside = createSetAsideHandler({ settings, resolveFolder: noteFolderResolver(setup), verdict });
  host.handle(tasksSetAsideRpc, (input, context) => setAside(input, context));
  host.handle(tasksBringBackRpc, createBringBackHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  // PRJ-1, PRJ-2: list, create, rename, archive and unarchive projects (BT-4/T-0097).
  host.handle(projectsListRpc, createListProjectsHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  host.handle(projectsCreateRpc, createCreateProjectHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  // PRJ-3 (BT-4/T-0099): rename and archive also reach the project's own Paseo workspace.
  const renameProject = createRenameProjectHandler({ settings, resolveFolder: noteFolderResolver(setup) }, workspaceFollowUps);
  host.handle(projectsRenameRpc, (input, context) => renameProject(input, context));
  const archiveProject = createArchiveProjectHandler({ settings, resolveFolder: noteFolderResolver(setup) }, workspaceFollowUps);
  host.handle(projectsArchiveRpc, (input, context) => archiveProject(input, context));
  host.handle(projectsUnarchiveRpc, createUnarchiveProjectHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  // PG-1, PG-2: a project's pages, through checked server calls (BT-4/T-0098), each project found by the
  // projects store (T-0097).
  const pageCalls = createPagesHandlers({
    settings,
    resolveFolder: noteFolderResolver(setup),
    listProjects: (root) => listProjects(root),
    findProject: (root, slug) => findProject(root, slug),
  });
  host.handle(pagesTreeRpc, pageCalls.tree);
  host.handle(pagesReadRpc, pageCalls.read);
  host.handle(pagesCreateRpc, pageCalls.create);
  host.handle(pagesRenameRpc, pageCalls.rename);
  host.handle(pagesMoveRpc, pageCalls.move);
  host.handle(pagesMkdirRpc, pageCalls.mkdir);
  host.handle(pagesDeleteRpc, pageCalls.delete);
  host.handle(pagesCheckRpc, pageCalls.check);
  // PG-13 (BT-5e/T-0185): Linked from, read-only.
  host.handle(pagesLinkedFromRpc, pageCalls.linkedFrom);
  // PRJ-6, PRJ-7: the proposals compile made, and his accept or dismiss of each (BT-4/T-0103).
  host.handle(proposalsListRpc, createListProposalsHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  host.handle(proposalsAcceptRpc, createAcceptProposalHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  host.handle(proposalsDismissRpc, createDismissProposalHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  // PRJ-3, PRJ-9 (BT-4/T-0099): open a project's workspace, making it first when needed.
  const openProject = createOpenProjectHandler({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(projectsOpenRpc, (input, context) => openProject(input, context));
  // UI-3, UI-13 (BT-5c/T-0130): the one read behind Today and the sidebar row's count.
  const readToday = createTodayHandler({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(todayReadRpc, (input, context) => readToday(input, context));
  // UI-10 (BT-5c/T-0136): "That's wrong" appends one entry to the corrections file, quoting a line of a brain page.
  host.handle(brainPageCorrectRpc, createCorrectPageHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  // UI-14 (BT-5c/T-0139): which first-run step he is on, read from the Zaki folder's state; it writes nothing.
  const readFirstRun = createFirstRunHandler({
    setupStatus: () => handleSetupStatus({}, setup),
    fs: nodeStoreFs,
    onboardingRunning: async () => {
      const status = await onboarding.onboardingStatus({});
      return status.ok && status.running;
    },
    now: () => new Date(),
  });
  host.handle(firstRunStepRpc, (input) => readFirstRun(input));
  // UI-21 (BT-5c/T-0147): what Zaki did today, from the run records; it reads only and writes nothing.
  host.handle(runsTodayRpc, createRunsTodayHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  // EPI-7, EPI-4 (BT-5f/T-0195): his episodes listed, one opened, and a chat forgotten (deletes in episodes/).
  const episodeCalls = createEpisodeHandlers({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(episodesListRpc, episodeCalls.list);
  host.handle(episodesReadRpc, episodeCalls.read);
  host.handle(episodesForgetRpc, episodeCalls.forget);
  // DRM-2, SCH-2 (BT-5g/T-0206): Learn now and the latest learning run; one learning run at a time.
  registerLearningRpcs(host, learning);
  // TTY-2 (BT-5g/T-0204): the task type cards, his Accept (or Rename then Accept) and Not a thing (writes a page
  // in know-how/task-types/ and the two state files).
  const taskTypeProposalCalls = createTaskTypeProposalHandlers({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(taskTypeProposalsListRpc, taskTypeProposalCalls.list);
  host.handle(taskTypeProposalsAcceptRpc, taskTypeProposalCalls.accept);
  host.handle(taskTypeProposalsSkipRpc, taskTypeProposalCalls.skip);
  // TTY-4, UI-10 (BT-5g/T-0210): How you work in the Brain tab: his task type pages listed and read, one turned off or
  // back on (writes its status line in know-how/task-types/), and That's wrong on a line (appends to the corrections file).
  const taskTypePageCalls = createTaskTypePageHandlers({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(taskTypesListRpc, taskTypePageCalls.list);
  host.handle(taskTypesReadRpc, taskTypePageCalls.read);
  host.handle(taskTypesSetStatusRpc, taskTypePageCalls.setStatus);
  // LRN-10 (BT-5h/T-0246): Make this a kind of work of its own (writes the page's part_of and updated lines).
  host.handle(taskTypesMakeTopLevelRpc, taskTypePageCalls.makeTopLevel);
  host.handle(taskTypesSetTrustRpc, taskTypePageCalls.setTrust);
  host.handle(taskTypePageCorrectRpc, createCorrectTaskTypeHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  // TTY-6, DRM-5 (BT-5g/T-0213): his addresses card and list: Confirm, Not now, add and remove a line (writes
  // know-how/me.md and state/me-proposal.json).
  const meCalls = createMeHandlers({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(meReadRpc, meCalls.read);
  host.handle(meConfirmRpc, meCalls.confirm);
  host.handle(meLaterRpc, meCalls.later);
  host.handle(meAddRpc, meCalls.add);
  host.handle(meRemoveRpc, meCalls.remove);
  // BT-5g/T-0218 (EPI-7): Remove one history episode; built on the episode calls above.
  host.handle(episodesRemoveRpc, episodeCalls.remove);
  // STY-4 (BT-5h/T-0234): How you work reads his style file and the people files (read only), and That's wrong on a
  // style line appends to the corrections file.
  const styleCalls = createStyleReadHandlers({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(styleReadRpc, styleCalls.read);
  host.handle(stylePersonReadRpc, styleCalls.person);
  host.handle(styleLineCorrectRpc, createCorrectStyleHandler({ settings, resolveFolder: noteFolderResolver(setup) }));
  // LRN-6 (BT-5h/T-0230): Turn off and Use version n of a learned skill (writes and deletes in .claude/skills/zaki-{slug}/).
  const skillCalls = createSkillHandlers({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(skillsTurnOffRpc, skillCalls.turnOff);
  host.handle(skillsUseVersionRpc, skillCalls.useVersion);
  // LRN-6, LRN-4 (BT-5h/T-0232): the task type page reads its skill (read only) and turns Never back off (state/skills.json).
  const skillPageCalls = createSkillPageHandlers({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(skillsReadRpc, skillPageCalls.read);
  host.handle(skillsAllowDraftsRpc, skillPageCalls.allowDrafts);
  // LRN-4, LRN-5 (BT-5h/T-0247): the skill cards: list them, Approve (installs in .claude/skills/), Not yet (appends to
  // know-how/corrections.md) and Never (state/skills.json); each removes its card only when it succeeded.
  const skillCardCalls = createSkillCardHandlers({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(skillCardsListRpc, skillCardCalls.list);
  host.handle(skillsApproveRpc, skillCardCalls.approve);
  host.handle(skillCardsNotYetRpc, skillCardCalls.notYet);
  host.handle(skillCardsNeverRpc, skillCardCalls.never);
  // INT-2 (BT-5i/T-0259): whether the weekly interview is due, and Start, which opens one visible session in General's
  // workspace (writes state/interview.json and marks the questions it carried asked in state/questions.json).
  const interviewCalls = createInterviewHandlers({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(interviewDueRpc, (input) => interviewCalls.due(input));
  host.handle(interviewStartRpc, (input, context) => interviewCalls.start(input, context));
  // TRU-1 (BT-5i/T-0257): the trust-raise cards: list them, Accept (sets the level through the task type store's setTrust,
  // bound to the card he saw) and Dismiss (hides the same proposal for 30 days); each changes state/trust-cards.json.
  const trustCardCalls = createTrustCardHandlers({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(trustCardsListRpc, trustCardCalls.list);
  host.handle(trustCardsAcceptRpc, trustCardCalls.accept);
  host.handle(trustCardsDismissRpc, trustCardCalls.dismiss);
  // CAL-3 (BT-6c/T-0295): Refresh, a calendar pull of every switched-on connector now.
  registerCalendarRpcs(host, calendar);
  // CAL-5, MTG-5 (BT-6c/T-0296): one day's meetings with their briefs and linked tasks; it reads only and writes nothing.
  const readDay = createCalendarDayHandler(
    { settings, resolveFolder: noteFolderResolver(setup) },
    { now: () => new Date(), readStoredCalendar, isReading: calendar.isReading, readStoredBrief, isPreparing: preps.isPreparing },
  );
  host.handle(calendarDayRpc, (input, context) => readDay(input, context));
  // UI-30, TSK-16 (BT-6c/T-0303): a new task for a meeting from its card, handed to Zaki at once.
  const startMeetingTask = createStartMeetingTaskHandler({ settings, resolveFolder: noteFolderResolver(setup) });
  host.handle(calendarStartTaskRpc, (input, context) => startMeetingTask(input, context));
  // IDX-5: the brain for every interactive session, read fresh at each open.
  const removeBrainHook = host.addHook(
    "agent.open.before",
    createBrainHook({ settings, home: setup.home, resolveFolder: noteFolderResolver(setup), log: (line) => console.error(line) }),
  );
  // T-0077 (IDX-5, US-BRN-5): a new Claude session may Read wiki/ and index.md without asking.
  const removeBrainCreateHook = host.addHook(
    "agent.create.before",
    createBrainCreateHook({ settings, home: setup.home, resolveFolder: noteFolderResolver(setup), log: (line) => console.error(line) }),
  );
  // EPI-1, EPI-2 (BT-5f/T-0192): each finished turn of his visible chats recorded into its episode (writes in episodes/).
  const removeTurnRecorder = host.addHook("agent.turn.after", recorder.hook);
  return () => {
    removeBrainHook();
    removeBrainCreateHook();
    removeTurnRecorder();
    scheduler.stop();
    meetings.stop();
    catchUp.stop();
  };
}
