import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  prepared,
  projectsDir,
  thingBucket,
  thingsDir,
  writeFolders
} from '../../reference/history/output';
import type { DerivedItem, Subject, When } from '../../reference/lib/claim';
import { dataDir, readJson, writeJson } from '../../reference/lib/store';
import { writeData } from '../lib/files';
import type { ReplayedHistory, Thing } from '../lib/form';
import { building } from '../test/make';
import { readRecord, RECORD_LAST_DAY, recordKey } from './read';

const permit = (id: string): Subject => ({ type: 'permit', id });
const planning = (id: string): Subject => ({ type: 'case', id });
const keyOfSubject = (s: Subject): string => `${s.type}:${s.id}`;

const item = (
  id: string,
  about: Subject,
  event: DerivedItem['event'],
  rest: Partial<DerivedItem>
): DerivedItem => ({
  id,
  about,
  event,
  when: null,
  figures: {},
  values: {},
  link: null,
  origin: 'derived',
  rawWhen: null,
  implausible: null,
  rule: { id: 'test', version: 1 },
  from: ['test'],
  ...rest
});

const thing = (about: Subject, kind: string, lots = ''): DerivedItem =>
  item(`thing#${keyOfSubject(about)}`, about, 'history-thing', {
    values: { kind, lots, state: 'open' }
  });

const whenOf = (when: string): When => (when.length === 4 ? { year: Number(when) } : { day: when });

const event = (about: Subject, name: string, when: string, ...also: string[]): DerivedItem =>
  item(`event#${keyOfSubject(about)}:${name}`, about, 'history-event', {
    when: whenOf(when),
    values: {
      event: name,
      claimed: JSON.stringify([when, ...also].map((w) => ({ claim: 'c', ...whenOf(w) })))
    }
  });

const figure = (
  about: Subject,
  name: string,
  value: number,
  when: string | null,
  at = 'x'
): DerivedItem =>
  item(`figure#${keyOfSubject(about)}:${at}:${name}`, about, 'history-figure', {
    when: when === null ? null : whenOf(when),
    figures: { value },
    values: { figure: name }
  });

const member = (about: Subject, project: string): DerivedItem =>
  item(`history-member#${keyOfSubject(about)}`, about, 'link', {
    link: { type: 'project', id: project }
  });

const home = permit('200501010001');
const application = planning('2004.001');
const loose = permit('200601010002');
const unresolved = permit('200601010003');
const later = permit('202601010004');
const yearOnly = planning('2006.009');
const yearLater = planning('2008.009');
const altered = permit('201201010005');
const visited = permit('201301010006');
/** Alterations of space: one in the home's project, two in a project of their own, one alone. */
const refit = permit('201401010007');
const fitOut = permit('201401010008');
const fitOutToo = permit('201401010009');
const shopfront = permit('201401010010');

