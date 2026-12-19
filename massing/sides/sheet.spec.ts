import { describe, expect, it } from 'vitest';
import type { Population, RealBuilding } from '../population/types';
import {
  boxMassing,
  buildingOn,
  cornerLot,
  curvedLot,
  fallbackLot,
  flagLot,
  lotOf,
  populationOf,
  rowLot,
  syntheticPopulation,
  throughLot,
  type FixtureLot
} from '../test/fixtures';
import { SIDES, labelSides } from './label';
import { patternOf } from './patterns';
import {
  SHEET_LOTS,
  labelsDigest,
  parseSidesReading,
  sheetLots,
  sideSheetHtml,
  sidesReport,
  type SidesSheet
} from './sheet';

/** Many row lots, 14 of each other pattern; groups 0 to 4 and the four bands in turn. */
function mixedPopulation(): Population {
  const buildings: RealBuilding[] = [];
  const add = (
    kind: string,
    make: () => FixtureLot | ReturnType<typeof fallbackLot>,
    n: number
  ) => {
    for (let k = 0; k < n; k++) {
      const id = `${kind}-${k}`;
      const made = make();
      const lot = 'frame' in made ? { ...made, id, outlineId: id } : lotOf({ ...made, id }, 0);
      const building = buildingOn(lot, boxMassing());
      buildings.push({
        ...building,
        id,
        group: (buildings.length % 5) as 0 | 1 | 2 | 3 | 4,
        band: (buildings.length % 4) as 0 | 1 | 2 | 3
      });
    }
  };
  add('row', rowLot, 150);
  add('corner', cornerLot, 25);
  add('through', throughLot, 25);
  add('curved', curvedLot, 25);
  add('flag', flagLot, 25);
  add('fallback', fallbackLot, 25);
  return populationOf(buildings);
}

describe('sheetLots', () => {
  it('gives 60 lots of groups 1 to 4, never group 0', () => {
    const pop = mixedPopulation();
    const byId = new Map(pop.buildings.map((b) => [b.id, b]));
    const lots = sheetLots(pop, 0);
    expect(lots).toHaveLength(SHEET_LOTS);
    expect(new Set(lots.map((l) => l.lotId)).size).toBe(SHEET_LOTS);
    expect(lots.every((l) => byId.get(l.lotId)!.group !== 0)).toBe(true);
    for (const lot of lots)
      expect(patternOf(labelSides(byId.get(lot.lotId)!.lot))).toBe(lot.pattern);
  });

  it('over-samples the corner, through, curved, flag and fallback lots, up to 10 each', () => {
    const lots = sheetLots(mixedPopulation(), 0);
    const count = (pattern: string) => lots.filter((l) => l.pattern === pattern).length;
    for (const pattern of ['corner', 'through', 'curved', 'flag', 'fallback'])
      expect(count(pattern)).toBe(10);
    expect(count('mid-block')).toBe(10);
  });

  it('spreads the mid-block fill over the four size bands', () => {
    const pop = mixedPopulation();
    const byId = new Map(pop.buildings.map((b) => [b.id, b]));
    const lots = sheetLots(pop, 3).filter((l) => l.pattern === 'mid-block');
    const bands = new Set(lots.map((l) => byId.get(l.lotId)!.band));
    expect(bands.size).toBe(4);
  });

  it('gives the same lots for the same seed and other lots for another', () => {
    const pop = mixedPopulation();
    expect(sheetLots(pop, 1)).toEqual(sheetLots(pop, 1));
    expect(sheetLots(pop, 1).map((l) => l.lotId)).not.toEqual(
      sheetLots(pop, 2).map((l) => l.lotId)
    );
  });

  it('gives every lot of groups 1 to 4 when there are fewer than 60', () => {
    const pop = syntheticPopulation(30);
    const expected = pop.buildings.filter((b) => b.group !== 0).length;
    expect(expected).toBeLessThan(SHEET_LOTS);
    expect(sheetLots(pop, 0)).toHaveLength(expected);
  });
});

describe('sideSheetHtml', () => {
  it('names every side once with its label, the lot and its pattern, and draws no building', () => {
    const l = labelSides(lotOf(cornerLot()));
    const html = sideSheetHtml(l, [
      [
        [-20, -30],
        [-5, -30],
        [-5, -5],
        [-20, -5]
      ]
    ]);
    expect(l.sides.length).toBeGreaterThan(2);
    for (const side of l.sides) {
      const named = `S${side.index + 1} ${side.label}<`;
      expect(html.split(named)).toHaveLength(2);
    }
    expect(html).toContain(l.lot.id);
    expect(html).toContain('corner');
    expect(html).toContain('not north-up');
    expect(html).not.toMatch(/building/i);
    expect(html).toContain('#e3e3e3');
  });

  it('says so when the longest side stands for the street', () => {
    const l = labelSides(fallbackLot());
    expect(sideSheetHtml(l, [])).toContain('longest side stands for the street');
  });
});

