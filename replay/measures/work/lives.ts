/** How long buildings without homes take, and what becomes of them, read as those with homes are. */

import type { FamilyModule } from '../../lib/form';
import { endingsFamily } from '../endings';
import { timeFamily, type Whose } from '../time';
import { isWithoutHomes } from './counted';

const WITHOUT_HOMES: Omit<Whose, 'prefix'> = {
  family: 'work',
  of: 'buildings without homes',
  counts: isWithoutHomes,
  needs: ['floor-area', 'buildings-without-homes']
};
const PARTS: FamilyModule[] = [
  // Few of them have a certificate on the record: nearly all are finished by their permit alone.
  timeFamily({ ...WITHOUT_HOMES, prefix: 'work/time-' }, 'finished'),
  endingsFamily({ ...WITHOUT_HOMES, prefix: 'work/endings-' })
];

export const lives: FamilyModule = {
  lines: PARTS.flatMap((part) => part.lines),
  read: (history, context) => PARTS.flatMap((part) => part.read(history, context))
};
