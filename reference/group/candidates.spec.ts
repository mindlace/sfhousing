import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Claim, Subject } from '../lib/claim';
import { CannotRun } from '../lib/cannot-run';
import {
  candidates,
  principal,
  readCandidateRules,
  RULE_ORDER,
  type CandidateRules
} from './candidates';
import { claim, kase, linkClaim, lot, permit } from './fixture';
import type { SpaceMembers } from './space-members';
import { stated } from './stated';
import { buildIndex } from './things';

const NO_LOTS = new Map<string, string>();
const RULES: CandidateRules = {
  version: 2,
  homesFloor: 10,
  preliminaryTypes: ['PPA'],
  statedHiddenSample: 2000,
  repeatSample: 500
};
const PRJ = 'datasf-planning-projects';
const REC = 'datasf-planning-records';
const NEW = 'datasf-permits-newcon';
const PIPE = 'datasf-dev-pipeline';

const onLot = (source: string, about: Subject, id: string): Claim =>
  linkClaim(source, about, lot(id), 'blklot');
const run = (cs: Claim[], o?: { pairLimit?: number; space?: SpaceMembers }) => {
  const index = buildIndex(cs, NO_LOTS);
  return candidates(index, stated(index), RULES, o);
};
const project = (id: string, l: string, homes = 0): Claim[] => [
  claim(PRJ, kase(id), 'filed', homes ? { figures: { proposedHomes: homes } } : {}),
  onLot(PRJ, kase(id), l)
];
const newPermit = (id: string, l: string): Claim[] => [
  claim(NEW, permit(id), 'filed'),
  onLot(NEW, permit(id), l)
];

