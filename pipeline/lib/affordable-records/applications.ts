import type { StaffReportEntry } from '../../enrichment/staff-reports-schema';
import type { TranscribedApplication } from '../../enrichment/mohcd-reports-schema';
import { parseCtcacCsv } from '../../sources/ctcac';
import { stateApplicationOf } from '../fzp-cal/rounds';
import { BuildError } from '../build-error';
import { dayOf } from './city-lists';
import { RIDES_ON, isProgrammeId } from './programmes';
import type { RecordedApplication } from './types';

export interface WorkbookApplication {
  application: string; // the State's form, 'CA-21-760'
  year: number;
  credit: '4%' | '9%';
  construction: string;
  stage: string;
  project: string;
  totalUnits: number;
  lowIncomeUnits: number;
  rows: number;
}

/** One per application over the workbook's rows; sums nothing but counts rows. */
export function workbookApplications(csv: string): WorkbookApplication[] {
  const out = new Map<string, WorkbookApplication>();
  for (const r of parseCtcacCsv(csv)) {
    const application = stateApplicationOf(r.application);
    const seen = out.get(application);
    if (seen) seen.rows++;
    else {
      out.set(application, {
        application,
        year: r.year,
        credit: r.credit,
        construction: r.construction,
        stage: r.stage,
        project: r.project,
        totalUnits: r.totalUnits,
        lowIncomeUnits: r.lowIncomeUnits,
        rows: 1
      });
    }
  }
  return [...out.values()];
}

/** '<programme or the one it rides on>-<year>-r<n>', r0 where none is printed. */
export function roundIdOf(programme: string, year: number, stateRound: number | null): string {
  return `${RIDES_ON[programme] ?? programme}-${year}-r${stateRound ?? 0}`;
}

export function recordedApplication(a: TranscribedApplication): RecordedApplication {
  if (!isProgrammeId(a.programme)) {
    throw new BuildError(`application '${a.printed}': '${a.programme}' is not a programme id`);
  }
  return {
    programme: a.programme,
    round: a.programme.startsWith('other:')
      ? a.roundPrinted
      : roundIdOf(a.programme, a.year, a.stateRound),
    outcome: a.outcome,
    dollars: a.dollars,
    day: dayOf(a.day)
  };
}

/**
 * A staff report's application: 4% as federal-tax-credits with round roundIdOf(…, e.round),
 * 9% as 'other:9% tax credits' with round e.roundPrinted. The year is the meeting's, the award's.
 */
export function staffApplication(e: StaffReportEntry): RecordedApplication {
  const day = dayOf(e.meeting);
  if (e.credit === '4%') {
    const year = Number(e.meeting.slice(0, 4));
    return {
      programme: 'federal-tax-credits',
      round: roundIdOf('federal-tax-credits', year, e.round),
      outcome: 'awarded',
      dollars: null,
      day
    };
  }
  return {
    programme: 'other:9% tax credits',
    round: e.roundPrinted,
    outcome: 'awarded',
    dollars: null,
    day
  };
}

/** One application, one entry: keyed by the State's application number where one exists. */
export function applicationKey(a: {
  application?: string | null;
  programme: string;
  round: string;
}): string {
  return a.application ? stateApplicationOf(a.application) : `${a.programme}|${a.round}`;
}
