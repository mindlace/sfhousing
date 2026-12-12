import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixtureInput } from '../test/fixture';
import { housingProductionReader } from './completions';
import { permitsReader } from './permits';

const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, '../test/fixtures', name), 'utf8');

/** Two readers' rows for one old-form permit, 9005216S (3009 Baker St), side by side. */
async function both() {
  const permits = permitsReader('datasf-permits-newcon');
  const p = await permits.read(
    fixtureInput(permits.id, [{ name: 'p.json', body: fixture('joins-permits-9005216S.json') }])
  );
  const h = await housingProductionReader.read(
    fixtureInput(housingProductionReader.id, [
      { name: 'p.json', body: fixture('joins-housing-production-9005216S.json') }
    ])
  );
  return { permit: p.claims, production: h.claims };
}

describe('two readers on one permit', () => {
  it('give Housing Production and the permit row the same subject', async () => {
    const { permit, production } = await both();
    const completed = production.find((c) => c.event === 'completed');
    const status = permit.find((c) => c.event === 'status');
    expect(status?.about).toEqual({ type: 'permit', id: '9005216S' });
    expect(completed?.about).toEqual(status?.about);
  });

  it("give a permit's block and lot and Housing Production's blocklot the same lot", async () => {
    const { permit, production } = await both();
    const lotsOf = (cs: typeof permit) =>
      cs.filter((c) => c.event === 'link' && c.link?.type === 'lot').map((c) => c.link);
    expect(lotsOf(production)).toEqual([{ type: 'lot', id: '0933032' }]);
    expect(lotsOf(permit)).toContainEqual(lotsOf(production)[0]);
  });
});
