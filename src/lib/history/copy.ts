/**
 * Every word the history page shows (docs/dev/history-page.md, "The page"). Terse, in the app's
 * style: what the reader can infer is left out.
 */
import { formatDate, formatShortMonthYear } from '$lib/fzp/format';
import type { Swatch } from '$lib/map/key/rows';
import { dayOfText, type Recorded } from './days';

const number = new Intl.NumberFormat('en-US');
/** A whole number with thousands commas: 1,204. */
export const fmt = (n: number): string => number.format(n);
/** A count of homes: "1 home", "1,204 homes". */
export const homes = (n: number): string => `${fmt(n)} ${n === 1 ? 'home' : 'homes'}`;

export const PAGE_TITLE = 'History';
/** The page's h1, for screen readers (the map is the page). */
export const PAGE_HEADING = 'Housing in San Francisco since 2005';

export const HEADLINE = {
  completed: (n: number) => `${homes(n)} completed in the last 12 months`,
  rest: (r: number, u: number, s: number) =>
    `${fmt(r)} removed · ${fmt(u)} under way · ${fmt(s)} stalled`
};

/** The key's rows, in the order the map shows a site's life. `look` names the swatch below. */
export const KEY_ROWS: { look: string; label: string }[] = [
  { look: 'planning', label: 'Planning review' },
  { look: 'approved', label: 'Approved' },
  { look: 'issued', label: 'Permit issued' },
  { look: 'building', label: 'Building' },
  { look: 'stalled', label: 'Stalled' },
  { look: 'completed', label: 'Completed' },
  { look: 'stopped', label: 'Stopped' },
  { look: 'before', label: 'Before' },
  { look: 'demolition', label: 'Demolition permitted' },
  { look: 'cleared', label: 'Cleared' },
  { look: 'alteration', label: 'Alteration' },
  { look: 'shared', label: 'Building on a shared or large lot' }
];

/** The swatch each key row draws (`KeySwatch`), from the map's own tokens. */
export const KEY_SWATCH: Record<string, Swatch> = {
  planning: { kind: 'ghost', tokens: ['tl-ghost-planning'] },
  approved: { kind: 'ghost', tokens: ['tl-ghost-permit'] },
  issued: { kind: 'ghost', tokens: ['tl-ghost-ready'] },
  building: { kind: 'solid', tokens: ['tl-ghost-ready', 'gen-walkup'] },
  stalled: { kind: 'stalled', tokens: ['look-stalled', 'look-stalled-edge', 'look-unbuilt'] },
  completed: {
    kind: 'solid',
    tokens: ['gen-adu', 'gen-plex', 'gen-walkup', 'gen-podium', 'gen-midrise', 'gen-tower']
  },
  stopped: { kind: 'ghost', tokens: ['tl-ghost-dying'] },
  before: { kind: 'outline', tokens: ['look-before'] },
  demolition: { kind: 'tape', tokens: ['look-tape', 'look-tape-dark'] },
  cleared: { kind: 'sand', tokens: ['look-sand', 'look-sand-dot'] },
  alteration: { kind: 'tag', tokens: ['look-tag', 'look-tag-text'] },
  shared: { kind: 'shared', tokens: ['look-shared'] }
};

/** The key's link to how the headline counts. */
export const KEY_COUNTING = 'How homes are counted';

export const NOTES = {
  notRecorded: 'What stood here is not recorded',
  stoodNotRecorded: 'A building stood here, shape not recorded',
  nextNotRecorded: 'What came next is not recorded',
  shared: 'Shares its lot with a standing building',
  estimate: 'Floors estimated',
  neverBegun: 'Approved, never begun',
  stalledSince: (d: string) => `Stalled since ${d}`,
  quiet: (d: string) => `Not heard from since ${d}`,
  imagesOnly: 'Finished in images; no City record',
  shape: 'Shape not recorded',
  markOnly: 'Lot too large to draw; shown by its mark',
  placeEstimated: 'Place on the lot estimated'
};

/** The panel's homes lines: the stage, and the permit a group's homes come from. */
export const HOMES_STAGE = {
  appliedFor: 'Applied for',
  permitted: 'Permitted',
  underWay: 'Under way',
  stalled: 'Stalled',
  completed: 'Completed',
  removed: 'Removed'
};
/**
 * `homes` null: none counted, only not recorded; `more`: some counted, more not recorded; `since`:
 * the month a stall began ("Stalled: 348 homes, since Aug 2023", with no count "Stalled since …").
 */
export const homesLine = (stage: string, count: number | null, more = false, since?: string) =>
  since !== undefined
    ? count === null
      ? `${stage} since ${since}`
      : `${stage}: ${homes(count)}, since ${since}`
    : count === null
      ? `${stage}: not recorded`
      : `${stage}: ${homes(count)}${more ? ', more not recorded' : ''}`;
