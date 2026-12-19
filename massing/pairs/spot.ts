import { rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { StrategyRun } from '../judge/run';
import { runsDirName } from '../judge/run-files';
import type { RowScores } from '../judge/score';
import { massingCacheDir } from '../lib/paths';
import { writePictures, type HtmlRenderer } from '../lib/pictures';
import type { Population } from '../population/types';
import { keepJudged, type JudgedFile } from './judged';
import { SHEET_BY_BAND, selectPairs, type PicksFile } from './select';
import { newPicksPath, pairDrawings, readPicks, writePicks } from './server';
import { picksSets } from './sets';

const dataDir = resolve(import.meta.dirname, '..', 'data');
export const SPOT_DIR: string = join(dataDir, 'spot');
const PICKS_DIR = join(dataDir, 'picks');

/** Where a set's pictures go: `<cache root>/massing/spot/<set name>`; the set names no strategy. */
export const spotPicturesDir = (setFile: string): string =>
  join(massingCacheDir(), 'spot', setFile.replace(/^.*[\\/]/, '').replace(/\.json$/, ''));

/**
 * Every pair's lot of every set in massing/data/picks and massing/data/spot: what a new set or
 * sheet leaves out, so no lot is shown twice.
 */
export function shownLots(dirs: readonly string[] = [PICKS_DIR, SPOT_DIR]): Set<string> {
  return new Set(
    dirs.flatMap((dir) => picksSets(dir).flatMap((set) => readPicks(set).pairs.map((p) => p.lotId)))
  );
}

const PAGE_STYLE =
  'body{margin:0;background:#fff;font:600 28px/1.2 system-ui,sans-serif;color:#1a1a1a}' +
  '.pair{display:grid;grid-template-columns:1fr 1fr;gap:16px;padding:16px}' +
  'figure{margin:0;border:1px solid #ccc;border-radius:4px;padding:4px}' +
  'figcaption{padding:2px 8px}' +
  'svg{display:block;width:100%;height:700px}';

/** Both drawings side by side, captioned Left and Right, nothing else on the page. */
export function pairPictureHtml(
  drawn: { real: string; simulated: string },
  realSide: 'left' | 'right'
): string {
  const [left, right] =
    realSide === 'left' ? [drawn.real, drawn.simulated] : [drawn.simulated, drawn.real];
  return (
    `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Pair</title>\n` +
    `<style>${PAGE_STYLE}</style>\n</head>\n<body>\n<div class="pair">\n` +
    `<figure>\n<figcaption>Left</figcaption>\n${left}\n</figure>\n` +
    `<figure>\n<figcaption>Right</figcaption>\n${right}\n</figure>\n</div>\n</body>\n</html>\n`
  );
}

/** 'pair-01' … in the set's order, drawn from the judged file's kept forms. */
export function spotPictures(
  picks: PicksFile,
  judged: JudgedFile,
  dir: string,
  render: HtmlRenderer
): Promise<string[]> {
  const items = picks.pairs.map((pair, k) => {
    const kept = judged.pairs[k];
    return {
      name: `pair-${String(k + 1).padStart(2, '0')}`,
      html: pairPictureHtml(pairDrawings(kept.lot, kept.real, kept.simulated), pair.realSide)
    };
  });
  return writePictures(items, dir, render);
}

/**
 * A new sheet of one strategy's run: 20 pairs by SHEET_BY_BAND, none on a lot of any earlier
 * set in the folder or in `exclude`, its judged file kept at once. Returns the set's file.
 */
export function makeSpotSheet(opts: {
  dir: string;
  pop: Population;
  run: StrategyRun;
  score: RowScores;
  measuresKey: string;
  seed: number;
  group: number | null;
  commit: string;
  made: string;
  exclude: ReadonlySet<string>;
}): string {
  const { dir, pop, run } = opts;
  const earlier = picksSets(dir);
  const exclude = new Set([
    ...opts.exclude,
    ...earlier.flatMap((set) => readPicks(set).pairs.map((p) => p.lotId))
  ]);
  const file = newPicksPath(dir, opts.made);
  const picks: PicksFile = {
    source: pop.source,
    detail: pop.detail,
    run: runsDirName(pop.key, opts.measuresKey, opts.seed, opts.group),
    made: opts.made,
    pairs: selectPairs([run], pop, earlier.length, { exclude, byBand: SHEET_BY_BAND }),
    picks: []
  };
  writePicks(file, picks);
  try {
    keepJudged({
      picksFile: file,
      pop,
      runs: [run],
      scores: [opts.score],
      measuresKey: opts.measuresKey,
      seed: opts.seed,
      group: opts.group,
      commit: opts.commit
    });
  } catch (e) {
    // no sheet without its judged file
    rmSync(file, { force: true });
    throw e;
  }
  return file;
}
