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
  linkedToNoneOf,
  partOfLinks,
  readAffordableRaw,
  separateRecordsOf,
  spentByRecord
} from '../../lib/affordable-records/read';
import { deriveProjects, serializeProjects } from '../../project-records/derive';
import { checkV21, checkV22, checkV23, checkV24 } from '../../project-records/invariants';
import { FIXTURE_PROFILE } from '../../config';
import type { Lock } from '../../lib/lock';
import type { AffordableRecord } from '../../lib/affordable-records/types';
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
    affordable: { records, spent, separateRecords, linkedToNone: new Set(), partOf: new Map() }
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
    // The full mini record set, the fit's three rows with no lot among it.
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
      'AFF:FIXTURE-AFF-HILL-1',
      'AFF:FIXTURE-AFF-HILL-2',
      'AFF:FIXTURE-AFF-OWN',
      'AFF:FIXTURE-AFF-PHASE',
      'AFF:FIXTURE-AFF-START',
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
      'projects.affordable.noLot': 7,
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
      'AFF:FIXTURE-AFF-HILL-1',
      'AFF:FIXTURE-AFF-HILL-2',
      'AFF:FIXTURE-AFF-START',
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
          separateRecords: separateRecordsOf(miniProjectInput().multiphase),
          linkedToNone: new Set(),
          partOf: new Map()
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
    // The rounds file beside the transcriptions, read whole; the builder takes its SF bond rows.
    expect(raw.stateRounds).toEqual(JSON.parse(readFileSync(MINI_ROUNDS, 'utf8')));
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

/** Records the fixture adds for the fit alone: no block and lot, so they load no project. */
const FIT_ONLY = ['AFF:FIXTURE-AFF-HILL-1', 'AFF:FIXTURE-AFF-HILL-2', 'AFF:FIXTURE-AFF-START'];

