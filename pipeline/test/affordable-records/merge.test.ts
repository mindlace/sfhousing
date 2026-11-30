import { describe, expect, it } from 'vitest';
import {
  parseProjectsFile,
  type InFlightProject,
  type ProjectsFile
} from '../../../src/lib/timelapse/projects';
import {
  MultiphaseFileSchema,
  type MultiphaseEntry,
  type MultiphasePhase
} from '../../enrichment/schema';
import { affordableInFlight } from '../../lib/affordable-records/dataset';
import type { AffordableRecord } from '../../lib/affordable-records/types';
import {
  checkUnscheduledNetted,
  homesBeyondMaster,
  mergeAffordable,
  newAffordableProjects,
  orderProject,
  type AffordableMergeCtx
} from '../../project-records/assemble';
import { serializeProjects } from '../../project-records/derive';
import { buildPhases, type PhaseContext } from '../../project-records/multiphase';
import type { PipelineRow } from '../../project-records/types';
import { miniAffordableRecords } from '../fixtures/affordable-mini';

const ASOF = 20742;
/** The stage a project is written at, when it is not construction. */
const PRE = 'entitled' as const;

function emptyFile(asOf: number): ProjectsFile {
  return {
    schema: 1,
    asOf,
    rhnaCompletedNet: {
      units: 0,
      since: 19173,
      provenance: { tier: 0, label: 'Fixture', sources: [], method: 'Fixture' }
    },
    qualityRules: [],
    projects: []
  };
}

/** Resolves a block-lot to itself; no parcel holds existing homes. */
const ctx: AffordableMergeCtx = {
  asOf: ASOF,
  resolve: (blklots) => [...new Set(blklots)].sort(),
  existingUnits: () => 0,
  separateRecords: new Set()
};

/** The ctx with AFF:F-1 cited by a separate phase of multiphase.json. */
const citing: AffordableMergeCtx = { ...ctx, separateRecords: new Set(['AFF:F-1']) };

function project(id: string, over: Partial<InFlightProject> = {}): InFlightProject {
  return {
    id,
    label: null,
    parcelIds: ['P0'],
    pathway: 'discretionary',
    stage: 'entitled',
    history: { filed: 19000, entitled: 19500 },
    units: 80,
    existingUnits: 0,
    stories: null,
    storiesTier: null,
    multiPhase: false,
    phases: null,
    sources: [{ dataset: 'fixture', id }],
    quality: [],
    ...over
  };
}

/** A master on M1 (free) whose one remaining phase holds M2; M3 was its separate phase. */
function master(): InFlightProject {
  return project('CASE:2007.0001PRX', {
    parcelIds: ['M1', 'M2', 'M3'],
    units: 500,
    multiPhase: true,
    phases: [
      {
        units: 300,
        parcelIds: ['M2'],
        plannedPermitFiled: null,
        source: null,
        stories: null,
        storiesTier: null,
        maxStories: null
      }
    ]
  });
}

/**
 * The master as the pipeline phases it: multiphase.json gives a remaining phase on M2 and, on M3,
 * a phase marked separate citing AFF:F-1; M1 is a free DA parcel.
 */
function phasedMaster(): InFlightProject {
  const r = buildPhases({
    ...phaseCtx(
      entry([
        phase({ name: 'Remaining', units: 300, blklots: ['M2'] }),
        phase({
          name: 'Affordable',
          units: 60,
          blklots: ['M3'],
          status: 'separate',
          separateRef: { dataset: 'affordable-records', id: 'AFF:F-1' }
        })
      ])
    ),
    daParcels: ['M1', 'M2', 'M3']
  });
  expect(r.mode).toBe('enriched');
  return project('CASE:2007.0001PRX', {
    parcelIds: r.parcelIds,
    units: 300,
    multiPhase: true,
    phases: r.phases
  });
}

function fileWith(projects: InFlightProject[]): ProjectsFile {
  return { ...emptyFile(ASOF), projects };
}

function rec(n: number, patch: Partial<AffordableRecord> = {}): AffordableRecord {
  const r = miniAffordableRecords().find((x) => x.id === `AFF:F-${n}`);
  if (r === undefined) throw new Error(`no record ${n}`);
  return { ...r, ...patch };
}

