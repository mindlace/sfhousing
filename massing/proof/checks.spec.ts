import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Interval } from '../judge/bootstrap';
import type { JudgeRow } from '../judge/forest';
import { emptyGuards, type Giveaway, type StrategyScore } from '../judge/score';
import { rngFor } from '../lib/rng';
import type { MeasureId } from '../measures';
import type { BandIndex } from '../population/types';
import { syntheticPopulation } from '../test/fixtures';
import { foldsFor } from '../judge/run';
import { area, ringArea, union } from '../geom/rings';
import { CannotRun } from '../lib/cannot-run';
import { checkControl, checkDamage, checkToday, partnerCheck, proofCommand } from './checks';
import { checkPartner } from '../pairs/agreement';
import { keepJudged, keepRejudged, type JudgedFile } from '../pairs/judged';
import { readJsonGz, writeJsonGz } from '../lib/gz';
import { makeSpotSheet } from '../pairs/spot';
import { newestFinishedPicks } from '../pairs/sets';
import { openPicks } from '../pairs/server';
import { pairsFixture, scoresOf } from '../pairs/test-runs';
import { copyStrategy, pathControl, realControl, type MeshPathReading } from './control';
import { STRATEGIES } from '../strategies/registry';
import { DAMAGES, type DamageId } from './damage';

const at = (estimate: number): Interval => ({
  estimate,
  low: estimate - 0.01,
  high: estimate + 0.01,
  skipped: 0
});

/**
 * 200 pairs a band on 100 blocks, each row scored at random, except in `separated` bands where
 * every simulated row scores above every real one.
 */
function rowsAndScores(separated: BandIndex[] = []) {
  const rows: JudgeRow[] = [];
  const scores: number[] = [];
  const rng = rngFor('checks-spec');
  for (const band of [0, 1, 2, 3] as BandIndex[])
    for (let k = 0; k < 400; k++) {
      const label = (k % 2) as 0 | 1;
      rows.push({
        id: `${band}-${k}`,
        block: `${band}-${Math.floor(k / 4)}`,
        band,
        era: '1901-1945',
        label,
        x: new Float64Array(1)
      });
      scores.push(separated.includes(band) ? label + 0.5 * rng() : rng());
    }
  return { rows, scores: Float64Array.from(scores) };
}

function scoreWith(over: {
  headline?: number;
  variety?: number;
  giveaways?: MeasureId[];
  separated?: BandIndex[];
}): StrategyScore {
  const { rows, scores } = rowsAndScores(over.separated);
  const giveaways: Giveaway[] = (over.giveaways ?? []).map((measure) => ({
    measure,
    separation: 0.7,
    realMedian: 0,
    simulatedMedian: 1,
    words: measure
  }));
  return {
    strategy: 'test',
    source: 'building-boxes',
    detail: 'flat-3.1m-20m2',
    populationKey: 'synthetic',
    tellingApart: { headline: at(over.headline ?? 0.5), byBand: [0, 1, 2, 3].map(() => at(0.5)) },
    withoutSize: { headline: at(0.5), byBand: [0, 1, 2, 3].map(() => at(0.5)) },
    byEra: { '1901-1945': at(0.5), '1946-1989': at(0.5), '1990-2022': at(0.5) },
    variety: at(over.variety ?? 0.5),
    giveaways,
    sameness: { simulated: at(0), real: at(0) },
    odd: { flagged: [], of: 0 },
    guards: emptyGuards(),
    unfit: [],
    groups: [0, 1, 2, 3, 4],
    rows,
    scores
  };
}

/** A mesh path reading whose every lot is exact. */
const fairMesh = (score: StrategyScore = scoreWith({})): MeshPathReading => ({
  score,
  lots: [{ lotId: 'L0001', groundOff: 0, floorOff: 0 }]
});

