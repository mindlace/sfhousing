/**
 * Keeps the answers from an engine under test: while it runs, the readers of the committed files,
 * the raw cache and the record throw. What an engine needs of a file it reads before its run.
 */

let running = false;

/** Runs an engine; until it returns or throws, refuseDuringRun throws. */
export function duringRun<T>(act: () => T): T {
  const before = running;
  running = true;
  try {
    return act();
  } finally {
    running = before;
  }
}

/** Throws `${what}: an engine may not read this as it runs`. */
export function refuseDuringRun(what: string): void {
  if (running) throw new Error(`${what}: an engine may not read this as it runs`);
}
