import { describe, expect, it } from 'vitest';
import { parseManifest } from '$lib/data/manifest';
import { featureValue, readScenarioParcels, type ScenarioParcels } from '$lib/data/scenario-codec';
import { assembleSite } from '$lib/generator/assemble';
import { checkManifestShape } from '$lib/sim/manifest-shape';
import { exp, log } from '$lib/timelapse/math';
import { MONTH_DAYS } from '$lib/timelapse/time';
import {
  allowedCount,
  capFrom,
  choiceFeatures,
  choiceStepAt,
  expectations,
  valueOverCostOf
} from '$lib/sim/choice/choose';
import { initiationHazard, initiationLogit, parseCalibration } from '$lib/timelapse/model';
import { ProjectsFormatError, parseProjectsFile, type ProjectsFile } from '$lib/timelapse/projects';
import { PATHWAYS, type Calibration, type FeatureId } from '$lib/timelapse/types';
import { miniBin } from '../fixtures/mini-bin';
import miniCalibrationJson from '../fixtures/mini-calibration.json';
import { miniFunding, miniMarket } from '../fixtures/mini-market';
import {
  FIXTURE_PROVENANCE,
  miniAffordableModel,
  miniFinance,
  miniRoundsModel
} from '../fixtures/money-mini';
import { moneyCtx, moneyRun, moneyTimeline } from '../money/test/system';
import { miniDoc } from '../policy/test/fixtures';
import { miniOptions } from '../fixtures/mini-options';
import { resolveTerms, MARKET_TERMS } from '$lib/sim/finance';
import {
  FUNDING_WITHOUT_MARKET_WARNING,
  NO_MARKET_WARNING,
  marketLevel,
  marketSteps
} from './market';
import {
  MINI_CAPPED_ID,
  MINI_CELLS,
  MINI_CROSS_CELL_PAIR,
  MINI_INELIGIBLE_ID,
  MINI_LP_ID,
  MINI_NONE_WITH_UNITS_ID,
  MINI_NO_ENVELOPE_ID,
  MINI_NO_GAIN_ID,
  MINI_SAME_CELL_PAIR,
  MINI_SCENARIO_URLS,
  MINI_VERSION,
  miniCity
} from '../fixtures/mini-parcels';
import {
  MINI_ABSENT_PARCEL_IDS,
  MINI_AS_OF,
  MINI_HORIZON,
  MINI_INVALID_INDEX,
  MINI_PROJECTS,
  miniProjectsJson
} from '../fixtures/mini-projects';
import {
  SimInputError,
  buildSimInput,
  builtOf,
  lastInitiationMonth,
  parcelRankOf,
  precomputeOf
} from './build';
import { P, draw, simEntity } from '../rules/rng';
import { monthFirstDay } from '../months';
import { applyOutlook } from './outlook';
import { inForceAt, moneyLeversOf } from '../policy/combine';
import { createMoneyTrack } from '../policy/money';
import { DEFAULT_POLICY4 } from '$lib/timeline/policy4';

const NO_CAP = 0xffff;
const miniCalibration = (): Calibration =>
  parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const miniProjects = (): ProjectsFile => parseProjectsFile(miniProjectsJson(), { onInvalid() {} });
const miniFiles = () => {
  const city = miniCity();
  return {
    parcels: city.parcels,
    projects: miniProjects(),
    calibration: miniCalibration(),
    options: miniOptions(city)
  };
};
type Input = ReturnType<typeof buildSimInput>;
/** Row i's initiation features at cost step `c`: its choice at the view's envelope and cap. */
const featuresAt = (input: Input, i: number, c = 0) => {
  const p = input.parcels;
  const pre = precomputeOf(input);
  const choice = choiceFeatures(
    pre.choice,
    c,
    i,
    allowedCount(input.options, i, p.envelopeStories[i]),
    capFrom(p.fzpCap[i]),
    p.existingUnits[i],
    p.existingStories[i]
  );
  const f = {} as Record<FeatureId, number>;
  for (const t of input.calibration.initiation.terms)
    f[t.feature] = featureValue(p, i, t.feature, choice);
  return f;
};
const row = (p: ScenarioParcels, id: string) => p.index.get(id)!;

