import type { Day } from '../../src/lib/timelapse/types';

export interface RoundRecord {
  /** '<programme>-<year>-r<n>'. */
  id: string;
  applicationsDue: Day | null;
  awarded: Day;
  statewide: { applications: number; awards: number } | null;
  /** San Francisco applications: the applicant list's rows with county San Francisco. */
  sanFrancisco: {
    application: string;
    name: string;
    homes: number | null;
    awarded: boolean | null;
  }[];
  source: { label: string; url: string; retrieved: string };
}

export interface ProgrammeRecord {
  id: string;
  label: string;
  /** The baseline pool id whose money this programme awards. */
  pool: string;
  rounds: RoundRecord[];
  /** The most one application may ask, by the first round it applies to. */
  caps: { from: Day; dollars: number | null; source: { label: string; url: string } }[];
  /** Days from an award to the latest construction start, and the one extension. */
  startWithin: { days: number; extension: number; source: { label: string; url: string } } | null;
  /** The first round of the rules in force today. */
  rulesFrom: string;
  /** Null when it holds its own rounds; else the programme whose rounds it is applied for in, and how (C2). */
  rides: { on: string; how: 'with' | 'behind' } | null;
}

export interface CityCallRecord {
  id: string;
  issued: Day;
  dollars: number | null;
  perHomeCap: number | null;
  minHomes: number | null;
  maxHomes: number | null;
  sites: { name: string; record: string | null; acquisitionDollars: number | null }[];
  source: { label: string; url: string; retrieved: string };
}

export interface RoundsFile {
  schema: 1;
  programmes: ProgrammeRecord[];
  cityCalls: CityCallRecord[];
  /** The odds settings' names and sources; their multiples are computed. */
  settings: { id: string; label: string; line: string; source: { label: string; url: string } }[];
}
