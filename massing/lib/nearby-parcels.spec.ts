import { describe, expect, it } from 'vitest';
import { nearbyParcelsSql } from './nearby-parcels';

describe('nearbyParcelsSql', () => {
  it('inlines the bounds grown by 40 m and leaves the lot out', () => {
    const sql = nearbyParcelsSql('0001001', { minX: 100, minY: 200, maxX: 130, maxY: 240 });
    expect(sql).toContain("id <> '0001001'");
    expect(sql).toContain('ST_MakeEnvelope(60, 160, 170, 280)');
  });

  it('doubles a quote in the id', () => {
    expect(nearbyParcelsSql("a'b", { minX: 0, minY: 0, maxX: 1, maxY: 1 })).toContain("'a''b'");
  });
});
