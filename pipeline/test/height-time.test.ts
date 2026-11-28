// Height-band stage time (building-choice spec, construction time by height band; ruling F8):
// bands, the thin-band merge, multipliers against the pooled median and the provenance.
import { describe, expect, it } from 'vitest';
import type { HeightTimeModel } from '../../src/lib/sim/choice/types';
import { MONTH_DAYS } from '../../src/lib/timelapse/time';
import type { Day, Stage } from '../../src/lib/timelapse/types';
import type { CalOutput } from '../lib/fzp-cal/calibrate';
import { LIVE_CAL } from '../lib/fzp-cal/config';
import {
  completedByBand,
  fitHeightTime,
  HEIGHT_BANDS,
  heightTimeDiagnostics,
  heightTimeReportExtra,
  spellsByBand,
  storiedById,
  survivalMedian
} from '../lib/fzp-cal/height-time';
import type { CalStage, NormHistory, Spell } from '../lib/fzp-cal/types';
import { isoToDay, median } from '../project-records/multiphase';

const d = isoToDay;
const ASOF = d('2026-09-30');
const WINDOW: [Day, Day] = [d('2015-01-01'), ASOF];
const CAL = { ...LIVE_CAL, sizeMinN: 3 };

/** Every timed stage's start and end recorded, unless `missing` names one. */
function hist(id: string, stories: number | null, missing?: Stage): NormHistory {
  const end = { kind: 'open', lastObserved: ASOF } as const;
  const entered: Partial<Record<Stage, Day>> = {
    permitFiled: d('2019-01-01'),
    permitIssued: d('2020-01-01'),
    construction: d('2020-06-01'),
    complete: d('2023-01-01')
  };
  if (missing) delete entered[missing];
  return {
    id,
    pathway: 'permitOnly',
    parcelIds: [],
    eff: {},
    end,
    purgeCensored: false,
    src: {
      id,
      pathway: 'permitOnly',
      parcelIds: [],
      entered,
      end,
      unitsAt: {},
      existingUnits: 0,
      storiesProposed: stories,
      baseStoriesAtFiling: null,
      sources: [],
      quality: []
    }
  };
}

function spell(projectId: string, stage: CalStage, x: number, over: Partial<Spell> = {}): Spell {
  return {
    pathway: 'permitOnly',
    stage,
    a: 0,
    e: d('2020-03-01'),
    x,
    outcome: 'advance',
    projectId,
    ...over
  };
}

/** `n` histories at `stories`, each with a filed, issued and construction spell. */
function band(prefix: string, n: number, stories: number, days: [number, number, number]) {
  const hs = Array.from({ length: n }, (_, i) => hist(`${prefix}${i}`, stories));
  const ss = hs.flatMap((h) => [
    spell(h.id, 'permitFiled', days[0]),
    spell(h.id, 'permitIssued', days[1]),
    spell(h.id, 'construction', days[2])
  ]);
  return { hs, ss };
}

