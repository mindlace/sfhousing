import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim } from '../lib/claim';
import { claim, linkClaim, lot, permit } from '../group/fixture';
import type { Ask, JevReply } from '../group/jev';
import type { JevRequest } from '../group/questions';
import { repoRoot } from '../test/fixture';
import { structureAskCommand, structureKnownCommand } from './ask-structure';
import { groupHere, historyRepo } from './history-repo';
import { readNewStructure } from './new-structure';
import { HISTORY_RULE_PATHS } from './rules';
import { historyCommand } from './run';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'ask-structure-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const CHANGE = 'datasf-permits-unit-change';
const alteration = (id: string, on: string, after: number): Claim[] => [
  claim(CHANGE, permit(id), 'status', {
    id: `s${id}`,
    day: '2019-05-01',
    field: 'status_date',
    figures: { existingHomes: 0, proposedHomes: after },
    values: { permitType: '3', status: 'issued', description: `Erect ${after} homes` }
  }),
  linkClaim(CHANGE, permit(id), lot(on), 'blklot', { id: `l${id}` })
];

/** Permits of more asked alterations, each on a lot of its own. */
const MORE = Array.from({ length: 30 }, (_, i) => `2019020200${String(i + 10)}`);

/** Two asked alterations and one too small, with the history written; or none written. */
function ready(o: { history?: boolean; hand?: unknown; more?: number } = {}): {
  root: string;
  dataDir: string;
} {
  const root = temp();
  const dataDir = historyRepo(
    root,
    [
      ...alteration('201901010001', 'L1', 12),
      ...alteration('201901010002', 'L2', 40),
      ...alteration('201901010003', 'L3', 5),
      ...MORE.slice(0, o.more ?? 0).flatMap((n) => alteration(n, `M${n}`, 15))
    ],
    {
      L1: '0001001',
      L2: '0001002',
      L3: '0001003',
      ...Object.fromEntries(MORE.map((n) => [`M${n}`, `9${n.slice(-6)}`]))
    }
  );
  if (o.history !== false) {
    groupHere(root, dataDir);
    const err: string[] = [];
    const code = historyCommand({ repoRoot, dataDir, out: () => {}, err: (l) => err.push(l) });
    if (code !== 0) throw new Error(`history failed: ${err.join(' ')}`);
  }
  // The committed rules in the temp repository, beside its hand-read cases.
  for (const path of Object.values(HISTORY_RULE_PATHS))
    copyFileSync(join(repoRoot, path), join(root, path));
  if (o.hand !== undefined) {
    mkdirSync(join(root, 'reference/known'), { recursive: true });
    writeFileSync(join(root, 'reference/known/new-structure.json'), JSON.stringify(o.hand));
  }
  return { root, dataDir };
}

const replyTo = (req: JevRequest, noul: number): JevReply => ({
  model: req.model,
  answers: Object.fromEntries(Object.keys(req.questions).map((n) => [n, { type: 'noul', noul }])),
  usage: { input_tokens: 10 }
});
const standIn = (
  noul = (req: JevRequest) => (JSON.stringify(req).includes('Erect 40') ? 0.9 : 0.3)
) => {
  const sent: JevRequest[] = [];
  const ask: Ask = async (req) => {
    sent.push(req);
    return replyTo(req, noul(req));
  };
  return { ask, sent };
};
const ask = async (
  r: { root: string; dataDir: string },
  args: string[],
  env: Record<string, string | undefined>,
  a?: Ask
) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await structureAskCommand({
    repoRoot: r.root,
    dataDir: r.dataDir,
    args,
    env,
    today: '2026-12-15',
    ask: a,
    out: (l) => out.push(l),
    err: (l) => err.push(l)
  });
  return { code, out, err };
};
const known = (r: { root: string; dataDir: string }, args: string[]) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = structureKnownCommand({
    repoRoot: r.root,
    dataDir: r.dataDir,
    args,
    out: (l) => out.push(l),
    err: (l) => err.push(l)
  });
  return { code, out, err };
};