describe('mergeAffordable', () => {
  it('builds the mini fixture six records to the expected in-flight projects', () => {
    const out = mergeAffordable(emptyFile(ASOF), miniAffordableRecords(), new Map(), ctx);
    const by = (id: string) => out.file.projects.find((p) => p.id === id);
    expect(by('AFF:F-1')).toMatchObject({
      pathway: 'streamlined',
      stage: 'entitled',
      history: { entitled: 19600 },
      units: 60,
      affordable: {
        origin: 'call',
        cityBacked: true,
        cityCommitted: 0,
        cityPaid: 2000000,
        awarded: [],
        bondAward: null,
        lost: 1,
        site: null
      }
    });
    expect(by('AFF:F-2')).toMatchObject({
      stage: 'preApplication',
      history: { preApplication: 18700 },
      affordable: { origin: 'site', cityPaid: 4000000, site: 'Fixture site' }
    });
    expect(by('AFF:F-3')).toMatchObject({
      stage: 'construction',
      history: { construction: 19100 },
      affordable: {
        origin: 'own',
        cityBacked: false,
        cityCommitted: 0,
        cityPaid: 0,
        awarded: ['federal-tax-credits'],
        bondAward: 19050,
        lost: 0
      }
    });
    expect(by('AFF:F-4')).toBeUndefined(); // complete
    expect(by('AFF:F-5')).toBeUndefined(); // no lot, and warned with its 60 homes
    expect(out.warnings.some((w) => w.includes('AFF:F-5') && w.includes('60 homes'))).toBe(true);
    expect(by('AFF:F-6')).toMatchObject({
      stage: 'preApplication',
      history: { preApplication: ASOF },
      affordable: { lost: 0, awarded: [] }
    }); // an unknown outcome is not lost
    expect(out.counts).toEqual({
      'projects.affordable.joined': 0,
      'projects.affordable.new': 4,
      'projects.affordable.onPhase': 0,
      'projects.affordable.noLot': 1,
      'projects.affordable.notLoaded': 1,
      'projects.affordable.part': 0,
      'projects.affordable.partHomes': 0,
      'projects.affordable.unscheduled': 0
    });
    expect(out.file.projects.map((p) => p.id)).toEqual([
      'AFF:F-1',
      'AFF:F-2',
      'AFF:F-3',
      'AFF:F-6'
    ]);
    expect(() => parseProjectsFile(out.file, { asOf: ASOF })).not.toThrow();
  });

  it('takes the spent amount passed beside the records', () => {
    const r = rec(6, { loans: [{ kind: 'finalGap', day: 19000, dollars: 9000000 }] });
    const out = mergeAffordable(emptyFile(ASOF), [r], new Map([['AFF:F-6', 2000000]]), ctx);
    expect(out.file.projects[0].affordable?.cityCommitted).toBe(7000000);
  });

  it('adds affordable to the in-flight project a record names, and makes no new project', () => {
    const file = fileWith([project('PRJ:1', { parcelIds: ['F1/001'] }), project('PRJ:2')]);
    const out = mergeAffordable(file, [rec(1, { inFlightId: 'PRJ:2' })], new Map(), ctx);
    expect(out.file.projects.map((p) => p.id)).toEqual(['PRJ:1', 'PRJ:2']);
    const joined = out.file.projects[1];
    expect(joined).toMatchObject({ stage: 'entitled', pathway: 'discretionary', units: 80 });
    expect(joined.affordable).toEqual(affordableInFlight(rec(1), ASOF, null, PRE));
    expect(out.file.projects[0].affordable).toBeUndefined();
    expect(out.counts['projects.affordable.joined']).toBe(1);
    expect(out.counts['projects.affordable.new']).toBe(0);
  });

  it('fails on an inFlightId that names a master', () => {
    const file = fileWith([master()]);
    const r = rec(1, { inFlightId: 'CASE:2007.0001PRX', lots: ['Z9'] });
    expect(() => mergeAffordable(file, [r], new Map(), ctx)).toThrow(/AFF:F-1.*CASE:2007\.0001PRX/);
  });

  it('loads a record on a separate phase as an AFF: project with its loans and awards', () => {
    const r = rec(1, {
      lots: ['M3'],
      applications: [
        {
          programme: 'federal-tax-credits',
          round: 'federal-tax-credits-2022-r2',
          outcome: 'awarded',
          dollars: 1,
          day: 19050
        }
      ]
    });
    const m0 = phasedMaster();
    expect(m0.parcelIds).toContain('M3');
    expect(m0.phases?.flatMap((ph) => ph.parcelIds)).toEqual(['M2']);
    const out = mergeAffordable(fileWith([m0]), [r], new Map(), citing);
    const aff = out.file.projects.find((p) => p.id === 'AFF:F-1');
    expect(aff).toMatchObject({
      parcelIds: ['M3'],
      affordable: { cityPaid: 2000000, awarded: ['federal-tax-credits'], bondAward: 19050 }
    });
    const m = out.file.projects.find((p) => p.id === 'CASE:2007.0001PRX');
    expect(m?.affordable).toBeUndefined();
    expect(m?.phases?.flatMap((ph) => ph.parcelIds)).not.toContain('M3');
    expect(out.counts['projects.affordable.onPhase']).toBe(1);
    expect(out.counts['projects.affordable.new']).toBe(1);
    expect(out.counts['projects.affordable.joined']).toBe(0);
    expect(() => parseProjectsFile(out.file, { asOf: ASOF })).not.toThrow();
  });

  it('fails on a record on a master lot that no separate phase cites, naming both', () => {
    // A free DA parcel of an enriched master.
    expect(() =>
      mergeAffordable(fileWith([phasedMaster()]), [rec(1, { lots: ['M1'] })], new Map(), ctx)
    ).toThrow(/AFF:F-1.*CASE:2007\.0001PRX/);
    // A last-resort master with no phases builds on exactly its parcels.
    const last = project('CASE:2007.0001PRX', {
      parcelIds: ['M1', 'M3'],
      units: 300,
      multiPhase: true,
      phases: null
    });
    expect(() =>
      mergeAffordable(fileWith([last]), [rec(6, { lots: ['M3'] })], new Map(), citing)
    ).toThrow(/AFF:F-6.*CASE:2007\.0001PRX/);
  });

  it('commits nothing for a record joining a project at construction', () => {
    const file = fileWith([
      project('PRJ:2', {
        stage: 'construction',
        history: { filed: 19000, entitled: 19500, construction: 20000 }
      })
    ]);
    const r = rec(6, {
      inFlightId: 'PRJ:2',
      loans: [{ kind: 'finalGap', day: 19000, dollars: 9000000 }]
    });
    const out = mergeAffordable(file, [r], new Map(), ctx);
    expect(out.file.projects[0].affordable?.cityCommitted).toBe(0);
    expect(() => parseProjectsFile(out.file, { asOf: ASOF })).not.toThrow();
  });

  it('stages a new preConstruction project by its days, whatever start is on record', () => {
    const r = rec(6, {
      days: { ...rec(6).days, constructionStart: 20000, entitled: 19800 },
      loans: [{ kind: 'finalGap', day: 19000, dollars: 9000000 }]
    });
    const out = mergeAffordable(emptyFile(ASOF), [r], new Map(), ctx);
    expect(out.file.projects[0]).toMatchObject({
      stage: 'entitled',
      history: { entitled: 19800 },
      affordable: { cityCommitted: 9000000 }
    });
    expect(() => parseProjectsFile(out.file, { asOf: ASOF })).not.toThrow();
  });

  it('loads a record in construction with no start at construction on the dataset date', () => {
    const r = rec(6, { status: 'construction' });
    const out = mergeAffordable(emptyFile(ASOF), [r], new Map(), ctx);
    expect(out.file.projects[0]).toMatchObject({
      stage: 'construction',
      history: { construction: ASOF },
      affordable: { cityCommitted: 0 }
    });
    expect(() => parseProjectsFile(out.file, { asOf: ASOF })).not.toThrow();
  });

  it('fails on a loading record that shares a lot with a remaining phase, naming the record and the phase', () => {
    expect(() =>
      mergeAffordable(fileWith([master()]), [rec(1, { lots: ['M2'] })], new Map(), ctx)
    ).toThrow(/AFF:F-1.*CASE:2007\.0001PRX/);
    // A record named onto its permit project loads as it (ruling project-records-14): the check
    // reads the project's parcels, not the record's lot.
    const file = fileWith([master(), project('PRJ:2')]);
    const named = rec(1, { lots: ['M2'], inFlightId: 'PRJ:2' });
    expect(
      mergeAffordable(file, [named], new Map(), ctx).counts['projects.affordable.joined']
    ).toBe(1);
  });

  it('does not fail on a record that does not load sharing a remaining phase lot', () => {
    const out = mergeAffordable(fileWith([master()]), [rec(4, { lots: ['M2'] })], new Map(), ctx);
    expect(out.counts['projects.affordable.notLoaded']).toBe(1);
  });

  it('joins a project whose parcel the record lot resolves to', () => {
    // The City prints a retired block-lot; lineage resolves it to the parcel PRJ:7 holds.
    const lineage: AffordableMergeCtx = {
      ...ctx,
      resolve: (blklots) => blklots.map((b) => (b === 'OLD/1' ? 'NEW/1' : b)).sort()
    };
    const file = fileWith([project('PRJ:7', { parcelIds: ['NEW/1'] })]);
    const out = mergeAffordable(file, [rec(1, { lots: ['OLD/1'] })], new Map(), lineage);
    expect(out.file.projects.map((p) => p.id)).toEqual(['PRJ:7']);
    expect(out.file.projects[0].affordable?.origin).toBe('call');
    expect(out.counts['projects.affordable.joined']).toBe(1);
  });

  it('does not load a record whose lots resolve to no parcel, and warns with its homes', () => {
    const none: AffordableMergeCtx = { ...ctx, resolve: () => [] };
    const out = mergeAffordable(emptyFile(ASOF), [rec(1, { homes: 42 })], new Map(), none);
    expect(out.file.projects).toEqual([]);
    expect(out.warnings).toEqual([expect.stringMatching(/AFF:F-1.*42 homes/)]);
    expect(out.counts['projects.affordable.noLot']).toBe(1);
  });

  it('fails on two records joining one project, naming both', () => {
    const file = fileWith([project('PRJ:2')]);
    const recs = [rec(1, { inFlightId: 'PRJ:2' }), rec(6, { inFlightId: 'PRJ:2' })];
    expect(() => mergeAffordable(file, recs, new Map(), ctx)).toThrow(
      /AFF:F-1.*AFF:F-6|AFF:F-6.*AFF:F-1/
    );
  });

  it('loads no rehabilitation record', () => {
    const out = mergeAffordable(
      emptyFile(ASOF),
      [rec(1, { newConstruction: false })],
      new Map(),
      ctx
    );
    expect(out.file.projects).toEqual([]);
    expect(out.counts['projects.affordable.notLoaded']).toBe(1);
  });

  it('fails on a money figure that is not whole, naming the record', () => {
    const r = rec(1, { loans: [{ kind: 'predevelopment', day: 19500, dollars: 2000000.5 }] });
    expect(() => mergeAffordable(emptyFile(ASOF), [r], new Map(), ctx)).toThrow(/AFF:F-1/);
  });
});

