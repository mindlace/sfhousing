import { describe, expect, it } from 'vitest';
import { loadInputs } from '../lib/build';
import { thingKey } from '../lib/claim';
import type { Scope } from '../lib/reader';
import { PLANNING_COLUMN } from '../lib/uses';
import { fixtureInput, repoRoot } from '../test/fixture';
import { planningProjectsReader } from './planning';
import { planningFloorAreaReader } from './planning-floor-area';

const HELD = '2015-000453PRJ';
const ID = 'datasf-planning-floor-area';

function run(rows: object[], held: string[] = [HELD]) {
  const scope: Partial<Scope> = { held: new Set(held.map((id) => thingKey({ type: 'case', id }))) };
  return planningFloorAreaReader.read(
    fixtureInput(ID, [{ name: `${ID}.page-000.json`, body: JSON.stringify(rows) }], { scope })
  );
}

describe('planningFloorAreaReader', () => {
  it('is filed by the year of its key and does not widen the permits scope', () => {
    expect(planningFloorAreaReader.id).toBe(ID);
    expect(planningFloorAreaReader.scopes).toBe(false);
    expect(planningFloorAreaReader.split).toBe('key-year');
  });

  it('gives a figure for each column filled, and none for a blank', async () => {
    const r = await run([
      {
        record_id: HELD,
        office_exist: '0',
        office_prop: '49999',
        medical_exist: '',
        change_of_use: 'CHECKED',
        additions: ''
      }
    ]);
    expect(r.rows).toBe(1);
    expect(r.skipped).toEqual({});
    expect(r.claims).toEqual([
      {
        id: expect.any(String),
        origin: 'source',
        about: { type: 'case', id: HELD },
        event: 'status',
        when: null,
        rawWhen: null,
        implausible: null,
        field: 'floor_area',
        figures: { 'floorAreaBefore:office': 0, 'floorAreaAfter:office': 49999 },
        values: { changeOfUse: 'CHECKED' },
        link: null,
        tag: 'floor-area',
        measure: 'planning-cases',
        row: expect.objectContaining({ source: ID, key: HELD })
      }
    ]);
  });

  it('gives every use its own figure, and the flags their names', async () => {
    const columns: Record<string, string> = {};
    Object.values(PLANNING_COLUMN).forEach((stem, i) => {
      columns[`${stem}_exist`] = String(i + 1);
      columns[`${stem}_prop`] = String(i + 11);
    });
    const r = await run([
      {
        record_id: HELD,
        ...columns,
        change_of_use: 'a',
        additions: 'b',
        demolition: 'c',
        new_construction: 'd'
      }
    ]);
    expect(r.claims[0].figures).toEqual(
      Object.fromEntries(
        Object.keys(PLANNING_COLUMN).flatMap((use, i) => [
          [`floorAreaBefore:${use}`, i + 1],
          [`floorAreaAfter:${use}`, i + 11]
        ])
      )
    );
    expect(r.claims[0].values).toEqual({
      changeOfUse: 'a',
      additions: 'b',
      demolition: 'c',
      newConstruction: 'd'
    });
  });

  it('keeps parking on its own figure', async () => {
    const r = await run([{ record_id: HELD, parking_gsf_prop: '1200' }]);
    expect(r.claims[0].figures).toEqual({ 'floorAreaAfter:parking': 1200 });
  });

  it('skips a row with no column filled, and a case nothing holds', async () => {
    const r = await run([
      { record_id: HELD, change_of_use: 'CHECKED', office_prop: ' ' },
      { record_id: '2026-000001PRJ', office_prop: '10' },
      { office_prop: '10' }
    ]);
    expect(r.claims).toEqual([]);
    expect(r.rows).toBe(3);
    expect(r.skipped).toEqual({ 'no-floor-area': 1, 'newer-than-held': 1, 'no-id': 1 });
  });

  it('writes the case id as the Planning reader writes it', async () => {
    const row = { record_id: ' 2015-000453prj ', office_prop: '10' };
    const planning = await planningProjectsReader.read(
      fixtureInput('datasf-planning-projects', [
        { name: 'datasf-planning-projects.page-000.json', body: JSON.stringify([row]) }
      ])
    );
    const r = await run([row]);
    expect(r.skipped).toEqual({});
    expect(r.claims[0].about).toEqual(planning.claims[0].about);
    expect(r.claims[0].row.key).toBe(planning.claims[0].row.key);
    expect(thingKey(r.claims[0].about)).toBe(thingKey(planning.claims[0].about));
  });

  it('asks Planning for every column it reads', () => {
    const spec = loadInputs(repoRoot).catalogue.sources.find((s) => s.id === ID);
    expect(spec?.fetch).toMatchObject({
      dataset: 'qvu5-m3a2',
      where: 'record_id is not null',
      select: [
        'record_id',
        ...[...Object.values(PLANNING_COLUMN), 'parking_gsf'].flatMap((stem) => [
          `${stem}_exist`,
          `${stem}_prop`
        ]),
        'change_of_use',
        'additions',
        'demolition',
        'new_construction'
      ].join(',')
    });
  });
});
