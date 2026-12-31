import { describe, expect, it } from 'vitest';
import { FLOOR_USES } from '../../../reference/lib/uses';
import { exactly } from '../../lib/floor';
import type { FloorJob, FloorMove, FloorSize, UnsureWork } from '../../lib/form';
import { cellOf, CONTEXT, historyOf } from '../../test/make';
import { job } from '../../test/work';
import { moves } from './moves';

const move = (from: FloorMove['from'], to: FloorMove['to'], size: FloorSize | null): FloorJob =>
  job({ events: { completed: '2012-02-01' }, moved: [{ from, to, size }] });
const readings = (jobs: FloorJob[], unsure: UnsureWork[] = []) =>
  moves.read(historyOf([], { jobs, unsure }), CONTEXT);
/** The lines with a value above 0, as `[id, cell, value]`. */
const heldBy = (jobs: FloorJob[]) =>
  readings(jobs)
    .filter((r) => r.value)
    .map((r) => [r.line, r.cell, r.value]);

describe('changes of use', () => {
  it('puts a garage made into a home on its own line only', () => {
    expect(heldBy([move('parking', 'housing', exactly(600))])).toEqual([
      ['work/parking-to-homes', '2012', 600]
    ]);
  });

  it('puts offices made into homes out of offices, into housing and on their own line', () => {
    expect(heldBy([move('office', 'housing', exactly(10_000))])).toEqual([
      ['work/into-housing', '2010 to 2014', 2000],
      ['work/out-of-office', '2010 to 2014', 2000],
      ['work/office-to-homes', '2010 to 2014', 2000],
      ['work/jobs-changing-use', '2012', 1]
    ]);
  });

  it('puts a garage made into offices into offices, and out of no use', () => {
    expect(heldBy([move('parking', 'office', exactly(10_000))])).toEqual([
      ['work/into-office', '2010 to 2014', 2000],
      ['work/jobs-changing-use', '2012', 1]
    ]);
  });

  it('counts a change with no size, and widens the high of its lines by the middle one', () => {
    const got = readings([
      move('office', 'retail', exactly(5000)),
      move('office', 'retail', exactly(15_000)),
      move('office', 'retail', null)
    ]);
    expect(cellOf(got, 'work/into-retail', '2010 to 2014')).toMatchObject({
      value: 4000,
      high: 6000,
      n: 3,
      unsized: 1
    });
    expect(cellOf(got, 'work/jobs-changing-use', '2012')).toMatchObject({ value: 3, high: 3 });
  });

  it('widens two lines by the unsure permits, each by its own kind', () => {
    const got = readings(
      [move('parking', 'housing', exactly(600)), move('office', 'retail', exactly(5000))],
      [
        { what: 'adds', year: 2012, chance: 0.9 },
        { what: 'changes', year: 2012, chance: 0.4 },
        { what: 'fromParking', year: 2012, chance: 0.5 }
      ]
    );
    expect(cellOf(got, 'work/jobs-changing-use', '2012')).toMatchObject({ value: 1, high: 1.4 });
    expect(cellOf(got, 'work/parking-to-homes', '2012')).toMatchObject({ value: 600, high: 900 });
    expect(cellOf(got, 'work/into-retail', '2010 to 2014')).toMatchObject({ high: 1000 });
  });

  it('needs what the table says, line by line', () => {
    expect(moves.lines.map((l) => [l.id, l.yearly])).toEqual([
      ...FLOOR_USES.flatMap((use) => [
        [`work/into-${use}`, false],
        [`work/out-of-${use}`, false]
      ]),
      ['work/office-to-homes', false],
      ['work/parking-to-homes', true],
      ['work/jobs-changing-use', true]
    ]);
    for (const line of moves.lines) expect(line.needs).toEqual(['floor-area', 'floor-jobs']);
    expect(moves.lines.some((l) => l.manyRecords)).toBe(false);
  });
});
