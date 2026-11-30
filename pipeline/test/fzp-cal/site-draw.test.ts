// C1's site draw: the lots a City call admits, the logit of a bought lot over them on the start
// model's terms (its constant not kept), and the calibration's assembly setting it on the model.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { FeatureId, InitiationModel, Provenance } from '../../../src/lib/timelapse/types';
import { parseRoundsFile, type RoundsFile } from '../../enrichment/rounds-schema';
import { buildAffordableRecords } from '../../lib/affordable-records/build';
import { cityListDay } from '../../lib/affordable-records/read';
import type {
  AffordableRaw,
  AffordableRecord,
  AffordableRecordsReport
} from '../../lib/affordable-records/types';
import {
  admittedLots,
  fitSiteDraw,
  fixtureProvenance,
  SITE_DRAW_MIN_LOTS,
  type SiteDrawLot
} from '../../lib/fzp-cal/affordable-fit';
import { calibrate, largestHomes, type CalInput } from '../../lib/fzp-cal/calibrate';
import type { OptionTable } from '../../../src/lib/data/option-table';
import { FIXTURE_CAL } from '../../lib/fzp-cal/config';
import type { Lock, LockEntry } from '../../lib/lock';
import { FIXTURE_LABEL } from '../../lib/fzp-cal/ctcac';
import { ACCEPTED, ROUNDS_JSON } from '../../lib/fzp-cal/rounds';
import { isoOf } from '../../project-records/parse';
import { readParcelsBin } from '../../steps/scenario';
import { miniAffordableRecords } from '../fixtures/affordable-mini';
import { AS_OF, FIXTURE_BIN, miniCalInput } from './mini-cal-input';

/** The earlier of two City lists last changed on different days. */
const LIST_DAY = cityListDay({
  sources: [
    {
      id: 'datasf-mohcd-pipeline',
      upstreamVersion: '2026-06-10',
      retrievedAt: '2026-11-30T00:00:00Z'
    },
    {
      id: 'datasf-mohcd-portfolio',
      upstreamVersion: '2026-05-20',
      retrievedAt: '2026-11-30T00:00:00Z'
    }
  ] as unknown as LockEntry[]
} as unknown as Lock);

vi.mock('../../lib/affordable-records/build', () => ({ buildAffordableRecords: vi.fn() }));
vi.mock('../../lib/fzp-cal/affordable-fit', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../lib/fzp-cal/affordable-fit')>();
  return { ...real, fitSiteDraw: vi.fn(real.fitSiteDraw) };
});

const provenance: Provenance = {
  tier: 0,
  label: 'test',
  sources: [{ label: 'test', url: 'https://example.org/test' }],
  method: 'test'
};
const call = { minHomes: 20, maxHomes: 200, provenance };
const live = { asOf: AS_OF, fixture: false, records: [] as AffordableRecord[] };
/** call records on lots L1 and L2, acquired at AS_OF - 900 and AS_OF - 500; one on L3 not a call */
const callRecs = [
  { id: 'R1', origin: 'call', lots: ['L1'], days: { acquired: AS_OF - 500 } },
  { id: 'R2', origin: 'call', lots: ['L2', 'L9999'], days: { acquired: AS_OF - 900 } },
  { id: 'R3', origin: 'site', lots: ['L3'], days: { acquired: AS_OF - 3000 } },
  { id: 'R4', origin: 'call', lots: ['L9998'], days: { acquired: AS_OF - 4000 } }
] as unknown as AffordableRecord[];

/**
 * A lot table of one lot per entry, L1, L2, …, each lot's largest in-limit option the given homes:
 * every lot hostable and free unless `notHostable` or `inFlight` names its index.
 */
