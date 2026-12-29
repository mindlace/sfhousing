/**
 * Keeps the answers from an engine under test: while it runs, the readers of the committed files,
 * the raw cache and the record throw.
 *
 * A read moved to before the run, as a module loads or an engine is made, is the same fault, and
 * nothing here sees it: replay/boundary.spec.ts holds the engines' imports to it. Neither then nor
 * as it runs may an engine read the record, a sale after the start, the market's series or a later
 * law. It has the start, the market month by month and `laws`.
 */

/** What the run at work was refused; null when none is. */
let refusals: Error[] | null = null;

/**
 * Runs an engine; until it returns or throws, refuseDuringRun throws. An engine that catches a
 * refusal and goes on fails all the same, once it returns.
 */
export function duringRun<T>(act: () => T): T {
  const before = refusals;
  const own: Error[] = [];
  refusals = own;
  try {
    const made = act();
    if (own.length > 0) throw own[0];
    return made;
  } finally {
    refusals = before;
  }
}

/** Throws `message`, and holds it against the run at work. */
export function refuse(message: string): never {
  const refusal = new Error(message);
  refusals?.push(refusal);
  throw refusal;
}

/** Throws `${what}: an engine may not read this as it runs`. */
export function refuseDuringRun(what: string): void {
  if (refusals) refuse(`${what}: an engine may not read this as it runs`);
}
