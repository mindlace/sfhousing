import { describe, expect, it } from 'vitest';
import { SteadyZoom, ZOOM_DRIFT_MAX } from './steady-zoom';

describe('SteadyZoom', () => {
  it('holds through a hill’s drift and follows a real zoom', () => {
    const s = new SteadyZoom(15);
    expect([15.05, 14.97, 15.14].map((z) => s.note(z, false))).toEqual([15, 15, 15]);
    expect(s.note(15.1, true)).toBe(15.1);
    s.take(15.02);
    expect(s.value).toBe(15.02);
    expect(s.note(15.4, false)).toBe(15.4);
  });

  it('follows from ZOOM_DRIFT_MAX off, either way', () => {
    expect(ZOOM_DRIFT_MAX).toBe(0.25);
    const s = new SteadyZoom(15);
    expect(s.note(14.76, false)).toBe(15);
    expect(s.note(14.75, false)).toBe(14.75);
    expect(s.note(15, false)).toBe(15);
  });
});
