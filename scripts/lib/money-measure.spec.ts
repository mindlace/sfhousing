// The live run's counts (closing design, Measurements): each count of `moneyCounts` on a hand-made
// run, rows and events built by hand, against a count made by hand. Test values (tier 4), never
// dataset figures.
import { describe, expect, it } from 'vitest';
import type { ParcelId } from '../../src/lib/data/parcel';
import { addProject, emptyWorld } from '../../src/lib/sim/world/columns';
import { dayOf } from '../../src/lib/sim/world/dates';
import { monthFirstDay, monthLastDay } from '../../src/lib/sim/world/months';
import type { PolicyTimeline } from '../../src/lib/sim/world/policy/frame';
import type { Statics } from '../../src/lib/sim/world/statics';
import {
  BACKING_CITY,
  BACKING_NONE,
  BACKING_OWN,
  END_EXIT,
  FIN_AWARDED,
  FIN_BUILDING,
  FIN_COMMITTED,
  FIN_NONE,
  FIN_SEEKING,
  NO_BTYPE,
  NO_DAY,
  ORIGIN_PHASE,
  ORIGIN_PIPELINE,
  ORIGIN_SIM,
  type LedgerEvent,
  type World,
  type WorldEvent
} from '../../src/lib/sim/world/types';
import type { InFlightProject } from '../../src/lib/timelapse/projects';
import type { Day } from '../../src/lib/timelapse/time';
import type { Calibration, FundingRecord, Pool, Programme } from '../../src/lib/timelapse/types';
import { priceRow } from '../../src/lib/sim/world/money/price';
import {
  ctxOf,
  frameWith,
  handFinance,
  sink,
  started,
  statics as handStatics,
  affordableRow
} from '../../src/lib/sim/world/money/test/hand';
import type { FinanceFrame, FrameRound } from '../../src/lib/sim/world/policy/frame';
import type { Provenance, RoundProgramme } from '../../src/lib/timelapse/types';
import {
  endAsksOf,
  formatMoneyCounts,
  moneyCounts,
  recordedCallSitesOf,
  stateRoundsAt,
  type MeasureRun
} from './money-measure';

/** The hand dataset date; month 36 ends on 30 December 2028. */
const AS_OF: Day = dayOf(2025, 12, 31);
const MONTHS = 36;
const SEED = 1;
const PROVENANCE: Provenance = { tier: 4, label: 'hand', sources: [], method: 'hand' };

const pool = (id: string, kind: Pool['kind']): Pool => ({
  id,
  kind,
  label: id,
  inflows: [],
  debt: null,
  leverage: 1
});
const programme = (id: string, poolId: string): Programme => ({
  id,
  label: id,
  pool: poolId,
  reach: 'affordable',
  instrument: { kind: 'grant', share: 0.1 },
  from: AS_OF,
  to: null,
  minHomes: 0,
  tiers: null
});
const roundProgramme = (
  poolId: string,
  closes: boolean,
  rides: { on: string; how: 'with' | 'behind' } | null = null
) => ({
  pool: poolId,
  label: poolId,
  closes,
  rides,
  recorded: [],
  yearly: [{ month: 6, day: 1 }],
  leadDays: 30,
  odds: { awarded: 1, decided: 2 },
  caps: [],
  startWithin: null,
  provenance: PROVENANCE
});

/** The hand calibration: one own project a year, three City sources, a bank, three round pools. */
const CAL = {
  asOf: AS_OF,
  affordable: { own: { perYear: 1, homes: [40], provenance: PROVENANCE } },
  rounds: {
    programmes: [
      roundProgramme('fed', true),
      roundProgramme('st-credits', false, { on: 'fed', how: 'with' }),
      roundProgramme('st-ahsc', false)
    ],
    addedState: 'st-ahsc',
    settings: { default: 'today', list: [] }
  },
  baselineFunding: {
    pools: [
      pool('c-bond', 'goBond'),
      pool('c-gr', 'generalRevenue'),
      pool('c-tax', 'dedicatedTax'),
      pool('bank', 'bank'),
      pool('fed', 'federal'),
      pool('st-credits', 'state'),
      pool('st-ahsc', 'state')
    ],
    programmes: [
      programme('c-bond-grant', 'c-bond'),
      programme('fed-grant', 'fed'),
      programme('st-credits-grant', 'st-credits'),
      programme('st-ahsc-grant', 'st-ahsc')
    ],
    check: { impliedHomesPerYear: 0, observedHomesPerYear: 0, provenance: PROVENANCE }
  }
} as unknown as Calibration;

