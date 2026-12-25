import { copyFileSync, existsSync, mkdtempSync, statSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DECKS_FILES, DECKS_ID, parseDeckLines } from '../lib/decks/artifact';
import { readLock, verifyRaw } from '../lib/lock';
import { DECKS_BIN, readDecksBin, writeDeckFiles } from '../steps/deck-files';
import { decksFixtureCommand } from '../steps/decks';
import { miniDeckLines } from './fixtures/mini/mini-decks';
import { MINI } from './helpers';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sfh-decks-test-'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function optsOf() {
  const lockPath = join(dir, 'sources.lock.json');
  copyFileSync(join(MINI, 'sources.lock.json'), lockPath);
  return { lockPath, rawDir: join(dir, 'raw'), linesFile: join(MINI, 'decks.json') };
}
const othersOf = (lockPath: string) => readLock(lockPath).sources.filter((s) => s.id !== DECKS_ID);

describe('decks --fixture', () => {
  it('decks --fixture locks its files by name and keeps the other entries', async () => {
    const o = optsOf();
    const before = othersOf(o.lockPath);
    expect(await decksFixtureCommand(o)).toBe(0);
    const entry = readLock(o.lockPath).sources.find((s) => s.id === DECKS_ID)!;
    expect(entry.files.map((f) => f.name)).toEqual(Object.values(DECKS_FILES));
    expect(entry.files.map((f) => f.url)).toEqual(
      Object.values(DECKS_FILES).map((name) => `derived:${name}`)
    );
    expect(entry).toMatchObject({
      retrievedAt: '2026-10-10T00:00:00.000Z',
      rowCount: 1,
      license: 'ODbL-1.0'
    });
    expect(await verifyRaw({ sources: [entry] }, o.rawDir, { byName: true })).toEqual([]);
    const locked = readFileSync(join(o.rawDir, DECKS_FILES.decks), 'utf8');
    expect(parseDeckLines(JSON.parse(locked))).toEqual(miniDeckLines());
    for (const name of [DECKS_FILES.measured, DECKS_FILES.unseen])
      expect(readFileSync(join(o.rawDir, name), 'utf8')).toBe('[]\n');
    expect(before.length).toBeGreaterThan(20);
    expect(othersOf(o.lockPath)).toEqual(before);
  });

  it('gives the same bytes twice', async () => {
    const o = optsOf();
    const bytes = () =>
      [o.lockPath, ...Object.values(DECKS_FILES).map((name) => join(o.rawDir, name))].map((f) =>
        readFileSync(f, 'utf8')
      );
    await decksFixtureCommand(o);
    const first = bytes();
    await decksFixtureCommand(o);
    expect(bytes()).toEqual(first);
  });
});

describe('writeDeckFiles', () => {
  const groundFile = join(MINI, 'raw/ground-surface/ground.bin');
  const decksFile = join(MINI, 'raw/bridge-decks/decks.json');
  const inputs = {
    measuredFile: join(MINI, 'raw/bridge-decks/measured.json'),
    unseenFile: join(MINI, 'raw/bridge-decks/unseen.json'),
    basemapFile: join(MINI, 'raw/protomaps-basemap.pmtiles'),
    roads: []
  };

  it('writes nothing without the decks or without the ground, and says which', async () => {
    for (const [a, missing] of [
      [{ decksFile: null, groundFile }, 'bridge-decks'],
      [{ decksFile, groundFile: null }, 'ground-surface']
    ] as const) {
      expect(await writeDeckFiles({ ...inputs, ...a, outDir: dir, live: false })).toEqual({
        written: false,
        counts: {},
        warnings: [`no ${missing} artifact: decks.bin not written`],
        lists: null
      });
      expect(existsSync(join(dir, DECKS_BIN))).toBe(false);
    }
  });

  it('writes the landed decks and counts them, their bytes on live builds only', async () => {
    const at = { ...inputs, decksFile, groundFile, outDir: dir };
    const counts = {
      'decks.count': 1,
      'decks.stations': 25,
      'decks.ends.landed': 1,
      'decks.ends.solid': 1,
      'decks.ends.square': 0
    };
    const fixture = await writeDeckFiles({ ...at, live: false });
    expect(fixture).toMatchObject({ written: true, counts, warnings: [] });
    expect(fixture.counts).not.toHaveProperty('decks.bytes');
    const file = join(dir, DECKS_BIN);
    expect((await readDecksBin(file)).map((d) => [d.id, d.ends])).toEqual([
      ['w1', ['solid', 'landed']]
    ]);
    const live = await writeDeckFiles({ ...at, live: true });
    expect(live.counts).toMatchObject({ ...counts, 'decks.bytes': statSync(file).size });
  });
});
