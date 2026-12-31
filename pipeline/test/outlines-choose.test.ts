import { describe, expect, it } from 'vitest';
import type { MultiPoly } from '../geom';
import { answerKey, type Choice, type OutlineAnswer } from '../lib/outlines/answers';
import { chooseOutlines, cityBid, ruleOf } from '../lib/outlines/choose';
import { groundOfGroup, type GroupGround } from '../lib/outlines/ground';
import { buildingsOf, type GroupKind, type OutlineGroup } from '../lib/outlines/groups';

const NOTHING: GroupGround = {
  cityM2: 100,
  overtureM2: 100,
  cityWrongM2: 0,
  overtureWrongM2: 0,
  differsM2: 0
};
/** `size` is the smaller of the two; the other is twice that. */
const wrong = (o: { size: number; city: number; overture: number }): GroupGround => ({
  cityM2: o.size,
  overtureM2: 2 * o.size,
  cityWrongM2: o.city,
  overtureWrongM2: o.overture,
  differsM2: o.city + o.overture
});
const differs = (o: { size: number; m2: number }): GroupGround => ({
  ...NOTHING,
  cityM2: 2 * o.size,
  overtureM2: o.size,
  differsM2: o.m2
});
const ALIKE = NOTHING;
const LOOK = differs({ size: 100, m2: 50 });
const CITY_CLEARLY = wrong({ size: 100, city: 0, overture: 20 });
const OVERTURE_CLEARLY = wrong({ size: 100, city: 20, overture: 0 });

const sq = (x: number, y: number): MultiPoly => [
  [
    [
      [x, y],
      [x + 10, y],
      [x + 10, y + 10],
      [x, y + 10]
    ]
  ]
];
const pair = { city: [sq(0, 0)], overture: [sq(6, 0)] };
const none = { city: [], overture: [] };

type Input = Parameters<typeof chooseOutlines>[0];
interface Piece {
  id: string;
  m2?: number;
  lot?: string;
  height?: number | null;
}
interface Made {
  overture?: string[];
  city?: Piece[];
  kind?: GroupKind;
  ground?: GroupGround;
  touching?: [string, string][];
  answer?: Choice;
  better?: 'city' | 'overture';
  sure?: OutlineAnswer['sure'];
}
const SEEN = 'a'.repeat(64);

const answerOf = (made: Made, more: Partial<OutlineAnswer> = {}): OutlineAnswer => ({
  overture: made.overture ?? [],
  city: (made.city ?? []).filter((c) => (c.m2 ?? 100) >= 10).map((c) => c.id),
  choice: made.answer ?? 'city',
  better: made.better ?? '',
  sure: made.sure ?? 'high',
  reason: '',
  date: '2026-12-29',
  reader: 'r',
  seen: SEEN,
  piece: '',
  to: '',
  ...more
});

/** The groups as given, their ids their places; each answer's outlines are those that were seen. */
function input(...made: Made[]): Input {
  const groups = made.map((m, id): OutlineGroup => {
    const [overture, city] = [m.overture ?? [], (m.city ?? []).map((c) => c.id)];
    const both = overture.length > 1 ? 'shared' : city.length > 1 ? 'split' : 'one';
    const kind = city.length === 0 ? 'overture-only' : overture.length === 0 ? 'city-only' : both;
    return { id, kind: m.kind ?? kind, overture, city };
  });
  const pieces = new Map(made.flatMap((m) => (m.city ?? []).map((c) => [c.id, c])));
  return {
    groups,
    ground: new Map(made.map((m, id) => [id, m.ground ?? ALIKE])),
    answers: made.filter((m) => m.answer).map((m) => answerOf(m)),
    seen: () => SEEN,
    buildings: (g, acrossLots) =>
      buildingsOf(
        g.city.map((id, i) => {
          const { m2, lot } = pieces.get(id)!;
          return { id, areaM2: m2 ?? 100, lot: lot ?? 'lot', sharedM2: 1000 / 4 ** i };
        }),
        made[g.id].touching ?? [],
        acrossLots
      ),
    heightM: (id) => pieces.get(id)!.height ?? null,
    mostShared: (g) => g.overture[Math.min(1, g.overture.length - 1)],
    cityAreaM2: new Map([...pieces].map(([id, p]) => [id, p.m2 ?? 100]))
  };
}

const c1 = '201006.0000001';
const c2 = '201006.0000002';
const c3 = '201006.0000003';

