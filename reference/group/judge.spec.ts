import { createHash } from 'node:crypto';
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
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim, DerivedItem, Subject } from '../lib/claim';
import { repoRoot } from '../test/fixture';
import { CANDIDATE_RULES_PATH, candidates, readCandidateRules } from './candidates';
import { claim, kase, linkClaim, lot, permit } from './fixture';
import {
  checkRequestHash,
  currentCheck,
  FINDINGS_DIR,
  findingHash,
  passageHash,
  readChecks,
  rulings,
  supportRequest,
  type CheckState,
  type Finding
} from './findings';
import { JevError, type Ask, type JevReply } from './jev';
import { judge, judgeCommand, MAX_REQUEST_CHARS, wantedPairs, type Wanted } from './judge';
import { readPolicy } from './policy';
import { judgmentItem, readAnswers, readJudgments, readRepeats } from './judgments';
import { readQuestions, type JevRequest } from './questions';
import { pairState, stateHash, type PairState } from './state';
import { stated } from './stated';
import { writeRepo } from './test-repo';
import { buildIndex } from './things';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'judge-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const Q = readQuestions(repoRoot);
const DAY = '2026-12-12';
const C: Subject = { type: 'case', id: '2015-000453PRJ' };

/** A reply in the form to any pair request. */
function replyTo(req: JevRequest): JevReply {
  return {
    model: req.model,
    answers: {
      relation: {
        type: 'choice',
        choice: 'same',
        confidence: 0.9,
        probabilities: { same: 0.96, part: 0.01, resumed: 0.01, replaced: 0.01, unrelated: 0.01 }
      },
      records_say: { type: 'noul', noul: 0.8 },
      same_work: { type: 'noul', noul: 0.9 },
      takes_place: { type: 'noul', noul: 0.1 },
      same_building: {
        type: 'score',
        score: 2,
        confidence: 1,
        legend: { '0': 'a', '1': 'b', '2': 'c' },
        probabilities: { '0': 0, '1': 0, '2': 1 }
      },
      earlier_built: { type: 'noul', noul: 0.7 },
      earlier_stopped: { type: 'noul', noul: 0.2 }
    },
    usage: { input_tokens: 100 }
  };
}

type How = 'ok' | 'bad' | 'fail' | 'refuse' | 'big' | 'big-refuse' | 'big-fail';
const REFUSAL = 'Jev answered 400: Request exceeds the model context window limits';
const TOO_LONG = 'Jev answered 400: max_tokens_exceeded';
/** The stand-in for Jev: records each request; answers by the request's `state.n` from a table. */
function standIn(table: Record<number, How> = {}, o: { onRequest?: number } = {}) {
  const requests: JevRequest[] = [];
  const sent: { n: number; long: boolean }[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const ask: Ask = async (req, opts) => {
    requests.push(req);
    sent.push({ n: (req.state as { n: number }).n, long: opts?.long === true });
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      // Yields to the other workers, so requests overlap as they do against the service.
      for (let i = 0; i < 3; i++) await Promise.resolve();
      const n = (req.state as { n: number }).n;
      const how = o.onRequest === requests.indexOf(req) + 1 ? 'fail' : (table[n] ?? 'ok');
      if (how === 'fail') throw new JevError(503, 'Jev answered 503: unavailable');
      if (how === 'refuse') throw new JevError(400, REFUSAL);
      if (how === 'big' || how === 'big-refuse' || how === 'big-fail') {
        if (!opts?.long) throw new JevError(400, TOO_LONG, true);
        if (how === 'big-refuse') throw new JevError(400, REFUSAL);
        if (how === 'big-fail') throw new JevError(503, 'Jev answered 503: unavailable');
      }
      const r = replyTo(req);
      if (how === 'bad') r.model = 'jev-0.0.1';
      return r;
    } finally {
      inFlight--;
    }
  };
  return { ask, requests, sent, max: () => maxInFlight };
}

const hashOf = (n: number): string => `${n}`.padStart(3, '0').padEnd(64, 'a');
const wantedOf = (n: number): Wanted => {
  const request: JevRequest = { model: Q.model, state: { n }, questions: {} };
  for (const name of Object.keys(Q.questions))
    if (name !== 'supports') request.questions[name] = Q.questions[name];
  return {
    hash: hashOf(n),
    a: C,
    b: { type: 'permit', id: `2019100737${String(n).padStart(2, '0')}` },
    rules: ['site/unnamed'],
    request,
    from: ['ca', 'cb']
  };
};
const haveOf = (n: number): DerivedItem => {
  const w = wantedOf(n);
  return judgmentItem({
    a: w.a,
    b: w.b,
    rules: w.rules,
    hash: w.hash,
    answers: readAnswers(replyTo(w.request), w.request),
    q: Q,
    day: '2026-12-01',
    from: w.from
  });
};
const mapOf = (items: DerivedItem[]): Map<string, DerivedItem> =>
  new Map(items.map((i) => [i.values.state, i]));

