import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { canonicalJson } from '../../pipeline/lib/lock';
import { dataDir, readJson } from '../../reference/lib/store';
import type { Amount, LotShape, Spreads } from '../../reference/sizes/form';
import { amountFrom } from '../../reference/sizes/range';
import { runEngine } from '../run/runner';
import { NO_MARKET } from '../engines';
import {
  noOffice,
  type CityState,
  type FloorIn,
  type FloorJob,
  type IsoDay,
  type Project,
  type StartLot,
  type Thing
} from '../lib/form';
import type { LotChange, LotRow, RollRow } from '../lots/facts';
import type { DatedFloor, PermitTold, PlanFigure } from '../record/floor';
import { building, CONTEXT, historyOf } from '../test/make';
import { job } from '../test/work';
import { floorKnownBy, useOfCode } from './floor';
import { officeOpening } from './office';
import { buildStart, readStart } from './state';

const REPO = resolve(import.meta.dirname, '../..');
const DAY: IsoDay = '2005-01-01';
const LOT = '0001001';
const spreads = readJson<Spreads>(join(dataDir(REPO), 'sizes', 'spreads.json'))!;

const amount = (squareFeet: number, more: Partial<Amount> = {}): Amount => ({
  squareFeet,
  low: squareFeet / 2,
  high: squareFeet * 2,
  mark: 'stated',
  source: 'planning',
  from: ['figure#a'],
  ...more
});
const span = (squareFeet: number) => ({
  squareFeet,
  low: squareFeet / 2,
  high: squareFeet * 2
});
const floor = (
  byUse: FloorIn['byUse'],
  known: string | null,
  uses = Object.keys(byUse) as FloorIn['uses']
): FloorIn => {
  const sizes = Object.values(byUse);
  const total = amount(sizes.reduce((sum, size) => sum + size.squareFeet, 0));
  return { uses, total: sizes.length > 0 ? total : null, byUse, known };
};

const lotRow = (lot: string, over: Partial<LotRow> = {}): LotRow => ({
  lot,
  block: lot.slice(0, 4),
  added: null,
  dropped: null,
  standing: true,
  centre: null,
  zoningToday: null,
  heightLimitTodayFt: null,
  ...over
});
/** A lot of offices with no homes and no floor, unless it is given. */
const rollRow = (lot: string, over: Partial<RollRow> = {}): RollRow => ({
  lot,
  homes: 0,
  use: 'commercial',
  code: 'COMO',
  stories: 2,
  floorAreaSqft: 0,
  yearBuilt: 1920,
  lotAreaSqft: 2500,
  ...over
});
const vacant = { use: 'vacant-or-parking', code: 'GOVT', yearBuilt: null } as const;
const shape = (lot: string, squareFeet = 9000): LotShape => ({ lot, ...span(squareFeet) });

interface Made {
  day?: IsoDay;
  things?: Thing[];
  projects?: Project[];
  jobs?: FloorJob[];
  lots?: LotRow[];
  changes?: LotChange[];
  roll?: RollRow[];
  shapes?: LotShape[];
  plans?: Record<string, PlanFigure[]>;
  figureDays?: Record<string, string | null>;
  permits?: Record<string, PermitTold[]>;
}
const start = (o: Made): CityState => {
  const dated: DatedFloor = {
    plans: new Map(Object.entries(o.plans ?? {})),
    figureDays: new Map(Object.entries(o.figureDays ?? {})),
    permits: new Map(Object.entries(o.permits ?? {})),
    shapes: new Map((o.shapes ?? []).map((s) => [s.lot, s])),
    spreads
  };
  return buildStart({
    day: o.day ?? DAY,
    rollYear: 2007,
    record: historyOf(o.things ?? [], {
      ...(o.projects && { projects: o.projects }),
      ...(o.jobs && { jobs: o.jobs })
    }),
    lots: o.lots ?? [lotRow(LOT)],
    changes: o.changes ?? [],
    roll: o.roll ?? [rollRow(LOT)],
    lastSales: new Map(),
    floor: dated,
    office: () => noOffice(DAY)
  });
};
const lotOf = (o: Made, lot = LOT): StartLot => start(o).lots.find((l) => l.lot === lot)!;

