import { expect, it } from 'vitest';
import { affordableBuilding, affordableUpTo } from './affordable';
import { DueList, planCtx } from './due';
import { emptyWorld } from './columns';
import { staticsOf } from './statics';
import { miniInput } from './test/mini';
import { oneFrame, frameOf } from './test/timeline';
import {
  BACKING_CITY,
  BACKING_NONE,
  BACKING_OWN,
  FIN_AWARDED,
  FIN_BUILDING,
  FIN_COMMITTED,
  FIN_NONE,
  FIN_SEEKING,
  type AffordableStart,
  type StepCtx
} from './types';
import { withMoney } from './world';

it('the constants have the values E1 gives', () => {
  expect([BACKING_NONE, BACKING_CITY, BACKING_OWN]).toEqual([0, 1, 2]);
  expect([FIN_NONE, FIN_SEEKING, FIN_COMMITTED, FIN_AWARDED, FIN_BUILDING]).toEqual([
    0, 1, 2, 3, 4
  ]);
});

it('the affordable building stubs throw', () => {
  const ctx = {} as StepCtx;
  expect(() => affordableBuilding(ctx, 0)).toThrow('not implemented: affordableBuilding');
  expect(() => affordableUpTo(ctx, 0, 10)).toThrow('not implemented: affordableUpTo');
});

it('withMoney is a stub', () => {
  expect(() => withMoney(null)).toThrow('not implemented: withMoney');
});

it('the planning context refuses an affordable start and a release', () => {
  const input = miniInput();
  const statics = staticsOf(input);
  const timeline = oneFrame(frameOf(input));
  const ctx = planCtx(emptyWorld(0), new DueList(10), statics, timeline, 1);
  const start: AffordableStart = {
    backing: BACKING_CITY,
    view: ctx.frame.view,
    f: 0,
    units: 1,
    stories: 1
  };
  expect(() => ctx.startAffordable(0, ctx.firstDay, start)).toThrow(
    'not implemented: startAffordable'
  );
  expect(() => ctx.release(0, ctx.firstDay)).toThrow('not implemented: release');
});
