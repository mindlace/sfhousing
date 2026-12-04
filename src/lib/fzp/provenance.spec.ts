import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MARKET_TERMS,
  AVERAGE_DRAWN,
  DRAW_UP_FRONT,
  PROTOTYPES,
  resolveTerms
} from '$lib/sim/finance';
import { MONEY_SOURCES } from '$lib/sim/world/score/finance';
import { PIPELINE_RECORDED } from '$lib/sim/world/rules/funding';
import { REFERENCES, RHNA_DEADLINE } from '$lib/sim/world/score/targets';
import { formatCount } from '$lib/scoreboard/format';
import { M1_TARGETS } from '$lib/scoreboard/targets';
import { cumulativeIncidence, parseCalibration } from '$lib/timelapse/model';
import { parseProjectsFile } from '$lib/timelapse/projects';
import { PATHWAYS, STAGE_ORDER } from '$lib/timelapse/types';
import type { Pathway, Stage } from '$lib/timelapse/types';
import { transitionSectionId } from './card';
import { MEASURE_SERIES, SERIES_NAME } from './chart';
import { formatDate, formatDollars } from './format';
import {
  fixtureCalibration,
  fixtureCalibrationWithoutMarket,
  tier3Calibration
} from './fixtures/calibration';
import { LIVE_MARKET, liveMarketCalibration } from './fixtures/market';
import {
  MARKET_FUNDING_SENTENCE4,
  MARKET_HOLD_SENTENCE,
  MARKET_INTRO_SENTENCE
} from './market-view';
import { PROJECTS_JSON, PROJECTS_JSON_NO_RULES } from './fixtures/projects';
import { TIMELINE_SCORE, TIMELINE_SCORE_NO_PHASING } from './fixtures/timeline-score';
import { EXIT_LABEL, TIER_LABEL, inStageLabel } from './labels';
import {
  CARS_SECTION_ID,
  EVEN_SITE_DRAW,
  MONEY_OPENING_LINES,
  NOT_SF_NOTE,
  PERMIT_WINDOW_SENTENCE,
  PHASE_GAP_SENTENCE,
  QUALITY_LOAD_FAILED,
  loadProjectsFile,
  modelSections,
  provenanceLines,
  provenanceSections,
  qualityRows,
  transitionShares,
  type ProvEntry,
  type ProvSection
} from './provenance';

/** `marketLevel` as built unless a test forces a level (spec 6: the level is stubbed). */
const forced = vi.hoisted(() => ({ level: null as 'all' | 'private' | null }));
vi.mock('$lib/sim/world/input/market', async (importOriginal) => {
  const real = await importOriginal<typeof import('$lib/sim/world/input/market')>();
  return {
    ...real,
    marketLevel: (c: Parameters<typeof real.marketLevel>[0]) => forced.level ?? real.marketLevel(c)
  };
});
afterEach(() => {
  forced.level = null;
});

const cal = fixtureCalibration();
const sections = provenanceSections(cal, TIMELINE_SCORE);

const section = (id: string, list: ProvSection[] = sections) => {
  const found = list.find((s) => s.id === id);
  if (!found) throw new Error(`no section ${id}`);
  return found;
};
const entryOf = (id: string, list: ProvSection[] = sections): ProvEntry => {
  for (const s of list) {
    const found = s.entries.find((e) => e.id === id);
    if (found) return found;
  }
  throw new Error(`no entry ${id}`);
};
const textOf = (s: ProvSection) =>
  [s.intro, s.entries.flatMap((e) => [e.title, ...e.lines, ...e.shares])]
    .flat(2)
    .concat(s.tables.flatMap((t) => [t.caption, ...t.head, ...t.rows.flat()]));

const transitions: [Pathway, Stage][] = PATHWAYS.flatMap((p) =>
  STAGE_ORDER.filter((s) => cal.transitions[p][s as Exclude<Stage, 'complete'>]).map(
    (s) => [p, s] as [Pathway, Stage]
  )
);

describe('transitionShares', () => {
  describe.each(transitions)('%s %s', (p, s) => {
    const t = cal.transitions[p][s as Exclude<Stage, 'complete'>]!;
    it('has the 12, 24 and 60 month lines from cumulativeIncidence', () => {
      const lines = transitionShares(t);
      expect(lines).toHaveLength(3);
      [12, 24, 60].forEach((k, i) => {
        const inc = cumulativeIncidence(t, k);
        const parts = [`${Math.round(100 * inc.advance)}% advanced`];
        for (const [r, v] of Object.entries(inc.exit)) {
          parts.push(`${Math.round(100 * v)}% ${EXIT_LABEL[r as keyof typeof EXIT_LABEL]}`);
        }
        expect(lines[i]).toBe(`Within ${k} months: ${parts.join(', ')}`);
      });
    });
  });

  it('reads like the spec example', () => {
    const t = cal.transitions.discretionary.entitled!;
    expect(transitionShares(t)[0]).toMatch(/^Within 12 months: \d+% advanced(, \d+% [a-z ]+)*$/);
  });
});

describe('provenanceLines', () => {
  it('lists tier label, label, method, count and window', () => {
    const t = cal.transitions.discretionary.filed!;
    const lines = provenanceLines(t.provenance);
    expect(lines.slice(0, 3)).toEqual([
      TIER_LABEL[t.provenance.tier],
      t.provenance.label,
      t.provenance.method
    ]);
    expect(lines).toContain(`based on ${t.provenance.n} records`);
    expect(lines).toContain(
      `records from ${t.provenance.window![0]} to ${t.provenance.window![1]}`
    );
  });

  it('omits the count and the window when absent', () => {
    const lines = provenanceLines({ tier: 4, label: 'L', sources: [], method: 'M' });
    expect(lines).toEqual([TIER_LABEL[4], 'L', 'M']);
  });
});