export const homesFrom = (permit: string) => `by permit ${permit}`;

export const PANEL = {
  planning: 'Planning',
  permits: 'Permits',
  close: 'Close',
  loading: 'Loading…',
  failed: "The details couldn't load.",
  retry: 'Retry',
  undated: 'Undated',
  noEvents: 'No events recorded',
  /** The divider before what is dated after the playhead's day. */
  after: (month: string) => `After ${month}`
};

/** A thing's row title by kind, with its number. */
export const THING_TITLE: Record<string, string> = {
  building: 'New building',
  alteration: 'Alteration',
  demolition: 'Demolition',
  case: 'Planning case'
};

/**
 * How well an event is supported (ruling R79): `support` counts ways of measuring, not sources, so
 * where one way spoke the sources stand with no label before them.
 */
export const SUPPORT: Record<string, string> = {
  single: '',
  corroborated: 'Records agree',
  conflicting: 'Records disagree'
};

/** The record's source names as the panel shows them; names that become one are one source. */
export const SOURCE_NAME: Record<string, string> = {
  'DataSF Building Permits (alterations of types 3 and 8 whose existing and proposed homes are both given and differ)':
    'DataSF building permits',
  'DataSF Building Permits (unit-adding alterations)': 'DataSF building permits',
  'DataSF Building Permits (new construction)': 'DataSF building permits',
  'DataSF Building Permits (every permit a claim is about or names)': 'DataSF building permits',
  'DataSF Building Permits (every demolition, type 6)': 'DataSF building permits',
  'DataSF Planning Projects': 'DataSF Planning projects',
  'DataSF Planning Review Time Metrics': 'DataSF Planning review times',
  'State housing department annual progress report, Table A2 (projects, permits and completions)':
    'State housing report',
  'State housing department annual progress report, Table A (applications)': 'State housing report',
  'DataSF Dwelling Unit Completions': 'DataSF unit completions',
  'DataSF Building Inspections (permit inspections)': 'DataSF building inspections',
  'DataSF Housing Production': 'DataSF housing production',
  'DataSF SF Development Pipeline': 'DataSF development pipeline',
  'Published documents that state a pause or a start at a site, keyed by hand':
    'Published documents'
};
/** A source's shown name: its short name, else its own. */
export const sourceName = (name: string) => SOURCE_NAME[name] ?? name;

/** Event names as the panel shows them; an unknown one is shown from its own words. */
export const EVENT_LABEL: Record<string, string> = {
  'application-filed': 'Application filed',
  'entitlement-approved': 'Approved',
  disapproved: 'Disapproved',
  'permit-filed': 'Permit filed',
  'permit-issued': 'Permit issued',
  authorised: 'Authorised',
  'work-began': 'Work began',
  'first-certificate': 'First certificate',
  certificate: 'Certificate',
  'final-certificate': 'Final certificate',
  'permit-completed': 'Permit completed',
  reported: 'Reported',
  closed: 'Closed',
  ended: 'Ended',
  withdrawn: 'Withdrawn',
  cancelled: 'Cancelled',
  expired: 'Expired',
  'old-building-gone': 'Old building gone',
  'site-cleared': 'Site cleared',
  'work-seen': 'Work seen',
  'structure-seen': 'Structure seen',
  'work-stopped': 'Work stopped',
  'work-resumed': 'Work resumed',
  'finished-seen': 'Finished, seen',
  'ground-broken-stated': 'Ground broken, stated',
  'pause-stated': 'Pause stated',
  'resumed-stated': 'Resumed, stated'
};

export function eventLabel(event: string): string {
  const known = EVENT_LABEL[event];
  if (known) return known;
  const words = event.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A recorded time as written: a day "Mar 4, 2019", a month "Mar 2019", a year "2019". */
export function recordedText(w: Recorded): string {
  if (w.day !== undefined) return formatDate(dayOfText(w.day));
  if (w.month !== undefined) return formatShortMonthYear(dayOfText(`${w.month}-01`));
  return String(w.year);
}

/** An event's time: as written, or an image's range "Jun 15, 2018 – Jun 20, 2020". */
export function whenText(when: Recorded | null, after: Recorded | null | undefined): string {
  if (when === null) return PANEL.undated;
  if (after) return `${recordedText(after)} – ${recordedText(when)}`;
  return recordedText(when);
}

export const LOAD = {
  loading: 'Loading the history…',
  failed: "The history couldn't load.",
  retry: 'Retry'
};

export const FIND = {
  label: 'Find an address',
  none: 'No match',
  results: (n: number) => (n === 1 ? '1 match' : `${fmt(n)} matches`)
};

/** The slider's name. */
export const RULER_NAME = 'Date in the record';

/** About's link to the page. */
export const ABOUT_LINK = 'What was built since 2005';
