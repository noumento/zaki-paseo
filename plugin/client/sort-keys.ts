/**
 * BT-5c/T-0134 (UI-8): Sort mode's keys. Only plain letters that T-0128 measured reaching a focused plugin
 * view on Paseo 0.19.1 (z, k, l, n, u), the prototype's letters for the four actions and Undo. A key with any
 * modifier (Command, Control, Option or Shift), a repeat from holding it down, any key while the reason
 * chooser or its note is open (so typing a note never sorts) and any key while a call is in flight do
 * nothing. Buttons do everything keys do. Pure, so the map and the filter are tested without rendering.
 */
export type SortKeyAction = "hand" | "keep" | "later" | "not_for_me" | "undo";

export const SORT_KEYS: Readonly<Record<string, SortKeyAction>> = Object.freeze({ z: "hand", k: "keep", l: "later", n: "not_for_me", u: "undo" });

/** The part of a key event this reads: React Native web's synthetic event, or the DOM event in its nativeEvent. */
export interface KeyEventLike {
  key?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  nativeEvent?: KeyEventLike;
}

export function keyAction(event: KeyEventLike, state: { choosing: boolean; busy: boolean }): SortKeyAction | null {
  if (state.choosing || state.busy) return null;
  const e = event.nativeEvent ?? event;
  if (e.metaKey === true || e.ctrlKey === true || e.altKey === true || e.shiftKey === true || e.repeat === true) return null;
  const key = e.key;
  // A single letter only; "K" with no Shift is Caps Lock, still a plain press.
  if (typeof key !== "string" || key.length !== 1) return null;
  return Object.hasOwn(SORT_KEYS, key.toLowerCase()) ? SORT_KEYS[key.toLowerCase()] : null;
}

/**
 * Red-team B1 (round 1): Sort mode takes keyboard focus back only when focus was inside it and left only
 * because Sort itself removed the focused button (a card change, the chooser closing). It starts outside, so
 * mounting takes no focus; a blur (focus leaving Sort mode, or moving between its own buttons, which a focus
 * then follows) clears it. So letters he types into another Paseo input never reach Sort's keys.
 */
export function focusTracker() {
  let inside = false;
  return {
    focus() {
      inside = true;
    },
    blur() {
      inside = false;
    },
    shouldRefocus: () => inside,
  };
}
