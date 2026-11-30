// The calibration step's affordable inputs: the rounds file, the CTCAC text and the accepted cases.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseRoundsFile } from '../../enrichment/rounds-schema';
import { BuildError } from '../../lib/build-error';
import { ACCEPTED, ROUNDS_JSON } from '../../lib/fzp-cal/rounds';
import { CTCAC_AWARDS_CSV } from '../../sources/ctcac';
import { FIXTURE_CTCAC_CSV, readRoundsInput } from '../../steps/calibration';

const parsed = (path: string) => parseRoundsFile(JSON.parse(readFileSync(path, 'utf8')), path);

describe('readRoundsInput', () => {
  it('fixture: the fixture rounds, its CTCAC text and its accepted cases', () => {
    const r = readRoundsInput('fixture');
    expect(r.file).toEqual(parsed(ROUNDS_JSON.fixture));
    expect(r.ctcac).toBe(readFileSync(FIXTURE_CTCAC_CSV, 'utf8'));
    expect(r.accepted).toBe(ACCEPTED.fixture);
  });

  it('live: the live rounds, the committed CTCAC text and the live accepted cases', () => {
    const r = readRoundsInput('live');
    expect(r.file).toEqual(parsed(ROUNDS_JSON.live));
    expect(r.ctcac).toBe(readFileSync(CTCAC_AWARDS_CSV, 'utf8'));
    expect(r.accepted).toBe(ACCEPTED.live);
  });

  it('the fixture CTCAC path is the mini enrichment csv', () => {
    expect(FIXTURE_CTCAC_CSV).toMatch(/fixtures\/mini\/enrichment\/ctcac-sf-awards\.csv$/);
  });

  it('a JSON syntax error is a BuildError naming the path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rounds-'));
    const bad = join(dir, 'rounds.json');
    writeFileSync(bad, '{ nope');
    const saved = ROUNDS_JSON.fixture;
    ROUNDS_JSON.fixture = bad;
    try {
      expect(() => readRoundsInput('fixture')).toThrow(BuildError);
      expect(() => readRoundsInput('fixture')).toThrow(bad);
    } finally {
      ROUNDS_JSON.fixture = saved;
    }
  });
});
