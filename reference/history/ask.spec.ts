import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim } from '../lib/claim';
import { claim, permit } from '../group/fixture';
import { JevError, MAX_REQUEST_CHARS, type Ask, type JevReply } from '../group/jev';
import { writeRepo } from '../group/test-repo';
import type { JevRequest } from '../group/questions';
import { repoRoot } from '../test/fixture';
import { askCommand, knownHomesCommand, sampleFigures } from './ask';
import { readNotHomes } from './not-homes';
import { HISTORY_RULE_PATHS } from './rules';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** Three permits with homes figures, one with none; the committed history rules. */
function repo(
  extra: Claim[] = [],
  o: { root?: string; describe11?: string } = {}
): { root: string; dataDir: string } {
  const root = o.root ?? mkdtempSync(join(tmpdir(), 'ask-'));
  if (!o.root) dirs.push(root);
  const mk = (n: number, homes: number | null, description = 'A building'): Claim[] => [
    claim('datasf-permits-newcon', permit(`2019100737${n}`), 'status', {
      id: `c${n}`,
      day: '2019-01-01',
      figures: homes === null ? { stories: 3 } : { proposedHomes: homes },
      values: { description }
    })
  ];
  const dataDir = writeRepo(root, [
    ...mk(10, 5),
    ...mk(11, 6, o.describe11),
    ...mk(12, 7),
    ...mk(13, null),
    ...extra
  ]);
  for (const path of Object.values(HISTORY_RULE_PATHS))
    copyFileSync(join(repoRoot, path), join(root, path));
  return { root, dataDir };
}
const NO_KEY: Record<string, string | undefined> = {};
const KEY = { TYPESAFE_API_KEY: 'k' };

const replyTo = (req: JevRequest, noul = 0.5): JevReply => ({
  model: req.model,
  answers: Object.fromEntries(Object.keys(req.questions).map((n) => [n, { type: 'noul', noul }])),
  usage: { input_tokens: 10 }
});
const standIn = (
  how: (req: JevRequest, long: boolean) => JevReply | JevError = (r) => replyTo(r)
) => {
  const sent: JevRequest[] = [];
  const ask: Ask = async (req, opts) => {
    sent.push(req);
    const r = how(req, opts?.long === true);
    if (r instanceof JevError) throw r;
    return r;
  };
  return { ask, sent };
};
const io = () => {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    fns: { out: (l: string) => void out.push(l), err: (l: string) => void err.push(l) }
  };
};
const run = (
  r: { root: string; dataDir: string },
  args: string[],
  env: Record<string, string | undefined>,
  ask?: Ask
) => {
  const o = io();
  return askCommand({
    repoRoot: r.root,
    dataDir: r.dataDir,
    args,
    env,
    today: '2026-12-14',
    ask,
    ...o.fns
  }).then((code) => ({ code, out: o.out, err: o.err }));
};