type More = Partial<Parameters<typeof building>[0]>;
const demolition = (squareFeet: number | null, more: More & { filed?: string } = {}) => {
  const { filed = '2011-02-01', ...rest } = more;
  return building({
    kind: 'demolition',
    lots: [LOT],
    events: { 'permit-filed': filed, completed: '2012-06-01' },
    floor: floor(squareFeet === null ? {} : { industrial: amount(squareFeet) }, '2011-02-01'),
    ...rest
  });
};
const built = (certificate: string, more: More = {}) =>
  building({ lots: [LOT], events: { 'permit-filed': '2005-02-01', certificate }, ...more });

describe('the finer use of a lot', () => {
  it('reads each code of the roll', () => {
    const codes = ['COMO', 'COMR', 'COMH', 'IND', 'GOVT', 'SRES', 'MRES', 'COMM', 'MISC', '', 'X'];
    expect(codes.map(useOfCode)).toEqual([
      ...['office', 'retail', 'hotel', 'industrial', 'institutional', 'housing', 'housing'],
      ...['unknown', 'unknown', 'unknown', null]
    ]);
  });

  it('calls a lot of offices with two homes office, and keeps its use housing', () => {
    const lot = lotOf({ roll: [rollRow(LOT, { homes: 2, use: 'housing', floorAreaSqft: 9000 })] });
    expect(lot.use).toEqual({ value: 'housing', from: 'undone' });
    expect(lot.floorUse).toEqual({ value: 'office', from: 'undone' });
  });

  it('leaves a mixed lot unknown', () => {
    const lot = lotOf({ roll: [rollRow(LOT, { code: 'COMM', floorAreaSqft: 9000 })] });
    expect(lot.floorUse?.value).toBe('unknown');
  });

  it('is none on a vacant lot with no floor, whatever its code, or what was built on it since', () => {
    const roll = [rollRow(LOT, vacant)];
    expect(lotOf({ roll })).toMatchObject({ floorUse: null, floor: null });
    const later = { roll, shapes: [shape(LOT)], things: [built('2010-05-01')] };
    expect(lotOf(later)).toMatchObject({ floorUse: null, floor: null });
    expect(lotOf({ roll, shapes: [shape(LOT)] }).floorUse?.value).toBe('institutional');
  });

  it('is forgotten with a building of after the day', () => {
    const roll = [rollRow(LOT, { yearBuilt: 2006, floorAreaSqft: 9000 })];
    expect(lotOf({ roll, shapes: [shape(LOT)] })).toMatchObject({
      ...{ use: null, floorUse: null, floor: null }
    });
    // The homes a demolition gives back make the lot housing. The code is the new building's.
    const things = [
      demolition(2000, {
        events: { 'permit-filed': '2004-02-01', completed: '2005-06-01' },
        figures: [{ name: 'homes-removed', value: 2, when: null }]
      })
    ];
    expect(lotOf({ roll, things })).toMatchObject({
      use: { value: 'housing' },
      floorUse: null,
      floor: { value: { squareFeet: 2000 }, from: 'carried-back' }
    });
  });
});

