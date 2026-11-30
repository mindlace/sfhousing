import { z } from 'zod';
import { isRoundSettingId } from '../../src/lib/timelapse/round-setting-id';
import type { Day } from '../../src/lib/timelapse/types';
import { BuildError } from '../lib/build-error';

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

const MS_PER_DAY = 86_400_000;

/** A round id: '<programme>-<year>-r<n>', n at least 1. */
export const ROUND_ID_RE = /^(.+)-(\d{4})-r([1-9]\d*)$/;

export function roundIdOf(programme: string, year: number, n: number): string {
  return `${programme}-${year}-r${n}`;
}

/** True when the round's award list is held: statewide !== null. */
export function heldList(r: RoundRecord): boolean {
  return r.statewide !== null;
}

const utcYear = (d: number): number => new Date(d * MS_PER_DAY).getUTCFullYear();

function isRealDate(s: string): boolean {
  const ms = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s;
}

const text = z.string().min(1);
const dayNumber = z.number().int().min(0);
const count = z.number().int().min(0);
const dollars = z.number().min(0).nullable();
const source = z.strictObject({ label: text, url: text });
const retrievedSource = z.strictObject({
  label: text,
  url: text,
  retrieved: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD')
    .refine(isRealDate, 'must be a real calendar date')
});

const roundRecord = z.strictObject({
  id: text,
  applicationsDue: dayNumber.nullable(),
  awarded: dayNumber,
  statewide: z
    .strictObject({ applications: count, awards: count })
    .refine((s) => s.awards <= s.applications, {
      message: 'awards must be at most applications',
      path: ['awards']
    })
    .nullable(),
  sanFrancisco: z.array(
    z.strictObject({
      application: text,
      name: text,
      homes: z.number().int().min(1).nullable(),
      awarded: z.boolean().nullable()
    })
  ),
  source: retrievedSource
});

const programmeRecord = z.strictObject({
  id: text,
  label: text,
  pool: text,
  rounds: z.array(roundRecord),
  caps: z.array(z.strictObject({ from: dayNumber, dollars, source })),
  startWithin: z.strictObject({ days: dayNumber, extension: dayNumber, source }).nullable(),
  rulesFrom: text,
  rides: z.strictObject({ on: text, how: z.enum(['with', 'behind']) }).nullable()
});

const cityCallRecord = z.strictObject({
  id: text,
  issued: dayNumber,
  dollars,
  perHomeCap: dollars,
  minHomes: z.number().int().min(0).nullable(),
  maxHomes: z.number().int().min(0).nullable(),
  sites: z.array(
    z.strictObject({ name: text, record: text.nullable(), acquisitionDollars: dollars })
  ),
  source: retrievedSource
});

const setting = z.strictObject({ id: text, label: text, line: text, source });

type Path = (string | number)[];

