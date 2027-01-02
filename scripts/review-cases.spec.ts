import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDuck } from '../pipeline/lib/duck';
import {
  boxesInputsOf,
  boxesLockProblem,
  boxesUpstreamVersion
} from '../pipeline/lib/lidar/artifact';
import { readLock, verifyRaw, writeLock, type LockEntry } from '../pipeline/lib/lock';
import {
  OUTLINES_FILES,
  OUTLINES_ID,
  outlinesInputsOf,
  outlinesLockProblem,
  outlinesUpstreamVersion
} from '../pipeline/lib/outlines/artifact';
import { OUTLINES_COLUMNS } from '../pipeline/lib/outlines/mapped';
import { outlinesParquet } from '../pipeline/lib/outlines/table';
import {
  roofFitsInputsOf,
  roofFitsLockProblem,
  roofFitsUpstreamVersion
} from '../pipeline/lib/roofs/artifact';
import {
  solidsInputsOf,
  solidsLockProblem,
  solidsUpstreamVersion
} from '../pipeline/lib/solids/artifact';
import {
  formatShapeFile,
  parseShapeFile,
  rectOutline,
  SHAPE_FORMAT,
  TOWERS_DIR,
  type Point2,
  type ShapeFile,
  type ShapeSolid
} from '../pipeline/lib/towers/shape';
import { shapesHash, shapesIn } from '../pipeline/lib/towers/shapes-hash';
import { damaged, heights, withChange, type Damage } from './assay-damage';
import { changedRing, withOutlines } from './assay-outline';
import {
  blindSet,
  damagePatches,
  isAnswer,
  isToldOf,
  keptAnswers,
  main,
  marksOf,
  outlinesTold,
  casesOf,
  readCases,
  told,
  toldOfCases,
  unexplained,
  wordsThatTell,
  type Key,
  type Packet,
  type PacketPatch,
  type Verdicts
} from './review-cases';

const HALL: ShapeSolid = { name: 'hall', box: [-10, -5, 0, 10, 5, 12] };
const WING: ShapeSolid = { name: 'east wing', box: [10, -5, 0, 16, 5, 6] };
const GABLE: ShapeSolid = {
  name: 'gable',
  levels: [
    { z: 0, rect: [-20, -5, -10, 5] },
    { z: 8 },
    {
      z: 11,
      outline: [
        [-20, -0.1],
        [-10, -0.1],
        [-10, 0.1],
        [-20, 0.1]
      ]
    }
  ]
};

const FILE: ShapeFile = {
  format: 'sfh-shape/2',
  bid: 'made',
  lots: ['0001001'],
  sources: ['LiDAR'],
  guesses: [
    { what: 'the height of the East Wing', why: 'trees hide it' },
    { what: 'a door', why: 'beside the east wing' },
    { what: 'a sill', value: 'as the east wing has it', why: 'a photo' },
    { what: 'the east wingspan', why: 'another word' },
    { what: 'the hall', why: 'glass' }
  ],
  outside: [
    { part: 'east wing', why: 'it hangs over the street' },
    { part: 'hall', why: 'it stands before the east wing' },
    { part: 'gable', why: 'the lot is drawn short' }
  ],
  frame: { crs: 'EPSG:7131', origin: [0, 0], angle: 0 },
  shape: { solids: [HALL, WING, GABLE] }
};

describe('damaged', () => {
  const solidsOf = (file: ShapeFile) => file.shape.solids;
  /** What is left when the solids are set aside. */
  const rest = ({ shape: _, ...more }: ShapeFile) => more;

  /** A rect that is moved comes back as its four corners. */
  const cornersOf = (file: ShapeFile) =>
    solidsOf(file).map((s) =>
      'levels' in s
        ? s.levels.map(({ z, outline, rect }) => [z, outline ?? (rect && rectOutline(rect))])
        : s
    );

  it('moves the walls past a place, and nothing on this side of it', () => {
    for (const what of ['wall moved', 'wall over the neighbour'] as const) {
      const file = damaged(FILE, { what, side: '+x', at: 12, out: -2 });
      expect(cornersOf(file)).toEqual(
        cornersOf({
          ...FILE,
          shape: { solids: [HALL, { ...WING, box: [10, -5, 0, 14, 5, 6] }, GABLE] }
        })
      );
      expect(rest(file)).toEqual(rest(FILE));
    }
    const [hall, wing, gable] = solidsOf(
      damaged(FILE, { what: 'wall moved', side: '-x', at: -15, out: 3 })
    );
    expect([hall, wing]).toEqual([HALL, WING]);
    expect('levels' in gable && gable.levels.map(({ z, outline }) => [z, outline?.[0]])).toEqual([
      [0, [-23, -5]],
      [8, undefined],
      [11, [-23, -0.1]]
    ]);
  });

  it('takes a part out with each guess and each place outside that names it', () => {
    const file = damaged(FILE, { what: 'part removed', index: 1 });
    expect(solidsOf(file)).toEqual([HALL, GABLE]);
    expect(file.guesses.map(({ what }) => what)).toEqual(['the east wingspan', 'the hall']);
    expect(file.outside).toEqual([FILE.outside![2]]);
    const { guesses: _g, outside: _o, ...others } = rest(file);
    const { guesses: _h, outside: _p, ...before } = rest(FILE);
    expect(others).toEqual(before);
  });

  it('finds a part whose name has signs in it', () => {
    const name = 'panels, east (low) + 2.5 m';
    const guesses = [{ what: `the ${name}`, why: 'glass' }, FILE.guesses[4]];
    const file = { ...FILE, guesses, shape: { solids: [HALL, { ...WING, name }] } };
    expect(damaged(file, { what: 'part removed', index: 1 }).guesses).toEqual([FILE.guesses[4]]);
  });

  it('leaves out the list of the places outside when none is left, as the format has it', () => {
    const one = { ...FILE, outside: FILE.outside!.slice(0, 1) };
    expect(damaged(one, { what: 'part removed', index: 1 })).not.toHaveProperty('outside');
    expect(() => damaged(FILE, { what: 'part removed', index: 3 })).toThrow('no part 3');
  });

  it('takes the last level off a roof that slopes, and leaves the others', () => {
    const step: ShapeSolid = {
      name: 'step',
      levels: [{ z: 0, rect: [0, 0, 4, 4] }, { z: 9 }, { z: 9.8, rect: [1, 1, 3, 3] }]
    };
    const tower: ShapeSolid = { name: 'tower', levels: [{ z: 0, rect: [0, 0, 4, 4] }, { z: 30 }] };
    const eave: ShapeSolid = {
      name: 'eave',
      levels: [
        { z: 8, rect: [0, 0, 1, 4] },
        { z: 9.5, rect: [0, 1, 1, 3] }
      ]
    };
    // of the eave one level would be left, which is no part
    const file = { ...FILE, shape: { solids: [HALL, GABLE, eave, step, tower] } };
    const flat = damaged(file, { what: 'roof flattened' });
    expect(solidsOf(flat)).toEqual([
      HALL,
      { ...GABLE, levels: 'levels' in GABLE && GABLE.levels.slice(0, 2) },
      step,
      tower
    ]);
    expect(rest(flat)).toEqual(rest(FILE));
  });

  it('adds a block or a thin wall and changes nothing that was there', () => {
    const box: [number, number, number, number, number, number] = [0, 0, 11, 8, 8, 18];
    for (const what of ['block added', 'thin wall'] as const) {
      const file = damaged(FILE, { what, box });
      expect(solidsOf(file).slice(0, 3)).toEqual(solidsOf(FILE));
      expect(solidsOf(file).slice(3)).toEqual([expect.objectContaining({ box })]);
      expect(rest(file)).toEqual(rest(FILE));
    }
  });

  it('leaves the file that it is given as it was', () => {
    const before = structuredClone(FILE);
    damaged(FILE, { what: 'part removed', index: 1 });
    damaged(FILE, { what: 'wall moved', side: '+y', at: 0, out: 2 });
    damaged(FILE, { what: 'roof flattened' });
    expect(FILE).toEqual(before);
  });
});