describe('the floor of a lot', () => {
  it("takes the roll's, with the low and high of the roll, and leaves floorAreaSqft", () => {
    const of = (over: Partial<RollRow>) =>
      lotOf({ roll: [rollRow(LOT, { floorAreaSqft: 9000, ...over })], shapes: [shape(LOT, 5)] });
    const { low, high } = amountFrom({
      ...{ value: 9000, source: 'roll', class: 'other', spreads, from: [] }
    });
    expect(of({})).toMatchObject({
      floorAreaSqft: { value: 9000, from: 'undone' },
      floor: { value: { squareFeet: 9000, low, high }, from: 'undone' }
    });
    const homes = of({ homes: 1, use: 'housing', code: 'SRES' }).floor!.value;
    expect(homes.low).not.toBe(low);
  });

  it('takes the shape where the roll has no floor and nothing was built since', () => {
    // Finished by the day, or never, a building leaves the shape as it is.
    const things = [
      building({ lots: [LOT], events: { certificate: '2004-05-01' } }),
      building({ lots: [LOT], events: { 'permit-filed': '2006-05-01', withdrawn: '2007-01-01' } })
    ];
    const state = start({ things, shapes: [shape(LOT)] });
    expect(state.lots[0].floor).toEqual({ value: span(9000), from: 'carried-back' });
    expect(state.lots[0].floorAreaSqft).toBeNull();
    expect(state.counts.floor.lotsByShape).toBe(1);
  });

  it('does not take the shape of a building finished in 2010', () => {
    const things = [built('2010-05-01')];
    expect(lotOf({ things, shapes: [shape(LOT)] }).floor).toBeNull();
    // Nor where the building names a lot that was made of this one.
    const merged = {
      lots: [
        lotRow(LOT, { dropped: '2008-01-01', standing: false }),
        lotRow('0001009', { added: '2008-01-01' })
      ],
      changes: [{ day: '2008-01-01', dropped: [LOT], added: ['0001009'], combined: false }],
      things: [built('2010-05-01', { lots: ['0001009'] })]
    };
    expect(lotOf({ ...merged, shapes: [shape(LOT)] }).floor).toBeNull();
  });

  it('takes what stood on a lot cleared in 2012 from its demolition', () => {
    const state = start({
      things: [demolition(4000), built('2014-01-01')],
      shapes: [shape(LOT)]
    });
    expect(state.lots[0].floor).toEqual({ value: span(4000), from: 'carried-back' });
    expect(state.counts.floor.lotsByShape).toBe(0);
  });

  it('shares what one demolition took down over its lots, so that no floor is there twice', () => {
    const lots = [LOT, '0001002'];
    const state = start({
      things: [demolition(4000, { lots })],
      lots: lots.map((id) => lotRow(id)),
      roll: [rollRow(LOT), rollRow('0001002', { floorAreaSqft: 700 })]
    });
    expect(state.lots.map((l) => l.floor!.value.squareFeet)).toEqual([2000, 700]);
  });

  it('adds up the demolitions of a lot, and knows nothing when one has no size', () => {
    const [two, some] = [
      [demolition(4000), demolition(1000)],
      [demolition(4000), demolition(null)]
    ];
    expect(lotOf({ things: two }).floor!.value.squareFeet).toBe(5000);
    expect(lotOf({ things: some, shapes: [shape(LOT)] }).floor).toBeNull();
    // One that repeats another's floor lacks none.
    const repeats = demolition(null, { floor: { ...floor({}, null), sameAs: 'permit:1' } });
    expect(lotOf({ things: [demolition(4000), repeats] }).floor!.value.squareFeet).toBe(4000);
  });

  it('takes no demolition of what was built since the day', () => {
    const things = [built('2008-05-01'), demolition(4000)];
    expect(lotOf({ things }).floor).toBeNull();
    // Filed before the new building was finished, it is of the old one.
    const old = demolition(4000, { filed: '2005-03-01' });
    expect(lotOf({ things: [built('2008-05-01'), old] }).floor!.value.squareFeet).toBe(4000);
  });
});

describe('the floor of a building under way', () => {
  const office = { office: amount(9000) };

  it('is recorded when its size is dated by the day', () => {
    expect(floorKnownBy(floor(office, '2004-05-01', ['office', 'retail']), DAY)).toEqual({
      value: { uses: ['office', 'retail'], byUse: { office: span(9000) } },
      from: 'recorded'
    });
  });

  it('carries back a size that was stated later, and says so', () => {
    // 2005 may be after 1 January, and a size with no day may be of any.
    for (const known of ['2009-05-01', '2005', null])
      expect(floorKnownBy(floor(office, known), DAY)?.from).toBe('carried-back');
  });

  it('is none with no size, and none for an estimate, which it could not tell from a size', () => {
    expect(floorKnownBy(undefined, DAY)).toBeNull();
    expect(floorKnownBy(floor({}, null, ['office']), DAY)).toBeNull();
    const estimate = { housing: amount(9000, { mark: 'estimated', from: ['estimate:homes'] }) };
    expect(floorKnownBy(floor(estimate, null), DAY)).toBeNull();
  });

  it('is counted by where it is from, and stands on no thing of the project', () => {
    const filed = (more: More) =>
      building({ events: { 'permit-filed': '2004-01-01', certificate: '2008-01-01' }, ...more });
    const state = start({
      things: [
        filed({ id: 'permit:a', floor: floor(office, '2004-05-01') }),
        filed({ id: 'permit:b', floor: floor(office, '2009-05-01') }),
        filed({ id: 'permit:c' })
      ]
    });
    expect(state.underWay.map((u) => u.sizes[0].floor?.from ?? null)).toEqual([
      ...['recorded', 'carried-back', null]
    ]);
    expect(state.counts.floor).toMatchObject({ recorded: 1, carriedBack: 1, none: 1 });
    expect(state.underWay[0].project.things[0]).not.toHaveProperty('floor');
  });
});

