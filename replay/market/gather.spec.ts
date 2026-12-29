import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterAll, describe, expect, it } from 'vitest';
import { readData, writeData } from '../lib/files';
import {
  blsPoints,
  cityHomes,
  costMonths,
  countyHomes,
  countyPrices,
  fillAskingRent,
  medianIncome,
  metroPrices,
  monthlyRates,
  qcewJobs,
  rentPoints,
  requireWhole,
  salePoints,
  type AskingRent,
  type Gathered
} from './gather';
import { costPoints, readCityPermits, readSeries } from './series';

const repoRoot = resolve(import.meta.dirname, '../..');

const PLACE = `Survey,State,6-Digit,County,MSA/,PMSA,Region,Division,Number of,,Place,,1-unit,,
Date,Code,ID,Code,CMSA,Code,Code,Code,Months Rep,,Name,Bldgs,Units,Value,Bldgs,Units,Value
 
8099,06,145500,075,,,,,12,12,SAN FRANCISCO #. . . . . . . . . .,190,190,20393203,92,184,15966730,26,84,5650303,20,674,36293632,190,190,20393203,92,184,15966730,26,84,5650303,20,674,36293632
8099,06,168000,081,,,,,12,12,SOUTH SAN FRANCISCO. . . . . . . .,189,189,13830569,1,2,65837,0,0,0,2,24,690968,189,189,13830569,1,2,65837,0,0,0,2,24,690968
`;
const PLACE_2000 = `Survey,State
2000,06,389000,075,2485,7362,7360,1,94103      ,4,9,12,,San Francisco,81,81,23139278,53,106,20235980,26,81,15630370,107,2498,354408651,81,81,23139278,53,106,20235980,26,81,15630370,107,2498,354408651
2000,06,448000,081,2765,7362,7360, ,94080      ,4,9,0,,South San Francisco,155,155,34806561,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0
`;
const COUNTY = `Survey,FIPS,FIPS,Region,Division,County,,1-unit,,,2-units
Date,State,County,Code,Code,Name,Bldgs,Units,Value
 
2025,06,001,4,9,Alameda County                ,1117,1117,440066266,20,40,7397199,5,17,3716390,52,1604,377415761,1041,1041,405121081,14,28,3952623,5,17,3716390,36,1448,350439953
`;
const SAIPE_1989 =
  '06  75    93714    75944   111485 13.0 10.5 15.4    26035    20593    31478 22.3 17.6 26.9' +
  '    15980    12215    19746 20.2 15.4 24.9  30166  28223  32097      San Francisco County  CA';
const SAIPE_2024 =
  '06  75    91949    85141    98757 11.3 10.5 12.1    10717     7727    13707  9.8  7.1 12.5' +
  '     7720     5404    10036 10.1  7.1 13.1 137184 132228 142140      San Francisco County  CA';

describe('the permit files', () => {
  it('reads San Francisco and no South San Francisco from a place file', () => {
    expect(cityHomes(PLACE)).toBe(1132);
    expect(cityHomes(PLACE_2000)).toBe(81 + 106 + 81 + 2498);
    // The 1984 file writes the state without its zero.
    expect(cityHomes(PLACE.replaceAll(',06,', ',6,'))).toBe(1132);
  });

  it('refuses a place file with no San Francisco', () => {
    expect(() => cityHomes('Survey\n')).toThrow('San Francisco');
  });

  it('reads homes, not buildings, and no reported-only group from a county file', () => {
    expect(countyHomes(COUNTY, '06001')).toBe(1117 + 40 + 17 + 1604);
    expect(countyHomes(COUNTY, '06075')).toBeNull();
  });
});