const TIMELINE = {
  frameAt: () => ({ finance: { programmes: [] } })
} as unknown as PolicyTimeline;
const STATICS = { asOf: AS_OF, projects: [] } as unknown as Statics;

interface RowSpec {
  origin?: number;
  backing?: number;
  fin?: number;
  units?: number;
  ready?: Day;
  committedOn?: Day;
  awarded?: Day;
  closing?: Day;
  btype?: number;
  endKind?: number;
  programmes?: string;
  src?: number;
}

/** A row by hand: a City-backed simulated affordable row seeking money unless told otherwise. */
function row(world: World, spec: RowSpec = {}): number {
  const p = world.projects;
  const r = addProject(p);
  p.origin[r] = spec.origin ?? ORIGIN_SIM;
  p.src[r] = spec.src ?? r;
  p.backing[r] = spec.backing ?? BACKING_CITY;
  p.fin[r] = spec.fin ?? FIN_SEEKING;
  p.kind[r] = p.fin[r] === FIN_NONE ? 0 : 1;
  p.units[r] = spec.units ?? 10;
  p.ready[r] = spec.ready ?? NO_DAY;
  p.committedOn[r] = spec.committedOn ?? NO_DAY;
  p.awarded[r] = spec.awarded ?? NO_DAY;
  p.closing[r] = spec.closing ?? NO_DAY;
  p.btype[r] = spec.btype ?? 0;
  if (spec.endKind !== undefined) p.endKind[r] = spec.endKind;
  p.programmes[r] = spec.programmes ?? '';
  return r;
}

function world(): World {
  const w = emptyWorld(0);
  w.month = MONTHS;
  return w;
}

/** A hand run on `w`: no events, ledger, Julys, awards or asks unless given. */
function runOf(w: World, over: Partial<MeasureRun> = {}): MeasureRun {
  return {
    datasetVersion: 'hand',
    world: w,
    events: [],
    ledger: [],
    julys: [],
    awardGranted: [],
    startFree: [],
    endAsks: [],
    statics: STATICS,
    timeline: TIMELINE,
    recordedCallSites: {
      sites: 0,
      homes: 0,
      withStories: 0,
      withHomesOnLots: 0,
      lotsWithHomes: 0,
      homesOnLots: 0
    },
    ...over
  };
}

const ev = (e: WorldEvent, month = 1) => ({ month, e });
const ledger = (kind: LedgerEvent['kind'], poolId: string, dollars: number): LedgerEvent => ({
  day: AS_OF + 40,
  pool: poolId,
  programme: `${poolId}-grant`,
  kind,
  dollars
});

