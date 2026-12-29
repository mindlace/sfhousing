import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parseShapeFile,
  rectOutline,
  TOWERS_DIR,
  type ShapeFile,
  type ShapeSolid
} from '../pipeline/lib/towers/shape';
import { damaged } from './assay-damage';
import {
  damagePatches,
  isAnswer,
  keptAnswers,
  readCases,
  told,
  unexplained,
  type PacketPatch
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
  pastFootprintM: 0,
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

  it('has the cases of the study, each a building with a file', () => {
    const { sound, copies, accepted, eaves } = readCases();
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
    expect(lost).toEqual([]);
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