const lookGroup = input({
  overture: ['o1'],
  city: [{ id: 'c1' }],
  ground: LOOK,
  answer: 'overture'
});
const houseAndGarage = input({ overture: ['o1'], city: [{ id: c1 }, { id: c2, m2: 20 }] });
const cityOverThree = input({
  overture: ['o1', 'o2', 'o3'],
  city: [{ id: c1 }],
  answer: 'city'
});
const twoLots = (o: {
  answer?: Choice;
  m2?: number;
  heights?: [number, number | null];
  touching?: boolean;
}): Input => {
  const [a, b] = o.heights ?? [12, 12];
  return input({
    overture: ['o1'],
    city: [
      { id: c1, m2: 300, lot: 'l1', height: a },
      { id: c2, m2: (o.m2 ?? 600) - 300, lot: 'l2', height: b }
    ],
    touching: o.touching === false ? [] : [[c1, c2]],
    answer: o.answer
  });
};
const row = (i: Input): (string | null)[][] =>
  chooseOutlines(i).chosen.map((c) => [c.bid, c.source, c.why]);

describe('ruleOf', () => {
  it('needs both 10 m2 and 8%', () => {
    expect(ruleOf('one', wrong({ size: 100, city: 10, overture: 0 }))).toBe('overture-clearly');
    expect(ruleOf('one', wrong({ size: 100, city: 9.9, overture: 0 }))).toBe('city-alike');
    expect(ruleOf('one', wrong({ size: 200, city: 15.9, overture: 0 }))).toBe('city-alike');
    expect(ruleOf('one', wrong({ size: 200, city: 16, overture: 0 }))).toBe('overture-clearly');
  });

  it('is the same the other way, and goes by the difference of the two', () => {
    expect(ruleOf('one', wrong({ size: 100, city: 0, overture: 10 }))).toBe('city-clearly');
    expect(ruleOf('one', wrong({ size: 100, city: 0, overture: 9.9 }))).toBe('city-alike');
    expect(ruleOf('one', wrong({ size: 100, city: 15, overture: 6 }))).toBe('city-alike');
  });

  it('asks for a look over 40 m2 and 30%', () => {
    expect(ruleOf('one', differs({ size: 100, m2: 40.1 }))).toBe('look');
    expect(ruleOf('one', differs({ size: 100, m2: 40 }))).toBe('city-alike');
    expect(ruleOf('one', differs({ size: 200, m2: 59 }))).toBe('city-alike');
  });

  it('needs no look when one is clearly better', () => {
    expect(ruleOf('one', wrong({ size: 100, city: 0, overture: 90 }))).toBe('city-clearly');
    expect(ruleOf('several', wrong({ size: 100, city: 90, overture: 0 }))).toBe('overture-clearly');
  });

  it('has nothing to compare where one side is missing', () => {
    expect(ruleOf('overture-only', LOOK)).toBe('overture-kept');
    expect(ruleOf('city-only', LOOK)).toBe('city-only');
  });

  it('uses no survey where there is none', () => {
    expect(ruleOf('one', groundOfGroup(null, pair, none))).toBe('city-alike');
  });
});