describe('fitHeightTime', () => {
  // ≤ 4: 4 histories; 5 to 7: 4; 8 to 12: 1 (thin); 13 to 20: none; 21 and above: 4.
  const a = band('a', 4, 3, [300, 90, 300]);
  const b = band('b', 4, 6, [400, 180, 600]);
  const c = band('c', 1, 10, [400, 180, 900]);
  const e = band('e', 4, 30, [500, 270, 1200]);
  const noise = [
    // outside the window, censored, an exit and a history with no stories: none counts
    spell('a0', 'construction', 5000, { e: d('2014-06-01') }),
    spell('a1', 'construction', 5000, { outcome: 'censored' }),
    spell('a2', 'construction', 5000, { outcome: 'withdrawn' }),
    spell('z0', 'construction', 5000)
  ];
  const hs = [...a.hs, ...b.hs, ...c.hs, ...e.hs, hist('z0', null)];
  const ss = [...a.ss, ...b.ss, ...c.ss, ...e.ss, ...noise];
  const fit = fitHeightTime(ss, hs, CAL, WINDOW, ASOF);

  it('merges a band with fewer than sizeMinN spells into the band below', () => {
    expect(fit.model.upTo).toEqual([4, 20, 999]);
  });

  it('gives each band its median completed spell over the pooled median, per stage', () => {
    const [step] = fit.model.steps;
    // construction pooled: 300 x4, 600 x4, 900, 1200 x4 -> median 600
    expect(step.value.construction).toEqual([0.5, 1, 2]);
    // permitIssued pooled: 90 x4, 180 x5, 270 x4 -> median 180
    expect(step.value.permitIssued).toEqual([0.5, 1, 1.5]);
    const months = [300, 600, 1200].map((x) => x / MONTH_DAYS);
    step.value.constructionMonths.forEach((m, i) => expect(m).toBeCloseTo(months[i], 2));
  });

  it('ships one step from asOf and tier-0 provenance', () => {
    expect(fit.model.steps).toHaveLength(1);
    expect(fit.model.steps[0].from).toBe(ASOF);
    const p = fit.model.provenance;
    expect(p.tier).toBe(0);
    // 13 histories, one permitIssued and one construction spell each, and the unfinished a1 and a2
    expect(p.n).toBe(28);
    expect(p.window).toEqual(['2015-01-01', '2026-09-30']);
    expect(p.sources.every((s) => s.url.startsWith('https:'))).toBe(true);
  });

  it('reports the filed-to-issued medians by band, in months', () => {
    expect(fit.filedToIssued.map((r) => [r.upTo, r.n])).toEqual([
      [4, 4],
      [20, 5],
      [999, 4]
    ]);
    expect(fit.filedToIssued[0].median).toBeCloseTo(300 / MONTH_DAYS, 2);
    expect(fit.filedToIssued[1].median).toBeCloseTo(400 / MONTH_DAYS, 2);
  });

  it('merges on the thinner of the two stages', () => {
    // band 5 to 7 has 4 construction spells but only 2 permitIssued spells
    const thin = band('t', 4, 6, [400, 180, 600]);
    const ss2 = [
      ...a.ss,
      ...thin.ss.filter((s) => !(s.stage === 'permitIssued' && s.projectId >= 't2')),
      ...e.ss
    ];
    const f = fitHeightTime(ss2, [...a.hs, ...thin.hs, ...e.hs], CAL, WINDOW, ASOF);
    expect(f.model.upTo).toEqual([20, 999]);
  });

  it('leaves out a spell whose start or end the records do not hold', () => {
    // a3's construction entry was imputed: its permitIssued and construction spells are untimed,
    // so ≤ 4 keeps 3 histories (4 would keep it a band) and merges into the band above
    const hs2 = [...a.hs.slice(0, 3), hist('a3', 3, 'construction'), ...b.hs, ...e.hs];
    const f = fitHeightTime(
      [...a.ss, ...b.ss, ...e.ss],
      hs2,
      { ...CAL, sizeMinN: 4 },
      WINDOW,
      ASOF
    );
    expect(f.model.upTo).toEqual([20, 999]);
    const all = fitHeightTime(
      [...a.ss, ...b.ss, ...e.ss],
      [...a.hs, ...b.hs, ...e.hs],
      { ...CAL, sizeMinN: 4 },
      WINDOW,
      ASOF
    );
    expect(all.model.upTo).toEqual([4, 20, 999]);
  });

  it('merges a band whose estimate never reaches 0.5', () => {
    // 5 to 7: nine construction spells done at 600 days, eleven censored at 900
    const low = band('l', 4, 3, [300, 90, 300]);
    const mid = band('m', 20, 6, [400, 180, 600]);
    const midSpells = mid.ss.map((s) =>
      s.stage === 'construction' && Number(s.projectId.slice(1)) >= 9
        ? { ...s, x: 900, outcome: 'censored' as const }
        : s
    );
    const high = band('h', 4, 30, [500, 270, 1200]);
    const f = fitHeightTime(
      [...low.ss, ...midSpells, ...high.ss],
      [...low.hs, ...mid.hs, ...high.hs],
      CAL,
      WINDOW,
      ASOF
    );
    // 5 to 7 joins ≤ 4, and the empty 8 to 12 and 13 to 20 follow it
    expect(f.model.upTo).toEqual([20, 999]);
    expect(f.model.provenance.method).toContain('7 into the band below');
    const raw = heightTimeDiagnostics(f.model)!.bands.find(
      (x) => x.upTo === 7 && x.stage === 'construction'
    );
    expect(raw).toMatchObject({ completed: 9, unfinished: 11, fittedMedianMonths: null });
  });

  it('merges a group that loses its median by a merge into the group below', () => {
    // ≤ 4: twenty done at 300; 8 to 12: four done at 600; 21+: three done at 900 and twenty
    // censored at 1000. 21+ joins 8 to 12, which then never reaches 0.5 and joins ≤ 4.
    const low = band('l', 20, 3, [300, 90, 300]);
    const mid = band('m', 4, 10, [400, 180, 600]);
    const high = band('h', 23, 30, [500, 270, 900]);
    const highSpells = high.ss.map((s) =>
      s.stage === 'construction' && Number(s.projectId.slice(1)) >= 3
        ? { ...s, x: 1000, outcome: 'censored' as const }
        : s
    );
    const f = fitHeightTime(
      [...low.ss, ...mid.ss, ...highSpells],
      [...low.hs, ...mid.hs, ...high.hs],
      CAL,
      WINDOW,
      ASOF
    );
    expect(f.model.upTo).toEqual([999]);
    expect(f.model.steps[0].value.construction).toEqual([1]);
    expect(f.model.provenance.tier).toBe(0);
    expect(f.model.provenance.method).toContain('999 into the band below');
    expect(f.model.provenance.method).toContain(
      '8 to 999 into the band below (no median after merging)'
    );
  });

  it('merges a first group that loses its median by a merge into the band above', () => {
    // ≤ 4: twenty done at 300; 5 to 7: three done at 400 and thirty censored at 1000; 8 to 12:
    // twenty done at 300; 21+: ten done at 600. 5 to 7 joins ≤ 4, which then never reaches 0.5
    // and, as the first group, joins 8 to 12 above it.
    const low = band('l', 20, 3, [300, 90, 300]);
    const mid = band('m', 33, 6, [400, 180, 400]);
    const midSpells = mid.ss.map((s) =>
      s.stage === 'construction' && Number(s.projectId.slice(1)) >= 3
        ? { ...s, x: 1000, outcome: 'censored' as const }
        : s
    );
    const upper = band('u', 20, 10, [400, 90, 300]);
    const high = band('h', 10, 30, [500, 270, 600]);
    const f = fitHeightTime(
      [...low.ss, ...midSpells, ...upper.ss, ...high.ss],
      [...low.hs, ...mid.hs, ...upper.hs, ...high.hs],
      CAL,
      WINDOW,
      ASOF
    );
    expect(f.model.upTo).toEqual([20, 999]);
    const value = f.model.steps[0].value;
    // pooled construction: 40 at 300, 3 at 400, 10 at 600, 30 open at 1000 -> 400
    expect(value.construction).toEqual([0.75, 1.5]);
    const months = [300, 600].map((x) => Math.round((x / MONTH_DAYS) * 1e4) / 1e4);
    expect(value.constructionMonths).toEqual(months);
    expect(value.permitIssued.every((x) => x > 0)).toBe(true);
    const method = f.model.provenance.method;
    expect(method).toContain('7 into the band below');
    expect(method).toContain('1 to 7 into the band above (no median after merging)');
    expect(heightTimeDiagnostics(f.model)!.merged.map((x) => x.upTo)).toEqual([20, 999, 20, 999]);
  });

  const twentyForty = () => {
    // one band: six construction spells done at 20 months, six at 40, eight censored at 30
    const m = (months: number) => months * MONTH_DAYS;
    const hs = Array.from({ length: 20 }, (_, i) => hist(`u${i}`, 3));
    const ss = hs.flatMap((h, i) => [
      spell(h.id, 'permitIssued', 90),
      i < 6
        ? spell(h.id, 'construction', m(20))
        : i < 12
          ? spell(h.id, 'construction', m(40))
          : spell(h.id, 'construction', m(30), { outcome: 'censored' })
    ]);
    return { hs, ss };
  };

  it('counts unfinished spells in the band median', () => {
    const { hs, ss } = twentyForty();
    const f = fitHeightTime(ss, hs, CAL, WINDOW, ASOF);
    expect(f.model.upTo).toEqual([999]);
    expect(f.model.steps[0].value.constructionMonths).toEqual([40]);
    const merged = heightTimeDiagnostics(f.model)!.merged.find((x) => x.stage === 'construction');
    expect(merged).toEqual({
      upTo: 999,
      stage: 'construction',
      completed: 12,
      unfinished: 8,
      completedMedianMonths: 30,
      fittedMedianMonths: 40
    });
  });

  it('counts an exit as unfinished, not a completion', () => {
    const exit = spell('a0', 'construction', 5 * MONTH_DAYS, { outcome: 'withdrawn' });
    const f = fitHeightTime([...ss, exit], hs, CAL, WINDOW, ASOF);
    const at = (fitted: typeof fit) =>
      heightTimeDiagnostics(fitted.model)!.bands.find(
        (x) => x.upTo === 4 && x.stage === 'construction'
      )!;
    expect(at(f).unfinished).toBe(at(fit).unfinished + 1);
    expect(at(f).completed).toBe(at(fit).completed);
  });

  it('records diagnostics only for the model it returned', () => {
    expect(heightTimeDiagnostics(fit.model)).toBeDefined();
    expect(heightTimeDiagnostics(structuredClone(fit.model))).toBeUndefined();
  });

  it('keeps the record targets selection on completed spells', () => {
    const { hs: uhs, ss: uss } = twentyForty();
    const out = completedByBand(uss, storiedById(uhs), 'construction', HEIGHT_BANDS, WINDOW);
    expect(out[0].map((x) => Math.round(x / MONTH_DAYS)).sort((p, q) => p - q)).toEqual([
      ...Array(6).fill(20),
      ...Array(6).fill(40)
    ]);
    expect(out.slice(1).flat()).toEqual([]);
  });

  it('says the medians count unfinished spells, with counts per band', () => {
    const method = fit.model.provenance.method;
    expect(method).toContain('count unfinished spells');
    expect(method).toContain(
      'up to 4: permitIssued 4 completed and 0 unfinished, construction 4 completed and 2 unfinished'
    );
    expect(method).toContain(
      'up to 20: permitIssued 5 completed and 0 unfinished, construction 5 completed and 0 unfinished'
    );
    expect(method).toContain(
      'up to 999: permitIssued 4 completed and 0 unfinished, construction 4 completed and 0 unfinished'
    );
  });

  it('gives one band at multiplier 1 when the permit stage never reaches 0.5', () => {
    const hs2 = Array.from({ length: 20 }, (_, i) => hist(`p${i}`, i < 10 ? 3 : 30));
    const ss2 = hs2.flatMap((h, i) => [
      i < 9
        ? spell(h.id, 'permitIssued', 90)
        : spell(h.id, 'permitIssued', 120, { outcome: 'censored' }),
      spell(h.id, 'construction', i < 10 ? 300 : 600)
    ]);
    const f = fitHeightTime(ss2, hs2, CAL, WINDOW, ASOF);
    expect(f.model.upTo).toEqual([999]);
    const value = f.model.steps[0].value;
    expect(value.permitIssued).toEqual([1]);
    expect(value.construction).toEqual([1]);
    // pooled construction: ten at 300, ten at 600 -> 300 (estimate exactly 0.5)
    expect(value.constructionMonths).toEqual([Math.round((300 / MONTH_DAYS) * 1e4) / 1e4]);
    expect(f.model.provenance.tier).toBe(0);
    expect(heightTimeDiagnostics(f.model)).toBeDefined();
  });

  it('records no merges when thin bands merge and the fit falls back to one band', () => {
    const lo = band('t', 1, 3, [300, 90, 300]);
    const hi = band('u', 1, 30, [500, 270, 600]);
    const f = fitHeightTime([...lo.ss, ...hi.ss], [...lo.hs, ...hi.hs], CAL, WINDOW, ASOF);
    expect(f.model.upTo).toEqual([999]);
    expect(heightTimeDiagnostics(f.model)!.merges).toEqual([]);
  });

  it('gives 0 months at tier 4 when construction never reaches 0.5', () => {
    const hs2 = Array.from({ length: 20 }, (_, i) => hist(`k${i}`, i < 10 ? 3 : 30));
    const ss2 = hs2.flatMap((h, i) => [
      spell(h.id, 'permitIssued', i < 10 ? 90 : 180),
      i < 9
        ? spell(h.id, 'construction', 300)
        : spell(h.id, 'construction', 900, { outcome: 'censored' })
    ]);
    const f = fitHeightTime(ss2, hs2, CAL, WINDOW, ASOF);
    expect(f.model.upTo).toEqual([999]);
    expect(f.model.steps[0].value).toEqual({
      permitIssued: [1],
      construction: [1],
      constructionMonths: [0]
    });
    expect(f.model.provenance.tier).toBe(4);
    expect(f.model.provenance.label).toContain('invented');
    expect(heightTimeDiagnostics(f.model)).toBeDefined();
  });

  it('falls back to one band at multiplier 1 with no records, flagged invented', () => {
    const f = fitHeightTime([], [], CAL, WINDOW, ASOF);
    expect(f.model.upTo).toEqual([999]);
    expect(f.model.steps[0].value).toEqual({
      permitIssued: [1],
      construction: [1],
      constructionMonths: [0]
    });
    expect(f.model.provenance.tier).toBe(4);
    expect(f.model.provenance.label).toContain('invented');
    expect(f.filedToIssued).toEqual([]);
    expect(heightTimeDiagnostics(f.model)!.merged).toEqual(
      (['permitIssued', 'construction'] as const).map((stage) => ({
        upTo: 999,
        stage,
        completed: 0,
        unfinished: 0,
        completedMedianMonths: null,
        fittedMedianMonths: null
      }))
    );
  });
});

