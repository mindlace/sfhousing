import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Claim, DerivedItem, Subject } from '../lib/claim';
import { claim, kase, permit } from '../group/fixture';
import { buildIndex } from '../group/things';
import { USE_HOLDS } from '../lib/uses';
import { repoRoot } from '../test/fixture';
import {
  areaNumbers,
  areaWordsItems,
  areaWordsWanted,
  statedAreas,
  type AreaWordsReply
} from './area-words';
import { gather } from './gather';
import { readHistoryRules, type AreaWordsTable } from './rules';

const table = readHistoryRules(repoRoot).areaWords;
const SOURCE = 'datasf-permits-unit-change';
const described = (id: string, text: string, about: Subject = permit('1')): Claim =>
  claim(SOURCE, about, 'status', { id, values: { description: text } });
const numbersOf = (...claims: Claim[]) => areaNumbers([...gather(claims).values()][0]);
const feet = (text: string): number[] => numbersOf(described('a', text)).map((n) => n.squareFeet);

describe('areaNumbers', () => {
  it.each([
    ['horizontal addition adds 687 sf at 2 levels', [687]],
    ['(n) 110 sq ft addition/infill of (e) deck', [110]],
    ['fr approx 1.2 million gsf to 1.5 million gsf', [1_200_000, 1_500_000]],
    ['49,999 square feet of office and 3,500 gsf retail', [49_999, 3_500]],
    ['pa# 201309176990 sf soup company', []], // a permit number, then the city's initials
    ['4 stories, 42 units, sf fire dept', []]
  ])('finds the square feet in %s', (text, expected) => {
    expect(feet(text)).toEqual(expected);
  });

  it.each([
    ['(E) 1,008 SQ. FT. house', [1008]],
    ['a 7,722-gross-square-foot, 40-foot-tall building', [7722]],
    ['110sqft, 93.75 SQ.FT and 9,980s.f.of retail', [110, 93.75, 9980]],
    ['2,600 net square feet, 800 occupied square feet, 500 +/- sf', [2600, 800, 500]],
    ['about 800+ sq.ft. and 120+/- sq. ft. of brick', [800, 120]],
    ['8K sf of office, 40ksf retail, 1.35m sf of offices', [8000, 40_000, 1_350_000]],
    ['17.300 sq ft warehouse', [17_300]],
    ['120 sft addition, 200 ft2, 35 sqf, 900 s/f, 4345 GFA', [120, 200, 35, 900, 4345]],
    ['convert the 3,000-square foot store', [3000]],
    ['1,850 sq/ft, 3923 sq.f.t, add 141 s.ft. and 1,550 ft²', [1850, 3923, 141, 1550]],
    ['a 49\u2011square\u2011foot addition', [49]]
  ])('reads the ways a description writes it: %s', (text, expected) => {
    expect(feet(text)).toEqual(expected);
  });

  it.each([
    ['height of 45 feet, 10 ft deep, 948 linear feet'],
    ['reroofing: 57 sq; tear off'],
    ['ILO project 270 Linden Street #301 SF CA 94102'],
    ['unit 403 sf, ca 94103'],
    ['ref pa 2014-0521-6418 sf dbi'],
    ['pa 2013.0917.6990 sf planning'],
    ['add 3,00 sq ft'], // a mistyped number gives nothing, not part of it
    ['construction of 3 new sfd on lots'],
    ['0 sf added'],
    ['enclose our patio (25x7 square ft)'], // one side of a size, not an area
    ['adding 29 1/4 sq.ft.'],
    ['near State Highway 04-SF-101'],
    ['2,,525 sq ft'], // a tail, past more than one mark
    ['12 ,500 sf'],
    ['7,  974 sf'],
    ['-122.39428\nSF_PAC050; a longitude'],
    ['lot -122.3943 sf']
  ])('finds none in %s', (text) => {
    expect(feet(text)).toEqual([]);
  });

  it.each([
    ['a 7, 974 square foot building', []],
    ['a 7 974 sf building', []],
    ['Unit 8, 433 square feet', []], // as like a split thousand as the two above
    ['1,200 sf, 433 sf', [1200, 433]],
    ['lots of 1,600, 433 sf', [433]],
    ['totals 1,750 sf in 2005, 433 sf new', [1750, 433]],
    ['unit 8, 1,433 sf', [1433]]
  ])('gives no number that may be the tail of a split thousand: %s', (text, expected) => {
    expect(feet(text)).toEqual(expected);
  });

  it.each([
    // case:2002.1036
    [
      'residential building with 5,945 sf of retail and 5,945 sf of office use.',
      ['residential building with 5,945 sf of retail and', 'of retail and 5,945 sf of office use.']
    ],
    // permit:201412022874
    [
      'rear addition of 39 sf @ 1st & 2nd fl w/ a additional 39 sf balcony off 2nd fl.',
      [
        'rear addition of 39 sf @ 1st & 2nd fl w/',
        '& 2nd fl w/ a additional 39 sf balcony off 2nd fl.'
      ]
    ],
    // permit:202407196954
    [
      'legalize 1/f unit 1450sf with 4 bedrooms. legalize 2/f unit 1450sf with 4 bedrooms.',
      [
        'legalize 1/f unit 1450sf with 4 bedrooms. legalize 2/f unit',
        'with 4 bedrooms. legalize 2/f unit 1450sf with 4 bedrooms.'
      ]
    ]
  ])('asks of each place a number stands in one description: %s', (text, words) => {
    const found = numbersOf(described('a', text));
    expect(found.map((n) => n.place)).toEqual([1, 2]);
    expect(found[0].squareFeet).toBe(found[1].squareFeet);
    expect(found.map((n) => n.words)).toEqual(words);
  });

  it('takes a text once across descriptions, from the one that holds it most often', () => {
    const found = numbersOf(
      described('a', 'add 500 sf and 200 sf'),
      described('b', '500 SF up and 500 SF down, 200 sf deck'),
      described('c', 'one 500 sf, another 500 sf')
    );
    expect(found.map((n) => [n.text, n.claim, n.place])).toEqual([
      ['200 sf', 'a', undefined],
      ['500 SF', 'b', 1],
      ['500 SF', 'b', 2]
    ]);
    expect(found.map((n) => n.index)).toEqual([1, 2, 3]);
  });

  it('gives each distinct text once, in reading order, with its first claim', () => {
    const found = numbersOf(
      described('b', 'Add 500 SF and a 200 sf deck'),
      described('a', 'add 500 sf; new 1,000 gsf')
    );
    expect(found).toEqual([
      { index: 1, text: '500 sf', squareFeet: 500, claim: 'a', source: SOURCE },
      { index: 2, text: '1,000 gsf', squareFeet: 1000, claim: 'a', source: SOURCE },
      { index: 3, text: '200 sf', squareFeet: 200, claim: 'b', source: SOURCE }
    ]);
  });
});

