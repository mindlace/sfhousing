import { describe, expect, it } from 'vitest';
import { guesses, roadZ, SIZES } from './bay-bridge-west-sizes';

describe("the table of sizes of the Bay Bridge's western span", () => {
  it('every size says where it comes from', () => {
    for (const [name, group] of Object.entries(SIZES)) {
      expect(['scan', 'drawing', 'decks', 'fit', 'guess'], name).toContain(group.source);
      expect(group.from, name).not.toBe('');
    }
  });

  it('the road is where BB has it', () => {
    // BB "Roads against the deck lines"
    const scan: [x: number, z: number][] = [
      [-1700, 46.4],
      [-1450, 53.8],
      [-1084, 64.8],
      [-748, 73.7],
      [-379, 78.3],
      [0, 79.3],
      [379, 78.3],
      [748, 73.5],
      [1084, 64.7],
      [1435, 54.2],
      [1570, 52.3]
    ];
    for (const [x, z] of scan) expect(Math.abs(roadZ(x) - z), `x ${x}`).toBeLessThan(0.1);
  });

  it('the road bends smoothly, in 40 to 60 rows', () => {
    const { rows } = SIZES.road;
    expect(rows.length).toBeGreaterThanOrEqual(40);
    expect(rows.length).toBeLessThanOrEqual(60);
    expect(rows.every(([x], i) => i === 0 || x > rows[i - 1][0])).toBe(true);
    const slopes = rows.slice(1).map(([x, z], i) => (z - rows[i][1]) / (x - rows[i][0]));
    const bends = slopes.slice(1).map((slope, i) => Math.abs(slope - slopes[i]));
    expect(Math.max(...bends)).toBeLessThan(0.01);
  });

  it('names its guesses', () => {
    expect(guesses()).toEqual([
      'legDepthAtBend',
      'bracingUnseen',
      'cableCoverFoot',
      'w4EndsUnseen'
    ]);
  });
});