function lotTable(homes: number[], o: { notHostable?: number[]; inFlight?: number[] } = {}) {
  const ids = homes.map((_, i) => `L${i + 1}`);
  return {
    ids,
    index: (id: string) => {
      const i = ids.indexOf(id);
      return i < 0 ? undefined : i;
    },
    hostable: (i: number) => !(o.notHostable ?? []).includes(i),
    free: homes
      .map((_, i) => i)
      .filter((i) => !(o.notHostable ?? []).includes(i) && !(o.inFlight ?? []).includes(i)),
    features: (i: number) =>
      ({ potentialRatio: i, lotAreaM2: 100 * i }) as Record<FeatureId, number>,
    largestHomes: (i: number) => homes[i]
  };
}

/** A record of origin call on the given lots, at the given status. */
function callRecord(lots: string[], status: AffordableRecord['status']): AffordableRecord {
  return { ...miniAffordableRecords()[0], origin: 'call', status, lots };
}

/** One record of origin call, not complete, on the given lots, and one of origin site on L2. */
function callRecords(lots: string[]): AffordableRecord[] {
  const [a, b] = miniAffordableRecords();
  return [
    { ...a, origin: 'call', status: 'construction', lots },
    { ...b, origin: 'site', lots: ['L2'] }
  ];
}

const START_TERMS: InitiationModel['terms'] = [
  { feature: 'potentialRatio', bins: [0, 0.5, 1], coef: [0, 0.2, 0.4] },
  { feature: 'lotAreaM2', bins: [0, 400, 2000], coef: [0, -0.1, 0.3] }
];

/** `admitted` lots, the first `bought` of them bought, their features spread over both terms' bins. */
function drawLots(bought: number, admitted: number): SiteDrawLot[] {
  return Array.from({ length: admitted }, (_, i) => ({
    id: `L${i + 1}`,
    homes: 100,
    features: { potentialRatio: (i % 4) * 0.4, lotAreaM2: (i * 377) % 3000 } as Record<
      FeatureId,
      number
    >,
    bought: i < bought
  }));
}

describe('admittedLots', () => {
  it("admits a free lot by its largest in-limit option, within the call's homes, as not bought", () => {
    const { lots, counts } = admittedLots({ ...lotTable([10, 60, 120, 300]), records: [], call });
    expect(lots.map((l) => [l.id, l.homes, l.bought])).toEqual([
      ['L2', 60, false],
      ['L3', 120, false]
    ]);
    expect(counts).toEqual({
      callRecords: 0,
      callLots: 0,
      inFit: 2,
      bought: 0,
      leftOut: { complete: 0, notHostable: 0, outsideSizes: 0 }
    });
  });

  it("marks the lots of call records not complete as bought, and a site record's lot not", () => {
    const { lots } = admittedLots({ ...lotTable([60, 60]), records: callRecords(['L1']), call });
    expect(lots.map((l) => [l.id, l.bought])).toEqual([
      ['L1', true],
      ['L2', false]
    ]);
  });

  it('takes a call lot an in-flight project stands on into the fit as bought', () => {
    const t = lotTable([60, 60], { inFlight: [0] });
    const { lots, counts } = admittedLots({
      ...t,
      records: [callRecord(['L1'], 'preConstruction')],
      call
    });
    expect(lots.map((l) => [l.id, l.bought])).toEqual([
      ['L1', true],
      ['L2', false]
    ]);
    expect(counts.bought).toBe(1);
  });

  it("leaves out a complete record's lot, under complete, even when it is free", () => {
    const { lots, counts } = admittedLots({
      ...lotTable([60, 60]),
      records: [callRecord(['L1'], 'complete')],
      call
    });
    expect(lots.map((l) => l.id)).toEqual(['L2']);
    expect(counts.leftOut).toEqual({ complete: 1, notHostable: 0, outsideSizes: 0 });
    expect(counts.bought).toBe(0);
  });

  it('leaves out a call lot that cannot host a project, or that the dataset lacks, under not hostable', () => {
    const t = lotTable([60, 60], { notHostable: [0] });
    const { lots, counts } = admittedLots({
      ...t,
      records: [callRecord(['L1', 'NOPE'], 'construction')],
      call
    });
    expect(lots.map((l) => l.id)).toEqual(['L2']);
    expect(counts.leftOut).toEqual({ complete: 0, notHostable: 2, outsideSizes: 0 });
  });

  it("leaves out a call lot whose largest option is outside the call's sizes", () => {
    const { lots, counts } = admittedLots({
      ...lotTable([300, 60, 10]),
      records: [callRecord(['L1', 'L3'], 'construction')],
      call
    });
    expect(lots.map((l) => [l.id, l.bought])).toEqual([['L2', false]]);
    expect(counts.leftOut).toEqual({ complete: 0, notHostable: 0, outsideSizes: 2 });
  });

  it('counts the call records, their lots and the lots in the fit', () => {
    const { counts } = admittedLots({
      ...lotTable([60, 60, 60, 60]),
      records: [callRecord(['L1', 'L2'], 'construction'), callRecord(['L2', 'L3'], 'complete')],
      call
    });
    // L2 is on a record not complete, so it is bought; L3 only on a complete one.
    expect(counts).toEqual({
      callRecords: 2,
      callLots: 3,
      inFit: 3,
      bought: 2,
      leftOut: { complete: 1, notHostable: 0, outsideSizes: 0 }
    });
  });
});

