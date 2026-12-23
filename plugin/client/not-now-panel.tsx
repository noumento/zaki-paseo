// BT-6d/T-0312 (UI-31): the Not now panel, a component of its own so later controls can sit beside it. It asks when the
// task should come back (Next week chosen as it opens) and offers "Bring it back sooner if I hear from" with Zaki's
// guess in a one-line box, ticked only when there is a guess. Confirming hands the tab the set-aside input; the panel
// never sends a status, and the server decides (TSK-18). The guess and what she types are plain text in a TextInput.
// Another day opens a month calendar (dayGrid of come-back-days.ts, R12): only a day after today and within a year can
// be pressed. Every word comes from task-labels.ts and come-back-days.ts; every rule from come-back-list.ts.
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { TASK_CAPS, type Task } from "../shared/tasks";
import { dayGrid, dayWords, monthWords, WEEK_HEADINGS } from "./come-back-days";
import { chosenDay, gridStart, panelStart, type PanelState, setAsideInput, WHEN_CHOICES } from "./come-back-list";
import { COME_BACK_LABELS, whenChipLabel } from "./task-labels";
import { Button, Chip } from "./ui/components";
import { SPACE } from "./ui/look";

/** One day's column in the month calendar. */
const CELL_WIDTH = 44;

export function NotNowPanel(props: {
  task: Task;
  /** Her today, the day the list is grouped on. */
  day: string;
  busy: boolean;
  textStyle: object;
  mutedStyle: object;
  inputStyle: object;
  onConfirm: (input: { id: string; on: string; watch: string | null }) => void;
  onCancel: () => void;
}) {
  const [state, setState] = useState<PanelState>(() => panelStart(props.task));
  const [month, setMonth] = useState(() => gridStart(props.day));
  const on = chosenDay(state, props.day);
  const grid = dayGrid(month, props.day);
  const wrap = { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: SPACE.s };
  const week = { flexDirection: "row" as const, gap: SPACE.xs };
  const cell = { width: CELL_WIDTH, alignItems: "center" as const };
  return (
    <View style={{ gap: SPACE.s }}>
      <Text style={props.textStyle}>{COME_BACK_LABELS.heading}</Text>
      <View style={wrap}>
        {WHEN_CHOICES.map((when) => (
          <Chip key={when} label={whenChipLabel(when, state.picked, props.day)} selected={state.when === when} onPress={() => setState({ ...state, when })} />
        ))}
      </View>
      {state.when === "a-day" ? (
        <View style={{ gap: SPACE.xs }}>
          <View style={wrap}>
            <Button variant="quiet" label={"\u2039"} accessibilityLabel={COME_BACK_LABELS.previousMonth} disabled={grid.prev === null} onPress={() => (grid.prev === null ? undefined : setMonth(grid.prev))} />
            <Text style={props.textStyle}>{monthWords(grid.month)}</Text>
            <Button variant="quiet" label={"\u203a"} accessibilityLabel={COME_BACK_LABELS.nextMonth} disabled={grid.next === null} onPress={() => (grid.next === null ? undefined : setMonth(grid.next))} />
          </View>
          <View style={week}>
            {WEEK_HEADINGS.map((heading) => (
              <View key={heading} style={cell}>
                <Text style={props.mutedStyle}>{heading}</Text>
              </View>
            ))}
          </View>
          {grid.weeks.map((days, row) => (
            <View key={grid.month + "|" + row} style={week}>
              {days.map((entry, column) =>
                entry === null ? (
                  <View key={"empty|" + column} style={cell} />
                ) : (
                  <View key={entry.day} style={cell}>
                    <Button
                      variant={entry.day === state.picked ? "primary" : "quiet"}
                      label={String(Number(entry.day.slice(8)))}
                      accessibilityLabel={dayWords(entry.day, props.day)}
                      disabled={!entry.selectable}
                      onPress={() => setState({ ...state, picked: entry.day })}
                    />
                  </View>
                ),
              )}
            </View>
          ))}
        </View>
      ) : null}
      <Chip label={COME_BACK_LABELS.watch} selected={state.ticked} onPress={() => setState({ ...state, ticked: !state.ticked })} />
      {state.ticked ? (
        <TextInput
          accessibilityLabel={COME_BACK_LABELS.watchBox}
          placeholder={COME_BACK_LABELS.watchBox}
          maxLength={TASK_CAPS.watch}
          style={props.inputStyle}
          value={state.watch}
          onChangeText={(watch) => setState({ ...state, watch })}
        />
      ) : null}
      <View style={wrap}>
        <Button
          variant="primary"
          label={COME_BACK_LABELS.confirm}
          accessibilityLabel={COME_BACK_LABELS.confirm + ": " + props.task.title}
          disabled={props.busy || on === null}
          onPress={() => {
            if (on !== null) props.onConfirm(setAsideInput(props.task.id, on, state.ticked, state.watch));
          }}
        />
        <Button variant="quiet" label={COME_BACK_LABELS.cancel} onPress={props.onCancel} />
      </View>
    </View>
  );
}
