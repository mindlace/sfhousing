import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readJsonGz } from '../lib/gz';
import { judgedPathFor, readJudged, type JudgedFile } from './judged';
import { pairDrawings, readPicks } from './server';
import { SHEET_BY_BAND } from './select';
import { pairPictureHtml, shownLots, spotPictures, makeSpotSheet, SPOT_DIR } from './spot';
import { pairsFixture, scoresOf } from './test-runs';

const { pop, runs } = pairsFixture();
const scores = scoresOf(pop, runs);
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const made = '2026-12-18';

const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'spot-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sheetOpts = (dir: string, exclude: ReadonlySet<string> = new Set()) => ({
  dir,
  pop,
  run: runs[1],
  score: scores[1],
  measuresKey: 'measures0',
  seed: 0,
  group: null,
  commit: COMMIT,
  made,
  exclude
});

describe('the spot sheet pictures', () => {
  it('writes a picture page with two drawings and no name, lot or answer', () => {
    const html = pairPictureHtml(
      { real: '<svg id="r"></svg>', simulated: '<svg id="s"></svg>' },
      'right'
    );
    expect(html.indexOf('id="s"')).toBeLessThan(html.indexOf('id="r"'));
    expect(html).not.toMatch(/real|simulated|refit|today|\d{7}/i);
  });

  it('puts the real drawing left when the real side is left', () => {
    const html = pairPictureHtml(
      { real: '<svg id="r"></svg>', simulated: '<svg id="s"></svg>' },
      'left'
    );
    expect(html.indexOf('id="r"')).toBeLessThan(html.indexOf('id="s"'));
    expect(html).toContain('Left');
    expect(html).toContain('Right');
  });

  it('writes numbered pictures through the renderer', async () => {
    const dir = tempDir();
    const set = makeSpotSheet(sheetOpts(dir));
    const picks = readPicks(set);
    const judged = readJudged(judgedPathFor(set), picks, set);
    const seen: string[] = [];
    const out = join(dir, 'pictures');
    const paths = await spotPictures(
      picks,
      judged,
      out,
      async (html) => (seen.push(html), new Uint8Array([1]))
    );
    expect(paths.map((p) => basename(p))).toEqual(
      picks.pairs.map((_, k) => `pair-${String(k + 1).padStart(2, '0')}.png`)
    );
    expect(seen).toHaveLength(picks.pairs.length);
    expect(readFileSync(paths[0])).toEqual(Buffer.from([1]));
  });

  it('gives a reader nothing that says which side is real or which strategy made the other', async () => {
    const dir = tempDir();
    const set = makeSpotSheet(sheetOpts(dir));
    const picks = readPicks(set);
    const judged = readJudged(judgedPathFor(set), picks, set);
    const seen: string[] = [];
    const paths = await spotPictures(
      picks,
      judged,
      join(dir, 'pictures'),
      async (html) => (seen.push(html), new Uint8Array([1]))
    );
    const forbidden = [
      ...picks.pairs.flatMap((p) => [p.lotId, p.strategy, p.realDigest, p.simulatedDigest]),
      'real',
      'simulated',
      'refit'
    ];
    for (const html of seen) for (const word of forbidden) expect(html).not.toContain(word);
    for (const path of paths) expect(path).not.toMatch(/refit|today|\d{7}/);
    // the drawings are the page's: the real drawing sits on the real side
    const first = picks.pairs[0];
    const kept = judged.pairs[0];
    const drawn = pairDrawings(kept.lot, kept.real, kept.simulated);
    const left = seen[0].indexOf(first.realSide === 'left' ? drawn.real : drawn.simulated);
    const right = seen[0].indexOf(first.realSide === 'left' ? drawn.simulated : drawn.real);
    expect(left).toBeGreaterThan(-1);
    expect(left).toBeLessThan(right);
  });
});

describe('making a spot sheet', () => {
  it('makes a sheet that leaves out earlier lots and keeps its judged file', () => {
    const earlier = selectEarlier();
    const dir = tempDir();
    const set = makeSpotSheet(sheetOpts(dir, new Set(earlier)));
    expect(existsSync(judgedPathFor(set))).toBe(true);
    const picks = readPicks(set);
    expect(picks.pairs.some((p) => earlier.includes(p.lotId))).toBe(false);
    expect(picks.pairs).toHaveLength(20);
    expect(picks.pairs.every((p) => p.strategy === 'refit')).toBe(true);
    const bands = [1, 2, 3].map((band) => picks.pairs.filter((p) => p.band === band).length);
    expect(bands).toEqual(SHEET_BY_BAND.map((b) => b.count));
    const judged = readJsonGz<JudgedFile>(judgedPathFor(set));
    expect(judged.pairs).toHaveLength(20);
    // the set's name names no strategy
    expect(basename(set)).not.toMatch(/refit/);
  });

  it('leaves out the lots of the sheets already in its folder', () => {
    const dir = tempDir();
    const first = makeSpotSheet(sheetOpts(dir));
    const second = makeSpotSheet(sheetOpts(dir));
    expect(second).not.toBe(first);
    const used = new Set(readPicks(first).pairs.map((p) => p.lotId));
    expect(readPicks(second).pairs.some((p) => used.has(p.lotId))).toBe(false);
  });
});

describe('the lots already shown', () => {
  it('holds every lot of the first 40 pairs and of every sheet in the folders', () => {
    const first = readPicks(
      resolve(import.meta.dirname, '../data/picks/2026-12-18-building-boxes.json')
    );
    const shown = shownLots();
    expect(first.pairs).toHaveLength(40);
    for (const pair of first.pairs) expect(shown.has(pair.lotId)).toBe(true);
    expect(SPOT_DIR).toMatch(/massing\/data\/spot$/);
    const dir = tempDir();
    expect(shownLots([dir]).size).toBe(0);
    const sheet = readPicks(makeSpotSheet(sheetOpts(dir)));
    expect(shownLots([dir])).toEqual(new Set(sheet.pairs.map((p) => p.lotId)));
  });

  it('leaves nothing behind when the judged file cannot be kept', () => {
    const dir = tempDir();
    const wrong = { ...scores[1], populationKey: 'another' };
    expect(() => makeSpotSheet({ ...sheetOpts(dir), score: wrong })).toThrow(/score is not/);
    expect(readdirSync(dir)).toEqual([]);
  });
});

function selectEarlier(): string[] {
  return pop.buildings
    .filter((b) => b.band >= 1)
    .slice(0, 30)
    .map((b) => b.id);
}