const claims = [
  described('a', 'Add 687 sf of living space over a 1,200 sq ft garage'),
  described('b', 'Reroofing', permit('2')),
  described('c', 'Erect 5,000 gsf office', kase('3'))
];
const wantedOf = (t: AreaWordsTable = table) =>
  areaWordsWanted(buildIndex(claims, new Map()), gather(claims), t);

describe('areaWordsWanted', () => {
  it('asks three questions of each number, naming it as written', () => {
    const w = wantedOf().find((x) => x.thing === 'permit:1')!;
    expect(Object.keys(w.request.questions)).toEqual([
      'counts_1',
      'side_1',
      'use_1',
      'counts_2',
      'side_2',
      'use_2'
    ]);
    expect(w.request.model).toBe('jev-1.14.0');
    const q = w.request.questions;
    expect(q.counts_1.instructions).toContain('`687 sf`');
    expect(q.counts_2.instructions).toContain('`1,200 sq ft`');
    expect(q.side_2).toMatchObject({ type: 'choice' });
    expect(Object.keys((q.side_1 as { criteria: object }).criteria)).toEqual([
      'added',
      'removed',
      'converted',
      'whole_after',
      'whole_before'
    ]);
    expect((q.use_1 as { criteria: object }).criteria).toEqual({
      ...USE_HOLDS,
      parking: table.questions.use.parking
    });
    expect(q.counts_1).toMatchObject({
      type: 'noul',
      criteria: { false: table.questions.counts.false }
    });
    const state = w.request.state as { guide: string; record: { descriptions: object[] } };
    expect(state.guide).toBe(table.guide);
    expect(state.record.descriptions).toHaveLength(1);
  });

  it('quotes the words around a number that stands more than once', () => {
    const twice = [described('a', 'add 39 sf room and 39 sf balcony, 50 sf stair')];
    const [w] = areaWordsWanted(buildIndex(twice, new Map()), gather(twice), table);
    const q = w.request.questions;
    expect(q.counts_1.instructions).toContain('`add 39 sf room and`');
    expect(q.side_2.instructions).toContain('`room and 39 sf balcony, 50 sf stair`');
    expect(q.use_2.instructions).toContain('`39 sf`');
    expect(q.counts_3.instructions).toBe(
      table.questions.counts.instructions.replace('{number}', '50 sf')
    );
  });

  it('asks for the use before of a size before the work, and of floor removed', () => {
    const stands = [described('a', 'Existing 5,000 sf warehouse to become offices')];
    const [{ request }] = areaWordsWanted(buildIndex(stands, new Map()), gather(stands), table);
    expect(request.questions.use_1.instructions).toBe(
      "What is the floor that `5,000 sf` in the record's descriptions measures used for after the" +
        ' work, or, for floor the work removes or a size before the work, before it?'
    );
    // The readers who test the answers are told the same.
    const brief = readFileSync(join(repoRoot, 'reference/briefs/area-words.md'), 'utf8');
    expect(brief.replace(/\s+/g, ' ')).toContain(
      'used for after the work, or, for floor the work removes or a size before the work, before it?'
    );
  });

  it('is not asked of a thing with no such number', () => {
    expect(wantedOf().map((w) => w.thing)).toEqual(['case:3', 'permit:1']);
  });
});

