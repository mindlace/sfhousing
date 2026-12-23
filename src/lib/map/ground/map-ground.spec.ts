import { readFileSync } from 'node:fs';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { parseManifest } from '$lib/data/manifest';
import { hillGrid } from '../test/hill-grid';
import { createMapGround, groundFiles, type MapGroundOwner } from './map-ground';

const manifest = parseManifest(
  JSON.parse(readFileSync('e2e/fixtures/data/fixture-0/manifest.json', 'utf8'))
);
const files = { terrain: '/data/v/t', ground: '/data/v/g' };
const grid = hillGrid(() => 78, { spanM: 40 });

let warn: MockInstance;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('groundFiles', () => {
  it('needs both files', () => {
    expect(groundFiles({ ...manifest, terrain: '/data/v/t', ground: undefined })).toBeNull();
    expect(groundFiles({ ...manifest, terrain: undefined, ground: '/data/v/g' })).toBeNull();
    expect(groundFiles({ ...manifest, ...files })).toEqual(files);
  });
});

describe('createMapGround', () => {
  it('is flat with no files, and stays so', () => {
    const g = createMapGround(null);
    const changed = vi.fn();
    g.subscribe(changed);
    g.arrive(grid);
    g.fail('404');
    expect([g.state, g.grid]).toEqual(['flat', null]);
    expect(changed).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('is ready once the grid is in, and keeps the first', () => {
    const g = createMapGround(files);
    expect([g.state, g.grid]).toEqual(['loading', null]);
    expect(g.view).toEqual({ nearerShare: 0, gateShift: 0 });
    g.arrive(grid);
    g.arrive(hillGrid(() => 5, { spanM: 40 }));
    expect(g.state).toBe('ready');
    expect(g.grid).toBe(grid);
  });

  it('keeps a grid that comes while it is held until it is let go', () => {
    const g = createMapGround(files);
    const changed = vi.fn();
    g.subscribe(changed);
    g.hold();
    g.arrive(grid);
    expect([g.state, g.grid]).toEqual(['loading', null]);
    expect(changed).not.toHaveBeenCalled();
    g.release();
    expect([g.state, g.grid, changed.mock.calls.length]).toEqual(['ready', grid, 1]);
    g.release();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('let go with no grid yet, takes the grid as it comes; failed while held, is flat', () => {
    const early = createMapGround(files);
    early.hold();
    early.release();
    early.arrive(grid);
    expect(early.state).toBe('ready');
    const failed = createMapGround(files);
    failed.hold();
    failed.arrive(grid);
    failed.fail('terrain failed');
    failed.release();
    expect([failed.state, failed.grid]).toEqual(['flat', null]);
  });

  it.each([
    ['fails', (g: MapGroundOwner) => g.fail('terrain failed')],
    ['is closed', (g: MapGroundOwner) => g.close()]
  ])('lets a grid it keeps back be freed when it %s', async (_, end) => {
    setFlagsFromString('--expose-gc');
    const collect = runInNewContext('gc') as () => void;
    const g = createMapGround(files);
    g.hold();
    const kept = (() => {
      const own = hillGrid(() => 78, { spanM: 40 });
      g.arrive(own);
      return new WeakRef(own);
    })();
    const freed = async () => {
      await new Promise((resolve) => setImmediate(resolve));
      collect();
      return kept.deref() === undefined;
    };
    expect(await freed()).toBe(false);
    end(g);
    expect(await freed()).toBe(true);
  });

  it('goes flat for good on a failure, warning once', () => {
    const g = createMapGround(files);
    g.fail('404');
    g.fail('404');
    g.arrive(grid);
    expect([g.state, g.grid, warn.mock.calls.length]).toEqual(['flat', null, 1]);
  });

  it('goes flat when it fails after the grid is in', () => {
    const g = createMapGround(files);
    g.arrive(grid);
    g.fail('terrain tiles');
    expect([g.state, g.grid]).toEqual(['flat', null]);
  });

  it('says and changes nothing once its map is gone', () => {
    const g = createMapGround(files);
    const changed = vi.fn();
    g.subscribe(changed);
    g.close();
    g.arrive(grid);
    g.fail('404');
    expect([g.state, g.grid]).toEqual(['loading', null]);
    expect(changed).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('tells its subscribers of each change, with the new state in place', () => {
    const g = createMapGround(files);
    const seen: string[] = [];
    const stop = g.subscribe(() => {
      seen.push(g.state);
      stop();
    });
    g.subscribe(() => seen.push(`${g.state} ${g.grid === grid}`));
    g.arrive(grid);
    g.arrive(grid);
    g.fail('404');
    g.fail('404');
    expect(seen).toEqual(['ready', 'ready true', 'flat false']);
  });
});
