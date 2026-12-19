import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { StrategyRun } from '../judge/run';
import { CannotRun } from '../lib/cannot-run';
import { readJsonGz, writeJsonGz } from '../lib/gz';
import {
  judgedPathFor,
  judgedScores,
  keepJudged,
  keepRejudged,
  treeJudgedPath,
  openPicksKept,
  readJudged,
  type JudgedFile
} from './judged';
import { partnerCheck } from '../proof/checks';
import { judgedForm, massingDigest, type PicksFile } from './select';
import { openPicks, readPicks } from './server';
import { pairsFixture, scoresOf, simulatedOn } from './test-runs';

const { pop, runs } = pairsFixture();
const scores = scoresOf(pop, runs);
const MEASURES_KEY = 'measures0';
const SEED = 0;
const RUN = `${pop.key}-${MEASURES_KEY}-${SEED}`;
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const MADE = '2026-12-18';

/** A new set of picks in a folder of its own, as `pairs` makes one. */
function newSet(): { file: string; picks: PicksFile } {
  const file = join(mkdtempSync(join(tmpdir(), 'judged-')), `${MADE}-building-boxes.json`);
  const picks = openPicks({ file, pop, runs, run: RUN, made: MADE, seed: 0 });
  return { file, picks };
}

const keep = (file: string, over: { runs?: StrategyRun[]; measuresKey?: string } = {}) =>
  keepJudged({
    picksFile: file,
    pop,
    runs: over.runs ?? runs,
    scores,
    measuresKey: over.measuresKey ?? MEASURES_KEY,
    seed: SEED,
    commit: COMMIT
  });

const messageOf = (run: () => unknown): string => {
  try {
    run();
  } catch (e) {
    return (e as Error).message;
  }
  return '';
};

