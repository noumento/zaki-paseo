// BT-5c/T-0134 (UI-8): Sort mode's keys are exactly the plain letters T-0128 measured reaching a focused
// plugin view on Paseo 0.19.1, and any modifier, a held-down repeat, the open reason chooser or a call in
// flight makes a key do nothing.
import { describe, expect, it } from "vitest";
import { focusTracker, keyAction, SORT_KEYS } from "./sort-keys";

/** T-0128 (events.jsonl 20:18:16-20:19:16): the plain letters measured one by one as reaching the view. Typed by hand. */
const MEASURED_LETTERS = ["j", "k", "a", "h", "l", "n", "u", "z", "d", "s"];

const open = { choosing: false, busy: false };

describe("sort keys (UI-8)", () => {
  it("sort keys map z, k, l, n and u to the four actions and Undo and act only on a plain press when Sort is idle", () => {
    const plain = (key: string) => keyAction({ key }, open);
    expect([
      { ...SORT_KEYS },
      Object.keys(SORT_KEYS).every((key) => MEASURED_LETTERS.includes(key)),
      ["z", "k", "l", "n", "u", "K", "j", "Enter", " ", "Escape"].map(plain),
      // Paseo's React Native web view hands a synthetic event whose nativeEvent carries the flags.
      keyAction({ key: "k", nativeEvent: { key: "k", metaKey: true } }, open),
      keyAction({ key: "k", metaKey: true }, open),
      keyAction({ key: "k", ctrlKey: true }, open),
      keyAction({ key: "k", altKey: true }, open),
      keyAction({ key: "K", shiftKey: true }, open),
      keyAction({ key: "z", metaKey: true }, open),
      keyAction({ key: "k", repeat: true }, open),
      keyAction({ key: "k" }, { choosing: true, busy: false }),
      keyAction({ key: "k" }, { choosing: false, busy: true }),
      keyAction({}, open),
    ]).toEqual([
      { z: "hand", k: "keep", l: "later", n: "not_for_me", u: "undo" },
      true,
      // "K" with no Shift is Caps Lock: still a plain press.
      ["hand", "keep", "later", "not_for_me", "undo", "keep", null, null, null, null],
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  // BT-6d/T-0314 (UI-34): while the Later panel is open, Enter on Sort's own view takes In a bit and Escape closes the
  // panel; Enter on a focused chip is left to that chip. Not yet measured reaching the view in Paseo (the walk proves it).
  it("sort keys take In a bit on Enter pressed on the view and close on Escape only while the Later panel is open", () => {
    const VIEW = { node: "view" };
    const CHIP = { node: "chip" };
    const later = { ...open, laterOpen: true };
    const on = (key: string, target: unknown, over: object = {}) => ({ key, target, currentTarget: VIEW, ...over });
    expect([
      keyAction(on("Enter", VIEW), later),
      keyAction(on("Enter", CHIP), later),
      keyAction({ key: "Enter" }, later),
      keyAction(on("Escape", CHIP), later),
      keyAction(on("Escape", VIEW), later),
      // Paseo's web view: the key in nativeEvent, the targets on the synthetic event.
      keyAction({ key: "Enter", target: VIEW, currentTarget: VIEW, nativeEvent: { key: "Enter" } }, later),
      keyAction(on("Enter", VIEW), open),
      keyAction(on("Escape", VIEW), open),
      ["z", "k", "l", "n", "u"].map((key) => keyAction(on(key, CHIP), later)),
      keyAction(on("Enter", VIEW, { shiftKey: true }), later),
      keyAction(on("Escape", VIEW, { repeat: true }), later),
      keyAction(on("Enter", VIEW), { ...later, choosing: true }),
      keyAction(on("Escape", VIEW), { ...later, busy: true }),
    ]).toEqual(["later", null, null, "close", "close", "later", null, null, ["hand", "keep", "later", "not_for_me", "undo"], null, null, null, null]);
  });

  it("sort focus tracker takes focus back only when focus was inside Sort mode and nothing moved it out when a card changes", () => {
    const steps: boolean[] = [];
    const tracker = focusTracker();
    // Mounting is not a press inside Sort mode: no focus is taken.
    steps.push(tracker.shouldRefocus());
    // He clicks a button inside Sort mode.
    tracker.focus();
    steps.push(tracker.shouldRefocus());
    // Focus moves between two of Sort's own buttons (blur, then focus).
    tracker.blur();
    tracker.focus();
    steps.push(tracker.shouldRefocus());
    // He clicks into another Paseo input while a call runs: focus leaves Sort mode, so nothing takes it back.
    tracker.blur();
    steps.push(tracker.shouldRefocus());
    steps.push(tracker.shouldRefocus());
    expect(steps).toEqual([false, true, true, false, false]);
  });
});
