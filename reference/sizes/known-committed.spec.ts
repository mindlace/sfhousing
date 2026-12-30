import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dataDir as dataDirOf } from '../lib/store';
import { repoRoot } from '../test/fixture';
import { CASE_OF_WORK } from './case-of-work';
import { FIGURES } from './figures';
import { barsOfSet, handReadPath, readHandSet, readKnown, type Known } from './known';
import { readSizesAnswers, type SizesJob, type SizesQuestion } from './question';
import { ROOMS } from './rooms';
import { readSizesTable, type TableQuestion } from './rules';
import { SAME_FLOOR } from './same-floor';

const at = { repoRoot, dataDir: dataDirOf(repoRoot) };

/** A question with what the tests ask of its committed set; its requests are made once, if at all. */
function setOf<J extends SizesJob>(q: SizesQuestion<J>) {
  const hand = readHandSet(repoRoot, q);
  let read: Known<J> | null = null;
  /** The set against the answers; null while there is no set, or no answer to hold it against. */
  const known = (): Known<J> | null => {
    if (hand.length === 0 || readSizesAnswers(at.dataDir, q.name).size === 0) return null;
    return (read ??= readKnown(q, at));
  };
  return {
    table: readSizesTable(repoRoot, q.table),
    path: handReadPath(q),
    hand,
    unmatched: () => known()?.unmatched ?? [],
    /** Each bar as the set gives it, by all its cases or by those drawn; none before any answer. */
    bars(which: 'all' | 'drawn'): Record<string, number | null> {
      const k = known();
      if (!k) return Object.fromEntries(q.bars.map((b) => [b.name, null]));
      const cases = which === 'all' ? k.hand : k.hand.filter((r) => r.drawn.length > 0);
      return Object.fromEntries(barsOfSet(q, k, cases).bars.map((b) => [b.name, b.chosen]));
    }
  };
}
const SETS = [
  ['case-of-work', setOf(CASE_OF_WORK)],
  ['same-floor', setOf(SAME_FLOOR)],
  ['figures', setOf(FIGURES)],
  ['rooms', setOf(ROOMS)]
] as const;

/** A number of square feet in a text. */
const SIZE = /\d[\d,.]*\s?(?:k\s?)?(?:(?:gross|net)\s)?(?:sq\b|sq\.|sqft|gsf\b|s\.?f\b|square\sf)/i;

// Every request is made again from the evidence once there are answers: about 5 GB, half a minute.
const SLOW = 180_000;

describe('the hand-read sets of the sizes', () => {
  it.each(SETS)(
    '%s: the bar in the rules is the one its hand-read set gives',
    (_, set) => {
      expect(set.unmatched(), `${set.path}: read by hand and with no current answer`).toEqual([]);
      expect(set.table.bars).toEqual(set.bars('all'));
    },
    SLOW
  );

  it(
    'a case picked by hand moves no bar',
    () => {
      for (const [name, set] of SETS) expect(set.bars('drawn'), name).toEqual(set.bars('all'));
    },
    SLOW
  );

  it('no size read by hand is in any set', () => {
    for (const text of ['has 2,800 sf', '1.2 million; 40k sq ft', '950 gsf', '9 square feet'])
      expect(text).toMatch(SIZE);
    expect('figure_2 is the third floor of figure_1, filed 2012 for 14 homes').not.toMatch(SIZE);
    const stated = SETS.flatMap(([, set]) =>
      set.hand
        .filter((r) => [r.why, ...r.documents.map((d) => d.title)].some((t) => SIZE.test(t)))
        .map((r) => `${set.path}: ${r.id}`)
    );
    expect(stated).toEqual([]);
  });
});

/** Text in one line, as a brief may break its lines anywhere. */
const inOneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
/** What a brief calls the parts of a question that a request fills in. */
const CALLED: Record<string, string> = {
  first: 'the first figure',
  second: 'the second figure',
  figure: 'the figure',
  when: "Before this permit's work"
};
const called = (text: string): string =>
  text.replace(/\{(\w+)\}/g, (_, name: string) => CALLED[name]);
const wordsOf = ({ instructions, criteria }: TableQuestion): string[] =>
  [instructions, ...Object.values(criteria ?? {})].map(called);

describe("the readers' briefs", () => {
  it.each(SETS)('%s: says what each answer means in the words the question has', (name, set) => {
    const brief = inOneLine(
      readFileSync(join(repoRoot, `reference/briefs/sizes-${name}.md`), 'utf8')
    );
    const words = [set.table.guide, ...Object.values(set.table.questions).flatMap(wordsOf)];
    expect(words.filter((w) => !brief.includes(inOneLine(w)))).toEqual([]);
    for (const { type, criteria } of Object.values(set.table.questions))
      if (type === 'choice')
        for (const option of Object.keys(criteria)) expect(brief).toContain(`\`${option}\``);
  });
});