const SHEET: SidesSheet = {
  made: '2026-12-18',
  seed: 0,
  rules: SIDES,
  lots: Array.from({ length: 5 }, (_, k) => ({
    lotId: `L${k}`,
    pattern: k < 2 ? ('corner' as const) : ('mid-block' as const),
    sides: ['street', 'side', 'rear', 'side']
  }))
};
const READING = (lines: string[]) => lines.join('\n');
const OK_ALL = ['lot-1: ok', 'lot-2: ok', 'lot-3: ok', 'lot-4: ok', 'lot-5: ok'];

describe('parseSidesReading', () => {
  it('reads ok lines, wrong lines with their corrections and note', () => {
    const lines = [...OK_ALL];
    lines[1] = 'lot-2: wrong S2=rear, S4=street the lane is a street';
    const reading = parseSidesReading(READING(lines), SHEET);
    expect(reading).toHaveLength(5);
    expect(reading[0]).toEqual({ lot: 'lot-1', wrong: [], note: '' });
    expect(reading[1]).toEqual({
      lot: 'lot-2',
      wrong: [
        { side: 2, label: 'rear' },
        { side: 4, label: 'street' }
      ],
      note: 'the lane is a street'
    });
  });

  it('refuses a missing lot, naming it', () => {
    expect(() => parseSidesReading(READING(OK_ALL.slice(0, 4)), SHEET)).toThrow(/lot-5/);
  });

  it('refuses a lot given twice, naming it', () => {
    expect(() => parseSidesReading(READING([...OK_ALL, 'lot-3: ok']), SHEET)).toThrow(
      /lot-3 is given more than once/
    );
  });

  it('refuses an unknown label, naming the lot', () => {
    const lines = [...OK_ALL];
    lines[2] = 'lot-3: wrong S1=front';
    expect(() => parseSidesReading(READING(lines), SHEET)).toThrow(/lot-3.*front/);
  });

  it('refuses a side index the lot lacks, naming the lot', () => {
    const lines = [...OK_ALL];
    lines[3] = 'lot-4: wrong S5=side';
    expect(() => parseSidesReading(READING(lines), SHEET)).toThrow(/lot-4 has no side S5/);
  });

  it('refuses a lot the sheet lacks and a line that is not a reading', () => {
    expect(() => parseSidesReading(READING([...OK_ALL, 'lot-6: ok']), SHEET)).toThrow(/lot-6/);
    expect(() => parseSidesReading(READING([...OK_ALL, 'hello']), SHEET)).toThrow(/not a reading/);
  });
});

describe('sidesReport', () => {
  const wrongLines = (count: number) =>
    OK_ALL.map((line, k) => (k < count ? `lot-${k + 1}: wrong S1=side note ${k}` : line));

  it('says PASS with 3 lots wrong and counts by pattern', () => {
    const report = sidesReport(SHEET, parseSidesReading(READING(wrongLines(3)), SHEET));
    expect(report).toMatch(/\bPASS\b/);
    expect(report).not.toMatch(/FAIL/);
    expect(report).toContain('lots by pattern: corner 2, mid-block 3');
    expect(report).toContain('wrong by pattern: corner 2, mid-block 1');
    expect(report).toContain('3 of 5 lots wrong');
  });

  it('says FAIL with 4 lots wrong', () => {
    const report = sidesReport(SHEET, parseSidesReading(READING(wrongLines(4)), SHEET));
    expect(report).toMatch(/\bFAIL\b/);
    expect(report).not.toMatch(/PASS/);
  });
});

describe('reading refusals and report text', () => {
  it('refuses a correction equal to the sheet’s own label, naming lot and side', () => {
    const lines = [...OK_ALL];
    lines[1] = 'lot-2: wrong S3=rear';
    expect(() => parseSidesReading(lines.join('\n'), SHEET)).toThrow(/lot-2: S3 is rear/);
  });

  it('strips control characters from a note in the report', () => {
    const reading = [
      { lot: 'lot-1', wrong: [{ side: 1, label: 'side' as const }], note: 'a\u001b[31mred\u0007' },
      ...OK_ALL.slice(1).map((_, k) => ({ lot: `lot-${k + 2}`, wrong: [], note: '' }))
    ];
    const report = sidesReport(SHEET, reading);
    // eslint-disable-next-line no-control-regex
    expect(/[\u0000-\u0008\u000b-\u001f\u007f]/.test(report)).toBe(false);
    expect(report).toContain('a [31mred');
  });
});

describe('labelsDigest', () => {
  it('is the same for the same labels and differs when a label or id changes', () => {
    expect(labelsDigest(SHEET.lots)).toBe(labelsDigest(structuredClone(SHEET.lots)));
    const other = structuredClone(SHEET.lots);
    other[0].sides[0] = 'side';
    expect(labelsDigest(other)).not.toBe(labelsDigest(SHEET.lots));
    expect(labelsDigest(SHEET.lots)).toMatch(/^[0-9a-f]{64}$/);
  });
});
