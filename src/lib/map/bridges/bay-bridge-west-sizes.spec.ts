import { describe, expect, it } from 'vitest';
import { guesses, roadZ, SIZES } from './bay-bridge-west-sizes';

// The upper road in the published decks.bin (way 23874736 and those joined to it), every point it
// was measured at from X -1772 to 1570: X, then its top, rounded there to 0.1 m.
const DECK_X = [
  -1771.8, -1748.9, -1747.9, -1745.9, -1733.9, -1729.9, -1725.9, -1711.9, -1705.2, -1475.9, -1473.9,
  -1471.9, -1469.9, -1467.9, -1453.9, -1441.9, -1433.9, -1423.9, -1373.9, -1365.9, -1311.9, -1309.9,
  -1301.9, -1269.9, -1267.9, -1265.9, -1135.9, -1131.9, -1129.9, -1125.9, -1121.9, -1119.9, -1079.9,
  -1075.9, -1067.9, -1007.9, -1005.9, -1003.9, -953.9, -949.9, -915.9, -909.9, -843.9, -841.9,
  -807.9, -797.9, -793.9, -697.9, -685.9, -683.9, -681.9, -633.9, -617.9, -559.9, -557.9, -537.9,
  -535.9, -469.9, -467.9, -453.9, -451.9, -449.9, -409.9, -405.9, -389.9, -385.9, -383.9, -361.9,
  -357.9, -299.9, -297.9, -261.9, -259.9, -257.9, -235.9, -201.9, -199.9, -137.9, -125.9, -123.9,
  -119.9, -117.9, -105.9, -55.9, 0.1, 56.1, 58.1, 64.1, 102.1, 120.1, 208.1, 212.1, 328.1, 332.1,
  356.1, 368.1, 372.1, 376.1, 384.1, 386.1, 392.1, 536.1, 588.1, 590.1, 616.1, 620.1, 648.1, 650.1,
  664.1, 680.1, 712.1, 714.1, 822.1, 826.1, 856.1, 906.1, 908.1, 938.1, 944.1, 970.1, 980.1, 984.1,
  986.1, 1020.1, 1024.1, 1032.1, 1036.1, 1038.1, 1070.1, 1072.1, 1082.1, 1090.1, 1094.1, 1098.1,
  1100.1, 1134.1, 1136.1, 1146.1, 1150.1, 1208.1, 1210.1, 1212.1, 1220.1, 1246.1, 1248.1, 1260.1,
  1280.1, 1282.1, 1290.1, 1292.1, 1358.1, 1366.1, 1368.1, 1386.1, 1388.1, 1396.1, 1426.1, 1434.1,
  1436.1, 1444.1, 1480.1, 1488.1, 1490.1, 1492.1, 1498.1, 1500.1, 1506.1, 1508.1, 1569.8
];
const DECK_TOP = [
  44.1, 44.9, 44.9, 45, 45.3, 45.5, 45.6, 46, 46.2, 53.1, 53.1, 53.2, 53.2, 53.3, 53.7, 54, 54.3,
  54.6, 56.1, 56.3, 58, 58, 58.3, 59.3, 59.3, 59.4, 63.2, 63.4, 63.4, 63.5, 63.7, 63.7, 64.9, 65,
  65.2, 67, 67.1, 67.2, 68.7, 68.8, 69.8, 69.9, 71.6, 71.6, 72.4, 72.7, 72.7, 74.6, 74.9, 74.9,
  74.9, 75.7, 75.9, 76.7, 76.7, 77, 77, 77.6, 77.7, 77.8, 77.8, 77.8, 78.1, 78.1, 78.3, 78.3, 78.3,
  78.4, 78.5, 78.8, 78.8, 78.9, 78.9, 78.9, 79, 79.1, 79.2, 79.3, 79.3, 79.3, 79.3, 79.3, 79.3,
  79.3, 79.4, 79.3, 79.3, 79.3, 79.4, 79.4, 79.2, 79.2, 78.7, 78.6, 78.5, 78.4, 78.4, 78.3, 78.3,
  78.3, 78.2, 77, 76.3, 76.3, 75.9, 75.8, 75.3, 75.3, 75.1, 74.8, 74.2, 74.2, 71.9, 71.8, 71.1,
  69.8, 69.7, 68.9, 68.7, 68, 67.7, 67.6, 67.5, 66.5, 66.4, 66.2, 66.1, 66, 65.1, 65, 64.7, 64.5,
  64.4, 64.3, 64.2, 63.2, 63.1, 62.8, 62.7, 61, 60.9, 60.9, 60.6, 59.9, 59.8, 59.5, 58.8, 58.8,
  58.5, 58.5, 56.5, 56.3, 56.2, 55.7, 55.6, 55.4, 54.5, 54.3, 54.2, 54, 53.3, 53.2, 53.2, 53.1,
  53.1, 53.1, 53, 53, 52.3
];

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

  it('the road is within 0.05 of every published point of the deck', () => {
    expect(DECK_X).toHaveLength(DECK_TOP.length);
    const off = DECK_X.map((x, i) => [x, roadZ(x) - DECK_TOP[i]]);
    expect(off.filter(([, by]) => Math.abs(by) > 0.0505)).toEqual([]);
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
      'lowerRoadStrutHalf',
      'cableCoverFoot',
      'w4EndsUnseen',
      'trussTop',
      'w1Strut',
      'steelTowerStruts',
      'steelTowerUnseen',
      'sfFrontUnseen',
      'sfHall',
      'sfCoverFoot',
      'ybHall'
    ]);
  });
});
