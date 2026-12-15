import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DerivedItem, EventKind, Measure, When } from '../lib/claim';
import type { HeldClaim, ThingClaims } from './gather';
import type { LotOf } from './lot-hows';
import { resolveThing, thingItems } from './resolve';
import { readHistoryRules } from './rules';
import type { ThingSummary } from './projects';
import { traceProject, traceRecord, traceThing, unexplainedKind, WHY } from './trace';

const rules = readHistoryRules(resolve(import.meta.dirname, '../..'));
const NEWCON = 'datasf-permits-newcon';
const COMPLETIONS = 'datasf-unit-completions';
const KEY = 'permit:201001010001';

function held(o: {
  id: string;
  source: string;
  event: EventKind;
  field: string | null;
  day?: string;
  measure?: Measure;
  values?: Record<string, string>;
  figures?: Record<string, number>;
  implausible?: string;
}): HeldClaim {
  const when: When | null = o.day ? { day: o.day } : null;
  return {
    id: o.id,
    source: o.source,
    measure: o.measure ?? 'permit-desk',
    event: o.event,
    field: o.field,
    when,
    implausible: o.implausible ?? null,
    figures: o.figures ?? {},
    values: o.values ?? {},
    link: null
  };
}

const claims: HeldClaim[] = [
  held({
    id: 'a',
    source: NEWCON,
    event: 'filed',
    field: 'filed_date',
    day: '2010-01-05',
    values: { permitType: '1' }
  }),
  held({
    id: 'b',
    source: NEWCON,
    event: 'issued',
    field: 'issued_date',
    day: '2010-03-01',
    values: { permitType: '1' }
  }),
  held({
    id: 'c',
    source: COMPLETIONS,
    event: 'certificate',
    field: 'date_issued',
    day: '2012-06-01',
    measure: 'frozen-report',
    values: { documentType: 'CFC' },
    figures: { homes: 12 }
  }),
  held({
    id: 'd',
    source: NEWCON,
    event: 'status',
    field: 'status_date',
    values: { status: 'unrelated' }
  })
];
const thing: ThingClaims = { key: KEY, subject: { type: 'permit', id: '201001010001' }, claims };
const noLots = new Map<string, LotOf>();
const history = resolveThing(thing, rules, noLots, new Map());
const items = thingItems(history, rules);
const eventItem = items.find((i) => i.event === 'history-event')!;
const figureItem = items.find((i) => i.event === 'history-figure')!;
const thingItem = items.find((i) => i.event === 'history-thing')!;
const swap = (id: string, change: Partial<DerivedItem>): DerivedItem[] =>
  items.map((i) => (i.id === id ? { ...i, ...change } : i));

describe('the fixture', () => {
  it('has an event item, a figure item and a thing item', () => {
    expect(eventItem).toBeDefined();
    expect(figureItem).toBeDefined();
    expect(thingItem.id).toBe(`thing#${KEY}`);
  });
});

describe('traceThing', () => {
  it('passes a sound history', () => {
    expect(traceThing(thing, items, rules)).toEqual([]);
  });

  it('names the thing when a day with no claim behind it is planted', () => {
    const planted = swap(eventItem.id, { when: { day: '2001-01-01' } });
    expect(traceThing(thing, planted, rules)).toEqual([
      {
        thing: KEY,
        item: eventItem.id,
        claim: eventItem.values.picked,
        why: "the day is not the picked claim's"
      }
    ]);
  });

  it('names an event whose picked claim is not in its from', () => {
    const planted = swap(eventItem.id, {
      from: eventItem.from.filter((c) => c !== eventItem.values.picked)
    });
    expect(traceThing(thing, planted, rules).map((u) => u.why)).toContain(WHY.pickedNotInFrom);
  });

  it('names a figure that equals no claim', () => {
    const planted = swap(figureItem.id, { figures: { value: 999 } });
    expect(traceThing(thing, planted, rules)).toEqual([
      {
        thing: KEY,
        item: figureItem.id,
        claim: figureItem.values.picked,
        why: "the value is not a figure of the picked claim's"
      }
    ]);
  });

  it('names an id in a from that is neither a claim of the thing nor an item', () => {
    const planted = swap(eventItem.id, { from: [...eventItem.from, 'nowhere'] });
    expect(traceThing(thing, planted, rules)).toEqual([
      { thing: KEY, item: eventItem.id, claim: 'nowhere', why: WHY.fromUnknown }
    ]);
  });

  it('names a claim neither used nor listed', () => {
    const listed = JSON.parse(thingItem.values['unused.speaks-to-no-event']) as string[];
    expect(listed).toEqual(['d']);
    const values = { ...thingItem.values };
    delete values['unused.speaks-to-no-event'];
    const planted = swap(thingItem.id, { values });
    expect(traceThing(thing, planted, rules)).toEqual([
      { thing: KEY, item: null, claim: 'd', why: WHY.neither }
    ]);
  });

  it('names a claim both used and listed unused', () => {
    const values = { ...thingItem.values, 'unused.placeholder': JSON.stringify(['a']) };
    const planted = swap(thingItem.id, { values });
    expect(traceThing(thing, planted, rules)).toEqual([
      { thing: KEY, item: thingItem.id, claim: 'a', why: WHY.both }
    ]);
  });

  it('names a claim listed under two reasons', () => {
    const values = { ...thingItem.values, 'unused.placeholder': JSON.stringify(['d']) };
    const planted = swap(thingItem.id, { values });
    expect(traceThing(thing, planted, rules).map((u) => u.why)).toEqual([WHY.listedTwice]);
  });

  it('names a reason outside the closed list', () => {
    const values = { ...thingItem.values, 'unused.made-up': JSON.stringify(['d']) };
    delete values['unused.speaks-to-no-event'];
    const planted = swap(thingItem.id, { values });
    expect(traceThing(thing, planted, rules)).toEqual([
      { thing: KEY, item: thingItem.id, claim: 'd', why: WHY.reasonUnknown }
    ]);
  });

  it('does not count a thing item from that names a claim also listed unused', () => {
    const only: ThingClaims = { ...thing, claims: [claims[3]] };
    const h = resolveThing(only, rules, noLots, new Map());
    const its = thingItems(h, rules);
    expect(its.find((i) => i.event === 'history-thing')!.from).toEqual(['d']);
    expect(traceThing(only, its, rules)).toEqual([]);
  });

  it('names a thing with no thing item', () => {
    expect(
      traceThing(
        thing,
        items.filter((i) => i.id !== thingItem.id),
        rules
      )
    ).toEqual([{ thing: KEY, item: null, claim: null, why: WHY.noThingItem }]);
  });
});

