import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run } from '../lib/exec';
import { openDuck } from '../lib/duck';
import { readLock, type Lock } from '../lib/lock';
import { storeBytes } from '../lib/raw';
import { SOURCE_IDS, loadNormalised, normalise, normaliseAll } from '../sources/normalise';
import { loadAddresses } from '../sources/normalise-addresses';
import { loadSimulationSources, normaliseSimulationSources } from '../sources/normalise-simulation';
import { SB79_EXEMPTIONS_CSV } from '../sources/sfbos';
import { materialiseFonts } from '../steps/tiles';
import { MINI } from './helpers';

const tmp = () => mkdtempSync(join(tmpdir(), 'sfh-live-'));

describe('live raw layout (<rawDir>/<sha256>, no extension)', () => {
  it('normalises extensionless GeoJSON pages and a parquet overture file by lock name', async () => {
    const mini = readLock(join(MINI, 'sources.lock.json'));
    const raw = tmp();
    const norm = tmp();
    const db = await openDuck();
    try {
      // Pre-normalise the fixture's overture GeoJSON to the src_overture parquet shape (what
      // fetchOverture writes), then store everything by sha256 like the live fetch does.
      const ov = mini.sources.find((s) => s.id === 'overture-buildings')!;
      const pq = join(tmp(), 'o.parquet');
      await normalise(db, 'overture-buildings', [join(MINI, 'raw', ov.files[0].name)], pq);
      const parts = mini.sources.find((s) => s.id === 'overture-building-parts')!;
      const pqParts = join(tmp(), 'p.parquet');
      await normalise(
        db,
        'overture-building-parts',
        [join(MINI, 'raw', parts.files[0].name)],
        pqParts
      );
      const lock: Lock = { sources: [] };
      for (const s of mini.sources) {
        if (s.id === 'overture-building-parts') {
          const f = storeBytes(raw, 'overture-building-parts.parquet', 'u', readFileSync(pqParts));
          lock.sources.push({ ...s, files: [f] });
          continue;
        }
        if (s.id === 'overture-buildings') {
          const f = storeBytes(raw, 'overture-buildings.parquet', 'u', readFileSync(pq));
          lock.sources.push({ ...s, files: [f] });
        } else if (s.id === 'protomaps-basemap') {
          const files = s.files.map((f) =>
            storeBytes(raw, f.name, f.url, readFileSync(join(MINI, 'raw', f.name)))
          );
          lock.sources.push({ ...s, files });
        } else if (s.id.startsWith('datasf-') || s.id === 'sfbos-sb79-exemptions') {
          const files = s.files.map((f) =>
            storeBytes(raw, f.name, f.url, readFileSync(join(MINI, 'raw', f.name)))
          );
          lock.sources.push({ ...s, files });
        }
      }
      expect(existsSync(join(raw, lock.sources[0].files[0].sha256))).toBe(true);
      const counts = {
        ...(await normaliseAll(db, lock, raw, norm, { ids: SOURCE_IDS })),
        ...(await normaliseSimulationSources(db, lock, raw, norm, {
          exemptionsCsv: SB79_EXEMPTIONS_CSV.fixture
        }))
      };
      expect(counts).toEqual({
        // Lot 19 (3512019) adds a parcel, land-use, attrs and historic row and two roll rows; lots
        // 20-25 (road-like rule) a parcel, land-use and attrs row each, lot 21 two roll rows and
        // lot 22 an Overture building.
        'datasf-parcels': 31,
        'datasf-landuse-2023': 26,
        'datasf-footprints': 3,
        'datasf-neighborhoods': 3,
        'datasf-height-bulk': 8,
        'datasf-parcel-attrs': 31,
        'datasf-assessor-roll': 41,
        'datasf-streets': 5,
        'datasf-city-lands': 4,
        'datasf-historic-status': 21,
        'sfbos-sb79-exemptions': 3,
        'overture-buildings': 14,
        'overture-building-parts': 6,
        'protomaps-basemap': 2
      });
      await loadNormalised(db, norm, SOURCE_IDS);
      await loadSimulationSources(db, norm);
      expect(await loadAddresses(db, lock, raw, norm)).toBe(9);
      const [r] = await db.all<{ n: number }>('SELECT count(*) n FROM src_overture');
      expect(r.n).toBe(14);
      const [pr] = await db.all<{ n: number }>('SELECT count(*) n FROM src_overture_parts');
      expect(pr.n).toBe(6);
      // Extensionless CSV pages still parse with the header and SODA quoting.
      const [roll] = await db.all<{ n: number; u: number }>(
        `SELECT count(DISTINCT parcel_number) n, sum(number_of_units) u FROM src_roll
         WHERE closed_roll_year = 2025`
      );
      // The raw 2025 units: 66 plus lot 3's 5,000 (spec §4.11 RA1 case, before the units rules)
      // plus lot 16's 2 and lot 18's 2 (lots 19 and 21 add a row with 0 each).
      expect(roll).toEqual({ n: 19, u: 5070 });
    } finally {
      db.close();
    }
  });
});

describe('materialiseFonts', () => {
  it('extracts fonts/ from the pinned basemaps-assets tarball', async () => {
    const src = tmp();
    const root = join(src, 'basemaps-assets-abc123');
    mkdirSync(join(root, 'fonts/Noto Sans Regular'), { recursive: true });
    writeFileSync(join(root, 'fonts/Noto Sans Regular/0-255.pbf'), 'pbf');
    writeFileSync(join(root, 'fonts/OFL.txt'), 'licence');
    writeFileSync(join(root, 'README.md'), 'ignored');
    const tgz = join(tmp(), 'f.tgz');
    expect((await run('tar', ['-czf', tgz, '-C', src, 'basemaps-assets-abc123'])).code).toBe(0);
    const raw = tmp();
    const bytes = readFileSync(tgz);
    const f = storeBytes(raw, 'protomaps-fonts.tar.gz', 'u', bytes);
    const lock: Lock = {
      sources: [
        {
          id: 'protomaps-fonts',
          files: [f],
          retrievedAt: 't',
          upstreamVersion: 'c',
          rowCount: 1,
          license: 'OFL-1.1',
          homepage: 'h'
        }
      ]
    };
    const dir = join(tmp(), 'fonts');
    await materialiseFonts(lock, raw, false, dir);
    expect(readFileSync(join(dir, 'Noto Sans Regular/0-255.pbf'), 'utf8')).toBe('pbf');
    expect(readFileSync(join(dir, 'OFL.txt'), 'utf8')).toBe('licence');
    expect(existsSync(join(dir, 'README.md'))).toBe(false);
  });
});
