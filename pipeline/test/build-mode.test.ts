import { describe, expect, it } from 'vitest';
import { buildMode } from '../lib/build-mode';

describe('buildMode', () => {
  it.each([
    ['fixture-0', 'fixture'],
    ['fixture-12', 'fixture'],
    ['2026-12-24-b297e7d6', 'live']
  ])('%s is a %s build', (version, mode) => {
    expect(buildMode(version)).toBe(mode);
  });
});
