import { describe, expect, it } from 'vitest';
import { isRoundSettingId } from './round-setting-id';

describe('isRoundSettingId', () => {
  it('accepts today-holds', () => {
    expect(isRoundSettingId('today-holds')).toBe(true);
  });

  it.each([
    ['the empty string', ''],
    ['41 characters', 'a'.repeat(41)],
    ['an upper-case letter', 'Crunch'],
    ['a space', 'today holds'],
    ['a non-string', 7]
  ])('refuses %s', (_name, v) => {
    expect(isRoundSettingId(v)).toBe(false);
  });
});