describe('moneyCounts', () => {
  it('counts dropped arrivals as seed arrivals less own rows started', () => {
    // One arrival a year (perYear 1), three whole years in the window: 3 arrivals.
    const w = world();
    row(w, { backing: BACKING_OWN });
    row(w, { backing: BACKING_OWN });
    // A recorded own project was not one of the run's arrivals.
    row(w, { backing: BACKING_OWN, origin: ORIGIN_PIPELINE });
    row(w);
    expect(moneyCounts(runOf(w), CAL, SEED).own).toEqual({ arrivals: 3, started: 2, dropped: 1 });
  });

  it('counts City-backed awards holding State housing money, State tax credits not counted', () => {
    const w = world();
    const withState = row(w, { programmes: 'fed-grant,st-ahsc-grant' });
    const creditsOnly = row(w, { programmes: 'fed-grant,st-credits-grant' });
    const federalOnly = row(w, { programmes: 'fed-grant' });
    const own = row(w, { backing: BACKING_OWN, programmes: 'fed-grant,st-ahsc-grant' });
    const events = [withState, creditsOnly, federalOnly, own].map((r) =>
      ev({ kind: 'award', row: r, day: AS_OF + 100 })
    );
    expect(moneyCounts(runOf(w, { events }), CAL, SEED).stateMoneyShare).toEqual({
      awards: 3,
      withState: 1
    });
  });

  it('counts sites bought by year from the City call rows started in July', () => {
    const w = world();
    const july2026 = dayOf(2026, 7, 1);
    const july2027 = dayOf(2027, 7, 1);
    const a = row(w, { units: 50 });
    const b = row(w, { units: 60 });
    const c = row(w, { units: 70 });
    const august = row(w, { units: 80 });
    const own = row(w, { units: 90, backing: BACKING_OWN });
    const phase = row(w, { units: 25, origin: ORIGIN_PHASE });
    const events = [
      ev({ kind: 'start', row: a, day: july2026 }, 7),
      ev({ kind: 'start', row: b, day: july2026 }, 7),
      ev({ kind: 'start', row: c, day: july2027 }, 19),
      ev({ kind: 'start', row: august, day: july2026 + 31 }, 8),
      ev({ kind: 'start', row: own, day: july2026 }, 7),
      ev({ kind: 'start', row: phase, day: july2026 }, 7)
    ];
    const julys = [
      { year: 2026, target: 500, pipeline: 300 },
      { year: 2027, target: 600, pipeline: 450 },
      { year: 2028, target: 700, pipeline: 700 }
    ];
    expect(moneyCounts(runOf(w, { events, julys }), CAL, SEED).sitesByYear).toEqual([
      { year: 2026, sites: 2, homes: 110 },
      { year: 2027, sites: 1, homes: 70 },
      { year: 2028, sites: 0, homes: 0 }
    ]);
  });

  it('reads the pipeline by year beside the target read after each July', () => {
    const julys = [
      { year: 2026, target: 500, pipeline: 300 },
      { year: 2027, target: 600, pipeline: 450 }
    ];
    expect(moneyCounts(runOf(world(), { julys }), CAL, SEED).pipelineByYear).toEqual([
      { year: 2026, homes: 300, target: 500 },
      { year: 2027, homes: 450, target: 600 }
    ]);
  });

  it('counts applications and awards by programme and year from round events', () => {
    const w = world();
    const r = row(w);
    const d2026 = dayOf(2026, 6, 1);
    const d2027 = dayOf(2027, 6, 1);
    const round = (poolId: string, day: Day, won: boolean) =>
      ev({ kind: 'round', row: r, day, pool: poolId, won });
    const events = [
      round('st-ahsc', d2026, true),
      round('st-ahsc', d2026, false),
      round('fed', d2026, false),
      round('fed', d2027, true)
    ];
    expect(moneyCounts(runOf(w, { events }), CAL, SEED).rounds).toEqual([
      { pool: 'fed', year: 2026, applications: 1, awards: 0 },
      { pool: 'st-ahsc', year: 2026, applications: 2, awards: 1 },
      { pool: 'fed', year: 2027, applications: 1, awards: 1 }
    ]);
  });

  it('finds the longest wait from ready to award, an unawarded row waiting to the window end', () => {
    const w = world();
    // Ready 1 March 2026, awarded 300 days later: 9.9 months.
    const ready = dayOf(2026, 3, 1);
    row(w, { ready, awarded: ready + 300, fin: FIN_AWARDED });
    // Ready 30 December 2027, unawarded at the end, 30 December 2028: 366 days, 12.0 months.
    const waiting = row(w, { ready: dayOf(2027, 12, 30) });
    // Loaded awarded before the dataset date: no wait in the run.
    row(w, { ready: AS_OF - 2000, awarded: AS_OF - 10, fin: FIN_AWARDED });
    // Loaded in construction: it waits for nothing.
    row(w, { ready: AS_OF - 3000, fin: FIN_BUILDING });
    expect(moneyCounts(runOf(w), CAL, SEED).longestWait).toEqual({
      row: waiting,
      ready: dayOf(2027, 12, 30),
      awarded: null,
      months: 12
    });

    const shorter = world();
    const awarded = row(shorter, { ready, awarded: ready + 300, fin: FIN_AWARDED });
    expect(moneyCounts(runOf(shorter), CAL, SEED).longestWait).toEqual({
      row: awarded,
      ready,
      awarded: ready + 300,
      months: 9.9
    });
    expect(moneyCounts(runOf(world()), CAL, SEED).longestWait).toBeNull();
  });

  it('lists a City-backed row ready at the end with no commitment whose ask is over every State cap', () => {
    const w = world();
    const over = row(w, { units: 80, ready: AS_OF + 50, src: 1234 });
    const under = row(w, { units: 40, ready: AS_OF + 60 });
    row(w, { units: 30, ready: AS_OF + 70, fin: FIN_COMMITTED, committedOn: AS_OF + 90 });
    row(w, { units: 20 }); // not ready
    row(w, { units: 15, ready: AS_OF + 80, backing: BACKING_OWN }); // a sponsor's own
    // Two State programmes holding rounds at the end, caps 50e6 and 30e6.
    const overAsks = [
      { pool: 'st-ahsc', ask: 60e6, cap: 50e6 },
      { pool: 'st-prop', ask: 40e6, cap: 30e6 }
    ];
    const endAsks = [
      { row: over, asks: overAsks },
      {
        row: under,
        asks: [
          { pool: 'st-ahsc', ask: 60e6, cap: 50e6 },
          { pool: 'st-prop', ask: 20e6, cap: 30e6 }
        ]
      }
    ];
    expect(moneyCounts(runOf(w, { endAsks }), CAL, SEED).uncommittedAtEnd).toEqual({
      rows: 2,
      homes: 120,
      overEveryCap: [{ row: over, lot: 1234, homes: 80, asks: overAsks }]
    });
  });

  it('counts a ready row passed over once, in a month a later-ready row was committed', () => {
    // Rows A (ready in month 3) and B (ready in month 5); B committed in month 6, A not.
    const w = world();
    row(w, { ready: monthFirstDay(AS_OF, 3) + 5 });
    const committed = monthLastDay(AS_OF, 6);
    const b = row(w, {
      ready: monthFirstDay(AS_OF, 5) + 5,
      fin: FIN_COMMITTED,
      committedOn: committed
    });
    // Ready before A and committed the same month: it passes nobody over.
    const c = row(w, {
      ready: monthFirstDay(AS_OF, 2),
      fin: FIN_COMMITTED,
      committedOn: committed
    });
    const events = [
      ev({ kind: 'committed', row: b, day: committed, dollars: 100 }, 6),
      ev({ kind: 'committed', row: c, day: committed, dollars: 100 }, 6)
    ];
    expect(moneyCounts(runOf(w, { events }), CAL, SEED).passedOver).toEqual({
      rows: 1,
      months: 1
    });
  });

  it('counts a row passed over in two months once, with both months', () => {
    // A passed over in month 6 (B committed) and in month 9 (D committed).
    const w = world();
    row(w, { ready: monthFirstDay(AS_OF, 3) + 5 });
    const june = monthLastDay(AS_OF, 6);
    const september = monthLastDay(AS_OF, 9);
    const b = row(w, { ready: monthFirstDay(AS_OF, 5), fin: FIN_COMMITTED, committedOn: june });
    const d = row(w, {
      ready: monthFirstDay(AS_OF, 8),
      fin: FIN_COMMITTED,
      committedOn: september
    });
    const events = [
      ev({ kind: 'committed', row: b, day: june, dollars: 100 }, 6),
      ev({ kind: 'committed', row: d, day: september, dollars: 100 }, 9)
    ];
    expect(moneyCounts(runOf(w, { events }), CAL, SEED).passedOver).toEqual({
      rows: 1,
      months: 2
    });
  });

  it('counts commitments made and the awarded rows whose granted fell by the month end', () => {
    const w = world();
    const committed = [row(w), row(w), row(w)].map((r) =>
      ev({ kind: 'committed', row: r, day: AS_OF + 30, dollars: 10 })
    );
    const run = runOf(w, {
      events: committed,
      awardGranted: [
        { row: 1, atAward: 900, atMonthEnd: 700 },
        { row: 2, atAward: 500, atMonthEnd: 500 },
        // A row loaded committed.
        { row: 3, atAward: 400, atMonthEnd: 300 }
      ],
      ledger: [
        ledger('release', 'c-bond', 200),
        ledger('release', 'c-gr', 100),
        ledger('release', 'bank', 50),
        ledger('commit', 'c-bond', 999)
      ]
    });
    expect(moneyCounts(run, CAL, SEED).commitments).toEqual({
      made: 3,
      settledLower: 2,
      released: 300
    });
  });

  it('does not count a settle that releases nothing', () => {
    const run = runOf(world(), {
      awardGranted: [{ row: 1, atAward: 500, atMonthEnd: 500 }],
      ledger: [ledger('release', 'c-bond', 100)]
    });
    expect(moneyCounts(run, CAL, SEED).commitments.settledLower).toBe(0);
  });

  it('counts binned rows at the end: no option, recorded or phase, less those loaded in construction', () => {
    const w = world();
    row(w, { origin: ORIGIN_PIPELINE, btype: NO_BTYPE });
    row(w, { origin: ORIGIN_PHASE, btype: NO_BTYPE });
    row(w, { btype: 2 });
    row(w, { origin: ORIGIN_PIPELINE, btype: NO_BTYPE, fin: FIN_BUILDING });
    row(w, { origin: ORIGIN_PIPELINE, btype: NO_BTYPE, fin: FIN_NONE, backing: BACKING_NONE });
    expect(moneyCounts(runOf(w), CAL, SEED).binned).toBe(2);
  });

  it('counts rows loaded in construction and their homes', () => {
    const w = world();
    row(w, { origin: ORIGIN_PIPELINE, fin: FIN_BUILDING, units: 30 });
    row(w, { origin: ORIGIN_PIPELINE, fin: FIN_BUILDING, units: 45 });
    // Released in the run: it has a closing day.
    row(w, { fin: FIN_BUILDING, units: 60, closing: AS_OF + 400 });
    row(w, { fin: FIN_NONE, backing: BACKING_NONE, units: 70 });
    expect(moneyCounts(runOf(w), CAL, SEED).loadedInConstruction).toEqual({ rows: 2, homes: 75 });
  });

  it('counts affordable rows and those ended unbuilt', () => {
    const w = world();
    row(w);
    row(w, { fin: FIN_COMMITTED });
    row(w, { fin: FIN_BUILDING });
    row(w, { endKind: END_EXIT });
    row(w, { fin: FIN_NONE, backing: BACKING_NONE, endKind: END_EXIT });
    expect(moneyCounts(runOf(w), CAL, SEED).affordableRows).toEqual({ rows: 4, endedUnbuilt: 1 });
  });

  it('lists City pools below zero free on the dataset date', () => {
    const run = runOf(world(), {
      startFree: [
        { pool: 'c-bond', dollars: -1500 },
        { pool: 'c-gr', dollars: 2000 },
        { pool: 'c-tax', dollars: 0 }
      ]
    });
    expect(moneyCounts(run, CAL, SEED).belowZeroAtStart).toEqual([
      { pool: 'c-bond', dollars: 1500 }
    ]);
  });

  it('counts money events: 0 on a run with none', () => {
    expect(moneyCounts(runOf(world()), CAL, SEED).moneyEvents).toBe(0);
    const w = world();
    const r = row(w);
    const run = runOf(w, {
      events: [
        ev({ kind: 'start', row: r, day: AS_OF + 1 }),
        ev({ kind: 'round', row: r, day: AS_OF + 2, pool: 'fed', won: true }),
        ev({ kind: 'award', row: r, day: AS_OF + 2 }),
        ev({ kind: 'committed', row: r, day: AS_OF + 3, dollars: 0 })
      ],
      ledger: [ledger('commit', 'c-bond', 1), ledger('spend', 'c-bond', 1)]
    });
    expect(moneyCounts(run, CAL, SEED).moneyEvents).toBe(5);
  });
});

