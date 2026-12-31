import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Duck } from '../pipeline/lib/duck';
import { isReviewed } from '../pipeline/lib/towers/review';
import { reviewHashes } from '../pipeline/lib/towers/review-hashes';
import {
  formatShapeFile,
  parseShapeFile,
  shapeFileName,
  shapeHash,
  type ShapeFile,
  type ShapeReview
} from '../pipeline/lib/towers/shape';
import { replacedBy, siteOf } from '../pipeline/lib/towers/site';
import { ringArea } from '../src/lib/solids/rings';
import { openCity } from '../pipeline/steps/towers-building';
import {
  beforeText,
  listShapes,
  moveShapes,
  readNewCity,
  STAYS,
  Stopped,
  withLots,
  withoutGone,
  withSplits,
  type Before,
  type Moved,
  type NewCity
} from './move-shapes';

const MINI = 'pipeline/test/fixtures/mini';
const o = {
  lockPath: join(MINI, 'sources.lock.json'),
  rawDir: join(MINI, 'raw'),
  byName: true,
  repoRoot: process.cwd(),
  fixture: true
};
const NO_HASH = '0'.repeat(64);

const tower: ShapeFile = {
  format: 'sfh-shape/2',
  bid: 'b14',
  lots: ['3512014'],
  sources: ['made up'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: [1000, 2000], angle: 0 },
  shape: { solids: [{ name: 'tower', box: [-3, -3, 0, 3, 3, 20] }] }
};

describe('withSplits', () => {
  it('stands in for the split-off pieces it is built over, once', () => {
    const splits = [
      { bid: 'city-0000002', from: tower.bid, underPlan: 0.9 },
      { bid: 'city-0000003', from: tower.bid, underPlan: 0.1 },
      { bid: 'city-0000004', from: 'other', underPlan: 0.9 }
    ];
    const once = withSplits(tower, splits);
    expect(once.replaces).toEqual([{ bid: 'city-0000002' }]);
    expect(withSplits(once, splits)).toEqual(once);
  });

  it('takes a piece split off a building that it replaces too', () => {
    const file = { ...tower, replaces: [{ bid: 'b13' }] };
    const splits = [{ bid: 'city-0000005', from: 'b13', underPlan: 0.8 }];
    expect(replacedBy(withSplits(file, splits))).toEqual(['b13', 'city-0000005']);
  });
});

describe('withoutGone', () => {
  it('takes out what the new outlines lack, and the key with the last one', () => {
    const file = { ...tower, replaces: [{ bid: 'a' }, { bid: 'b', alsoOn: ['9'] }] };
    expect(withoutGone(file, new Set(['b'])).replaces).toEqual([{ bid: 'b', alsoOn: ['9'] }]);
    expect(withoutGone(file, new Set())).not.toHaveProperty('replaces');
  });
});

describe('withLots', () => {
  it('writes the lots of the building and of those it replaces', () => {
    const replacing = { ...tower, bid: 'a', replaces: [{ bid: 'b' }] };
    const lots = new Map([
      ['a', ['2', '1']],
      ['b', ['1', '3']]
    ]);
    const file = withLots(replacing, lots);
    expect([file.lots, file.replaces]).toEqual([['1', '2'], [{ bid: 'b', alsoOn: ['3'] }]]);
  });

  it('stops on a building that has no lot, naming the file', () => {
    expect(() => withLots(tower, new Map())).toThrow(shapeFileName(tower));
  });
});

