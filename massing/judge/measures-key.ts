import { fnv1a32 } from '../../src/lib/generator/seed';
import { MEASURES } from '../measures';
import { CHANGE_BY_KIND, PART_RULES } from '../parts/cut';

/**
 * The measures a run was scored with, and the part rules behind five of them, as 8 hex digits:
 * a run file's folder names it, so runs scored with other measures are never read as these.
 */
export const measuresKey = (): string =>
  fnv1a32(JSON.stringify([MEASURES.map((m) => m.id), PART_RULES, CHANGE_BY_KIND]))
    .toString(16)
    .padStart(8, '0');