describe('survivalMedian', () => {
  const ev = (x: number, n: number) => Array.from({ length: n }, () => ({ x, done: true }));
  const open = (x: number, n: number) => Array.from({ length: n }, () => ({ x, done: false }));

  it('six of 20, six of 40 and eight open at 30 give 40', () => {
    expect(survivalMedian([...ev(20, 6), ...ev(40, 6), ...open(30, 8)])).toBe(40);
    expect(median([...Array(6).fill(20), ...Array(6).fill(40)])).toBe(30);
  });

  it('ten of 20 and ten open at 30 give 20: exactly 0.5', () => {
    expect(survivalMedian([...ev(20, 10), ...open(30, 10)])).toBe(20);
  });

  it('nine of 20 and eleven open at 30 never reach 0.5', () => {
    expect(survivalMedian([...ev(20, 9), ...open(30, 11)])).toBeNull();
  });

  it('with nothing unfinished and an odd count it is the completed median', () => {
    const xs = [10, 50, 20, 40, 30];
    expect(survivalMedian(xs.map((x) => ({ x, done: true })))).toBe(median(xs));
  });

  it('removes events before unfinished spells at the same length', () => {
    // at 20: 4 at risk (the open one at 20 included), 2 finish -> 0.5
    expect(survivalMedian([...ev(20, 2), ...open(20, 1), ...ev(30, 1)])).toBe(20);
  });

  it('keeps unfinished spells at an event length at risk there', () => {
    // one event and two open spells at 20, one event at 30.
    // Events first (unfinished still at risk at 20): at 20, 4 at risk, 1 event, survival 3/4;
    // at 30, 1 at risk, 1 event, survival 0 -> median 30.
    // Unfinished first (the other ordering): at 20, 2 at risk, 1 event, survival 1/2 -> median 20.
    expect(survivalMedian([...ev(20, 1), ...open(20, 2), ...ev(30, 1)])).toBe(30);
  });

  it('gives null with no spell or no event', () => {
    expect(survivalMedian([])).toBeNull();
    expect(survivalMedian(open(30, 3))).toBeNull();
  });
});

