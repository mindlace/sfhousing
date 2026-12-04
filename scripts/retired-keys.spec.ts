// The retired calibration keys (affordableRoutes, a pool's lapse and holdYears,
// baselineFunding.roster) are named only by the parser's drop list, the calibration invariant's
// refusal and the tests that pin them. The pattern names the calibration's fields, not the words:
// the project records' inferred lapse is another rule, and the funding file's own roster table is
// a source, not the calibration's key.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');

const RETIRED =
  /\baffordableRoutes\b|\bholdYears\b|\blapse\?:|\blapse: '|\.lapse\b|baselineFunding[^\n]*\.roster\b|\bFundingRoster\b/;

const SKIPPED = new Set(['pipeline/out', 'pipeline/.cache', 'pipeline/test/fixtures/mini/golden']);

const ALLOWED = new Set([
  // the drop list
  'src/lib/timelapse/model.ts',
  // the refusal
  'pipeline/lib/fzp-cal/invariants.ts',
  // the funding file's roster table, a source, not the calibration's key
  'pipeline/enrichment/funding-schema.ts',
  // the tests that pin the drop and the refusal, and this spec
  'src/lib/timelapse/model.test.ts',
  'src/lib/sim/world/money/older-calibration.spec.ts',
  'pipeline/test/fzp-cal/calibration-invariants.test.ts',
  'scripts/retired-keys.spec.ts',
  // tests that pin the compile writing none of the keys (C1) and the funding file refusing its
  // own `lapse` key
  'pipeline/test/fzp-cal/calibrate-affordable.test.ts',
  'pipeline/test/fzp-cal/funding-retired-keys.test.ts',
  'pipeline/test/fzp-cal/funding.test.ts',
  'pipeline/test/fzp-cal/ctcac-funding.test.ts',
  // a comment naming when its pinned figures were re-taken
  'pipeline/test/fzp-cal/start-response.test.ts'
]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (SKIPPED.has(path) || entry.name === 'node_modules') continue;
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|svelte)$/.test(entry.name)) out.push(path);
  }
  return out;
}

describe('the retired calibration keys', () => {
  it("no source file names a retired key but the parser's list and the invariant", () => {
    const files = ['src', 'pipeline', 'scripts'].flatMap(sourceFiles);
    expect(files.length).toBeGreaterThan(100);
    const naming = files.filter(
      (f) => !ALLOWED.has(f) && RETIRED.test(readFileSync(join(root, f), 'utf8'))
    );
    expect(naming).toEqual([]);
  });
});
