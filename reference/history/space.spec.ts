import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim, DerivedItem } from '../lib/claim';
import type { Use } from '../lib/uses';
import { claim, kase, lot, permit } from '../group/fixture';
import type { JevAnswer } from '../group/jev';
import { buildIndex } from '../group/things';
import { repoRoot } from '../test/fixture';
import { gather } from './gather';
import { readHistoryRules, type SpaceTable } from './rules';
import {
  admitted,
  citedPermits,
  HAND_READ_SPACE_PATH,
  heldBefore,
  readHandReadSpace,
  readSpace,
  spaceBars,
  spaceItem,
  spaceReadings,
  spaceWanted,
  writeSpace,
  type HandReadSpace,
  type SpaceState,
  type SpaceWanted
} from './space';
import { GARAGE_ONLY } from './space-values';

const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'space-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const asWritten: SpaceTable = readHistoryRules(repoRoot).space;
const QUESTIONS = Object.keys(asWritten.questions) as (keyof SpaceTable['bars'])[];
const everyQuestion = (n: number): SpaceTable['bars'] =>
  Object.fromEntries(QUESTIONS.map((q) => [q, n])) as SpaceTable['bars'];
const barred: SpaceTable = {
  ...asWritten,
  bars: everyQuestion(0.6),
  unsureFrom: everyQuestion(0.3),
  useBar: 0.5
};

const USE_SOURCE = 'datasf-permits-use';
interface FormOf {
  use?: [string, string];
  occupancy?: [string, string];
  stories?: [number, number];
  homes?: [number, number];
}
/** A row of the permits' use extract: its use claim and, for a permit nothing held, its own row. */
function useRow(id: string, n: number, f: FormOf, own: Record<string, string> | null): Claim[] {
  const row = `${USE_SOURCE}#${id}${n > 0 ? `~${n}` : ''}`;
  const values: Record<string, string> = {};
  if (f.use) [values.existingUse, values.proposedUse] = f.use;
  if (f.occupancy) [values.existingOccupancy, values.proposedOccupancy] = f.occupancy;
  const use = claim(USE_SOURCE, permit(id), 'status', {
    id: `${row}:use`,
    values,
    figures: f.stories ? { existingStories: f.stories[0] } : {},
    field: 'proposed_use'
  });
  return own === null ? [use] : [deskRow(USE_SOURCE, id, `${row}:status`, f, own), use];
}
function deskRow(
  source: string,
  id: string,
  claimId: string,
  f: FormOf,
  values: Record<string, string>
): Claim {
  return claim(source, permit(id), 'status', {
    id: claimId,
    field: 'status_date',
    values,
    figures: {
      ...(f.stories ? { stories: f.stories[1] } : {}),
      ...(f.homes ? { existingHomes: f.homes[0], proposedHomes: f.homes[1] } : {})
    }
  });
}
const onLot = (id: string, lotId: string): Claim =>
  claim(USE_SOURCE, permit(id), 'link', { link: lot(lotId), field: 'block' });

const OFFICE: FormOf = { use: ['office', 'office'], occupancy: ['B', 'B'], stories: [2, 3] };
function wantedOf(claims: Claim[], held: string[] = [], table = asWritten): SpaceWanted[] {
  const all = { index: buildIndex(claims, new Map()), things: gather(claims) };
  return spaceWanted(all, new Set(held), table);
}
const stateOf = (w: SpaceWanted): SpaceState => w.request.state as SpaceState;

describe('citedPermits', () => {
  it.each([
    ['revision to pa#201912169688. change heat pumps', ['201912169688']],
    ['pa# 2008.04.04.4895( issued) and 2020 0305 6266', ['200804044895', '202003056266']],
    ['ref 2022-0301-8927, PA# 2006/08/29/0851-s1', ['202203018927', '200608290851']],
    ['renew 2019 201912169688,201912169689', ['201912169688', '201912169689']],
    ['ap #9213832/s & 9016979s', ['9213832', '9213832S', '9016979', '9016979S']],
    // A site permit's revisions, and a hyphen before the S.
    ['rev to 9823910s1, 9807375/s5', ['9823910', '9823910S', '9807375', '9807375S']],
    ['reference #9825929-s & 9912693-s2.', ['9825929', '9825929S', '9912693', '9912693S']],
    // The first weeks of 2000 gave three last digits, and no other time did.
    ['app#2000/01/25/139 & 20000125140', ['20000125139', '20000125140']],
    ['revise 2000/0115/220-s1, 20000127450 ,toilet', ['20000115220', '20000127450']],
    // Words and sheets that begin with an S, longer runs of digits, and other numbers.
    ['renew 9823910 - structural, 9823910sa, 9823910s123', ['9823910']],
    ['approved in 2008 9912345, 2000 9912346', ['9912345', '9912346']],
    ['call 415-555-0188, case 2017-00082, 20191216968, 2000012513961', []]
  ])('finds the permit numbers in %s', (text, expected) => {
    expect([...citedPermits([text])]).toEqual(expected);
  });
});

