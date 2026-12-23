import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeParcelChunk } from '$lib/data/parcel-chunk';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import hand from './fixtures/hand.json';
import handPanel from './fixtures/hand-panel.json';
import { HISTORY_FORM, parseHistoryFile, parsePanelBucket, ringOf } from './file';

const fixtureParcels = join(import.meta.dirname, '../../../e2e/fixtures/data/fixture-0/parcels');

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** A deep copy of the hand file to break. */
function handCopy(): Any {
  return structuredClone(hand) as Any;
}

function thingOf(file: Any, projectId: string, index = 0): Any {
  return file.record.projects.find((p: { id: string }) => p.id === projectId).things[index];
}

describe('the page file', () => {
  it('parses the hand-built file', () => {
    const file = parseHistoryFile(hand);
    expect(file.record.form).toBe(HISTORY_FORM);
    expect(file.record.rulerStart).toBe('2005-01-01');
    const kinds = new Set(file.record.projects.flatMap((p) => p.things.map((t) => t.kind)));
    expect([...kinds].sort()).toEqual(['alteration', 'building', 'case', 'demolition']);
    const named = file.record.projects.find((p) => p.id === 'month-only-image');
    const building = named?.things[0];
    expect(building?.kind === 'building' && building.images[0].by).toEqual({ month: '2017-02' });
  });

  it('names only lots that are in fixture-0 chunks, each with a shape', () => {
    const fixtureLots = new Set(
      ['50_25', '51_25'].flatMap((cell) =>
        decodeParcelChunk(readFileSync(join(fixtureParcels, `${cell}.json`), 'utf8')).map(
          (r) => r.id
        )
      )
    );
    const file = parseHistoryFile(hand);
    const named = new Set([
      ...file.record.projects.flatMap((p) => p.things.flatMap((t) => t.lots)),
      ...file.record.lots.map((l) => l.lot)
    ]);
    expect([...named].filter((lot) => !fixtureLots.has(lot))).toEqual([]);
    expect([...named].filter((lot) => !(lot in file.shapes.lots))).toEqual([]);
  });

  it('refuses a file of another form, naming form', () => {
    const file = handCopy();
    file.record.form = 2;
    expect(() => parseHistoryFile(file)).toThrow(/record\.form/);
  });

  it('refuses an unknown thing kind, naming its path', () => {
    const file = handCopy();
    thingOf(file, 'stalled-slab').kind = 'garage';
    const index = file.record.projects.findIndex((p: { id: string }) => p.id === 'stalled-slab');
    expect(() => parseHistoryFile(file)).toThrow(`record.projects[${index}].things[0].kind`);
  });

  it('refuses an unknown key, naming its path', () => {
    const file = handCopy();
    thingOf(file, 'stalled-slab').floorsBuilt = 3;
    expect(() => parseHistoryFile(file)).toThrow(/things\[0\].*floorsBuilt/);
  });

  it('refuses a day that is not on the calendar, naming its path', () => {
    const file = handCopy();
    thingOf(file, 'stalled-floors').workBegan = '2019-02-30';
    expect(() => parseHistoryFile(file)).toThrow(/things\[0\]\.workBegan/);
    const month = handCopy();
    thingOf(month, 'month-only-image').images[0].by = { month: '2017-13' };
    expect(() => parseHistoryFile(month)).toThrow(/images\[0\]\.by\.month/);
  });

  it('refuses a recorded time with two of day, month and year', () => {
    const file = handCopy();
    thingOf(file, 'month-only-image').images[0].by = { month: '2017-02', year: 2017 };
    expect(() => parseHistoryFile(file)).toThrow(/images\[0\]\.by/);
  });

  it('refuses an outlives entry naming no building, or no demolition (R85)', () => {
    const good = handCopy();
    good.shapes.outlives = { 'permit:200603060035': ['permit:201403100010'] };
    expect(parseHistoryFile(good).shapes.outlives).toEqual(good.shapes.outlives);
    const noBuilding = handCopy();
    noBuilding.shapes.outlives = { 'permit:201403100010': ['permit:201403100010'] };
    expect(() => parseHistoryFile(noBuilding)).toThrow(/shapes\.outlives.*names no building thing/);
    const noDemolition = handCopy();
    noDemolition.shapes.outlives = { 'permit:200603060035': ['permit:200603060035'] };
    expect(() => parseHistoryFile(noDemolition)).toThrow(
      /shapes\.outlives.*permit:200603060035 is no demolition/
    );
  });

  it("takes a lot's twins, refusing one that is a lot of the file or another lot's twin (W3)", () => {
    const good = handCopy();
    const [first, second] = Object.keys(good.shapes.lots);
    good.shapes.lots[first].twins = ['9999001'];
    expect(parseHistoryFile(good).shapes.lots[first].twins).toEqual(['9999001']);
    const ownLot = handCopy();
    ownLot.shapes.lots[first].twins = [second];
    expect(() => parseHistoryFile(ownLot)).toThrow(/twins.*is a lot of the file/);
    const twice = handCopy();
    twice.shapes.lots[first].twins = ['9999001'];
    twice.shapes.lots[second].twins = ['9999001'];
    expect(() => parseHistoryFile(twice)).toThrow(/twins.*twin of two lots/);
  });

  it("takes a copied shape's stored ground, and reads a file without it", () => {
    const shapeBy = (file: Any, by: string): Any =>
      Object.values<Any>(file.shapes.buildings).find((s) => s.by === by)!;
    const older = handCopy();
    for (const s of Object.values<Any>(older.shapes.buildings))
      for (const p of s.parts) delete p.ground;
    const read = parseHistoryFile(older);
    expect(shapeBy(read, 'survey').parts[0]).not.toHaveProperty('ground');

    const newer = structuredClone(older);
    shapeBy(newer, 'survey').parts[0].ground = [82.4, 79.1];
    expect(shapeBy(parseHistoryFile(newer), 'survey').parts[0].ground).toEqual([82.4, 79.1]);
    // Both or none, and never on a shape that was made.
    const half = structuredClone(older);
    shapeBy(half, 'survey').parts[0].ground = [82.4];
    expect(() => parseHistoryFile(half)).toThrow(/parts\[0\]\.ground/);
    for (const by of ['generator', 'lot']) {
      const made = structuredClone(older);
      shapeBy(made, by).parts[0].ground = [82.4, 79.1];
      expect(() => parseHistoryFile(made)).toThrow(/parts\[0\]\.ground: .*not copied/);
    }
  });

  it('refuses a thing filed under another project, and a repeated thing id', () => {
    const wrong = handCopy();
    thingOf(wrong, 'stalled-slab').project = 'stalled-floors';
    expect(() => parseHistoryFile(wrong)).toThrow(/things\[0\]\.project/);
    const twice = handCopy();
    thingOf(twice, 'stalled-slab').id = thingOf(twice, 'stalled-floors').id;
    expect(() => parseHistoryFile(twice)).toThrow(/things\[0\]\.id/);
  });

  it('refuses a building delivered after its first certificate with a day, naming the path', () => {
    const file = handCopy();
    const index = file.record.projects.findIndex(
      (p: { id: string }) => p.id === 'short-certificates-silent'
    );
    // Certificates 2024-06-03 and 2024-11-18: delivered on the first is held, later is refused.
    thingOf(file, 'short-certificates-silent').delivered = '2024-06-04';
    expect(() => parseHistoryFile(file)).toThrow(
      `record.projects[${index}].things[0].delivered: later than the first certificate, 2024-06-03`
    );
    // An undated certificate holds nothing back.
    const undated = handCopy();
    thingOf(undated, 'short-certificates-silent').certificates[0].day = null;
    thingOf(undated, 'short-certificates-silent').delivered = '2024-11-18';
    expect(parseHistoryFile(undated).record.projects[index].things[0]).toMatchObject({
      delivered: '2024-11-18'
    });
  });

  it('ringOf decodes delta decimetres around the anchor to within 0.1 m', () => {
    const anchor: [number, number] = [-122.41933, 37.76014];
    // Offsets in metres: (-5, -15), (5, -15), (5.04, 15.06), (-5, 15).
    const encoded = [-50, -150, 100, 0, 0, 301, -100, -1];
    const ring = ringOf(encoded, anchor);
    const metres = ring.map(([lng, lat]) => [
      (lng - anchor[0]) * M_PER_DEG_LNG,
      (lat - anchor[1]) * M_PER_DEG_LAT
    ]);
    const want = [
      [-5, -15],
      [5, -15],
      [5.04, 15.06],
      [-5, 15]
    ];
    expect(metres).toHaveLength(want.length);
    metres.forEach(([x, y], i) => {
      expect(Math.abs(x - want[i][0])).toBeLessThanOrEqual(0.1);
      expect(Math.abs(y - want[i][1])).toBeLessThanOrEqual(0.1);
    });
    expect(() => ringOf([1, 2, 3], anchor)).toThrow();
  });

  it('parses a panel bucket', () => {
    const bucket = parsePanelBucket(handPanel);
    const file = parseHistoryFile(hand);
    for (const project of file.record.projects) {
      const ids = (bucket[project.id] ?? []).map((t) => t.id).sort();
      expect(ids).toEqual(project.things.map((t) => t.id).sort());
    }
    const sources = Object.values(bucket).flatMap((things) =>
      things.flatMap((t) => t.events.flatMap((e) => e.sources))
    );
    expect(sources.some((s) => s.link?.startsWith('https://'))).toBe(true);
    const broken = structuredClone(handPanel) as Any;
    broken['stalled-slab'][0].events[0].when = { day: '2019-02-30' };
    expect(() => parsePanelBucket(broken)).toThrow(/stalled-slab.*when\.day/);
  });
});