describe('largestHomes', () => {
  // Lot 0: options of 2, 4 and 8 stories with 30, 25 and 90 homes; lot 1: none.
  const t = {
    offset: Uint32Array.from([0, 3, 3]),
    stories: Uint8Array.from([2, 4, 8]),
    homes: Uint16Array.from([30, 25, 90])
  } as unknown as OptionTable;

  it("takes the most homes among the lot's options within its stories", () => {
    expect(largestHomes(t, 0, 4, null, 0)).toBe(30);
    expect(largestHomes(t, 0, 8, null, 0)).toBe(90);
    expect(largestHomes(t, 0, 1, null, 0)).toBe(0);
    expect(largestHomes(t, 1, 8, null, 0)).toBe(0);
  });

  it('applies the FZP cap and the existing homes, as the engine admits a lot', () => {
    expect(largestHomes(t, 0, 8, 40, 0)).toBe(40);
    // A cap at or under the existing homes allows no building.
    expect(largestHomes(t, 0, 8, 40, 40)).toBe(0);
  });

  it('the cap changes which lots a call admits', () => {
    // Three copies of lot 0, at 8 stories: uncapped, capped at 40, capped under its existing homes.
    const caps: [number | null, number][] = [
      [null, 0],
      [40, 0],
      [40, 45]
    ];
    const { lots: admitted } = admittedLots({
      ids: ['A', 'B', 'C'],
      index: () => undefined,
      hostable: () => true,
      free: [0, 1, 2],
      features: () => ({}) as Record<FeatureId, number>,
      largestHomes: (i) => largestHomes(t, 0, 8, caps[i][0], caps[i][1]),
      records: [],
      call: { minHomes: 20, maxHomes: 60, provenance }
    });
    expect(admitted.map((l) => [l.id, l.homes])).toEqual([['B', 40]]);
  });
});

