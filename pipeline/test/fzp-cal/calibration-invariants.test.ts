// Invariants V25-V29 (stage-calibration spec §4.10, §6): all pass on fixture-0, and each fails
// on a crafted copy.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseCalibration } from '../../../src/lib/timelapse/model';
import { parseProjectsFile } from '../../../src/lib/timelapse/projects';
import type { Calibration, ProjectHistoriesFile } from '../../../src/lib/timelapse/types';
import { todayHolds } from '../../../src/lib/sim/choice/types';
import { FIXTURE_PROFILE } from '../../config';
import type { InvariantResult } from '../../lib/invariant-result';
import { QUALITY_RULES } from '../../lib/quality';
import { openDuck } from '../../lib/duck';
import { calibrate, type CalInput } from '../../lib/fzp-cal/calibrate';
import { FIXTURE_CAL } from '../../lib/fzp-cal/config';
import { checkV25, checkV26, checkV27, fundingOutcomes } from '../../lib/fzp-cal/invariants';
import { duckPanelSource } from '../../lib/fzp-cal/panel';
import { which } from '../../lib/exec';
import {
  CALIBRATION_JSON,
  ENRICHMENT_DIR,
  MARKET_JSON,
  affordableRawFor,
  readEnrichment,
  readPermits,
  readRoundsInput,
  readTransitNetwork,
  sameRuns
} from '../../steps/calibration';
import { cityListDay } from '../../lib/affordable-records/read';
import { readLock } from '../../lib/lock';
import { parseMarketFile } from '../../enrichment/market-schema';
import { parseFundingFile } from '../../enrichment/funding-schema';
import { MOHCD_DAY } from './mini-cal-input';
import { MOHCD_RAW } from '../fixtures/mini/projects-raw';
import { AFFORDABLE_ROWS } from '../fixtures/mini/affordable-raw';
import { CCCI_CSV } from '../fixtures/mini/ccci-raw';
import { annualCostIndex } from '../../sources/dgs';
import { checkDataset } from '../../steps/check';
import { fixture } from '../../steps/fixture';
import { HISTORIES_JSON, PERMITS_PARQUET, PROJECTS_JSON } from '../../steps/projects';
import { PARCELS_BIN, readParcelsBin } from '../../steps/scenario';
import { OPTIONS_BIN, PANEL_OPTIONS_BIN, readOptionsBin } from '../../steps/options';

const REPO = join(import.meta.dirname, '../../..');
const skipTiles = !(await which('tippecanoe'));
const ids = ['V25', 'V26', 'V27', 'V28', 'V29'];
const FUNDING_JSON = join(REPO, 'pipeline/test/fixtures/mini/enrichment/funding.json');
/** The mini fixture's lock, as the build passes it to the calibration step. */
const miniLock = readLock(join(REPO, 'pipeline/test/fixtures/mini/sources.lock.json'));
/** The fixture's programme shares: every pool's but the two spent City sources'. */
/** The fixture's federal and City shares, and federal with the largest state stream's. */
const FIXTURE_MILLIONTHS = 815_092;
const FIXTURE_STATE_MILLIONTHS = 630_404;
const FIXTURE_FUNDING =
  `baselineFunding 13 pools, 11 programmes; federal and City shares ${FIXTURE_MILLIONTHS} ` +
  `millionths, federal and largest state ${FIXTURE_STATE_MILLIONTHS}; no programme for ` +
  'city-housing-stability-fund, city-redevelopment';

