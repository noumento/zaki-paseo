// BT-6c/T-0297 (UI-29): SOURCE PINS. No unit test renders the calendar, so these hold the few facts about the view that
// its safety and its place rest on; what it looks like is walked in the app.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CLIENT = dirname(fileURLToPath(import.meta.url));
/** The file without its comment lines. */
const code = (file: string) =>
  readFileSync(join(CLIENT, file), "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");
const count = (text: string, part: string) => text.split(part).length - 1;

describe("calendar-view.tsx", () => {
  it("draws no Markdown, image or link component, while brain-body.tsx is seen to", () => {
    const risky = (text: string) => /\b(?:Markdown|Image|ImageBackground|ExternalLink|Linking|StreamedText)\b/.test(text);
    expect([risky(code("brain-body.tsx")), risky(code("calendar-view.tsx")), count(code("calendar-view.tsx"), "briefLines(props.text)")]).toEqual([true, false, 1]);
  });

  it("opens a web address in one place, and draws every link through BriefLink with a checked target", () => {
    const view = code("calendar-view.tsx");
    expect([count(view, "openExternal("), count(view, "openExternal(target.url)"), count(view, ".follow("), count(view, "<BriefLink "), count(view, "target={piece.target}"), count(view, "const target = linkTarget(props.address);")]).toEqual([1, 1, 1, 2, 1, 1]);
  });

  it("draws a useful link's label as sent, which the store keeps as plain text", () => {
    const view = code("calendar-view.tsx");
    expect([count(view, "label={link.label} address={link.target}"), count(view, "label={props.label} target={target}"), count(view, "{props.label}\n")]).toEqual([1, 1, 1]);
  });

  it("opens no meeting by itself", () => {
    const view = code("calendar-view.tsx");
    expect([count(view, "const [openKey, setOpenKey] = useState<string | null>(null);"), count(view, "setOpenKey("), count(view, "setOpenKey(key);")]).toEqual([1, 1, 1]);
  });

  it("never draws a title as sent, which may be empty", () => {
    expect([count(code("calendar-view.tsx"), "event.title"), count("{row.event.title}", "event.title")]).toEqual([0, 1]);
  });

  it("wires Refresh, the two suggestion buttons, the freshness line and both task lists", () => {
    const view = code("calendar-view.tsx");
    const wired = [
      "label={CALENDAR_WORDS.refresh} disabled={state.refreshing} onPress={calendar.refresh}",
      'calls.current.moveTask({ id, target: "todo" })',
      "calls.current.rejectTask({ id, reason })",
      "onPress={() => calendar.keep(task.taskId)}",
      "calendar.reject(task.taskId, task.title, chip.reason)",
      "{freshness(row, now)}",
      "{meetingTitle(event)}",
      "noticeOf(row, line)",
      "const { suggestions, tasks } = splitTasks(row);",
      "{suggestions.map((task) => (",
      "{tasks.map((task) => (",
      "{timeWords(event) + \" · \" + attendeeSummary(event)}",
    ];
    expect(wired.map((part) => count(view, part))).toEqual(wired.map(() => 1));
  });
});

