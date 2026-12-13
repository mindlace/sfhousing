import type { Claim, Subject } from '../lib/claim';

/** A committed claim of `source` about `about`, linking to `link` when given. */
export function claimOf(source: string, n: number, about: Subject, link?: Subject): Claim {
  return {
    id: `${source}#k${n}:${link ? 'link' : 'status'}`,
    origin: 'source',
    about,
    event: link ? 'link' : 'status',
    when: null,
    rawWhen: null,
    implausible: null,
    figures: {},
    values: {},
    link: link ?? null,
    row: { source, key: `k${n}`, n: 0 },
    field: null,
    measure: 'permit-desk'
  };
}

const permit = (id: string): Subject => ({ type: 'permit', id });

/**
 * Claims about, and links to, the permit tokens '201910073782', ' 9005216s ', "x') or 1=1 --" and
 * 'N/A', and a claim about the case '2015-000453PRJ'. Two tokens read as permit numbers
 * ('201910073782' and '9005216S'); two do not.
 */
export function citingClaims(source = 'datasf-planning-projects'): Claim[] {
  return [
    claimOf(source, 0, permit('201910073782')),
    claimOf(source, 1, { type: 'case', id: '2015-000453PRJ' }, permit(' 9005216s ')),
    claimOf(source, 2, { type: 'case', id: '2015-000453PRJ' }, permit("x') or 1=1 --")),
    claimOf(source, 3, permit('N/A')),
    claimOf(source, 4, { type: 'case', id: '2015-000453PRJ' }),
    claimOf(source, 5, { type: 'case', id: '2015-000453PRJ' }, permit('201910073782'))
  ];
}
