import { describe, expect, it } from 'vitest';
import { exactly, floorOf } from '../../lib/floor';
import type { EarlierUse, FloorIn, Project, Thing } from '../../lib/form';
import { building, cellOf, CONTEXT, historyOf, type Days } from '../../test/make';
import { sites } from './sites';

const on = (
  earlierUse: EarlierUse | null,
  floor: FloorIn,
  o: { homes?: number; day?: Days } = {}
): Thing =>
  building({
    ...{ homes: o.homes ?? 0, floor },
    site: { combined: null, earlierUse, lotAreaSqft: null },
    events: { authorised: o.day ?? '2010-05-01' }
  });
const readings = (things: Thing[]) => sites.read(historyOf(things), CONTEXT);

describe('what stood where work space was built', () => {
  it('reads what a site held before the building, and nothing for an unknown site', () => {
    const got = readings([
      on('industrial', floorOf({ office: 6000 })),
      on('industrial', floorOf({ retail: 1000 })),
      on('housing', floorOf({ office: 1000 })),
      on(null, floorOf({ office: 50_000 })),
      building({ events: { authorised: '2010-05-01' }, floor: floorOf({ office: 50_000 }) })
    ]);
    const values = (line: string) =>
      got.filter((r) => r.line === `work/${line}`).map((r) => [r.cell, r.value]);
    expect(values('stood-before')).toEqual([
      ['vacant-or-parking', 0],
      ['housing', 1 / 3],
      ['commercial', 0],
      ['industrial', 2 / 3],
      ['government', 0],
      ['other', 0]
    ]);
    expect(values('stood-before-floor')).toEqual([
      ['vacant-or-parking', 0],
      ['housing', 0.125],
      ['commercial', 0],
      ['industrial', 0.875],
      ['government', 0],
      ['other', 0]
    ]);
    expect(cellOf(got, 'work/stood-before', 'housing')!.n).toBe(3);
  });

  it('takes the shop under homes as work space, and the building as one with homes', () => {
    const got = readings([
      on('commercial', floorOf({ housing: 9000, retail: 1000 }), { homes: 8 }),
      on('housing', floorOf({ office: 3000 }))
    ]);
    expect(cellOf(got, 'work/stood-before', 'commercial')).toMatchObject({ value: 0, n: 1 });
    expect(cellOf(got, 'work/stood-before-floor', 'commercial')).toMatchObject({
      ...{ value: 0.25, n: 2 }
    });
  });

  it('gives no value where no site is known', () => {
    const got = readings([on(null, floorOf({ office: 5000 }))]);
    for (const line of ['work/stood-before', 'work/stood-before-floor'])
      expect(cellOf(got, line, 'housing')).toMatchObject({ value: null, low: null, n: 0 });
  });

  it('counts a building with no size, and ranges by the sizes and the days in doubt', () => {
    const span: FloorIn['byUse'] = { office: { ...exactly(2000), low: 1000, high: 3000 } };
    const none: FloorIn = { uses: ['office'], total: null, byUse: {}, known: null };
    const got = readings([
      on('housing', { ...none, byUse: span }),
      on('industrial', floorOf({ office: 2000 })),
      on('industrial', none),
      on('other', floorOf({ office: 4000 }), { day: ['2004-12-31', '2005-01-01'] })
    ]);
    expect(cellOf(got, 'work/stood-before-floor', 'housing')).toEqual({
      ...{ line: 'work/stood-before-floor', cell: 'housing' },
      ...{ value: 0.5, low: 0.25, high: 0.6, n: 3, unsized: 1, estimated: 0 }
    });
    expect(cellOf(got, 'work/stood-before', 'other')).toMatchObject({
      ...{ value: 0, low: 0, high: 0.25 }
    });
  });
});

