import { describe, expect, it } from 'vitest';
import type { Ring } from '../geom/frame';
import { rect } from '../test/fixtures';
import { chooseFront, frameLot, ParcelIndex, streetSides } from './street';

/** Somewhere in EPSG:7131, so nothing depends on the origin. */
const X = 1830000;
const Y = 640000;
const at = (x0: number, y0: number, x1: number, y1: number): Ring =>
  rect(X + x0, Y + y0, X + x1, Y + y1);

describe('street sides', () => {
  it('finds the street side of a row lot between two neighbours and both of a corner lot', () => {
    // a 7.6 × 30.5 m row lot, the street below y = 0; lots left, right and behind
    const row = at(0, 0, 7.6, 30.5);
    const left = at(-7.6, 0, 0, 30.5);
    const right = at(7.6, 0, 15.2, 30.5);
    const behind = at(-7.6, 30.5, 15.2, 61);
    expect(streetSides(row, [[left], [right], [behind]])).toEqual([true, false, false, false]);

    // a corner lot: streets below and to the left, lots to the right and behind
    const corner = at(0, 0, 50, 60);
    const east = at(50, 0, 80, 60);
    const north = at(0, 60, 80, 90);
    expect(streetSides(corner, [[east], [north]])).toEqual([true, false, false, true]);
  });

  it('reads a side as a street at two of its three places, not one', () => {
    const lot = at(0, 0, 30, 20);
    // a lot across the front covering 0 to 18 m: the 20% and 50% places are built over
    const across = at(0, -20, 18, 0);
    expect(streetSides(lot, [[across]])[0]).toBe(false);
    // covering 0 to 9 m: only the 20% place is built over, the side stays a street
    const narrow = at(0, -20, 9, 0);
    expect(streetSides(lot, [[narrow]])[0]).toBe(true);
  });

  it('wants both 2.5 m and 5 m outside clear', () => {
    const lot = at(0, 0, 30, 20);
    // a lot starting 4 m out: 2.5 m is clear, 5 m is not
    const beyond = at(-10, -40, 40, -4);
    expect(streetSides(lot, [[beyond]])[0]).toBe(false);
  });

  it('reads either winding', () => {
    const row = at(0, 0, 7.6, 30.5);
    const clockwise = [...row].reverse();
    const neighbours = [
      [at(-7.6, 0, 0, 30.5)],
      [at(7.6, 0, 15.2, 30.5)],
      [at(-7.6, 30.5, 15.2, 61)]
    ];
    // reversed, the front is the side from point 2 to point 3
    expect(streetSides(clockwise, neighbours)).toEqual([false, false, true, false]);
  });
});

describe('the front', () => {
  it('fronts a corner lot on the direction with the most street', () => {
    // 50 m of street below, 60 m to the left: the left side is the front
    expect(chooseFront(at(0, 0, 50, 60), [true, false, false, true])).toEqual({
      edge: 3,
      fallback: false
    });
  });

  it('adds up the street sides that face one way', () => {
    // the front is two sides facing down, 20 + 25 m, against one of 40 m to the left
    const notched: Ring = [
      [X, Y],
      [X + 20, Y],
      [X + 20, Y + 1],
      [X + 45, Y + 1],
      [X + 45, Y + 40],
      [X, Y + 40]
    ];
    const front = chooseFront(notched, [true, false, true, false, false, true]);
    expect(front).toEqual({ edge: 2, fallback: false });
  });

  it('keeps a lot with no street side and fronts it on its longest side', () => {
    const landlocked = at(0, 0, 10, 30);
    const longest = 1; // the 30 m sides are 1 and 3; the first wins
    expect(chooseFront(landlocked, [false, false, false, false])).toEqual({
      edge: longest,
      fallback: true
    });
  });

  it('marks the fallback front a street side and turns the lot to face it', () => {
    const landlocked = at(0, 0, 10, 30);
    const ring = (x0: number, y0: number, x1: number, y1: number) => [[at(x0, y0, x1, y1)]];
    const index = new ParcelIndex([
      { id: 'w', polygons: ring(-10, -10, 0, 40) },
      { id: 'e', polygons: ring(10, -10, 20, 40) },
      { id: 's', polygons: ring(0, -10, 10, 0) },
      { id: 'n', polygons: ring(0, 30, 10, 40) },
      { id: 'lot', polygons: [[landlocked]] }
    ]);
    const framed = frameLot('lot', [[landlocked]], index);
    expect(framed.frameFallback).toBe(true);
    expect(framed.streetSides).toEqual([false, true, false, false]);
    // fronted on its 30 m side: 30 m along the front, 10 m deep, at the frame's origin
    const xs = framed.outer.map((p) => p[0]);
    const ys = framed.outer.map((p) => p[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(30, 6);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(10, 6);
    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(Math.min(...ys)).toBeCloseTo(0, 6);
    expect(framed.areaM2).toBeCloseTo(300, 3);
  });

  it('turns a row lot so its street side lies on y = 0', () => {
    const row = at(0, 0, 7.6, 30.5);
    const index = new ParcelIndex([
      { id: 'left', polygons: [[at(-7.6, 0, 0, 30.5)]] },
      { id: 'right', polygons: [[at(7.6, 0, 15.2, 30.5)]] },
      { id: 'behind', polygons: [[at(-7.6, 30.5, 15.2, 61)]] }
    ]);
    const framed = frameLot('row', [[row]], index);
    expect(framed.frameFallback).toBe(false);
    expect(framed.streetSides).toEqual([true, false, false, false]);
    const [a, b] = [framed.outer[0], framed.outer[1]];
    expect(a[1]).toBeCloseTo(0, 6);
    expect(b[1]).toBeCloseTo(0, 6);
    expect(Math.abs(b[0] - a[0])).toBeCloseTo(7.6, 6);
  });
});
