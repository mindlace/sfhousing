import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readWorked } from '../group/worked';
import { projectHistory, projectOfThing, siteHistory, thingHistory } from './read';
import {
  WORKED_HISTORY_DIR,
  committedHistory,
  historyFaults,
  readWorkedHistory,
  type WorkedHistory
} from './worked';

const repoRoot = resolve(import.meta.dirname, '../..');
const dataDir = resolve(repoRoot, 'reference/data');
const readings = readWorkedHistory(repoRoot);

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
    const files = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.json')) : [];
    const cases = new Set(readWorked(repoRoot).map((c) => c.id));
    expect(readings.length).toBe(files.length);
    expect(readings.filter((w) => !cases.has(w.case)).map((w) => w.case)).toEqual([]);
  });
});

describe.each(readings)('worked case $case', (w: WorkedHistory) => {
  it('holds the days and figures the reader took from the documents', () => {
    committedHistory(dataDir);
    expect(historyFaults(w, committed)).toEqual([]);
  });
});
