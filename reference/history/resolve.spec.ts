import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evidenceSchema } from '../lib/claim';
import { readHistoryRules } from './rules';
import { resolveThing, thingItems } from './resolve';
import type { LotOf } from './lot-hows';
import type { HeldClaim, ThingClaims } from './gather';

const thingOf = (
  type: 'permit',
  id: string,
  specs: (Partial<HeldClaim> &
    Pick<HeldClaim, 'id' | 'source' | 'event' | 'field'> & { day?: string })[]
): ThingClaims => ({
  key: `${type}:${id}`,
  subject: { type, id },
  claims: specs.map((s) => ({
    measure: 'permit-desk' as const,
    when: s.day ? { day: s.day } : null,
    implausible: null,
    figures: {},
    values: {},
    link: null,
    ...s
  }))
});
const rules = readHistoryRules(resolve(import.meta.dirname, '../..'));
const NEWCON = 'datasf-permits-newcon';
const lots = new Map<string, LotOf>([['3740035', { current: '3740035', how: 'active' }]]);

const t = thingOf('permit', '202001010001', [
  {
    id: 'f',
    source: NEWCON,
    event: 'filed',
    field: 'filed_date',
    day: '2020-01-05',
    values: { permitType: '1' }
  },
  { id: 'i', source: NEWCON, event: 'issued', field: 'issued_date', day: '2020-02-02' },
  {
    id: 's',
    source: NEWCON,
    event: 'status',
    field: 'status_date',
    day: '2020-02-02',
    figures: { proposedHomes: 12 },
    values: { status: 'issued' }
  },
  {
    id: 'l',
    source: NEWCON,
    event: 'link',
    field: 'block_lot',
    link: { type: 'lot', id: '3740035' }
  },
  {
    id: 'x',
    source: NEWCON,
    event: 'activity',
    field: 'last_permit_activity_date',
    day: '2021-01-01'
  }
]);

describe('the items of a thing', () => {
  it('writes items that pass the claim form, one id each', () => {
    const items = thingItems(resolveThing(t, rules, lots, new Map()), rules);
    expect(items.length).toBeGreaterThan(2);
    for (const i of items) expect(evidenceSchema.safeParse(i).success).toBe(true);
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
  });

  it('writes the thing item with its kind, state, lots and unused claims', () => {
    const items = thingItems(resolveThing(t, rules, lots, new Map()), rules);
    const item = items.find((i) => i.event === 'history-thing')!;
    expect(item).toMatchObject({
      id: 'thing#permit:202001010001',
      about: { type: 'permit', id: '202001010001' },
      when: null,
      rule: { id: 'history/thing', version: 1 },
      from: ['l'],
      values: {
        kind: 'building',
        state: 'open',
        lots: '3740035',
        firstHeardOf: 'permit-filed 2020-01-05',
        lastHeardOf: 'permit-issued 2020-02-02',
        'unused.speaks-to-no-event': '["x"]'
      }
    });
  });

  it('writes event items with the pick, support and ways of measuring', () => {
    const items = thingItems(resolveThing(t, rules, lots, new Map()), rules);
    const event = items.find(
      (i) => i.event === 'history-event' && i.values.event === 'permit-filed'
    )!;
    expect(event).toMatchObject({
      id: 'event#permit:202001010001:permit-filed',
      when: { day: '2020-01-05' },
      figures: {},
      values: { event: 'permit-filed', support: 'single', measures: 'permit-desk', picked: 'f' },
      from: ['f']
    });
  });

  it('writes a figure item under its event name', () => {
    const items = thingItems(resolveThing(t, rules, lots, new Map()), rules);
    const figure = items.find((i) => i.event === 'history-figure')!;
    expect(figure).toMatchObject({
      figures: { value: 12 },
      values: { event: 'permit-issued', figure: 'homesPermitted', picked: 's' },
      from: ['s']
    });
  });

  it("writes on each event and figure item what each claim of its from said, in the from's order", () => {
    const items = thingItems(resolveThing(t, rules, lots, new Map()), rules);
    const filed = items.find((i) => i.id === 'event#permit:202001010001:permit-filed')!;
    expect(filed.values.claimed).toBe('[{"claim":"f","day":"2020-01-05"}]');
    const figure = items.find((i) => i.event === 'history-figure')!;
    expect(figure.values.claimed).toBe('[{"claim":"s","value":12}]');
    // An undated claim that speaks to the event is in the from with no day; a year stays a year.
    const more = thingOf('permit', '202001010003', [
      {
        id: 'f',
        source: NEWCON,
        event: 'filed',
        field: 'filed_date',
        day: '2020-01-05',
        values: { permitType: '1' }
      },
      { id: 'g', source: NEWCON, event: 'filed', field: 'filed_date', values: { permitType: '1' } },
      {
        id: 'h',
        source: NEWCON,
        event: 'filed',
        field: 'filed_date',
        when: { year: 2021 },
        values: { permitType: '1' }
      }
    ]);
    const event = thingItems(resolveThing(more, rules, lots, new Map()), rules).find(
      (i) => i.id === 'event#permit:202001010003:permit-filed'
    )!;
    expect(event.from).toEqual(['f', 'g', 'h']);
    expect(event.values.claimed).toBe(
      '[{"claim":"f","day":"2020-01-05"},{"claim":"g"},{"claim":"h","year":2021}]'
    );
  });

  it('writes no event item for an absent event', () => {
    const items = thingItems(resolveThing(t, rules, lots, new Map()), rules);
    const names = items.filter((i) => i.event === 'history-event').map((i) => i.values.event);
    // No certificate, completion or ending is claimed; the issued day stands in as authorised.
    expect(names.sort()).toEqual(['authorised', 'permit-filed', 'permit-issued']);
  });

  it('writes only the thing item for an unresolved thing', () => {
    const sign = thingOf('permit', '202001010002', [
      {
        id: 'a',
        source: 'datasf-permits-cited',
        event: 'filed',
        field: 'filed_date',
        day: '2020-01-05',
        values: { permitType: '4' }
      }
    ]);
    const items = thingItems(resolveThing(sign, rules, lots, new Map()), rules);
    expect(items.map((i) => i.event)).toEqual(['history-thing']);
    expect(items[0].values['unused.not-a-thing-resolved']).toBe('["a"]');
  });
});
