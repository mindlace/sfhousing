// D1 on the mini fixture: the four cases of the fixture's synthetic sources (a City-backed project
// waiting for money, one awarded, a sponsor's own, a site with an affordable phase), merged into
// the projects file by deriveProjects before DA netting, phasing and shareExisting.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseProjectsFile, type InFlightProject } from '../../../src/lib/timelapse/projects';
import { buildAffordableRecords } from '../../lib/affordable-records/build';
import {
  AFFORDABLE_ENRICHMENT,
  isFixtureEnrichment,
  readAffordableRaw,
  separateRecordsOf,
  spentByRecord
} from '../../lib/affordable-records/read';
import { deriveProjects, serializeProjects } from '../../project-records/derive';
import { checkV21, checkV22, checkV23, checkV24 } from '../../project-records/invariants';
import { FIXTURE_PROFILE } from '../../config';
import type { Lock } from '../../lib/lock';
import { parseRoundsFile } from '../../enrichment/rounds-schema';
import { miniAffordableRaw } from '../fixtures/mini/affordable-raw';
import { MINI_ASOF, miniProjectInput } from '../fixtures/mini/projects-raw';

const MINI_LOCK = fileURLToPath(new URL('../fixtures/mini/sources.lock.json', import.meta.url));
const MINI_RAW = fileURLToPath(new URL('../fixtures/mini/raw', import.meta.url));
const MINI_ROUNDS = fileURLToPath(
  new URL('../fixtures/mini/enrichment/rounds.json', import.meta.url)
);

function miniD1() {
  const derived = deriveProjects(miniProjectInput());
  const raw = miniAffordableRaw(derived.file.projects);
  const { records, report } = buildAffordableRecords(raw, {
    asOf: MINI_ASOF,
    listDay: MINI_ASOF,
    fixture: true
  });
  const spent = spentByRecord(records, raw.mohcdReports);
  const separateRecords = separateRecordsOf(miniProjectInput().multiphase);
  const merged = deriveProjects(miniProjectInput(), {
    affordable: { records, spent, separateRecords }
  });
  return { records, report, spent, merged };
}

const byId = (projects: readonly InFlightProject[], id: string): InFlightProject => {
  const p = projects.find((x) => x.id === id);
  if (!p) throw new Error(`no project ${id}`);
  return p;
};

