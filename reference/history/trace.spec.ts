import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Ground, ImageSource, Work } from '../imagery/files';
import type { Claim, DerivedItem, EventKind, Measure, When } from '../lib/claim';
import type { HeldClaim, ThingClaims } from './gather';
import type { LotOf } from './lot-hows';
import { resolveThing, thingItems } from './resolve';
import { readHistoryRules } from './rules';
import type { ThingSummary } from './projects';
import { sitesOf } from './site';
import type { SiteEvent } from './imagery';
import { checkClaim, documentClaim, readingClaim } from './imagery-fixture';
import { imageryItems } from './imagery-items';
import { traceImagery } from './imagery-trace';
import { imagerySiteInputs } from './things';
import { traceProject, traceRecord, traceSite, traceThing, unexplainedKind, WHY } from './trace';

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
    figures: { homes: 12, otherFigure: 99 }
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

  it('names a figure that takes another figure of the same claim', () => {
    const planted = swap(figureItem.id, { figures: { value: 99 } });
    expect(traceThing(thing, planted, rules)).toEqual([
      { thing: KEY, item: figureItem.id, claim: 'c', why: WHY.valueNotPicked }
    ]);
  });

  it("names a figure whose day is not its event's", () => {
    const planted = swap(figureItem.id, { when: { year: 1901 } });
    expect(traceThing(thing, planted, rules)).toEqual([
      { thing: KEY, item: figureItem.id, claim: 'c', why: WHY.figureWhenNotEvent }
    ]);
  });

  it('names a figure whose event item is not held', () => {
    const planted = swap(figureItem.id, {
      values: { ...figureItem.values, eventId: 'event#none' }
    });
    expect(traceThing(thing, planted, rules)).toEqual([
      { thing: KEY, item: figureItem.id, claim: 'event#none', why: WHY.fromUnknown }
    ]);
  });

  it("names an event or figure whose claimed list is not what its from's claims say", () => {
    const claimedOf = (i: DerivedItem) => JSON.parse(i.values.claimed) as Record<string, unknown>[];
    expect(claimedOf(eventItem)).toEqual(
      eventItem.from.map((id) => {
        const w = claims.find((c) => c.id === id)!.when;
        return { claim: id, ...(w ?? {}) };
      })
    );
    expect(claimedOf(figureItem)).toEqual([{ claim: 'c', value: 12 }]);
    const plant = (item: DerivedItem, claimed: unknown) =>
      traceThing(
        thing,
        swap(item.id, {
          values: { ...item.values, claimed: JSON.stringify(claimed) }
        }),
        rules
      );
    const fault = (item: DerivedItem, claim: string | null) => [
      { thing: KEY, item: item.id, claim, why: WHY.claimedDiffers }
    ];
    const moved = claimedOf(eventItem).map((c, i) => (i === 0 ? { ...c, day: '1999-01-01' } : c));
    expect(plant(eventItem, moved)).toEqual(fault(eventItem, eventItem.from[0]));
    const asYear = claimedOf(eventItem).map((c, i) =>
      i === 0 ? { claim: c.claim, year: Number(String(c.day).slice(0, 4)) } : c
    );
    expect(plant(eventItem, asYear)).toEqual(fault(eventItem, eventItem.from[0]));
    expect(plant(eventItem, [])).toEqual(fault(eventItem, null));
    expect(plant(figureItem, [{ claim: 'c', value: 13 }])).toEqual(fault(figureItem, 'c'));
    expect(plant(figureItem, [{ claim: 'c', value: 99 }])).toEqual(fault(figureItem, 'c'));
    expect(plant(figureItem, [{ claim: 'b', value: 12 }])).toEqual(fault(figureItem, 'b'));
    const { claimed: _dropped, ...without } = figureItem.values;
    expect(traceThing(thing, swap(figureItem.id, { values: without }), rules)).toEqual(
      fault(figureItem, null)
    );
  });

  it('names an event whose picked is not a claim of the thing', () => {
    const planted = swap(eventItem.id, { values: { ...eventItem.values, picked: 'zzz' } });
    expect(traceThing(thing, planted, rules)).toEqual([
      { thing: KEY, item: eventItem.id, claim: 'zzz', why: WHY.pickedNotClaim }
    ]);
  });

  it('names a claim that speaks to an event and is not in its from', () => {
    const extra = held({
      id: 'e',
      source: NEWCON,
      event: 'filed',
      field: 'filed_date',
      day: '2010-01-06',
      values: { permitType: '1' }
    });
    const more: ThingClaims = { ...thing, claims: [...claims, extra] };
    const values = { ...thingItem.values };
    values['unused.speaks-to-no-event'] = JSON.stringify(['d', 'e']);
    const planted = swap(thingItem.id, { values });
    const faults = traceThing(more, planted, rules);
    expect(faults).toContainEqual({
      thing: KEY,
      item: 'event#permit:201001010001:permit-filed',
      claim: 'e',
      why: WHY.speakerNotInFrom
    });
    expect(faults).toContainEqual({
      thing: KEY,
      item: thingItem.id,
      claim: 'e',
      why: WHY.listedButSpeaks
    });
  });

  it('names a claim listed as speaking to no event that speaks to a figure row', () => {
    const values = { ...thingItem.values, 'unused.speaks-to-no-event': JSON.stringify(['d', 'a']) };
    const planted = swap(thingItem.id, { values });
    expect(traceThing(thing, planted, rules).map((u) => u.why)).toContain(WHY.listedButSpeaks);
  });

  it('names a listed id that is no claim of the thing', () => {
    const values = { ...thingItem.values, 'unused.placeholder': JSON.stringify(['ghost']) };
    const planted = swap(thingItem.id, { values });
    expect(traceThing(thing, planted, rules)).toEqual([
      { thing: KEY, item: thingItem.id, claim: 'ghost', why: WHY.listedUnknown }
    ]);
  });

  it('names an id in a from that is neither a claim of the thing nor an item', () => {
    const claimed = [...JSON.parse(eventItem.values.claimed), { claim: 'nowhere' }];
    const planted = swap(eventItem.id, {
      from: [...eventItem.from, 'nowhere'],
      values: { ...eventItem.values, claimed: JSON.stringify(claimed) }
    });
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
    const values = { ...thingItem.values };
    values['unused.made-up'] = JSON.stringify(['d']);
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

describe("traceThing, the City's issued day standing in at authorised", () => {
  const firstDocument = held({
    id: 'f',
    source: NEWCON,
    event: 'first-construction-document',
    field: 'first_construction_document_date',
    day: '2010-09-20'
  });
  const withFirst: ThingClaims = { ...thing, claims: [...claims, firstDocument] };
  /** The table with every fallback flag dropped: a resolver that ignores the flag. */
  const noFlag = {
    ...rules,
    events: {
      ...rules.events,
      rows: rules.events.rows.map((r) => ({
        ...r,
        speaks: r.speaks.map((m) => {
          const copy: Record<string, unknown> = { ...m };
          delete copy.fallback;
          return copy as unknown as typeof m;
        })
      }))
    }
  };
  const itemsOf = (t: ThingClaims, r = rules) =>
    thingItems(resolveThing(t, r, noLots, new Map()), r);
  const authorised = (its: DerivedItem[]) =>
    its.find((i) => i.event === 'history-event' && i.values.event === 'authorised')!;

  it('passes an issued day standing in, used by both its events', () => {
    const e = authorised(items);
    expect(e.from).toEqual(['b']);
    expect(e.values.how).toBe('issued day standing in');
    expect(traceThing(thing, items, rules)).toEqual([]);
  });

  it("passes two desk extracts' issued days standing in together, both in from", () => {
    const second = held({
      id: 'b2',
      source: 'datasf-permits-cited',
      event: 'issued',
      field: 'issued_date',
      day: '2010-03-02',
      values: { permitType: '1' }
    });
    const two: ThingClaims = { ...thing, claims: [...claims, second] };
    const its = itemsOf(two);
    expect(authorised(its).from).toEqual(['b', 'b2']);
    expect(traceThing(two, its, rules)).toEqual([]);
  });

  it('passes an issued day standing aside for a first construction document', () => {
    const its = itemsOf(withFirst);
    expect(authorised(its).from).toEqual(['f']);
    expect(traceThing(withFirst, its, rules)).toEqual([]);
  });

  it('names an authorised event built by ignoring the flag', () => {
    const its = itemsOf(withFirst, noFlag);
    expect(authorised(its).from).toEqual(['f', 'b']);
    expect(traceThing(withFirst, its, rules)).toEqual([
      { thing: KEY, item: authorised(its).id, claim: 'b', why: WHY.fallbackInFrom }
    ]);
  });

  it('names an event a claim stands in for that does not say so, and one that says so wrongly', () => {
    const e = authorised(items);
    const values: Record<string, string> = { ...e.values };
    delete values.how;
    expect(traceThing(thing, swap(e.id, { values }), rules)).toEqual([
      { thing: KEY, item: e.id, claim: 'b', why: WHY.standInHow }
    ]);
    const its = itemsOf(withFirst);
    const first = authorised(its);
    const wrong = its.map((i) =>
      i.id === first.id ? { ...i, values: { ...i.values, how: 'issued day standing in' } } : i
    );
    expect(traceThing(withFirst, wrong, rules)).toEqual([
      { thing: KEY, item: first.id, claim: 'f', why: WHY.standInHow }
    ]);
  });

  it('names a claim listed as not needed that does not stand aside', () => {
    const values: Record<string, string> = {
      ...thingItem.values,
      'unused.fallback-not-needed': JSON.stringify(['d'])
    };
    delete values['unused.speaks-to-no-event'];
    expect(traceThing(thing, swap(thingItem.id, { values }), rules)).toEqual([
      { thing: KEY, item: thingItem.id, claim: 'd', why: WHY.fallbackUnfounded }
    ]);
  });
});

describe("traceThing, an approved record's close day standing in at entitlement-approved", () => {
  const CASE = 'case:2006.0358X';
  const close = held({
    id: 'close',
    source: 'datasf-planning-records',
    event: 'closed',
    field: 'close_date',
    day: '2006-06-15',
    measure: 'planning-cases',
    values: { status: 'Closed - Approved' }
  });
  const decided = held({
    id: 'decided',
    source: 'datasf-planning-projects',
    event: 'decided',
    field: 'project_decision_date',
    day: '2006-05-25',
    measure: 'planning-cases',
    values: { decision: 'Approved' }
  });
  const planningCase = (cs: HeldClaim[]): ThingClaims => ({
    key: CASE,
    subject: { type: 'case', id: '2006.0358X' },
    claims: cs
  });
  /** The table with the close-day speakers' fallback flag dropped: a resolver that ignores it. */
  const noFlag = {
    ...rules,
    events: {
      ...rules.events,
      rows: rules.events.rows.map((r) => ({
        ...r,
        speaks: r.speaks.map((m) => {
          const copy: Record<string, unknown> = { ...m };
          if (r.event === 'entitlement-approved') delete copy.fallback;
          return copy as unknown as typeof m;
        })
      }))
    }
  };
  const itemsOf = (t: ThingClaims, r = rules) =>
    thingItems(resolveThing(t, r, noLots, new Map()), r);
  const approved = (its: DerivedItem[]) =>
    its.find((i) => i.event === 'history-event' && i.values.event === 'entitlement-approved')!;

  it('passes a close day standing in, and one standing aside for a decision day', () => {
    const alone = planningCase([close]);
    const aloneItems = itemsOf(alone);
    expect(approved(aloneItems).values.how).toBe('closed day standing in');
    expect(traceThing(alone, aloneItems, rules)).toEqual([]);
    const both = planningCase([close, decided]);
    const bothItems = itemsOf(both);
    expect(approved(bothItems).from).toEqual(['decided']);
    expect(traceThing(both, bothItems, rules)).toEqual([]);
  });

  it('names an approval built by a resolver that ignores the flag', () => {
    const both = planningCase([close, decided]);
    const its = itemsOf(both, noFlag);
    expect(approved(its).from).toEqual(['decided', 'close']);
    expect(traceThing(both, its, rules)).toEqual([
      { thing: CASE, item: approved(its).id, claim: 'close', why: WHY.fallbackInFrom }
    ]);
  });

  it('names a close day standing in that does not say so', () => {
    const alone = planningCase([close]);
    const its = itemsOf(alone);
    const e = approved(its);
    const values: Record<string, string> = { ...e.values };
    delete values.how;
    expect(
      traceThing(
        alone,
        its.map((i) => (i.id === e.id ? { ...i, values } : i)),
        rules
      )
    ).toEqual([{ thing: CASE, item: e.id, claim: 'close', why: WHY.standInHow }]);
  });
});

describe('traceProject', () => {
  const summary = (): ThingSummary => ({
    thing: thingItem,
    events: items.filter((i) => i.event === 'history-event'),
    figures: items.filter((i) => i.event === 'history-figure')
  });
  const things = new Map([[KEY, summary()]]);
  const project = (
    values: Record<string, string>,
    from: string[],
    figures: Record<string, number> = { homesDelivered: 12 }
  ): DerivedItem => ({
    id: 'history#project:p',
    about: { type: 'project', id: 'p' },
    event: 'history-project',
    when: null,
    rawWhen: null,
    implausible: null,
    link: null,
    origin: 'derived',
    rule: { id: 'history/project', version: 1 },
    figures,
    values,
    from
  });
  const first = `${eventItem.values.event} ${(eventItem.when as { day: string }).day}`;
  const own = { thing: 'project:p', item: 'history#project:p' };

  it('passes a project whose heard-of days are a member event and whose lines are the sums', () => {
    const ok = project({ firstHeardOf: first, firstHeardOfBy: KEY }, [thingItem.id]);
    expect(traceProject(ok, things)).toEqual([]);
  });

  it("names a project's first heard of that is no member's day", () => {
    const bad = project(
      { firstHeardOf: `${eventItem.values.event} 1999-01-01`, firstHeardOfBy: KEY },
      [thingItem.id]
    );
    expect(traceProject(bad, things)).toEqual([{ ...own, claim: null, why: WHY.heardNotMember }]);
  });

  it('names a heard of by a thing that is no member of the project', () => {
    const other = new Map(things).set('permit:other', summary());
    const bad = project({ firstHeardOf: first, firstHeardOfBy: 'permit:other' }, [thingItem.id]);
    expect(traceProject(bad, other)).toEqual([{ ...own, claim: null, why: WHY.heardNotMember }]);
  });

  it('names a from that is no thing item', () => {
    const bad = project({}, ['thing#permit:missing'], {});
    expect(traceProject(bad, things)).toEqual([
      { ...own, claim: 'thing#permit:missing', why: WHY.fromUnknown }
    ]);
  });

  it('names a homes line with no member figure behind it', () => {
    const bad = project({}, [thingItem.id], { homesDelivered: 12, homesRemoved: 4 });
    expect(traceProject(bad, things)).toEqual([
      { ...own, claim: 'homesRemoved', why: WHY.lineNoMemberFigure }
    ]);
  });

  it('names a homes line that is not the sum of the member figures', () => {
    const bad = project({}, [thingItem.id], { homesDelivered: 13 });
    expect(traceProject(bad, things)).toEqual([
      { ...own, claim: 'homesDelivered', why: WHY.lineValueDiffers }
    ]);
  });

  it('names a homes line that is absent though a member has the figure', () => {
    const bad = project({}, [thingItem.id], {});
    expect(traceProject(bad, things)).toEqual([
      { ...own, claim: 'homesDelivered', why: WHY.lineAbsent }
    ]);
  });
});

describe('traceProject, homes delivered', () => {
  const at = (id: string, from: string[], extra: Partial<DerivedItem> = {}): DerivedItem => ({
    ...eventItem,
    id,
    from,
    ...extra
  });
  const certificate = (id: string, claim: string): DerivedItem =>
    at(id, [claim], { values: { ...eventItem.values, event: 'certificate', picked: claim } });
  const homes = (id: string, event: string, value: number): DerivedItem => ({
    ...figureItem,
    id,
    figures: { value },
    values: { ...figureItem.values, event: 'certificate', figure: 'homes', eventId: event }
  });
  // Five certificates of one building (160 Folsom's: 35, 12, 8, 10 and 1 homes), the last the
  // final certificate, and the first certificate's view of the 35 as a figure of its own.
  const ids = ['A', 'B', 'C', 'D', 'E'].map(
    (d, i) => `event#permit:1:certificate:2018-0${i + 1}-01:${d}`
  );
  const own = [35, 12, 8, 10, 1];
  const fiveCertificates: ThingSummary = {
    thing: thingItem,
    events: [
      ...ids.map((id, i) => certificate(id, `claim${i}`)),
      at('event#permit:1:final-certificate', ['claim4'], {
        values: { ...eventItem.values, event: 'final-certificate', picked: 'claim4' }
      })
    ],
    figures: [
      ...ids.map((id, i) => homes(`figure#${i}`, id, own[i])),
      {
        ...homes('figure#first', ids[0], 35),
        values: { ...figureItem.values, event: 'first-certificate', figure: 'homes' }
      }
    ]
  };
  const project = (value: number): DerivedItem => ({
    ...eventItem,
    id: 'history#project:p',
    about: { type: 'project', id: 'p' },
    event: 'history-project',
    when: null,
    figures: { homesDelivered: value },
    values: {},
    from: [thingItem.id]
  });
  const map = new Map([[KEY, fiveCertificates]]);
  const lineValueDiffers = () => [
    {
      thing: 'project:p',
      item: 'history#project:p',
      claim: 'homesDelivered',
      why: WHY.lineValueDiffers
    }
  ];

  it('passes the sum of the homes on every certificate, each once', () => {
    expect(traceProject(project(35 + 12 + 8 + 10 + 1), map)).toEqual([]);
  });

  it('names a project built by the old rule: the final certificate alone, or the first alone', () => {
    expect(traceProject(project(1), map)).toEqual(lineValueDiffers());
    expect(traceProject(project(35), map)).toEqual(lineValueDiffers());
  });

  it("names a project built without the State's row for a building with no City certificate homes", () => {
    const stateRow = (value: number): DerivedItem => ({
      ...figureItem,
      id: 'figure#state',
      figures: { value },
      values: {
        ...figureItem.values,
        event: 'first-certificate',
        figure: 'homes',
        picked: 'hcd-apr-table-a2#2019:permit:1:certificate'
      }
    });
    const stateOnly = new Map([[KEY, { ...fiveCertificates, events: [], figures: [stateRow(7)] }]]);
    expect(traceProject(project(7), stateOnly)).toEqual([]);
    expect(traceProject(project(0), stateOnly)).toEqual(lineValueDiffers());
    const bare = new Map([[KEY, { ...fiveCertificates, events: [], figures: [] }]]);
    expect(traceProject(project(7), bare)[0].why).toBe(WHY.lineNoMemberFigure);
    // A City certificate with homes wins: the State row is not added to it.
    const both = new Map([
      [KEY, { ...fiveCertificates, figures: [...fiveCertificates.figures, stateRow(99)] }]
    ]);
    expect(traceProject(project(66), both)).toEqual([]);
    const cityRow: ThingSummary = {
      ...fiveCertificates,
      events: [],
      figures: [
        { ...stateRow(9), values: { ...stateRow(9).values, picked: 'datasf-unit-completions#1:c' } }
      ]
    };
    expect(traceProject(project(9), new Map([[KEY, cityRow]]))[0].why).toBe(WHY.lineNoMemberFigure);
  });

  it('counts an undated certificate homes figure toward delivered, and it keeps the State row out', () => {
    const { eventId: _none, ...values } = figureItem.values;
    const undated: DerivedItem = {
      ...figureItem,
      id: 'figure#permit:1:certificate:homes',
      when: null,
      figures: { value: 5 },
      values: { ...values, event: 'certificate', figure: 'homes' }
    };
    const stateRow: DerivedItem = {
      ...undated,
      id: 'figure#state',
      figures: { value: 7 },
      values: {
        ...values,
        event: 'first-certificate',
        figure: 'homes',
        picked: 'hcd-apr-table-a2#2019:permit:1:certificate'
      }
    };
    const alone = new Map([
      [KEY, { ...fiveCertificates, events: [], figures: [undated, stateRow] }]
    ]);
    expect(traceProject(project(5), alone)).toEqual([]);
    const withFive = new Map([
      [KEY, { ...fiveCertificates, figures: [...fiveCertificates.figures, undated] }]
    ]);
    expect(traceProject(project(66 + 5), withFive)).toEqual([]);
  });

  it('names a line present for a building none of whose certificates has homes', () => {
    const bare = new Map([[KEY, { ...fiveCertificates, figures: [] }]]);
    expect(traceProject(project(66), bare)).toEqual([
      { ...lineValueDiffers()[0], why: WHY.lineNoMemberFigure }
    ]);
  });
});

describe('traceSite', () => {
  const events = new Map(items.filter((i) => i.event === 'history-event').map((i) => [i.id, i]));
  const site = (when: When, support = eventItem.values.support): DerivedItem => ({
    id: 'site#1',
    about: { type: 'lot', id: '1' },
    event: 'history-site',
    when: null,
    rawWhen: null,
    implausible: null,
    link: null,
    origin: 'derived',
    rule: { id: 'history/site', version: 1 },
    figures: {},
    values: {
      order: JSON.stringify([
        {
          key: KEY,
          kind: 'building',
          events: [{ id: eventItem.id, event: eventItem.values.event, when, support }]
        }
      ])
    },
    from: [thingItem.id, eventItem.id]
  });
  const own = { thing: 'lot:1', item: 'site#1' };
  const summaries = new Map<string, ThingSummary>([
    [
      KEY,
      {
        thing: thingItem,
        events: items.filter((i) => i.event === 'history-event'),
        figures: []
      }
    ]
  ]);

  it('passes a site whose events are the event items', () => {
    expect(traceSite(site(eventItem.when!), events, summaries)).toEqual([]);
  });

  it("names a site day that is not its event item's", () => {
    expect(traceSite(site({ day: '2001-01-01' }), events, summaries)).toEqual([
      { ...own, claim: eventItem.id, why: WHY.siteEventDiffers }
    ]);
  });

  it("names a site support that is not its event item's", () => {
    expect(traceSite(site(eventItem.when!, 'conflicting'), events, summaries)).toEqual([
      { ...own, claim: eventItem.id, why: WHY.siteEventDiffers }
    ]);
  });

  it('names a site event that no event item holds', () => {
    expect(traceSite(site(eventItem.when!), new Map(), summaries)).toEqual([
      { ...own, claim: eventItem.id, why: WHY.siteEventMissing }
    ]);
  });

  it('names a site event that is not in its from', () => {
    const bad = { ...site(eventItem.when!), from: [thingItem.id] };
    expect(traceSite(bad, events, summaries)).toEqual([
      { ...own, claim: eventItem.id, why: WHY.siteNotInFrom }
    ]);
  });
});

describe("traceSite, the lot's order by what happened on it", () => {
  /** A thing of the kind with event items of the given days, as the trace reads them. */
  const summary = (key: string, kind: string, dated: [string, When][]): ThingSummary => ({
    thing: {
      ...thingItem,
      id: `thing#${key}`,
      values: { ...thingItem.values, kind }
    },
    events: dated.map(([event, when]) => ({
      ...eventItem,
      id: `event#${key}:${event}`,
      when,
      values: { ...eventItem.values, event }
    })),
    figures: []
  });
  const DEMOLITION = 'permit:D1';
  const BUILDING = 'permit:B1';
  // 399 Fremont's shape: the building filed before the demolition completed, authorised after.
  const things = new Map<string, ThingSummary>([
    [
      DEMOLITION,
      summary(DEMOLITION, 'demolition', [
        ['permit-filed', { day: '2007-01-10' }],
        ['permit-completed', { day: '2008-11-24' }]
      ])
    ],
    [
      BUILDING,
      summary(BUILDING, 'building', [
        ['permit-filed', { day: '2006-05-16' }],
        ['authorised', { day: '2014-02-10' }]
      ])
    ]
  ]);
  const siteOf = (keys: string[]): DerivedItem => ({
    id: 'site#L',
    about: { type: 'lot', id: 'L' },
    event: 'history-site',
    when: null,
    rawWhen: null,
    implausible: null,
    link: null,
    origin: 'derived',
    rule: { id: 'history/site', version: 2 },
    figures: {},
    values: { order: JSON.stringify(keys.map((key) => ({ key, events: [] }))) },
    from: keys.map((k) => `thing#${k}`)
  });

  it('passes a demolition before the building begun after it, though the building was filed first', () => {
    expect(traceSite(siteOf([DEMOLITION, BUILDING]), new Map(), things)).toEqual([]);
  });

  it('names a site ordered by when each thing was first heard of', () => {
    expect(traceSite(siteOf([BUILDING, DEMOLITION]), new Map(), things)).toEqual([
      { thing: 'lot:L', item: 'site#L', claim: `thing#${DEMOLITION}`, why: WHY.siteOutOfOrder }
    ]);
  });

  it('agrees with the site the history writes for the same things', () => {
    const resolved = sitesOf([
      {
        entry: { kind: 'demolition', key: DEMOLITION, lots: ['L'] },
        events: things.get(DEMOLITION)!.events.map((e) => ({ event: e.values.event, when: e.when }))
      },
      {
        entry: { kind: 'building', key: BUILDING, lots: ['L'] },
        events: things.get(BUILDING)!.events.map((e) => ({ event: e.values.event, when: e.when }))
      }
    ] as never);
    const keys = resolved[0].things.map((t) => t.key);
    expect(keys).toEqual([DEMOLITION, BUILDING]);
    expect(traceSite(siteOf(keys), new Map(), things)).toEqual([]);
  });
});

describe('claims listed before coverage', () => {
  const inspection = held({
    id: 'i',
    source: 'datasf-inspections',
    event: 'inspection',
    field: 'scheduled_date',
    day: '2016-02-01',
    values: { code: '101', result: 'PASSED' }
  });
  const build = (filedDay: string): ThingClaims => ({
    ...thing,
    claims: [{ ...claims[0], when: { day: filedDay } }, inspection]
  });

  it('passes an on-site claim of a permit begun before the inspections record', () => {
    const t = build('2010-01-05');
    const its = thingItems(resolveThing(t, rules, noLots, new Map()), rules);
    const listed = JSON.parse(
      its.find((i) => i.event === 'history-thing')!.values['unused.before-coverage']
    );
    expect(listed).toEqual(['i']);
    expect(traceThing(t, its, rules)).toEqual([]);
  });

  it('names a claim listed before coverage of a permit begun after it', () => {
    const t = build('2016-01-05');
    const its = thingItems(resolveThing(t, rules, noLots, new Map()), rules);
    const planted = its.map((i) =>
      i.event === 'history-thing'
        ? { ...i, values: { ...i.values, 'unused.before-coverage': JSON.stringify(['i']) } }
        : i
    );
    expect(traceThing(t, planted, rules)).toContainEqual({
      thing: KEY,
      item: `thing#${KEY}`,
      claim: 'i',
      why: WHY.coverageUnfounded
    });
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

  it('finds a newStructure value that differs from its answer and the bar', () => {
    const answer: DerivedItem = {
      ...upper(`new-structure#${KEY}`, ['a']),
      about: thing.subject,
      event: 'judgment',
      when: { day: '2026-12-15' },
      figures: { newStructure: 0.85 },
      values: { state: 'h' },
      rule: { id: 'history/new-structure', version: 1 }
    };
    const marked = (values: Record<string, string>): DerivedItem[] =>
      swap(thingItem.id, { values: { ...thingItem.values, ...values } });
    const faults = (its: DerivedItem[], bar: number | null, answered = true) =>
      traceRecord({
        things: [{ t: thing, items: its }],
        upper: [],
        rules,
        newStructure: { answers: new Map(answered ? [[KEY, answer]] : []), bar }
      }).unexplained;
    const fault = { thing: KEY, item: thingItem.id, claim: null, why: WHY.newStructureDiffers };
    const sound = { newStructureChance: '0.85', newStructure: 'yes', newStructureBy: 'bar' };
    expect(faults(marked(sound), 0.8)).toEqual([]);
    expect(faults(marked({ ...sound, newStructure: 'no' }), 0.8)).toEqual([fault]);
    expect(faults(marked(sound), 0.9)).toEqual([fault]);
    expect(faults(marked(sound), null)).toEqual([fault]);
    expect(faults(marked({ ...sound, newStructureChance: '0.5' }), 0.8)).toEqual([fault]);
    expect(faults(items, 0.8)).toEqual([fault]);
    expect(faults(marked(sound), 0.8, false)).toEqual([fault]);
    expect(faults(items, 0.8, false)).toEqual([]);
    expect(faults(marked({ ...sound, newStructureBy: 'hand-read' }), 0.8)).toEqual([fault]);
    expect(faults(marked({ newStructureChance: '0.85', newStructure: 'yes' }), 0.8)).toEqual([
      fault
    ]);
  });

  it('holds a hand-read alteration to its reading, an unsure one to the bar', () => {
    const answer: DerivedItem = {
      ...upper(`new-structure#${KEY}`, ['a']),
      about: thing.subject,
      event: 'judgment',
      when: { day: '2026-12-15' },
      figures: { newStructure: 0.85 },
      values: { state: 'h' },
      rule: { id: 'history/new-structure', version: 1 }
    };
    const marked = (values: Record<string, string>): DerivedItem[] =>
      swap(thingItem.id, { values: { ...thingItem.values, ...values } });
    const faults = (its: DerivedItem[], hand: 'yes' | 'no' | 'unsure', answered = true) =>
      traceRecord({
        things: [{ t: thing, items: its }],
        upper: [],
        rules,
        newStructure: {
          answers: new Map(answered ? [[KEY, answer]] : []),
          bar: 0.8,
          hand: new Map([[KEY, hand]])
        }
      }).unexplained;
    const fault = { thing: KEY, item: thingItem.id, claim: null, why: WHY.newStructureDiffers };
    const chance = { newStructureChance: '0.85' };
    const byHand = (newStructure: string) => ({ newStructure, newStructureBy: 'hand-read' });
    const byBar = (newStructure: string) => ({ newStructure, newStructureBy: 'bar' });
    expect(faults(marked({ ...chance, ...byHand('no') }), 'no')).toEqual([]);
    // The bar would draw it new: against the reading it is a fault.
    expect(faults(marked({ ...chance, ...byBar('yes') }), 'no')).toEqual([fault]);
    expect(faults(marked({ ...chance, ...byHand('yes') }), 'no')).toEqual([fault]);
    expect(faults(marked({ ...chance, ...byHand('yes') }), 'yes')).toEqual([]);
    expect(faults(marked({ ...chance, ...byBar('yes') }), 'unsure')).toEqual([]);
    expect(faults(marked({ ...chance, ...byHand('yes') }), 'unsure')).toEqual([fault]);
    // No answer: the reading alone, with no chance.
    expect(faults(marked(byHand('no')), 'no', false)).toEqual([]);
    expect(faults(marked({ ...chance, ...byHand('no') }), 'no', false)).toEqual([fault]);
    expect(faults(items, 'no', false)).toEqual([fault]);
    expect(faults(items, 'unsure', false)).toEqual([]);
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

  it('traces a project and a site item the record holds', () => {
    const site = upper('site#1', [thingItem.id, eventItem.id]);
    site.values = {
      order: JSON.stringify([
        {
          key: KEY,
          kind: 'building',
          events: [
            {
              id: eventItem.id,
              event: 'permit-filed',
              when: { day: '1999-01-01' },
              support: 'single'
            }
          ]
        }
      ])
    };
    const project = {
      ...upper('history#p', [thingItem.id]),
      event: 'history-project' as const,
      figures: { homesRemoved: 3 }
    };
    const r = traceRecord({ things: [{ t: thing, items }], upper: [site, project], rules });
    expect(r.unexplainedByKind.siteEventDiffers).toBe(1);
    expect(r.unexplainedByKind.lineNoMemberFigure).toBe(1);
    expect(r.unexplainedByKind.lineAbsent).toBe(1);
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

describe('traceImagery', () => {
  const SITE = '0001001';
  const P = '201901010001';
  const reading = (n: number, when: string, ground: Ground, work: Work) =>
    readingClaim({ site: SITE, n, when, ground, work, siteBuildings: [P] });
  const imageryClaims: Claim[] = [
    reading(0, '2016-06-01', 'overgrown', 'not-seen'),
    reading(1, '2018-06-01', 'bare', 'not-seen'),
    reading(2, '2020-06-01', 'structure-unfinished', 'seen'),
    reading(3, '2022-06-01', 'finished-building', 'not-seen')
  ];
  const [r0, r1, , r3] = imageryClaims.map((c) => c.id);
  const made = () => {
    const { sites } = imagerySiteInputs(imageryClaims);
    return imageryItems({ sites, histories: new Map(), table: rules.imagery });
  };
  const trace = (o: {
    claims?: Claim[];
    siteItems?: DerivedItem[];
    eventItems?: DerivedItem[];
  }) => {
    const m = made();
    return traceImagery({
      claims: o.claims ?? imageryClaims,
      siteItems: o.siteItems ?? m.siteItems,
      eventItems: o.eventItems ?? m.eventItems
    });
  };
  const eventItem = (items: DerivedItem[], event: string) =>
    items.find((i) => i.values.event === event)!;
  const whys = (found: { why: string }[]) => found.map((u) => unexplainedKind(u.why));

  it('passes the items imageryItems makes of the claims', () => {
    const m = made();
    expect(m.eventItems.map((i) => i.values.event)).toEqual([
      'site-cleared',
      'work-seen',
      'structure-seen',
      'finished-seen'
    ]);
    expect(trace({})).toEqual([]);
  });

  it("finds an image event whose later end is not its reading's day", () => {
    const m = made();
    const moved = m.eventItems.map((i) =>
      i.values.event === 'work-seen'
        ? { ...i, when: { day: '2020-07-01' }, rawWhen: '2020-07-01' }
        : i
    );
    const found = trace({ eventItems: moved });
    expect(whys(found)).toEqual(['imageryEndNotReading']);
    expect(found[0].item).toBe(eventItem(m.eventItems, 'work-seen').id);
  });

  it('finds an image event whose ends are out of order', () => {
    const m = made();
    const swap = (e: { event: string; by: string; after: string | null }) =>
      e.event === 'site-cleared' ? { ...e, after: r3 } : e;
    const site = m.siteItems[0];
    const events = JSON.parse(site.values.events) as {
      event: string;
      by: string;
      after: string | null;
    }[];
    const siteItems = [
      { ...site, values: { ...site.values, events: JSON.stringify(events.map(swap)) } }
    ];
    const eventItems = m.eventItems.map((i) =>
      i.values.event === 'site-cleared'
        ? { ...i, from: [r1, r3], values: { ...i.values, after: '2022-06-01' } }
        : i
    );
    const found = trace({ siteItems, eventItems });
    expect(whys(found)).toEqual(['imageryEndsOutOfOrder']);
    expect(found[0]).toMatchObject({ item: `imagery#${SITE}`, claim: r3 });
  });

  it('finds a reading in no site item, and a check in two', () => {
    const stray = readingClaim({
      site: '0002001',
      n: 0,
      when: '2018-06-01',
      ground: 'bare',
      work: 'not-seen'
    });
    const check = checkClaim({ thing: `permit:${P}`, verdict: 'complete', lots: [SITE] });
    const m = made();
    const site = m.siteItems[0];
    const twice = [
      { ...site, from: [...site.from, check.id] },
      { ...site, id: 'imagery#0001002', about: { type: 'lot' as const, id: '0001002' } }
    ];
    twice[1] = { ...twice[1], from: [check.id], values: { ...site.values, events: '[]' } };
    const found = trace({ claims: [...imageryClaims, stray, check], siteItems: twice });
    expect(found).toContainEqual({
      thing: 'lot:0002001',
      item: null,
      claim: stray.id,
      why: WHY.imageryReadingUnplaced
    });
    expect(found.filter((u) => u.claim === check.id).map((u) => u.why)).toEqual([
      WHY.imageryReadingUnplaced
    ]);
  });

  it('finds an image event its site item does not list, or for a building not its own', () => {
    const m = made();
    const cleared = eventItem(m.eventItems, 'site-cleared');
    const stopped = {
      ...cleared,
      id: `${cleared.id}-x`,
      values: { ...cleared.values, event: 'work-stopped' }
    };
    const elsewhere = {
      ...cleared,
      id: 'imagery-event#permit:209901010009:site-cleared:2018-06-01',
      about: { type: 'permit' as const, id: '209901010009' }
    };
    const found = trace({ eventItems: [...m.eventItems, stopped, elsewhere] });
    expect(found.map((u) => [u.item, unexplainedKind(u.why)])).toEqual([
      [stopped.id, 'imageryEventUnlisted'],
      [elsewhere.id, 'imageryEventUnlisted']
    ]);
  });

  it('finds a site-cleared event whose later image is not bare', () => {
    const changed = imageryClaims.map((c) =>
      c.id === r1 ? { ...c, values: { ...c.values, ground: 'cannot-tell' } } : c
    );
    expect(trace({ claims: changed })).toEqual([
      { thing: `lot:${SITE}`, item: `imagery#${SITE}`, claim: r1, why: WHY.imageryByDisagrees }
    ]);
    expect(r0).not.toBe(r1);
  });
});

describe('traceImagery, more cases', () => {
  const A = '201901010001';
  const B = '201902020002';
  type R = [string, Ground, Work, { source?: ImageSource; buildings?: string[] }?];
  const claimsOf = (site: string, buildings: string[], rows: R[]): Claim[] =>
    rows.map(([when, ground, work, extra], n) =>
      readingClaim({ site, n, when, ground, work, siteBuildings: buildings, ...extra })
    );
  const itemsOf = (claims: Claim[]) =>
    imageryItems({
      sites: imagerySiteInputs(claims).sites,
      histories: new Map(),
      table: rules.imagery
    });
  const traced = (
    claims: Claim[],
    o: { siteItems?: DerivedItem[]; eventItems?: DerivedItem[] } = {}
  ) => {
    const m = itemsOf(claims);
    return traceImagery({
      claims,
      siteItems: o.siteItems ?? m.siteItems,
      eventItems: o.eventItems ?? m.eventItems
    });
  };
  const kinds = (found: { why: string }[]) => found.map((u) => unexplainedKind(u.why));

  it('passes a site whose building stands elsewhere, and finds an event item given to it', () => {
    const elsewhere = [{ building: A, why: 'filed on the parent lot 0001000' }];
    const claims = (
      [
        ['2016-06-01', 'overgrown', 'not-seen'],
        ['2018-06-01', 'bare', 'seen'],
        ['2020-06-01', 'structure-unfinished', 'seen']
      ] as R[]
    ).map(([when, ground, work], n) =>
      readingClaim({ site: '0001001', n, when, ground, work, siteBuildings: [A, B], elsewhere })
    );
    const { sites } = imagerySiteInputs(claims);
    expect(sites[0].elsewhere).toEqual([{ building: `permit:${A}`, why: elsewhere[0].why }]);
    const m = itemsOf(claims);
    expect(m.eventItems.some((i) => i.about.id === A)).toBe(false);
    expect(m.eventItems.some((i) => i.about.id === B)).toBe(true);
    expect(traced(claims)).toEqual([]);
    const forged = m.eventItems
      .filter((i) => i.about.id === B)
      .map((i) => ({ ...i, id: i.id.replace(B, A), about: { ...i.about, id: A } }));
    expect(kinds(traced(claims, { eventItems: [...m.eventItems, ...forged] }))).toContain(
      'imageryEventUnlisted'
    );
  });

  it('passes ranges from a month or a year to a later image, and no range within one', () => {
    for (const when of ['2021-05', '2021']) {
      const claims = claimsOf(
        '0001001',
        [A],
        [
          ['2019', 'overgrown', 'not-seen', { source: 'google-earth' }],
          [when, 'bare', 'not-seen', { source: 'google-earth' }],
          [when, 'structure-unfinished', 'seen', { source: 'street-view' }],
          ['2022-06-01', 'finished-building', 'not-seen']
        ]
      );
      expect(itemsOf(claims).eventItems.length).toBeGreaterThan(0);
      expect(traced(claims)).toEqual([]);
    }
  });

  it('passes a site of two whose whole-site and named readings share an image', () => {
    const claims = claimsOf(
      '0001001',
      [A, B],
      [
        ['2018-06-01', 'bare', 'not-seen'],
        ['2020-06-01', 'bare', 'not-seen'],
        ['2020-06-01', 'structure-unfinished', 'seen', { buildings: [A] }],
        ['2022-06-01', 'finished-building', 'not-seen', { buildings: [A] }]
      ]
    );
    expect(traced(claims)).toEqual([]);
  });

  it('passes merged events of a site of two, a site with no building, and stated events', () => {
    const merged = claimsOf(
      '0001001',
      [A, B],
      [
        ['2016-06-01', 'overgrown', 'not-seen'],
        ['2018-06-01', 'bare', 'not-seen'],
        ['2019-06-01', 'bare', 'seen'],
        ['2020-06-01', 'bare', 'not-seen'],
        ['2021-06-01', 'bare', 'not-seen']
      ]
    );
    const site = JSON.parse(itemsOf(merged).siteItems[0].values.events) as SiteEvent[];
    expect(site.find((e) => e.event === 'work-stopped')?.buildings).toBeNull();
    expect(traced(merged)).toEqual([]);
    const bare = claimsOf(
      '0002001',
      [],
      [
        ['2016-06-01', 'overgrown', 'not-seen'],
        ['2018-06-01', 'bare', 'not-seen'],
        ['2020-06', 'finished-building', 'not-seen', { source: 'street-view' }]
      ]
    );
    const stated = [
      documentClaim({ site: '0002001', n: 0, when: '2019-02', stated: 'ground-broken' }),
      documentClaim({ site: '0003001', n: 0, when: '2019-02-01', stated: 'paused', buildings: [A] })
    ];
    const all = [...bare, ...stated];
    expect(itemsOf(all).siteItems.map((s) => s.id)).toEqual(['imagery#0002001', 'imagery#0003001']);
    expect(traced(all)).toEqual([]);
  });

  it('finds a stated event its document does not state, and ends of one date', () => {
    const claims = [
      documentClaim({ site: '0003001', n: 0, when: '2019-02-01', stated: 'paused', buildings: [A] })
    ];
    const changed = claims.map((c) => ({ ...c, values: { ...c.values, stated: 'resumed' } }));
    const m = itemsOf(claims);
    expect(kinds(traceImagery({ claims: changed, ...m }))).toEqual(['imageryByDisagrees']);

    const same = claimsOf(
      '0001001',
      [A],
      [
        ['2020-06-01', 'bare', 'not-seen', { source: 'google-earth' }],
        ['2020-06-01', 'structure-unfinished', 'seen', { source: 'street-view' }]
      ]
    );
    const made = itemsOf(same);
    const site = made.siteItems[0];
    const events = (JSON.parse(site.values.events) as SiteEvent[]).map((e) =>
      e.event === 'structure-seen' ? { ...e, after: same[0].id } : e
    );
    const items = made.eventItems.map((i) =>
      i.values.event === 'structure-seen'
        ? { ...i, from: [same[1].id, same[0].id], values: { ...i.values, after: '2020-06-01' } }
        : i
    );
    const found = traceImagery({
      claims: same,
      siteItems: [{ ...site, values: { ...site.values, events: JSON.stringify(events) } }],
      eventItems: items
    });
    expect(kinds(found)).toEqual(['imageryEndsOutOfOrder']);
  });

  it("finds a reading in another site's item, and a check on a site's lots in none", () => {
    const one = claimsOf('0001001', [A], [['2018-06-01', 'bare', 'not-seen']]);
    const other = claimsOf('0002001', [], [['2018-06-01', 'bare', 'not-seen']]);
    const check = checkClaim({ thing: `permit:${A}`, verdict: 'dead', lots: ['0001001'] });
    const m = itemsOf([...one, ...other, check]);
    const [first, second] = m.siteItems;
    const moved = [
      { ...first, from: [one[0].id, other[0].id] },
      { ...second, from: [] }
    ];
    const found = traceImagery({
      claims: [...one, ...other, check],
      siteItems: moved,
      eventItems: []
    });
    expect(found.map((u) => [u.claim, unexplainedKind(u.why)])).toEqual([
      [other[0].id, 'imageryReadingUnplaced'],
      [check.id, 'imageryReadingUnplaced']
    ]);
  });

  it('holds noWorkSeenBefore to the readings before a stop, both ways', () => {
    const cleared = claimsOf(
      '0001001',
      [A],
      [
        ['2016-06-01', 'old-building', 'not-seen'],
        ['2018-06-01', 'bare', 'not-seen'],
        ['2020-06-01', 'bare', 'not-seen']
      ]
    );
    const m = itemsOf(cleared);
    const stopItem = m.eventItems.find((i) => i.values.event === 'work-stopped')!;
    expect(stopItem.values.noWorkSeenBefore).toBe('true');
    expect(traced(cleared)).toEqual([]);
    const strip = (site: DerivedItem): DerivedItem => ({
      ...site,
      values: {
        ...site.values,
        events: JSON.stringify(
          (JSON.parse(site.values.events) as Record<string, unknown>[]).map(
            ({ noWorkSeenBefore: _, ...e }) => e
          )
        )
      }
    });
    expect(kinds(traced(cleared, { siteItems: m.siteItems.map(strip) }))).toContain(
      'imageryStopFlagDiffers'
    );
    const { noWorkSeenBefore: _, ...unflagged } = stopItem.values;
    const items = m.eventItems.map((i) => (i === stopItem ? { ...i, values: unflagged } : i));
    expect(kinds(traced(cleared, { eventItems: items }))).toEqual(['imageryStopFlagDiffers']);

    const worked = claimsOf(
      '0001001',
      [A],
      [
        ['2016-06-01', 'overgrown', 'not-seen'],
        ['2018-06-01', 'bare', 'seen'],
        ['2020-06-01', 'bare', 'not-seen'],
        ['2022-06-01', 'bare', 'not-seen']
      ]
    );
    const w = itemsOf(worked);
    expect(traced(worked)).toEqual([]);
    const flag = (site: DerivedItem): DerivedItem => ({
      ...site,
      values: {
        ...site.values,
        events: JSON.stringify(
          (JSON.parse(site.values.events) as { event: string }[]).map((e) =>
            e.event === 'work-stopped' ? { ...e, noWorkSeenBefore: true } : e
          )
        )
      }
    });
    expect(kinds(traced(worked, { siteItems: w.siteItems.map(flag) }))).toContain(
      'imageryStopFlagDiffers'
    );
  });

  it('holds a stop to an idle later image: work not seen, never a satellite pass', () => {
    const rows: R[] = [
      ['2016-06-01', 'overgrown', 'not-seen'],
      ['2018-06-01', 'bare', 'not-seen'],
      ['2019-06-01', 'bare', 'seen'],
      ['2020-06-01', 'bare', 'not-seen'],
      ['2021-06-01', 'bare', 'not-seen']
    ];
    const claims = claimsOf('0001001', [A], rows);
    const m = itemsOf(claims);
    const stop = m.eventItems.find((i) => i.values.event === 'work-stopped')!;
    const by = stop.from[0];
    const as = (values: Record<string, string>) =>
      traceImagery({
        claims: claims.map((c) => (c.id === by ? { ...c, values: { ...c.values, ...values } } : c)),
        ...m
      });
    expect(as({})).toEqual([]);
    expect(kinds(as({ ground: 'old-building' }))).toEqual(['imageryByDisagrees']);
    expect(kinds(as({ source: 'sentinel-2', work: 'cannot-tell' }))).toEqual([
      'imageryByDisagrees'
    ]);
    expect(kinds(as({ source: 'sentinel-2', work: 'cannot-tell', ground: 'overgrown' }))).toEqual([
      'imageryByDisagrees'
    ]);
  });

  it('finds a named structure with no event item, two items of one id, and a from of three', () => {
    const claims = claimsOf(
      '0001001',
      [A, B],
      [
        ['2018-06-01', 'bare', 'not-seen'],
        ['2020-06-01', 'structure-unfinished', 'seen', { buildings: [A] }]
      ]
    );
    const m = itemsOf(claims);
    const structure = m.eventItems.find((i) => i.values.event === 'structure-seen')!;
    const without = m.eventItems.filter((i) => i !== structure);
    expect(kinds(traceImagery({ claims, siteItems: m.siteItems, eventItems: without }))).toEqual([
      'imageryEventUnlisted'
    ]);
    const twice = [...m.eventItems, structure];
    expect(kinds(traceImagery({ claims, siteItems: m.siteItems, eventItems: twice }))).toEqual([
      'imageryEventUnlisted'
    ]);
    const three = m.eventItems.map((i) =>
      i === structure ? { ...i, from: [...i.from, claims[0].id] } : i
    );
    // The item is not the event's, and the event then has no item of its building.
    const found = traceImagery({ claims, siteItems: m.siteItems, eventItems: three });
    expect(found.map((u) => [u.item, unexplainedKind(u.why)])).toEqual([
      [structure.id, 'imageryEventUnlisted'],
      [m.siteItems[0].id, 'imageryEventUnlisted']
    ]);
  });
});

describe('traceImagery against the rules, on generated sites', () => {
  /** A small fixed-seed generator: the same seed gives the same sites. */
  function generator(seed: number) {
    let state = seed >>> 0;
    const next = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)];
    return { next, pick };
  }
  const GROUNDS: Ground[] = [
    'old-building',
    'overgrown',
    'bare',
    'structure-unfinished',
    'finished-building',
    'cannot-tell'
  ];
  const SOURCES: ImageSource[] = ['naip', 'google-earth', 'street-view', 'sentinel-2'];
  const PERMITS = ['201901010001', '201902020002'];

  it('finds no fault in the items the rules make of 300 generated sites', () => {
    const { next, pick } = generator(20261215);
    const faults: string[] = [];
    let events = 0;
    for (let i = 0; i < 300; i++) {
      const site = String(1001001 + i).padStart(7, '0');
      const buildings = PERMITS.slice(0, i % 3);
      const named: (string[] | undefined)[] = [
        undefined,
        ...buildings.map((b) => [b]),
        ...(buildings.length > 1 ? [buildings] : [])
      ];
      const claims: Claim[] = [];
      const count = 2 + Math.floor(next() * 8);
      for (let n = 0; n < count; n++) {
        const year = 2014 + Math.floor(next() * 4) * 2 + Math.floor(next() * 2);
        const month = String(1 + Math.floor(next() * 12)).padStart(2, '0');
        const day = pick(['01', '15', '28']);
        const form = next();
        const when =
          form < 0.7 ? `${year}-${month}-${day}` : form < 0.9 ? `${year}-${month}` : String(year);
        const source = pick(SOURCES);
        const work: Work =
          source === 'sentinel-2'
            ? pick(['not-seen', 'cannot-tell'] as const)
            : pick(['seen', 'not-seen', 'cannot-tell'] as const);
        claims.push(
          readingClaim({
            site,
            n,
            when,
            ground: pick(GROUNDS),
            work,
            source,
            siteBuildings: buildings,
            buildings: pick(named)
          })
        );
      }
      if (next() < 0.2)
        claims.push(
          documentClaim({
            site,
            n: 0,
            when: `${2016 + Math.floor(next() * 8)}-06`,
            stated: pick(['ground-broken', 'paused', 'resumed'] as const),
            buildings: pick(named)
          })
        );
      const m = imageryItems({
        sites: imagerySiteInputs(claims).sites,
        histories: new Map(),
        table: rules.imagery
      });
      events += m.eventItems.length;
      for (const u of traceImagery({ claims, ...m }))
        faults.push(`${site} ${u.item} ${u.claim} ${u.why}`);
    }
    expect(faults).toEqual([]);
    expect(events).toBeGreaterThan(300);
  });
});