/** `space`: the history also holds alterations of space, uses, floor areas and office approvals. */
function writeHistory(root: string, space = false): void {
  const data = dataDir(root);
  const things = [
    thing(home, 'building', '0001001 0001002,0001003A'),
    thing(application, 'planning-case'),
    thing(loose, 'demolition'),
    thing(unresolved, 'unresolved'),
    thing(later, 'building'),
    thing(yearOnly, 'planning-case'),
    thing(yearLater, 'planning-case'),
    thing(altered, 'alteration'),
    thing(visited, 'building')
  ];
  const events = [
    event(home, 'permit-filed', '2005-02-01', '2005-02-01', '2005-02-03', '2005-02-03'),
    event(home, 'permit-issued', '2006-03-01'),
    event(home, 'authorised', '2006-04-01'),
    event(home, 'work-began', '2009'),
    event(home, 'first-certificate', '2010-03-01'),
    event(home, 'permit-completed', '2010-05-01'),
    event(home, 'certificate', '2010-02-01'),
    event(home, 'final-certificate', '2010-06-01'),
    event(home, 'closed', '2010-07-01'),
    event(home, 'reported', '2025'),
    event(application, 'application-filed', '2004-06-01'),
    event(application, 'entitlement-approved', '2005-06-01'),
    event(application, 'withdrawn', '2008-01-01'),
    event(application, 'disapproved', '2007-05-01'),
    event(application, 'cancelled', '2007-02-01'),
    event(application, 'ended', '2007-03-01'),
    event(yearOnly, 'disapproved', '2007'),
    event(yearOnly, 'cancelled', '2007-02-01'),
    event(yearOnly, 'ended', '2007'),
    event(yearLater, 'disapproved', '2009-02-01'),
    event(yearLater, 'cancelled', '2008'),
    event(altered, 'permit-filed', '2012-01-01'),
    event(visited, 'work-began', '2015-03-02', '2015-03-02', '2015-06-10', '2016-01-05'),
    event(visited, 'first-certificate', '2017-04-01', '2017-04-01', '2017-07-15'),
    event(loose, 'permit-filed', '2025-12-31'),
    event(loose, 'permit-issued', '2026-01-01'),
    event(unresolved, 'permit-filed', '2005-01-01'),
    event(later, 'permit-filed', '2026-02-01')
  ];
  const figures = [
    figure(home, 'homesPermitted', 44, '2006-03-01'),
    figure(home, 'homesEntitled', 99, '2006-03-01'),
    figure(home, 'affordableHomes', 4, '2006-03-01', 'early'),
    figure(home, 'affordableHomes', 6, '2010-03-01', 'late'),
    figure(home, 'affordableHomes', 5, null, 'undated'),
    figure(home, 'stories', 7, null),
    figure(home, 'netHomesHousingProduction', 44, '2010-03-01'),
    figure(application, 'homesAppliedFor', 50, '2004-06-01'),
    figure(application, 'homesEntitled', 40, '2005-06-01'),
    figure(altered, 'netHomesHousingProduction', -3, '2014-05-01'),
    figure(altered, 'homesBefore', 5, '2012-01-01'),
    figure(altered, 'homesAfter', 2, '2012-01-01'),
    figure(loose, 'homesRemoved', 2, null),
    figure(loose, 'homesBefore', 2, '2025-12-31'),
    figure(loose, 'homesAfter', 0, '2025-12-31')
  ];
  const members = [member(home, 'case:2004.001'), member(application, 'case:2004.001')];
  if (space) {
    for (const altering of [refit, fitOut, fitOutToo, shopfront]) {
      things.push(thing(altering, 'space-alteration', '0001001'));
      events.push(event(altering, 'permit-filed', '2001-01-01'));
      events.push(event(altering, 'permit-issued', '2014-02-01'));
      figures.push(figure(altering, 'floorAreaAdded:office', 900, '2014-02-01'));
    }
    members.push(member(refit, 'case:2004.001'));
    members.push(member(fitOut, keyOfSubject(fitOut)), member(fitOutToo, keyOfSubject(fitOut)));
    things[0] = item(things[0].id, home, 'history-thing', {
      values: { ...things[0].values, useBefore: 'office', useAfter: 'housing' }
    });
    events.push(event(application, 'office-approved', '2005-07-01'));
    figures.push(
      figure(home, 'floorAreaAfter:housing', 40_000, '2006-03-01'),
      figure(home, 'existingStories', 2, '2006-03-01'),
      figure(application, 'officeAllocated', 30_000, '2005-07-01')
    );
  }

  const folder = <F extends string>(dir: string, files: Record<F, DerivedItem[]>, key: string) => {
    const names = Object.keys(files) as F[];
    const packed = Object.fromEntries(
      names.map((n) => [n, prepared(files[n], thingBucket)])
    ) as Record<F, ReturnType<typeof prepared>>;
    writeJson(join(dir, 'manifest.json'), {
      form: 1,
      key,
      quality: 5,
      files: writeFolders(dir, names, packed, undefined, true)
    });
  };
  folder(thingsDir(data), { things, events, figures }, space ? 'things-key-space' : 'things-key');
  folder(projectsDir(data), { members }, 'projects-key');
}