describe('judge', () => {
  it('asks only for the hashes it does not have', async () => {
    const jev = standIn();
    const had = haveOf(2);
    const r = await judge({
      wanted: [1, 2, 3].map(wantedOf),
      have: mapOf([had]),
      ask: jev.ask,
      q: Q,
      today: DAY
    });
    expect(jev.requests.map((q) => (q.state as { n: number }).n)).toEqual([1, 3]);
    expect(r).toMatchObject({ asked: 2, had: 1, removed: 0, unread: 0, tokens: 200, failed: null });
    expect(r.items.map((i) => i.values.state).sort()).toEqual([1, 2, 3].map(hashOf).sort());
    expect(r.items.map((i) => i.id)).toEqual([...r.items.map((i) => i.id)].sort());
    // A judgment already held keeps its day; a new one carries today's.
    expect(r.items.find((i) => i.values.state === hashOf(2))).toBe(had);
    expect(r.items.find((i) => i.values.state === hashOf(1))!.when).toEqual({ day: DAY });
    expect(r.items.find((i) => i.values.state === hashOf(1))!.from).toEqual(['ca', 'cb']);
  });

  it('removes a judgment whose candidate is gone', async () => {
    const jev = standIn();
    const r = await judge({
      wanted: [1, 2].map(wantedOf),
      have: mapOf([haveOf(1), haveOf(2), haveOf(9)]),
      ask: jev.ask,
      q: Q,
      today: DAY
    });
    expect(jev.requests).toHaveLength(0);
    expect(r).toMatchObject({ asked: 0, had: 2, removed: 1, unread: 0, failed: null });
    expect(r.items.map((i) => i.values.state)).not.toContain(hashOf(9));
    expect(r.items).toHaveLength(2);
  });

  it('stops cleanly with what it has when the service fails', async () => {
    const jev = standIn({}, { onRequest: 3 });
    const saves: DerivedItem[][] = [];
    const r = await judge({
      wanted: [1, 2, 3, 4, 5, 6].map(wantedOf),
      have: mapOf([haveOf(1)]),
      ask: jev.ask,
      q: Q,
      today: DAY,
      concurrency: 1,
      save: (items) => void saves.push(items)
    });
    expect(jev.requests).toHaveLength(3);
    expect(r.failed).toBe('Jev answered 503: unavailable');
    expect(r).toMatchObject({ asked: 2, had: 1, unread: 0 });
    expect(r.items.map((i) => i.values.state).sort()).toEqual([1, 2, 3].map(hashOf).sort());
    expect(saves.at(-1)).toEqual(r.items);
  });

  it('counts a request refused with a 4xx apart, names it, and asks the rest', async () => {
    const jev = standIn({ 2: 'refuse' });
    const saves: DerivedItem[][] = [];
    const r = await judge({
      wanted: [1, 2, 3].map(wantedOf),
      have: new Map(),
      ask: jev.ask,
      q: Q,
      today: DAY,
      concurrency: 1,
      save: (items) => void saves.push(items)
    });
    expect(jev.requests).toHaveLength(3);
    expect(r).toMatchObject({ asked: 2, unread: 0, failed: null, stopped: false });
    const w = wantedOf(2);
    expect(r.refused).toEqual([
      {
        a: 'case:2015-000453PRJ',
        b: `permit:${w.b.id}`,
        chars: JSON.stringify(w.request).length,
        message: REFUSAL
      }
    ]);
    expect(r.items.map((i) => i.values.state).sort()).toEqual([1, 3].map(hashOf).sort());
    expect(saves.at(-1)).toEqual(r.items);
  });

  it('stops asking when more than 100 requests are refused in one run', async () => {
    const all = Object.fromEntries(
      Array.from({ length: 150 }, (_, i) => [i + 1, 'refuse'])
    ) as Record<number, How>;
    const jev = standIn(all);
    const r = await judge({
      wanted: Array.from({ length: 150 }, (_, i) => wantedOf(i + 1)),
      have: new Map(),
      ask: jev.ask,
      q: Q,
      today: DAY,
      concurrency: 1
    });
    expect(jev.requests).toHaveLength(101);
    expect(r.refused).toHaveLength(101);
    expect(r).toMatchObject({ stopped: true, failed: null, asked: 0 });
  });

  it('still stops the run on a 5xx after retries, not counting it refused', async () => {
    const jev = standIn({ 2: 'fail' });
    const r = await judge({
      wanted: [1, 2, 3].map(wantedOf),
      have: new Map(),
      ask: jev.ask,
      q: Q,
      today: DAY,
      concurrency: 1
    });
    expect(r.failed).toBe('Jev answered 503: unavailable');
    expect(r.refused).toEqual([]);
    expect(jev.requests).toHaveLength(2);
  });

  it('sends a request refused for size once more in long context, and marks its row long', async () => {
    const jev = standIn({ 2: 'big' });
    const r = await judge({
      wanted: [1, 2, 3].map(wantedOf),
      have: new Map(),
      ask: jev.ask,
      q: Q,
      today: DAY,
      concurrency: 1
    });
    expect(jev.sent).toEqual([
      { n: 1, long: false },
      { n: 2, long: false },
      { n: 2, long: true },
      { n: 3, long: false }
    ]);
    expect(r).toMatchObject({ asked: 3, refused: [], failed: null, stopped: false });
    const w = wantedOf(2);
    expect(r.long).toEqual([
      { a: 'case:2015-000453PRJ', b: `permit:${w.b.id}`, chars: JSON.stringify(w.request).length }
    ]);
    const byHash = new Map(r.items.map((i) => [i.values.state, i]));
    expect(byHash.get(hashOf(2))!.values.long).toBe('true');
    expect('long' in byHash.get(hashOf(1))!.values).toBe(false);
    expect('long' in byHash.get(hashOf(3))!.values).toBe(false);
  });

  it('counts a request refused in long context too as refused once, with the second message', async () => {
    const jev = standIn({ 2: 'big-refuse' });
    const r = await judge({
      wanted: [1, 2, 3].map(wantedOf),
      have: new Map(),
      ask: jev.ask,
      q: Q,
      today: DAY,
      concurrency: 1
    });
    expect(r.refused.map((x) => x.message)).toEqual([REFUSAL]);
    expect(r.long).toEqual([]);
    expect(r.items.map((i) => i.values.state)).not.toContain(hashOf(2));
    expect(jev.sent.filter((x) => x.n === 2)).toEqual([
      { n: 2, long: false },
      { n: 2, long: true }
    ]);
  });

  it('does not send another kind of 400 in long context, and a 5xx in long context stops the run', async () => {
    const other = standIn({ 2: 'refuse' });
    await judge({
      wanted: [1, 2].map(wantedOf),
      have: new Map(),
      ask: other.ask,
      q: Q,
      today: DAY,
      concurrency: 1
    });
    expect(other.sent.some((x) => x.long)).toBe(false);
    const down = standIn({ 2: 'big-fail' });
    const r = await judge({
      wanted: [1, 2, 3].map(wantedOf),
      have: new Map(),
      ask: down.ask,
      q: Q,
      today: DAY,
      concurrency: 1
    });
    expect(r.failed).toBe('Jev answered 503: unavailable');
    expect(r.refused).toEqual([]);
  });

  it('does not count long answers toward the 100 refused', async () => {
    const all = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [i + 1, 'big'])) as Record<
      number,
      How
    >;
    const jev = standIn(all);
    const r = await judge({
      wanted: Array.from({ length: 120 }, (_, i) => wantedOf(i + 1)),
      have: new Map(),
      ask: jev.ask,
      q: Q,
      today: DAY,
      concurrency: 1
    });
    expect(r).toMatchObject({ asked: 120, stopped: false, refused: [] });
    expect(r.long).toHaveLength(120);
  });

  it('waits for the requests in flight when one fails', async () => {
    const jev = standIn({ 1: 'fail' });
    const r = await judge({
      wanted: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(wantedOf),
      have: new Map(),
      ask: jev.ask,
      q: Q,
      today: DAY,
      concurrency: 3
    });
    expect(r.failed).not.toBeNull();
    // 1 failed with 2 and 3 in flight; those two are kept and nothing more is asked.
    expect(jev.requests).toHaveLength(3);
    expect(r.asked).toBe(2);
    expect(r.items).toHaveLength(2);
  });

  it('counts a reply it cannot read and goes on', async () => {
    const jev = standIn({ 2: 'bad' });
    const r = await judge({
      wanted: [1, 2, 3].map(wantedOf),
      have: new Map(),
      ask: jev.ask,
      q: Q,
      today: DAY
    });
    expect(r).toMatchObject({ asked: 2, had: 0, unread: 1, failed: null, tokens: 300 });
    expect(r.items.map((i) => i.values.state)).not.toContain(hashOf(2));
  });

  it('sends no request over 500,000 characters and sets it apart, not unread', async () => {
    expect(MAX_REQUEST_CHARS).toBe(500_000);
    const jev = standIn();
    const big = wantedOf(2);
    big.request = { ...big.request, state: { n: 2, pad: 'x'.repeat(500_001) } };
    // One of the 55 pairs' size, over the old 200,000, is sent.
    const long = wantedOf(4);
    long.request = { ...long.request, state: { n: 4, pad: 'x'.repeat(263_000) } };
    const r = await judge({
      wanted: [wantedOf(1), big, long],
      have: new Map(),
      ask: jev.ask,
      q: Q,
      today: DAY
    });
    expect(jev.requests).toHaveLength(2);
    expect(r).toMatchObject({ asked: 2, unread: 0, failed: null });
    expect(r.tooLarge).toEqual([
      {
        a: 'case:2015-000453PRJ',
        b: 'permit:201910073702',
        chars: JSON.stringify(big.request).length
      }
    ]);
    // A request too large takes no place under `limit`.
    const limited = standIn();
    const l = await judge({
      wanted: [big, wantedOf(1), wantedOf(3)],
      have: new Map(),
      ask: limited.ask,
      q: Q,
      today: DAY,
      limit: 2
    });
    expect(limited.requests).toHaveLength(2);
    expect(l.asked).toBe(2);
    expect(l.tooLarge).toHaveLength(1);
  });

  it('never asks more than `concurrency` at once, nor more than `limit` in all', async () => {
    const wanted = Array.from({ length: 40 }, (_, i) => wantedOf(i + 1));
    const a = standIn();
    const r = await judge({
      wanted,
      have: new Map(),
      ask: a.ask,
      q: Q,
      today: DAY,
      concurrency: 4,
      limit: 25
    });
    expect(a.requests).toHaveLength(25);
    expect(a.max()).toBe(4);
    expect(r.asked).toBe(25);
    expect(a.requests.map((q) => (q.state as { n: number }).n)).toEqual(
      Array.from({ length: 25 }, (_, i) => i + 1)
    );
    const b = standIn();
    await judge({ wanted, have: new Map(), ask: b.ask, q: Q, today: DAY });
    expect(b.requests).toHaveLength(40);
    expect(b.max()).toBe(8);
  });

  it('saves what it has before an unexpected error leaves it', async () => {
    const jev = standIn();
    let calls = 0;
    const ask: Ask = async (req) => {
      calls++;
      if (calls === 3) throw new RangeError('a programming error');
      return jev.ask(req);
    };
    const saves: DerivedItem[][] = [];
    const run = judge({
      wanted: [1, 2, 3, 4, 5].map(wantedOf),
      have: mapOf([haveOf(1)]),
      ask,
      q: Q,
      today: DAY,
      concurrency: 1,
      save: (items) => void saves.push(items)
    });
    await expect(run).rejects.toThrow(RangeError);
    expect(calls).toBe(3);
    expect(saves.length).toBeGreaterThan(0);
    expect(
      saves
        .at(-1)!
        .map((i) => i.values.state)
        .sort()
    ).toEqual([1, 2, 3].map(hashOf).sort());
  });

  it('saves every `saveEvery` answers and at the end', async () => {
    const jev = standIn();
    const saves: number[] = [];
    await judge({
      wanted: [1, 2, 3, 4, 5].map(wantedOf),
      have: new Map(),
      ask: jev.ask,
      q: Q,
      today: DAY,
      concurrency: 1,
      saveEvery: 2,
      save: (items) => void saves.push(items.length)
    });
    expect(saves).toEqual([2, 4, 5]);
  });
});