describe('provenanceSections', () => {
  it('has the sections in spec order', () => {
    expect(sections.map((s) => s.id)).toEqual([
      'src-how-to-read',
      'src-actual',
      'src-transitions',
      'src-initiation',
      'src-market',
      'src-money',
      'src-size',
      'src-revision',
      'src-pathway',
      ...(cal.cars ? ['src-cars'] : []),
      'src-targets',
      'src-multiphase'
    ]);
  });

  it('has an entry for every calibration parameter present', () => {
    const ids = sections.flatMap((s) => s.entries.map((e) => e.id));
    for (const [p, s] of transitions) expect(ids).toContain(transitionSectionId(p, s));
    for (const id of [
      'src-local-program',
      'src-initiation-model',
      'src-size-model',
      'src-revision-model',
      'src-pathway-for-new',
      'src-ppa-share',
      'src-phase-gap',
      'src-baseline'
    ]) {
      expect(ids).toContain(id);
    }
    for (const r of TIMELINE_SCORE.references) expect(ids).toContain(`src-reference-${r.id}`);
    for (const { target } of TIMELINE_SCORE.targets) {
      expect(ids).toContain(`src-target-${target.id}`);
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('shows tier label, label, method, count and window on each transition entry', () => {
    for (const [p, s] of transitions) {
      const t = cal.transitions[p][s as Exclude<Stage, 'complete'>]!;
      const entry = entryOf(transitionSectionId(p, s));
      expect(entry.lines).toEqual(expect.arrayContaining(provenanceLines(t.provenance)));
      expect(entry.prov).toBe(t.provenance);
      expect(entry.shares).toEqual(transitionShares(t));
      expect(entry.tail).toBe(t.tailProvenance);
    }
  });

  it('puts the Local Program entry after the streamlined entries', () => {
    const ids = section('src-transitions').entries.map((e) => e.id);
    const local = ids.indexOf('src-local-program');
    const lastStreamlined = ids.findLastIndex((id) => id.startsWith('src-transition-streamlined-'));
    expect(local).toBe(lastStreamlined + 1);
    expect(entryOf('src-local-program').prov).toBe(cal.streamlinedForLocalProgram);
    expect(entryOf('src-local-program').tail).toBeNull();
    expect(entryOf('src-local-program').shares).toEqual([]);
  });

  it('every permit-side transition window starts 2015-01-01', () => {
    const permitSide: Stage[] = ['permitFiled', 'permitIssued', 'construction'];
    for (const [p, s] of transitions) {
      const entry = entryOf(transitionSectionId(p, s));
      if (permitSide.includes(s)) {
        expect(entry.prov.window?.[0]).toBe('2015-01-01');
        expect(entry.lines).toContain(PERMIT_WINDOW_SENTENCE);
      } else {
        expect(entry.lines).not.toContain(PERMIT_WINDOW_SENTENCE);
      }
    }
  });

  it('puts the permit sentence after the window line', () => {
    const lines = entryOf(transitionSectionId('permitOnly', 'permitFiled')).lines;
    expect(lines.indexOf(PERMIT_WINDOW_SENTENCE)).toBeGreaterThan(
      lines.findIndex((l) => l.startsWith('records from'))
    );
  });

  it('never names 1989 or 2000 as a transition window', () => {
    for (const [p, s] of transitions) {
      expect(entryOf(transitionSectionId(p, s)).lines.join(' ')).not.toMatch(/1989|2000/);
    }
    expect(PERMIT_WINDOW_SENTENCE).not.toMatch(/1989|2000/);
  });

  it('the phase gap entry carries its sentence and its own window line when present', () => {
    expect(cal.phaseGap.provenance.window).toBeUndefined();
    const bare = entryOf('src-phase-gap');
    expect(bare.lines).toContain(PHASE_GAP_SENTENCE);
    expect(bare.lines.some((l) => l.startsWith('records from'))).toBe(false);

    const windowed = structuredClone(cal);
    windowed.phaseGap.provenance.window = ['1989-01-01', '2026-10-10'];
    const withWindow = entryOf('src-phase-gap', provenanceSections(windowed, TIMELINE_SCORE));
    expect(withWindow.lines).toContain('records from 1989-01-01 to 2026-10-10');
    expect(withWindow.lines).toContain(PHASE_GAP_SENTENCE);
  });

  it('flags tier 3 and 4 entries as research', () => {
    expect(entryOf(transitionSectionId('discretionary', 'entitled')).research).toBe(false);
    const tier3 = provenanceSections(tier3Calibration(), TIMELINE_SCORE);
    expect(entryOf(transitionSectionId('discretionary', 'entitled'), tier3).research).toBe(true);
    expect(entryOf('src-size-model').research).toBe(true);
    expect(entryOf('src-initiation-model').research).toBe(true);
    expect(NOT_SF_NOTE).toBe('Not from San Francisco records.');
  });

  it('shows the initiation intercept when there are no terms', () => {
    const [table] = section('src-initiation').tables;
    expect(cal.initiation.terms).toEqual([]);
    expect(table.rows).toEqual([[`Intercept only: −2.94`]]);
  });

  it('renders initiation terms as feature, bin and coefficient rows', () => {
    const custom = structuredClone(cal);
    custom.initiation.terms = [
      { feature: 'yearBuilt', bins: [1900, 1950, 2000], coef: [0.5, -0.25, 0] },
      { feature: 'lotAreaM2', bins: [0], coef: [1.5] },
      { feature: 'landUseClass', bins: [0, 1, 3], coef: [0.1, 0.2, 0.3] }
    ];
    const [table] = section('src-initiation', provenanceSections(custom, TIMELINE_SCORE)).tables;
    expect(table.head).toHaveLength(3);
    expect(table.rows.map((r) => r[1])).toEqual([
      'under 1950',
      '1950 to under 2000',
      '2000 or more',
      'any',
      'residential',
      'mixed',
      'pdr'
    ]);
    expect(table.rows[0][2]).toBe('0.5');
    expect(table.rows[1][2]).toBe('−0.25');
    expect(table.rows[0][0]).toBe(table.rows[1][0]);
  });

  it('describes the size of new projects by the developer’s choice', () => {
    const s = section('src-size');
    expect(s.tables).toEqual([]);
    expect(s.entries.map((e) => e.id)).toEqual(
      cal.choice
        ? ['src-size-model', 'src-size-costs', 'src-size-value', 'src-size-affordable']
        : []
    );
  });

  it('renders one revision row per stage with shrink and grow shares', () => {
    const [table] = section('src-revision').tables;
    expect(table.rows.map((r) => r[0])).toEqual(cal.revision.at.map((a) => inStageLabel(a.stage)));
    const custom = structuredClone(cal);
    custom.revision.at = [
      {
        stage: 'permitFiled',
        probability: 0.3,
        ratio: { edges: [0.5, 0.9, 1, 1.5, 2], probs: [0.2, 0.3, 0.4, 0.1] }
      }
    ];
    const [t2] = section('src-revision', provenanceSections(custom, TIMELINE_SCORE)).tables;
    // shrink: edges[j+1] <= 1 -> 0.2 + 0.3; grow: edges[j] >= 1 -> 0.4 + 0.1
    expect(t2.rows).toEqual([[inStageLabel('permitFiled'), '30%', '50%', '50%']]);
  });

  it('opens the pathway section with the Local Program rule and shows the shares', () => {
    const s = section('src-pathway');
    expect(s.intro[0]).toMatch(
      /^New projects on Local Program parcels always take the streamlined/
    );
    expect(s.intro[0]).toContain('180-day clock');
    expect(entryOf('src-pathway-for-new').prov).toBe(cal.pathwayForNew.provenance);
    expect(entryOf('src-ppa-share').prov).toBe(cal.ppaShare.provenance);
    const rows = s.tables[0].rows;
    expect(rows).toHaveLength(3);
    expect(rows[0].slice(1)).toEqual([
      `${Math.round(100 * cal.pathwayForNew.discretionary)}%`,
      `${Math.round(100 * cal.ppaShare.discretionary)}%`
    ]);
  });

  it('lists the baseline, targets and references with their sources', () => {
    expect(entryOf('src-baseline').prov).toBe(TIMELINE_SCORE.baseline.provenance);
    for (const { target } of TIMELINE_SCORE.targets) {
      const e = entryOf(`src-target-${target.id}`);
      expect(e.title).toBe(target.label);
      expect(e.prov.sources).toEqual([target.source]);
    }
    for (const r of TIMELINE_SCORE.references) {
      const e = entryOf(`src-reference-${r.id}`);
      expect(e.title).toBe(r.label);
      expect(e.prov).toBe(r.provenance);
    }
    expect(entryOf('src-reference-planning-entitlements').lines).toContain(
      'Compared with: Plan effect, approved'
    );
    expect(entryOf('src-reference-controller-2045').lines).toContain(
      'Compared with: Plan effect, completed'
    );
  });

  it("compares each reference with the chart's own series (one MEASURE_SERIES)", () => {
    for (const r of TIMELINE_SCORE.references) {
      expect(entryOf(`src-reference-${r.id}`).lines).toContain(
        `Compared with: ${SERIES_NAME[MEASURE_SERIES[r.measure]]}`
      );
    }
    expect(Object.keys(MEASURE_SERIES).sort()).toEqual([
      'completedNet',
      'planEffect.completedNetNew',
      'planEffect.entitledNew'
    ]);
  });

  it('states the twin, the N3 difference and when simulated counts start', () => {
    const text = textOf(section('src-targets')).join('\n');
    expect(text).toContain(
      "Under the old zoning a real project's resize is capped by the old height limit, so its size can differ between the two runs. That difference is a real effect of the plan, but it appears only in 'from today's pipeline', not in 'What current law added' or 'What your policy added', so that the published estimates compare like with like."
    );
    expect(text).toContain('Simulated counts start on Oct 10, 2026.');
    expect(text).toContain('same luck');
  });

  it('describes the multi-phase counts and both unenriched lists', () => {
    const s = section('src-multiphase');
    const text = textOf(s).join('\n');
    expect(text).toContain('2 multi-phase projects');
    expect(text).toContain('1 have a published Development Agreement phasing plan');
    expect(text).toContain('5 phases are scheduled');
    expect(text).toContain('3 are estimated');
    expect(s.tables.map((t) => t.caption)).toEqual([
      'Drawn as one footprint (1)',
      'Counted but not drawn (1)'
    ]);
    expect(s.tables[0].rows).toEqual([['CASE:2012-000020PRX', '120']]);
    expect(s.tables[1].rows).toEqual([['Score Only Yards', '80']]);
    expect(s.entries.map((e) => e.id)).toEqual(['src-phase-gap']);
  });

  it('omits an empty unenriched list with its heading', () => {
    const score = {
      ...TIMELINE_SCORE,
      phasing: {
        ...TIMELINE_SCORE.phasing,
        unenriched: TIMELINE_SCORE.phasing.unenriched.filter((u) => u.drawn)
      }
    };
    const s = section('src-multiphase', provenanceSections(cal, score));
    expect(s.tables.map((t) => t.caption)).toEqual(['Drawn as one footprint (1)']);
  });

  it('drops multi-phase for a score with no masters', () => {
    const ids = provenanceSections(cal, TIMELINE_SCORE_NO_PHASING).map((s) => s.id);
    expect(ids).not.toContain('src-multiphase');
    expect(ids).toContain('src-targets');
  });

  it('shows the calibration sections alone while there is no score', () => {
    const ids = provenanceSections(cal, null).map((s) => s.id);
    expect(ids).toEqual([
      'src-how-to-read',
      'src-transitions',
      'src-initiation',
      'src-market',
      'src-money',
      'src-size',
      'src-revision',
      'src-pathway',
      'src-cars'
    ]);
  });

  it('opens with the tier table', () => {
    const s = section('src-how-to-read');
    expect(s.intro).toEqual([
      'Every number the simulation uses comes from the best evidence available, and says which kind it is.'
    ]);
    expect(s.tables[0].rows.map((r) => r[1])).toEqual(
      [0, 1, 2, 3, 4].map((i) => TIER_LABEL[i as 0 | 1 | 2 | 3 | 4])
    );
  });
});

describe('the cars section (car-ownership Task 12)', () => {
  // fixture-0's car model: its parking costs are invented test data (tier 4), marked so.
  const fixtureCars = parseCalibration(
    JSON.parse(readFileSync('e2e/fixtures/data/fixture-0/scenarios/fzp/calibration.json', 'utf8'))
  ).cars!;
  const withCars = provenanceSections({ ...cal, cars: fixtureCars }, TIMELINE_SCORE);

  it('is absent without a car model', () => {
    const none = provenanceSections({ ...cal, cars: undefined }, TIMELINE_SCORE);
    expect(none.map((s) => s.id)).not.toContain(CARS_SECTION_ID);
  });

  it('follows the approval path: the model, moves, new homes and each parking figure', () => {
    const ids = withCars.map((s) => s.id);
    expect(ids.indexOf(CARS_SECTION_ID)).toBe(ids.indexOf('src-pathway') + 1);
    const c = section(CARS_SECTION_ID, withCars);
    expect(c.heading).toBe('The car model');
    expect(c.entries.map((e) => e.id)).toEqual([
      'src-cars-choice',
      'src-cars-moves',
      'src-cars-new-homes',
      ...fixtureCars.parking.provenance.map((_, k) => `src-cars-parking-${k}`)
    ]);
    expect(c.entries[0].prov).toBe(fixtureCars.choice.provenance);
    expect(c.entries[3].title).toBe(fixtureCars.parking.provenance[0].label);
    // The invented costs are tier 4: research, so the dialog says they are not SF records.
    expect(c.entries.slice(4).every((e) => e.research)).toBe(true);
  });

  it("tables the model's figures", () => {
    const [t] = section(CARS_SECTION_ID, withCars).tables;
    const cost = fixtureCars.parking.costPerSpace!;
    expect(t.head).toEqual(['Figure', 'Value']);
    expect(t.rows).toEqual([
      ['Cars of a household with 3 or more', fixtureCars.threePlusMean.toFixed(2)],
      ['Parking spaces built per space used', String(fixtureCars.parking.supplyOverUse)],
      ['Cost per podium space (2026 dollars)', formatDollars(cost.podium!)],
      ['Cost per below-grade space (2026 dollars)', formatDollars(cost.belowGrade!)],
      ['Car choices refreshed every', `${fixtureCars.refreshMonths} months`]
    ]);
  });

  it('modelSections carries it too', () => {
    const model = modelSections({ ...cal, cars: fixtureCars });
    expect(model.map((s) => s.id)).toContain(CARS_SECTION_ID);
  });
});

describe('modelSections (About, without a run)', () => {
  const model = modelSections(cal);

  it('modelSections: the sections of provenanceSections(cal, null), then Targets and published estimates', () => {
    const bare = provenanceSections(cal, null);
    expect(model.slice(0, -1)).toEqual(bare);
    expect(model.map((s) => s.id)).toEqual([...bare.map((s) => s.id), 'src-targets']);
    const targets = section('src-targets', model);
    expect(targets.heading).toBe('Targets and published estimates');
    // The same intro as the dialog's section 8, with or without a run.
    expect(targets.intro).toEqual(section('src-targets').intro);
    expect(model.map((s) => s.id)).not.toContain('src-actual');
    expect(model.map((s) => s.id)).not.toContain('src-multiphase');
  });

  it('modelSections: the targets section lists both M1 targets and all three REFERENCES entries', () => {
    const ids = section('src-targets', model).entries.map((e) => e.id);
    expect(ids).toEqual([
      ...M1_TARGETS.map((t) => `src-target-${t.id}`),
      ...REFERENCES.map((r) => `src-reference-${r.id}`)
    ]);
    expect(ids).toHaveLength(5);
    for (const t of M1_TARGETS) {
      const e = entryOf(`src-target-${t.id}`, model);
      expect(e.title).toBe(t.label);
      expect(e.prov.sources).toEqual([t.source]);
      expect(e.prov.method).toBe(
        `Target: ${formatCount(t.units)} net new homes by ${formatDate(RHNA_DEADLINE)}.`
      );
    }
    for (const r of REFERENCES) {
      const e = entryOf(`src-reference-${r.id}`, model);
      expect(e.title).toBe(r.label);
      expect(e.prov).toBe(r.provenance);
      expect(e.lines).toContain(`Compared with: ${SERIES_NAME[MEASURE_SERIES[r.measure]]}`);
    }
  });

  it('provenanceSections with a score: unchanged (the existing cases pass as they are)', () => {
    // The dialog's section 8 still reads the score's own targets and references.
    const ids = section('src-targets').entries.map((e) => e.id);
    expect(ids).toEqual([
      ...TIMELINE_SCORE.targets.map(({ target }) => `src-target-${target.id}`),
      ...TIMELINE_SCORE.references.map((r) => `src-reference-${r.id}`)
    ]);
  });
});

describe('qualityRows', () => {
  const dropped: string[] = [];
  const file = parseProjectsFile(PROJECTS_JSON, {
    onInvalid: (path) => dropped.push(path)
  });

  it('drops the invalid project without throwing', () => {
    expect(dropped).toEqual(['projects[3].id']);
    expect(file.projects).toHaveLength(3);
  });

  it('has a row per rule in id order with project counts', () => {
    const rows = qualityRows(file);
    expect(rows.map((r) => r.id)).toEqual([
      'pr.date.valid-range',
      'pr.pipeline.status-date-linked',
      'pr.stages.forward-clamp'
    ]);
    expect(rows.find((r) => r.id === 'pr.stages.forward-clamp')!.count).toBe(2);
    // The dropped project carried status-date-linked too: it is not counted.
    expect(rows.find((r) => r.id === 'pr.pipeline.status-date-linked')!.count).toBe(1);
    expect(rows[0].label).toBe('A date outside 1970 to the snapshot day was treated as missing');
  });

  it('shows valueTier when set, else the rule tier', () => {
    const rows = qualityRows(file);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId['pr.pipeline.status-date-linked'].tierLabel).toBe('San Francisco project records');
    expect(byId['pr.pipeline.status-date-linked'].research).toBe(false);
    expect(byId['pr.stages.forward-clamp'].tierLabel).toBe(TIER_LABEL[2]);
    expect(byId['pr.date.valid-range'].tierLabel).toBe('Assumption, not data');
    expect(byId['pr.date.valid-range'].research).toBe(true);
  });

  it('is empty when no rule fired', () => {
    expect(qualityRows(parseProjectsFile(PROJECTS_JSON_NO_RULES))).toEqual([]);
  });
});

describe('loadProjectsFile', () => {
  const ok = (body: unknown) =>
    (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;

  it('fetches, parses and drops invalid projects', async () => {
    const calls: string[] = [];
    const fetchFn = (async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify(PROJECTS_JSON), { status: 200 });
    }) as unknown as typeof fetch;
    const file = await loadProjectsFile('/data/v/scenarios/fzp/projects.json', fetchFn);
    expect(calls).toEqual(['/data/v/scenarios/fzp/projects.json']);
    expect(file.projects.map((p) => p.id)).toEqual([
      'BP:2024-0001',
      'BP:2024-0002',
      'BP:2024-0003'
    ]);
  });

  it('rejects when the fetch rejects', async () => {
    const fetchFn = (async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch;
    await expect(loadProjectsFile('/x', fetchFn)).rejects.toThrow('offline');
  });

  it('rejects on a non-ok response', async () => {
    const fetchFn = (async () => new Response('nope', { status: 404 })) as unknown as typeof fetch;
    await expect(loadProjectsFile('/x', fetchFn)).rejects.toThrow();
  });

  it('rejects on a file-level violation', async () => {
    const bad = { ...(PROJECTS_JSON as object), schema: 2 };
    await expect(loadProjectsFile('/x', ok(bad))).rejects.toThrow(/schema/);
  });

  it('has the failure copy', () => {
    expect(QUALITY_LOAD_FAILED).toBe("The list of data checks couldn't be loaded.");
  });
});

/** provenance.ts's two-decimal log-odds text, U+2212 for negatives. */
const coefText = (x: number): string => {
  const r = Number(x.toFixed(2));
  return (r < 0 ? '\u2212' : '') + String(Math.abs(r));
};

describe("today's market", () => {
  const live = liveMarketCalibration();
  const liveSections = provenanceSections(live, TIMELINE_SCORE);

  it('adds the initiation intro and the src-market section right after it', () => {
    expect(section('src-initiation', liveSections).intro).toEqual([MARKET_INTRO_SENTENCE]);
    const ids = liveSections.map((s) => s.id);
    expect(ids[ids.indexOf('src-initiation') + 1]).toBe('src-market');
    const m = section('src-market', liveSections);
    expect(m.heading).toBe("Today's market");
    expect(m.intro).toEqual([MARKET_HOLD_SENTENCE]);
    expect(m.tables).toEqual([]);
    expect(m.entries.map((e) => e.id)).toEqual(['src-market-today', 'src-market-slope']);
  });

  it('states both levels and the cross-check as lines of one non-research entry', () => {
    const e = entryOf('src-market-today', liveSections);
    expect(e.title).toBe("Today's level");
    expect(e.research).toBe(false);
    expect(e.lines).toContain(TIER_LABEL[2]);
    const all = e.lines.find((l) =>
      l.startsWith('All starts: 52% of the average (log-odds −0.64)')
    );
    expect(
      all?.endsWith(
        "Not in force: today's public funding is modelled, so private starts run at their own level."
      )
    ).toBe(true);
    const privText = coefText(LIVE_MARKET.today.private);
    expect(e.lines).toContain(
      `Private starts only: 47% of the average (log-odds ${privText}). In force.`
    );
    expect(privText).toBe('−0.75');
    expect(e.lines).toContain(
      "Cross-check, not used: the Controller's development model, on its cost and price indices, puts today's odds at 27% of the 2007 to 2025 average (research or literature, tier 3)."
    );
    expect(e.lines).not.toContain(NOT_SF_NOTE);
  });

  it('adds nothing without a market', () => {
    const bare = provenanceSections(fixtureCalibrationWithoutMarket(), TIMELINE_SCORE);
    expect(section('src-initiation', bare).intro).toEqual([]);
    expect(bare.some((s) => s.id === 'src-market')).toBe(false);
  });
});

describe("today's market, Release 2 (funding-ui 4.12)", () => {
  const live = liveMarketCalibration();
  const ALL_OFF =
    "Not in force: today's public funding is modelled, so private starts run at their own level.";
  const PRIVATE_OFF =
    'Not in force: this data has no public funding, so every start runs at one level.';

  it('private: src-market has the Release 2 all-starts line and the slope entry with cross-checks as after lines', () => {
    const list = provenanceSections(live, TIMELINE_SCORE);
    const today = entryOf('src-market-today', list);
    expect(today.lines).toContain(
      `All starts: 52% of the average (log-odds ${coefText(LIVE_MARKET.today.all)}). ${ALL_OFF}`
    );
    expect(today.lines).toContain(
      `Private starts only: 47% of the average (log-odds ${coefText(LIVE_MARKET.today.private)}). In force.`
    );
    const slope = entryOf('src-market-slope', list);
    expect(slope.title).toBe("How strongly money moves a private project's odds");
    expect(slope.prov).toBe(live.market!.slope.provenance);
    expect(slope.research).toBe(false);
    expect(slope.lines.slice(-2)).toEqual([
      "Closing a typical private project's whole uncovered cost returns its odds to the 2007 to 2025 average.",
      "Cross-checks, not used: the Controller's cost coefficient gives −1.23, its price coefficient 2.5, as a log-odds shift per 100% of construction cost (research or literature, tier 3)."
    ]);
    const m = section('src-market', list);
    for (const e of m.entries) expect(e.title).not.toContain('Cross-check');
    expect(textOf(m)).not.toContain(NOT_SF_NOTE);
    expect(list.filter((s) => s.id.startsWith('src-market'))).toHaveLength(1);
  });

  it("private: Today's level says today's public funding is in every run, after the in-force line", () => {
    expect(MARKET_FUNDING_SENTENCE4).toBe(
      "Today's public funding is part of every run, including the comparison with current law, " +
        'and the 100% affordable homes it pays for start because of it, so nothing is counted twice; ' +
        'the comparison shows what your changes add.'
    );
    const lines = entryOf('src-market-today', provenanceSections(live, TIMELINE_SCORE)).lines;
    const at = lines.indexOf(MARKET_FUNDING_SENTENCE4);
    expect(at).toBeGreaterThan(0);
    expect(lines[at - 1]).toBe(
      `Private starts only: 47% of the average (log-odds ${coefText(LIVE_MARKET.today.private)}). In force.`
    );
    expect(lines.filter((l) => l === MARKET_FUNDING_SENTENCE4)).toHaveLength(1);
  });

  it("all: no public funding is modelled, so Today's level does not say it is in every run", () => {
    forced.level = 'all';
    const lines = entryOf('src-market-today', provenanceSections(live, TIMELINE_SCORE)).lines;
    expect(lines).not.toContain(MARKET_FUNDING_SENTENCE4);
  });

  it('all with baselineFunding stubbed off: Release 1 section with the R-P5 private line and no slope entry', () => {
    forced.level = 'all';
    expect(live.baselineFunding).toBeDefined();
    const list = provenanceSections(live, TIMELINE_SCORE);
    expect(list.filter((s) => s.id.startsWith('src-market'))).toHaveLength(1);
    const m = section('src-market', list);
    expect(m.heading).toBe("Today's market");
    expect(m.intro).toEqual([MARKET_HOLD_SENTENCE]);
    expect(m.entries.map((e) => e.id)).toEqual(['src-market-today']);
    const today = m.entries[0];
    expect(today.lines.slice(-3)).toEqual([
      `All starts: 52% of the average (log-odds ${coefText(LIVE_MARKET.today.all)}). In force.`,
      `Private starts only: 47% of the average (log-odds ${coefText(LIVE_MARKET.today.private)}). ${PRIVATE_OFF}`,
      "Cross-check, not used: the Controller's development model, on its cost and price indices, puts today's odds at 27% of the 2007 to 2025 average (research or literature, tier 3)."
    ]);
  });
});

/** A sourced term's provenance; a test reading an unsourced one fails. */
const provOf = (t: (typeof MARKET_TERMS)[keyof typeof MARKET_TERMS]) => {
  if (!('provenance' in t)) throw new Error('unsourced term');
  return t.provenance;
};

describe('Public money (funding-ui 4.12)', () => {
  const live = liveMarketCalibration();
  const money = (terms = resolveTerms(), c = live) =>
    section('src-money', provenanceSections(c, TIMELINE_SCORE, terms));

  it('src-money present with market and baselineFunding, absent without', () => {
    const ids = provenanceSections(live, TIMELINE_SCORE).map((s) => s.id);
    expect(ids[ids.indexOf('src-market') + 1]).toBe('src-money');
    expect(money().heading).toBe('Public money');
    const noFunding = structuredClone(live);
    delete noFunding.baselineFunding;
    expect(provenanceSections(noFunding, TIMELINE_SCORE).some((s) => s.id === 'src-money')).toBe(
      false
    );
    expect(
      provenanceSections(fixtureCalibrationWithoutMarket(), TIMELINE_SCORE).some(
        (s) => s.id === 'src-money'
      )
    ).toBe(false);
  });

  it('src-money contains PIPELINE_RECORDED, the R11 assumption, the tier sentence and a typed term as custom', () => {
    const s = money(resolveTerms(undefined, { constructionRate: 0.07 }));
    const text = textOf(s);
    // PIPELINE_RECORDED in the engine's own words, first of MONEY_SOURCES.
    const pipeline = entryOf('src-money-pipeline', [s]);
    expect(pipeline.prov).toBe(PIPELINE_RECORDED);
    expect(pipeline.lines).toContain(PIPELINE_RECORDED.method);
    for (const p of MONEY_SOURCES) expect(s.entries.some((e) => e.prov === p)).toBe(true);
    // R11.
    expect(DRAW_UP_FRONT.value).toBe(0.1);
    expect(AVERAGE_DRAWN.value).toBe(0.55);
    expect(text).toContain(
      "Assumption: 10% of a construction loan drawn at the start, the rest evenly over construction, so a loan's or a guarantee's saving is counted on 55% of it."
    );
    // The fixed sentences (money-page U1).
    expect(s.intro.slice(0, 3)).toEqual([...MONEY_OPENING_LINES]);
    // A typed term is listed as custom and its sourced entry is not shown.
    expect(s.intro).toContain('Construction loan rate: your value (custom, not sourced)');
    expect(s.entries.some((e) => e.id === 'src-money-term-constructionRate')).toBe(false);
    expect(s.entries.some((e) => e.prov === provOf(MARKET_TERMS.constructionRate))).toBe(false);
    // An unsourced term, untyped, by its reason.
    const g = MARKET_TERMS.guaranteeRateCut;
    expect('reason' in g).toBe(true);
    if ('reason' in g) expect(s.intro).toContain(`No sourced value: ${g.reason}`);
    // Untyped sourced terms keep their entries.
    expect(s.entries.some((e) => e.prov === provOf(MARKET_TERMS.requiredReturn))).toBe(true);
    // The other sources of 4.12.
    for (const p of live.baselineFunding!.provenance) {
      expect(s.entries.some((e) => e.prov === p)).toBe(true);
    }
    expect(live.affordableRoutes).toBeUndefined();
    expect(text).not.toContain('How fully funded affordable projects are approved');
    expect(text.some((l) => l.startsWith('What a building is short'))).toBe(true);
    expect(text.some((l) => l.startsWith('Loan and guarantee terms'))).toBe(true);
  });

  it("titles the pools' entries, the programmes' and the state group's last", () => {
    const c = structuredClone(live);
    const bf = c.baselineFunding!;
    const n = bf.pools.length;
    bf.provenance = [...bf.provenance.slice(0, n + 1), { ...bf.provenance[n] }];
    const s = money(resolveTerms(), c);
    const title = (i: number) => s.entries.find((e) => e.id === `src-money-baseline-${i}`)?.title;
    expect(title(0)).toBe(`Today's funding: ${bf.pools[0].label}`);
    expect(title(n)).toBe("Today's funding: income levels and sizes");
    expect(title(n + 1)).toBe("Today's funding: state money");
  });

  it('a typed guarantee rate cut replaces its no-sourced-value line', () => {
    const s = money(resolveTerms(undefined, { guaranteeRateCut: 0.01 }));
    expect(s.intro).toContain('Guarantee rate cut: your value (custom, not sourced)');
    expect(s.intro.some((l) => l.startsWith('No sourced value'))).toBe(false);
  });

  it('src-money tier 3 and 4 entries are research', () => {
    const s = money();
    expect(s.entries.length).toBeGreaterThan(10);
    for (const e of s.entries) expect(e.research, e.id).toBe(e.prov.tier >= 3);
    expect(entryOf('src-money-pipeline', [s]).research).toBe(false);
    expect(s.entries.some((e) => e.id === 'src-money-displacement')).toBe(false);
    expect(s.entries.some((e) => e.prov.tier < 3 && !e.research)).toBe(true);
    expect(new Set(s.entries.map((e) => e.id)).size).toBe(s.entries.length);
  });

  it('no line on what is lost when a funded project stops; a typed loss on exit is still listed', () => {
    expect(textOf(money()).some((l) => /counted as lost/.test(l))).toBe(false);
    expect(money(resolveTerms(undefined, { lossOnExit: 0.5 })).intro).toContain(
      'Loss on exit: your value (custom, not sourced)'
    );
  });
});

describe('Public money on the mini calibration (money-page)', () => {
  const mini = parseCalibration(
    JSON.parse(
      readFileSync('pipeline/test/fixtures/mini/golden/scenarios/fzp/calibration.json', 'utf8')
    )
  );
  const money = (c = mini) => section('src-money', provenanceSections(c, TIMELINE_SCORE));
  const NEW_ENTRY = /^src-money-(affordable|round|setting)-/;
  /** What About must not say (money-page sec-tests). */
  const UNSAID = [
    /outside the (pools|sources)/i,
    /taken as funded/i,
    /keeps the offer/i,
    /partly funded/i,
    /(add|added) for (them|smaller|private)/i,
    /reach(es)? (them|smaller|private)/i,
    /reach their size/i,
    /smaller projects/i,
    /homes or more/i
  ];

  it('opens with the three lines, in order', () => {
    expect(MONEY_OPENING_LINES).toEqual([
      "A project the City backs gets the City's money once the City's sources hold its gap.",
      'State and federal money is won in rounds, at the odds on record.',
      'Construction waits for the bond and credit award.'
    ]);
    expect(money().intro.slice(0, 3)).toEqual([...MONEY_OPENING_LINES]);
  });

  it('the pipeline entry: its title, the recorded text, tier 0 and two sources', () => {
    const e = entryOf('src-money-pipeline', [money()]);
    expect(e.title).toBe('Projects already in the pipeline');
    expect(e.prov).toBe(PIPELINE_RECORDED);
    expect(e.prov.tier).toBe(0);
    expect(e.lines).toContain(
      "Each new 100% affordable project on the City's list loads at its recorded stage. City money committed to it and not yet spent is held in the City's sources from the first day, and its State awards load as recorded. Money it took before the data date is on its card and in no total."
    );
    expect(e.prov.sources.map((x) => x.url)).toEqual([
      'https://data.sf.gov/d/aaxw-2cb8',
      'https://api.sf.gov/documents/61647/2026_Q1Q2_BOS_Pipeline_Report.pdf'
    ]);
  });

  it("one entry per value of the affordable model, in C1's order after the baseline's, each with its own provenance", () => {
    const s = money();
    const a = mini.affordable!;
    const want: [string, string, unknown][] = [
      [
        'closingDays',
        'Affordable projects: days from the bond award to construction',
        a.closingDays
      ],
      ['predevelopmentPerHome', "The City's predevelopment loan per home", a.predevelopmentPerHome],
      ['acquisitionPerHome', 'What the City pays for a site, per home', a.acquisitionPerHome],
      ['gapPerHome', "The City's whole part per home", a.gapPerHome],
      ['yearsToConstruction', 'Years from a site to construction', a.yearsToConstruction],
      ['call', "The homes on a City call's site", a.call],
      ['siteDraw', 'Which lots a City call buys', null],
      ['own', "Sponsors' own projects", a.own],
      ['phaseGap', "Time between a site's affordable phases", a.phaseGap]
    ];
    const ids = s.entries.map((e) => e.id);
    const lastBaseline = ids.findLastIndex((id) => id.startsWith('src-money-baseline-'));
    expect(ids.slice(lastBaseline + 1, lastBaseline + 1 + want.length)).toEqual(
      want.map(([k]) => `src-money-affordable-${k}`)
    );
    for (const [k, title, v] of want) {
      const e = entryOf(`src-money-affordable-${k}`, [s]);
      expect(e.title).toBe(title);
      if (v) expect(e.prov).toBe((v as { provenance: unknown }).provenance);
    }
    // The mini site draw is null: listed with the page's own tier 4 provenance.
    expect(a.siteDraw).toBeNull();
    const draw = entryOf('src-money-affordable-siteDraw', [s]);
    expect(draw.prov).toBe(EVEN_SITE_DRAW);
    expect(draw.prov.tier).toBe(4);
    expect(draw.lines.slice(1, 3)).toEqual([
      'An even draw among the lots a call admits',
      'Too few bought lots are on record to fit one.'
    ]);
    expect(draw.research).toBe(true);
  });

  it("a stage table is listed first, titled by the stage's name", () => {
    const c = structuredClone(mini);
    const t = cal.transitions.discretionary.filed!;
    c.affordable!.transitions = { filed: t };
    const s = money(c);
    const ids = s.entries.map((e) => e.id);
    const at = ids.indexOf('src-money-affordable-stage-filed');
    expect(ids[at + 1]).toBe('src-money-affordable-closingDays');
    const e = s.entries[at];
    expect(e.title).toBe(`Affordable projects: time at ${inStageLabel('filed')}`);
    expect(e.prov).toBe(t.provenance);
  });

  it('one entry per round programme with its won line, none of that line riding behind', () => {
    const s = money();
    const programmes = mini.rounds!.programmes;
    expect(programmes.some((p) => p.rides?.how === 'behind')).toBe(true);
    expect(programmes.some((p) => p.rides?.how === 'with')).toBe(true);
    for (const p of programmes) {
      const e = entryOf(`src-money-round-${p.pool}`, [s]);
      expect(e.title).toBe(`Rounds: ${p.label}`);
      expect(e.prov).toBe(p.provenance);
      const won = `San Francisco won ${p.odds.awarded} of ${p.odds.decided}.`;
      if (p.rides?.how === 'behind') {
        expect(e.lines.some((l) => l.startsWith('San Francisco won'))).toBe(false);
      } else expect(e.lines.at(-1)).toBe(won);
    }
    expect(entryOf('src-money-round-federal-tax-credits', [s]).lines.at(-1)).toBe(
      'San Francisco won 7 of 11.'
    );
  });

  it('one entry per round setting', () => {
    const s = money();
    for (const x of mini.rounds!.settings.list) {
      const e = entryOf(`src-money-setting-${x.id}`, [s]);
      expect(e.title).toBe(`Round odds: ${x.label}`);
      expect(e.prov).toBe(x.provenance);
    }
  });

  it('a calibration with no affordable and no rounds lists none of them', () => {
    const c = structuredClone(mini);
    delete c.affordable;
    delete c.rounds;
    const s = money(c);
    expect(s.entries.filter((e) => NEW_ENTRY.test(e.id))).toEqual([]);
    expect(s.intro.slice(0, 3)).toEqual([...MONEY_OPENING_LINES]);
    expect(money().entries.filter((e) => NEW_ENTRY.test(e.id)).length).toBe(
      9 + mini.rounds!.programmes.length + mini.rounds!.settings.list.length
    );
  });

  it("the prototypes' entries name a building, not a private one", () => {
    const titles = money().entries.map((e) => e.title);
    expect(titles.filter((t) => t.startsWith('What a building is short')).length).toBe(
      PROTOTYPES.length + 2
    );
    expect(titles.some((t) => /private building/i.test(t))).toBe(false);
  });

  it('says nothing of the pipeline funded outside the sources, a kept offer, or added programmes reaching private or smaller projects', () => {
    for (const s of [
      money(),
      section('src-money', provenanceSections(liveMarketCalibration(), TIMELINE_SCORE))
    ]) {
      for (const l of textOf(s)) {
        for (const re of UNSAID) expect(l, l).not.toMatch(re);
      }
    }
  });
});