export const RoundsFileSchema: z.ZodType<RoundsFile> = z
  .strictObject({
    schema: z.literal(1),
    programmes: z.array(programmeRecord),
    cityCalls: z.array(cityCallRecord),
    settings: z.array(setting)
  })
  .superRefine((file, ctx) => {
    const add = (path: Path, message: string): void => {
      ctx.addIssue({ code: 'custom', path, message });
    };
    const byId = new Map(file.programmes.map((p) => [p.id, p]));
    const seenProgrammes = new Set<string>();
    const seenRounds = new Set<string>();

    file.programmes.forEach((p, pi) => {
      const at = (...rest: Path): Path => ['programmes', pi, ...rest];
      if (seenProgrammes.has(p.id)) add(at('id'), `id ${p.id} appears twice`);
      seenProgrammes.add(p.id);
      if (p.pool !== p.id) add(at('pool'), 'pool must equal the programme id');

      p.rounds.forEach((r, ri) => {
        const rat = (...rest: Path): Path => at('rounds', ri, ...rest);
        const m = ROUND_ID_RE.exec(r.id);
        const expected = m ? roundIdOf(p.id, utcYear(r.awarded), Number(m[3])) : null;
        if (r.id !== expected) {
          add(
            rat('id'),
            `id ${r.id} must match ${p.id}-${utcYear(r.awarded)}-r<n>, the programme, ` +
              'award year and a number of at least 1'
          );
        }
        if (seenRounds.has(r.id)) add(rat('id'), `id ${r.id} appears twice`);
        seenRounds.add(r.id);
        const prev = p.rounds[ri - 1];
        if (prev && r.awarded <= prev.awarded) {
          add(rat('awarded'), 'rounds must be strictly ascending by award day');
        }
        if (r.applicationsDue !== null && r.applicationsDue > r.awarded) {
          add(rat('applicationsDue'), 'applications due must be at most the award day');
        }
        const apps = new Set<string>();
        const held = heldList(r);
        r.sanFrancisco.forEach((row, wi) => {
          if (apps.has(row.application)) {
            add(
              rat('sanFrancisco', wi, 'application'),
              `application ${row.application} appears twice`
            );
          }
          apps.add(row.application);
          if (held && row.awarded === null) {
            add(rat('sanFrancisco', wi, 'awarded'), 'a held round has no undecided row');
          }
          if (!held && row.awarded !== null) {
            add(
              rat('sanFrancisco', wi, 'awarded'),
              'a round whose list is not held has every row undecided (awarded null)'
            );
          }
        });
      });

      p.caps.forEach((c, ci) => {
        const prev = p.caps[ci - 1];
        if (prev && c.from <= prev.from) {
          add(at('caps', ci, 'from'), 'caps must be strictly ascending by from');
        }
      });

      if (p.rides === null) {
        if (p.rounds.length === 0) add(at('rounds'), 'a holder needs at least one round');
        if (!p.rounds.some((r) => r.id === p.rulesFrom)) {
          add(at('rulesFrom'), 'rulesFrom must be the id of one of its rounds');
        }
      } else {
        const host = byId.get(p.rides.on);
        if (!host || host.id === p.id) {
          add(at('rides', 'on'), 'rides.on must name another programme of the file');
        } else if (host.rides !== null) {
          add(at('rides', 'on'), `${host.id} itself rides, and a rider's host must not ride`);
        } else if (!host.rounds.some((r) => r.id === p.rulesFrom)) {
          add(
            at('rulesFrom'),
            `rulesFrom must be a round id of ${host.id}, the programme it rides on`
          );
        }
        if (p.rounds.length > 0) add(at('rounds'), 'a rider has no rounds of its own');
        if (p.caps.length > 0) add(at('caps'), 'a rider has no caps');
        if (p.startWithin !== null) add(at('startWithin'), 'a rider has startWithin null');
      }
    });

    const seenCalls = new Set<string>();
    file.cityCalls.forEach((c, ci) => {
      if (seenCalls.has(c.id)) add(['cityCalls', ci, 'id'], `id ${c.id} appears twice`);
      seenCalls.add(c.id);
      if (c.minHomes !== null && c.maxHomes !== null && c.minHomes > c.maxHomes) {
        add(['cityCalls', ci, 'minHomes'], 'minHomes must be at most maxHomes, the largest site');
      }
    });

    const seenSettings = new Set<string>();
    file.settings.forEach((s, si) => {
      if (!isRoundSettingId(s.id)) {
        add(['settings', si, 'id'], 'id must be 1 to 40 of a-z, 0-9 and hyphen');
      }
      if (seenSettings.has(s.id)) add(['settings', si, 'id'], `id ${s.id} appears twice`);
      seenSettings.add(s.id);
    });
    for (const need of ['today-holds', 'crunch-2021']) {
      if (!seenSettings.has(need)) add(['settings'], `settings must include ${need}`);
    }
  });

/** Zod parse. Throws BuildError, one `path: $zodPath: message` per issue. */
export function parseRoundsFile(json: unknown, path: string): RoundsFile {
  const r = RoundsFileSchema.safeParse(json);
  if (!r.success) {
    const issues = r.error.issues.map((i) => {
      const zodPath = i.path
        .map((p) => (typeof p === 'number' ? `[${p}]` : `.${String(p)}`))
        .join('');
      return `${path}: $${zodPath}: ${i.message}`;
    });
    throw new BuildError(issues.join('; '));
  }
  return r.data;
}
