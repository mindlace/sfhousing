import { describe, expect, it } from 'vitest';
import { building, claim, permit } from '../group/fixture';
import type { Subject } from '../lib/claim';
import { gather, historyKindOf } from './gather';
import { EVENTS_OF, HISTORY_KINDS, OFFICE_EVENTS } from './kinds';

const NEWCON = 'datasf-permits-newcon';
const UNIT_CHANGE = 'datasf-permits-unit-change';

function thingOf(about: Subject, claims: ReturnType<typeof claim>[]) {
  const t = [...gather(claims).values()][0];
  expect(t.subject.type).toBe(about.type);
  return t;
}

const desk = (type: string, figures: Record<string, number> = {}) =>
  thingOf(permit('P1'), [
    claim(UNIT_CHANGE, permit('P1'), 'status', { values: { permitType: type }, figures })
  ]);

describe('historyKindOf', () => {
  it('reads a new-building permit as a building, by type or by source', () => {
    expect(historyKindOf(desk('1'))).toBe('building');
    expect(historyKindOf(desk('2'))).toBe('building');
    const bySource = thingOf(permit('P2'), [claim(NEWCON, permit('P2'), 'status')]);
    expect(historyKindOf(bySource)).toBe('building');
  });

  it('reads a named building as a building', () => {
    const t = thingOf(building('Academe 198'), [
      claim('hand-outside-permits', building('Academe 198'), 'issued')
    ]);
    expect(historyKindOf(t)).toBe('building');
  });

  it('reads a case as a planning case', () => {
    const k = { type: 'case', id: '2015-000453PRJ' } as const;
    expect(historyKindOf(thingOf(k, [claim('datasf-planning-projects', k, 'filed')]))).toBe(
      'planning-case'
    );
  });

  it('reads a type 6 permit as a demolition', () => {
    expect(historyKindOf(desk('6'))).toBe('demolition');
  });

  it('reads an alteration whose two counts differ as an alteration', () => {
    expect(historyKindOf(desk('3', { existingHomes: 1, proposedHomes: 2 }))).toBe('alteration');
  });

  it('reads an alteration with a homes figure from the completions as an alteration', () => {
    const t = thingOf(permit('P3'), [
      claim(UNIT_CHANGE, permit('P3'), 'status', { values: { permitType: '8' } }),
      claim('datasf-unit-completions', permit('P3'), 'certificate', { figures: { homes: 3 } })
    ]);
    expect(historyKindOf(t)).toBe('alteration');
  });

  it('does not read an alteration whose homes do not change as an alteration thing', () => {
    expect(historyKindOf(desk('8', { existingHomes: 2, proposedHomes: 2 }))).toBe('unresolved');
  });

  it('does not read an alteration with one count blank and no other homes figure as one', () => {
    expect(historyKindOf(desk('3', { proposedHomes: 2 }))).toBe('unresolved');
  });

  it('reads a sign permit (type 7) as unresolved', () => {
    expect(historyKindOf(desk('7'))).toBe('unresolved');
  });
});

describe('EVENTS_OF', () => {
  it('lists events for every kind and none for unresolved', () => {
    expect(Object.keys(EVENTS_OF).sort()).toEqual([...HISTORY_KINDS].sort());
    expect(EVENTS_OF.unresolved).toEqual([]);
    expect(EVENTS_OF.demolition).not.toContain('authorised');
  });

  it("gives a space alteration an alteration's events, and the office events to cases alone", () => {
    expect(EVENTS_OF['space-alteration']).toEqual(EVENTS_OF.alteration);
    const holders = HISTORY_KINDS.filter((k) =>
      OFFICE_EVENTS.some((e) => EVENTS_OF[k].includes(e))
    );
    expect(holders).toEqual(['planning-case']);
  });
});
