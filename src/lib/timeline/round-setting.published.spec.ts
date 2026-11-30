// The published-document test set (money-frame spec, sec-tests): every document published before
// the round frame still parses, loads and builds its money frames on a dataset with rounds.
import { describe, expect, it } from 'vitest';
import { FIXTURE_AS_OF, maxFunding } from '$lib/sim/levers/fixtures/finance';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniFunding, miniMarket } from '$lib/sim/world/fixtures/mini-market';
import { miniFinance, miniRoundsModel } from '$lib/sim/world/fixtures/money-mini';
import { monthFirstDay } from '$lib/sim/world/months';
import { inForceAt, moneyLeversOf } from '$lib/sim/world/policy/combine';
import { createMoneyTrack } from '$lib/sim/world/policy/money';
import { DEFAULT_POLICY, serializeSimDoc } from '$lib/sim-page/sim-doc';
import paintedJson from '$lib/sim-page/fixtures/schema2/painted.json';
import profileJson from '$lib/sim-page/fixtures/schema2/profile.json';
import defaultRecordJson from '$lib/sim-page/fixtures/schema2/default-record.json';
import { painted4Text, simDoc } from '$lib/server/test/sim-docs';
import { parseCalibration } from '$lib/timelapse/model';
import type { Calibration, Pool, Programme } from '$lib/timelapse/types';
import type { SimPolicy4 } from './policy4';
import { reconcileRoundSetting } from './round-setting';
import { openShared } from './session4';
import { openSimDoc4, serializeSimDoc4, type OpenDataset } from './sim-doc4';

const mini = miniFinance(FIXTURE_AS_OF);
const miniCal = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const calibration: Calibration = {
  ...miniCal,
  market: miniMarket(),
  baselineFunding: { ...miniFunding(), pools: mini.pools, programmes: mini.programmes },
  rounds: miniRoundsModel()
};
const dsRounds: OpenDataset = { asOf: FIXTURE_AS_OF, calibration };

const M1 = monthFirstDay(FIXTURE_AS_OF, 1);
const addedState: Pool = {
  id: 'u-state-1',
  kind: 'state',
  label: 'Added State money',
  inflows: [{ kind: 'yearly', from: M1, to: null, dollarsPerYear: 10_000_000 }],
  debt: null,
  leverage: 1
};
const affordable: Programme = {
  ...mini.programmes[1],
  id: 'u-aff',
  label: 'Affordable grant',
  pool: addedState.id,
  from: M1
};
const marketGrant: Programme = {
  ...affordable,
  id: 'u-mkt',
  label: 'Market grant',
  reach: 'market',
  tiers: null
};
/** A `state` scale entry and a fund policy adding a State pool with an affordable and a market programme. */
const moneyPolicy: SimPolicy4 = {
  schema: 4,
  kinds: {
    zoning: [],
    permitting: [],
    money: [
      {
        id: 'baseline',
        label: 'State scale',
        preset: null,
        on: true,
        where: { tag: 'baseline' },
        spans: [
          {
            from: M1,
            to: null,
            what: { tag: 'scales', entries: [{ pool: 'state', from: M1 + 400, scale: 2 }] }
          }
        ]
      },
      {
        id: 'fund-u-state-1',
        label: 'Added State money',
        preset: null,
        on: true,
        where: { tag: 'fund', pool: addedState.id },
        spans: [
          {
            from: M1,
            to: null,
            what: { tag: 'fund', pool: addedState, programmes: [affordable, marketGrant] }
          }
        ]
      }
    ]
  }
};
const MARKET_DOC_TEXT = serializeSimDoc4({
  schema: 4,
  kind: 'sim',
  datasetVersion: 'fixture-0',
  policy: moneyPolicy
});

const PUBLISHED: [string, string][] = [
  ['schema 2 painted', JSON.stringify(paintedJson)],
  ['schema 2 profile', JSON.stringify(profileJson)],
  ['schema 2 default record', defaultRecordJson.plan],
  [
    'schema 3 with every funding limit',
    serializeSimDoc(simDoc({ ...DEFAULT_POLICY, funding: maxFunding() }))
  ],
  ['schema 4 painted', painted4Text()],
  ['schema 4 with State money and a market programme', MARKET_DOC_TEXT]
];

describe('the published documents on a dataset with rounds', () => {
  it.each(PUBLISHED)('%s still parses, loads and builds', (_name, text) => {
    const opened = openSimDoc4(text, dsRounds);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const { rounds } = reconcileRoundSetting(opened.value.doc.rounds, dsRounds.calibration);
    const fin = { ...miniFinance(dsRounds.asOf), roundSetting: rounds ?? 'today-holds' };
    const track = createMoneyTrack(opened.value.doc.policy, { asOf: dsRounds.asOf, finance: fin });
    for (let m = 1; m <= 120; m++) {
      const levers = moneyLeversOf(
        inForceAt(opened.value.doc.policy, monthFirstDay(dsRounds.asOf, m))
      );
      const frame = track.month(m, levers)!.frame;
      expect(frame.offered.length).toBe(frame.programmes.length);
      expect(
        frame.rounds!.every((r) => frame.round![r.pool] === 1 && r.odds >= 0 && r.odds <= 1)
      ).toBe(true);
    }
  });

  it('a document with a market programme opens without it, with the notice', () => {
    const r = openShared(MARKET_DOC_TEXT, dsRounds);
    const lines = r.ok ? r.notices.find((n) => n.id === 'funding-dropped')?.details : undefined;
    expect(lines).toContain('Market grant: removed (public money funds affordable homes only)');
    expect(lines?.some((l) => l.includes('market term'))).toBe(false);
    expect(r.ok && JSON.stringify(r.doc)).not.toContain('"u-mkt"');
    expect(r.ok && JSON.stringify(r.doc)).toContain('"u-aff"');
  });
});