describe('the plan of a project with only a Planning case', () => {
  const figure = (use: PlanFigure['use'], value: number, when: string | null): PlanFigure => ({
    ...{ id: `figure#${use}:${when}`, use, value, when }
  });
  const planning = (id: string) =>
    building({ id, kind: 'planning-case', events: { filed: '2004-01-01' } });
  const planOf = (figures: PlanFigure[]) =>
    start({ things: [planning('case:1')], plans: { 'case:1': figures } }).underWay[0].plan;

  it('gives a plan the figure of 2004 and not that of 2009', () => {
    const plan = planOf([
      figure('office', 9000, '2004-02-01'),
      figure('office', 7000, '2003-02-01'),
      figure('office', 5000, '2009-02-01'),
      figure('retail', 800, '2009-02-01'),
      figure('hotel', 600, null)
    ])!;
    expect(plan.from).toBe('recorded');
    expect(plan.value.uses).toEqual(['office']);
    expect(plan.value.byUse.office!.squareFeet).toBe(9000);
    expect(Object.keys(plan.value.byUse.office!).sort()).toEqual(['high', 'low', 'squareFeet']);
  });

  it('has none where every figure is later, or states no floor', () => {
    expect(planOf([figure('office', 9000, '2005-02-01')])).toBeNull();
    expect(planOf([figure('office', 0, '2004-02-01')])).toBeNull();
    // The latest says that there are no offices any more.
    const later = [figure('office', 9000, '2003-02-01'), figure('office', 0, '2004-02-01')];
    expect(planOf(later)).toBeNull();
  });

  it('takes of each use the latest figure among the cases', () => {
    const things = [planning('case:1'), planning('case:2')];
    const state = start({
      projects: [{ id: 'case:1', things }],
      plans: {
        'case:1': [figure('office', 9000, '2002-02-01'), figure('retail', 500, '2002-02-01')],
        'case:2': [figure('office', 7000, '2004-02-01')]
      }
    });
    const { byUse } = state.underWay[0].plan!.value;
    expect([byUse.office!.squareFeet, byUse.retail!.squareFeet]).toEqual([7000, 500]);
    expect(state.counts.floor.plans).toBe(1);
  });

  it('takes the plan of a case that ended in 2006', () => {
    const ended = building({
      ...{ id: 'case:1', kind: 'planning-case' },
      events: { filed: '2004-01-01', withdrawn: '2006-03-01' }
    });
    const state = start({
      things: [ended],
      plans: { 'case:1': [figure('office', 9000, '2004-02-01')] }
    });
    expect(state.underWay[0].plan?.value.byUse.office?.squareFeet).toBe(9000);
    expect(state.underWay[0].project.things[0].events.map((e) => e.name)).toEqual(['filed']);
  });

  it('is of a project with no building alone', () => {
    const state = start({
      projects: [
        {
          id: 'case:1',
          things: [planning('case:1'), building({ events: { 'permit-filed': '2004-06-01' } })]
        }
      ],
      plans: { 'case:1': [figure('office', 9000, '2004-02-01')] }
    });
    expect(state.underWay[0].plan).toBeNull();
    expect(state.counts.floor.plans).toBe(0);
  });
});