describe('candidates', () => {
  it('proposes a permit no case names with each Planning project on its site', () => {
    const { pairs } = run([
      ...newPermit('201910073782', 'L1'),
      ...project('2015-000453PRJ', 'L1'),
      ...project('2016-000001PRJ', 'L1'),
      ...project('2017-000001PRJ', 'L2')
    ]);
    expect(pairs.map((p) => [p.a, p.b, ...p.rules])).toEqual([
      ['case:2015-000453PRJ', 'permit:201910073782', 'site/unnamed'],
      ['case:2016-000001PRJ', 'permit:201910073782', 'site/unnamed']
    ]);
  });

  it('proposes a named building with no case like a permit no case names', () => {
    const b = { type: 'building' as const, id: 'Academe 198' };
    const { pairs } = run([
      claim('datasf-permits-named', b, 'filed'),
      onLot('datasf-permits-named', b, 'L1'),
      ...project('2015-000453PRJ', 'L1')
    ]);
    expect(pairs).toEqual([
      { a: 'building:Academe 198', b: 'case:2015-000453PRJ', rules: ['site/unnamed'] }
    ]);
  });

  it('does not propose a permit some case names under the first rule, held or contested', () => {
    const k1 = kase('2015-000453PRJ');
    const k2 = kase('2016-000001PRJ');
    const held = run([
      ...newPermit('201910073782', 'L1'),
      ...project('2015-000453PRJ', 'L1'),
      ...project('2016-000001PRJ', 'L1'),
      linkClaim(PRJ, k1, permit('201910073782'), 'building_permits')
    ]);
    expect(held.pairs.some((p) => p.rules.includes('site/unnamed'))).toBe(false);
    const contested = run([
      ...newPermit('201910073782', 'L1'),
      ...project('2015-000453PRJ', 'L1'),
      ...project('2016-000001PRJ', 'L1'),
      linkClaim(PRJ, k1, permit('201910073782'), 'building_permits'),
      linkClaim(PRJ, k2, permit('201910073782'), 'building_permits')
    ]);
    expect(contested.pairs.some((p) => p.rules.includes('site/unnamed'))).toBe(false);
  });

  it('proposes a contested permit with each case that names it', () => {
    const { pairs } = run([
      claim(NEW, permit('201910073782'), 'filed'),
      claim(PRJ, kase('2015-000453PRJ'), 'filed'),
      claim(PRJ, kase('2016-000001PRJ'), 'filed'),
      linkClaim(PRJ, kase('2015-000453PRJ'), permit('201910073782'), 'building_permits'),
      linkClaim(PRJ, kase('2016-000001PRJ'), permit('201910073782'), 'building_permits')
    ]);
    expect(pairs).toEqual(
      [
        { a: 'case:2015-000453PRJ', b: 'permit:201910073782', rules: ['stated/contested'] },
        { a: 'case:2016-000001PRJ', b: 'permit:201910073782', rules: ['stated/contested'] },
        {
          a: 'case:2015-000453PRJ',
          b: 'case:2016-000001PRJ',
          rules: ['stated/projects']
        }
      ].sort((x, y) => (x.a + x.b < y.a + y.b ? -1 : 1))
    );
  });

  it('proposes every pair of Planning projects in one stated set', () => {
    const ks = ['2015-000001PRJ', '2015-000002PRJ', '2015-000003PRJ'];
    const { pairs } = run([
      claim(NEW, permit('201910073782'), 'filed'),
      ...ks.map((k) => claim(PRJ, kase(k), 'filed')),
      ...ks.map((k) => linkClaim(PRJ, kase(k), permit('201910073782'), 'building_permits'))
    ]);
    const projectPairs = pairs.filter((p) => p.rules.includes('stated/projects'));
    expect(projectPairs.map((p) => [p.a, p.b])).toEqual([
      ['case:2015-000001PRJ', 'case:2015-000002PRJ'],
      ['case:2015-000001PRJ', 'case:2015-000003PRJ'],
      ['case:2015-000002PRJ', 'case:2015-000003PRJ']
    ]);
  });

  it('proposes the principals of two groups on one site that each hold a new building or added homes', () => {
    const { pairs } = run([
      ...project('2015-000001PRJ', 'L1', 20),
      ...newPermit('201910073782', 'L1'),
      ...newPermit('201910073783', 'L1')
    ]);
    expect(pairs.find((p) => p.a === 'permit:201910073782')).toEqual({
      a: 'permit:201910073782',
      b: 'permit:201910073783',
      rules: ['site/groups']
    });
    expect(pairs.find((p) => p.b === 'permit:201910073783' && p.a.startsWith('case:'))).toEqual({
      a: 'case:2015-000001PRJ',
      b: 'permit:201910073783',
      rules: ['site/unnamed', 'site/groups']
    });
  });

  it('does not propose a group that only alters a standing building without adding homes', () => {
    const { pairs } = run([
      ...project('2015-000001PRJ', 'L1', 20),
      ...project('2016-000001PRJ', 'L1', 0),
      claim('datasf-permits-cited', permit('201910073784'), 'filed', {
        values: { permitType: '3' }
      }),
      onLot('datasf-permits-cited', permit('201910073784'), 'L1')
    ]);
    expect(pairs.some((p) => p.rules.includes('site/groups'))).toBe(false);
  });

  it('proposes a preliminary application and a pipeline row with no project with each project on its site', () => {
    const ppa = kase('2019-000001PPA');
    const pipe = kase('2018-000009PRJ');
    const { pairs } = run([
      claim(REC, ppa, 'filed', { values: { recordType: 'PPA' } }),
      onLot(REC, ppa, 'L1'),
      claim(PIPE, pipe, 'filed'),
      onLot(PIPE, pipe, 'L1'),
      ...project('2015-000001PRJ', 'L1')
    ]);
    expect(pairs).toEqual([
      { a: 'case:2015-000001PRJ', b: 'case:2018-000009PRJ', rules: ['site/unattached'] },
      { a: 'case:2015-000001PRJ', b: 'case:2019-000001PPA', rules: ['site/unattached'] }
    ]);
  });

  it('does not propose a preliminary record that names its parent', () => {
    const ppa = kase('2019-000001PPA');
    const { pairs } = run([
      claim(REC, ppa, 'filed', { values: { recordType: 'PPA' } }),
      onLot(REC, ppa, 'L1'),
      ...project('2015-000001PRJ', 'L1'),
      linkClaim(REC, ppa, kase('2015-000001PRJ'), 'parent_id')
    ]);
    expect(pairs).toEqual([]);
  });

  describe('site/demolition', () => {
    const DEMO = 'datasf-permits-demolition';
    const demolition = (id: string, l: string): Claim[] => [
      claim(DEMO, permit(id), 'filed', { values: { permitType: '6' } }),
      onLot(DEMO, permit(id), l)
    ];
    const withRule = (cs: Claim[]) =>
      run(cs).pairs.filter((p) => p.rules.includes('site/demolition'));
    const pairsOf = (cs: Claim[]): string[][] => withRule(cs).map((p) => [p.a, p.b]);

    it('pairs a demolition with each group on its lot that holds a new-building permit', () => {
      const cs = [
        ...demolition('202001010001', 'L1'),
        ...newPermit('201910000001', 'L1'),
        ...project('2015-000453PRJ', 'L1'),
        ...newPermit('201910000002', 'L1'),
        linkClaim(PRJ, kase('2015-000453PRJ'), permit('201910000002'), 'building_permits')
      ];
      // The group {case, N2} stands as its principal, the case.
      expect(pairsOf(cs)).toEqual([
        ['case:2015-000453PRJ', 'permit:202001010001'],
        ['permit:201910000001', 'permit:202001010001']
      ]);
    });

    it('does not pair a demolition with a group that only holds a case adding homes', () => {
      const cs = [...demolition('202001010001', 'L1'), ...project('2015-000453PRJ', 'L1', 12)];
      expect(pairsOf(cs)).toEqual([]);
    });

    it('does not pair a demolition with its own group, or on a lot with no new building', () => {
      const own = [
        ...demolition('202001010001', 'L1'),
        ...newPermit('201910000001', 'L1'),
        ...project('2015-000453PRJ', 'L1'),
        linkClaim(PRJ, kase('2015-000453PRJ'), permit('201910000001'), 'building_permits'),
        linkClaim(PRJ, kase('2015-000453PRJ'), permit('202001010001'), 'building_permits')
      ];
      expect(pairsOf(own)).toEqual([]);
      const none = [...demolition('202001010001', 'L1'), ...newPermit('201910000001', 'L2')];
      expect(pairsOf(none)).toEqual([]);
    });

    it('does not pair a permit of another type', () => {
      const cs = [
        claim(DEMO, permit('202001010001'), 'filed', { values: { permitType: '3' } }),
        onLot(DEMO, permit('202001010001'), 'L1'),
        ...newPermit('201910000001', 'L1')
      ];
      expect(pairsOf(cs)).toEqual([]);
    });

    it('lists site/demolition last among the rules of a pair', () => {
      const cs = [
        ...demolition('202001010001', 'L1'),
        ...project('2015-000453PRJ', 'L1'),
        ...newPermit('201910000001', 'L1'),
        linkClaim(PRJ, kase('2015-000453PRJ'), permit('201910000001'), 'building_permits')
      ];
      const p = run(cs).pairs.find((x) => x.a === 'case:2015-000453PRJ')!;
      expect(p).toEqual({
        a: 'case:2015-000453PRJ',
        b: 'permit:202001010001',
        rules: ['site/unnamed', 'site/demolition']
      });
    });

    it('counts its pairs under the site limit', () => {
      const cs = [
        ...demolition('202001010001', 'L1'),
        ...newPermit('201910000001', 'L1'),
        ...newPermit('201910000002', 'L1')
      ];
      const r = run(cs, { pairLimit: 2 });
      expect(r.pairs).toEqual([]);
      expect(r.overLimit.map((o) => [o.id, o.pairs])).toEqual([['L1', 3]]);
    });
  });

  it('lists every rule that proposed a pair, once', () => {
    const { pairs } = run([
      ...project('2015-000453PRJ', 'L1', 12),
      ...newPermit('201910073782', 'L1')
    ]);
    expect(pairs).toEqual([
      {
        a: 'case:2015-000453PRJ',
        b: 'permit:201910073782',
        rules: ['site/unnamed', 'site/groups']
      }
    ]);
    expect(RULE_ORDER).toEqual([
      'site/unnamed',
      'stated/contested',
      'stated/projects',
      'site/groups',
      'site/unattached',
      'site/demolition',
      'site/space',
      'site/space-held'
    ]);
  });

  describe('site/space', () => {
    const USE = 'datasf-permits-use';
    const [H1, H2, N1, N2] = ['201406239136', '201501010001', '200011044925', '201801010001'];
    const alteration = (source: string, id: string, l: string): Claim[] => [
      claim(source, permit(id), 'filed', { values: { permitType: '3' } }),
      onLot(source, permit(id), l)
    ];
    const held = (id: string, l: string): Claim[] => alteration('datasf-permits-named', id, l);
    const added = (id: string, l: string): Claim[] => alteration(USE, id, l);
    const key = (id: string): string => `permit:${id}`;
    const space = (admitted: string[], ...news: string[]): SpaceMembers => ({
      admitted: new Set([...admitted, ...news].map(key)),
      added: new Set(news.map(key))
    });
    const proposed = (cs: Claim[], s: SpaceMembers, pairLimit?: number): string[] =>
      run(cs, { space: s, pairLimit }).pairs.map((p) => `${p.a} ${p.b} ${p.rules.join()}`);

    it('proposes two new additions on one lot, and one with a held addition', () => {
      const cs = [
        ...held(H1, 'L1'),
        ...held(H2, 'L1'),
        ...added(N1, 'L1'),
        ...added(N2, 'L1'),
        ...added('201901010001', 'L2')
      ];
      // H2 is held and changes no floor area; the last is on another lot.
      expect(proposed(cs, space([H1], N1, N2, '201901010001'))).toEqual([
        `${key(N1)} ${key(H1)} site/space`,
        `${key(N1)} ${key(N2)} site/space`,
        `${key(H1)} ${key(N2)} site/space`
      ]);
    });

    it('proposes two let-in permits held before by a rule of their own', () => {
      const cs = [
        ...held(H1, 'L1'),
        ...held(H2, 'L1'),
        ...held('201601010001', 'L1'),
        ...held('201701010001', 'L2')
      ];
      // The third is not let in, the fourth is on another lot.
      expect(proposed(cs, space([H1, H2, '201701010001']))).toEqual([
        `${key(H1)} ${key(H2)} site/space-held`
      ]);
      expect(proposed(cs, space([]))).toEqual([]);
    });

    it('leaves a pair of held permits that a rule of today proposes as it is', () => {
      const cs = [
        ...newPermit('201910073782', 'L1'),
        ...newPermit('201901010001', 'L1'),
        ...held(H1, 'L1')
      ];
      const pair = `${key('201901010001')} ${key('201910073782')} site/groups`;
      expect(proposed(cs, space([]))).toEqual([pair]);
      expect(proposed(cs, space(['201910073782', '201901010001']))).toEqual([pair]);
    });

    it('never offers a new permit to the rules of today', () => {
      const old = [
        ...held(H1, 'L1'),
        ...newPermit('201910073782', 'L1'),
        ...project('2015-000453PRJ', 'L1', 12),
        ...project('2016-000001PRJ', 'L1', 12),
        linkClaim(PRJ, kase('2015-000453PRJ'), permit(H1), 'building_permits')
      ];
      const before = proposed(old, space([]));
      expect(before.length).toBeGreaterThan(2);
      const after = proposed([...old, ...added(N1, 'L1'), ...added(N2, 'L1')], space([H1], N1, N2));
      expect(after.filter((p) => !p.endsWith(' site/space'))).toEqual(before);
      expect(after.filter((p) => p.includes(N1) || p.includes(N2))).toHaveLength(3);
      expect(after.filter((p) => p.endsWith(' site/space'))).toHaveLength(3);
    });

    it('drops no pair for the number on a lot', () => {
      const ids = Array.from({ length: 12 }, (_, i) => `2018010100${String(i).padStart(2, '0')}`);
      const cs = ids.flatMap((id) => added(id, 'L1'));
      expect(proposed(cs, space([], ...ids), 5)).toHaveLength(66);
    });
  });

  it('gives the same candidates for the same claims in another order', () => {
    const cs = [
      ...project('2015-000453PRJ', 'L1', 12),
      ...newPermit('201910073782', 'L1'),
      ...newPermit('201910073783', 'L1'),
      ...project('2016-000001PRJ', 'L1', 5)
    ];
    expect(run([...cs].reverse())).toEqual(run(cs));
    expect(run(cs).pairs.length).toBeGreaterThan(0);
  });

  it('sends a site over the pair limit to the list and proposes none of its pairs', () => {
    const cs = ['201910000001', '201910000002', '201910000003', '201910000004'].flatMap((p) =>
      newPermit(p, 'L1')
    );
    const r = run(cs, { pairLimit: 3 });
    expect(r.pairs).toEqual([]);
    expect(r.overLimit).toEqual([
      {
        where: 'site',
        id: 'L1',
        pairs: 6,
        things: [
          'permit:201910000001',
          'permit:201910000002',
          'permit:201910000003',
          'permit:201910000004'
        ]
      }
    ]);
  });

  it('keeps a pair whose sides also share a site within the limit', () => {
    const cs = [
      ...['201910000001', '201910000002', '201910000003', '201910000004'].flatMap((p) =>
        newPermit(p, 'L1')
      ),
      onLot(NEW, permit('201910000001'), 'L2'),
      onLot(NEW, permit('201910000002'), 'L2')
    ];
    const r = run(cs, { pairLimit: 3 });
    expect(r.overLimit.map((o) => o.id)).toEqual(['L1']);
    expect(r.pairs).toEqual([
      { a: 'permit:201910000001', b: 'permit:201910000002', rules: ['site/groups'] }
    ]);
  });

  describe('a principal off the proposing site', () => {
    // G1: project P1 on lot A joined to a new-building permit on lot B, so G1 is on A and B.
    const g1 = (): Claim[] => [
      ...project('2015-000001PRJ', 'A', 20),
      ...newPermit('201910000001', 'B'),
      linkClaim(PRJ, kase('2015-000001PRJ'), permit('201910000001'), 'building_permits')
    ];

    it('proposes the principals of two groups on a site although the principals share none', () => {
      const { pairs } = run([...g1(), ...newPermit('201910000002', 'B')]);
      expect(pairs).toEqual([
        { a: 'case:2015-000001PRJ', b: 'permit:201910000002', rules: ['site/groups'] }
      ]);
    });

    it('counts such a pair at the site that proposed it and drops it when that site is over', () => {
      const r = run(
        [...g1(), ...newPermit('201910000002', 'B'), ...newPermit('201910000003', 'B')],
        { pairLimit: 2 }
      );
      expect(r.pairs).toEqual([]);
      expect(r.overLimit).toEqual([
        {
          where: 'site',
          id: 'B',
          pairs: 3,
          things: ['case:2015-000001PRJ', 'permit:201910000002', 'permit:201910000003']
        }
      ]);
    });

    it('proposes a preliminary record with the project of a group that reaches its site', () => {
      const ppa = kase('2019-000001PPA');
      const { pairs } = run([
        ...g1(),
        claim(REC, ppa, 'filed', { values: { recordType: 'PPA' } }),
        onLot(REC, ppa, 'B')
      ]);
      expect(pairs).toEqual([
        { a: 'case:2015-000001PRJ', b: 'case:2019-000001PPA', rules: ['site/unattached'] }
      ]);
    });
  });

  it('counts an unattached pair with an off-site project at its site and drops it when over', () => {
    const ppa = kase('2019-000001PPA');
    const r = run(
      [
        ...project('2015-000001PRJ', 'A', 20),
        ...newPermit('201910000001', 'B'),
        linkClaim(PRJ, kase('2015-000001PRJ'), permit('201910000001'), 'building_permits'),
        ...newPermit('201910000002', 'B'),
        claim(REC, ppa, 'filed', { values: { recordType: 'PPA' } }),
        onLot(REC, ppa, 'B')
      ],
      { pairLimit: 1 }
    );
    expect(r.pairs).toEqual([]);
    expect(r.overLimit).toEqual([
      {
        where: 'site',
        id: 'B',
        pairs: 2,
        things: ['case:2015-000001PRJ', 'case:2019-000001PPA', 'permit:201910000002']
      }
    ]);
  });

  it('sends a stated set with too many project pairs to the list', () => {
    const ks = ['2015-000001PRJ', '2015-000002PRJ', '2015-000003PRJ'];
    const r = run(
      [
        claim(NEW, permit('201910073782'), 'filed'),
        ...ks.map((k) => claim(PRJ, kase(k), 'filed')),
        ...ks.map((k) => linkClaim(PRJ, kase(k), permit('201910073782'), 'building_permits'))
      ],
      { pairLimit: 2 }
    );
    expect(r.overLimit).toEqual([
      {
        where: 'stated-group',
        id: 'case:2015-000001PRJ',
        pairs: 3,
        things: ks.map((k) => `case:${k}`)
      }
    ]);
    expect(r.pairs.filter((p) => p.rules.includes('stated/projects'))).toEqual([]);
  });
});

