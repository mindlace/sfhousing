import { describe, expect, it, vi } from 'vitest';
import type { GroundGrid } from '$lib/data/ground-codec';
import { createMapGround } from '../ground/map-ground';
import type { StagedBuild } from './city';
import { Draping, FrameShare } from './draping';

const FILES = { terrain: 't', ground: 'g' };
const grid = (dm = 0): GroundGrid => ({ x0: 0, y0: 0, width: 1, height: 1, dm: Int16Array.of(dm) });
type Lids = { name: string };

/** A Draping of builds of `units` steps of `unitMs` each, on frames the test runs. */
function rig(units = 3, unitMs = 10, share = new FrameShare()) {
  const frames: (() => void)[] = [];
  const begun: string[] = [];
  const steps: string[] = [];
  const onshown = vi.fn();
  let nowMs = 0;
  let stallMs = 0;
  const d = new Draping<Lids, string>(
    (src, g): StagedBuild<string> => {
      const name = `${src.name}@${g.dm[0]}`;
      begun.push(name);
      let left = units;
      return {
        step: () => {
          steps.push(name);
          if (src.name === 'bad') throw new Error('cannot drape');
          nowMs += unitMs + stallMs;
          stallMs = 0;
          return --left <= 0;
        },
        result: () => name
      };
    },
    onshown,
    share,
    {
      raf: (fn) => frames.push(fn),
      caf: (id) => (frames[id - 1] = () => {}),
      now: () => nowMs
    }
  );
  let ran = 0;
  const frame = () => frames[ran++]?.();
  const settle = () => {
    while (ran < frames.length) frame();
  };
  /** The next step takes that much longer. */
  const stall = (ms: number) => (stallMs = ms);
  return { d, begun, steps, onshown, frame, settle, stall };
}

