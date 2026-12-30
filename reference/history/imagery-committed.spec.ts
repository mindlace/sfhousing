import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allClaims } from '../lib/evidence';
import type { DerivedItem } from '../lib/claim';
import { readBuckets } from '../lib/store';
import { readProjectsManifest, readThingsManifest, projectsDir, thingsDir } from './store';

const repoRoot = resolve(import.meta.dirname, '../..');
const dataDir = resolve(repoRoot, 'reference/data');

const things = readThingsManifest(dataDir);
const read = (folder: 'imagery-sites' | 'imagery-events' | 'things' | 'events'): DerivedItem[] =>
  [...readBuckets(join(thingsDir(dataDir), folder), things.files[folder] ?? [])] as DerivedItem[];
const sites = read('imagery-sites');
const imageEvents = read('imagery-events');
const siteOf = (lot: string) => sites.find((s) => s.id === `imagery#${lot}`);
const projectMembers = (project: string): string[] => {
  const m = readProjectsManifest(dataDir);
  for (const p of readBuckets(
    join(projectsDir(dataDir), 'projects'),
    m.files.projects
  ) as Iterable<DerivedItem>)
    if (p.id === `history#${project}`)
      return p.from.filter((f) => f.startsWith('thing#')).map((f) => f.slice('thing#'.length));
  return [];
};
/** Each building's image events as `event after..by`, sorted. */
const eventsOf = (building: string): string[] =>
  imageEvents
    .filter((e) => `${e.about.type}:${e.about.id}` === building)
    .map((e) => `${e.values.event} ${e.values.after ?? '-'}..${e.rawWhen}`)
    .sort();

// The spec's eight, project case:2013.0196.
const LA_SALLE_PROJECT = [
  '201412163800',
  '201602129567',
  '201602179815',
  '201602179818',
  '201602179819',
  '201603141951',
  '201603141960',
  '201604144797'
].map((n) => `permit:${n}`);
// Rulings R21 and R54: every building of La Salle's site, the eight and three that share its
// lots, not its project.
const LA_SALLE = [
  '201412163800',
  '201412163806',
  '201602129567',
  '201602179815',
  '201602179818',
  '201602179819',
  '201603141951',
  '201603141960',
  '201603293366',
  '201603293371',
  '201604144797'
].map((n) => `permit:${n}`);
const OAKDALE_988 = 'permit:201602290780';

