// Each invariant fails on a mutated fixture.
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  readdirSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  decodeScenarioPayload,
  encodeScenarioPayload,
  type ScenarioParcels
} from '../../src/lib/data/scenario-codec';
import { encodeTransit } from '../../src/lib/data/transit-codec';
import {
  SB79_STATUSES,
  S207_STATUSES,
  NULL_CAP,
  decodePolicyPayload,
  encodePolicyPayload,
  type PolicyParcels
} from '../../src/lib/data/policy-codec';
import { parseManifest } from '../../src/lib/data/manifest';
import { checkPolicy } from '../steps/check-policy';
import { tinyNetwork } from '../../src/lib/data/fixtures/transit-tiny';
import { FIXTURE_PROFILE, FREEWAY_LAND_JSON, LIVE_PROFILE } from '../config';
import type { InvariantResult } from '../lib/invariant-result';
import { QUALITY_REPORT_MD, QUALITY_RULES, makeQuality } from '../lib/quality';
import { deriveProjects } from '../project-records/derive';
import {
  checkV21,
  checkV22,
  checkV23,
  checkV24,
  type V2xInputs
} from '../project-records/invariants';
import {
  CALIBRATION_CHECK_IDS,
  checkDataset as checkDatasetOf,
  checkV30,
  checkV37,
  checkV43,
  checkV44,
  checkV47,
  maxOf,
  type CheckExtras
} from '../steps/check';
import { fixture } from '../steps/fixture';
import { contentAddress } from '../steps/manifest';
import { countPieceFlaws } from '../steps/mesh-tile-checks';
import { cube, withoutTriangle } from './solid-meshes';
import { PROJECTS_JSON } from '../steps/projects';
import { miniProjectInput } from './fixtures/mini/projects-raw';
import { PARCELS_BIN, POLICY_BIN } from '../lib/scenario-files';
import { readFreewayLandSet } from '../lib/freeway-land';

/** The fixture's freeway-land catalog (lot 19), which `check` reads for a fixture version. */
const FREEWAY_LAND = readFreewayLandSet(FREEWAY_LAND_JSON.fixture);
/** checkDataset with the fixture catalog, as the build and `check` pass it. */
const checkDataset: typeof checkDatasetOf = (dir, profile, extras) =>
  checkDatasetOf(dir, profile, { freewayLand: FREEWAY_LAND, ...extras });

let base: string;
/** The fixture build's derived cache root (kept, so the T14 report can be read). */
let derived: string;
let counts: Record<string, number>;
/** What the build measured: V20's snapshot day, V21-V24, V28-V29, V42, carried as `check` does. */
let measured: Pick<CheckExtras, 'asOf' | 'projectChecks' | 'calibrationChecks'>;
beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), 'sfh-inv-'));
  derived = mkdtempSync(join(tmpdir(), 'sfh-inv-derived-'));
  expect(await fixture({ outDir: base, skipTiles: true, derivedRoot: derived })).toBe(0);
  const report = JSON.parse(readFileSync(join(base, 'report.json'), 'utf8')) as {
    counts: Record<string, number>;
    invariants: InvariantResult[];
  };
  counts = report.counts;
  measured = {
    asOf: counts['projects.asOf'],
    projectChecks: report.invariants.filter((r) => ['V21', 'V22', 'V23', 'V24'].includes(r.id)),
    calibrationChecks: report.invariants.filter((r) =>
      (CALIBRATION_CHECK_IDS as readonly string[]).includes(r.id)
    )
  };
});
const copy = () => {
  const d = mkdtempSync(join(tmpdir(), 'sfh-inv-m-'));
  cpSync(base, d, { recursive: true });
  return d;
};
const failed = async (dir: string, c = counts, extra: object = {}) =>
  (
    await checkDataset(dir, FIXTURE_PROFILE, {
      counts: c,
      reencodeIdentical: true,
      ...measured,
      ...extra
    })
  )
    .filter((r) => !r.ok)
    .map((r) => r.id);
/** V21-V24 as the project-records step computes them, with the fixture profile's thresholds. */
const projectChecks = (i: V2xInputs, rerunIdentical = true): InvariantResult[] => [
  checkV21(i, FIXTURE_PROFILE.pipelineCoverageMin),
  checkV22(i, FIXTURE_PROFILE.hiNet, {
    year: FIXTURE_PROFILE.rhnaYearTol,
    total: FIXTURE_PROFILE.rhnaTotalTol
  }),
  checkV23(i, rerunIdentical),
  checkV24(i)
];
/** The mini records' V21-V24 inputs, after `mutate`. */
const inputs = (mutate: (i: V2xInputs) => void = () => {}): V2xInputs => {
  const i = structuredClone(deriveProjects(miniProjectInput()).checks);
  mutate(i);
  return i;
};
const editProjects = (dir: string, f: (p: { projects: Record<string, unknown>[] }) => void) => {
  const p = join(dir, PROJECTS_JSON);
  const j = JSON.parse(readFileSync(p, 'utf8'));
  f(j);
  writeFileSync(p, JSON.stringify(j));
};
/** A copy whose manifest names every file by content, as a live build's does. */
const contentCopy = async (): Promise<string> => {
  const d = copy();
  const file = join(d, 'manifest.json');
  const address = await contentAddress(d, 'fixture-0');
  const text = readFileSync(file, 'utf8');
  writeFileSync(
    file,
    text.replace(/"\/data\/fixture-0\/([^"]+)"/g, (_, name: string) => `"${address(name)}"`)
  );
  return d;
};
const editChunk = (dir: string, f: (c: Record<string, unknown>) => void) => {
  const p = join(dir, 'parcels', readdirSync(join(dir, 'parcels'))[0]);
  const c = JSON.parse(readFileSync(p, 'utf8'));
  f(c);
  writeFileSync(p, JSON.stringify(c));
};
const result = async (dir: string, id: string, c = counts) =>
  (await checkDataset(dir, FIXTURE_PROFILE, { counts: c, reencodeIdentical: true })).find(
    (r) => r.id === id
  )!;
/** V20 on `dir` with the snapshot day the build measured. */
const measuredV20 = async (dir: string) =>
  (await checkDataset(dir, FIXTURE_PROFILE, { counts, reencodeIdentical: true, ...measured })).find(
    (r) => r.id === 'V20'
  )!;
/** Decode the copy's parcels.bin, mutate the decoded payload, re-encode and write it back. */
const editScenario = (dir: string, f: (p: ScenarioParcels) => void) => {
  const file = join(dir, PARCELS_BIN);
  const p = decodeScenarioPayload(new Uint8Array(inflateRawSync(readFileSync(file))));
  f(p);
  writeFileSync(file, deflateRawSync(encodeScenarioPayload(p)));
};
/** A copy whose policy.bin row of parcel `id` is edited by `f` (re-encoded, still decodes). */
const editPolicyRow = (id: string, f: (pol: PolicyParcels, i: number) => void) => {
  const d = copy();
  const file = join(d, POLICY_BIN);
  const s = decodeScenarioPayload(
    new Uint8Array(inflateRawSync(readFileSync(join(d, PARCELS_BIN))))
  );
  const pol = decodePolicyPayload(new Uint8Array(inflateRawSync(readFileSync(file))), s);
  f(pol, s.index.get(id)!);
  writeFileSync(file, deflateRawSync(encodePolicyPayload(pol)));
  return d;
};