describe('D1 on the mini fixture', () => {
  it('carries D1 fixture cases: waiting, awarded, own and an affordable phase', () => {
    const { records, merged } = miniD1();
    // The full mini record set.
    expect(records.map((r) => r.id).sort()).toEqual([
      'AFF:CA-2021-201',
      'AFF:CA-2022-301',
      'AFF:CA-2022-302',
      'AFF:CA-2022-401',
      'AFF:CA-2022-403',
      'AFF:CA-2023-050',
      'AFF:CA-2023-501',
      'AFF:CA-2025-701',
      'AFF:FIXTURE-AFF-AWARD',
      'AFF:FIXTURE-AFF-OWN',
      'AFF:FIXTURE-AFF-PHASE',
      'AFF:FIXTURE-AFF-WAIT',
      'AFF:FIXTURE-MOHCD-1',
      'AFF:FIXTURE-MOHCD-2'
    ]);
    const ps = merged.file.projects;

    // Waiting for money: joins the in-flight project on its lot.
    expect(byId(ps, 'PRJ:2026-000012PRJ').affordable).toEqual({
      origin: 'call',
      cityBacked: true,
      cityCommitted: 20000000,
      cityPaid: 1500000,
      awarded: [],
      bondAward: null,
      lost: 1,
      site: null
    });
    // Awarded: the mini workbook's CA-2025-601, its staff report's meeting day.
    expect(byId(ps, 'PRJ:2026-000002PRJ').affordable).toMatchObject({
      cityBacked: true,
      awarded: ['federal-tax-credits', 'state-tax-credits'],
      bondAward: 20193,
      lost: 0
    });
    // A sponsor's own: a new AFF: project on the free lot.
    expect(byId(ps, 'AFF:FIXTURE-AFF-OWN')).toMatchObject({
      parcelIds: ['3512007'],
      pathway: 'streamlined',
      units: 50,
      affordable: { origin: 'own', cityBacked: false, cityCommitted: 0, cityPaid: 0 }
    });
    // A site with an affordable phase.
    expect(byId(ps, 'AFF:FIXTURE-AFF-PHASE')).toMatchObject({
      parcelIds: ['3512014'],
      units: 120,
      affordable: {
        origin: 'site',
        cityBacked: true,
        cityPaid: 750000,
        cityCommitted: 0,
        site: 'Fixture Shipyard'
      }
    });
    const master = byId(ps, 'CASE:2007.0001PRX');
    expect(master).not.toHaveProperty('affordable');
    expect(master.phases).toHaveLength(1);
    // Phase A is separate; Phase B keeps the master's homes less the two AFF: projects on its DA
    // land: Phase A's record, and the sponsor's own, an artifact of the fixture's only free lot
    // (007, Phase C's built DA lot, which the netting rule counts as DA land).
    expect(master.phases![0]).toMatchObject({
      parcelIds: ['3512002'],
      units: 130,
      affordable: true
    });

    expect(merged.counts).toMatchObject({
      'projects.affordable.joined': 2,
      'projects.affordable.new': 2,
      'projects.affordable.onPhase': 1,
      'projects.affordable.noLot': 4,
      'projects.affordable.notLoaded': 6
    });
    expect(() => parseProjectsFile(merged.file, { asOf: MINI_ASOF })).not.toThrow();
  });

  it('loads, leaves out with no lot, or leaves out as complete, each record by id', () => {
    const { records, merged } = miniD1();
    const ps = merged.file.projects;
    const loaded = {
      'AFF:FIXTURE-AFF-WAIT': 'PRJ:2026-000012PRJ',
      'AFF:FIXTURE-AFF-AWARD': 'PRJ:2026-000002PRJ',
      'AFF:FIXTURE-AFF-OWN': 'AFF:FIXTURE-AFF-OWN',
      'AFF:FIXTURE-AFF-PHASE': 'AFF:FIXTURE-AFF-PHASE'
    };
    for (const [record, project] of Object.entries(loaded)) {
      expect(byId(ps, project).affordable, record).toBeDefined();
    }
    expect(
      ps
        .filter((p) => p.affordable !== undefined)
        .map((p) => p.id)
        .sort()
    ).toEqual(Object.values(loaded).sort());
    const noLot = merged.warnings
      .filter((w) => w.includes('no lot resolves to a parcel; not loaded'))
      .map((w) => w.slice(0, w.indexOf(':', 4)));
    expect(noLot).toEqual([
      'AFF:CA-2023-501',
      'AFF:CA-2025-701',
      'AFF:FIXTURE-MOHCD-1',
      'AFF:FIXTURE-MOHCD-2'
    ]);
    expect(
      records
        .filter((r) => r.status === 'complete')
        .map((r) => r.id)
        .sort()
    ).toEqual([
      'AFF:CA-2021-201',
      'AFF:CA-2022-301',
      'AFF:CA-2022-302',
      'AFF:CA-2022-401',
      'AFF:CA-2022-403',
      'AFF:CA-2023-050'
    ]);
  });

  it('gives every record round the mini rounds file holds, or one before its first round', () => {
    const { records } = miniD1();
    const rounds = parseRoundsFile(JSON.parse(readFileSync(MINI_ROUNDS, 'utf8')), MINI_ROUNDS);
    const held = new Set(rounds.programmes.flatMap((p) => p.rounds.map((r) => r.id)));
    const firstYear = new Map(
      rounds.programmes
        .filter((p) => p.rounds.length > 0)
        .map((p) => [
          p.id,
          Math.min(...p.rounds.map((r) => Number(r.id.slice(p.id.length + 1, p.id.length + 5))))
        ])
    );
    const outside: string[] = [];
    for (const r of records) {
      for (const a of r.applications) {
        if (a.programme.startsWith('other:')) continue;
        const m = /^(.*)-(\d{4})-r\d+$/.exec(a.round);
        expect(m, `${r.id} ${a.round}`).not.toBeNull();
        const [, programme, year] = m!;
        if (held.has(a.round) || Number(year) < (firstYear.get(programme) ?? Infinity)) continue;
        outside.push(`${r.id} ${a.round}`);
      }
    }
    expect(outside).toEqual([]);
  });

  it('counts the merged projects in the report: its in-flight units are the file units', () => {
    const { merged } = miniD1();
    const ps = merged.file.projects;
    expect(merged.counts['projects.inFlight']).toBe(ps.length);
    expect(merged.counts['projects.inFlightUnits']).toBe(ps.reduce((n, p) => n + p.units, 0));
    const byStage = (stage: string) => ps.filter((p) => p.stage === stage).length;
    expect(merged.counts['projects.byStage.entitled']).toBe(byStage('entitled'));
    expect(merged.counts['projects.byStage.preApplication']).toBe(byStage('preApplication'));
    expect(merged.counts['projects.byPathway.streamlined']).toBe(
      ps.filter((p) => p.pathway === 'streamlined').length
    );
    expect(merged.counts['projects.stories.null']).toBe(
      ps.filter((p) => p.storiesTier === null).length
    );
  });

  it('fails when a separate phase cites a record that nets no master, naming phase and master', () => {
    const { records, spent } = miniD1();
    const without = records.filter((r) => r.id !== 'AFF:FIXTURE-AFF-PHASE');
    expect(() =>
      deriveProjects(miniProjectInput(), {
        affordable: {
          records: without,
          spent,
          separateRecords: separateRecordsOf(miniProjectInput().multiphase)
        }
      })
    ).toThrow(/Phase A.*AFF:FIXTURE-AFF-PHASE.*CASE:2007\.0001PRX/);
  });

  it('nets the record from the master: its homes and the lot existing homes count once', () => {
    const { merged } = miniD1();
    const ps = merged.file.projects;
    const master = byId(ps, 'CASE:2007.0001PRX');
    // 120 netted by the phase's record; 50 by the sponsor's own, an artifact of the fixture's only
    // free lot (007 is DA land of the Shipyard), not a split of Planning's 300 homes.
    expect(merged.counts['multiphase.netted.2007.0001PRX']).toBe(170);
    expect(master.units).toBe(130);
    const own = byId(ps, 'AFF:FIXTURE-AFF-OWN');
    expect(master.units + byId(ps, 'AFF:FIXTURE-AFF-PHASE').units + own.units).toBe(300);
    // Lot 3512014 holds 40 assessor units: on the AFF: project alone, not also on the master.
    expect(ps.filter((p) => p.parcelIds.includes('3512014')).map((p) => p.id)).toEqual([
      'AFF:FIXTURE-AFF-PHASE'
    ]);
    expect(byId(ps, 'AFF:FIXTURE-AFF-PHASE').existingUnits).toBe(40);
    expect(master.existingUnits).toBe(3);
    const homes = ps.filter((p) => p.parcelIds.includes('3512014') || p.id === master.id);
    expect(homes.reduce((n, p) => n + p.existingUnits, 0)).toBe(43);
  });

  it('passes V21 to V24 on the merged file', () => {
    const { merged } = miniD1();
    const p = FIXTURE_PROFILE;
    expect(checkV21(merged.checks, p.pipelineCoverageMin).ok).toBe(true);
    expect(
      checkV22(merged.checks, p.hiNet, { year: p.rhnaYearTol, total: p.rhnaTotalTol }).ok
    ).toBe(true);
    expect(checkV23(merged.checks, true).ok).toBe(true);
    expect(checkV24(merged.checks)).toMatchObject({ id: 'V24', ok: true });
    expect(merged.checks.multiphase.scales['2007.0001PRX']).toBe(1);
  });

  it('reads spent from the latest MOHCD entry of each record', () => {
    const { spent } = miniD1();
    expect(spent.get('AFF:FIXTURE-AFF-WAIT')).toBe(0);
    expect(spent.get('AFF:FIXTURE-AFF-AWARD')).toBeNull();
    expect(spent.get('AFF:FIXTURE-AFF-PHASE')).toBe(250000);
    expect(spent.get('AFF:FIXTURE-AFF-OWN')).toBeNull();
  });

  it('reads the City lists from the lock and fails naming the fetch when one is not locked', () => {
    const lock = JSON.parse(readFileSync(MINI_LOCK, 'utf8')) as Lock;
    const o = {
      lock,
      rawDir: MINI_RAW,
      byName: true,
      enrichmentDir: AFFORDABLE_ENRICHMENT.fixture,
      projects: []
    };
    const raw = readAffordableRaw(o);
    expect(raw).toEqual(miniAffordableRaw([]));
    const without = { sources: lock.sources.filter((s) => s.id !== 'datasf-mohcd-portfolio') };
    expect(() => readAffordableRaw({ ...o, lock: without })).toThrow(
      /lock has no entry for datasf-mohcd-portfolio: run npm run pipeline -- fetch/
    );
  });

  it('knows the fixture enrichment by its directory, relative or absolute', () => {
    expect(isFixtureEnrichment('pipeline/test/fixtures/mini/enrichment/multiphase.json')).toBe(
      true
    );
    expect(isFixtureEnrichment(`${AFFORDABLE_ENRICHMENT.fixture}/multiphase.json`)).toBe(true);
    expect(isFixtureEnrichment(`${AFFORDABLE_ENRICHMENT.live}/multiphase.json`)).toBe(false);
  });
});