describe('fitSiteDraw', () => {
  it('is null under 30 bought lots', () => {
    expect(SITE_DRAW_MIN_LOTS).toBe(30);
    expect(fitSiteDraw(drawLots(29, 200), START_TERMS, live)).toBeNull();
  });

  it("fits the start model's features with no constant at 30 bought lots", () => {
    const d = fitSiteDraw(drawLots(30, 200), START_TERMS, live)!;
    expect(d.terms.map((x) => x.feature)).toEqual(START_TERMS.map((x) => x.feature));
    expect(d.terms.every((x, k) => x.bins.join() === START_TERMS[k].bins.join())).toBe(true);
    expect(Object.keys(d).sort()).toEqual(['provenance', 'terms']);
    expect(d.terms.every((x) => Object.keys(x).sort().join() === 'bins,coef,feature')).toBe(true);
    expect(d.terms.every((x) => x.coef.length === x.bins.length)).toBe(true);
    expect(d.terms.flatMap((x) => x.coef).every(Number.isFinite)).toBe(true);
    expect(d.provenance.n).toBe(30);
    expect(d.provenance.tier).toBe(0);
    expect(d.provenance.method).toContain('200 lots in the fit');
    expect(d.provenance.method).toContain("today's features");
  });

  it("windows from the earliest call record's acquired day in the fit to the dataset date", () => {
    const d = fitSiteDraw(drawLots(30, 200), START_TERMS, { ...live, records: callRecs })!;
    expect(d.provenance.window).toEqual([isoOf(AS_OF - 900), isoOf(AS_OF)]);
    expect(d.provenance.method).toContain('window runs from the earliest acquired day');
    const none = fitSiteDraw(drawLots(30, 200), START_TERMS, live)!;
    expect(none.provenance.window).toEqual([isoOf(AS_OF), isoOf(AS_OF)]);
  });

  it('is tier 4 and Fixture on a fixture build', () => {
    const d = fitSiteDraw(drawLots(30, 200), START_TERMS, { ...live, fixture: true })!;
    expect(d.provenance.tier).toBe(4);
    expect(d.provenance.label.startsWith(FIXTURE_LABEL)).toBe(true);
  });
});

const EMPTY_RAW: AffordableRaw = {
  cityPipeline: [],
  cityPortfolio: [],
  stateWorkbook: '',
  mohcdReports: null,
  staffReports: null,
  links: null,
  projects: []
};

const EMPTY_REPORT: AffordableRecordsReport = {
  cityList: { rows: 0, projects: 0, homes: 0, withLot: 0, multiPhaseRows: 0, multiPhaseSites: 0 },
  byOrigin: { call: 0, site: 0, own: 0, notStated: 0 },
  byProcurement: {},
  noCityCapital: { records: 0, homes: 0, own: 0 },
  loansKept: 0,
  noLot: { records: 0, homes: 0 },
  notFound: { mohcdReports: [], staffReports: [] },
  lostBeforeAward: [],
  phaseRecords: 0,
  workbookBefore2018: 0,
  workbookNoConstruction: [],
  mohcdLeftOut: {
    rehabilitation: { entries: 0, projects: [] },
    infrastructure: { entries: 0, projects: [] },
    neitherList: { entries: 0, projects: [] }
  },
  joinedByName: [],
  staffReportsLeftOut: [],
  listDay: LIST_DAY,
  afterListDay: 0,
  noStartDay: { records: 0, homes: 0 },
  plannedApplications: [],
  joinedHomes: [],
  roundRowsUnjoined: [],
  rowsSetAside: { rows: [], buildings: 0, homes: 0 }
};

/** The fixture rounds file with its first City call's first site naming record 1. */
function wiringRounds(): RoundsFile {
  const file = parseRoundsFile(JSON.parse(readFileSync(ROUNDS_JSON.fixture, 'utf8')), 'fixture');
  const [first, ...calls] = file.cityCalls;
  const [site, ...sites] = first.sites;
  return {
    ...file,
    cityCalls: [{ ...first, sites: [{ ...site, record: 'AFF:F-1' }, ...sites] }, ...calls]
  };
}

/** The mini records with record 4's gap loan a final gap loan in the five years to AS_OF. */
function wiringRecords(): AffordableRecord[] {
  return miniAffordableRecords().map((r) =>
    r.id === 'AFF:F-4'
      ? { ...r, loans: [{ kind: 'finalGap' as const, day: AS_OF - 400, dollars: 9_000_000 }] }
      : r
  );
}

let withAffordable: CalInput;

