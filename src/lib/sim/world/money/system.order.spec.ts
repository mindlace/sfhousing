// The money system's month with each piece replaced by a recorder (spec Tests: "The order of the
// eight steps"). The context is built by hand with no pools, since the pools module is mocked.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyWorld } from '../columns';
import type { StepCtx, WorldEvent } from '../types';
import { createMoneySystem } from './system';
import { arrive, initPools, moneyOnEvent } from './pools';
import { asOf, ctxOf, frameWith, handFinance, sink, statics } from './test/hand';
import { recordingCtx, waitingRow } from './test/system';
import { monthFirstDay } from '../months';

const calls = vi.hoisted(() => [] as string[]);

vi.mock('./own', async (orig) => ({
  ...(await orig<typeof import('./own')>()),
  startOwn: vi.fn(() => void calls.push('startOwn'))
}));
vi.mock('./city', async (orig) => ({
  ...(await orig<typeof import('./city')>()),
  holdSiteCall: vi.fn(() => void calls.push('holdSiteCall')),
  lendPredevelopment: vi.fn(() => void calls.push('lendPredevelopment')),
  settleGaps: vi.fn(() => void calls.push('settleGaps')),
  commitGaps: vi.fn(() => void calls.push('commitGaps'))
}));
vi.mock('./rounds', async (orig) => ({
  ...(await orig<typeof import('./rounds')>()),
  holdRounds: vi.fn((_ctx: StepCtx, closes: boolean) => void calls.push(`holdRounds:${closes}`))
}));
vi.mock('./pools', async (orig) => ({
  ...(await orig<typeof import('./pools')>()),
  initPools: vi.fn(() => void calls.push('initPools')),
  arrive: vi.fn(() => void calls.push('arrive')),
  moneyOnEvent: vi.fn(() => void calls.push('moneyOnEvent'))
}));

const MONTH = 4;

/** An empty world holding one row released this month, its ctx logging 'release' into `calls`. */
function setup() {
  const world = emptyWorld(0);
  const frame = frameWith(handFinance());
  const s = sink();
  const first = monthFirstDay(asOf, MONTH);
  const row = waitingRow(world, { issued: first - 40, closing: first + 9 });
  const rec = recordingCtx(ctxOf(world, frame, s.out, MONTH));
  const release = rec.ctx.release;
  const ctx: StepCtx = {
    ...rec.ctx,
    release(r, day) {
      calls.push('release');
      release(r, day);
    }
  };
  return { world, frame, out: s.out, row, ctx, released: rec.released };
}

beforeEach(() => {
  calls.length = 0;
  vi.clearAllMocks();
});

describe('createMoneySystem with recorders', () => {
  it('month runs the eight steps in order', () => {
    const { ctx, row, released } = setup();
    createMoneySystem().month(ctx);
    expect(calls).toEqual([
      'startOwn',
      'holdSiteCall',
      'lendPredevelopment',
      'holdRounds:false',
      'holdRounds:true',
      'settleGaps',
      'commitGaps',
      'release'
    ]);
    expect(released).toEqual([{ row, day: ctx.firstDay + 9 }]);
  });

  it('create, moneyIn and onProjectEvent are initPools, arrive and moneyOnEvent', () => {
    const { world, frame, out, ctx, row } = setup();
    const system = createMoneySystem();
    const e: WorldEvent = { kind: 'start', row, day: ctx.firstDay };
    system.create(world, statics, frame, out);
    system.moneyIn(ctx);
    system.onProjectEvent(ctx, e);
    expect(calls).toEqual(['initPools', 'arrive', 'moneyOnEvent']);
    expect(vi.mocked(initPools).mock.calls).toEqual([[world, statics, frame, out]]);
    expect(vi.mocked(initPools).mock.calls[0][3]).toBe(out);
    expect(vi.mocked(arrive).mock.calls).toEqual([[ctx]]);
    expect(vi.mocked(arrive).mock.calls[0][0]).toBe(ctx);
    expect(vi.mocked(moneyOnEvent).mock.calls).toEqual([[ctx, e]]);
    expect(vi.mocked(moneyOnEvent).mock.calls[0][1]).toBe(e);
  });
});
