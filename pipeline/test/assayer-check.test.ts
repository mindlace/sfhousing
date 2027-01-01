// What `scripts/assay try` holds a shape to before it measures: made shapes with one fault each, on
// the mini fixture's buildings, and the lines that tell of them.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answer, type Checked, type WorkerOptions } from '../assayer/asks';
import { alsoDrawn } from '../assayer/buildings';
import { checkShape } from '../assayer/check';
import { sunkFaces, tellSunk } from '../assayer/under-ground';
import type { Duck } from '../lib/duck';
import {
  formatShapeFile,
  shapeFileName,
  type Point2,
  type Shape,
  type ShapeFile,
  type ShapeSolid
} from '../lib/towers/shape';
import { onLots } from '../lib/towers/faults';
import { shapeMesh } from '../lib/towers/join';
import { siteOf } from '../lib/towers/site';
import { solidMeshes } from '../lib/towers/solids';
import { openCity } from '../steps/towers-building';
import { MINI } from './helpers';
import { drums } from './tower-meshes';

let cityDir: string;
let options: WorkerOptions;
let db: Duck;
beforeAll(async () => {
  cityDir = mkdtempSync(join(tmpdir(), 'sfh-check-'));
  const mini = {
    lockPath: join(MINI, 'sources.lock.json'),
    rawDir: join(MINI, 'raw'),
    byName: true,
    repoRoot: process.cwd(),
    fixture: true
  };
  options = { ...mini, cityDir, keptDir: null };
  db = await openCity(mini, cityDir);
});
afterAll(() => {
  db?.close();
  rmSync(cityDir, { recursive: true, force: true });
});

const box = (...sides: [number, number, number, number, number, number]): ShapeSolid => ({
  name: `box ${sides.join(' ')}`,
  box: sides
});

/** A file of the building, its frame about the building's middle. */
const fileOf = async (bid: string, lots: string[], shape: Shape): Promise<ShapeFile> => ({
  format: 'sfh-shape/2',
  bid,
  lots,
  sources: ['LiDAR'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: (await siteOf(db, bid)).origin, angle: 12.3 },
  shape
});

