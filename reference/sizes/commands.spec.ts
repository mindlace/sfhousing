import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ask, JevAnswer } from '../group/jev';
import { runQuestion } from './commands';
import { handReadPath, readKnown, swept, type HandReading } from './known';
import {
  readSizesAnswers,
  sizesJob,
  unanswered,
  type SizesJob,
  type SizesQuestion
} from './question';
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
let answers: (at: number) => JevAnswer;
beforeEach(() => {
  answers = () => choice(0.9);
});
const ask: Ask = async (req) => ({
  model: req.model,
  answers: {
    lets: { type: 'noul', noul: 0.8 },
    kind_1: answers((req.state as { at: number }).at),
    kind_2: choice(0.4)
  },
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

  it('counts the requests with no current answer, all of them once what is asked has changed', async () => {
    const at = { repoRoot: root, dataDir };
    expect(unanswered(Q, at)).toBe(50);
    await run('ask');
    expect(unanswered(Q, at)).toBe(0);
    const changed = { ...TABLE, guide: 'What the state now holds.' };
    writeFileSync(join(root, 'reference/rules/sizes-rooms.json'), JSON.stringify(changed));
    expect(unanswered(Q, at)).toBe(50);
    expect((await run('known')).out).toContain('answered 0 of 150');
  });

  it('takes ask and known alone', async () => {
    await expect(run('tell')).rejects.toThrow('sizes rooms takes ask or known');
  });
});

