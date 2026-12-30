import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim, DerivedItem } from '../lib/claim';
import { parseAreaFigure } from '../lib/uses';
import { claim, kase, linkClaim, lot, permit } from '../group/fixture';
import { judgmentOf, newPermit, type Said } from '../group/grouping-fixture';
import { writeJudgments } from '../group/judgments';
import { load } from '../group/run';
import { groupHere } from './history-repo';
import { makeProjects } from './projects-step';
import { HAND_READ_SPACE_PATH } from './space';
import { holds, spaceRepo, useRow, USE_SOURCE, type MadeNumber } from './space-fixture';
import { GARAGE_ONLY } from './space-values';
import { runThings, type ThingsOutput } from './things';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'history-space-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const NEW = 'datasf-permits-newcon';
const UNITS = 'datasf-permits-unit-change';
const PLANNING = 'datasf-planning-projects';
const AREAS = 'datasf-planning-floor-area';
const OFFICES = 'hand-office-allocations';
const LOST = 'hand-offices-lost';
const P = '201801010001';
const KEY = `permit:${P}`;
const CASE = '2016-000001PRJ';

type Made = Parameters<typeof spaceRepo>[2];
/** With what is judged of the pairs the grouping proposes, by the two keys, the smaller first. */
type Joined = Made & { judged?: Record<string, Said> };

/** Writes the judgments of the pairs named, each filed under what its question shows. */
function judgePairs(root: string, dataDir: string, judged: Record<string, Said>): void {
  const { input } = load(root, dataDir);
  const items = Object.entries(judged).map(([name, said]) => {
    const pair = input.pairs.find((p) => `${p.a} ${p.b}` === name);
    if (!pair) throw new Error(`not a candidate: ${name}`);
    return judgmentOf(pair.a, pair.b, said, input.hashOf(pair));
  });
  writeJudgments(dataDir, items);
}
function history(claims: Claim[], o: Made = {}): ThingsOutput {
  const root = temp();
  const out = runThings(root, spaceRepo(root, claims, o));
  expect(out.trace.unexplained).toEqual([]);
  return out;
}
function withProjects(claims: Claim[], o: Joined = {}) {
  const root = temp();
  const dataDir = spaceRepo(root, claims, o);
  if (o.judged) judgePairs(root, dataDir, o.judged);
  groupHere(root, dataDir);
  const things = runThings(root, dataDir);
  expect(things.trace.unexplained).toEqual([]);
  const projects = makeProjects(dataDir, things.summaries);
  expect(projects.unexplained).toEqual([]);
  return { things, projects };
}

const thingOf = (o: ThingsOutput, key = KEY): DerivedItem | undefined =>
  o.things.find((i) => i.id === `thing#${key}`);
const keyOfItem = (i: DerivedItem): string => `${i.about.type}:${i.about.id}`;
const eventsOf = (o: ThingsOutput, key = KEY): string[] =>
  o.events
    .filter((i) => keyOfItem(i) === key)
    .map((i) => `${i.values.event} ${i.when && 'day' in i.when ? i.when.day : '-'}`);
/** A thing's figures of floor area and office space: name, value, day and support. */
const areasOf = (o: Pick<ThingsOutput, 'figures'>, key = KEY): string[] =>
  o.figures
    .filter((i) => keyOfItem(i) === key)
    .filter((i) => parseAreaFigure(i.values.figure) || i.values.figure === 'officeAllocated')
    .map(
      (i) =>
        `${i.values.figure} ${i.figures.value} ${i.values.event} ` +
        `${i.when && 'day' in i.when ? i.when.day : '-'} ${i.values.support}`
    )
    .sort();

const DAYS = { filed: '2018-01-01', issued: '2018-06-01', completed: '2019-03-01' };
const planningCase = (id: string, o: { approved?: string; description?: string } = {}): Claim[] => [
  claim(PLANNING, kase(id), 'filed', {
    day: '2016-01-01',
    field: 'open_date',
    measure: 'planning-cases',
    values: o.description ? { description: o.description } : {}
  }),
  ...(o.approved
    ? [
        claim(PLANNING, kase(id), 'decided', {
          day: o.approved,
          field: 'project_decision_date',
          measure: 'planning-cases',
          values: { decision: 'Approved' }
        })
      ]
    : [])
];
const areas = (id: string, figures: Record<string, number>): Claim =>
  claim(AREAS, kase(id), 'status', { field: 'floor_area', measure: 'planning-cases', figures });
const allocation = (
  id: string,
  entry: 'approved' | 'revoked' | 'moved-to-large',
  squareFeet: number,
  period: string,
  day?: string
): Claim =>
  claim(OFFICES, kase(id), entry === 'approved' ? 'entitled' : 'decided', {
    field: 'entry',
    measure: 'planning-cases',
    values: { entry, period },
    figures: { officeAllocated: squareFeet },
    ...(day ? { day } : {})
  });
/** An alteration of 2 homes to 4, as the history before floor area and use holds it. */
const alteration = (id: string, description?: string): Claim[] => [
  claim(UNITS, permit(id), 'issued', {
    day: '2018-02-01',
    field: 'issued_date',
    values: { permitType: '3' }
  }),
  claim(UNITS, permit(id), 'status', {
    day: '2018-02-01',
    field: 'status_date',
    figures: { existingHomes: 2, proposedHomes: 4 },
    values: { permitType: '3', status: 'issued', ...(description ? { description } : {}) }
  }),
  claim(USE_SOURCE, permit(id), 'status', {
    field: 'proposed_use',
    values: { existingUse: 'apartments', proposedUse: 'apartments' }
  })
];