describe('the proof checks', () => {
  it("passes check 1 only when the overall score is 0.45 to 0.55 and every band's 98.75% interval holds 0.5", () => {
    const path = scoreWith({});
    expect(checkControl(scoreWith({ headline: 0.5 }), path, fairMesh()).passed).toBe(true);
    expect(checkControl(scoreWith({ headline: 0.45 }), path, fairMesh()).passed).toBe(true);
    expect(checkControl(scoreWith({ headline: 0.55 }), path, fairMesh()).passed).toBe(true);
    expect(checkControl(scoreWith({ headline: 0.449 }), path, fairMesh()).passed).toBe(false);
    expect(checkControl(scoreWith({ headline: 0.551 }), path, fairMesh()).passed).toBe(false);
    // the headline holds, but one band tells every pair apart
    const banded = checkControl(scoreWith({ headline: 0.5, separated: [2] }), path, fairMesh());
    expect(banded.passed).toBe(false);
    expect(banded.check).toBe(1);
    expect(banded.lines.join('\n')).toMatch(/98\.75%/);
  });

  it('passes check 1 only when the path control reads 0.45 to 0.55 overall and in each band', () => {
    const control = scoreWith({ headline: 0.5 });
    const fair = checkControl(control, scoreWith({ headline: 0.5 }), fairMesh());
    expect(fair.passed).toBe(true);
    expect(fair.lines.join('\n')).toMatch(/path/);
    expect(checkControl(control, scoreWith({ headline: 0.56 }), fairMesh()).passed).toBe(false);
    expect(checkControl(control, scoreWith({ headline: 0.44 }), fairMesh()).passed).toBe(false);
    // the overall holds, one band gives the copies away
    const band = scoreWith({ headline: 0.5 });
    band.tellingApart.byBand[3] = at(0.57);
    const out = checkControl(control, band, fairMesh());
    expect(out.passed).toBe(false);
    expect(out.lines.join('\n')).toMatch(/path.*10,000 m² or more 0\.57/s);
  });

  it('fails check 1 when a copy gave nothing or the judge failed on one', () => {
    const control = scoreWith({ headline: 0.5 });
    const empty = scoreWith({ headline: 0.5 });
    empty.guards = { ...emptyGuards(), nothing: 1 };
    const failed = scoreWith({ headline: 0.5 });
    failed.guards = { ...emptyGuards(), invalid: 1, judgeFailures: 1 };
    const one = checkControl(control, empty, fairMesh());
    expect(one.passed).toBe(false);
    expect(one.lines.join('\n')).toMatch(/1 gave nothing/);
    expect(checkControl(control, failed, fairMesh()).passed).toBe(false);
  });

  it('fails check 1 when the mesh path keeps 2% too much floor on a lot, naming it', () => {
    const control = scoreWith({ headline: 0.5 });
    const off = fairMesh();
    off.lots = [
      { lotId: 'L0001', groundOff: 0, floorOff: 0.004 },
      { lotId: 'L0099', groundOff: 0, floorOff: -0.02 }
    ];
    const result = checkControl(control, scoreWith({}), off);
    expect(result.passed).toBe(false);
    expect(result.lines.join('\n')).toMatch(/mesh path.*L0099/s);
    expect(result.lines.join('\n')).not.toMatch(/L0001/);
    off.lots = [{ lotId: 'L0005', groundOff: 0.02, floorOff: 0 }];
    expect(checkControl(control, scoreWith({}), off).passed).toBe(false);
    expect(checkControl(control, scoreWith({}), fairMesh()).lines.join('\n')).toMatch(/mesh path/);
  });

  /** A reading of `total` lots, the first ones out by the given ground and floor shares. */
  const readingWith = (total: number, out: [number, number][]): MeshPathReading => ({
    score: scoreWith({}),
    lots: Array.from({ length: total }, (_unused, k) => ({
      lotId: `L${String(k).padStart(4, '0')}`,
      groundOff: out[k]?.[0] ?? 0,
      floorOff: out[k]?.[1] ?? 0
    }))
  });

  it('passes check 1 with 0.4% of lots out of 1%, printing each of them, most out first', () => {
    const outs: [number, number][] = [
      [0, 0.02],
      [0.05, 0],
      [0, -0.03],
      [0.015, 0.015]
    ];
    const result = checkControl(
      scoreWith({ headline: 0.5 }),
      scoreWith({}),
      readingWith(1000, outs)
    );
    expect(result.passed).toBe(true);
    const text = result.lines.join('\n');
    expect(text).toContain(
      'mesh path ground and floor within 1% of the real solids tidied twice: 4 of 1000 lots out (0.40%), ' +
        'needs at most 0.5% and none over 10%: holds'
    );
    const named = [...text.matchAll(/L\d{4}/g)].map((m) => m[0]);
    expect(named).toEqual(['L0001', 'L0002', 'L0000', 'L0003']);
  });

  it('fails check 1 with 0.6% of lots out of 1%', () => {
    const outs: [number, number][] = Array.from({ length: 6 }, () => [0, 0.02]);
    const result = checkControl(
      scoreWith({ headline: 0.5 }),
      scoreWith({}),
      readingWith(1000, outs)
    );
    expect(result.passed).toBe(false);
    expect(result.lines.join('\n')).toContain('6 of 1000 lots out (0.60%)');
  });

  it('fails check 1 when one lot is out by 11%, even among thousands', () => {
    const result = checkControl(
      scoreWith({ headline: 0.5 }),
      scoreWith({}),
      readingWith(4448, [[0, 0.11]])
    );
    expect(result.passed).toBe(false);
    expect(result.lines.join('\n')).toContain('L0000');
  });

  it('fails check 1 when a lot’s ground or floor is not a number', () => {
    const off = fairMesh();
    off.lots = [{ lotId: 'L0007', groundOff: NaN, floorOff: 0 }];
    const result = checkControl(scoreWith({ headline: 0.5 }), scoreWith({}), off);
    expect(result.passed).toBe(false);
    expect(result.lines.join('\n')).toMatch(/L0007/);
  });

  it('fails check 1 when the mesh path reads outside 0.45 to 0.55 or dropped a lot', () => {
    const control = scoreWith({ headline: 0.5 });
    expect(
      checkControl(control, scoreWith({}), fairMesh(scoreWith({ headline: 0.58 }))).passed
    ).toBe(false);
    const dropped = scoreWith({ headline: 0.5 });
    dropped.guards = { ...emptyGuards(), nothing: 2 };
    expect(checkControl(control, scoreWith({}), fairMesh(dropped)).passed).toBe(false);
  });

  it('passes check 2 at 0.90 and fails at 0.89', () => {
    expect(checkToday(scoreWith({ headline: 0.9 }))).toMatchObject({ check: 2, passed: true });
    expect(checkToday(scoreWith({ headline: 0.89 }))).toMatchObject({ check: 2, passed: false });
  });

  /** Three shares of each damage, telling apart rising and variety falling unless told. */
  function damaged(over: Partial<Record<DamageId, { variety?: number[]; top?: MeasureId[] }>>) {
    const tops: Record<DamageId, MeasureId[]> = {
      'fill-courts': ['coverage', 'wallPerArea', 'hullFill'],
      'level-roofs': ['wallPerArea', 'roofLevels', 'hullFill'],
      'push-front': ['builtRear', 'wallPerArea', 'hullFill'],
      'other-lot': ['wallPerArea', 'hullFill', 'builtMiddle'],
      'straighten-faces': ['streetFeatures', 'edgeJogs', 'coverage'],
      'clear-roofs': ['smallRoofParts', 'wallPerArea', 'hullFill'],
      'shuffle-parts': ['mirrorFit', 'wallPerArea', 'hullFill']
    };
    return Object.fromEntries(
      DAMAGES.map((id) => [
        id,
        [0, 1, 2].map((k) =>
          scoreWith({
            headline: 0.55 + 0.1 * k,
            variety: (over[id]?.variety ?? [0.4, 0.3, 0.2])[k],
            giveaways: over[id]?.top ?? tops[id]
          })
        )
      ])
    ) as Record<DamageId, StrategyScore[]>;
  }

  it('passes check 3 when spoiling more is told apart more, with variety falling', () => {
    expect(checkDamage(damaged({}))).toMatchObject({ check: 3, passed: true });
  });

  it('fails check 3 when variety does not fall as more is spoiled', () => {
    const flat = checkDamage(damaged({ 'level-roofs': { variety: [0.3, 0.3, 0.2] } }));
    expect(flat.passed).toBe(false);
    expect(flat.lines.join('\n')).toMatch(/level-roofs/);
  });

  it('fails check 3 when telling apart does not rise as more is spoiled', () => {
    const scores = damaged({});
    scores['push-front'][2].tellingApart.headline = at(0.6);
    const flat = checkDamage(scores);
    expect(flat.passed).toBe(false);
    expect(flat.lines.find((l) => l.startsWith('push-front'))).toMatch(/not rising/);
  });

  it('asks no measure of a kind of the spoiled other lot', () => {
    // none of the court, roof or street measures is among other-lot's top three
    const scores = damaged({ 'other-lot': { top: ['wallPerArea', 'hullFill', 'logLotArea'] } });
    const out = checkDamage(scores);
    expect(out.passed).toBe(true);
    expect(out.lines.find((l) => l.startsWith('other-lot'))).not.toMatch(/measure\)/);
  });

  it('needs every face measure in the top three for straighten-faces', () => {
    const both = checkDamage(
      damaged({ 'straighten-faces': { top: ['streetFeatures', 'edgeJogs', 'coverage'] } })
    );
    const one = checkDamage(
      damaged({ 'straighten-faces': { top: ['streetFeatures', 'coverage', 'hullFill'] } })
    );
    expect(both.passed).toBe(true);
    expect(one.passed).toBe(false);
    expect(one.lines.join('\n')).toMatch(/edgeJogs not in the top three/);
  });

  it('needs the small-roof-part and symmetry measures in the top three', () => {
    const roofs = checkDamage(
      damaged({ 'clear-roofs': { top: ['wallPerArea', 'hullFill', 'coverage'] } })
    );
    const mirror = checkDamage(
      damaged({ 'shuffle-parts': { top: ['wallPerArea', 'hullFill', 'coverage'] } })
    );
    expect(roofs.passed).toBe(false);
    expect(mirror.passed).toBe(false);
    expect(mirror.lines.join('\n')).toMatch(/mirrorFit not in the top three/);
  });

  it('fails check 3 when no measure of the kind is among the top three at share 1', () => {
    // a roof measure fourth does not count
    const late = checkDamage(
      damaged({ 'level-roofs': { top: ['wallPerArea', 'hullFill', 'builtMiddle', 'roofLevels'] } })
    );
    expect(late.passed).toBe(false);
  });
});

