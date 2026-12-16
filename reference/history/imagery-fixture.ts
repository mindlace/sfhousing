import type { Ground, ImageSource, Work } from '../imagery/files';
import type { Claim } from '../lib/claim';

/** For tests: the claims the three imagery readers write, in their form. */

const whenOf = (raw: string): Claim['when'] =>
  raw.length === 10 ? { day: raw } : { year: Number(raw.slice(0, 4)) };
const nth = (n: number): string => (n === 0 ? '' : `~${n}`);

/** The n-th reading of a site's file, as `hand-imagery` writes it. */
export function readingClaim(o: {
  site: string;
  n: number;
  when: string;
  ground: Ground;
  work: Work;
  source?: ImageSource;
  lots?: string[];
  /** The site's buildings, permit numbers. */
  siteBuildings?: string[];
  /** The buildings the reading names, permit numbers; absent is the whole site. */
  buildings?: string[];
  /** The site file's buildings that stand on another parcel, with why. */
  elsewhere?: { building: string; why: string }[];
}): Claim {
  const source = o.source ?? 'naip';
  return {
    id: `hand-imagery#${o.site}${nth(o.n)}:reading`,
    origin: 'source',
    about: { type: 'lot', id: o.site },
    event: 'image-reading',
    when: whenOf(o.when),
    rawWhen: o.when,
    implausible: null,
    figures: {},
    values: {
      site: o.site,
      lots: (o.lots ?? [o.site]).join(','),
      siteBuildings: (o.siteBuildings ?? []).join(','),
      source,
      image: `image-${o.when}`,
      link: 'https://example.org/image',
      ground: o.ground,
      work: o.work,
      ...(o.buildings ? { buildings: o.buildings.join(',') } : {}),
      readBy: 'model',
      role: 'first',
      read: '2026-12-15',
      note: '',
      ...(o.when.length === 7 ? { month: o.when } : {}),
      ...(o.elsewhere ? { siteElsewhere: JSON.stringify(o.elsewhere) } : {})
    },
    link: null,
    row: { source: 'hand-imagery', key: o.site, n: o.n },
    field: 'ground',
    measure: 'imagery'
  };
}

/** The n-th entry of the site documents' file about a site, as `hand-site-documents` writes it. */
export function documentClaim(o: {
  site: string;
  n: number;
  when: string;
  stated: 'ground-broken' | 'paused' | 'resumed';
  lots?: string[];
  buildings?: string[];
}): Claim {
  return {
    id: `hand-site-documents#${o.site}${nth(o.n)}:document`,
    origin: 'source',
    about: { type: 'lot', id: o.site },
    event: 'site-document',
    when: whenOf(o.when),
    rawWhen: o.when,
    implausible: null,
    figures: {},
    values: {
      site: o.site,
      lots: (o.lots ?? [o.site]).join(','),
      stated: o.stated,
      ...(o.buildings ? { buildings: o.buildings.join(',') } : {}),
      title: 'A report',
      url: 'https://example.org/report',
      dated: '2026-01-01',
      quote: 'quoted',
      address: '1 Example St',
      checkedBy: 'person',
      checked: '2026-12-15'
    },
    link: null,
    row: { source: 'hand-site-documents', key: o.site, n: o.n },
    field: 'stated',
    measure: 'imagery'
  };
}

/** A partner's verdict, as `hand-partner-checks` writes it. */
export function checkClaim(o: {
  thing: string;
  verdict: 'dead' | 'complete' | 'unknown';
  lots: string[];
  unmatchedLots?: string[];
}): Claim {
  return {
    id: `hand-partner-checks#${o.thing}:verdict`,
    origin: 'source',
    about: { type: 'lot', id: o.lots[0] ?? (o.unmatchedLots ?? [])[0] },
    event: 'site-check',
    when: null,
    rawWhen: null,
    implausible: null,
    figures: {},
    values: {
      project: o.thing,
      thing: o.thing,
      verdict: o.verdict,
      checked: '2026-11-01',
      restsOn: 'images',
      lots: o.lots.join(','),
      unmatchedLots: (o.unmatchedLots ?? []).join(','),
      note: ''
    },
    link: null,
    row: { source: 'hand-partner-checks', key: o.thing, n: 0 },
    field: 'verdict',
    measure: 'imagery'
  };
}