describe('wantedPairs', () => {
  it('builds each candidate pair state, its hash and the pair request', () => {
    const { index, s, pairs } = world();
    const wanted = wantedPairs(index, s, pairs, Q);
    expect(wanted).toHaveLength(pairs.length);
    const w = wanted[0];
    expect(w.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(w.request).sort()).toEqual(['model', 'questions', 'state']);
    expect(Object.keys(w.request.questions)).not.toContain('supports');
    expect(w.a.type).toBe('case');
    expect(w.from).toHaveLength(2);
    expect(w.rules).toEqual(pairs[0].rules);
    expect(new Set(wanted.map((x) => x.hash)).size).toBe(wanted.length);
  });
});

// ---- judgeCommand, on a temporary repository with hand-built evidence ----

const NEW = 'datasf-permits-newcon';
const PRJ = 'datasf-planning-projects';
function claims(): Claim[] {
  const out: Claim[] = [
    claim(PRJ, kase('2015-000453PRJ'), 'filed', {
      day: '2015-03-01',
      values: { description: 'New building with 40 homes' }
    }),
    linkClaim(PRJ, kase('2015-000453PRJ'), lot('0001001'), 'blklot')
  ];
  for (const id of ['201910073782', '201910073783', '202001010001']) {
    out.push(
      claim(NEW, permit(id), 'filed', {
        day: `${id.slice(0, 4)}-${id.slice(4, 6)}-01`,
        values: { description: `Erect a building, permit ${id}` },
        figures: { proposedHomes: 40 }
      }),
      linkClaim(NEW, permit(id), lot('0001001'), 'blklot')
    );
  }
  return out;
}
function world() {
  const index = buildIndex(claims(), new Map());
  const s = stated(index);
  const { pairs } = candidates(index, s, readCandidateRules(repoRoot));
  return { index, s, pairs };
}
function repo(): { root: string; dataDir: string } {
  const root = temp();
  return { root, dataDir: writeRepo(root, claims()) };
}
const io = () => {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    o: { out: (l: string) => void out.push(l), err: (l: string) => void err.push(l) }
  };
};
const KEYED = { TYPESAFE_API_KEY: 'test-key-not-real' };