describe('the other files', () => {
  const priceRows = (hpi: string | null) => [
    ['HPI for Counties'],
    ['State', 'County', 'FIPS code', 'Year', 'Annual Change (%)', 'HPI'],
    ['CA', 'San Francisco', '06075', '1980', null, '244.64'],
    ['CA', 'San Francisco', '06075', '1981', '4.7', hpi],
    ['CA', 'Alameda', '06001', '1980', null, '243.05']
  ];

  it("reads a county's home prices, without the years with no value", () => {
    expect(countyPrices(priceRows('256.17'), '06075')).toEqual([
      { period: '1980', value: 244.64 },
      { period: '1981', value: 256.17 }
    ]);
    expect(countyPrices(priceRows('.'), '06075')).toEqual([{ period: '1980', value: 244.64 }]);
  });

  it('refuses a price file without its column, and an empty or unreadable price', () => {
    const renamed = priceRows('1').map((row) => row.map((c) => (c === 'HPI' ? 'Index' : c)));
    expect(() => countyPrices(renamed, '06075')).toThrow('no column HPI');
    for (const bad of [null, '', 'n/a']) {
      expect(() => countyPrices(priceRows(bad), '06075')).toThrow('06075 1981');
    }
  });

  it('refuses an empty or unreadable field', () => {
    expect(() => cityHomes(PLACE.replace(',190,190,', ',190,,'))).toThrow('not a number');
    expect(() => countyHomes(COUNTY.replace(',1117,1117,', ',1117,,'), '06001')).toThrow(
      'not a number'
    );
    expect(() => countyHomes(COUNTY.slice(0, COUNTY.indexOf(',5,17,')), '06001')).toThrow(
      'not a number'
    );
    const bls = (value: string) =>
      JSON.stringify({
        Results: { series: [{ data: [{ year: '2024', period: 'M13', value }] }] }
      });
    expect(() => blsPoints([bls('')])).toThrow('not a number');
    expect(() => blsPoints([bls('n/a')])).toThrow('not a number');
    expect(() => metroPrices('"SF",41884,1975,3, ,-\n', '41884')).toThrow('not a number');
    expect(() => monthlyRates('1953-04,\n')).toThrow('not a number');
  });

  it('reads the cost index by the heading of its column, and refuses a blank one', () => {
    const rows = [
      ['Month', null, 'Fisher\r\n (Deflator)', 'Laspeyres\r\n (Fixed)'],
      ['23377', null, '11.8', '12.2']
    ];
    expect(costMonths(rows)).toEqual([{ period: '1964-01', value: 12.2 }]);
    expect(() => costMonths([rows[0], ['23377', null, '11.8', null]])).toThrow('not a number');
    expect(() => costMonths([['23377', null, '12.2']])).toThrow('no column Laspeyres');
  });

  it('reads a county median income from both file forms', () => {
    const other = '06   1    99999 0 0\n';
    expect(medianIncome(other + SAIPE_1989)).toBe(30166);
    expect(medianIncome(other + SAIPE_2024)).toBe(137184);
  });

  it('reads a flagged row of the cost index', () => {
    const rows = [
      ['Month', null, 'Laspeyres', 'Fisher'],
      ['23377', null, '12.2', '11.8'],
      ['46266', 'r', '201.9', '198.9'],
      ['Footnotes:']
    ];
    expect(costMonths(rows)).toEqual([
      { period: '1964-01', value: 12.2 },
      { period: '2026-09', value: 201.9 }
    ]);
  });

  it("takes a year's value from M13, else the mean of its months, and skips no value", () => {
    const json = JSON.stringify({
      status: 'REQUEST_SUCCEEDED',
      Results: {
        series: [
          {
            data: [
              { year: '2024', period: 'M13', value: '30' },
              { year: '2024', period: 'M02', value: '29' },
              { year: '2025', period: 'M02', value: '10' },
              { year: '2025', period: 'M04', value: '20' },
              { year: '2025', period: 'M10', value: '-' }
            ]
          }
        ]
      }
    });
    expect(blsPoints([json])).toEqual([
      { period: '2024', value: 30 },
      { period: '2024-02', value: 29 },
      { period: '2025', value: 15, note: 'mean of the published months' },
      { period: '2025-02', value: 10 },
      { period: '2025-04', value: 20 }
    ]);
  });

  it('reads an area from the metro prices, without the empty quarters', () => {
    const csv =
      '"Abilene, TX",10180,1975,1,9.0,-\n' +
      '"San Francisco, CA (MSAD)",41884,1975,2,-,-\n' +
      '"San Francisco, CA (MSAD)",41884,1975,3,18.15,( 0.16)\n';
    expect(metroPrices(csv, '41884')).toEqual([{ period: '1975-Q3', value: 18.15 }]);
  });

  it("reads the months of the Federal Reserve's file, not its heading rows", () => {
    const csv = '"Unit:","Percent"\n"Time Period","X"\n1953-04,2.83\n1953-05,ND\n';
    expect(monthlyRates(csv)).toEqual([{ period: '1953-04', value: 2.83 }]);
  });

  it("reads a county's jobs: all ownerships, all industries", () => {
    const head = '"area_fips","own_code","industry_code","size_code","annual_avg_emplvl"\n';
    const csv = head + '"06075","1","10","0",13932\n"06075","0","10","0",674646\n';
    const zip = Buffer.from(
      zipSync({
        'a/2015.annual 06075 San Francisco County, California.csv': strToU8(csv),
        'a/2015.annual 06001 Alameda County, California.csv': strToU8(head)
      })
    );
    expect(qcewJobs(zip, ['06075'])).toEqual({ '06075': 674646 });
    expect(() => qcewJobs(zip, ['06001'])).toThrow('06001');
  });
});

