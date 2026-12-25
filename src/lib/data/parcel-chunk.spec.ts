import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeParcelChunk, encodeParcelChunk } from './parcel-chunk';

const fixture = readFileSync(
  new URL('../../../e2e/fixtures/data/fixture-0/parcels/50_25.json', import.meta.url),
  'utf8'
);
const recs = decodeParcelChunk(fixture).slice(0, 3);

describe('parcel chunk and the version name', () => {
  it('round-trips without a version name', () => {
    const text = encodeParcelChunk(null, '50_25', recs);
    expect(text).not.toContain('datasetVersion');
    expect(JSON.parse(text).cellId).toBe('50_25');
    expect(decodeParcelChunk(text)).toEqual(recs);
  });

  it('still reads the form with a name', () => {
    const { datasetVersion, count } = JSON.parse(fixture);
    expect(datasetVersion).toBe('fixture-0');
    expect(decodeParcelChunk(fixture)).toHaveLength(count);
  });
});
