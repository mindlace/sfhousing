import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { DerivedItem } from '../lib/claim';
import type * as Uses from '../lib/uses';
import { claim, kase, permit } from '../group/fixture';
import type * as AreaWords from './area-words';
import { holds, spaceRepo, useRow } from './space-fixture';
import type * as SpaceItems from './space-items';
import { runThings } from './things';

/**
 * Faults planted in what is laid over the history, or in what reads the numbers, and what the
 * trace of a whole run says of each.
 */

type Overlay = typeof SpaceItems.overlaySpace;
type Made = ReturnType<Overlay>;
const plant = vi.hoisted(() => ({
  /** Changes what the overlay is told the things were. */
  told: null as null | ((o: Parameters<Overlay>[0]) => Parameters<Overlay>[0]),
  /** Changes what the overlay gives. */
  given: null as null | ((o: Made) => void),
  /** What the parser multiplies every number by. */
  times: 1,
  /** A use the shared reader of a figure's name does not know. */
  unknownUse: null as null | string
}));
vi.mock('../lib/uses', async (original) => {
  const real = await original<typeof Uses>();
  return {
    ...real,
    parseAreaFigure: (name: string) => {
      const parsed = real.parseAreaFigure(name);
      return parsed?.use === plant.unknownUse ? null : parsed;
    }
  };
});
vi.mock('./space-items', async (original) => {
  const real = await original<typeof SpaceItems>();
  return {
    ...real,
    overlaySpace: (o: Parameters<Overlay>[0]) => {
      const out = real.overlaySpace(plant.told ? plant.told(o) : o);
      plant.given?.(out);
      return out;
    }
  };
});
vi.mock('./area-words', async (original) => {
  const real = await original<typeof AreaWords>();
  const wrong = (numbers: AreaWords.AreaNumber[]) =>
    numbers.map((n) => ({ ...n, squareFeet: n.squareFeet * plant.times }));
  return {
    ...real,
    areaNumbers: (...a: Parameters<typeof real.areaNumbers>) => wrong(real.areaNumbers(...a)),
    areaWordsWanted: (...a: Parameters<typeof real.areaWordsWanted>) =>
      real.areaWordsWanted(...a).map((w) => ({ ...w, numbers: wrong(w.numbers) }))
  };
});

