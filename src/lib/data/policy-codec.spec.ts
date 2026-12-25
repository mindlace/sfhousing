import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { policyTiny } from './fixtures/policy-tiny';
import { scenarioTiny } from './fixtures/scenario-tiny';
import { decodePolicyPayload, encodePolicyPayload, readPolicyParcels } from './policy-codec';
import { readScenarioParcels } from './scenario-codec';

const fzp = (name: string) =>
  new Uint8Array(
    readFileSync(
      new URL(`../../../e2e/fixtures/data/fixture-0/scenarios/fzp/${name}`, import.meta.url)
    )
  );

const tiny = scenarioTiny();

describe('policy file and the version name', () => {
  it('round-trips without a version name', () => {
    const bytes = encodePolicyPayload({ ...policyTiny(tiny), datasetVersion: null });
    expect(new TextDecoder('latin1').decode(bytes)).not.toContain('datasetVersion');
    for (const parcels of [tiny, { ...tiny, datasetVersion: null }]) {
      const d = decodePolicyPayload(bytes, parcels);
      expect(d.datasetVersion).toBeNull();
      expect(encodePolicyPayload(d)).toEqual(bytes);
    }
  });

  it('refuses a nameless file of other lots', () => {
    const bytes = encodePolicyPayload({ ...policyTiny(tiny), datasetVersion: null });
    const other = { ...tiny, id: tiny.id.map((x, i) => (i ? x : x + 'X')) };
    expect(() => decodePolicyPayload(bytes, other)).toThrow(/idsHash/);
  });

  it('still reads the form with a name', async () => {
    const parcels = await readScenarioParcels(fzp('parcels.bin'));
    const d = await readPolicyParcels(fzp('policy.bin'), parcels);
    expect(d.datasetVersion).toBe('fixture-0');
    expect(d.count).toBe(parcels.count);
    const beside = await readPolicyParcels(fzp('policy.bin'), {
      ...parcels,
      datasetVersion: null
    });
    expect(beside.datasetVersion).toBe('fixture-0');
  });
});