describe('the jobs under way', () => {
  const told = (id: string, filed: string, more: Partial<PermitTold> = {}): PermitTold => ({
    ...{ id, filed, lots: [LOT], uses: ['office'], does: ['adds'] },
    ...more
  });
  const open = { 'permit-filed': '2004-02-01', completed: '2006-02-01' };
  const one = (o: Parameters<typeof job>[0], permits = [told(o.id!, '2004-02-01')]) =>
    ({
      jobs: [job({ lots: [LOT], uses: ['office'], ...o })],
      permits: { [o.id!]: permits }
    }) as Made;

  it('holds a job filed by the day and neither finished nor ended by it', () => {
    const jobs = [
      job({ id: 'permit:open', events: open }),
      job({ id: 'permit:done', events: { 'permit-filed': '2003-02-01', completed: '2004-02-01' } }),
      job({ id: 'permit:over', events: { 'permit-filed': '2003-02-01', ended: '2004-02-01' } }),
      job({ id: 'permit:late', events: { 'permit-filed': '2005-02-01', issued: '2004-02-01' } }),
      job({ id: 'permit:2005', events: { 'permit-filed': '2004-02-01', completed: '2005' } })
    ];
    const permits = Object.fromEntries(jobs.map((j) => [j.id, [told(j.id, '2004-02-01')]]));
    const { jobsUnderWay } = start({ jobs, permits });
    expect(jobsUnderWay.map(({ job }) => job.id)).toEqual(['permit:2005', 'permit:open']);
    expect(jobsUnderWay[1].job.events).toEqual([
      { name: 'permit-filed', when: '2004-02-01', also: [] }
    ]);
  });

  it('says whether its sizes are dated by the day, and gives no chance and no source', () => {
    const added = { office: amount(900, { from: ['figure#a'] }) };
    const moved = [
      { from: 'parking', to: 'housing', size: amount(500, { from: ['estimate:garage'] }) },
      { from: 'retail', to: 'office', size: amount(300, { from: ['figure#a', 'figure#b'] }) }
    ] as FloorJob['moved'];
    const o = { id: 'permit:1', events: open, added, moved, chance: { adds: 0.9 } };
    const got = (figureDays: Made['figureDays']) =>
      start({ ...one(o), figureDays }).jobsUnderWay[0];
    const early = got({ 'figure#a': '2004-02-01', 'figure#b': '2004-03-01' });
    expect(early.floor).toBe('recorded');
    expect(early.job).toEqual({
      ...{ id: 'permit:1', project: null, lots: [LOT], adds: true, changes: true },
      events: [{ name: 'permit-filed', when: '2004-02-01', also: [] }],
      uses: ['office'],
      added: { office: span(900) },
      moved: [
        { from: 'parking', to: 'housing', size: null },
        { from: 'retail', to: 'office', size: span(300) }
      ]
    });
    expect(got({ 'figure#a': '2004-02-01', 'figure#b': '2007-03-01' }).floor).toBe('carried-back');
    expect(got({ 'figure#a': '2004-02-01', 'figure#b': null }).floor).toBe('carried-back');
    const bare = start(one({ id: 'permit:1', events: open }));
    expect(bare.jobsUnderWay[0].floor).toBeNull();
    expect(bare.counts.floor.jobs).toBe(0);
  });

  it('tells nothing that only a permit filed later tells', () => {
    const o = {
      ...{ id: 'permit:2', events: open, lots: [LOT, '0001002'], adds: true, changes: true },
      uses: ['office', 'medical'] as FloorJob['uses'],
      added: { office: amount(900) },
      moved: [
        { from: 'parking', to: 'housing', size: amount(500) },
        { from: 'office', to: 'medical', size: amount(300) }
      ] as FloorJob['moved']
    };
    const permits = [
      told('permit:2', '2006-02-01', { uses: ['medical'], does: ['changes', 'fromParking'] }),
      told('permit:1', '2004-02-01')
    ];
    const state = start({ ...one(o, permits), lots: [lotRow(LOT), lotRow('0001002')] });
    expect(state.jobsUnderWay[0].job).toMatchObject({
      ...{ id: 'permit:1', lots: [LOT], uses: ['office'], adds: true, changes: false },
      ...{ added: { office: span(900) }, moved: [] }
    });
  });

  it('names its project as the start does, and only one under way', () => {
    const things = [
      building({ id: 'permit:9', events: { 'permit-filed': '2008-01-01' } }),
      building({ id: 'case:1', kind: 'planning-case', events: { filed: '2004-01-01' } })
    ];
    const at = (project: string) =>
      start({
        ...one({ id: 'permit:1', events: open, project }),
        projects: [{ id: 'permit:9', things }]
      }).jobsUnderWay[0].job.project;
    expect(at('permit:9')).toBe('case:1');
    expect(at('permit:7')).toBeNull();
  });

  it('names the lots of the day', () => {
    const state = start({
      ...one({ id: 'permit:1', events: open }, [
        told('permit:1', '2004-02-01', { lots: ['0001009'] })
      ]),
      lots: [
        lotRow(LOT, { dropped: '2008-01-01', standing: false }),
        lotRow('0001009', { added: '2008-01-01' })
      ],
      changes: [{ day: '2008-01-01', dropped: [LOT], added: ['0001009'], combined: false }]
    });
    expect(state.jobsUnderWay[0].job.lots).toEqual([LOT]);
  });
});