describe('invariants', () => {
  it('all pass on the unmutated fixture', async () => {
    expect(await failed(base)).toEqual([]);
  });
  it('V1 fails when units drift', async () => {
    const d = copy();
    editChunk(d, (c) => {
      (c.units as number[])[0] += 50;
    });
    expect(await failed(d)).toContain('V1');
  });
  it('V2 fails when parcel count differs from source', async () => {
    expect(
      await failed(base, {
        ...counts,
        'parcels.distinct_active_ids': counts['parcels.emitted'] + 1
      })
    ).toContain('V2');
  });
  it('V3 fails on low land-use match', async () => {
    expect(await failed(base, { ...counts, 'landuse.matched_parcels': 1 })).toContain('V3');
  });
  it('V4 fails on an unknown landuse value', async () => {
    expect(await failed(base, { ...counts, 'landuse.unknown_values': 1 })).toContain('V4');
  });
  it('V5 fails on low height coverage with the fallback hint', async () => {
    const r = await checkDataset(base, FIXTURE_PROFILE, {
      counts: { ...counts, 'buildings.hs3': counts['buildings.kept'] },
      reencodeIdentical: true
    });
    expect(r.find((x) => x.id === 'V5')!.detail).toMatch(
      /^height coverage .*%: set config\.renderSource='datasf'$/
    );
  });
  it('V6 fails when piece area lacks parcelId', async () => {
    expect(await failed(base, { ...counts, 'pieces.area_with_parcel_m2': 0 })).toContain('V6');
  });
  it('V7 fails on an unknown neighborhood', async () => {
    const d = copy();
    editChunk(d, (c) => {
      (c.dict as { neighborhood: string[] }).neighborhood[0] = 'Atlantis';
    });
    expect(await failed(d)).toContain('V7');
  });
  it('V8 fails when a parcel appears in two chunks', async () => {
    const d = copy();
    const p = readdirSync(join(d, 'parcels'))[0];
    cpSync(join(d, 'parcels', p), join(d, 'parcels', 'dup.json'));
    // The checker reads chunks from the manifest, so list the duplicate there too.
    const m = JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8'));
    m.chunks.push({
      ...m.chunks[0],
      cellId: '999_999',
      url: m.chunks[0].url.replace(/[^/]+\.json$/, 'dup.json')
    });
    writeFileSync(join(d, 'manifest.json'), JSON.stringify(m));
    expect(await failed(d)).toContain('V8');
  });
  it('V8 fails on a duplicated id even when Σ parcelCount still matches', async () => {
    const d = copy();
    // Same count and columns: record 1 takes record 0's id, so one id is doubled, one is missing.
    editChunk(d, (c) => {
      const ids = c.id as string[];
      ids[1] = ids[0];
    });
    const r = await checkDataset(d, FIXTURE_PROFILE, { counts, reencodeIdentical: true });
    const v8 = r.find((x) => x.id === 'V8')!;
    expect(v8.ok).toBe(false);
    expect(v8.detail).toMatch(/more than one chunk/);
    // 25 mini lots with lots 19-25.
    expect(v8.detail).toMatch(/24 distinct ids ≠ V2 25/);
    expect(v8.detail).not.toMatch(/Σ parcelCount/);
  });
  it('V7 fails on an empty polygon', async () => {
    const d = copy();
    editChunk(d, (c) => {
      const rings = c.rings as number[][];
      const nv = rings[0].reduce((a, b) => a + b, 0);
      rings[0] = [];
      (c.xy as number[]).splice(0, 2 * nv); // record 0's vertices come first
    });
    const r = await checkDataset(d, FIXTURE_PROFILE, { counts, reencodeIdentical: true });
    const v7 = r.find((x) => x.id === 'V7')!;
    expect(v7.ok).toBe(false);
    expect(v7.detail).toMatch(/1 empty polygon/);
    expect(r.find((x) => x.id === 'V8')!.ok).toBe(true); // still decodes consistently
  });
  it('V9 fails on an oversized chunk', async () => {
    expect(
      (
        await checkDataset(
          base,
          { ...FIXTURE_PROFILE, maxChunkParcels: 1 },
          { counts, reencodeIdentical: true }
        )
      ).find((r) => r.id === 'V9')!.ok
    ).toBe(false);
  });
  it('V10 fails when max height is out of range', async () => {
    const d = copy();
    editChunk(d, (c) => {
      (c.height as number[])[0] = 500;
    });
    expect(await failed(d)).toContain('V10');
  });
  it('V11 fails on an oversized manifest budget', async () => {
    expect(
      (
        await checkDataset(
          base,
          { ...FIXTURE_PROFILE, manifestMax: 10 },
          { counts, reencodeIdentical: true }
        )
      ).find((r) => r.id === 'V11')!.ok
    ).toBe(false);
  });
  it('V12 fails when re-encoding differs', async () => {
    expect(await failed(base, counts, { reencodeIdentical: false })).toContain('V12');
  });
  it('V14 passes on a small valid network', async () => {
    const d = copy();
    writeFileSync(join(d, 'transit.json'), encodeTransit(tinyNetwork()));
    const profile = {
      ...FIXTURE_PROFILE,
      transitMinStops: 2,
      transitHeavyRailStations: ['Fixture Station']
    };
    const r = await checkDataset(d, profile, { counts, reencodeIdentical: true });
    expect(r.find((x) => x.id === 'V14')).toMatchObject({
      ok: true,
      detail: '2 stops, 2 patterns, 1 heavy-rail stops'
    });
  });
  it('V14 fails when a named station has no heavy-rail service', async () => {
    const d = copy();
    writeFileSync(join(d, 'transit.json'), encodeTransit(tinyNetwork()));
    const profile = {
      ...FIXTURE_PROFILE,
      transitMinStops: 2,
      transitHeavyRailStations: ['Embarcadero']
    };
    const v14 = (await checkDataset(d, profile, { counts, reencodeIdentical: true })).find(
      (x) => x.id === 'V14'
    )!;
    expect(v14.ok).toBe(false);
    expect(v14.detail).toMatch(/no heavy-rail service at Embarcadero/);
  });
  it('V14 fails when the manifest has no transit', async () => {
    const d = copy();
    const m = JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8'));
    delete m.transit;
    writeFileSync(join(d, 'manifest.json'), JSON.stringify(m));
    const v14 = (await checkDataset(d, FIXTURE_PROFILE, { counts, reencodeIdentical: true })).find(
      (x) => x.id === 'V14'
    )!;
    expect(v14.ok).toBe(false);
    expect(v14.detail).toMatch(/manifest has no transit/);
  });
  it('V14 fails on too few stops or an undecodable transit.json', async () => {
    const d = copy();
    writeFileSync(join(d, 'transit.json'), encodeTransit(tinyNetwork()));
    expect(await failed(d)).toContain('V14'); // 2 stops < 8
    writeFileSync(join(d, 'transit.json'), '{"format":"nope"}');
    const v14 = (await checkDataset(d, FIXTURE_PROFILE, { counts, reencodeIdentical: true })).find(
      (x) => x.id === 'V14'
    )!;
    expect(v14.detail).toMatch(/^transit\.json: /);
  });
  it('V15 fails on a wrong count', async () => {
    expect(
      await failed(base, { ...counts, 'parcels.emitted': counts['parcels.emitted'] + 1 })
    ).toContain('V15');
  });
  it('V15 fails when parcels.bin is corrupt', async () => {
    const d = copy();
    writeFileSync(join(d, PARCELS_BIN), Buffer.from('not a deflate stream'));
    const r = await checkDataset(d, FIXTURE_PROFILE, { counts, reencodeIdentical: true });
    const v15 = r.find((x) => x.id === 'V15')!;
    expect(v15.ok).toBe(false);
    expect(v15.detail).toMatch(/parcels\.bin/);
  });
  it('V15-V19 fail with a message when parcels.bin is missing', async () => {
    const d = copy();
    rmSync(join(d, PARCELS_BIN));
    const r = await checkDataset(d, FIXTURE_PROFILE, { counts, reencodeIdentical: true });
    for (const id of ['V15', 'V16', 'V17', 'V18', 'V19']) {
      const v = r.find((x) => x.id === id)!;
      expect(v.ok, id).toBe(false);
      expect(v.detail, id).toMatch(/parcels\.bin/);
    }
  });
  it('V15 fails when a cell id differs from the chunk cellId', async () => {
    const d = copy();
    editScenario(d, (p) => {
      p.cells[0].cellId = '99_99';
    });
    const v15 = await result(d, 'V15');
    expect(v15.ok).toBe(false);
    // Cell 0 holds 22 lots, lots 19-25 among them.
    expect(v15.detail).toMatch(/22 id\(s\) whose cell ≠ their chunk's cellId/);
  });
  it('V15 fails when an id is in no chunk', async () => {
    const d = copy();
    editScenario(d, (p) => {
      const i = p.id.indexOf('3512001');
      p.id[i] = '3512001X'; // sorts between 3512001 and 3512002, so the order is kept
    });
    const v15 = await result(d, 'V15');
    expect(v15.ok).toBe(false);
    expect(v15.detail).toMatch(/1 id\(s\) in no chunk/);
  });
  it('V15 fails when the chunk record count differs from count', async () => {
    const d = copy();
    // A second manifest chunk with the same records doubles the chunk record count.
    const p = readdirSync(join(d, 'parcels'))[0];
    cpSync(join(d, 'parcels', p), join(d, 'parcels', 'dup.json'));
    const m = JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8'));
    m.chunks.push({
      ...m.chunks[0],
      cellId: '999_999',
      url: m.chunks[0].url.replace(/[^/]+\.json$/, 'dup.json')
    });
    writeFileSync(join(d, 'manifest.json'), JSON.stringify(m));
    const v15 = await result(d, 'V15');
    expect(v15.ok).toBe(false);
    // 25 lots with lots 19-25; the doubled chunk holds 22 of them.
    expect(v15.detail).toMatch(/47 chunk records ≠ count 25/);
  });
  it('V16 fails when too few eligible parcels have a district', async () => {
    const d = copy();
    editScenario(d, (p) => {
      p.districts.push('');
      p.district[p.index.get('3512001')!] = p.districts.length - 1;
    });
    const v16 = await result(d, 'V16');
    expect(v16.ok).toBe(false);
    // 15 of 16 (lot 25 eligible; road-like lots 20-24 are not)
    expect(v16.detail).toMatch(/eligible with a district 93\.8% < 100%/);
  });
  it('V16 fails on a parse failure', async () => {
    expect(await failed(base, { ...counts, 'scenario.height.parse_fail': 1 })).toContain('V16');
  });
  it('V17 fails when a hostable flag disagrees', async () => {
    const d = copy();
    editScenario(d, (p) => {
      const i = p.hostable.indexOf(1);
      p.hostable[i] = 0;
    });
    const r = await failed(d);
    expect(r).toContain('V17');
    expect(r).not.toContain('V15'); // the mutated file still decodes and re-encodes
  });
  it('V17 fails when a hostableBase flag disagrees', async () => {
    const d = copy();
    editScenario(d, (p) => {
      const i = p.hostableBase.indexOf(1);
      p.hostableBase[i] = 0;
    });
    const v17 = await result(d, 'V17');
    expect(v17.ok).toBe(false);
    expect(v17.detail).toMatch(/1 hostableBase flag\(s\) disagree/);
  });
  it('V17 fails when an ineligible parcel is hostable', async () => {
    const d = copy();
    editScenario(d, (p) => {
      p.hostable[p.index.get('3512007')!] = 1; // lot 7: not eligible
    });
    const v17 = await result(d, 'V17');
    expect(v17.ok).toBe(false);
    expect(v17.detail).toMatch(/1 hostable flag\(s\) disagree/);
  });
  it('V17 fails when a road-like row is eligible in parcels.bin', async () => {
    // Lot 22 is road-like (r3): its chunk record carries rl, so the scenario rule says ineligible.
    const d = copy();
    editScenario(d, (p) => {
      p.eligible[p.index.get('3512022')!] = 1;
    });
    const v17 = await result(d, 'V17');
    expect(v17.ok).toBe(false);
    expect(v17.detail).toMatch(/1 eligible flag\(s\) disagree with the chunk record/);
  });
  it('V17 reads eligibility from flags bit 5: a no-land-use parcel with homes is eligible', async () => {
    // Lot 9 has no land-use row (chunk `eligible` false). With roll homes it is eligible in the
    // scenario (sd.landuse.none-with-units), whatever its chunk eligibility. (Its options.bin row,
    // built on 0 homes and no eligibility, has no option, so it stays unhostable.)
    const d = copy();
    editScenario(d, (p) => {
      const i = p.index.get('3512009')!;
      expect(p.eligible[i]).toBe(0);
      p.existingUnits[i] = 2;
      p.eligible[i] = 1;
    });
    const v17 = await result(d, 'V17');
    expect(v17).toMatchObject({
      ok: true,
      detail: expect.stringMatching(/^hostable 13\/17 eligible/)
    });
  });
  it('V17 fails when the eligible flag disagrees with the chunk record and the T14 rule', async () => {
    const d = copy();
    editScenario(d, (p) => {
      p.eligible[p.index.get('3512009')!] = 1; // lot 9: no land-use row and no homes
      p.eligible[p.index.get('3512007')!] = 1; // lot 7: OPENSPACE stays excluded
      const i = p.index.get('3512001')!; // lot 1: eligible chunk record
      p.eligible[i] = 0;
      p.hostable[i] = 0;
      p.hostableBase[i] = 0;
    });
    const v17 = await result(d, 'V17');
    expect(v17.ok).toBe(false);
    expect(v17.detail).toMatch(/3 eligible flag\(s\) disagree with the chunk record/);
  });
  it('V17 fails when a parcel whose eligible flag is 0 is hostable', async () => {
    const d = copy();
    editScenario(d, (p) => {
      p.eligible[p.index.get('3512001')!] = 0; // lot 1 stays hostable
    });
    const v17 = await result(d, 'V17');
    expect(v17.ok).toBe(false);
    expect(v17.detail).toMatch(/1 hostable flag\(s\) disagree/);
  });
  it("V17 fails when the step's hostable flags disagree with its own candidates", async () => {
    for (const k of ['scenario.hostable_mismatch', 'scenario.hostable_base_mismatch']) {
      const v17 = await result(base, 'V17', { ...counts, [k]: 1 });
      expect(v17.ok, k).toBe(false);
      expect(v17.detail, k).toContain(`${k} 1 ≠ 0`);
    }
  });
  it('V17 fails when a parcel without an envelope is hostable', async () => {
    const d = copy();
    editScenario(d, (p) => {
      const i = p.index.get('3512012')!; // lot 12: eligible, envelope 0
      p.hostable[i] = 1;
      p.hostableBase[i] = 1;
    });
    const v17 = await result(d, 'V17');
    expect(v17.ok).toBe(false);
    expect(v17.detail).toMatch(/1 hostable flag\(s\) disagree/);
    expect(v17.detail).toMatch(/1 hostableBase flag\(s\) disagree/);
  });
  it('V17 checks the flags against options.bin both ways: a cleared flag fails too', async () => {
    const d = copy();
    editScenario(d, (p) => {
      const i = p.index.get('3512001')!; // lot 1: hostable, base and FZP
      p.hostable[i] = 0;
      p.hostableBase[i] = 0;
    });
    const v17 = await result(d, 'V17');
    expect(v17.ok).toBe(false);
    expect(v17.detail).toMatch(/1 hostable flag\(s\) disagree with eligibility and options/);
    expect(v17.detail).toMatch(/1 hostableBase flag\(s\) disagree with eligibility and options/);
  });
  it('V17 fails when a Local Program lot has an FZP cap', async () => {
    const d = copy();
    editScenario(d, (p) => {
      const i = p.localProgram.indexOf(1);
      p.fzpCap[i] = 3;
    });
    const v17 = await result(d, 'V17');
    expect(v17.ok).toBe(false);
    expect(v17.detail).toMatch(/1 Local Program lot\(s\) with an FZP cap/);
  });
  it('V17 does not warn when the FZP net total is in band', async () => {
    const v17 = await result(base, 'V17', { ...counts, 'scenario.capacity.fzp_net_total': 780000 });
    // Lot 25 included; road-like lots 20-24 are not eligible.
    expect(v17).toMatchObject({ ok: true, detail: 'hostable 13/16 eligible' });
  });
  it('V17 passes with a warning when the FZP net total is far from the cross-check', async () => {
    const v17 = (
      await checkDataset(base, FIXTURE_PROFILE, { counts, reencodeIdentical: true })
    ).find((x) => x.id === 'V17')!;
    expect(v17.ok).toBe(true);
    expect(v17.detail).toMatch(/warn: FZP net capacity 61 outside/);
  });
  it('V18 fails on a missing roll year', async () => {
    expect(
      await failed(base, { ...counts, 'scenario.panel.years': counts['scenario.panel.years'] - 1 })
    ).toContain('V18');
  });
  it('V18 fails on a feature mismatch', async () => {
    expect(await failed(base, { ...counts, 'scenario.panel.feature_mismatch': 1 })).toContain(
      'V18'
    );
  });
  it('V18 reports the cap-period exclusions by code and stays ok', async () => {
    const v18 = await result(base, 'V18', {
      ...counts,
      'scenario.v18.cap_period_differs': 3,
      'scenario.v18.cap_period_differs.RM-1': 2,
      'scenario.v18.cap_period_differs.RC-3': 1
    });
    expect(v18.ok).toBe(true);
    expect(v18.detail).toMatch(/base cap differs by period on 3 parcels \(RC-3 1, RM-1 2\)/);
  });
  it('V18 fails when a T11 baseCap differs from the parcel’s own pre-FZP cap', async () => {
    const v18 = await result(base, 'V18', { ...counts, 'scenario.v18.basecap_mismatch': 2 });
    expect(v18.ok).toBe(false);
    expect(v18.detail).toMatch(
      /scenario\.v18\.basecap_mismatch 2 ≠ 0 \(T11 baseCap differs from sc_parcel\.cap_prefzp\)/
    );
    const c = { ...counts };
    delete c['scenario.v18.basecap_mismatch'];
    expect(await failed(base, c)).toContain('V18');
  });
  it('V18 fails when a code outside RM and RC differs by cap period', async () => {
    const v18 = await result(base, 'V18', {
      ...counts,
      'scenario.v18.cap_period_differs': 3,
      'scenario.v18.cap_period_differs.RM-1': 1,
      'scenario.v18.cap_period_differs.NC-1': 1,
      'scenario.v18.cap_period_differs.none': 1
    });
    expect(v18.ok).toBe(false);
    expect(v18.detail).toMatch(
      /cap-period difference outside the RM and RC families \(Ord\. 292-24\): NC-1, none/
    );
    // A split code with an RM or RC component is inside the families.
    const split = await result(base, 'V18', {
      ...counts,
      'scenario.v18.cap_period_differs': 1,
      'scenario.v18.cap_period_differs.RH-2|RM-1': 1
    });
    expect(split.ok).toBe(true);
  });
  it('V18 still fails on a feature mismatch when caps differ by period', async () => {
    const v18 = await result(base, 'V18', {
      ...counts,
      'scenario.v18.cap_period_differs': 1,
      'scenario.v18.cap_period_differs.RM-1': 1,
      'scenario.panel.feature_mismatch': 1
    });
    expect(v18.ok).toBe(false);
    expect(v18.detail).toMatch(/scenario\.panel\.feature_mismatch 1 ≠ 0/);
  });
  it('V18 fails when the cap-period count is missing or disagrees with its breakdown', async () => {
    const c = { ...counts };
    delete c['scenario.v18.cap_period_differs'];
    expect(await failed(base, c)).toContain('V18');
    expect(
      await failed(base, {
        ...counts,
        'scenario.v18.cap_period_differs': 2,
        'scenario.v18.cap_period_differs.RM-1': 1
      })
    ).toContain('V18');
  });
  it('V18 fails when too few eligible parcels have a latest-year roll row', async () => {
    const v18 = await result(base, 'V18', {
      ...counts,
      'scenario.roll.latest_eligible_matched': 11
    });
    expect(v18.ok).toBe(false);
    expect(v18.detail).toMatch(/eligible with a latest-year roll row 68\.8% < 81\.25%/);
  });
  it('V18 counts hostable_base for every panel roll year, each within 5% of the year before', async () => {
    const keys = Object.keys(counts)
      .filter((k) => k.startsWith('scenario.panel.hostable_base.'))
      .sort();
    expect(keys).toEqual([
      'scenario.panel.hostable_base.2023',
      'scenario.panel.hostable_base.2024',
      'scenario.panel.hostable_base.2024.both',
      'scenario.panel.hostable_base.2024.both_prev',
      'scenario.panel.hostable_base.2024.both_rows',
      'scenario.panel.hostable_base.2025',
      'scenario.panel.hostable_base.2025.both',
      'scenario.panel.hostable_base.2025.both_prev',
      'scenario.panel.hostable_base.2025.both_rows'
    ]);
    const v18 = await result(base, 'V18');
    expect(v18.ok).toBe(true);
    expect(v18.detail).toMatch(
      /hostable_base year-on-year change \(parcels in both years\) ≤ 0% ≤ 5%/
    );
  });
  it('V18 fails when hostable_base changes by more than 5% between roll years', async () => {
    const prev = counts['scenario.panel.hostable_base.2025.both_prev'];
    const v18 = await result(base, 'V18', {
      ...counts,
      'scenario.panel.hostable_base.2025.both': Math.ceil(prev * 1.05) + 1
    });
    expect(v18.ok).toBe(false);
    expect(v18.detail).toMatch(/hostable_base 2024 → 2025 changes by \S+% > 5%/);
    // A change of exactly 5%, up or down, passes.
    const at = await result(base, 'V18', {
      ...counts,
      'scenario.panel.hostable_base.2024.both_prev': 100,
      'scenario.panel.hostable_base.2024.both': 105,
      'scenario.panel.hostable_base.2025.both_prev': 100,
      'scenario.panel.hostable_base.2025.both': 95
    });
    expect(at.ok).toBe(true);
  });
  it('V18 fails when a roll year has no hostable_base counts', async () => {
    const c = { ...counts };
    delete c['scenario.panel.hostable_base.2024'];
    const v18 = await result(base, 'V18', c);
    expect(v18.ok).toBe(false);
    expect(v18.detail).toMatch(/hostable_base counted for 2 roll years ≠ 3/);
    const d = { ...counts };
    delete d['scenario.panel.hostable_base.2025.both'];
    expect((await result(base, 'V18', d)).detail).toMatch(
      /hostable_base 2024 → 2025 has no both-years counts/
    );
  });
  it('V18 fails when two consecutive panel years share no parcel', async () => {
    // 0 of 0 would otherwise pass as a 0% change, exempting the pair silently.
    const v18 = await result(base, 'V18', {
      ...counts,
      'scenario.panel.hostable_base.2025.both_rows': 0,
      'scenario.panel.hostable_base.2025.both_prev': 0,
      'scenario.panel.hostable_base.2025.both': 0
    });
    expect(v18.ok).toBe(false);
    expect(v18.detail).toMatch(/hostable_base 2024 → 2025: no parcel has a row in both years/);
  });
  it('V18 fails when units fall outside the range', async () => {
    expect(await failed(base, { ...counts, 'scenario.units.total': 65 })).toContain('V18');
  });
  it('V19 fails on an oversize file', async () => {
    const r = await checkDataset(
      base,
      { ...FIXTURE_PROFILE, scenarioMaxBytes: 10 },
      { counts, reencodeIdentical: true, ...measured }
    );
    expect(r.filter((x) => !x.ok).map((x) => x.id)).toEqual(['V19']);
  });
  it('V19 leaves byte numbers out of the stable detail', async () => {
    const r = await checkDataset(base, FIXTURE_PROFILE, {
      counts,
      reencodeIdentical: true,
      stableDetail: true
    });
    const v19 = r.find((x) => x.id === 'V19')!;
    expect(v19.ok).toBe(true);
    expect(v19.detail).not.toMatch(/\d{3,}/);
  });
  it('V20 fails when projects.json breaks the T3 validator', async () => {
    const d = copy();
    editProjects(d, (j) => {
      j.projects[1].id = j.projects[0].id;
    });
    expect(await failed(d)).toEqual(['V20']);
    const e = copy();
    editProjects(e, (j) => {
      j.projects[0].parcelIds = ['9999999'];
    });
    expect(await failed(e)).toEqual(['V20']);
  });
  it('V20 passes the score-only M20 and fails empty parcelIds on a project that is not one', async () => {
    const f = JSON.parse(readFileSync(join(base, PROJECTS_JSON), 'utf8')) as {
      projects: { id: string; parcelIds: string[]; multiPhase: boolean; phases: unknown }[];
    };
    expect(f.projects.find((p) => p.id === 'CASE:2012-000020PRX')).toMatchObject({
      parcelIds: [],
      multiPhase: true,
      phases: null
    });
    const d = copy();
    editProjects(d, (j) => {
      const m11 = j.projects.find((p) => p.id === 'PRJ:2026-000011PRJ')!;
      m11.parcelIds = [];
    });
    expect(await failed(d)).toEqual(['V20']);
    const m11 = f.projects.findIndex((p) => p.id === 'PRJ:2026-000011PRJ');
    expect((await measuredV20(d)).detail).toMatch(
      new RegExp(`projects\\[${m11}\\]\\.parcelIds: must be non-empty`)
    );
    // A score-only master must carry pr.multiphase.score-only (the rule entry dropped with it).
    const e = copy();
    editProjects(e, (j) => {
      const m20 = j.projects.find((p) => p.id === 'CASE:2012-000020PRX')!;
      m20.quality = ['pr.multiphase.da-netting'];
      const rules = (j as unknown as { qualityRules: { id: string }[] }).qualityRules;
      (j as unknown as { qualityRules: { id: string }[] }).qualityRules = rules.filter(
        (q) => q.id !== 'pr.multiphase.score-only'
      );
    });
    expect(await failed(e)).toEqual(['V20']);
    const m20 = f.projects.findIndex((p) => p.id === 'CASE:2012-000020PRX');
    expect((await measuredV20(e)).detail).toMatch(
      new RegExp(`projects\\[${m20}\\]\\.parcelIds: must be non-empty`)
    );
  });
  it('V20 fails on a missing projects.json, an unknown snapshot day or the size budget', async () => {
    const d = copy();
    rmSync(join(d, PROJECTS_JSON));
    expect(await failed(d)).toEqual(['V20', 'V45']);
    expect(await failed(base, counts, { asOf: undefined })).toEqual(['V20']);
    expect(await failed(base, counts, { asOf: measured.asOf! + 1 })).toEqual(['V20']);
    const r = await checkDataset(
      base,
      { ...FIXTURE_PROFILE, projectsMaxBytes: 100 },
      { counts, reencodeIdentical: true, ...measured }
    );
    expect(r.find((x) => x.id === 'V20')).toMatchObject({ ok: false });
  });
  it('V21-V24 fail as not measured when the build did not supply them', async () => {
    const r = await checkDataset(base, FIXTURE_PROFILE, {
      counts,
      reencodeIdentical: true,
      asOf: measured.asOf
    });
    for (const id of ['V21', 'V22', 'V23', 'V24']) {
      expect(
        r.find((x) => x.id === id),
        id
      ).toEqual({ id, ok: false, detail: 'not measured' });
    }
  });
  it('V21-V24 pass on the mini records and are what the build measured', async () => {
    const checks = projectChecks(inputs());
    expect(checks.map((c) => c.ok)).toEqual([true, true, true, true]);
    expect(checks).toEqual(measured.projectChecks);
  });
  it('V21 fails when in-flight units no longer cover the pipeline rows', async () => {
    const i = inputs((x) => {
      // Just under the fixture's 0.90 (mini covers 699 of 739 units).
      x.coverage.matchedUnits =
        Math.ceil(FIXTURE_PROFILE.pipelineCoverageMin * x.coverage.rowUnits) - 1;
    });
    expect(await failed(base, counts, { projectChecks: projectChecks(i) })).toEqual(['V21']);
  });
  it('V22 fails when a cross-check year drifts from hiNet', async () => {
    const i = inputs((x) => {
      x.rhna.byYear[2023] += 5;
    });
    expect(await failed(base, counts, { projectChecks: projectChecks(i) })).toEqual(['V22']);
  });
  it('V23 fails on a broken history or a rerun that differs', async () => {
    const i = inputs((x) => {
      const h = x.histories.find((y) => y.end.kind === 'complete')!;
      h.end = { kind: 'complete', day: (h.end as { day: number }).day + 1 };
    });
    expect(await failed(base, counts, { projectChecks: projectChecks(i) })).toEqual(['V23']);
    expect(await failed(base, counts, { projectChecks: projectChecks(inputs(), false) })).toEqual([
      'V23'
    ]);
  });
  it('V24 fails when phase units no longer sum to the master', async () => {
    const i = inputs((x) => {
      const m = x.file.projects.find((p) => p.multiPhase && p.phases !== null)!;
      m.phases![0].units -= 1;
    });
    expect(await failed(base, counts, { projectChecks: projectChecks(i) })).toEqual(['V24']);
  });
  it('V24 fails when the last-resort M20 draws on a parcel another in-flight project holds', async () => {
    // M20 is score-only; drawing on its DA parcel lot 6 collides with M11.
    const i = inputs((x) => {
      x.file.projects.find((p) => p.id === 'CASE:2012-000020PRX')!.parcelIds = ['3512006'];
    });
    const checks = projectChecks(i);
    expect(await failed(base, counts, { projectChecks: checks })).toEqual(['V24']);
    expect(checks.find((c) => c.id === 'V24')!.detail).toMatch(
      /CASE:2012-000020PRX: last-resort parcel 3512006 is also in PRJ:2026-000011PRJ/
    );
  });
  it('V24 fails when the score-only M20 has a free DA parcel', async () => {
    // Lot 6 freed: M11 leaves flight and M6's completed history no longer holds it.
    const i = inputs((x) => {
      x.file.projects = x.file.projects.filter((p) => p.id !== 'PRJ:2026-000011PRJ');
      x.histories.find((h) => h.id === 'PRJ:2016-000006PRJ')!.parcelIds = [];
    });
    const checks = projectChecks(i);
    expect(await failed(base, counts, { projectChecks: checks })).toEqual(['V24']);
    expect(checks.find((c) => c.id === 'V24')!.detail).toMatch(
      /CASE:2012-000020PRX: score-only but DA parcel 3512006 is free/
    );
  });
  it('V13 is reported as enforced at upload', async () => {
    const r = await checkDataset(base, FIXTURE_PROFILE, { counts, reencodeIdentical: true });
    expect(r.find((x) => x.id === 'V13')).toMatchObject({ ok: true, detail: 'enforced at upload' });
  });
});

describe('V30 data-quality registry', () => {
  /** A one-rule test registry: the share checks do not depend on the real sd.* and pr.* rules. */
  const one = makeQuality([
    {
      id: 'sd.test.bound',
      owner: 'scenario-data',
      source: 'test-source',
      field: 'test_field',
      kind: 'bound',
      action: 'replace',
      tier: 4,
      valueTier: 2,
      maskBit: 0,
      label: 'A test bound',
      denominator: 'test rows',
      warnShare: 0.01,
      failShare: 0.1,
      unitsWeighted: false
    }
  ]);
  const reported = (fired: number, of: number) => {
    const c: Record<string, number> = {};
    one.recordQuality(c, 'sd.test.bound', { fired, of });
    return c;
  };
  it('passes on mini with a stable detail', async () => {
    const v30 = await result(base, 'V30');
    expect(v30).toEqual({
      id: 'V30',
      ok: true,
      detail: 'every registered rule reports; shares not checked on this profile'
    });
  });
  it('the build writes quality-report.md into the derived folder', () => {
    const md = readFileSync(join(derived, 'fixture-0', QUALITY_REPORT_MD), 'utf8');
    expect(md).toMatch(/^# Data quality report\n/);
    // One reported row per registered rule, scenario-data's sd.* and project-records' pr.* alike.
    const owners = new Set(QUALITY_RULES.map((r) => r.owner));
    expect(owners.has('scenario-data') && owners.has('project-records')).toBe(true);
    for (const r of QUALITY_RULES) {
      expect(md, r.id).toMatch(new RegExp(`^\\| \`${r.id.replaceAll('.', '\\.')}\` \\|`, 'm'));
    }
    // The scenario-data SQL rules recorded into the build's counts.
    // Of: 37 parcel-years, lot 19's and lot 21's two each included.
    expect(md).toMatch(/\| `sd\.roll\.units-capacity` \|.*\| 3 \/ 37 \|/);
    expect(md).not.toContain('| not reported |');
    expect(md).not.toContain('Not reported.');
  });
  it('fails when a registered rule does not report', () => {
    const v30 = checkV30({}, { qualityShares: false }, one.checkQuality);
    expect(v30.ok).toBe(false);
    expect(v30.detail).toMatch(/sd\.test\.bound: not reported/);
  });
  it('fails on an unregistered quality.* key in counts', async () => {
    expect(await failed(base, { ...counts, 'quality.sd.no.such.fired': 0 })).toEqual(['V30']);
  });
  it('with qualityShares fails on a share above failShare; without it passes', () => {
    const c = reported(11, 100);
    const v30 = checkV30(c, { qualityShares: true }, one.checkQuality);
    expect(v30).toEqual({
      id: 'V30',
      ok: false,
      detail: 'sd.test.bound: share 11.00% > failShare 10.00%'
    });
    expect(checkV30(c, FIXTURE_PROFILE, one.checkQuality).ok).toBe(true);
    expect(LIVE_PROFILE.qualityShares).toBe(true);
    expect(FIXTURE_PROFILE.qualityShares).toBe(false);
  });
  it('warns above warnShare and still passes', () => {
    const v30 = checkV30(reported(2, 100), { qualityShares: true }, one.checkQuality);
    expect(v30).toEqual({
      id: 'V30',
      ok: true,
      detail:
        'every registered rule reports; no share above failShare; warn: sd.test.bound: share 2.00% > warnShare 1.00%'
    });
  });
});

describe('V31 policy file', () => {
  const readScenario = (dir: string) =>
    decodeScenarioPayload(new Uint8Array(inflateRawSync(readFileSync(join(dir, PARCELS_BIN)))));
  /** Decode the copy's policy.bin against its parcels.bin and write `bytes(payload)` back. */
  const rewritePolicy = (
    dir: string,
    bytes: (p: PolicyParcels, payload: Uint8Array) => Uint8Array,
    parcels: ScenarioParcels = readScenario(dir)
  ) => {
    const file = join(dir, POLICY_BIN);
    const payload = new Uint8Array(inflateRawSync(readFileSync(file)));
    writeFileSync(file, deflateRawSync(bytes(decodePolicyPayload(payload, parcels), payload)));
  };
  /** Edit parcels.bin and policy.bin together, so policy.bin still decodes against it. */
  const editBoth = (dir: string, f: (p: { datasetVersion: string | null }) => void) => {
    const before = readScenario(dir);
    editScenario(dir, f);
    rewritePolicy(
      dir,
      (pol) => {
        f(pol);
        return encodePolicyPayload(pol);
      },
      before
    );
  };
  const editManifest = (
    dir: string,
    f: (m: { scenarios: { fzp: Record<string, string> } }) => void
  ) => {
    const mf = join(dir, 'manifest.json');
    const m = JSON.parse(readFileSync(mf, 'utf8'));
    f(m);
    writeFileSync(mf, JSON.stringify(m));
  };
  const v31 = async (dir: string, c = counts, profile = FIXTURE_PROFILE, stableDetail = false) =>
    (await checkDataset(dir, profile, { counts: c, reencodeIdentical: true, stableDetail })).find(
      (r) => r.id === 'V31'
    )!;
  it('is OK on the fixture', async () => {
    const r = await v31(base);
    expect(r.ok, r.detail).toBe(true);
    // Every lot but 18 and 20-25 has a historic row, lot 19 (3512019) included.
    expect(r.detail).toMatch(/historic 18\/25/);
  });
  it('fails with "does not decode" against a parcels.bin with one id changed', async () => {
    const d = copy();
    editScenario(d, (p) => {
      p.id[0] = p.id[0] + 'X';
    });
    const r = await v31(d);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/does not decode/);
  });
  it('fails when policy.bin is missing, or present but not in the manifest', async () => {
    const d = copy();
    rmSync(join(d, POLICY_BIN));
    const missing = await v31(d);
    expect(missing.ok).toBe(false);
    expect(missing.detail).toMatch(/policy\.bin/);
    const e = copy();
    const mf = join(e, 'manifest.json');
    const m = JSON.parse(readFileSync(mf, 'utf8'));
    delete m.scenarios.fzp.policy;
    writeFileSync(mf, JSON.stringify(m));
    const unnamed = await v31(e);
    expect(unnamed.ok).toBe(false);
    expect(unnamed.detail).toMatch(/not named in the manifest/);
  });
  it('fails when its datasetVersion is not the manifest’s', async () => {
    const d = copy();
    editBoth(d, (p) => {
      p.datasetVersion = 'fixture-9';
    });
    const r = await v31(d);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/datasetVersion fixture-9 ≠ fixture-0/);
  });
  it('fails when re-encoding the decoded payload is not byte-identical', async () => {
    const d = copy();
    // A trailing byte past the last column decodes the same but is not what the encoder writes.
    rewritePolicy(d, (_, payload) => Uint8Array.from([...payload, 0]));
    const r = await v31(d);
    expect(r.ok).toBe(false);
    expect(r.detail).toBe('re-encoding the decoded payload differs');
  });
  it('fails when the manifest names another url', async () => {
    const d = copy();
    editManifest(d, (m) => {
      m.scenarios.fzp.policy = '/data/fixture-0/scenarios/fzp/other.bin';
    });
    const r = await v31(d);
    expect(r.ok).toBe(false);
    expect(r.detail).toBe(
      'manifest names /data/fixture-0/scenarios/fzp/other.bin, not scenarios/fzp/policy.bin'
    );
  });
  it('warns above the warn size and still passes', () => {
    const m = parseManifest(JSON.parse(readFileSync(join(base, 'manifest.json'), 'utf8')));
    const p = readScenario(base);
    const args = [base, FIXTURE_PROFILE, counts, p, m, false] as const;
    const [quiet] = checkPolicy(...args);
    expect(quiet.ok).toBe(true);
    expect(quiet.detail).not.toMatch(/warn/);
    const [loud] = checkPolicy(...args, { policyWarnBytes: 10 });
    expect(loud.ok).toBe(true);
    expect(loud.detail).toMatch(/; warn: over 0\.00001 MB$/);
  });
  it('fails on a use-district mismatch, a low historic join or no exemption rows', async () => {
    expect((await v31(base, { ...counts, 'policy.use_district_mismatch': 1 })).ok).toBe(false);
    const strict = { ...FIXTURE_PROFILE, historicJoinMin: 1 };
    expect((await v31(base, counts, strict)).detail).toMatch(/historic .* < 100%/);
    const none = await v31(base, {
      ...counts,
      'quality.sd.exempt.unmatched.fired': 0,
      'quality.sd.exempt.unmatched.of': 0
    });
    expect(none.ok).toBe(false);
    expect(none.detail).toMatch(/0 exemption table rows/);
    const unmatched = await v31(base, { ...counts, 'quality.sd.exempt.unmatched.fired': 2 });
    expect(unmatched.ok).toBe(false);
  });
  it('fails over policyMaxBytes and leaves bytes out of the stable detail', async () => {
    const small = await v31(base, counts, { ...FIXTURE_PROFILE, policyMaxBytes: 10 });
    expect(small.ok).toBe(false);
    const stable = await v31(base, counts, FIXTURE_PROFILE, true);
    expect(stable.ok).toBe(true);
    expect(stable.detail).not.toMatch(/\d+\/\d+ B/);
    expect((await v31(base)).detail).toMatch(/policy\.bin \d+\/\d+ B/);
  });
});