describe('mini city fixture', () => {
  it('parcels.bin decodes to the 60 mini rows, column for column', async () => {
    const decoded = await readScenarioParcels(miniBin());
    const { parcels } = miniCity();
    expect(decoded.count).toBe(60);
    expect(decoded.id).toEqual(parcels.id);
    expect(decoded).toEqual(parcels);
  });

  it('has 15 rows in each of 4 cells, sorted by (cellId, id), matching the manifest', () => {
    const { parcels, manifest, chunks, records } = miniCity();
    expect(parcels.cells).toEqual(
      MINI_CELLS.map((cellId, c) => ({ cellId, start: 15 * c, count: 15 }))
    );
    for (let i = 1; i < parcels.count; i++) {
      const a = parcels.cells[parcels.cell[i - 1]].cellId;
      const b = parcels.cells[parcels.cell[i]].cellId;
      expect(a < b || (a === b && parcels.id[i - 1] < parcels.id[i])).toBe(true);
    }
    expect(manifest.chunks.map((c) => c.cellId)).toEqual([...MINI_CELLS]);
    expect(manifest.chunks.map((c) => c.parcelCount)).toEqual([15, 15, 15, 15]);
    expect(checkManifestShape(manifest)).toBeNull();
    expect(parseManifest(structuredClone(manifest))).toEqual(manifest);
    expect(manifest.datasetVersion).toBe(MINI_VERSION);
    expect(manifest.scenarios?.fzp).toEqual(MINI_SCENARIO_URLS);
    expect(Object.keys(chunks)).toEqual(manifest.chunks.map((c) => c.url));
    expect([...records.keys()].sort()).toEqual([...parcels.id].sort());
    for (const c of manifest.chunks) {
      const { id } = chunks[c.url] as { id: string[] };
      const cell = parcels.cells.find((x) => x.cellId === c.cellId)!;
      expect(id).toEqual(parcels.id.slice(cell.start, cell.start + cell.count));
    }
    for (const id of ['0026T001A', '2999A019', '3512008']) expect(parcels.index.has(id)).toBe(true);
  });

  it('mixes the parcel cases later tests rely on', () => {
    const { parcels: p, records } = miniCity();
    const at = (id: string) => row(p, id);
    expect(p.localProgram.includes(0) && p.localProgram.includes(1)).toBe(true);
    expect(p.localProgram[at(MINI_LP_ID)]).toBe(1);
    // a density-capped parcel and an uncapped one
    const capped = at(MINI_CAPPED_ID);
    expect(p.baseCap[capped]).toBe(3);
    expect(p.fzpCap[capped]).toBe(3);
    expect(p.baseCap[at(MINI_LP_ID)]).toBe(NO_CAP);
    expect(p.fzpCap[at(MINI_LP_ID)]).toBe(NO_CAP);
    // hostable, yet capped at or below its existing homes: no option gains after the cap
    const noGain = at(MINI_NO_GAIN_ID);
    expect(p.hostable[noGain]).toBe(1);
    expect(p.fzpCap[noGain]).toBeLessThanOrEqual(p.existingUnits[noGain]);
    // not hostable: no envelope, ineligible
    expect(p.hostable[at(MINI_NO_ENVELOPE_ID)]).toBe(0);
    expect(p.envelopeStories[at(MINI_NO_ENVELOPE_ID)]).toBe(0);
    expect(p.hostable[at(MINI_INELIGIBLE_ID)]).toBe(0);
    expect(p.eligible[at(MINI_INELIGIBLE_ID)]).toBe(0);
    // scenario-eligible although the chunk record is not
    expect(p.eligible[at(MINI_NONE_WITH_UNITS_ID)]).toBe(1);
    expect(records.get(MINI_NONE_WITH_UNITS_ID)!.eligible).toBe(false);
    // neighbours: one cell, two cells; each pair assembles into one site ring
    expect(p.cell[at(MINI_SAME_CELL_PAIR[0])]).toBe(p.cell[at(MINI_SAME_CELL_PAIR[1])]);
    expect(p.cell[at(MINI_CROSS_CELL_PAIR[0])]).not.toBe(p.cell[at(MINI_CROSS_CELL_PAIR[1])]);
    for (const pair of [MINI_SAME_CELL_PAIR, MINI_CROSS_CELL_PAIR]) {
      const site = assembleSite(pair.map((id) => records.get(id)!));
      expect(site?.polygon.length).toBe(1);
    }
    // more than one size bucket is in use
    expect(new Set(p.envelopeStories.filter((s, i) => p.hostable[i] === 1)).size).toBeGreaterThan(
      2
    );
  });

  it('hostable flags follow the pipeline rule on the options, before the caps', () => {
    const city = miniCity();
    const { parcels: p } = city;
    const t = miniOptions(city);
    const gains = (i: number, stories: number) => {
      for (let j = t.offset[i]; j < t.offset[i + 1]; j++)
        if (t.stories[j] <= stories && t.homes[j] > p.existingUnits[i]) return true;
      return false;
    };
    for (let i = 0; i < p.count; i++) {
      const env = p.envelopeStories[i];
      const base = p.baseStories[i];
      const ok = p.eligible[i] === 1;
      expect(p.fzpCap[i]).toBe(p.localProgram[i] ? NO_CAP : p.baseCap[i]);
      expect(p.hostable[i]).toBe(ok && env >= 1 && gains(i, env) ? 1 : 0);
      expect(p.hostableBase[i]).toBe(ok && base >= 1 && gains(i, base) ? 1 : 0);
    }
  });
});