describe('history ask', () => {
  it('dry run asks nothing and needs no key', async () => {
    const r = repo();
    const s = standIn();
    const { code, out } = await run(r, ['--dry-run'], NO_KEY, s.ask);
    expect(code).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(
      /^wanted 3 had 0 to ask 3 too large 0 questions 3 about \d+ tokens zero figures not asked 0$/
    );
    expect(s.sent).toEqual([]);
    expect(readNotHomes(r.dataDir).size).toBe(0);
  });

  it('asks only what has no answer and keeps the rest', async () => {
    const r = repo();
    const first = standIn();
    const a = await run(r, [], KEY, first.ask);
    expect(a.code).toBe(0);
    expect(a.out[0]).toBe(
      'asked 3 had 0 removed 0 unread 0 too large 0 refused 0 long 0 tokens 30 questions 3 zero figures not asked 0'
    );
    expect(readNotHomes(r.dataDir).size).toBe(3);

    // One more thing and one changed description: two requests are asked, two answers kept.
    const changed = repo(
      [
        claim('datasf-permits-newcon', permit('201910073714'), 'status', {
          id: 'c14',
          day: '2019-01-01',
          figures: { proposedHomes: 8 }
        })
      ],
      { root: r.root, describe11: 'A building, changed' }
    );
    const again = standIn();
    const b = await run(changed, [], KEY, again.ask);
    expect(b.out[0]).toBe(
      'asked 2 had 2 removed 1 unread 0 too large 0 refused 0 long 0 tokens 20 questions 2 zero figures not asked 0'
    );
    expect(again.sent).toHaveLength(2);
    expect(readNotHomes(changed.dataDir).size).toBe(4);
    const third = standIn();
    const c = await run(changed, [], KEY, third.ask);
    expect(c.out[0]).toContain('asked 0 had 4 removed 0 ');
    expect(third.sent).toEqual([]);
  });

  it('leaves the stored answers alone when it asks and none is answered', async () => {
    const r = repo();
    await run(r, [], KEY, standIn().ask);
    const before = [...readNotHomes(r.dataDir).keys()].sort();
    // A new record moves a hash: its old answer is no longer wanted and the new one is missing.
    repo([], { root: r.root, describe11: 'A taller building' });
    const none = standIn(() => new JevError(402, 'no credits'));
    const b = await run(r, [], KEY, none.ask);
    expect(b.code).toBe(1);
    expect(b.out[0]).toContain('asked 0 had 2 removed 0 ');
    expect([...readNotHomes(r.dataDir).keys()].sort()).toEqual(before);
    expect((await run(r, [], KEY, standIn().ask)).out[0]).toContain('asked 1 had 2 removed 1 ');
    expect([...readNotHomes(r.dataDir).keys()].sort()).not.toEqual(before);
  });

  it('counts the figures of 0 it does not ask, and asks nothing of a thing with only those', async () => {
    const r = repo([
      claim('datasf-permits-newcon', permit('201910073720'), 'status', {
        id: 'zero',
        day: '2019-01-01',
        figures: { proposedHomes: 0, existingHomes: 0 }
      }),
      claim('datasf-permits-newcon', permit('201910073710'), 'issued', {
        id: 'c10-zero',
        day: '2019-02-01',
        figures: { existingHomes: 0 }
      })
    ]);
    const { out } = await run(r, ['--dry-run'], NO_KEY);
    expect(out[0]).toMatch(
      /^wanted 3 had 0 to ask 3 too large 0 questions 3 .* zero figures not asked 3$/
    );
  });

  it('writes nothing when there is nothing to ask and no key', async () => {
    const r = repo();
    await run(r, [], KEY, standIn().ask);
    const manifest = join(r.dataDir, 'not-homes/manifest.json');
    const before = statSync(manifest).mtimeMs;
    const { code, out } = await run(r, [], NO_KEY);
    expect(code).toBe(0);
    expect(out[0]).toContain('asked 0 had 3 removed 0 ');
    expect(statSync(manifest).mtimeMs).toBe(before);
  });

  it('counts a request over MAX_REQUEST_CHARS too large and never sends it', async () => {
    const r = repo([
      claim('datasf-permits-newcon', permit('201910073799'), 'status', {
        id: 'big',
        day: '2019-01-01',
        figures: { proposedHomes: 9 },
        values: { description: 'x'.repeat(MAX_REQUEST_CHARS + 10) }
      })
    ]);
    const s = standIn();
    const dry = await run(r, ['--dry-run'], NO_KEY);
    expect(dry.out[0]).toMatch(/^wanted 4 had 0 to ask 3 too large 1 /);
    const { code, out } = await run(r, [], KEY, s.ask);
    expect(code).toBe(0);
    expect(out[0]).toContain('asked 3 ');
    expect(out[0]).toContain('too large 1 ');
    expect(out.some((l) => l.startsWith('too large permit:201910073799 '))).toBe(true);
    expect(s.sent).toHaveLength(3);
  });

  it('sends a request refused as too long once more in long context, and names it', async () => {
    const r = repo();
    const s = standIn((req, long) =>
      long ? replyTo(req) : new JevError(400, 'Jev answered 400: max_tokens_exceeded', true)
    );
    const { code, out } = await run(r, [], KEY, s.ask);
    expect(code).toBe(0);
    expect(out[0]).toContain('long 3 ');
    expect(out.filter((l) => l.startsWith('long '))).toHaveLength(3);
    for (const items of readNotHomes(r.dataDir).values()) expect(items[0].values.long).toBe('true');
  });

  it('names a refused request, goes on and exits 1; a failing service exits 1', async () => {
    const r = repo();
    const refused = await run(
      r,
      [],
      KEY,
      standIn((req) =>
        (req.state as { record: { id: string } }).record.id === '201910073711'
          ? new JevError(400, 'Jev answered 400: no')
          : replyTo(req)
      ).ask
    );
    expect(refused.code).toBe(1);
    expect(refused.out[0]).toContain('asked 2 ');
    expect(refused.out[0]).toContain('refused 1 ');
    const failing = await run(repo(), [], KEY, standIn(() => new JevError(503, 'down')).ask);
    expect(failing.code).toBe(1);
    expect(failing.err).toContain('down');
  });

  it('exits 2 with no key and something to ask, and 2 for an argument it does not take', async () => {
    const r = repo();
    const none = await run(r, [], NO_KEY);
    expect(none.code).toBe(2);
    expect(none.err.join('\n')).toContain('no key');
    const limit = await run(r, ['--limit', '5'], KEY, standIn().ask);
    expect(limit.code).toBe(2);
    expect(limit.err.join('\n')).toContain('usage:');
    // Nothing to ask needs no key.
    await run(r, [], KEY, standIn().ask);
    expect((await run(r, [], NO_KEY)).code).toBe(0);
  });
});