describe('the shapes the partner judged', () => {
  it('keeps both forms of every pair, its lot and homes, beside the picks', () => {
    const { file, picks } = newSet();
    const path = keep(file);
    expect(path).toBe(file.replace(/\.json$/, '.judged.json.gz'));
    expect(judgedPathFor(file)).toBe(path);
    const judged = readJsonGz<JudgedFile>(path);
    expect(judged.pairs).toHaveLength(40);
    for (const [k, pair] of picks.pairs.entries()) {
      const kept = judged.pairs[k];
      const b = pop.buildings.find((building) => building.id === pair.lotId)!;
      const lot = runs
        .find((r) => r.strategy === pair.strategy)!
        .lots.find((l) => l.lotId === pair.lotId)!;
      expect(kept.pair).toBe(pair.id);
      expect(kept.real).toEqual(judgedForm(b.massing));
      expect(kept.simulated).toEqual(judgedForm(lot.massing!));
      expect(massingDigest(kept.real)).toBe(pair.realDigest);
      expect(massingDigest(kept.simulated)).toBe(pair.simulatedDigest);
      expect(kept.lot).toEqual(b.lot);
      // the synthetic runs ask each lot for the roll's homes
      expect(kept.homes).toBe(b.homesRoll);
    }
  });

  it('keeps the judge it was made with: keys, seed, run, commit and the scores check 4 reads', () => {
    const { file } = newSet();
    const judged = readJsonGz<JudgedFile>(keep(file));
    expect(judged).toMatchObject({
      picks: basename(file),
      source: 'building-boxes',
      detail: pop.detail,
      populationKey: 'synthetic',
      measuresKey: 'measures0',
      seed: 0,
      run: 'synthetic-measures0-0',
      commit: COMMIT
    });
    expect(judged.scores.map((s) => s.strategy)).toEqual(['today', 'refit', 'pieces', 'parts']);
    for (const [k, kept] of judged.scores.entries()) {
      // a real and a simulated row for each of the 300 buildings, without the measures
      expect(kept.rows).toHaveLength(600);
      expect(kept.rows[0]).toEqual({
        id: pop.buildings[0].id,
        block: pop.buildings[0].lot.block,
        band: pop.buildings[0].band,
        era: pop.buildings[0].era,
        label: 0
      });
      expect(kept.scores).toEqual(Array.from(scores[k].scores));
    }
    // read back as check 4 reads them: the same rows and scores, as numbers
    const back = judgedScores(judged);
    expect(back[1].scores).toBeInstanceOf(Float64Array);
    expect(Array.from(back[1].scores)).toEqual(Array.from(scores[1].scores));
    expect(back[1].rows[1]).toMatchObject({ id: pop.buildings[0].id, label: 1 });
  });

  it('refuses when a pair no longer matches its run, naming no lot', () => {
    const { file, picks } = newSet();
    const changed = runs.map((run, index) =>
      run.strategy === 'parts'
        ? {
            ...run,
            lots: run.lots.map((l) => ({ ...l, massing: simulatedOn(l.massing!, index + 5) }))
          }
        : run
    );
    const message = messageOf(() => keep(file, { runs: changed }));
    expect(message).toBe(
      'parts: 10 of its 10 pairs no longer match its run file: ' +
        'the judged file is written only from the run files the picks were made on'
    );
    for (const pair of picks.pairs) expect(message).not.toContain(pair.lotId);
    expect(existsSync(judgedPathFor(file))).toBe(false);
  });

  it('refuses when the picks were made on runs of other measures', () => {
    const { file } = newSet();
    expect(() => keep(file, { measuresKey: 'measures1' })).toThrow(CannotRun);
    expect(messageOf(() => keep(file, { measuresKey: 'measures1' }))).toBe(
      'the picks were made on runs synthetic-measures0-0, not synthetic-measures1-0'
    );
  });

  it('never writes over a judged file', () => {
    const { file } = newSet();
    const path = keep(file);
    const before = readFileSync(path);
    expect(() => keep(file)).toThrow(`${path} is kept already: it is never written again`);
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it('is read only when every kept shape is the one the picks name', () => {
    const { file, picks } = newSet();
    const path = keep(file);
    expect(readJudged(path, picks, file).pairs).toHaveLength(40);
    const judged = readJsonGz<JudgedFile>(path);
    judged.pairs[6].simulated.columns[0].topM += 0.5;
    writeJsonGz(path, judged);
    expect(messageOf(() => readJudged(path, picks, file))).toBe(
      `pair 7's kept shapes are not the ones the picks were made on (${path})`
    );
  });

  it('writes the judged file when a set is made, and not when one is opened', () => {
    const dir = mkdtempSync(join(tmpdir(), 'judged-'));
    const file = join(dir, `${MADE}-building-boxes.json`);
    const opts = { pop, runs, scores, measuresKey: MEASURES_KEY, seed: SEED, commit: COMMIT };
    const made = openPicksKept({ ...opts, file, run: RUN, made: MADE, pairsSeed: 0 });
    expect(readJudged(judgedPathFor(file), made, file).commit).toBe(COMMIT);
    // an older set with no judged file opens and gains none
    const older = join(dir, '2026-12-17-building-boxes.json');
    writeFileSync(older, JSON.stringify(readPicks(file)));
    openPicksKept({ ...opts, file: older, run: RUN, made: MADE, pairsSeed: 0 });
    expect(existsSync(judgedPathFor(older))).toBe(false);
  });
});

describe('a set judged again under other measures', () => {
  const rescored = scores.map((score) => ({ ...score, scores: score.scores.map((v) => v / 2) }));
  const rejudge = (file: string, over: Partial<Parameters<typeof keepRejudged>[0]> = {}) =>
    keepRejudged({
      picksFile: file,
      pop,
      runs,
      scores: rescored,
      measuresKey: 'feedf00d',
      seed: SEED,
      commit: COMMIT,
      ...over
    });

  it('refuses a group: a rejudge is always the five-group score', () => {
    const { file } = newSet();
    keep(file);
    expect(() => rejudge(file, { group: 2 } as never)).toThrow(/five-group/);
    expect(existsSync(judgedPathFor(file, 'feedf00d'))).toBe(false);
  });

  it('judges a set again under other measures beside its own file', () => {
    const { file } = newSet();
    keep(file);
    const path = rejudge(file);
    expect(path).toBe(judgedPathFor(file, 'feedf00d'));
    expect(path).toBe(file.replace(/\.json$/, '.judged-feedf00d.json.gz'));
    const judged = readJudged(path, readPicks(file), file);
    expect(judged.measuresKey).toBe('feedf00d');
    expect(judged.run).toBe(`${pop.key}-feedf00d-0`);
    expect(Array.from(judged.scores[0].scores)).toEqual(Array.from(rescored[0].scores));
    expect(treeJudgedPath(file, 'feedf00d')).toBe(path);
    expect(treeJudgedPath(file, 'other')).toBe(judgedPathFor(file));
  });

  it('refuses a rejudge whose runs give other forms, or one already kept', () => {
    const { file } = newSet();
    const changed = runs.map((run, index) =>
      run.strategy === 'parts'
        ? {
            ...run,
            lots: run.lots.map((l) => ({ ...l, massing: simulatedOn(l.massing!, index + 5) }))
          }
        : run
    );
    expect(() => rejudge(file, { runs: changed })).toThrow(CannotRun);
    expect(() => rejudge(file, { seed: 3 })).toThrow(CannotRun);
    rejudge(file);
    expect(() => rejudge(file)).toThrow(/kept already/);
  });

  it('refuses a rejudged file named for other measures than it holds', () => {
    const { file, picks } = newSet();
    const path = rejudge(file);
    const wrong = judgedPathFor(file, 'badc0de0');
    writeJsonGz(wrong, readJsonGz<JudgedFile>(path));
    expect(() => readJudged(wrong, picks, file)).toThrow(CannotRun);
  });

  it("leaves the picks and the set's own judged file as they were", () => {
    const { file } = newSet();
    const own = keep(file);
    const before = [readFileSync(file), readFileSync(own)];
    rejudge(file);
    expect(readFileSync(file).equals(before[0])).toBe(true);
    expect(readFileSync(own).equals(before[1])).toBe(true);
  });

  it("refuses the set's own measures as a rejudge", () => {
    const { file } = newSet();
    expect(() => rejudge(file, { measuresKey: MEASURES_KEY })).toThrow(/own judge/);
    expect(existsSync(judgedPathFor(file, MEASURES_KEY))).toBe(false);
  });

  it('refuses a rejudged file of a one-group run', () => {
    const { file, picks } = newSet();
    const path = rejudge(file);
    const judged = readJsonGz<JudgedFile>(path);
    writeJsonGz(path, { ...judged, run: `${judged.run}-g2` });
    expect(() => readJudged(path, picks, file)).toThrow(CannotRun);
    expect(() => partnerCheck(file, { populationKey: pop.key, measuresKey: 'feedf00d' })).toThrow(
      CannotRun
    );
  });
});
