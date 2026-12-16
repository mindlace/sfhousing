import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../test/fixture';
import { readListRules, readSiteFile, recordDate } from './load';

const rules = readListRules(repoRoot);

describe('what the reading list reads', () => {
  it("reads the record's date from the evidence manifest's retrieval day", () => {
    const dir = mkdtempSync(join(tmpdir(), 'list-record-'));
    try {
      mkdirSync(join(dir, 'evidence'));
      writeFileSync(
        join(dir, 'evidence', 'manifest.json'),
        JSON.stringify({
          form: 2,
          key: 'k',
          sources: [],
          inputs: {
            step: 'evidence',
            form: 2,
            files: [],
            sources: [{ id: 'datasf-permits-newcon', files: [], retrievedDay: '2026-12-04' }]
          }
        })
      );
      expect(recordDate(dir, rules)).toBe('2026-12-04');
      expect(() => recordDate(dir, { ...rules, recordDateSource: 'nothing' })).toThrow(/nothing/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads no site file where there is none, and refuses one that does not parse', () => {
    const dir = mkdtempSync(join(tmpdir(), 'list-site-'));
    try {
      expect(readSiteFile(dir, '0001001')).toBeNull();
      writeFileSync(join(dir, '0001001.json'), '{"site": "0001001"}');
      expect(() => readSiteFile(dir, '0001001')).toThrow(/0001001\.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
