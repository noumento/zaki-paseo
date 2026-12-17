// One process-wide lock for every change to a task file (BT-3/T-0089, orchestrator ruling): each change
// reads a task, decides from the status in the file and writes it back, so two changes running together
// could both read the same status (two clicks on Reject would append two rule lines; a compile merge
// could write back a status he has just changed). Every task change runs inside withTaskWriteLock, one
// after another, in the order the calls arrived.

/** The end of the chain: settles when the last queued change has finished, whether it failed or not. */
let tail: Promise<unknown> = Promise.resolve();

/**
 * Runs `fn` after every change queued before it has finished, and returns its result. A change that
 * fails (by rejecting or by throwing at once) passes its error to its own caller only: the next change
 * still runs.
 */
export function withTaskWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  // Run as a reaction, so a synchronous throw becomes this call's rejection rather than escaping here.
  const run = tail.then(() => fn());
  tail = run.catch(() => undefined);
  return run;
}