describe('judgeCommand', () => {
  it('prints what it would ask and asks nothing under --dry-run', async () => {
    const { root, dataDir } = repo();
    const { index, s, pairs } = world();
    const wanted = wantedPairs(index, s, pairs, Q);
    const chars = wanted.reduce((n, w) => n + JSON.stringify(w.request).length, 0);
    const jev = standIn();
    const t = io();
    const code = await judgeCommand({
      repoRoot: root,
      rawDir: join(root, 'raw'),
      dataDir,
      args: ['--dry-run'],
      env: {},
      today: DAY,
      ask: jev.ask,
      ...t.o
    });
    expect(code).toBe(0);
    expect(t.out).toEqual([
      `wanted ${wanted.length} had 0 to ask ${wanted.length} too large 0 about ${Math.round(chars / 4)} tokens`
    ]);
    expect(wanted.length).toBeGreaterThan(2);
    expect(jev.requests).toHaveLength(0);
    expect(readJudgments(dataDir).size).toBe(0);

    const limited = io();
    await judgeCommand({
      repoRoot: root,
      rawDir: join(root, 'raw'),
      dataDir,
      args: ['--dry-run', '--limit', '2'],
      env: {},
      today: DAY,
      ask: jev.ask,
      ...limited.o
    });
    expect(limited.out[0]).toMatch(
      new RegExp(`^wanted ${wanted.length} had 0 to ask 2 too large 0 about \\d+ tokens$`)
    );
  });

  it('exits 2 with no key and something to ask, and 0 with no key and nothing to ask', async () => {
    const { root, dataDir } = repo();
    const jev = standIn();
    const none = io();
    expect(
      await judgeCommand({
        repoRoot: root,
        rawDir: join(root, 'raw'),
        dataDir,
        args: [],
        env: {},
        today: DAY,
        ask: jev.ask,
        ...none.o
      })
    ).toBe(2);
    expect(none.err).toEqual(['no key: run jev with-key -- npx tsx reference/cli.ts judge']);
    expect(jev.requests).toHaveLength(0);

    const first = io();
    expect(
      await judgeCommand({
        repoRoot: root,
        rawDir: join(root, 'raw'),
        dataDir,
        args: [],
        env: KEYED,
        today: DAY,
        ask: jev.ask,
        ...first.o
      })
    ).toBe(0);
    const n = jev.requests.length;
    expect(first.out).toEqual([
      `asked ${n} had 0 removed 0 unread 0 too large 0 refused 0 long 0 tokens ${n * 100}`
    ]);
    expect(readJudgments(dataDir).size).toBe(n);
    expect(first.out.join('\n') + first.err.join('\n')).not.toContain('test-key-not-real');

    const again = io();
    expect(
      await judgeCommand({
        repoRoot: root,
        rawDir: join(root, 'raw'),
        dataDir,
        args: [],
        env: {},
        today: DAY,
        ask: jev.ask,
        ...again.o
      })
    ).toBe(0);
    expect(again.out).toEqual([
      `asked 0 had ${n} removed 0 unread 0 too large 0 refused 0 long 0 tokens 0`
    ]);
    expect(jev.requests).toHaveLength(n);
  });

  it('asks the next ones on a second limited run', async () => {
    const { root, dataDir } = repo();
    const jev = standIn();
    const a = io();
    await judgeCommand({
      repoRoot: root,
      rawDir: join(root, 'raw'),
      dataDir,
      args: ['--limit', '2'],
      env: KEYED,
      today: DAY,
      ask: jev.ask,
      ...a.o
    });
    expect(a.out).toEqual([
      'asked 2 had 0 removed 0 unread 0 too large 0 refused 0 long 0 tokens 200'
    ]);
    const b = io();
    await judgeCommand({
      repoRoot: root,
      rawDir: join(root, 'raw'),
      dataDir,
      args: ['--limit', '2', '--concurrency', '1'],
      env: KEYED,
      today: DAY,
      ask: jev.ask,
      ...b.o
    });
    expect(b.out).toEqual([
      'asked 2 had 2 removed 0 unread 0 too large 0 refused 0 long 0 tokens 200'
    ]);
    expect(new Set(jev.requests.map((r) => JSON.stringify(r.state))).size).toBe(4);
  });

  it('exits 1 after writing what it has when the service fails', async () => {
    const { root, dataDir } = repo();
    const jev = standIn({}, { onRequest: 3 });
    const t = io();
    const code = await judgeCommand({
      repoRoot: root,
      rawDir: join(root, 'raw'),
      dataDir,
      args: ['--concurrency', '1'],
      env: KEYED,
      today: DAY,
      ask: jev.ask,
      ...t.o
    });
    expect(code).toBe(1);
    expect(t.out).toEqual([
      'asked 2 had 0 removed 0 unread 0 too large 0 refused 0 long 0 tokens 200'
    ]);
    expect(t.err).toEqual(['Jev answered 503: unavailable']);
    expect(readJudgments(dataDir).size).toBe(2);
  });

  it('names a refused pair with its size and goes on, exits 1, and asks only it on the next run', async () => {
    const { root, dataDir } = repo();
    const { index, s, pairs } = world();
    const wanted = wantedPairs(index, s, pairs, Q);
    expect(wanted.length).toBeGreaterThanOrEqual(3);
    const target = wanted[1];
    const jev = standIn();
    const asked: string[] = [];
    let refuseIt = true;
    const ask: Ask = async (req) => {
      asked.push(JSON.stringify(req));
      if (refuseIt && JSON.stringify(req) === JSON.stringify(target.request))
        throw new JevError(400, REFUSAL);
      return jev.ask(req);
    };
    const args = { repoRoot: root, rawDir: join(root, 'raw'), dataDir, today: DAY, ask };
    const t = io();
    expect(await judgeCommand({ ...args, args: ['--concurrency', '1'], env: KEYED, ...t.o })).toBe(
      1
    );
    const key = (x: Subject) => `${x.type}:${x.id}`;
    const n = wanted.length;
    expect(t.out).toEqual([
      `asked ${n - 1} had 0 removed 0 unread 0 too large 0 refused 1 long 0 tokens ${(n - 1) * 100}`,
      `refused ${key(target.a)} ${key(target.b)} ${JSON.stringify(target.request).length} ${REFUSAL}`
    ]);
    expect(asked).toHaveLength(n);
    expect(readJudgments(dataDir).size).toBe(n - 1);
    expect(readJudgments(dataDir).has(target.hash)).toBe(false);

    const dry = io();
    await judgeCommand({ ...args, args: ['--dry-run'], env: {}, ...dry.o });
    expect(dry.out[0]).toMatch(new RegExp(`^wanted ${n} had ${n - 1} to ask 1 too large 0 `));
    refuseIt = false;
    const again = io();
    expect(await judgeCommand({ ...args, args: [], env: KEYED, ...again.o })).toBe(0);
    expect(asked).toHaveLength(n + 1);
    expect(asked.at(-1)).toBe(JSON.stringify(target.request));
  });

  it('prints a long line for a pair answered in long context, writes it, and holds it next run', async () => {
    const { root, dataDir } = repo();
    const { index, s, pairs } = world();
    const wanted = wantedPairs(index, s, pairs, Q);
    const target = wanted[1];
    const jev = standIn();
    const sent: { req: string; long: boolean }[] = [];
    const ask: Ask = async (req, opts) => {
      sent.push({ req: JSON.stringify(req), long: opts?.long === true });
      if (JSON.stringify(req) === JSON.stringify(target.request) && !opts?.long)
        throw new JevError(400, TOO_LONG, true);
      return jev.ask(req);
    };
    const args = { repoRoot: root, rawDir: join(root, 'raw'), dataDir, today: DAY, ask };
    const t = io();
    expect(await judgeCommand({ ...args, args: ['--concurrency', '1'], env: KEYED, ...t.o })).toBe(
      0
    );
    const key = (x: Subject) => `${x.type}:${x.id}`;
    const n = wanted.length;
    expect(t.out).toEqual([
      `asked ${n} had 0 removed 0 unread 0 too large 0 refused 0 long 1 tokens ${n * 100}`,
      `long ${key(target.a)} ${key(target.b)} ${JSON.stringify(target.request).length}`
    ]);
    expect(sent.filter((x) => x.long).map((x) => x.req)).toEqual([JSON.stringify(target.request)]);
    const held = readJudgments(dataDir);
    expect(held.get(target.hash)!.values.long).toBe('true');
    expect([...held.values()].filter((i) => 'long' in i.values)).toHaveLength(1);
    const dry = io();
    await judgeCommand({ ...args, args: ['--dry-run'], env: {}, ...dry.o });
    expect(dry.out[0]).toMatch(new RegExp(`^wanted ${n} had ${n} to ask 0 too large 0 `));
  });

  it('prints that it stopped when more than 100 requests are refused, and exits 1', async () => {
    // Twenty permits and a case on one lot: 210 candidate pairs, every one refused.
    const many: Claim[] = [
      claim(PRJ, kase('2015-000453PRJ'), 'filed', {
        day: '2015-03-01',
        values: { description: 'x' }
      }),
      linkClaim(PRJ, kase('2015-000453PRJ'), lot('0001001'), 'blklot')
    ];
    for (let i = 0; i < 20; i++) {
      const id = `2019100737${String(i).padStart(2, '0')}`;
      many.push(
        claim(NEW, permit(id), 'filed', {
          day: '2019-10-01',
          values: { description: `Erect ${id}` },
          figures: { proposedHomes: 40 }
        }),
        linkClaim(NEW, permit(id), lot('0001001'), 'blklot')
      );
    }
    const root = temp();
    const dataDir = writeRepo(root, many);
    let calls = 0;
    const ask: Ask = async () => {
      calls++;
      throw new JevError(400, REFUSAL);
    };
    const t = io();
    const code = await judgeCommand({
      repoRoot: root,
      rawDir: join(root, 'raw'),
      dataDir,
      args: ['--concurrency', '1'],
      env: KEYED,
      today: DAY,
      ask,
      ...t.o
    });
    expect(code).toBe(1);
    expect(calls).toBe(101);
    expect(t.out[0]).toBe(
      'asked 0 had 0 removed 0 unread 0 too large 0 refused 101 long 0 tokens 0'
    );
    expect(t.out.filter((l) => l.startsWith('refused '))).toHaveLength(101);
    expect(t.err).toEqual(['stopped: more than 100 refused']);
    expect(readJudgments(dataDir).size).toBe(0);
  });

  it('counts a request over 500,000 characters apart from to ask, and names its pair', async () => {
    // One permit's description is long enough that every pair holding it is over the size.
    const big = claims().map((c) =>
      c.about.id === '201910073782' && c.event === 'filed'
        ? { ...c, values: { ...c.values, description: 'Erect a building. '.repeat(28_000) } }
        : c
    );
    const root = temp();
    const dataDir = writeRepo(root, big);
    const index = buildIndex(big, new Map());
    const s = stated(index);
    const wanted = wantedPairs(
      index,
      s,
      candidates(index, s, readCandidateRules(repoRoot)).pairs,
      Q
    );
    const size = (w: Wanted) => JSON.stringify(w.request).length;
    const over = wanted.filter((w) => size(w) > MAX_REQUEST_CHARS);
    const fit = wanted.filter((w) => size(w) <= MAX_REQUEST_CHARS);
    expect(over.length).toBeGreaterThan(0);
    expect(fit.length).toBeGreaterThan(0);
    const key = (x: Subject) => `${x.type}:${x.id}`;
    const fitChars = fit.reduce((n, w) => n + size(w), 0);

    const jev = standIn();
    const dry = io();
    const args = { repoRoot: root, rawDir: join(root, 'raw'), dataDir, today: DAY, ask: jev.ask };
    expect(await judgeCommand({ ...args, args: ['--dry-run'], env: {}, ...dry.o })).toBe(0);
    expect(dry.out).toEqual([
      `wanted ${wanted.length} had 0 to ask ${fit.length} too large ${over.length} about ${Math.round(fitChars / 4)} tokens`
    ]);
    expect(jev.requests).toHaveLength(0);

    const t = io();
    expect(await judgeCommand({ ...args, args: [], env: KEYED, ...t.o })).toBe(0);
    expect(jev.requests).toHaveLength(fit.length);
    expect(t.out).toEqual([
      `asked ${fit.length} had 0 removed 0 unread 0 too large ${over.length} refused 0 long 0 tokens ${fit.length * 100}`,
      ...over.map((w) => `too large ${key(w.a)} ${key(w.b)} ${size(w)}`)
    ]);

    // Asked again, the pairs that fit are held and the pairs too large are still apart.
    const again = io();
    await judgeCommand({ ...args, args: ['--dry-run'], env: {}, ...again.o });
    expect(again.out).toEqual([
      `wanted ${wanted.length} had ${fit.length} to ask 0 too large ${over.length} about 0 tokens`
    ]);
  });

  it('exits 2 on a bad argument or missing evidence', async () => {
    const { root, dataDir } = repo();
    const t = io();
    expect(
      await judgeCommand({
        repoRoot: root,
        rawDir: join(root, 'raw'),
        dataDir,
        args: ['--limit', 'x'],
        env: KEYED,
        today: DAY,
        ask: standIn().ask,
        ...t.o
      })
    ).toBe(2);
    const u = io();
    expect(
      await judgeCommand({
        repoRoot: root,
        rawDir: join(root, 'raw'),
        dataDir: join(root, 'nowhere'),
        args: [],
        env: KEYED,
        today: DAY,
        ask: standIn().ask,
        ...u.o
      })
    ).toBe(2);
    expect(u.err[0]).toMatch(/no evidence/);
  });

  it('asks a calibration pair with its statement hidden under its own hash', async () => {
    const C2 = '2016-000001PRJ';
    const cs: Claim[] = [
      ...claims().filter((c) => c.about.id !== '201910073783'),
      linkClaim(PRJ, kase('2015-000453PRJ'), permit('201910073782'), 'building_permits'),
      claim(PRJ, kase(C2), 'filed', { day: '2016-01-01', values: { description: 'Shops' } }),
      linkClaim(PRJ, kase(C2), lot('0001001'), 'blklot')
    ];
    const index = buildIndex(cs, new Map());
    const s = stated(index);
    const { pairs } = candidates(index, s, readCandidateRules(repoRoot));
    expect(pairs.length).toBeGreaterThan(0);
    const candidate = pairs[0];
    const refiles = {
      source: 'pipeline/enrichment/refiles.json',
      sha256: '0',
      pairs: [
        {
          a: index.things.get(candidate.a)!.subject,
          b: index.things.get(candidate.b)!.subject,
          label: 'unrelated',
          confidence: 'high'
        }
      ],
      unmatched: []
    };
    const root = temp();
    const dataDir = writeRepo(root, cs, { refiles });
    const jev = standIn();
    const t = io();
    expect(
      await judgeCommand({
        repoRoot: root,
        rawDir: join(root, 'raw'),
        dataDir,
        args: [],
        env: KEYED,
        today: DAY,
        ask: jev.ask,
        ...t.o
      })
    ).toBe(0);
    const P = 'permit:201910073782';
    const hide = { permit: P, cases: ['case:2015-000453PRJ'] };
    const hidden = stateHash(pairState(index, s, P, 'case:2015-000453PRJ', hide), Q);
    const shown = stateHash(pairState(index, s, P, 'case:2015-000453PRJ'), Q);
    const other = stateHash(pairState(index, s, P, `case:${C2}`, hide), Q);
    const held = readJudgments(dataDir);
    expect(held.has(hidden)).toBe(true);
    expect(held.has(other)).toBe(true);
    expect(held.has(shown)).toBe(false);
    // The candidate that is also a review is asked once: every request is a distinct state.
    const states = jev.requests.map((r) => JSON.stringify(r.state));
    expect(new Set(states).size).toBe(states.length);
    expect(jev.requests).toHaveLength(pairs.length + 2);
    const asked = jev.requests
      .map((r) => r.state as PairState)
      .find((st) => stateHash(st, Q) === hidden)!;
    const permitSide = asked.earlier.id === '201910073782' ? asked.earlier : asked.later;
    expect(permitSide.with).toEqual([]);
    expect(permitSide.descriptions.map((d) => d.text)).toEqual([
      'Erect a building, permit [permit]'
    ]);
  });

  it('asks the hand-read pairs it holds no judgment for, once with a candidate of the same hash', async () => {
    const C2 = '2016-000001PRJ';
    const cs: Claim[] = [
      ...claims().filter((c) => c.about.id !== '201910073783'),
      linkClaim(PRJ, kase('2015-000453PRJ'), permit('201910073782'), 'building_permits'),
      claim(PRJ, kase(C2), 'filed', { day: '2016-01-01', values: { description: 'Shops' } }),
      linkClaim(PRJ, kase(C2), lot('0001001'), 'blklot')
    ];
    const index = buildIndex(cs, new Map());
    const s = stated(index);
    const { pairs } = candidates(index, s, readCandidateRules(repoRoot));
    const candidate = pairs[0];
    const P = 'permit:201910073782';
    const pair = (a: string, b: string, h: null) => ({
      a: a < b ? a : b,
      b: a < b ? b : a,
      band: 'A1',
      bands: ['A1'],
      read: 'RIGHT',
      reason: 'a reason',
      expect: ['same'],
      hide: h
    });
    const handRead = {
      source: 'notes',
      sha256: {},
      bands: { A1: 'a band' },
      // One is a candidate as it is; one is a pair of its own, with its statement shown.
      pairs: [pair(candidate.a, candidate.b, null), pair(P, `case:${C2}`, null)]
    };
    const root = temp();
    const dataDir = writeRepo(root, cs, { handRead });
    const jev = standIn();
    const t = io();
    expect(
      await judgeCommand({
        repoRoot: root,
        rawDir: join(root, 'raw'),
        dataDir,
        args: [],
        env: KEYED,
        today: DAY,
        ask: jev.ask,
        ...t.o
      })
    ).toBe(0);
    const own = stateHash(pairState(index, s, P, `case:${C2}`), Q);
    const held = readJudgments(dataDir);
    expect(held.has(own)).toBe(true);
    expect(held.has(stateHash(pairState(index, s, candidate.a, candidate.b), Q))).toBe(true);
    // The candidates, the two stated-hidden pairs, and the hand-read pair of its own; the
    // hand-read pair that is a candidate adds nothing.
    const states = jev.requests.map((r) => JSON.stringify(r.state));
    expect(new Set(states).size).toBe(states.length);
    expect(jev.requests).toHaveLength(pairs.length + 3);
  });

  it('sends a repeat refused as too long once more in long context and writes it long', async () => {
    const root = temp();
    const rules = { ...readCandidateRules(repoRoot), repeatSample: 2 };
    const dataDir = writeRepo(root, claims(), { rules: { [CANDIDATE_RULES_PATH]: rules } });
    const jev = standIn();
    const args = { repoRoot: root, rawDir: join(root, 'raw'), dataDir, ask: jev.ask };
    await judgeCommand({ ...args, args: [], env: KEYED, today: DAY, ...io().o });
    const firstTwo = [...readJudgments(dataDir).keys()].sort().slice(0, 2);
    const target = firstTwo[0];
    const sent: { hash: string; long: boolean }[] = [];
    const ask: Ask = async (req, opts) => {
      const hash = stateHash(req.state as PairState, Q);
      sent.push({ hash, long: opts?.long === true });
      if (hash === target && !opts?.long) throw new JevError(400, TOO_LONG, true);
      return jev.ask(req);
    };
    const t = io();
    const code = await judgeCommand({
      ...args,
      ask,
      args: ['--repeat', '--concurrency', '1'],
      env: KEYED,
      today: '2026-12-14',
      ...t.o
    });
    expect(code).toBe(0);
    expect(t.out[0]).toBe(
      'repeat asked 2 had 0 removed 0 unread 0 too large 0 refused 0 long 1 tokens 200'
    );
    expect(t.out[1]).toMatch(/^long \S+ \S+ \d+$/);
    expect(sent.filter((x) => x.hash === target).map((x) => x.long)).toEqual([false, true]);
    expect(sent.filter((x) => x.hash !== target).map((x) => x.long)).toEqual([false]);
    const repeats = readRepeats(dataDir);
    expect(repeats.get(target)!.values.long).toBe('true');
    expect('long' in repeats.get(firstTwo[1])!.values).toBe(false);
    // The judgments are not touched by a repeat.
    expect('long' in readJudgments(dataDir).get(target)!.values).toBe(false);

    const again = io();
    await judgeCommand({ ...args, ask, args: ['--repeat'], env: KEYED, today: DAY, ...again.o });
    expect(again.out).toEqual([
      'repeat asked 0 had 2 removed 0 unread 0 too large 0 refused 0 long 0 tokens 0'
    ]);
    expect(readRepeats(dataDir).get(target)!.values.long).toBe('true');
  });

  it('asks the repeats again and writes them apart, leaving the judgments as they were', async () => {
    const root = temp();
    const rules = { ...readCandidateRules(repoRoot), repeatSample: 2 };
    const dataDir = writeRepo(root, claims(), { rules: { [CANDIDATE_RULES_PATH]: rules } });
    const jev = standIn();
    await judgeCommand({
      repoRoot: root,
      rawDir: join(root, 'raw'),
      dataDir,
      args: [],
      env: KEYED,
      today: DAY,
      ask: jev.ask,
      ...io().o
    });
    const held = readJudgments(dataDir);
    const judgmentsDir = join(dataDir, 'judgments');
    const bytes = () =>
      readdirSync(judgmentsDir)
        .sort()
        .map((f) => `${f}:${readFileSync(join(judgmentsDir, f)).toString('base64')}`);
    const before = bytes();
    const n = jev.requests.length;

    const t = io();
    const code = await judgeCommand({
      repoRoot: root,
      rawDir: join(root, 'raw'),
      dataDir,
      args: ['--repeat'],
      env: KEYED,
      today: '2026-12-14',
      ask: jev.ask,
      ...t.o
    });
    expect(code).toBe(0);
    expect(t.out).toEqual([
      'repeat asked 2 had 0 removed 0 unread 0 too large 0 refused 0 long 0 tokens 200'
    ]);
    expect(jev.requests).toHaveLength(n + 2);
    const firstTwo = [...held.keys()].sort().slice(0, 2);
    expect(
      jev.requests
        .slice(n)
        .map((r) => stateHash(r.state as PairState, Q))
        .sort()
    ).toEqual(firstTwo);
    expect(bytes()).toEqual(before);
    expect(existsSync(join(dataDir, 'repeats', 'all.ndjson.br'))).toBe(true);
    expect(existsSync(join(dataDir, 'repeats', 'manifest.json'))).toBe(true);
    const repeats = readRepeats(dataDir);
    expect([...repeats.keys()].sort()).toEqual(firstTwo);
    for (const [hash, item] of repeats) {
      expect(item.id).toBe(`repeat#${hash.slice(0, 16)}`);
      expect(item.when).toEqual({ day: '2026-12-14' });
    }

    const again = io();
    await judgeCommand({
      repoRoot: root,
      rawDir: join(root, 'raw'),
      dataDir,
      args: ['--repeat'],
      env: KEYED,
      today: DAY,
      ask: jev.ask,
      ...again.o
    });
    expect(again.out).toEqual([
      'repeat asked 0 had 2 removed 0 unread 0 too large 0 refused 0 long 0 tokens 0'
    ]);
    expect(jev.requests).toHaveLength(n + 2);
    expect(bytes()).toEqual(before);
  });
});

