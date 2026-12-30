import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim } from '../lib/claim';
import { claim, permit } from '../group/fixture';
import type { Ask, JevReply } from '../group/jev';
import type { JevRequest } from '../group/questions';
import { repoRoot } from '../test/fixture';
import { readAreaWords } from './area-words';
import { areaWordsAskCommand, areaWordsKnownCommand } from './ask-area';
import { historyRepo } from './history-repo';
import { HISTORY_RULE_PATHS } from './rules';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const SOURCE = 'datasf-permits-unit-change';
const described = (id: string, text: string): Claim =>
  claim(SOURCE, permit(id), 'status', { id, values: { description: text } });

function ready(claims: Claim[], hand?: unknown): { root: string; dataDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'ask-area-'));
  dirs.push(root);
  const dataDir = historyRepo(root, claims);
  for (const path of Object.values(HISTORY_RULE_PATHS))
    copyFileSync(join(repoRoot, path), join(root, path));
  if (hand !== undefined) {
    mkdirSync(join(root, 'reference/known'), { recursive: true });
    writeFileSync(join(root, 'reference/known/area-words.json'), JSON.stringify(hand));
  }
  return { root, dataDir };
}
const two = () => ready([described('1', 'Add 687 sf'), described('2', 'Remove 90 sq ft')]);

/** Counts 0.9 for 687 and 0.2 for anything else; added housing. */
const replyTo = (req: JevRequest): JevReply => ({
  model: req.model,
  answers: Object.fromEntries(
    Object.entries(req.questions).map(([name, q]) => {
      if (q.type === 'noul')
        return [name, { type: 'noul', noul: q.instructions.includes('687') ? 0.9 : 0.2 }];
      const options = Object.keys((q as { criteria: Record<string, string> }).criteria);
      const choice = name.startsWith('side') ? 'added' : 'housing';
      const probabilities = Object.fromEntries(options.map((o) => [o, o === choice ? 0.8 : 0]));
      return [name, { type: 'choice', choice, confidence: 0.7, probabilities }];
    })
  ),
  usage: { input_tokens: 10 }
});
const standIn = () => {
  const sent: JevRequest[] = [];
  const ask: Ask = async (req) => {
    sent.push(req);
    return replyTo(req);
  };
  return { ask, sent };
};
type Repo = { root: string; dataDir: string };
const run = async (r: Repo, args: string[], ask?: Ask, key?: string) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await areaWordsAskCommand({
    repoRoot: r.root,
    dataDir: r.dataDir,
    args,
    env: { TYPESAFE_API_KEY: key },
    today: '2026-12-28',
    ask,
    out: (l) => out.push(l),
    err: (l) => err.push(l)
  });
  return { code, out, err };
};
const known = (r: Repo, args: string[]) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = areaWordsKnownCommand({
    repoRoot: r.root,
    dataDir: r.dataDir,
    args,
    out: (l) => out.push(l),
    err: (l) => err.push(l)
  });
  return { code, out, err };
};

describe('history area words ask', () => {
  it('counts on --dry-run, asks once, stores one item a number and asks no more', async () => {
    const r = two();
    const s = standIn();
    const dry = await run(r, ['--dry-run']);
    expect(dry.out[0]).toMatch(
      /^wanted 2 had 0 to ask 2 too large 0 questions 6 about \d+ tokens numbers 2$/
    );
    expect((await run(r, [], s.ask, 'k')).code).toBe(0);
    expect(s.sent).toHaveLength(2);
    const stored = [...readAreaWords(r.dataDir).values()].flat();
    expect(stored.map((i) => i.id).sort()).toEqual([
      'area-words#permit:1#1',
      'area-words#permit:2#1'
    ]);
    expect(stored.find((i) => i.id === 'area-words#permit:1#1')).toMatchObject({
      figures: { counts: 0.9, side: 0.8, use: 0.8 },
      values: { number: '1', side: 'added', use: 'housing' },
      from: ['1']
    });
    expect((await run(r, ['--dry-run'])).out[0]).toMatch(/^wanted 2 had 2 to ask 0 /);
  });

  it('exits 2 with no key, or on an argument it does not take', async () => {
    const none = await run(two(), []);
    expect(none.code).toBe(2);
    expect(none.err).toEqual([
      'no key: run jev with-key -- npx tsx reference/cli.ts history area words ask'
    ]);
    const bad = await run(two(), ['--limit']);
    expect(bad.code).toBe(2);
    expect(bad.err[0]).toContain('history area words ask does not take --limit');
  });
});

const read = (thing: string, number: string, counts: string, side = 'yes', use = 'yes') => ({
  thing,
  number,
  counts,
  side: { answered: 'added', right: side },
  use: { answered: 'housing', right: use },
  why: 'Read.'
});

