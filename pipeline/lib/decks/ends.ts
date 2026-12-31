/**
 * What closes the ends of runs: an end that another deck goes on from is cut off square against it,
 * any other one may follow its road down to the ground. Worked out here once, for heights.py and
 * for the deck lines, as only the heights tell which gaps are bridges.
 */
import { inOrder } from './pieces';
import { alongOf, type End, type Step } from './polyline';
import { TURN_LIMIT, turnDegrees, type BridgeRun } from './runs';

/** Sets of runs, by their place in the list. An end is closed while all the runs of one set stand. */
export type Closers = readonly (readonly number[])[];

export function isClosed(closers: Closers, stands: (run: number) => boolean): boolean {
  return closers.some((set) => set.every(stands));
}

type Line = Pick<BridgeRun, 'line'> & { lengthM: number };
const measured = (line: BridgeRun['line']): Line => ({ line, lengthM: alongOf(line).at(-1)! });

/** A run at a connector. */
interface Here {
  run: number;
  /** The end it has there; null where it passes through, or has both. */
  end: End | null;
}

/** For each run, what closes its two ends. */
export function closersOf(runs: readonly BridgeRun[]): [Closers, Closers][] {
  const lines = runs.map(({ line }) => measured(line));
  const at = new Map<string, Here[]>();
  for (const [run, { connectors }] of runs.entries()) {
    const [first, last] = [connectors[0].id, connectors.at(-1)!.id];
    for (const id of new Set(connectors.map((c) => c.id))) {
      const isEnd = (id === first) !== (id === last);
      const isInside = connectors.slice(1, -1).some((c) => c.id === id);
      const end = isEnd && !isInside ? (id === first ? 0 : 1) : null;
      at.set(id, [...(at.get(id) ?? []), { run, end }]);
    }
  }

  const turnOf = (a: Step<number>, b: Step<number>) =>
    turnDegrees([lines[a[0]], a[1]], [lines[b[0]], b[1]]);
  const goesOn = (a: Step<number>, b: Step<number>) => turnOf(a, b) <= TURN_LIMIT.road;
  /** How far an end turns into the road beyond it; Infinity with none. */
  const turnBeyond = ([run, end]: Step<number>): number => {
    const beyond = runs[run].approaches[end];
    return beyond.length > 0 ? turnDegrees([lines[run], end], [measured(beyond), 0]) : Infinity;
  };
  /** Whether an end keeps its way down before another. One with no road beyond has none to keep. */
  const ranksBefore = (a: Step<number>, b: Step<number>): boolean => {
    const [turnA, turnB] = [turnBeyond(a), turnBeyond(b)];
    if (turnA === turnB) return turnA === Infinity || inOrder(runs[a[0]].id, runs[b[0]].id) < 0;
    return turnA < turnB;
  };

  const closersAt = (run: number, end: End): Closers => {
    const { kind, connectors } = runs[run];
    const others = at.get(connectors.at(end === 0 ? 0 : -1)!.id)!.filter((o) => o.run !== run);
    if (kind !== 'road')
      return others
        .filter((o) => kind === 'path' || runs[o.run].kind !== 'path')
        .map((o) => [o.run]);

    const roads = others.filter((o) => runs[o.run].kind === 'road');
    const own: Step<number> = [run, end];
    const alone = roads.filter((o) => {
      if (o.end === null) return true;
      const other: Step<number> = [o.run, o.end];
      return goesOn(own, other) || ranksBefore(other, own);
    });
    // two that close it only together
    const rest = roads.filter((o) => !alone.includes(o)).map((o): Step<number> => [o.run, o.end!]);
    const pairs = rest.flatMap((a, i) =>
      rest.slice(i + 1).flatMap((b) => (goesOn(a, b) ? [[a[0], b[0]]] : []))
    );
    return [...alone.map((o) => [o.run]), ...pairs];
  };
  return runs.map((_, run) => [closersAt(run, 0), closersAt(run, 1)]);
}
