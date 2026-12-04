// The calibration report's rounds section (22) and the affordable model's own (23), and the
// affordable and rounds provenances in the parameter index. Section 21, the records' own, waits
// on the records' builder (project-records).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Pathway } from '../../../src/lib/timelapse/types';
import { parseRoundsFile, type RoundsFile } from '../../enrichment/rounds-schema';
import { buildAffordableRecords } from '../../lib/affordable-records/build';
import { cityListDay } from '../../lib/affordable-records/read';
import type {
  AffordableRaw,
  AffordableRecord,
  AffordableRecordsReport
} from '../../lib/affordable-records/types';
import {
  affordableFitReport,
  fitAffordableAndStages,
  type AffordableFitReportInput
} from '../../lib/fzp-cal/affordable-fit';
import { calibrate, type CalInput } from '../../lib/fzp-cal/calibrate';
import { FIXTURE_CAL } from '../../lib/fzp-cal/config';
import type { Lock, LockEntry } from '../../lib/lock';
import { fundingRecordFields } from '../../lib/fzp-cal/funding-record';
import { AFFORDABLE_SECTIONS } from '../../lib/fzp-cal/report';
import { ACCEPTED, ROUNDS_JSON } from '../../lib/fzp-cal/rounds';
import type { Spell } from '../../lib/fzp-cal/types';
import { readParcelsBin } from '../../steps/scenario';
import { miniAffordableRecords, miniRoundsFile } from '../fixtures/affordable-mini';
import { AS_OF, FIXTURE_BIN, fundingFile, miniCalInput } from './mini-cal-input';

/** The earlier of two City lists last changed on different days. */
const LIST_DAY = cityListDay({
  sources: [
    {
      id: 'datasf-mohcd-pipeline',
      upstreamVersion: '2026-06-10',
      retrievedAt: '2026-11-30T00:00:00Z'
    },
    {
      id: 'datasf-mohcd-portfolio',
      upstreamVersion: '2026-05-20',
      retrievedAt: '2026-11-30T00:00:00Z'
    }
  ] as unknown as LockEntry[]
} as unknown as Lock);

vi.mock('../../lib/affordable-records/build', () => ({ buildAffordableRecords: vi.fn() }));

const ASOF = 20742;

const EMPTY_RAW: AffordableRaw = {
  cityPipeline: [],
  cityPortfolio: [],
  stateWorkbook: '',
  mohcdReports: null,
  staffReports: null,
  links: null,
  projects: []
};

const EMPTY_REPORT: AffordableRecordsReport = {
  cityList: { rows: 0, projects: 0, homes: 0, withLot: 0, multiPhaseRows: 0, multiPhaseSites: 0 },
  byOrigin: { call: 0, site: 0, own: 0, notStated: 0 },
  byProcurement: {},
  noCityCapital: { records: 0, homes: 0, own: 0 },
  loansKept: 0,
  noLot: { records: 0, homes: 0 },
  notFound: { mohcdReports: [], staffReports: [] },
  lostBeforeAward: [],
  phaseRecords: 0,
  workbookBefore2018: 0,
  workbookNoConstruction: [],
  mohcdLeftOut: {
    rehabilitation: { entries: 0, projects: [] },
    infrastructure: { entries: 0, projects: [] },
    neitherList: { entries: 0, projects: [] }
  },
  joinedByName: [],
  staffReportsLeftOut: [],
  listDay: LIST_DAY,
  afterListDay: 0,
  noStartDay: { records: 0, homes: 0 },
  plannedApplications: [],
  joinedHomes: [],
  roundRowsUnjoined: [],
  rowsSetAside: { rows: [], buildings: 0, homes: 0 }
};

/** The mini records with record 4's gap loan a final gap loan in the five years to `asOf`. */
function recent(asOf: number): AffordableRecord[] {
  return miniAffordableRecords().map((r) =>
    r.id === 'AFF:F-4'
      ? { ...r, loans: [{ kind: 'finalGap' as const, day: asOf - 400, dollars: 9_000_000 }] }
      : r
  );
}

/** n spells, spell k entering on 17000 + k at age 0 and advancing after 45 + 30k days. */
function run(n: number, stage: Spell['stage'], pathway: Pathway | null): Spell[] {
  return Array.from({ length: n }, (_, k) => ({
    pathway,
    stage,
    a: 0,
    e: 17000 + k,
    x: 45 + 30 * k,
    outcome: 'advance' as const,
    projectId: `PRJ:A${k}`
  }));
}

/** Adds to record 6 an awarded bond application of 2019, before the mini file's first round. */
function withEarlyAward(records: AffordableRecord[]): AffordableRecord[] {
  return records.map((r) =>
    r.id === 'AFF:F-6'
      ? {
          ...r,
          applications: [
            ...r.applications,
            {
              programme: 'federal-tax-credits',
              round: 'federal-tax-credits-2019-r0',
              outcome: 'awarded' as const,
              dollars: 15_000_000,
              day: 18000
            }
          ],
          days: { ...r.days, constructionStart: 18100 }
        }
      : r
  );
}