describe('spaceWanted', () => {
  it('asks every alteration permit, held or not, and every building and demolition once', () => {
    const wanted = wantedOf(
      [
        ...useRow('200000000001', 0, OFFICE, { permitType: '3' }),
        ...useRow('200000000001', 1, OFFICE, { permitType: '3' }),
        ...useRow('200000000002', 0, OFFICE, null),
        deskRow('datasf-permits-cited', '200000000002', 'cited#2', OFFICE, { permitType: '8' }),
        ...useRow('200000000003', 0, OFFICE, null),
        deskRow('datasf-permits-newcon', '200000000003', 'newcon#3', OFFICE, { permitType: '1' }),
        ...useRow('200000000004', 0, OFFICE, null),
        deskRow('datasf-permits-demolition', '200000000004', 'demo#4', OFFICE, {
          permitType: '6'
        }),
        // Not in the extract, a sign, and a case: none is asked.
        deskRow('datasf-permits-cited', '200000000005', 'cited#5', OFFICE, { permitType: '8' }),
        deskRow('datasf-permits-cited', '200000000006', 'cited#6', OFFICE, { permitType: '4' }),
        claim('datasf-planning-records', kase('2010.0001E'), 'created')
      ],
      ['permit:200000000002', 'permit:200000000003', 'permit:200000000004']
    );
    expect(wanted.map((w) => [w.thing, w.asks, w.held])).toEqual([
      ['permit:200000000001', 'change', false],
      ['permit:200000000002', 'change', true],
      ['permit:200000000003', 'building', true],
      ['permit:200000000004', 'demolition', true]
    ]);
    const names = wanted.map((w) => Object.keys(w.request.questions));
    expect(names[0]).toHaveLength(18);
    expect(names[0].slice(0, 6)).toEqual([...QUESTIONS, 'before_housing', 'before_office']);
    expect(names[1]).toEqual(names[0]);
    expect(names[2]).toHaveLength(7);
    expect(names[2].every((n) => n.startsWith('after_'))).toBe(true);
    expect(names[3]).toHaveLength(7);
    expect(names[3].every((n) => n.startsWith('before_'))).toBe(true);
  });

  it('writes the seven uses and what each holds into the questions', () => {
    const [w] = wantedOf(useRow('200000000001', 0, OFFICE, { permitType: '3' }));
    const { changes_use, after_retail } = w.request.questions;
    expect(changes_use.instructions).toContain('hotel (tourist hotels)');
    expect(changes_use.instructions).toContain('housing (homes, group housing');
    expect(changes_use).toMatchObject({
      criteria: { false: asWritten.questions.changes_use.false }
    });
    expect(after_retail.instructions).toContain('retail (shops, restaurants, bars, gyms');
    expect(JSON.stringify(w.request.questions)).not.toMatch(/\{uses?\}/);
  });

  it("shows the form's two sides, and no record of its lots that it does not name", () => {
    const wanted = wantedOf(
      [
        ...useRow(
          '200000000001',
          0,
          {
            use: ['office', 'apartments'],
            occupancy: ['B', 'R-2,M'],
            stories: [2, 3],
            homes: [0, 9]
          },
          { permitType: '3', description: 'Convert to 9 units' }
        ),
        onLot('200000000001', '0001001'),
        ...useRow('200000000002', 0, OFFICE, { permitType: '8', description: 'Sprinklers' }),
        onLot('200000000002', '0001001'),
        ...useRow('200000000003', 0, OFFICE, { permitType: '8' }),
        onLot('200000000003', '0002002'),
        claim('datasf-planning-records', kase('2010.0001E'), 'link', { link: lot('0001001') }),
        claim('datasf-planning-projects', kase('2010.0002PRJ'), 'link', {
          link: permit('200000000001'),
          field: 'building_permits'
        }),
        claim('datasf-planning-projects', kase('2010.0002PRJ'), 'link', { link: lot('0001001') })
      ],
      []
    );
    const s = stateOf(wanted[0]);
    expect(s.form).toEqual([
      {
        use: ['office', 'apartments'],
        occupancy: ['B', 'R-2,M'],
        stories: [2, 3],
        homes: [0, 9]
      }
    ]);
    expect(s.record.descriptions[0].text).toBe('Convert to 9 units');
    // Of its lot's records only a permit its descriptions name is shown; a tied one is in `with`.
    expect(s.same_lots).toEqual([]);
    expect(s.with.map((v) => [v.id, v.tie])).toEqual([['2010.0002PRJ', 'named-by']]);
  });

  it('shows a permit with two addresses one form when both rows agree', () => {
    const rows = (second: FormOf) => [
      ...useRow('200000000001', 0, OFFICE, { permitType: '3', streetNumber: '1' }),
      ...useRow('200000000001', 1, second, { permitType: '3', streetNumber: '3' })
    ];
    expect(stateOf(wantedOf(rows(OFFICE))[0]).form).toHaveLength(1);
    const two = stateOf(wantedOf(rows({ ...OFFICE, stories: [2, 2] }))[0]).form;
    expect(two.map((f) => f.stories)).toEqual([
      [2, 2],
      [2, 3]
    ]);
  });

  it("takes a held permit's stories and homes after the work from the row that holds it", () => {
    const wanted = wantedOf([
      ...useRow('200000000002', 0, { ...OFFICE, stories: [2, 9] }, null),
      deskRow(
        'datasf-permits-newcon',
        '200000000002',
        'newcon#2',
        { stories: [0, 3], homes: [1, 2] },
        { permitType: '3' }
      ),
      // The cited extract adds a held permit's description alone, which is no row of the form.
      claim('datasf-permits-cited', permit('200000000002'), 'status', {
        field: 'description',
        values: { description: 'Add a story' }
      })
    ]);
    expect(stateOf(wanted[0]).form).toEqual([
      { use: ['office', 'office'], occupancy: ['B', 'B'], stories: [2, 3], homes: [1, 2] }
    ]);
    expect(wanted[0].storiesChange).toBe(true);
  });

  describe('what it shows of the same lots', () => {
    const on = (id: string, day: string, description: string) => [
      ...useRow(id, 0, OFFICE, { permitType: '3', description }),
      onLot(id, '0001001'),
      claim(USE_SOURCE, permit(id), 'filed', { day })
    ];
    const claims = [
      ...on('200701010001', '2007-01-01', 'Revision to 2001.02.03 0004 & 9016979s'),
      // Named by it, long before.
      ...on('200102030004', '2001-02-03', 'Add a story'),
      ...on('9016979S', '1990-10-01', 'Add a room'),
      ...on('200501010001', '2005-01-01', 'Sprinklers'),
      claim('datasf-planning-records', kase('2011.0001E'), 'created', { day: '2011-12-30' }),
      claim('datasf-planning-records', kase('2011.0001E'), 'link', { link: lot('0001001') })
    ];
    const shown = (all = claims) => wantedOf(all).find((w) => w.thing === 'permit:200701010001')!;

    it('shows whole the permits its descriptions name, and no other record', () => {
      const s = stateOf(shown());
      expect(s.same_lots.map((v) => v.id)).toEqual(['200102030004', '9016979S']);
      expect(s.same_lots[0].descriptions[0].text).toBe('Add a story');
      expect(s.guide).toContain('`same_lots` the permits on its lots that its descriptions name');
      expect(s.guide).not.toMatch(/[{}]/);
    });

    it('is not asked again for what it does not show', () => {
      const later = (id: string) => claim(USE_SOURCE, permit(id), 'closed', { day: '2009-01-01' });
      expect(shown([...claims, later('200501010001')]).hash).toBe(shown().hash);
      expect(shown([...claims, later('200102030004')]).hash).not.toBe(shown().hash);
    });
  });

  it('files a request by all it shows: a permit it names moves the hash', () => {
    const own = [
      ...useRow('200000000001', 0, OFFICE, {
        permitType: '3',
        description: 'Revision to 200000000002'
      }),
      onLot('200000000001', '0001001')
    ];
    const beside = (text: string) => [
      ...useRow('200000000002', 0, OFFICE, { permitType: '8', description: text }),
      onLot('200000000002', '0001001')
    ];
    const hash = (claims: Claim[], table = asWritten) => wantedOf(claims, [], table)[0].hash;
    const plain = hash([...own, ...beside('Sprinklers')]);
    expect(hash([...own, ...beside('Sprinklers')])).toBe(plain);
    expect(hash([...own, ...beside('Add a story')])).not.toBe(plain);
    expect(hash(own)).not.toBe(plain);
    expect(hash([...own, ...beside('Sprinklers')], { ...asWritten, version: 99 })).not.toBe(plain);
    // A bar is no part of the question.
    expect(hash([...own, ...beside('Sprinklers')], barred)).toBe(plain);
  });
});

