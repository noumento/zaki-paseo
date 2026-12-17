// BT-5e/T-0185 (PG-13): "Linked from" at the foot of the page, as plain functions the unit tier runs in Node.
// The list is the server's pages.linked-from answer, parsed by the call's own schema: each row is a page path the
// server answered and its name as text (the path without ".md"); a press opens that path by PG-5's route
// (openTreePage, in the tab). An empty answer shows nothing; a cut answer adds one sentence; a failed answer shows
// the existing one-line failure. The asker runs one scan at a time for a tab: a request while one runs asks once
// more after it ends, so answers arrive in order and a save never starts a second scan beside the first.
import { PAGE_EXTENSION } from "../shared/page-names";
import { pagesLinkedFromRpc } from "../shared/pages-rpc";
import { unreachableLine } from "./failure-lines";
import { LIST_FAILED_LINE } from "./page-list";
import { pageAnswerLine } from "./project-labels";

/** The sentence under a cut answer (ruling Q3). */
export const LINKED_FROM_CUT_LINE = "Some pages were not read, so this list may be incomplete.";

export type LinkedFromRow = { path: string; name: string };
export type LinkedFromView = { kind: "none" } | { kind: "rows"; rows: LinkedFromRow[]; cutLine: string | null } | { kind: "line"; line: string };

/** What the foot of the page shows for an answer of pages.linked-from. */
export function linkedFromView(answer: unknown): LinkedFromView {
  const parsed = pagesLinkedFromRpc.output.safeParse(answer);
  if (!parsed.success) return { kind: "line", line: LIST_FAILED_LINE };
  const value = parsed.data;
  if (!value.ok) return { kind: "line", line: pageAnswerLine(value) };
  if (value.paths.length === 0 && !value.cut) return { kind: "none" };
  const rows = value.paths.map((path) => ({ path, name: path.slice(0, -PAGE_EXTENSION.length) }));
  return { kind: "rows", rows, cutLine: value.cut ? LINKED_FROM_CUT_LINE : null };
}

/** What the foot of the page shows when the call itself failed. */
export function linkedFromFailure(error: unknown): LinkedFromView {
  return { kind: "line", line: unreachableLine(error) };
}

export type LinkedFromAsker = { request(): void; dispose(): void };

/** One scan at a time: request() starts one, or, while one runs, asks once more after it ends. */
export function createLinkedFromAsker(ask: () => Promise<unknown>, show: (view: LinkedFromView) => void): LinkedFromAsker {
  let running = false;
  let again = false;
  let disposed = false;
  const run = () => {
    running = true;
    again = false;
    let asked: Promise<unknown>;
    try {
      asked = ask();
    } catch (error) {
      // A call that throws before it answers must not leave the asker running for good.
      asked = Promise.reject(error);
    }
    asked.then(
      (answer) => !disposed && show(linkedFromView(answer)),
      (error) => !disposed && show(linkedFromFailure(error)),
    ).finally(() => {
      running = false;
      if (again && !disposed) run();
    });
  };
  return {
    request() {
      if (disposed) return;
      if (running) again = true;
      else run();
    },
    dispose() {
      disposed = true;
    },
  };
}
