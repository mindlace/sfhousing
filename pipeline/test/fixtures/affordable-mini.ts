import type { RoundsFile } from '../../enrichment/rounds-schema';
import type { AffordableRecord } from '../../lib/affordable-records/types';

const src = { label: 'Fixture', url: 'https://example.org/rounds' };
const retrieved = { ...src, retrieved: '2026-01-01' };

function holder(
  id: string,
  label: string,
  roundDays: [number, number, number][],
  startWithin: { days: number; extension: number } | null
): RoundsFile['programmes'][number] {
  return {
    id,
    label,
    pool: id,
    rounds: roundDays.map(([year, n, awarded]) => ({
      id: `${id}-${year}-r${n}`,
      applicationsDue: awarded - 50,
      awarded,
      statewide: { applications: 10, awards: 5 },
      sanFrancisco: [{ application: `CA-${year}-${n}`, name: 'Fixture', homes: 60, awarded: true }],
      source: retrieved
    })),
    caps: [{ from: 18000, dollars: 20000000, source: src }],
    startWithin: startWithin ? { ...startWithin, source: src } : null,
    rulesFrom: `${id}-${roundDays[0][0]}-r${roundDays[0][1]}`,
    rides: null
  };
}

function rider(
  id: string,
  label: string,
  on: string,
  how: 'with' | 'behind',
  rulesFrom: string
): RoundsFile['programmes'][number] {
  return {
    id,
    label,
    pool: id,
    rounds: [],
    caps: [],
    startWithin: null,
    rulesFrom,
    rides: { on, how }
  };
}

/** Five programmes (two riders) and one City call, tier 4 and labelled Fixture. */
export function miniRoundsFile(): RoundsFile {
  return {
    schema: 1,
    programmes: [
      holder(
        'federal-tax-credits',
        'Federal tax credits',
        [
          [2022, 2, 19050],
          [2023, 1, 19450]
        ],
        { days: 222, extension: 90 }
      ),
      holder('state-ahsc', 'State AHSC', [[2023, 1, 19450]], null),
      holder('state-prop-1-2026', 'State Prop 1', [[2026, 1, 20500]], null),
      rider(
        'state-tax-credits',
        'State tax credits',
        'federal-tax-credits',
        'with',
        'federal-tax-credits-2022-r2'
      ),
      rider(
        'state-mhp-general-fund-2026',
        'State MHP general fund',
        'state-prop-1-2026',
        'behind',
        'state-prop-1-2026-2026-r1'
      )
    ],
    cityCalls: [
      {
        id: 'city-call-2023',
        issued: 19400,
        dollars: 50000000,
        perHomeCap: 300000,
        minHomes: 20,
        maxHomes: 120,
        sites: [{ name: 'Fixture site', record: 'AFF:F-1', acquisitionDollars: 4000000 }],
        source: retrieved
      }
    ],
    settings: [
      { id: 'today-holds', label: 'Today holds', line: 'Fixture line.', source: src },
      { id: 'crunch-2021', label: 'Crunch of 2021', line: 'Fixture line.', source: src }
    ]
  };
}

function record(
  n: number,
  patch: Partial<AffordableRecord> & Pick<AffordableRecord, 'status'>
): AffordableRecord {
  return {
    id: `AFF:F-${n}`,
    name: `Fixture project ${n}`,
    lots: [`F${n}/001`],
    homes: 60,
    newConstruction: true,
    site: null,
    procurement: null,
    origin: null,
    cityCapital: true,
    sponsor: 'Fixture Sponsor',
    days: {
      acquired: null,
      entitled: null,
      permitIssued: null,
      constructionStart: null,
      placedInService: null
    },
    loans: [],
    applications: [],
    inFlightId: null,
    sources: [{ dataset: 'fixture', id: `F-${n}` }],
    quality: [],
    ...patch
  };
}

const award = (round: string, day: number) => ({
  programme: 'federal-tax-credits',
  round,
  outcome: 'awarded' as const,
  dollars: 15000000,
  day
});

/** Six records: each origin, one in construction, one complete with every day set, one no lot. */
export function miniAffordableRecords(): AffordableRecord[] {
  return [
    record(1, {
      status: 'preConstruction',
      origin: 'call',
      procurement: 'NOFA',
      days: {
        acquired: 19450,
        entitled: 19600,
        permitIssued: null,
        constructionStart: null,
        placedInService: null
      },
      loans: [{ kind: 'predevelopment', day: 19500, dollars: 2000000 }],
      applications: [
        {
          programme: 'federal-tax-credits',
          round: 'federal-tax-credits-2022-r2',
          outcome: 'notAwarded',
          dollars: null,
          day: 19050
        }
      ]
    }),
    record(2, {
      status: 'preConstruction',
      origin: 'site',
      site: 'Fixture site',
      procurement: 'Development agreement',
      days: {
        acquired: 18700,
        entitled: null,
        permitIssued: null,
        constructionStart: null,
        placedInService: null
      },
      loans: [{ kind: 'acquisition', day: 18700, dollars: 4000000 }]
    }),
    record(3, {
      status: 'construction',
      origin: 'own',
      cityCapital: false,
      days: {
        acquired: 18000,
        entitled: 18400,
        permitIssued: 18900,
        constructionStart: 19100,
        placedInService: null
      },
      applications: [award('federal-tax-credits-2022-r2', 19050)]
    }),
    record(4, {
      status: 'complete',
      origin: 'call',
      days: {
        acquired: 17000,
        entitled: 17400,
        permitIssued: 19200,
        constructionStart: 19500,
        placedInService: 20300
      },
      loans: [{ kind: 'finalGap', day: 17900, dollars: 9000000 }],
      applications: [award('federal-tax-credits-2023-r1', 19450)]
    }),
    record(5, { status: 'preConstruction', lots: [], origin: null, cityCapital: null }),
    record(6, {
      status: 'preConstruction',
      origin: 'call',
      applications: [
        {
          programme: 'state-ahsc',
          round: 'state-ahsc-2023-r1',
          outcome: 'unknown',
          dollars: null,
          day: null
        }
      ]
    })
  ];
}
