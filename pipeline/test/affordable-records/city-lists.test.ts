import { describe, expect, it } from 'vitest';
import { DATASF } from '../../sources/datasf';
import { AS_OF_SOURCE_IDS } from '../../project-records/parse';
import { MOHCD_PROGRAM } from '../../lib/fzp-cal/funding';
import { BuildError } from '../../lib/build-error';
import {
  PIPELINE_SOURCE,
  PORTFOLIO_SOURCE,
  PRESERVATION,
  cityListCounts,
  dayOf,
  lotsOf,
  readCityPipeline,
  readCityPortfolio
} from '../../lib/affordable-records/city-lists';

const row = (o: Record<string, unknown> = {}) => ({
  project_id: 'P1',
  project_name: 'One',
  project_status: 'Pre-Construction',
  general_housing_program: MOHCD_PROGRAM,
  project_type: 'New Construction',
  total_project_units: '40',
  block: '3580',
  lot: '18',
  ...o
});

describe('city lists', () => {
  it('forms block-lots as the parcels do', () => {
    expect(lotsOf('3580', '18')).toEqual(['3580018']);
    expect(lotsOf('161', '15')).toEqual(['0161015']);
    expect(lotsOf('8719B', '2')).toEqual(['8719B002']);
    expect(lotsOf('300', '003C')).toEqual(['0300003C']);
    expect(lotsOf('3580', '004, 017')).toEqual(['3580004', '3580017']);
    expect(lotsOf('', '18')).toEqual([]);
  });

  it('reads both date forms to one day and a blank to null', () => {
    expect(dayOf('2025-12-06T00:00:00.000')).toBe(dayOf('12/06/2025'));
    expect(dayOf('2025-12-06T00:00:00.000')).toBe(Date.UTC(2025, 11, 6) / 86_400_000);
    expect(dayOf('')).toBeNull();
    expect(dayOf(undefined)).toBeNull();
  });

  it('maps the four project statuses and marks rehabilitation and preservation', () => {
    const rows = readCityPipeline([
      row({ project_status: 'Pre-Construction' }),
      row({ project_id: 'P2', project_status: 'Construction' }),
      row({
        project_id: 'P3',
        project_status: 'Building Rehabilitation (Construction)',
        project_type: 'Rehabilitation'
      }),
      row({
        project_id: 'P4',
        project_status: 'Building Rehabilitation (Pre-Construction)',
        general_housing_program: PRESERVATION
      })
    ]);
    expect(rows.map((r) => r.status)).toEqual([
      'preConstruction',
      'construction',
      'construction',
      'preConstruction'
    ]);
    expect(rows.map((r) => r.rehabilitation)).toEqual([false, false, true, true]);
    expect(rows[0].homes).toBe(40);
    expect(rows[0].blklots).toEqual(['3580018']);
    expect(() => readCityPipeline([row({ project_status: 'Dormant' })])).toThrow(BuildError);
  });

  it('takes the first construction document before the building permit as the permit day', () => {
    const [a, b, c] = readCityPipeline([
      row({
        issuance_of_first_construction_document: '2024-03-01T00:00:00.000',
        issuance_of_building_permit: '2024-01-01T00:00:00.000'
      }),
      row({ issuance_of_building_permit: '01/01/2024' }),
      row()
    ]);
    expect(a.days.permitIssued).toBe(dayOf('2024-03-01T00:00:00.000'));
    expect(b.days.permitIssued).toBe(dayOf('2024-01-01T00:00:00.000'));
    expect(c.days.permitIssued).toBeNull();
  });

  it('counts the City list as the design does', () => {
    const rows = readCityPipeline([
      row(),
      row({
        project_id: 'P2',
        block: '',
        lot: '',
        multiphase_or_multisite_project_name: 'Transbay'
      }),
      row({
        project_id: 'P3',
        multiphase_or_multisite_project_name: 'Transbay',
        total_project_units: '10'
      }),
      row({ project_id: 'P4', multiphase_or_multisite_project_name: 'Parkmerced' }),
      row({ project_id: 'P5', general_housing_program: 'Inclusionary Housing' })
    ]);
    expect(cityListCounts(rows)).toEqual({
      rows: 5,
      projects: 4,
      homes: 40 + 40 + 10 + 40,
      withLot: 3,
      multiPhaseRows: 3,
      multiPhaseSites: 2
    });
  });

  it('reads the portfolio', () => {
    const [r] = readCityPortfolio([
      {
        mohcd_development_id: 'D1',
        development_name: 'Old',
        marketing_address: '1 Main St',
        project_status: 'Construction Complete',
        development_type: 'New Construction',
        general_housing_program: MOHCD_PROGRAM,
        estimated_actual_construction: '2019-05-01T00:00:00.000',
        total_project_units: '12'
      }
    ]);
    expect(r).toMatchObject({
      projectId: 'D1',
      address: '1 Main St',
      newConstruction: true,
      homes: 12,
      site: null
    });
    expect(r.completed).toBe(dayOf('2019-05-01T00:00:00.000'));
  });

  it('locks the portfolio list and widens the pipeline list', () => {
    expect(DATASF['datasf-mohcd-portfolio'].dataset).toBe('pyxv-n29e');
    for (const c of [
      'block',
      'lot',
      'construction_status',
      'multiphase_or_multisite_project_name',
      'ssp_rad_acquisition_date',
      'entitlement_approval',
      '_60_ami',
      'ami_undeclared'
    ])
      expect(DATASF['datasf-mohcd-pipeline'].select.split(',')).toContain(c);
    expect(PIPELINE_SOURCE).toBe('datasf-mohcd-pipeline');
    expect(PORTFOLIO_SOURCE).toBe('datasf-mohcd-portfolio');
  });

  it('keeps both lists out of the as-of sources', () => {
    expect(AS_OF_SOURCE_IDS).not.toContain('datasf-mohcd-pipeline');
    expect(AS_OF_SOURCE_IDS).not.toContain('datasf-mohcd-portfolio');
  });
});
