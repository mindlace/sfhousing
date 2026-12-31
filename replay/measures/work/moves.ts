/** Floor that went from one use to another in a standing building, and garages made into homes. */

import { FLOOR_USES } from '../../../reference/lib/uses';
import type { FamilyModule, UnsureWork } from '../../lib/form';
import type { MeasuredLine } from '../unit';
import { flowReadings, moveItems, type Place } from './counted';
import { USE_NAMES } from './pace';

interface MoveLine {
  id: string;
  title: string;
  move: { from?: Place; to?: Place };
  by: 'year' | 'group';
  count?: true;
  /** The unsure permits that widen its high: those by use name none. */
  unsure?: UnsureWork['what'];
}

const LINES: MoveLine[] = [
  ...FLOOR_USES.flatMap((use): MoveLine[] => [
    {
      id: `into-${use}`,
      title: `Square feet made into ${USE_NAMES[use]} from another use`,
      move: { to: use },
      by: 'group'
    },
    {
      id: `out-of-${use}`,
      title: `Square feet of ${USE_NAMES[use]} made into another use`,
      move: { from: use },
      by: 'group'
    }
  ]),
  {
    id: 'office-to-homes',
    title: 'Square feet of offices made into housing',
    move: { from: 'office', to: 'housing' },
    by: 'group'
  },
  {
    id: 'parking-to-homes',
    title: 'Square feet of garages and storage made into housing',
    move: { from: 'parking', to: 'housing' },
    by: 'year',
    unsure: 'fromParking'
  },
  {
    id: 'jobs-changing-use',
    title: 'Jobs that changed a use, garages made into housing apart',
    move: {},
    by: 'year',
    count: true,
    unsure: 'changes'
  }
];

export const moves: FamilyModule = {
  lines: LINES.map(({ id, title, by, count }): MeasuredLine => ({
    id: `work/${id}`,
    family: 'work',
    title: `${title}, ${by === 'year' ? 'by year' : 'a year, by group of years'}`,
    yearly: by === 'year',
    manyRecords: false,
    needs: ['floor-area', 'floor-jobs'],
    ...(!count && { unit: 'square feet' })
  })),
  read(history, context) {
    return LINES.flatMap(({ id, move, by, count, unsure }) =>
      flowReadings({
        line: `work/${id}`,
        items: moveItems(history, move),
        context,
        by,
        count,
        unsure: (history.unsure ?? []).filter((u) => u.what === unsure)
      })
    );
  }
};
