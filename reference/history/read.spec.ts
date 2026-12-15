import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import type { Claim } from '../lib/claim';
import { claim, kase, permit } from '../group/fixture';
import { newPermit } from '../group/grouping-fixture';
import { repoRoot } from '../test/fixture';
import { groupHere, historyRepo } from './history-repo';
import { writeJson } from '../lib/store';
import { readProjectsManifest, readThingsManifest } from './store';
import { thingHistory, projectHistory, projectOfThing, siteHistory } from './read';
import { historyCommand } from './run';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'history-read-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const P1 = '201901010001';
const P2 = '202002020002';
const K = '2018-000001PRJ';
const CLAIMS: Claim[] = [
  ...newPermit(P1, 'L1', 4),
  claim('datasf-permits-newcon', permit(P1), 'issued', {
    day: '2019-03-01',
    field: 'issued_date',
    values: { permitType: '1' }
  }),
  claim('datasf-permits-newcon', permit(P1), 'status', {
    day: '2019-03-01',
    field: 'status_date',
    figures: { proposedHomes: 4 },
    values: { permitType: '1', status: 'issued' }
  }),
  ...newPermit(P2, 'L1', 6),
  claim('datasf-planning-projects', kase(K), 'filed', {
    day: '2018-01-01',
    field: 'open_date',
    measure: 'planning-cases'
  })
];

function committed(): string {
  const root = temp();
  const dataDir = historyRepo(root, CLAIMS, { L1: '0001001' });
  groupHere(root, dataDir);
  const err: string[] = [];
  const code = historyCommand({ repoRoot, dataDir, out: () => {}, err: (l) => err.push(l) });
  expect(err).toEqual([]);
  expect(code).toBe(0);
  return dataDir;
}

describe('reading the committed history', () => {
  const dataDir = committed();

  it('reads one thing, its events and figures, from its bucket', () => {
    // Every other bucket of the three folders goes: a read of one would fail.
    for (const folder of ['things', 'events', 'figures'])
      for (const f of readdirSync(join(dataDir, 'history', 'things', folder)))
        if (f !== '2019.ndjson.br') rmSync(join(dataDir, 'history', 'things', folder, f));
    const s = thingHistory(dataDir, permit(P1))!;
    expect(s.thing.id).toBe(`thing#permit:${P1}`);
    expect(s.thing.values.kind).toBe('building');
    // The issued day dates permit issued and, with no first construction document, authorised.
    expect(s.events.map((e) => e.values.event)).toEqual(['authorised', 'permit-issued']);
    expect(s.figures.map((f) => f.values.figure)).toEqual(['homesPermitted']);
    expect(s.figures[0].figures.value).toBe(4);
    expect(thingHistory(dataDir, permit('201907070007'))).toBeNull();
  });

  it("finds a thing's project and a project's item", () => {
    expect(projectOfThing(dataDir, permit(P2))).toBe(`permit:${P2}`);
    expect(projectOfThing(dataDir, permit('201907070007'))).toBeNull();
    const item = projectHistory(dataDir, `permit:${P2}`)!;
    expect(item.id).toBe(`history#permit:${P2}`);
    expect(item.from).toEqual([`thing#permit:${P2}`]);
    expect(projectHistory(dataDir, 'permit:201907070007')).toBeNull();
  });

  it('finds a site by its lot', () => {
    const site = siteHistory(dataDir, '0001001')!;
    expect(site.id).toBe('site#0001001');
    expect(siteHistory(dataDir, '0009999')).toBeNull();
  });

  it('cannot run on a manifest that is not a history manifest of form 1', () => {
    const dir = temp();
    const path = join(dir, 'history', 'things', 'manifest.json');
    writeJson(path, { form: 2, key: 'k', quality: 11 });
    expect(() => readThingsManifest(dir)).toThrow(CannotRun);
    expect(() => readThingsManifest(dir)).toThrow(/form 2, expected 1/);
    writeJson(path, { form: 1, key: 'k' });
    expect(() => readThingsManifest(dir)).toThrow(/not a history manifest/);
    writeJson(join(dir, 'history', 'projects', 'manifest.json'), { form: 2, quality: 11 });
    expect(() => readProjectsManifest(dir)).toThrow(CannotRun);
  });

  it('cannot run with no history', () => {
    expect(() => thingHistory(temp(), permit(P1))).toThrow(CannotRun);
    expect(() => projectHistory(temp(), `permit:${P1}`)).toThrow(/history/);
  });
});
