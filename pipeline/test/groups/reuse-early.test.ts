import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FRONTS_ID } from '../../lib/fronts/artifact';
import { readLock, type LockEntry } from '../../lib/lock';
import { BOXES_ID } from '../../lib/lidar/artifact';
import { OUTLINES_ID } from '../../lib/outlines/artifact';
import { DECKS_ID } from '../../lib/decks/artifact';
import { GROUND_ID } from '../../lib/ground/artifact';
import { SOLIDS_ID } from '../../lib/solids/artifact';
import { LIDAR_LOCK } from '../../sources/lidar';
import { build, buildChoices, staleWarnings } from '../../steps/build';
import { fake, liveBuild, newCache, resetFakes } from '../helpers/fake-groups';
import { MINI } from '../helpers';
import { edited, editedMini, without, madeFromAnother } from '../helpers/reuse';

vi.mock('../../groups/shared', async () => {
  const { runShared } = await import('../helpers/fake-groups');
  return { runShared };
});
vi.mock('../../groups/simulation', async () => {
  const { runSimulation } = await import('../helpers/fake-groups');
  return { runSimulation, checkFunding: () => {} };
});
vi.mock('../../groups/map', async () => {
  const { runMap } = await import('../helpers/fake-groups');
  return { runMap };
});
vi.mock('../../steps/check', async () => {
  const { checkDataset } = await import('../helpers/fake-groups');
  return { checkDataset };
});

const ownCache = process.env.SFH_CACHE_DIR;
beforeEach(() => {
  resetFakes();
  newCache();
});
afterEach(() => {
  process.env.SFH_CACHE_DIR = ownCache;
});

describe('the order in which a live build asks for its artifacts', () => {
  it.each([
    [OUTLINES_ID, 'outlines'],
    [BOXES_ID, 'boxes'],
    [DECKS_ID, 'decks'],
    [GROUND_ID, 'ground'],
    [SOLIDS_ID, 'solids']
  ])('names %s when the lock has none, and not what is made from it', async (id, command) => {
    await expect(build(edited(without(id)))).rejects.toThrow(
      new RegExp(`^no ${id} in the lock: run npm run pipeline -- ${command}$`)
    );
    expect(fake.ran).toEqual([]);
  });

  it('names the first of several that are not there', async () => {
    await expect(build(edited(without(SOLIDS_ID, GROUND_ID, DECKS_ID)))).rejects.toThrow(
      /^no bridge-decks in the lock/
    );
  });

  it.each([
    ['overture-buildings', OUTLINES_ID, 'outlines'],
    ['datasf-footprints', OUTLINES_ID, 'outlines'],
    [OUTLINES_ID, BOXES_ID, 'boxes'],
    ['protomaps-basemap', DECKS_ID, 'decks'],
    [DECKS_ID, GROUND_ID, 'ground'],
    [BOXES_ID, SOLIDS_ID, 'solids'],
    [GROUND_ID, SOLIDS_ID, 'solids']
  ])('after a new %s names %s first', async (id, artifact, command) => {
    await expect(build(edited(madeFromAnother(id)))).rejects.toThrow(
      new RegExp(`^${artifact} (was|were) derived from .*: run npm run pipeline -- ${command}$`)
    );
    expect(fake.ran).toEqual([]);
  });

  it.each([
    [BOXES_ID, FRONTS_ID, 'fronts'],
    [GROUND_ID, FRONTS_ID, 'fronts'],
    [FRONTS_ID, SOLIDS_ID, 'solids']
  ])('with house fronts, after a new %s names %s first', async (id, artifact, command) => {
    await expect(build(editedMini(madeFromAnother(id), { scratch: true }))).rejects.toThrow(
      new RegExp(`^${artifact} were derived from .*: run npm run pipeline -- ${command}$`)
    );
    expect(fake.ran).toEqual([]);
  });

  it('warns in the same order', async () => {
    const lock = readLock(join(MINI, 'sources.lock.json'));
    const sources = madeFromAnother('config')(madeFromAnother('code')(lock.sources));
    const warnings = await staleWarnings({ sources }, LIDAR_LOCK.fixture, process.cwd(), true);
    const named = warnings.map((w) => w.split(' ')[0]);
    expect(named.filter((id, i) => id !== named[i - 1])).toEqual([
      OUTLINES_ID,
      BOXES_ID,
      'building-roof-fits',
      DECKS_ID,
      GROUND_ID,
      FRONTS_ID,
      SOLIDS_ID
    ]);
  });
});

describe('the LiDAR behind the solids of a live build', () => {
  const blind = (sources: LockEntry[]) =>
    sources.map((s) => {
      const upstreamVersion = s.upstreamVersion.replace(/usgs-lidar-sf=\w{12}/, 'usgs-lidar-sf=-');
      return s.id === SOLIDS_ID ? { ...s, upstreamVersion } : s;
    });

  it('is not asked of a scratch or a fixture build', async () => {
    for (const over of [{ scratch: true }, { datasetVersion: 'fixture-0' }])
      await expect(build(editedMini(blind, over))).resolves.toBeDefined();
  });
});