describe('the real-against-real control', () => {
  it('labels each block wholly real or wholly simulated, every building once', () => {
    const pop = syntheticPopulation();
    const control = realControl(pop);
    expect(control.rows).toHaveLength(300);
    expect(new Set(control.rows.map((r) => r.id)).size).toBe(300);
    for (const row of control.rows)
      expect(row.label).toBe(rngFor('control', row.block)() < 0.5 ? 1 : 0);
    const simulated = control.rows.filter((r) => r.label === 1).length;
    expect(simulated).toBeGreaterThan(90);
    expect(simulated).toBeLessThan(210);
  });
});

describe('the path control', () => {
  it('sends each hidden building itself down the path, from outside the registry', () => {
    const pop = syntheticPopulation();
    const copy = copyStrategy(pop);
    expect(STRATEGIES.map((s) => s.id)).not.toContain(copy.id);
    const b = pop.buildings[0];
    const out = copy.run({ lot: b.lot, homes: 1, seed: 0, library: foldsFor(pop)[0].library })!;
    expect(out.sources).toEqual([b.id]);
    const ground = out.solids.reduce((sum, s) => sum + Math.abs(ringArea(s.ring)), 0);
    expect(ground).toBeGreaterThan(0.95 * area(union(...b.massing.columns.map((c) => c.rings))));
  });

  it('scores the copies against the real buildings, a pair for each', () => {
    const pop = syntheticPopulation();
    const path = pathControl(pop);
    expect(path.strategy).toBe('real through the path');
    expect(path.rows).toHaveLength(600);
    expect(path.guards.nothing).toBe(0);
  });
});

