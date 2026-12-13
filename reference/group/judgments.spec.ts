import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { evidenceSchema, type DerivedItem, type Subject } from '../lib/claim';
import { readBucket, unpack } from '../lib/store';
import { repoRoot } from '../test/fixture';
import type { JevReply } from './jev';
import { pairRequest, readQuestions, RELATIONS, type JevRequest } from './questions';
import type { PairState } from './state';
import {
  answersOf,
  BadReply,
  judgmentItem,
  readAnswers,
  readJudgments,
  writeJudgments
} from './judgments';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'judgments-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const Q = readQuestions(repoRoot);
const DAY = '2026-12-12';
const HASH = 'abcdef0123456789'.padEnd(64, '7');
const STATE = { earlier: { id: '2015-000453PRJ' }, later: { id: '201910073782' } };
const REQ: JevRequest = pairRequest(STATE as unknown as PairState, Q);
const P: Subject = { type: 'permit', id: '201910073782' };
const C: Subject = { type: 'case', id: '2015-000453PRJ' };

/** A full reply to REQ: relation `resumed`, level probabilities 0.05, 0.1, 0.85. */
function goodReply(): JevReply {
  return {
    model: 'jev-1.14.0',
    answers: {
      relation: {
        type: 'choice',
        choice: 'resumed',
        confidence: 0.6,
        probabilities: { same: 0.1, part: 0.05, resumed: 0.7, replaced: 0.1, unrelated: 0.05 }
      },
      records_say: { type: 'noul', noul: 0.8 },
      same_work: { type: 'noul', noul: 0.3 },
      takes_place: { type: 'noul', noul: 0.4 },
      same_building: {
        type: 'score',
        score: 1.8,
        confidence: 0.7,
        legend: { '0': 'a', '1': 'b', '2': 'c' },
        probabilities: { '0': 0.05, '1': 0.1, '2': 0.85 }
      },
      earlier_built: { type: 'noul', noul: 0.1 },
      earlier_stopped: { type: 'noul', noul: 0.9 }
    },
    usage: { input_tokens: 1500 }
  };
}

const item = (hash: string, a: Subject, b: Subject): DerivedItem =>
  judgmentItem({
    a,
    b,
    rules: ['site/unnamed', 'site/groups'],
    hash,
    answers: readAnswers(goodReply(), REQ),
    q: Q,
    day: DAY,
    from: [`claim-of-${a.id}`, `claim-of-${b.id}`]
  });