describe('checkPolicy ids', () => {
  it('checkPolicy reports V31 to V33 and no V34', () => {
    const m = parseManifest(JSON.parse(readFileSync(join(base, 'manifest.json'), 'utf8')));
    const p = decodeScenarioPayload(
      new Uint8Array(inflateRawSync(readFileSync(join(base, PARCELS_BIN))))
    );
    expect(checkPolicy(base, FIXTURE_PROFILE, counts, p, m, false).map((r) => r.id)).toEqual([
      'V31',
      'V32',
      'V33'
    ]);
  });
});

describe('V32 SB 79 as written', () => {
  const editRow = editPolicyRow;
  const v32 = async (dir: string, c = counts, profile = FIXTURE_PROFILE) =>
    (await checkDataset(dir, profile, { counts: c, reencodeIdentical: true })).find(
      (r) => r.id === 'V32'
    )!;
  const APPLIES = '3512018'; // lot 18: tier 1 adjacent, 9 stories
  const NOT_ELIGIBLE = '3512007'; // lot 7: open space
  const OUTSIDE_STATUS = SB79_STATUSES.indexOf('outside');

  it('is OK on the fixture', async () => {
    const r = await v32(base);
    expect(r.ok, r.detail).toBe(true);
    expect(r.detail).toMatch(
      /stops tier 1 3 ≥ 3, tier 2 2 ≥ 2; Muni tier-2 list ids matched 0\/438 ≥ 0%; tod share 100\.0%$/
    );
  });
  it('fails when an applies row has other stories or another cap', async () => {
    const stories = await v32(editRow(APPLIES, (p, i) => (p.sb79Stories[i] = 8)));
    expect(stories.ok).toBe(false);
    expect(stories.detail).toBe('sb79Stories ≠ statute: 1 rows (3512018)');
    const cap = await v32(editRow(APPLIES, (p, i) => (p.sb79Cap[i] += 1)));
    expect(cap.detail).toMatch(/^sb79Cap ≠ statute density: 1 rows/);
  });
  it('fails on an applies row whose options hold fewer than 5 homes within its envelope', async () => {
    const small = await v32(editRow(APPLIES, (p, i) => (p.sb79Cap[i] = 4)));
    expect(small.ok).toBe(false);
    expect(small.detail).toContain('applies with fewer than 5 homes: 1 rows (3512018)');
  });
  it('fails on a non-applies row with an envelope, or a hostable flag that is not applies', async () => {
    const env = await v32(editRow(NOT_ELIGIBLE, (p, i) => (p.sb79Stories[i] = 3)));
    expect(env.detail).toBe('not-eligible row with an envelope: 1 rows (3512007)');
    const cap = await v32(editRow(NOT_ELIGIBLE, (p, i) => (p.sb79Cap[i] = 0)));
    expect(cap.ok).toBe(false);
    const host = await v32(editRow(APPLIES, (p, i) => (p.hostableSb79[i] = 0)));
    expect(host.detail).toBe('hostableSb79 ≠ applies: 1 rows (3512018)');
  });
  it('fails when rent-control and the 2-home rule disagree', async () => {
    const RC = SB79_STATUSES.indexOf('rent-control');
    // Lot 18 has 2 homes: not over the statute's two.
    const r = await v32(editRow(APPLIES, (p, i) => (p.sb79Status[i] = RC)));
    expect(r.detail).toMatch(/rent-control row not over 2 pre-1979 homes: 1 rows \(3512018\)/);
    // Lot 8 (12 pre-1979 homes) is rent-control; marking it applies fails.
    const a = await v32(
      editRow('3512008', (p, i) => (p.sb79Status[i] = SB79_STATUSES.indexOf('applies')))
    );
    expect(a.detail).toMatch(/applies row over 2 pre-1979 homes: 1 rows \(3512008\)/);
  });
  it('fails when the band and the outside status disagree', async () => {
    const r = await v32(
      editRow(NOT_ELIGIBLE, (p, i) => {
        p.sb79Status[i] = OUTSIDE_STATUS;
      })
    );
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/todBand 0 iff outside: 1 rows \(3512007\)/);
    const banded = await v32(
      editRow(NOT_ELIGIBLE, (p, i) => {
        p.todBand[i] = 0;
        p.todTier[i] = 0;
      })
    );
    expect(banded.detail).toMatch(/todBand 0 iff outside/);
  });
  it('fails below the stop minimums or without a tier-1 stop at a heavy-rail station', async () => {
    const few = await v32(base, { ...counts, 'policy.sb79.stops.tier1': 2 });
    expect(few.ok).toBe(false);
    expect(few.detail).toMatch(/2 tier-1 stops < 3/);
    const t2 = await v32(base, counts, { ...FIXTURE_PROFILE, sb79MinT2Stops: 3 });
    expect(t2.detail).toMatch(/2 tier-2 stops < 3/);
    const station = await v32(base, counts, {
      ...FIXTURE_PROFILE,
      transitHeavyRailStations: ['Fixture Station', 'Nowhere']
    });
    expect(station.ok).toBe(false);
    expect(station.detail).toMatch(/no tier-1 stop at Nowhere/);
  });
  it('bounds the share of MUNI_TIER2_STOP_IDS that match a transit stop', async () => {
    // The fixture's exact answer: no list id is a mini stop, so 0/438 passes its bound of 0.
    const fx = await v32(base);
    expect(fx.detail).toMatch(/Muni tier-2 list ids matched 0\/438 ≥ 0%/);
    const live = { ...FIXTURE_PROFILE, muniTier2MatchMin: 0.95 };
    const none = await v32(base, counts, live);
    expect(none.ok).toBe(false);
    expect(none.detail).toMatch(/Muni tier-2 list ids matched 0\/438 = 0\.0% < 95%/);
    const k = 'quality.sd.sb79.tier2-unmatched.fired';
    const mostly = await v32(base, { ...counts, [k]: 2 }, live);
    expect(mostly.ok, mostly.detail).toBe(true);
    expect(mostly.detail).toMatch(/Muni tier-2 list ids matched 436\/438 ≥ 95%/);
    const dropped = await v32(base, { ...counts, [k]: 145 }, live);
    expect(dropped.ok).toBe(false);
    expect(dropped.detail).toMatch(/matched 293\/438 = 66\.9% < 95%/);
    const rest = Object.fromEntries(
      Object.entries(counts).filter(([key]) => !key.startsWith('quality.sd.sb79.tier2-unmatched.'))
    );
    const unreported = await v32(base, rest, live);
    expect(unreported.ok).toBe(false);
    expect(unreported.detail).toMatch(/0 Muni tier-2 list ids/);
  });
  it('warns when the TOD share is outside todShareWarn and still passes', async () => {
    const r = await v32(base, counts, { ...FIXTURE_PROFILE, todShareWarn: [0.6, 0.95] });
    expect(r.ok).toBe(true);
    expect(r.detail).toMatch(/; warn: tod share 100\.0% outside \[60\.0%, 95\.0%\]$/);
  });
});

