import { existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import { judgedPathFor, keepJudged, readJudged, type JudgedFile } from './judged';
import {
  judgeWrong,
  pairsDigest,
  setIdentity,
  parseReading,
  readerReportLines,
  readerReport,
  readingPath,
  readReading,
  writeReading,
  type Reading,
  type ReadingPick
} from './readings';
import { SHEET_BY_BAND, selectPairs, type Pick, type PicksFile } from './select';
import { newPicksPath, writePicks } from './server';
import { SPOT_DIR } from './spot';
import { pairsFixture, scoresOf } from './test-runs';

const { pop, runs } = pairsFixture();
const scores = scoresOf(pop, runs);
const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'readings-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const setDir = tempDir();
const setFile = newPicksPath(setDir, '2026-12-18');
const set: PicksFile = {
  source: pop.source,
  detail: pop.detail,
  run: `${pop.key}-measures0-0`,
  made: '2026-12-18',
  pairs: selectPairs([runs[1]], pop, 0, { byBand: SHEET_BY_BAND }),
  picks: []
};
writePicks(setFile, set);
keepJudged({
  picksFile: setFile,
  pop,
  runs: [runs[1]],
  scores: [scores[1]],
  measuresKey: 'measures0',
  seed: 0,
  commit: 'abc'
});
const judged: JudgedFile = readJudged(judgedPathFor(setFile), set, setFile);
const wrongPairs = set.pairs.filter((p) => judgeWrong(judged, p)).map((p) => p.id);

const lines = (choose: (pair: PicksFile['pairs'][number], k: number) => string): string =>
  set.pairs.map((pair, k) => `${pair.id}: ${choose(pair, k)}`).join('\n') + '\n';
const allLeft = lines(() => 'left [shape] a reason');
const allBut = (id: string): string =>
  allLeft
    .split('\n')
    .filter((line) => !line.startsWith(`${id}:`))
    .join('\n');
const messageOf = (run: () => unknown): string => {
  try {
    run();
  } catch (e) {
    expect(e).toBeInstanceOf(CannotRun);
    return (e as Error).message;
  }
  return '';
};

const rightOn = (pair: PicksFile['pairs'][number]): 'left' | 'right' => pair.realSide;
const readingWith = (cue: string, cued: string[]): ReadingPick[] =>
  set.pairs.map((pair) => ({
    pair: pair.id,
    choice: rightOn(pair),
    cue: cued.includes(pair.id) ? cue : `other-${pair.id}`,
    reason: ''
  }));

describe('reading a reader’s file', () => {
  it('reads one line a pair with its cue and reason', () => {
    const text = 'pair-1: left [roof clutter] the left roof has boxes\n' + allBut('pair-1');
    const picks = parseReading(text, set);
    expect(picks).toHaveLength(set.pairs.length);
    expect(picks.find((p) => p.pair === 'pair-1')).toEqual({
      pair: 'pair-1',
      choice: 'left',
      cue: 'roof clutter',
      reason: 'the left roof has boxes'
    });
  });

  it('takes the picture names pair-01 as pair-1 and ignores blank lines', () => {
    const text = '\n' + allBut('pair-1') + '\npair-01: cant-tell [none] hard to say\n\n';
    expect(parseReading(text, set).find((p) => p.pair === 'pair-1')?.choice).toBe('cant-tell');
  });

  it('refuses a reading with a missing, repeated or unknown pick', () => {
    expect(messageOf(() => parseReading(allBut('pair-7'), set))).toMatch(/pair-7/);
    expect(messageOf(() => parseReading(allLeft + 'pair-2: left [x] again\n', set))).toMatch(
      /pair-2/
    );
    expect(
      messageOf(() => parseReading(allLeft.replace('pair-3: left', 'pair-3: middle'), set))
    ).toMatch(/pair-3/);
    expect(
      messageOf(() =>
        parseReading(allLeft.replace(/pair-4: (\S+) \[[^\]]*\]/, 'pair-4: $1 []'), set)
      )
    ).toMatch(/pair-4/);
    expect(messageOf(() => parseReading(allLeft + 'pair-99: left [x] y\n', set))).toMatch(
      /pair-99/
    );
    expect(messageOf(() => parseReading(allLeft + 'what is this\n', set))).toMatch(/what is this/);
  });

  it('refuses control characters and a cue or reason that is too long', () => {
    const bad = (line: string) => messageOf(() => parseReading(allBut('pair-1') + line, set));
    expect(bad('pair-1: left [shape] a\u001b[2Jb\n')).toMatch(/control/);
    expect(bad(`pair-1: left [${'c'.repeat(61)}] ok\n`)).toMatch(/pair-1/);
    expect(bad(`pair-1: left [c] ${'r'.repeat(201)}\n`)).toMatch(/pair-1/);
    expect(bad(`pair-1: left [${'c'.repeat(60)}] ${'r'.repeat(200)}\r\n`)).toBe('');
  });

  it('gives a reader nothing of the answer key in what it writes', () => {
    const picks = parseReading(allLeft, set);
    const text = JSON.stringify(picks);
    for (const pair of set.pairs) {
      expect(text).not.toContain(pair.lotId);
      expect(text).not.toContain(pair.realDigest);
    }
    expect(Object.keys(picks[0]).sort()).toEqual(['choice', 'cue', 'pair', 'reason']);
  });
});