describe('recordedCallSitesOf', () => {
  it('counts the call projects of projects.json, their homes and those with stories', () => {
    const p = (origin: string | null, units: number, stories: number | null) =>
      ({
        affordable: origin ? { origin } : undefined,
        units,
        stories
      }) as unknown as InFlightProject;
    const counts = recordedCallSitesOf([
      p('call', 40, 6),
      p('call', 60, null),
      p('own', 90, 5),
      p(null, 7, 3)
    ]);
    expect(counts).toEqual({
      sites: 2,
      homes: 100,
      withStories: 1,
      withHomesOnLots: 0,
      lotsWithHomes: 0,
      homesOnLots: 0
    });
    expect(
      formatMoneyCounts(
        moneyCounts(runOf(world(), { recordedCallSites: counts }), CAL, SEED),
        undefined
      )
    ).toContain(
      'recorded call sites (projects.json): 2 sites, 100 homes, 1 with stories on record'
    );
  });

  it('counts the call sites whose lots hold existing homes in the view, and those lots and homes', () => {
    const p = (units: number, parcelIds: string[]) =>
      ({
        affordable: { origin: 'call' },
        units,
        stories: null,
        parcelIds
      }) as unknown as InFlightProject;
    const parcels = {
      index: new Map<ParcelId, number>([
        ['a' as ParcelId, 0],
        ['b' as ParcelId, 1],
        ['c' as ParcelId, 2]
      ]),
      existingUnits: Uint16Array.from([3, 0, 2])
    };
    const counts = recordedCallSitesOf(
      [p(40, ['a', 'a', 'c']), p(60, ['b']), p(20, ['missing'])],
      parcels
    );
    expect(counts).toEqual({
      sites: 3,
      homes: 120,
      withStories: 0,
      withHomesOnLots: 1,
      lotsWithHomes: 2,
      homesOnLots: 5
    });
    expect(
      formatMoneyCounts(
        moneyCounts(runOf(world(), { recordedCallSites: counts }), CAL, SEED),
        undefined
      )
    ).toContain(
      'recorded call sites on lots with existing homes (lot data, month 1): 1 of 3 sites, 2 lots, 5 homes'
    );
  });

  it('counts a lot two call sites share once in the lots and homes, in each site', () => {
    const p = (parcelIds: string[]) =>
      ({
        affordable: { origin: 'call' },
        units: 50,
        stories: null,
        parcelIds
      }) as unknown as InFlightProject;
    const parcels = {
      index: new Map<ParcelId, number>([
        ['a' as ParcelId, 0],
        ['b' as ParcelId, 1]
      ]),
      existingUnits: Uint16Array.from([20, 3])
    };
    const counts = recordedCallSitesOf([p(['a']), p(['a', 'b'])], parcels);
    expect(counts).toMatchObject({
      sites: 2,
      withHomesOnLots: 2,
      lotsWithHomes: 2,
      homesOnLots: 23
    });
  });
});

