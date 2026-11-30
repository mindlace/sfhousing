// Ruling project-records-19: a record on an unscheduled master's land that lowers no master's
// homes fails the build, naming both. A master's own parcels resolve as its DA parcels do, so the
// mini fixture cannot put a record outside the netting; here the netting is made to leave it out.
import { describe, expect, it, vi } from 'vitest';
import type { AffordableRecord } from '../../lib/affordable-records/types';
import { buildAffordableRecords } from '../../lib/affordable-records/build';
import { separateRecordsOf, spentByRecord } from '../../lib/affordable-records/read';
import { deriveProjects } from '../../project-records/derive';
import { miniAffordableRaw } from '../fixtures/mini/affordable-raw';
import { MINI_ASOF, miniProjectInput } from '../fixtures/mini/projects-raw';

const RECORD = 'AFF:FIXTURE-ON-VILLAGE';

vi.mock('../../project-records/multiphase', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../project-records/multiphase')>();
  return {
    ...orig,
    // The netting as it would be for a record on a master's own parcel outside its DA land.
    netMasters: (...args: Parameters<typeof orig.netMasters>) =>
      orig.netMasters(...args).map((n) => ({ ...n, by: n.by.filter((id) => id !== RECORD) }))
  };
});

describe('a record on unscheduled land that lowers no master', () => {
  it('fails the build, naming the record and the master', () => {
    const derived = deriveProjects(miniProjectInput());
    const raw = miniAffordableRaw(derived.file.projects);
    const { records } = buildAffordableRecords(raw, {
      asOf: MINI_ASOF,
      listDay: MINI_ASOF,
      fixture: true
    });
    const base = records.find((r) => r.id === 'AFF:FIXTURE-AFF-WAIT')!;
    const onVillage: AffordableRecord = {
      ...base,
      id: RECORD,
      lots: ['3512009'],
      inFlightId: null
    };
    expect(() =>
      deriveProjects(miniProjectInput(), {
        affordable: {
          records: [...records, onVillage],
          spent: spentByRecord(records, raw.mohcdReports),
          separateRecords: separateRecordsOf(miniProjectInput().multiphase),
          linkedToNone: new Set(),
          partOf: new Map()
        }
      })
    ).toThrow(
      /AFF:FIXTURE-ON-VILLAGE stands on lot 3512009 of CASE:2010\.0002PRX, a master with no schedule, and is not among the projects netting it/
    );
  });

  it('does not fail on a record on a master already at 0, and reports the homes beyond its count', () => {
    const derived = deriveProjects(miniProjectInput());
    const raw = miniAffordableRaw(derived.file.projects);
    const { records } = buildAffordableRecords(raw, {
      asOf: MINI_ASOF,
      listDay: MINI_ASOF,
      fixture: true
    });
    const base = records.find((r) => r.id === 'AFF:FIXTURE-AFF-WAIT')!;
    // The Village master has 100 homes: the first record takes them all, the second finds 0.
    const first: AffordableRecord = {
      ...base,
      id: 'AFF:FIXTURE-V1',
      lots: ['3512009'],
      inFlightId: null,
      homes: 130
    };
    const second: AffordableRecord = {
      ...base,
      id: 'AFF:FIXTURE-V2',
      lots: ['3512009'],
      inFlightId: null,
      homes: 20
    };
    const out = deriveProjects(miniProjectInput(), {
      affordable: {
        records: [...records, first, second],
        spent: spentByRecord(records, raw.mohcdReports),
        separateRecords: separateRecordsOf(miniProjectInput().multiphase),
        linkedToNone: new Set(),
        partOf: new Map()
      }
    });
    expect(out.file.projects.find((p) => p.id === 'AFF:FIXTURE-V1')?.units).toBe(130);
    expect(out.file.projects.some((p) => p.id === 'CASE:2010.0002PRX')).toBe(false);
    expect(out.counts['multiphase.notHeld.2010.0002PRX.AFF:FIXTURE-V1']).toBe(30);
    expect(out.warnings).toContain(
      "2010.0002PRX: AFF:FIXTURE-V1 has 30 homes Planning's count did not hold (130 homes, 100 taken off the master)"
    );
    // The second record, on a master already at 0, loads and does not fail: all its homes are beyond.
    expect(out.file.projects.find((p) => p.id === 'AFF:FIXTURE-V2')?.units).toBe(20);
    expect(out.counts['multiphase.notHeld.2010.0002PRX.AFF:FIXTURE-V2']).toBe(20);
  });
});
