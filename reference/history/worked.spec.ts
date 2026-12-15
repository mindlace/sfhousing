import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readWorked } from '../group/worked';
import { projectHistory, projectOfThing, siteHistory, thingHistory } from './read';
import {
  ACCEPTED_FILE,
  WORKED_HISTORY_DIR,
  acceptedOutcome,
  committedHistory,
  historyFaults,
  readAcceptedDifferences,
  readWorkedHistory,
  type WorkedHistory
} from './worked';

const repoRoot = resolve(import.meta.dirname, '../..');
const dataDir = resolve(repoRoot, 'reference/data');
const readings = readWorkedHistory(repoRoot);
const accepted = readAcceptedDifferences(repoRoot);

const committed = {
  thing: (s: Parameters<typeof thingHistory>[1]) => thingHistory(dataDir, s),
  site: (lot: string) => siteHistory(dataDir, lot),
  project: (s: Parameters<typeof thingHistory>[1]) => {
    const id = projectOfThing(dataDir, s);
    return id === null ? null : projectHistory(dataDir, id);
  }
};

describe('the worked readings of the history', () => {
  it('has one file per reading, each of a case in reference/worked', () => {
    const dir = join(repoRoot, WORKED_HISTORY_DIR);
    const files = existsSync(dir)
      ? readdirSync(dir).filter((n) => n.endsWith('.json') && n !== ACCEPTED_FILE)
      : [];
    const cases = new Set(readWorked(repoRoot).map((c) => c.id));
    expect(readings.length).toBe(files.length);
    expect(readings.filter((w) => !cases.has(w.case)).map((w) => w.case)).toEqual([]);
  });

  it('lists accepted differences only of cases that have a reading', () => {
    const read = new Set(readings.map((w) => w.case));
    expect(accepted.filter((a) => !read.has(a.case)).map((a) => a.case)).toEqual([]);
  });
});

describe.each(readings)('worked case $case', (w: WorkedHistory) => {
  it('holds the days and figures the reader took from the documents, but for its accepted differences', () => {
    committedHistory(dataDir);
    // A fault no accepted difference lists fails, and so does a listed one that no longer occurs.
    expect(acceptedOutcome(w.case, historyFaults(w, committed), accepted)).toEqual({
      unlisted: [],
      stale: []
    });
  });
});
