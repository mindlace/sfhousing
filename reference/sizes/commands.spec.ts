import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ask, JevAnswer } from '../group/jev';
import { runQuestion } from './commands';
import { handReadPath, readKnown, swept, type HandReading } from './known';
import { readSizesAnswers, sizesJob, type SizesJob, type SizesQuestion } from './question';
import type { SizesTable } from './rules';

let root: string;
let dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sizes-commands-'));
  dataDir = join(root, 'reference/data');
  mkdirSync(join(root, 'reference/rules'), { recursive: true });
  mkdirSync(join(root, 'reference/known'), { recursive: true });
  writeFileSync(join(root, 'reference/rules/sizes-rooms.json'), JSON.stringify(TABLE));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const TABLE: SizesTable = {
  version: 1,
  model: 'jev-1.14.0',
  guide: 'What the state holds.',
  questions: {
    lets: { type: 'noul', instructions: 'Does it let rooms?' },
    kind: {
      type: 'choice',
      instructions: 'How?',
      criteria: { night: 'By the night', homes: 'As homes' }
    }
  },
  bars: { lets: null, kind: null }
};

type Job = SizesJob & { large: boolean };
/** Forty small permits and ten large ones, each asked whether it lets rooms and how, twice. */
const ids = Array.from({ length: 50 }, (_, i) => String(200000000001 + i));
const Q: SizesQuestion<Job> = {
  name: 'rooms',
  table: 'rooms',
  wanted: (_, table) =>
    ids.map((id, i) => ({
      ...sizesJob({
        thing: `permit:${id}`,
        about: { type: 'permit', id },
        from: [`source#${id}`],
        state: { at: i },
        questions: {
          lets: table.questions.lets,
          kind_1: table.questions.kind,
          kind_2: table.questions.kind
        },
        table
      }),
      large: i >= 40
    })),
  counts: (wanted) => `large ${wanted.filter((w) => w.large).length}`,
  draws: [
    { name: 'small', take: 4, ids: (w) => w.filter((x) => !x.large).map((x) => x.thing) },
    { name: 'large', take: 4, ids: (w) => w.filter((x) => x.large).map((x) => x.thing) }
  ],
  bars: [
    { name: 'lets', question: 'lets', choose: swept('least-wrong') },
    { name: 'kind', question: 'kind', over: (w) => w.large, choose: swept('nearest') }
  ]
};

/** Lets rooms at 0.8; the first kind by the night at 0.9, the second as homes at 0.6. */
const choice = (night: number): JevAnswer => ({
  type: 'choice',
  choice: night >= 0.5 ? 'night' : 'homes',
  confidence: 0.9,
  probabilities: { night, homes: 1 - night }
});
const ask: Ask = async (req) => ({
  model: req.model,
  answers: { lets: { type: 'noul', noul: 0.8 }, kind_1: choice(0.9), kind_2: choice(0.4) },
  usage: { input_tokens: 10 }
});
async function run(...args: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runQuestion(Q, {
    repoRoot: root,
    dataDir,
    args,
    env: { TYPESAFE_API_KEY: 'k' },
    today: '2026-12-29',
    ask,
    out: (l) => out.push(l),
    err: (l) => err.push(l)
  });
  return { code, out, err };
}
const writeSet = (readings: Partial<HandReading>[]): void =>
  writeFileSync(
    join(root, handReadPath(Q)),
    JSON.stringify({ readings: readings.map((r) => ({ why: 'Read.', documents: [], ...r })) })
  );
const small = { drawn: [{ from: 'small', of: 40, taken: 4 }] };
const large = { drawn: [{ from: 'large', of: 10, taken: 4 }] };

describe('sizes <question> ask', () => {
  it('counts on a dry run, asks once, and stores one item a request', async () => {
    const dry = await run('ask', '--dry-run');
    expect(dry.out[0]).toMatch(
      /^wanted 50 had 0 to ask 50 too large 0 questions 150 about \d+ tokens large 10$/
    );
    expect((await run('ask')).code).toBe(0);
    const stored = [...readSizesAnswers(dataDir, 'rooms').values()];
    expect(stored).toHaveLength(50);
    expect(stored[0]).toMatchObject({
      id: `sizes-rooms#permit:${ids[0]}`,
      figures: { lets: 0.8, 'kind_1.night': 0.9, 'kind_1.homes': expect.closeTo(0.1) },
      values: { kind_1: 'night', kind_2: 'homes' }
    });
    expect((await run('ask', '--dry-run')).out[0]).toMatch(/^wanted 50 had 50 to ask 0 /);
  });

  it('takes ask and known alone', async () => {
    await expect(run('tell')).rejects.toThrow('sizes rooms takes ask or known');
  });
});

