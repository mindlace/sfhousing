import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { projectsDir, thingsDir } from '../../reference/history/output';
import { dataDir, writeJson } from '../../reference/lib/store';
import { writeData } from '../lib/files';
import type { Site } from '../lib/form';
import type { LotRow, SiteBefore } from '../lots/facts';
import { building } from '../test/make';
import { recordKey } from './read';
import { SITES_CODE, sitesKey, theRecord } from './sites';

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

  it('reads from its cache until the lot data changes', () => {
    writeLots([{ thing: 'permit:1', rollYear: 2009, lots: [], site }]);
    const first = theRecord(root);
    const cache = join(root, 'cache', 'replay', 'sites', first.key);
    const cached = { id: 'cached', things: [other] };
    const held = { from: '2001-01-01', until: '2025-12-31', cannotSay: [], blocks: 7 };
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
    expect(SITES_CODE).toContain('replay/lib/form.ts');
    const key = sitesKey(root, code);
    expect(key).toBe(theRecord(root).key);
    appendFileSync(join(code, 'replay/lib/form.ts'), '// changed\n');
    expect(sitesKey(root, code)).not.toBe(key);
  });
});
