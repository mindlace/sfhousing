// Ruling closing-18: a phase's demolishes, the existing homes the site's plan has it demolish.
import { describe, expect, it } from 'vitest';
import type { InFlightProject } from '../../../src/lib/timelapse/projects';
import type { MultiphaseEntry, MultiphasePhase } from '../../enrichment/schema';
import { orderProject } from '../../project-records/assemble';
import { deriveProjects } from '../../project-records/derive';
import { checkV24 } from '../../project-records/invariants';
import { buildPhases, type PhaseContext } from '../../project-records/multiphase';
import type { PipelineRow } from '../../project-records/types';
import { miniProjectInput } from '../fixtures/mini/projects-raw';

const FACT = { url: 'https://example.invalid/plan.pdf', retrieved: '2026-10-01', locator: 'C-3' };

/** A synthetic phase row. */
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
    caseNo: '2010.0515PRX',
    label: 'Test HOPE SF',
    schedule: {
      label: 'Exhibit C',
      url: 'https://example.invalid/da.pdf',
      retrieved: '2026-10-01'
    },
    searched: [],
    phases
  };
}

function ctx(e: MultiphaseEntry, units?: number): PhaseContext {
  return {
    master: { idx: 0, caseNo: '2010.0515PRX', newUnits: 300 } as PipelineRow,
    entry: e,
    masterEntitled: null,
    ...(units === undefined ? {} : { units }),
    daParcels: [],
    excluded: new Set(),
    trackingParcels: [],
    projectU: null,
    citywideU: null,
    resolve: (blklots) => [...new Set(blklots)].sort(),
    areaM2: () => 100
  };
}

describe("a phase's demolishes", () => {
  it('carries the count to the project phase unscaled; a phase with none has none', () => {
    const r = buildPhases(
      ctx(
        entry([
          phase({ name: 'Phase 3', units: 200, blklots: ['A1'], demolishes: 133 }),
          phase({ name: 'Phase 5', units: 100, blklots: ['B1'] })
        ]),
        150
      )
    );
    expect(r.mode).toBe('enriched');
    expect(r.phases?.map((p) => p.units)).toEqual([100, 50]);
    expect(r.phases?.[0].demolishes).toBe(133);
    expect(r.phases?.[1]).not.toHaveProperty('demolishes');
  });

  it('adds merged phases’ counts, and keeps a count merged with a phase that has none', () => {
    // A parcel-less phase merges into the one before it.
    const both = buildPhases(
      ctx(
        entry([
          phase({ name: '2A', blklots: ['A1'], demolishes: 148 }),
          phase({ name: '2B', blklots: [], demolishes: 92 })
        ])
      )
    );
    expect(both.phases).toHaveLength(1);
    expect(both.phases?.[0].demolishes).toBe(240);
    const one = buildPhases(
      ctx(
        entry([
          phase({ name: '2A', blklots: ['A1'], demolishes: 148 }),
          phase({ name: '3C', blklots: [] })
        ])
      )
    );
    expect(one.phases?.[0].demolishes).toBe(148);
  });

  it('sums the counts into the one phase drawn on the tracking parcel when no phase has a lot', () => {
    const r = buildPhases({
      ...ctx(
        entry([
          phase({ name: '2A', blklots: [], demolishes: 148 }),
          phase({ name: '2B', blklots: [] }),
          phase({ name: '2C', blklots: [], demolishes: 101 })
        ])
      ),
      trackingParcels: ['T1']
    });
    expect(r.phases).toHaveLength(1);
    expect(r.phases?.[0].demolishes).toBe(249);
  });

  it('adds the count of a phase scaled to 0 homes into the phase it merges into', () => {
    // Scaled to R = 10, the 1-home phase gets 0 homes and merges into the one before it.
    const r = buildPhases(
      ctx(
        entry([
          phase({ name: 'Phase 3', units: 1000, blklots: ['A1'], demolishes: 133 }),
          phase({ name: 'Phase 4', units: 1, blklots: ['B1'], demolishes: 45 })
        ]),
        10
      )
    );
    expect(r.phases).toHaveLength(1);
    expect(r.phases?.[0]).toMatchObject({ units: 10, demolishes: 178 });
  });

  it('fails V24, and so the build, on a bad count through the projects derivation', () => {
    const input = miniProjectInput();
    const b = input.multiphase.projects[0].phases.find((ph) => ph.name === 'Phase B')!;
    b.demolishes = -1;
    const v24 = checkV24(deriveProjects(input).checks);
    expect(v24.ok).toBe(false);
    expect(v24.detail).toContain(
      "2007.0001PRX: phase 'Phase B' demolishes -1, which is not a whole number of at least 0"
    );
  });

  it('fails the build on a count that is negative or not whole', () => {
    for (const bad of [-1, 2.5]) {
      const r = buildPhases(
        ctx(entry([phase({ name: 'Phase 3', blklots: ['A1'], demolishes: bad })]))
      );
      expect(r.problems).toContain(
        `2010.0515PRX: phase 'Phase 3' demolishes ${bad}, which is not a whole number of at least 0`
      );
    }
  });

  it('keeps the count through orderProject', () => {
    const p = {
      id: 'CASE:2010.0515PRX',
      label: null,
      parcelIds: ['A1'],
      pathway: 'discretionary',
      stage: 'entitled',
      history: {},
      units: 100,
      existingUnits: 0,
      stories: null,
      storiesTier: null,
      multiPhase: true,
      phases: [
        { units: 100, parcelIds: ['A1'], plannedPermitFiled: null, source: null, demolishes: 45 }
      ],
      sources: [],
      quality: []
    } as InFlightProject;
    expect(orderProject(p).phases?.[0].demolishes).toBe(45);
  });

  it("reports a site's remaining phases' demolitions beside the existing homes on its lots", () => {
    const input = miniProjectInput();
    const b = input.multiphase.projects[0].phases.find((ph) => ph.name === 'Phase B')!;
    b.demolishes = 30;
    const out = deriveProjects(input);
    const shipyard = out.file.projects.find((p) => p.id === 'CASE:2007.0001PRX')!;
    expect(shipyard.phases?.[0].demolishes).toBe(30);
    expect(out.counts['multiphase.demolishes.2007.0001PRX']).toBe(30);
    expect(out.warnings).toContain(
      `2007.0001PRX: its remaining phases demolish 30 homes; its lots hold ${shipyard.existingUnits} existing homes`
    );
  });
});
