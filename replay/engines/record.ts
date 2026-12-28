/** The engine that is the record: it must score as exact. */

import type { Engine, ReplayedHistory } from '../lib/form';

export function recordEngine(record: ReplayedHistory): Engine {
  return {
    id: 'record',
    sameEveryRun: true,
    run: () => record,
    notes: {
      concessions: ['gives back the record it is scored against'],
      setToMatchPace: [],
      eventsGiven: ['every event of the record']
    }
  };
}