describe('the sales of homes', () => {
  const year = { sales: 4, valued: 3, middleValue: 700_000 };

  it('gives a number and a middle value a year, and says the last may still grow', () => {
    const note = 'the last roll: a later one may add sales';
    expect(
      salePoints([
        { year: 2023, ...year },
        { year: 2024, ...year, sales: 5 }
      ])
    ).toEqual({
      sales: [
        { period: '2023', value: 4 },
        { period: '2024', value: 5, note }
      ],
      middle: [
        { period: '2023', value: 700_000 },
        { period: '2024', value: 700_000, note }
      ]
    });
  });

  it('gives no middle value for a year with none', () => {
    const { sales, middle } = salePoints([
      { year: 2023, sales: 2, valued: 0, middleValue: null },
      { year: 2024, ...year }
    ]);
    expect(sales.map((p) => p.period)).toEqual(['2023', '2024']);
    expect(middle.map((p) => p.period)).toEqual(['2024']);
  });
});

describe('the asking rent', () => {
  const hand = (year: number, dollars: number, series = 'a'): AskingRent => ({
    year,
    dollars,
    reading: 'year',
    source: 'replay-housing-report-2001',
    table: 'Table 23',
    series
  });

  it("fills a year no report gives with the shape of the tenants' rent index", () => {
    // Rent 1000 in 2000 and 1300 in 2002, index 100, 110, 120: the index alone gives 1100 and 1200,
    // and half of the gap ratio 1300 / 1200 goes to the middle year.
    const index = new Map([
      [2000, 100],
      [2001, 110],
      [2002, 120]
    ]);
    const [, filled] = fillAskingRent([hand(2000, 1000), hand(2002, 1300)], index);
    expect(filled).toMatchObject({ period: '2001', mark: 'filled' });
    expect(filled.value).toBeCloseTo(1100 * Math.sqrt(1300 / 1200), 6);
  });

  it('gives a January reading its month', () => {
    const [point] = rentPoints({ ...hand(1990, 975), reading: 'january' });
    expect(point).toMatchObject({ period: '1990-01', value: 975, mark: 'recorded' });
  });

  it("marks each change of the rent's source", () => {
    const rows = JSON.parse(
      readFileSync(join(repoRoot, 'replay/hand/asking-rent.json'), 'utf8')
    ) as AskingRent[];
    const changes = readSeries(repoRoot)
      .filter((p) => p.series === 'asking-rent' && p.note?.startsWith('source changes'))
      .map((p) => Number(p.period.slice(0, 4)));
    const handChanges = rows
      .filter((row, i) => i > 0 && row.series !== rows[i - 1].series)
      .map((row) => row.year);
    expect(changes).toEqual(handChanges);
    for (const year of [1994, 1995, 2005, 2021]) expect(changes).toContain(year);
  });

  it("notes the industrial jobs of 1991 that are the file's fault", () => {
    const noted = readSeries(repoRoot).filter(
      (p) => p.series === 'city-jobs:industrial' && p.note !== undefined
    );
    expect(noted.map((p) => [p.period, p.note])).toEqual([
      ['1991', 'the file counts airline jobs in the city for this year']
    ]);
  });

  it('has a rent in every year from 1980 to 2025', () => {
    const years = readSeries(repoRoot)
      .filter((p) => p.series === 'asking-rent')
      .map((p) => Number(p.period.slice(0, 4)));
    expect(years).toEqual(Array.from({ length: 46 }, (_, i) => 1980 + i));
  });
});

