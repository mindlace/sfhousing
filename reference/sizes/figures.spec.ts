import { mkdtempSync, rmSync } from 'node:fs';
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
  type FiguresJob,
  type Relation,
  type Stated
} from './figures';
import { floorRepo } from './floor-fixture';
import { readHistory } from './inputs';
import { sizesItem, writeSizesAnswers } from './question';
import { readSizesTable } from './rules';

const LOT = '0001001';
/** One job of two permits; a change of use; one size alone; one text written twice; a list's. */
const [FIRST, AGAIN, CONVERT, SINGLE, TWICE, LISTED] = [
  '201801010001',
  '201901010002',
  '201801010003',
  '201801010004',
  '201801010005',
  '201801010006'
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
        ...Object.fromEntries([FIRST, AGAIN, SINGLE, TWICE].map((id) => [key(id), adds])),
        [key(CONVERT)]: { changes_use: 0.95 },
        [key(LISTED)]: { changes_use: 0.95 }
      },
      words: {
        [key(FIRST)]: { '2,800 SF': added, '1,380 SF': added, '1,420 SF': added },
        [key(AGAIN)]: { '3,000 SF': added },
        [key(CONVERT)]: { '900 SF': { side: 'converted', use: 'office' } },
        [key(SINGLE)]: { '500 SF': added },
        [key(TWICE)]: { '300 SF': added },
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
  it('asks a job of two permits once, and a converted size alone, but not another alone', () => {
    expect(wanted().map((w) => w.figures.map((f) => `${f.permit} ${f.squareFeet}`))).toEqual([
      [`${key(FIRST)} 2800`, `${key(FIRST)} 1380`, `${key(FIRST)} 1420`, `${key(AGAIN)} 3000`],
      [`${key(CONVERT)} 900`],
      [`${key(TWICE)} 300`, `${key(TWICE)} 300`],
      [`${key(LISTED)} 6900`, `${key(LISTED)} 7000`]
    ]);
  });

  it('asks how each two stand, what each is, and what a converted one was used for', () => {
    expect(Object.keys(jobWith(TWICE).request.questions)).toEqual([
      'relation_1_2',
      'role_1',
      'role_2'
    ]);
    expect(Object.keys(jobWith(CONVERT).request.questions)).toEqual(['role_1', 'use_before_1']);
    expect(JSON.stringify(jobWith(FIRST).request.questions)).not.toMatch(/\{\w+\}/);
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
    expect(Object.keys(criteria)).toEqual([...USES, 'parking', 'not_said']);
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
    expect(before('industrial', 0.5).before).toBeNull();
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

describe('onceEach', () => {
  const figure = (squareFeet: number, origin: Stated['origin'] = 'words', id = ''): Stated => ({
    id: `figure#${squareFeet}:${origin}${id}`,
    permit: key(FIRST),
    side: 'added',
    use: 'housing',
    squareFeet,
    origin
  });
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
