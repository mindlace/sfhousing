/** Floor by use, the jobs that change it and the offices approved. */

import type { FamilyModule } from '../../lib/form';
import { moves } from './moves';
import { pace } from './pace';

const PARTS: FamilyModule[] = [pace, moves];

export const work: FamilyModule = {
  lines: PARTS.flatMap((part) => part.lines),
  read: (history, context) => PARTS.flatMap((part) => part.read(history, context))
};