/** Answers of 0.05 but for those given. */
function answered(w: SpaceWanted, chances: Record<string, number>): DerivedItem {
  const answers = Object.fromEntries(
    Object.keys(w.request.questions).map((name): [string, JevAnswer] => [
      name,
      { type: 'noul', noul: chances[name] ?? 0.05 }
    ])
  );
  return spaceItem(w, answers, asWritten, '2026-12-28', false);
}
const hand = (thing: string, o: Partial<HandReadSpace> = {}): HandReadSpace => ({
  thing,
  why: 'Read.',
  adds_floor_area: 'no',
  removes_floor_area: 'no',
  changes_use: 'no',
  homes_from_garage: 'no',
  usesBefore: [],
  usesAfter: [],
  squareFeet: null,
  drawn: [],
  ...o
});
const ONE = 'permit:200000000001';
const lone = (f: FormOf = OFFICE, permitType = '3'): SpaceWanted =>
  wantedOf(useRow('200000000001', 0, f, { permitType }))[0];
function readingOf(
  w: SpaceWanted,
  chances: Record<string, number> | null,
  table = barred,
  cases: HandReadSpace[] = []
) {
  const answers = new Map(chances ? [[w.hash, answered(w, chances)]] : []);
  return spaceReadings({ wanted: [w], answers, table, hand: cases }).get(w.thing)!;
}