describe('mini projects fixture', () => {
  it('parseProjectsFile skips only the invalid project with onInvalid, and throws without', () => {
    const json = miniProjectsJson() as { projects: { id: string }[] };
    const calls: [string, string][] = [];
    const file = parseProjectsFile(miniProjectsJson(), {
      onInvalid: (path, message) => calls.push([path, message])
    });
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe(`projects[${MINI_INVALID_INDEX}].units`);
    expect(json.projects[MINI_INVALID_INDEX].id).toBe(MINI_PROJECTS.invalid);
    expect(file.projects.map((p) => p.id)).toEqual(
      json.projects.map((p) => p.id).filter((id) => id !== MINI_PROJECTS.invalid)
    );
    expect(file.asOf).toBe(MINI_AS_OF);
    expect(() => parseProjectsFile(miniProjectsJson())).toThrow(ProjectsFormatError);
  });

  it('covers the spec §6 cases on parcels of the mini city', () => {
    const { parcels } = miniCity();
    const file = miniProjects();
    const byId = new Map(file.projects.map((p) => [p.id, p]));
    const P = MINI_PROJECTS;
    for (const id of Object.values(P)) if (id !== P.invalid) expect(byId.has(id)).toBe(true);
    // every stage, a null label and null stories
    expect(new Set(file.projects.map((p) => p.stage)).size).toBe(7);
    expect(new Set(file.projects.map((p) => p.pathway))).toEqual(new Set(PATHWAYS));
    expect(file.projects.some((p) => p.label === null && p.stories === null)).toBe(true);
    // every named parcel exists, except the deliberately absent ones
    const absent = file.projects.flatMap((p) => p.parcelIds).filter((id) => !parcels.index.has(id));
    expect(new Set(absent)).toEqual(new Set(MINI_ABSENT_PARCEL_IDS));
    // masters and phases
    const e3 = byId.get(P.entitled3)!;
    expect(e3.phases?.map((ph) => ph.plannedPermitFiled === null)).toEqual([false, false, true]);
    expect(e3.phases![0].plannedPermitFiled!).toBeGreaterThan(MINI_AS_OF);
    expect(e3.phases![1].plannedPermitFiled!).toBeLessThanOrEqual(MINI_AS_OF);
    const u2 = byId.get(P.unentitled2)!;
    expect(u2.history.entitled).toBeUndefined();
    expect(u2.phases).toHaveLength(2);
    expect(byId.get(P.singlePhase)!.phases).toHaveLength(1);
    expect(byId.get(P.unphased)!.phases).toBeNull();
    expect(byId.get(P.unphased)!.multiPhase).toBe(true);
    expect(byId.get(P.scoreOnly)!.parcelIds).toEqual([]);
    // V24: phase parcels are disjoint from each other and from every other project's parcels
    const holder = new Map<string, string>();
    for (const p of file.projects) {
      if (p.phases === null) continue;
      for (const ph of p.phases)
        for (const id of ph.parcelIds) {
          expect(holder.has(id)).toBe(false);
          holder.set(id, p.id);
        }
    }
    for (const p of file.projects)
      for (const id of p.parcelIds) expect([undefined, p.id]).toContain(holder.get(id));
    // a shared parcel, and the rows carrying quality ids
    const shared = byId.get(P.sharedExisting)!;
    expect(shared.parcelIds).toEqual(byId.get(P.sharedFirst)!.parcelIds);
    expect(shared.quality).toEqual(['pr.parcels.shared-existing']);
    expect(shared.existingUnits).toBeLessThan(parcels.existingUnits[row(parcels, '3512012')]);
    expect(byId.get(P.linked)!.quality).toContain('pr.pipeline.status-date-linked');
    // multi-parcel projects in one cell and across two
    const cellOf = (id: string) => parcels.cell[row(parcels, id)];
    const [a, b] = byId.get(P.crossCell)!.parcelIds;
    expect(cellOf(a)).not.toBe(cellOf(b));
    const [c, d] = byId.get(P.filedPair)!.parcelIds;
    expect(cellOf(c)).toBe(cellOf(d));
  });
});

describe('mini calibration fixture', () => {
  it('passes parseCalibration and carries the cases the simulator tests need', () => {
    const cal = miniCalibration();
    expect(cal.asOf).toBe(MINI_AS_OF);
    const count = PATHWAYS.reduce((n, p) => n + Object.keys(cal.transitions[p]).length, 0);
    expect(count).toBe(16);
    const rev = new Map(cal.revision.at.map((a) => [a.stage, a]));
    for (const s of ['permitFiled', 'permitIssued'] as const) {
      expect(rev.get(s)!.probability).toBeGreaterThan(0);
      expect(rev.get(s)!.ratio.edges).toContain(1);
    }
    expect(cal.phaseGap.days.length).toBeGreaterThanOrEqual(3);
    expect(new Set(cal.initiation.terms.map((t) => t.feature))).toEqual(
      new Set<FeatureId>(['potentialRatio', 'storiesGap', 'landUseClass', 'improvementShare'])
    );
    expect(cal.choice?.prices).toHaveLength(1);
    expect(cal.heightTime?.upTo.length).toBeGreaterThanOrEqual(2);
  });

  it('expects several simulated starts by 2050 on the parcels no project holds', () => {
    const input = buildSimInput(miniFiles());
    const { hazard } = precomputeOf(input);
    const held = new Set(input.projects.flatMap((p) => p.parcelIds));
    const months = (MINI_HORIZON - MINI_AS_OF) / 30.436875;
    let expected = 0;
    input.parcels.id.forEach((id, i) => {
      if (!held.has(id) && hazard[i] > 0) expected += 1 - exp(months * log(1 - hazard[i]));
    });
    expect(expected).toBeGreaterThan(5);
  });
});