const FACT = { url: 'https://example.invalid/plan.pdf', retrieved: '2026-10-01', locator: 'p. 4' };

function phase(over: Partial<MultiphasePhase> = {}): MultiphasePhase {
  return {
    name: 'Phase',
    units: 100,
    blklots: [],
    plannedPermitFiled: null,
    status: 'remaining',
    facts: { units: FACT, blklots: FACT },
    ...over
  };
}

function entry(phases: MultiphasePhase[]): MultiphaseEntry {
  return {
    caseNo: '2007.0001PRX',
    label: 'Test DA',
    schedule: {
      label: 'Test schedule',
      url: 'https://example.invalid/s.pdf',
      retrieved: '2026-10-01'
    },
    searched: [],
    phases
  };
}

function row(): PipelineRow {
  return {
    idx: 0,
    blklot: '3512014',
    nameaddr: null,
    status: 'PL Approved',
    statusDay: null,
    approvedDay: null,
    caseNo: '2007.0001PRX',
    bpaNo: null,
    newUnits: 300,
    existingUnits: null,
    proposedUnits: null,
    completedNewUnits: null,
    netUnits: null,
    description: null,
    da: null,
    prx: true
  };
}

function phaseCtx(e: MultiphaseEntry): PhaseContext {
  return {
    master: row(),
    entry: e,
    masterEntitled: null,
    daParcels: [],
    excluded: new Set(),
    trackingParcels: ['3512014'],
    projectU: null,
    citywideU: null,
    resolve: (blklots) => [...new Set(blklots)].sort(),
    areaM2: () => 100
  };
}