describe('formatMoneyCounts', () => {
  it('prints one line per count, the State share beside the record', () => {
    const counts = moneyCounts(runOf(world()), CAL, SEED);
    const record = {
      stateMoneyShare: { awards: 20, withState: 7 },
      provenance: []
    } as unknown as FundingRecord;
    const lines = formatMoneyCounts(counts, record);
    expect(lines.find((l) => l.startsWith('State money share'))).toBe(
      'State money share of City-backed awards, every award of the run: 0 of 0; record (its own window, not like for like) 7 of 20 (0.350)'
    );
    expect(formatMoneyCounts(counts, undefined).find((l) => l.startsWith('State money'))).toBe(
      'State money share of City-backed awards, every award of the run: 0 of 0; no record'
    );
    expect(lines.some((l) => l.startsWith('own arrivals'))).toBe(true);
  });
});

/** A round of a hand frame: held by pool `pool`, paid by `pays`. */
const frameRound = (pool: number, pays: number, day: Day, closes = false): FrameRound => ({
  pool,
  pays,
  day,
  leadDays: 30,
  closes,
  odds: 0.5,
  cap: null,
  riders: []
});

describe('stateRoundsAt', () => {
  it('takes the State programmes with a round in the last twelve months, capped on the next round day', () => {
    // Pools: 0 st-a, 1 st-b, 2 fed (closes), 3 st-a-behind (pays st-a's rounds), 4 fed-other.
    const pools = [
      pool('st-a', 'state'),
      pool('st-b', 'state'),
      pool('fed', 'federal'),
      pool('st-a-behind', 'state'),
      pool('fed-other', 'federal')
    ];
    const last = 36; // December 2028
    const roundsIn: Record<number, FrameRound[]> = {
      24: [frameRound(1, 1, monthFirstDay(AS_OF, 24))], // st-b: 13 months before the end, out
      25: [frameRound(0, 3, monthFirstDay(AS_OF, 25))], // st-a: the window's first month, in
      30: [frameRound(2, 2, monthFirstDay(AS_OF, 30), true)], // fed closes: out
      31: [frameRound(4, 4, monthFirstDay(AS_OF, 31))] // a federal pool: out
    };
    const timeline = {
      frameAt: (m: number) => ({ finance: { pools, rounds: roundsIn[m] ?? [] } })
    } as unknown as PolicyTimeline;
    const programme = (id: string, over: Partial<RoundProgramme> = {}): RoundProgramme => ({
      ...roundProgramme(id, false),
      ...over
    });
    // st-a's next round day from 1 December 2028 is 1 June 2029, under the 30e6 cap from 2029,
    // not the 50e6 one in force in the window.
    const stA = programme('st-a', {
      caps: [
        { from: dayOf(2020, 1, 1), dollars: 50e6 },
        { from: dayOf(2029, 1, 1), dollars: 30e6 }
      ]
    });
    const programmes = [
      stA,
      programme('st-b'),
      programme('fed', { closes: true }),
      programme('st-a-behind', { rides: { on: 'st-a', how: 'behind' } }),
      programme('fed-other')
    ];
    expect(stateRoundsAt(timeline, AS_OF, programmes, last)).toEqual([
      { programme: stA, pays: 3, cap: 30e6 }
    ]);
  });
});

