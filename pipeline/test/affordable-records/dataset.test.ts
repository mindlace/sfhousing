import { describe, expect, it } from 'vitest';
import {
  affordableInFlight,
  affordableProject,
  loadsIntoDataset
} from '../../lib/affordable-records/dataset';
import type { AffordableRecord } from '../../lib/affordable-records/types';
import { miniAffordableRecords } from '../fixtures/affordable-mini';

const ASOF = 20742;

function rec(n: number, patch: Partial<AffordableRecord> = {}): AffordableRecord {
  const r = miniAffordableRecords().find((x) => x.id === `AFF:F-${n}`);
  if (r === undefined) throw new Error(`no record ${n}`);
  return { ...r, ...patch };
}

/** A City-backed call record before construction with the given loans. */
function withLoans(loans: AffordableRecord['loans']): AffordableRecord {
  return rec(6, { loans, applications: [] });
}

describe('loadsIntoDataset', () => {
  it('loads new construction not yet complete, construction among it', () => {
    expect(miniAffordableRecords().map(loadsIntoDataset)).toEqual([
      true,
      true,
      true,
      false,
      true,
      true
    ]);
  });

  it('loads no rehabilitation record', () => {
    expect(loadsIntoDataset(rec(1, { newConstruction: false }))).toBe(false);
  });
});

describe('affordableInFlight', () => {
  it('is City-backed exactly when the origin is not own', () => {
    expect(affordableInFlight(rec(1), ASOF, null).cityBacked).toBe(true);
    expect(affordableInFlight(rec(2), ASOF, null).cityBacked).toBe(true);
    expect(affordableInFlight(rec(3), ASOF, null)).toMatchObject({
      origin: 'own',
      cityBacked: false,
      cityCommitted: 0,
      cityPaid: 0
    });
  });

  it('loads a null origin with cityCapital false as City-backed, its money from its loans', () => {
    const r = rec(6, {
      origin: null,
      cityCapital: false,
      loans: [
        { kind: 'predevelopment', day: 19000, dollars: 1500000 },
        { kind: 'finalGap', day: 19500, dollars: 8000000 }
      ]
    });
    expect(affordableInFlight(r, ASOF, 500000)).toMatchObject({
      origin: 'call',
      cityBacked: true,
      cityCommitted: 7500000,
      cityPaid: 1500000
    });
    expect(affordableInFlight({ ...r, site: 'A site' }, ASOF, null)).toMatchObject({
      origin: 'site',
      cityBacked: true,
      site: 'A site'
    });
    expect(affordableInFlight({ ...r, loans: [] }, ASOF, null)).toMatchObject({
      cityCommitted: 0,
      cityPaid: 0
    });
  });

  it('fails on an own record with a City loan, naming the record', () => {
    const r = rec(3, { loans: [{ kind: 'acquisition', day: 18000, dollars: 1000000 }] });
    expect(() => affordableInFlight(r, ASOF, null)).toThrow(/AFF:F-3/);
  });

  it('commits the final gap where there is one, not the preliminary too', () => {
    const r = withLoans([
      { kind: 'preliminaryGap', day: 19000, dollars: 5000000 },
      { kind: 'finalGap', day: 20000, dollars: 9000000 }
    ]);
    expect(affordableInFlight(r, ASOF, 2000000).cityCommitted).toBe(7000000);
  });

  it('adds an additional gap loan to the commitment', () => {
    const r = withLoans([
      { kind: 'finalGap', day: 20000, dollars: 9000000 },
      { kind: 'additionalGap', day: 20100, dollars: 1000000 }
    ]);
    expect(affordableInFlight(r, ASOF, 2000000).cityCommitted).toBe(8000000);
  });

  it('commits a preliminary gap alone where there is no final', () => {
    const r = withLoans([{ kind: 'preliminaryGap', day: 19000, dollars: 5000000 }]);
    expect(affordableInFlight(r, ASOF, null).cityCommitted).toBe(5000000);
  });

  it('commits nothing for a record in construction', () => {
    const r = rec(6, {
      status: 'construction',
      days: { ...rec(6).days, constructionStart: 20000 },
      loans: [{ kind: 'finalGap', day: 19000, dollars: 9000000 }]
    });
    expect(affordableInFlight(r, ASOF, null).cityCommitted).toBe(0);
  });

  it('commits nothing below zero when more is spent than committed', () => {
    const r = withLoans([{ kind: 'finalGap', day: 19000, dollars: 1000000 }]);
    expect(affordableInFlight(r, ASOF, 3000000).cityCommitted).toBe(0);
  });

  it('pays only loans approved on or before the dataset date', () => {
    const r = withLoans([
      { kind: 'acquisition', day: ASOF, dollars: 3000000 },
      { kind: 'predevelopment', day: ASOF + 1, dollars: 2000000 },
      { kind: 'finalGap', day: 19000, dollars: 9000000 }
    ]);
    expect(affordableInFlight(r, ASOF, null).cityPaid).toBe(3000000);
  });

  it('throws on a money figure that is not whole, naming the record', () => {
    const loan = withLoans([{ kind: 'predevelopment', day: 19000, dollars: 1000000.5 }]);
    expect(() => affordableInFlight(loan, ASOF, null)).toThrow(/AFF:F-6/);
    const gap = withLoans([{ kind: 'finalGap', day: 19000, dollars: 9000000 }]);
    expect(() => affordableInFlight(gap, ASOF, 100.25)).toThrow(/AFF:F-6/);
  });

  it('awards the R2 pools of awarded applications, the bond award day and the lost rounds', () => {
    const r = rec(6, {
      applications: [
        {
          programme: 'federal-tax-credits',
          round: 'federal-tax-credits-2022-r1',
          outcome: 'notAwarded',
          dollars: null,
          day: 19000
        },
        {
          programme: 'federal-tax-credits',
          round: 'federal-tax-credits-2022-r2',
          outcome: 'awarded',
          dollars: 1,
          day: 19050
        },
        {
          programme: 'state-tax-credits',
          round: 'federal-tax-credits-2022-r2',
          outcome: 'awarded',
          dollars: 1,
          day: 19050
        },
        {
          programme: 'other:9% tax credits',
          round: '',
          outcome: 'awarded',
          dollars: 1,
          day: 18000
        },
        {
          programme: 'federal-tax-credits',
          round: 'federal-tax-credits-2023-r1',
          outcome: 'unknown',
          dollars: null,
          day: null
        }
      ]
    });
    expect(affordableInFlight(r, ASOF, null)).toMatchObject({
      awarded: ['federal-tax-credits', 'state-tax-credits'],
      bondAward: 19050,
      lost: 1
    });
  });
});