describe('spaceReadings', () => {
  it('admits on any one yes, and on no unsure', () => {
    const w = lone();
    for (const q of QUESTIONS) {
      const yes = readingOf(w, { [q]: 0.6 });
      expect(yes.changes[q]).toEqual({ judged: 'yes', chance: 0.6, by: 'bar' });
      expect(admitted(yes)).toBe(true);
    }
    const unsure = readingOf(w, Object.fromEntries(QUESTIONS.map((q) => [q, 0.59])));
    expect(QUESTIONS.map((q) => unsure.changes[q]!.judged)).toEqual(Array(4).fill('unsure'));
    expect(admitted(unsure)).toBe(false);
    expect(readingOf(w, { adds_floor_area: 0.3 }).changes.adds_floor_area!.judged).toBe('unsure');
    expect(readingOf(w, { adds_floor_area: 0.29 }).changes.adds_floor_area!.judged).toBe('no');
  });

  it('takes the hand reading before the bar, and not an unsure one', () => {
    const w = lone();
    const r = readingOf(w, { adds_floor_area: 0.1, removes_floor_area: 0.9 }, barred, [
      hand(ONE, {
        adds_floor_area: 'yes',
        removes_floor_area: 'unsure',
        usesBefore: ['office'],
        usesAfter: ['office', 'retail']
      })
    ]);
    expect(r.changes.adds_floor_area).toEqual({ judged: 'yes', chance: 0.1, by: 'hand-read' });
    expect(r.changes.removes_floor_area).toEqual({ judged: 'yes', chance: 0.9, by: 'bar' });
    expect([r.usesBefore, r.usesAfter]).toEqual([['office'], ['office', 'retail']]);
  });

  it('reads the answer for a side whose uses the reader could not tell', () => {
    const chances = { before_office: 0.97, after_office: 0.97 };
    const r = readingOf(lone(), chances, barred, [hand(ONE, { usesBefore: [], usesAfter: null })]);
    expect([r.usesBefore, r.usesAfter]).toEqual([[], ['office']]);
  });

  describe('over the garage bar and the bar of a change of use', () => {
    const both = { homes_from_garage: 0.9, changes_use: 0.8 };
    const no = { judged: 'no', chance: 0.8, by: 'rule', why: GARAGE_ONLY };
    const change = (chances: Record<string, number>, cases?: HandReadSpace[], table = barred) =>
      readingOf(lone(), { ...both, ...chances }, table, cases).changes.changes_use;

    it('is no change of use, and is still let in, when no use but housing or industrial goes', () => {
      const r = readingOf(lone(), { ...both, before_office: 0.9, after_office: 0.9 });
      expect(r.changes.changes_use).toEqual(no);
      expect(r.changes.homes_from_garage).toMatchObject({ judged: 'yes', by: 'bar' });
      expect(admitted(r)).toBe(true);
      expect(change({})).toEqual(no);
      // Homes before that are not there after, and a use that only comes, are none that goes.
      expect(change({ before_housing: 0.9 })).toEqual(no);
      expect(change({ after_retail: 0.9 })).toEqual(no);
      // A home's storage is answered as industrial.
      expect(change({ before_industrial: 0.9, before_housing: 0.9 })).toEqual(no);
    });

    it('is a change of use when one goes, by the bar or the reader', () => {
      const yes = { judged: 'yes', chance: 0.8, by: 'bar' };
      expect(change({ before_retail: 0.9, after_office: 0.9 })).toEqual(yes);
      expect(change({ before_retail: 0.9, before_industrial: 0.9 })).toEqual(yes);
      const open = { changes_use: 'unsure', homes_from_garage: 'unsure' } as const;
      const goes = [hand(ONE, { ...open, usesBefore: ['retail'], usesAfter: ['housing'] })];
      expect(change({}, goes)).toEqual(yes);
      const stays = [hand(ONE, { ...open, usesBefore: ['retail'], usesAfter: ['retail'] })];
      expect(change({ before_office: 0.9 }, stays)).toEqual(no);
    });

    it('gives way to a hand reading, and holds where a reader found the garage', () => {
      expect(change({}, [hand(ONE, { changes_use: 'yes' })])).toEqual({
        judged: 'yes',
        chance: 0.8,
        by: 'hand-read'
      });
      const garage = (homes_from_garage: 'yes' | 'no') =>
        change({ homes_from_garage: homes_from_garage === 'yes' ? 0.3 : 0.9 }, [
          hand(ONE, { changes_use: 'unsure', homes_from_garage })
        ]);
      expect(garage('yes')).toEqual(no);
      expect(garage('no')).toMatchObject({ judged: 'yes', by: 'bar' });
    });

    it('is no change of use where the bar leaves it unsure, unless a use goes', () => {
      const unsure = { judged: 'unsure', chance: 0.4, by: 'bar' };
      expect(change({ changes_use: 0.4 })).toEqual({ ...no, chance: 0.4 });
      expect(change({ changes_use: 0.4, before_retail: 0.9 })).toEqual(unsure);
      expect(change({ changes_use: 0.4, homes_from_garage: 0.59 })).toEqual(unsure);
      // Under both it is `no` by the bar, and a hand reading goes first.
      expect(change({ changes_use: 0.29 })).toEqual({ judged: 'no', chance: 0.29, by: 'bar' });
      const read = [hand(ONE, { changes_use: 'yes' })];
      expect(change({ changes_use: 0.4 }, read)).toMatchObject({ judged: 'yes', by: 'hand-read' });
      // With no bar, or no answer, there is nothing to rule on.
      const open = { ...barred, bars: { ...barred.bars, changes_use: null } };
      expect(change({}, [], open)).toEqual({ judged: 'unsure', chance: 0.8, by: 'bar' });
      const w = lone();
      const found = [hand(w.thing, { changes_use: 'unsure', homes_from_garage: 'yes' })];
      const none = spaceReadings({ wanted: [w], answers: new Map(), table: barred, hand: found });
      expect(none.get(w.thing)!.changes.changes_use).toEqual({
        judged: 'unsure',
        chance: null,
        by: 'bar'
      });
    });

    it('is not read under the garage bar, nor while no use has a bar', () => {
      expect(change({ homes_from_garage: 0.59 })).toMatchObject({ judged: 'yes' });
      expect(change({}, [], { ...barred, useBar: null })).toMatchObject({ judged: 'yes' });
    });
  });

  it('does not decide by a form alone', () => {
    const w = lone({ use: ['vacant lot', 'office'], occupancy: ['', 'B'], stories: [0, 2] });
    const r = readingOf(w, {});
    expect(admitted(r)).toBe(false);
    expect(r.usesBefore).toEqual([]);
  });

  it('gives the uses at or above their bar, in the order of the list, on the sides asked', () => {
    const chances = { before_office: 0.5, before_housing: 0.9, after_retail: 0.7 };
    const r = readingOf(lone(), chances);
    expect([r.usesBefore, r.usesAfter]).toEqual([['housing', 'office'], ['retail']]);
    const building = readingOf(lone(OFFICE, '1'), chances, barred, [
      hand(ONE, { usesBefore: ['industrial'], usesAfter: ['housing'] })
    ]);
    expect([building.usesBefore, building.usesAfter]).toEqual([[], ['housing']]);
    expect(building.changes).toEqual({});
  });

  it('calls everything unsure while the bars are null, or with no answer', () => {
    const w = lone();
    const sure = Object.fromEntries(Object.keys(w.request.questions).map((q) => [q, 1]));
    const none = Object.fromEntries(QUESTIONS.map((q) => [q, null])) as SpaceTable['bars'];
    const noBars: SpaceTable = { ...asWritten, bars: none, unsureFrom: none, useBar: null };
    const unset = readingOf(w, sure, noBars);
    expect(unset.changes.adds_floor_area).toEqual({ judged: 'unsure', chance: 1, by: 'bar' });
    expect(admitted(unset)).toBe(false);
    expect([unset.usesBefore, unset.usesAfter]).toEqual([[], []]);
    expect(unset.answer).toBe(`space#${ONE}`);
    const unanswered = readingOf(w, null);
    expect(unanswered.answer).toBeNull();
    expect(unanswered.changes.changes_use).toEqual({ judged: 'unsure', chance: null, by: 'bar' });
  });
});

