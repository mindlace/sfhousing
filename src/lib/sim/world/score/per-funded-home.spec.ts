import { expect, it } from 'vitest';
import type { Money } from './finance';
import { perFundedHome } from './finance';

it('perFundedHome is a stub', () => {
  expect(() => perFundedHome({} as Money, 0, 'all')).toThrow('not implemented: perFundedHome');
});