describe('the proof command', () => {
  it('runs checks 1 to 3 when none are named, saying check 4 needs --checks 4', async () => {
    const lines: string[] = [];
    // no population in an empty cache: the line comes before the population is read
    await expect(
      proofCommand({ cacheDir: '/nonexistent-massing-cache', out: (l) => lines.push(l) })
    ).rejects.toBeInstanceOf(CannotRun);
    expect(lines).toEqual(['checks 1 to 3 run: check 4 needs --checks 4']);
  });

  it('refuses check 4 with no picks on the source', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'massing-picks-'));
    writeFileSync(join(dir, '2026-12-18-other-source.json'), '{}');
    await expect(
      proofCommand({
        cacheDir: '/nonexistent-massing-cache',
        checks: [4],
        picksDir: dir,
        out: () => {}
      })
    ).rejects.toThrow(/needs the partner's picks/);
    expect(() => newestFinishedPicks(dir, 'building-boxes')).toThrow(/needs the partner's picks/);
  });

  it('takes the newest finished set, passing over a newer one not yet picked through', () => {
    const dir = mkdtempSync(join(tmpdir(), 'massing-picks-'));
    const set = (name: string, pairs: number, picked: number): void =>
      writeFileSync(
        join(dir, name),
        JSON.stringify({
          run: 'k-m-0',
          pairs: Array.from({ length: pairs }, (_, k) => ({ id: `pair-${k + 1}` })),
          picks: Array.from({ length: picked }, (_, k) => ({ pair: `pair-${k + 1}` }))
        })
      );
    set('2026-12-17-building-boxes.json', 2, 2);
    set('2026-12-18-building-boxes.json', 2, 2);
    set('2026-12-18-2-building-boxes.json', 2, 1);
    set('2026-12-19-other.json', 2, 2);
    expect(newestFinishedPicks(dir, 'building-boxes')).toBe(
      join(dir, '2026-12-18-building-boxes.json')
    );
    const unfinished = mkdtempSync(join(tmpdir(), 'massing-picks-'));
    writeFileSync(
      join(unfinished, '2026-12-18-building-boxes.json'),
      JSON.stringify({ run: 'k-m-0', pairs: [{ id: 'pair-1' }], picks: [] })
    );
    expect(() => newestFinishedPicks(unfinished, 'building-boxes')).toThrow(/no finished set/);
  });
});

