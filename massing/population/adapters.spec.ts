import { describe, expect, it } from 'vitest';
import { area } from '../geom/rings';
import { rect } from '../test/fixtures';
import { besideLot } from './adapters';

describe('neighbours beside a lot', () => {
  it('keeps a lot under a container lot from being its own neighbour, and keeps the house next door', () => {
    // the lot is 10 × 10 m; the container lot around it carries the lot's own building, the
    // building next door, and a wing 1.5 m past the lot's side (12 m² outside it)
    const lot = [rect(0, 0, 10, 10)];
    const fromContainer = {
      columns: [
        { rings: [rect(1, 1, 9, 9)], topM: 10 },
        { rings: [rect(12, 0, 20, 10)], topM: 12 },
        { rings: [rect(5, 1, 11.5, 9)], topM: 6 }
      ]
    };
    const beside = besideLot(fromContainer, lot);
    expect(beside.columns.map((c) => c.topM)).toEqual([12]);
    expect(area(beside.columns[0].rings)).toBeCloseTo(80, 6);
  });

  it('cuts a neighbour back to what stands outside the lot', () => {
    const lot = [rect(0, 0, 10, 10)];
    const beside = besideLot({ columns: [{ rings: [rect(6, 0, 30, 10)], topM: 9 }] }, lot);
    expect(beside.columns).toHaveLength(1);
    expect(area(beside.columns[0].rings)).toBeCloseTo(200, 6);
  });
});