describe('endAsksOf', () => {
  it("asks each City-backed row ready and uncommitted the paying pool's part over the closing, held and paying programmes", () => {
    // The hand money: st-ahsc (pool 1, programme 1) holds a State round in the last month; the
    // closing programme is fed-credits-grant (programme 6). An application set is {1, 6}.
    const { world } = started();
    const last = 2;
    const asOf = handStatics.asOf;
    const fin: FinanceFrame = handFinance({
      rounds: [frameRound(1, 1, monthFirstDay(asOf, last))]
    });
    const frame = frameWith(fin);
    const timeline = { frameAt: () => frame } as unknown as PolicyTimeline;
    const asked = affordableRow(world, 40, 6);
    world.projects.ready[asked] = asOf + 10;
    const notReady = affordableRow(world, 30, 6);
    const committed = affordableRow(world, 20, 6);
    world.projects.ready[committed] = asOf + 10;
    world.projects.fin[committed] = FIN_COMMITTED;
    const own = affordableRow(world, 25, 6);
    world.projects.ready[own] = asOf + 10;
    world.projects.backing[own] = BACKING_OWN;
    const cal = {
      rounds: {
        programmes: [
          { ...roundProgramme('st-ahsc', false), caps: [{ from: asOf - 1, dollars: 1e6 }] },
          roundProgramme('fed-credits', true)
        ]
      }
    } as unknown as Calibration;
    const part = priceRow(ctxOf(world, frame, sink().out, last), asked, [1, 6]).parts[0];
    expect(part.programme).toBe(1);
    expect(part.granted).toBeGreaterThan(0);
    expect(notReady).not.toBe(asked);
    expect(endAsksOf(world, handStatics, timeline, cal, last)).toEqual([
      { row: asked, asks: [{ pool: 'st-ahsc', ask: part.granted, cap: 1e6 }] }
    ]);
  });
});