/** An answer for a permit of this number, by its thing key. */
function answerFor(
  n: number,
  chances: Record<string, number>,
  f: FormOf = { ...OFFICE, stories: [2, 2] }
): DerivedItem {
  const id = `2000000000${String(n).padStart(2, '0')}`;
  return answered(wantedOf(useRow(id, 0, f, { permitType: '3' }))[0], chances);
}
const thingOf = (n: number): string => `permit:2000000000${String(n).padStart(2, '0')}`;
const drawnFrom = (
  of: number,
  taken: number,
  question = 'adds_floor_area'
): HandReadSpace['drawn'] => [{ question, low: 0, high: 1, of, taken }];
const byHash = (items: DerivedItem[]) => new Map(items.map((i) => [i.values.state, i]));

describe('spaceBars', () => {
  const barsOf = (
    question: string,
    cases: HandReadSpace[],
    answers: Map<string, DerivedItem>,
    table = barred
  ) => spaceBars(question, cases, answers, table);
  const rowOf = (cases: HandReadSpace[], items: DerivedItem[], bar: number, question?: string) =>
    barsOf(question ?? 'adds_floor_area', cases, byHash(items)).rows.find((r) => r.bar === bar);

  it('weighs a case by its band and its square feet', () => {
    const cases = [
      hand(thingOf(1), { adds_floor_area: 'yes', squareFeet: 1_000, drawn: drawnFrom(10, 1) }),
      hand(thingOf(2), { adds_floor_area: 'no', squareFeet: 5_000, drawn: drawnFrom(1, 1) }),
      hand(thingOf(3), { adds_floor_area: 'unsure', squareFeet: 9_000, drawn: drawnFrom(9, 1) })
    ];
    const items = [
      answerFor(1, { adds_floor_area: 0.4 }),
      answerFor(2, { adds_floor_area: 0.8 }),
      answerFor(3, { adds_floor_area: 0.9 })
    ];
    expect(rowOf(cases, items, 0.5)).toEqual({ bar: 0.5, letIn: 5_000, leftOut: 10_000 });
    expect(rowOf(cases, items, 0.4)).toEqual({ bar: 0.4, letIn: 5_000, leftOut: 0 });
    expect(rowOf(cases, items, 0.85)).toEqual({ bar: 0.85, letIn: 0, leftOut: 10_000 });
    expect(barsOf('adds_floor_area', cases, byHash(items))).toMatchObject({
      weighed: 2,
      largest: 10_000,
      chosen: 0.8,
      unsureFrom: 0.4
    });
  });

  it('uses the class median where no size is stated, also of cases no band drew', () => {
    const stated = (n: number, squareFeet: number, uses: Use[]) =>
      hand(thingOf(n), { squareFeet, usesAfter: uses, adds_floor_area: 'unsure' });
    const cases = [
      stated(1, 100, ['housing']),
      stated(2, 300, ['housing']),
      stated(3, 900, ['housing']),
      stated(4, 50_000, ['office']),
      hand(thingOf(5), { adds_floor_area: 'yes', usesAfter: ['housing'], drawn: drawnFrom(4, 2) }),
      // Homes whose stories change: no size is stated in that class, so the median of them all.
      hand(thingOf(6), {
        adds_floor_area: 'no',
        usesBefore: ['housing'],
        drawn: drawnFrom(1, 1)
      })
    ];
    const items = [
      ...[1, 2, 3, 4].map((n) => answerFor(n, {})),
      answerFor(5, { adds_floor_area: 0.2 }),
      answerFor(6, { adds_floor_area: 0.9 }, OFFICE)
    ];
    expect(rowOf(cases, items, 0.5)).toEqual({ bar: 0.5, letIn: 600, leftOut: 600 });
  });

  it('weighs a case drawn for two questions on each by its own band', () => {
    const drawn = [...drawnFrom(10, 1), ...drawnFrom(6, 2, 'changes_use')];
    const both = { adds_floor_area: 'yes', changes_use: 'yes', squareFeet: 10, drawn } as const;
    const cases = [hand(thingOf(1), both)];
    const items = [answerFor(1, {})];
    expect(rowOf(cases, items, 0.5, 'adds_floor_area')!.leftOut).toBe(100);
    expect(rowOf(cases, items, 0.5, 'changes_use')!.leftOut).toBe(30);
    expect(rowOf(cases, items, 0.5, 'removes_floor_area')!.letIn).toBe(0);
    expect(barsOf('removes_floor_area', cases, byHash(items)).weighed).toBe(0);
  });

  it('weighs a case only on the question it was drawn for, and one no band drew on none', () => {
    const cases = [
      hand(thingOf(1), { changes_use: 'yes', squareFeet: 10, drawn: drawnFrom(99, 1) }),
      hand(thingOf(2), { changes_use: 'yes', usesAfter: ['office'], squareFeet: 10 })
    ];
    const items = byHash([answerFor(1, {}), answerFor(2, {})]);
    const none = { weighed: 0, largest: 0, chosen: null, unsureFrom: null };
    expect(barsOf('changes_use', cases, items)).toMatchObject(none);
    expect(barsOf('uses', [cases[1]], items)).toMatchObject(none);
    expect(barsOf('adds_floor_area', cases, items).weighed).toBe(1);
  });

  it('weighs each use of each side asked under `uses`', () => {
    const one = (usesBefore: Use[], usesAfter: Use[] | null) =>
      hand(thingOf(1), { usesBefore, usesAfter, squareFeet: 10, drawn: drawnFrom(1, 1, 'uses') });
    const cases = [one(['office'], ['housing'])];
    // Before: office missed. After: housing passes and so does retail, wrongly.
    const items = [answerFor(1, { before_office: 0.4, after_housing: 0.8, after_retail: 0.8 })];
    expect(rowOf(cases, items, 0.5, 'uses')).toEqual({ bar: 0.5, letIn: 10, leftOut: 10 });
    // A side the reader could not tell weighs nothing; an empty one says that no use is held.
    const unknown = [one(['office'], null)];
    expect(rowOf(unknown, items, 0.5, 'uses')).toEqual({ bar: 0.5, letIn: 0, leftOut: 10 });
    expect(barsOf('uses', unknown, byHash(items)).weighed).toBe(7);
    const none = [one(['office'], [])];
    expect(rowOf(none, items, 0.5, 'uses')).toEqual({ bar: 0.5, letIn: 20, leftOut: 10 });
  });

  it('sweeps a change of use with the garage rule in force', () => {
    const drawn = drawnFrom(1, 1, 'changes_use');
    const cases = [
      hand(thingOf(1), { changes_use: 'no', squareFeet: 100, drawn }),
      hand(thingOf(2), { changes_use: 'no', squareFeet: 10, drawn }),
      hand(thingOf(3), { changes_use: 'yes', squareFeet: 10, drawn })
    ];
    const garage = { homes_from_garage: 0.9, changes_use: 0.9 };
    const items = byHash([
      answerFor(1, { ...garage, before_industrial: 0.9 }),
      // A shop goes with the garage: the bar alone decides.
      answerFor(2, { ...garage, before_retail: 0.9 }),
      answerFor(3, { changes_use: 0.7 })
    ]);
    const at = (table: SpaceTable, bar: number) =>
      barsOf('changes_use', cases, items, table).rows.find((r) => r.bar === bar);
    expect(at(barred, 0.65)).toEqual({ bar: 0.65, letIn: 10, leftOut: 0 });
    expect(at(barred, 0.75)).toEqual({ bar: 0.75, letIn: 10, leftOut: 10 });
    // Without a bar for the uses, or for the garage, there is no rule.
    expect(at({ ...barred, useBar: null }, 0.65)!.letIn).toBe(110);
    const open = { ...barred, bars: { ...barred.bars, homes_from_garage: null } };
    expect(at(open, 0.65)!.letIn).toBe(110);
    // It is a rule of that question alone, and is read of the answers: a case stands for others.
    expect(barsOf('homes_from_garage', cases, items).weighed).toBe(0);
    const read = [{ ...cases[0], usesBefore: ['retail'] as Use[], usesAfter: [] }];
    expect(barsOf('changes_use', read, items).rows[0].letIn).toBe(0);
  });

  it('weighs the uses of an alteration by its draw for adding floor area', () => {
    const uses = { usesBefore: ['office'] as Use[], usesAfter: null, squareFeet: 10 };
    const open = { adds_floor_area: 'unsure' } as const;
    const cases = [
      hand(thingOf(1), { ...uses, drawn: drawnFrom(2, 1, 'uses') }),
      hand(thingOf(2), { ...uses, ...open, drawn: drawnFrom(5, 1) }),
      hand(thingOf(3), { ...uses, drawn: drawnFrom(99, 1, 'changes_use') }),
      hand(thingOf(4), uses)
    ];
    const items = [1, 2, 3, 4].map((n) => answerFor(n, { before_office: 0.4 }));
    expect(barsOf('uses', cases, byHash(items))).toMatchObject({ weighed: 14, largest: 50 });
    expect(rowOf(cases, items, 0.5, 'uses')).toEqual({ bar: 0.5, letIn: 0, leftOut: 70 });
  });

  it("chooses the uses' bar by the least wrong in all, and a question's by the nearest two", () => {
    const one = (n: number, adds_floor_area: 'yes' | 'no', usesBefore: Use[]) =>
      hand(thingOf(n), {
        adds_floor_area,
        usesBefore,
        usesAfter: null,
        squareFeet: 10,
        drawn: [...drawnFrom(1, 1), ...drawnFrom(1, 1, 'uses')]
      });
    const cases = [one(1, 'yes', ['office']), one(2, 'no', ['hotel'])];
    // The same chances under both: a right one at 0.4 and a wrong one at 0.8.
    const items = byHash([
      answerFor(1, { adds_floor_area: 0.4, before_office: 0.4 }),
      answerFor(2, { adds_floor_area: 0.8, before_office: 0.8, before_hotel: 0.9 })
    ]);
    expect(barsOf('adds_floor_area', cases, items).chosen).toBe(0.8);
    // Every other use is at 0.05, and none is held.
    expect(barsOf('uses', cases, items).chosen).toBe(0.1);
  });

  it('chooses none when nothing is hand-read', () => {
    const none = { weighed: 0, largest: 0, chosen: null, unsureFrom: null };
    expect(barsOf('adds_floor_area', [], new Map())).toMatchObject(none);
    // Nor when what is read is unsure or has no answer.
    const drawn = drawnFrom(1, 1);
    const cases = [
      hand(thingOf(1), { adds_floor_area: 'unsure', drawn }),
      hand(thingOf(9), { drawn })
    ];
    const items = byHash([answerFor(1, {})]);
    expect(barsOf('adds_floor_area', cases, items)).toMatchObject(none);
  });
});

