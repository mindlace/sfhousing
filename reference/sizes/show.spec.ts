import { describe, expect, it } from 'vitest';
import type { HandSize } from './by-hand';
import { linesOfSize } from './show';
import { ADDITION, allSources, BARE, BUILDING, CASE, DEMOLITION, madeCity } from './step-fixture';
import {
  alteration,
  building,
  piece,
  planning,
  run,
  spreads,
  type MadeThing
} from './sources-fixture';
import { sizesFrom, type AllSources } from './step';

const city = madeCity();
const sizes = sizesFrom(city, spreads);
const show = (key: string): string[] | null => linesOfSize(key, sizes, city);

describe('sizes show', () => {
  it('shows a building with every source and why each was passed over', () => {
    const lines = show(BUILDING)!;
    expect(lines[0]).toBe(`${BUILDING}: building, delivered, after the work`);
    expect(lines[1]).toMatch(/^total: 10,000 \(.*\), stated, Planning's figure$/);
    const at = lines.indexOf('considered, in order:');
    expect(lines.slice(at + 1)).toEqual([
      '  Planning: office 9,000, retail 1,000 - used',
      '  words: nothing - none state its floor',
      "  the roll: 11,000 - it comes after Planning's figure",
      "  the shape: 10,764 - it comes after Planning's figure",
      '  footprint times stories: 8,611 - it goes by the shape where there is one'
    ]);
  });

  it('says of a garage that what the sources give is its parking', () => {
    const down: MadeThing = {
      key: 'permit:201201010001',
      values: { kind: 'demolition', state: 'delivered', lots: '0002001', usesBefore: '' },
      days: { 'permit-filed': '2012-01-01', 'permit-completed': '2012-06-01' }
    };
    const from = allSources([building({ uses: '' }), [down, 'two']], {
      cases: {},
      rolls: [run('0001001', 11_000), run('0002001', 8_000, { built: 1950, builtFirst: 1950 })],
      formUses: {
        [BUILDING]: { after: ['prkng garage/public'] },
        [down.key]: { before: ['prkng garage/public'] }
      }
    });
    const made = sizesFrom(from, spreads);
    for (const [key, floor] of [
      [BUILDING, '11,000'],
      [down.key, '8,000']
    ]) {
      const lines = linesOfSize(key, made, from)!;
      expect(lines[1], key).toBe("total: 0 (0 to 0), stated, what the permit's form says");
      expect(lines[2], key).toMatch(new RegExp(`^parking, in no total: ${floor} .*the tax roll$`));
      expect(lines.slice(3, 5), key).toEqual([
        'a garage by its form: what the sources give is its parking',
        'considered, in order:'
      ]);
    }
  });

  it('says why a building has none', () => {
    const lines = show(BARE)!;
    expect(lines).toContain('total: none: no source gives its floor');
    expect(lines).toContain('  Planning: nothing - no case of its work');
    expect(lines).toContain('  the roll: nothing - not alone on its lots, or no roll shows it');
  });

  it('shows a demolition by the roll before it', () => {
    const lines = show(DEMOLITION)!;
    expect(lines[0]).toBe(`${DEMOLITION}: demolition, delivered, before the work`);
    expect(lines.some((l) => /^ {2}the roll: 0001001 2007-2011: 5,000.* - used$/.test(l))).toBe(
      true
    );
  });

  it('shows a job by any of its permits', () => {
    const lines = show('permit:201001010002')!;
    expect(lines[0]).toBe(
      `permit:201001010002: a job of ${ADDITION} 201001010002, counted ${ADDITION}, delivered`
    );
    expect(lines.some((l) => l.startsWith('added: office 700'))).toBe(true);
    expect(lines).toContain('  words: added office 700; removed nothing; moved nothing - used');
    expect(lines).toContain('  added stories times the footprint: nothing - no stories are added');
  });

  it('says of a job read by hand that the sources are those of the size it replaced', () => {
    const hand: HandSize = {
      ...{ thing: `permit:${ADDITION}`, part: 'added', use: 'office' },
      ...{ squareFeet: 900, low: 850, high: 950 },
      ...{ measure: 'gross', built: true, documents: [], page: null, why: 'made' }
    };
    const own = sizesFrom(city, spreads, { hand: [hand] });
    const lines = linesOfSize(`permit:${ADDITION}`, own, city)!;
    const at = lines.indexOf('considered, in order:');
    expect(lines[at - 1]).toBe('read by hand, over what the sources give:');
    expect(show(`permit:${ADDITION}`)).not.toContain(lines[at - 1]);
  });

  it('has nothing of what is in no size', () => {
    expect(show(CASE)).toBeNull();
  });

  const shownOf = (from: AllSources, key: string): string[] =>
    linesOfSize(key, sizesFrom(from, spreads), from)!;
  const STORIES = '  added stories times the footprint: ';
  const ROLLS = '  the change between two rolls: ';
  const OLD = `permit:${ADDITION}`;
  const taller = alteration({ id: ADDITION }, { storiesAdded: '1', usesAfter: 'office' });
  const footprint = [piece('0002001', { footprint: 100 })];

  it('says that the shape is of a newer building, where a job has one on its lot', () => {
    const newer = building({ id: '201301010003', lots: '0002001', project: 'new' });
    const lines = shownOf(allSources([taller, newer], { rolls: [], shapes: footprint }), OLD);
    expect(lines).toContain(`${STORIES}478 - a building put up since is what the shape shows`);
    expect(lines).toContain('no size: no source gives its floor');
  });

  it('says of no source that it comes after others where none gave anything', () => {
    const none = allSources([taller], { rolls: [], shapes: [] });
    const newer = building({ id: '201301010003', lots: '0002001', project: 'new' });
    const withNewer = allSources([taller, newer], { rolls: [], shapes: footprint });
    for (const from of [none, withNewer]) {
      const lines = shownOf(from, OLD);
      expect(lines.filter((l) => l.includes('after'))).toEqual([]);
      expect(lines.filter((l) => l.endsWith('- used'))).toEqual([]);
      expect(lines).toContain(
        `${ROLLS}nothing - no growth on the rolls, or other work there between them`
      );
    }
  });

  it("goes by the taller permit's lots alone for the stories of a job", () => {
    const second = alteration({ id: '201001010002', lots: '0002002' });
    const from = allSources([taller, [second[0], taller[1]]], {
      ...{ rolls: [], shapes: [piece('0002002')] }
    });
    expect(shownOf(from, OLD)).toContain(`${STORIES}nothing - no footprint there`);
  });

  it('names the source that a job took before another', () => {
    const words = alteration(
      { id: ADDITION, words: [['added', 'office', 700]] },
      { storiesAdded: '1', usesAfter: 'office' }
    );
    const lines = shownOf(allSources([words], { rolls: [], shapes: footprint }), OLD);
    expect(lines).toContain(`${STORIES}478 - it comes after words of the record`);
  });

  it('says that stories cost more than the permit declares', () => {
    const cheap = { rolls: [], shapes: footprint, costs: { [OLD]: 100 } };
    const lines = shownOf(allSources([taller], cheap), OLD);
    expect(lines).toContain(`${STORIES}478 - too much floor for the permit's cost`);
  });

  it('says that the roll only comes later, where another source gives the size', () => {
    // 11,000 square feet for 60 homes is little housing a home: said only where it decides.
    const homes = building({ uses: 'housing', homes: 60 });
    const from = allSources([homes, planning({ 'floorAreaAfter:housing': 60_000 })], {
      ...{ rolls: [run('0001001', 11_000)], shapes: [] }
    });
    expect(shownOf(from, BUILDING)).toContain(
      "  the roll: 11,000 - it comes after Planning's figure"
    );
  });

  it('says that a roll with little housing gives way to a shape that fits the homes', () => {
    const from = allSources([building({ uses: 'housing', homes: 60, stories: 4 })], {
      ...{ cases: {}, rolls: [run('0001001', 11_000)] },
      shapes: [piece('0001001', { volume: 18_000, footprint: 1_500 })]
    });
    const lines = shownOf(from, BUILDING);
    expect(lines).toContain('  the roll: 11,000 - too much or too little housing for its homes');
    expect(lines.some((l) => /^ {2}the shape: 56,9\d\d - used$/.test(l))).toBe(true);
  });
});
