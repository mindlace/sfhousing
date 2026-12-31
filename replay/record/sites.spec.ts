import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { projectsDir, thingsDir } from '../../reference/history/output';
import { dataDir, writeJson } from '../../reference/lib/store';
import { writeData } from '../lib/files';
import { exactly, floorOf } from '../lib/floor';
import type { Site } from '../lib/form';
import type { LotRow, SiteBefore } from '../lots/facts';
import { building } from '../test/make';
import { job } from '../test/work';
import type { RecordFloor } from './floor';
import { FINISHED_PATH, OFFICE_LIST_PATH } from './office';
import { recordKey } from './read';
import { SITES_CODE, sitesKey, theRecord } from './sites';

/** The floor as floor.ts gives it, which floor.spec.ts holds to the files. */
const given = vi.hoisted(() => ({ floor: null as unknown as RecordFloor }));
vi.mock('./floor', () => ({
  floorKey: () => given.floor.key,
  recordFloor: () => given.floor
}));

const site: Site = { combined: true, earlierUse: 'commercial', lotAreaSqft: 3000 };
const built = building({ id: 'permit:1', homes: 4, events: { authorised: '2010-01-01' } });
const other = building({
  id: 'case:1',
  kind: 'planning-case',
  events: { filed: '1999-06-01' }
});
/** 660 Alabama Street, in the City's list of the office limit. */
const officeCase = building({
  id: 'case:2009.0847',
  kind: 'planning-case',
  events: { filed: '2009-09-01' }
});

const spreads = { heightPerFloor: { 'homes-only': 3, other: 4 } } as RecordFloor['spreads'];
const added = { office: exactly(900) };
const floorGiven = (): RecordFloor => ({
  byThing: new Map([
    ['permit:1', floorOf({ housing: 4000 })],
    ['permit:of-2026', floorOf({ office: 1 })]
  ]),
  jobs: [
    job({ id: 'permit:7', events: { issued: '2024-02-01', completed: '2026-01-15' }, added }),
    job({ id: 'permit:8', events: { issued: '2026-02-01' }, added }),
    // 680 Folsom Street, whose permit has the day the City's list does not.
    job({ id: 'permit:200712039403', events: { completed: '2014-06-13' }, added })
  ],
  unsure: [
    { what: 'adds', year: 2025, chance: 0.4 },
    { what: 'adds', year: 2026, chance: 0.4 }
  ],
  spreads,
  key: 'floor-key'
});

const lot = (id: string, block: string, standing = true): LotRow => ({
  lot: id,
  block,
  added: null,
  dropped: null,
  standing,
  centre: null,
  zoningToday: null,
  heightLimitTodayFt: null
});

const REPO = resolve(import.meta.dirname, '../..');

