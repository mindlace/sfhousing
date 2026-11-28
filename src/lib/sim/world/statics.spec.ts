import { expect, it } from 'vitest';
import { parcelRankOf } from './input/build';
import { applyPolicies, baseZoning } from './input/policy';
import { staticsOf } from './statics';
import { miniFzpInput } from './test/mini';

it('builds Statics from the loaded input', () => {
  const input = miniFzpInput();
  const s = staticsOf(input);
  expect(s.parcelId).toBe(input.parcels.id);
  expect(s.rank).toEqual(parcelRankOf(input.parcels.id));
  expect(s.projects).toBe(input.projects);
  expect(s.asOf).toBe(input.asOf);
  expect(s.districtMaxStories).toBe(input.districtMaxStories);
});

it("holds the dataset's Local Program column, never a view's", () => {
  const input = miniFzpInput();
  expect(staticsOf(input).localProgram).toBe(input.parcels.localProgram);
  expect(input.parcels.localProgram.some((v) => v === 1)).toBe(true);
  // the old-zoning view's column is all 0; the statics keep the dataset's
  const view = applyPolicies([baseZoning], input);
  expect(view.parcels.localProgram.every((v) => v === 0)).toBe(true);
  expect(staticsOf(input).localProgram).not.toBe(view.parcels.localProgram);
});