describe('V33 current law (FZP + §207.11)', () => {
  const v33 = async (dir: string, c = counts) =>
    (await checkDataset(dir, FIXTURE_PROFILE, { counts: c, reencodeIdentical: true })).find(
      (r) => r.id === 'V33'
    )!;
  const FROM_S207 = '3512018'; // lot 18: §207.11 applies and wins (cap 6 over RM-1's 4)
  const EXEMPT = '3512015'; // lot 15: temporarily exempt, the FZP row
  const status = (st: (typeof S207_STATUSES)[number]) => S207_STATUSES.indexOf(st);

  it('is OK on the fixture', async () => {
    const r = await v33(base);
    expect(r.ok, r.detail).toBe(true);
    // 25 rows with lots 19-25.
    expect(r.detail).toBe('25 rows match §207.11 over FZP; 3 applies, 2 from §207.11');
  });
  it('fails when one row’s currentCap is altered', async () => {
    const s207 = await v33(editPolicyRow(FROM_S207, (p, i) => (p.currentCap[i] += 1)));
    expect(s207.ok).toBe(false);
    expect(s207.detail).toBe('§207.11 cap ≠ currentCap: 1 rows (3512018)');
    const fzp = await v33(editPolicyRow(EXEMPT, (p, i) => (p.currentCap[i] += 1)));
    expect(fzp.detail).toBe('current ≠ FZP without §207.11: 1 rows (3512015)');
  });
  it('fails on another status or stories', async () => {
    const st = await v33(editPolicyRow(EXEMPT, (p, i) => (p.s207Status[i] = status('r4'))));
    expect(st.detail).toBe('s207Status exempt expected, r4 found: 1 rows (3512015)');
    const stories = await v33(editPolicyRow(FROM_S207, (p, i) => (p.currentStories[i] += 1)));
    expect(stories.detail).toMatch(/^§207\.11 stories ≠ currentStories: 1 rows/);
  });
  it('fails on currentFromS207 off applies, or without a larger hostable top', async () => {
    const off = await v33(editPolicyRow(EXEMPT, (p, i) => (p.currentFromS207[i] = 1)));
    expect(off.detail).toMatch(/currentFromS207 on a exempt row: 1 rows \(3512015\)/);
    const host = await v33(editPolicyRow(FROM_S207, (p, i) => (p.hostableCurrent[i] = 0)));
    expect(host.detail).toBe('hostableCurrent ≠ its options: 1 rows (3512018)');
    // Fewer stories than FZP's: §207.11's options hold no more homes, so FZP stays.
    const low = await v33(editPolicyRow(FROM_S207, (p, i) => (p.currentStories[i] = 1)));
    expect(low.detail).toContain('currentFromS207 not more permissive than FZP: 1 rows (3512018)');
  });
  it('fails when an applies row has no FZP cap', async () => {
    const d = copy();
    editScenario(d, (p) => {
      p.fzpCap[p.index.get(FROM_S207)!] = NULL_CAP;
    });
    const r = await v33(d);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('applies with no FZP cap');
  });
  it('fails on a base height or yield mismatch count', async () => {
    const ft = await v33(base, { ...counts, 'policy.s207.base_ft_mismatch': 1 });
    expect(ft.ok).toBe(false);
    expect(ft.detail).toBe('policy.s207.base_ft_mismatch 1 ≠ 0');
    const y = await v33(base, { ...counts, 'policy.current.fzp_mismatch': 2 });
    expect(y.detail).toBe('policy.current.fzp_mismatch 2 ≠ 0');
  });
});

