import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { thingKey } from '../group/things';
import { allClaims } from '../lib/evidence';
import { USES } from '../lib/uses';
import { readOfficeAllocations } from '../readers/office-lists';
import { downtownPlanCheck } from './area-check';
import { readLargeJobs } from './large-jobs';
import { readHistoryRules } from './rules';
import {
  readHandReadSpace,
  readSpace,
  SPACE_QUESTIONS,
  spaceReadings,
  type SpaceWanted
} from './space';
import { readAllSummaries } from './projects-step';
import { readThingsManifest } from './store';
import type { ThingSummary } from './summary';

const repoRoot = resolve(import.meta.dirname, '../..');
const dataDir = resolve(repoRoot, 'reference/data');
const list = readOfficeAllocations(repoRoot);

interface LargeBuilding {
  thing: string;
  usesBefore: string[] | null;
  usesAfter: string[] | null;
}
const large: LargeBuilding[] = JSON.parse(
  readFileSync(resolve(repoRoot, 'reference/known/large-buildings.json'), 'utf8')
).buildings;

/** The uses named, in the order the record keeps them, as one string. */
const inOrder = (held: string[]): string => USES.filter((u) => held.includes(u)).join();

/** Each side of a building that its documents give uses for. */
const sidesOf = (b: LargeBuilding): ['before' | 'after', string[]][] =>
  [['before', b.usesBefore] as const, ['after', b.usesAfter] as const].flatMap(([side, held]) =>
    held === null ? [] : [[side, held]]
  );

/** The history's things, read once: it is most of what these tests take. */
let things: Map<string, ThingSummary>;
beforeAll(() => {
  things = readAllSummaries(dataDir, readThingsManifest(dataDir).files);
}, 120_000);

/** Each office entry a case holds: the list's row it was read from, its period and size. */
const officeEntries = (): { row: string; period: string; squareFeet: number }[] =>
  [...things.values()].flatMap((s) =>
    s.figures
      .filter((f) => f.values.figure === 'officeAllocated')
      .flatMap((f) =>
        (f.from ?? []).map((claim) => ({
          row: claim.slice(claim.indexOf('#') + 1, claim.lastIndexOf(':')),
          period: f.values.period,
          squareFeet: f.figures.value
        }))
      )
  );

