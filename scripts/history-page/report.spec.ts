import { describe, expect, it } from 'vitest';
import type { CityCount, HistoryFile } from '../../src/lib/history/file';
import { parseHistoryFile } from '../../src/lib/history/file';
import { building, demolition, historyFile } from '../../src/lib/history/fixtures/build-file';
import hand from '../../src/lib/history/fixtures/hand.json';
import { byYear, historyReport, largestDifferences } from './report';

/** The rows of the markdown table under `heading`, as cells. */
function table(markdown: string, heading: string): string[][] {
  const lines = markdown.split('\n');
  const at = lines.indexOf(heading);
  if (at < 0) throw new Error(`no ${heading}`);
  const rows: string[][] = [];
  for (const line of lines.slice(at + 1)) {
    if (line.startsWith('#')) break;
    if (!line.startsWith('|') || line.startsWith('| -')) continue;
    rows.push(
      line
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim())
    );
  }
  return rows.slice(1);
}

const alteration = (id: string, city: CityCount) => ({
  id,
  project: id,
  lots: ['0001009'],
  kind: 'alteration' as const,
  before: 2,
  after: 6,
  city
});

/** A small file: two buildings, a oneBuilding pair, two listed alterations and a demolition. */
function smallFile(): { file: HistoryFile; city: Map<string, CityCount> } {
  const file = historyFile(
    [
      building('permit:201401010001', ['0001001'], {
        delivered: '2016-03-01',
        certificates: [{ day: '2016-03-01', homes: 20 }],
        homesPermitted: 22,
        city: { netHomes: 22, day: '2016-04-01' }
      }),
      building('permit:201201010002', ['0001002'], {
        delivered: '2014-06-01',
        certificates: [{ day: '2014-06-01', homes: 10 }]
      }),
      building('permit:201501010003', ['0001003'], {
        project: 'pair',
        delivered: '2021-04-01',
        certificates: [
          { day: '2021-04-01', homes: 60 },
          { day: '2021-10-01', homes: 40 }
        ],
        homesPermitted: 100,
        oneBuilding: ['permit:201501010004']
      }),
      building('permit:201501010004', ['0001003'], {
        project: 'pair',
        filedAs: 'alteration',
        homesPermitted: null,
        homes: 100,
        before: 0,
        after: 100,
        delivered: '2021-05-03',
        oneBuilding: ['permit:201501010003'],
        city: { netHomes: 100, day: '2021-05-03' }
      }),
      alteration('permit:200901010005', { netHomes: 4, day: '2010-07-01' }),
      alteration('permit:201001010006', { netHomes: -1, day: '2011-02-01' }),
      demolition('permit:201101010007', ['0001004'], {
        issued: '2011-06-01',
        completed: '2012-05-01',
        homesRemoved: 3,
        city: { netHomes: -2, day: '2012-05-01' }
      })
    ],
    ['0001001', '0001002', '0001003', '0001004', '0001009'].map((id) => ({ id }))
  );
  const city = new Map<string, CityCount>([
    ['permit:201401010001', { netHomes: 22, day: '2016-04-01' }],
    ['permit:201501010004', { netHomes: 100, day: '2021-05-03' }],
    ['permit:200901010005', { netHomes: 4, day: '2010-07-01' }],
    ['permit:201001010006', { netHomes: -1, day: '2011-02-01' }],
    ['permit:201101010007', { netHomes: -2, day: '2012-05-01' }],
    // A permit the file does not hold.
    ['permit:201399999999', { netHomes: 5, day: '2013-01-01' }]
  ]);
  return { file: parseHistoryFile(file), city };
}

describe('the report', () => {
  it('counts shared lots, survey and generator shapes, and things by look', () => {
    const file = parseHistoryFile(hand);
    const report = historyReport(file, new Map());
    expect(table(report, '## Things')).toEqual([
      ['building', '24'],
      ['building filed as an alteration', '2'],
      ['alteration', '7'],
      ['demolition', '5'],
      ['case', '3'],
      ['Projects', '31'],
      ['Lots', '25'],
      ['Lots with a clearing from images', '3']
    ]);
    expect(table(report, '## Shapes')).toEqual([
      ['survey', '5'],
      ['generator', '17'],
      ['lot', '1'],
      ['none', '1']
    ]);
    // two-lot-shared shares 3512016; the note is on both its lots.
    expect(table(report, '## Shared lots')).toEqual([
      ['Lots a building shares', '1'],
      ['Lots with the shared note', '2']
    ]);
    const buildings = Object.fromEntries(table(report, '## Buildings by look'));
    expect(buildings).toMatchObject({
      // stalled-floors, stalled-slab and one-building-paused-resumed's pause.
      Stalled: '3',
      'A mark (shares its lot)': '1',
      'Planning outlines': '3'
    });
    const looks = Object.fromEntries(table(report, '## Lot looks').map((r) => [r[0], r[2]]));
    // Tags: alterations-listed's two, the pair's one, alteration-beside-building's one.
    expect(looks.tag).toBe('4');
    expect(looks.slab).toBe('1');
    expect(looks['stalled floors']).toBe('2');
  });

  it("prints completed, altered and removed homes by year beside the City's list's", () => {
    const { file, city } = smallFile();
    const rows = byYear(file, city);
    expect(rows[0].year).toBe(2005);
    expect(rows.at(-1)?.year).toBe(2026);
    const at = (year: number) => rows.find((r) => r.year === year);
    expect(at(2010)).toEqual({
      year: 2010,
      completed: 0,
      altered: 4,
      removed: 0,
      cityNew: 0,
      cityAltered: 4,
      cityRemoved: 0,
      cityNotInFile: 0
    });
    expect(at(2011)).toMatchObject({ altered: -1, cityAltered: -1 });
    expect(at(2012)).toMatchObject({ removed: 3, cityRemoved: 2 });
    expect(at(2013)).toMatchObject({ completed: 0, cityNew: 5, cityNotInFile: 5 });
    expect(at(2014)).toMatchObject({ completed: 10, cityNew: 0 });
    // Certificates of 20 topped up to the City's 22 on the last certificate's day.
    expect(at(2016)).toMatchObject({ completed: 22, cityNew: 22 });
    // The pair once: 60 and 40 on their days; the City's 100 under the other permit.
    expect(at(2021)).toMatchObject({ completed: 100, cityNew: 100 });
    const report = historyReport(file, city);
    expect(table(report, '## Homes by year beside the City’s list')).toContainEqual([
      '2016',
      '22',
      '22',
      '0',
      '0',
      '0',
      '0',
      '0'
    ]);
  });

  it('lists the largest differences by permit', () => {
    const { file, city } = smallFile();
    expect(largestDifferences(file, city, 3)).toEqual([
      { permit: 'permit:201201010002', ours: 10, city: 0 },
      { permit: 'permit:201399999999', ours: 0, city: 5 },
      { permit: 'permit:201101010007', ours: -3, city: -2 }
    ]);
    expect(table(historyReport(file, city), '## Largest differences by permit')[0]).toEqual([
      'permit:201201010002',
      '10',
      '0',
      '10'
    ]);
  });
});