describe('maxOf', () => {
  it('handles arrays too large to spread', () => {
    const xs = Array.from({ length: 500_000 }, (_, i) => i % 1000);
    expect(maxOf(xs)).toBe(999);
    expect(maxOf([])).toBe(-Infinity);
  });
});

describe('V37 render boxes', () => {
  const without = (c: Record<string, number>) =>
    Object.fromEntries(Object.entries(c).filter(([k]) => !/^(boxes|render)\./.test(k)));
  const patched = (patch: Record<string, number>) => ({ ...counts, ...patch });
  // The fixture's src counts (the golden report's counts); fallback 3 of 12, fit 9 of 11 clusters.
  const FIXTURE_DETAIL = 'src box/base/front/step/part 3/8/1/5/9; fallback 25.0%; reg fit 81.8%';

  it('V37 is OK without an artifact', async () => {
    const ok = { id: 'V37', ok: true, detail: 'no boxes artifact' };
    expect(checkV37(without(counts), false)).toEqual(ok);
    expect(await result(base, 'V37', without(counts))).toEqual(ok);
  });

  it('V37 passes on the fixture build', async () => {
    expect(await result(base, 'V37')).toEqual({ id: 'V37', ok: true, detail: FIXTURE_DETAIL });
    // Tiles built: the z14+ drop count is measured and 0.
    expect(checkV37(patched({ 'tiles.buildings.drops_z14plus': 0 }), false)).toEqual({
      id: 'V37',
      ok: true,
      detail: FIXTURE_DETAIL
    });
  });

  it('V37 says so when the outlines already stood at the survey', () => {
    const c = patched({ 'boxes.reg.fit': 0, 'boxes.reg.survey': 11 });
    expect(checkV37(c, true)).toEqual({
      id: 'V37',
      ok: true,
      detail: 'src box/base/front/step/part 3/8/1/5/9; fallback 25.0%; at the survey'
    });
  });

  it('V37 fails on a box outside its footprint, on a missing building, on steps over the cap and on z14+ drops', () => {
    const fails = (c: Record<string, number>, tilesSkipped = true) => {
      const r = checkV37(c, tilesSkipped);
      expect(r.ok, r.detail).toBe(false);
      return r.detail;
    };
    expect(fails(patched({ 'boxes.outside_footprint': 1 }))).toBe(
      `boxes outside their footprint 1; ${FIXTURE_DETAIL}`
    );
    expect(fails(patched({ 'boxes.missing_buildings': 2 }))).toBe(
      `buildings without a box 2; ${FIXTURE_DETAIL}`
    );
    expect(fails(patched({ 'boxes.step.over_cap': 1 }))).toBe(
      `steps over their building's cap 1; ${FIXTURE_DETAIL}`
    );
    expect(fails(patched({ 'tiles.buildings.drops_z14plus': 3 }), false)).toBe(
      `z14+ tile drop reports 3; ${FIXTURE_DETAIL}`
    );
    // Tiles built but the drop count missing: not measured.
    expect(fails(counts, false)).toBe(`z14+ tile drops not measured; ${FIXTURE_DETAIL}`);
    // A building's own cap (32 on a sliced one) is checked by the step, not the count.
    expect(checkV37(patched({ 'boxes.step.max_per_building': 32 }), true).ok).toBe(true);
    // Skipped tiles are not checked for drops.
    expect(checkV37(patched({ 'tiles.buildings.drops_z14plus': 3 }), true).ok).toBe(true);
  });

  it('V37 fails through checkDataset when tiles were built and features dropped', async () => {
    const r = (
      await checkDataset(base, FIXTURE_PROFILE, {
        counts: patched({ 'tiles.buildings.drops_z14plus': 1 }),
        reencodeIdentical: true,
        skipTiles: false
      })
    ).find((x) => x.id === 'V37')!;
    expect(r).toEqual({
      id: 'V37',
      ok: false,
      detail: `z14+ tile drop reports 1; ${FIXTURE_DETAIL}`
    });
  });
});