describe("calendar-view.tsx, the lines that use the tested functions", () => {
  // [what breaks without it, the line]
  it.each([
    ["an action's line when its card is not open", "{calendar.notice.panel}</Text>"],
    ["an action's line on its card", "{calendar.notice.card}</Text>"],
    ["what came of an action", "if (alive.current && line !== null) say(line);"],
    ["an action that could not reach Zaki", "if (alive.current) say(unreachable(error));"],
    ["which card is open when a line arrives", "notice: noticePlace(notice, row === null ? null : openKey),"],
    ["where she pressed", "calendar.open(open ? null : key, event.nativeEvent.pageY, block.current)"],
    ["where the meeting and Today are", "block?.measureInWindow((_x, blockY) => frame.current?.measureInWindow((_left, frameY) => setTop(cardTop(pressY, blockY, frameY))));"],
    ["the card level with the press", "top: calendar.top, alignItems"],
    ["a long card scrolled to its end", "minHeight: row === null ? 0 : calendar.top + height + SPACE.l"],
    ["a short meeting's title beside its state", 'flexBasis: 0, minWidth: "55%"'],
    ["the state word cut before the title", "<Text style={[small, { flexShrink: 1, minWidth: 0 }]} numberOfLines={1}>"],
    ["the block's title", "          {view.title}\n"],
    ["the block's spoken label", "accessibilityLabel={view.label}"],
    ["the day's spoken label", "accessibilityLabel={day.label}"],
    ["a card kept open when its own day is pressed", "if (offset === state.offset) return;\n      open(null);"],
    ["the card's struck title", 'signs.struck ? { textDecorationLine: "line-through" } : null'],
    ["the word for a cancelled meeting", "{signs.off}</Text>"],
    // BT-6c/T-0303: the meeting's tasks, their chats, and the box.
    ["every task's row", "<MeetingTask key={task.taskId} calendar={calendar} task={task} states={props.states} />"],
    ["a task's own title", "lineHeight: 20 }}>{task.title}</Text>"],
    ["a task's state", "const state = rowState({ id: task.taskId, status: task.status }, props.states);"],
    ["the state in words", "{STATE_WORDS[state]}</Text>"],
    ["which button a task has", "const action = taskAction(task);"],
    ["Open chat only with a chat", 'action?.kind === "open" ? <Button variant="quiet" label={ACTION_LABELS["open-chat"]}'],
    ["Open chat opening that task's chat", "onPress={() => calendar.openChat(action.agentId, task.title)}"],
    ["Hand to Zaki only on a task that can be", 'action?.kind === "start" ? <Button label={ACTION_LABELS.start}'],
    ["Hand to Zaki handing over that task", "disabled={calendar.busy} onPress={() => calendar.handOver(task.taskId)}"],
    ["the box, for the open meeting", "<AskZaki calendar={calendar} meeting={row.meeting} />"],
    ["the box's name for a screen reader", "accessibilityLabel={CALENDAR_WORDS.ask}\n"],
    ["the box's hint", "placeholder={CALENDAR_WORDS.askHint}"],
    ["which meeting's words the box shows", "const text = typedFor(calendar.typed, key);"],
    ["the check of what she typed", "const { line, problem } = checkLine(text);"],
    ["what she typed, in the box", "value={text}\n"],
    ["what she types", "onChangeText={(next) => calendar.type(key, next)}"],
    ["a box that waits while a call runs", "editable={!calendar.busy}"],
    ["Enter", "onSubmitEditing={() => calendar.startLine(meeting)}"],
    ["the box's button, off for a line that cannot be sent", "disabled={calendar.busy || line === null} onPress={() => calendar.startLine(meeting)}"],
    ["what is wrong with her line", "{problem}</Text>"],
    ["her words by meeting", "type: (key: string, text: string) => setTyped((before) => withTyped(before, key, text)),"],
    ["the line sent as checked", "const { line } = checkLine(typedFor(typed, key));"],
    ["no call for a line that cannot be sent, or while one runs", "if (line === null || busy) return;"],
    ["the meeting and line sent", "calls.current.startNew({ meeting, line }).then("],
    ["what the answer to a new task says", "const says = newTaskSays(answer, canOpen());"],
    ["the box emptied only when the task is kept", 'if (says.made && alive.current) setTyped((before) => withTyped(before, key, ""));'],
    ["the line and chat of a new task", "return follows(says);"],
    ["a task handed over from its row", "act(calls.current.startTask({ id }).then((answer) => follows(startSays(answer, canOpen()))))"],
    ["a chat opened from its row", "const line = follows(openSays(agentId, title, canOpen()));"],
    ["where the chat is when it cannot be opened", "if (line !== null) say(line);"],
    ["whether Paseo can open a chat", "const canOpen = () => calls.current.openers.navigation !== undefined;"],
    ["the chat opened by Paseo, only while Today shows", "if (says.open !== null && alive.current) calls.current.openers.navigation?.openAgent({ agentId: says.open });"],
  ])("keeps %s", (_arm, line) => {
    expect(count(code("calendar-view.tsx"), line)).toBe(1);
  });
});

describe("Today", () => {
  it("gives the calendar Paseo's own way to open a chat", () => {
    expect(count(code("today-view.tsx"), "onOpenBrainPage: props.onOpenBrainPage, navigation: props.navigation }, today.refresh);")).toBe(1);
  });

  it("puts the calendar above Your brain in the side column, and lays an opened meeting over both of its layouts", () => {
    const view = code("today-view.tsx");
    const [column, panel, brain] = ["<Column width={BRAIN_COLUMN_WIDTH}>", "<CalendarPanel ", '<SectionHeader title="Your brain" />'].map((part) => view.indexOf(part));
    expect([0 < column && column < panel && panel < brain, count(view, "<CalendarPanel "), count(view, "return withMeeting("), count(view, "<MeetingBeside ")]).toEqual([true, 1, 2, 1]);
  });
});
