import { describe, expect, it } from 'vitest';
import { frameFromFront, fromFrame, toFrame, type Pt, type Ring } from './frame';

const deg = Math.PI / 180;

/** Turn by `angle` about the origin, then move by (dx, dy): a lot as EPSG:7131 would hold it. */
const place = (ring: Ring, angle: number, dx: number, dy: number): Ring =>
  ring.map(([x, y]) => [
    dx + x * Math.cos(angle) - y * Math.sin(angle),
    dy + x * Math.sin(angle) + y * Math.cos(angle)
  ]);

const signedArea = (ring: Ring): number => {
  let twice = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[(i + 1) % ring.length];
    twice += ax * by - bx * ay;
  }
  return twice / 2;
};

describe('the street frame', () => {
  // A 7.6 × 30.5 m row lot turned 37° and moved to (6,000, 2,000): not axis-aligned in 7131.
  const local: Ring = [
    [0, 0],
    [7.6, 0],
    [7.6, 30.5],
    [0, 30.5]
  ];
  const outer = place(local, 37 * deg, 6000, 2000);

  it('frames a lot so the front edge lies on y = 0 and the lot on y >= 0', () => {
    const frame = frameFromFront(outer, 0);
    const framed = outer.map((p) => toFrame(frame, p));
    // edge 0 runs outer[0] → outer[1], 7.6 m long, and lands on y = 0 from x = 0 to 7.6
    expect(framed[0][1]).toBeCloseTo(0, 9);
    expect(framed[1][1]).toBeCloseTo(0, 9);
    expect(Math.abs(framed[1][0] - framed[0][0])).toBeCloseTo(7.6, 9);
    for (const [x, y] of framed) {
      expect(x).toBeGreaterThanOrEqual(-1e-9);
      expect(y).toBeGreaterThanOrEqual(-1e-9);
    }
    // the rear corners sit 30.5 m into the lot; the far side at x = 7.6
    expect(Math.max(...framed.map((p) => p[1]))).toBeCloseTo(30.5, 9);
    expect(Math.max(...framed.map((p) => p[0]))).toBeCloseTo(7.6, 9);
    // a turn, never a mirror: the area keeps its sign and size (231.8 m²)
    expect(signedArea(framed)).toBeCloseTo(231.8, 6);
  });

  it('takes v into the lot whichever way the ring runs', () => {
    // reversed, edge 0 runs outer[3] → outer[2]: the rear, 7.6 m, with the lot 30.5 m in from it
    const clockwise = [...outer].reverse();
    const frame = frameFromFront(clockwise, 0);
    const framed = clockwise.map((p) => toFrame(frame, p));
    expect(framed[0][1]).toBeCloseTo(0, 9);
    expect(framed[1][1]).toBeCloseTo(0, 9);
    expect(Math.abs(framed[1][0] - framed[0][0])).toBeCloseTo(7.6, 9);
    expect(Math.max(...framed.map((p) => p[1]))).toBeCloseTo(30.5, 9);
    expect(Math.min(...framed.map((p) => p[1]))).toBeCloseTo(0, 9);
    expect(signedArea(framed)).toBeCloseTo(-231.8, 6); // still clockwise: no mirror
  });

  it('frames the rear edge as the front when asked', () => {
    const frame = frameFromFront(outer, 2);
    const framed = outer.map((p) => toFrame(frame, p));
    expect(framed[2][1]).toBeCloseTo(0, 9);
    expect(framed[3][1]).toBeCloseTo(0, 9);
    expect(framed[0][1]).toBeCloseTo(30.5, 9);
  });

  it('goes to the frame and back', () => {
    const frame = frameFromFront(outer, 1);
    const p: Pt = [6012.345, 2007.89];
    const back = fromFrame(frame, toFrame(frame, p));
    expect(back[0]).toBeCloseTo(p[0], 9);
    expect(back[1]).toBeCloseTo(p[1], 9);
    expect(Math.hypot(frame.u[0], frame.u[1])).toBeCloseTo(1, 12);
    expect(frame.u[0] * frame.v[0] + frame.u[1] * frame.v[1]).toBeCloseTo(0, 12);
  });

  it('skips a repeated point on the front edge', () => {
    const repeated: Ring = [outer[0], outer[0], outer[1], outer[2], outer[3]];
    const frame = frameFromFront(repeated, 0);
    const framed = outer.map((p) => toFrame(frame, p));
    expect(framed[0][1]).toBeCloseTo(0, 9);
    expect(framed[1][1]).toBeCloseTo(0, 9);
    expect(Math.max(...framed.map((p) => p[1]))).toBeCloseTo(30.5, 9);
  });
});