describe('affordableProject', () => {
  const o = { asOf: ASOF, parcelIds: ['P1'], existingUnits: 0 };

  it('stages at the latest recorded day, entered on that day only', () => {
    expect(affordableProject(rec(3), o)).toMatchObject({
      id: 'AFF:F-3',
      label: 'Fixture project 3',
      parcelIds: ['P1'],
      pathway: 'streamlined',
      stage: 'construction',
      history: { construction: 19100 },
      units: 60,
      existingUnits: 0,
      stories: null,
      storiesTier: null,
      multiPhase: false,
      phases: null,
      sources: [{ dataset: 'fixture', id: 'F-3' }],
      quality: []
    });
    expect(Object.keys(affordableProject(rec(3), o).history)).toEqual(['construction']);
    const permitted = rec(1, { days: { ...rec(1).days, permitIssued: 19700 } });
    expect(affordableProject(permitted, o)).toMatchObject({
      stage: 'permitIssued',
      history: { permitIssued: 19700 }
    });
  });

  it('enters preApplication on the acquisition day, else the dataset date', () => {
    expect(affordableProject(rec(2), o).history).toEqual({ preApplication: 18700 });
    expect(affordableProject(rec(6), o).history).toEqual({ preApplication: ASOF });
  });

  it('carries the record as its affordable', () => {
    expect(affordableProject(rec(1), o).affordable).toEqual(affordableInFlight(rec(1), ASOF, null));
  });
});