describe('the image readings in the committed history', () => {
  it('La Salle: cleared in 2020, work seen by August 2020, stopped after January 2024 by April 2024, no structure', () => {
    const site = siteOf('4591D144');
    expect(site).toBeDefined();
    expect((site?.values.buildings ?? '').split(',').sort()).toEqual(LA_SALLE);
    const members = projectMembers('case:2013.0196');
    expect(members).toEqual(expect.arrayContaining(LA_SALLE_PROJECT));
    const sharingLots = LA_SALLE.filter((b) => !LA_SALLE_PROJECT.includes(b));
    expect(sharingLots).toHaveLength(3);
    for (const b of sharingLots) expect(members, b).not.toContain(b);
    const kinds = (JSON.parse(site?.values.events ?? '[]') as { event: string }[]).map(
      (e) => e.event
    );
    expect(kinds).toContain('site-cleared');
    expect(kinds).toContain('work-stopped');
    expect(kinds).not.toContain('structure-seen');
    expect(kinds).not.toContain('finished-seen');
    for (const b of LA_SALLE) {
      const events = eventsOf(b);
      expect(events, b).toHaveLength(3);
      expect(
        events.find((e) => e.startsWith('site-cleared ')),
        b
      ).toMatch(/\.\.2020-07$/);
      expect(
        events.find((e) => e.startsWith('work-seen ')),
        b
      ).toMatch(/^work-seen 2020-.*\.\.2020-08$/);
      expect(
        events.find((e) => e.startsWith('work-stopped ')),
        b
      ).toBe('work-stopped 2024-01..2024-04');
    }
  });

  it('988 Oakdale: its own site, on lot 4591D158, cleared and stopped with no structure', () => {
    const site = siteOf('4591D158');
    expect(site?.values.lots).toBe('4591D158');
    expect(site?.values.buildings).toBe(OAKDALE_988);
    expect(siteOf('4591D144')?.values.lots.split(',')).not.toContain('4591D158');
    expect(projectMembers('case:2013.0196')).not.toContain(OAKDALE_988);
    expect(eventsOf(OAKDALE_988)).toEqual([
      'site-cleared 2020-07..2020-08',
      'work-seen 2020-07..2020-08',
      'work-stopped 2023-05..2024-04'
    ]);
  });

  it('every reading and document of the committed evidence is in one imagery site item, every partner check in at most one', () => {
    const holders = new Map<string, number>();
    for (const s of sites) for (const f of s.from) holders.set(f, (holders.get(f) ?? 0) + 1);
    const counts = { readings: 0, documents: 0, checks: 0 };
    const sources = ['hand-imagery', 'hand-site-documents', 'hand-partner-checks'];
    for (const c of allClaims(dataDir, { sources })) {
      const held = holders.get(c.id) ?? 0;
      if (c.row.source === 'hand-imagery' || c.row.source === 'hand-site-documents') {
        counts[c.row.source === 'hand-imagery' ? 'readings' : 'documents'] += 1;
        expect(held, c.id).toBe(1);
      } else if (c.row.source === 'hand-partner-checks') {
        counts.checks += 1;
        expect(held, c.id).toBeLessThanOrEqual(1);
      }
    }
    expect(counts).toEqual({ readings: 749, documents: 7, checks: 27 });
    expect(sites).toHaveLength(82);
  });

  it('1212 Maryland and 2800 Arelious Walker stand elsewhere: their sites give them no event', () => {
    for (const [lot, building] of [
      ['4232013', 'permit:202212229038'],
      ['4884039', 'permit:201608296272']
    ]) {
      const site = siteOf(lot);
      const away = JSON.parse(site?.values.elsewhere ?? '[]') as { building: string }[];
      expect(away.map((e) => e.building)).toEqual([building]);
      expect(JSON.parse(site?.values.events ?? '[]')).not.toEqual([]);
      expect(eventsOf(building)).toEqual([]);
    }
  });

  it('a stop with no work or structure seen before it is marked on four sites and no other', () => {
    const marked = sites
      .filter((s) =>
        (JSON.parse(s.values.events) as { event: string; noWorkSeenBefore?: boolean }[]).some(
          (e) => e.event === 'work-stopped' && e.noWorkSeenBefore === true
        )
      )
      .map((s) => s.about.id)
      .sort();
    expect(marked).toEqual(['0522002A', '2749045A', '3948002', '4884039']);
    const items = imageEvents
      .filter((e) => e.values.event === 'work-stopped' && e.values.noWorkSeenBefore === 'true')
      .map((e) => `${e.values.site} ${e.about.type}:${e.about.id}`)
      .sort();
    expect(items).toEqual([
      '0522002A permit:201406269575',
      '2749045A permit:201711214504',
      '3948002 permit:201612235806'
    ]);
    // La Salle's stop follows work seen: it is not marked.
    for (const building of LA_SALLE)
      expect(
        imageEvents.some(
          (e) =>
            `${e.about.type}:${e.about.id}` === building &&
            e.values.event === 'work-stopped' &&
            e.values.noWorkSeenBefore === undefined
        )
      ).toBe(true);
  });

  it('no building finished only on images is delivered', () => {
    const delivered = new Set([
      'certificate',
      'first-certificate',
      'final-certificate',
      'permit-completed'
    ]);
    const byCity = new Set(
      read('events')
        .filter((e) => delivered.has(e.values.event))
        .map((e) => `${e.about.type}:${e.about.id}`)
    );
    const state = new Map(read('things').map((t) => [t.id.slice('thing#'.length), t.values.state]));
    const finishedOnImages = new Set(
      imageEvents
        .filter((e) => e.values.event === 'finished-seen')
        .map((e) => `${e.about.type}:${e.about.id}`)
    );
    const onlyOnImages = [...finishedOnImages].filter((b) => !byCity.has(b)).sort();
    expect(onlyOnImages.length).toBeGreaterThan(0);
    for (const b of onlyOnImages) expect(state.get(b), b).not.toBe('delivered');
    const listed = sites.flatMap((s) => JSON.parse(s.values.finishedNotDelivered) as string[]);
    expect(listed.sort()).toEqual(onlyOnImages);
  });
});
