import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Runs } from '../score/score';
import { theRecord } from '../record/sites';
import { HOMES_FAMILIES } from '../commands/selftest';
import { measure } from '../measures';
import {
  guessCode,
  keptGuesses,
  makeGuesses,
  MARKET_FILES,
  paceTerms,
  workTerms
} from './readings';

const FILES: Record<string, string> = {
  'replay/measures/one.ts': "import { a } from '../lib/a';",
  'replay/measures/one.spec.ts': "import { b } from '../lib/unread';",
  'replay/guesses/two.ts': "import type { c } from '../score/c';",
  'replay/lib/a.ts': "import { d } from './d';",
  'replay/lib/d.ts': '',
  'replay/lib/unread.ts': '',
  'replay/score/c.ts': '',
  ...Object.fromEntries(MARKET_FILES.map((path) => [path, 'x']))
};

const MADE: Runs[] = [
  {
    id: 'record-years',
    cells: new Map([
      ['b|2005', [1, null]],
      ['a|1', [2, 3]]
    ]),
    cannotSay: ['floor-area']
  },
  { id: 'pace-model', cells: new Map(), cannotSay: [] }
];

let root: string;
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'replay-guesses-'));
  vi.stubEnv('SFH_CACHE_DIR', join(root, 'cache'));
  for (const [path, text] of Object.entries(FILES)) write(path, text);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('the kept guesses', () => {
  const make = vi.fn(() => MADE);
  const kept = (recordKey = 'r', seeds = [1, 2]) =>
    keptGuesses({ repoRoot: root, codeRoot: root, recordKey, seeds, make });
  beforeEach(() => make.mockClear());

  it('covers the measures, the guesses and whatever they import', () => {
    expect(guessCode(root)).toEqual([
      'replay/guesses/two.ts',
      'replay/lib/a.ts',
      'replay/lib/d.ts',
      'replay/measures/one.ts',
      'replay/score/c.ts'
    ]);
  });

  it('covers the market and its readers in the repository', () => {
    const files = guessCode(resolve(import.meta.dirname, '../..'));
    for (const file of ['replay/market/recorded.ts', 'replay/market/series.ts'])
      expect(files).toContain(file);
    // lock.ts names it as ./checked.js.
    expect(files).toContain('pipeline/lib/checked.ts');
  });

  it('are made once, and read back as they were', () => {
    expect(kept()).toEqual(MADE);
    expect(kept()).toEqual(MADE);
    expect(make).toHaveBeenCalledTimes(1);
  });

  it('are made again when an input changes', () => {
    kept();
    kept('another record');
    expect(make).toHaveBeenCalledTimes(2);
    kept('r', [1, 2, 3]);
    expect(make).toHaveBeenCalledTimes(3);
    let times = 3;
    for (const path of [...MARKET_FILES, 'replay/lib/d.ts', 'replay/measures/one.ts']) {
      write(path, `${FILES[path]}\n// changed`);
      kept();
      expect(make).toHaveBeenCalledTimes(++times);
    }
    write('replay/guesses/three.ts', '');
    kept();
    expect(make).toHaveBeenCalledTimes(times + 1);
  });

  it('are not made again for a change that reaches none of them', () => {
    kept();
    write('replay/lib/unread.ts', '// changed');
    kept();
    expect(make).toHaveBeenCalledTimes(1);
  });
});

describe('the guesses on the committed record', () => {
  const repoRoot = resolve(import.meta.dirname, '../..');
  const { history, context } = theRecord(repoRoot);
  let whole: Runs[];
  beforeAll(() => {
    whole = makeGuesses(repoRoot, history, context, [1, 2]);
  }, 120_000);

  it('give the pace model work space too, beside its own lines', () => {
    const [drawn, model] = whole;
    const work = [...model.cells.keys()].filter((key) => key.startsWith('work/'));
    expect(new Set(work.map((key) => key.split('|')[0]))).toEqual(
      new Set(['work/authorised-all', 'work/irregular-all-authorised'])
    );
    expect(work).toHaveLength(21 + 2);
    expect(model.cells.has('pace/homes-authorised|2005')).toBe(true);
    for (const key of work) expect(drawn.cells.has(key)).toBe(true);
  });

  it('are the same on the flows alone, as the self-test asks for them, as in whole', () => {
    for (const [part, families] of [
      ['pace', HOMES_FAMILIES],
      ['work', ['work']]
    ] as const) {
      const readings = measure(history, context, families);
      const flows = makeGuesses(repoRoot, history, context, [1, 2], { families: [part], readings });
      expect(flows.map(({ id, cannotSay }) => ({ id, cannotSay }))).toEqual(
        whole.map(({ id, cannotSay }) => ({ id, cannotSay }))
      );
      flows.forEach(({ cells }, i) => {
        // Every line by year of the part, and nothing that the whole guess has otherwise.
        const yearly = [...whole[i].cells].filter(([key]) => /^[^|]*\|\d{4}$/.test(key));
        const own = yearly.filter(([key]) => key.startsWith(`${part}/`));
        expect(own.length).toBeGreaterThan(0);
        for (const [key] of own) expect(cells.has(key)).toBe(true);
        for (const [key, values] of cells) expect(values, key).toEqual(whole[i].cells.get(key));
      });
    }
  }, 120_000);

  it('have terms of homes on each pace line and of work space on one', () => {
    const readings = measure(history, { ...context, ranges: false });
    const pace = paceTerms(repoRoot, readings, context);
    expect(pace.length).toBeGreaterThan(0);
    expect(pace.every(({ fit }) => fit.line.startsWith('pace/'))).toBe(true);
    const { fit, without } = workTerms(repoRoot, readings, context);
    expect(fit.line).toBe('work/authorised-all');
    expect(without).toHaveLength(4);
  }, 60_000);
});
