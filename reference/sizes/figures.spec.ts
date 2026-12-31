import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { claim, permit } from '../group/fixture';
import type { JevAnswer } from '../group/jev';
import { useRow } from '../history/space-fixture';
import { USE_HOLDS, USES } from '../lib/uses';
import { repoRoot } from '../test/fixture';
import {
  FIGURES,
  onceEach,
  relationOf,
  roleOf,
  statedFigures,
  sumsAmong,
  type FiguresJob,
  type Relation,
  type Stated
} from './figures';
import { floorRepo } from './floor-fixture';
import { readHistory } from './inputs';
import { handReadPath, readKnown } from './known';
import { sizesItem, writeSizesAnswers } from './question';
import { readSizesTable } from './rules';

const LOT = '0001001';
/**
 * One job of two permits; a change of use; one size alone; one text written twice; a list's;
 * a size of what stands. */
const [FIRST, AGAIN, CONVERT, SINGLE, TWICE, LISTED, STANDS] = [
  '201801010001',
  '201901010002',
  '201801010003',
  '201801010004',
  '201801010005',
  '201801010006',
  '201801010007'
];
const key = (id: string): string => `permit:${id}`;
const row = (id: string, lot: string, description: string) =>
  useRow(id, {
    filed: `${id.slice(0, 4)}-01-01`,
    issued: `${id.slice(0, 4)}-06-01`,
    lot,
    description
  });
const added = { side: 'added', use: 'housing' } as const;