function reportInput(o: {
  spells?: Spell[];
  early?: boolean;
  fixture?: boolean;
}): AffordableFitReportInput {
  const ctx = { asOf: ASOF, fixture: o.fixture ?? false };
  const records = o.early ? withEarlyAward(recent(ASOF)) : recent(ASOF);
  const file = miniRoundsFile();
  const spells = o.spells ?? [...run(5, 'permitIssued', 'streamlined')];
  const { model, stages } = fitAffordableAndStages(records, spells, file, ctx);
  return {
    records,
    setAside: { records: 0, homes: 0 },
    recordsReport: EMPTY_REPORT,
    spells,
    file,
    rounds: {
      programmes: [],
      addedState: 'state-prop-1-2026',
      settings: { default: 'today-holds', list: [] }
    },
    ctcac: { mismatches: [], accepted: [], undecided: [] },
    model,
    stages,
    construction: undefined,
    record: fundingRecordFields(records, file, fundingFile, ctx),
    ctx
  };
}

/** The fixture rounds file with its first City call's first site naming record 1. */
function wiringRounds(): RoundsFile {
  const file = parseRoundsFile(JSON.parse(readFileSync(ROUNDS_JSON.fixture, 'utf8')), 'fixture');
  const [call, ...calls] = file.cityCalls;
  const [site, ...sites] = call.sites;
  return {
    ...file,
    cityCalls: [{ ...call, sites: [{ ...site, record: 'AFF:F-1' }, ...sites] }, ...calls]
  };
}

let withAffordable: CalInput;
let reportMd: string;
let plainMd: string;

beforeAll(async () => {
  vi.mocked(buildAffordableRecords).mockImplementation(() => ({
    records: recent(AS_OF),
    report: EMPTY_REPORT
  }));
  const parcels = readParcelsBin(FIXTURE_BIN);
  const csv = readFileSync(
    join(import.meta.dirname, '../fixtures/mini/enrichment/ctcac-sf-awards.csv'),
    'utf8'
  );
  withAffordable = {
    ...miniCalInput(parcels),
    affordableRaw: EMPTY_RAW,
    listDay: LIST_DAY,
    rounds: { file: wiringRounds(), ctcac: csv, accepted: ACCEPTED.fixture }
  };
  reportMd = (await calibrate(withAffordable, FIXTURE_CAL)).reportMd;
  plainMd = (await calibrate(miniCalInput(parcels), FIXTURE_CAL)).reportMd;
});

describe('the calibration report with the affordable records and the rounds', () => {
  it('the report holds the rounds section and its own, after section 20', () => {
    expect(reportMd).toContain(`\n${AFFORDABLE_SECTIONS.rounds}\n`);
    expect(reportMd).toContain(`\n${AFFORDABLE_SECTIONS.fit}\n`);
    expect(reportMd.indexOf(AFFORDABLE_SECTIONS.rounds)).toBeLessThan(
      reportMd.indexOf(AFFORDABLE_SECTIONS.fit)
    );
    expect(reportMd.indexOf('## 20. Funding dates')).toBeLessThan(
      reportMd.indexOf(AFFORDABLE_SECTIONS.rounds)
    );
  });

  it('the calibrate report holds all three sections in order 21, 22, 23', () => {
    const at = [
      AFFORDABLE_SECTIONS.records,
      AFFORDABLE_SECTIONS.rounds,
      AFFORDABLE_SECTIONS.fit
    ].map((h) => reportMd.indexOf(`\n${h}\n`));
    expect(at[0]).toBeGreaterThan(reportMd.indexOf('## 20. Funding dates'));
    expect(at[0]).toBeLessThan(at[1]);
    expect(at[1]).toBeLessThan(at[2]);
  });

  it("prints the records' report under section 21, from the records builder's report", () => {
    const records = reportMd.slice(
      reportMd.indexOf(AFFORDABLE_SECTIONS.records),
      reportMd.indexOf(AFFORDABLE_SECTIONS.rounds)
    );
    expect(records).toContain(`${AFFORDABLE_SECTIONS.records}\n\n`);
    expect(records).toContain('City list rows: 0');
    expect(records).not.toContain('(design ');
  });

  it('holds none of the three without the records and the rounds', () => {
    for (const heading of Object.values(AFFORDABLE_SECTIONS)) {
      expect(plainMd).not.toContain(heading);
    }
  });

  it('indexes the affordable and rounds provenances in section 8', () => {
    expect(reportMd).toContain('| affordable.closingDays.provenance | 4 |');
    expect(reportMd).toContain('| affordable.gapPerHome.provenance | 4 |');
    expect(reportMd).toContain('| rounds.programmes[0].provenance | 4 |');
    expect(reportMd).toContain('| rounds.settings.list[0].provenance | 4 |');
  });

  it('prints the rounds cross-check under section 22', () => {
    const rounds = reportMd.slice(reportMd.indexOf(AFFORDABLE_SECTIONS.rounds));
    expect(rounds).toContain('- CTCAC cross-check, accepted cases');
  });

  it('prints the weighted construction check beside the shipped unweighted table', () => {
    const fit = reportMd.slice(reportMd.indexOf(AFFORDABLE_SECTIONS.fit));
    expect(fit).toMatch(/construction check \(report only\): \d+ streamlined construction spells/);
  });
});