describe('history known', () => {
  const known = (r: { root: string; dataDir: string }, args: string[]) => {
    const o = io();
    return {
      code: knownHomesCommand({ repoRoot: r.root, dataDir: r.dataDir, args, ...o.fns }),
      ...o
    };
  };

  it('prints the bars and none chosen while nothing is hand-read', async () => {
    const r = repo();
    await run(r, [], KEY, standIn().ask);
    const { code, out } = known(r, []);
    expect(code).toBe(0);
    expect(out[0]).toBe('hand-read 0 homes 0 not-homes 0 unsure 0');
    expect(out[1]).toBe('things asked 3 of 3');
    expect(out.filter((l) => l.startsWith('bar '))).toHaveLength(4);
    expect(out.at(-1)).toBe('chosen bar none');
    expect(out).toContain('unmatched 0');
  });

  it('chooses a bar only from matched hand-read homes figures, and exits 1 on an unmatched one', async () => {
    const r = repo();
    await run(r, [], KEY, standIn().ask);
    mkdirSync(join(r.root, 'reference/known'), { recursive: true });
    const entry = (over: object) => ({
      thing: 'permit:201910073710',
      source: 'datasf-permits-newcon',
      figure: 'proposedHomes',
      value: 5,
      reading: 'homes',
      why: 'a house',
      band: 'sample',
      ...over
    });
    const file = (figures: object[]) =>
      writeFileSync(join(r.root, 'reference/known/not-homes.json'), JSON.stringify({ figures }));
    file([entry({})]);
    const ok = known(r, []);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('unmatched 0');
    expect(ok.out.at(-1)).toBe('chosen bar 0.8');
    file([entry({}), entry({ value: 6 })]);
    const bad = known(r, []);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain('unmatched 1');
    expect(bad.out.some((l) => l.startsWith('unmatched permit:201910073710 proposedHomes 6'))).toBe(
      true
    );
    expect(bad.out.filter((l) => l.startsWith('bar '))).toHaveLength(4);
    file([entry({ value: 6 })]);
    expect(known(r, []).out.at(-1)).toBe('chosen bar none');
  });

  it('draws the sample by seed: the same seed the same draw, each with its record', async () => {
    const r = repo();
    await run(r, [], KEY, standIn((req) => replyTo(req, 0.05)).ask);
    const a = known(r, ['--sample', '--seed', '7']);
    const b = known(r, ['--sample', '--seed', '7']);
    expect(a.code).toBe(0);
    expect(a.out).toEqual(b.out);
    expect(a.out).toHaveLength(6);
    expect(a.out[0]).toMatch(/^\[0\.95,1\] permit:2019100737\d\d proposedHomes \d /);
    expect(JSON.parse(a.out[1]).descriptions[0].text).toBe('A building');
    expect(known(r, ['--seed', '7']).code).toBe(2);
    expect(known(r, ['--bogus']).err.join('\n')).toContain('usage:');
  });

  it('draws at most 20 a band, by a seed, from each band of 1 - dwellings', () => {
    const wanted = Array.from({ length: 30 }, (_, i) => ({
      thing: `permit:${i}`,
      hash: `h${i}`,
      asked: [],
      subject: { type: 'permit' as const, id: String(i) },
      request: { model: 'm', state: {}, questions: {} }
    }));
    const answers = new Map(
      wanted.map((w, i) => [
        w.hash,
        [
          {
            figures: { dwellings: i < 25 ? 0.1 : 0.4, value: i },
            values: { source: 's', figure: 'homes' }
          }
        ] as never
      ])
    );
    const draw = sampleFigures(wanted, answers, 3);
    expect(draw.filter((d) => d.band === '[0.9,0.95)')).toHaveLength(20);
    expect(draw.filter((d) => d.band === '[0.5,0.8)')).toHaveLength(5);
    expect(new Set(draw.map((d) => d.thing)).size).toBe(25);
    expect(sampleFigures(wanted, answers, 3)).toEqual(draw);
    expect(sampleFigures(wanted, answers, 4)).not.toEqual(draw);
  });
});
