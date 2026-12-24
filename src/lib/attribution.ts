export const SOFTWARE: { name: string; license: string; url: string }[] = [
  {
    name: 'unique-names-generator',
    license: 'MIT',
    url: 'https://github.com/andreasonny83/unique-names-generator'
  },
  {
    name: 'Unicode confusables data (UTS #39)',
    license: 'Unicode License v3',
    url: 'https://www.unicode.org/license.txt'
  },
  { name: 'MapLibre GL JS', license: 'BSD-3-Clause', url: 'https://maplibre.org' },
  { name: 'deck.gl', license: 'MIT', url: 'https://deck.gl' },
  { name: 'luma.gl', license: 'MIT', url: 'https://luma.gl' },
  {
    name: '@mapbox/vector-tile',
    license: 'BSD-3-Clause',
    url: 'https://github.com/mapbox/vector-tile-js'
  },
  { name: 'pbf', license: 'BSD-3-Clause', url: 'https://github.com/mapbox/pbf' },
  { name: 'earcut', license: 'ISC', url: 'https://github.com/mapbox/earcut' },
  { name: 'PMTiles', license: 'BSD-3-Clause', url: 'https://protomaps.com/docs/pmtiles' },
  {
    name: 'Protomaps Basemaps',
    license: 'BSD-3-Clause',
    url: 'https://github.com/protomaps/basemaps'
  },
  { name: 'SvelteKit / Svelte', license: 'MIT', url: 'https://svelte.dev' },
  { name: 'Barlow', license: 'OFL-1.1', url: 'https://github.com/jpt/barlow' },
  { name: 'kdbush', license: 'ISC', url: 'https://github.com/mourner/kdbush' },
  {
    name: 'Clipper2 (clipper2-ts)',
    license: 'BSL-1.0',
    url: 'https://github.com/countertype/clipper2-ts'
  },
  {
    name: 'fdlibm (exp, log)',
    license: 'Sun Microsystems permissive notice',
    url: 'https://www.netlib.org/fdlibm/'
  },
  { name: 'bs58', license: 'MIT', url: 'https://github.com/cryptocoinjs/bs58' },
  { name: 'uuid', license: 'MIT', url: 'https://github.com/uuidjs/uuid' },
  {
    name: 'better-svelte-email',
    license: 'MIT',
    url: 'https://github.com/Konixy/better-svelte-email'
  },
  { name: 'aws4fetch', license: 'MIT', url: 'https://github.com/mhart/aws4fetch' },
  { name: 'Better Auth', license: 'MIT', url: 'https://better-auth.com' },
  { name: 'better-call', license: 'MIT', url: 'https://github.com/Bekacru/better-call' },
  { name: 'Kysely', license: 'MIT', url: 'https://kysely.dev' },
  { name: 'SimpleWebAuthn', license: 'MIT', url: 'https://simplewebauthn.dev' }
];

export interface CitedReport {
  label: string;
  url: string;
}

/** `list` with each of `add` whose URL it lacks, in order. */
export function withReports(
  list: readonly CitedReport[],
  add: readonly CitedReport[]
): CitedReport[] {
  const out = [...list];
  for (const r of add) if (!out.some((o) => o.url === r.url)) out.push(r);
  return out;
}

/** Reports the forecast's costs and values cite, listed under Data and licences. */
export const CITED_REPORTS: CitedReport[] = [
  {
    label:
      'SF Controller, Office of Economic Analysis: Family Zoning Plan: Economic Impact Report (Items 250700 and 250701), 2025-10-29',
    url: 'https://newspack-missionlocal.s3.amazonaws.com/mission/wp-content/uploads/2025/10/250700_economic_impact_final.pdf'
  },
  {
    label:
      'Cushman & Wakefield: The Impact of Tariffs on U.S. CRE Construction Costs (rates as of 2026-04-07)',
    url: 'https://www.cushmanwakefield.com/en/united-states/insights/the-impact-of-tariffs-on-cre-construction-costs'
  }
];

/**
 * The imagery the history's record read (docs/dev/reference-record.md, "Imagery"), credited on
 * About while the history page is on. The years are the images read, from the site files under
 * `reference/hand/imagery/` on 17 December 2026: NAIP 2012 to 2024, Sentinel-2 2020.
 */
export const IMAGERY_CREDITS: { text: string; url: string }[] = [
  {
    text: 'Aerial photos: National Agriculture Imagery Program (NAIP), USDA Farm Service Agency, 2012 to 2024, public domain',
    url: 'https://naip-usdaonline.hub.arcgis.com/'
  },
  {
    text: 'Contains modified Copernicus Sentinel data 2020',
    url: 'https://sentinels.copernicus.eu/'
  }
];

/** The street photos the house fronts were read from (docs/dev/house-fronts.md). */
export const FRONT_CREDITS: { text: string; url: string }[] = [
  {
    text: 'House fronts read from street photos by Mapillary contributors, CC BY-SA 4.0',
    url: 'https://www.mapillary.com/'
  }
];

/** First 10 chars of a valid ISO date/datetime, else the input unchanged. */
export function isoDate(s: string): string {
  return /^\d{4}-\d{2}-\d{2}(?:$|[T ])/.test(s) ? s.slice(0, 10) : s;
}
