/**
 * Schema of `pipeline/enrichment/cost-parts.json`: the Controller's cost table (2026 review,
 * page 11) for prototypes A to E and the split of hard cost into materials and labour. Pipeline
 * only (zod).
 */
import { z } from 'zod';
import { CalibrationError } from '../lib/fzp-cal/types';
import type { IsoDate } from './schema';

export interface CostRow {
  hardCosts: number;
  impactFees: number;
  otherSoftCosts: number;
  printedTotal: number;
}
export interface CostRowE extends CostRow {
  statedDifference: 30000;
  note: string;
}
export interface CostCite {
  label: string;
  url: string;
  locator: string;
}
export interface CostPartsFile {
  schema: 1;
  source: { label: string; url: string; page: 11; locator: string; retrieved: IsoDate };
  rows: { A: CostRow; B: CostRow; C: CostRow; D: CostRow; E: CostRowE };
  hardSplit: { materials: number; labour: number; basis: CostCite; crossCheck: CostCite };
}

/** Dollars a printed total may sit from the sum of its rows (A and B sit at exactly 200). */
export const ROW_TOLERANCE = 200;
/** The sum of E's rows less its printed total, as the Controller's own row 12 shows. */
export const E_STATED_DIFFERENCE = 30_000;

const money = z.number().int().positive();
const text = z.string().min(1);

const rowShape = {
  hardCosts: money,
  impactFees: money,
  otherSoftCosts: money,
  printedTotal: money
};
const sum = (r: CostRow) => r.hardCosts + r.impactFees + r.otherSoftCosts;

const plainRow = z
  .object(rowShape)
  .strict()
  .refine((r) => Math.abs(sum(r) - r.printedTotal) <= ROW_TOLERANCE, {
    message: `rows are more than ${ROW_TOLERANCE} from the printed total`
  });

const rowE = z
  .object({
    ...rowShape,
    statedDifference: z.literal(E_STATED_DIFFERENCE),
    note: text.refine((n) => n.includes('30,000'), { message: 'note must state 30,000' })
  })
  .strict()
  .refine((r) => sum(r) - r.printedTotal === r.statedDifference, {
    message: `rows must exceed the printed total by exactly ${E_STATED_DIFFERENCE}`
  });

const cite = z.object({ label: text, url: z.string().url(), locator: text }).strict();

const fileSchema = z
  .object({
    schema: z.literal(1),
    source: z
      .object({
        label: text,
        url: z.string().url(),
        page: z.literal(11),
        locator: text,
        retrieved: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
      })
      .strict(),
    rows: z.object({ A: plainRow, B: plainRow, C: plainRow, D: plainRow, E: rowE }).strict(),
    hardSplit: z
      .object({
        materials: z.number().gt(0).lt(1),
        labour: z.number().gt(0).lt(1),
        basis: cite,
        crossCheck: cite
      })
      .strict()
      .refine((s) => Math.abs(s.materials + s.labour - 1) <= 1e-12, {
        message: 'materials and labour must sum to 1'
      })
  })
  .strict();

/** Strict objects. Throws CalibrationError(`cost-parts: ${path}: ${message}`). */
export function parseCostPartsFile(json: unknown, path: string): CostPartsFile {
  const r = fileSchema.safeParse(json);
  if (!r.success) {
    const msg = r.error.issues
      .map((i) => `${i.path.length ? i.path.join('.') + ': ' : ''}${i.message}`)
      .join('; ');
    throw new CalibrationError(`cost-parts: ${path}: ${msg}`);
  }
  return r.data as CostPartsFile;
}