describe('deriveProjects with no affordable records', () => {
  /** The mini input as it was before D1: Phase A remaining, Phase B not marked affordable. */
  function beforeD1() {
    const input = miniProjectInput();
    const projects = input.multiphase.projects.map((e) => ({
      ...e,
      phases: e.phases.map((ph) => {
        if (ph.status !== 'separate' && ph.affordable === undefined) return ph;
        const { separateRef: _ref, affordable: _aff, ...rest } = ph;
        const { affordable: _fact, ...facts } = rest.facts;
        return { ...rest, status: 'remaining' as const, facts };
      })
    }));
    return { ...input, multiphase: { ...input.multiphase, projects } };
  }

  it('writes the projects file it wrote before D1, byte for byte', () => {
    const bytes = serializeProjects(deriveProjects(beforeD1()).file);
    // sha256 of pipeline/test/fixtures/mini/golden/scenarios/fzp/projects.json at d0cb216b.
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(
      'fe0fc5a43fbe199e1c7950bd3cfb6ded38fae32bb412f948083e389817d0809a'
    );
  });

  it('is unchanged by an empty record set but for the merge counts', () => {
    // Before D1's phase: with Phase A separate, an empty set fails (no record nets the phase).
    const none = deriveProjects(beforeD1());
    const empty = deriveProjects(beforeD1(), {
      affordable: { records: [], spent: new Map(), separateRecords: new Set() }
    });
    expect(serializeProjects(empty.file)).toBe(serializeProjects(none.file));
    expect(empty.warnings).toEqual(none.warnings);
    const merge = (k: string) => k.startsWith('projects.affordable.');
    expect(Object.keys(none.counts).filter(merge)).toEqual([]);
    for (const [k, v] of Object.entries(none.counts)) expect(empty.counts[k], k).toBe(v);
  });
});