describe('sizes <question> known', () => {
  it('draws the set before any answer, the same by the same seed', async () => {
    const first = await run('known', '--sample', '--drawn');
    expect(first.out.slice(0, 2)).toEqual([
      'list small: holds 40 drawn 4',
      'list large: holds 10 drawn 4'
    ]);
    expect(first.out).toHaveLength(10);
    expect(first.out[2]).toMatch(/^permit:\d+ drawn \[\{"from":"small","of":40,"taken":4\}\]$/);
    expect((await run('known', '--sample', '--drawn')).out).toEqual(first.out);
    expect((await run('known', '--sample', '--drawn', '--seed', '2')).out).not.toEqual(first.out);
  });

  it("prints the reader's list as ids alone, in the order of the ids", async () => {
    const { out } = await run('known', '--sample');
    expect(out).toHaveLength(8);
    expect(out.every((l) => /^permit:\d+$/.test(l))).toBe(true);
    expect(out).toEqual([...out].sort());
    await expect(run('known', '--drawn')).rejects.toThrow('--drawn goes with --sample');
  });

  it('shows a request by the id of one of its questions, and says which is meant', async () => {
    const shown = await run('known', '--state', `permit:${ids[1]}#kind_2`);
    expect(JSON.parse(shown.out[0])).toEqual({
      id: `permit:${ids[1]}#kind_2`,
      question: TABLE.questions.kind,
      at: 1
    });
    const none = `permit:${ids[1]}#kind_3`;
    await expect(run('known', '--state', none)).rejects.toThrow(`not asked about: ${none}`);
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

  it('weighs what was drawn near a bar as a part of its own', async () => {
    // The ten large ones by the first kind's chance: four from 0.5 to 0.68, six from 0.75.
    const nights = [0.5, 0.55, 0.62, 0.68, 0.75, 0.78, 0.82, 0.88, 0.95, 0.98];
    answers = (at) => choice(nights[at - 40] ?? 0.9);
    await run('ask');
    const near = { drawn: [{ from: 'near kind 0.9', of: 6, taken: 2 }] };
    const right = 'night';
    writeSet([
      { id: `permit:${ids[42]}#kind_1`, right, ...large },
      { id: `permit:${ids[45]}#kind_1`, right, ...large },
      { id: `permit:${ids[46]}#kind_1`, right, ...near },
      { id: `permit:${ids[47]}#kind_1`, right, ...near }
    ]);
    const [, kind] = readKnown(Q, { repoRoot: root, dataDir }).bars;
    // Within 0.2 of 0.9 lie six, read three times. The case at 0.62 stands for the rest of its
    // fifth: itself, 0.68 and the second kind of all ten, at 0.6.
    expect(kind.cases.map((c) => [c.chance, c.squareFeet])).toEqual([
      [0.62, 12],
      [0.78, 2],
      [0.82, 2],
      [0.88, 2]
    ]);
    // No case was read where 0.5 and 0.55 are.
    expect(kind.unread).toBe(2);
    expect((await run('known')).out).toContain('kind answered with no reading to stand for them 2');
  });

  it('counts a case for the answers its own bar decides, not for others of its list', async () => {
    await run('ask');
    const all = { name: 'all', take: 8, ids: (w: Job[]) => w.map((x) => x.thing) };
    const drawn = [{ from: 'all', of: 50, taken: 2 }];
    writeSet([
      { id: `permit:${ids[0]}#kind_1`, right: 'night', drawn },
      { id: `permit:${ids[40]}#kind_1`, right: 'night', drawn }
    ]);
    const [, kind] = readKnown({ ...Q, draws: [all] }, { repoRoot: root, dataDir }).bars;
    // All fifty were answered 0.9 and are of one list; the bar is of the ten large ones.
    expect(kind.cases.map((c) => c.squareFeet)).toEqual([10]);
  });

  it('weighs apart what one of two draws near a bar could take, and what both could', async () => {
    const nights = [0.5, 0.55, 0.58, 0.62, 0.66, 0.75, 0.8, 0.85, 0.9, 0.95];
    answers = (at) => choice(nights[at - 40] ?? 0.9);
    await run('ask');
    const low = { right: 'night', drawn: [{ from: 'near kind 0.5', of: 15, taken: 2 }] };
    const high = { right: 'night', drawn: [{ from: 'near kind 0.8', of: 16, taken: 3 }] };
    writeSet([
      { id: `permit:${ids[40]}#kind_1`, ...low },
      { id: `permit:${ids[43]}#kind_1`, ...low },
      { id: `permit:${ids[44]}#kind_1`, ...high },
      { id: `permit:${ids[46]}#kind_1`, ...high },
      { id: `permit:${ids[48]}#kind_1`, ...high }
    ]);
    const [, kind] = readKnown(Q, { repoRoot: root, dataDir }).bars;
    // Three lie under 0.6 and five over 0.7; between them two, and the second kind of all ten.
    expect(kind.cases.map((c) => [c.chance, c.squareFeet])).toEqual([
      [0.5, 3],
      [0.62, 6],
      [0.66, 6],
      [0.8, 2.5],
      [0.9, 2.5]
    ]);
    expect(kind.unread).toBe(0);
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
    await expect(run('known', '--sample', '--drawn', '--near', 'kind')).rejects.toThrow(
      'have no answer'
    );
    await run('ask');
    await expect(run('known', '--sample', '--drawn', '--near', 'kind')).rejects.toThrow(
      'gives no bar kind'
    );
    writeSet([
      { id: `permit:${ids[40]}#kind_1`, right: 'homes', ...large },
      { id: `permit:${ids[41]}#kind_2`, right: 'homes', ...large }
    ]);
    const known = readKnown(Q, { repoRoot: root, dataDir });
    const near = await run('known', '--sample', '--drawn', '--near', 'kind');
    const chosen = known.bars[1].chosen!;
    expect(near.out[0]).toMatch(new RegExp(`^list near kind ${chosen}: holds \\d+ drawn \\d+$`));
    expect(near.out.join('\n')).not.toContain(`permit:${ids[40]}#kind_1`);
    expect(near.out.slice(1).every((l) => l.includes('#kind_'))).toBe(true);
  });

  it('draws near the chances it is given, no case twice, of what the bar decides alone', async () => {
    const nights = [0.5, 0.55, 0.58, 0.62, 0.66, 0.75, 0.8, 0.85, 0.9, 0.95];
    answers = (at) => choice(nights[at - 40] ?? 0.9);
    await run('ask');
    // No bar comes of a set with no case of it, and none is needed.
    writeSet([{ id: `permit:${ids[43]}#kind_1`, right: 'unsure', ...large }]);
    const near = ['known', '--sample', '--near', 'kind', '0.5', '0.8'];
    const { out } = await run(...near, '--drawn');
    // Near 0.5 lie 0.5 to 0.66 less the one read, and the ten at 0.6: all are taken.
    expect(out.slice(0, 2)).toEqual([
      'list near kind 0.5: holds 14 drawn 14',
      'list near kind 0.8: holds 5 drawn 5'
    ]);
    const names = out.slice(2).map((l) => l.split(' ')[0]);
    expect(new Set(names).size).toBe(19);
    expect(names).not.toContain(`permit:${ids[43]}#kind_1`);
    expect(names.every((n) => ids.indexOf(n.slice(7, 19)) >= 40)).toBe(true);
    expect((await run(...near)).out).toEqual(names);
    await expect(run(...near, '1.2')).rejects.toThrow('--near takes a bar, then chances');
  });
});