describe('sizes <question> known', () => {
  it('draws the set before any answer, the same by the same seed', async () => {
    const first = await run('known', '--sample');
    expect(first.out.slice(0, 2)).toEqual([
      'list small: holds 40 drawn 4',
      'list large: holds 10 drawn 4'
    ]);
    expect(first.out).toHaveLength(10);
    expect(first.out[2]).toMatch(/^permit:\d+ drawn \[\{"from":"small","of":40,"taken":4\}\]$/);
    expect((await run('known', '--sample')).out).toEqual(first.out);
    expect((await run('known', '--sample', '--seed', '2')).out).not.toEqual(first.out);
  });

  it('prints what is shown of a request, and not the guide', async () => {
    const shown = await run('known', '--state', `permit:${ids[1]}`);
    expect(shown.out).toEqual([JSON.stringify({ id: `permit:${ids[1]}`, at: 1 })]);
    await expect(run('known', '--state', 'permit:1')).rejects.toThrow('not asked about: permit:1');
  });

  it('weighs a case by the answered ones of its list over those read there', async () => {
    await run('ask');
    writeSet([
      { id: `permit:${ids[0]}#lets`, right: 'yes', ...small },
      { id: `permit:${ids[1]}#lets`, right: 'no', ...small },
      { id: `permit:${ids[2]}#lets`, right: 'unsure', ...small },
      { id: `permit:${ids[40]}#lets`, right: 'yes', ...large }
    ]);
    const { bars } = readKnown(Q, { repoRoot: root, dataDir });
    expect(bars[0].cases).toEqual([
      { chance: 0.8, right: 'yes', squareFeet: 20 },
      { chance: 0.8, right: 'no', squareFeet: 20 },
      { chance: 0.8, right: 'yes', squareFeet: 10 }
    ]);
    expect(bars[1]).toMatchObject({ cases: [], chosen: null });
  });

  it('holds a choice to the one answered, for the requests its bar decides', async () => {
    await run('ask');
    writeSet([
      { id: `permit:${ids[0]}#kind_1`, right: 'night', ...small },
      { id: `permit:${ids[40]}#kind_1`, right: 'night', ...large },
      { id: `permit:${ids[40]}#kind_2`, right: 'night', ...large }
    ]);
    const { bars } = readKnown(Q, { repoRoot: root, dataDir });
    expect(bars[1].cases.map((c) => [c.chance, c.right])).toEqual([
      [0.9, 'yes'],
      [0.6, 'no']
    ]);
  });

  it('moves no bar by a case picked by hand', async () => {
    await run('ask');
    const drawn = { id: `permit:${ids[0]}#lets`, right: 'yes', ...small };
    writeSet([drawn]);
    const before = readKnown(Q, { repoRoot: root, dataDir }).bars;
    writeSet([drawn, { id: `permit:${ids[1]}#lets`, right: 'no', drawn: [] }]);
    expect(readKnown(Q, { repoRoot: root, dataDir }).bars).toEqual(before);
  });

  it('prints the bars, and exits 1 while a case has no answer', async () => {
    writeSet([{ id: `permit:${ids[0]}#lets`, right: 'yes', ...small }]);
    const none = await run('known');
    expect(none.code).toBe(1);
    expect(none.out).toContain(`unmatched permit:${ids[0]}#lets`);
    await run('ask');
    const told = await run('known');
    expect(told.code).toBe(0);
    expect(told.out).toContain('lets bar 0.05 let in 0 left out 0');
    expect(told.out).toContain('chosen lets 0.05 on 1 cases, 0 near it; the rules have none');
  });

  it('refuses a reading its question cannot have', async () => {
    writeSet([{ id: `permit:${ids[0]}#kind_1`, right: 'yes', ...small }]);
    await expect(run('known')).rejects.toThrow('right is yes, not night, homes or unsure');
  });

  it('draws more near a bar from what is answered and not read', async () => {
    await expect(run('known', '--sample', '--near', 'kind')).rejects.toThrow('have no answer');
    await run('ask');
    await expect(run('known', '--sample', '--near', 'kind')).rejects.toThrow('gives no bar kind');
    writeSet([
      { id: `permit:${ids[40]}#kind_1`, right: 'homes', ...large },
      { id: `permit:${ids[41]}#kind_2`, right: 'homes', ...large }
    ]);
    const known = readKnown(Q, { repoRoot: root, dataDir });
    const near = await run('known', '--sample', '--near', 'kind');
    const chosen = known.bars[1].chosen!;
    expect(near.out[0]).toMatch(new RegExp(`^list near kind ${chosen}: holds \\d+ drawn \\d+$`));
    expect(near.out.join('\n')).not.toContain(`permit:${ids[40]}#kind_1`);
    expect(near.out.slice(1).every((l) => l.includes('#kind_'))).toBe(true);
  });
});
