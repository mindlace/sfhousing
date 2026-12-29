import { join, resolve } from 'node:path';
import type { Io } from '../cli';
import { readData } from '../lib/files';
import type { LotChange, LotRow, RollRow } from '../lots/facts';
import { theRecord } from '../record/sites';
import { compareWithRoll, START_BAR, type Change, type Comparison } from '../start/compare';
import { stateOf } from './start';

const LOTS = 'replay/data/lots';
const FROM = 2007;
const LATER = 2015;
const LARGEST = 20;

const changeLine = (name: string, c: Omit<Change, 'lots'>): string =>
  `${name}: roll ${c.rollChange}, history ${c.historyChange}, gap ${c.gap.toFixed(3)}`;

function report(got: Comparison, io: Io): void {
  io.out(`lots judged ${got.lots}, with a difference ${got.differences.length}`);
  io.out(changeLine('homes added', got));
  io.out(`bar ${START_BAR}: ${got.gap <= START_BAR ? 'met' : 'missed'}`);
  io.out('causes (history less roll: lots, homes, over, under)');
  const all = (of: 'homes' | 'over' | 'under') => got.causes.reduce((sum, c) => sum + c[of], 0);
  for (const c of got.causes) io.out(`  ${c.cause}: ${c.lots}, ${c.homes}, ${c.over}, ${c.under}`);
  io.out(`  all: ${got.differences.length}, ${all('homes')}, ${all('over')}, ${all('under')}`);
  io.out(`largest ${LARGEST} lots (homes ${FROM}, homes ${LATER}, history, cause)`);
  for (const d of got.differences.slice(0, LARGEST)) {
    io.out(`  lot:${d.lot} ${d.earlier}, ${d.later}, ${d.history}, ${d.cause}`);
  }
  for (const [year, lost] of [
    [FROM, got.tooSmall.earlier],
    [LATER, got.tooSmall.later]
  ] as const) {
    io.out(`roll ${year}, more homes than the floor holds: lots ${lost.lots}, homes ${lost.homes}`);
  }
  io.out('left out of both sides (lots, homes on each roll, homes in the history)');
  for (const o of got.outside) {
    io.out(`  ${o.group}: ${o.lots}, ${o.earlier}, ${o.later}, ${o.history}`);
  }
  const { works, added, removed } = got.leftOut;
  io.out(`work reaching no lot on both rolls ${works}, homes added ${added}, removed ${removed}`);
  io.out(`work with no figure for its homes ${got.withoutFigure}`);
  io.out('not judged');
  io.out(`  ${changeLine('lots on both rolls, unknown read as 0', got.zeroed)}`);
  io.out(`  ${changeLine('the whole city', got.city)}`);
}

/** The state of 2007 and the history's work after it, beside the 2015 roll. */
export function startComparison(repoRoot: string): Comparison {
  const read = <T>(name: string) => readData<T>(join(repoRoot, LOTS), name);
  const earlier = read<RollRow>(`roll-${FROM}`);
  return compareWithRoll(
    // The comparison reads no sale, and those before 2007 are not committed.
    stateOf(repoRoot, FROM, earlier, new Map()),
    theRecord(repoRoot).history,
    read<RollRow>(`roll-${LATER}`),
    `${LATER}-01-01`,
    { earlier, lots: read<LotRow>('lots'), changes: read<LotChange>('changes') }
  );
}

/** Exit 1 past the bar. */
export async function run(args: string[], io: Io): Promise<number> {
  if (args.length > 0) {
    io.err('start-check takes nothing');
    return 2;
  }
  const got = startComparison(resolve(import.meta.dirname, '../..'));
  report(got, io);
  return got.gap <= START_BAR ? 0 : 1;
}
