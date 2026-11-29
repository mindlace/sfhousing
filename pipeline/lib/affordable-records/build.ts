import type { AffordableRaw, AffordableRecord, AffordableRecordsReport, BuildCtx } from './types';

export function buildAffordableRecords(
  _raw: AffordableRaw,
  _ctx: BuildCtx
): {
  records: AffordableRecord[];
  report: AffordableRecordsReport;
} {
  throw new Error('not implemented: buildAffordableRecords');
}
