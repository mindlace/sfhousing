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
    if (seen) {
      // A multi-site application leaves construction blank on some rows: the first non-blank
      // value stands for the application.
      if (seen.construction.trim() === '') seen.construction = r.construction;
      for (const k of ['credit', 'year', 'construction', 'stage'] as const) {
        if (k === 'construction' && r.construction.trim() === '') continue;
        if (seen[k] !== r[k]) {
          throw new BuildError(
            `workbook application ${application}: rows differ in ${k} (${JSON.stringify(seen[k])} and ${JSON.stringify(r[k])})`
          );
        }
      }
      seen.rows++;
    } else {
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
    // Where the reports leave the outcome unknown and the State's list gives it, the list's (R1).
    outcome: a.outcome === 'unknown' && a.roundSource?.outcome ? a.roundSource.outcome : a.outcome,
    dollars: a.dollars,
    day: dayOf(a.day)
  };
}

/**
 * A staff report's application: 4% as federal-tax-credits with round roundIdOf(…, e.round),
 * 9% as 'other:9% tax credits' with round e.roundPrinted. The round's year is its round source's
 * day's (the bond round's award), else the meeting's; the day is always the meeting's.
 */
export function staffApplication(e: StaffReportEntry): RecordedApplication {
  const day = dayOf(e.meeting);
  if (e.credit === '4%') {
    const year = Number((e.roundSource?.day ?? e.meeting).slice(0, 4));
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

/** A record's application with the source that holds it and the State number where it has one. */
export interface SourcedApplication extends RecordedApplication {
  application?: string | null;
  /** Where it was read, for a note: 'MOHCD report', 'staff report CA-21-760'. */
  source: string;
}

/** Sets one field of `to` from `from`, the key's type kept. */
function copyField<K extends keyof SourcedApplication>(
  to: SourcedApplication,
  from: SourcedApplication,
  k: K
): void {
  to[k] = from[k];
}

/**
 * One record's applications with the same programme and round made one. The entry carrying the
 * State's application number decides where entries disagree on outcome, dollars or day, and the
 * disagreement is a note. Two numbers in one programme and round stay two applications; an entry
 * with no number then joins the first numbered one, and says so.
 */
export function mergeRecordApplications(apps: readonly SourcedApplication[]): {
  applications: RecordedApplication[];
  notes: string[];
} {
  const groups = new Map<string, SourcedApplication[]>();
  for (const a of apps) {
    const key = `${a.programme}|${a.round}`;
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  const applications: RecordedApplication[] = [];
  const notes: string[] = [];
  for (const [key, group] of groups) {
    const numbers = new Map<string, SourcedApplication[]>();
    const bare: SourcedApplication[] = [];
    for (const a of group) {
      if (a.application) {
        const n = stateApplicationOf(a.application);
        numbers.set(n, [...(numbers.get(n) ?? []), a]);
      } else bare.push(a);
    }
    if (numbers.size === 0) numbers.set('', []);
    const [first] = numbers.keys();
    if (numbers.size > 1 && bare.length > 0) {
      notes.push(
        `${key}: ${bare.map((b) => b.source).join(', ')} has no State number; read as ${first}`
      );
    }
    numbers.get(first)!.push(...bare);
    for (const members of numbers.values()) {
      const [head, ...rest] = members;
      const out: SourcedApplication = { ...head };
      for (const o of rest) {
        for (const k of ['outcome', 'dollars', 'day'] as const) {
          const empty = (v: unknown) => v === null || v === 'unknown';
          if (empty(out[k])) copyField(out, o, k);
          else if (!empty(o[k]) && o[k] !== out[k]) {
            notes.push(
              `${key}: ${k} is ${String(out[k])} in ${out.source} and ${String(o[k])} in ${o.source}; kept ${out.source}`
            );
          }
        }
      }
      applications.push({
        programme: out.programme,
        round: out.round,
        outcome: out.outcome,
        dollars: out.dollars,
        day: out.day
      });
    }
  }
  return { applications, notes };
}