describe('check', () => {
  const checkOf = async (file: ShapeFile, twice: string[] = []) => {
    const { ok, lines } = await checkShape(db, file, await siteOf(db, file.bid), twice);
    return { ok, out: lines.join('\n') };
  };
  /** The same from the file's text: what the reader refuses is a fault of the shape too. */
  const readAndChecked = async (solids: ShapeSolid[]) => {
    const file = await fileOf('b14', ['3512014'], { solids });
    const [name, text] = [shapeFileName(file), formatShapeFile(file)];
    const asked = await answer(options, db, { kind: 'check', towersDir: cityDir, name, text });
    const { ok, lines } = asked.answer as Checked;
    return { ok, out: lines.join('\n') };
  };
  /** `checkShape` on b14 with the solids, in a frame along its walls. */
  const checked = async (solids: ShapeSolid[], over: Partial<ShapeFile> = {}) =>
    checkOf({ ...(await fileOf('b14', ['3512014'], { solids })), ...over });

  it('passes a sound shape and counts its triangles', async () => {
    const { ok, out } = await checked([box(-3, -3, 0, 3, 3, 20)]);
    expect(ok).toBe(true);
    expect(out).toMatch(/^closed, 12 triangles of at most 25000$/m);
    expect(out).toMatch(/check: ok/);
  });

  it('cuts a model over the lots of what it replaces too, as the build does', async () => {
    const solids = [box(-3, -3, 0, 3, 3, 20), box(-12.5, -9, 0, -3, 9, 7)];
    const made = await fileOf('b14', ['3512014'], { solids });
    const file: ShapeFile = {
      ...made,
      frame: { ...made.frame, angle: 0 },
      replaces: [{ bid: 'b13', alsoOn: ['3512013'] }]
    };
    const site = await siteOf(db, 'b14', ['b13']);
    // the site, which the reviews and the comparisons are held to, has the model's own lots alone
    expect(site.lots.map((lot) => lot.id)).toEqual(['3512014']);
    const { ok, lines } = await checkShape(db, file, site, []);
    expect(ok, lines.join('\n')).toBe(true);
    const { built } = await onLots(db, file, await shapeMesh(file), site);
    if ('fallback' in built) throw new Error(built.why);
    expect([...built.pieces.keys()]).toEqual(['3512013', '3512014']);
    for (const piece of built.pieces.values()) expect(piece.indices.length).toBeGreaterThan(0);
  });

  it('prints the problem of an item, by its path', async () => {
    const group = [{ name: 'slab', box: [0, 0, 5, 1, 1, 5] }];
    const shape = { solids: [{ name: 'bay', group }] };
    const file = await fileOf('b14', ['3512014'], { solids: [] });
    const text = JSON.stringify({ ...file, format: 'sfh-shape/3', shape });
    const name = shapeFileName(file);
    const asked = await answer(options, db, { kind: 'check', towersDir: cityDir, name, text });
    const { ok, lines } = asked.answer as Checked;
    expect(ok).toBe(false);
    expect(lines).toContainEqual(
      expect.stringMatching(/FAULT .*bay \/ slab: the box has no size$/)
    );
  });

  it('says how many solids a version 3 file comes to', async () => {
    const slab = { name: 'slab', box: [-3, -3, 0, 3, 3, 1] };
    const group = [slab, { name: 'post', box: [-1, -1, 1, 1, 1, 2] }];
    const shape = { solids: [{ name: 'floor', group, repeat: { z: { step: 2, count: 7 } } }] };
    const file = await fileOf('b14', ['3512014'], { solids: [] });
    const text = JSON.stringify({ ...file, format: 'sfh-shape/3', shape });
    const name = shapeFileName(file);
    const asked = await answer(options, db, { kind: 'check', towersDir: cityDir, name, text });
    const { ok, lines } = asked.answer as Checked;
    expect(ok, lines.join('\n')).toBe(true);
    expect(lines[0]).toBe('14 solids from 2 entries');
  });

  it('checks a shape with a cut, and tells one that takes nothing', async () => {
    const cutBy = async (box: number[]) => {
      const body = { name: 'body', box: [-3, -3, 0, 3, 3, 20], cut: [{ name: 'court', box }] };
      const file = await fileOf('b14', ['3512014'], { solids: [] });
      const text = JSON.stringify({ ...file, format: 'sfh-shape/3', shape: { solids: [body] } });
      const name = shapeFileName(file);
      const asked = await answer(options, db, { kind: 'check', towersDir: cityDir, name, text });
      return asked.answer as Checked;
    };
    const good = await cutBy([-1, -1, 10, 1, 1, 20.1]);
    expect(good.ok, good.lines.join('\n')).toBe(true);
    expect(good.lines.slice(0, 2)).toEqual([
      '2 solids, 1 of them cut away, from 2 entries',
      expect.stringMatching(/^closed, 28 triangles/)
    ]);
    const { ok, lines } = await cutBy([-1, -1, 30, 1, 1, 40]);
    expect(ok).toBe(false);
    expect(lines).toContain('  FAULT body / court: the cut takes away 0 m3, 0.01 at least');
  });

  it('tells every bad cut at once, those in cutters too, and measures nothing', async () => {
    const told = async (...solids: object[]) => {
      const file = await fileOf('b14', ['3512014'], { solids: [] });
      const text = JSON.stringify({ ...file, format: 'sfh-shape/3', shape: { solids } });
      const name = shapeFileName(file);
      const asked = await answer(options, db, { kind: 'check', towersDir: cityDir, name, text });
      const { ok, lines } = asked.answer as Checked;
      expect(ok).toBe(false);
      expect(lines.join('\n')).not.toMatch(/closed|OPEN/);
      return lines.filter((line) => /FAULT|^check/.test(line));
    };
    const body = (name: string, ...cut: object[]) => ({ name, box: [-3, -3, 0, 3, 3, 20], cut });
    const far = { name: 'far', box: [50, 0, 0, 51, 1, 1] };
    const all = { name: 'all', box: [-4, -4, -1, 4, 4, 21] };
    const top = { name: 'top', box: [-1, -1, 10, 1, 1, 21] };
    const faults = await told(
      body('a', far, top, { ...top, name: 'again' }),
      body('b', all, { ...top, cut: [far] }),
      body('c', top)
    );
    expect(faults).toEqual([
      '  FAULT a / far: the cut takes away 0 m3, 0.01 at least',
      '  FAULT a / again: the cut takes away 0 m3 after the cuts before it, 0.01 at least',
      '  FAULT b / all: the cut leaves nothing',
      '  FAULT b / top / far: the cut takes away 0 m3, 0.01 at least',
      'check: 4 fault(s)'
    ]);
    // the first few copies of a cut, and each other cut all the same
    const row = { ...body('row', far), repeat: { z: { step: 1, count: 9 } } };
    const many = await told(row, ...['p', 'q', 'r', 's', 't'].map((name) => body(name, far)));
    expect(many.map((line) => line.replace(/: the cut .*/, ''))).toEqual([
      ...[1, 2, 3, 4].map((n) => `  FAULT row ${n} / far`),
      '  FAULT 5 more like the last',
      ...['p', 'q', 'r', 's', 't'].map((name) => `  FAULT ${name} / far`),
      'check: 14 fault(s)'
    ]);
  });

  it('notes each solid of a cutter that touches nothing it cuts', async () => {
    const linesOf = async (cut: object[]) => {
      const [body, next] = [
        { name: 'body', box: [-3, -3, 0, 3, 0, 20], cut },
        { name: 'next', box: [-3, 0, 0, 3, 3, 20] }
      ];
      const file = await fileOf('b14', ['3512014'], { solids: [] });
      const shape = { solids: [body, next] };
      const text = JSON.stringify({ ...file, format: 'sfh-shape/3', shape });
      const name = shapeFileName(file);
      const asked = await answer(options, db, { kind: 'check', towersDir: cityDir, name, text });
      const { ok, lines } = asked.answer as Checked;
      expect(ok, lines.join('\n')).toBe(true);
      return lines.filter((line) => /cuts nothing|more like the last/.test(line));
    };
    // the second is in what stands beside the body, which it does not cut
    const slot = { name: 'slot', box: [-1, -3.1, 5, 1, -2, 7], repeat: { y: [0, 4] } };
    expect(await linesOf([slot])).toEqual(['  note  body / slot 2 cuts nothing']);
    // a cut of the cutter's own that misses it
    const pin = { name: 'pin', box: [-1, -3.1, 9, 1, -2, 11] };
    const pinned = { ...slot, repeat: undefined, cut: [{ ...pin, repeat: { z: [-3, 0] } }] };
    expect(await linesOf([pinned])).toEqual(['  note  body / slot / pin 2 cuts nothing']);
    expect(await linesOf([{ ...slot, repeat: { z: [0, 4] } }])).toEqual([]);
    // the first few, and how many more there are
    const many = await linesOf([{ ...slot, repeat: { y: { step: 4, count: 9 } } }]);
    expect(many).toHaveLength(5);
    expect(many.at(-1)).toBe('  note  4 more like the last');
  });

  it('says nothing new of a version 2 file', async () => {
    const { out } = await readAndChecked([box(-3, -3, 0, 3, 3, 20)]);
    expect(out).toMatch(/^closed, 12 triangles/);
    expect(out).not.toMatch(/entr/);
  });

  it('holds a landmark to the limit as it is, with no word on cleaning', async () => {
    const boxes = Array.from({ length: 2100 }, (_, i) => box(-3, -3, 0, 3, 3, 3 + 0.01 * i));
    const landmark = { join: false } as const;
    const { ok, out } = await checked(boxes, landmark);
    expect(ok).toBe(false);
    expect(out).toMatch(/^closed, 25200 triangles of at most 25000$/m);
    expect(out).toMatch(/FAULT 200 triangles over the limit/);
    expect(out).toMatch(/check: 1 fault/);
    expect(out).not.toMatch(/the fewest/);
  });

  it('fails a shape with more curved walls than a mesh keeps', async () => {
    expect((await checked(drums(253))).out).not.toMatch(/curved walls/);
    const { ok, out } = await checked(drums(254));
    expect(ok).toBe(false);
    expect(out).toMatch(/FAULT 254 curved walls, 253 at most/);
  });

  it('fails a file that replaces a building with a file of its own, and that file too', async () => {
    const solids = [box(-3, -3, 0, 3, 3, 20)];
    const b13 = await fileOf('b13', ['3512013'], { solids });
    const b14 = await fileOf('b14', ['3512014'], { solids });
    const replaces = [{ bid: 'b13', alsoOn: ['3512013'] }];
    const files = new Map([
      ['b13', b13],
      ['b14', { ...b14, replaces }]
    ]);
    for (const file of files.values()) {
      const { ok, out } = await checkOf(file, alsoDrawn(files, file.bid));
      expect(ok).toBe(false);
      expect(out).toMatch(
        /FAULT 3512014_b14\.json: it replaces b13, which 3512013_b13\.json draws$/m
      );
    }
  });

  it('notes a mesh well over the fewest triangles its faces need', async () => {
    // a wall that bulges 10 cm in 20 steps: neighbouring facets are nearly in one plane
    const levels = Array.from({ length: 21 }, (_, i) => {
      const radius = 2.6 + 0.1 * Math.sin((Math.PI * i) / 20);
      const outline = Array.from({ length: 40 }, (_, k): [number, number] => [
        radius * Math.cos((k * Math.PI) / 20),
        radius * Math.sin((k * Math.PI) / 20)
      ]);
      return { z: i, outline };
    });
    expect((await checked([box(-3, -3, 0, 3, 3, 20)])).out).not.toMatch(/the fewest/);
    const { out } = await checked([{ name: 'barrel', levels }]);
    expect(out).toMatch(/note {2}\d+% over the fewest triangles its faces need, \d+/);
  });

  it('notes the furthest corner past the footprint, and fails a part outside the space', async () => {
    const past = await checked([box(-3, -3, 0, 3, 3, 20), box(0, 0, 0, 1, 40, 5)]);
    expect(past.ok).toBe(false);
    expect(past.out).toMatch(
      /note.*past the footprint, the furthest [\d.]+ m at x 1\.0, y 40\.0, z [05]\.0$/m
    );
    expect(past.out).toMatch(
      /FAULT box 0 0 0 1 40 5: 4 corner\(s\) outside the building's space, the furthest [\d.]+ m past its lots and footprint at x 1\.00, y 40\.00/
    );
    expect(past.out).toMatch(/check: 1 fault/);
  });

  it('fails a top the far zooms lose, and names the zoom', async () => {
    const plain = [box(-3, -3, 0, 3, 3, 20)];
    expect((await checked(plain)).out).not.toMatch(/at zoom/);
    // Between zoom 12's grid points where b14 stands now: a move of b14 needs a new place for it.
    const post = box(0.3, -0.9, 19, 0.6, -0.6, 26);
    const { ok, out } = await checked([...plain, post]);
    expect(ok).toBe(false);
    expect(out).toMatch(
      /^ {2}FAULT the top at 26 m is lost at zoom 12: the map would draw the shape 20 m high there \(make the part wider, or leave it out\)$/m
    );
  });

  it("fails a top the far zooms lose on a replaced building's lot, lower than the shape's", async () => {
    const plain = [box(-3, -3, 0, 3, 3, 20), box(-12.5, -9, 0, -3, 9, 7)];
    const site = await siteOf(db, 'b14', ['b13']);
    const faultsOf = async (solids: ShapeSolid[]) => {
      const file = await fileOf('b14', ['3512014'], { solids });
      file.frame.angle = 0;
      file.replaces = [{ bid: 'b13', alsoOn: ['3512013'] }];
      const { lines } = await checkShape(db, file, site, []);
      return lines.filter((l) => l.includes('at zoom'));
    };
    expect(await faultsOf(plain)).toEqual([]);
    // V43 judges the row of b13 alone. The post stands between zoom 12's grid points, as above.
    const post = box(-8.55, -0.8, 6, -8.25, -0.5, 10);
    expect(await faultsOf([...plain, post])).toEqual([
      '  FAULT the top at 10 m of the part on lot 3512013 is lost at zoom 12: the map would draw the part 7 m high there (make the part wider, or leave it out)'
    ]);
  });

  it('asks for a look at a roof over a court, and not at an open one', async () => {
    // b06 is 8 by 20 m round a court of 2 by 6, 12 degrees off its frame
    const outline = [
      [-6.04, -8.92],
      [1.78, -10.62],
      [6.03, 8.92],
      [-1.77, 10.62]
    ];
    const b06 = async (holes: Point2[][]) => {
      const levels = [{ z: 0, outline, holes }, { z: 9 }];
      const solids = [{ name: 'house', levels }] as unknown as ShapeSolid[];
      return checkOf(await fileOf('b06', ['3512006'], { solids }));
    };
    const roofed = await b06([]);
    expect(roofed.ok).toBe(true);
    expect(roofed.out).toMatch(
      /^ {2}note {2}the shape covers 1[12]\.\d m2 of a court in the footprint, up to 1\.0 m from its walls at x -?\d\.\d, y -?\d\.\d: look at the points there, nothing else tells a roof over an open court$/m
    );
    const court: Point2[] = [
      [-1.61, -2.71],
      [-0.34, 3.14],
      [1.62, 2.72],
      [0.34, -3.15]
    ];
    const open = await b06([court]);
    expect(open.ok).toBe(true);
    expect(open.out).not.toMatch(/court/);
  });

  it('names a solid thinner than 0.3 m, but not a ridge', async () => {
    const { ok, out } = await checked([
      box(-3, -3, 0, 3, 3, 20),
      { name: 'sheet', box: [0, 0, 19, 3, 0.2, 22] },
      { name: 'plate', box: [0, 0, 20, 3, 3, 20.1] },
      {
        name: 'gable',
        levels: [
          { z: 19, rect: [-3, -3, 3, 3] },
          { z: 24, rect: [-0.05, -3, 0.05, 3] }
        ]
      }
    ]);
    expect(ok).toBe(true);
    expect(out).toMatch(/note {2}2 solid\(s\) thinner than 0\.3 m: sheet, plate$/m);
    expect(out).not.toMatch(/gable/);
  });

  const gable = (eaves: number): ShapeSolid => ({
    name: 'roof',
    levels: [
      { z: eaves, rect: [-3, -3, 3, 3] },
      { z: 4, rect: [-0.05, -3, 0.05, 3] }
    ]
  });

  it('says that a slope under z 0 is bent, beside the fault it causes too', async () => {
    const { ok, out } = await checked([gable(-0.5), box(-1, -1, -0.5, 1, 1, 6)]);
    expect(ok).toBe(false);
    expect(out).toMatch(
      /^ {2}note {2}roof goes 0\.50 m under z 0, lowest at x -?3\.00, y -?3\.00, z -0\.50: the map holds nothing under z 0 and draws what is there at z 0, so a slope is bent\. End it at z 0 or higher, and say in `guesses` how far it goes on$/m
    );
    const lit = out.split('\n').filter((line) => line.includes('degrees off the face'));
    expect(lit.length).toBeGreaterThan(0);
    for (const line of lit)
      expect(line).toMatch(/\(roof\), likely because roof goes under z 0 there: see the note$/);
    // the box's walls are upright, and what they lose under z 0 is not seen
    expect(out).not.toMatch(/box .* under z 0/);
    const ended = await checked([gable(0)]);
    expect(ended.ok).toBe(true);
    expect(ended.out).not.toMatch(/under z 0/);
  });

  it('says so of a low roof and of a leaning wall, and not of a foot', async () => {
    const pit = box(0, 0, -2, 3, 3, -0.4);
    const splayed: ShapeSolid = {
      name: 'splayed',
      levels: [
        { z: -1, rect: [-3, -3, 0, 0] },
        { z: 9, rect: [-2, -2, -1, -1] }
      ]
    };
    const sunk = (await checked([box(-3, 0, 0, 3, 3, 9), pit, splayed])).out;
    expect(sunk).toMatch(/note {2}splayed goes 1\.00 m under z 0/);
    const { out } = await checked([box(-3, -3, 0, 0, 3, 9), pit]);
    expect(out).toMatch(/note {2}box 0 0 -2 3 3 -0\.4 goes 0\.40 m under z 0/);
    // a wall's foot, and a height that rounds to z 0
    for (const plain of [box(-3, -3, -2, 3, 3, 9), gable(-0.04)]) {
      const { ok, out } = await checked([plain]);
      expect(ok).toBe(true);
      expect(out).not.toMatch(/under z 0/);
    }
  });

  /** What is told of a made fault at the place of a solid that stands alone. */
  const blamed = (solid: ShapeSolid, at: string) => {
    const [named] = solidMeshes({ solids: [solid] });
    const line = `0.50 m2 lit 1.2 degrees off the face at ${at} (${solid.name})`;
    return tellSunk(sunkFaces(named.mesh, [named]), [{ line, count: 1 }]);
  };
  const leaning = (byM: number, top: number): ShapeSolid => ({
    name: 'tower',
    levels: [
      { z: -2, rect: [-3, -3, 3, 3] },
      { z: top, rect: [-3 + byM, -3, 3 - byM, 3] }
    ]
  });

  it('names no wall as the cause of a fault that its foot under z 0 cannot turn', () => {
    // 3 mm over 22 m
    const upright = blamed(leaning(0.003, 20), 'x 3.00, y 0.00, z 12.00');
    expect(upright.faults[0].line).toMatch(/\(tower\)$/);
    expect(upright.notes).toEqual([]);
    // raising its foot turns a wall that leans 2.5 m over 10 m by 3 degrees
    const slope = blamed(leaning(2.5, 8), 'x 3.00, y 0.00, z 0.00');
    expect(slope.faults[0].line).toMatch(/likely because tower goes under z 0 there/);
    expect(slope.notes).toEqual([expect.stringContaining('so a slope is bent')]);
  });

  it('says of a flat roof under z 0 that it is raised, not bent', () => {
    const { notes } = blamed(box(0, 0, -2, 3, 3, -0.4), 'x 9.00, y 9.00, z 0.00');
    expect(notes).toEqual([expect.stringContaining('so a flat roof is raised to it. End it at')]);
    expect(notes[0]).not.toMatch(/bent/);
  });

  it('names a solid with next to no volume', async () => {
    const { ok, out } = await checked([
      box(-3, -3, 0, 3, 3, 20),
      { name: 'arch top', box: [0, 0, 20, 0.5, 0.2, 20.05] }
    ]);
    expect(ok).toBe(false);
    expect(out).toMatch(
      /FAULT arch top: holds 0\.0050 m3, not over 0\.01, at x 0\.25, y 0\.10, z 20\.0/
    );
  });

  it('counts every fault, those it does not write too', async () => {
    const slivers = Array.from({ length: 16 }, (_, i): ShapeSolid => ({
      name: `sliver ${i}`,
      box: [i / 8, 0, 20, i / 8 + 0.1, 0.1, 20.5]
    }));
    const { ok, out } = await checked([box(-3, -3, 0, 3, 3, 20), ...slivers]);
    expect(ok).toBe(false);
    expect(out.match(/FAULT/g)).toHaveLength(5);
    expect(out).toMatch(/FAULT 12 more like the last/);
    expect(out).toMatch(/^check: 16 fault\(s\)$/m);
  });

  it("fails a file whose lots are not the building's", async () => {
    const { ok, out } = await checked([box(-3, -3, 0, 3, 3, 20)], {
      lots: ['3512014', '3512099']
    });
    expect(ok).toBe(false);
    expect(out).toMatch(/FAULT the building is on lots 3512014, the file says 3512014, 3512099$/m);
  });

  it('names the solids where cleaning lays one face over another', async () => {
    // the divider ends in the plane of the slabs' fronts to 0.02 mm, with a corner of theirs on it
    const slab = (name: string, z: number): ShapeSolid => {
      const outline: Point2[] = [
        [-4, -3],
        [4, -3],
        [4.316, 2.533],
        [-0.018, 2.934],
        [-4.365, 3.149]
      ];
      return { name, levels: [{ z, outline }, { z: z + 0.3 }] };
    };
    const divider = (back: number): ShapeSolid => ({
      name: 'divider',
      levels: [
        {
          z: 0,
          outline: [
            [-0.306, 1.1],
            [0.007, 1.077],
            [0.141, 2.923 - back],
            [-0.178, 2.945 - back]
          ]
        },
        { z: 27.46 }
      ]
    });
    const slabs = [slab('floor slab', 18.08), slab('roof slab', 27.26)];
    const { ok, out } = await checked([...slabs, divider(0)]);
    expect(ok).toBe(false);
    expect(out).toMatch(
      /FAULT cleaning adds 2\.17 m2 to the face at x -0\.02, y 2\.93, z 18\.\d+ \(floor slab \| divider\)/
    );
    expect((await checked([...slabs, divider(0.1)])).ok).toBe(true);
  });

  it('names the solids where cleaning moves a corner', async () => {
    // the pier's side and the end of the recess it stands in are 1 to 2 mm apart, at a slight angle
    const recess: Point2[] = [
      [-0.15, -0.221],
      [5.858, 1.975],
      [1.281, 1.978],
      [1.281, 1.848],
      [-0.791, 1.94]
    ];
    const whole: Point2[] = [
      [-0.15, -0.221],
      [5.858, 1.975],
      [-7.118, 1.907]
    ];
    const pier = (side: [number, number]): ShapeSolid => ({
      name: 'pier',
      levels: [
        {
          z: 3.71,
          outline: [
            [0.583, 1.444],
            [side[0], 1.448],
            [side[1], 2.198],
            [0.58, 2.194]
          ]
        },
        { z: 16.82 }
      ]
    });
    const tower: ShapeSolid = {
      name: 'tower',
      levels: [
        { z: 0, outline: whole },
        { z: 5.72 },
        { z: 5.72, outline: recess },
        { z: 11.98 },
        { z: 16.82 },
        { z: 16.82, outline: whole },
        { z: 21.82 }
      ]
    };
    // the wedge is longer than the lot, which is not what this asks about
    const outside = [{ part: 'tower', why: 'a made shape' }];
    const { ok, out } = await checked([tower, pier([1.2828, 1.2799])], { outside });
    expect(ok).toBe(false);
    expect(out).toMatch(
      /FAULT cleaning moves a corner 0\.0\d+ m off the surface, 0\.02 at most, at x 1\.28, y 1\.\d+, z \d+\.\d+ \(pier \| tower\)/
    );
    // the only fault, so it alone fails the shape
    expect(out).toMatch(/^check: 1 fault\(s\)$/m);
    // flush, on the same number
    expect((await checked([tower, pier([1.281, 1.281])], { outside })).ok).toBe(true);
  });

  it('fails a shape that its lots cannot draw', async () => {
    // rounded to 0.1 m, the slab is flat
    const { ok, out } = await checked([box(-3, -3, 0, 3, 3, 0.04)]);
    expect(ok).toBe(false);
    expect(out).toMatch(/FAULT sum: the pieces add up to -100\.00% off the whole/);
  });

  it('names an outline that crosses itself and a twisted slope', async () => {
    const bow: ShapeSolid = {
      name: 'bow',
      levels: [
        {
          z: 0,
          outline: [
            [0, 0],
            [3, 3],
            [3, 0],
            [0, 3]
          ]
        },
        { z: 5 }
      ]
    };
    const crossed = await readAndChecked([bow]);
    expect(crossed.ok).toBe(false);
    expect(crossed.out).toMatch(/FAULT.*bow.*crosses itself/);
    const twisted = await readAndChecked([
      {
        name: 'spire',
        levels: [
          { z: 0, rect: [-3, -3, 3, 3] },
          {
            z: 9,
            outline: [
              [2, -2],
              [2, 2],
              [-2, 2],
              [-2, -2]
            ]
          }
        ]
      }
    ]);
    expect(twisted.ok).toBe(false);
    expect(twisted.out).toMatch(/FAULT.*spire.*twisted/);
  });
});