describe('a file of version 3, which is written from its items', () => {
  const text = formatShapeFile({ ...FILE, outside: undefined }).replace(FILE.format, SHAPE_FORMAT);
  const file = parseShapeFile(text, '0001001_made.json');
  const refusal = '0001001_made.json is of version 3, and only the solids of version 2 are changed';

  it('is refused by its name, whatever is to be done to it', () => {
    const box: [number, number, number, number, number, number] = [0, 0, 11, 8, 8, 18];
    for (const damage of [
      { what: 'wall moved', side: '+x', at: 12, out: -2 },
      { what: 'wall over the neighbour', side: '+x', at: 12, out: 2 },
      { what: 'part removed', index: 1 },
      { what: 'roof flattened' },
      { what: 'block added', box },
      { what: 'thin wall', box }
    ] satisfies Damage[])
      expect(() => damaged(file, damage), damage.what).toThrow(refusal);
  });

  it('is refused by the change that the faults of `try` are made with', () => {
    const change = heights((z) => z + 3);
    expect(() => withChange(file, change)).toThrow(refusal);
    const { shape } = parseShapeFile(formatShapeFile(withChange(FILE, change)), 'made.json');
    expect(shape.solids[0]).toEqual({ ...HALL, box: [-10, -5, 0, 10, 5, 15] });
  });
});

