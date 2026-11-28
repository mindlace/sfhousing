// The calibration step refuses a live build whose CTCAC transcription is not the locked workbook's.
import { describe, expect, it } from 'vitest';
import { BuildError } from '../lib/build-error';
import { checkCtcacLock } from '../steps/calibration';
import { CTCAC_PROJECTS_ID } from '../sources/ctcac';
import type { Lock } from '../lib/lock';

const csv = (sha: string) =>
  `# original sha256=${sha} https://example.org/x.xlsx retrieved=2026-11-01\napplication,year\n`;
const lockWith = (sha: string): Lock =>
  ({ sources: [{ id: CTCAC_PROJECTS_ID, files: [{ sha256: sha }] }] }) as unknown as Lock;
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

describe('the CTCAC lock check in the calibration step', () => {
  it('a live build with a changed workbook throws the sentence', () => {
    expect(() => checkCtcacLock(lockWith(B), csv(A), true)).toThrow(BuildError);
    expect(() => checkCtcacLock(lockWith(B), csv(A), true)).toThrow(/transcribed from workbook/);
  });
  it('a fixture build with the same mismatch does not throw', () => {
    expect(() => checkCtcacLock(lockWith(B), csv(A), false)).not.toThrow();
  });
  it('a matching live build does not throw', () => {
    expect(() => checkCtcacLock(lockWith(A), csv(A), true)).not.toThrow();
  });
});
