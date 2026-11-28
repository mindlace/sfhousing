import { z } from 'zod';
import { BuildError } from '../lib/build-error';

/** F2: where a funding date or opening amount comes from. */
export interface SourceCite {
  label: string;
  url: string;
  page: string;
  retrieved: string;
}

export interface SourceDates {
  arrives: { month: number; day: number; cite: SourceCite };
  opening: { dollars: number; method: string; tier: 0 | 1 | 2; cite: SourceCite } | null;
  ends: { basis: 'date' | 'total' | 'none'; cite: SourceCite };
}

export interface FundingDatesFile {
  sources: Record<string, SourceDates>;
}

const MONTH_LENGTHS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** True when the day exists in every year: 1 to the month's length in a common year. */
export function dayExistsEveryYear(month: number, day: number): boolean {
  const length = MONTH_LENGTHS[month - 1];
  return length !== undefined && Number.isInteger(day) && day >= 1 && day <= length;
}

function isRealDate(s: string): boolean {
  const ms = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s;
}

function isHttps(s: string): boolean {
  try {
    return new URL(s).protocol === 'https:';
  } catch {
    return false;
  }
}

const text = z.string().min(1);

const cite = z.strictObject({
  label: text,
  url: z.string().refine(isHttps, 'must be an https URL'),
  page: text,
  retrieved: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD')
    .refine(isRealDate, 'must be a real calendar date')
});

const sourceDates = z.strictObject({
  arrives: z
    .strictObject({
      month: z.number().int().min(1).max(12),
      day: z.number().int().min(1).max(31),
      cite
    })
    .refine(
      (a) => dayExistsEveryYear(a.month, a.day),
      'the day must exist in every year (February at most 28)'
    ),
  opening: z
    .strictObject({
      dollars: z.number().int().positive(),
      method: text,
      tier: z.literal([0, 1, 2]),
      cite
    })
    .nullable(),
  ends: z.strictObject({ basis: z.enum(['date', 'total', 'none']), cite })
});

export const FundingDatesSchema: z.ZodType<FundingDatesFile> = z.strictObject({
  sources: z.record(text, sourceDates)
});

/** A state stream's arrival: 1 July, the first day of the State's fiscal year. */
export const STATE_ARRIVES = { month: 7, day: 1 } as const;

const two = (n: number): string => String(n).padStart(2, '0');

/**
 * Sentences for a state stream's entry not arriving 1 July, or a run of its schedule whose from is
 * not on 1 July. A stream with no entry is not named here (fundingDatesProblems names it).
 */
export function stateStreamDateProblems(
  entries: Record<string, SourceDates>,
  streams: readonly { id: string; schedule?: readonly { from: string }[] }[]
): string[] {
  const out: string[] = [];
  const on = `${two(STATE_ARRIVES.month)}-${two(STATE_ARRIVES.day)}`;
  for (const s of streams) {
    const a = entries[s.id]?.arrives;
    if (a !== undefined && (a.month !== STATE_ARRIVES.month || a.day !== STATE_ARRIVES.day)) {
      out.push(
        `funding-dates.json: state stream ${s.id} arrives ${two(a.month)}-${two(a.day)}, not ` +
          `${on}, the first day of the State's fiscal year`
      );
    }
    for (const r of s.schedule ?? []) {
      if (r.from.slice(5) !== on) {
        out.push(
          `funding.json: a run of state stream ${s.id} starts ${r.from}, not on ${on}, the ` +
            "first day of the State's fiscal year"
        );
      }
    }
  }
  return out;
}

/** Zod parse. Throws BuildError, one `path: $zodPath: message` per issue. */
export function parseFundingDatesFile(json: unknown, path: string): FundingDatesFile {
  const r = FundingDatesSchema.safeParse(json);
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