describe('buildSimInput', () => {
  it('assembles the SimInput from the three files, with asOf from projects.json', () => {
    const files = miniFiles();
    const warnings: string[] = [];
    const input = buildSimInput(files, (m) => warnings.push(m));
    expect(input.parcels).toBe(files.parcels);
    expect(input.projects).toBe(files.projects.projects);
    expect(input.calibration).toBe(files.calibration);
    expect(input.asOf).toBe(files.projects.asOf);
    expect(warnings).toEqual([NO_MARKET_WARNING]);
    expect('market' in input).toBe(false);
  });

  it("applies today's market as one step at asOf, at the private level with funding", () => {
    const files = miniFiles();
    const market = miniMarket();
    files.calibration = { ...files.calibration, market };
    const warnings: string[] = [];
    const input = buildSimInput(files, (m) => warnings.push(m));
    expect(input.market).toEqual([{ from: files.projects.asOf, logOdds: market.today.all }]);
    expect(warnings).toEqual([]);
    files.calibration = {
      ...files.calibration,
      baselineFunding: miniFunding()
    };
    expect(buildSimInput(files).market).toEqual([
      { from: files.projects.asOf, logOdds: market.today.private }
    ]);
  });

  it('a calibration with the retired keys parses and the engine reads none', () => {
    const files = miniFiles();
    const mini = miniFinance(files.projects.asOf);
    const provenance = FIXTURE_PROVENANCE;
    const plain: Calibration = {
      ...files.calibration,
      market: miniMarket(),
      baselineFunding: {
        ...miniFunding(),
        pools: mini.pools,
        programmes: mini.programmes,
        provenance: Array.from({ length: mini.pools.length + 1 }, () => provenance),
        check: { impliedHomesPerYear: 0, observedHomesPerYear: 0, provenance }
      },
      rounds: miniRoundsModel(),
      affordable: miniAffordableModel()
    };
    const retired: Calibration = {
      ...plain,
      baselineFunding: {
        ...plain.baselineFunding!,
        pools: mini.pools.map((p) =>
          p.id === 'city-general' ? { ...p, lapse: 'yearly' as const, holdYears: 2 } : p
        ),
        roster: { homes: 9421, developments: 38, asOf: '2025-07-01', provenance }
      },
      affordableRoutes: { discretionary: 0.6, streamlined: 0.3, permitOnly: 0.1, provenance }
    };
    // parsed without the fixture market, whose today is not its own ratio (the parser's check)
    const { market: _market, ...parsed } = retired;
    expect(() => parseCalibration(structuredClone(parsed))).not.toThrow();
    const a = buildSimInput({ ...files, calibration: plain });
    const b = buildSimInput({ ...files, calibration: retired });
    expect(b.finance).toEqual(a.finance);
    expect(a.finance!.rounds).toBeDefined();
    const run = (finance: NonNullable<Input['finance']>) => {
      const ctx = moneyCtx({ months: 24, finance });
      return moneyRun(ctx, moneyTimeline(miniDoc(), ctx), 7, ctx.windowMonths);
    };
    const ra = run(a.finance!);
    const rb = run(b.finance!);
    expect(rb.rec.events).toEqual(ra.rec.events);
    expect(rb.ledger).toEqual(ra.ledger);
    expect(ra.ledger.length).toBeGreaterThan(0);
  });

  it('under rounds the track runs on a calibration with a baseline market programme', () => {
    const files = miniFiles();
    const mini = miniFinance();
    const market = (id: string, pool: string) => ({
      ...mini.programmes[5],
      id,
      pool,
      reach: 'market' as const,
      tiers: null
    });
    const cityMarket = { ...mini.pools[5], id: 'city-market', label: 'city-market' };
    files.calibration = {
      ...files.calibration,
      market: miniMarket(),
      baselineFunding: {
        ...miniFunding(),
        pools: [...mini.pools, cityMarket],
        programmes: [
          ...mini.programmes,
          market('city-general-market', 'city-general'),
          market('city-market-grant', 'city-market')
        ]
      },
      rounds: miniRoundsModel()
    };
    const input = buildSimInput(files);
    const track = createMoneyTrack(DEFAULT_POLICY4, input);
    for (let m = 1; m <= 24; m++) {
      const r = track.month(
        m,
        moneyLeversOf(inForceAt(DEFAULT_POLICY4, monthFirstDay(input.asOf, m)))
      );
      expect(r).not.toBeNull();
      const { frame } = r!;
      expect(frame.offered.length).toBe(frame.programmes.length);
      expect(frame.programmes.some((g) => g.reach === 'market')).toBe(false);
      expect(frame.pools.map((p) => p.id)).not.toContain('city-market');
      expect(frame.rounds).toBeDefined();
    }
  });

  it('a calibration with rounds puts the model and its default setting in the finance input', () => {
    const files = miniFiles();
    const rounds = miniRoundsModel();
    files.calibration = {
      ...files.calibration,
      market: miniMarket(),
      baselineFunding: miniFunding(),
      rounds
    };
    const input = buildSimInput(files);
    expect(input.finance!.rounds).toBe(rounds);
    expect(input.finance!.roundSetting).toBe('today-holds');
  });

  it('without rounds there are no rounds keys', () => {
    const files = miniFiles();
    files.calibration = {
      ...files.calibration,
      market: miniMarket(),
      baselineFunding: miniFunding()
    };
    const input = buildSimInput(files);
    expect('rounds' in input.finance!).toBe(false);
    expect('roundSetting' in input.finance!).toBe(false);
  });

  it('under rounds the input leaves out baseline market programmes and a pool they empty', () => {
    const files = miniFiles();
    const mini = miniFinance();
    const market = (id: string, pool: string) => ({
      ...mini.programmes[5],
      id,
      pool,
      reach: 'market' as const,
      tiers: null
    });
    const cityMarket = { ...mini.pools[5], id: 'city-market', label: 'city-market' };
    const baselineFunding = {
      ...miniFunding(),
      pools: [...mini.pools, cityMarket],
      programmes: [
        ...mini.programmes,
        market('city-general-market', 'city-general'),
        market('city-market-grant', 'city-market')
      ]
    };
    files.calibration = {
      ...files.calibration,
      market: miniMarket(),
      baselineFunding,
      rounds: miniRoundsModel()
    };
    const input = buildSimInput(files);
    expect(input.finance!.programmes.some((g) => g.reach === 'market')).toBe(false);
    const ids = input.finance!.pools.map((p) => p.id);
    expect(ids).not.toContain('city-market');
    expect(ids).toContain('city-general');
    expect(ids).toHaveLength(mini.pools.length);

    const { rounds: _rounds, ...without } = files.calibration;
    files.calibration = without;
    const today = buildSimInput(files);
    expect(today.finance!.programmes.filter((g) => g.reach === 'market')).toHaveLength(2);
    expect(today.finance!.pools.map((p) => p.id)).toContain('city-market');
    expect(today.finance!.pools.map((p) => p.id)).toContain('city-general');
  });

  describe('the four rows of the market and funding table (spec 4.14)', () => {
    const rows = [
      { market: true, funding: true, level: 'private', warnings: [] },
      { market: true, funding: false, level: 'all', warnings: [] },
      {
        market: false,
        funding: true,
        level: 'all',
        warnings: [NO_MARKET_WARNING, FUNDING_WITHOUT_MARKET_WARNING]
      },
      { market: false, funding: false, level: 'all', warnings: [NO_MARKET_WARNING] }
    ] as const;
    for (const row of rows) {
      it(`market ${row.market ? 'present' : 'absent'}, funding ${row.funding ? 'present' : 'absent'}`, () => {
        const files = miniFiles();
        const m = miniMarket();
        const funding = miniFunding();
        files.calibration = {
          ...files.calibration,
          ...(row.market ? { market: m } : {}),
          ...(row.funding ? { baselineFunding: funding } : {})
        };
        const warnings: string[] = [];
        const input = buildSimInput(files, (w) => warnings.push(w));
        expect(marketLevel(files.calibration)).toBe(row.level);
        const steps = marketSteps(files.calibration.market, files.projects.asOf, row.level);
        if (steps.length > 0) expect(input.market).toEqual(steps);
        else expect('market' in input).toBe(false);
        if (row.market && row.funding) {
          expect(input.finance).toEqual({
            pools: funding.pools,
            programmes: funding.programmes,
            off: [],
            terms: resolveTerms(MARKET_TERMS)
          });
          expect(input.finance!.pools).not.toBe(funding.pools);
          expect(input.finance!.programmes).not.toBe(funding.programmes);
        } else {
          expect('finance' in input).toBe(false);
        }
        expect(warnings).toEqual(row.warnings);
      });
    }
  });

  it('rejects a calibration with no choice or height-time model, and options of another build', () => {
    const noChoice = miniFiles();
    delete noChoice.calibration.choice;
    let err: unknown;
    try {
      buildSimInput(noChoice);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(SimInputError);
    expect((err as SimInputError).file).toBe('calibration.json');
    expect((err as SimInputError).message).toMatch(/choice/);
    const noTime = miniFiles();
    delete noTime.calibration.heightTime;
    expect(() => buildSimInput(noTime)).toThrow(/heightTime/);
    const other = miniFiles();
    other.options = { ...other.options, datasetVersion: 'fixture-1' };
    expect(() => buildSimInput(other)).toThrow(
      expect.objectContaining({ name: 'SimInputError', file: 'options.bin' })
    );
  });

  it('logs one warning when calibration.asOf differs from projects.asOf', () => {
    const files = miniFiles();
    files.calibration.asOf = files.projects.asOf - 1;
    const warnings: string[] = [];
    const input = buildSimInput(files, (m) => warnings.push(m));
    expect(warnings.filter((w) => /asOf/.test(w))).toHaveLength(1);
    expect(warnings).toContain(NO_MARKET_WARNING);
    expect(input.asOf).toBe(files.projects.asOf);
  });
});

describe('precomputeOf', () => {
  it('is memoised per SimInput identity', () => {
    const files = miniFiles();
    const input = buildSimInput(files);
    const pre = precomputeOf(input);
    expect(precomputeOf(input)).toBe(pre);
    const other = buildSimInput(files);
    expect(precomputeOf(other)).not.toBe(pre);
    expect(precomputeOf(other).hazard).toEqual(pre.hazard);
  });

  it('gives hazard 0 to non-hostable parcels and to parcels no allowed option gains on', () => {
    const input = buildSimInput(miniFiles());
    const { parcels: p, calibration: cal } = input;
    const pre = precomputeOf(input);
    const { hazard, log1mh } = pre;
    const s0 = pre.columns(0);
    expect(hazard).toHaveLength(p.count);
    expect(log1mh).toHaveLength(p.count);
    let positive = 0;
    for (let i = 0; i < p.count; i++) {
      const gains = s0.gains[i] === 1;
      if (p.hostable[i] === 0 || !gains) {
        expect(hazard[i]).toBe(0);
      } else {
        positive++;
        expect(hazard[i]).toBe(initiationHazard(cal.initiation, featuresAt(input, i)));
      }
      expect(Object.is(log1mh[i], log(1 - hazard[i]))).toBe(true);
    }
    expect(hazard[row(p, MINI_NO_GAIN_ID)]).toBe(0);
    expect(s0.gains[row(p, MINI_NO_GAIN_ID)]).toBe(0);
    expect(positive).toBeGreaterThan(30);
  });

  it('keeps per cost step the expectations of the choice at the envelope and cap', () => {
    const input = buildSimInput(miniFiles());
    const p = input.parcels;
    const pre = precomputeOf(input);
    expect(pre.choice.from).toHaveLength(1);
    expect(pre.choiceStep).toBe(choiceStepAt(pre.choice, input.asOf));
    expect(pre.logit).toBe(pre.columns(pre.choiceStep).logit);
    for (let c = 0; c < pre.choice.from.length; c++) expect(pre.columns(c)).toBe(pre.columns(c));
    expect(() => pre.columns(-1)).toThrow(RangeError);
    expect(() => pre.columns(pre.choice.from.length)).toThrow(RangeError);
    expect(() => pre.columns(0.5)).toThrow(RangeError);
    const s = pre.columns(0);
    let gaining = 0;
    for (let i = 0; i < p.count; i++) {
      if (p.hostable[i] === 0) {
        expect(s.gains[i]).toBe(0);
        continue;
      }
      const allowed = allowedCount(input.options, i, p.envelopeStories[i]);
      const e = expectations(pre.choice, 0, i, allowed, capFrom(p.fzpCap[i]), p.existingUnits[i]);
      expect(s.gains[i]).toBe(e.gains ? 1 : 0);
      expect(s.best[i]).toBe(e.best);
      expect(s.expHomes[i]).toBe(Math.fround(e.homes));
      expect(s.expStories[i]).toBe(Math.fround(e.stories));
      expect(s.valueOverCost[i]).toBe(
        Math.fround(
          valueOverCostOf(pre.choice, 0, i, allowed, capFrom(p.fzpCap[i]), p.existingUnits[i])
        )
      );
      if (e.gains) gaining++;
    }
    expect(gaining).toBeGreaterThan(30);
  });

  it('a later cost step gets its own logits and joins the segment days', () => {
    const base = buildSimInput(miniFiles());
    const choice = base.calibration.choice!;
    const step0 = choice.prices[0];
    const anchors = structuredClone(step0.value.anchors);
    for (const id of ['A', 'B', 'C', 'D', 'E'] as const) anchors[id].valuePerHome *= 1.3;
    const D = MINI_AS_OF + 400;
    const input: Input = {
      ...base,
      calibration: {
        ...base.calibration,
        choice: { ...choice, prices: [step0, { from: D, value: { ...step0.value, anchors } }] }
      }
    };
    const pre = precomputeOf(input);
    expect(pre.choice.from).toEqual([MINI_AS_OF, D]);
    expect(pre.choice.from).toHaveLength(2);
    expect(pre.logit).toEqual(precomputeOf(base).logit);
    const i = pre.columns(1).logit.findIndex((z, k) => z !== pre.columns(0).logit[k]);
    expect(i).toBeGreaterThanOrEqual(0);
    expect(pre.columns(1).logit[i]).toBe(
      initiationLogit(input.calibration.initiation, featuresAt(input, i, 1))
    );
    expect(pre.segments.days).toEqual([D]);
    expect(pre.segments.log1mh[0]).toBe(pre.log1mh);
    expect(pre.segments.log1mh[1]).toBe(pre.stepRates(1, 0));
    expect(pre.stepRates(1, 0)[i]).toBe(log(1 - 1 / (1 + exp(-pre.columns(1).logit[i]))));
  });

  it('finds parcels by id', () => {
    const input = buildSimInput(miniFiles());
    const pre = precomputeOf(input);
    expect(pre.parcelIndexOf('2999A019')).toBe(row(input.parcels, '2999A019'));
    expect(pre.parcelIndexOf(MINI_ABSENT_PARCEL_IDS[0])).toBe(-1);
  });

  it('gives hazard 0 and one warning for a hostable parcel with a non-finite feature', () => {
    const files = miniFiles();
    const p = files.parcels;
    const i = row(p, MINI_LP_ID);
    expect(p.hostable[i]).toBe(1);
    const improvementShare = Float32Array.from(p.improvementShare);
    improvementShare[i] = NaN;
    const input = buildSimInput({ ...files, parcels: { ...p, improvementShare } });
    const warnings: string[] = [];
    const pre = precomputeOf(input, (m) => warnings.push(m));
    expect(pre.hazard[i]).toBe(0);
    expect(pre.log1mh[i]).toBe(0);
    expect(warnings).toEqual([
      'parcels.bin: hazard 0 for 1 parcel(s) with a non-finite feature; ' +
        `first: ${MINI_LP_ID} improvementShare`
    ]);
    // memoised: no second warning
    precomputeOf(input, (m) => warnings.push(m));
    expect(warnings).toHaveLength(1);
  });
});

describe('precomputeOf: cost step columns on demand', () => {
  /** A fresh mini input with soft costs rising on months 13, 25, 37 and 49: five cost steps. */
  const fiveOf = () => {
    const base = buildSimInput(miniFiles());
    const m = (k: number) => monthFirstDay(base.asOf, k);
    return applyOutlook(base, {
      kind: 'custom',
      changes: [13, 25, 37, 49].map((k, i) => ({
        what: 'soft-costs',
        from: m(k),
        to: 1 + 0.1 * (i + 1)
      }))
    });
  };

  it('builds one step before any frame is read', () => {
    const pre = precomputeOf(fiveOf());
    expect(builtOf(pre)).toEqual({ steps: [0], marketRates: false });
    expect(pre.choice.from).toHaveLength(5);
    expect(pre.candidates.length).toBeGreaterThan(30);
    expect(builtOf(pre)).toEqual({ steps: [0], marketRates: false });
  });

  it("a later step's columns are the expectations and logits at that step", () => {
    const five = fiveOf();
    const p = five.parcels;
    const pre = precomputeOf(five);
    const s = pre.columns(4);
    expect(pre.columns(4)).toBe(s);
    expect(s.from).toBe(pre.choice.from[4]);
    let finite = 0;
    let differs = 0;
    for (let i = 0; i < p.count; i++) {
      if (p.hostable[i] === 0) {
        expect(s.gains[i]).toBe(0);
        expect(s.logit[i]).toBe(-Infinity);
        continue;
      }
      const allowed = allowedCount(five.options, i, p.envelopeStories[i]);
      const cap = capFrom(p.fzpCap[i]);
      const e = expectations(pre.choice, 4, i, allowed, cap, p.existingUnits[i]);
      expect(s.gains[i]).toBe(e.gains ? 1 : 0);
      if (!e.gains) {
        expect(s.best[i]).toBe(-1);
        expect(s.logit[i]).toBe(-Infinity);
        continue;
      }
      expect(s.best[i]).toBe(e.best);
      expect(s.expHomes[i]).toBe(Math.fround(e.homes));
      expect(s.expStories[i]).toBe(Math.fround(e.stories));
      expect(s.valueOverCost[i]).toBe(
        Math.fround(valueOverCostOf(pre.choice, 4, i, allowed, cap, p.existingUnits[i]))
      );
      if (s.valueOverCost[i] !== pre.columns(0).valueOverCost[i]) differs++;
      if (s.logit[i] === -Infinity) continue;
      finite++;
      expect(s.logit[i]).toBe(initiationLogit(five.calibration.initiation, featuresAt(five, i, 4)));
    }
    expect(finite).toBeGreaterThan(30);
    expect(differs).toBeGreaterThan(0);
    expect(builtOf(pre).steps).toEqual([0, 4]);
  });

  it("a later step builds silently: the warning stays the dataset-date step's", () => {
    const warnings: string[] = [];
    const pre = precomputeOf(fiveOf(), (msg) => warnings.push(msg));
    for (let c = 1; c < 5; c++) pre.columns(c);
    expect(builtOf(pre).steps).toEqual([0, 1, 2, 3, 4]);
    expect(warnings).toEqual([]);
  });

  it('stepLog1mh is built on its first read, with the values it had', () => {
    const base = buildSimInput(miniFiles());
    const steps = [
      { from: MINI_AS_OF, logOdds: -0.5 },
      { from: MINI_AS_OF + 400, logOdds: 0 },
      { from: MINI_AS_OF + 800, logOdds: 0.4 }
    ];
    const input = { ...base, market: steps };
    const pre = precomputeOf(input);
    expect(pre.candidates.length).toBeGreaterThan(30);
    expect(builtOf(pre).marketRates).toBe(false);
    const rates = pre.stepLog1mh;
    expect(builtOf(pre).marketRates).toBe(true);
    expect(pre.stepLog1mh).toBe(rates);
    expect(rates).toHaveLength(2);
    let positive = 0;
    for (let m = 0; m < 2; m++) {
      for (let i = 0; i < input.parcels.count; i++) {
        const z = pre.logit[i];
        if (input.parcels.hostable[i] === 0 || z === -Infinity) {
          expect(rates[m][i]).toBe(0);
          continue;
        }
        positive++;
        expect(rates[m][i]).toBe(log(1 - 1 / (1 + exp(-(z + steps[m + 1].logOdds)))));
      }
    }
    expect(positive).toBeGreaterThan(60);
    expect(pre.stepRates(0, 2)).toBe(rates[1]);
    expect(builtOf(pre).steps).toEqual([0]);
  });

  it('candidates with one cost step are what they were; with five, every gaining hostable row', () => {
    const one = buildSimInput(miniFiles());
    const p = one.parcels;
    const pre1 = precomputeOf(one);
    const today: number[] = [];
    for (let i = 0; i < p.count; i++)
      if (p.hostable[i] === 1 && pre1.hazard[i] > 0 && pre1.log1mh[i] < 0) today.push(i);
    expect(Array.from(pre1.candidates)).toEqual(today);

    const pre5 = precomputeOf(fiveOf());
    const gaining: number[] = [];
    for (let i = 0; i < p.count; i++)
      if (p.hostable[i] === 1 && pre5.columns(0).gains[i] === 1) gaining.push(i);
    expect(Array.from(pre5.candidates)).toEqual(gaining);
    expect(builtOf(pre5).steps).toEqual([0]);
    // a superset of every row with a logit at any step
    const set = new Set(gaining);
    for (let c = 0; c < 5; c++) {
      const z = pre5.columns(c).logit;
      for (let i = 0; i < p.count; i++) if (z[i] !== -Infinity) expect(set.has(i)).toBe(true);
    }
  });
});

describe('precomputeOf with a market (spec §4.8)', () => {
  const featuresOf = (input: Input, i: number) => featuresAt(input, i);
  const withSteps = (steps: { from: number; logOdds: number }[] | undefined) => {
    const input = buildSimInput(miniFiles());
    return steps === undefined ? input : { ...input, market: steps };
  };

  it('market absent or []: every hazard is bit-identical to initiationHazard', () => {
    for (const input of [withSteps(undefined), withSteps([])]) {
      const pre = precomputeOf(input);
      let positive = 0;
      for (let i = 0; i < input.parcels.count; i++) {
        if (pre.hazard[i] === 0) continue;
        positive++;
        expect(pre.hazard[i]).toBe(
          initiationHazard(input.calibration.initiation, featuresOf(input, i))
        );
      }
      expect(positive).toBeGreaterThan(30);
      expect(pre.stepLog1mh).toEqual([]);
      expect(pre.segments).toEqual({ days: [], view: [0], log1mh: [pre.log1mh] });
    }
  });

  it('one step s at asOf: hazard = 1 / (1 + exp(-(z + s)))', () => {
    const s = -0.7;
    const input = withSteps([{ from: MINI_AS_OF, logOdds: s }]);
    const pre = precomputeOf(input);
    let positive = 0;
    for (let i = 0; i < input.parcels.count; i++) {
      if (pre.hazard[i] === 0) continue;
      positive++;
      const z = initiationLogit(input.calibration.initiation, featuresOf(input, i));
      expect(pre.hazard[i]).toBe(1 / (1 + exp(-(z + s))));
      expect(Object.is(pre.log1mh[i], log(1 - pre.hazard[i]))).toBe(true);
    }
    expect(positive).toBeGreaterThan(30);
    expect(pre.stepLog1mh).toEqual([]);
  });

  it('candidates are the same under s = -3 and s = 0', () => {
    const a = precomputeOf(withSteps([{ from: MINI_AS_OF, logOdds: -3 }])).candidates;
    const b = precomputeOf(withSteps([{ from: MINI_AS_OF, logOdds: 0 }])).candidates;
    expect(a.length).toBeGreaterThan(30);
    expect(a).toEqual(b);
  });

  it('a row whose hazard underflows today stays a candidate when a later step revives it', () => {
    const later = MINI_AS_OF + 400;
    const input = withSteps([
      { from: MINI_AS_OF, logOdds: -800 },
      { from: later, logOdds: 0 }
    ]);
    const pre = precomputeOf(input);
    expect(pre.hazard.every((h) => h === 0)).toBe(true);
    const at0 = precomputeOf(withSteps([{ from: MINI_AS_OF, logOdds: 0 }]));
    expect(pre.candidates).toEqual(at0.candidates);
    expect(pre.stepLog1mh).toHaveLength(1);
    expect(pre.stepLog1mh[0]).toEqual(at0.log1mh);
    expect(pre.segments.days).toEqual([later]);
    expect(pre.segments.view).toEqual([0, 0]);
    expect(pre.segments.log1mh[0]).toBe(pre.log1mh);
    expect(pre.segments.log1mh[1]).toBe(pre.stepLog1mh[0]);
  });
});

describe('the simulated pass shortcuts (precompute)', () => {
  const MD = MONTH_DAYS;
  const H = MINI_HORIZON;

  it('lists the rows that can initiate, ascending, with their parcel entities', () => {
    const input = buildSimInput(miniFiles());
    const p = input.parcels;
    const pre = precomputeOf(input);
    const want: number[] = [];
    for (let i = 0; i < p.count; i++)
      if (p.hostable[i] === 1 && pre.hazard[i] > 0 && pre.log1mh[i] < 0) want.push(i);
    expect(Array.from(pre.candidates)).toEqual(want);
    expect(Array.from(pre.entity)).toEqual(want.map((i) => simEntity(p.id[i])));
  });

  it('lastInitiationMonth is the last month T whose earliest day is on or before the horizon', () => {
    const earliest = (asOf: number, T: number) => asOf + 1 + Math.floor((T - 1) * MD);
    for (const [asOf, horizon] of [
      [MINI_AS_OF, H],
      [MINI_AS_OF, MINI_AS_OF + 1],
      [MINI_AS_OF, MINI_AS_OF + 31],
      [MINI_AS_OF, MINI_AS_OF + 32],
      [0, 10_000],
      [100, 100 + 30],
      [100, 100 + 31]
    ]) {
      const T = lastInitiationMonth(asOf, horizon);
      expect(T).toBeGreaterThanOrEqual(1);
      expect(earliest(asOf, T)).toBeLessThanOrEqual(horizon);
      expect(earliest(asOf, T + 1)).toBeGreaterThan(horizon);
    }
    expect(lastInitiationMonth(MINI_AS_OF, MINI_AS_OF)).toBe(0);
  });

  it('skipAbove: every first draw above the bound initiates after the horizon', () => {
    const input = buildSimInput(miniFiles());
    const pre = precomputeOf(input);
    const bound = pre.skipAbove(H);
    expect(pre.skipAbove(H)).toBe(bound); // memoised per horizon
    // the exact path (§4.4.4 steps 1-2), as the engine evaluates it, from r = asOf, k = 0
    const day = (u: number, v: number, log1mh: number) =>
      input.asOf + 1 + Math.floor((Math.max(1, Math.ceil(log(1 - u) / log1mh)) - 1 + v) * MD);
    let bounded = 0;
    let skipped = 0;
    pre.candidates.forEach((i, c) => {
      const b = bound[c];
      const L = pre.log1mh[i];
      if (!Number.isFinite(b)) return;
      bounded++;
      // just above the bound, whatever v: after the horizon
      for (const u of [b, b * (1 + 1e-12), b + 1e-9, (b + 1) / 2, 1 - 0.5 / 4294967296]) {
        if (!(u < 1)) continue;
        for (const v of [0.5 / 4294967296, 0.5, 1 - 0.5 / 4294967296]) {
          expect(day(u, v, L)).toBeGreaterThan(H);
        }
      }
      // the bound is tight: a little below the unwidened u*, the earliest day is in time
      const uStar = 1 - exp(lastInitiationMonth(input.asOf, H) * L);
      expect(day(uStar * (1 - 1e-4), 0.5 / 4294967296, L)).toBeLessThanOrEqual(H);
      // and the real first draws: those above the bound never initiate
      for (let seed = 1; seed <= 200; seed++) {
        const u = draw(seed, pre.entity[c], 0, P.INIT, 0);
        if (!(u > b)) continue;
        skipped++;
        expect(day(u, draw(seed, pre.entity[c], 0, P.INIT_DAY, 0), L)).toBeGreaterThan(H);
      }
    });
    expect(bounded).toBeGreaterThan(20);
    expect(skipped).toBeGreaterThan(100);
  });
});

describe('Precompute.logit and parcelRankOf (finance-engine)', () => {
  const featuresOf = (input: Input, i: number) => featuresAt(input, i);

  it('logit is the unshifted linear predictor of every row with a hazard, -Infinity elsewhere', () => {
    const input = buildSimInput(miniFiles());
    const pre = precomputeOf(input);
    expect(pre.logit).toHaveLength(input.parcels.count);
    let positive = 0;
    for (let i = 0; i < input.parcels.count; i++) {
      if (pre.hazard[i] === 0) {
        expect(pre.logit[i]).toBe(-Infinity);
        continue;
      }
      positive++;
      expect(pre.logit[i]).toBe(
        initiationLogit(input.calibration.initiation, featuresOf(input, i))
      );
    }
    expect(positive).toBeGreaterThan(30);
  });

  it('a market step at asOf moves hazard but not logit', () => {
    const plain = precomputeOf(buildSimInput(miniFiles()));
    const shifted = precomputeOf({
      ...buildSimInput(miniFiles()),
      market: [{ from: MINI_AS_OF, logOdds: -0.7 }]
    });
    expect(shifted.logit).toEqual(plain.logit);
    expect(shifted.hazard).not.toEqual(plain.hazard);
  });

  it('each regime view carries its own logit', () => {
    const base = buildSimInput(miniFiles());
    const closed = { ...base.parcels, hostable: base.parcels.hostable.slice().fill(0) };
    const pre = precomputeOf({ ...base, regimes: [{ day: MINI_AS_OF + 400, parcels: closed }] });
    expect(pre.regimes[0].logit.every((z) => z === -Infinity)).toBe(true);
    expect(pre.logit).toEqual(precomputeOf(base).logit);
  });

  it('parcelRankOf ranks rows by parcel id in string order, memoised by the id array', () => {
    const ids = miniCity().parcels.id;
    const rank = parcelRankOf(ids);
    expect(rank).toHaveLength(ids.length);
    const sorted = [...ids].sort();
    for (let i = 0; i < ids.length; i++) expect(sorted[rank[i]]).toBe(ids[i]);
    expect(parcelRankOf(ids)).toBe(rank);
    const other = ['b', 'a', 'c', 'B'];
    expect(Array.from(parcelRankOf(other))).toEqual([2, 1, 3, 0]);
  });
});