describe('Draping', () => {
  const ready = (dm = 0) => {
    const ground = createMapGround(FILES);
    ground.arrive(grid(dm));
    return ground;
  };

  it('shows nothing until the first set is whole, one step a frame', () => {
    const { d, steps, onshown, frame } = rig();
    const a = { name: 'a' };
    d.want(a, ready());
    expect(d.shown).toBeNull();
    frame();
    frame();
    expect(steps).toHaveLength(2);
    expect(d.shown).toBeNull();
    expect(onshown).not.toHaveBeenCalled();
    frame();
    expect(d.shown).toMatchObject({ src: a, value: 'a@0' });
    expect(onshown).toHaveBeenCalledTimes(1);
  });

  it('fills its share of a frame with steps, and goes on filling it after a slow one', () => {
    const { d, steps, frame } = rig(100, 1);
    d.want({ name: 'a' }, ready());
    frame();
    expect(steps).toHaveLength(6);
    frame();
    expect(steps).toHaveLength(12);
    const slow = rig(100, 1);
    slow.d.want({ name: 'a' }, ready());
    slow.stall(20);
    slow.frame();
    expect(slow.steps).toHaveLength(1);
    slow.frame();
    expect(slow.steps).toHaveLength(7);
  });

  it('drapes once however often the same set is asked for', () => {
    const { d, begun, settle } = rig();
    const [a, ground] = [{ name: 'a' }, ready()];
    for (let i = 0; i < 3; i++) d.want(a, ground);
    settle();
    const { shown } = d;
    for (let i = 0; i < 3; i++) d.want(a, ground);
    settle();
    expect(begun).toEqual(['a@0']);
    expect(d.shown).toBe(shown);
  });

  it('keeps the old set until the new one is whole', () => {
    const { d, frame, settle } = rig();
    const ground = ready();
    d.want({ name: 'a' }, ground);
    settle();
    d.want({ name: 'b' }, ground);
    frame();
    frame();
    expect(d.shown?.value).toBe('a@0');
    frame();
    expect(d.shown?.value).toBe('b@0');
  });

  it('shows the one under way, then the newest that waits', () => {
    const { d, begun, onshown, frame, settle } = rig();
    const ground = ready();
    d.want({ name: 'a' }, ground);
    settle();
    d.want({ name: 'b' }, ground);
    frame();
    d.want({ name: 'c' }, ground);
    d.want({ name: 'd' }, ground);
    frame();
    frame();
    expect(d.shown?.value).toBe('b@0');
    settle();
    expect(d.shown?.value).toBe('d@0');
    expect(begun).toEqual(['a@0', 'b@0', 'd@0']);
    expect(onshown).toHaveBeenCalledTimes(3);
  });

  it('keeps showing newer sets when they come faster than a build', () => {
    const { d, frame, settle } = rig();
    const ground = ready();
    const seen = new Set<string>();
    for (let i = 0; i < 12; i++) {
      d.want({ name: `s${i}` }, ground);
      frame();
      if (d.shown) seen.add(d.shown.value!);
    }
    expect([...seen]).toEqual(['s0@0', 's2@0', 's5@0', 's8@0']);
    settle();
    expect(d.shown?.value).toBe('s11@0');
  });

  it('drops the others when the set shown is asked for again', () => {
    const { d, steps, frame, settle } = rig();
    const [a, ground] = [{ name: 'a' }, ready()];
    d.want(a, ground);
    settle();
    d.want({ name: 'b' }, ground);
    frame();
    d.want({ name: 'c' }, ground);
    d.want(a, ground);
    const before = steps.length;
    settle();
    expect(steps).toHaveLength(before);
    expect(d.shown?.value).toBe('a@0');
  });

  it('lets the one that waits go when the one under way is asked for again', () => {
    const { d, begun, frame, settle } = rig();
    const [a, ground] = [{ name: 'a' }, ready()];
    d.want(a, ground);
    frame();
    d.want({ name: 'b' }, ground);
    d.want(a, ground);
    settle();
    expect(d.shown?.value).toBe('a@0');
    expect(begun).toEqual(['a@0']);
  });

  it('drops the one under way and the one that waits at once for a new grid, a flat map, no set or a stop', () => {
    const [b, c] = [{ name: 'b' }, { name: 'c' }];
    const ends: [string, (d: Draping<Lids, string>) => void, string[], string | undefined][] = [
      ['a new grid', (d) => d.want(c, ready(7)), ['b@0', 'c@7'], 'c@7'],
      ['a flat map', (d) => d.want(c, null), ['b@0'], undefined],
      ['no set', (d) => d.want(null, ready()), ['b@0'], undefined],
      ['a stop', (d) => d.stop(), ['b@0'], undefined]
    ];
    for (const [what, end, begunWant, value] of ends) {
      const { d, begun, steps, frame, settle } = rig();
      const ground = ready();
      d.want(b, ground);
      frame();
      d.want(c, ground);
      end(d);
      settle();
      expect(begun, what).toEqual(begunWant);
      expect(
        steps.filter((name) => name === 'b@0'),
        what
      ).toHaveLength(1);
      expect(d.shown?.value ?? undefined, what).toBe(value);
    }
  });

  it('goes on after a build that throws: to the one that waits, or the same set again', () => {
    const { d, begun, frame, settle } = rig();
    const [bad, ground] = [{ name: 'bad' }, ready()];
    d.want(bad, ground);
    expect(frame).toThrow('cannot drape');
    d.want(bad, ground);
    d.want({ name: 'b' }, ground);
    expect(frame).toThrow('cannot drape');
    settle();
    expect(begun).toEqual(['bad@0', 'bad@0', 'b@0']);
    expect(d.shown?.value).toBe('b@0');
  });

  it('shares its part of a frame with the others at work', () => {
    const share = new FrameShare();
    const [lids, city] = [rig(6, 1, share), rig(100, 1, share)];
    const ground = ready();
    lids.d.want({ name: 'a' }, ground);
    city.d.want({ name: 'a' }, ground);
    for (const { frame } of [lids, city, lids, city]) frame();
    expect(lids.steps).toHaveLength(6);
    // three beside the lids; all six once they are done, in that same frame
    expect(city.steps).toHaveLength(3 + 6);
    city.frame();
    expect(city.steps).toHaveLength(3 + 6 + 6);
    city.d.stop();
    lids.d.want({ name: 'b' }, ground);
    lids.frame();
    expect(lids.steps).toHaveLength(6 + 6);
  });

  it('drapes again on a new grid, keeping the old one until then', () => {
    const { d, begun, settle } = rig();
    const a = { name: 'a' };
    d.want(a, ready(0));
    settle();
    d.want(a, ready(7));
    expect(d.shown?.value).toBe('a@0');
    settle();
    expect(d.shown?.value).toBe('a@7');
    expect(begun).toEqual(['a@0', 'a@7']);
  });

  it('waits for the ground, then drapes once', () => {
    const { d, begun, settle } = rig();
    const [a, ground] = [{ name: 'a' }, createMapGround(FILES)];
    d.want(a, ground);
    settle();
    expect(d.shown).toBeNull();
    ground.arrive(grid());
    d.want(a, ground);
    settle();
    expect(d.shown?.value).toBe('a@0');
    expect(begun).toEqual(['a@0']);
  });

  it('shows the set as it is, at once, on a flat map and on one that turns flat', () => {
    const { d, begun, settle } = rig();
    const [a, b] = [{ name: 'a' }, { name: 'b' }];
    d.want(a, null);
    expect(d.shown).toEqual({ src: a, grid: null, value: null });
    const flat = d.shown;
    d.want(a, createMapGround(null));
    expect(d.shown).toBe(flat);
    const ground = ready();
    d.want(a, ground);
    expect(d.shown).toBe(flat);
    settle();
    d.want(b, ground);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    ground.fail('lost');
    d.want(b, ground);
    expect(d.shown).toEqual({ src: b, grid: null, value: null });
    settle();
    expect(d.shown).toEqual({ src: b, grid: null, value: null });
    expect(begun).toEqual(['a@0', 'b@0']);
    vi.restoreAllMocks();
  });

  it('clears with no set, and stops', () => {
    const { d, steps, settle } = rig();
    const ground = ready();
    d.want({ name: 'a' }, ground);
    settle();
    d.want(null, ground);
    expect(d.shown).toBeNull();
    d.want({ name: 'b' }, ground);
    d.stop();
    const before = steps.length;
    settle();
    expect(steps).toHaveLength(before);
    expect(d.shown).toBeNull();
  });
});
