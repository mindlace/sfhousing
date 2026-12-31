import { describe, expect, it } from 'vitest';
import { exactly, floorOf } from '../lib/floor';
import type { Reading, ReplayedHistory, Thing } from '../lib/form';
import { measure } from '../measures';
import { building, CONTEXT, historyOf } from '../test/make';
import { approval, job, shopMadeHomes, workThings } from '../test/work';
import { allFinished, evenFloors, usesExchanged } from './faults';
import { ENGINES, NO_LAWS, NO_MARKET, NO_START } from './index';
import type { ListedEngine } from './listed';

const { things, ...lists } = workThings();
const alone = historyOf(
  [...things, building({ homes: 7, events: { ended: '2010-01-01' } })],
  lists
);
/** A record with something in every line of work space, and a building with homes that ended. */
const record: ReplayedHistory = { ...alone, projects: [...alone.projects, shopMadeHomes()] };

const made = (engine: ListedEngine) => engine.run(NO_START, NO_MARKET, 252, 1, NO_LAWS);
const thingsOf = (engine: ListedEngine): Thing[] => made(engine).projects.flatMap((p) => p.things);
const office = (squareFeet: number, authorised = '2010-05-01') =>
  building({ events: { authorised }, floor: floorOf({ office: squareFeet }) });
const totals = (engine: ListedEngine) => thingsOf(engine).map((t) => t.floor!.total!.squareFeet);

describe('an engine with one fault of floor', () => {
  const engines = [usesExchanged, evenFloors, allFinished].map((make) => make(record));

  it('is listed by its name, and says what it is given and its fault', async () => {
    for (const { id, notes } of engines) {
      expect(Object.keys(ENGINES)).toContain(id);
      expect(notes!.concessions.join()).toMatch(/the record it is scored against.*fault/);
    }
  });

  it('keeps homes as they were', () => {
    const homes = (readings: Reading[]) => readings.filter((r) => !r.line.startsWith('work/'));
    const truth = homes(measure(record, CONTEXT));
    for (const engine of engines) expect(homes(measure(made(engine), CONTEXT))).toEqual(truth);
  });

  it('leaves the record itself as it was', () => {
    const before = structuredClone(record);
    for (const make of [usesExchanged, evenFloors, allFinished]) made(make(record));
    expect(record).toEqual(before);
  });
});

describe('the uses exchanged', () => {
  it('gives an office the size of its shop', () => {
    const floor = floorOf({ housing: 40, office: 10, retail: 2, industrial: 5, unknown: 1 });
    const [got] = thingsOf(usesExchanged(historyOf([building({ events: {}, floor })])));
    const sizes = Object.entries(got.floor!.byUse).map(([use, size]) => [use, size.squareFeet]);
    expect(Object.fromEntries(sizes)).toEqual({
      ...{ housing: 40, office: 2, retail: 5, industrial: 10, unknown: 1 }
    });
    expect(got.floor!.total!.squareFeet).toBe(58);
  });

  it('exchanges a use that has no size too', () => {
    const floor = { ...floorOf({}), uses: ['housing' as const, 'retail' as const], total: null };
    const [got] = thingsOf(usesExchanged(historyOf([building({ events: {}, floor })])));
    expect(got.floor).toMatchObject({ uses: ['housing', 'office'], total: null });
  });

  it('exchanges the uses of a job, what it adds and what it moves', () => {
    const own = job({
      events: { completed: '2010-01-01' },
      uses: ['retail', 'housing'],
      added: { industrial: exactly(30) },
      moved: [
        { from: 'office', to: 'housing', size: exactly(8) },
        { from: 'parking', to: 'retail', size: null }
      ]
    });
    expect(made(usesExchanged(historyOf([], { jobs: [own] }))).jobs).toEqual([
      {
        ...own,
        uses: ['office', 'housing'],
        added: { retail: exactly(30) },
        moved: [
          { from: 'industrial', to: 'housing', size: exactly(8) },
          { from: 'parking', to: 'office', size: null }
        ]
      }
    ]);
  });
});

describe('even floors', () => {
  it('gives three buildings of 1, 2 and 9 thousand 4 thousand each', () => {
    const buildings = [1000, 2000, 9000].map((squareFeet) => office(squareFeet));
    expect(totals(evenFloors(historyOf(buildings)))).toEqual([4000, 4000, 4000]);
  });

  it('takes the mean of each year apart', () => {
    const buildings = [office(1000), office(3000), office(500, '2011-02-01')];
    expect(totals(evenFloors(historyOf(buildings)))).toEqual([2000, 2000, 500]);
  });

  it('keeps the uses of a building, the homes in it and what has no size', () => {
    const mixed = building({
      homes: 4,
      events: { authorised: '2010-05-01' },
      floor: floorOf({ housing: 5000, retail: 100, office: 300 })
    });
    const unsized = office(0);
    const bare = building({ homes: 1, events: { authorised: '2010-05-01' } });
    const [first, , ...rest] = thingsOf(
      evenFloors(historyOf([mixed, office(2000), unsized, bare]))
    );
    expect(first.floor!.byUse).toMatchObject({
      housing: { squareFeet: 5000 },
      retail: { squareFeet: 300 },
      office: { squareFeet: 900 }
    });
    expect(first.floor!.total!.squareFeet).toBe(6200);
    expect(rest).toEqual([unsized, bare]);
  });

  it('leaves what stood before, a demolition and a plan alone', () => {
    const others = (['demolition', 'planning-case'] as const).map((kind) =>
      building({ kind, events: { authorised: '2010-05-01' }, floor: floorOf({ office: 70 }) })
    );
    const undated = building({
      events: { completed: '2010-05-01' },
      floor: floorOf({ office: 7 })
    });
    const all = [...others, undated, office(1000), office(3000)];
    expect(totals(evenFloors(historyOf(all)))).toEqual([70, 70, 7, 2000, 2000]);
  });
});

describe('nothing given up', () => {
  it('leaves open a building without homes that ended, and ends one with homes', () => {
    const events = { authorised: '2010-05-01', withdrawn: '2011-01-01', ended: '2011-02-01' };
    const [without, withHomes] = thingsOf(
      allFinished(historyOf([building({ events }), building({ homes: 2, events })]))
    );
    expect(without.events.map((e) => e.name)).toEqual(['authorised']);
    expect(withHomes.events.map((e) => e.name)).toEqual(['authorised', 'withdrawn', 'ended']);
  });

  it('gives back no approval', () => {
    const officeApprovals = [
      approval({ when: '2006-05-01', givenBack: '2008-05-01', becameHomes: true }),
      approval({
        when: '2006-06-01',
        built: '2009-01-01',
        builtLast: null,
        seenUntil: '2012-01-01'
      })
    ];
    const got = made(allFinished(historyOf([], { officeApprovals }))).officeApprovals!;
    expect(got).toEqual([
      { ...officeApprovals[0], givenBack: null, becameHomes: false },
      officeApprovals[1]
    ]);
  });
});