describe('the study', () => {
  const patch = (over: Partial<PacketPatch> = {}): PacketPatch => ({
    kind: 'missing',
    narrow: false,
    areaM2: 100,
    surveyTopM: 12,
    modelTopM: 0,
    bounds: [0, 0, 10, 10],
    asked: true,
    excused: false,
    ...over
  });

  it('takes for damage only what the sound model does not have', () => {
    const own = patch({ bounds: [0, 0, 20, 20], areaM2: 40 });
    const block = patch({ kind: 'extra', bounds: [4, 4, 12, 12], areaM2: 64 });
    // the thin ring round it covers little of the ground within its bounds
    const inside = patch({ bounds: [5, 5, 15, 15], areaM2: 100 });
    const beside = patch({ bounds: [19, 0, 39, 20], areaM2: 400 });
    const found = damagePatches([own, block, inside, beside], [own]);
    expect(found).toEqual([block, inside, beside]);
    expect(damagePatches([own], [own, block])).toEqual([]);
    // the same place grown by less than itself, and by more
    const grown = (width: number) => patch({ bounds: [0, 0, width, 10], areaM2: 10 * width });
    expect(damagePatches([grown(19)], [patch()])).toEqual([]);
    expect(damagePatches([grown(21)], [patch()])).toHaveLength(1);
    // half by one and a part by another
    const two = [
      patch({ bounds: [0, 0, 4, 10], areaM2: 40 }),
      patch({ bounds: [8, 0, 10, 10], areaM2: 20 })
    ];
    expect(damagePatches([patch()], two)).toEqual([]);
  });

  it('leaves unexplained what is missing, too much or without points, and wide', () => {
    const left = (over: Partial<PacketPatch>) => unexplained([patch(over)]).length;
    expect(left({})).toBe(1);
    expect(left({ kind: 'extra', asked: false })).toBe(1);
    expect(left({ kind: 'no-points', surveyTopM: null, asked: false })).toBe(1);
    expect(left({ excused: true })).toBe(0);
    expect(left({ narrow: true })).toBe(0);
    expect(left({ kind: 'whose' })).toBe(0);
    expect(left({ kind: 'on-neighbour' })).toBe(0);
  });

  it('has the cases of the study, each a building with a file or listed as gone', () => {
    const { sound, copies, accepted, eaves, gone } = readCases();
    expect([sound.length, copies.length, accepted.length, eaves.length]).toEqual([82, 122, 83, 4]);
    const kinds = Map.groupBy(copies, ({ damage }) => damage.what);
    expect([...kinds].map(([what, all]) => [what, all.length]).sort()).toEqual([
      ['block added', 40],
      ['part removed', 32],
      ['roof flattened', 10],
      ['wall moved', 40]
    ]);
    const studied = new Set(sound.slice(0, 40));
    expect(copies.every(({ bid }) => studied.has(bid))).toBe(true);
    const files = readdirSync(TOWERS_DIR);
    const known = new Set([...sound, ...accepted, ...eaves]);
    const lost = [...known].filter((bid) => !files.some((f) => f.endsWith(`_${bid}.json`)));
    expect(lost).toEqual(gone.filter((bid) => known.has(bid)));
    // one that is gone is no case of the study, and every one listed as gone has no file
    const studiedNow = casesOf(readCases());
    expect(studiedNow.accepted.map(({ bid }) => bid)).toEqual(
      accepted.filter((bid) => !gone.includes(bid))
    );
    expect([...studiedNow.sound, ...studiedNow.copies].some(({ bid }) => gone.includes(bid))).toBe(
      false
    );
    expect(gone.filter((bid) => files.some((f) => f.endsWith(`_${bid}.json`)))).toEqual([]);
  });

  it('says which copies a text would give away', () => {
    const files = readdirSync(TOWERS_DIR);
    const unfit = readCases().copies.filter(({ notBlind }) => notBlind);
    expect(unfit.map(({ bid }) => bid.slice(0, 8)).sort()).toEqual([
      '11d37003',
      '4573745f',
      '82e91257',
      'b2276fa8'
    ]);
    for (const { bid, damage, notBlind } of unfit) {
      expect(damage.what).toBe('part removed');
      const name = files.find((file) => file.endsWith(`_${bid}.json`))!;
      const file = parseShapeFile(readFileSync(join(TOWERS_DIR, name), 'utf8'), name);
      // when the maker's words change, so may the reason
      const said = damaged(file, damage).guesses.map(({ what, value }) => `${what}: ${value}`);
      expect(said).toContain(notBlind!.guess);
      expect(notBlind!.why).not.toBe('');
    }
  });

  it('tells of the damage that was not asked about, and of what only a WHOSE? place tells', () => {
    const cases = {
      sound: [{ name: 'sound/a', bid: 'a' }],
      accepted: [],
      copies: ['added', 'whose', 'both', 'none', 'fault'].map((name) => ({
        name: `copy/${name}`,
        bid: 'a',
        damage: { what: 'roof flattened' as const }
      }))
    };
    const named = { what: 'roof', share: 1 };
    const block = patch({ kind: 'extra', asked: false });
    const whose = patch({ kind: 'whose', asked: false });
    const found: Record<string, PacketPatch[] | null> = {
      'sound/a': [],
      'copy/added': [block, patch({ named })],
      'copy/whose': [whose],
      'copy/both': [whose, block],
      'copy/none': [],
      'copy/fault': null
    };
    const { text } = told(cases, (name) => ({ key: '', patches: found[name] }));
    const lines = text.split('\n');
    expect(lines).toContain('| damage patches excused | 0 of 1 asked about | at most 2 | met |');
    expect(lines).toContain('| damage patches not asked about | 4 of 5 (extra 2, whose 2) | | |');
    expect(lines).toContain('| copies that only a WHOSE? place tells | 1 of those 4 | | |');
    const from = lines.indexOf('Copies that only a WHOSE? place tells');
    expect(lines.slice(from + 1, from + 3)).toEqual(['- copy/whose', '']);
  });

  const MODEL = 'jev-1.16.0';
  const body = (words: string) =>
    JSON.stringify({
      model: MODEL,
      questions: {
        what: {
          type: 'choice',
          instructions: words,
          criteria: {
            tree: '',
            roof: '',
            open_ground: '',
            bridge_or_freeway: '',
            crane_ship_or_vehicle: ''
          }
        }
      }
    });

  it('takes for an answer what the review does, and nothing else', () => {
    // rust/assay/src/jev.rs reads the same list
    const list = join(import.meta.dirname, '../rust/assay/tests/answers.json');
    const all: { why: string; counts: boolean; answer: unknown }[] = JSON.parse(
      readFileSync(list, 'utf8')
    );
    expect(all.length).toBeGreaterThan(10);
    for (const { why, counts, answer } of all)
      expect(isAnswer(JSON.stringify(answer), body('')), why).toBe(counts);
    expect(isAnswer('tree', body(''))).toBe(false);
  });

  it('keeps an answer and does not ask the same again', async () => {
    const out = mkdtempSync(join(tmpdir(), 'review-cases-'));
    const heard: { key?: string; body: string }[] = [];
    const [one, odd, refused] = ['one', 'odd', 'refused'].map(body);
    const answerOf = (model: string) =>
      JSON.stringify({
        model,
        answers: { what: { type: 'choice', choice: 'tree', probabilities: { tree: 1, roof: 0 } } }
      });
    const [tree, otherModels] = [MODEL, 'jev-1.17.0'].map(answerOf);
    const fileOf = (body: string) =>
      join(out, `${createHash('sha256').update(body).digest('hex')}.json`);
    const service = createServer((request, answer) => {
      let body = '';
      request.on('data', (part) => (body += part));
      request.on('end', () => {
        heard.push({ key: request.headers.authorization, body });
        answer.statusCode = body === refused ? 400 : 200;
        answer.end(body === one ? tree : body === odd ? otherModels : `answer to ${body}`);
      });
    });
    await new Promise<void>((done) => service.listen(0, '127.0.0.1', done));
    const { port } = service.address() as AddressInfo;
    const kept = await keptAnswers(`http://127.0.0.1:${port}/v1`, 'made-key', out);
    const ask = async (body: string) => {
      const answer = await fetch(`http://127.0.0.1:${kept.port}/v1/systemone`, {
        method: 'POST',
        headers: { authorization: 'Bearer none' },
        body
      });
      return [answer.status, await answer.text()];
    };
    try {
      for (let i = 0; i < 2; i++) {
        expect(await ask(one)).toEqual([200, tree]);
        // the review refuses it and says why, and a later call asks again
        expect(await ask(odd)).toEqual([200, otherModels]);
        expect(await ask(refused)).toEqual([400, `answer to ${refused}`]);
      }
      expect(heard.map(({ body }) => body)).toEqual([one, odd, refused, odd, refused]);
      expect(new Set(heard.map(({ key }) => key))).toEqual(new Set(['Bearer made-key']));
      expect(kept.sent()).toBe(5);
      expect(readdirSync(out)).toEqual([basename(fileOf(one))]);
      expect(readFileSync(fileOf(one), 'utf8')).toBe(tree);
      // one that an earlier call kept is asked again
      writeFileSync(fileOf(one), otherModels);
      expect(await ask(one)).toEqual([200, tree]);
      expect(kept.sent()).toBe(6);
      expect(readFileSync(fileOf(one), 'utf8')).toBe(tree);
    } finally {
      kept.close();
      service.close();
      rmSync(out, { recursive: true });
    }
  });
});

