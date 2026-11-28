/**
 * Schema of the named outlooks `pipeline/enrichment/outlooks.json` (cost-parts spec,
 * design-outlooks): each outlook is a value path, dated changes to cost parts, or a held residual.
 * Pipeline only (zod).
 */
import { z } from 'zod';
import { CalibrationError } from '../lib/fzp-cal/types';
import type { IsoDate } from './schema';

export interface OutlookSource {
  label: string;
  url: string;
  retrieved: IsoDate;
}

/** `source` is a key of `OutlooksFile.sources`. */
export interface Cite {
  source: string;
  locator: string;
  quote?: string;
}

export type ValuePath =
  | { kind: 'rate'; yearly: number; cite: Cite }
  | {
      kind: 'chart';
      /** exactly the keys 2025 to `lastYear`, each to one decimal; each stands on 1 July */
      years: Record<string, number>;
      /** the line's last point, from 2030 to 2045 */
      lastYear: number;
      method: string;
      cite: Cite;
    }
  | { kind: 'as'; outlook: string };

export interface DatedPart {
  /** a cost part id */
  what: string;
  /** the source's rise against its baseline; the change is to 1 / (1 + rise) */
  rise: number;
  /** the calendar date the change takes effect */
  on: IsoDate;
  sizeCite: Cite;
  /** tier 4 text */
  dateNote: string;
}

export interface OutlookDef {
  id: string;
  label: string;
  /** at most 120 characters */
  line: string;
  value?: ValuePath;
  parts?: DatedPart[];
  /** today-holds only: one residual change to 1 in month 1, tier 4 */
  holdResidual?: { label: string };
}

export interface OutlooksFile {
  schema: 1;
  sources: Record<string, OutlookSource>;
  /** the label of a value change dated after 2045 */
  pastReportLabel: string;
  /** the label of a chart path's value change read after 1 July of its last year */
  pastChartLabel: string;
  outlooks: OutlookDef[];
}

/** The parts an outlook may change: no source gives a labour size. */
const CHANGEABLE_PARTS = ['materials', 'city-fees', 'soft-costs'];

/** A chart path's first year. */
const CHART_FIRST_YEAR = 2025;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = z.string().min(1);

const cite = z.strictObject({ source: text, locator: text, quote: text.optional() });

/** At most one decimal place. */
const oneDecimal = z.number().refine((n) => Math.abs(n * 10 - Math.round(n * 10)) < 1e-9, {
  message: 'at most one decimal place'
});

const valuePath = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('rate'), yearly: z.number(), cite }),
  z.strictObject({
    kind: z.literal('chart'),
    years: z.record(z.string(), oneDecimal),
    lastYear: z.int().min(2030).max(2045),
    method: text,
    cite
  }),
  z.strictObject({ kind: z.literal('as'), outlook: text })
]);

const datedPart = z.strictObject({
  what: z.enum(CHANGEABLE_PARTS),
  rise: z.number().positive(),
  on: isoDate,
  sizeCite: cite,
  dateNote: text
});

const outlookDef = z.strictObject({
  id: text.refine((id) => id !== 'custom', { message: 'id custom is reserved' }),
  label: text,
  line: text.max(120),
  value: valuePath.optional(),
  parts: z.array(datedPart).optional(),
  holdResidual: z.strictObject({ label: text }).optional()
});

const outlooksFile = z
  .strictObject({
    schema: z.literal(1),
    sources: z.record(
      z.string(),
      z.strictObject({ label: text, url: z.url(), retrieved: isoDate })
    ),
    pastReportLabel: text,
    pastChartLabel: text,
    outlooks: z.array(outlookDef)
  })
  .superRefine((f, ctx) => {
    const add = (message: string) => ctx.addIssue({ code: 'custom', message });
    const ids = new Set<string>();
    for (const o of f.outlooks) {
      if (ids.has(o.id)) add(`duplicate outlook id ${o.id}`);
      ids.add(o.id);
    }
    if (!ids.has('today-holds')) add('no today-holds outlook');
    const checkCite = (c: Cite, where: string) => {
      if (!(c.source in f.sources)) add(`${where}: cite source ${c.source} is not in sources`);
    };
    for (const o of f.outlooks) {
      if (o.value && o.value.kind !== 'as') checkCite(o.value.cite, `${o.id} value`);
      if (o.value?.kind === 'chart') {
        const want = Array.from({ length: o.value.lastYear - CHART_FIRST_YEAR + 1 }, (_, i) =>
          String(CHART_FIRST_YEAR + i)
        );
        const have = Object.keys(o.value.years).sort();
        if (have.join() !== want.join()) {
          add(`${o.id}: chart years must be exactly ${CHART_FIRST_YEAR} to ${o.value.lastYear}`);
        }
      }
      if (o.value?.kind === 'as') {
        if (o.value.outlook === o.id) add(`${o.id}: value names itself`);
        else if (!ids.has(o.value.outlook)) add(`${o.id}: value names absent ${o.value.outlook}`);
      }
      for (const p of o.parts ?? []) checkCite(p.sizeCite, `${o.id} part ${p.what}`);
    }
  });

/** Strict objects (no extra keys). Throws CalibrationError(`outlooks: ${zod message}`). */
export function parseOutlooksFile(raw: unknown): OutlooksFile {
  const r = outlooksFile.safeParse(raw);
  if (!r.success) throw new CalibrationError(`outlooks: ${r.error.message}`);
  return r.data as OutlooksFile;
}