describe('spellsByBand', () => {
  const hs = [hist('a', 3), hist('b', 3), hist('c', 3), hist('d', 3), hist('e', 3, 'construction')];
  const storied = storiedById(hs);
  const win: [Day, Day] = [d('2015-01-01'), ASOF];

  it('keeps an advance as done and an exit or censored spell as unfinished', () => {
    const out = spellsByBand(
      [
        spell('a', 'permitIssued', 90),
        spell('b', 'permitIssued', 5, { outcome: 'withdrawn' }),
        spell('c', 'permitIssued', 70, { outcome: 'censored' })
      ],
      storied,
      'permitIssued',
      HEIGHT_BANDS,
      win
    );
    expect(out[0]).toEqual([
      { x: 90, done: true },
      { x: 5, done: false },
      { x: 70, done: false }
    ]);
    expect(out[1]).toEqual([]);
  });

  it('leaves out a censored spell whose history lacks the stage entry', () => {
    const hole = storiedById([hist('f', 3, 'permitIssued')]);
    const out = spellsByBand(
      [spell('f', 'permitIssued', 70, { outcome: 'censored' })],
      hole,
      'permitIssued',
      HEIGHT_BANDS,
      win
    );
    expect(out[0]).toEqual([]);
  });

  it('keeps an unfinished spell whose history lacks the next stage entry, not an advance', () => {
    const out = spellsByBand(
      [spell('e', 'construction', 400, { outcome: 'censored' }), spell('e', 'construction', 500)],
      storiedById([hist('e', 3, 'complete')]),
      'construction',
      HEIGHT_BANDS,
      win
    );
    expect(out[0]).toEqual([{ x: 400, done: false }]);
  });

  it('leaves out spells outside the window, of other stages or with no stories', () => {
    const out = spellsByBand(
      [
        spell('a', 'permitIssued', 90, { e: d('2014-01-01') }),
        spell('a', 'construction', 90),
        spell('zz', 'permitIssued', 90)
      ],
      storied,
      'permitIssued',
      HEIGHT_BANDS,
      win
    );
    expect(out.flat()).toEqual([]);
  });
});