describe('heldBefore', () => {
  it('names what some other source holds, and not what only the space sources do', () => {
    const things = gather([
      ...useRow('200000000001', 0, OFFICE, { permitType: '3' }),
      ...useRow('200000000002', 0, OFFICE, null),
      deskRow('datasf-permits-cited', '200000000002', 'cited#2', OFFICE, { permitType: '3' })
    ]);
    expect([...heldBefore(things)]).toEqual(['permit:200000000002']);
  });
});

describe('the stored answers and the hand readings', () => {
  it('keeps one item a permit, found by the hash of what was shown', () => {
    const w = lone();
    const dataDir = tempDir();
    expect(readSpace(dataDir).size).toBe(0);
    const item = answered(w, { adds_floor_area: 0.7 });
    expect(item).toMatchObject({
      id: `space#${ONE}`,
      figures: { adds_floor_area: 0.7, after_office: 0.05 },
      values: { state: w.hash, model: 'jev-1.14.0', stories: 'change' },
      rule: { id: 'history/space', version: asWritten.version }
    });
    expect(item.from).toEqual([
      'datasf-permits-use#200000000001:status',
      'datasf-permits-use#200000000001:use'
    ]);
    writeSpace(dataDir, [item]);
    expect(readSpace(dataDir)).toEqual(new Map([[w.hash, item]]));
  });

  it('reads the hand readings, none while the file is absent, and refuses a wrong one', () => {
    const root = tempDir();
    expect(readHandReadSpace(root)).toEqual([]);
    const write = (permits: unknown[]) => {
      mkdirSync(dirname(join(root, HAND_READ_SPACE_PATH)), { recursive: true });
      writeFileSync(join(root, HAND_READ_SPACE_PATH), JSON.stringify({ permits }));
    };
    const one = hand(ONE, { usesBefore: null, usesAfter: ['office'], drawn: drawnFrom(40, 4) });
    write([one]);
    expect(readHandReadSpace(root)).toEqual([one]);
    write([{ ...one, drawn: [...drawnFrom(40, 4), ...drawnFrom(9, 1)] }]);
    expect(() => readHandReadSpace(root)).toThrow(/drawn: .*twice for one question/);
    write([one, one]);
    expect(() => readHandReadSpace(root)).toThrow(/is read twice/);
    write([{ ...one, usesAfter: ['bakery'] }]);
    expect(() => readHandReadSpace(root)).toThrow(/usesAfter/);
    write([{ ...one, drawn: drawnFrom(40, 0) }]);
    expect(() => readHandReadSpace(root)).toThrow(/taken/);
  });

  it('holds what the trial of the request was read by, whole or for what the record settles', () => {
    const read = new Map(readHandReadSpace(repoRoot).map((c) => [c.thing, c]));
    expect(read.size).toBeGreaterThanOrEqual(178);
    expect(read.get('permit:201211093897')).toMatchObject({
      adds_floor_area: 'yes',
      removes_floor_area: 'unsure',
      // Given since by the documents of the large buildings.
      usesBefore: ['retail', 'institutional'],
      squareFeet: 101_710
    });
    expect(read.get('permit:200405073359')).toMatchObject({ homes_from_garage: 'yes' });
    expect(read.get('permit:200005018681')).toMatchObject({ homes_from_garage: 'yes' });
  });
});