describe('V43 solids and mesh tiles', () => {
  // The golden report's solids and mesh tile counts, tiles built.
  const passing: Record<string, number> = {
    'solids.buildings': 12,
    'solids.buildings.prisms': 10,
    'solids.buildings.parts': 2,
    'solids.buildings.no_pieces': 0,
    'solids.pieces': 14,
    'solids.pieces.fallback': 0,
    'solids.pieces.open': 0,
    'solids.pieces.outside': 0,
    'solids.pieces.over_cap': 0,
    'solids.pieces.fallback_open': 0,
    'solids.pieces.fallback_over_cap': 0,
    'solids.audit.missing': 0,
    'mesh_tiles.pieces.collapsed': 0,
    'mesh_tiles.over_cap': 0,
    'mesh_tiles.over_overhang': 0,
    'mesh_tiles.max_overhang': 120,
    'mesh_tiles.pieces.mismatched': 0,
    'mesh_tiles.pieces.emptied': 0,
    'mesh_tiles.triangles_degenerate': 2,
    'mesh_tiles.vertices': 323,
    'mesh_tiles.parts_32bit': 0,
    'mesh_tiles.triangles.normal_differs': 0,
    'mesh_tiles.triangles_no_ground': 518,
    'mesh_tiles.prism_triangles_no_ground': 497,
    'solids.buildings.modelled': 0,
    'solids.buildings.replaced': 0,
    'solids.modelled.open': 0,
    'solids.modelled.over_limit': 0,
    'mesh_tiles.towers': 0,
    'mesh_tiles.towers.not_whole': 0,
    'mesh_tiles.far.lots': 0,
    'mesh_tiles.far.tiles': 0,
    'mesh_tiles.far.missing': 0,
    'mesh_tiles.far.extra': 0,
    'mesh_tiles.far.collapsed': 0,
    'mesh_tiles.far.unnamed': 0,
    'mesh_tiles.far.no_lot_kept': 0,
    'mesh_tiles.lots.row_differs': 0
  };
  const BUILDINGS =
    'buildings prisms/parts/fitted/modelled 10/2/0/0 (fit fell back 0, replaced 0); ' +
    'pieces 14 (from fits 0), ';
  const TOWERS = 'towers 0, far lots 0 in 0 tiles; ';
  const SUMMARY =
    BUILDINGS +
    'fallback 0 (open 0, over the cap 0), collapsed 0; ' +
    TOWERS +
    'vertices 323, 32-bit parts 0, degenerate 2, normals off 0; triangles 518 of 497';

  it('V43 is OK without the artifact', () => {
    expect(checkV43({}, false)).toEqual({ id: 'V43', ok: true, detail: 'no solids artifact' });
  });

  it('V43 says the mesh tiles were skipped when build ran without tiles', async () => {
    const skipped = { id: 'V43', ok: true, detail: 'mesh tiles skipped' };
    expect(checkV43({ 'mesh_tiles.skipped': 1 }, true)).toEqual(skipped);
    // the invariants fixture is built with --skip-tiles and has the artifact
    expect(await result(base, 'V43')).toMatchObject(skipped);
  });

  it('V43 fails on an open piece, a missing building or an oversize tile', () => {
    for (const k of [
      'solids.pieces.open',
      'solids.buildings.no_pieces',
      'solids.audit.missing',
      'solids.pieces.outside',
      'solids.pieces.over_cap',
      'mesh_tiles.over_cap'
    ])
      expect(checkV43({ ...passing, [k]: 1 }, false).ok, k).toBe(false);
    expect(checkV43({ ...passing, 'mesh_tiles.over_cap': 1 }, true).ok).toBe(true);
    expect(checkV43({ ...passing, 'mesh_tiles.over_overhang': 3 }, false)).toEqual({
      id: 'V43',
      ok: false,
      detail: `pieces past the overhang bound of 2048 grid steps 3; ${SUMMARY}`
    });
    expect(checkV43({ ...passing, 'solids.pieces.open': 2 }, false).detail).toBe(
      `open pieces 2; ${SUMMARY}`
    );
    const { ['mesh_tiles.over_cap']: _measured, ...unmeasured } = passing;
    expect(checkV43(unmeasured, false)).toMatchObject({
      ok: false,
      detail: `mesh tile sizes not measured; ${SUMMARY}`
    });
  });

  it('V43 fails on a piece whose tile triangles differ', () => {
    expect(checkV43({ ...passing, 'mesh_tiles.pieces.mismatched': 1 }, false)).toEqual({
      id: 'V43',
      ok: false,
      detail: `pieces whose tile triangles differ from the artifact 1; ${SUMMARY}`
    });
  });

  it('V43 fails on a piece left with no triangle to draw, and quotes the slivers dropped', () => {
    expect(checkV43({ ...passing, 'mesh_tiles.pieces.emptied': 3 }, false)).toEqual({
      id: 'V43',
      ok: false,
      detail: `pieces with no triangle left to draw 3; ${SUMMARY}`
    });
    expect(checkV43({ ...passing, 'mesh_tiles.triangles_degenerate': 40 }, false)).toMatchObject({
      ok: true,
      detail: expect.stringContaining('degenerate 40, normals off 0;')
    });
  });

  it('V43 quotes vertices and normals that differ, and passes with them', () => {
    const r = checkV43({ ...passing, 'mesh_tiles.triangles.normal_differs': 12 }, false);
    expect(r.ok).toBe(true);
    expect(r.detail).toMatch(/normals off 12; triangles \d+ of \d+$/);
    expect(checkV43({ ...passing, 'mesh_tiles.parts_32bit': 2 }, false)).toMatchObject({
      ok: true,
      detail: expect.stringContaining('vertices 323, 32-bit parts 2, degenerate 2, normals off 0;')
    });
  });

  it("V43 reports the triangles against today's", () => {
    expect(checkV43(passing, false).detail).toMatch(/triangles \d+ of \d+$/);
    expect(checkV43(passing, false)).toEqual({ id: 'V43', ok: true, detail: SUMMARY });
  });

  it('V43 passes with more mesh triangles than prisms, and with collapsed pieces', () => {
    const c = {
      ...passing,
      'mesh_tiles.triangles_no_ground': 900,
      'solids.pieces.fallback': 2,
      'mesh_tiles.pieces.collapsed': 1
    };
    expect(checkV43(c, false)).toEqual({
      id: 'V43',
      ok: true,
      detail:
        BUILDINGS +
        'fallback 1 (open 0, over the cap 0), collapsed 1; ' +
        TOWERS +
        'vertices 323, 32-bit parts 0, degenerate 2, normals off 0; triangles 900 of 497'
    });
  });

  /**
   * The golden report's counts with the mini's four fitted buildings (five pieces drawn from their
   * fits); with `fittedOpenEdges` above 0, one more fitted piece drawn with open edges, counted as
   * the tile step counts it.
   */
  function fixtureWith(o: { fittedOpenEdges?: number }): Record<string, number> {
    const c = {
      ...passing,
      'solids.buildings.prisms': 6,
      'solids.buildings.fitted': 4,
      'solids.buildings.fit_fell_back': 0,
      'solids.pieces.fitted': 5
    };
    if ((o.fittedOpenEdges ?? 0) > 0)
      countPieceFlaws(c, { fallback: null, mesh: withoutTriangle(cube(), 0) });
    return c;
  }

  it('V43 summarises fitted buildings and fails a fitted piece that is open', () => {
    expect(checkV43(fixtureWith({}), false).detail).toMatch(
      /^buildings prisms\/parts\/fitted\/modelled \d+\/\d+\/4\/0/
    );
    expect(checkV43(fixtureWith({ fittedOpenEdges: 1 }), false).ok).toBe(false);
  });

  /** The towers' and the lot rows' counts that must be 0, and what is said of one that is not. */
  const ZERO_COUNTS: [count: string, says: string][] = [
    ['solids.modelled.open', 'open tower pieces 1'],
    ['solids.modelled.over_limit', 'towers over the triangle limit 1'],
    ['mesh_tiles.towers.not_whole', 'lots of towers not whole in a tile 1'],
    ['mesh_tiles.far.missing', 'pieces of tower lots missing from the far tiles 1'],
    ['mesh_tiles.far.extra', 'far lots with no tower 1'],
    ['mesh_tiles.far.collapsed', 'tower pieces lost or towers cut short in a far tile 1'],
    ['mesh_tiles.far.unnamed', 'tower lots a far tile does not name 1'],
    [
      'mesh_tiles.far.no_lot_kept',
      'old boxes of towers on no lot in the buildings tiles or their input 1'
    ],
    ['mesh_tiles.lots.row_differs', "lot rows that are not their buildings' 1"]
  ];

  it.each(ZERO_COUNTS)('V43 fails on %s', (count, says) => {
    expect(checkV43({ ...passing, [count]: 1 }, false)).toEqual({
      id: 'V43',
      ok: false,
      detail: `${says}; ${SUMMARY}`
    });
  });

  it('V43 fails on a hand-made tower that is not drawn, naming its file', () => {
    const lost = {
      ...passing,
      'solids.modelled.not_drawn.failed.3512014_b14.json': 1,
      'solids.modelled.not_drawn.open.3512010_b10.json': 1
    };
    expect(checkV43(lost, false)).toEqual({
      id: 'V43',
      ok: false,
      detail:
        'hand-made towers not drawn: 3512014_b14.json (failed), 3512010_b10.json (open); ' + SUMMARY
    });
    // one that lost to today's shape is only counted
    expect(checkV43({ ...passing, 'solids.buildings.model_fallback': 1 }, false).ok).toBe(true);
  });

  it('V43 reports the towers and the far tiles, and passes with them', () => {
    const c = {
      ...passing,
      'solids.buildings.prisms': 8,
      'solids.buildings.modelled': 1,
      'solids.buildings.replaced': 1,
      'mesh_tiles.towers': 1,
      'mesh_tiles.far.lots': 2,
      'mesh_tiles.far.tiles': 3
    };
    const { ok, detail } = checkV43(c, false);
    expect(ok).toBe(true);
    expect(detail).toContain('prisms/parts/fitted/modelled 8/2/0/1 (fit fell back 0, replaced 1)');
    expect(detail).toContain('; towers 1, far lots 2 in 3 tiles; ');
  });

  it('V43 passes on fallback pieces whose own prisms are open or over the cap, and quotes them', () => {
    const c = {
      ...passing,
      'solids.pieces.fallback': 5,
      'solids.pieces.fallback_open': 4,
      'solids.pieces.fallback_over_cap': 2
    };
    expect(checkV43(c, false)).toEqual({
      id: 'V43',
      ok: true,
      detail:
        BUILDINGS +
        'fallback 5 (open 4, over the cap 2), collapsed 0; ' +
        TOWERS +
        'vertices 323, 32-bit parts 0, degenerate 2, normals off 0; triangles 518 of 497'
    });
  });
});

