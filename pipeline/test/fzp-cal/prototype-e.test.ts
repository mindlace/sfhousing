import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROTOTYPES } from '../../../src/lib/sim/finance/prototypes';
import { parseCostPartsFile } from '../../enrichment/cost-parts-schema';

describe('prototype E and cost-parts.json', () => {
  it("holds E's cost at the sum of its rows", () => {
    const f = parseCostPartsFile(
      JSON.parse(readFileSync(resolve(__dirname, '../../enrichment/cost-parts.json'), 'utf8')),
      'cost-parts.json'
    );
    const e = f.rows.E;
    expect(e.hardCosts + e.impactFees + e.otherSoftCosts).toBe(PROTOTYPES[4].costPerHome);
    expect(PROTOTYPES[4].costPerHome).toBe(959_700);
  });

  const calOf = (p: string) =>
    JSON.parse(readFileSync(resolve(__dirname, '../..', p), 'utf8')) as {
      choice: {
        prices: {
          value: { anchors: Record<string, { costPerHome: number; valuePerHome: number }> };
        }[];
      };
    };

  it.each([
    ['test/fixtures/mini/golden/scenarios/fzp/calibration.json'],
    ['../e2e/fixtures/data/fixture-0/scenarios/fzp/calibration.json']
  ])("ships E's anchor at 959,700 and 606,700 in %s", (p) => {
    const e = calOf(p).choice.prices[0].value.anchors.E;
    expect(e.costPerHome).toBe(959_700);
    expect(e.valuePerHome).toBe(606_700);
  });
});
