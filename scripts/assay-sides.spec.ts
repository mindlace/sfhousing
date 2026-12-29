import { describe, expect, it } from 'vitest';
import { compared, reportOf, sidesOf } from './assay-sides';

const HEAD = 'building\thalf\tside\ttry\tresult\tfaces: [length, [[z0, z1], points]]';
/** A wall 10 m long that was read from z 1.2 to 11.1, so one from z 0 to 12. */
const FACES = '[[10.0, [[[1.2, 6.0], null], [[6.0, 11.1], null]]]]';
const row = (bid: string, result: string, side = '+x') =>
  [bid, 'open', side, '0.0', result, FACES].join('\t');
const answer = (number: string, ...calls: string[]) =>
  [
    `walls by side, m (+ the points stand outside): +x ${number}, -x none, +y none, -y none`,
    ...calls.map((call) => `WALL OFF +x ${call}; x 1.0 to 1.0, y 0.0 to 10.0`)
  ].join('\n');
const READ = 'm: 10.0 m long, z 0.0 to 12.0';
const OTHER = 'm: 4.0 m long, z 0.0 to 12.0';
const OFF = 'line at two or more heights, -0.40 m; roof edge off too';
const RIGHT = 'no narrow line off the wall';

const outcome = (result: string, said: string) =>
  compared(sidesOf([HEAD, row('a', result)].join('\n')), new Map([['a', said]]))[0].outcome;

describe('compared', () => {
  it('holds the number of a call to the number of the reader', () => {
    expect(outcome(OFF, answer('-0.45', `-0.45 ${READ}`))).toBe('called');
    expect(outcome(OFF, answer('+0.40', `+0.40 ${READ}`))).toBe('another number');
    expect(outcome(OFF, answer('-0.90', `-0.90 ${READ}`))).toBe('another number');
    // a reader who gave no number, or who found the wall right, gave none to hold it to
    expect(outcome('off, moved', answer('-0.90', `-0.90 ${READ}`))).toBe('called');
    expect(outcome(RIGHT, answer('-0.90', `-0.90 ${READ}`))).toBe('called');
  });

  it('tells the wall that was read from another', () => {
    expect(outcome(OFF, answer('-0.40', `-0.40 ${OTHER}`))).toBe('another wall');
    expect(outcome(OFF, answer('-0.40 under an eave'))).toBe('under an eave');
    expect(outcome(OFF, answer('+0.02 and -0.40 under an eave'))).toBe('under an eave');
    expect(outcome(OFF, answer('none'))).toBe('none');
    expect(outcome(OFF, answer('-0.05'))).toBe('not called');
  });
});

describe('reportOf', () => {
  // one with the wrong sign, one on another wall, one a false eave, and three right sides, of which
  // one has a call on another wall and one an eave
  const sides = [
    ['a', OFF, answer('+0.90', `+0.90 ${READ}`)],
    ['b', OFF, answer('-0.40', `-0.40 ${OTHER}`)],
    ['c', OFF, answer('-0.40 under an eave')],
    ['d', RIGHT, answer('+0.02', `+0.50 ${OTHER}`)],
    ['e', RIGHT, answer('-0.33 under an eave')],
    ['f', RIGHT, answer('+0.01')]
  ];
  const report = (rows: string[][]) =>
    reportOf(
      sidesOf([HEAD, ...rows.map(([bid, result]) => row(bid, result))].join('\n')),
      new Map(rows.map(([bid, , said]) => [bid, said]))
    );

  it('gives each share strictly and loosely', () => {
    const text = report(sides);
    expect(text).toContain('that wall called, with its number: 0 of 3 (0%)');
    expect(text).toContain('anything told on the side, an eave or another wall too: 3 of 3 (100%)');
    expect(text).toContain('off by the reader, with that number: 0 of 1 (0%)');
    expect(text).toContain('off by the reader, whatever the wall and the number: 2 of 3 (67%)');
  });

  it('lists what is told on the sides that the reader calls right', () => {
    const text = report(sides);
    expect(text).toContain('The reader says right, called on another wall: 1\n  d +x +0.02');
    expect(text).toContain('The reader says right, under an eave: 1\n  e +x -0.33 under an eave');
  });

  it('keeps every call of a side, each with what it is', () => {
    const both = answer('-0.40', `-0.40 ${READ}`, `-0.70 ${READ}`, `+0.50 ${OTHER}`);
    const text = report([['a', RIGHT, both]]);
    expect(text).toContain(`-0.70 ${READ}; x 1.0 to 1.0, y 0.0 to 10.0 (a wall that was read)`);
    expect(text).toContain(`+0.50 ${OTHER}; x 1.0 to 1.0, y 0.0 to 10.0 (another wall)`);
    const off = report([['a', OFF, both]]);
    expect(off).toContain(`-0.70 ${READ}; x 1.0 to 1.0, y 0.0 to 10.0 (another number)`);
  });

  it('lists a side that is told right, with its other calls', () => {
    const both = answer('-0.40', `-0.40 ${READ}`, `+0.50 ${OTHER}`);
    const text = report([['a', OFF, both]]);
    expect(text).toContain('The reader says off, and that wall is called: 1\n  a +x -0.40');
    expect(text).toContain(`+0.50 ${OTHER}; x 1.0 to 1.0, y 0.0 to 10.0 (another wall)`);
  });

  it('gives no share of nothing', () => {
    expect(report([['f', RIGHT, answer('+0.01')]])).not.toContain('NaN');
    expect(report([['f', RIGHT, answer('+0.01')]])).toContain('0 of 0\n');
  });
});
