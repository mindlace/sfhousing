import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Engine } from '../lib/form';
import { run } from './run';

const made = vi.hoisted(() => ({ broken: false }));

// The command's inputs, each small: the real ones take minutes and the shared cache.
vi.mock('../record/sites', async () => {
  const { building, CONTEXT, historyOf } = await import('../test/make');
  const history = historyOf([building({ homes: 3, events: { authorised: '2005-03-01' } })]);
  return { theRecord: () => ({ history, context: CONTEXT, key: 'a-record' }) };
});
vi.mock('../engines', async () => {
  const { historyOf } = await import('../test/make');
  const engine: Engine = {
    id: 'tried',
    run(_start, _market, _months, seed) {
      if (made.broken && seed === 2) throw new Error('broke');
      return historyOf([]);
    }
  };
  return { ENGINES: { tried: async () => engine } };
});
vi.mock('../guesses/readings', async (original) => {
  const runs = (id: string) => ({ id, cells: new Map(), cannotSay: [] });
  return {
    ...(await original<typeof import('../guesses/readings')>()),
    keptGuesses: () => [runs('record-years'), runs('pace-model')],
    paceTerms: () => []
  };
});
vi.mock('../start/state', () => ({
  readStart: () => ({
    day: '2005-01-01',
    lots: [],
    underWay: [],
    counts: { buildingsUnderWay: 0, carriedBack: 0, fromPlanning: 0, noSize: 0 }
  })
}));
vi.mock('./start-check', () => ({ startComparison: () => ({ gap: 0.5, causes: [] }) }));

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'replay-run-'));
  made.broken = false;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function ran(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
  const code = await run(args, io, root);
  return { code, out: out.join('\n'), err: err.join('\n') };
}
const written = (name: string) => readFileSync(join(root, 'scratch/replay', name), 'utf8');

describe('run', () => {
  it('writes the text and the data, and exits 0 whatever the score', async () => {
    const got = await ran('tried', '--seeds', '3');
    expect(got.code).toBe(0);
    expect(`${got.out}\n`).toBe(written('tried-3-seeds.txt'));
    expect(got.out).toContain('seeds 1 to 3');
    expect(JSON.parse(written('tried-3-seeds.json'))).toMatchObject({ engine: 'tried', seeds: 3 });
  });

  it('keeps a short trial apart from a full run', async () => {
    const full = await ran('tried');
    const written100 = written('tried.txt');
    expect(`${full.out}\n`).toBe(written100);
    await ran('tried', '--seeds', '2');
    expect(written('tried.txt')).toBe(written100);
    expect(JSON.parse(written('tried.json'))).toMatchObject({ seeds: 100 });
    expect(written('tried-2-seeds.txt')).toContain('seeds 1 to 2');
  });

  it('prints the data with --json', async () => {
    const got = await ran('tried', '--json', '--seeds', '2');
    expect(JSON.parse(got.out)).toEqual(JSON.parse(written('tried-2-seeds.json')));
  });

  it('reads each guess against the other', async () => {
    for (const [asked, other] of [
      ['record-years', 'pace-model'],
      ['pace-model', 'record-years']
    ]) {
      const got = await ran(asked, '--seeds', '2', '--json');
      expect(got.code).toBe(0);
      expect(JSON.parse(got.out).guesses.map((g: { id: string }) => g.id)).toEqual([other]);
    }
  });

  it('stops at an engine that throws, and writes nothing', async () => {
    made.broken = true;
    const got = await ran('tried', '--seeds', '3');
    expect(got.code).toBe(1);
    expect(got.err).toContain('engine tried, seed 2: broke');
    expect(existsSync(join(root, 'scratch'))).toBe(false);
  });

  it('could not run where scratch/ cannot be made, and says so in one line', async () => {
    writeFileSync(join(root, 'scratch'), 'a file');
    const got = await ran('tried', '--seeds', '2');
    expect(got.code).toBe(2);
    expect(got.err).toMatch(/^cannot write .*tried-2-seeds\.txt and \.json: [^\n]+$/);
  });

  it('replaces neither file when one cannot be written', async () => {
    const out = join(root, 'scratch/replay');
    mkdirSync(join(out, 'tried-2-seeds.json'), { recursive: true });
    writeFileSync(join(out, 'tried-2-seeds.txt'), 'the run before');
    const got = await ran('tried', '--seeds', '2');
    expect(got.code).toBe(2);
    expect(written('tried-2-seeds.txt')).toBe('the run before');
    expect(readdirSync(out).sort()).toEqual(['tried-2-seeds.json', 'tried-2-seeds.txt']);
  });

  it('could not run what it was not asked rightly', async () => {
    for (const args of [
      [],
      ['nonsense'],
      ['toString'],
      ['tried', '--seeds'],
      ['tried', '--seeds', '0'],
      ['tried', '--seeds', '1.5'],
      ['tried', 'more']
    ]) {
      const got = await ran(...args);
      expect(got.code).toBe(2);
      expect(got.err).toContain('run tried | record-years | pace-model [--seeds <n>] [--json]');
    }
  });
});