const root = mkdtempSync(join(tmpdir(), 'history-space-plants-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => Object.assign(plant, { told: null, given: null, times: 1, unknownUse: null }));

const [NEW, UNSURE, HOMES, WAS_UNRESOLVED, IN_ITS_ROW, TWICE, RAZED, ENDED, MADE_HOMES] = [
  'permit:201801010005',
  'permit:201801010006',
  'permit:201801010007',
  'permit:201801010008',
  'permit:201801010009',
  'permit:201801010010',
  'permit:201801010011',
  'permit:201801010012',
  'permit:201801010013'
];
const CASE = 'case:2016-000001PRJ';
const idOf = (key: string): string => key.slice(key.indexOf(':') + 1);
const planning = 'planning-cases' as const;
const DESCRIPTION = 'claim-with-the-words';
const dataDir = spaceRepo(
  root,
  [
    ...useRow(idOf(NEW), { issued: '2018-06-01', description: 'ADD 850 SF OFFICE' }),
    ...useRow(idOf(UNSURE), { issued: '2018-06-01' }),
    ...useRow(idOf(TWICE), {
      issued: '2018-06-01',
      lot: '0001001',
      description: 'ADD 400 SF OFFICE AT THE FRONT OF THE BUILDING AND 400 SF OFFICE AT THE REAR'
    }),
    // One whose status says how it ended and no day of it.
    ...useRow(idOf(ENDED), { issued: '2018-06-01', status: 'withdrawn' }),
    claim('datasf-permits-demolition', permit(idOf(RAZED)), 'completed', {
      day: '2019-02-20',
      field: 'completed_date',
      values: { permitType: '6', description: 'DEMOLISH 500 SF SHED AND 6,000 SF OFFICE' }
    }),
    claim('hand-offices-lost', permit(idOf(RAZED)), 'completed', {
      day: '2019-03-01',
      field: 'date',
      measure: planning,
      figures: { 'floorAreaRemoved:office': 6000 }
    }),
    // Offices made into homes: the City's list gives the floor by its use before, the words after.
    ...useRow(idOf(MADE_HOMES), {
      issued: '2018-06-01',
      completed: '2019-03-01',
      description: 'CONVERT 7,000 SF OFFICE TO HOMES. EXISTING 5,000 SF WAREHOUSE TO BECOME OFFICES'
    }),
    claim('hand-offices-lost', permit(idOf(MADE_HOMES)), 'completed', {
      day: '2019-03-01',
      field: 'date',
      measure: planning,
      figures: { 'floorAreaConvertedFrom:office': 7000 }
    }),
    claim('datasf-permits-unit-change', permit(idOf(HOMES)), 'issued', {
      day: '2018-02-01',
      field: 'issued_date',
      values: { permitType: '3' }
    }),
    claim('datasf-permits-unit-change', permit(idOf(HOMES)), 'status', {
      field: 'status_date',
      figures: { existingHomes: 2, proposedHomes: 4 },
      values: { permitType: '3', status: 'issued' }
    }),
    claim('datasf-permits-unit-change', permit(idOf(HOMES)), 'status', {
      id: DESCRIPTION,
      field: 'description',
      values: { permitType: '3', description: 'REAR ADDITION OF 1.2K SF' }
    }),
    claim('datasf-permits-use', permit(idOf(HOMES)), 'status', { field: 'proposed_use' }),
    // One whose words stand on the very row that gives its homes.
    claim('datasf-permits-unit-change', permit(idOf(IN_ITS_ROW)), 'status', {
      day: '2018-02-01',
      field: 'status_date',
      figures: { existingHomes: 1, proposedHomes: 2 },
      values: { permitType: '3', status: 'issued', description: 'ADD 400 SF' }
    }),
    claim('datasf-permits-use', permit(idOf(IN_ITS_ROW)), 'status', { field: 'proposed_use' }),
    claim('datasf-permits-named', permit(idOf(WAS_UNRESOLVED)), 'issued', {
      day: '2018-02-01',
      field: 'issued_date',
      values: { permitType: '3' }
    }),
    claim('datasf-permits-use', permit(idOf(WAS_UNRESOLVED)), 'status', { field: 'proposed_use' }),
    claim('datasf-planning-projects', kase(idOf(CASE)), 'filed', {
      day: '2016-01-01',
      field: 'open_date',
      measure: planning,
      values: { description: 'NEW 52,000 SF OFFICE' }
    }),
    claim('datasf-planning-floor-area', kase(idOf(CASE)), 'status', {
      field: 'floor_area',
      measure: planning,
      figures: {
        'floorAreaBefore:office': 700,
        'floorAreaAfter:office': 49999,
        'floorAreaAfter:hotel': 300
      }
    }),
    claim('hand-office-allocations', kase(idOf(CASE)), 'entitled', {
      day: '2017-02-02',
      field: 'entry',
      measure: planning,
      values: { entry: 'approved', period: '2016-2017' },
      figures: { officeAllocated: 49999 }
    })
  ],
  {
    space: {
      [NEW]: { adds_floor_area: 0.95 },
      [UNSURE]: { adds_floor_area: 0.3 },
      [HOMES]: { adds_floor_area: 0.95, before: holds('housing'), after: holds('housing') },
      [WAS_UNRESOLVED]: { changes_use: 0.95 },
      [IN_ITS_ROW]: { adds_floor_area: 0.95 },
      [TWICE]: { adds_floor_area: 0.95 },
      [ENDED]: { adds_floor_area: 0.95 },
      [MADE_HOMES]: { changes_use: 0.95 }
    },
    words: {
      [NEW]: { '850 SF': { side: 'added', use: 'office' } },
      [HOMES]: { '1.2K SF': { side: 'added', use: 'housing' } },
      [IN_ITS_ROW]: { '400 SF': { side: 'added', use: 'housing' } },
      [TWICE]: { '400 SF': { side: 'added', use: 'office' } },
      [RAZED]: {
        '500 SF': { side: 'removed', use: 'office' },
        '6,000 SF': { side: 'removed', use: 'office' }
      },
      [MADE_HOMES]: {
        '7,000 SF': { side: 'converted', use: 'housing' },
        '5,000 SF': { side: 'whole_before', use: 'industrial' }
      },
      [CASE]: { '52,000 SF': { side: 'whole_after', use: 'office' } }
    }
  }
);
const keyOf = (i: DerivedItem): string => `${i.about.type}:${i.about.id}`;
const run = () => runThings(root, dataDir);
/** The things a run's trace names, once each. */
const named = (): string[] => [...new Set(run().trace.unexplained.map((u) => u.thing))];
interface Entry {
  claim: string;
  answer?: string;
  value: number;
}
const entriesOf = (i: DerivedItem): Entry[] => JSON.parse(i.values.claimed) as Entry[];
/** A figure resting on other entries, right in all that follows from them. */
function resting(i: DerivedItem, entries: Entry[], id = i.id): DerivedItem {
  const [{ claim, value }] = entries;
  const ids = new Set(entries.flatMap((e) => [e.claim, ...(e.answer ? [e.answer] : [])]));
  ids.delete(claim);
  // The words are Planning's own for a case, and the permit desk's for a permit.
  const measures = new Set(
    entries.map((e) => (e.answer && keyOf(i) !== CASE ? 'permit-desk' : planning))
  );
  const support =
    new Set(entries.map((e) => e.value)).size > 1
      ? 'conflicting'
      : measures.size > 1
        ? 'corroborated'
        : 'single';
  return {
    ...i,
    id,
    figures: { value },
    values: {
      ...i.values,
      support,
      measures: [...measures].sort().join(','),
      picked: claim,
      claimed: JSON.stringify(entries)
    },
    from: [claim, ...[...ids].sort()]
  };
}
/** Puts others in the place of the figures of one thing and name. */
function putFigures(
  key: string,
  name: string,
  change: (list: DerivedItem[]) => DerivedItem[]
): (out: Made) => void {
  return (out) => {
    const isOne = (i: DerivedItem): boolean => keyOf(i) === key && i.values.figure === name;
    const list = out.figures.filter(isOne);
    out.figures = [...out.figures.filter((i) => !isOne(i)), ...change(list)];
  };
}
const without = (list: DerivedItem[], key: string): DerivedItem[] =>
  list.filter((i) => keyOf(i) !== key);

describe('the trace of a run', () => {
  it('finds nothing where nothing is planted, in a history with something of each', () => {
    const o = run();
    expect(o.trace.unexplained).toEqual([]);
    const kinds = o.things.map((i) => `${keyOf(i)} ${i.values.kind}`).sort();
    expect(kinds).toEqual([
      `${CASE} planning-case`,
      `${NEW} space-alteration`,
      `${HOMES} alteration`,
      `${WAS_UNRESOLVED} space-alteration`,
      `${IN_ITS_ROW} alteration`,
      `${TWICE} space-alteration`,
      `${RAZED} demolition`,
      `${ENDED} space-alteration`,
      `${MADE_HOMES} space-alteration`
    ]);
  });

  it('lists no claim as unused that a size rests on, and names one that is', () => {
    const o = run();
    const lists = (item: DerivedItem | undefined): string =>
      Object.entries(item?.values ?? {})
        .filter(([name]) => name.startsWith('unused.'))
        .map(([, ids]) => ids)
        .join();
    const size = o.figures.find((i) => i.values.figure === 'floorAreaAdded:housing');
    expect(size?.from).toContain(DESCRIPTION);
    expect(size?.figures.value).toBe(1200);
    const item = o.things.find((i) => keyOf(i) === HOMES);
    expect(lists(item)).not.toContain(DESCRIPTION);
    expect(o.counts.unused['speaks-to-no-event']).toBe(
      o.things.flatMap((i) => JSON.parse(i.values['unused.speaks-to-no-event'] ?? '[]')).length
    );
    plant.given = (out) => {
      const held = out.things.find((i) => keyOf(i) === HOMES)!;
      held.values['unused.speaks-to-no-event'] = JSON.stringify([DESCRIPTION]);
    };
    expect(named()).toEqual([HOMES]);
  });

  it('names an admitted new permit that has no item', () => {
    plant.given = (out) => {
      for (const list of ['things', 'events', 'figures'] as const)
        out[list] = without(out[list], NEW);
    };
    expect(named()).toEqual([NEW]);
  });

  it('names an admitted permit that stays unresolved', () => {
    plant.given = (out) => {
      out.things = without(out.things, WAS_UNRESOLVED);
      out.events = without(out.events, WAS_UNRESOLVED);
    };
    expect(named()).toEqual([WAS_UNRESOLVED]);
  });

  it('names a held alteration that has none of its judgments and uses', () => {
    plant.given = (out) => {
      const item = out.things.find((i) => keyOf(i) === HOMES)!;
      for (const name of Object.keys(item.values))
        if (/^(uses|adds|removes|changes|homesFrom)/.test(name)) delete item.values[name];
    };
    expect(named()).toEqual([HOMES]);
  });

  it('names a held alteration that is not given back, with its sizes or without them', () => {
    plant.given = (out) => {
      out.things = without(out.things, HOMES);
    };
    expect(named()).toEqual([HOMES]);
    plant.given = (out) => {
      out.things = without(out.things, HOMES);
      out.figures = without(out.figures, HOMES);
    };
    expect(named()).toEqual([HOMES]);
  });

  it('names an alteration of homes that becomes a space alteration', () => {
    plant.told = (o) => {
      const s = o.base.summaries.get(IN_ITS_ROW)!;
      const thing = { ...s.thing, values: { ...s.thing.values, kind: 'unresolved' } };
      const summaries = new Map([...o.base.summaries, [IN_ITS_ROW, { ...s, thing }]]);
      return { ...o, base: { ...o.base, summaries } };
    };
    expect(named()).toEqual([IN_ITS_ROW]);
  });

  it('names a held thing whose state, lots or source of an item changes with its values', () => {
    for (const change of [{ state: 'delivered' }, { lots: '9999999' }]) {
      plant.given = (out) => {
        Object.assign(out.things.find((i) => keyOf(i) === HOMES)!.values, change);
      };
      expect(named()).toEqual([HOMES]);
    }
    plant.given = (out) => {
      const item = out.things.find((i) => keyOf(i) === HOMES)!;
      item.from = [DESCRIPTION];
    };
    expect(named()).toEqual([HOMES]);
  });

  it('names an office event with a false support, claimed list, measure or from', () => {
    const event = (out: Made): DerivedItem =>
      out.events.find((i) => i.values.event === 'office-approved')!;
    const changes: ((i: DerivedItem) => void)[] = [
      (i) => (i.values.support = 'conflicting'),
      (i) => (i.values.claimed = JSON.stringify([{ claim: 'made-up#1', day: '1999-01-01' }])),
      (i) => (i.values.measures = 'permit-desk'),
      (i) => i.from.push('made-up#1')
    ];
    for (const change of changes) {
      plant.given = (out) => change(event(out));
      expect(named()).toEqual([CASE]);
    }
  });

  it('names an office event that is left out while its figure is undated', () => {
    plant.given = (out) => {
      out.events = out.events.filter((i) => i.values.event !== 'office-approved');
    };
    expect(named()).toEqual([CASE]);
  });

  it("names a case whose words' size is given in place of Planning's", () => {
    plant.given = putFigures(CASE, 'floorAreaAfter:office', ([one]) => {
      expect(entriesOf(one).map((e) => e.value)).toEqual([49999, 52000]);
      return [resting(one, entriesOf(one).reverse())];
    });
    expect(named()).toEqual([CASE]);
  });

  it('names one whole size given as two figures', () => {
    plant.given = putFigures(CASE, 'floorAreaAfter:office', ([one]) =>
      entriesOf(one).map((e, n) => resting(one, [e], n === 0 ? one.id : `${one.id}#2`))
    );
    expect(named()).toEqual([CASE]);
  });

  it("names two equal sizes of two places that both name the first place's answer", () => {
    plant.given = putFigures(TWICE, 'floorAreaAdded:office', ([one, other, ...rest]) => {
      expect([one, other].map((i) => i.figures.value)).toEqual([400, 400]);
      return [one, resting(other, entriesOf(one)), ...rest];
    });
    expect(named()).toEqual([TWICE]);
  });

  it("names a list's size that is joined to another than the stated size it equals", () => {
    plant.given = putFigures(RAZED, 'floorAreaRemoved:office', ([joined, lone, ...rest]) => {
      const [listed, equal] = entriesOf(joined);
      const [unequal] = entriesOf(lone);
      expect([listed, equal, unequal].map((e) => e.value)).toEqual([6000, 6000, 500]);
      return [resting(joined, [listed, unequal]), resting(lone, [equal]), ...rest];
    });
    expect(named()).toEqual([RAZED]);
  });

  it('names floor counted by its use before the work that is given by its use after it', () => {
    const LISTED = 'floorAreaConvertedFrom:office';
    const STATED = 'floorAreaConverted:housing';
    const sizes = run().figures.filter(
      (i) => keyOf(i) === MADE_HOMES && /Converted/.test(i.values.figure)
    );
    expect(sizes.map((i) => [i.values.figure, i.figures.value])).toEqual([
      [STATED, 7000],
      [LISTED, 7000]
    ]);
    const plants: ((out: Made) => void)[] = [
      // Offices lost told as offices made, the row's name with it or not.
      putFigures(MADE_HOMES, LISTED, ([one]) => [
        { ...one, values: { ...one.values, figure: 'floorAreaConverted:office' } }
      ]),
      putFigures(MADE_HOMES, LISTED, ([one]) => [
        {
          ...one,
          id: one.id.replace('ConvertedFrom', 'Converted'),
          values: { ...one.values, figure: 'floorAreaConverted:office' },
          rule: { ...one.rule, id: one.rule.id.replace('converted-from', 'converted') }
        }
      ]),
      // The other way round.
      putFigures(MADE_HOMES, STATED, ([one]) => [
        { ...one, values: { ...one.values, figure: 'floorAreaConvertedFrom:housing' } }
      ]),
      putFigures(MADE_HOMES, LISTED, () => []),
      // One floor from its two sides, joined to one figure.
      (out) => {
        const [stated] = out.figures.filter((i) => i.values.figure === STATED);
        putFigures(MADE_HOMES, LISTED, ([one]) => [
          resting(one, [...entriesOf(one), ...entriesOf(stated)])
        ])(out);
        putFigures(MADE_HOMES, STATED, () => [])(out);
      }
    ];
    for (const planted of plants) {
      plant.given = planted;
      expect(named()).toEqual([MADE_HOMES]);
    }
  });

  it('names a size before the work that is given by the use it came to', () => {
    const [size] = run().figures.filter((i) => i.values.figure === 'floorAreaBefore:industrial');
    expect([keyOf(size), size.figures.value]).toEqual([MADE_HOMES, 5000]);
    for (const figure of ['floorAreaBefore:office', 'floorAreaAfter:industrial']) {
      plant.given = putFigures(MADE_HOMES, 'floorAreaBefore:industrial', ([one]) => [
        { ...one, values: { ...one.values, figure } }
      ]);
      expect(named()).toEqual([MADE_HOMES]);
    }
  });

  it('names a held thing, an event or a figure that is written on in its place', () => {
    const writes: ((s: { thing: DerivedItem; events: DerivedItem[] }) => void)[] = [
      (s) => (s.thing.values.state = 'delivered'),
      (s) => s.thing.from.push('made-up#1'),
      (s) => (s.events[0].when = { day: '1999-01-01' }),
      (s) => (s.events[0].values.support = 'conflicting')
    ];
    for (const write of writes) {
      plant.told = (o) => {
        write(o.base.summaries.get(HOMES)!);
        return o;
      };
      expect(named()).toEqual([HOMES]);
    }
    plant.told = (o) => {
      o.base.summaries.get(HOMES)!.figures[0].figures.value = 99;
      return o;
    };
    expect(named()).toEqual([HOMES]);
  });

  it('names a new space alteration whose state, ending or lots are not its own', () => {
    const changes: [string, Record<string, string>][] = [
      [TWICE, { state: 'delivered' }],
      [TWICE, { state: 'ended', endedHow: 'withdrawn' }],
      [TWICE, { lots: '9999999' }],
      [TWICE, { lots: '' }],
      [ENDED, { state: 'open' }],
      [ENDED, { endedHow: 'expired' }]
    ];
    for (const [key, change] of changes) {
      plant.given = (out) => {
        Object.assign(out.things.find((i) => keyOf(i) === key)!.values, change);
      };
      expect(named()).toEqual([key]);
    }
  });

  it('names a size whose use the shared reader of names does not know', () => {
    plant.unknownUse = 'hotel';
    expect(named()).toEqual([CASE]);
  });

  it('names every size the parser reads ten times too large', () => {
    plant.times = 10;
    expect(named().sort()).toEqual([CASE, NEW, HOMES, IN_ITS_ROW, TWICE, RAZED, MADE_HOMES]);
  });

  it('names a size and an office entry that are left out', () => {
    for (const figure of ['floorAreaBefore:office', 'officeAllocated']) {
      plant.given = (out) => {
        out.figures = out.figures.filter((i) => i.values.figure !== figure);
      };
      expect(named()).toEqual([CASE]);
    }
  });

  it('gives each permit left out as unsure with its chances, and names one that is not', () => {
    const { unsure } = run();
    expect(unsure.map((i) => [keyOf(i), i.figures])).toEqual([[UNSURE, { adds_floor_area: 0.3 }]]);
    plant.given = (out) => {
      out.unsure = [];
    };
    expect(named()).toEqual([UNSURE]);
  });
});
