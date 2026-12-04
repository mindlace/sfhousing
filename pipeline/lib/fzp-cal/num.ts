// Report number formats shared by the calibration report and its sections; imports nothing.
/** A number for the report: integers as is, others to 6 significant digits, non-finite "none". */
export function num(x: number | null | undefined): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return 'none';
  if (Number.isInteger(x)) return String(x);
  return String(Number(x.toPrecision(6)));
}

/** a over b as a percentage, "none" when b is 0. */
export const share = (a: number, b: number): string => (b > 0 ? `${num((100 * a) / b)}%` : 'none');