describe('history structure ask', () => {
  it('history structure ask --dry-run prints wanted, had and to ask', async () => {
    const r = ready();
    const s = standIn();
    const dry = await ask(r, ['--dry-run'], {}, s.ask);
    expect(dry.code).toBe(0);
    expect(dry.out).toHaveLength(1);
    expect(dry.out[0]).toMatch(
      /^wanted 2 had 0 to ask 2 too large 0 questions 2 about \d+ tokens lots 2$/
    );
    expect(s.sent).toEqual([]);
    expect(readNewStructure(r.dataDir).size).toBe(0);

    const run = await ask(r, [], { TYPESAFE_API_KEY: 'k' }, s.ask);
    expect(run.code).toBe(0);
    expect(run.out[0]).toBe(
      'asked 2 had 0 removed 0 unread 0 too large 0 refused 0 long 0 tokens 20 questions 2 lots 2'
    );
    expect(s.sent).toHaveLength(2);
    expect(readNewStructure(r.dataDir).size).toBe(2);
    const again = await ask(r, ['--dry-run'], {}, s.ask);
    expect(again.out[0]).toMatch(/^wanted 2 had 2 to ask 0 /);
  });

  it('exits 2 with no key when there is something to ask', async () => {
    const r = ready();
    const s = standIn();
    const { code, err } = await ask(r, [], {}, s.ask);
    expect(code).toBe(2);
    expect(err).toEqual([
      'no key: run jev with-key -- npx tsx reference/cli.ts history structure ask'
    ]);
    expect(s.sent).toEqual([]);
  });

  it('exits 2 when no history is written, or on an argument it does not take', async () => {
    const none = await ask(ready({ history: false }), ['--dry-run'], {});
    expect(none.code).toBe(2);
    expect(none.err[0]).toContain('no history things under reference/data');
    const bad = await ask(ready(), ['--limit', '3'], {});
    expect(bad.code).toBe(2);
    expect(bad.err[0]).toContain('history structure ask does not take --limit');
  });
});

describe('history structure known', () => {
  it('prints the hand-read cases against each bar and the chosen bar', async () => {
    const hand = {
      alterations: [
        { thing: 'permit:201901010001', newStructure: 'no', why: 'A conversion.' },
        { thing: 'permit:201901010002', newStructure: 'yes', why: 'A new building.' }
      ]
    };
    const r = ready({ hand });
    await ask(r, [], { TYPESAFE_API_KEY: 'k' }, standIn().ask);
    const { code, out } = known(r, []);
    // Two read, not the 30 the bar asks for.
    expect(code).toBe(1);
    expect(out[0]).toBe('hand-read 2 yes 1 no 1 unsure 0');
    expect(out[1]).toBe('hand-read not unsure 2 of 30 wanted');
    expect(out[2]).toBe('alterations answered 2 of 2');
    expect(out).toContain('bar 0.5 drawn new 1 hand no drawn new 0 hand yes not drawn 0');
    expect(out).toContain('bar 0.95 drawn new 0 hand no drawn new 0 hand yes not drawn 1');
    expect(out).toContain('unmatched 0');
    expect(out.at(-1)).toBe('chosen bar 0.5');
  });

  it('names a hand-read case with no answer, exits 1; no bar stands on no conversion', async () => {
    const r = ready({
      hand: { alterations: [{ thing: 'permit:201901010003', newStructure: 'no', why: 'Small.' }] }
    });
    const { code, out } = known(r, []);
    expect(code).toBe(1);
    expect(out).toContain('unmatched 1');
    expect(out).toContain('unmatched permit:201901010003 (no)');
    expect(out.at(-1)).toBe('chosen bar none');
  });

  it('exits 0 with 30 hand-read cases not unsure, each answered', async () => {
    const alterations = [
      { thing: 'permit:201901010001', newStructure: 'no', why: 'A conversion.' },
      { thing: 'permit:201901010002', newStructure: 'yes', why: 'A new building.' },
      ...MORE.slice(0, 28).map((n) => ({ thing: `permit:${n}`, newStructure: 'no', why: 'Kept.' }))
    ];
    const r = ready({ hand: { alterations }, more: 28 });
    await ask(r, [], { TYPESAFE_API_KEY: 'k' }, standIn().ask);
    const { code, out } = known(r, []);
    expect(out[1]).toBe('hand-read not unsure 30 of 30 wanted');
    expect(out.at(-1)).toBe('chosen bar 0.5');
    expect(code).toBe(0);
  });

  it('draws another sample with another seed', async () => {
    const r = ready({ more: 30 });
    await ask(r, [], { TYPESAFE_API_KEY: 'k' }, standIn().ask);
    const a = known(r, ['--sample']);
    const b = known(r, ['--sample', '--seed', '7']);
    const band = (out: string[]) => out.filter((l) => l.startsWith('[0.2,0.5) '));
    expect(band(a.out)).toHaveLength(10);
    expect(band(b.out)).toHaveLength(10);
    expect(band(b.out)).not.toEqual(band(a.out));
    expect(known(r, ['--sample', '--seed', '7']).out).toEqual(b.out);
  });

  it('draws the sample from each band of chance, the same each time', async () => {
    const r = ready();
    await ask(r, [], { TYPESAFE_API_KEY: 'k' }, standIn().ask);
    const a = known(r, ['--sample']);
    expect(a.code).toBe(0);
    expect(a.out).toEqual([
      '[0.2,0.5) permit:201901010001 chance 0.300 gain 12 lots 0001001',
      '[0.8,1] permit:201901010002 chance 0.900 gain 40 lots 0001002'
    ]);
    expect(known(r, ['--sample', '--seed', '7']).out).toEqual(a.out);
    expect(known(r, ['--seed', '7']).code).toBe(2);
  });
});