describe('the construction cost', () => {
  const temp = mkdtempSync(join(tmpdir(), 'replay-cost-'));
  afterAll(() => rmSync(temp, { recursive: true, force: true }));

  it('joins the cost index to the national one at 2005 and at 2023', () => {
    // cost(2004) = cost(2005) x real national(2004) / real national(2005), mark 'extended'
    const national = [
      { year: 2004, real: 0.8 },
      { year: 2005, real: 1 },
      { year: 2022, real: 3 },
      { year: 2023, real: 2 },
      { year: 2024, real: 2.5 }
    ];
    const points = costPoints({ '2005': 90, '2023': 110 }, national);
    expect(points.map((p) => [p.period, p.mark])).toEqual([
      ['2004', 'extended'],
      ['2005', 'recorded'],
      ['2023', 'recorded'],
      ['2024', 'extended']
    ]);
    expect(points[0].value).toBeCloseTo(90 * 0.8, 9);
    expect(points[3].value).toBeCloseTo((110 * 2.5) / 2, 9);
  });

  it("holds the repository's cost index as it is today", () => {
    mkdirSync(join(temp, 'pipeline/enrichment'), { recursive: true });
    const market = (values: Record<string, number>) =>
      writeFileSync(
        join(temp, 'pipeline/enrichment/market.json'),
        JSON.stringify({ costIndex: { values } })
      );
    writeData(
      join(temp, 'replay/data/market'),
      { series: [], 'national-cost': [{ year: 2005, real: 1 }], 'city-permits': [] },
      {}
    );
    for (const value of [90, 95]) {
      market({ '2005': value, '2023': 100 });
      expect(readSeries(temp)).toMatchObject([
        { series: 'construction-cost', period: '2005', value },
        { series: 'construction-cost', period: '2023', value: 100 }
      ]);
    }
    const { costIndex } = JSON.parse(
      readFileSync(join(repoRoot, 'pipeline/enrichment/market.json'), 'utf8')
    ) as { costIndex: { values: Record<string, number> } };
    const recorded = readSeries(repoRoot).filter(
      (p) => p.series === 'construction-cost' && p.mark === 'recorded'
    );
    expect(Object.fromEntries(recorded.map((p) => [p.period, p.value]))).toEqual(costIndex.values);
  });

  it('commits none of the index', () => {
    const folder = join(repoRoot, 'replay/data/market');
    const rows = readData<{ series: string }>(folder, 'series');
    expect(rows.filter((row) => row.series === 'construction-cost')).toEqual([]);
    // The manifest holds the index by its hash only.
    const manifest = readFileSync(join(folder, 'manifest.json'), 'utf8');
    const leaves: unknown[] = [];
    JSON.parse(manifest, (_, value) => (leaves.push(value), value));
    const { costIndex } = JSON.parse(
      readFileSync(join(repoRoot, 'pipeline/enrichment/market.json'), 'utf8')
    ) as { costIndex: { values: Record<string, number> } };
    const values = Object.values(costIndex.values);
    expect(values.length).toBeGreaterThan(10);
    for (const value of values) {
      expect(leaves).not.toContain(value);
      expect(leaves).not.toContain(String(value));
      if (!Number.isInteger(value)) expect(manifest).not.toContain(String(value));
    }
  });
});

describe('the committed market', () => {
  const committed = (): Gathered => {
    const folder = join(repoRoot, 'replay/data/market');
    return {
      series: readData<Gathered['series'][number]>(folder, 'series'),
      cityPermits: readCityPermits(repoRoot),
      nationalCost: readData<Gathered['nationalCost'][number]>(folder, 'national-cost')
    };
  };

  it('holds every expected series up to the last year', () => {
    expect(() => requireWhole(committed())).not.toThrow();
  });

  it('holds a period of a series once', () => {
    const held = committed().series.map((p) => `${p.series} ${p.period}`);
    expect(new Set(held).size).toBe(held.length);
  });

  it('refuses a series that is empty or stops before the last year, by name', () => {
    const whole = committed();
    const without = (series: string, period = '') => ({
      ...whole,
      series: whole.series.filter((p) => p.series !== series || !p.period.startsWith(period))
    });
    for (const id of ['prices', 'asking-rent', 'county-jobs:06097', 'home-price-county']) {
      expect(() => requireWhole(without(id))).toThrow(`${id}: no value`);
      expect(() => requireWhole(without(id, '2025'))).toThrow(`${id}: stops before 2025`);
    }
    expect(() => requireWhole({ ...whole, cityPermits: [] })).toThrow('city permits: no value');
    expect(() =>
      requireWhole({ ...whole, nationalCost: whole.nationalCost.filter((p) => p.year < 2025) })
    ).toThrow('national cost: stops before 2025');
  });

  it('asks each new series for its own last year', () => {
    const whole = committed();
    const stopping = (series: string, last: number) => ({
      ...whole,
      series: whole.series.filter((p) => p.series !== series || Number(p.period) <= last)
    });
    expect(() => requireWhole(stopping('office-rent', 2024))).toThrow(
      'office-rent: stops before 2025'
    );
    expect(() => requireWhole(stopping('city-jobs:hotel', 0))).toThrow('city-jobs:hotel: no value');
    expect(() => requireWhole(stopping('hotel-rate', 2017))).toThrow(
      'hotel-rate: stops before 2018'
    );
    expect(() => requireWhole(stopping('home-sale-value', 2023))).toThrow(
      'home-sale-value: stops before 2024'
    );
    expect(() => requireWhole(stopping('hotel-rate', 2018))).not.toThrow();
    expect(() => requireWhole(stopping('home-sales', 2024))).not.toThrow();
  });

  it("keeps the city's own permits out of the series", () => {
    const series = readSeries(repoRoot).map((p) => p.series);
    expect(series.filter((id) => id.startsWith('homes-permitted:')).length).toBeGreaterThan(0);
    expect(series.filter((id) => id.endsWith(':06075'))).toEqual([]);
    expect(readCityPermits(repoRoot)[0]).toEqual({ year: 1980, homes: 1132 });
  });
});
