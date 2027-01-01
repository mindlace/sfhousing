import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import type { Fetcher } from '../lib/http';
import { writeJson } from '../lib/store';
import { lotFile } from '../lots/map';
import type { Amount } from './form';
import { energyFar, energyOf, fetchEnergy, readEnergy, type EnergyFloor } from './energy';

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'reference-energy-spec-'));
  temps.push(d);
  return d;
};

const lot = (blklot: string, mapblklot = blklot) => ({
  blklot,
  mapblklot,
  active: true,
  lon: null,
  lat: null
});
const lots = lotFile(
  [lot('0001001'), lot('0001002'), lot('0001003', '0001001'), lot('0002001A')],
  []
);

const row = (parcel_number: string, floor_area: string | undefined, more = {}) => ({
  parcel_number,
  floor_area,
  benchmark_year: '2024',
  property_type: 'Office',
  year_built: '1970',
  building_address: '1 TEST ST',
  ...more
});

describe('energyOf', () => {
  it('reads a report that names several parcels onto each of their lots once', () => {
    // 0001/003 is a part of lot 0001001.
    const read = energyOf([row('0001/001, 0001/002, 0001/003', '50000')], lots);
    const floor = { squareFeet: 50000, type: 'Office', yearBuilt: 1970 };
    expect(read.lots).toEqual({ '0001001': [floor], '0001002': [floor] });
    expect(read.unmatched).toBe(0);
  });

  it("keeps a parcel's latest year, and its second building apart", () => {
    const read = energyOf(
      [
        row('0002/001A', '20000', { benchmark_year: '2023' }),
        row('0002/001A', '21000', { year_built: undefined }),
        row('0002/001A-B', '30000'),
        row('0009/009', '40000')
      ],
      lots
    );
    expect(read.lots['0002001A'].map((f) => [f.squareFeet, f.yearBuilt])).toEqual([
      [21000, null],
      [30000, 1970]
    ]);
    expect(read.lots['0009009']).toHaveLength(1);
    expect(read).toMatchObject({ rows: 4, reports: 3, skipped: 0, unmatched: 1 });
  });

  it('counts a row with no parcel or no floor area as skipped', () => {
    const read = energyOf([row('0001/001', undefined), row('0001/002', '0'), row('', '9')], lots);
    expect(read).toMatchObject({ rows: 3, reports: 0, skipped: 3, lots: {} });
  });
});

describe('energyFar', () => {
  const size = { squareFeet: 100_000 } as Amount;
  const floors = (...n: number[]): EnergyFloor[] =>
    n.map((squareFeet) => ({ lot: '0001001', squareFeet, yearBuilt: null, type: 'Office' }));

  it('calls 100,000 far from 350,000 and not from 250,000', () => {
    expect(energyFar(size, floors(350_000), 1)).toBe(true);
    expect(energyFar(size, floors(250_000), 1)).toBe(false);
    expect(energyFar(size, floors(30_000), 1)).toBe(true);
  });

  it('calls nothing far from no floor', () => {
    expect(energyFar({ ...size, squareFeet: 0 }, floors(350_000), 1)).toBe(false);
  });

  it('takes the lean off the reports first', () => {
    expect(energyFar(size, floors(350_000), 1.2)).toBe(false);
    expect(energyFar(size, floors(35_000), 1.2)).toBe(true);
  });

  it('is far only when neither one building of the lot nor all of them agree', () => {
    expect(energyFar(size, floors(90_000, 900_000), 1)).toBe(false);
    expect(energyFar(size, floors(20_000, 20_000), 1)).toBe(false);
    expect(energyFar(size, floors(10_000, 10_000), 1)).toBe(true);
    expect(energyFar(size, [], 1)).toBe(false);
  });
});

/** A repo holding the source's catalogue, with a fetcher that answers one page and counts. */
function setup() {
  const repoRoot = temp();
  mkdirSync(join(repoRoot, 'reference/sizes'), { recursive: true });
  mkdirSync(join(repoRoot, 'pipeline'), { recursive: true });
  writeJson(join(repoRoot, 'pipeline/sources.lock.json'), { sources: [] });
  writeFileSync(
    join(repoRoot, 'reference/sizes/sources.json'),
    readFileSync(join(import.meta.dirname, 'sources.json'))
  );
  const asked: string[] = [];
  const http: Fetcher = {
    get: async (url) => {
      asked.push(url);
      const body = new TextEncoder().encode(JSON.stringify([row('0001/001', '12000')]));
      return { status: 200, headers: new Headers(), body };
    },
    download: async () => {
      throw new Error('not used');
    }
  };
  const at = {
    repoRoot,
    dataDir: join(repoRoot, 'reference/data'),
    rawDir: join(temp(), 'raw'),
    http,
    lots: async () => lots,
    out: () => {},
    err: () => {}
  };
  return { at, asked };
}

describe('sizes fetch', () => {
  it('fetches once, and writes the floors read back by lot', async () => {
    const { at, asked } = setup();
    expect(await fetchEnergy(at)).toBe(0);
    expect(await fetchEnergy(at)).toBe(0);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('/resource/96ck-qcfe.json?');
    expect(decodeURIComponent(asked[0])).not.toContain('building_name');
    expect(readEnergy(at.dataDir)).toEqual(
      new Map([
        ['0001001', [{ lot: '0001001', squareFeet: 12000, yearBuilt: 1970, type: 'Office' }]]
      ])
    );
  });

  it('asks for a restore when a locked file is not in the cache', async () => {
    const { at, asked } = setup();
    await fetchEnergy(at);
    rmSync(at.rawDir, { recursive: true });
    await expect(fetchEnergy(at)).rejects.toThrow(CannotRun);
    expect(asked).toHaveLength(1);
  });

  it('refuses a cached page that is not what the lock says', async () => {
    const { at } = setup();
    await fetchEnergy(at);
    for (const name of readdirSync(at.rawDir)) writeFileSync(join(at.rawDir, name), '[]');
    await expect(fetchEnergy(at)).rejects.toThrow(CannotRun);
    await expect(fetchEnergy(at)).rejects.toThrow('reference/cli.ts restore');
    expect(readEnergy(at.dataDir).size).toBe(1);
  });

  it('cannot read what was never made', () => {
    expect(() => readEnergy(temp())).toThrow(CannotRun);
  });
});