describe("the committed history against the City's lists", () => {
  it("gives the City's yearly office totals", () => {
    const sums = new Map<string, number>();
    const add = (cap: string, period: string, squareFeet: number): void => {
      sums.set(`${cap} ${period}`, (sums.get(`${cap} ${period}`) ?? 0) + squareFeet);
    };
    const rows = new Map(list.rows.map((r) => [r.id, r]));
    for (const e of officeEntries()) add(rows.get(e.row)!.cap, e.period, e.squareFeet);
    // What no case holds: a tenth taken for a reserve, space another row holds, and a row with
    // no case the evidence knows.
    for (const r of list.rows) {
      if (r.entry === 'deduction' || r.entry === 'counted-elsewhere' || r.caseId === null)
        add(r.cap, r.period, r.squareFeet);
    }
    const given = list.years.map((y) => [y.cap, y.period, sums.get(`${y.cap} ${y.period}`) ?? 0]);
    expect(given).toEqual(list.years.map((y) => [y.cap, y.period, y.allocated]));
  });

  it('holds the office buildings of 2005 to 2009', () => {
    const rows = downtownPlanCheck(repoRoot, dataDir, things);
    // A row with a reason may be any size to the check; here each is held to what it was.
    expect(rows.map((r) => [r.year, r.name, r.stated, r.within])).toEqual([
      [2005, '405 Howard', null, false],
      [2005, '899 Howard', 153_500, true],
      [2006, '700 07th St', 273_650, true],
      [2006, 'Letterman Digital Arts', null, false],
      [2007, 'Federal Building', null, false],
      [2007, '650 Townsend', 375_151, true],
      [2007, '1700 Owens', 160_100, true],
      [2008, '555 Mission', 549_000, true],
      [2008, '400 Howard', 295_000, true],
      [2008, '201 16th St', 430_000, true],
      [2008, '500 Terry Francois', 280_000, true],
      [2009, '1500 Owens', 160_600, true]
    ]);
    expect(rows.filter((r) => !r.within && r.why === null)).toEqual([]);
  });

  it("makes SFMOMA's and Moscone's expansions alterations with days", () => {
    for (const [key, day] of [
      ['permit:201211093897', '2016-04-19'],
      ['permit:201406239136', '2021-03-05']
    ]) {
      const { thing, events } = things.get(key)!;
      expect(thing.values.kind).toBe('space-alteration');
      expect(thing.values.addsFloorArea).toBe('yes');
      expect(thing.values.usesAfter.split(',')).toContain('institutional');
      expect(events.find((e) => e.values.event === 'permit-completed')?.when).toEqual({ day });
    }
  });

  // What the answers give on their own at the uses' bar, so that a move of either is seen.
  it('counts the large buildings the answers give other uses than their documents', () => {
    const answers = readSpace(dataDir);
    // The history's own reading with no hand reading. Of a request it takes only the questions.
    const wanted = [...answers.values()]
      .filter((i) => large.some((b) => b.thing === thingKey(i.about)))
      .map(
        (i) =>
          ({
            thing: thingKey(i.about),
            hash: i.values.state,
            asks: 'change',
            request: { questions: i.figures }
          }) as unknown as SpaceWanted
      );
    const given = spaceReadings({
      wanted,
      answers,
      table: readHistoryRules(repoRoot).space,
      hand: []
    });
    const differ = large.filter((b) => {
      const read = given.get(b.thing)!;
      return sidesOf(b).some(
        ([side, held]) =>
          (side === 'before' ? read.usesBefore : read.usesAfter).join() !== inOrder(held)
      );
    });
    expect([large.length, ...differ.map((b) => b.thing)]).toEqual([
      15,
      'permit:200208154137',
      'permit:201112090400',
      'permit:201211093897',
      'permit:201406239136',
      'permit:201409045458',
      'permit:201410209377',
      'permit:201910073785'
    ]);
  });

  // The documents' uses are hand readings (`reference/known/space.json`), which win in the history.
  // For the seven the answers give otherwise, those readings were taken from the same documents as
  // `large-buildings.json`: of them this holds that the readings are there and win, not that the
  // documents were read rightly.
  it('gives fifteen large buildings the uses their documents give', () => {
    const given = large.flatMap((b) =>
      sidesOf(b).map(([side, held]) => {
        const values = things.get(b.thing)!.thing.values;
        const text = values[side === 'before' ? 'usesBefore' : 'usesAfter'] ?? '';
        return [b.thing, side, inOrder(text.split(',')), inOrder(held)];
      })
    );
    expect(given.map(([thing, side, got]) => [thing, side, got])).toEqual(
      given.map(([thing, side, , want]) => [thing, side, want])
    );
  });

  it('holds the two hundred largest jobs read, each permit in the evidence', () => {
    const jobs = readLargeJobs(repoRoot);
    expect(jobs.map((j) => j.list).filter((l) => l === 'largest')).toHaveLength(100);
    expect(jobs).toHaveLength(200);
    const wanted = new Set(
      jobs.flatMap((j) => [...j.permits, ...(j.right ? [j.right] : [])].map((id) => `permit:${id}`))
    );
    for (const claim of allClaims(dataDir)) wanted.delete(thingKey(claim.about));
    expect([...wanted]).toEqual([]);
  }, 60_000);

  it('takes no change of floor area or use away from a job read as one', () => {
    const changes = new Set(
      readLargeJobs(repoRoot)
        .filter((j) => j.isChange === 'yes')
        .map((j) => `permit:${j.counted}`)
    );
    // A hand `no` wins, so with no hand `yes` beside it the permit can drop out of the history.
    const taken = readHandReadSpace(repoRoot).filter((c) => {
      const judged = SPACE_QUESTIONS.map((q) => c[q]);
      return changes.has(c.thing) && judged.includes('no') && !judged.includes('yes');
    });
    expect(taken.map((c) => c.thing)).toEqual([]);
  });

  it('counts a tenth of a reserve approval in no project', () => {
    const tenths = list.rows.filter((r) => r.entry === 'deduction');
    expect(tenths.length).toBeGreaterThan(0);
    const held = new Set(officeEntries().map((e) => e.row));
    expect(tenths.filter((r) => held.has(r.id))).toEqual([]);
  });
});
