import { describe, expect, it } from 'vitest';
import { VERDICTS } from '../effect-audit-verdicts';
import {
  auditExit,
  auditOf,
  type AuditProject,
  type AuditRun,
  type AuditRuns
} from './effect-audit';

describe('effect audit stubs', () => {
  it('auditOf and auditExit throw; VERDICTS is empty', () => {
    const run: AuditRun = {
      projects: [],
      series: { net: [], funded: [], affordable: [], waiting: [] }
    };
    const p: AuditProject = {
      id: 'x',
      first: 0,
      homes: 10,
      existing: 2,
      stories: null,
      type: null,
      kind: 'market',
      funded: false,
      construction: null,
      completed: null
    };
    expect(p.existing).toBe(2);
    const runs: AuditRuns = {
      dataset: 'fixture-0',
      asOf: 0,
      comparison: run,
      subjects: [],
      allOff: [],
      drops: [],
      keptFalls: []
    };
    expect(() => auditOf(runs)).toThrow('not implemented: auditOf');
    expect(() => auditExit([], VERDICTS, 'fixture-0')).toThrow('not implemented: auditExit');
    expect(VERDICTS).toEqual([]);
  });
});