describe("the mini fixture's records for the fit (spec sec-design-dataset)", () => {
  const DAY = 86_400_000;
  const yearOf = (d: number) => new Date(d * DAY).getUTCFullYear();
  const isBond = (a: AffordableRecord['applications'][number]) =>
    a.programme === 'federal-tax-credits' && a.outcome === 'awarded' && a.day !== null;
  const cityBacked = (r: AffordableRecord) => r.origin !== 'own';
  const gapKinds = new Set(['preliminaryGap', 'finalGap', 'additionalGap']);
  const rounds = () => parseRoundsFile(JSON.parse(readFileSync(MINI_ROUNDS, 'utf8')), MINI_ROUNDS);
  /** The call sites the mini rounds file names a record for. */
  const namedSites = () =>
    rounds().cityCalls.flatMap((c) =>
      c.sites.filter((s) => s.record !== null).map((s) => ({ call: c, site: s }))
    );

  /** Two records of one site, each with a permit day, or each with a construction start. */
  const phasePairs = (records: AffordableRecord[]): string[][] => {
    const bySite = new Map<string, AffordableRecord[]>();
    for (const r of records) {
      if (r.site !== null) bySite.set(r.site, [...(bySite.get(r.site) ?? []), r]);
    }
    return [...bySite.values()]
      .filter(
        (rs) =>
          rs.filter((r) => r.days.permitIssued !== null).length >= 2 ||
          rs.filter((r) => r.days.constructionStart !== null).length >= 2
      )
      .map((rs) => rs.map((r) => r.id));
  };

  it('holds a record that counts for every C1 and K1 value with no fallback', () => {
    const { records } = miniD1();
    const asOf = MINI_ASOF;
    const fiveYears = asOf - 5 * 365;
    const named = namedSites();
    // Each value of C1 (AffordableModel) and K1 (FundingRecord) the records feed, and the records
    // that count toward it. Not listed: transitions (spells), siteDraw (an even draw under 30
    // lots), pipelineHomes (the City's report), the stage tables (absent below 30 spells).
    const counts: Record<string, string[]> = {
      // C1
      'closingDays: a bond award, then a construction start': records
        .filter((r) =>
          r.applications.some(
            (a) =>
              isBond(a) && r.days.constructionStart !== null && a.day! < r.days.constructionStart
          )
        )
        .map((r) => r.id),
      'predevelopmentPerHome: a predevelopment loan': records
        .filter((r) => cityBacked(r) && r.loans.some((l) => l.kind === 'predevelopment'))
        .map((r) => r.id),
      'acquisitionPerHome: an acquisition loan, or a call site with its dollars': [
        ...records.filter((r) => r.loans.some((l) => l.kind === 'acquisition')).map((r) => r.id),
        ...named.filter((n) => n.site.acquisitionDollars !== null).map((n) => n.site.record!)
      ],
      'gapPerHome: a gap loan approved in the five years to the dataset date': records
        .filter(
          (r) =>
            cityBacked(r) &&
            r.loans.some((l) => gapKinds.has(l.kind) && l.day > fiveYears && l.day <= asOf)
        )
        .map((r) => r.id),
      'yearsToConstruction: acquired and a construction start': records
        .filter((r) => r.days.acquired !== null && r.days.constructionStart !== null)
        .map((r) => r.id),
      'call.maxHomes: a City-backed new building': records
        .filter((r) => cityBacked(r) && r.origin !== null && r.newConstruction)
        .map((r) => r.id),
      'call.minHomes: a call site named by its record': named.map((n) => n.site.record!),
      'own.perYear and own.homes: a sponsor own new building awarded since 2018': records
        .filter(
          (r) =>
            r.origin === 'own' &&
            r.newConstruction &&
            r.applications.some(
              (a) => a.outcome === 'awarded' && a.day !== null && yearOf(a.day) >= 2018
            )
        )
        .map((r) => r.id),
      'phaseGap: two phases of one site': phasePairs(records).flat(),
      // K1
      'awardedHomesPerYear and its range: a bond award since 2018': records
        .filter((r) => r.applications.some((a) => isBond(a) && yearOf(a.day!) >= 2018))
        .map((r) => r.id),
      'firstTryShare: a project awarded': records
        .filter((r) => r.applications.some(isBond))
        .map((r) => r.id),
      'ownShare: homes awarded to a sponsor own': records
        .filter((r) => r.origin === 'own' && r.applications.some((a) => a.outcome === 'awarded'))
        .map((r) => r.id),
      'stateMoneyShare: a City-backed award holding State housing money': records
        .filter(
          (r) =>
            cityBacked(r) &&
            r.applications.some(isBond) &&
            r.applications.some(
              (a) =>
                a.outcome === 'awarded' &&
                a.programme.startsWith('state-') &&
                a.programme !== 'state-tax-credits'
            )
        )
        .map((r) => r.id),
      'monthsSiteToConstruction: acquired and a construction start': records
        .filter((r) => r.days.acquired !== null && r.days.constructionStart !== null)
        .map((r) => r.id)
    };
    const empty = Object.entries(counts)
      .filter(([, ids]) => ids.length === 0)
      .map(([value]) => value);
    expect(empty).toEqual([]);
  });

  it('holds the three shapes the fit reads days from', () => {
    const { records } = miniD1();
    const r = (id: string) => records.find((x) => x.id === id)!;
    // One record with an acquired day and a construction start.
    expect(r('AFF:FIXTURE-AFF-START').days).toMatchObject({
      acquired: Date.UTC(2019, 2, 1) / DAY,
      constructionStart: Date.UTC(2023, 10, 1) / DAY
    });
    // One with an awarded bond and credit application's day and a later construction start.
    const bond = r('AFF:FIXTURE-AFF-START').applications.filter(isBond);
    expect(bond.map((a) => [a.round, a.day])).toEqual([
      ['federal-tax-credits-2023-r1', Date.UTC(2023, 4, 1) / DAY]
    ]);
    expect(bond[0].day!).toBeLessThan(r('AFF:FIXTURE-AFF-START').days.constructionStart!);
    // Two of one site, each with a permit day and a construction start.
    expect(phasePairs(records)).toEqual([['AFF:FIXTURE-AFF-HILL-1', 'AFF:FIXTURE-AFF-HILL-2']]);
    for (const id of ['AFF:FIXTURE-AFF-HILL-1', 'AFF:FIXTURE-AFF-HILL-2']) {
      expect(r(id).site).toBe('Fixture Hillside');
      expect(r(id).days.permitIssued, id).not.toBeNull();
      expect(r(id).days.constructionStart, id).not.toBeNull();
    }
  });

  it("names the call site's record: a fixture record of origin call within the call's sizes", () => {
    const { records } = miniD1();
    const named = namedSites();
    expect(named.map((n) => n.site.record)).toEqual(['AFF:FIXTURE-AFF-WAIT']);
    for (const { call, site } of named) {
      const r = records.find((x) => x.id === site.record);
      expect(r, site.record!).toBeDefined();
      expect(r!.origin).toBe('call');
      expect(r!.homes).toBeGreaterThanOrEqual(call.minHomes!);
      expect(r!.homes).toBeLessThanOrEqual(call.maxHomes!);
      // No acquisition loan on record: the site's acquisitionDollars are what count for it.
      expect(site.acquisitionDollars).not.toBeNull();
      expect(r!.loans.filter((l) => l.kind === 'acquisition')).toEqual([]);
    }
  });

  it("adds rows for the fit with no lot, leaving D1's four cases and projects.json as they were", () => {
    const { records, merged } = miniD1();
    for (const id of FIT_ONLY) {
      const r = records.find((x) => x.id === id);
      expect(r, id).toBeDefined();
      expect(r!.lots, id).toEqual([]);
    }
    // sha256 of serializeProjects(merged file) at a0fe36a0, before the fit's rows, with the MOHCD
    // source ids naming their entry (Task SP).
    expect(createHash('sha256').update(serializeProjects(merged.file)).digest('hex')).toBe(
      '9ec95ddbcd4cfbf27666a1e2d8b9368b6e9efc47170b27592b8d801037a2e2e3'
    );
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
      affordable: {
        records: [],
        spent: new Map(),
        separateRecords: new Set(),
        linkedToNone: new Set(),
        partOf: new Map()
      }
    });
    expect(serializeProjects(empty.file)).toBe(serializeProjects(none.file));
    expect(empty.warnings).toEqual(none.warnings);
    const merge = (k: string) => k.startsWith('projects.affordable.');
    expect(Object.keys(none.counts).filter(merge)).toEqual([]);
    for (const [k, v] of Object.entries(none.counts)) expect(empty.counts[k], k).toBe(v);
  });
});

