import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalJson } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import { claim, kase, permit } from './fixture';
import {
  PAIR_QUESTIONS,
  QUESTIONS_PATH,
  pairRequest,
  readQuestions,
  RELATIONS,
  SUPPORT_QUESTION
} from './questions';
import { pairState, stateHash } from './state';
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
    expect(q.version).toBe(3);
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

    const noSupportsVersion = committed();
    delete noSupportsVersion.supportsVersion;
    expect(refusal(noSupportsVersion)).toMatch(/supportsVersion/);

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
// would reuse old judgments. These pins make such an edit fail here: the model and the pair
// questions under `version`, and the `supports` question under its own `supportsVersion`.
const PIN_VERSION = 3;
const PIN_SHA256 = '667ce4485109f74cb30feefe5abc407eb8436f20535dd7335643e5ed0285d995';
// The five relations and their meanings, as version 2 wrote them.
const PIN_CRITERIA_SHA256 = 'b11dce1d97694ba0d19d3ef038358fe17f4a58daa77852b3598d9d7aa04e4d13';
const PIN_SUPPORTS_VERSION = 4;
const PIN_SUPPORTS_SHA256 = '1228ccbc4238fca2ae7c0fd6bd0681a348ed3bbc091a17d6b641f6f660751554';

const digest = (v: unknown): string => createHash('sha256').update(canonicalJson(v)).digest('hex');

describe('the committed questions', () => {
  it('pin the model and the pair questions beside their version', () => {
    const q = readQuestions(repoRoot);
    const pairs = Object.fromEntries(
      Object.entries(q.questions).filter(([name]) => name !== SUPPORT_QUESTION)
    );
    expect(
      { version: q.version, sha: digest({ model: q.model, questions: pairs }) },
      'the pair questions or the model changed; take a new `version` in reference/rules/questions.json and update this pin'
    ).toEqual({ version: PIN_VERSION, sha: PIN_SHA256 });
  });

  it('keep the five relations and their meanings as version 2 had them', () => {
    const relation = readQuestions(repoRoot).questions.relation;
    expect(relation.type).toBe('choice');
    expect(relation.type === 'choice' && digest(relation.criteria)).toBe(PIN_CRITERIA_SHA256);
  });

  it('describe every field of the state in the relation question', () => {
    const q = readQuestions(repoRoot);
    for (const f of [
      '`stated_tie`',
      '`facts`',
      '`addresses`',
      '`lots`',
      '`year_only`',
      '`detail`',
      '`tie`',
      '`with`',
      '`shared_sites`',
      '`sources`',
      '`da`',
      '`form`',
      '`newHomes`',
      '`homes`',
      '`Dr`',
      '`Ndr`',
      '`ordered_by`',
      '`[permit]`',
      '`[case]`'
    ])
      expect(q.questions.relation.instructions).toContain(f);
  });

  it('give the supports question a legend of what each record shows', () => {
    const q = readQuestions(repoRoot);
    for (const f of [
      '`sources`',
      '`kind`',
      '`descriptions`',
      '`addresses`',
      '`sites`',
      '`figures`',
      '`facts`',
      '`da`',
      '`form`',
      '`days`',
      '`statuses`',
      '`newHomes`',
      '`netHomes`',
      '`homes`',
      '`Dr`',
      '`Ndr`'
    ])
      expect(q.questions.supports.instructions).toContain(f);
  });

  it('pin the supports question beside its own version', () => {
    const q = readQuestions(repoRoot);
    expect(
      {
        version: q.supportsVersion,
        sha: digest({ [SUPPORT_QUESTION]: q.questions[SUPPORT_QUESTION] })
      },
      'the supports question changed; take a new `supportsVersion` in reference/rules/questions.json and update this pin'
    ).toEqual({ version: PIN_SUPPORTS_VERSION, sha: PIN_SUPPORTS_SHA256 });
  });

  it('tells Jev the line is the evidence and what the passage is for', () => {
    const q = readQuestions(repoRoot);
    for (const s of ['`passage`', 'The line is the evidence', '`shared_sites`', '`records`'])
      expect(q.questions.supports.instructions).toContain(s);
  });

  it('give a pair the same request and hash whatever the supports question and its version', () => {
    const q = readQuestions(repoRoot);
    const index = buildIndex(
      [
        claim('datasf-permits-newcon', permit('201910073782'), 'filed', {
          values: { description: 'Erect a building' }
        }),
        claim('datasf-planning-projects', kase('2015-000453PRJ'), 'filed', {
          values: { description: 'New building with 40 homes' }
        })
      ],
      new Map()
    );
    const state = pairState(index, stated(index), 'case:2015-000453PRJ', 'permit:201910073782');
    const other = {
      ...q,
      supportsVersion: q.supportsVersion + 1,
      questions: {
        ...q.questions,
        [SUPPORT_QUESTION]: { type: 'noul' as const, instructions: 'Another wording.' }
      }
    };
    expect(stateHash(state, other)).toBe(stateHash(state, q));
    expect(JSON.stringify(pairRequest(state, other))).toBe(JSON.stringify(pairRequest(state, q)));
  });
});