describe('a permit admitted', () => {
  it('makes an admitted permit an alteration of space, with its days', () => {
    const o = history(useRow(P, { ...DAYS, lot: '0001001' }), {
      space: { [KEY]: { adds_floor_area: 0.95, before: holds('office'), after: holds('office') } }
    });
    expect(thingOf(o)?.values).toMatchObject({
      kind: 'space-alteration',
      state: 'delivered',
      lots: '0001001',
      usesBefore: 'office',
      usesAfter: 'office',
      addsFloorArea: 'yes',
      addsFloorAreaChance: '0.95',
      addsFloorAreaBy: 'bar',
      removesFloorArea: 'no',
      changesUse: 'no',
      homesFromGarage: 'no'
    });
    expect(eventsOf(o)).toEqual([
      'permit-filed 2018-01-01',
      'permit-issued 2018-06-01',
      'authorised 2018-06-01',
      'permit-completed 2019-03-01'
    ]);
    expect(o.counts.things['space-alteration']).toBe(1);
    expect(o.counts.space.admitted).toEqual({ heldBefore: 0, new: 1 });
  });

  it('keeps why a garage made into homes is no change of use', () => {
    const o = history(useRow(P, { ...DAYS, lot: '0001001' }), {
      space: {
        [KEY]: { homes_from_garage: 0.95, changes_use: 0.9, after: holds('housing') }
      }
    });
    expect(thingOf(o)?.values).toMatchObject({
      kind: 'space-alteration',
      homesFromGarage: 'yes',
      changesUse: 'no',
      changesUseChance: '0.9',
      changesUseBy: 'rule',
      changesUseWhy: GARAGE_ONLY
    });
    expect(o.counts.space.byChange.changes_use).toEqual({ yes: 0, no: 1, unsure: 0 });
  });

  it('takes over a permit the history held as unresolved, by all its claims', () => {
    const claims = [
      claim('datasf-permits-named', permit(P), 'issued', {
        day: '2018-05-30',
        field: 'issued_date',
        values: { permitType: '3' }
      }),
      claim(USE_SOURCE, permit(P), 'status', {
        field: 'proposed_use',
        values: { existingUse: 'office', proposedUse: 'hotel' }
      })
    ];
    const before = history(claims);
    expect(thingOf(before)?.values.kind).toBe('unresolved');
    const o = history(claims, { space: { [KEY]: { changes_use: 0.9 } } });
    expect(thingOf(o)?.values.kind).toBe('space-alteration');
    expect(eventsOf(o)).toEqual(['permit-issued 2018-05-30', 'authorised 2018-05-30']);
    expect(o.counts.things.unresolved).toBe(0);
    expect(o.counts.space.admitted).toEqual({ heldBefore: 1, new: 0 });
    expect(o.things).toHaveLength(1);
  });

  it('leaves a held permit it does not admit unresolved, with what was judged', () => {
    const claims = [
      claim('datasf-permits-named', permit(P), 'issued', {
        day: '2018-05-30',
        field: 'issued_date',
        values: { permitType: '3' }
      }),
      claim(USE_SOURCE, permit(P), 'status', { field: 'proposed_use', values: {} })
    ];
    const o = history(claims, { space: { [KEY]: { changes_use: 0.3 } } });
    expect(thingOf(o)?.values).toMatchObject({ kind: 'unresolved', changesUse: 'unsure' });
    expect(eventsOf(o)).toEqual([]);
    expect(o.counts.space.unsure).toBe(0);
  });

  it('keeps an alteration of homes an alteration, and says what it adds', () => {
    const o = history(alteration(P, 'ADD A REAR ADDITION OF 850 SF'), {
      space: {
        [KEY]: { adds_floor_area: 0.95, before: holds('housing'), after: holds('housing') }
      },
      words: { [KEY]: { '850 SF': { side: 'added', use: 'housing' } } }
    });
    expect(thingOf(o)?.values).toMatchObject({
      kind: 'alteration',
      addsFloorArea: 'yes',
      usesBefore: 'housing',
      usesAfter: 'housing'
    });
    expect(areasOf(o)).toEqual(['floorAreaAdded:housing 850 permit-issued 2018-02-01 single']);
    const figure = o.figures.find((i) => i.values.figure === 'floorAreaAdded:housing')!;
    expect(figure.from).toContain(`area-words#${KEY}#1`);
    expect(figure.from).toContain(figure.values.picked);
    expect(figure.rule.id).toBe('history/floor-area/alteration/permit-issued/added');
  });

  it('gives an ended addition its state, ended', () => {
    const claims = useRow(P, {
      filed: '2018-01-01',
      status: 'withdrawn',
      statusDay: '2018-04-01'
    });
    const o = history(claims, { space: { [KEY]: { adds_floor_area: 0.95 } } });
    expect(thingOf(o)?.values).toMatchObject({ kind: 'space-alteration', state: 'ended' });
    expect(eventsOf(o)).toEqual(['permit-filed 2018-01-01', 'ended 2018-04-01']);
  });

  it('gives no item to a new permit it is unsure of, and counts it', () => {
    const o = history(useRow(P, DAYS), { space: { [KEY]: { adds_floor_area: 0.3 } } });
    expect(o.things).toEqual([]);
    expect(o.events).toEqual([]);
    expect(o.counts.space).toMatchObject({ asked: 1, answered: 1, unanswered: 0, unsure: 1 });
    expect(o.counts.space.byChange.adds_floor_area).toEqual({ yes: 0, no: 0, unsure: 1 });
  });

  it('counts a permit with no committed answer, which has no item and is not called unsure', () => {
    const o = history(useRow(P, { ...DAYS, description: 'ADD 900 SF' }));
    expect(o.things).toEqual([]);
    expect(o.counts.space).toMatchObject({ asked: 1, answered: 0, unanswered: 1, unsure: 0 });
    expect(o.counts.areaWords).toEqual({ things: 1, numbers: 1, unanswered: 1 });
  });

  it('gives a permit with a null bar nothing', () => {
    const made = { [KEY]: { adds_floor_area: 0.99, after: holds('office') } };
    const o = history([...useRow(P, DAYS), ...alteration('201802020002')], {
      space: { ...made, 'permit:201802020002': made[KEY] },
      bars: null
    });
    expect(o.things.map((i) => i.id)).toEqual(['thing#permit:201802020002']);
    expect(Object.keys(o.things[0].values).sort()).toEqual([
      'firstHeardOf',
      'kind',
      'lastHeardOf',
      'lots',
      'state'
    ]);
    expect(o.counts.space).toMatchObject({ asked: 2, answered: 2, unsure: 0 });
  });

  it("takes a reader's yes over the answer, and says who decided", () => {
    const root = temp();
    const dataDir = spaceRepo(root, useRow(P, DAYS), {
      space: { [KEY]: { adds_floor_area: 0.1 } }
    });
    mkdirSync(join(root, 'reference/known'), { recursive: true });
    const read = {
      thing: KEY,
      why: 'the plans show a story added',
      adds_floor_area: 'yes',
      removes_floor_area: 'no',
      changes_use: 'no',
      homes_from_garage: 'no',
      usesBefore: ['office'],
      usesAfter: ['office'],
      squareFeet: null,
      drawn: []
    };
    writeFileSync(join(root, HAND_READ_SPACE_PATH), JSON.stringify({ permits: [read] }));
    const o = runThings(root, dataDir);
    expect(o.trace.unexplained).toEqual([]);
    expect(thingOf(o)?.values).toMatchObject({
      kind: 'space-alteration',
      addsFloorArea: 'yes',
      addsFloorAreaBy: 'hand-read',
      addsFloorAreaChance: '0.1',
      usesAfter: 'office'
    });
  });
});