const AFFORDABLE = { affordable: true as const };

describe('a record on an unscheduled master', () => {
  /** A master with no schedule: its fallback phase draws on U1, its DA land. */
  const unscheduledMaster = () =>
    project('CASE:2010.0002PRX', {
      parcelIds: ['U1'],
      units: 100,
      multiPhase: true,
      phases: [
        {
          units: 100,
          parcelIds: ['U1'],
          plannedPermitFiled: null,
          source: null,
          stories: null,
          storiesTier: null,
          maxStories: null
        }
      ]
    });
  const onUnscheduled: AffordableMergeCtx = {
    ...ctx,
    unscheduled: new Map([['U1', 'CASE:2010.0002PRX']])
  };

  it('with no permit project loads as a project of its own, counted (ruling project-records-19)', () => {
    // Its lot U2 is the master's DA land; derive nets it before phasing, so no phase draws on it.
    const r = rec(1, { lots: ['U2'], inFlightId: null });
    const out = mergeAffordable(fileWith([unscheduledMaster()]), [r], new Map(), {
      ...onUnscheduled,
      unscheduled: new Map([['U2', 'CASE:2010.0002PRX']])
    });
    expect(out.file.projects.map((p) => p.id)).toEqual(['AFF:F-1', 'CASE:2010.0002PRX']);
    expect(out.counts['projects.affordable.unscheduled']).toBe(1);
    expect(out.counts['projects.affordable.new']).toBe(1);
    expect(out.warnings).toContain(
      `AFF:F-1 stands on lot U2 of CASE:2010.0002PRX, a master with no schedule, and no permit project is its building: loaded as its own project (${r.homes} homes)`
    );
  });

  it('with a link to its permit project on other land loads as that project, its lot on a fallback phase', () => {
    // Balboa's shape: the record's City lot U1 is the fallback phase's parcel; the permit project
    // that is its building stands on U2.
    const r = rec(1, { lots: ['U1'], inFlightId: 'PRJ:1' });
    const out = mergeAffordable(
      fileWith([unscheduledMaster(), project('PRJ:1', { parcelIds: ['U2'] })]),
      [r],
      new Map(),
      onUnscheduled
    );
    expect(out.file.projects.find((p) => p.id === 'PRJ:1')?.affordable).toBeDefined();
    expect(out.counts['projects.affordable.joined']).toBe(1);
    expect(out.counts['projects.affordable.unscheduled']).toBe(0);
    expect(out.file.projects.find((p) => p.id === 'CASE:2010.0002PRX')?.units).toBe(100);
  });

  it('fails on a linked record whose permit project stands on a remaining phase, naming both', () => {
    const r = rec(1, { lots: ['U9'], inFlightId: 'PRJ:1' });
    expect(() =>
      mergeAffordable(
        fileWith([unscheduledMaster(), project('PRJ:1', { parcelIds: ['U1'] })]),
        [r],
        new Map(),
        onUnscheduled
      )
    ).toThrow(/AFF:F-1 joins PRJ:1, whose lot U1 is a remaining phase's of CASE:2010\.0002PRX/);
  });

  it('is a new project to net from the master, on unscheduled land too', () => {
    // U1 is the unscheduled master's land: before ruling project-records-19 such a record was left
    // out here; now it is a netting candidate (the netting itself is tested in fixture-d1).
    const r = rec(1, { lots: ['U1'], inFlightId: null });
    const resolve = (b: string[]) => [...new Set(b)].sort();
    expect(newAffordableProjects([], [r], resolve)).toEqual([
      { id: 'AFF:F-1', units: r.homes, parcelIds: ['U1'] }
    ]);
  });

  it('holds the lots that are not unscheduled to the separate-phase rule', () => {
    // M1 is a free DA lot of the scheduled Shipyard; U2 is unscheduled land.
    const r = rec(1, { lots: ['M1', 'U2'], inFlightId: null });
    expect(() =>
      mergeAffordable(fileWith([phasedMaster()]), [r], new Map(), {
        ...ctx,
        unscheduled: new Map([['U2', 'CASE:2010.0002PRX']])
      })
    ).toThrow(/AFF:F-1 stands on lot M1 of CASE:2007\.0001PRX, and no phase marked separate/);
  });

  it('fails where a record on a master land is not among the projects netting that master', () => {
    const made = [{ id: 'AFF:F-1', units: 60, parcelIds: ['U1'] }];
    const unscheduled = new Map([['U1', 'CASE:2010.0002PRX']]);
    const message =
      /AFF:F-1 stands on lot U1 of CASE:2010\.0002PRX, a master with no schedule, and is not among the projects netting it: its homes would be in the forecast twice/;
    expect(() =>
      checkUnscheduledNetted(made, unscheduled, [{ id: 'CASE:2010.0002PRX', by: [] }])
    ).toThrow(message);
    // Netting another master is no netting of this one.
    expect(() =>
      checkUnscheduledNetted(made, unscheduled, [
        { id: 'CASE:2010.0002PRX', by: [] },
        { id: 'CASE:2007.0001PRX', by: ['AFF:F-1'] }
      ])
    ).toThrow(message);
    expect(() =>
      checkUnscheduledNetted(made, unscheduled, [{ id: 'CASE:2010.0002PRX', by: ['AFF:F-1'] }])
    ).not.toThrow();
  });

  it("gives the homes a record has beyond what it took off its master: 74 on a master's 33 gives 41", () => {
    expect(
      homesBeyondMaster(
        [{ id: 'CASE:2013.0196PRX', before: 33, by: ['BP:1', 'AFF:2016-091'] }],
        new Map([
          ['BP:1', 0],
          ['AFF:2016-091', 74]
        ]),
        new Set(['AFF:2016-091'])
      )
    ).toEqual([{ master: 'CASE:2013.0196PRX', record: 'AFF:2016-091', homes: 74, beyond: 41 }]);
    // A second record on a master already at 0 took nothing: all its homes are beyond.
    expect(
      homesBeyondMaster(
        [{ id: 'CASE:M', before: 33, by: ['AFF:A', 'AFF:B'] }],
        new Map([
          ['AFF:A', 50],
          ['AFF:B', 20]
        ]),
        new Set(['AFF:A', 'AFF:B'])
      )
    ).toEqual([
      { master: 'CASE:M', record: 'AFF:A', homes: 50, beyond: 17 },
      { master: 'CASE:M', record: 'AFF:B', homes: 20, beyond: 20 }
    ]);
  });
});

describe('a record a link names to none', () => {
  const permits = [
    project('BP:969-1', { parcelIds: ['L1'], units: 15 }),
    project('BP:969-2', { parcelIds: ['L1'], units: 11 })
  ];
  const none: AffordableMergeCtx = { ...ctx, linkedToNone: new Set(['AFF:F-1']) };
  it('loads as its own AFF: project on a lot two permits hold, joining neither', () => {
    const r = rec(1, { lots: ['L1'], inFlightId: null });
    const out = mergeAffordable(fileWith(permits), [r], new Map(), none);
    expect(out.counts['projects.affordable.joined']).toBe(0);
    expect(out.counts['projects.affordable.new']).toBe(1);
    const p = out.file.projects.find((x) => x.id === 'AFF:F-1');
    expect(p?.parcelIds).toEqual(['L1']);
    expect(out.file.projects.filter((x) => x.affordable !== undefined).map((x) => x.id)).toEqual([
      'AFF:F-1'
    ]);
  });
  it('is a new project to net, though permits hold its lot', () => {
    const r = rec(1, { lots: ['L1'], inFlightId: null });
    const resolve = (b: string[]) => [...new Set(b)].sort();
    const projects = permits.map((p) => ({ id: p.id, multiPhase: false, parcelIds: p.parcelIds }));
    expect(newAffordableProjects(projects, [r], resolve)).toEqual([]);
    expect(
      newAffordableProjects(projects, [r], resolve, { linkedToNone: none.linkedToNone })
    ).toEqual([{ id: 'AFF:F-1', units: r.homes, parcelIds: ['L1'] }]);
  });
  it('loads as its own project on an unscheduled master land, its building none of the projects there', () => {
    const r = rec(1, { lots: ['L1'], inFlightId: null });
    const out = mergeAffordable(fileWith(permits), [r], new Map(), {
      ...none,
      unscheduled: new Map([['L1', 'CASE:2010.0002PRX']])
    });
    expect(out.counts['projects.affordable.unscheduled']).toBe(1);
    expect(out.file.projects.map((p) => p.id)).toEqual(['AFF:F-1', 'BP:969-1', 'BP:969-2']);
  });
  it('loads as its own project where its retired lot resolves to a lot permits hold (Block 48)', () => {
    const r = rec(1, { lots: ['OLD1'], inFlightId: null });
    const out = mergeAffordable(fileWith(permits), [r], new Map(), {
      ...none,
      resolve: (b) => [...new Set(b.map((x) => (x === 'OLD1' ? 'L1' : x)))].sort()
    });
    expect(out.file.projects.find((p) => p.id === 'AFF:F-1')?.parcelIds).toEqual(['L1']);
  });
  it('fails where no project holds its resolved lots, naming it', () => {
    const r = rec(1, { lots: ['L9'], inFlightId: null });
    expect(() => mergeAffordable(fileWith(permits), [r], new Map(), none)).toThrow(
      /AFF:F-1: a link names it none of the projects on its lot, and no project holds its lot L9/
    );
  });
  it('still fails on a lot of a remaining phase', () => {
    // A permit stands on M2, so the link to none is not refused; the phase's lot still fails it.
    const r = rec(1, { lots: ['M2'], inFlightId: null });
    expect(() =>
      mergeAffordable(
        fileWith([master(), project('BP:M2', { parcelIds: ['M2'] })]),
        [r],
        new Map(),
        none
      )
    ).toThrow(/AFF:F-1 shares lot M2 with a remaining phase/);
  });
});

describe('a record that is one building of a larger filing (part:)', () => {
  // Potrero Yard: the City's 99 homes on lot 3971001, in a planning filing of 513.
  const filing = () => project('PRJ:2019-021884PRJ', { parcelIds: ['3971001'], units: 513 });
  const part: AffordableMergeCtx = {
    ...ctx,
    partOf: new Map([['AFF:F-1', 'PRJ:2019-021884PRJ']])
  };
  const yard = () => rec(1, { lots: ['3971001'], inFlightId: null, homes: 99 });
  it('loads as its own project; the filing keeps the homes left and gains no affordable', () => {
    const out = mergeAffordable(fileWith([filing()]), [yard()], new Map(), part);
    const p = out.file.projects.find((x) => x.id === 'AFF:F-1');
    expect(p).toMatchObject({ units: 99, parcelIds: ['3971001'] });
    const f = out.file.projects.find((x) => x.id === 'PRJ:2019-021884PRJ')!;
    expect(f.units).toBe(414);
    expect(f.affordable).toBeUndefined();
    expect(out.counts['projects.affordable.part']).toBe(1);
    expect(out.counts['projects.affordable.joined']).toBe(0);
  });
  it('without the link joins the whole filing by its lot', () => {
    const out = mergeAffordable(fileWith([filing()]), [yard()], new Map(), ctx);
    const f = out.file.projects.find((x) => x.id === 'PRJ:2019-021884PRJ')!;
    expect(f.units).toBe(513);
    expect(f.affordable).toBeDefined();
  });
  it("fails where the filing does not hold the record's lot, or has no more homes than it", () => {
    expect(() =>
      mergeAffordable(
        fileWith([filing()]),
        [rec(1, { lots: ['9999001'], inFlightId: null, homes: 99 })],
        new Map(),
        part
      )
    ).toThrow(/AFF:F-1 is part of PRJ:2019-021884PRJ, which does not hold its lot/);
    expect(() =>
      mergeAffordable(
        fileWith([filing()]),
        [rec(1, { lots: ['3971001'], inFlightId: null, homes: 513 })],
        new Map(),
        part
      )
    ).toThrow(/AFF:F-1 is part of PRJ:2019-021884PRJ, whose 513 homes are not more than its 513/);
  });
  it('is no new project to net from a master: its homes come out of the filing', () => {
    const resolve = (b: string[]) => [...new Set(b)].sort();
    const projects = [{ id: 'PRJ:2019-021884PRJ', multiPhase: false, parcelIds: ['3971001'] }];
    expect(newAffordableProjects(projects, [yard()], resolve, { partOf: part.partOf })).toEqual([]);
  });
});

describe('a lot that only joins after lineage (final review I2, M1)', () => {
  // The City's lot OLD1 is retired; parcel lineage resolves it to L1.
  const lineage: AffordableMergeCtx = {
    ...ctx,
    resolve: (b) => [...new Set(b.map((x) => (x === 'OLD1' ? 'L1' : x)))].sort()
  };
  it('stops where several projects hold the resolved lot, naming them and asking for a link', () => {
    const r = rec(1, { lots: ['OLD1'], inFlightId: null });
    const holders = [
      project('BP:A', { parcelIds: ['L1'], units: 15 }),
      project('BP:B', { parcelIds: ['L1'], units: 11 })
    ];
    expect(() => mergeAffordable(fileWith(holders), [r], new Map(), lineage)).toThrow(
      /AFF:F-1: its resolved lots are held by BP:A and BP:B; add a project: link to decide/
    );
  });
  it("lists a join by resolved lots with the record's homes beside the project's", () => {
    const r = rec(1, { lots: ['OLD1'], inFlightId: null });
    const out = mergeAffordable(
      fileWith([project('PRJ:1', { parcelIds: ['L1'], units: 70 })]),
      [r],
      new Map(),
      lineage
    );
    expect(out.counts['projects.affordable.joined']).toBe(1);
    expect(out.warnings).toContain(
      `joined homes: AFF:F-1 ${r.homes}, PRJ:1 70 (joined by its resolved lots)`
    );
  });
});

describe('a phase affordable', () => {
  it('accepts a phase marked affordable with its fact, and refuses one without', () => {
    const ok = entry([
      phase({ ...AFFORDABLE, facts: { units: FACT, blklots: FACT, affordable: FACT } })
    ]);
    expect(MultiphaseFileSchema.safeParse({ schema: 1, projects: [ok] }).success).toBe(true);
    const bare = entry([phase(AFFORDABLE)]);
    expect(MultiphaseFileSchema.safeParse({ schema: 1, projects: [bare] }).success).toBe(false);
  });

  it('carries a phase affordable from the site plan into the phases', () => {
    const facts = { units: FACT, blklots: FACT, affordable: FACT };
    const r = buildPhases(
      phaseCtx(
        entry([
          phase({ name: 'A', units: 100, blklots: ['A1'], ...AFFORDABLE, facts }),
          phase({ name: 'B', units: 200, blklots: ['B1'] })
        ])
      )
    );
    expect(r.mode).toBe('enriched');
    expect(r.phases?.map((p) => p.affordable)).toEqual([true, undefined]);
  });

  it('makes a merged phase affordable only when every merged part is', () => {
    const facts = { units: FACT, blklots: FACT, affordable: FACT };
    // A parcel-less phase merges into the one before it.
    const both = buildPhases(
      phaseCtx(
        entry([
          phase({ name: 'A', blklots: ['A1'], ...AFFORDABLE, facts }),
          phase({ name: 'B', blklots: [], ...AFFORDABLE, facts })
        ])
      )
    );
    expect(both.phases).toHaveLength(1);
    expect(both.phases?.[0].affordable).toBe(true);
    const mixed = buildPhases(
      phaseCtx(
        entry([
          phase({ name: 'A', blklots: ['A1'], ...AFFORDABLE, facts }),
          phase({ name: 'B', blklots: [] })
        ])
      )
    );
    expect(mixed.phases).toHaveLength(1);
    expect(mixed.phases?.[0].affordable).toBeUndefined();
  });

  it('keeps a mixed row with affordable blocks on its lot not affordable', () => {
    const facts = { units: FACT, blklots: FACT, affordableBlockHomes: FACT };
    const r = buildPhases(
      phaseCtx(entry([phase({ name: 'Mixed', blklots: ['A1'], affordableBlockHomes: 40, facts })]))
    );
    expect(r.phases?.map((p) => p.affordable)).toEqual([undefined]);
  });

  it('keeps affordable through orderPhase', () => {
    const m = master();
    m.phases = [{ ...m.phases![0], affordable: true }];
    expect(orderProject(m).phases?.[0].affordable).toBe(true);
    expect(orderProject(master()).phases?.[0]).not.toHaveProperty('affordable');
  });

  it('keeps affordable through serializeProjects', () => {
    const m = master();
    m.phases = [{ ...m.phases![0], affordable: true }];
    const aff = project('AFF:F-1', { affordable: affordableInFlight(rec(1), ASOF, null, PRE) });
    const back = JSON.parse(serializeProjects(fileWith([aff, m]))) as ProjectsFile;
    expect(back.projects[0].affordable).toEqual(affordableInFlight(rec(1), ASOF, null, PRE));
    expect(back.projects[1].phases?.[0].affordable).toBe(true);
    expect(
      JSON.parse(serializeProjects(fileWith([project('PRJ:1')]))).projects[0]
    ).not.toHaveProperty('affordable');
  });
});