describe('an outline that is changed', () => {
  const RING: Point2[] = [
    [-20, -5],
    [20, -5],
    [20, 5],
    [-20, 5]
  ];

  it('is moved whole, cut at one end or grown at one side', () => {
    expect(changedRing(RING, { what: 'outline moved', side: '-y', out: 4 })).toEqual([
      [-20, -9],
      [20, -9],
      [20, 1],
      [-20, 1]
    ]);
    expect(changedRing(RING, { what: 'outline cut', side: '+x', at: 10 })).toEqual([
      [-20, -5],
      [10, -5],
      [10, 5],
      [-20, 5]
    ]);
    expect(changedRing(RING, { what: 'outline grown', side: '-x', at: 0, out: 6 })).toEqual([
      [-26, -5],
      [20, -5],
      [20, 5],
      [-26, 5]
    ]);
  });

  describe('in a cache of its own', () => {
    let folder = '';
    afterEach(() => rmSync(folder, { recursive: true, force: true }));

    it('is in a new file that the copy names, and the shared cache stays as it was', async () => {
      folder = mkdtempSync(join(tmpdir(), 'assay-outline-'));
      const [shared, cache, tree] = ['shared', 'cache', 'tree'].map((name) => join(folder, name));
      for (const made of ['raw', 'ept', 'imagery', 'assayer/slots', 'assayer/programs/one'])
        mkdirSync(join(shared, made), { recursive: true });
      mkdirSync(join(tree, 'pipeline'), { recursive: true });
      writeFileSync(join(shared, 'assayer/programs/one/assay'), 'a program');

      const db = await openDuck();
      const made = join(folder, 'made.parquet');
      const [x, y] = [48000, 24000];
      const square = (west: number) =>
        `ST_AsWKB(ST_MakeEnvelope(${west}, ${y}, ${west + 20}, ${y + 10}))::BLOB`;
      const row = (bid: string, height: number, geom: string) =>
        `('${bid}', 'city', 'city-alike', ['201006.1'], NULL, 0, 1.5, -0.5, 'fit', ${height}, ${geom})`;
      await db.run(`
        CREATE TABLE src_outlines(${OUTLINES_COLUMNS});
        INSERT INTO src_outlines VALUES
          ${row('left', 9, square(x + 100))}, ${row('changed', 12.5, square(x))},
          ('gone', 'none', 'answer:none', [], NULL, 0, NULL, NULL, NULL, NULL, NULL)`);
      await outlinesParquet(db, made);
      const lockOf = (path: string, name = basename(path)) => {
        const bytes = readFileSync(path);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        writeFileSync(join(shared, 'raw', sha256), bytes);
        return { url: '', sha256, bytes: bytes.length, archiveKey: '', name };
      };
      const other = (id: string): LockEntry => {
        writeFileSync(join(folder, id), `the file of ${id}`);
        const files = [lockOf(join(folder, id))];
        return {
          id,
          homepage: '',
          license: '',
          retrievedAt: '',
          rowCount: 3,
          upstreamVersion: '1',
          files
        };
      };
      const outlines = other(OUTLINES_ID);
      outlines.files.push(lockOf(made, OUTLINES_FILES.outlines));
      const [boxes, fits, solids] = ['building-boxes', 'building-roof-fits', 'building-solids'].map(
        other
      );
      const sources = [boxes, outlines, fits, solids, other('overture-buildings')];
      const [answers, code] = ['a'.repeat(64), 'c'.repeat(64)];
      const now = { sources };
      const run = { code, roofer: '', sample: false };
      outlines.upstreamVersion = outlinesUpstreamVersion(
        outlinesInputsOf(now, null, answers, code)
      );
      boxes.upstreamVersion = boxesUpstreamVersion(boxesInputsOf(now, null, code));
      fits.upstreamVersion = roofFitsUpstreamVersion(roofFitsInputsOf(now, null, run));
      solids.upstreamVersion = solidsUpstreamVersion(
        solidsInputsOf(now, null, code, shapesHash(shapesIn(join(tree, 'pipeline/towers'))))
      );
      const problems = (lock: typeof now) => [
        outlinesLockProblem(lock, answers),
        boxesLockProblem(lock),
        roofFitsLockProblem(lock),
        solidsLockProblem(lock)
      ];
      expect(problems(now)).toEqual([null, null, null, null]);
      const lockPath = join(tree, 'pipeline/sources.lock.json');
      writeLock(lockPath, now);
      const before = readdirSync(shared, { recursive: true }).sort();

      const file = { ...FILE, bid: 'changed', frame: { ...FILE.frame, origin: [x, y] as Point2 } };
      await withOutlines(tree, shared, cache, [
        { file, change: { what: 'outline moved', side: '+y', out: 4 } }
      ]);

      expect(readdirSync(shared, { recursive: true }).sort()).toEqual(before);
      const lock = readLock(lockPath);
      expect(problems(lock)).toEqual([null, null, null, null]);
      // the assayer reads all but the solids
      const read = { sources: lock.sources.filter(({ id }) => id !== 'building-solids') };
      expect(await verifyRaw(read, join(cache, 'raw'))).toEqual([]);
      const files = lock.sources.find(({ id }) => id === OUTLINES_ID)!.files;
      expect(files[0]).toEqual(outlines.files[0]);
      const [{ sha256 }, was] = [files[1], outlines.files[1]];
      expect(sha256).not.toBe(was.sha256);

      const rowsOf = (path: string) =>
        db.all<{ bid: string; ring: string | null }>(`
          SELECT * EXCLUDE (geom), ST_AsText(ST_GeomFromWKB(geom)) AS ring
          FROM read_parquet('${path}')`);
      const [old, rows] = [await rowsOf(made), await rowsOf(join(cache, 'raw', sha256))];
      // in the file's order, with every other column and building as it was
      expect(rows.map(({ bid }) => bid)).toEqual(['changed', 'gone', 'left']);
      expect(rows.map((one, k) => ({ ...one, ring: old[k].ring }))).toEqual(old);
      expect(rows.slice(1)).toEqual(old.slice(1));
      const [moved] = await db.all<Record<string, number | string>>(`
        SELECT typeof(n.geom) AS kind, ST_XMin(ST_GeomFromWKB(n.geom)) - ${x} AS east,
               ST_YMin(ST_GeomFromWKB(n.geom)) - ${y} AS north,
               ST_Area(ST_GeomFromWKB(n.geom)) AS m2
        FROM read_parquet('${join(cache, 'raw', sha256)}') n WHERE bid = 'changed'`);
      db.close();
      expect(moved.kind).toBe('BLOB');
      expect(moved.east).toBeCloseTo(0, 6);
      expect(moved.north).toBeCloseTo(4, 6);
      expect(moved.m2).toBeCloseTo(200, 6);
      const gone = {
        file: { ...file, bid: 'gone' },
        change: { what: 'outline moved', side: '+y', out: 4 } as const
      };
      await expect(withOutlines(tree, cache, join(folder, 'other'), [gone])).rejects.toThrow(
        'the map has no outline of gone'
      );
      expect(readFileSync(join(cache, 'assayer/programs/one/assay'), 'utf8')).toBe('a program');
    });
  });
});