describe('the record with its sites', () => {
  let root: string;
  const writeLots = (before: SiteBefore[]) =>
    writeData(
      join(root, 'replay/data/lots'),
      {
        before,
        lots: [
          lot('0001001', '0001'),
          lot('0001002', '0001'),
          lot('0002001', '0002'),
          lot('0003001', '0003', false)
        ]
      },
      {}
    );

  beforeAll(() => {
    given.floor = floorGiven();
    root = mkdtempSync(join(tmpdir(), 'replay-sites-'));
    vi.stubEnv('SFH_CACHE_DIR', join(root, 'cache'));
    const data = dataDir(root);
    writeJson(join(thingsDir(data), 'manifest.json'), { form: 1, quality: 5, key: 'things-key' });
    writeJson(join(projectsDir(data), 'manifest.json'), {
      form: 1,
      quality: 5,
      key: 'projects-key'
    });
    for (const path of [OFFICE_LIST_PATH, FINISHED_PATH]) {
      cpSync(join(REPO, path), join(root, path), { recursive: true });
    }
    const key = recordKey(root);
    writeData(
      join(root, 'cache', 'replay', 'record', key),
      { projects: [{ id: 'case:1', things: [built, other, officeCase] }] },
      { record: key }
    );
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it('joins each building to its site and leaves other things with none', () => {
    writeLots([{ thing: 'permit:1', rollYear: 2009, lots: [], site }]);
    const { history, context } = theRecord(root);
    const things = new Map(history.projects.flatMap((p) => p.things).map((t) => [t.id, t]));
    expect(things.get('permit:1')!.site).toEqual(site);
    expect(things.get('case:1')!.site).toBeNull();
    expect(history).toMatchObject({ from: '1999-06-01', until: '2025-12-31' });
    expect(context).toEqual({ from: '2005-01-01', until: '2025-12-31', blocks: 2, spreads });
  });

  it('gives each thing its floor, and the jobs and the unsure beside them, to the last day', () => {
    writeLots([]);
    const { history, key } = theRecord(root);
    const things = new Map(history.projects.flatMap((p) => p.things).map((t) => [t.id, t]));
    expect(things.get('permit:1')!.floor).toEqual(floorOf({ housing: 4000 }));
    expect(things.get('case:1')).not.toHaveProperty('floor');
    expect(history.jobs).toEqual([
      { ...given.floor.jobs[0], events: [{ name: 'issued', when: '2024-02-01', also: [] }] },
      given.floor.jobs[2]
    ]);
    expect(history.unsure).toEqual([{ what: 'adds', year: 2025, chance: 0.4 }]);
    expect(history.cannotSay).toEqual([]);
    // The second reading is from the cache.
    expect(theRecord(root)).toEqual({ history, context: expect.anything(), key });
  });

  it('gives the office approvals beside them, each with its project, to the last day', () => {
    writeLots([]);
    const { officeApprovals } = theRecord(root).history;
    expect(officeApprovals!.find((a) => a.id === 'small-2009-2010-1')).toMatchObject({
      project: 'case:1',
      netSqft: 39_691
    });
    expect(officeApprovals!.find((a) => a.id === 'large-2007-2008-3')!.built).toBe('2014-06-13');
    // The list goes on to September 2026.
    const last = officeApprovals!
      .map((a) => a.when.when)
      .sort()
      .at(-1);
    expect(last).toBe('2025-12-04');
  });

  it('has another key when the list of office approvals or the days by hand change', () => {
    writeLots([]);
    for (const path of [OFFICE_LIST_PATH, FINISHED_PATH]) {
      const { key } = theRecord(root);
      appendFileSync(join(root, path), '\n');
      expect(sitesKey(root)).not.toBe(key);
    }
  });

  it('has another key when the floor has', () => {
    writeLots([]);
    const { key } = theRecord(root);
    given.floor = { ...floorGiven(), key: 'another' };
    try {
      expect(theRecord(root).key).not.toBe(key);
    } finally {
      given.floor = floorGiven();
    }
  });

  it('reads from its cache until the lot data changes', () => {
    writeLots([{ thing: 'permit:1', rollYear: 2009, lots: [], site }]);
    const first = theRecord(root);
    const cache = join(root, 'cache', 'replay', 'sites', first.key);
    const cached = { id: 'cached', things: [other] };
    const held = { from: '2001-01-01', until: '2025-12-31', cannotSay: [], told: { blocks: 7 } };
    writeData(cache, { projects: [cached], record: [held] }, { sites: first.key });
    expect(theRecord(root).history.projects).toEqual([cached]);
    expect(theRecord(root).context.blocks).toBe(7);

    writeLots([
      { thing: 'permit:1', rollYear: 2009, lots: [], site: { ...site, combined: false } }
    ]);
    const second = theRecord(root);
    expect(second.key).not.toBe(first.key);
    expect(second.history.projects[0].things.find((t) => t.id === 'permit:1')!.site).toEqual({
      ...site,
      combined: false
    });
  });

  it('has another key when the code that shapes it changes', () => {
    writeLots([]);
    const code = join(root, 'code');
    for (const path of SITES_CODE) cpSync(join(REPO, path), join(code, path));
    expect(SITES_CODE).toEqual(
      expect.arrayContaining([
        'replay/record/floor.ts',
        'replay/record/estimates.ts',
        'replay/record/office.ts'
      ])
    );
    const key = sitesKey(root, code);
    expect(key).toBe(theRecord(root).key);
    appendFileSync(join(code, 'replay/lib/form.ts'), '// changed\n');
    expect(sitesKey(root, code)).not.toBe(key);
  });
});
