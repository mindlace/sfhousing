import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DESKTOP_SET, grepOf, PHONE_SET } from '../e2e/helpers/signoff-set';

const E2E = resolve(import.meta.dirname, '../e2e');

describe.each([
  ['desktop', DESKTOP_SET],
  ['phone', PHONE_SET]
])('the %s set of signoff', (_, set) => {
  it.each(Object.entries(set))('%s: each of its tests is there, once', (file, titles) => {
    const text = readFileSync(`${E2E}/${file}.spec.ts`, 'utf8');
    expect(text).toMatch(/\btest\(/);
    for (const title of titles === 'all' ? [] : titles) {
      const starts = [`'`, '"', '`'].map((quote) => text.split(`test(${quote}${title}`).length - 1);
      expect(Math.max(...starts), title).toBe(1);
    }
  });
});

it('picks a test by its file and the start of its title', () => {
  const grep = grepOf({ sim: ['a rule (1 km)'], targets: 'all' });
  for (const picked of [
    'chromium sim.spec.ts a rule (1 km) refills',
    'chromium sim.spec.ts on a phone a rule (1 km)',
    'mobile targets.spec.ts targets at 375 px Paint'
  ])
    expect(grep.test(picked), picked).toBe(true);
  for (const left of [
    'chromium fzp-sim.spec.ts a rule (1 km) refills',
    'chromium sim.spec.ts another rule',
    'chromium sim-share.spec.ts a rule (1 km)'
  ])
    expect(grep.test(left), left).toBe(false);
});
