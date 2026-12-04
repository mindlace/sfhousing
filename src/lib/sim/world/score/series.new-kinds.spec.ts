// The series takes the money event kinds ('ready', 'round', 'committed') for a non-master row
// without throwing or changing its rows (ruling contracts-7).
import { beforeAll, describe, expect, it } from 'vitest';
import type { SimInput } from '$lib/sim/world/input/types';
import { staticsOf, type Statics } from '../statics';
import { fixtureInput } from '../test/cities.node';
import { Recorder, horizonMonth, runWorld } from '../test/run';
import { frameOf, oneFrame } from '../test/timeline';
import { ORIGIN_SIM, type WorldEvent } from '../types';
import { createWorldSeries } from './series';
import { testStatics } from './test/feed';

let input: SimInput;
let statics: Statics;
beforeAll(async () => {
  input = await fixtureInput();
  statics = staticsOf(input);
});

describe('WorldSeries and the money event kinds', () => {
  it('the series takes ready, round and committed for a non-master row without throwing', () => {
    const W = horizonMonth(input.asOf);
    const s = testStatics(input, W);
    const rec = new Recorder();
    const w = runWorld(statics, oneFrame(frameOf(input)), 1, W, rec);
    const events = rec.events as (WorldEvent & { month: number })[];
    const feed = (extra: boolean) => {
      const series = createWorldSeries(s);
      let injected = 0;
      for (let m = 0; m <= W; m++) {
        for (const e of events) {
          if (e.month !== m) continue;
          series.add(e, w, statics);
          if (
            extra &&
            injected < 3 &&
            e.kind === 'enter' &&
            w.projects.origin[e.row] === ORIGIN_SIM
          ) {
            const row = e.row;
            const day = e.day;
            const kinds: WorldEvent[] = [
              { kind: 'ready', row, day },
              { kind: 'round', row, day, pool: 'test', won: true },
              { kind: 'committed', row, day, dollars: 1000 }
            ];
            series.add(kinds[injected], w, statics);
            injected++;
          }
        }
        if (m > 0) series.stepped(m);
      }
      if (extra) expect(injected).toBe(3);
      return series.rows(0, s.lastIndex);
    };
    const without = feed(false);
    expect(() => feed(true)).not.toThrow();
    expect(feed(true)).toEqual(without);
  });
});
