import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { claim, kase, linkClaim, lot, permit } from '../group/fixture';
import { historyRepo } from './history-repo';
import { loadAllThings, loadThings } from './load';

const root = mkdtempSync(join(tmpdir(), 'history-load-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const HELD = permit('201910073782');
const NEW = permit('200011044925');
const LOT = { '0040/017': '0040017' };
const dataDir = historyRepo(
  root,
  [
    claim('datasf-permits-unit-change', HELD, 'status', { id: 'held-status' }),
    linkClaim('datasf-permits-unit-change', HELD, lot('0040/017'), 'blklot', { id: 'held-lot' }),
    claim('datasf-permits-use', HELD, 'status', { id: 'held-use', field: 'proposed_use' }),
    claim('datasf-permits-use', NEW, 'status', { id: 'new-status', field: 'status_date' }),
    linkClaim('datasf-permits-use', NEW, lot('0040/017'), 'blklot', { id: 'new-lot' }),
    claim('hand-office-allocations', kase('1985.244'), 'status', { id: 'office' })
  ],
  LOT
);

describe('loadThings', () => {
  it('holds no thing that only a space source names', () => {
    const seen: string[] = [];
    const { index, things } = loadThings(dataDir, (c) => seen.push(c.id));
    expect([...things.keys()]).toEqual(['permit:201910073782']);
    expect(things.get('permit:201910073782')!.claims.map((c) => c.id)).toEqual([
      'held-lot',
      'held-status'
    ]);
    expect([...index.things.keys()]).toEqual(['permit:201910073782']);
    expect(index.bySite.get('0040017')).toEqual(['permit:201910073782']);
    expect(seen).toEqual(['held-lot', 'held-status']);
  });

  it('holds the same when it shares the claims of every thing', () => {
    const seen: string[] = [];
    const all = loadAllThings(dataDir).things;
    const shared = loadThings(dataDir, (c) => seen.push(c.id), all);
    expect(shared).toEqual(loadThings(dataDir));
    expect(seen).toEqual(['held-lot', 'held-status']);
    expect(all.size).toBe(3);
  });
});

describe('loadAllThings', () => {
  it("holds every thing and claim, the space sources' among them", () => {
    const { index, things } = loadAllThings(dataDir);
    expect([...things.keys()].sort()).toEqual([
      'case:1985.244',
      'permit:200011044925',
      'permit:201910073782'
    ]);
    expect(things.get('permit:201910073782')!.claims.map((c) => c.id)).toEqual([
      'held-lot',
      'held-status',
      'held-use'
    ]);
    expect(index.bySite.get('0040017')).toEqual(['permit:200011044925', 'permit:201910073782']);
  });
});