describe('principal', () => {
  it('takes the smallest Planning project, else the smallest new-building permit, else the smallest', () => {
    const index = buildIndex(
      [
        ...project('2016-000001PRJ', 'L1'),
        ...project('2015-000001PRJ', 'L1'),
        ...newPermit('201910073782', 'L1'),
        claim(REC, kase('2014-000001CUA'), 'filed'),
        claim('datasf-permits-cited', permit('201910073784'), 'filed')
      ],
      NO_LOTS
    );
    expect(
      principal(
        [
          'case:2016-000001PRJ',
          'case:2015-000001PRJ',
          'permit:201910073782',
          'case:2014-000001CUA'
        ],
        index
      )
    ).toBe('case:2015-000001PRJ');
    expect(principal(['case:2014-000001CUA', 'permit:201910073782'], index)).toBe(
      'permit:201910073782'
    );
    expect(principal(['permit:201910073784', 'case:2014-000001CUA'], index)).toBe(
      'case:2014-000001CUA'
    );
  });
});

describe('readCandidateRules', () => {
  const repoRoot = resolve(__dirname, '../..');
  const withFile = (text: string) => {
    const root = mkdtempSync(join(tmpdir(), 'cand-'));
    mkdirSync(join(root, 'reference/rules'), { recursive: true });
    writeFileSync(join(root, 'reference/rules/candidates.json'), text);
    return root;
  };

  it('loads the committed rule file, version 2, with no pair limit', () => {
    expect(readCandidateRules(repoRoot)).toEqual({
      version: 2,
      homesFloor: 10,
      preliminaryTypes: ['PPA'],
      statedHiddenSample: 2000,
      repeatSample: 500
    });
    expect(readCandidateRules(repoRoot)).toEqual(RULES);
  });

  it('refuses a rule file that still names a pair limit', () => {
    const root = withFile(JSON.stringify({ ...RULES, pairLimit: 1000 }));
    try {
      expect(() => readCandidateRules(root)).toThrow(CannotRun);
      expect(() => readCandidateRules(root)).toThrow(
        /reference\/rules\/candidates\.json.*pairLimit/s
      );
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  it('refuses a rule file with a field missing, naming the field', () => {
    const { homesFloor: _drop, ...missing } = RULES;
    const a = withFile(JSON.stringify(missing));
    try {
      expect(() => readCandidateRules(a)).toThrow(CannotRun);
      expect(() => readCandidateRules(a)).toThrow(/candidates\.json.*homesFloor/s);
      expect(() => readCandidateRules('/nonexistent-root')).toThrow(/candidates\.json/);
    } finally {
      rmSync(a, { recursive: true });
    }
  });
});

describe('the pair limit', () => {
  it('applies none when none is given', () => {
    const cs = ['201910000001', '201910000002', '201910000003', '201910000004'].flatMap((p) =>
      newPermit(p, 'L1')
    );
    const r = run(cs);
    expect(r.overLimit).toEqual([]);
    expect(r.pairs).toHaveLength(6);
  });
});