const barred: AreaWordsTable = { ...table, keptBar: 0.6, useBar: 0.7 };

/** The stored answers: per thing, per number, what Jev said. */
function answersOf(replies: AreaWordsReply[][]): Map<string, DerivedItem[]> {
  return new Map(
    wantedOf().map((w, i) => [w.hash, areaWordsItems(w, replies[i], barred, '2026-12-28', false)])
  );
}
const reply = (o: Partial<AreaWordsReply>): AreaWordsReply => ({
  counts: 0.9,
  side: 'added',
  sideChance: 0.9,
  use: 'housing',
  useChance: 0.9,
  ...o
});

describe('statedAreas', () => {
  const answers = answersOf([
    [reply({ side: 'whole_after', use: 'office' })],
    [reply({ useChance: 0.69 }), reply({ counts: 0.49, use: 'parking' })]
  ]);

  it('gives each area the claim and the words it came from', () => {
    const got = statedAreas(wantedOf(barred), answers, barred);
    expect(got.get('case:3')).toEqual([
      {
        thing: 'case:3',
        side: 'after',
        use: 'office',
        squareFeet: 5000,
        answer: 'area-words#case:3#1',
        claim: 'c',
        text: '5,000 gsf'
      }
    ]);
  });

  it('leaves out a number under the bar, and calls a use under its bar unknown', () => {
    const got = statedAreas(wantedOf(barred), answers, barred);
    expect(got.get('permit:1')).toMatchObject([{ text: '687 sf', use: 'unknown' }]);
  });

  it('keeps a number by the chance of both answers together, and none while the bar is null', () => {
    // 0.7 and 0.8 each pass 0.6, and together, at 0.56, do not; 0.6 and 1 are at it.
    const low = answersOf([
      [reply({ counts: 0.7, sideChance: 0.8 })],
      [reply({ counts: 0.6, sideChance: 1 }), reply({ counts: 1, sideChance: 0.59 })]
    ]);
    const got = statedAreas(wantedOf(barred), low, barred);
    expect([...got.keys()]).toEqual(['permit:1']);
    expect(got.get('permit:1')).toHaveLength(1);
    const unset: AreaWordsTable = { ...table, keptBar: null, useBar: null };
    expect(statedAreas(wantedOf(), low, unset).size).toBe(0);
  });
});
