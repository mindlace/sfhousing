import type { Claim, EventKind, Measure, Subject } from '../lib/claim';

let counter = 0;

export const permit = (id: string): Subject => ({ type: 'permit', id });
export const kase = (id: string): Subject => ({ type: 'case', id });
export const building = (id: string): Subject => ({ type: 'building', id });
export const lot = (id: string): Subject => ({ type: 'lot', id });

export interface ClaimOptions {
  day?: string;
  implausible?: boolean;
  figures?: Record<string, number>;
  values?: Record<string, string>;
  link?: Subject;
  field?: string;
  /** The claim's measure; the permit desk's by default. */
  measure?: Measure;
  /** A year-only day; `day` wins when both are given. */
  year?: number;
  /** The row key; a fresh one by default, so each claim is its own row. */
  key?: string;
  /** The claim id; by default the source, the row key and the event. */
  id?: string;
}

/** A committed claim with a fresh row key. */
export function claim(
  source: string,
  about: Subject,
  event: EventKind,
  o: ClaimOptions = {}
): Claim {
  counter += 1;
  const key = o.key ?? `k${String(counter).padStart(6, '0')}`;
  return {
    id: o.id ?? `${source}#${key}:${event}`,
    origin: 'source',
    about,
    event,
    when: o.day ? { day: o.day } : o.year !== undefined ? { year: o.year } : null,
    rawWhen: o.day ?? (o.year !== undefined ? String(o.year) : null),
    implausible: o.implausible ? { rule: 'days/v1/test', reason: 'test' } : null,
    figures: o.figures ?? {},
    values: o.values ?? {},
    link: o.link ?? null,
    row: { source, key, n: 0 },
    field: o.field ?? null,
    measure: o.measure ?? 'permit-desk'
  };
}

/** A link claim: `about` names `to` in `field`. */
export function linkClaim(
  source: string,
  about: Subject,
  to: Subject,
  field: string,
  o: ClaimOptions = {}
): Claim {
  return claim(source, about, 'link', { ...o, link: to, field });
}