describe('traceProject', () => {
  const summary = (): ThingSummary => ({
    thing: thingItem,
    events: items.filter((i) => i.event === 'history-event'),
    figures: items.filter((i) => i.event === 'history-figure')
  });
  const things = new Map([[KEY, summary()]]);
  const project = (values: Record<string, string>, from: string[]): DerivedItem => ({
    id: 'history#project:p',
    about: { type: 'project', id: 'p' },
    event: 'history-project',
    when: null,
    rawWhen: null,
    implausible: null,
    link: null,
    origin: 'derived',
    rule: { id: 'history/project', version: 1 },
    figures: {},
    values,
    from
  });
  const first = `${eventItem.values.event} ${(eventItem.when as { day: string }).day}`;

  it('passes a project whose heard-of days are a member event', () => {
    const ok = project({ firstHeardOf: first, firstHeardOfBy: KEY }, [thingItem.id]);
    expect(traceProject(ok, things)).toEqual([]);
  });

  it("names a project's first heard of that is no member's day", () => {
    const bad = project(
      { firstHeardOf: `${eventItem.values.event} 1999-01-01`, firstHeardOfBy: KEY },
      [thingItem.id]
    );
    expect(traceProject(bad, things)).toEqual([
      { thing: 'project:p', item: 'history#project:p', claim: null, why: WHY.heardNotMember }
    ]);
  });

  it('names a from that is no thing item', () => {
    const bad = project({}, ['thing#permit:missing']);
    expect(traceProject(bad, things)).toEqual([
      {
        thing: 'project:p',
        item: 'history#project:p',
        claim: 'thing#permit:missing',
        why: WHY.fromUnknown
      }
    ]);
  });
});

describe('traceRecord', () => {
  const upper = (id: string, from: string[]): DerivedItem => ({
    id,
    about: { type: 'lot', id: id },
    event: 'history-site',
    when: null,
    rawWhen: null,
    implausible: null,
    link: null,
    origin: 'derived',
    rule: { id: 'history/site', version: 1 },
    figures: {},
    values: {},
    from
  });

  it('counts claims, used, unused and items by rule, with nothing unexplained', () => {
    const r = traceRecord({
      things: [{ t: thing, items }],
      upper: [upper('site#1', [thingItem.id, eventItem.id])],
      rules,
      leftOutFigures: new Map([['c', new Set(['homes'])]])
    });
    expect(r.unexplained).toEqual([]);
    expect(r.things).toBe(1);
    expect(r.claims).toBe(4);
    expect(r.used).toBe(3);
    expect(r.unused['speaks-to-no-event']).toBe(1);
    expect(r.items).toBe(items.length + 1);
    expect(r.itemsByRule['history/site']).toBe(1);
    expect(r.leftOutFigures).toBe(1);
  });

  it('reports a claim dropped silently as unexplained, counted by kind', () => {
    const values = { ...thingItem.values };
    delete values['unused.speaks-to-no-event'];
    const planted = swap(thingItem.id, { values });
    const r = traceRecord({ things: [{ t: thing, items: planted }], upper: [], rules });
    expect(r.unexplained).toEqual([{ thing: KEY, item: null, claim: 'd', why: WHY.neither }]);
    expect(r.unexplainedByKind[unexplainedKind(WHY.neither)]).toBe(1);
  });

  it('names an upper item whose from is neither a claim nor an item', () => {
    const r = traceRecord({
      things: [{ t: thing, items }],
      upper: [upper('site#1', ['thing#permit:missing'])],
      rules
    });
    expect(r.unexplained).toEqual([
      { thing: 'lot:site#1', item: 'site#1', claim: 'thing#permit:missing', why: WHY.fromUnknown }
    ]);
  });

  it('names a cycle among upper items', () => {
    const r = traceRecord({
      things: [{ t: thing, items }],
      upper: [upper('x', ['y']), upper('y', ['x'])],
      rules
    });
    expect(r.unexplained.map((u) => u.why)).toEqual([WHY.cycle]);
  });
});
