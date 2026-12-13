import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalJson } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import { claim, kase, permit } from './fixture';
import { PAIR_QUESTIONS, QUESTIONS_PATH, pairRequest, readQuestions, RELATIONS } from './questions';
import { pairState } from './state';
import { stated } from './stated';
import { buildIndex } from './things';

const repoRoot = resolve(__dirname, '../..');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const committed = (): any => JSON.parse(readFileSync(join(repoRoot, QUESTIONS_PATH), 'utf8'));
const root = (json: unknown): string => {
  const dir = mkdtempSync(join(tmpdir(), 'questions-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'reference/rules'), { recursive: true });
  writeFileSync(join(dir, QUESTIONS_PATH), typeof json === 'string' ? json : JSON.stringify(json));
  return dir;
};
const refusal = (json: unknown): string => {
  try {
    readQuestions(root(json));
  } catch (e) {
    expect(e).toBeInstanceOf(CannotRun);
    return (e as Error).message;
  }
  throw new Error('expected CannotRun');
};

describe('readQuestions', () => {
  it('reads the committed questions: seven for a pair and one for a finding', () => {
    const q = readQuestions(repoRoot);
    expect(q.model).toBe('jev-1.14.0');
    expect(q.version).toBe(2);
    const index = buildIndex(
      [
        claim('datasf-permits-newcon', permit('201910073782'), 'filed'),
        claim('x', kase('A-1PRJ'), 'filed')
      ],
      new Map()
    );
    const state = pairState(index, stated(index), 'permit:201910073782', 'case:A-1PRJ');
    const req = pairRequest(state, q);
    expect(Object.keys(req.questions).sort()).toEqual([...PAIR_QUESTIONS].sort());
    expect(req.model).toBe('jev-1.14.0');
    expect(req.state).toBe(state);
    expect(Object.keys(q.questions).sort()).toEqual([...PAIR_QUESTIONS, 'supports'].sort());
    const criteria = q.questions.relation;
    expect(criteria.type === 'choice' && Object.keys(criteria.criteria).sort()).toEqual(
      [...RELATIONS].sort()
    );
  });

  it('refuses questions that name an alias or lack a question the policy reads', () => {
    const alias = committed();
    alias.model = 'jev-latest';
    expect(refusal(alias)).toMatch(/reference\/rules\/questions\.json.*model/);

    const missing = committed();
    delete missing.questions.takes_place;
    expect(refusal(missing)).toMatch(/reference\/rules\/questions\.json.*takes_place/);

    const sixth = committed();
    sixth.questions.relation.criteria.other = 'x';
    expect(refusal(sixth)).toMatch(/reference\/rules\/questions\.json.*relation/);

    const two = committed();
    two.questions.same_building.criteria.pop();
    expect(refusal(two)).toMatch(/reference\/rules\/questions\.json.*same_building/);

    const wrongType = committed();
    wrongType.questions.takes_place = wrongType.questions.same_building;
    expect(refusal(wrongType)).toMatch(/takes_place/);
  });

  it('refuses a file that is missing, not JSON or has an unknown field', () => {
    const dir = mkdtempSync(join(tmpdir(), 'questions-'));
    dirs.push(dir);
    expect(() => readQuestions(dir)).toThrow(CannotRun);
    expect(refusal('{nope')).toMatch(/not JSON/);
    const extra = committed();
    extra.extra = 1;
    expect(refusal(extra)).toMatch(/extra/);
  });
});

// The hash of a state covers the questions' `version` only, so an edit without a new version
// would reuse old judgments. This pin makes such an edit fail here.
const PIN_VERSION = 2;
const PIN_SHA256 = '66fe3707590493c890d8dad91e410fb3b12fb32867d057cfe92728e7d5c44831';

describe('the committed questions', () => {
  it('are pinned beside their version', () => {
    const q = readQuestions(repoRoot);
    const sha = createHash('sha256')
      .update(canonicalJson({ model: q.model, questions: q.questions }))
      .digest('hex');
    expect(
      { version: q.version, sha },
      'the questions or the model changed; take a new `version` in reference/rules/questions.json and update this pin'
    ).toEqual({ version: PIN_VERSION, sha: PIN_SHA256 });
  });
});