beforeAll(() => {
  vi.mocked(buildAffordableRecords).mockImplementation(() => ({
    records: wiringRecords(),
    report: EMPTY_REPORT
  }));
  const ctcac = readFileSync(
    join(import.meta.dirname, '../fixtures/mini/enrichment/ctcac-sf-awards.csv'),
    'utf8'
  );
  withAffordable = {
    ...miniCalInput(readParcelsBin(FIXTURE_BIN)),
    affordableRaw: EMPTY_RAW,
    listDay: LIST_DAY,
    rounds: { file: wiringRounds(), ctcac, accepted: ACCEPTED.fixture }
  };
});

/** The wiring records with record 1 at 10 homes on lot 3512011, so a call admits mini lots. */
function admittingRecords(): AffordableRecord[] {
  return wiringRecords().map((r) =>
    r.id === 'AFF:F-1' ? { ...r, homes: 10, lots: ['3512011'] } : r
  );
}

describe('calibrate and the site draw', () => {
  it('calibrate sets the draw on the model, and the report says "an even draw", tier 4, with the count', async () => {
    const out = await calibrate(withAffordable, FIXTURE_CAL);
    expect(out.calibration.affordable!.siteDraw).toBeNull();
    // "(Fixture)" follows the tier on a fixture build, as every tier in section 23 does.
    expect(out.reportMd).toMatch(/site draw: an even draw, tier 4 \(Fixture\), \d+ bought lots/);
  });

  it("sets on the model what fitSiteDraw gives, from the start model's terms", async () => {
    const draw = vi.mocked(fitSiteDraw);
    draw.mockClear();
    draw.mockImplementationOnce((lots, terms) => ({
      terms: terms.map((t) => ({ ...t, coef: t.bins.map(() => 0.5) })),
      provenance: fixtureProvenance({ ...provenance, n: lots.filter((l) => l.bought).length })
    }));
    const out = await calibrate(withAffordable, FIXTURE_CAL);
    expect(draw).toHaveBeenCalledTimes(1);
    const [lots, terms, ctx] = draw.mock.calls[0];
    expect(terms).toBe(out.calibration.initiation.terms);
    expect(ctx).toEqual({ asOf: AS_OF, fixture: true, records: expect.any(Array) });
    // No mini lot's affordable building holds the call's 60 homes or more: none admitted.
    expect(lots).toEqual([]);
    const set = out.calibration.affordable!.siteDraw!;
    expect(set.terms.map((t) => t.feature)).toEqual(terms.map((t) => t.feature));
    expect(set.terms.every((t) => t.coef.every((c) => c === 0.5))).toBe(true);
    expect(out.reportMd).toMatch(
      /site draw: tier 4 \(Fixture\), \d+ bought lots in the fit; terms/
    );
  });

  it('admits the mini lots whose capped building holds the call, and marks the called lot bought', async () => {
    const draw = vi.mocked(fitSiteDraw);
    draw.mockClear();
    vi.mocked(buildAffordableRecords).mockImplementationOnce(() => ({
      records: admittingRecords(),
      report: EMPTY_REPORT
    }));
    const out = await calibrate(withAffordable, FIXTURE_CAL);
    const [lots] = draw.mock.calls[0];
    const call = out.calibration.affordable!.call;
    expect(call.minHomes).toBe(10);
    expect(lots.length).toBeGreaterThan(1);
    expect(lots.every((l) => l.homes >= call.minHomes && l.homes <= call.maxHomes)).toBe(true);
    expect(lots.filter((l) => l.bought).map((l) => l.id)).toEqual(['3512011']);
    expect(out.calibration.affordable!.siteDraw).toBeNull();
    const callRecs = admittingRecords().filter((r) => r.origin === 'call');
    const callLots = new Set(callRecs.flatMap((r) => r.lots)).size;
    expect(out.reportMd).toContain(
      'site draw: an even draw, tier 4 (Fixture), 1 bought lots in the fit, under 30\n' +
        `  - ${callRecs.length} call records on ${callLots} lots; ${lots.length} lots in the fit; ` +
        `bought lots left out: `
    );
  });
});