describe('the house fronts of a live build', () => {
  it('are none: it builds from solids made without them, and says nothing of it', async () => {
    const opts = liveBuild();
    const { outDir } = await build(opts);
    expect(fake.ran).toEqual(['shared', 'simulation', 'map']);
    const { warnings } = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8')) as {
      warnings: string[];
    };
    expect([...opts.lines, ...warnings].filter((l) => l.includes(FRONTS_ID))).toEqual([]);
  });

  it('are refused, as the credit of their photos is gone', async () => {
    await expect(build(editedMini((sources) => sources))).rejects.toThrow(
      /^building-fronts in the lock: house fronts are not in the live dataset, .* take the entry out/
    );
    expect(fake.ran).toEqual([]);
  });

  it('left out of the lock alone, stops on the solids that have them', async () => {
    await expect(build(editedMini(without(FRONTS_ID)))).rejects.toThrow(
      /^building-solids were derived from building-fronts \w{12}, the lock has -: run npm run pipeline -- solids$/
    );
    expect(fake.ran).toEqual([]);
  });

  it('may be in a scratch or a fixture build, with readings hidden too', async () => {
    const hidden = (sources: LockEntry[]) =>
      sources.map((s) => {
        const upstreamVersion = s.upstreamVersion.replace('hide=none', `hide=${'a'.repeat(12)}`);
        return s.id === FRONTS_ID ? { ...s, upstreamVersion } : s;
      });
    for (const over of [{ scratch: true }, { datasetVersion: 'fixture-0' }])
      for (const edit of [(sources: LockEntry[]) => sources, hidden])
        await expect(build(editedMini(edit, over))).resolves.toBeDefined();
  });

  it('says on the console what is stale or missing, as the report does', async () => {
    const opts = edited(without(SOLIDS_ID), { scratch: true });
    const { outDir } = await build(opts);
    const { warnings } = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8')) as {
      warnings: string[];
    };
    const said = opts.lines.filter((l) => l.startsWith('warning: '));
    expect(said).toContainEqual(expect.stringMatching(/^warning: no building-solids artifact/));
    expect(warnings).toEqual(expect.arrayContaining(said.map((l) => l.slice(9))));
    const fixture = liveBuild({ datasetVersion: 'fixture-0' });
    await build(fixture);
    expect(fixture.lines.filter((l) => l.startsWith('warning: '))).toEqual([]);
  });
});

describe('buildChoices', () => {
  const none = { force: [], fresh: false, skipTiles: false };
  it('reads what to run and what to compare with', () => {
    expect(buildChoices([])).toEqual(none);
    expect(buildChoices(['--force', 'map'])).toEqual({ ...none, force: ['map'] });
    expect(buildChoices(['--force', 'map', '--force', 'simulation']).force).toHaveLength(2);
    expect(buildChoices(['--fresh', '--compare'])).toEqual({
      ...none,
      fresh: true,
      compare: true
    });
    expect(buildChoices(['--compare', '2026-12-24-534b9986', '--fresh']).compare).toBe(
      '2026-12-24-534b9986'
    );
    expect(buildChoices(['--fresh', '--compare=2026-12-24-534b9986']).compare).toBe(
      '2026-12-24-534b9986'
    );
    expect(buildChoices(['--force=map', '--force=simulation']).force).toHaveLength(2);
    expect(buildChoices(['--skip-tiles', '--lock', 'a.json'])).toEqual({
      ...none,
      skipTiles: true,
      lock: 'a.json'
    });
    expect(buildChoices(['--lock=a=b.json']).lock).toBe('a=b.json');
  });

  it('reads the options of `all`, which `build` does not take', () => {
    const argv = ['--release', '2026-12-01.0', '--basemap-date=20261201', '--force', 'map'];
    expect(buildChoices(argv, 'all')).toEqual({
      ...none,
      force: ['map'],
      release: '2026-12-01.0',
      basemapDate: '20261201'
    });
    expect(() => buildChoices(argv)).toThrow('--release');
  });

  it.each([
    [['--force', 'roofs'], 'roofs'],
    [['--force'], '--force'],
    [['--force', '--fresh'], '--force'],
    [['--compare'], '--fresh'],
    [['--fresh', '--compare', 'main'], 'main'],
    [['--fresh', '--compare', 'fixture-0'], 'fixture-0'],
    [['--fresh', 'map'], 'map'],
    [['--fresh', '--compare', '--skip-tiles'], '--skip-tiles'],
    [['--forse', 'map'], '--forse'],
    [['--forse=map'], '--forse'],
    [['--force='], '--force'],
    [['--force=roofs'], 'roofs'],
    [['--fresh='], '--fresh'],
    [['--fresh=yes'], 'yes'],
    [['--fresh', '--compare='], '--compare'],
    [['--fresh', '--compare=main'], 'main'],
    [['--compare=2026-12-24-534b9986'], '--fresh'],
    [['--fresh', '--compare', '--compare=2026-12-24-534b9986'], 'twice'],
    [['--skip-tiles', 'x'], 'x'],
    [['--skip-tiles=no'], 'no'],
    [['--lock'], '--lock'],
    [['--lock='], '--lock'],
    [['--lock', '--fresh'], '--lock'],
    [['--lock', 'a', '--lock', 'b'], 'twice'],
    [['map'], 'map'],
    [['-f'], '-f']
  ])('refuses %j', (argv, named) => {
    expect(() => buildChoices(argv)).toThrow(named);
  });
});