describe('V45 the files the manifest names', () => {
  const v45 = async (dir: string, extra: object = {}) =>
    (await checkDataset(dir, FIXTURE_PROFILE, { counts, reencodeIdentical: true, ...extra })).find(
      (r) => r.id === 'V45'
    )!;
  const append = (dir: string, name: string) => {
    writeFileSync(
      join(dir, name),
      Buffer.concat([readFileSync(join(dir, name)), Buffer.from(' ')])
    );
  };

  /** `dir`, its manifest and that manifest's readable paths renamed to a live version. */
  const asLive = (dir: string): string => {
    const file = join(dir, 'manifest.json');
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll('fixture-0', '2026-10-10-abcdef12'));
    return dir;
  };

  it('V45 passes on the readable paths of a fixture, and says it hashed nothing', async () => {
    const r = await v45(base);
    expect(r.ok).toBe(true);
    expect(r.detail).toMatch(/^\d+ files are there, 0 with the bytes their addresses promise$/);
  });

  it('V45 says how many files it hashed', async () => {
    const r = await v45(asLive(await contentCopy()));
    expect(r.ok).toBe(true);
    const [, there, hashed] = r.detail.match(/^(\d+) files are there, (\d+) with the bytes/)!;
    expect(Number(there)).toBeGreaterThan(0);
    expect(hashed).toBe(there);
  });

  it('V45 fails a live build that names a file it has by a readable path', async () => {
    const d = asLive(await contentCopy());
    const file = join(d, 'manifest.json');
    const m = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
    m.neighborhoods = '/data/2026-10-10-abcdef12/neighborhoods.geojson';
    writeFileSync(file, JSON.stringify(m));
    // The tiles were skipped: their archive is not there, so its readable path is no fault.
    expect(await v45(d)).toMatchObject({
      ok: false,
      detail: 'neighborhoods.geojson is not named by its content'
    });
  });

  it('every invariant passes on a manifest that names its files by content', async () => {
    const d = await contentCopy();
    const urls = readFileSync(join(d, 'manifest.json'), 'utf8').match(/"\/data\/[^"]+"/g)!;
    // The tiles were skipped, so their archive keeps its version path.
    expect(urls.filter((u) => !u.startsWith('"/data/files/'))).toEqual([
      '"/data/fixture-0/buildings.pmtiles"'
    ]);
    expect(await failed(d)).toEqual([]);
  });

  it('V45 fails naming a file whose bytes are not the ones its address promises', async () => {
    const d = await contentCopy();
    append(d, 'neighborhoods.geojson');
    expect(await v45(d)).toMatchObject({
      ok: false,
      detail: 'neighborhoods.geojson does not have the bytes its address promises'
    });
  });

  it('V45 fails naming the fonts when any file of their folder changed', async () => {
    const d = await contentCopy();
    append(d, 'fonts/OFL.txt');
    expect(await v45(d)).toMatchObject({
      ok: false,
      detail: 'fonts/ does not have the bytes its address promises'
    });
  });

  it('V45 holds decks.bin, named one level down in the manifest, like the rest', async () => {
    // The base skips the tiles and with them the decks.
    const d = await contentCopy();
    const [, before] = (await v45(asLive(d))).detail.match(/^(\d+) files/)!;
    writeFileSync(join(d, 'decks.bin'), 'decks');
    const v = '2026-10-10-abcdef12';
    const file = join(d, 'manifest.json');
    const name = async (url: string) => {
      const m = JSON.parse(readFileSync(file, 'utf8')) as object;
      const bounds = [-122.53, 37.68, -122.33, 37.84];
      writeFileSync(file, JSON.stringify({ ...m, decks: { file: url, bounds } }));
      return v45(d);
    };

    const n = Number(before) + 1;
    const byContent = (await contentAddress(d, v))('decks.bin');
    expect(await name(byContent)).toMatchObject({
      ok: true,
      detail: `${n} files are there, ${n} with the bytes their addresses promise`
    });
    expect(await name(`/data/${v}/decks.bin`)).toMatchObject({
      ok: false,
      detail: 'decks.bin is not named by its content'
    });
    append(d, 'decks.bin');
    expect(await name(byContent)).toMatchObject({
      ok: false,
      detail: 'decks.bin does not have the bytes its address promises'
    });
    rmSync(join(d, 'decks.bin'));
    expect(await name(byContent)).toMatchObject({ ok: false, detail: 'decks.bin is missing' });
  });

  it('V45 does not read the bytes behind a readable path', async () => {
    const d = copy();
    append(d, 'neighborhoods.geojson');
    expect(await v45(d)).toMatchObject({ ok: true });
  });

  it.each([
    ['readable', async () => copy()],
    ['content', contentCopy]
  ])('V45 fails naming a file that is not there (%s paths)', async (_, make) => {
    const d = await make();
    rmSync(join(d, PARCELS_BIN));
    rmSync(join(d, 'fonts'), { recursive: true });
    const r = await v45(d);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain(`${PARCELS_BIN} is missing`);
    expect(r.detail).toMatch(/fonts\/.+\/0-255\.pbf is missing/);
  });

  it('V45 fails on a missing buildings.pmtiles unless tiles were skipped', async () => {
    expect(await v45(base, { skipTiles: false })).toMatchObject({
      ok: false,
      detail: 'buildings.pmtiles is missing'
    });
    expect(await v45(base, { skipTiles: true })).toMatchObject({ ok: true });
  });

  it('V45 fails without a manifest', async () => {
    const d = copy();
    rmSync(join(d, 'manifest.json'));
    expect(await v45(d)).toMatchObject({ ok: false, detail: 'no manifest to compare' });
  });
});