const root = mkdtempSync(join(tmpdir(), 'sizes-figures-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let dataDir: string;
beforeAll(() => {
  const adds = { adds_floor_area: 0.95 };
  dataDir = floorRepo(
    root,
    [
      ...row(FIRST, LOT, 'ADD 2,800 SF, 1,380 SF BELOW AND 1,420 SF ABOVE'),
      ...row(AGAIN, LOT, 'REVISION: 3,000 SF HOUSE'),
      ...row(CONVERT, '0002001', 'CHANGE 900 SF OF STORAGE TO OFFICE'),
      ...row(SINGLE, '0003001', 'ADD 500 SF'),
      ...row(TWICE, '0004001', 'ADD 300 SF BEDROOM AT REAR, AND 300 SF DEN AT FRONT'),
      ...row(STANDS, '0006001', 'ADD A PORCH TO THE 1,200 SF HOUSE'),
      ...row(LISTED, '0005001', 'CONVERT 7,000 SF TO HOMES'),
      claim('hand-offices-lost', permit(LISTED), 'completed', {
        day: '2019-01-01',
        field: 'date',
        measure: 'planning-cases',
        figures: { 'floorAreaConvertedFrom:office': 6900 },
        values: { how: 'conversion' }
      })
    ],
    {
      space: {
        ...Object.fromEntries([FIRST, AGAIN, SINGLE, TWICE, STANDS].map((id) => [key(id), adds])),
        [key(CONVERT)]: { changes_use: 0.95 },
        [key(LISTED)]: { changes_use: 0.95 }
      },
      words: {
        [key(FIRST)]: { '2,800 SF': added, '1,380 SF': added, '1,420 SF': added },
        [key(AGAIN)]: { '3,000 SF': added },
        [key(CONVERT)]: { '900 SF': { side: 'converted', use: 'office' } },
        [key(SINGLE)]: { '500 SF': added },
        [key(TWICE)]: { '300 SF': added },
        [key(STANDS)]: { '1,200 SF': { side: 'whole_before', use: 'housing' } },
        [key(LISTED)]: { '7,000 SF': { side: 'converted', use: 'housing' } }
      },
      judged: { [`${key(FIRST)} ${key(AGAIN)}`]: 'same' }
    }
  );
});

const table = readSizesTable(repoRoot, 'figures');
const withBars = { ...table, bars: { relation: 0.6, role: 0.6, use_before: 0.6 } };
const wanted = (): FiguresJob[] => FIGURES.wanted(dataDir, table);
const jobWith = (id: string): FiguresJob =>
  wanted().find((w) => w.figures.some((f) => f.permit === key(id)))!;

/** The likeliest option at `chance`, the first other one with the rest. */
function choice(job: FiguresJob, asked: string, pick: string, chance: number): JevAnswer {
  const question = job.request.questions[asked];
  if (question?.type !== 'choice') throw new Error(`no choice ${asked}`);
  const options = Object.keys(question.criteria);
  if (!options.includes(pick)) throw new Error(`${asked} has no ${pick}`);
  const other = options.find((o) => o !== pick)!;
  const probabilities = Object.fromEntries(
    options.map((o) => [o, o === pick ? chance : o === other ? 1 - chance : 0])
  );
  return { type: 'choice', choice: pick, confidence: 0.9, probabilities };
}
/** Stores what is said of the figures of the permit's request; the rest at an unsettled 0.4. */
function answer(id: string, said: Record<string, [string, number]>): void {
  const job = jobWith(id);
  const unsettled = { relation: 'apart', role: 'added', use_before: 'not_said' };
  const answers = Object.fromEntries(
    Object.keys(job.request.questions).map((asked) => {
      const kind = asked.replace(/(_\d+)+$/, '') as keyof typeof unsettled;
      return [asked, choice(job, asked, ...(said[asked] ?? [unsettled[kind], 0.4]))];
    })
  );
  const item = sizesItem('figures', job, answers, table, '2026-12-29', false);
  writeSizesAnswers(dataDir, 'figures', [item]);
}
beforeEach(() => writeSizesAnswers(dataDir, 'figures', []));

const figuresOf = (id: string): Stated[] =>
  statedFigures(readHistory(dataDir).things.get(key(id))!);

describe('what is asked of the figures', () => {
  it('asks a job of two permits once, and an added or converted size alone, but not another alone', () => {
    expect(wanted().map((w) => w.figures.map((f) => `${f.permit} ${f.squareFeet}`))).toEqual([
      [`${key(FIRST)} 2800`, `${key(FIRST)} 1380`, `${key(FIRST)} 1420`, `${key(AGAIN)} 3000`],
      [`${key(CONVERT)} 900`],
      [`${key(SINGLE)} 500`],
      [`${key(TWICE)} 300`, `${key(TWICE)} 300`],
      [`${key(LISTED)} 6900`, `${key(LISTED)} 7000`]
    ]);
  });

  it('asks how each two stand, what each is, and what it was used for before', () => {
    expect(Object.keys(jobWith(TWICE).request.questions)).toEqual([
      'relation_1_2',
      'role_1',
      'role_2',
      'use_before_1',
      'use_before_2'
    ]);
    expect(JSON.stringify(jobWith(FIRST).request.questions)).not.toMatch(/\{\w+\}/);
  });

  it('asks the same of an added figure as of a converted one', () => {
    const asked = (id: string): string[] => Object.keys(jobWith(id).request.questions);
    expect(asked(SINGLE)).toEqual(asked(CONVERT));
  });

  it('says which figures add up to another, and nothing where none do', () => {
    expect(jobWith(FIRST).request.state).toMatchObject({
      adds_up: [
        '`1,380 SF` (`figures.figure_2`) + `1,420 SF` (`figures.figure_3`) = `2,800 SF` (`figures.figure_1`)'
      ]
    });
    expect(jobWith(TWICE).request.state).not.toHaveProperty('adds_up');
  });

  it('draws each request from one list: several figures, one converted, one added', () => {
    const lists = FIGURES.draws.map((d) => d.ids(wanted()));
    expect(lists).toEqual([[key(FIRST), key(TWICE), key(LISTED)], [key(CONVERT)], [key(SINGLE)]]);
  });

  it('names each figure as it is written, with the words around one written twice', () => {
    expect(jobWith(TWICE).request.state).toMatchObject({
      permits: [{ id: TWICE, form: [{ use: ['office', 'office'] }] }],
      figures: {
        figure_1: { written: '300 SF', permit: TWICE, in_words: 'ADD 300 SF BEDROOM AT REAR, AND' },
        figure_2: {
          written: '300 SF',
          permit: TWICE,
          in_words: 'BEDROOM AT REAR, AND 300 SF DEN AT FRONT'
        }
      }
    });
  });

  it('names the list of a figure that no description writes', () => {
    const { figures } = jobWith(LISTED);
    expect(figures.map((f) => f.origin).sort()).toEqual(['list', 'words']);
    expect(jobWith(LISTED).request.state).toMatchObject({
      figures: {
        [`figure_${figures.findIndex((f) => f.origin === 'list') + 1}`]: {
          written: '6,900 square feet',
          source: 'hand-offices-lost'
        }
      }
    });
  });

  it('does not show how the history read them', () => {
    const { figures } = jobWith(CONVERT).request.state as { figures: object };
    expect(figures).toEqual({ figure_1: { written: '900 SF', permit: CONVERT } });
  });

  it('describes the uses as the rest of the record does', () => {
    const { use_before: question } = table.questions;
    const criteria = question.type === 'choice' ? question.criteria : {};
    expect(criteria).toMatchObject(USE_HOLDS);
    expect(Object.keys(criteria)).toEqual([...USES, 'parking', 'new', 'not_said']);
  });
});

describe('the answers', () => {
  it('gives how two figures stand, whichever comes first', () => {
    answer(FIRST, { relation_1_2: ['second_in_first', 0.9], relation_1_4: ['apart', 0.9] });
    const relation = relationOf(dataDir, withBars);
    const [total, below] = figuresOf(FIRST);
    const [house] = figuresOf(AGAIN);
    expect(relation(total, below)).toBe('part-of');
    expect(relation(below, total)).toBe('part-of');
    expect(relation(house, total)).toBe('apart');
  });

  it('gives none under the bar, with no answer, or where the larger is called a part', () => {
    answer(FIRST, { relation_1_2: ['first_in_second', 0.9], relation_1_3: ['apart', 0.59] });
    const relation = relationOf(dataDir, withBars);
    const [total, below, above] = figuresOf(FIRST);
    expect(relation(total, below)).toBeNull();
    expect(relation(total, above)).toBeNull();
    expect(relation(...(figuresOf(TWICE) as [Stated, Stated]))).toBeNull();
    expect(relationOf(dataDir, table)(total, below)).toBeNull();
  });

  it('drops a finished size that was read as added', () => {
    answer(FIRST, { role_1: ['added', 0.9], role_4: ['whole_after', 0.9] });
    const role = roleOf(dataDir, withBars);
    const all = [...figuresOf(FIRST), ...figuresOf(AGAIN)];
    expect(all.map((f) => role(f).side)).toEqual(['added', 'added', 'added', 'after']);
    const isAdded = all.filter((f) => role(f).side === 'added');
    expect(onceEach(isAdded, () => null).map((f) => f.squareFeet)).toEqual([2800]);
  });

  it('gives a converted figure the use it had before', () => {
    const [figure] = figuresOf(CONVERT);
    const before = (use: string, chance: number) => {
      answer(CONVERT, { role_1: ['converted', 0.9], use_before_1: [use, chance] });
      return roleOf(dataDir, withBars)(figure);
    };
    expect(before('industrial', 0.9)).toEqual({ side: 'converted', before: 'industrial' });
    expect(before('parking', 0.9).before).toBe('parking');
    expect(before('not_said', 0.9).before).toBeNull();
    expect(before('new', 0.9).before).toBeNull();
    expect(before('industrial', 0.5).before).toBeNull();
  });

  it('gives the use before of a figure that was read as added and is converted', () => {
    answer(SINGLE, { role_1: ['converted', 0.9], use_before_1: ['parking', 0.9] });
    const [figure] = figuresOf(SINGLE);
    expect(roleOf(dataDir, withBars)(figure)).toEqual({ side: 'converted', before: 'parking' });
    answer(SINGLE, { role_1: ['added', 0.9], use_before_1: ['parking', 0.9] });
    expect(roleOf(dataDir, withBars)(figure)).toEqual({ side: 'added', before: null });
  });

  it("keeps the history's side under the bar and with no answer", () => {
    const [figure] = figuresOf(CONVERT);
    expect(roleOf(dataDir, withBars)(figure)).toEqual({ side: 'converted', before: null });
    answer(CONVERT, { role_1: ['whole_after', 0.59] });
    expect(roleOf(dataDir, withBars)(figure).side).toBe('converted');
    answer(CONVERT, { role_1: ['whole_after', 0.9], use_before_1: ['office', 0.9] });
    expect(roleOf(dataDir, withBars)(figure)).toEqual({ side: 'after', before: null });
  });

  it('knows the use before of floor a list says was converted from it', () => {
    const listed = figuresOf(LISTED).find((f) => f.origin === 'list')!;
    expect(roleOf(dataDir, withBars)(listed)).toEqual({ side: 'converted-from', before: 'office' });
  });
});

describe('the bars', () => {
  it('weighs a figure by its square feet and a relation by the smaller of its two', () => {
    mkdirSync(join(root, 'reference/known'), { recursive: true });
    const rules = 'reference/rules/sizes-figures.json';
    copyFileSync(join(repoRoot, rules), join(root, rules));
    const read = (id: string, asked: string, right: string) => ({
      id: `${key(id)}#${asked}`,
      right,
      why: 'Read.',
      documents: [],
      drawn: [{ from: 'made', of: 1, taken: 1 }]
    });
    const readings = [
      read(FIRST, 'relation_1_2', 'second_in_first'),
      read(FIRST, 'role_1', 'added'),
      read(FIRST, 'use_before_1', 'new')
    ];
    writeFileSync(join(root, handReadPath(FIGURES)), JSON.stringify({ readings }));
    answer(FIRST, {
      relation_1_2: ['second_in_first', 0.9],
      role_1: ['added', 0.9],
      use_before_1: ['new', 0.9]
    });
    const { bars } = readKnown(FIGURES, { repoRoot: root, dataDir });
    expect(bars.map((b) => [b.name, b.cases.map((c) => c.squareFeet)])).toEqual([
      ['relation', [1380]],
      ['role', [2800]],
      // The history has it as added: its use before decides nothing.
      ['use_before', []]
    ]);
  });

  it('keeps from the bar of the use before an answer that names no use', () => {
    const casesOf = (option: string): number => {
      answer(CONVERT, { role_1: ['converted', 0.9], use_before_1: [option, 0.9] });
      const right = { id: `${key(CONVERT)}#use_before_1`, right: 'parking', why: 'Read.' };
      const drawn = [{ from: 'made', of: 1, taken: 1 }];
      const readings = [{ ...right, documents: [], drawn }];
      writeFileSync(join(root, handReadPath(FIGURES)), JSON.stringify({ readings }));
      return readKnown(FIGURES, { repoRoot: root, dataDir }).bars[2].cases.length;
    };
    expect(['office', 'parking', 'not_said', 'new'].map(casesOf)).toEqual([1, 1, 0, 0]);
  });
});

describe('sumsAmong', () => {
  it('gives nothing over 12 figures, whose sets are too many to add', () => {
    const figures = (count: number): Stated[] =>
      Array.from({ length: count }, (_, i) => ({
        id: String(i),
        permit: key(FIRST),
        side: 'added',
        use: 'housing',
        squareFeet: 2 ** i + (i === count - 1 ? -1 : 0),
        origin: 'words'
      }));
    const names = (count: number): string[] => figures(count).map((f) => f.id);
    // The last is the sum of all before it.
    expect(sumsAmong(figures(12), names(12))).toEqual([
      '0 + 1 + 2 + 3 + 4 + 5 + 6 + 7 + 8 + 9 + 10 = 11'
    ]);
    expect(sumsAmong(figures(13), names(13))).toEqual([]);
  });
});

describe('onceEach', () => {
  const figure = (squareFeet: number, origin: Stated['origin'] = 'words', id = ''): Stated => ({
    id: `figure#${squareFeet}:${origin}${id}`,
    permit: key(FIRST),
    side: 'added',
    use: 'housing',
    squareFeet,
    origin
  });
  const ofUse = (use: Stated['use'], f: Stated): Stated => ({ ...f, id: `${f.id}:${use}`, use });
  /** By the two sizes, in either order; `apart` where none is named. */
  const related =
    (said: Record<string, Relation | null>) =>
    (a: Stated, b: Stated): Relation | null => {
      const [x, y] = [`${a.squareFeet} ${b.squareFeet}`, `${b.squareFeet} ${a.squareFeet}`];
      return x in said ? said[x] : y in said ? said[y] : 'apart';
    };
  const once = (figures: Stated[], relation: Parameters<typeof onceEach>[1]): number[] =>
    onceEach(figures, relation).map((f) => f.squareFeet);

  it('counts a total and its parts once', () => {
    const parts = related({ '2800 1380': 'part-of', '2800 1420': 'part-of' });
    expect(once([figure(1380), figure(2800), figure(1420)], parts)).toEqual([2800]);
  });

  it("counts one floor stated twice once, by Planning's figure", () => {
    const three = [figure(1646, 'words'), figure(1646, 'list'), figure(1646, 'planning')];
    expect(onceEach(three, () => 'same')).toEqual([three[2]]);
    expect(onceEach(three.slice(0, 2), () => 'same')).toEqual([three[1]]);
    expect(onceEach([figure(1646), figure(1700, 'planning')], () => 'same')).toEqual([
      figure(1700, 'planning')
    ]);
  });

  it('adds two figures that are apart', () => {
    const two = [figure(300, 'words', 'a'), figure(300, 'words', 'b')];
    expect(onceEach(two, () => 'apart')).toEqual(two);
  });

  it('takes the larger alone when no answer settles two figures', () => {
    expect(once([figure(500), figure(900)], () => null)).toEqual([900]);
    expect(once([figure(500, 'planning'), figure(900)], () => null)).toEqual([900]);
  });

  it('takes two within 2% as the same floor when no answer settles them', () => {
    expect(once([figure(1000), figure(990, 'planning')], () => null)).toEqual([990]);
    expect(once([figure(1000), figure(970, 'planning')], () => null)).toEqual([1000]);
  });

  it('drops for doubt only beside a floor that stays', () => {
    const said = related({ '2800 1380': 'part-of', '1380 400': null });
    expect(once([figure(2800), figure(1380), figure(400)], said)).toEqual([2800, 400]);
    // Equal within 2% to a part that is not counted: no more the same floor than the part.
    const near = related({ '2800 1380': 'part-of', '1380 1370': null });
    expect(once([figure(2800), figure(1380), figure(1370)], near)).toEqual([2800, 1370]);
  });

  it('drops a part whose whole is itself a part or in doubt', () => {
    const nested = related({ '900 500': 'part-of', '500 200': 'part-of' });
    expect(once([figure(200), figure(500), figure(900)], nested)).toEqual([900]);
    const doubted = related({ '900 500': null, '500 200': 'part-of' });
    expect(once([figure(200), figure(500), figure(900)], doubted)).toEqual([900]);
  });

  it('lets an answer that two floors are apart stand over a doubt beside it', () => {
    const said = related({ '1000 1010': 'same', '1000 400': 'apart', '1010 400': null });
    expect(once([figure(1000), figure(1010), figure(400)], said)).toEqual([1010, 400]);
  });

  it("adds two uses of Planning's columns, or of one list", () => {
    for (const origin of ['planning', 'list'] as const) {
      const two = [
        ofUse('office', figure(10_000, origin)),
        ofUse('retail', figure(3000, origin)),
        ofUse('hotel', figure(3000, origin))
      ];
      expect(onceEach(two, () => null)).toEqual(two);
    }
  });

  it('adds two uses in words that no answer settles, unless they are equal within 2%', () => {
    const two = [ofUse('office', figure(1000)), ofUse('retail', figure(400))];
    expect(onceEach(two, () => null)).toEqual(two);
    expect(onceEach(two, () => 'part-of')).toEqual([two[0]]);
    const equal = [ofUse('office', figure(1000)), ofUse('retail', figure(1001))];
    expect(onceEach(equal, () => null)).toEqual([equal[1]]);
  });

  it('holds a size of unknown use in doubt beside one of a known use', () => {
    const two = [ofUse('unknown', figure(297)), ofUse('housing', figure(138))];
    expect(onceEach(two, () => null)).toEqual([two[0]]);
    expect(onceEach([...two].reverse(), () => null)).toEqual([two[0]]);
    expect(onceEach(two, () => 'apart')).toEqual(two);
    const equal = [ofUse('unknown', figure(297)), ofUse('housing', figure(296))];
    expect(onceEach(equal, () => null)).toEqual([equal[0]]);
  });

  it('takes the larger of two that are the same floor by one origin, whichever comes first', () => {
    expect(once([figure(400), figure(2800)], () => 'same')).toEqual([2800]);
    expect(once([figure(2800), figure(400)], () => 'same')).toEqual([2800]);
  });

  it('counts floor told by its use after and its use before once', () => {
    const after = ofUse('housing', { ...figure(7000), side: 'converted' });
    const before = ofUse('office', { ...figure(6900, 'list'), side: 'converted-from' });
    expect(onceEach([after, before], () => null)).toEqual([before]);
  });

  it('drops a part of a figure that another of the same floor stands for', () => {
    const said = related({ '1000 1010': 'same', '1010 400': 'part-of' });
    expect(once([figure(400), figure(1010), figure(1000, 'planning')], said)).toEqual([1000]);
  });

  it('never drops every figure of a floor, however the answers go round', () => {
    const said = related({ '1000 1010': 'same', '1000 1005': 'part-of', '1005 1010': 'part-of' });
    expect(once([figure(1000, 'planning'), figure(1005), figure(1010)], said)).toEqual([1000]);
    expect(onceEach([], () => null)).toEqual([]);
  });
});