describe('D1 on the mini fixture: mixed phases and unscheduled masters (ruling project-records-14)', () => {
  it("counts a mixed phase's affordable blocks' homes under its site; an affordable row counts nothing", () => {
    const { records, spent } = miniD1();
    const separateRecords = separateRecordsOf(miniProjectInput().multiphase);
    const asFixture = deriveProjects(miniProjectInput(), {
      affordable: { records, spent, separateRecords, linkedToNone: new Set(), partOf: new Map() }
    });
    expect(asFixture.counts['multiphase.affordableBlockHomes.2007.0001PRX']).toBeUndefined();
    // The affordable row on its own lot is affordable.
    const shipyard = asFixture.file.projects.find((p) => p.id === 'CASE:2007.0001PRX')!;
    expect(shipyard.phases?.map((ph) => ph.affordable)).toEqual([true]);
    // Phase B as one mixed row: its affordable blocks share a lot with market blocks.
    const input = miniProjectInput();
    const b = input.multiphase.projects[0].phases.find((ph) => ph.name === 'Phase B')!;
    delete b.affordable;
    delete b.facts.affordable;
    b.affordableBlockHomes = 60;
    b.facts.affordableBlockHomes = b.facts.units;
    const mixed = deriveProjects(input, {
      affordable: { records, spent, separateRecords, linkedToNone: new Set(), partOf: new Map() }
    });
    expect(mixed.counts['multiphase.affordableBlockHomes.2007.0001PRX']).toBe(60);
    expect(mixed.warnings).toContain(
      "2007.0001PRX: 60 homes on affordable blocks of phases not marked affordable load as a market phase's"
    );
    const master = mixed.file.projects.find((p) => p.id === 'CASE:2007.0001PRX')!;
    expect(master.phases?.every((ph) => ph.affordable === undefined)).toBe(true);
  });

  it('loads a record on an unscheduled master with no permit project, and lowers the master by its homes', () => {
    const { records, spent } = miniD1();
    const base = records.find((r) => r.id === 'AFF:FIXTURE-AFF-WAIT')!;
    const onVillage: AffordableRecord = {
      ...base,
      id: 'AFF:FIXTURE-ON-VILLAGE',
      lots: ['3512009'],
      inFlightId: null,
      homes: 30
    };
    const separateRecords = separateRecordsOf(miniProjectInput().multiphase);
    const none = { linkedToNone: new Set<string>(), partOf: new Map<string, string>() };
    const before = deriveProjects(miniProjectInput(), {
      affordable: { records, spent, separateRecords, ...none }
    });
    const out = deriveProjects(miniProjectInput(), {
      affordable: { records: [...records, onVillage], spent, separateRecords, ...none }
    });
    expect(out.counts['projects.affordable.unscheduled']).toBe(1);
    expect(out.warnings).toContain(
      'AFF:FIXTURE-ON-VILLAGE stands on lot 3512009 of CASE:2010.0002PRX, a master with no schedule, and no permit project is its building: loaded as its own project (30 homes)'
    );
    expect(out.file.projects.find((p) => p.id === 'AFF:FIXTURE-ON-VILLAGE')?.units).toBe(30);
    const village = (f: typeof out) => f.file.projects.find((p) => p.id === 'CASE:2010.0002PRX')!;
    expect(village(out).units).toBe(village(before).units - 30);
  });

  it('loads a linked record on an unscheduled master as its permit project, its lot a fallback phase', () => {
    const { records, spent } = miniD1();
    const separateRecords = separateRecordsOf(miniProjectInput().multiphase);
    const before = deriveProjects(miniProjectInput(), {
      affordable: { records, spent, separateRecords, linkedToNone: new Set(), partOf: new Map() }
    });
    const village = before.file.projects.find((p) => p.id === 'CASE:2010.0002PRX')!;
    expect(village.phases?.[0].parcelIds).toEqual(['3512009']);
    const permit = before.file.projects.find(
      (p) => !p.multiPhase && p.affordable === undefined && !p.id.startsWith('AFF:')
    )!;
    const base = records.find((r) => r.id === 'AFF:FIXTURE-AFF-WAIT')!;
    const linked: AffordableRecord = {
      ...base,
      id: 'AFF:FIXTURE-ON-VILLAGE',
      lots: ['3512009'],
      inFlightId: permit.id
    };
    const out = deriveProjects(miniProjectInput(), {
      affordable: {
        records: [...records, linked],
        spent,
        separateRecords,
        linkedToNone: new Set(),
        partOf: new Map()
      }
    });
    expect(out.file.projects.find((p) => p.id === permit.id)?.affordable).toBeDefined();
    expect(out.counts['projects.affordable.joined']).toBe(
      before.counts['projects.affordable.joined'] + 1
    );
    expect(out.counts['projects.affordable.unscheduled']).toBe(0);
  });

  it('loads a record linked to none as its own project on a lot a permit project holds', () => {
    const { records, spent } = miniD1();
    const separateRecords = separateRecordsOf(miniProjectInput().multiphase);
    const before = deriveProjects(miniProjectInput(), {
      affordable: { records, spent, separateRecords, linkedToNone: new Set(), partOf: new Map() }
    });
    // Two permit projects hold 3512001, as two permits hold Block 48's lot; neither joins a record.
    const holders = before.file.projects.filter((p) => p.parcelIds.includes('3512001'));
    expect(holders.map((p) => p.id)).toEqual(['BP:202501150019', 'PRJ:2020-000010PRJ']);
    expect(holders.every((p) => p.affordable === undefined)).toBe(true);
    const base = records.find((r) => r.id === 'AFF:FIXTURE-AFF-WAIT')!;
    const apart: AffordableRecord = {
      ...base,
      id: 'AFF:FIXTURE-NONE',
      lots: ['3512001'],
      inFlightId: null
    };
    const out = deriveProjects(miniProjectInput(), {
      affordable: {
        records: [...records, apart],
        spent,
        separateRecords,
        linkedToNone: new Set(['AFF:FIXTURE-NONE']),
        partOf: new Map()
      }
    });
    const made = out.file.projects.find((p) => p.id === 'AFF:FIXTURE-NONE');
    expect(made?.parcelIds).toEqual(['3512001']);
    expect(
      out.file.projects.filter((p) => holders.some((h) => h.id === p.id) && p.affordable)
    ).toEqual([]);
  });

  it('takes a project:none link from the raw links file through the build and the merge', () => {
    const derived = deriveProjects(miniProjectInput());
    const raw = miniAffordableRaw(derived.file.projects);
    const ctxRecords = { asOf: MINI_ASOF, listDay: MINI_ASOF, fixture: true };
    const joined = buildAffordableRecords(raw, ctxRecords).records.find(
      (r) => r.id === 'AFF:FIXTURE-AFF-WAIT'
    )!;
    expect(joined.inFlightId).toBe('PRJ:2026-000012PRJ');
    const links = {
      schema: 1,
      links: [{ a: 'AFF:FIXTURE-AFF-WAIT', b: 'project:none', reason: 'not that project' }]
    };
    const apartRaw = { ...raw, links };
    const { records } = buildAffordableRecords(apartRaw, ctxRecords);
    const out = deriveProjects(miniProjectInput(), {
      affordable: {
        records,
        spent: spentByRecord(records, apartRaw.mohcdReports),
        separateRecords: separateRecordsOf(miniProjectInput().multiphase),
        linkedToNone: linkedToNoneOf(apartRaw.links),
        partOf: partOfLinks(apartRaw.links)
      }
    });
    const own = out.file.projects.find((p) => p.id === 'AFF:FIXTURE-AFF-WAIT');
    expect(own?.parcelIds).toEqual(joined.lots);
    expect(
      out.file.projects.find((p) => p.id === 'PRJ:2026-000012PRJ')?.affordable
    ).toBeUndefined();
  });

  it('takes a part: link from the raw links file through the build and the merge', () => {
    const derived = deriveProjects(miniProjectInput());
    const raw = miniAffordableRaw(derived.file.projects);
    // The waiting record as one building of 10 homes in PRJ:2026-000012PRJ's filing of 24.
    const cityPipeline = raw.cityPipeline.map((row) =>
      row.project_id === 'FIXTURE-AFF-WAIT' ? { ...row, total_project_units: '10' } : row
    );
    const links = {
      schema: 1,
      links: [{ a: 'AFF:FIXTURE-AFF-WAIT', b: 'part:PRJ:2026-000012PRJ', reason: '10 of 24' }]
    };
    const partRaw = { ...raw, cityPipeline, links };
    const ctxRecords = { asOf: MINI_ASOF, listDay: MINI_ASOF, fixture: true };
    const { records } = buildAffordableRecords(partRaw, ctxRecords);
    const out = deriveProjects(miniProjectInput(), {
      affordable: {
        records,
        spent: spentByRecord(records, partRaw.mohcdReports),
        separateRecords: separateRecordsOf(miniProjectInput().multiphase),
        linkedToNone: linkedToNoneOf(partRaw.links),
        partOf: partOfLinks(partRaw.links)
      }
    });
    expect(out.file.projects.find((p) => p.id === 'AFF:FIXTURE-AFF-WAIT')?.units).toBe(10);
    const filing = out.file.projects.find((p) => p.id === 'PRJ:2026-000012PRJ')!;
    expect(filing.units).toBe(14);
    expect(filing.affordable).toBeUndefined();
  });
});