describe('calibration invariants on fixture-0', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'sfh-calinv-out-'));
  const derivedRoot = mkdtempSync(join(tmpdir(), 'sfh-calinv-derived-'));
  let counts: Record<string, number>;
  let invariants: InvariantResult[];
  let json: string;
  beforeAll(async () => {
    expect(await fixture({ outDir, skipTiles, derivedRoot })).toBe(0);
    const report = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8'));
    counts = report.counts;
    invariants = report.invariants;
    json = readFileSync(join(outDir, CALIBRATION_JSON), 'utf8');
  }, 120_000);

  const copy = () => {
    const d = mkdtempSync(join(tmpdir(), 'sfh-calinv-m-'));
    cpSync(outDir, d, { recursive: true });
    return d;
  };
  const editCal = (dir: string, f: (c: Calibration) => void) => {
    const c = JSON.parse(json) as Calibration;
    f(c);
    writeFileSync(join(dir, CALIBRATION_JSON), JSON.stringify(c));
  };
  /** `checkDataset` on `dir` with the measured extras, as the CLI re-feeds them. */
  const run = async (dir: string) =>
    checkDataset(dir, FIXTURE_PROFILE, {
      counts,
      reencodeIdentical: true,
      skipTiles: true,
      stableDetail: true,
      asOf: counts['projects.asOf'],
      projectChecks: invariants.filter((r) => ['V21', 'V22', 'V23', 'V24'].includes(r.id)),
      calibrationChecks: invariants.filter((r) => ['V28', 'V29'].includes(r.id))
    });
  const fails = async (dir: string) =>
    (await run(dir)).filter((r) => !r.ok && ids.includes(r.id)).map((r) => r.id);

  it('V25-V29 all hold in the fixture build report', () => {
    const rows = invariants.filter((r) => ids.includes(r.id));
    expect(rows.map((r) => r.id)).toEqual(ids);
    expect(rows.filter((r) => !r.ok)).toEqual([]);
    expect(rows.find((r) => r.id === 'V28')!.detail).toMatch(/fixture/);
  });

  it('pins the fixture-0 sc.* counts, method counts and pre-roll count (spec §4.4a, §4.12)', () => {
    const rules: Record<string, [number, number]> = {
      // [fired, of]: the mini histories have no gap, no missing first_construction_document_date,
      // no out-of-order stage, no exit past the last stage and no purge window, by design.
      // of: project-records added mini histories BP:200406010024, BP:201112010026, BP:201409010025,
      // BP:201410010027, BP:202503010028 (M24-M28): +5 qualifying, running-max 24; BP:200406010024
      // ends before the first roll (preRoll 1) so the windowed denominators gain 4 (23); of 3
      // ended, 2 of them exits, so last-stage 7 and purge-censor 6.
      // Then M29 (PRJ:2016-000029PRJ, Ruling F1a): open at permitFiled since 2016, qualifying on its
      // permit's 2 units, so +1 to running-max (25) and the windowed denominators (24); it is
      // open (last-stage, purge-censor unchanged) and filed after 2015 (permitOnlyPre2015 stays 5).
      // Then M30 and M31 (PRJ:2018-000030PRJ, PRJ:2019-000031PRJ; Rulings L1, L2): two open
      // discretionary histories filed 2018 and 2019, qualifying on 5 and 6 units over 0 existing,
      // so +2 to running-max (27) and the windowed denominators (26); open (last-stage and
      // purge-censor unchanged) and not permit-only (permitOnlyPre2015 stays 5).
      // Then M32 and M33 (Ruling SP1; supersession is T3 only, both histories stay): open at filed
      // in 2026, qualifying on 10 and 12 units, pathway null, so +2 again (29 and 28); open and
      // not permit-only (last-stage, purge-censor and permitOnlyPre2015 unchanged).
      // Then M34-M38 (Rulings IL1, SE1): five Planning-record histories filed 2018-2022 (4, 10, 8,
      // 10 and 6 units), so +5 again (34 and 33); M34 (inferred lapse) and M36 (streamlined
      // expiry) exit at entitled, so last-stage 9 and purge-censor 8; none is permit-only.
      // Then M39 and M40 (review I2): two open discretionary histories (4 and 5 units), so +2 (36
      // and 35); open, so last-stage and purge-censor unchanged.
      // Then M41 (Ruling C3c): a filed history (6 units) exited withdrawn by its curated verdict,
      // so +1 (37 and 36) and last-stage 10, purge-censor 9.
      // Then the permit-side windows moved to 2015 (pooled baseline and θ share one window):
      // three histories with permit spells ending before 2015 leave the windowed denominators
      // (33), one of them an exit (purge-censor 8).
      'sc.stages.gap-impute': [0, 33],
      'sc.stages.no-fcd-duration': [0, 33],
      // Spec §4.4a "Fixture cases": these two must not fire on fixture-0 (of > 0).
      'sc.stages.running-max': [0, 37],
      'sc.exit.last-stage': [0, 10],
      'sc.exit.purge-censor': [0, 8],
      // Ruling R26: of = 0 because the mini histories have no revised pair to clamp.
      'sc.revision.ratio-clamp': [0, 0],
      // Partner ruling (2026-10-18): 8 windowed pairs. The mini split-filed parts
      // (PRJ:2009-000023PRJ:BP:2011020*0023) entered permitFiled in 2011, before the 2015 window,
      // and the filed-zero PRJ:2016-000029PRJ starts at permitFiled (first stage). Ruling
      // refile-links-15: the second site test fires only on fewer homes at permit filing, and no
      // fixture history shrinks, so no pair carries pr.units.site-part.
      'sc.revision.carried-excluded': [0, 8],
      // finance-data spec 4.6: the mini MOHCD page's two rows used hold 8 affordable homes, 1
      // with no income band.
      // D1's four rows and the fit's three (affordable-raw.ts) carry all their homes as
      // ami_undeclared.
      'sc.funding.ami-undeclared': [545, 552]
    };
    expect(Object.keys(rules).sort()).toEqual(
      QUALITY_RULES.filter((r) => r.id.startsWith('sc.'))
        .map((r) => r.id)
        .sort()
    );
    for (const [id, [fired, of]] of Object.entries(rules)) {
      expect([counts[`quality.${id}.fired`], counts[`quality.${id}.of`]], id).toEqual([fired, of]);
    }
    expect(counts['quality.sc.stages.running-max.fired']).toBe(0);
    expect(counts['quality.sc.stages.running-max.of']).toBeGreaterThan(0);
    expect(counts['quality.sc.exit.last-stage.fired']).toBe(0);
    expect(counts['quality.sc.exit.last-stage.of']).toBeGreaterThan(0);
    expect({
      permitOnlyPre2015: counts['calibration.method.permitOnlyPre2015'],
      ppaPooled: counts['calibration.method.ppaPooled'],
      sizeOverEnvelope: counts['calibration.method.sizeOverEnvelope'],
      preRoll: counts['calibration.window.preRoll']
      // The added permit-only histories filed before 2015 (0024, 0026, 0025, 0027) make 1 + 4 = 5;
      // BP:200406010024 is the pre-roll one.
    }).toEqual({ permitOnlyPre2015: 5, ppaPooled: 2, sizeOverEnvelope: 0, preRoll: 1 });
  });

  it('V25-V29 hold when the files are re-checked, in order and before V30', async () => {
    const r = await run(outDir);
    expect(r.filter((x) => ids.includes(x.id)).filter((x) => !x.ok)).toEqual([]);
    const order = r.map((x) => x.id);
    expect(order.indexOf('V24')).toBeLessThan(order.indexOf('V25'));
    expect(order.indexOf('V29')).toBeLessThan(order.indexOf('V30'));
  });

  it('V28 and V29 fail as "not measured" when the step results are not given', async () => {
    const r = await checkDataset(outDir, FIXTURE_PROFILE, {
      counts,
      skipTiles: true,
      stableDetail: true,
      asOf: counts['projects.asOf']
    });
    for (const id of ['V28', 'V29']) {
      expect(r.find((x) => x.id === id)).toMatchObject({ ok: false, detail: 'not measured' });
    }
  });

  it('V25-V27 fail when calibration.json is missing', async () => {
    const missing = mkdtempSync(join(tmpdir(), 'sfh-calinv-none-'));
    const r = await checkDataset(missing, FIXTURE_PROFILE, { counts, stableDetail: true });
    for (const id of ['V25', 'V26', 'V27']) {
      expect(r.find((x) => x.id === id)).toMatchObject({
        ok: false,
        detail: 'scenarios/fzp/calibration.json missing'
      });
    }
  });

  it('V25 fails on a probability sum above 1', async () => {
    const d = copy();
    editCal(d, (c) => {
      c.revision.at[0].ratio.probs[0] += 0.5;
    });
    const r = (await run(d)).find((x) => x.id === 'V25')!;
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/does not parse/);
  });

  it('V25 fails when asOf differs from projects.json', async () => {
    const d = copy();
    editCal(d, (c) => {
      c.asOf += 1;
      // A calibration made on that day: its outlooks are dated from its asOf.
      c.outlooks = { default: 'today-holds', outlooks: [todayHolds(c.asOf)] };
    });
    const r = (await run(d)).find((x) => x.id === 'V25')!;
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/asOf \d+ differs from projects.json asOf/);
  });

  it('V25 fails on a 600 KB file', async () => {
    const d = copy();
    writeFileSync(join(d, CALIBRATION_JSON), json + ' '.repeat(600_000));
    const r = (await run(d)).find((x) => x.id === 'V25')!;
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/over 524288/);
  });

  it('V25 passes on a file padded to the live size range (320 KB)', async () => {
    const d = copy();
    writeFileSync(join(d, CALIBRATION_JSON), json + ' '.repeat(320_000 - json.length));
    const r = (await run(d)).find((x) => x.id === 'V25')!;
    expect(r.detail).not.toMatch(/over 524288/);
    expect(r.ok).toBe(true);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const retired: [string, (c: any) => void, string][] = [
    [
      'affordableRoutes',
      (c) =>
        (c.affordableRoutes = {
          discretionary: 0.6,
          streamlined: 0.3,
          permitOnly: 0.1,
          provenance: c.baselineFunding.provenance[0]
        }),
      'affordableRoutes'
    ],
    [
      'a pool lapse',
      (c) => (c.baselineFunding.pools[1].lapse = 'yearly'),
      'baselineFunding.pools[1].lapse'
    ],
    [
      'a pool holdYears',
      (c) => (c.baselineFunding.pools[2].holdYears = 1.5),
      'baselineFunding.pools[2].holdYears'
    ],
    [
      'roster',
      (c) =>
        (c.baselineFunding.roster = {
          homes: 9421,
          developments: 38,
          asOf: '2025-07-01',
          provenance: c.baselineFunding.provenance[0]
        }),
      'baselineFunding.roster'
    ]
  ];
  it.each(retired)(
    'the calibration invariant fails a built calibration carrying %s',
    async (_name, add, path) => {
      const d = copy();
      editCal(d, add);
      const r = (await run(d)).find((x) => x.id === 'V25')!;
      expect(r.ok).toBe(false);
      expect(r.detail).toContain(path);
    }
  );

  it('checkV25 compares asOf with the histories day when given', () => {
    const asOf = (JSON.parse(json) as Calibration).asOf;
    expect(checkV25(json, json.length, asOf, asOf)).toEqual([]);
    expect(checkV25(json, json.length, asOf, asOf + 1)).toHaveLength(1);
  });

  it('fundingOutcomes holds on the fixture calibration and names the three outcomes', () => {
    const cal = parseCalibration(JSON.parse(json));
    const funding = FIXTURE_FUNDING;
    expect(fundingOutcomes(cal, false)).toEqual({ problems: [], detail: funding });
    expect(fundingOutcomes(cal, true)).toEqual({ problems: [], detail: funding });
  });

  it('fundingOutcomes fails when the programmes are not one per pool with an inflow, in order', () => {
    const cal = () => parseCalibration(JSON.parse(json));
    const order =
      /^baselineFunding programmes \[.*\] are not one baseline-<pool id> per pool with an inflow, in pool order \[baseline-city-debt, baseline-city-ocoh, baseline-city-general-fund, baseline-city-impact-fees, baseline-city-housing-trust-fund, baseline-city-housing-trust-fund-2026, baseline-state-ahsc, baseline-state-prop-1-2026, baseline-state-mhp-general-fund-2026, baseline-state-tax-credits, baseline-federal-tax-credits\]$/;
    const dropped = cal();
    dropped.baselineFunding!.programmes.pop();
    expect(fundingOutcomes(dropped, false).problems).toEqual([expect.stringMatching(order)]);
    const added = cal();
    const aps = added.baselineFunding!.programmes;
    aps.splice(5, 0, {
      ...aps[4],
      id: 'baseline-city-redevelopment',
      pool: 'city-redevelopment',
      instrument: { kind: 'grant', share: 1e-6 }
    });
    expect(fundingOutcomes(added, false).problems).toEqual([expect.stringMatching(order)]);
    const swapped = cal();
    const ps = swapped.baselineFunding!.programmes;
    [ps[0], ps[1]] = [ps[1], ps[0]];
    expect(fundingOutcomes(swapped, false).problems).toEqual([expect.stringMatching(order)]);
  });

  it('fundingOutcomes fails on a share of 0 and on shares that sum wrong', () => {
    const cal = () => parseCalibration(JSON.parse(json));
    const grant = (c: Calibration, i: number) =>
      c.baselineFunding!.programmes[i].instrument as { kind: 'grant'; share: number };
    const zero = cal();
    const z = grant(zero, 1);
    z.share = 0;
    expect(fundingOutcomes(zero, false).problems).toEqual([
      'baselineFunding programme baseline-city-ocoh has a share of 0'
    ]);
    const over = cal();
    grant(over, 0).share += 0.5;
    const overSum = FIXTURE_MILLIONTHS + 500_000;
    expect(overSum).toBeGreaterThan(1_000_000);
    expect(fundingOutcomes(over, false).problems).toEqual([
      `baselineFunding federal and City shares sum to ${overSum} millionths, over 1000000`
    ]);
    // One application takes at most one state award: federal with the largest state share.
    const state = cal();
    const sps = state.baselineFunding!.programmes;
    const i = sps.findIndex((p) => p.pool === 'state-ahsc');
    const stateOver = 1_000_000 - FIXTURE_STATE_MILLIONTHS + 1;
    grant(state, i).share += stateOver / 1e6;
    const largest = Math.max(
      ...sps
        .filter((p) => p.pool.startsWith('state-'))
        .map((p) => grant(state, sps.indexOf(p)).share)
    );
    const federal = grant(state, sps.length - 1).share;
    expect(fundingOutcomes(state, false).problems).toEqual([
      `baselineFunding federal and largest state shares sum to ${Math.round(
        (federal + largest) * 1e6
      )} millionths, over 1000000`
    ]);
    // Every pool with an inflow and the sums under 1: no "exactly 1" rule.
    const full = cal();
    const bf = full.baselineFunding!;
    for (const id of ['city-housing-stability-fund', 'city-redevelopment']) {
      const pool = bf.pools.find((p) => p.id === id)!;
      pool.inflows = [{ kind: 'yearly', from: full.asOf, to: null, dollarsPerYear: 1 }];
    }
    const template = bf.programmes[0];
    bf.programmes.splice(3, 0, {
      ...template,
      id: 'baseline-city-housing-stability-fund',
      pool: 'city-housing-stability-fund',
      instrument: { kind: 'grant', share: 0.01 }
    });
    bf.programmes.splice(6, 0, {
      ...template,
      id: 'baseline-city-redevelopment',
      pool: 'city-redevelopment',
      instrument: { kind: 'grant', share: 0.01 }
    });
    expect(FIXTURE_MILLIONTHS + 20_000).toBeLessThan(1_000_000);
    expect(fundingOutcomes(full, false).problems).toEqual([]);
  });

  it('fundingOutcomes fails when there is no programme', () => {
    const c = parseCalibration(JSON.parse(json));
    for (const p of c.baselineFunding!.pools) p.inflows = [];
    c.baselineFunding!.programmes = [];
    expect(fundingOutcomes(c, false).problems).toEqual(['baselineFunding has no programme']);
  });

  it('fundingOutcomes is ok without either key', () => {
    const c = parseCalibration(JSON.parse(json));
    delete c.baselineFunding;
    expect(fundingOutcomes(c, true)).toEqual({
      problems: [],
      detail: 'no baselineFunding'
    });
  });

  it('checkV25 reports the funding outcomes and V25 states them', async () => {
    const asOf = (JSON.parse(json) as Calibration).asOf;
    const c = JSON.parse(json) as Calibration;
    const ps = c.baselineFunding!.programmes;
    [ps[0], ps[1]] = [ps[1], ps[0]];
    const text = JSON.stringify(c);
    const problems = checkV25(text, text.length, asOf, asOf, false);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      /^baselineFunding programmes \[baseline-city-ocoh, baseline-city-debt,/
    );
    const r = (await run(outDir)).find((x) => x.id === 'V25')!;
    expect(r.ok).toBe(true);
    expect(r.detail).toContain(FIXTURE_FUNDING);
  });

  it('V26 fails when permitOnly.construction is deleted', async () => {
    const d = copy();
    editCal(d, (c) => {
      delete c.transitions.permitOnly.construction;
    });
    const r = (await run(d)).find((x) => x.id === 'V26')!;
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/permitOnly\.construction: no cell/);
  });

  it('V26 fails when an in-flight project has no cell, and when a cell is rejected', () => {
    const cal = parseCalibration(JSON.parse(json));
    const projects = parseProjectsFile(
      JSON.parse(readFileSync(join(outDir, PROJECTS_JSON), 'utf8'))
    ).projects;
    expect(projects.length).toBeGreaterThan(0);
    expect(checkV26(cal, projects)).toEqual([]);
    expect(checkV26(cal, [{ pathway: 'permitOnly', stage: 'filed' }])).toEqual([
      'in-flight permitOnly.filed: no cell'
    ]);
    const bad = structuredClone(cal);
    const t = bad.transitions.streamlined.entitled!;
    t.tail = { advance: 0, exit: {} };
    expect(checkV26(bad, projects)).toEqual([
      'streamlined.entitled: rejected, tail rho = 0 is not positive'
    ]);
    const full = structuredClone(cal);
    const u = full.transitions.discretionary.filed!;
    u.advance = u.advance.map(() => 1);
    expect(checkV26(full, projects)[0]).toMatch(/^discretionary\.filed: rejected, C\(K\)/);
  });

  it('V27 passes on calibration-small.json', () => {
    const small = parseCalibration(
      JSON.parse(
        readFileSync(join(REPO, 'src/lib/timelapse/fixtures/calibration-small.json'), 'utf8')
      )
    );
    expect(checkV27(small, FIXTURE_CAL.v27N, FIXTURE_CAL.v27Tol)).toEqual([]);
  });

  it('checkV27 reports a cell made non-monotone (no parse)', () => {
    const cal = JSON.parse(json) as Calibration;
    expect(checkV27(cal, FIXTURE_CAL.v27N, FIXTURE_CAL.v27Tol)).toEqual([]);
    // model.ts memoises per-transition constants: a used Transition is immutable, so alter a copy.
    const bad = structuredClone(cal);
    bad.transitions.discretionary.permitFiled!.advance[8] = 0.1;
    const problems = checkV27(bad, FIXTURE_CAL.v27N, FIXTURE_CAL.v27Tol);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^discretionary\.permitFiled: /);
  });

  it('V27 is deterministic: same calibration, same verdicts', () => {
    const cal = JSON.parse(json) as Calibration;
    cal.transitions.discretionary.permitFiled!.advance[8] = 0.1;
    expect(checkV27(cal, 20_000, 0.005)).toEqual(checkV27(cal, 20_000, 0.005));
  });

  it('V29: sameRuns is [] for two fixture runs and names json when one is altered', async () => {
    const derived = join(derivedRoot, 'fixture-0');
    const projects = parseProjectsFile(
      JSON.parse(readFileSync(join(outDir, PROJECTS_JSON), 'utf8'))
    );
    const histories = JSON.parse(
      readFileSync(join(derived, HISTORIES_JSON), 'utf8')
    ) as ProjectHistoriesFile;
    const db = await openDuck();
    try {
      await db.run(
        `CREATE TABLE scenario_panel AS SELECT * FROM read_parquet('${join(derived, 'parcel-panel.parquet')}')`
      );
      const input: CalInput = {
        asOf: projects.asOf,
        histories: histories.histories,
        permits: await readPermits(db, join(derived, PERMITS_PARQUET)),
        panel: await duckPanelSource(db),
        parcels: readParcelsBin(join(outDir, PARCELS_BIN)),
        // the transit network beside parcels.bin, as the calibration step reads it
        transit: readTransitNetwork(outDir),
        inFlight: projects.projects,
        options: readOptionsBin(join(outDir, OPTIONS_BIN)),
        panelOptions: readOptionsBin(join(derived, PANEL_OPTIONS_BIN)),
        // the build's location value provenance, as the build passed it
        locationValue: (JSON.parse(json) as Calibration).choice!.provenance.locationValue,
        mode: 'fixture',
        market: {
          file: parseMarketFile(JSON.parse(readFileSync(MARKET_JSON, 'utf8')), MARKET_JSON),
          path: MARKET_JSON
        },
        funding: parseFundingFile(JSON.parse(readFileSync(FUNDING_JSON, 'utf8')), FUNDING_JSON),
        mohcd: [...MOHCD_RAW, ...AFFORDABLE_ROWS],
        mohcdDay: MOHCD_DAY,
        costIndex: annualCostIndex(CCCI_CSV),
        // The car step's model as the build wrote it (the mini city has a Census population).
        cars: { model: (JSON.parse(json) as Calibration).cars ?? null, report: [] },
        // The new fits' enrichment, as the calibration step reads it.
        ...readEnrichment(ENRICHMENT_DIR),
        // The affordable records' sources and the rounds, as the calibration step reads them.
        listDay: cityListDay(miniLock),
        affordableRaw: affordableRawFor({
          lock: miniLock,
          rawDir: join(REPO, 'pipeline/test/fixtures/mini/raw'),
          byName: true,
          kind: 'fixture',
          projects: projects.projects
        }),
        rounds: readRoundsInput('fixture')
      };
      const a = await calibrate(input, FIXTURE_CAL);
      const b = await calibrate(input, FIXTURE_CAL);
      expect(a.json).toBe(json);
      expect(sameRuns(a, b)).toEqual([]);
      expect(sameRuns(a, { ...b, json: b.json.replace('"schema":1', '"schema":2') })).toEqual([
        'json'
      ]);
      expect(sameRuns(a, { ...b, counts: { ...b.counts, extra: 1 } })).toEqual(['counts']);
    } finally {
      db.close();
    }
  }, 120_000);

  it('a clean copy passes every calibration invariant', async () => {
    expect(await fails(copy())).toEqual([]);
  });
});