describe('check 4 and the judged file', () => {
  const { pop, runs } = pairsFixture();
  const scores = scoresOf(pop, runs);
  const RUN = `${pop.key}-measures0-0`;
  const COMMIT = 'd380ac379aaaabbbbccccddddeeeeffff00001111';
  const TREE = { populationKey: pop.key, measuresKey: 'measures0' };

  /** A finished set of picks in a folder of its own, its judged file kept beside it or not. */
  function finishedSet(kept = true) {
    const picksDir = mkdtempSync(join(tmpdir(), 'massing-picks-'));
    const file = join(picksDir, '2026-12-18-building-boxes.json');
    const picks = openPicks({ file, pop, runs, run: RUN, made: '2026-12-18', seed: 0 });
    // the partner takes the real side on odd pairs, the simulated on even ones
    picks.picks = picks.pairs.map((pair, k) => ({
      pair: pair.id,
      choice: k % 2 ? pair.realSide : pair.realSide === 'left' ? 'right' : 'left'
    }));
    writeFileSync(file, JSON.stringify(picks));
    if (kept)
      keepJudged({
        picksFile: file,
        pop,
        runs,
        scores,
        measuresKey: 'measures0',
        seed: 0,
        commit: COMMIT
      });
    return { picksDir, file, picks };
  }

  async function proofOf(picksDir: string, tree = TREE) {
    const lines: string[] = [];
    // no cache: check 4 reads nothing from it
    const code = await proofCommand({
      cacheDir: '/nonexistent-massing-cache',
      checks: [4],
      picksDir,
      tree,
      out: (l) => lines.push(l)
    });
    return { code, lines };
  }

  it('reads the judged file, never the cache, naming the judge it checked', async () => {
    const { picksDir, picks } = finishedSet();
    const { code, lines } = await proofOf(picksDir);
    expect(code).toBe(0);
    expect(lines[0]).toMatch(/^check 4 passed \(\d+\.\d s\)$/);
    expect(lines[1]).toBe('  judge: population syntheti, measures measures0, commit d380ac379');
    // the same lines as the scores the picks were made with give
    expect(lines.slice(2)).toEqual(checkPartner(picks, scores).lines.map((l) => `  ${l}`));
    expect(lines).toHaveLength(2 + 4 + 6);
  });

  it('prints the recorded lines and exits 2 when the measures have changed since', async () => {
    const { picksDir, picks } = finishedSet();
    const { code, lines } = await proofOf(picksDir, { ...TREE, measuresKey: 'measures1' });
    expect(code).toBe(2);
    expect(lines[0]).toMatch(/^check 4 passed for the judge as it was \(\d+\.\d s\)$/);
    expect(lines[1]).toBe('  judge: population syntheti, measures measures0, commit d380ac379');
    expect(lines.slice(2, -1)).toEqual(checkPartner(picks, scores).lines.map((l) => `  ${l}`));
    expect(lines[lines.length - 1]).toBe(
      'these lines are for the judge as it was (population syntheti, measures measures0); ' +
        'the current judge (population syntheti, measures measures1) has not been checked ' +
        'against these picks'
    );
  });

  it('exits 2 the same way when the population has changed since', async () => {
    const { picksDir } = finishedSet();
    const { code, lines } = await proofOf(picksDir, { ...TREE, populationKey: 'another' });
    expect(code).toBe(2);
    expect(lines[lines.length - 1]).toMatch(
      /current judge \(population another, measures measures0\)/
    );
  });

  it('cannot run with no judged file, saying how to write one, never to start another set', () => {
    const { picksDir, file } = finishedSet(false);
    const path = file.replace(/\.json$/, '.judged.json.gz');
    let message = '';
    try {
      partnerCheck(file, TREE);
    } catch (e) {
      expect(e).toBeInstanceOf(CannotRun);
      message = (e as Error).message;
    }
    expect(message).toBe(
      `check 4 reads the shapes the partner judged from ${path}, and there is none: ` +
        `npx tsx massing/cli.ts pairs keep --file ${file} writes it, from the run files ` +
        `(runs/${RUN}/) of the commit the picks were made at`
    );
    expect(message).not.toMatch(/another set|--new/);
    return expect(proofOf(picksDir)).rejects.toBeInstanceOf(CannotRun);
  });

  it('cannot run when a kept shape is not the one the picks name', () => {
    const { file, picks } = finishedSet();
    const path = file.replace(/\.json$/, '.judged.json.gz');
    const judged = readJsonGz<JudgedFile>(path);
    judged.pairs[0].real.columns[0].topM += 3;
    writeJsonGz(path, judged);
    expect(() => partnerCheck(file, TREE)).toThrow(CannotRun);
    expect(() => partnerCheck(file, TREE)).toThrow(/pair 1's kept shapes are not/);
    expect(picks.pairs).toHaveLength(40);
  });

  describe('a spot sheet is not a partner check', () => {
    const sheetIn = (group: number | null, ids = [1]) => {
      const dir = mkdtempSync(join(tmpdir(), 'massing-sheet-'));
      const file = makeSpotSheet({
        dir,
        pop,
        run: runs[ids[0]],
        score: scores[ids[0]],
        measuresKey: 'measures0',
        seed: 0,
        group,
        commit: COMMIT,
        made: '2026-12-18',
        exclude: new Set()
      });
      return { dir, file };
    };

    it('refuses a one-group sheet, saying why', () => {
      const { dir, file } = sheetIn(2);
      try {
        expect(() => partnerCheck(file, TREE)).toThrow(CannotRun);
        expect(() => partnerCheck(file, TREE)).toThrow(/fewer.*one-group/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('refuses a set of fewer than two strategies, saying why', () => {
      const { dir, file } = sheetIn(null);
      try {
        expect(() => partnerCheck(file, TREE)).toThrow(CannotRun);
        expect(() => partnerCheck(file, TREE)).toThrow(/fewer than two/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  it('checks the partner against the tree judge when its judged file is kept', () => {
    const { file } = finishedSet();
    keepRejudged({
      picksFile: file,
      pop,
      runs,
      scores,
      measuresKey: 'feedf00d',
      seed: 0,
      commit: COMMIT
    });
    const result = partnerCheck(file, { populationKey: pop.key, measuresKey: 'feedf00d' });
    expect(result.unchecked).toBeUndefined();
    expect(result.lines[0]).toMatch(/measures feedf00d/);
    // another tree's measures read the set's own file, and say so
    expect(partnerCheck(file, TREE).lines[0]).toMatch(/measures measures0/);
  });

  it('runs check 4 on the set named, not the newest', async () => {
    const older = finishedSet();
    const newer = finishedSet();
    const lines: string[] = [];
    const code = await proofCommand({
      cacheDir: '/nonexistent-massing-cache',
      checks: [4],
      picksDir: newer.picksDir,
      picksFile: older.file,
      tree: TREE,
      out: (l) => lines.push(l)
    });
    expect(code).toBe(0);
    expect(lines.join('\n')).toContain(basename(older.file));
    expect(lines[0]).toBe(`check 4 reads ${basename(older.file)}`);
  });

  it('cannot run check 4 on a set that is not there, or --file without check 4', async () => {
    const out = () => {};
    await expect(
      proofCommand({ cacheDir: '/x', checks: [4], picksFile: '/nonexistent/set.json', out })
    ).rejects.toBeInstanceOf(CannotRun);
    await expect(
      proofCommand({ cacheDir: '/x', checks: [1], picksFile: 'x.json', out })
    ).rejects.toBeInstanceOf(CannotRun);
  });
});
