// C1's site draw: the lots a City call admits, the logit of a bought lot over them on the start
// model's terms (its constant not kept), and the calibration's assembly setting it on the model.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { FeatureId, InitiationModel, Provenance } from '../../../src/lib/timelapse/types';
import { parseRoundsFile, type RoundsFile } from '../../enrichment/rounds-schema';
import { buildAffordableRecords } from '../../lib/affordable-records/build';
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
import { FIXTURE_LABEL } from '../../lib/fzp-cal/ctcac';
import { ACCEPTED, ROUNDS_JSON } from '../../lib/fzp-cal/rounds';
import { readParcelsBin } from '../../steps/scenario';
import { miniAffordableRecords } from '../fixtures/affordable-mini';
import { AS_OF, FIXTURE_BIN, miniCalInput } from './mini-cal-input';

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
const live = { asOf: AS_OF, fixture: false };

/** A lot table of one hostable lot per entry, L1, L2, …, each lot's largest in-limit option the given homes. */
function lotTable(homes: number[]) {
  return {
    ids: homes.map((_, i) => `L${i + 1}`),
    hostable: homes.map((_, i) => i),
    features: (i: number) =>
      ({ potentialRatio: i, lotAreaM2: 100 * i }) as Record<FeatureId, number>,
    largestHomes: (i: number) => homes[i]
  };
}

/** One record of origin call on the given lots, and one of origin site on L2. */
function callRecords(lots: string[]): AffordableRecord[] {
  const [a, b] = miniAffordableRecords();
  return [
    { ...a, origin: 'call', lots },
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
  it("admits a lot by its largest in-limit option, within the call's homes", () => {
    const lots = admittedLots({ ...lotTable([10, 60, 120, 300]), records: [], call });
    expect(lots.map((l) => l.homes)).toEqual([60, 120]);
    expect(lots.map((l) => l.id)).toEqual(['L2', 'L3']);
  });

  it('marks the lots of call records as bought', () => {
    const lots = admittedLots({ ...lotTable([60, 60]), records: callRecords(['L1']), call });
    expect(lots.filter((l) => l.bought).map((l) => l.id)).toEqual(['L1']);
  });

  it('reads only the hostable lots', () => {
    const t = { ...lotTable([60, 60, 60]), hostable: [0, 2] };
    expect(admittedLots({ ...t, records: [], call }).map((l) => l.id)).toEqual(['L1', 'L3']);
  });
});

describe('largestHomes', () => {
  it("takes the most homes among the lot's options within its stories", () => {
    // Lot 0: options of 2, 4 and 8 stories with 30, 25 and 90 homes; lot 1: none.
    const t = {
      offset: Uint32Array.from([0, 3, 3]),
      stories: Uint8Array.from([2, 4, 8]),
      homes: Uint16Array.from([30, 25, 90])
    } as unknown as OptionTable;
    expect(largestHomes(t, 0, 4)).toBe(30);
    expect(largestHomes(t, 0, 8)).toBe(90);
    expect(largestHomes(t, 0, 1)).toBe(0);
    expect(largestHomes(t, 1, 8)).toBe(0);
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
    expect(d.provenance.method).toContain('200 admitted');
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
  workbookNoConstruction: []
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
    rounds: { file: wiringRounds(), ctcac, accepted: ACCEPTED.fixture }
  };
});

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
    expect(ctx).toEqual({ asOf: AS_OF, fixture: true });
    // The mini table's largest in-limit option holds 52 homes, under the call's 60: none admitted.
    expect(lots).toEqual([]);
    const set = out.calibration.affordable!.siteDraw!;
    expect(set.terms.map((t) => t.feature)).toEqual(terms.map((t) => t.feature));
    expect(set.terms.every((t) => t.coef.every((c) => c === 0.5))).toBe(true);
    expect(out.reportMd).toMatch(/site draw: tier 4 \(Fixture\), \d+ bought lots of \d+ admitted/);
  });
});