describe('the floor of the committed state', () => {
  let state: CityState;
  beforeAll(() => {
    state = readStart(REPO, 2005);
  }, 60_000);

  it('gives City Hall floor', () => {
    const hall = state.lots.find((l) => l.lot === '0787001')!;
    expect(hall.floor?.from).toBe('carried-back');
    expect(hall.floor?.value.squareFeet).toBe(768_150);
    expect(hall.floorUse?.value).toBe('institutional');
    expect(hall.use?.value).toBe('vacant-or-parking');
  });

  it('keeps use, homes and floorAreaSqft of every lot as they were', () => {
    // Of the start committed at 5bf475e56, before it had floor by use.
    const hash = createHash('sha256');
    for (const { lot, use, homes, floorAreaSqft } of state.lots)
      hash.update(canonicalJson({ lot, use, homes, floorAreaSqft }) + '\n');
    expect(hash.digest('hex')).toBe(
      '9d692a935a9f3703aec8312d7a5ab84f8c1f537259e0e150c18408634a0d3d1f'
    );
  });

  it('gives no flag, source, chance or later day in anything of the state', () => {
    const TOLD = /^(source|basis|mark|flags?|chance|known|figureDays|sameAs|built|builtLast)$/;
    const found: string[] = [];
    let walked = 0;
    const walk = (value: unknown, path: string, key: string): void => {
      walked += 1;
      if (typeof value === 'string') {
        // An id holds the year of its filing, and no engine may read a date from one.
        if (/^\d{4}(-\d{2}-\d{2})?$/.test(value) && value > DAY) found.push(`${path} ${value}`);
        if (/#|^(estimate|lot):/.test(value)) found.push(`${path} ${value}`);
      } else if (value !== null && typeof value === 'object') {
        if (key === 'from') found.push(path);
        for (const [name, held] of Object.entries(value)) {
          if (TOLD.test(name)) found.push(`${path}/${name}`);
          walk(held, `${path}/${name}`, name);
        }
      }
    };
    walk({ ...state, lots: state.lots.map(({ lot: _lot, ...rest }) => rest) }, '', '');
    expect(walked).toBeGreaterThan(1_000_000);
    expect(found).toEqual([]);
    expect(state.underWay.flatMap((u) => u.project.things).filter((t) => 'floor' in t)).toEqual([]);
  }, 60_000);

  it('names no job after a permit filed later, and no lot that does not stand', () => {
    const lots = new Set(state.lots.map((l) => l.lot));
    const projects = new Set(state.underWay.map((u) => u.project.id));
    const jobs = state.jobsUnderWay.map(({ job }) => job);
    expect(new Set(jobs.map((j) => j.id)).size).toBe(jobs.length);
    expect(jobs.filter((j) => /^permit:20(0[5-9]|[12])/.test(j.id)).map((j) => j.id)).toEqual([]);
    expect(jobs.flatMap((j) => j.lots).filter((lot) => !lots.has(lot))).toEqual([]);
    expect(jobs.filter((j) => j.project !== null && !projects.has(j.project))).toEqual([]);
  });

  it('counts what was measured before it was built', () => {
    const { floor: counts, buildingsUnderWay } = state.counts;
    expect(buildingsUnderWay).toBe(1095);
    expect(state.jobsUnderWay).toHaveLength(1478);
    expect(counts).toMatchObject({
      jobs: 463,
      recorded: 148,
      carriedBack: 532,
      none: 415,
      plans: 1757
    });
    expect(state.jobsUnderWay.filter((j) => j.floor !== null)).toHaveLength(counts.jobs);
  });

  it('gives an engine the opening of the hand file', () => {
    let given: CityState['office'] | null = null;
    const engine = {
      id: 'asks',
      run: ({ office }: Pick<CityState, 'office'>) => {
        given = office;
        return historyOf([]);
      }
    };
    runEngine({
      engine,
      start: state,
      market: () => NO_MARKET,
      months: 252,
      seeds: [1],
      context: CONTEXT
    });
    expect(given).toMatchObject({
      ...{ day: DAY, smallSqft: 314_714, largeSqft: 385_861, lostSqft: 337_010 }
    });
    expect(given).toEqual(
      officeOpening(
        REPO,
        state.underWay.map((u) => u.project)
      )
    );
  }, 60_000);
});