describe('buildings with no size on a known site', () => {
  it('ranges the share of floor by each at the middle size, on the site it stands on', () => {
    const none: FloorIn = { uses: ['office'], total: null, byUse: {}, known: null };
    const got = readings([
      on('housing', floorOf({ office: 1000 })),
      on('industrial', floorOf({ office: 3000 })),
      on('commercial', none),
      on('commercial', none)
    ]);
    // Two of 2,000 more, on sites of shops.
    const share = (use: string) => cellOf(got, 'work/stood-before-floor', use);
    expect(share('commercial')).toMatchObject({ value: 0, low: 0, high: 0.5, n: 4, unsized: 2 });
    expect(share('industrial')).toMatchObject({ value: 0.75, low: 0.375, high: 0.75 });
  });

  it('reads each site with its own gain alone, and with that of the rest alone', () => {
    const none: FloorIn = { uses: ['office'], total: null, byUse: {}, known: null };
    const got = readings([
      ...[on('housing', floorOf({ office: 1000 })), on('housing', none)],
      ...[on('industrial', floorOf({ office: 1000 })), on('industrial', none)]
    ]);
    // 1,000 or 2,000 on each side; at once they leave the share at the half.
    for (const use of ['housing', 'industrial'])
      expect(cellOf(got, 'work/stood-before-floor', use)).toMatchObject({
        ...{ value: 0.5, low: 1 / 3, high: 2 / 3 }
      });
  });
});

describe('work space replaced by homes', () => {
  const down = (floor: FloorIn, day: Days = '2012-05-01'): Thing =>
    building({ kind: 'demolition', events: { completed: day }, floor });
  const homes = (day = '2013-05-01') =>
    building({ homes: 40, events: { authorised: day }, floor: floorOf({ housing: 40_000 }) });
  const offices = () =>
    building({ events: { authorised: '2013-05-01' }, floor: floorOf({ office: 40_000 }) });
  const read = (...projects: Thing[][]) =>
    sites.read(
      historyOf([], {
        projects: projects.map((things, i): Project => ({ id: String(i), things }))
      }),
      CONTEXT
    );
  const share = (got: ReturnType<typeof read>, cell = '2010 to 2014') =>
    cellOf(got, 'work/replaced-by-homes', cell);

  it('counts a shop taken down for homes, and not one taken down for offices', () => {
    const got = read(
      [down(floorOf({ retail: 3000 })), homes()],
      [down(floorOf({ retail: 1000 })), offices()]
    );
    expect(share(got)).toMatchObject({ value: 0.75, low: 0.75, high: 0.75, n: 2, unsized: 0 });
    expect(share(got, '2015 to 2019')).toMatchObject({ value: null, low: null, high: null, n: 0 });
  });

  it('counts homes authorised in another group of years, and not homes only filed for', () => {
    const planned = building({ homes: 9, events: { 'permit-filed': '2013-01-01' } });
    const got = read(
      [down(floorOf({ retail: 1000 })), homes('2024-05-01')],
      [down(floorOf({ retail: 3000 })), planned]
    );
    expect(share(got)).toMatchObject({ value: 0.25 });
  });

  it('takes the value for an end that nothing is left to say', () => {
    const maybe = down(floorOf({ retail: 1000 }), ['2012-05-01', '2016-05-01']);
    expect(share(read([maybe, offices()]))).toMatchObject({ value: 0, low: 0, high: 0 });
    expect(share(read([maybe, homes()]))).toMatchObject({ value: 1, low: 1, high: 1 });
  });

  it('leaves out the homes taken down, and widens by a demolition with no size', () => {
    const none: FloorIn = { uses: ['retail'], total: null, byUse: {}, known: null };
    const got = read(
      [down(floorOf({ housing: 9000, retail: 1000 })), homes()],
      [down(floorOf({ retail: 1000 })), offices()],
      [down(none), offices()]
    );
    // The third may have held as much as the others: 1,000 of 3,000.
    expect(share(got)).toMatchObject({ value: 0.5, low: 1 / 3, high: 0.5, n: 3, unsized: 1 });
  });

  it('needs what the table says', () => {
    const site = ['floor-area', 'buildings-without-homes', 'site:earlier-use'];
    const taken = ['floor-area', 'kind:demolition', 'projects', 'demolitions-without-homes'];
    expect(sites.lines.map((l) => [l.id, l.needs, l.yearly, l.manyRecords])).toEqual([
      ['work/stood-before', site, false, true],
      ['work/stood-before-floor', site, false, true],
      ['work/replaced-by-homes', taken, false, false]
    ]);
  });
});