describe('moving the files of a folder', () => {
  let root: string;
  let db: Duck;
  let city: NewCity;
  let towersDir: string;
  let recordPath: string;
  let made = 0;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'sfh-move-'));
    db = await openCity(o, join(root, 'city'));
    city = await readNewCity(db, o);
  }, 300_000);
  afterAll(() => {
    db?.close();
    rmSync(root, { recursive: true, force: true });
  });
  beforeEach(() => {
    towersDir = join(root, `towers-${made++}`);
    recordPath = join(root, `record-${made}.json`);
    mkdirSync(towersDir);
  });

  const write = (file: ShapeFile): void =>
    writeFileSync(join(towersDir, shapeFileName(file)), formatShapeFile(file));
  const read = (name: string): ShapeFile =>
    parseShapeFile(readFileSync(join(towersDir, name), 'utf8'), name);
  const names = (): string[] => readdirSync(towersDir).sort();
  /** Every file's text and the record's. */
  const texts = (): string[] =>
    [...names().map((name) => join(towersDir, name)), recordPath]
      .filter((path) => existsSync(path))
      .map((path) => readFileSync(path, 'utf8'));
  const record = (): Moved => JSON.parse(readFileSync(recordPath, 'utf8')) as Moved;

  /** The mini's b14, or another building of it, where the model stands. */
  const fileOf = async (over: Partial<ShapeFile> = {}): Promise<ShapeFile> => {
    const { origin } = await siteOf(db, 'b14');
    return { ...tower, frame: { ...tower.frame, origin }, ...over };
  };
  const now = async (file: ShapeFile) =>
    reviewHashes(o, file, await siteOf(db, file.bid, replacedBy(file)));
  const reviewed = async (
    file: ShapeFile,
    over: Partial<ShapeReview> = {}
  ): Promise<ShapeFile> => ({
    ...file,
    review: {
      ...{ verdict: 'draw', by: 'agent', date: '2026-12-29', why: 'it is', evidence: 'lidar' },
      excused: [
        {
          kind: 'missing',
          areaM2: 5,
          bounds: [4, 4, 6, 6],
          named: { what: 'tree', share: 0.9 }
        }
      ],
      unexplained: [],
      hashes: await now(file),
      ...over
    }
  });
  /** Where the survey has the building's footprint. */
  const footprintOf = async (bid: string): Promise<[number, number][][]> => {
    const { footprint, shift } = await siteOf(db, bid);
    return footprint.map((ring) => ring.map(([x, y]) => [x + shift[0], y + shift[1]]));
  };
  /** A shape for b14 that stands on all of b13 too. */
  const overB13 = async (): Promise<ShapeFile['shape']> => {
    const [b13, b14] = [await siteOf(db, 'b13'), await siteOf(db, 'b14')];
    const [x, y] = [0, 1].map((k) => b13.origin[k] - b14.origin[k]);
    return { solids: [{ name: 'both', box: [-40 + x, -40 + y, 0, 40 + x, 40 + y, 20] }] };
  };
  /** What `list` said, with the old shifts and heights `by` more than those of now. */
  const listed = async (
    by: { shift?: [number, number]; groundM?: number } = {}
  ): Promise<Before> => {
    const before = await listShapes(db, o, towersDir);
    const [dx, dy] = by.shift ?? [0, 0];
    for (const was of Object.values(before.was)) {
      was.shift = [was.shift[0] + dx, was.shift[1] + dy];
      was.groundM += by.groundM ?? 0;
    }
    return before;
  };
  const move = (before: Before, over: Partial<Parameters<typeof moveShapes>[0]> = {}) =>
    moveShapes({ db, o, city, towersDir, recordPath, before, ...over });
  const stopped = async (run: Promise<unknown>): Promise<string[]> => {
    const error = await run.then(
      () => null,
      (e: unknown) => e
    );
    if (!(error instanceof Stopped)) throw new Error(`not stopped: ${String(error)}`);
    return error.problems;
  };

  it('lists the ground, the shift, the name and whether the review is in date', async () => {
    const file = await reviewed(await fileOf());
    write(file);
    write({ ...(await fileOf()), bid: 'b13', lots: ['3512013'] });
    const { groundM, shift, footprint } = await siteOf(db, 'b14');
    const list = await listShapes(db, o, towersDir);
    expect(list).toMatchObject({ reviewed: 1, notScored: 2, plain: [] });
    expect(list.was.b14).toEqual({
      file: '3512014_b14.json',
      shape: shapeHash(file),
      shift,
      groundM,
      // where the survey has it
      footprint: footprint.map((ring) =>
        ring.map(([x, y]) => [x + shift[0], y + shift[1]].map((m) => expect.closeTo(m, 3)))
      ),
      reviewed: true,
      review: expect.stringMatching(/^[0-9a-f]{64}$/)
    });
    expect(list.was.b13).not.toHaveProperty('review');
    expect(list.was.b13.reviewed).toBe(false);
    expect(JSON.parse(beforeText(list))).toEqual(list);
  });

  it('moves the origin by the old shift less the new, to 1 mm, and nothing else', async () => {
    const file = await fileOf();
    write(file);
    const report = await move(await listed({ shift: [1.4504, -0.83] }));
    const [x, y] = file.frame.origin;
    const to = [x + 1.45, y - 0.83].map((m) => expect.closeTo(m, 6));
    const moved = read('3512014_b14.json');
    expect(moved.frame).toEqual({ ...file.frame, origin: to });
    expect({ ...moved, frame: null }).toEqual({ ...file, frame: null });
    expect(report).toMatchObject({ files: 1, moved: 1, already: 0, carried: 0, reviewAgain: [] });
    expect(record()).toEqual({ b14: { from: file.frame.origin, to, review: 'none' } });
  });

  describe('the three landmarks', () => {
    /** The mini has none of them: b14 has the landmark's id before the move. */
    const moveLandmark = async (bid: string) => {
      const file = { ...(await reviewed(await fileOf(), { by: 'owner' })), bid };
      const { review } = file;
      file.review = { ...review!, hashes: { ...review!.hashes, shape: shapeHash(file) } };
      const { shift, groundM } = city.ground.get('b14')!;
      const was = {
        ...{ file: shapeFileName(file), shape: shapeHash(file), groundM, reviewed: true },
        ...{ shift: [shift[0] + 0.3, shift[1] + 0.4] as [number, number] },
        footprint: await footprintOf('b14')
      };
      write(file);
      const before = { reviewed: 1, notScored: 1, plain: [], was: { [bid]: was } };
      const report = await move(before, { ids: { [bid]: 'b14' } });
      const moved = read('3512014_b14.json');
      return { file, report, moved, inDate: isReviewed(moved, await now(moved)) };
    };

    it.each([
      ['Sutro Tower', 'c5cbfced-fe3d-43ce-9d7a-63302127f0f9'],
      ['Salesforce Tower', '626a57f8-ccf3-497d-a764-266e91e9253d']
    ])(
      '%s stays, its review carries over and the output says how far the points moved',
      async (_, bid) => {
        const { file, report, moved, inDate } = await moveLandmark(bid);
        expect(moved.frame).toEqual(file.frame);
        expect(inDate).toBe(true);
        expect(report).toMatchObject({
          ...{ moved: 0, carried: 1, reviewAgain: [] },
          landmarks: [{ file: '3512014_b14.json', pointsMovedM: 0.5, owner: true }]
        });
      }
    );

    it('the Transamerica Pyramid stays, and its review lapses', async () => {
      const { file, report, moved, inDate } = await moveLandmark(
        'f2170db5-bfaf-4473-8ff6-b7e858d2a1b5'
      );
      expect(moved.frame).toEqual(file.frame);
      expect(moved.review).toEqual(file.review);
      expect(inDate).toBe(false);
      expect(report).toMatchObject({ moved: 0, carried: 0, landmarks: [] });
      expect(report.reviewAgain).toEqual([
        { file: '3512014_b14.json', why: 'the points moved 0.5 m under it', owner: true }
      ]);
      expect(record().b14).toMatchObject({ review: 'lapsed', owner: true });
    });

    it('are all that stays', () => {
      expect(STAYS.size).toBe(3);
    });
  });

  it('carries over a review in date, with its places as they were', async () => {
    const file = await reviewed(await fileOf(), { by: 'owner' });
    write(file);
    const report = await move(await listed({ shift: [0.7, -1.3] }));
    const moved = read('3512014_b14.json');
    expect(isReviewed(file, await now(moved))).toBe(false);
    expect(isReviewed(moved, await now(moved))).toBe(true);
    expect({ ...moved.review, hashes: null }).toEqual({ ...file.review, hashes: null });
    expect(report).toMatchObject({ carried: 1, reviewAgain: [] });
    expect(record().b14).toMatchObject({ review: 'carried', owner: true });
  });

  it('leaves an older review old, and names it', async () => {
    const old = { shape: NO_HASH, outside: NO_HASH, points: NO_HASH };
    const file = await reviewed(await fileOf(), { hashes: old });
    write(file);
    const report = await move(await listed({ shift: [1, 0] }));
    expect(read('3512014_b14.json').review).toEqual(file.review);
    expect(report.reviewAgain).toEqual([
      { file: '3512014_b14.json', why: 'it was out of date before the move' }
    ]);
    expect(record().b14).toMatchObject({ review: 'lapsed' });
  });

  it('lets a review lapse when a split-off piece joins replaces, and marks an owner', async () => {
    const shape = await overB13();
    const file = await reviewed(await fileOf({ shape }), {
      by: 'owner'
    });
    write(file);
    const splits = [{ bid: 'b13', from: 'b14' }];
    const report = await move(await listed(), { city: { ...city, splits } });
    const moved = read('3512014_b14.json');
    expect(moved.replaces).toEqual([{ bid: 'b13', alsoOn: ['3512013'] }]);
    expect(moved.review).toEqual(file.review);
    expect(isReviewed(moved, await now(moved))).toBe(false);
    expect(report.reviewAgain).toEqual([
      { file: '3512014_b14.json', why: 'it now replaces b13', owner: true }
    ]);
    expect(record().b14).toMatchObject({
      replaces: { before: [], after: [{ bid: 'b13', alsoOn: ['3512013'] }] },
      review: 'lapsed',
      owner: true
    });
  });

  it('takes a piece in that was split off under the old id of the building', async () => {
    write(await fileOf({ shape: await overB13() }));
    const splits = [{ bid: 'b13', from: 'was14' }];
    await move(await listed(), { city: { ...city, splits }, ids: { was14: 'b14' } });
    expect(replacedBy(read('3512014_b14.json'))).toEqual(['b13']);
  });

  it('takes a replaced building that is gone out, and the review lapses', async () => {
    const replaces = [{ bid: 'b13', alsoOn: ['3512013'] }];
    write(await reviewed(await fileOf({ replaces })));
    const outlines = new Set([...city.outlines].filter((bid) => bid !== 'b13'));
    const report = await move(await listed(), { city: { ...city, outlines } });
    expect(read('3512014_b14.json')).not.toHaveProperty('replaces');
    expect(report.reviewAgain).toMatchObject([{ why: 'it no longer replaces b13' }]);
  });

  it('gives a file its new id and lots, renames it and carries its review over', async () => {
    const { review, ...plain } = await reviewed(await fileOf());
    const old = { ...plain, bid: 'old', lots: ['1'] };
    const shape = shapeHash(old);
    write({ ...old, review: { ...review!, hashes: { ...review!.hashes, shape } } });
    const { shift, groundM } = city.ground.get('b14')!;
    const footprint = await footprintOf('b14');
    const was = { file: '1_old.json', shape, shift, groundM, footprint, reviewed: true };
    const before = { reviewed: 1, notScored: 1, plain: [], was: { old: was } };
    const report = await move(before, { ids: { old: 'b14' } });
    expect(names()).toEqual(['3512014_b14.json']);
    const moved = read('3512014_b14.json');
    expect(isReviewed(moved, await now(moved))).toBe(true);
    expect(report.renamed).toEqual([{ from: '1_old.json', to: '3512014_b14.json' }]);
    expect(record().b14).toMatchObject({
      oldBid: 'old',
      lots: { before: ['1'], after: ['3512014'] },
      review: 'carried'
    });
    const after = texts();
    expect(await move(before, { ids: { old: 'b14' } })).toMatchObject({ files: 0, already: 1 });
    expect(texts()).toEqual(after);
  });

  it('counts a replaced building with only a new id as the same', async () => {
    // the old data had a building was13, so its review is made by hand
    const plain = await fileOf({ replaces: [{ bid: 'was13' }] });
    const { review } = await reviewed(await fileOf());
    const hashes = { ...review!.hashes, shape: shapeHash(plain) };
    const file = { ...plain, review: { ...review!, hashes } };
    write(file);
    const { shift, groundM } = city.ground.get('b14')!;
    const footprint = await footprintOf('b14');
    const was = { file: 'x', shape: shapeHash(file), shift, groundM, footprint, reviewed: true };
    const before = { reviewed: 1, notScored: 1, plain: [], was: { b14: was } };
    const report = await move(before, { ids: { was13: 'b13' } });
    expect(replacedBy(read('3512014_b14.json'))).toEqual(['b13']);
    expect(report).toMatchObject({ carried: 1, reviewAgain: [] });
  });

  it('renames through git where the folder is tracked', async () => {
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: towersDir, encoding: 'utf8' });
    const file = await fileOf({ lots: ['1'] });
    write(file);
    git('init', '-q');
    git('add', '.');
    await move(await listed());
    expect(git('ls-files').trim()).toBe('3512014_b14.json');
    expect(names().filter((name) => name.endsWith('.json'))).toEqual(['3512014_b14.json']);
  });

  it('keeps the description of a version 3 file', async () => {
    const item = { name: 'post', box: [0, 0, 0, 1, 1, 9], repeat: { step: [2, 0, 0], count: 3 } };
    const text = JSON.stringify({
      ...(await fileOf()),
      format: 'sfh-shape/3',
      shape: { solids: [item] }
    });
    const file = parseShapeFile(text, 'a file');
    expect(file.shape.solids).toHaveLength(3);
    write(file);
    await move(await listed({ shift: [1, 0] }));
    const moved = read('3512014_b14.json');
    expect(moved.described).toEqual(file.described);
    expect(moved.shape).toEqual(file.shape);
    expect(moved.frame.origin).not.toEqual(file.frame.origin);
  });

  describe('a ground that rose or sank', () => {
    const NAME = '3512014_b14.json';
    const topOf = (file: ShapeFile): number => (file.shape.solids[0] as { box: number[] }).box[5];

    it.each([0.4, -0.4])(
      'moves the heights the other way, by %d, and keeps the foot',
      async (by) => {
        const file = await reviewed(await fileOf(), { by: 'owner' });
        write(file);
        const report = await move(await listed({ groundM: by }));
        const moved = read(NAME);
        expect(moved.shape.solids).toEqual([{ name: 'tower', box: [-3, -3, 0, 3, 3, 20 + by] }]);
        expect(isReviewed(moved, await now(moved))).toBe(true);
        expect({ ...moved.review, hashes: null }).toEqual({ ...file.review, hashes: null });
        expect(report).toMatchObject({ carried: 1, reviewAgain: [] });
        expect(report.ground).toEqual([{ file: NAME, movedM: -by, owner: true }]);
        expect(record().b14).toMatchObject({ groundMovedM: -by, heightsMovedM: by });
        const after = texts();
        expect(await move(await listed({ groundM: by }))).toMatchObject({ files: 0, already: 1 });
        expect(texts()).toEqual(after);
      }
    );

    it('moves none for less than 0.02 m', async () => {
      write(await fileOf());
      const report = await move(await listed({ groundM: 0.019 }));
      expect(topOf(read(NAME))).toBe(20);
      expect(report.ground).toEqual([]);
      expect(record().b14).not.toHaveProperty('groundMovedM');
    });

    it('leaves the heights of a file with a part that would be gone, and names it', async () => {
      write(await fileOf(withStep));
      const before = await listed({ groundM: -0.4 });
      const report = await move(before);
      expect(topOf(read(NAME))).toBe(20);
      const left = 'step would stand wholly under the ground or lose its size';
      expect(report.ground).toEqual([{ file: NAME, movedM: 0.4, left }]);
      expect(record().b14).toMatchObject({ groundMovedM: 0.4, heightsLeft: left });
      const after = texts();
      expect(await move(before)).toMatchObject({ files: 0, already: 1, ground: [] });
      expect(texts()).toEqual(after);
    });

    const step = { name: 'step', box: [3, 0, 0, 4, 2, 0.3] as [number, number, number, number, number, number] }; // prettier-ignore
    const withStep = { shape: { solids: [...tower.shape.solids, step] } };

    it.each([
      ['has a part that would be gone', withStep, {}],
      ['is told to stay', {}, { b14: false }]
    ])('lets the review of a file lapse that %s', async (_, over, heights) => {
      const file = await reviewed(await fileOf(over), { by: 'owner' });
      write(file);
      const before = await listed({ groundM: -0.4 });
      const report = await move(before, { heights });
      const why = 'its heights were left, 0.4 m too high over the points';
      expect(report).toMatchObject({ files: 1, carried: 0 });
      expect(report.reviewAgain).toEqual([{ file: NAME, why, owner: true }]);
      expect(record().b14).toMatchObject({ review: 'lapsed', heightsLeft: expect.any(String) });
      const left = read(NAME);
      expect(isReviewed(left, await now(left))).toBe(false);
      expect({ ...left.review, hashes: null }).toEqual({ ...file.review, hashes: null });
      const after = texts();
      expect(await move(before, { heights })).toMatchObject({ files: 0, reviewAgain: [] });
      expect(texts()).toEqual(after);
    });

    /** Moved in plan alone, as before the heights were. */
    const movedBefore = async (
      over: Partial<ShapeFile> = {},
      by = 'agent' as 'agent' | 'owner'
    ) => {
      write(await reviewed(await fileOf(over), { by }));
      const before = await listed({ shift: [1, 0] });
      await move(before);
      before.was.b14.groundM += 0.4;
      return before;
    };

    it('lets a review lapse that was carried over before the heights were found to stay', async () => {
      const before = await movedBefore(withStep);
      before.was.b14.groundM -= 0.8;
      const beforeWrite = () => {
        throw new Error('stopped here');
      };
      await expect(move(before, { beforeWrite })).rejects.toThrow('stopped here');
      const report = await move(before);
      const why = 'its heights were left, 0.4 m too high over the points';
      expect(report).toMatchObject({ files: 1, carried: 0, reviewAgain: [{ file: NAME, why }] });
      expect(record().b14).toMatchObject({ review: 'lapsed', heightsLeft: expect.any(String) });
      expect(record().b14).not.toHaveProperty('pending');
      const left = read(NAME);
      expect(isReviewed(left, await now(left))).toBe(false);
      const after = texts();
      expect(await move(before)).toMatchObject({ files: 0, already: 1 });
      expect(texts()).toEqual(after);
    });

    it.each(['carried', 'none'])(
      'lets a verdict lapse that was given since, when told to move, the record saying %s',
      async (review) => {
        const before = await movedBefore();
        const entry = { ...record().b14, review };
        writeFileSync(recordPath, JSON.stringify({ b14: entry }));
        write(await reviewed(read(NAME), { by: 'owner', why: 'judged where it stands' }));
        const untold = await move(before);
        expect(untold.ground).toMatchObject([{ left: 'judged since it was moved' }]);
        const kept = read(NAME);
        expect(isReviewed(kept, await now(kept))).toBe(true);
        const report = await move(before, { heights: { b14: true } });
        const why = 'it was given after the file was moved, on the heights of then';
        expect(report).toMatchObject({ files: 1, carried: 0 });
        expect(report.reviewAgain).toEqual([{ file: NAME, why, owner: true }]);
        const raised = read(NAME);
        expect(topOf(raised)).toBe(20.4);
        expect(isReviewed(raised, await now(raised))).toBe(false);
        expect(record().b14).toMatchObject({ review: 'lapsed', heightsMovedM: 0.4 });
      }
    );

    it('does not carry a review over by a list that does not say which one it was', async () => {
      const before = await movedBefore();
      delete before.was.b14.review;
      const report = await move(before);
      expect(report).toMatchObject({ files: 1, carried: 0 });
      expect(report.reviewAgain).toMatchObject([
        { why: 'the list does not say whether it was given before the file was moved' }
      ]);
    });

    it('moves no solid a second time of a file that was raised in part by hand', async () => {
      const before = await movedBefore();
      const inPart = { movedM: 0.4, solids: 1, of: 2 };
      const entry = { ...record().b14, groundMovedM: -0.4, heightsLeft: 'by hand', inPart };
      writeFileSync(recordPath, JSON.stringify({ b14: entry }));
      const after = texts();
      const report = await move(before, { heights: { b14: true } });
      const why = '1 of its 2 solids were moved by 0.4 m by hand already: no run moves them again';
      expect(report).toMatchObject({ files: 0, already: 1, left: [{ file: NAME, why }] });
      expect(texts()).toEqual(after);
    });

    it('moves those of a file that was moved without them, once, and its review', async () => {
      const before = await movedBefore();
      const { origin } = read(NAME).frame;
      const report = await move(before);
      const moved = read(NAME);
      expect(topOf(moved)).toBe(20.4);
      expect(moved.frame.origin).toEqual(origin);
      expect(isReviewed(moved, await now(moved))).toBe(true);
      expect(report).toMatchObject({ files: 1, moved: 0, already: 0, carried: 1 });
      expect(record().b14).toMatchObject({ review: 'carried', heightsMovedM: 0.4 });
      const after = texts();
      expect(await move(before)).toMatchObject({ files: 0, already: 1 });
      expect(texts()).toEqual(after);
    });

    it('leaves one that was edited since, unless it is told', async () => {
      const before = await movedBefore();
      const box = [-3, -3, 0, 3, 3, 19] as [number, number, number, number, number, number];
      write({ ...read(NAME), shape: { solids: [{ name: 'tower', box }] } });
      const report = await move(before);
      expect(report.ground).toMatchObject([{ left: 'edited since it was moved' }]);
      expect(topOf(read(NAME))).toBe(19);
      const heights = { b14: true };
      expect(await move(before, { heights })).toMatchObject({ files: 1, carried: 0 });
      expect(topOf(read(NAME))).toBe(19.4);
      expect(record().b14).not.toHaveProperty('heightsLeft');
      expect(await move(before, { heights })).toMatchObject({ files: 0, already: 1 });
      expect(topOf(read(NAME))).toBe(19.4);
    });

    it('leaves one that was judged since', async () => {
      write(await fileOf());
      const before = await listed({ shift: [1, 0] });
      await move(before);
      before.was.b14.groundM += 0.4;
      write(await reviewed(read(NAME)));
      expect((await move(before)).ground).toMatchObject([{ left: 'judged since it was moved' }]);
    });

    it('leaves one it is told to leave', async () => {
      write(await fileOf());
      const report = await move(await listed({ groundM: 0.4 }), { heights: { b14: false } });
      expect(report.ground).toEqual([{ file: NAME, movedM: -0.4, left: 'told to' }]);
      expect(topOf(read(NAME))).toBe(20);
    });

    it('goes on with a run that stopped before the file was written', async () => {
      const before = await movedBefore();
      const beforeWrite = () => {
        throw new Error('stopped here');
      };
      await expect(move(before, { beforeWrite })).rejects.toThrow('stopped here');
      expect(record().b14.pending).toMatchObject({ again: 'carried' });
      expect(await move(before)).toMatchObject({ files: 1 });
      expect(topOf(read(NAME))).toBe(20.4);
      expect(record().b14).not.toHaveProperty('pending');
    });
  });

  describe('a footprint that changed', () => {
    const square = (sideM: number): [number, number][] => [
      [0, 0],
      [sideM, 0],
      [sideM, sideM],
      [0, sideM]
    ];
    const m2Of = async (bid: string) =>
      (await footprintOf(bid)).reduce((sum, ring) => sum + Math.abs(ringArea(ring)), 0);

    it('is told of each reviewed file, the largest share first, and carries over', async () => {
      const [b13, b14] = [await m2Of('b13'), await m2Of('b14')];
      write(await reviewed(await fileOf({ bid: 'b13', lots: ['3512013'] })));
      write(await reviewed(await fileOf(), { by: 'owner' }));
      const before = await listed();
      before.was.b13.footprint.push(square(4));
      before.was.b14.footprint = [square(10)];
      const report = await move(before);
      const near = (v: number) => expect.closeTo(v, 1);
      expect(report.carried).toBe(2);
      expect(report.footprints).toEqual([
        {
          file: '3512014_b14.json',
          ...{ beforeM2: 100, lostM2: 100, wonM2: near(b14), share: near((100 + b14) / 100) },
          owner: true
        },
        {
          file: '3512013_b13.json',
          ...{ beforeM2: near(b13 + 16), lostM2: near(16), wonM2: near(0) },
          share: near(16 / (b13 + 16))
        }
      ]);
      expect(record().b14.footprint).toMatchObject({ beforeM2: 100, lostM2: 100 });
    });

    it('is not told of one that is the same in the survey though the shift moved', async () => {
      write(await reviewed(await fileOf()));
      const report = await move(await listed({ shift: [1.4, -0.8] }));
      expect(report).toMatchObject({ moved: 1, carried: 1, footprints: [] });
      expect(record().b14).not.toHaveProperty('footprint');
    });

    it('is not told of 5 m² or less, or of a file with no review', async () => {
      write(await reviewed(await fileOf()));
      write(await fileOf({ bid: 'b13', lots: ['3512013'] }));
      const before = await listed();
      before.was.b14.footprint.push(square(2));
      before.was.b13.footprint.push(square(10));
      expect((await move(before)).footprints).toEqual([]);
    });
  });

  it('stops before any file is written, with every problem', async () => {
    write(await fileOf());
    write(await fileOf({ bid: 'b13', lots: ['3512013'] }));
    const before = await listed({ shift: [1, 0] });
    const outlines = new Set([...city.outlines].filter((bid) => bid !== 'b14'));
    const lots = new Map([...city.lots].filter(([bid]) => bid !== 'b13'));
    const texted = texts();
    const problems = await stopped(move(before, { city: { ...city, outlines, lots } }));
    expect(problems).toEqual([
      expect.stringMatching(/^3512013_b13\.json: .*no lot/),
      expect.stringMatching(/^3512014_b14\.json: the new outlines have no building b14/)
    ]);
    expect(texts()).toEqual(texted);
  });

  it('says which outline holds the ground of a building that is gone, or none', async () => {
    const file = await fileOf({ bid: 'gone', lots: ['1'] });
    write(file);
    const { shift } = city.ground.get('b14')!;
    const shape = shapeHash(file);
    const was = { file: 'x', shape, shift, groundM: 0, footprint: [], reviewed: false };
    const before = { reviewed: 0, notScored: 1, plain: [], was: { gone: was } };
    // the shift is none any more, so the model's place in the survey is its place on the map
    const at = { ...was, shift: [0, 0] as [number, number] };
    const [held] = await stopped(move({ ...before, was: { gone: at } }));
    expect(held).toMatch(/no building gone; b14 holds \d+% of its ground/);
    const far = { ...was, shift: [90_000, 0] as [number, number] };
    const [none] = await stopped(move({ ...before, was: { gone: far } }));
    expect(none).toMatch(/no building gone; no outline holds its ground/);
  });

  it('stops when two files would claim one building', async () => {
    write(await fileOf());
    write(await fileOf({ bid: 'b13', lots: ['3512013'] }));
    const before = await listed();
    expect(await stopped(move(before, { ids: { b13: 'b14' } }))).toEqual([
      expect.stringMatching(/b14/)
    ]);
    write(await fileOf({ replaces: [{ bid: 'b13' }] }));
    expect(await stopped(move(await listed()))).toEqual([expect.stringMatching(/b13/)]);
  });

  it.each([
    ['the first', 0],
    ['the second', 1]
  ])('stops on a building of two folders when %s was moved already', async (_, first) => {
    const folders = [join(towersDir, 'a'), join(towersDir, 'b')];
    const befores: Before[] = [];
    for (const [i, folder] of folders.entries()) {
      mkdirSync(folder);
      towersDir = folder;
      write(await fileOf({ sources: [`folder ${i}`] }));
      befores.push(await listed({ shift: [1, 0] }));
    }
    await move(befores[first], { towersDir: folders[first] });
    towersDir = folders[1 - first];
    const texted = texts();
    const problems = await stopped(move(befores[1 - first]));
    expect(problems).toEqual([
      expect.stringMatching(/^3512014_b14\.json: .*the record has b14 as moved/)
    ]);
    expect(texts()).toEqual(texted);
  });

  it('stops on a file with the old id of a building that is moved already', async () => {
    write(await fileOf());
    await move(await listed());
    const old = await fileOf({ bid: 'old', lots: ['1'] });
    rmSync(join(towersDir, '3512014_b14.json'));
    write(old);
    const { shift, groundM } = city.ground.get('b14')!;
    const footprint = await footprintOf('b14');
    const was = { file: 'x', shape: shapeHash(old), shift, groundM, footprint, reviewed: false };
    const before = { reviewed: 0, notScored: 1, plain: [], was: { old: was } };
    expect(await stopped(move(before, { ids: { old: 'b14' } }))).toEqual([
      expect.stringMatching(/^1_old\.json: .*the record has b14 as moved/)
    ]);
  });

  it('names a file that is not the one that was listed, and leaves it', async () => {
    write(await fileOf());
    const before = await listed({ shift: [1, 0] });
    const other = await fileOf({ sources: ['another'] });
    write(other);
    const report = await move(before);
    expect(report.left).toEqual([
      { file: '3512014_b14.json', why: 'not the file that was listed' }
    ]);
    expect(read('3512014_b14.json')).toEqual(other);
    expect(existsSync(recordPath)).toBe(false);
  });

  it('carries no verdict over to an `outside` that came after the list', async () => {
    const file = await reviewed(await fileOf());
    write(file);
    const before = await listed({ shift: [1, 0] });
    write({ ...file, outside: [{ part: 'tower', why: 'it leans' }] });
    const report = await move(before);
    expect(report.reviewAgain).toMatchObject([{ why: 'its `outside` changed after the list' }]);
    expect(read('3512014_b14.json').review).toEqual(file.review);
  });

  it('writes nothing in a second run, also after a hand edit', async () => {
    write(await reviewed(await fileOf()));
    const before = await listed({ shift: [1, 0] });
    await move(before);
    const once = texts();
    expect(await move(before)).toMatchObject({ files: 0, already: 1 });
    expect(texts()).toEqual(once);

    write({ ...read('3512014_b14.json'), outside: [{ part: 'tower', why: 'it leans' }] });
    const edited = texts();
    await move(before);
    expect(texts()).toEqual(edited);
    const file = read('3512014_b14.json');
    expect(isReviewed(file, await now(file))).toBe(false);
  });

  it('does not renew a review over an edit where the origin did not change', async () => {
    write(await reviewed(await fileOf()));
    const before = await listed();
    await move(before);
    write({ ...read('3512014_b14.json'), outside: [{ part: 'tower', why: 'it leans' }] });
    const edited = texts();
    expect(await move(before)).toMatchObject({ files: 0, already: 1 });
    expect(texts()).toEqual(edited);
  });

  it('goes on where a run stopped half way', async () => {
    const [b13, b14] = [
      await fileOf({ bid: 'b13', lots: ['1'] }),
      await reviewed(await fileOf({ lots: ['2'] }))
    ];
    write(b13);
    write(b14);
    const before = await listed({ shift: [1, 0] });
    let writes = 0;
    const halt = move(before, {
      beforeWrite: () => {
        if (++writes === 2) throw new Error('the power went');
      }
    });
    await expect(halt).rejects.toThrow('the power went');
    expect(names()).toEqual(['2_b14.json', '3512013_b13.json']);
    expect(record().b14.pending).toBeDefined();

    expect(await move(before)).toMatchObject({ files: 1, already: 1, carried: 1, left: [] });
    expect(names()).toEqual(['3512013_b13.json', '3512014_b14.json']);
    for (const [bid, name] of [
      ['b13', '3512013_b13.json'],
      ['b14', '3512014_b14.json']
    ]) {
      const [x] = b13.frame.origin;
      expect(read(name).frame.origin[0]).toBeCloseTo(x + 1, 6);
      expect(record()[bid]).not.toHaveProperty('pending');
    }
  });

  it('leaves a file that was edited after a run stopped half way', async () => {
    write(await reviewed(await fileOf()));
    const before = await listed({ shift: [1, 0] });
    const halt = move(before, {
      beforeWrite: () => {
        throw new Error('the power went');
      }
    });
    await expect(halt).rejects.toThrow('the power went');
    write({ ...read('3512014_b14.json'), outside: [{ part: 'tower', why: 'it leans' }] });
    const edited = texts();
    const report = await move(before);
    expect(report.left).toEqual([
      { file: '3512014_b14.json', why: 'edited after a run that stopped half way' }
    ]);
    expect(texts()).toEqual(edited);
  });

  it('writes nothing with a dry run, and tells what it would do', async () => {
    write(await reviewed(await fileOf({ lots: ['1'] })));
    const before = await listed({ shift: [1, 0] });
    const texted = texts();
    const report = await move(before, { dryRun: true });
    expect(report).toMatchObject({
      ...{ files: 1, moved: 1, carried: 1 },
      renamed: [{ from: '1_b14.json', to: '3512014_b14.json' }],
      record: { b14: { review: 'carried' } }
    });
    expect(texts()).toEqual(texted);
    expect(names()).toEqual(['1_b14.json']);
  });
});