describe('the record', () => {
  let root: string;
  let record: ReplayedHistory;
  let things: Map<string, Thing>;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'replay-record-'));
    vi.stubEnv('SFH_CACHE_DIR', join(root, 'cache'));
    writeHistory(root);
    record = readRecord(root);
    things = new Map(record.projects.flatMap((p) => p.things).map((t) => [t.id, t]));
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  const get = (s: Subject): Thing => things.get(keyOfSubject(s))!;
  const days = (s: Subject) => get(s).events.map((e) => [e.name, e.when]);

  it('reads a building with its days, figures, lots and project', () => {
    const b = get(home);
    expect(b.kind).toBe('building');
    expect(b.lots).toEqual(['0001001', '0001002', '0001003A']);
    expect(b.site).toBeNull();
    expect(days(home)).toEqual([
      ['permit-filed', '2005-02-01'],
      ['issued', '2006-03-01'],
      ['authorised', '2006-04-01'],
      ['work-began', '2009'],
      ['certificate', '2010-03-01'],
      ['completed', '2010-05-01']
    ]);
    expect(b.figures).toEqual([
      { name: 'affordable-homes', value: 6, when: '2010-03-01' },
      { name: 'homes', value: 44, when: '2006-03-01' },
      { name: 'stories', value: 7, when: null }
    ]);
    const project = record.projects.find((p) => p.id === 'case:2004.001')!;
    expect(project.things.map((t) => t.id)).toEqual([
      keyOfSubject(application),
      keyOfSubject(home)
    ]);
  });

  it("takes a case's entitled homes before those applied for", () => {
    expect(get(application).figures).toEqual([{ name: 'homes', value: 40, when: '2005-06-01' }]);
  });

  it('reads the net homes of an alteration, and of nothing else', () => {
    expect(get(altered).figures).toEqual([
      { name: 'homes-after', value: 2, when: '2012-01-01' },
      { name: 'homes-before', value: 5, when: '2012-01-01' },
      { name: 'net-homes', value: -3, when: '2014-05-01' }
    ]);
    expect(get(home).figures.map((f) => f.name)).not.toContain('net-homes');
  });

  it('reads what a permit removes and leaves', () => {
    expect(get(loose).figures.map((f) => [f.name, f.value])).toEqual([
      ['homes-after', 0],
      ['homes-before', 2],
      ['homes-removed', 2]
    ]);
  });

  it('reads an application and the earliest of its endings', () => {
    expect(days(application)).toEqual([
      ['filed', '2004-06-01'],
      ['entitled', '2005-06-01'],
      ['ended', '2007-02-01'],
      ['withdrawn', '2008-01-01']
    ]);
  });

  it('takes a whole day over a bare year in that year, never a bare year as 1 January', () => {
    expect(days(yearOnly)).toEqual([['ended', '2007-02-01']]);
    expect(days(yearLater)).toEqual([['ended', '2008']]);
  });

  it('keeps every other claimed day in also, and never the picked day twice', () => {
    expect(get(home).events[0].also).toEqual(['2005-02-03']);
    expect(get(home).events[1].also).toEqual([]);
  });

  it('takes the first visit as the day work began, and keeps a disputed certificate day', () => {
    expect(get(visited).events).toEqual([
      { name: 'work-began', when: '2015-03-02', also: [] },
      { name: 'certificate', when: '2017-04-01', also: ['2017-07-15'] }
    ]);
  });

  it('keeps an event known only to its year as that year', () => {
    expect(get(home).events.find((e) => e.name === 'work-began')!.when).toBe('2009');
  });

  it('puts a thing no project holds in a project of its own', () => {
    const project = record.projects.find((p) => p.id === keyOfSubject(loose))!;
    expect(project.things.map((t) => t.id)).toEqual([keyOfSubject(loose)]);
  });

  it('leaves out things of kind unresolved, and events after 2025-12-31', () => {
    expect([...things.keys()].sort()).toEqual(
      [application, home, loose, yearOnly, yearLater, altered, visited].map(keyOfSubject).sort()
    );
    expect(days(loose)).toEqual([['permit-filed', '2025-12-31']]);
    expect(record.until).toBe(RECORD_LAST_DAY);
    expect(record.from).toBe('2004-06-01');
  });

  it('splits lots on spaces and commas', () => {
    expect(get(home).lots).toHaveLength(3);
    expect(get(loose).lots).toEqual([]);
  });

  it('reads no alteration of space, no use and no floor area', () => {
    const other = mkdtempSync(join(tmpdir(), 'replay-record-space-'));
    try {
      writeHistory(other, true);
      const read = readRecord(other);
      expect(read.projects).toEqual(record.projects);
      expect(read.from).toBe(record.from);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('says what the record cannot: floor-area', () => {
    expect(record.cannotSay).toEqual(['floor-area']);
  });

  it('reads from its cache until a history manifest changes its key', () => {
    const key = recordKey(root);
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    const cache = join(root, 'cache', 'replay', 'record', key);
    const changed = { id: 'cached', things: [building({ events: { filed: '2006-01-01' } })] };
    writeData(cache, { projects: [changed] }, { record: key });
    expect(readRecord(root).projects).toEqual([changed]);

    const manifest = join(thingsDir(dataDir(root)), 'manifest.json');
    const held = readJson<object>(manifest)!;
    writeJson(manifest, { ...held, key: 'things-key-2' });
    expect(recordKey(root)).not.toBe(key);
    expect(readRecord(root)).toEqual(record);
    writeJson(manifest, held);
  });
});