describe('floor area', () => {
  it("gives a case Planning's areas with 0 kept and blank absent", () => {
    const o = history([
      ...planningCase(CASE, { approved: '2017-05-01' }),
      areas(CASE, {
        'floorAreaBefore:office': 0,
        'floorAreaAfter:office': 49999,
        'floorAreaAfter:parking': 8000
      })
    ]);
    const key = `case:${CASE}`;
    expect(areasOf(o, key)).toEqual([
      'floorAreaAfter:office 49999 entitlement-approved 2017-05-01 single',
      'floorAreaAfter:parking 8000 entitlement-approved 2017-05-01 single',
      'floorAreaBefore:office 0 entitlement-approved 2017-05-01 single'
    ]);
    expect(o.counts.space.figures).toEqual({
      'planning-case after': 2,
      'planning-case before': 1
    });
  });

  it('dates a case never approved by its filing', () => {
    const o = history([...planningCase(CASE), areas(CASE, { 'floorAreaAfter:hotel': 90000 })]);
    expect(areasOf(o, `case:${CASE}`)).toEqual([
      'floorAreaAfter:hotel 90000 application-filed 2016-01-01 single'
    ]);
  });

  it('reads a row of nothing but 0 as no floor area, and leaves out one below zero', () => {
    const o = history([
      ...planningCase(CASE),
      areas(CASE, { 'floorAreaBefore:office': 0, 'floorAreaAfter:office': 0 }),
      ...planningCase('2016-000002PRJ'),
      areas('2016-000002PRJ', { 'floorAreaBefore:retail': -400, 'floorAreaAfter:retail': 900 })
    ]);
    expect(areasOf(o, `case:${CASE}`)).toEqual([]);
    expect(areasOf(o, 'case:2016-000002PRJ')).toEqual([
      'floorAreaAfter:retail 900 application-filed 2016-01-01 single'
    ]);
    expect(o.counts.space.leftOut).toEqual({ allZero: 1, negative: 1 });
  });

  it('shows two sources that differ as differing', () => {
    const o = history(
      [
        ...planningCase(CASE, { description: 'NEW 52,000 SF OFFICE BUILDING' }),
        areas(CASE, { 'floorAreaAfter:office': 49999 })
      ],
      { words: { [`case:${CASE}`]: { '52,000 SF': { side: 'whole_after', use: 'office' } } } }
    );
    expect(areasOf(o, `case:${CASE}`)).toEqual([
      'floorAreaAfter:office 49999 application-filed 2016-01-01 conflicting'
    ]);
    const figure = o.figures.find((i) => i.values.figure === 'floorAreaAfter:office')!;
    expect(JSON.parse(figure.values.claimed).map((c: { value: number }) => c.value)).toEqual([
      49999, 52000
    ]);
  });

  it('counts a size of work as often as one description states it, and a whole size once', () => {
    const o = history(
      [
        ...useRow(P, {
          ...DAYS,
          description: 'ADD 400 SF AT 2ND FLOOR AND ADD 400 SF AT 3RD FLOOR; BUILDING 9,000 SF'
        }),
        claim(USE_SOURCE, permit(P), 'status', {
          field: 'other',
          values: { description: 'ADDING 400 SQ FT. TOTAL AREA 9000 SQ FT' }
        })
      ],
      {
        space: { [KEY]: { adds_floor_area: 0.95 } },
        words: {
          [KEY]: {
            '400 SF': { side: 'added', use: 'office' },
            '400 SQ FT': { side: 'added', use: 'office' },
            '9,000 SF': { side: 'whole_after', use: 'office' },
            '9000 SQ FT': { side: 'whole_after', use: 'office' }
          }
        }
      }
    );
    expect(areasOf(o)).toEqual([
      'floorAreaAdded:office 400 permit-issued 2018-06-01 single',
      'floorAreaAdded:office 400 permit-issued 2018-06-01 single',
      'floorAreaAfter:office 9000 permit-issued 2018-06-01 single'
    ]);
    const ids = o.figures.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('writes a parking size and a size of no known use under their own names', () => {
    const o = history(useRow(P, { ...DAYS, description: 'ADD 300 SF GARAGE AND 700 SF ROOM' }), {
      space: { [KEY]: { adds_floor_area: 0.95 } },
      words: {
        [KEY]: {
          '300 SF': { side: 'added', use: 'parking' },
          '700 SF': { side: 'added', use: 'office', useChance: 0.3 }
        }
      }
    });
    expect(areasOf(o)).toEqual([
      'floorAreaAdded:parking 300 permit-issued 2018-06-01 single',
      'floorAreaAdded:unknown 700 permit-issued 2018-06-01 single'
    ]);
  });

  it('takes the offices lost from their list, at the completed day', () => {
    const lost = (id: string, figure: string): Claim =>
      claim(LOST, permit(id), 'completed', {
        day: '2019-03-01',
        field: 'date',
        measure: 'planning-cases',
        figures: { [figure]: 6000 }
      });
    const razed = '201803030003';
    const o = history(
      [
        ...useRow(P, DAYS),
        lost(P, 'floorAreaConvertedFrom:office'),
        claim('datasf-permits-demolition', permit(razed), 'completed', {
          day: '2019-02-20',
          field: 'completed_date',
          values: { permitType: '6' }
        }),
        lost(razed, 'floorAreaRemoved:office')
      ],
      { space: { [KEY]: { changes_use: 0.95 } } }
    );
    expect(areasOf(o)).toEqual([
      'floorAreaConvertedFrom:office 6000 permit-completed 2019-03-01 single'
    ]);
    expect(areasOf(o, `permit:${razed}`)).toEqual([
      'floorAreaRemoved:office 6000 permit-completed 2019-02-20 single'
    ]);
  });

  describe('a list of offices lost', () => {
    const lost = (id: string, figure: string, day?: string): Claim =>
      claim(LOST, permit(id), 'completed', {
        ...(day ? { day } : {}),
        field: 'date',
        measure: 'planning-cases',
        figures: { [figure]: 6000 }
      });

    it('joins its size to the stated size it equals, else to a lone one', () => {
      const razed = '201803030003';
      const razedKey = `permit:${razed}`;
      const of = (description: string, sizes: string[]): string[] =>
        areasOf(
          history(
            [
              claim('datasf-permits-demolition', permit(razed), 'completed', {
                day: '2019-02-20',
                field: 'completed_date',
                values: { permitType: '6', description }
              }),
              claim(USE_SOURCE, permit(razed), 'status', { field: 'proposed_use' }),
              lost(razed, 'floorAreaRemoved:office', '2019-03-01')
            ],
            {
              words: {
                [razedKey]: Object.fromEntries(
                  sizes.map((text) => [text, { side: 'removed' as const, use: 'office' as const }])
                )
              }
            }
          ),
          razedKey
        );
      const at = 'permit-completed 2019-02-20';
      expect(of('DEMOLISH 500 SF SHED AND 6,000 SF OFFICE', ['500 SF', '6,000 SF'])).toEqual([
        `floorAreaRemoved:office 500 ${at} single`,
        `floorAreaRemoved:office 6000 ${at} corroborated`
      ]);
      expect(of('DEMOLISH 5,500 SF OFFICE', ['5,500 SF'])).toEqual([
        `floorAreaRemoved:office 6000 ${at} conflicting`
      ]);
      expect(of('DEMOLISH 500 SF AND 700 SF', ['500 SF', '700 SF'])).toEqual([
        `floorAreaRemoved:office 500 ${at} single`,
        `floorAreaRemoved:office 6000 ${at} single`,
        `floorAreaRemoved:office 700 ${at} single`
      ]);
    });

    it('is one figure with an equal size of an alteration, and apart from an unequal one', () => {
      const of = (claims: Claim[], text: string, space = {}): string[] =>
        areasOf(
          history([...claims, lost(P, 'floorAreaRemoved:office', '2019-03-01')], {
            space: { [KEY]: space },
            words: { [KEY]: { [text]: { side: 'removed', use: 'office' } } }
          })
        );
      const listed = 'floorAreaRemoved:office 6000 permit-completed 2019-03-01';
      const kinds: [(description: string) => Claim[], object, string][] = [
        [(description) => alteration(P, description), {}, '2018-02-01'],
        [
          (description) => useRow(P, { ...DAYS, description }),
          { removes_floor_area: 0.95 },
          DAYS.issued
        ]
      ];
      for (const [claims, space, issued] of kinds) {
        expect(of(claims('REMOVE 6,000 SF OFFICE'), '6,000 SF', space)).toEqual([
          `${listed} corroborated`
        ]);
        expect(of(claims('REMOVE 7,000 SF OFFICE'), '7,000 SF', space)).toEqual([
          `${listed} single`,
          `floorAreaRemoved:office 7000 permit-issued ${issued} single`
        ]);
      }
    });

    it('is a figure of its own beside the converted floor of the words, however equal', () => {
      const of = (words: MadeNumber): DerivedItem[] =>
        history(
          [
            ...useRow(P, { ...DAYS, description: 'CONVERT 6,000 SF OFFICE TO HOMES' }),
            lost(P, 'floorAreaConvertedFrom:office', '2019-03-01')
          ],
          { space: { [KEY]: { changes_use: 0.95 } }, words: { [KEY]: { '6,000 SF': words } } }
        ).figures;
      const texts = (words: MadeNumber): string[] => areasOf({ figures: of(words) });
      const listed = 'floorAreaConvertedFrom:office 6000 permit-completed 2019-03-01 single';
      // The same floor from its two sides: offices before the work, homes after it.
      expect(texts({ side: 'converted', use: 'housing' })).toEqual([
        'floorAreaConverted:housing 6000 permit-issued 2018-06-01 single',
        listed
      ]);
      // An answer that names the use before is still kept apart, as is floor called taken away.
      expect(texts({ side: 'converted', use: 'office' })).toEqual([
        'floorAreaConverted:office 6000 permit-issued 2018-06-01 single',
        listed
      ]);
      expect(texts({ side: 'removed', use: 'office' })).toEqual([
        listed,
        'floorAreaRemoved:office 6000 permit-issued 2018-06-01 single'
      ]);
      expect(of({ side: 'converted', use: 'housing' }).map((f) => f.rule.id)).toEqual([
        'history/floor-area/space-alteration/permit-issued/converted',
        'history/floor-area/space-alteration/permit-completed/converted-from'
      ]);
    });

    it('gives its own day where the permit was never completed, and none where it has none', () => {
      const of = (day?: string): DerivedItem[] =>
        history(
          [
            ...useRow(P, { filed: DAYS.filed, issued: DAYS.issued }),
            lost(P, 'floorAreaConvertedFrom:office', day)
          ],
          { space: { [KEY]: { changes_use: 0.95 } } }
        ).figures;
      expect(of('2019-03-01')).toMatchObject([
        { when: { day: '2019-03-01' }, values: { event: 'permit-completed' } }
      ]);
      expect(of('2019-03-01')[0].values.eventId).toBeUndefined();
      expect(of()).toMatchObject([{ when: null }]);
    });
  });

  it('counts the claims it puts in no item and on no list, by source and reason', () => {
    const [NOT_LET_IN, NOT_ANSWERED] = ['201801010002', '201801010003'];
    const o = history(
      [
        ...useRow(P, { issued: DAYS.issued }),
        ...useRow(NOT_LET_IN, { issued: DAYS.issued }),
        ...useRow(NOT_ANSWERED, { issued: DAYS.issued }),
        ...alteration('201801010004'),
        ...useRow('201801010005', { ...DAYS, description: 'ADD 850 SF OFFICE' }),
        ...planningCase(CASE),
        areas(CASE, { 'floorAreaAfter:office': 0 }),
        areas('2015-000009PRJ', { 'floorAreaAfter:office': 700 }),
        linkClaim(OFFICES, kase(CASE), permit(P), 'comment'),
        claim(LOST, permit(P), 'completed', {
          field: 'date',
          measure: 'planning-cases',
          figures: { 'floorAreaConvertedFrom:office': 6000 }
        })
      ],
      {
        space: {
          [KEY]: { adds_floor_area: 0.3 },
          [`permit:${NOT_LET_IN}`]: {},
          'permit:201801010005': { adds_floor_area: 0.95 }
        },
        words: { 'permit:201801010005': { '850 SF': { side: 'added', use: 'office' } } }
      }
    );
    expect(o.counts.space.passedBy).toEqual({
      [USE_SOURCE]: { unsure: 3, 'not-admitted': 3, 'not-judged': 3, 'form-alone': 1 },
      [LOST]: { unsure: 1 },
      [AREAS]: { 'no-size': 1, 'not-asked': 1 },
      [OFFICES]: { link: 1 }
    });
    // The rest is in an item or on a list.
    const held = new Set(
      [...o.things, ...o.events, ...o.figures].flatMap((i) => [
        ...i.from,
        ...Object.entries(i.values)
          .filter(([name]) => name.startsWith('unused.'))
          .flatMap(([, ids]) => JSON.parse(ids) as string[])
      ])
    );
    const sources = [USE_SOURCE, AREAS, OFFICES, LOST];
    expect([...held].filter((id) => sources.includes(id.split('#')[0]))).toHaveLength(5);
  });

  it('counts a stated size that no row takes', () => {
    const o = history(useRow(P, { ...DAYS, description: 'REPAIR 300 SF' }), {
      space: { [KEY]: {} },
      words: { [KEY]: { '300 SF': { side: 'added', use: 'office' } } }
    });
    expect(o.figures).toEqual([]);
    expect(o.counts.space.noRow).toEqual({ 'no item added': 1 });
  });
});

describe('the City office limit', () => {
  const key = `case:${CASE}`;
  it('dates an office approval, and keeps an undated one with its period', () => {
    const o = history([
      ...planningCase(CASE),
      allocation(CASE, 'approved', 49999, '2016-2017', '2017-02-02'),
      allocation(CASE, 'approved', 12000, '2008-2009'),
      allocation('2001-0001B', 'approved', 5000, '2001-2002', '2001-12-01')
    ]);
    expect(eventsOf(o, key)).toEqual([
      'application-filed 2016-01-01',
      'office-approved 2017-02-02'
    ]);
    expect(areasOf(o, key)).toEqual([
      'officeAllocated 12000 office-approved - single',
      'officeAllocated 49999 office-approved 2017-02-02 single'
    ]);
    const undated = o.figures.find((i) => i.figures.value === 12000)!;
    expect(undated.values.period).toBe('2008-2009');
    expect(undated.values.eventId).toBeUndefined();
    expect(o.counts.space.allocations).toEqual({ placed: 1, undated: 1, noCase: 1 });
    // The case is heard of as before: by its own events alone.
    expect(thingOf(o, key)?.values.lastHeardOf).toBe('application-filed 2016-01-01');
  });

  it('writes a revoked approval as its own event, below zero', () => {
    const o = history([
      ...planningCase(CASE),
      allocation(CASE, 'approved', 49999, '2016-2017', '2017-02-02'),
      allocation(CASE, 'revoked', -49999, '2019-2020', '2020-01-09'),
      allocation(CASE, 'moved-to-large', -1000, '2019-2020', '2020-02-09')
    ]);
    expect(eventsOf(o, key).slice(1)).toEqual([
      'office-approved 2017-02-02',
      'office-revoked 2020-01-09',
      'office-moved-to-large 2020-02-09'
    ]);
    expect(areasOf(o, key)).toContain('officeAllocated -49999 office-revoked 2020-01-09 single');
    expect(o.counts.space.leftOut.negative).toBe(0);
  });

  it('keeps two equal entries of one case and day apart, at their one event', () => {
    const entry = allocation(CASE, 'approved', 12000, '2008-2009', '2009-05-05');
    const o = history([...planningCase(CASE), entry, { ...entry, id: `${entry.id}-second` }]);
    expect(eventsOf(o, key).slice(1)).toEqual(['office-approved 2009-05-05']);
    const row = 'officeAllocated 12000 office-approved 2009-05-05 single';
    expect(areasOf(o, key)).toEqual([row, row]);
    expect(new Set(o.figures.map((i) => i.id)).size).toBe(2);
    expect(o.counts.space.allocations.placed).toBe(2);
  });

  it('does not count a case with no entry as one that lacks the office events', () => {
    const o = history(planningCase(CASE));
    const absent = Object.keys(o.counts.absent);
    expect(absent).toContain('planning-case entitlement-approved');
    expect(absent.filter((name) => name.includes('office'))).toEqual([]);
  });

  it('keeps two undated entries of one case and one period apart', () => {
    const o = history([
      ...planningCase(CASE),
      allocation(CASE, 'approved', 12000, '2008-2009'),
      allocation(CASE, 'approved', 7000, '2008-2009')
    ]);
    expect(areasOf(o, key)).toHaveLength(2);
    expect(new Set(o.figures.map((i) => i.id)).size).toBe(2);
  });
});

/**
 * What `replay/commands/homes-lines.ts` holds of a history, one line each: the kind, state and
 * heard days of every thing of the four kinds, its figures but those of floor area, and every
 * project's figures, mark, state, buildings and heard days.
 */
function homesLinesOf(things: ThingsOutput, projects: DerivedItem[]): string[] {
  const KINDS = ['planning-case', 'building', 'alteration', 'demolition'];
  const only = (i: DerivedItem, names: string[]): string =>
    names.map((name) => `${name} ${i.values[name] ?? '-'}`).join(', ');
  const held = things.things.filter((i) => KINDS.includes(i.values.kind));
  const keys = new Set(held.map(keyOfItem));
  return [
    ...held.map((i) => `${i.id} ${only(i, ['kind', 'state', 'firstHeardOf', 'lastHeardOf'])}`),
    ...things.figures
      .filter((i) => keys.has(keyOfItem(i)))
      .filter((i) => !parseAreaFigure(i.values.figure) && i.values.figure !== 'officeAllocated')
      .map((i) => `${i.id} ${i.figures.value}`),
    ...projects
      .filter((i) => i.event === 'history-project')
      .map(
        (i) =>
          `${i.id} ${JSON.stringify(i.figures)} ` +
          only(i, ['mark', 'state', 'oneBuilding', 'firstHeardOf', 'lastHeardOf'])
      )
  ].sort();
}

describe('a project', () => {
  const B = ['201801010011', '201801010012', '201801010013'];
  const cited = (id: string): Claim =>
    linkClaim(PLANNING, kase(CASE), permit(id), 'building_permits');
  const site: Claim[] = [
    ...planningCase(CASE, { approved: '2017-05-01' }),
    ...B.flatMap((id) => [...newPermit(id, '0001001', 10), cited(id)])
  ];

  it('gives a case over three buildings to the project and to no building', () => {
    const { things, projects } = withProjects([
      ...site,
      areas(CASE, { 'floorAreaAfter:office': 90000 }),
      allocation(CASE, 'approved', 90000, '2016-2017', '2017-02-02')
    ]);
    const [project, ...rest] = projects.items.filter((i) => i.event === 'history-project');
    expect(rest).toEqual([]);
    expect(project.values).toMatchObject({ floorAreaCase: CASE, coversBuildings: '3' });
    expect(JSON.parse(project.values.officeAllocated)).toEqual([
      {
        case: CASE,
        event: 'office-approved',
        day: '2017-02-02',
        period: '2016-2017',
        squareFeet: 90000
      }
    ]);
    expect(Object.keys(project.figures).filter((f) => f.startsWith('floorArea'))).toEqual([]);
    for (const id of B) expect(areasOf(things, `permit:${id}`)).toEqual([]);
  });

  it('takes the last approved case that gives a use, else the last filed', () => {
    const second = '2017-000009PRJ';
    const filed = (id: string, day: string): Claim =>
      claim(PLANNING, kase(id), 'filed', {
        day,
        field: 'open_date',
        measure: 'planning-cases'
      });
    const claims = [
      ...site,
      filed(second, '2018-03-03'),
      linkClaim(PLANNING, kase(second), kase(CASE), 'parent_id'),
      areas(CASE, { 'floorAreaAfter:office': 90000 }),
      areas(second, { 'floorAreaAfter:office': 70000 })
    ];
    const caseOf = (list: Claim[]): string | undefined =>
      withProjects(list).projects.items.find((i) => i.event === 'history-project')?.values
        .floorAreaCase;
    expect(caseOf(claims)).toBe(CASE);
    // Parking alone gives no use, and a row of zeros gives nothing.
    expect(
      caseOf([
        ...claims.filter((c) => c.row.source !== AREAS),
        areas(CASE, { 'floorAreaAfter:parking': 90000 }),
        areas(second, { 'floorAreaAfter:office': 70000 })
      ])
    ).toBe(second);
    expect(caseOf(claims.filter((c) => c.row.source !== AREAS))).toBeUndefined();
  });

  it('leaves every homes figure, state and heard day of a held project as it was', () => {
    // A withdrawn building beside a permit that was unresolved: the project was open, and stays so.
    const [held, ended] = B;
    const claims = [
      ...planningCase(CASE),
      cited(held),
      cited(P),
      ...newPermit(held, '0001001', 10),
      claim(NEW, permit(held), 'status', {
        day: '2018-08-01',
        field: 'status_date',
        values: { permitType: '1', status: 'withdrawn' }
      }),
      claim('datasf-permits-named', permit(P), 'issued', {
        day: '2021-05-30',
        field: 'issued_date',
        values: { permitType: '3' }
      }),
      claim('datasf-permits-named', permit(P), 'completed', {
        day: '2022-05-30',
        field: 'completed_date',
        values: { permitType: '3' }
      }),
      claim(USE_SOURCE, permit(P), 'status', { field: 'proposed_use', values: {} }),
      ...alteration(ended, 'ADD 850 SF'),
      linkClaim(UNITS, permit(ended), lot('0009009'), 'lot')
    ];
    const without = withProjects(claims, { bars: null });
    const extra = [
      areas(CASE, { 'floorAreaAfter:office': 90000 }),
      allocation(CASE, 'approved', 90000, '2020-2021', '2023-02-02')
    ];
    const withAnswers = withProjects([...claims, ...extra], {
      space: { [KEY]: { adds_floor_area: 0.95 }, [`permit:${ended}`]: { adds_floor_area: 0.95 } },
      words: { [`permit:${ended}`]: { '850 SF': { side: 'added', use: 'housing' } } }
    });
    expect(thingOf(withAnswers.things)?.values.kind).toBe('space-alteration');
    const before = homesLinesOf(without.things, without.projects.items);
    expect(before.length).toBeGreaterThan(6);
    expect(homesLinesOf(withAnswers.things, withAnswers.projects.items)).toEqual(before);
  });

  it('knows a permit held before by a claim that only its size rests on', () => {
    const [ended] = B;
    const { projects } = withProjects(
      [
        ...planningCase(CASE),
        claim(PLANNING, kase(CASE), 'decided', {
          day: '2018-09-01',
          field: 'project_decision_date',
          measure: 'planning-cases',
          values: { decision: 'Withdrawn' }
        }),
        cited(ended),
        cited(P),
        ...newPermit(ended, '0001001', 10),
        claim(NEW, permit(ended), 'status', {
          day: '2018-08-01',
          field: 'status_date',
          values: { permitType: '1', status: 'withdrawn' }
        }),
        ...useRow(P, { filed: '2018-01-01', lot: '0001001' }),
        claim('datasf-permits-named', permit(P), 'status', {
          field: 'description',
          values: { permitType: '3', description: 'ADD 850 SF' }
        })
      ],
      {
        space: { [KEY]: { adds_floor_area: 0.95 } },
        words: { [KEY]: { '850 SF': { side: 'added', use: 'office' } } }
      }
    );
    const project = projects.items.find((i) => i.id === `history#case:${CASE}`);
    expect(project?.from).toContain(`thing#${KEY}`);
    // Unresolved before, it kept the project open.
    expect(project?.values.state).toBe('open');
  });

  it('reads a project of nothing but space alterations from its own', () => {
    const named = (event: 'filed' | 'completed', field: string, day: string): Claim =>
      claim('datasf-permits-named', permit(P), event, { day, field, values: { permitType: '3' } });
    const { projects } = withProjects(
      [
        named('filed', 'filed_date', '2018-01-01'),
        named('completed', 'completed_date', '2019-03-01'),
        claim(USE_SOURCE, permit(P), 'status', { field: 'proposed_use', values: {} })
      ],
      { space: { [KEY]: { adds_floor_area: 0.95 } } }
    );
    const items = projects.items.filter((i) => i.event === 'history-project');
    expect(items.map((i) => i.values)).toEqual([
      {
        mark: 'settled',
        state: 'delivered',
        firstHeardOf: 'permit-filed 2018-01-01',
        firstHeardOfBy: KEY,
        lastHeardOf: 'permit-completed 2019-03-01',
        lastHeardOfBy: KEY,
        spaceJobs: JSON.stringify([{ permits: [P], counted: P, state: 'delivered' }])
      }
    ]);
  });

  describe('that new permits join', () => {
    const [MAIN, REVISION, SPRINKLERS] = ['201802020002', '200011044925', '201803030003'];
    const LOT = '0001001';
    /** A row of the extract that takes the form's stories from 4 to 6. */
    const withStories = (id: string, o: Parameters<typeof useRow>[1]): Claim[] =>
      useRow(id, { lot: LOT, ...o }).map((c) => {
        if (c.field === 'status_date') return { ...c, figures: { stories: 6 } };
        return c.field === 'proposed_use' ? { ...c, figures: { existingStories: 4 } } : c;
      });
    const claims = [
      ...planningCase(CASE),
      cited(B[0]),
      ...newPermit(B[0], LOT, 10),
      cited(P),
      claim('datasf-permits-named', permit(P), 'issued', {
        day: '2018-05-30',
        field: 'issued_date',
        values: { permitType: '3' }
      }),
      linkClaim('datasf-permits-named', permit(P), lot(LOT), 'block'),
      claim(USE_SOURCE, permit(P), 'status', { field: 'proposed_use', values: {} }),
      ...withStories(MAIN, { description: 'ADD 20,000 SF', ...DAYS }),
      ...withStories(REVISION, { filed: '2000-11-04', completed: '2024-04-04' }),
      ...withStories(SPRINKLERS, { filed: '2018-03-03' })
    ];
    const yes = { adds_floor_area: 0.95 };
    const made = (...said: Said[]): Joined => ({
      space: {
        [KEY]: yes,
        [`permit:${MAIN}`]: yes,
        [`permit:${REVISION}`]: yes,
        [`permit:${SPRINKLERS}`]: { adds_floor_area: 0.05 }
      },
      words: { [`permit:${MAIN}`]: { '20,000 SF': { side: 'added', use: 'office' } } },
      judged: {
        [`permit:${REVISION} permit:${MAIN}`]: said[0],
        [`${KEY} permit:${MAIN}`]: said[1],
        [`permit:${REVISION} ${KEY}`]: said[2]
      }
    });
    const projectOf = (items: DerivedItem[]): DerivedItem =>
      items.find((i) => i.id === `history#case:${CASE}`)!;

    it('counts the permits of one job once, by the largest, and gives the stories', () => {
      const { things, projects } = withProjects(claims, made('same', 'part', 'unrelated'));
      const project = projectOf(projects.items);
      expect(project.from).toContain(`thing#permit:${REVISION}`);
      expect(JSON.parse(project.values.spaceJobs)).toEqual([
        { permits: [REVISION, MAIN], counted: MAIN, state: 'delivered' },
        { permits: [P], counted: P, state: 'open' }
      ]);
      expect(thingOf(things, `permit:${MAIN}`)?.values.storiesAdded).toBe('2');
      expect(projects.counts.jobs).toEqual({ all: 2, several: 1, bridged: 0 });
      expect(thingOf(things, `permit:${SPRINKLERS}`)).toBeUndefined();
    });

    it('gives stories only where floor area is added, and none where the form says 0 before', () => {
      const stories = (existing: number, answers: Partial<Record<string, number>>) => {
        const rows = claims.map((c) =>
          c.figures.existingStories === undefined
            ? c
            : { ...c, figures: { existingStories: existing } }
        );
        const { things } = withProjects(rows, { space: { [`permit:${MAIN}`]: answers } });
        return thingOf(things, `permit:${MAIN}`)!.values.storiesAdded;
      };
      expect(stories(4, yes)).toBe('2');
      expect(stories(0, yes)).toBeUndefined();
      expect(stories(4, { changes_use: 0.95, adds_floor_area: 0.05 })).toBeUndefined();
    });

    it('leaves the homes, state and heard days of the project they join as they were', () => {
      const alone = withProjects(claims, { bars: null });
      const joined = withProjects(claims, made('same', 'same', 'same'));
      const of = (o: ReturnType<typeof withProjects>): string[] =>
        homesLinesOf(o.things, [projectOf(o.projects.items)]);
      expect(projectOf(joined.projects.items).from).toHaveLength(
        projectOf(alone.projects.items).from.length + 2
      );
      expect(of(joined)).toEqual(of(alone));
    });
  });
});
