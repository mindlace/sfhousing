import { describe, expect, it } from 'vitest';
import { HEADLINE, HOMES_STAGE, homes, homesLine } from './copy';

describe('one home, not "1 homes"', () => {
  it('counts homes in the singular for one', () => {
    expect(homes(1)).toBe('1 home');
    expect(homes(0)).toBe('0 homes');
    expect(homes(1204)).toBe('1,204 homes');
  });

  it('the headline', () => {
    expect(HEADLINE.completed(1)).toBe('1 home completed in the last 12 months');
    expect(HEADLINE.completed(2)).toBe('2 homes completed in the last 12 months');
  });

  it("every line of the panel's homes", () => {
    expect(homesLine(HOMES_STAGE.underWay, 1)).toBe('Under way: 1 home');
    expect(homesLine(HOMES_STAGE.completed, 1, true)).toBe('Completed: 1 home, more not recorded');
    expect(homesLine(HOMES_STAGE.stalled, 1, false, 'Aug 2023')).toBe(
      'Stalled: 1 home, since Aug 2023'
    );
    expect(homesLine(HOMES_STAGE.removed, 3)).toBe('Removed: 3 homes');
  });
});
