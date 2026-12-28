import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { projectsDir, thingsDir } from '../../reference/history/output';
import { dataDir, writeJson } from '../../reference/lib/store';
import { writeData } from '../lib/files';
import type { Site } from '../lib/form';
import type { LotRow, SiteBefore } from '../lots/facts';
import { building } from '../test/make';
import { recordKey } from './read';
import { theRecord } from './sites';

const site: Site = { combined: true, earlierUse: 'commercial', lotAreaSqft: 3000 };
const built = building({ id: 'permit:1', homes: 4, events: { authorised: '2010-01-01' } });
const other = building({
  id: 'case:1',
  kind: 'planning-case',
  events: { filed: '1999-06-01' }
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
    root = mkdtempSync(join(tmpdir(), 'replay-sites-'));
    vi.stubEnv('SFH_CACHE_DIR', join(root, 'cache'));
    const data = dataDir(root);
    writeJson(join(thingsDir(data), 'manifest.json'), { form: 1, quality: 5, key: 'things-key' });
    writeJson(join(projectsDir(data), 'manifest.json'), {
      form: 1,
      quality: 5,
      key: 'projects-key'
    });
    const key = recordKey(root);
    writeData(
      join(root, 'cache', 'replay', 'record', key),
      { projects: [{ id: 'case:1', things: [built, other] }] },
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
    expect(history.cannotSay).toEqual(['floor-area']);
    expect(context).toEqual({ from: '2005-01-01', until: '2025-12-31', blocks: 2 });
  });

  it('gives the same record from its cache, and a new one when the lot data changes', () => {
    writeLots([{ thing: 'permit:1', rollYear: 2009, lots: [], site }]);
    const first = theRecord(root);
    expect(theRecord(root)).toEqual(first);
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
});