describe('affordableFitReport', () => {
  it('prints the records set aside as not new construction, with their homes, first', () => {
    const lines = affordableFitReport({
      ...reportInput({}),
      setAside: { records: 4, homes: 1234 }
    });
    expect(lines[0]).toBe('- records set aside, not new construction: 4, 1234 homes');
  });

  it('prints by stage the cohort spells on each pathway, and a stage under 30 as absent', () => {
    const lines = affordableFitReport(reportInput({ spells: run(29, 'filed', 'streamlined') }));
    expect(lines.join('\n')).toMatch(
      /\| filed \| 0 \| 29 \| 0 \| 0 \| absent: 29 streamlined spells, under 30/
    );
  });

  it("names a fitted stage's table by its n and tier", () => {
    const text = affordableFitReport(reportInput({ spells: run(40, 'filed', 'streamlined') })).join(
      '\n'
    );
    expect(text).toMatch(/\| filed \| 0 \| 40 \| 0 \| 0 \| n = 40, tier 0 \|/);
  });

  it('prints closingDays with the negatives left out and the permit-to-start months beside it', () => {
    const text = affordableFitReport(reportInput({})).join('\n');
    expect(text).toContain('closingDays: 2 lags');
    expect(text).toContain('0 negative left out');
    expect(text).toContain('permit to construction start: 5 cohort permitIssued spells');
  });

  it('prints the applications before the file’s first round, by programme', () => {
    expect(affordableFitReport(reportInput({ early: true })).join('\n')).toContain(
      "applications before the rounds file's first round, by programme: federal-tax-credits: 1"
    );
    expect(affordableFitReport(reportInput({})).join('\n')).toContain(
      "applications before the rounds file's first round, by programme: none"
    );
  });

  it('prints the gap-loan reading as read, with each evaluation’s file and page', () => {
    const text = affordableFitReport(reportInput({})).join('\n');
    expect(text).toContain('includes the earlier loans: not stated / varies');
    expect(text).toContain('loaneval-1939-market/prelim-gap-eval-2023.pdf, pp. 1, 6, 26');
  });

  it('prints each value beside the design figure on a live build only', () => {
    const live = affordableFitReport(reportInput({ fixture: false })).join('\n');
    expect(live).toContain('design: 43 of 47');
    expect(live).toContain('design: 1064 Mission, 258 homes');
    expect(live).toContain('design: 130 homes over 47 awards');
    const share = (key: string) => live.split('\n').find((l) => l.startsWith(`- ${key}:`))!;
    expect(share('ownShare')).not.toContain('design');
    expect(share('stateMoneyShare')).not.toContain('design');
    expect(share('call')).toContain('call.homes: 1 records, median 60 homes');
    expect(share('call')).toContain(
      'design: 22 on record, of 35 to 248 homes, with a median of 133.5 (differs)'
    );
    expect(live).toContain('design: five to seven');
    expect(live).toContain('(differs)');
    const fixture = affordableFitReport(reportInput({ fixture: true })).join('\n');
    expect(fixture).not.toContain('design:');
    expect(fixture).not.toContain('(differs)');
  });

  it("prints K1's fields and says so when there is no funding record", () => {
    const x = reportInput({});
    expect(affordableFitReport(x).join('\n')).toMatch(/awardedHomesPerYear: \d/);
    expect(affordableFitReport({ ...x, record: undefined }).join('\n')).toContain(
      "K1's fields: no funding record"
    );
  });

  it('marks every tier 4 Fixture on a fixture build, line by line', () => {
    const lines = affordableFitReport(
      reportInput({ fixture: true, spells: run(40, 'filed', 'streamlined') })
    );
    const line = (start: string) => {
      const found = lines.find((l) => l.startsWith(start));
      expect(found, start).toBeDefined();
      return found!;
    };
    for (const start of [
      '| filed |',
      '- closingDays:',
      '- predevelopmentPerHome:',
      '- acquisitionPerHome:',
      '- gapPerHome:',
      '- yearsToConstruction:',
      '- call:',
      '- own:',
      '- phaseGap:',
      '- awardedHomesPerYear:',
      '- firstTryShare:',
      '- ownShare:',
      '- stateMoneyShare:',
      '- median award:',
      '- pipelineHomes:',
      '- monthsSiteToConstruction:'
    ]) {
      expect(line(start), start).toContain('tier 4 (Fixture)');
      expect(line(start), start).not.toMatch(/tier 4(?! \(Fixture\))/);
    }
    const live = affordableFitReport(reportInput({ fixture: false })).join('\n');
    expect(live).not.toContain('(Fixture)');
  });

  it('matches recorded days for the construction stage only, not the entitled one', () => {
    const lines = affordableFitReport(reportInput({}));
    expect(lines.find((l) => l.startsWith('| entitled |'))).toMatch(
      /\| no matching recorded days \|$/
    );
    expect(lines.find((l) => l.startsWith('| construction |'))).toMatch(
      /\| constructionStart to placedInService: \d+ records, median [\d.]+ months \|$/
    );
  });
});
