/** The engine that is the record: it must score as exact. */

import type { ReplayedHistory } from '../lib/form';
import type { ListedEngine } from './listed';

export function recordEngine(record: ReplayedHistory): ListedEngine {
  return {
    id: 'record',
    sameEveryRun: true,
    ownYearsOnly: true,
    reads: { start: 'nothing', market: null },
    run: () => record,
    notes: {
      concessions: ['gives back the record it is scored against'],
      setToMatchPace: [],
      eventsGiven: ['every event of the record']
    }
  };
}