describe('a judgment', () => {
  it('writes a judgment in the form, with every answer and its probabilities', () => {
    const answers = readAnswers(goodReply(), REQ);
    const j = judgmentItem({
      a: C,
      b: P,
      rules: ['site/unnamed', 'site/groups'],
      hash: HASH,
      answers,
      q: Q,
      day: DAY,
      from: ['datasf-planning-projects#c:filed', 'datasf-permits-newcon#p:filed']
    });
    expect(evidenceSchema.safeParse(j).success).toBe(true);
    expect(j.id).toBe('judgment#abcdef0123456789');
    expect(j.origin).toBe('derived');
    expect(j.about).toEqual(C);
    expect(j.link).toEqual(P);
    expect(j.event).toBe('judgment');
    expect(j.when).toEqual({ day: DAY });
    expect(j.rule).toEqual({ id: 'judge/jev', version: Q.version });
    expect(j.from).toEqual(['datasf-planning-projects#c:filed', 'datasf-permits-newcon#p:filed']);
    expect(j.values).toEqual({
      state: HASH,
      model: 'jev-1.14.0',
      questions: String(Q.version),
      rules: 'site/unnamed,site/groups',
      relation: 'resumed'
    });
    expect(Object.keys(j.figures).sort()).toEqual(
      [
        ...RELATIONS.map((r) => `relation.${r}`),
        'relation.confidence',
        'records_say',
        'same_work',
        'takes_place',
        'earlier_built',
        'earlier_stopped',
        'same_building',
        'same_building.confidence'
      ].sort()
    );

    const back = answersOf(j);
    expect(back.relation).toBe('resumed');
    expect(back.p).toEqual({ same: 0.1, part: 0.05, resumed: 0.7, replaced: 0.1, unrelated: 0.05 });
    expect(back.records_say).toBe(0.8);
    expect(back.same_work).toBe(0.3);
    expect(back.takes_place).toBe(0.4);
    expect(back.earlier_built).toBe(0.1);
    expect(back.earlier_stopped).toBe(0.9);
    expect(back.same_building).toBeCloseTo(0.9, 12);
    expect(j.figures['relation.confidence']).toBe(0.6);
    expect(j.figures['same_building.confidence']).toBe(0.7);
  });

  it('puts the thing with the lower key in about whichever comes first', () => {
    const j = judgmentItem({
      a: P,
      b: C,
      rules: ['site/unnamed'],
      hash: HASH,
      answers: readAnswers(goodReply(), REQ),
      q: Q,
      day: DAY,
      from: ['p-first', 'c-first']
    });
    expect(j.about).toEqual(C);
    expect(j.link).toEqual(P);
    expect(j.from).toEqual(['c-first', 'p-first']);
  });

  it('writes no judgment from a reply it cannot read', () => {
    const bad: [string, (r: JevReply) => void][] = [
      ['a question missing', (r) => delete r.answers.same_work],
      ['a noul of x', (r) => ((r.answers.records_say as { noul: unknown }).noul = 'x')],
      ['a noul of 1.2', (r) => ((r.answers.records_say as { noul: unknown }).noul = 1.2)],
      [
        'a probability of 1.2',
        (r) =>
          ((r.answers.relation as { probabilities: Record<string, number> }).probabilities.same =
            1.2)
      ],
      [
        'a level probability of x',
        (r) =>
          ((r.answers.same_building as { probabilities: Record<string, unknown> }).probabilities[
            '1'
          ] = 'x')
      ],
      [
        'a choice outside the criteria',
        (r) => ((r.answers.relation as { choice: string }).choice = 'kin')
      ],
      ['an answer of the wrong type', (r) => (r.answers.same_work = { type: 'score', score: 1 })],
      [
        'a level missing',
        (r) =>
          delete (r.answers.same_building as { probabilities: Record<string, number> })
            .probabilities['2']
      ],
      [
        'an option missing',
        (r) =>
          delete (r.answers.relation as { probabilities: Record<string, number> }).probabilities
            .part
      ],
      ['another model', (r) => (r.model = 'jev-1.13.0')],
      ['no answers', (r) => ((r as { answers: unknown }).answers = null)]
    ];
    expect(() => readAnswers(goodReply(), REQ)).not.toThrow();
    for (const [what, spoil] of bad) {
      const r = goodReply();
      spoil(r);
      expect(() => readAnswers(r, REQ), what).toThrow(BadReply);
    }
    // jev-1.13.0 answering when jev-1.14.0 was asked.
    const r = goodReply();
    r.model = 'jev-1.13.0';
    expect(() => readAnswers(r, { ...REQ, model: 'jev-1.14.0' })).toThrow(/jev-1.13.0/);
  });

  it('keeps the answers of the questions asked only, the score with its levels', () => {
    const r = goodReply();
    r.answers.extra = { type: 'noul', noul: 0.5 };
    const a = readAnswers(r, REQ);
    expect(Object.keys(a).sort()).toEqual(Object.keys(REQ.questions).sort());
    expect(a.same_building).toEqual({
      type: 'score',
      score: 1.8,
      confidence: 0.7,
      probabilities: { '0': 0.05, '1': 0.1, '2': 0.85 }
    });
  });
});