// ---- judgeCommand and findings ----

const DOC = Buffer.from('<p>The permit 201910073782 carries out case 2015-000453PRJ.</p>');
const docSha = createHash('sha256').update(DOC).digest('hex');
/** The passage a check of `findingOf()` sends: the document's text, whole. */
const DOC_PASSAGE = ['The permit 201910073782 carries out case 2015-000453PRJ.'];
function findingOf(o: Partial<Finding> = {}): Finding {
  return {
    id: 'pass-1-a-1',
    kind: 'finding',
    records: [kase('2015-000453PRJ'), permit('201910073782')],
    relation: 'same',
    document: {
      title: 'Motion 1',
      publisher: 'San Francisco Planning',
      url: 'https://sfplanning.example/m1',
      retrieved: DAY,
      sha256: docSha,
      text: null
    },
    quote: 'the permit 201910073782 carries out case 2015-000453PRJ',
    by: 'agent',
    case: null,
    ...o
  };
}
/** A repository with the findings given and the document's bytes in its raw cache. */
function findingsRepo(findings: Finding[]): { root: string; dataDir: string; rawDir: string } {
  const r = repo();
  const rawDir = join(r.root, 'raw');
  mkdirSync(rawDir, { recursive: true });
  writeFileSync(join(rawDir, docSha), DOC);
  writeFindingsFile(r.root, findings);
  return { ...r, rawDir };
}
function writeFindingsFile(root: string, findings: Finding[]): void {
  mkdirSync(join(root, FINDINGS_DIR), { recursive: true });
  writeFileSync(join(root, FINDINGS_DIR, 'a.json'), JSON.stringify({ entries: findings }));
}
/** Answers pair requests as `standIn` does and a support request with `supports`. */
function withSupport(supports = 0.9) {
  const pairs = standIn();
  const support: JevRequest[] = [];
  const ask: Ask = async (req) => {
    if (!req.questions.supports) return pairs.ask(req);
    support.push(req);
    return {
      model: req.model,
      answers: { supports: { type: 'noul', noul: supports } },
      usage: { input_tokens: 10 }
    };
  };
  return { ask, support, pairs: pairs.requests };
}
async function run(
  r: { root: string; dataDir: string; rawDir: string },
  ask: Ask,
  args: string[] = []
) {
  const t = io();
  const code = await judgeCommand({
    repoRoot: r.root,
    dataDir: r.dataDir,
    rawDir: r.rawDir,
    args,
    env: KEYED,
    today: DAY,
    ask,
    ...t.o
  });
  return { code, out: t.out, err: t.err };
}