describe('chooseOutlines', () => {
  const one = { overture: ['o1'], city: [{ id: c1 }] };
  const three = { overture: ['o1', 'o2', 'o3'], city: [{ id: c1 }] };

  it.each(['gone', 'drop'] as const)('takes every Overture id of the group off: %s', (answer) => {
    const why = `answer:${answer}`;
    expect(row(input({ ...three, answer }))).toEqual([
      ['o1', 'none', why],
      ['o2', 'none', why],
      ['o3', 'none', why]
    ]);
    expect(row(input({ overture: ['o1'], answer }))).toEqual([['o1', 'none', why]]);
  });

  it("keeps Overture's with no City outline, whatever the answer", () => {
    expect(row(input({ overture: ['o1'] }))).toEqual([['o1', 'overture', 'overture-kept']]);
    expect(row(input({ overture: ['o1'], answer: 'unclear' }))).toEqual([
      ['o1', 'overture', 'answer:unclear']
    ]);
  });

  describe('with only City pieces under 10 m2', () => {
    const sliver = { overture: ['o1'], city: [{ id: c1, m2: 9.9 }] };

    it.each([
      ['no survey', groundOfGroup(null, pair, none)],
      ['much that differs', LOOK],
      ["the City's clearly better", CITY_CLEARLY],
      ["Overture's clearly better", OVERTURE_CLEARLY]
    ])("keeps Overture's and asks nobody: %s", (_, ground) => {
      const { chosen, report } = chooseOutlines(input({ ...sliver, ground }));
      expect(chosen).toEqual([
        { bid: 'o1', source: 'overture', why: 'overture-kept', cityIds: [], splitFrom: null }
      ]);
      expect(report.rules).toMatchObject({ 'overture-kept': 1, 'city-alike': 0, look: 0 });
      expect(report.unanswered).toEqual([]);
    });

    it("keeps Overture's whatever the answer, but for gone and drop", () => {
      expect(row(input({ ...sliver, answer: 'unclear' }))).toEqual([
        ['o1', 'overture', 'answer:unclear']
      ]);
      for (const answer of ['gone', 'drop'] as const)
        expect(row(input({ ...sliver, answer }))).toEqual([['o1', 'none', `answer:${answer}`]]);
    });

    it('goes by a larger piece beside them', () => {
      const city = [
        { id: c1, m2: 10 },
        { id: c2, m2: 9.9 }
      ];
      expect(row(input({ overture: ['o1'], city }))).toEqual([['o1', 'city', 'city-alike']]);
    });
  });

  it("takes Overture's when it was picked, or is the better of two bad ones", () => {
    expect(chooseOutlines(input({ ...one, answer: 'overture' })).chosen).toEqual([
      { bid: 'o1', source: 'overture', why: 'answer:overture', cityIds: [], splitFrom: null }
    ]);
    expect(row(input({ ...one, answer: 'neither', better: 'overture' }))).toEqual([
      ['o1', 'overture', 'answer:neither']
    ]);
    expect(row(input({ ...three, answer: 'overture' }))).toHaveLength(3);
  });

  it.each(['city', 'same', 'unclear', 'split', 'neither'] as const)(
    "takes the City's for %s, whatever the rule says",
    (answer) => {
      const better = answer === 'neither' ? 'city' : undefined;
      const { chosen } = chooseOutlines(
        input({ ...one, ground: OVERTURE_CLEARLY, answer, better })
      );
      expect(chosen).toEqual([
        { bid: 'o1', source: 'city', why: `answer:${answer}`, cityIds: [c1], splitFrom: null }
      ]);
    }
  );

  it.each([
    ['city-alike', 'city', ALIKE],
    ['city-clearly', 'city', CITY_CLEARLY],
    ['look', 'city', LOOK],
    ['overture-clearly', 'overture', OVERTURE_CLEARLY]
  ])('goes by the rule with no answer: %s', (why, source, ground) => {
    expect(row(input({ ...one, ground }))).toEqual([['o1', source, why]]);
    // several Overture outlines stay as they are
    expect(row(input({ ...three, ground }))).toEqual([
      ['o1', 'overture', why],
      ['o2', 'overture', why],
      ['o3', 'overture', why]
    ]);
  });

  it('lists what the rule leaves open and nobody has answered', () => {
    const open = (made: Made, more: Partial<Input> = {}): string[] =>
      chooseOutlines({ ...input(made), ...more }).report.unanswered;
    const key = answerKey(['o1'], [c1]);
    expect(open({ ...one, ground: LOOK })).toEqual([key]);
    expect(open({ ...one, ground: OVERTURE_CLEARLY })).toEqual([key]);
    expect(open({ ...one, ground: CITY_CLEARLY })).toEqual([]);
    expect(open({ ...one, ground: LOOK, answer: 'same' })).toEqual([]);
    expect(open({ ...one, ground: LOOK, answer: 'same' }, { seen: () => 'other' })).toEqual([key]);
  });

  it('adds a building only the City has when somebody says so', () => {
    const only = (m2: number, answer?: Choice) =>
      chooseOutlines(input({ city: [{ id: c1, m2 }], answer }));
    expect(only(50, 'add').chosen).toEqual([
      {
        bid: 'city-0000001',
        source: 'city-only',
        why: 'answer:add',
        cityIds: [c1],
        splitFrom: null
      }
    ]);
    expect(only(50, 'add').report.notAdded).toEqual([]);
    // nobody is asked about one under 50 m2, but an answer about it counts
    expect(only(28, 'add').chosen).toEqual(only(50, 'add').chosen);
    expect(only(28, 'add').report).toMatchObject({ notAdded: [], staleAnswers: [] });
    for (const [m2, answer, why] of [
      [49.9, undefined, 'under 50 m2'],
      [49.9, 'not-add', 'under 50 m2'],
      [9, undefined, 'under 50 m2'],
      [50, 'not-add', 'answer:not-add'],
      [50, undefined, 'no answer']
    ] as const) {
      const { chosen, report } = only(m2, answer);
      expect(chosen).toEqual([]);
      expect(report.notAdded).toEqual([{ city: c1, why }]);
    }
    const stale = chooseOutlines({
      ...input({ city: [{ id: c1 }], answer: 'add' }),
      seen: () => 'other'
    });
    expect(stale.chosen).toEqual([]);
    expect(stale.report).toMatchObject({
      notAdded: [{ city: c1, why: 'no answer' }],
      staleAnswers: [answerKey([], [c1])]
    });
  });

  it('does not use an answer about outlines that changed, and names it', () => {
    const { chosen, report } = chooseOutlines({ ...lookGroup, seen: () => 'other' });
    expect(chosen[0]).toMatchObject({ source: 'city', why: 'look' });
    expect(report.staleAnswers).toEqual([answerKey(['o1'], ['c1'])]);
  });

  it('names an answer whose outlines no longer form one group', () => {
    const { chosen, report } = chooseOutlines({
      ...input(one, { overture: ['o2'] }),
      answers: [answerOf({ overture: ['o1', 'o2'], city: [{ id: c1 }], answer: 'overture' })]
    });
    expect(chosen.map((c) => c.why)).toEqual(['city-alike', 'overture-kept']);
    expect(report.staleAnswers).toEqual([answerKey(['o1', 'o2'], [c1])]);
  });

  it('finds an answer without the City pieces under 10 m2', () => {
    const large = { ...one, city: [{ id: c1 }, { id: c2, m2: 9.9 }], answer: 'overture' as const };
    const sliver = { overture: ['o1'], city: [{ id: c1, m2: 9.9 }], answer: 'overture' as const };
    for (const made of [large, sliver]) {
      const i = input(made);
      expect(row(i)).toEqual([['o1', 'overture', 'answer:overture']]);
      expect(chooseOutlines(i).report.staleAnswers).toEqual([]);
    }
    expect(input(sliver).answers[0].city).toEqual([]);
  });

  it('refuses two answers about the same outlines', () => {
    const answers = [answerOf(one), answerOf({ ...one, answer: 'overture' })];
    const key = answerKey(['o1'], [c1]);
    expect(() => chooseOutlines({ ...input(one), answers })).toThrow(`two answers for ${key}`);
  });

  it('leaves out an answer about a roof left over', () => {
    const { chosen, report } = chooseOutlines({
      ...input(one),
      answers: [answerOf({ overture: ['o1'], answer: 'own' }, { piece: '-122.4,37.7,30' })]
    });
    expect(chosen).toMatchObject([{ bid: 'o1', source: 'city', why: 'city-alike' }]);
    expect(report.staleAnswers).toEqual([]);
  });

  it('splits a garage building off and says where it comes from', () => {
    expect(chooseOutlines(houseAndGarage).chosen).toEqual([
      { bid: 'o1', source: 'city', why: 'city-alike', cityIds: [c1], splitFrom: null },
      { bid: 'city-0000002', source: 'city-only', why: 'split', cityIds: [c2], splitFrom: 'o1' }
    ]);
  });

  it('names a split-off building after its largest piece', () => {
    const { chosen } = chooseOutlines(
      input({
        overture: ['o1'],
        city: [{ id: c1 }, { id: c2, m2: 20 }, { id: c3, m2: 30 }],
        touching: [[c2, c3]]
      })
    );
    expect(chosen[1]).toMatchObject({ bid: 'city-0000003', cityIds: [c2, c3] });
  });

  it('keeps a building over two lots whole when somebody says so', () => {
    expect(chooseOutlines(twoLots({ answer: 'join' })).chosen).toEqual([
      {
        bid: 'o1',
        source: 'city-joined',
        why: 'answer:join',
        cityIds: ['201006.0000001', '201006.0000002'],
        splitFrom: null
      }
    ]);
    expect(chooseOutlines(twoLots({ answer: 'join', touching: false })).chosen).toHaveLength(2);
    expect(chooseOutlines(twoLots({ answer: 'split' })).chosen).toHaveLength(2);
  });

  it('lists a large split of even height, and splits it until somebody answers', () => {
    const listed = (o: object) => chooseOutlines(twoLots(o)).report.splitsToLook.length;
    expect(chooseOutlines(twoLots({ m2: 501, heights: [12, 12.4] })).chosen).toHaveLength(2);
    expect(listed({ m2: 501, heights: [12, 12.4] })).toBe(1);
    expect(listed({ m2: 500, heights: [12, 12.4] })).toBe(0);
    expect(listed({ m2: 501, heights: [12, 12.5] })).toBe(0);
    expect(listed({ m2: 501, heights: [12, null] })).toBe(0);
    expect(listed({ m2: 501, heights: [12, 12.4], touching: false })).toBe(0);
    expect(listed({ m2: 501, heights: [12, 12.4], answer: 'split' })).toBe(0);
    expect(listed({ m2: 501, heights: [12, 12.4], answer: 'join' })).toBe(0);
    expect(listed({ m2: 501, heights: [12, 12.4], answer: 'city' })).toBe(1);
    expect(listed({ m2: 501, heights: [12, 12.4], answer: 'overture' })).toBe(0);
  });

  it('lists a split though pieces under 10 m2 make a building of their own when joined', () => {
    const { report } = chooseOutlines(
      input({
        overture: ['o1'],
        city: [
          { id: c1, m2: 300, lot: 'l1', height: 12 },
          { id: c2, m2: 300, lot: 'l2', height: 12 },
          { id: c3, m2: 6, lot: 'l1' },
          { id: '201006.0000004', m2: 6, lot: 'l2' }
        ],
        touching: [
          [c1, c2],
          [c3, '201006.0000004']
        ]
      })
    );
    expect(report.splitsToLook).toEqual([answerKey(['o1'], [c1, c2])]);
  });

  it('takes the other ids in when the City was picked over several', () => {
    expect(chooseOutlines(cityOverThree).chosen.map((c) => [c.bid, c.source, c.why])).toEqual([
      ['o1', 'none', 'taken-in'],
      ['o2', 'city', 'answer:city'],
      ['o3', 'none', 'taken-in']
    ]);
  });

  const everyKind = input(
    { overture: ['a'] },
    { overture: ['b'], answer: 'drop' },
    { overture: ['c'], city: [{ id: c1 }, { id: c2 }], ground: LOOK },
    { overture: ['d', 'e'], city: [{ id: c3 }], answer: 'city' },
    { overture: ['f', 'g'], city: [{ id: '201006.0000004' }], ground: CITY_CLEARLY },
    {
      overture: ['h', 'i'],
      city: [{ id: '201006.0000005' }, { id: '201006.0000006' }],
      kind: 'several',
      answer: 'neither',
      better: 'city',
      sure: 'low'
    },
    { overture: ['j', 'k'], city: [{ id: '201006.0000007' }], answer: 'gone', sure: 'low' },
    { city: [{ id: '201006.0000008' }], answer: 'add' },
    { city: [{ id: '201006.0000009' }] }
  );
  const everyOvertureId = [...'abcdefghijk'];

  it('gives every Overture id exactly one row', () => {
    expect(
      chooseOutlines(everyKind)
        .chosen.map((c) => c.bid)
        .filter((b) => !b.startsWith('city-'))
        .sort()
    ).toEqual(everyOvertureId);
  });

  it('counts the rules, and lists what is to draw and the answers that are not sure', () => {
    const { report } = chooseOutlines(everyKind);
    expect(report.rules).toEqual({
      'city-alike': 3,
      'city-clearly': 1,
      'overture-clearly': 0,
      look: 1,
      'overture-kept': 2,
      'city-only': 2
    });
    const drawn = answerKey(['h', 'i'], ['201006.0000005', '201006.0000006']);
    expect(report.toDraw).toEqual([drawn]);
    expect(report.low).toEqual([drawn, answerKey(['j', 'k'], ['201006.0000007'])]);
  });

  it('gives the same whatever the order of the groups and the answers', () => {
    const turned = {
      ...everyKind,
      groups: everyKind.groups.toReversed(),
      answers: everyKind.answers.toReversed()
    };
    expect(chooseOutlines(turned)).toEqual(chooseOutlines(everyKind));
  });

  it('refuses a group with no ground, a piece with no area and an id of another group', () => {
    const i = input(three);
    expect(() => chooseOutlines({ ...i, ground: new Map() })).toThrow(/o1/);
    expect(() => chooseOutlines({ ...i, cityAreaM2: new Map() })).toThrow(/0000001/);
    expect(() => chooseOutlines({ ...cityOverThree, mostShared: () => 'x' })).toThrow(/x/);
  });
});

describe('cityBid', () => {
  it('is the last part of the City number', () => {
    expect(cityBid('201006.0143795')).toBe('city-0143795');
  });

  it('refuses a City number of another form', () => {
    expect(() => cityBid('201606.0000001')).toThrow(/201606.0000001/);
    expect(() => cityBid('201006.0000001.1')).toThrow(/201006/);
  });
});
