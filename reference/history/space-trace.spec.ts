import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim, DerivedItem } from '../lib/claim';
import { claim, kase } from '../group/fixture';
import { areaWordsWanted, readAreaWords } from './area-words';
import type { ThingClaims } from './gather';
import { loadAllThings } from './load';
import { readLotHows } from './lot-hows';
import { readHistoryRules } from './rules';
import { heldBefore, readSpace, spaceWanted } from './space';
import { holds, spaceRepo, useRow } from './space-fixture';
import { emptySpaceCounts, type SpaceOverlay } from './space-items';
import { ofFloorArea, squareFeetIn, traceProjectSpace, traceSpace } from './space-trace';
import { GARAGE_ONLY } from './space-values';
import type { ThingSummary } from './summary';
import { runThings } from './things';
import { WHY } from './trace';

const root = mkdtempSync(join(tmpdir(), 'history-space-trace-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const P = '201801010001';
const KEY = `permit:${P}`;
const CASE = '2016-000001PRJ';
const CASE_KEY = `case:${CASE}`;
const planning = 'planning-cases' as const;
const claims: Claim[] = [
  ...useRow(P, {
    filed: '2018-01-01',
    issued: '2018-06-01',
    description: 'ADD 850 SF OFFICE AND 300 SF GARAGE; BUILDING IS 9,000 SF; LOT 2,500 SF'
  }),
  claim('datasf-planning-projects', kase(CASE), 'filed', {
    day: '2016-01-01',
    field: 'open_date',
    measure: planning
  }),
  claim('datasf-planning-floor-area', kase(CASE), 'status', {
    field: 'floor_area',
    measure: planning,
    figures: {
      'floorAreaBefore:office': 0,
      'floorAreaAfter:office': 49999,
      'floorAreaAfter:parking': 80
    }
  }),
  claim('hand-office-allocations', kase(CASE), 'entitled', {
    day: '2017-02-02',
    field: 'entry',
    measure: planning,
    values: { entry: 'approved', period: '2016-2017' },
    figures: { officeAllocated: 49999 }
  })
];
const dataDir = spaceRepo(root, claims, {
  space: { [KEY]: { adds_floor_area: 0.95, before: holds('office'), after: holds('office') } },
  words: {
    [KEY]: {
      '850 SF': { side: 'added', use: 'office' },
      '300 SF': { side: 'added', use: 'parking' },
      '9,000 SF': { side: 'whole_after', use: 'office' },
      '2,500 SF': { side: 'whole_after', use: 'office', counts: 0.55 }
    }
  }
});
const made = runThings(root, dataDir);
const all = loadAllThings(dataDir).things;
const rules = readHistoryRules(root);
const lots = readLotHows(dataDir);
const keyOf = (i: DerivedItem): string => `${i.about.type}:${i.about.id}`;
const spaceAnswers = new Map([...readSpace(dataDir).values()].map((i) => [keyOf(i), i]));
const { index } = loadAllThings(dataDir);
const asked = {
  space: new Map(
    spaceWanted({ index, things: all }, heldBefore(all), rules.space).map((w) => [w.thing, w.asks])
  ),
  words: new Map(areaWordsWanted(index, all, rules.areaWords).map((w) => [w.thing, w.numbers]))
};
/** What the things were: the case without what is laid over it, and the permit not at all. */
const before = new Map<string, ThingSummary>(
  [...made.summaries]
    .filter(([key]) => key !== KEY)
    .map(([key, s]) => [
      key,
      {
        thing: s.thing,
        events: s.events.filter((i) => !i.values.event.startsWith('office-')),
        figures: s.figures.filter((i) => !ofFloorArea(i))
      }
    ])
);
const wordAnswers = new Map([...readAreaWords(dataDir).values()].map((l) => [keyOf(l[0]), l]));

/** The trace of the made history with one change made to each item that `change` names. */
function traced(
  change: (i: DerivedItem) => DerivedItem | null = (i) => i,
  answers = { space: spaceAnswers, words: wordAnswers },
  claims = all
) {
  const changed = (list: DerivedItem[]): DerivedItem[] =>
    list.flatMap((i) => {
      const c = change(structuredClone(i));
      return c ? [c] : [];
    });
  const things = new Map<string, ThingSummary>();
  for (const [key, s] of made.summaries)
    things.set(key, {
      thing: changed([s.thing])[0],
      events: changed(s.events),
      figures: changed(s.figures)
    });
  const laid = [...things.values()];
  const items: SpaceOverlay = {
    things: laid.map((s) => s.thing).filter((i) => keyOf(i) === KEY),
    events: laid.flatMap((s) => s.events).filter((i) => i.values.event.startsWith('office-')),
    figures: laid.flatMap((s) => s.figures).filter(ofFloorArea),
    unsure: [],
    counts: emptySpaceCounts()
  };
  return traceSpace({ items, claims, asked, answers, rules, lots, before, things }).map(
    (u) => u.why
  );
}
const figureNamed = (name: string) => made.figures.find((i) => i.values.figure === name)!;

describe('traceSpace', () => {
  it('finds nothing in the made repository, which has a value and a figure of each kind', () => {
    expect(made.trace.unexplained).toEqual([]);
    expect(made.figures.filter(ofFloorArea)).toHaveLength(7);
    expect(made.summaries.get(KEY)?.thing.values.usesAfter).toBe('office');
    expect(traced()).toEqual([]);
  });

  it('names a value with no answer behind it', () => {
    const none = { space: new Map<string, DerivedItem>(), words: wordAnswers };
    const why = traced(undefined, none);
    expect(new Set(why)).toEqual(new Set([WHY.spaceNotAdmitted, WHY.spaceNoAnswer]));
  });

  it('names a judgment, its chance and its maker that are not the answer at the bar', () => {
    for (const [name, value] of [
      ['removesFloorArea', 'yes'],
      ['addsFloorAreaChance', '0.5'],
      ['addsFloorAreaBy', 'hand-read']
    ])
      expect(
        traced((i) => {
          if (i.id === `thing#${KEY}`) i.values[name] = value;
          return i;
        })
      ).toEqual([WHY.spaceJudgmentDiffers]);
  });

  it('reads the rule on a garage made into homes by itself', () => {
    const over = (uses: Record<string, number>, values: Record<string, string>, chance = 0.9) => {
      const answer = structuredClone(spaceAnswers.get(KEY)!);
      Object.assign(answer.figures, { homes_from_garage: 0.95, changes_use: chance }, uses);
      return traced(
        (i) => {
          if (i.id !== `thing#${KEY}`) return i;
          const garage = { homesFromGarage: 'yes', homesFromGarageChance: '0.95' };
          Object.assign(i.values, garage, { changesUseChance: String(chance) }, values);
          return i;
        },
        { space: new Map([[KEY, answer]]), words: wordAnswers }
      );
    };
    const byRule = { changesUse: 'no', changesUseBy: 'rule', changesUseWhy: GARAGE_ONLY };
    const byBar = { changesUse: 'yes', changesUseBy: 'bar' };
    // Its office is there before and after.
    expect(over({}, byRule)).toEqual([]);
    expect(over({}, byBar)).toEqual([WHY.spaceJudgmentDiffers]);
    expect(over({}, { ...byRule, changesUseWhy: 'A garage.' })).toEqual([WHY.spaceJudgmentDiffers]);
    expect(over({}, { changesUse: 'no', changesUseBy: 'rule' })).toEqual([
      WHY.spaceJudgmentDiffers
    ]);
    // Storage goes, answered as industrial.
    const storage = { before_industrial: 0.9 };
    expect(over(storage, { ...byRule, usesBefore: 'office,industrial' })).toEqual([]);
    expect(over(storage, { ...byBar, usesBefore: 'office,industrial' })).toEqual([
      WHY.spaceJudgmentDiffers
    ]);
    // A shop goes.
    const gone = { before_retail: 0.9 };
    expect(over(gone, { ...byBar, usesBefore: 'office,retail' })).toEqual([]);
    expect(over(gone, { ...byRule, usesBefore: 'office,retail' })).toEqual([
      WHY.spaceJudgmentDiffers
    ]);
    // Unsure by the bar it is the same: no change, but where a shop goes.
    const left = { changesUse: 'unsure', changesUseBy: 'bar' };
    expect(over({}, byRule, 0.4)).toEqual([]);
    expect(over({}, left, 0.4)).toEqual([WHY.spaceJudgmentDiffers]);
    expect(over(gone, { ...left, usesBefore: 'office,retail' }, 0.4)).toEqual([]);
    expect(over(gone, { ...byRule, usesBefore: 'office,retail' }, 0.4)).toEqual([
      WHY.spaceJudgmentDiffers
    ]);
    // Under the garage bar the rule says nothing.
    const under = { homes_from_garage: 0.05 };
    const none = { homesFromGarage: 'no', homesFromGarageChance: '0.05' };
    expect(over(under, { ...byBar, ...none })).toEqual([]);
    expect(over(under, { ...byRule, ...none })).toEqual([WHY.spaceJudgmentDiffers]);
  });

  it('names stories the form does not add, and stories left out', () => {
    const rows = (stories: number, existingStories = 4): Map<string, ThingClaims> => {
      const t = structuredClone(all.get(KEY)!);
      for (const c of t.claims) {
        if (c.field === 'status_date') c.figures = { stories };
        if (c.field === 'proposed_use') c.figures = { existingStories };
      }
      return new Map([...all, [KEY, t]]);
    };
    const withStories = (stories: string | undefined, claims: Map<string, ThingClaims>) =>
      traced(
        (i) => {
          if (i.id === `thing#${KEY}` && stories) i.values.storiesAdded = stories;
          return i;
        },
        undefined,
        claims
      );
    expect(withStories('2', rows(6))).toEqual([]);
    expect(withStories(undefined, rows(4))).toEqual([]);
    expect(withStories('3', rows(6))).toEqual([WHY.spaceStoriesDiffer]);
    expect(withStories(undefined, rows(6))).toEqual([WHY.spaceStoriesDiffer]);
    expect(withStories('2', all)).toEqual([WHY.spaceStoriesDiffer]);
    expect(withStories(undefined, rows(6, 0))).toEqual([]);
    expect(withStories('6', rows(6, 0))).toEqual([WHY.spaceStoriesDiffer]);
    // Of a permit judged to change its use and add no floor area.
    const answer = structuredClone(spaceAnswers.get(KEY)!);
    Object.assign(answer.figures, { adds_floor_area: 0.05, changes_use: 0.95 });
    const answers = { space: new Map([[KEY, answer]]), words: wordAnswers };
    const converted = (stories?: string) =>
      traced(
        (i) => {
          if (i.id !== `thing#${KEY}`) return i;
          const judged = { addsFloorArea: 'no', addsFloorAreaChance: '0.05', changesUse: 'yes' };
          Object.assign(i.values, judged, { changesUseChance: '0.95' });
          if (stories) i.values.storiesAdded = stories;
          return i;
        },
        answers,
        rows(6)
      );
    expect(converted()).toEqual([]);
    expect(converted('2')).toEqual([WHY.spaceStoriesDiffer]);
  });

  it('names a figure that is not in the words it names', () => {
    const id = figureNamed('floorAreaAdded:office').id;
    const why = traced((i) => {
      if (i.id !== id) return i;
      const entries = JSON.parse(i.values.claimed);
      entries[0].value = 860;
      i.values.claimed = JSON.stringify(entries);
      i.figures.value = 860;
      return i;
    });
    expect(why).toContain(WHY.spaceNotInWords);
  });

  it('names a use the bar refuses, and a use that is left out', () => {
    const withUses = (uses: string): string[] =>
      traced((i) => {
        if (i.id === `thing#${KEY}`) i.values.usesAfter = uses;
        return i;
      });
    expect(withUses('office,hotel')).toEqual([WHY.spaceUseRefused]);
    expect(withUses('')).toEqual([WHY.spaceUseAbsent]);
  });

  it('names a parking figure under a use, from words and from a row', () => {
    const moved = (from: string, to: string): string[] => {
      const id = figureNamed(from).id;
      return traced((i) => {
        if (i.id === id) i.values.figure = to;
        return i;
      });
    };
    expect(moved('floorAreaAdded:parking', 'floorAreaAdded:office')).toContain(
      WHY.spaceParkingUnderUse
    );
    expect(moved('floorAreaAfter:parking', 'floorAreaAfter:hotel')).toContain(
      WHY.spaceParkingUnderUse
    );
  });

  it('names a size that is left out, and one given twice', () => {
    const { id } = figureNamed('floorAreaAdded:office');
    expect(traced((i) => (i.id === id ? null : i))).toEqual([WHY.spaceTimesDiffer]);
    const again = traceSpaceWithCopy(id);
    expect(again).toEqual([WHY.spaceTimesDiffer]);
  });

  it('names a day that is not its event, and a support its claims do not give', () => {
    const { id } = figureNamed('floorAreaAdded:office');
    const with_ = (change: (i: DerivedItem) => void): string[] =>
      traced((i) => {
        if (i.id === id) change(i);
        return i;
      });
    expect(with_((i) => (i.when = { day: '2018-01-01' }))).toEqual([WHY.spaceDayDiffers]);
    expect(with_((i) => (i.values.support = 'corroborated'))).toEqual([WHY.spaceFigureDiffers]);
  });

  it('names an office entry with another year or left out', () => {
    const { id } = figureNamed('officeAllocated');
    expect(
      traced((i) => {
        if (i.id === id) i.values.period = '2015-2016';
        return i;
      })
    ).toEqual([WHY.spaceNotStated]);
    expect(traced((i) => (i.id === id ? null : i))).toEqual([WHY.spaceTimesDiffer]);
  });

  it('names a space alteration that nothing admits', () => {
    const answer = structuredClone(spaceAnswers.get(KEY)!);
    answer.figures.adds_floor_area = 0.3;
    const why = traced(
      (i) => {
        if (i.id === `thing#${KEY}`)
          Object.assign(i.values, { addsFloorArea: 'unsure', addsFloorAreaChance: '0.3' });
        return i;
      },
      { space: new Map([[KEY, answer]]), words: wordAnswers }
    );
    // A new permit it is unsure of belongs among the unsure, which are none here.
    expect(why).toEqual([WHY.spaceNotAdmitted, WHY.spaceUnsureDiffers]);
  });

  function traceSpaceWithCopy(id: string): string[] {
    const figures = made.figures.filter(ofFloorArea);
    const copy = { ...figures.find((i) => i.id === id)!, id: `${id}#2` };
    return traceSpace({
      items: {
        things: [made.summaries.get(KEY)!.thing],
        events: [],
        figures: [...figures, copy],
        unsure: [],
        counts: emptySpaceCounts()
      },
      claims: all,
      asked,
      answers: { space: spaceAnswers, words: wordAnswers },
      rules,
      lots,
      before,
      things: made.summaries
    }).map((u) => u.why);
  }
});

describe('squareFeetIn', () => {
  it('reads the size a quoted text says from the text alone', () => {
    const read = (text: string): number | null => squareFeetIn(text);
    expect(read('850 SF')).toBe(850);
    expect(read('9,000 gross square feet')).toBe(9000);
    expect(read('1,234,567.5sf')).toBe(1234567.5);
    expect(read('1.2K SF')).toBe(1200);
    expect(read('12.25 thousand sq. ft')).toBe(12250);
    expect(read('2.5 million square feet')).toBe(2500000);
    expect(read('25Ksf')).toBe(25000);
    expect(read('1M SF')).toBe(1000000);
    expect(read('0.5 mil gsf')).toBe(500000);
    // A point before three digits groups the thousands, but not beside a scale.
    expect(read('17.300 sq ft')).toBe(17300);
    expect(read('17.300K sf')).toBe(17300);
    expect(read('5000 net rentable sf')).toBe(5000);
    expect(read('sf of 1,550')).toBeNull();
  });
});

describe('traceProjectSpace', () => {
  const members = [made.summaries.get(CASE_KEY)!, made.summaries.get(KEY)!];
  const project = (values: Record<string, string>): DerivedItem =>
    ({
      ...members[0].thing,
      id: `history#${CASE_KEY}`,
      values: {
        state: 'open',
        floorAreaCase: CASE,
        coversBuildings: '0',
        officeAllocated: JSON.stringify([
          {
            case: CASE,
            event: 'office-approved',
            day: '2017-02-02',
            period: '2016-2017',
            squareFeet: 49999
          }
        ]),
        ...values
      }
    }) as DerivedItem;
  const why = (values: Record<string, string>): string[] =>
    traceProjectSpace(project(values), CASE_KEY, members).map((u) => u.why);

  it("passes a project whose floor area is its case's", () => {
    expect(why({})).toEqual([]);
  });

  it('names a case, a count or an entry its members do not give', () => {
    expect(why({ floorAreaCase: '2015-000009PRJ' })).toEqual([WHY.projectAreaDiffers]);
    expect(why({ coversBuildings: '2' })).toEqual([WHY.projectAreaDiffers]);
    expect(why({ officeAllocated: '[]' })).toEqual([WHY.projectAreaDiffers]);
  });

  it('names a day taken from a space alteration or an office event', () => {
    expect(why({ firstHeardOf: 'permit-filed 2018-01-01', firstHeardOfBy: KEY })).toEqual([
      WHY.heardNotCounted
    ]);
    expect(why({ lastHeardOf: 'office-approved 2017-02-02', lastHeardOfBy: CASE_KEY })).toEqual([
      WHY.heardNotCounted
    ]);
  });
});