describe('judgeCommand and findings', () => {
  it('checks a new finding once and keeps the check', async () => {
    const r = findingsRepo([findingOf()]);
    const jev = withSupport();
    const first = await run(r, jev.ask);
    expect(first.code).toBe(0);
    expect(first.out[1]).toBe('findings 1 checked 1 had 0 refused 0 long 0 tokens 10');
    expect(jev.support).toHaveLength(1);
    expect(jev.support[0].questions).toEqual({ supports: Q.questions.supports });
    expect((jev.support[0].state as CheckState).passage).toEqual(DOC_PASSAGE);
    const checks = readChecks(r.dataDir);
    expect([...checks.keys()]).toEqual(['pass-1-a-1']);
    expect(checks.get('pass-1-a-1')!.values).toEqual({
      finding: findingHash(findingOf()),
      text: 'found',
      model: Q.model,
      request: checkRequestHash(findingOf(), world().index, Q),
      passage: passageHash(DOC_PASSAGE)
    });
    expect(checks.get('pass-1-a-1')!.figures).toEqual({ supports: 0.9 });

    const n = jev.pairs.length;
    const second = await run(r, jev.ask);
    expect(second.out).toEqual([
      `asked 0 had ${n} removed 0 unread 0 too large 0 refused 0 long 0 tokens 0`,
      'findings 1 checked 0 had 1 refused 0 long 0 tokens 0'
    ]);
    expect(jev.support).toHaveLength(1);
    expect(jev.pairs).toHaveLength(n);

    const dry = await run(r, jev.ask, ['--dry-run']);
    expect(dry.out).toEqual([
      `wanted ${n} had ${n} to ask 0 too large 0 about 0 tokens`,
      'findings 1 had 1 to check 0 too large 0 about 0 tokens'
    ]);
  });

  it('names a refused finding with its size, writes no check of it, and exits 1', async () => {
    const r = findingsRepo([findingOf()]);
    const jev = withSupport();
    const ask: Ask = async (req) => {
      if (req.questions.supports) throw new JevError(400, REFUSAL);
      return jev.ask(req);
    };
    const first = await run(r, ask);
    expect(first.code).toBe(1);
    const chars = JSON.stringify(supportRequest(findingOf(), world().index, Q, DOC_PASSAGE)).length;
    expect(first.out.slice(1)).toEqual([
      'findings 1 checked 0 had 0 refused 1 long 0 tokens 0',
      `refused pass-1-a-1 ${chars} ${REFUSAL}`
    ]);
    expect(readChecks(r.dataDir).size).toBe(0);
    const dry = await run(r, ask, ['--dry-run']);
    expect(dry.out[1]).toMatch(/^findings 1 had 0 to check 1 too large 0 /);
    const again = await run(r, jev.ask);
    expect(again.code).toBe(0);
    expect(again.out[1]).toBe('findings 1 checked 1 had 0 refused 0 long 0 tokens 10');
  });

  it('checks a finding refused for size once more in long context, marks the check long, and holds it next run', async () => {
    const r = findingsRepo([findingOf()]);
    const jev = withSupport();
    const sent: boolean[] = [];
    const ask: Ask = async (req, opts) => {
      if (req.questions.supports) {
        sent.push(opts?.long === true);
        if (!opts?.long) throw new JevError(400, TOO_LONG, true);
      }
      return jev.ask(req);
    };
    const first = await run(r, ask);
    expect(first.code).toBe(0);
    const chars = JSON.stringify(supportRequest(findingOf(), world().index, Q, DOC_PASSAGE)).length;
    expect(first.out.slice(1)).toEqual([
      'findings 1 checked 1 had 0 refused 0 long 1 tokens 10',
      `long pass-1-a-1 ${chars}`
    ]);
    expect(sent).toEqual([false, true]);
    const check = readChecks(r.dataDir).get('pass-1-a-1')!;
    expect(check.values.long).toBe('true');
    expect(check.figures).toEqual({ supports: 0.9 });
    const again = await run(r, ask);
    expect(again.out[1]).toBe('findings 1 checked 0 had 1 refused 0 long 0 tokens 0');
    expect(sent).toHaveLength(2);
  });

  it('sends a finding answered at once without the header and writes no long field', async () => {
    const r = findingsRepo([findingOf()]);
    const jev = withSupport();
    const sent: boolean[] = [];
    const ask: Ask = async (req, opts) => {
      if (req.questions.supports) sent.push(opts?.long === true);
      return jev.ask(req);
    };
    await run(r, ask);
    expect(sent).toEqual([false]);
    expect('long' in readChecks(r.dataDir).get('pass-1-a-1')!.values).toBe(false);
  });

  it('counts a finding refused in long context too as refused once, writing no check', async () => {
    const r = findingsRepo([findingOf()]);
    const jev = withSupport();
    const ask: Ask = async (req, opts) => {
      if (req.questions.supports)
        throw opts?.long ? new JevError(400, REFUSAL) : new JevError(400, TOO_LONG, true);
      return jev.ask(req);
    };
    const first = await run(r, ask);
    expect(first.code).toBe(1);
    expect(first.out[1]).toBe('findings 1 checked 0 had 0 refused 1 long 0 tokens 0');
    expect(first.out[2]).toMatch(new RegExp(`^refused pass-1-a-1 \\d+ ${REFUSAL}$`));
    expect(readChecks(r.dataDir).size).toBe(0);
  });

  it("counts the pairs refused toward the findings' 100 stop, and keeps what was answered", async () => {
    const { index, s, pairs } = world();
    const k = wantedPairs(index, s, pairs, Q).length;
    expect(k).toBeGreaterThan(0);
    expect(k).toBeLessThan(100);
    // One finding answered first (by id), then enough refused that pairs and findings pass 100.
    const answered = findingOf({ id: 'pass-1-a-000', relation: 'part' });
    const refusedFindings = Array.from({ length: 110 - k }, (_, i) =>
      findingOf({ id: `pass-1-a-${String(i + 1).padStart(3, '0')}` })
    );
    const r = findingsRepo([answered, ...refusedFindings]);
    const supportsAsked: string[] = [];
    const ask: Ask = async (req) => {
      if (!req.questions.supports) throw new JevError(400, REFUSAL);
      const claimed = (req.state as CheckState).claimed;
      supportsAsked.push(claimed);
      if (claimed !== 'part') throw new JevError(400, REFUSAL);
      return {
        model: req.model,
        answers: { supports: { type: 'noul', noul: 0.9 } },
        usage: { input_tokens: 10 }
      };
    };
    const t = await run(r, ask, ['--concurrency', '1']);
    expect(t.code).toBe(1);
    // The pairs alone do not stop the run: k refused, at most 100.
    expect(t.out[0]).toBe(
      `asked 0 had 0 removed 0 unread 0 too large 0 refused ${k} long 0 tokens 0`
    );
    // The findings stop when pairs and findings together pass 100: 101 - k findings refused.
    expect(supportsAsked).toHaveLength(1 + (101 - k));
    expect(t.out).toContain(
      `findings ${110 - k + 1} checked 1 had 0 refused ${101 - k} long 0 tokens 10`
    );
    expect(t.out.filter((l) => /^refused pass-1-a-\d+ /.test(l))).toHaveLength(101 - k);
    expect(t.err).toEqual(['stopped: more than 100 refused']);
    const checks = readChecks(r.dataDir);
    expect([...checks.keys()]).toEqual(['pass-1-a-000']);
    expect(checks.get('pass-1-a-000')!.figures).toEqual({ supports: 0.9 });
  });

  it('estimates the tokens of the findings it would check on a dry run', async () => {
    const r = findingsRepo([findingOf()]);
    const jev = withSupport();
    const dry = await run(r, jev.ask, ['--dry-run']);
    const req = supportRequest(findingOf(), world().index, Q, DOC_PASSAGE);
    const about = Math.round(JSON.stringify(req).length / 4);
    expect(dry.out[1]).toBe(`findings 1 had 0 to check 1 too large 0 about ${about} tokens`);
    expect(jev.support).toHaveLength(0);
  });

  it('keeps the pairs as they are when only the supports question changes', async () => {
    const r = findingsRepo([findingOf()]);
    const jev = withSupport();
    await run(r, jev.ask);
    const n = jev.pairs.length;
    const held = [...readJudgments(r.dataDir).keys()].sort();
    const q = readQuestions(repoRoot);
    const q2 = {
      ...q,
      supportsVersion: q.supportsVersion + 1,
      questions: { ...q.questions, supports: { type: 'noul', instructions: 'Another wording.' } }
    };
    writeFileSync(join(r.root, 'reference/rules/questions.json'), JSON.stringify(q2));
    const again = await run(r, jev.ask);
    expect(again.out).toEqual([
      `asked 0 had ${n} removed 0 unread 0 too large 0 refused 0 long 0 tokens 0`,
      'findings 1 checked 1 had 0 refused 0 long 0 tokens 10'
    ]);
    expect([...readJudgments(r.dataDir).keys()].sort()).toEqual(held);
    expect(jev.support.at(-1)!.questions.supports.instructions).toBe('Another wording.');
  });

  it('does not ask Jev about a finding whose line is not in its document', async () => {
    const r = findingsRepo([findingOf({ quote: 'the case was withdrawn' })]);
    const jev = withSupport();
    const first = await run(r, jev.ask);
    expect(first.out[1]).toBe('findings 1 checked 1 had 0 refused 0 long 0 tokens 0');
    expect(jev.support).toHaveLength(0);
    const check = readChecks(r.dataDir).get('pass-1-a-1')!;
    expect(check.values.text).toBe('not-found');
    expect(check.figures).toEqual({});
  });

  it('removes the check of a finding that is gone or changed', async () => {
    const two = [findingOf(), findingOf({ id: 'pass-1-a-2', relation: 'part' })];
    const r = findingsRepo(two);
    const jev = withSupport();
    await run(r, jev.ask);
    expect([...readChecks(r.dataDir).keys()]).toEqual(['pass-1-a-1', 'pass-1-a-2']);

    // The first is changed, the second gone.
    const changed = findingOf({ quote: 'carries out case 2015-000453PRJ' });
    writeFindingsFile(r.root, [changed]);
    const again = await run(r, jev.ask);
    expect(again.out[1]).toBe('findings 1 checked 1 had 0 refused 0 long 0 tokens 10');
    const checks = readChecks(r.dataDir);
    expect([...checks.keys()]).toEqual(['pass-1-a-1']);
    expect(checks.get('pass-1-a-1')!.values.finding).toBe(findingHash(changed));
    expect(jev.support).toHaveLength(3);

    writeFindingsFile(r.root, []);
    const none = await run(r, jev.ask);
    expect(none.out[1]).toBe('findings 0 checked 0 had 0 refused 0 long 0 tokens 0');
    expect(readChecks(r.dataDir).size).toBe(0);
  });

  it('keeps a text result found elsewhere when the bytes are not here', async () => {
    const r = findingsRepo([findingOf()]);
    const jev = withSupport();
    await run(r, jev.ask);
    // The supports question changes, so the finding is checked again, on a machine with no bytes.
    const q2 = { ...readQuestions(repoRoot), supportsVersion: Q.supportsVersion + 1 };
    writeFileSync(join(r.root, 'reference/rules/questions.json'), JSON.stringify(q2));
    const bare = { ...r, rawDir: join(r.root, 'empty') };
    const again = await run(bare, jev.ask);
    expect(again.code).toBe(0);
    expect(again.out).toEqual([
      expect.stringMatching(
        /^asked 0 had \d+ removed 0 unread 0 too large 0 refused 0 long 0 tokens 0$/
      ),
      'findings 1 checked 1 had 0 refused 0 long 0 tokens 10'
    ]);
    const check = readChecks(r.dataDir).get('pass-1-a-1')!;
    expect(check.rule.version).toBe(Q.supportsVersion + 1);
    expect(check.values.text).toBe('found');
  });

  it('sends no finding request over 500,000 characters: counted apart, named, and unchecked in group', async () => {
    // The case's description is long enough that the finding's request is over the size, while
    // the pairs, whose sides are the permits, are not all over it.
    const big = claims().map((c) =>
      c.about.id === '2015-000453PRJ' && c.event === 'filed'
        ? {
            ...c,
            values: { ...c.values, description: 'New building with 40 homes. '.repeat(18_000) }
          }
        : c
    );
    const root = temp();
    const dataDir = writeRepo(root, big);
    const rawDir = join(root, 'raw');
    mkdirSync(rawDir, { recursive: true });
    writeFileSync(join(rawDir, docSha), DOC);
    writeFindingsFile(root, [findingOf()]);
    const r = { root, dataDir, rawDir };
    const index = buildIndex(big, new Map());
    const chars = JSON.stringify(supportRequest(findingOf(), index, Q, DOC_PASSAGE)).length;
    expect(chars).toBeGreaterThan(MAX_REQUEST_CHARS);

    const jev = withSupport();
    const dry = await run(r, jev.ask, ['--dry-run']);
    expect(dry.out[1]).toBe('findings 1 had 0 to check 0 too large 1 about 0 tokens');
    const real = await run(r, jev.ask);
    expect(real.code).toBe(0);
    expect(jev.support).toHaveLength(0);
    expect(real.out.slice(-2)).toEqual([
      'findings 1 checked 0 had 0 refused 0 long 0 tokens 0',
      `too large pass-1-a-1 ${chars}`
    ]);
    expect(readChecks(r.dataDir).size).toBe(0);
    const { standings } = rulings(
      [findingOf()],
      readChecks(r.dataDir),
      (k) => index.things.has(k),
      readPolicy(repoRoot),
      currentCheck(index, Q)
    );
    expect(standings.map((x) => x.status)).toEqual(['unchecked']);
  });

  it('checks no finding about a record the evidence does not hold, and writes no checks without findings', async () => {
    const r = findingsRepo([
      findingOf({ records: [kase('2015-000453PRJ'), permit('209901010001')] })
    ]);
    const jev = withSupport();
    const first = await run(r, jev.ask);
    expect(first.out[1]).toBe('findings 1 checked 0 had 0 refused 0 long 0 tokens 0');
    expect(jev.support).toHaveLength(0);

    const plain = repo();
    const t = await run({ ...plain, rawDir: join(plain.root, 'raw') }, jev.ask);
    expect(t.out).toHaveLength(1);
    expect(existsSync(join(plain.dataDir, 'checks'))).toBe(false);
  });
});