describe('holding a reading as a file', () => {
  const reading = (reader = 'sonnet'): Reading => ({
    set: setIdentity(setFile),
    pairsDigest: pairsDigest(set),
    reader,
    model: 'claude-x',
    read: '2026-12-18T00:00:00.000Z',
    picks: parseReading(allLeft, set)
  });

  it('names the file under the spot folder by set and reader, whatever folder the set is in', () => {
    const folder = basename(setDir);
    expect(readingPath(setFile, 'sonnet')).toBe(
      join(SPOT_DIR, `${folder}-2026-12-18-building-boxes.reading-sonnet.json`)
    );
    expect(readingPath(setFile, 'sonnet', '/x')).toBe(
      join('/x', `${folder}-2026-12-18-building-boxes.reading-sonnet.json`)
    );
  });

  it('keeps readings of two sets of one name in two folders apart', () => {
    const root = tempDir();
    const make = (folder: string, seed: number): { file: string; picks: PicksFile } => {
      const file = newPicksPath(join(root, folder), '2026-12-18');
      const picks: PicksFile = {
        ...set,
        pairs: selectPairs([runs[1]], pop, seed, { byBand: SHEET_BY_BAND })
      };
      writePicks(file, picks);
      return { file, picks };
    };
    const first = make('picks', 1);
    const second = make('spot', 2);
    expect(first.picks.pairs.map((p) => p.realDigest)).not.toEqual(
      second.picks.pairs.map((p) => p.realDigest)
    );
    const dir = tempDir();
    const reading = (of: { file: string; picks: PicksFile }): Reading => ({
      set: setIdentity(of.file),
      pairsDigest: pairsDigest(of.picks),
      reader: 'sonnet',
      model: null,
      read: '2026-12-18T00:00:00.000Z',
      picks: parseReading(
        lines(() => 'left [shape] a reason'),
        of.picks
      )
    });
    const one = writeReading(first.file, reading(first), dir);
    const two = writeReading(second.file, reading(second), dir);
    expect(one).not.toBe(two);
    expect(readReading(first.file, 'sonnet', dir).set).toBe('picks/2026-12-18-building-boxes.json');
    expect(readReading(second.file, 'sonnet', dir).set).toBe('spot/2026-12-18-building-boxes.json');
    // a reading of one set is refused against the other, naming both
    expect(() => writeReading(second.file, reading(first), dir)).toThrow(
      /picks\/2026-12-18-building-boxes.json, not of spot\/2026-12-18-building-boxes.json/
    );
    renameSync(one, readingPath(second.file, 'other', dir));
    expect(() => readReading(second.file, 'other', dir)).toThrow(/not of spot\//);
  });

  it('writes once, reads back, and refuses an existing file or a bad reader name', () => {
    const dir = tempDir();
    const path = writeReading(setFile, reading(), dir);
    expect(path).toBe(readingPath(setFile, 'sonnet', dir));
    expect(readReading(setFile, 'sonnet', dir)).toEqual(reading());
    expect(() => writeReading(setFile, reading(), dir)).toThrow(CannotRun);
    expect(() => writeReading(setFile, reading('../x'), dir)).toThrow(CannotRun);
    expect(() => writeReading(setFile, reading('partner'), dir)).toThrow(CannotRun);
    expect(() => readReading(setFile, 'nobody', dir)).toThrow(CannotRun);
    expect(existsSync(join(dir, '..', 'x.json'))).toBe(false);
  });
});

describe('the reader against the judge', () => {
  it('reads the simulated row under the median of its strategy’s real rows as the judge wrong', () => {
    expect(wrongPairs.length).toBeGreaterThan(3);
    expect(wrongPairs.length).toBeLessThan(set.pairs.length);
  });

  it('names a lead given on three pairs the reader got right and the judge got wrong', () => {
    const three = wrongPairs.slice(0, 3);
    const report = readerReport(set, judged, readingWith('flat faces', three));
    expect(report.leads).toEqual([{ cue: 'flat faces', pairs: three }]);
    expect(report.cues.find((c) => c.cue === 'flat faces')?.pairs).toEqual(three);
  });

  it('groups a cue however it is cased', () => {
    const three = wrongPairs.slice(0, 3);
    const picks = readingWith('Flat faces', three);
    picks.find((p) => p.pair === three[1])!.cue = 'flat FACES';
    expect(readerReport(set, judged, picks).leads).toEqual([{ cue: 'Flat faces', pairs: three }]);
  });

  it('gives no lead for two pairs, nor for pairs the reader got wrong or the judge got right', () => {
    const two = readerReport(set, judged, readingWith('flat faces', wrongPairs.slice(0, 2)));
    expect(two.leads).toEqual([]);
    expect(two.cues.find((c) => c.cue === 'flat faces')?.pairs).toHaveLength(2);
    const flipped = readingWith('flat faces', wrongPairs.slice(0, 3)).map((p): ReadingPick => ({
      ...p,
      choice: p.choice === 'left' ? 'right' : 'left'
    }));
    expect(readerReport(set, judged, flipped).cues).toEqual([]);
    const judgeRight = set.pairs.filter((p) => !wrongPairs.includes(p.id)).map((p) => p.id);
    expect(readerReport(set, judged, readingWith('x', judgeRight.slice(0, 5))).leads).toEqual([]);
  });

  it('counts the share right, can not tell as not right', () => {
    const picks = readingWith('c', []);
    picks[0] = { ...picks[0], choice: 'cant-tell' };
    expect(readerReport(set, judged, picks)).toMatchObject({
      right: set.pairs.length - 1,
      of: set.pairs.length,
      agreement: null
    });
  });

  it('counts agreement with the partner', () => {
    const partner: Pick[] = set.pairs.map((p) => ({ pair: p.id, choice: p.realSide }));
    const same = readerReport(set, judged, readingWith('c', []), partner);
    expect(same.agreement).toEqual({ same: set.pairs.length, of: set.pairs.length });
    partner[0] = { pair: 'pair-1', choice: 'cant-tell' };
    expect(readerReport(set, judged, readingWith('c', []), partner).agreement).toEqual({
      same: set.pairs.length - 1,
      of: set.pairs.length
    });
  });

  it('prints one line each for the share right, the agreement and each lead', () => {
    const three = wrongPairs.slice(0, 3);
    const partner: Pick[] = set.pairs.map((p) => ({ pair: p.id, choice: p.realSide }));
    const report = readerReport(set, judged, readingWith('flat faces', three), partner);
    const out = readerReportLines('sonnet', report);
    expect(out[0]).toBe(`sonnet: right on ${set.pairs.length} of ${set.pairs.length} (100%)`);
    expect(out[1]).toContain(`${set.pairs.length} of ${set.pairs.length}`);
    expect(out).toContain(`lead: flat faces on ${three.join(', ')}`);
    expect(readerReportLines('x', readerReport(set, judged, readingWith('c', []))).at(-1)).toBe(
      'no lead: no cue on three pairs the reader got right and the judge got wrong'
    );
  });
});
