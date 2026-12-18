import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CannotRun } from '../lib/cannot-run';
import { readPicks } from './server';

/** The sets of picks of a source in a folder, oldest first: `<made>[-<n>]-<source>.json`. */
export function picksSets(dir: string, source = 'building-boxes'): string[] {
  if (!existsSync(dir)) return [];
  const pattern = new RegExp(`^(\\d{4}-\\d{2}-\\d{2})(?:-(\\d+))?-${source}\\.json$`);
  const order = (name: string): [string, number] => {
    const m = name.match(pattern)!;
    return [m[1], Number(m[2] ?? 1)];
  };
  return readdirSync(dir)
    .filter((name) => pattern.test(name))
    .sort((a, b) => {
      const [madeA, nA] = order(a);
      const [madeB, nB] = order(b);
      return madeA < madeB ? -1 : madeA > madeB ? 1 : nA - nB;
    })
    .map((name) => join(dir, name));
}

/** The newest set with a pick for every pair; a newer one still being picked is passed over. */
export function newestFinishedPicks(dir: string, source: string): string {
  const sets = picksSets(dir, source);
  if (sets.length === 0)
    throw new CannotRun("check 4 needs the partner's picks in massing/data/picks/");
  const finished = sets.filter((file) => {
    const picks = readPicks(file);
    return picks.picks.length === picks.pairs.length;
  });
  if (finished.length === 0)
    throw new CannotRun(`no finished set of picks in ${dir}: every pair needs a pick`);
  return finished[finished.length - 1];
}
