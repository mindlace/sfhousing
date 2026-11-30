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
      /AFF:FIXTURE-ON-VILLAGE stands on lot 3512009 of CASE:2010\.0002PRX, a master with no schedule, and lowers no master's homes/
    );
  });
});
