/** Floor by use, the jobs that change it and the offices approved. */

import type { FamilyModule } from '../../lib/form';
import { irregularity } from './irregularity';
import { mixed } from './mixed';
import { moves } from './moves';
import { pace } from './pace';
import { sites } from './sites';
import { size } from './size';

const PARTS: FamilyModule[] = [pace, moves, mixed, size, irregularity, sites];

export const work: FamilyModule = {
  lines: PARTS.flatMap((part) => part.lines),
  read: (history, context) => PARTS.flatMap((part) => part.read(history, context))
};