describe('heightTimeReportExtra', () => {
  const outOf = (model: HeightTimeModel) =>
    ({ calibration: { heightTime: model } }) as unknown as CalOutput;
  const handBuilt = (constructionMonths: number[]): HeightTimeModel => ({
    upTo: constructionMonths.length === 1 ? [999] : [7, 999],
    steps: [
      {
        from: ASOF,
        value: {
          permitIssued: constructionMonths.map(() => 1),
          construction: constructionMonths.map(() => 1),
          constructionMonths
        }
      }
    ],
    provenance: {
      tier: 0,
      label: 'by hand',
      sources: [],
      method: 'by hand'
    }
  });
  const risingFit = () => {
    const low = band('l', 4, 3, [300, 90, 300]);
    const high = band('h', 4, 30, [500, 270, 1200]);
    return fitHeightTime([...low.ss, ...high.ss], [...low.hs, ...high.hs], CAL, WINDOW, ASOF);
  };
  const outsideLines = (lines: string[]) => lines.filter((l) => l.includes('Terner Labs'));
  const risingLines = (lines: string[]) => lines.filter((l) => /do not rise/.test(l));

  it('prints each band and stage with counts and both medians', () => {
    const m = (months: number) => months * MONTH_DAYS;
    const hs2 = Array.from({ length: 20 }, (_, i) => hist(`u${i}`, 3));
    const ss2 = hs2.flatMap((h, i) => [
      spell(h.id, 'permitIssued', 90),
      i < 6
        ? spell(h.id, 'construction', m(20))
        : i < 12
          ? spell(h.id, 'construction', m(40))
          : spell(h.id, 'construction', m(30), { outcome: 'censored' })
    ]);
    const f = fitHeightTime(ss2, hs2, CAL, WINDOW, ASOF);
    const permitMonths = Math.round((90 / MONTH_DAYS) * 100) / 100;
    const lines = heightTimeReportExtra(outOf(f.model));
    // the raw band up to 4 holds all twenty spells: construction 12 completed, 8 unfinished
    expect(lines).toContain('| 4 | construction | 12 | 8 | 30 | 40 |');
    expect(lines).toContain(`| 4 | permitIssued | 20 | 0 | ${permitMonths} | ${permitMonths} |`);
    // a band with no spell prints a dash for both medians
    expect(lines).toContain('| 7 | construction | 0 | 0 | — | — |');
    // the shipped band after merging: one band, up to 999
    const shipped = lines.slice(lines.findIndex((l) => /after merging/i.test(l)));
    expect(shipped).toContain('| 999 | construction | 12 | 8 | 30 | 40 |');
  });

  it('lists a re-merge entry', () => {
    const low = band('l', 20, 3, [300, 90, 300]);
    const mid = band('m', 33, 6, [400, 180, 400]);
    const midSpells = mid.ss.map((s) =>
      s.stage === 'construction' && Number(s.projectId.slice(1)) >= 3
        ? { ...s, x: 1000, outcome: 'censored' as const }
        : s
    );
    const upper = band('u', 20, 10, [400, 90, 300]);
    const high = band('h', 10, 30, [500, 270, 600]);
    const f = fitHeightTime(
      [...low.ss, ...midSpells, ...upper.ss, ...high.ss],
      [...low.hs, ...mid.hs, ...upper.hs, ...high.hs],
      CAL,
      WINDOW,
      ASOF
    );
    expect(heightTimeDiagnostics(f.model)!.merges).toContain(
      '1 to 7 into the band above (no median after merging)'
    );
    const lines = heightTimeReportExtra(outOf(f.model));
    expect(
      lines.some((l) => l.includes('1 to 7 into the band above (no median after merging)'))
    ).toBe(true);
  });

  it('says the per-band figures are not available for a hand-built model', () => {
    const lines = heightTimeReportExtra(outOf(handBuilt([10, 20])));
    expect(lines.filter((l) => /not available/.test(l))).toHaveLength(1);
    expect(lines).toContain('| 7 | 1 | 1 | 10 |');
    expect(lines).toContain('| 999 | 1 | 1 | 20 |');
  });

  it('prints the outside line', () => {
    const lines = outsideLines(heightTimeReportExtra(outOf(risingFit().model)));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('14, 18 and 24 months');
    expect(lines[0]).toContain('low, mid and high-rise');
    expect(lines[0]).toContain('tier 3');
    expect(lines[0]).toContain('nothing reads it');
  });

  it('says once when construction medians do not rise', () => {
    expect(risingLines(heightTimeReportExtra(outOf(handBuilt([20, 10]))))).toHaveLength(1);
    expect(risingLines(heightTimeReportExtra(outOf(handBuilt([20, 20]))))).toHaveLength(1);
    expect(risingLines(heightTimeReportExtra(outOf(handBuilt([10, 20]))))).toHaveLength(0);
    expect(risingLines(heightTimeReportExtra(outOf(handBuilt([20]))))).toHaveLength(0);
    expect(risingLines(heightTimeReportExtra(outOf(risingFit().model)))).toHaveLength(0);
  });

  it('prints only the unavailable and outside lines with no model', () => {
    const lines = heightTimeReportExtra({} as CalOutput);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/not available/);
    expect(lines[1]).toContain('Terner Labs');
  });
});