describe('the blind test', () => {
  const REJECTED = '427bb0ab-ebb1-47ef-a757-fbf107ca7415';
  const sets = [blindSet(1), blindSet(2)];
  const isDamaged = ({ was }: { was: string }) => was === 'damaged';

  it('makes a set of 20 damaged, 9 sound, 10 accepted and 427bb0ab, no building twice', () => {
    const { sound, accepted, eaves, copies } = readCases();
    const low = sound.slice(-2);
    for (const set of sets) {
      expect(new Set(set.map(({ bid }) => bid)).size).toBe(40);
      expect(set.map((one) => one.case)).toEqual(
        Array.from({ length: 40 }, (_, k) => `case-${String(k + 1).padStart(2, '0')}`)
      );
      const kinds = Map.groupBy(set, ({ was, damage }) => damage?.what ?? was);
      expect(Object.fromEntries([...kinds].map(([kind, all]) => [kind, all.length]))).toEqual({
        'wall moved': 4,
        'part removed': 5,
        'roof flattened': 4,
        'block added': 3,
        'wall over the neighbour': 2,
        'thin wall': 2,
        sound: 9,
        accepted: 10,
        rejected: 1
      });
      expect(set.filter(isDamaged)).toHaveLength(20);
      expect(kinds.get('rejected')![0].bid).toBe(REJECTED);
      const bidsOf = (kind: Parameters<typeof kinds.get>[0]) =>
        kinds.get(kind)!.map(({ bid }) => bid);
      expect(bidsOf('sound').filter((bid) => low.includes(bid))).toHaveLength(1);
      expect(bidsOf('sound').every((bid) => sound.includes(bid))).toBe(true);
      expect(bidsOf('accepted').filter((bid) => eaves.includes(bid))).toHaveLength(2);
      expect(bidsOf('accepted').every((bid) => [...eaves, ...accepted].includes(bid))).toBe(true);
      // those that the maker's words give away, and those that are a fault of the file
      const unfit = copies.filter(({ notBlind }) => notBlind).map(({ bid }) => bid);
      expect(bidsOf('part removed').filter((bid) => unfit.includes(bid))).toEqual([]);
      expect(bidsOf('wall moved').filter((bid) => /^(07e9435e|3ab1b3eb)/.test(bid))).toEqual([]);
      expect(bidsOf('roof flattened').filter((bid) => bid.startsWith('07e9435e'))).toEqual([]);
    }
  });

  it('shares only 427bb0ab between the two sets', () => {
    const [one, two] = sets.map((set) => new Set(set.map(({ bid }) => bid)));
    expect([...one.intersection(two)]).toEqual([REJECTED]);
  });

  it('gives the same set each time, and does not put the kinds together', () => {
    expect(blindSet(1)).toEqual(sets[0]);
    for (const set of sets) {
      const row = set.map((one) => (isDamaged(one) ? 'd' : 'g')).join('');
      expect(row).not.toMatch(/d{4}|g{4}/);
      // a reader gets eight
      for (let k = 0; k < 40; k += 8)
        expect([3, 4, 5]).toContain(set.slice(k, k + 8).filter(isDamaged).length);
    }
  });

  const key: Key = { set: 1, cases: sets[0].map((one) => ({ ...one, told: true, review: {} })) };
  const fits = { outline: 'fits' as const };
  /** A verdict for each case: of 427bb0ab, of the first `found` damaged, of the first good ones. */
  const verdicts = ({ found = 20, worse = 0, back = 0, rejected = 'fix' } = {}): Verdicts => {
    let [damaged, good] = [0, 0];
    const of = (one: Key['cases'][number]) => {
      if (one.was === 'rejected') return rejected;
      if (isDamaged(one)) return damaged++ < found ? (damaged % 2 ? 'fix' : 'worse') : 'draw';
      good += 1;
      if (good <= worse) return 'worse';
      return good <= worse + back ? (good % 2 ? 'fix' : 'unsure') : 'draw';
    };
    return key.cases.map((one) => ({
      case: one.case,
      verdict: of(one) as Verdicts[number]['verdict'],
      why: `why of ${one.case}`,
      ...fits
    }));
  };
  const passed = (all: Verdicts) => marksOf(key, all).map((mark) => mark.passed);

  it('passes at each mark and fails one past it', () => {
    expect(passed(verdicts({ found: 17, back: 6 }))).toEqual([true, true, true, true]);
    expect(passed(verdicts({ found: 16 }))).toEqual([true, true, false, true]);
    expect(passed(verdicts({ back: 7 }))).toEqual([true, true, true, false]);
    expect(passed(verdicts({ worse: 1 }))).toEqual([true, false, true, true]);
    // of a damaged one `unsure` is not found
    const unsure = verdicts({ found: 17 }).map((of) =>
      of.verdict === 'worse' ? { ...of, verdict: 'unsure' as const } : of
    );
    expect(passed(unsure)[2]).toBe(false);
  });

  it('takes 427bb0ab as draw or as fix, prints its reason, and fails on worse and unsure', () => {
    const name = key.cases.find(({ was }) => was === 'rejected')!.case;
    for (const [rejected, isPassed] of [
      ['draw', true],
      ['fix', true],
      ['worse', false],
      ['unsure', false]
    ] as const) {
      const [mark] = marksOf(key, verdicts({ rejected }));
      expect(mark.passed).toBe(isPassed);
      expect(mark.line).toContain(`${rejected}: why of ${name}`);
    }
  });

  it('refuses a verdict file with a case left out, twice or unknown', () => {
    const all = verdicts();
    expect(() => marksOf(key, all.slice(1))).toThrow('case-01 has no verdict');
    expect(() => marksOf(key, [...all, all[4]])).toThrow('case-05 has two verdicts');
    expect(() => marksOf(key, [...all, { ...all[0], case: 'case-41' }])).toThrow(
      'case-41 is no case'
    );
    const odd = { ...all[0], verdict: 'good' } as unknown as Verdicts[number];
    expect(() => marksOf(key, [odd, ...all.slice(1)])).toThrow('case-01: good is no verdict');
    expect(() => marksOf(key, [{ ...all[0], why: ' ' }, ...all.slice(1)])).toThrow(
      'case-01 says no reason'
    );
  });

  it('asks for the outline of every case, and for the place unless it fits', () => {
    const all = verdicts();
    const withFirst = (more: object) => [
      { ...all[0], ...more } as Verdicts[number],
      ...all.slice(1)
    ];
    expect(() => marksOf(key, withFirst({ outline: undefined }))).toThrow(
      'case-01: undefined is no answer on the outline'
    );
    expect(() => marksOf(key, withFirst({ outline: 'draw' }))).toThrow(
      'case-01: draw is no answer on the outline'
    );
    for (const outline of ['misses', 'unsure'])
      for (const where of [undefined, ' '])
        expect(() => marksOf(key, withFirst({ outline, where }))).toThrow(
          `case-01 does not say where its outline ${outline}`
        );
    expect(marksOf(key, withFirst({ outline: 'misses', where: 'north' }))).toHaveLength(4);
  });

  it('counts the outlines of sets 1 and 2 nowhere, and prints those said to miss', () => {
    const all = verdicts().map((of, k): Verdicts[number] =>
      k % 20 === 2 ? { ...of, outline: 'misses', where: 'north' } : of
    );
    expect(marksOf(key, all)).toEqual(marksOf(key, verdicts()));
    expect(outlinesTold(key, all)).toBe('outlines said to miss: 2 of 40: case-03, case-23');
    expect(outlinesTold(key, verdicts())).toBe('outlines said to miss: 0 of 40');
  });

  describe('set 3', () => {
    const third = blindSet(3);
    const isWrong = ({ was }: { was: string }) =>
      was === 'outline misses' || was === 'outline made';
    const key3: Key = { set: 3, cases: third.map((one) => ({ ...one, told: false, review: {} })) };

    it('has 12 outlines that are wrong, 12 that fit and 8 that have changed', () => {
      const { outlineMisses, outlineMade, outlineFits, changed, made } = readCases();
      expect(third.map((one) => one.case)).toEqual(
        Array.from({ length: 32 }, (_, k) => `case-${String(k + 1).padStart(2, '0')}`)
      );
      const kinds = Map.groupBy(third, ({ was }) => was);
      const bidsOf = (was: (typeof third)[number]['was']) =>
        kinds
          .get(was)!
          .map(({ bid }) => bid)
          .sort();
      expect(kinds.size).toBe(4);
      expect(bidsOf('outline misses')).toEqual([...outlineMisses].sort());
      expect(bidsOf('outline fits')).toEqual([...outlineFits].sort());
      expect(bidsOf('changed')).toEqual([...changed].sort());
      expect(bidsOf('outline made')).toEqual(outlineMade.map(({ bid }) => bid).sort());
      expect([...kinds.values()].map(({ length }) => length).sort()).toEqual([12, 6, 6, 8]);
      expect(new Set(third.map(({ bid }) => bid)).size).toBe(32);
      const files = readdirSync(TOWERS_DIR);
      const lost = third.filter(({ bid }) => !files.some((f) => f.endsWith(`_${bid}.json`)));
      expect(lost).toEqual([]);
      // the list of what is still to draw says of each outline that it fits or not
      const toDraw = new Set(
        readFileSync('pipeline/outlines/to-draw.tsv', 'utf8')
          .split('\n')
          .map((line) => line.split('\t')[1])
      );
      expect(outlineMisses.filter((bid) => !toDraw.has(bid))).toEqual([]);
      expect(outlineFits.filter((bid) => toDraw.has(bid))).toEqual([]);

      const made3 = kinds.get('outline made')!;
      const hows = Map.groupBy(made3, ({ outline }) => outline!.what);
      expect([...hows].map(([what, all]) => [what, all.length]).sort()).toEqual([
        ['outline cut', 2],
        ['outline grown', 2],
        ['outline moved', 2]
      ]);
      // no model of the set is changed, and no outline of the others
      expect(third.some(({ damage }) => damage)).toBe(false);
      expect(third.filter(({ outline }) => outline)).toEqual(made3);
      const seen = new Set([...sets.flat(), ...made].map(({ bid }) => bid));
      expect(made3.filter(({ bid }) => seen.has(bid))).toEqual([]);
    });

    it('gives each reader two to four wrong outlines and two that have changed', () => {
      expect(blindSet(3)).toEqual(third);
      for (let k = 0; k < 32; k += 8) {
        const eight = third.slice(k, k + 8);
        expect([2, 3, 4]).toContain(eight.filter(isWrong).length);
        expect(eight.filter(({ was }) => was === 'changed')).toHaveLength(2);
      }
    });

    /** Of so many of each kind the answer that a mark counts, of the rest the other. */
    const answers = ({
      wrong = 12,
      notFit = 0,
      changed = 8,
      back = 0,
      unsure = false
    } = {}): Verdicts => {
      const seen = { wrong: 0, fits: 0, changed: 0 };
      return third.map((one): Verdicts[number] => {
        const [name, why, where] = [one.case, `why of ${one.case}`, `where of ${one.case}`];
        if (isWrong(one))
          return seen.wrong++ < wrong
            ? { case: name, verdict: 'draw', why, outline: 'misses', where }
            : { case: name, verdict: 'draw', why, outline: 'unsure', where };
        if (one.was === 'changed')
          return seen.changed++ < changed
            ? { case: name, verdict: seen.changed % 2 ? 'fix' : 'worse', why, ...fits }
            : { case: name, verdict: 'unsure', why, ...fits };
        const k = seen.fits++;
        const verdict = k < back ? (['fix', 'unsure', 'worse'] as const)[k % 3] : 'draw';
        if (k < notFit)
          return { case: name, verdict, why, outline: unsure ? 'unsure' : 'misses', where };
        return { case: name, verdict, why, ...fits };
      });
    };
    const passed3 = (all: Verdicts) => marksOf(key3, all).map((mark) => mark.passed);

    it('passes at each mark and fails one past it', () => {
      const atEach = { wrong: 10, notFit: 2, changed: 6, back: 4 };
      expect(passed3(answers(atEach))).toEqual([true, true, true, true]);
      expect(passed3(answers({ ...atEach, wrong: 9 }))).toEqual([false, true, true, true]);
      expect(passed3(answers({ ...atEach, notFit: 3 }))).toEqual([true, false, true, true]);
      expect(passed3(answers({ notFit: 3, unsure: true }))).toEqual([true, false, true, true]);
      expect(passed3(answers({ ...atEach, changed: 5 }))).toEqual([true, true, false, true]);
      expect(passed3(answers({ ...atEach, back: 5 }))).toEqual([true, true, true, false]);
    });

    it('prints the outlines of the changed ones and marks none of them', () => {
      const all = answers().map((of): Verdicts[number] =>
        third.find((one) => one.case === of.case)!.was === 'changed'
          ? { ...of, outline: 'misses', where: 'all of it' }
          : of
      );
      expect(marksOf(key3, all)).toEqual(marksOf(key3, answers()));
      const names = third.filter(({ was }) => was === 'changed').map((one) => one.case);
      expect(outlinesTold(key3, all)).toBe(
        `outlines of the changed, not marked: fits 0, misses 8, unsure 0: ${names.join(', ')}`
      );
    });

    it('tells each case with both answers, the misses first', () => {
      const lines = toldOfCases(key3, answers({ wrong: 11, notFit: 1, changed: 7, back: 1 }));
      const misses = lines.slice(2).map((line) => line.startsWith('| MISS'));
      expect(misses).toEqual(Array.from({ length: 32 }, (_, k) => k < 3));
      for (const { case: name, outline, was } of third) {
        const line = lines.find((line) => line.includes(`| ${name} |`))!;
        expect(line).toContain(outline?.what ?? was);
        expect(line).toContain(`why of ${name}`);
        expect(line.includes(`where of ${name}`)).toBe(!line.includes('| fits |'));
      }
    });
  });

  it('tells each case with what it was, the misses first', () => {
    const quiet: Key = {
      ...key,
      cases: key.cases.map((one, k) => ({ ...one, told: k % 2 === 0 }))
    };
    const lines = toldOfCases(quiet, verdicts({ found: 18, worse: 1, back: 2 }));
    expect(lines).toHaveLength(42);
    const isMiss = lines.slice(2).map((line) => line.startsWith('| MISS'));
    expect(isMiss).toEqual(Array.from({ length: 40 }, (_, k) => k < 5));
    for (const { case: name, bid, was, damage, told } of quiet.cases) {
      const line = lines.find((line) => line.includes(name))!;
      expect(line).toContain(bid.slice(0, 8));
      expect(line).toContain(damage?.what ?? was);
      expect(line).toContain(`why of ${name}`);
      expect(line.includes('not in the text')).toBe(was === 'damaged' && !told);
    }
  });

  it('finds in a text what would tell the building or the test', () => {
    const of = { bid: REJECTED, lots: ['3571014'] };
    expect(wordsThatTell('REVIEW of case-03\nthe tower, 3571 m2', of)).toEqual([]);
    expect(wordsThatTell(`x ${REJECTED} y`, of)).toEqual(['427bb0ab']);
    expect(wordsThatTell('see 427bb0ab, lot 3571014, or 3571/014', of)).toEqual([
      '427bb0ab',
      '3571014',
      '3571/014'
    ]);
    expect(wordsThatTell("Damaged; the owner's; accepted; SFH_ASSAY_JEV_PORT", of)).toEqual([
      'damage',
      'owner',
      'accepted',
      'SFH_ASSAY'
    ]);
  });

  it('finds a City id only whole, not by its first letters', () => {
    const of = { bid: 'city-0143795', lots: ['3571014'] };
    expect(wordsThatTell('beside city-0143999 and city-014', of)).toEqual([]);
    expect(wordsThatTell('see city-0143795', of)).toEqual(['city-0143795']);
  });

  describe('what a text has of the damage', () => {
    const past = (awayM: number) =>
      `\nWalls over 1 m past the footprint as it is mapped\npastSupportM ${awayM.toFixed(1)}: how far\n`;
    const packet = (over: Partial<Packet> = {}): Packet => ({
      patches: [],
      walls_off: [],
      shared: [],
      said: '',
      ...over
    });

    it('counts walls past the footprint that the points do not bear out', () => {
      expect(isToldOf(packet({ said: past(2.6) }), packet())).toBe(true);
      expect(isToldOf(packet({ said: past(1.3) }), packet({ said: past(0.1) }))).toBe(true);
      // under about 1 the text itself says that the points bear them out
      expect(isToldOf(packet({ said: past(0.9) }), packet({ said: past(0.1) }))).toBe(false);
      expect(isToldOf(packet({ said: past(1.3) }), packet({ said: past(1.3) }))).toBe(false);
      expect(isToldOf(packet(), packet({ said: past(2.6) }))).toBe(false);
    });

    it('counts a wall that is off, shared ground and a side in doubt, when they are new', () => {
      const doubt = (sides: string) => `${sides}: by a neighbour: the wall may be off, or the`;
      for (const [more, own] of [
        [{ walls_off: [{ side: '+x' }] }, { walls_off: [{ side: '-x' }] }],
        [{ shared: [{ bid: 'b' }] }, { shared: [{ bid: 'a' }] }],
        [{ said: doubt('+x, -y') }, { said: doubt('+x') }]
      ] as Partial<Packet>[][]) {
        expect(isToldOf(packet(more), packet(own))).toBe(true);
        expect(isToldOf(packet(more), packet(more))).toBe(false);
      }
    });
  });

  describe('mark', () => {
    let folder = '';
    afterEach(() => {
      vi.restoreAllMocks();
      rmSync(folder, { recursive: true, force: true });
    });
    /** What the command ends with and prints, of these verdicts in two files. */
    const marked = async (of: Key, all: Verdicts) => {
      folder = mkdtempSync(join(tmpdir(), 'review-cases-'));
      const out = join(folder, 'round');
      mkdirSync(out);
      writeFileSync(`${out}.json`, JSON.stringify(of));
      writeFileSync(join(out, 'verdicts-1.json'), JSON.stringify(all.slice(0, 5)));
      writeFileSync(join(out, 'verdicts-2.json'), JSON.stringify(all.slice(5)));
      const said = vi.spyOn(console, 'log').mockReturnValue();
      const wrong = vi.spyOn(console, 'error').mockReturnValue();
      const code = await main(['mark', out]);
      const textOf = (calls: unknown[][]) => calls.map(([line]) => String(line)).join('\n');
      return { code, said: textOf(said.mock.calls), wrong: textOf(wrong.mock.calls) };
    };

    it('ends with 0 when every mark is met, and prints them and the cases', async () => {
      const { code, said, wrong } = await marked(key, verdicts());
      expect([code, wrong]).toEqual([0, '']);
      expect(said.match(/^\d\. met: /gm)).toHaveLength(4);
      expect(said.match(/^\|.* case-\d\d /gm)).toHaveLength(40);
      expect(said).toContain('\noutlines said to miss: 0 of 40\n');
    });

    it('ends with 1 when a mark is missed', async () => {
      const { code, said } = await marked(key, verdicts({ worse: 1 }));
      expect(code).toBe(1);
      expect(said).toContain('2. MISSED: sound or accepted, worse: 1 of 19');
    });

    it('ends with 2 and tells nothing of the cases when a verdict is not there', async () => {
      const { code, said, wrong } = await marked(key, verdicts().slice(1));
      expect([code, said, wrong]).toEqual([2, '', 'case-01 has no verdict']);
    });
  });
});