describe('V44 ground', () => {
  /** A live build's counts. */
  const passing: Record<string, number> = {
    'ground.tiles': 474,
    'ground.bytes': 4000000,
    'ground.terrain_bytes': 6300000,
    'ground.min_m': -2.1,
    'ground.max_m': 283.4,
    'ground.uncovered': 0,
    'ground.terrain_differs': 0,
    'ground.buildings.compared': 150000,
    'ground.buildings.median_diff_m': 0.03,
    'ground.buildings.over_1m': 900,
    'ground.probes_off': 0
  };
  const SUMMARY =
    'tiles 474, terrain 6300000 B, ground.bin 4000000 B; -2.1 to 283.4 m; ' +
    'buildings 150000, median difference 0.03 m, over 1 m 900';
  /** A fixture build's: no WebP size and nothing measured only live. */
  const fixtureCounts: Record<string, number> = {
    'ground.tiles': 18,
    'ground.bytes': 3303,
    'ground.min_m': 1,
    'ground.max_m': 90,
    'ground.terrain_differs': 0,
    'ground.buildings.compared': 11,
    'ground.buildings.median_diff_m': 0,
    'ground.buildings.over_1m': 0
  };

  it('V44 is OK without the artifact and with tiles skipped', async () => {
    expect(checkV44({}, false)).toEqual({ id: 'V44', ok: true, detail: 'no ground artifact' });
    const skipped = { id: 'V44', ok: true, detail: 'ground skipped' };
    expect(checkV44({ 'ground.skipped': 1 }, true)).toEqual(skipped);
    // the invariants fixture is built with --skip-tiles and has the artifact
    expect(await result(base, 'V44')).toEqual(skipped);
    const manifest = JSON.parse(readFileSync(join(base, 'manifest.json'), 'utf8')) as object;
    expect(manifest).not.toHaveProperty('terrain');
    expect(manifest).not.toHaveProperty('ground');
    for (const f of ['terrain.pmtiles', 'ground.bin'])
      expect(existsSync(join(base, f))).toBe(false);
  });

  it('V44 passes and quotes a live build and a fixture build', () => {
    expect(checkV44(passing, false)).toEqual({ id: 'V44', ok: true, detail: SUMMARY });
    expect(checkV44(fixtureCounts, false)).toEqual({
      id: 'V44',
      ok: true,
      detail:
        'tiles 18, ground.bin 3303 B; 1 to 90 m; ' +
        'buildings 11, median difference 0 m, over 1 m 0'
    });
  });

  it.each([
    ['ground.tiles', 466, 'terrain tiles 466, not 474'],
    ['ground.min_m', -15.1, 'lowest ground -15.1 m, under -15'],
    ['ground.max_m', 420.1, 'highest ground 420.1 m, over 420'],
    ['ground.uncovered', 1, 'corners of the map area off the grid 1'],
    ['ground.terrain_differs', 3, 'terrain samples that differ from ground.bin 3'],
    ['ground.buildings.median_diff_m', 0.101, 'median building difference 0.101 m, over 0.1'],
    ['ground.buildings.median_diff_m', -0.101, 'median building difference -0.101 m, over 0.1'],
    ['ground.probes_off', 2, 'ground probes off 2']
  ])('V44 fails on each row of its table: %s %d', (key, value, problem) => {
    const r = checkV44({ ...passing, [key]: value }, false);
    expect(r.ok).toBe(false);
    expect(r.detail.split('; ')[0]).toBe(problem);
  });

  it('V44 passes at each bound, and quotes buildings over 1 m', () => {
    for (const [key, value] of [
      ['ground.min_m', -15],
      ['ground.max_m', 420],
      ['ground.buildings.median_diff_m', 0.1],
      ['ground.buildings.median_diff_m', -0.1],
      ['ground.buildings.over_1m', 90000]
    ] as const)
      expect(checkV44({ ...passing, [key]: value }, false).ok, `${key} ${value}`).toBe(true);
  });

  it('V44 fails when the terrain was not read back and tiles were built', () => {
    const { ['ground.terrain_differs']: _read, ...unread } = passing;
    expect(checkV44(unread, false)).toMatchObject({
      ok: false,
      detail: `terrain tiles not read back; ${SUMMARY}`
    });
    expect(checkV44(unread, true).ok).toBe(true);
  });

  it('V44 fails a live build that compared no building, and not a fixture build', () => {
    const { ['ground.buildings.median_diff_m']: _median, ...rest } = passing;
    const none = { ...rest, 'ground.buildings.compared': 0, 'ground.buildings.over_1m': 0 };
    const r = checkV44(none, false);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/^buildings compared 0; .*; no buildings compared$/);
    const { ['ground.buildings.median_diff_m']: _fixtureMedian, ...fixtureRest } = fixtureCounts;
    expect(checkV44({ ...fixtureRest, 'ground.buildings.compared': 0 }, false).ok).toBe(true);
  });

  it('V44 passes without a boxes artifact and says no buildings were compared', () => {
    const without = Object.fromEntries(
      Object.entries(passing).filter(([key]) => !key.startsWith('ground.buildings.'))
    );
    expect(checkV44(without, false)).toEqual({
      id: 'V44',
      ok: true,
      detail:
        'tiles 474, terrain 6300000 B, ground.bin 4000000 B; -2.1 to 283.4 m; ' +
        'no buildings compared'
    });
  });

  it.each([
    'ground.min_m',
    'ground.max_m',
    'ground.uncovered',
    'ground.probes_off',
    'ground.buildings.median_diff_m'
  ])('V44 fails a live build without %s, naming it', (key) => {
    const without = Object.fromEntries(Object.entries(passing).filter(([k]) => k !== key));
    const r = checkV44(without, false);
    expect(r.ok).toBe(false);
    expect(r.detail.split('; ')[0]).toBe(`${key} not measured`);
  });

  it('V44 fails a fixture build without its extremes', () => {
    for (const key of ['ground.min_m', 'ground.max_m']) {
      const without = Object.fromEntries(Object.entries(fixtureCounts).filter(([k]) => k !== key));
      expect(checkV44(without, false).detail.split('; ')[0]).toBe(`${key} not measured`);
    }
  });
});

describe('V46 bridge decks', () => {
  it('V46 is in the results, skipped with the tiles', async () => {
    // Its rules are tested in deck-files.test.ts.
    expect(await result(base, 'V46')).toEqual({ id: 'V46', ok: true, detail: 'decks skipped' });
  });
});

describe('V47 house fronts', () => {
  /** A live build's counts. */
  const passing: Record<string, number> = {
    'solids.fronts': 90000,
    'solids.fronts.read': 24000,
    'solids.fronts.guessed': 66000,
    'solids.fronts.fallback.low': 700,
    'solids.fronts.fallback.triangles': 0,
    'solids.fronts.fallback.failed': 0,
    'solids.fronts.fallback.bent': 500,
    'mesh_tiles.fronts.open': 0,
    'mesh_tiles.fronts.off_pavement': 0,
    'mesh_tiles.fronts.in_neighbour': 0,
    'mesh_tiles.fronts.over_limit': 0,
    'mesh_tiles.fronts.bare': 0,
    'mesh_tiles.fronts.mismatched': 0,
    'mesh_tiles.fronts.lots_missing': 0,
    'mesh_tiles.fronts.houses': 90000,
    'mesh_tiles.fronts.pieces': 180000,
    'mesh_tiles.fronts.triangles_degenerate': 12,
    'mesh_tiles.fronts.body_degenerate': 34,
    'mesh_tiles.fronts.bodies_emptied': 5,
    'mesh_tiles.fronts.not_polygons': 0,
    'mesh_tiles.fronts.triangles': 14000000,
    'fronts.records': 91200,
    'fronts.held_out_type_pct': 57.2,
    'fronts.worst_mix_points': 1.6
  };
  const SUMMARY =
    'houses with a front 90000 (read 24000, guessed 66000), in 180000 pieces; ' +
    'triangles 14000000; with no area, fronts 12, bodies 34; bodies with nothing left 5; ' +
    'neighbours with no polygon 0; as today: low 700, bent 500; ' +
    'types guessed right 57.2%, worst mix 1.6 points';
  const {
    'fronts.held_out_type_pct': _pct,
    'fronts.worst_mix_points': _mix,
    ...ofFixture
  } = passing;

  it('V47 is OK without house fronts and with tiles skipped', async () => {
    expect(checkV47({}, false)).toEqual({ id: 'V47', ok: true, detail: 'no house fronts' });
    // the invariants fixture is built with --skip-tiles and has the artifact
    const skipped = { id: 'V47', ok: true, detail: 'mesh tiles skipped' };
    expect(checkV47({ 'mesh_tiles.skipped': 1 }, true)).toEqual(skipped);
    expect(await result(base, 'V47')).toEqual(skipped);
  });

  it('V47 passes a live build and a fixture build, and houses with no kit yet', () => {
    expect(checkV47(passing, false)).toEqual({ id: 'V47', ok: true, detail: SUMMARY });
    expect(checkV47(ofFixture, false)).toEqual({
      id: 'V47',
      ok: true,
      detail: SUMMARY.replace(/; types.*/, '')
    });
  });

  it.each([
    ['mesh_tiles.fronts.open', 2, 'house pieces that do not close 2'],
    ['mesh_tiles.fronts.off_pavement', 3, 'doors, garages and stairs off the pavement 3'],
    ['mesh_tiles.fronts.in_neighbour', 1, "fronts in a neighbour's building 1"],
    ['mesh_tiles.fronts.bare', 1, 'fronts with no house behind them 1'],
    ['mesh_tiles.fronts.over_limit', 1, 'fronts over 250 added triangles 1'],
    ['mesh_tiles.fronts.mismatched', 4, 'fronts that differ from the artifact 4'],
    ['mesh_tiles.fronts.lots_missing', 1, 'pieces whose lot no zoom 15 part holds 1'],
    [
      'mesh_tiles.fronts.houses',
      89999,
      'houses with a front in the zoom 15 tiles 89999, not 90000'
    ],
    [
      'fronts.records',
      91201,
      'houses in the solids 91200 (90000 with a front, 1200 as today), not the 91201 with a record: ' +
        'npm run pipeline -- fronts, then solids'
    ],
    ['fronts.held_out_type_pct', 54.99, 'types guessed right 54.99%, under 55%'],
    ['fronts.worst_mix_points', 5.01, "a type's share 5.01 points off, over 5"]
  ])('V47 fails on %s %d', (key, value, problem) => {
    const r = checkV47({ ...passing, [key]: value }, false);
    expect(r).toMatchObject({ id: 'V47', ok: false });
    expect(r.detail.startsWith(`${problem}; houses with a front`), r.detail).toBe(true);
  });

  it('V47 fails on a failed front, which is still a house of the solids', () => {
    const failed = { 'solids.fronts.fallback.failed': 1, 'fronts.records': 91201 };
    const r = checkV47({ ...passing, ...failed }, false);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/^houses whose front failed 1; houses with a front/);
  });

  it('V47 fails when the solids lost every house with a record', () => {
    expect(checkV47({ 'fronts.records': 7 }, false)).toEqual({
      id: 'V47',
      ok: false,
      detail:
        'houses in the solids 0 (0 with a front, 0 as today), not the 7 with a record: ' +
        'npm run pipeline -- fronts, then solids'
    });
    expect(checkV47({ 'fronts.records': 0 }, false).ok).toBe(true);
  });

  it('V47 passes at each bound', () => {
    const atBounds = { 'fronts.held_out_type_pct': 55, 'fronts.worst_mix_points': 5 };
    expect(checkV47({ ...passing, ...atBounds }, false).ok).toBe(true);
  });

  it('V47 fails when something it needs was not measured', () => {
    const { 'fronts.worst_mix_points': _worst, ...half } = passing;
    expect(checkV47(half, false)).toMatchObject({
      ok: false,
      detail: expect.stringContaining('fronts.worst_mix_points not measured')
    });
    const { 'fronts.records': _records, ...uncounted } = ofFixture;
    expect(checkV47(uncounted, false)).toMatchObject({
      ok: false,
      detail: expect.stringContaining('fronts.records not measured')
    });
    const { 'mesh_tiles.fronts.houses': _houses, ...unseen } = ofFixture;
    expect(checkV47(unseen, false)).toMatchObject({
      ok: false,
      detail: expect.stringContaining('mesh_tiles.fronts.houses not measured')
    });
    const { 'mesh_tiles.fronts.open': _open, ...unread } = ofFixture;
    expect(checkV47(unread, false)).toMatchObject({
      ok: false,
      detail: expect.stringContaining('mesh_tiles.fronts.open not measured')
    });
  });
});
