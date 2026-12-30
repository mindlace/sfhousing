import type { Claim, EventKind, Measure, Subject, When } from '../lib/claim';
import { thingKey } from '../group/things';
import { PERMIT_DESK_SOURCES, type HistoryKind } from './kinds';

/** A claim as the history holds it: the values the tables read, and its description. */
export interface HeldClaim {
  id: string;
  source: string;
  measure: Measure;
  event: EventKind;
  field: string | null;
  when: When | null;
  /** The days rule that marked the claim, else null. */
  implausible: string | null;
  figures: Record<string, number>;
  values: Record<string, string>;
  /** What the claim's source wrote of the work; read for the square feet it states. */
  description?: string;
  link: Subject | null;
}

export const HELD_VALUES: readonly string[] = [
  'status',
  'permitType',
  'documentType',
  'code',
  'kind',
  'result',
  'decision',
  'milestone',
  'permittedBy',
  'sb35',
  'ab2162',
  'housingSustainabilityDist',
  'tenure',
  'unitCategory',
  // The permits' uses alone carry these: what a permit's form states before and after the work.
  'existingUse',
  'proposedUse',
  'existingOccupancy',
  'proposedOccupancy',
  // The office limit's list alone carries these: what a row says and the year it counts in.
  'entry',
  'period'
];

export interface ThingClaims {
  key: string;
  subject: Subject;
  /** By id. */
  claims: HeldClaim[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function held(c: Claim): HeldClaim {
  const values: Record<string, string> = {};
  for (const name of HELD_VALUES) {
    const v = c.values[name];
    if (v !== undefined) values[name] = v;
  }
  return {
    id: c.id,
    source: c.row.source,
    measure: c.measure,
    event: c.event,
    field: c.field,
    when: c.when,
    implausible: c.implausible ? c.implausible.rule : null,
    figures: c.figures,
    values,
    ...(c.values.description ? { description: c.values.description } : {}),
    link: c.link
  };
}

/** One pass: every claim about a permit, case or building, by thing key; others are not held. */
export function gather(claims: Iterable<Claim>): Map<string, ThingClaims> {
  const things = new Map<string, ThingClaims>();
  for (const c of claims) {
    const type = c.about.type;
    if (type !== 'permit' && type !== 'case' && type !== 'building') continue;
    const key = thingKey(c.about);
    let t = things.get(key);
    if (!t) {
      t = { key, subject: { type, id: key.slice(type.length + 1) }, claims: [] };
      things.set(key, t);
    }
    t.claims.push(held(c));
  }
  for (const t of things.values()) t.claims.sort((a, b) => cmp(a.id, b.id));
  return things;
}

const HOMES_SOURCES: ReadonlySet<string> = new Set([
  'datasf-unit-completions',
  'datasf-housing-production',
  'hcd-apr-table-a2',
  'hcd-apr-table-a'
]);

function hasHomesChange(t: ThingClaims): boolean {
  for (const c of t.claims) {
    if (PERMIT_DESK_SOURCES.includes(c.source)) {
      const { existingHomes: before, proposedHomes: after } = c.figures;
      if (before !== undefined && after !== undefined && before !== after) return true;
    }
    if (
      HOMES_SOURCES.has(c.source) &&
      (c.figures.homes !== undefined || c.figures.netHomes !== undefined)
    )
      return true;
  }
  return false;
}

/** The kind of thing: a case, a named building, a permit by its type or source, else unresolved. */
export function historyKindOf(t: ThingClaims): HistoryKind {
  if (t.subject.type === 'case') return 'planning-case';
  if (t.subject.type === 'building') return 'building';
  const types = new Set<string>();
  let newcon = false;
  for (const c of t.claims) {
    if (c.source === 'datasf-permits-newcon') newcon = true;
    if (c.values.permitType) types.add(c.values.permitType);
  }
  if (newcon || types.has('1') || types.has('2')) return 'building';
  if (types.has('6')) return 'demolition';
  if ((types.has('3') || types.has('8')) && hasHomesChange(t)) return 'alteration';
  return 'unresolved';
}