describe('the judgments store', () => {
  it('writes the file sorted and leaves an unchanged bucket alone', () => {
    const dataDir = temp();
    expect(readJudgments(dataDir).size).toBe(0);
    const h = (n: number): string => `${n}`.padStart(2, '0').padEnd(64, 'f');
    const items = [
      item(h(9), { type: 'case', id: '2015-000453PRJ' }, P), // 2019
      item(h(3), { type: 'case', id: '2015-000453PRJ' }, { type: 'case', id: '2016-000001PRJ' }), // 2016
      item(h(5), { type: 'building', id: 'Academe 198' }, { type: 'case', id: '2017-1PRJ' }), // 2017
      item(h(1), { type: 'building', id: 'Academe 198' }, { type: 'building', id: 'Beta 2' }), // other
      item(h(2), P, { type: 'permit', id: '201906113124' }) // 2019
    ];
    writeJudgments(dataDir, items);
    const dir = join(dataDir, 'judgments');
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as {
      form: number;
      files: { bucket: string; items: number; sha256: string }[];
    };
    expect(manifest.form).toBe(1);
    expect(manifest.files.map((f) => [f.bucket, f.items])).toEqual([
      ['2016', 1],
      ['2017', 1],
      ['2019', 2],
      ['other', 1]
    ]);
    const y2019 = readBucket(dir, manifest.files[2]);
    expect(y2019.map((i) => i.id)).toEqual([
      `judgment#${h(2).slice(0, 16)}`,
      `judgment#${h(9).slice(0, 16)}`
    ]);
    const lines = unpack(readFileSync(join(dir, '2019.ndjson.br')), '2019').toString('utf8');
    expect(lines.endsWith('\n')).toBe(true);

    const back = readJudgments(dataDir);
    expect([...back.keys()].sort()).toEqual(items.map((i) => i.values.state).sort());
    expect(back.get(h(9))).toEqual(items[0]);

    // An unchanged bucket is not written again: spoil its file, write the same items and one more.
    writeFileSync(join(dir, '2016.ndjson.br'), 'left alone');
    writeJudgments(dataDir, [...items, item(h(7), { type: 'case', id: '2020-000001PRJ' }, P)]);
    expect(readFileSync(join(dir, '2016.ndjson.br'), 'utf8')).toBe('left alone');
    const after = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as {
      files: { bucket: string; items: number }[];
    };
    expect(after.files.map((f) => [f.bucket, f.items])).toEqual([
      ['2016', 1],
      ['2017', 1],
      ['2019', 2],
      ['2020', 1],
      ['other', 1]
    ]);

    // A bucket with no judgment left is removed.
    writeJudgments(dataDir, [items[0]]);
    expect(existsSync(join(dir, '2017.ndjson.br'))).toBe(false);
    expect(readJudgments(dataDir).size).toBe(1);
  });
});

describe('a judgment asked in long context', () => {
  it('carries long only when asked long, and round-trips through the store unchanged', () => {
    const plain = item(HASH, C, P);
    expect('long' in plain.values).toBe(false);
    const long = judgmentItem({
      a: C,
      b: P,
      rules: ['site/unnamed'],
      hash: 'bb'.repeat(32),
      answers: readAnswers(goodReply(), REQ),
      q: Q,
      day: DAY,
      from: ['ca', 'cb'],
      long: true
    });
    expect(long.values.long).toBe('true');
    expect(evidenceSchema.safeParse(long).success).toBe(true);
    const dataDir = temp();
    writeJudgments(dataDir, [plain, long]);
    const back = readJudgments(dataDir);
    expect(back.get(long.values.state)).toEqual(long);
    expect(back.get(plain.values.state)).toEqual(plain);
    // A rewrite of the year file keeps the field, and the bytes.
    const dir = join(dataDir, 'judgments');
    const before = readFileSync(join(dir, '2019.ndjson.br'));
    writeJudgments(dataDir, [...back.values()]);
    expect(readFileSync(join(dir, '2019.ndjson.br'))).toEqual(before);
    expect(readJudgments(dataDir).get(long.values.state)!.values.long).toBe('true');
  });
});
