// BT-6c/T-0303 (UI-30, CAL-5): calendar.start-task as the server entry registers it, and the day read that lists its task.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import contribute from "../../index.server";
import { type CalendarDay, meetingRefOf } from "../../shared/calendar";
import { calendarStartTaskRpc, type CalendarStartTaskOutput } from "../../shared/meeting-tasks-rpc";
import { writeStoredCalendar } from "../calendar/store";
import { MEETING } from "../meetings/meeting.fixture";
import { nodeStoreFs } from "../runs-store";
import { createFakeAgentDirectory, createFakeServer, createFakeWorkspaces, fakeDirectoryEntry } from "../testing/fake-paseo";
import { stubPaseoHome } from "../testing/paseo-home";

let undo: (() => void)[] = [];
afterEach(() => {
  for (const step of undo.reverse()) step();
  undo = [];
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it("the registered start makes the meeting's task and chat, and the day read then lists both on the meeting", async () => {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zaki-t0303-entry-")));
  undo.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const paseoHome = stubPaseoHome();
  undo.push(() => paseoHome.restore());
  const [home, zaki] = [path.join(tmp, "home"), path.join(tmp, "Zaki")];
  fs.mkdirSync(home);
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"]) vi.stubEnv(name, undefined);
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(MEETING.start) });
  const server = createFakeServer();
  undo.push(contribute(server));
  server.setSettingsValues("zaki", { folder: zaki, sources: [] });
  const spaces = createFakeWorkspaces();
  spaces.agents.script({});
  const call = (name: string, input: unknown, paseo: unknown = spaces.paseo) => (server.handlers.get(name)!.handler as unknown as (input: unknown, context: unknown) => Promise<unknown>)(input, { paseo });
  expect(await call("setup.run", {})).toMatchObject({ state: "ok" });
  fs.writeFileSync(path.join(zaki, "state", "connectors.json"), JSON.stringify({ schema: 1, switchedOn: ["claude_ai_Alpha"], rulings: [] }));
  const event = { ...MEETING, connector: "alpha" };
  await writeStoredCalendar(zaki, { schema: 1, connector: "alpha", readAt: MEETING.start, events: [event], lastPull: null }, { fs: nodeStoreFs, now: () => new Date() });

  const answer = (await call("calendar.start-task", { meeting: meetingRefOf(event), line: "Find their latest press" })) as CalendarStartTaskOutput;
  const taskId = answer.ok ? answer.task.id : "";
  // The session Paseo now lists carries the metadata Start gave it.
  const created = spaces.calls.flatMap((one) => (one.op === "agents.create" ? [one.options.metadata] : []));
  const directory = createFakeAgentDirectory([fakeDirectoryEntry({ id: "agent-1", metadata: created[0] })]);
  const day = (await call("calendar.day", { offset: 0 }, directory.paseo)) as CalendarDay;
  expect([calendarStartTaskRpc.output.safeParse(answer).error, answer.ok && answer.start.ok, day.events.map((row) => [row.event.id, row.tasks])]).toEqual([
    undefined,
    true,
    [[MEETING.id, [{ taskId, title: "Find their latest press", status: "in_progress", agentId: "agent-1" }]]],
  ]);
  expect(taskId).toMatch(/^t-[0-9a-f]{12}$/);
});
