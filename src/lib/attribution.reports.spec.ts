import { describe, expect, it } from 'vitest';
import { CITED_REPORTS, withReports } from './attribution';

const CONTROLLER_URL =
  'https://newspack-missionlocal.s3.amazonaws.com/mission/wp-content/uploads/2025/10/250700_economic_impact_final.pdf';

describe('CITED_REPORTS', () => {
  it('lists the Controller report and the tariff study', () => {
    expect(CITED_REPORTS).toEqual([
      {
        label:
          'SF Controller, Office of Economic Analysis: Family Zoning Plan: Economic Impact Report (Items 250700 and 250701), 2025-10-29',
        url: CONTROLLER_URL
      },
      {
        label:
          'Cushman & Wakefield: The Impact of Tariffs on U.S. CRE Construction Costs (rates as of 2026-04-07)',
        url: 'https://www.cushmanwakefield.com/en/united-states/insights/the-impact-of-tariffs-on-cre-construction-costs'
      }
    ]);
  });

  it('adds a report only when its URL is not already listed', () => {
    const slide18 = { label: '… 2025-10-29, slide 18', url: CONTROLLER_URL };
    expect(withReports([slide18], CITED_REPORTS)).toEqual([slide18, CITED_REPORTS[1]]);
    expect(withReports(CITED_REPORTS, CITED_REPORTS)).toEqual(CITED_REPORTS);
    expect(withReports([], CITED_REPORTS)).toEqual(CITED_REPORTS);
  });
});
