/** Square feet by use, authorised, completed, added and demolished, and how many buildings. */

import { FLOOR_USES, WORK_USES, type FloorUse } from '../../../reference/lib/uses';
import type { CannotSay, FamilyModule } from '../../lib/form';
import type { MeasuredLine } from '../unit';
import { FEW, floorItems, flowReadings, type FloorStep } from './counted';

/** Each use in the words of a title. */
export const USE_NAMES: Record<FloorUse, string> = {
  housing: 'housing',
  office: 'offices',
  retail: 'shops',
  hotel: 'hotels',
  industrial: 'industrial space',
  medical: 'medical space',
  institutional: 'institutional space',
  unknown: 'space of unknown use'
};

/** `all` is all work space: housing and space of unknown use have their own lines. */
const COLUMNS: {
  id: string;
  name: string;
  uses: readonly FloorUse[];
  by: 'year' | 'group';
}[] = [
  ...FLOOR_USES.map((use) => ({
    id: use,
    name: USE_NAMES[use],
    uses: [use],
    by: FEW.includes(use) ? ('group' as const) : ('year' as const)
  })),
  { id: 'all', name: 'all work space', uses: WORK_USES, by: 'year' }
];
const NOT_HOUSING = FLOOR_USES.filter((use) => use !== 'housing');

const STEPS: { step: FloorStep; says: string; needs: CannotSay[] }[] = [
  {
    step: 'authorised',
    says: 'authorised',
    needs: ['buildings-without-homes']
  },
  { step: 'completed', says: 'completed', needs: ['buildings-without-homes'] },
  { step: 'added', says: 'added to standing buildings', needs: ['floor-jobs'] },
  {
    step: 'demolished',
    says: 'demolished',
    needs: ['kind:demolition', 'demolitions-without-homes']
  }
];

/** Buildings with homes alone say what housing went up. */
const needsOf = (step: FloorStep, needs: CannotSay[], column: string): CannotSay[] =>
  column === 'housing' && (step === 'authorised' || step === 'completed') ? [] : needs;

const line = (id: string, title: string, yearly: boolean, needs: CannotSay[]): MeasuredLine => ({
  id: `work/${id}`,
  family: 'work',
  title,
  yearly,
  manyRecords: false,
  needs: ['floor-area', ...needs]
});

const COUNTS: {
  id: string;
  title: string;
  step: FloorStep;
  uses: readonly FloorUse[];
}[] = [
  ...(['authorised', 'completed', 'demolished'] as const).map((step) => ({
    id: `buildings-${step}`,
    step,
    uses: NOT_HOUSING,
    title: `Buildings ${step} that ${step === 'demolished' ? 'held' : 'hold'} a use besides housing`
  })),
  {
    id: 'jobs-adding',
    title: 'Jobs that added floor',
    step: 'added',
    uses: FLOOR_USES
  }
];

export const pace: FamilyModule = {
  lines: [
    ...STEPS.flatMap(({ step, says, needs }) =>
      COLUMNS.map(({ id, name, by }) => ({
        ...line(
          `${step}-${id}`,
          `Square feet of ${name} ${says}, ${by === 'year' ? 'by year' : 'a year, by group of years'}`,
          by === 'year',
          needsOf(step, needs, id)
        ),
        unit: 'square feet' as const
      }))
    ),
    ...COUNTS.map(({ id, title, step }) =>
      line(id, `${title}, by year`, true, STEPS.find((s) => s.step === step)!.needs)
    )
  ],
  read(history, context) {
    const unsure = (history.unsure ?? []).filter((u) => u.what === 'adds');
    return [
      ...STEPS.flatMap(({ step }) =>
        COLUMNS.flatMap(({ id, uses, by }) =>
          flowReadings({
            line: `work/${step}-${id}`,
            items: floorItems(history, step, uses),
            context,
            by
          })
        )
      ),
      ...COUNTS.flatMap(({ id, step, uses }) =>
        flowReadings({
          line: `work/${id}`,
          items: floorItems(history, step, uses),
          context,
          by: 'year',
          count: true,
          unsure: step === 'added' ? unsure : []
        })
      )
    ];
  }
};
