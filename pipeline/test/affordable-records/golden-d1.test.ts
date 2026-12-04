// D1's four fixture cases as the mini golden's projects file carries them, and no master with an
// affordable record.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseProjectsFile, type InFlightProject } from '../../../src/lib/timelapse/projects';

const GOLDEN = fileURLToPath(
  new URL('../fixtures/mini/golden/scenarios/fzp/projects.json', import.meta.url)
);
const projects = parseProjectsFile(JSON.parse(readFileSync(GOLDEN, 'utf8'))).projects;
const byId = (id: string): InFlightProject => {
  const p = projects.find((x) => x.id === id);
  if (!p) throw new Error(`no project ${id}`);
  return p;
};

describe('D1 in the mini golden', () => {
  it('holds a City-backed project waiting for money', () => {
    expect(byId('PRJ:2026-000012PRJ').affordable).toMatchObject({
      origin: 'call',
      cityBacked: true,
      cityPaid: 1_500_000,
      cityCommitted: 20_000_000,
      lost: 1,
      awarded: [],
      bondAward: null
    });
  });

  it('holds an awarded project', () => {
    expect(byId('PRJ:2026-000002PRJ').affordable).toMatchObject({
      awarded: ['federal-tax-credits', 'state-tax-credits'],
      bondAward: 20193
    });
  });

  it("holds a sponsor's own project", () => {
    expect(byId('AFF:FIXTURE-AFF-OWN').affordable).toMatchObject({
      origin: 'own',
      cityBacked: false,
      cityCommitted: 0,
      cityPaid: 0
    });
  });

  it('holds the affordable phase as its own project, not in the master', () => {
    expect(byId('AFF:FIXTURE-AFF-PHASE').affordable).toMatchObject({
      origin: 'site',
      site: 'Fixture Shipyard',
      cityPaid: 750_000
    });
    const master = byId('CASE:2007.0001PRX');
    expect(master.phases).toHaveLength(1);
    expect(master.phases?.[0]).toMatchObject({ affordable: true });
  });

  it('puts no affordable record on a master', () => {
    const masters = projects.filter((p) => p.multiPhase);
    expect(masters.length).toBeGreaterThan(0);
    for (const m of masters) expect(m.affordable ?? null).toBeNull();
  });

  it("prints the records on a master's phase as the projects step counts them (final review I3)", () => {
    const md = readFileSync(
      fileURLToPath(
        new URL('../fixtures/mini/golden/derived/calibration-report.md', import.meta.url)
      ),
      'utf8'
    );
    const report = JSON.parse(
      readFileSync(
        fileURLToPath(new URL('../fixtures/mini/golden/report.json', import.meta.url)),
        'utf8'
      )
    ) as { counts: Record<string, number> };
    const printed = /^Records on a master's phase: (\d+)$/m.exec(md);
    expect(printed).not.toBeNull();
    expect(Number(printed![1])).toBe(report.counts['projects.affordable.onPhase']);
    expect(report.counts['projects.affordable.onPhase']).toBeGreaterThan(0);
  });
});
