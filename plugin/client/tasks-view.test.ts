// BT-6d/T-0312 (UI-31, UI-32): SOURCE PINS. No unit test renders the Tasks tab, so these hold that the view hands each
// set to the functions come-back-list.test.ts proves, on the list's own day, and sends only what those functions make;
// what it looks like is walked in the app.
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

describe("tasks-view.tsx (UI-31, UI-32)", () => {
  it("counts a part once where it is written once and not where it is not, as the pins below need", () => {
    expect([count("a(b) a(b)", "a(b)"), count("a(b)", "a(c)"), count(code("tasks-view.tsx"), "export function TasksView(")]).toEqual([2, 0, 1]);
  });

  it("splits the listed tasks on the due groups' day, and gives every existing chip only the tasks not coming back", () => {
    const view = code("tasks-view.tsx");
    expect([
      count(view, "const day = groupDay(today, new Date());"),
      count(view, "groupDay("),
      count(view, "const split = splitComingBack(filtered, day);"),
      count(view, "const counts = chipCounts(split.listed, states);"),
      count(view, "chipCounts("),
      count(view, "const shown = shownListChip(chip, counts);"),
      count(view, "const rows = listRows(split, states, shown);"),
      count(view, "groupTasks(rows, day)"),
    ]).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it("shows Coming back before Not for me and Done, counted by its own rows", () => {
    const view = code("tasks-view.tsx");
    expect([
      count(view, "[COMING_BACK_CHIP, ...SET_ASIDE_CHIPS].map(setAsideToggle)"),
      count(view, 'const COMING_BACK_CHIP: ListChip = "coming-back";'),
      count(view, 'const count = id === "coming-back" ? split.comingBack.length : counts[id];'),
      count(view, 'shown === "coming-back" ? COME_BACK_LABELS.empty : emptyListLine(shown, suggestions)'),
    ]).toEqual([1, 1, 1, 1]);
  });

  it("offers Not now and Bring back now beside the usual actions, which stay as previewActions gives them", () => {
    const view = code("tasks-view.tsx");
    expect([
      count(view, "const layout = actionLayout(previewActions(task, today), task.status);"),
      count(view, "const extra = comeBackActions(task, today, day);"),
      count(view, "const comeBack = shownComeBack(task, day);"),
      count(view, "{layout.buttons.map((action, index) => renderAction(task, action, index))}"),
      count(view, 'extra.some((action) => action.kind === "bring-back")'),
      count(view, 'extra.some((action) => action.kind === "not-now")'),
      count(view, "<NotNowPanel "),
    ]).toEqual([1, 1, 1, 1, 1, 2, 1]);
  });

  it("sends set-aside only the input the panel made, and bring-back only the id; shows each answer as sent", () => {
    const view = code("tasks-view.tsx");
    expect([
      count(view, "rpc.current.setAsideTask(input)"),
      count(view, "rpc.current.setAsideTask("),
      count(view, "rpc.current.bringBackTask({ id })"),
      count(view, "rpc.current.bringBackTask("),
      count(view, "if (!result.ok) return comeBackRefusalLine(result);"),
      count(view, "() => rpc.current.bringBackTask({ id }),"),
      count(view, "onConfirm={setAside}"),
    ]).toEqual([1, 1, 1, 1, 2, 1, 1]);
  });

  it("clears the panel and the selection only for the task set aside, once the server says it was", () => {
    const view = code("tasks-view.tsx");
    expect([count(view, "setNotNowFor((before) => (before === input.id ? null : before));"), count(view, "setSelectedId((before) => (before === input.id ? null : before));")]).toEqual([1, 1]);
  });

  it("opens the reply only through openTarget, with replyTarget's checked target", () => {
    const view = code("tasks-view.tsx");
    expect([count(view, "? replyTarget(task) : null"), count(view, "onPress={() => openTarget(reply)}"), count(view, "openExternal(")]).toEqual([1, 1, 1]);
  });
});

describe("not-now-panel.tsx (UI-31)", () => {
  it("opens as panelStart says, sends what setAsideInput makes for chosenDay's day, and never names a status", () => {
    const panel = code("not-now-panel.tsx");
    expect([
      count(panel, "useState<PanelState>(() => panelStart(props.task))"),
      count(panel, "const on = chosenDay(state, props.day);"),
      count(panel, "props.onConfirm(setAsideInput(props.task.id, on, state.ticked, state.watch))"),
      count(panel, "props.onConfirm("),
      count(panel, "disabled={props.busy || on === null}"),
      count(panel, "status"),
    ]).toEqual([1, 1, 1, 1, 1, 0]);
  });

  it("draws the watch only in a TextInput, with no Markdown, image or link component", () => {
    const panel = code("not-now-panel.tsx");
    const risky = (text: string) => /\b(?:Markdown|Image|ExternalLink|Linking|StreamedText)\b/.test(text);
    expect([risky(code("brain-body.tsx")), risky(panel), count(panel, "value={state.watch}"), count(panel, "<TextInput")]).toEqual([true, false, 1, 1]);
  });
});

describe("the come-back lines and the day calendar (UI-31, UI-32; R10, R12)", () => {
  it("gives a row and the preview their come-back line on the list's day, and tells the set-aside from the server's task", () => {
    const view = code("tasks-view.tsx");
    expect([
      count(view, "subtitle={comeBackRowLine(task, day) ?? whyLine(task)}"),
      count(view, "const comeBackLine = comeBackPreviewLine(task, day);"),
      count(view, "<Text style={s.backLine}>{comeBackLine}</Text>"),
      count(view, "return setAsideNotice(result.task, day);"),
    ]).toEqual([1, 1, 1, 1]);
  });

  it("opens the calendar on gridStart's month, takes only dayGrid's selectable days, and names each chip by whenChipLabel", () => {
    const panel = code("not-now-panel.tsx");
    expect([
      count(panel, "useState(() => gridStart(props.day))"),
      count(panel, "const grid = dayGrid(month, props.day);"),
      count(panel, "disabled={!entry.selectable}"),
      count(panel, "onPress={() => setState({ ...state, picked: entry.day })}"),
      count(panel, "label={whenChipLabel(when, state.picked, props.day)}"),
      count(panel, "disabled={grid.prev === null}"),
      count(panel, "disabled={grid.next === null}"),
    ]).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });

  it("keeps one copy of the days and of the back line: imported from the files that own them, never written here", () => {
    const mine = ["come-back-list.ts", "task-labels.ts", "not-now-panel.tsx", "tasks-view.tsx"].map(code).join("\n");
    expect([
      count(mine, "function dayWords("),
      count(mine, "function dayGrid("),
      count(mine, "function addDays("),
      count(mine, "function backLine("),
      count(code("come-back-days.ts"), "export function dayGrid("),
      count(code("come-back-labels.ts"), "export function backLine("),
      count(code("come-back-list.ts"), 'import { addDays } from "./come-back-days";'),
      count(code("task-labels.ts"), 'import { backLine } from "./come-back-labels";'),
    ]).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
  });
});

describe("after the red-team round (rt1 S1, S2, N1)", () => {
  it("puts Bring back now before the usual buttons, and Not now after them (R3)", () => {
    const view = code("tasks-view.tsx");
    const at = (part: string) => [view.indexOf(part), view.lastIndexOf(part)];
    const [bring] = at("label={COME_BACK_LABELS.bringBack}");
    const [usual] = at("{layout.buttons.map((action, index) => renderAction(task, action, index))}");
    const [notNow] = at("label={COME_BACK_LABELS.notNow}");
    expect([bring > 0, bring < usual, usual < notNow, at("label={COME_BACK_LABELS.bringBack}")[0] === at("label={COME_BACK_LABELS.bringBack}")[1]]).toEqual([true, true, true, true]);
  });

  it("clears the selection after Bring back now only for that task, once the server says it was brought back", () => {
    const view = code("tasks-view.tsx");
    expect([count(view, "setSelectedId((before) => (before === id ? null : before));"), count(view, "if (!result.ok) return comeBackRefusalLine(result);")]).toEqual([1, 2]);
  });

  it("stops the watch box at the watch's own 80 characters", () => {
    const panel = code("not-now-panel.tsx");
    expect([count(panel, "maxLength={TASK_CAPS.watch}"), count(panel, "maxLength="), count(panel, "WATCH_INPUT_MAX")]).toEqual([1, 1, 0]);
  });
});

// BT-6d/T-0315 (UI-35): SOURCE PINS for Ask Zaki to draft a chase-up. showsChaseUp and chaseUpInput are proved in
// chase-up.test.ts; these hold that the view shows the button only on showsChaseUp's word on the list's day, inside the
// back line at the top of the preview, and sends only what chaseUpInput makes.
describe("tasks-view.tsx (UI-35)", () => {
  const BUTTON = "{showsChaseUp(task, day) ? <Button label={COME_BACK_LABELS.chaseUp} disabled={busy} onPress={() => start(task.id, true)} /> : null}";

  it("shows the chase-up button once, only on showsChaseUp's word on the list's day", () => {
    const view = code("tasks-view.tsx");
    expect([count(view, BUTTON), count(view, "showsChaseUp("), count(view, "COME_BACK_LABELS.chaseUp"), count(view, "start(task.id, true)")]).toEqual([1, 1, 1, 1]);
  });

  it("puts the chase-up button inside the back line, before the preview's meta line", () => {
    const view = code("tasks-view.tsx");
    const block = view.indexOf("{comeBackLine !== null ? (");
    const at = view.indexOf(BUTTON);
    const meta = view.indexOf('{view.meta !== "" ? (');
    expect([block > 0, block < at, at < meta]).toEqual([true, true, true]);
  });

  it("starts a task through one call, sending chaseUpInput's input for the chase-up and the id alone otherwise", () => {
    const view = code("tasks-view.tsx");
    expect([count(view, "rpc.current.startTask(chaseUp ? chaseUpInput(id) : { id })"), count(view, "rpc.current.startTask("), count(view, "chaseUpInput("), count(view, "function start(id: string, chaseUp = false)")]).toEqual([1, 1, 1, 1]);
  });
});

// BT-6d/T-0316 (UI-36): SOURCE PINS for the follow-up offered after Done. follow-up-offer.test.ts proves the offer, its
// day, its words and the input Yes sends; these hold that the view calls them and sends nothing else.
describe("the follow-up after Done (UI-36)", () => {
  it("sends Done as the one tasks.move call it sent before, from the Done button alone", () => {
    const view = code("tasks-view.tsx");
    expect([
      count(view, 'rpc.current.moveTask({ id, target: "done" })'),
      count(view, "rpc.current.moveTask("),
      count(view, "onPress={() => markDone(task.id)}"),
      count(view, "markDone("),
      count(view, 'case "done":'),
      count(view, "onPress={() => move(task.id, action.target)}"),
    ]).toEqual([1, 3, 1, 2, 1, 1]);
  });

  it("offers the follow-up only from the server's answer to Done, and shows a refusal as sent", () => {
    const view = code("tasks-view.tsx");
    expect([count(view, "setFollowUp(afterDone(result, day, selectedRef.current));"), count(view, "afterDone("), count(view, "return actionRefusalLine(result);")]).toEqual([1, 1, 3]);
  });

  it("reads the selection as it is when the answer to Done lands, not as it was when Done was pressed (rt1 S1)", () => {
    const view = code("tasks-view.tsx");
    expect([count(view, "const selectedRef = useRef<string | null>(null);"), count(view, "selectedRef.current = selectedId;"), count(view, "selectedRef.current")]).toEqual([1, 1, 2]);
  });

  it("shows the offer on its own done task, worded by followUpLine, and drops it when another task is chosen", () => {
    const view = code("tasks-view.tsx");
    expect([
      count(view, "followUp !== null && offerShown(followUp, task)"),
      count(view, "offerShown("),
      count(view, "{followUpLine(followUp, day)}"),
      count(view, "useEffect(() => setFollowUp((before) => (before !== null && before.id === selectedId ? before : null)), [selectedId]);"),
    ]).toEqual([1, 1, 1, 1]);
  });

  it("sends one set-aside call on Yes, with followUpInput's input, and nothing on No", () => {
    const view = code("tasks-view.tsx");
    expect([
      count(view, "onPress={() => setAside(followUpInput(followUp))}"),
      count(view, "followUpInput("),
      count(view, "rpc.current.setAsideTask("),
      count(view, "onPress={() => setFollowUp(null)}"),
      count(view, "setFollowUp("),
      count(view, "label={FOLLOW_UP_LABELS.yes}"),
      count(view, "label={FOLLOW_UP_LABELS.no}"),
    ]).toEqual([1, 1, 1, 1, 3, 1, 1]);
  });
});
