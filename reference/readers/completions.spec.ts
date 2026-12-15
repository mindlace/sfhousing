import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixtureInput } from '../test/fixture';
import { housingProductionReader, unitCompletionsReader } from './completions';

const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, '../test/fixtures', name), 'utf8');
const run = (reader: typeof housingProductionReader, body: string) =>
  reader.read(fixtureInput(reader.id, [{ name: 'p.json', body }]));
const completions = () => run(unitCompletionsReader, fixture('datasf-unit-completions.json'));
const production = () => run(housingProductionReader, fixture('datasf-housing-production.json'));

describe('unitCompletionsReader', () => {
  it('keeps a certificate dated 2002 for a 2015 permit as the source gives it', async () => {
    const c = (await completions()).claims.find((x) => x.about.id === '201511021443');
    expect(c).toMatchObject({
      about: { type: 'permit', id: '201511021443' },
      event: 'certificate',
      when: { day: '2002-04-01' },
      implausible: null,
      measure: 'permit-desk',
      values: { documentType: 'Initial TCO' },
      figures: { homes: 127 }
    });
  });

  it('keeps every certificate of a permit as its own claim', async () => {
    const r = await completions();
    expect(r.rows).toBe(3);
    const c = r.claims.filter((x) => x.about.id === '201404304554');
    expect(c.map((x) => [x.when, x.figures.homes])).toEqual([
      [{ day: '2018-01-11' }, 68],
      [{ day: '2019-02-13' }, 16]
    ]);
    expect(new Set(c.map((x) => x.id)).size).toBe(2);
  });

  it('counts a row with no permit as skipped', async () => {
    const rows = JSON.parse(fixture('datasf-unit-completions.json')) as Record<string, string>[];
    const r = await run(
      unitCompletionsReader,
      JSON.stringify([{ ...rows[0], building_permit_application: ' ' }])
    );
    expect(r.skipped).toEqual({ 'no-id': 1 });
    expect(r.claims).toEqual([]);
  });
});

describe('housingProductionReader', () => {
  it('reads a named building the City did not permit', async () => {
    const c = (await production()).claims.filter((x) => x.about.id === 'Academe 198');
    expect(c.find((x) => x.event === 'completed')).toMatchObject({
      about: { type: 'building', id: 'Academe 198' },
      when: { day: '2023-08-15' },
      values: { bpa: 'Academe 198', form: '1' },
      figures: { netHomes: 657, affordableHomes: 0 },
      measure: 'housing-production'
    });
    expect(c.find((x) => x.event === 'link')?.link).toEqual({ type: 'lot', id: '0348009' });
  });

  it('keeps the affordable part listed apart as its own claim about the same permit', async () => {
    const c = (await production()).claims.filter(
      (x) => x.event === 'completed' && x.about.id === '201412234418'
    );
    expect(c.map((x) => [x.values.bpa, x.figures.netHomes])).toEqual([
      ['201412234418', 466],
      ['201412234418_100%', 80]
    ]);
    expect(c.every((x) => x.about.type === 'permit')).toBe(true);
    expect(c[0].figures).toMatchObject({ veryLow: 70, affordableHomes: 70, extremelyLow: 0 });
  });

  it('reads the Presidio row as a building, form 3', async () => {
    const c = (await production()).claims.find((x) => x.about.id === '1801Wedemeyer');
    expect(c).toMatchObject({
      about: { type: 'building', id: '1801Wedemeyer' },
      event: 'completed',
      when: { day: '2010-06-30' },
      values: { form: '3' },
      figures: { netHomes: 154 }
    });
  });

  it('counts a row with no bpa as skipped', async () => {
    const rows = JSON.parse(fixture('datasf-housing-production.json')) as Record<string, string>[];
    const r = await run(housingProductionReader, JSON.stringify([{ ...rows[0], bpa: '' }]));
    expect(r.skipped).toEqual({ 'no-id': 1 });
    expect(r.claims).toEqual([]);
  });
});