describe('history area words known', () => {
  it('prints the square feet let in and left out at each bar, and the chosen bars', async () => {
    const r = ready([described('1', 'Add 687 sf'), described('2', 'Remove 90 sq ft')], {
      numbers: [read('permit:1', '687 sf', 'yes'), read('permit:2', '90 sq ft', 'no')]
    });
    await run(r, [], standIn().ask, 'k');
    const { code, out } = known(r, []);
    expect(code).toBe(0);
    expect(out[0]).toBe('hand-read 2 counts yes 1 no 1 unsure 0');
    expect(out[1]).toBe('numbers answered 2 of 2');
    // The chance is that of both answers: 0.9 and 0.8 give 0.72, 0.2 and 0.8 give 0.16.
    expect(out).toContain('weighed kept 2 largest 687');
    expect(out).toContain('kept bar 0.15 let in 90 left out 0');
    expect(out).toContain('kept bar 0.2 let in 0 left out 0');
    expect(out).toContain('kept bar 0.7 let in 0 left out 0');
    expect(out).toContain('kept bar 0.75 let in 0 left out 687');
    expect(out).toContain('chosen kept bar 0.7');
    expect(out).toContain('weighed use 1 largest 687');
    expect(out).toContain('use bar 0.85 let in 0 left out 687');
    expect(out).toContain('chosen use bar 0.05');
    expect(out.at(-1)).toBe('unmatched 0');
  });

  it('takes a number kept with the wrong side for wrong, and weighs none read unsure', async () => {
    const claims = ['1', '2', '3', '4'].map((id) => described(id, 'Add 687 sf'));
    const r = ready(claims, {
      numbers: [
        read('permit:1', '687 sf', 'yes'),
        read('permit:2', '687 sf', 'yes', 'no', 'no'),
        read('permit:3', '687 sf', 'yes', 'unsure', 'unsure'),
        read('permit:4', '687 sf', 'unsure')
      ]
    });
    await run(r, [], standIn().ask, 'k');
    const { out } = known(r, []);
    expect(out).toContain('weighed kept 2 largest 687');
    expect(out).toContain('kept bar 0.7 let in 687 left out 0');
    expect(out).toContain('kept bar 0.75 let in 0 left out 687');
    // None is nearer: the highest. No number is kept there, so no use is weighed.
    expect(out).toContain('chosen kept bar 0.95');
    expect(out).toContain('weighed use 0 largest 0');
    expect(out).toContain('chosen use bar none');
  });

  it('sweeps the use over the numbers kept alone, for the least wrong in all', async () => {
    const claims = [
      described('1', 'Add 687 sf'),
      described('2', 'Add 687 sf'),
      described('3', 'Remove 90 sq ft'),
      described('4', 'Remove 100 sq ft')
    ];
    const r = ready(claims, {
      numbers: [
        read('permit:1', '687 sf', 'yes'),
        read('permit:2', '687 sf', 'yes', 'yes', 'no'),
        // It counts, and its chance is under the bar that all of them set.
        read('permit:3', '90 sq ft', 'yes'),
        read('permit:4', '100 sq ft', 'no')
      ]
    });
    await run(r, [], standIn().ask, 'k');
    const { out } = known(r, []);
    expect(out).toContain('chosen kept bar 0.7');
    expect(out).toContain('weighed use 2 largest 687');
    expect(out).toContain('use bar 0.8 let in 687 left out 0');
    expect(out).toContain('use bar 0.85 let in 0 left out 687');
    // The two are as near at every bar, and as much wrong: the lowest, and not the highest.
    expect(out).toContain('chosen use bar 0.05');
  });

  it('weighs a case by the numbers its band holds for each case read of it', async () => {
    const r = ready(
      [
        described('1', 'Add 687 sf'),
        described('2', 'Add 687 sf'),
        described('3', 'Add 687 sf'),
        described('4', 'Remove 90 sq ft')
      ],
      { numbers: [read('permit:1', '687 sf', 'yes'), read('permit:4', '90 sq ft', 'no')] }
    );
    await run(r, [], standIn().ask, 'k');
    const { out } = known(r, []);
    expect(out).toContain('weighed kept 2 largest 2061');
    expect(out).toContain('kept bar 0.95 let in 0 left out 2061');
    expect(out).toContain('kept bar 0.15 let in 90 left out 0');
    expect(out).toContain('use bar 0.95 let in 0 left out 2061');
  });

  it('weighs nothing a number the sample did not draw, nor counts it as read of its band', async () => {
    const claims = [
      described('1', 'Add 687 sf'),
      described('2', 'Add 687 sf'),
      described('3', 'Remove 90 sq ft')
    ];
    const picked = { ...read('permit:2', '687 sf', 'yes'), drawn: false };
    const drew = [read('permit:1', '687 sf', 'yes'), read('permit:3', '90 sq ft', 'no')];
    const r = ready(claims, { numbers: [...drew, picked] });
    await run(r, [], standIn().ask, 'k');
    const { code, out } = known(r, []);
    expect(code).toBe(0);
    expect(out[0]).toBe('hand-read 3 counts yes 2 no 1 unsure 0');
    expect(out).toContain('weighed kept 2 largest 1374');
    // The one drawn stands for both numbers of its band.
    expect(out).toContain('kept bar 0.95 let in 0 left out 1374');
    const alone = ready(claims, { numbers: [picked] });
    await run(alone, [], standIn().ask, 'k');
    expect(known(alone, []).out).toContain('chosen kept bar none');
    // It is still held to its answer.
    const gone = ready(claims, { numbers: [{ ...picked, thing: 'permit:9' }] });
    await run(gone, [], standIn().ask, 'k');
    expect(known(gone, []).code).toBe(1);
  });

  it('tells the places of a repeated number apart, in the sample and the hand file', async () => {
    const claims = [described('1', 'add 687 sf up and 687 sf down')];
    const second = { ...read('permit:1', '687 sf', 'yes'), place: 2 };
    const r = ready(claims, { numbers: [second] });
    await run(r, [], standIn().ask, 'k');
    expect(known(r, ['--sample']).out).toContain(
      '[0.875,1] permit:1 chance 0.900 side added use housing number "687 sf" place 2' +
        ' words "up and 687 sf down"'
    );
    expect(known(r, []).out.at(-1)).toBe('unmatched 0');
    const none = ready(claims, { numbers: [read('permit:1', '687 sf', 'yes')] });
    await run(none, [], standIn().ask, 'k');
    expect(known(none, []).out).toContain('unmatched permit:1 "687 sf"');
  });

  it('faults a side or a use the questions do not give', () => {
    for (const bad of [
      { side: { answered: 'add', right: 'yes' } },
      { use: { answered: 'shop', right: 'yes' } }
    ]) {
      const r = ready([described('1', 'Add 687 sf')], {
        numbers: [{ ...read('permit:1', '687 sf', 'yes'), ...bad }]
      });
      const { code, err } = known(r, []);
      expect(code).toBe(2);
      expect(err[0]).toContain('reference/known/area-words.json: numbers.0.');
    }
  });

  it('names a case with no answer of the side or use it read, and exits 1', async () => {
    const r = ready([described('1', 'Add 687 sf')], {
      numbers: [
        { ...read('permit:1', '687 sf', 'yes'), side: { answered: 'removed', right: 'no' } },
        read('permit:9', '5 sf', 'yes')
      ]
    });
    await run(r, [], standIn().ask, 'k');
    const { code, out } = known(r, []);
    expect(code).toBe(1);
    expect(out).toContain('unmatched permit:1 "687 sf"');
    expect(out).toContain('unmatched permit:9 "5 sf"');
    expect(out).toContain('chosen kept bar none');
  });

  it('draws no sample while a request has no answer', async () => {
    const more = ready([described('1', 'Add 687 sf'), described('3', 'Add 5 sf')]);
    await run(more, [], standIn().ask, 'k');
    expect(known(more, ['--sample']).code).toBe(0);
    const partly = ready([
      described('1', 'Add 687 sf'),
      described('3', 'Add 5 sf'),
      described('4', 'Add 6 sf')
    ]);
    cpSync(join(more.dataDir, 'area-words'), join(partly.dataDir, 'area-words'), {
      recursive: true
    });
    const { code, out, err } = known(partly, ['--sample']);
    expect(code).toBe(2);
    expect(out).toEqual([]);
    expect(err).toEqual(['1 of 3 requests have no answer: run history area words ask first']);
  });

  it('draws 25 of each band of the chance of counting, the same with the same seed', async () => {
    const many = Array.from({ length: 40 }, (_, i) => described(String(100 + i), 'Add 687 sf'));
    const r = ready([...many, described('2', 'Remove 90 sq ft')]);
    await run(r, [], standIn().ask, 'k');
    const a = known(r, ['--sample']);
    expect(a.code).toBe(0);
    const top = a.out.filter((l) => l.startsWith('[0.875,1] '));
    expect(top).toHaveLength(25);
    expect(a.out).toContain(
      '[0.125,0.25) permit:2 chance 0.200 side added use housing number "90 sq ft"'
    );
    expect(known(r, ['--sample', '--seed', '1']).out).toEqual(a.out);
    expect(known(r, ['--sample', '--seed', '7']).out).not.toEqual(a.out);
    expect(known(r, ['--seed', '7']).code).toBe(2);
  });
});
